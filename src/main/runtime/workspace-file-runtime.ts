import { constants } from "node:fs";
import { sshAuthenticationArgs, sshEnvironment } from "./ssh-auth";
import { lstat, open, realpath, readdir, stat, link, rename, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { DeviceConnection, PreviewFileType, WorkspaceFileEntry, WorkspaceFileFilter, WorkspaceFileLocation } from "../../shared/domain";
import { MAX_PREVIEW_FILE_BYTES, previewFileType } from "../../shared/file-preview";
import { quoteShellArgument } from "./login-shell";
import { BinaryProcessRunner, type BinaryCommandRunner } from "./binary-command-runner";

// Sent over SSH, never installed on the device. JSON stdin keeps filenames out of shell syntax.
export const remoteFileHelper = String.raw`
import os, sys, json, stat, base64, secrets
try:
    q = json.load(sys.stdin)
    logical_root = os.path.abspath(os.path.expanduser(q['root']))
    root = os.path.realpath(logical_root)
    candidate = os.path.abspath(os.path.join(logical_root, q['path']))
    path = os.path.realpath(candidate)
    if (os.path.commonpath([logical_root, candidate]) != logical_root and os.path.commonpath([root, candidate]) != root) or os.path.commonpath([root, path]) != root:
        raise ValueError('Path must remain inside this workspace')
    def entry(p, name):
        actual = os.path.realpath(p)
        if os.path.commonpath([root, actual]) != root: return None
        s = os.stat(actual)
        kind = 'directory' if stat.S_ISDIR(s.st_mode) else 'file' if stat.S_ISREG(s.st_mode) else None
        ext = os.path.splitext(actual)[1].lower()
        filetype = {'.pdf':'pdf','.html':'html','.htm':'html','.md':'markdown','.markdown':'markdown'}.get(ext)
        if kind is None: return None
        e = dict(name=name, path=os.path.relpath(actual, root), kind=kind)
        if kind == 'file': e['bytes'] = s.st_size
        if filetype: e['fileType'] = filetype
        return e
    if q['mode'] == 'plugin':
        # Anchor every lookup to an already opened directory and refuse symlinks.
        flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY
        folder = os.open(root, flags)
        parts = q['path'].split('/') if q['path'] != '.' else []
        if any(not part or part in ('.','..') for part in parts): raise ValueError('Invalid file path')
        name = parts[-1] if parts else '.'
        for part in parts[:-1]:
            new = os.open(part, flags, dir_fd=folder)
            os.close(folder)
            folder = new
        def file_version(name):
            try: info = os.stat(name, dir_fd=folder, follow_symlinks=False)
            except FileNotFoundError: return None
            if not stat.S_ISREG(info.st_mode): raise ValueError('Only regular files are supported')
            return [info.st_dev,info.st_ino,info.st_size,info.st_ctime_ns,info.st_mtime_ns]
        op = q['operation']
        if op == 'list':
            directory = os.open(name, flags, dir_fd=folder)
            with os.scandir(directory) as children:
                items = []
                for i, child in enumerate(children):
                    if i >= 1000: raise ValueError('Directory exceeds 1000 entries')
                    if child.is_file(follow_symlinks=False) or child.is_dir(follow_symlinks=False):
                        items.append(dict(name=child.name,kind='directory' if child.is_dir(follow_symlinks=False) else 'file'))
            print(json.dumps(items))
        elif op == 'write':
            expected = q['version']
            current = file_version(name)
            if (json.dumps(current, separators=(',',':')) if current is not None else None) != expected:
                raise ValueError('File changed since selection or last read')
            temp = '.superthread-' + secrets.token_hex(16)
            mode = stat.S_IMODE(os.stat(name, dir_fd=folder, follow_symlinks=False).st_mode) & 0o777 if current else 0o600
            try:
                with os.fdopen(os.open(temp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, mode, dir_fd=folder), 'wb') as out:
                    out.write(base64.b64decode(q['data'], validate=True))
                    out.flush()
                    os.fsync(out.fileno())
                if file_version(name) != current: raise ValueError('File changed while saving')
                if current is None:
                    os.link(temp, name, src_dir_fd=folder, dst_dir_fd=folder)
                else:
                    os.replace(temp, name, src_dir_fd=folder, dst_dir_fd=folder)
            finally:
                try: os.unlink(temp, dir_fd=folder)
                except FileNotFoundError: pass
            print(json.dumps(json.dumps(file_version(name), separators=(',',':'))))
        elif op == 'version':
            current = file_version(name)
            print(json.dumps(json.dumps(current, separators=(',',':')) if current is not None else None))
        elif op == 'read':
            initial = file_version(name)
            with os.fdopen(os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder), 'rb') as src:
                info = os.fstat(src.fileno())
                if initial != [info.st_dev,info.st_ino,info.st_size,info.st_ctime_ns,info.st_mtime_ns]:
                    raise ValueError('File changed during access')
                data = src.read(q['maxBytes'] + 1)
            if len(data) > q['maxBytes'] or file_version(name) != initial: raise ValueError('File changed or exceeds the size limit')
            print(json.dumps(dict(data=base64.b64encode(data).decode(),version=json.dumps(initial,separators=(',',':')))))
        os.close(folder)
        sys.exit(0)
    if q['mode'] in ('read', 'stream'):
        stream = q['mode'] == 'stream'
        if stream and os.path.relpath(path, root) != q['path']:
            raise ValueError('File changed during access; retry')
        markdown = q.get('expectedType') == 'markdown'
        if markdown and not path.lower().endswith(('.md', '.markdown')):
            raise ValueError('Select a workspace Markdown file')
        fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | (os.O_NOFOLLOW if markdown or stream else 0))
        with os.fdopen(fd, 'rb') as f:
            s = os.fstat(f.fileno())
            after = os.stat(path)
            if os.path.commonpath([root, os.path.realpath(path)]) != root or (s.st_dev,s.st_ino) != (after.st_dev,after.st_ino):
                raise ValueError('File changed during access; retry')
            if not stat.S_ISREG(s.st_mode): raise ValueError('Only regular files are supported')
            if stream:
                sys.stdout.buffer.write(('STFILE %d\n' % s.st_size).encode('ascii'))
                remaining = s.st_size
                while remaining:
                    chunk = f.read(min(65536, remaining))
                    if not chunk: raise ValueError('File changed during access; retry')
                    sys.stdout.buffer.write(chunk)
                    remaining -= len(chunk)
            else:
                if s.st_size > q['maxBytes']: raise ValueError('File exceeds the size limit')
                data = f.read(q['maxBytes'] + 1)
                if len(data) > q['maxBytes']: raise ValueError('File exceeds the size limit')
            if markdown or stream:
                latest = os.stat(path, follow_symlinks=False)
                if os.path.realpath(candidate) != path or (s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns) != (latest.st_dev,latest.st_ino,latest.st_size,latest.st_mtime_ns,latest.st_ctime_ns):
                    raise ValueError('File changed during access; retry')
            if not stream: sys.stdout.buffer.write(data)
    else:
        result = entry(path, os.path.basename(path))
        if result is None: raise ValueError('Only directories and regular files are supported')
        if result['kind'] == 'directory':
            entries = []
            file_filter = q.get('filter', 'preview')
            with os.scandir(path) as items:
                for i, item in enumerate(items):
                    if i >= 10000: raise ValueError('Directory has more than 10000 entries; enter a more specific path')
                    try: e = entry(item.path, item.name)
                    except OSError: continue
                    if e and (e['kind'] == 'directory' or file_filter == 'all' or
                              (file_filter == 'preview' and e.get('fileType')) or
                              (file_filter == 'markdown' and e.get('fileType') == 'markdown')):
                        entries.append(e)
            result['entries'] = sorted(entries, key=lambda e: (e['kind'] != 'directory', e['name'].lower()))
            result['parentPath'] = None if path == root else os.path.relpath(os.path.dirname(path), root)
        print(json.dumps(result))
except Exception as e:
    print(str(e), file=sys.stderr)
    sys.exit(1)
`;

export class WorkspaceFileRuntime {
  constructor(private readonly root: string, private readonly connection: DeviceConnection,
    private readonly runner: BinaryCommandRunner = new BinaryProcessRunner()) {}

  private async localPath(input: string): Promise<{ root: string; path: string; relativePath: string }> {
    if (input.includes("\0")) throw new Error("Invalid file path");
    const expanded = this.root === "~" ? homedir() : this.root.startsWith("~/") ? join(homedir(), this.root.slice(2)) : this.root;
    const root = await realpath(expanded);
    const logicalRoot = resolve(expanded);
    const candidate = resolve(logicalRoot, input);
    try { this.assertInside(logicalRoot, candidate); }
    catch { this.assertInside(root, candidate); }
    const path = await realpath(candidate);
    this.assertInside(root, path);
    return { root, path, relativePath: relative(root, path) || "." };
  }

  private assertInside(root: string, path: string): void {
    const rel = relative(root, path);
    if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) throw new Error("Path must remain inside this workspace");
  }

  private remoteArgs(stream = false): string[] {
    const { host, user, port } = this.connection.config;
    if (!host) throw new Error("SSH host is missing");
    const args = ["-T", ...sshAuthenticationArgs(this.connection), "-o", "ConnectTimeout=5"];
    if (stream) args.push("-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3");
    if (port) args.push("-p", String(port));
    args.push("--", user ? `${user}@${host}` : host, `python3 -c ${quoteShellArgument(remoteFileHelper)}`);
    return args;
  }

  private remote(mode: "inspect" | "read", path: string, maxBytes: number, signal?: AbortSignal, expectedType?: "markdown", filter?: WorkspaceFileFilter): Promise<Buffer> {
    return this.runner.run("ssh", this.remoteArgs(), {
      input: JSON.stringify({ root: this.root, path, mode, maxBytes, expectedType, filter }), maxBytes, signal, env: sshEnvironment(this.connection)
    });
  }

  async inspect(input: string, signal?: AbortSignal, filter: WorkspaceFileFilter = "preview"): Promise<WorkspaceFileLocation> {
    if (signal?.aborted) throw new Error("File request cancelled");
    if (this.connection.transport === "ssh") return JSON.parse((await this.remote("inspect", input, 8 * 1024 * 1024, signal, undefined, filter)).toString());
    const { root, path, relativePath } = await this.localPath(input);
    const info = await stat(path);
    const fileType = previewFileType(path);
    if (info.isFile()) return { name: path.split(sep).at(-1)!, path: relativePath, kind: "file", fileType, bytes: info.size };
    if (!info.isDirectory()) throw new Error("Only directories and regular files are supported");
    const children = await readdir(path);
    if (children.length > 10000) throw new Error("Directory has more than 10000 entries; enter a more specific path");
    const entries: WorkspaceFileEntry[] = [];
    for (const name of children) {
      signal?.throwIfAborted();
      try {
        const resolved = await this.localPath(relative(root, join(path, name)));
        const child = await stat(resolved.path);
        const type = previewFileType(resolved.path);
        const includeFile = child.isFile() && (filter === "all" || (filter === "markdown" ? type === "markdown" : Boolean(type)));
        if (child.isDirectory() || includeFile) entries.push({ name, path: resolved.relativePath, kind: child.isDirectory() ? "directory" : "file", fileType: type, bytes: child.isFile() ? child.size : undefined });
      } catch { /* Broken, inaccessible, and out-of-root links cannot be selected. */ }
    }
    entries.sort((a, b) => Number(a.kind !== "directory") - Number(b.kind !== "directory") || a.name.localeCompare(b.name));
    return { name: path.split(sep).at(-1)!, path: relativePath, kind: "directory", entries, parentPath: path === root ? null : relative(root, resolve(path, "..")) || "." };
  }

  async stream(input: string, consume: (chunk: Buffer) => Promise<void>, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (this.connection.transport === "ssh") return this.streamRemote(input, consume, signal);
    const { root, path, relativePath } = await this.localPath(input);
    if (relativePath !== input) throw new Error("File changed during access; retry");
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    try {
      const initial = await file.stat({ bigint: true });
      if (!initial.isFile()) throw new Error("Only regular files can be downloaded");
      const verify = async (): Promise<void> => {
        const latestPath = await this.localPath(input);
        const latest = await stat(latestPath.path, { bigint: true });
        if (latestPath.root !== root || latestPath.path !== path || initial.dev !== latest.dev || initial.ino !== latest.ino ||
            initial.size !== latest.size || initial.mtimeNs !== latest.mtimeNs || initial.ctimeNs !== latest.ctimeNs) {
          throw new Error("File changed during access; retry");
        }
      };
      await verify();
      const buffer = Buffer.allocUnsafe(64 * 1024);
      let remaining = initial.size;
      while (remaining > 0n) {
        signal.throwIfAborted();
        const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, Number(remaining)));
        if (!bytesRead) throw new Error("File changed during access; retry");
        await consume(buffer.subarray(0, bytesRead));
        remaining -= BigInt(bytesRead);
      }
      await verify();
    } finally { await file.close(); }
  }

  private async streamRemote(path: string, consume: (chunk: Buffer) => Promise<void>, signal: AbortSignal): Promise<void> {
    // A small framed header detects unexpected SSH stdout and truncated transfers.
    let header = Buffer.alloc(0);
    let remaining: bigint | undefined;
    await this.runner.stream("ssh", this.remoteArgs(true), {
      input: JSON.stringify({ root: this.root, path, mode: "stream" }), signal, env: sshEnvironment(this.connection)
    }, async chunk => {
      if (remaining === undefined) {
        const end = chunk.indexOf(10);
        const part = end === -1 ? chunk : chunk.subarray(0, end);
        if (header.length + part.length > 32) throw new Error("Invalid file response from SSH");
        header = Buffer.concat([header, part]);
        if (end === -1) return;
        const match = /^STFILE (\d+)$/.exec(header.toString("utf8"));
        if (!match) throw new Error("Invalid file response from SSH");
        remaining = BigInt(match[1]!);
        chunk = chunk.subarray(end + 1);
      }
      remaining -= BigInt(chunk.length);
      if (remaining < 0n) throw new Error("Invalid file response from SSH");
      if (chunk.length) await consume(chunk);
    });
    if (remaining !== 0n) throw new Error("Incomplete file received from SSH");
  }

  async pluginFile(operation: "list" | "read" | "version" | "write", path: string, signal: AbortSignal,
    input?: { data: string; version: string | null }): Promise<unknown> {
    const maxBytes = 8 * 1024 * 1024;
    signal.throwIfAborted();
    if (path !== "." && path.split("/").some(part => !part || part === "." || part === ".." || part.includes("\0"))) {
      throw new Error("Invalid workspace path");
    }
    if (this.connection.transport === "ssh") {
      return JSON.parse((await this.runner.run("ssh", this.remoteArgs(), {
        input: JSON.stringify({ root: this.root, path, mode: "plugin", operation, maxBytes, ...input }),
        maxBytes: 12 * 1024 * 1024, signal, env: sshEnvironment(this.connection)
      })).toString());
    }
    const { path: root } = await this.localPath(".");
    const target = join(root, path);
    const directory = path === "." ? root : dirname(target);
    const verifyDirectory = async () => {
      if (await realpath(directory) !== directory) throw new Error("Directory changed or contains a symbolic link");
    };
    await verifyDirectory();
    const stamp = (info: Awaited<ReturnType<typeof fileStat>>): string =>
      JSON.stringify([info.dev, info.ino, info.size, info.ctimeNs, info.mtimeNs].map(String));
    const fileStat = () => lstat(target, { bigint: true });
    const version = async () => {
      try {
        const info = await fileStat();
        if (!info.isFile()) throw new Error("Only regular files are supported");
        return { stamp: stamp(info), mode: Number(info.mode) & 0o777 };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        return null;
      }
    };
    if (operation === "list") {
      if (await realpath(target) !== target) throw new Error("Directory is a symbolic link");
      const entries = await readdir(target, { withFileTypes: true });
      if (entries.length > 1000) throw new Error("Directory exceeds 1000 entries");
      if (await realpath(target) !== target) throw new Error("Directory changed");
      return entries.filter(item => item.isFile() || item.isDirectory()).map(item => ({
        name: item.name, kind: item.isDirectory() ? "directory" : "file"
      }));
    }
    const before = await version();
    if (operation === "version") return before?.stamp ?? null;
    if (operation === "read") {
      const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        if (stamp(await file.stat({ bigint: true })) !== before?.stamp) throw new Error("File changed during access");
        const data = Buffer.alloc(maxBytes + 1);
        let size = 0;
        while (size < data.length) {
          signal.throwIfAborted();
          const { bytesRead } = await file.read(data, size, data.length - size, size);
          if (!bytesRead) break;
          size += bytesRead;
        }
        await verifyDirectory();
        if (size > maxBytes || (await version())?.stamp !== before.stamp) throw new Error("File changed or exceeds the size limit");
        return { data: data.subarray(0, size).toString("base64"), version: before.stamp };
      } finally { await file.close(); }
    }
    if (!input || (before?.stamp ?? null) !== input.version) throw new Error("File changed since selection or last read");
    const temporary = join(directory, ".superthread-" + randomUUID());
    const file = await open(temporary, "wx", before?.mode ?? 0o600);
    try {
      try {
        await file.writeFile(Buffer.from(input.data, "base64"));
        await file.sync();
      } finally { await file.close(); }
      await verifyDirectory();
      if ((await version())?.stamp !== before?.stamp) throw new Error("File changed while saving");
      signal.throwIfAborted();
      if (before) await rename(temporary, target);
      else {
        await link(temporary, target);
        await unlink(temporary);
      }
      return (await version())?.stamp;
    } finally {
      await verifyDirectory();
      await unlink(temporary).catch(error => { if (error.code !== "ENOENT") throw error; });
    }
  }

  async read(input: string, maxBytes = MAX_PREVIEW_FILE_BYTES, signal?: AbortSignal, expectedType?: Extract<PreviewFileType, "markdown">): Promise<Buffer> {
    if (signal?.aborted) throw new Error("File request cancelled");
    if (this.connection.transport === "ssh") return this.remote("read", input, maxBytes, signal, expectedType);
    const { root, path } = await this.localPath(input);
    if (expectedType && previewFileType(path) !== expectedType) throw new Error("Select a workspace Markdown file");
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | (expectedType ? constants.O_NOFOLLOW : 0));
    try {
      const info = await file.stat();
      const currentPath = await realpath(path);
      this.assertInside(root, currentPath);
      const current = await stat(currentPath);
      if (info.ino !== current.ino || info.dev !== current.dev) throw new Error("File changed during access; retry");
      if (!info.isFile()) throw new Error("Only regular files can be previewed");
      if (info.size > maxBytes) throw new Error("File exceeds the size limit");
      const chunks: Buffer[] = [];
      let size = 0;
      while (size <= maxBytes) {
        if (signal?.aborted) throw new Error("File request cancelled");
        const chunk = Buffer.alloc(Math.min(64 * 1024, maxBytes + 1 - size));
        const { bytesRead } = await file.read(chunk);
        if (!bytesRead) break;
        size += bytesRead;
        chunks.push(chunk.subarray(0, bytesRead));
      }
      if (size > maxBytes) throw new Error("File exceeds the size limit");
      if (expectedType) {
        const latestPath = await this.localPath(input);
        const latest = await stat(latestPath.path);
        if (latestPath.path !== path || latest.ino !== info.ino || latest.dev !== info.dev ||
            latest.size !== info.size || latest.mtimeMs !== info.mtimeMs || latest.ctimeMs !== info.ctimeMs) {
          throw new Error("File changed during access; retry");
        }
      }
      return Buffer.concat(chunks, size);
    } finally { await file.close(); }
  }
}
