import { spawn } from "node:child_process";
import { access, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { PublishWorkspaceMarkdownInput, FeishuPublishResult, FeishuWikiNode, FeishuWikiNodesInput, FeishuWikiNodesPage, FeishuWikiSpace, FeishuDocumentFetchResult } from "../../shared/workspace-markdown";

const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const CLI_TIMEOUT_MS = 90_000;

function cliCandidates(): string[] {
  const fromPath = (process.env.PATH ?? "").split(delimiter).filter(Boolean).map((directory) => join(directory, "lark-cli"));
  const home = process.env.HOME ?? "";
  return [...new Set([...fromPath,
    "/opt/homebrew/bin/lark-cli", "/usr/local/bin/lark-cli",
    join(home, ".local/bin/lark-cli"), join(home, ".npm-global/bin/lark-cli"), join(home, "Library/pnpm/lark-cli")])];
}

async function resolveCli(): Promise<string> {
  const candidates = cliCandidates();
  const nodeBins = join(process.env.HOME ?? "", ".nvm/versions/node");
  try { candidates.push(...(await readdir(nodeBins)).map((version) => join(nodeBins, version, "bin/lark-cli"))); } catch { /* nvm is optional. */ }
  for (const candidate of candidates) {
    try { await access(candidate, constants.X_OK); return candidate; } catch { /* Try the next standard install location. */ }
  }
  throw new Error("飞书 CLI 未找到。请在本机安装官方 lark-cli，并从本机完成登录后重试。");
}

async function cliRuntimePath(): Promise<string> {
  const home = process.env.HOME ?? "";
  const directories = [
    "/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin",
    join(home, ".volta/bin"), join(home, ".local/share/mise/shims"),
    join(home, ".asdf/shims"), ...(process.env.PATH ?? "").split(delimiter).filter(Boolean)
  ];
  for (const root of [join(home, ".nvm/versions/node"), join(home, ".fnm/node-versions")]) {
    try {
      for (const version of await readdir(root)) {
        const bin = root.endsWith("node-versions") ? join(root, version, "installation/bin") : join(root, version, "bin");
        directories.push(bin);
      }
    } catch { /* Optional Node version managers may not be installed. */ }
  }
  const unique = [...new Set(directories)];
  const usable: string[] = [];
  for (const directory of unique) {
    try { await access(join(directory, "node"), constants.X_OK); usable.push(directory); } catch { /* No Node runtime here. */ }
  }
  const inherited = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  return [...new Set([...usable, ...inherited])].join(delimiter);
}

async function run(program: string, args: string[], cwd: string): Promise<string> {
  const runtimePath = await cliRuntimePath();
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd, shell: false, env: { ...process.env, PATH: runtimePath }, stdio: ["ignore", "pipe", "pipe"] });
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    let outputBytes = 0, done = false;
    const finish = (error?: Error, output = ""): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (error) { child.kill("SIGKILL"); reject(error); }
      else resolve(output);
    };
    const timer = setTimeout(() => finish(new Error("飞书 CLI 执行超时，请检查登录状态和网络后重试。")), CLI_TIMEOUT_MS);
    const collect = (target: Buffer[], chunk: Buffer): void => {
      outputBytes += chunk.length;
      if (outputBytes > MAX_OUTPUT_BYTES) { finish(new Error("飞书 CLI 返回内容过大，已停止本次同步。")); return; }
      target.push(Buffer.from(chunk));
    };
    child.stdout.on("data", (chunk: Buffer) => collect(stdout, chunk));
    child.stderr.on("data", (chunk: Buffer) => collect(stderr, chunk));
    child.once("error", () => finish(new Error("无法启动飞书 CLI，请确认安装路径和执行权限。")));
    child.once("close", (code) => {
      if (done) return;
      if (code !== 0) {
        const detail = Buffer.concat(stderr).toString("utf8").replace(/\u001b\[[0-9;]*m/g, "").trim().slice(-1500);
        const lower = detail.toLowerCase();
        const hint = lower.includes("auth") || lower.includes("token") || lower.includes("login") ? "请先在本机运行 lark-cli auth login。" :
          lower.includes("permission") || lower.includes("scope") || lower.includes("forbidden") ? "当前企业应用或账号缺少目标知识库权限，请联系管理员开通后重试。" :
            detail || `CLI 退出码 ${code}`;
        finish(new Error(`飞书同步失败：${hint}`));
        return;
      }
      finish(undefined, Buffer.concat(stdout).toString("utf8"));
    });
  });
}

function parseResult(raw: string, input: PublishWorkspaceMarkdownInput): FeishuPublishResult {
  let parsed: any;
  try { parsed = JSON.parse(raw); } catch { throw new Error("飞书 CLI 返回了无法识别的结果；请在飞书中确认文档是否已更新后再重试。"); }
  if (parsed?.ok !== true) throw new Error("飞书 CLI 未确认写入成功；请检查登录、应用权限和知识库成员权限。");
  const url = input.mode === "update" ? input.target ?? "" : parsed?.data?.document?.url ?? parsed?.data?.url;
  if (typeof url !== "string" || !/^https:\/\/(?:[\w-]+\.)?(?:feishu\.cn|larksuite\.com)\//i.test(url)) {
    throw new Error("飞书 CLI 没有返回有效的飞书文档链接；请在飞书中核对写入结果。");
  }
  return { url, title: input.title, mode: input.mode };
}

function parseJson(raw: string, label: string): any {
  let parsed: any;
  try { parsed = JSON.parse(raw); } catch { throw new Error(`飞书 CLI ${label}返回了无法识别的结果。`); }
  if (parsed?.ok !== true) throw new Error(typeof parsed?.error?.message === "string" ? parsed.error.message : `飞书 CLI ${label}失败。`);
  return parsed;
}

function validateTarget(target: string): void {
  if (/^https:\/\//i.test(target)) {
    let url: URL;
    try { url = new URL(target); } catch { throw new Error("请输入有效的飞书链接或 token。"); }
    if (url.protocol !== "https:" || url.username || url.password || !/(^|\.)(feishu\.cn|larksuite\.com)$/i.test(url.hostname)) {
      throw new Error("目标链接必须是飞书或 Lark 的 HTTPS 链接。");
    }
  } else if (!/^[A-Za-z0-9_-]{4,256}$/.test(target)) {
    throw new Error("目标必须是飞书链接或有效的节点/文档 token。");
  }
}

export class FeishuCliProvider {
  async listSpaces(): Promise<FeishuWikiSpace[]> {
    const cli = await resolveCli();
    const raw = await run(cli, ["wiki", "+space-list", "--as", "user", "--page-all", "--format", "json"], tmpdir());
    const result = parseJson(raw, "知识库列表查询");
    const spaces = Array.isArray(result?.data?.spaces) ? result.data.spaces : [];
    return [
      ...spaces.flatMap((space: any) => typeof space?.space_id === "string" && typeof space?.name === "string"
        ? [{ spaceId: space.space_id, name: space.name }] : []),
      { spaceId: "my_library", name: "我的文档库" }
    ];
  }

  async listNodes(input: FeishuWikiNodesInput): Promise<FeishuWikiNodesPage> {
    const cli = await resolveCli();
    const args = ["wiki", "+node-list", "--as", "user", "--space-id", input.spaceId, "--page-size", "50", "--format", "json"];
    if (input.parentNodeToken) args.push("--parent-node-token", input.parentNodeToken);
    if (input.pageToken) args.push("--page-token", input.pageToken);
    const raw = await run(cli, args, tmpdir());
    const result = parseJson(raw, "知识库目录查询");
    const nodes: FeishuWikiNode[] = (Array.isArray(result?.data?.nodes) ? result.data.nodes : []).flatMap((node: any) =>
      typeof node?.node_token === "string" && typeof node?.title === "string"
        ? [{ nodeToken: node.node_token, title: node.title, objToken: typeof node.obj_token === "string" ? node.obj_token : "", objType: typeof node.obj_type === "string" ? node.obj_type : "", hasChild: node.has_child === true }] : []);
    return {
      nodes,
      hasMore: result?.data?.has_more === true,
      ...(typeof result?.data?.page_token === "string" && result.data.page_token ? { pageToken: result.data.page_token } : {})
    };
  }

  async fetchDocument(nodeToken: string, title: string): Promise<FeishuDocumentFetchResult> {
    if (!/^[A-Za-z0-9_-]{4,256}$/.test(nodeToken)) throw new Error("知识库文档 token 无效，请重新选择文档。");
    const cli = await resolveCli();
    const url = `https://feishu.cn/wiki/${nodeToken}`;
    const raw = await run(cli, ["docs", "+fetch", "--doc", url, "--doc-format", "markdown", "--detail", "simple", "--as", "user", "--format", "json"], tmpdir());
    const result = parseJson(raw, "知识库文档读取");
    const document = result?.data?.document;
    if (typeof document?.content !== "string" || !document.content.trim()) throw new Error("飞书未返回文档正文。请确认此节点是可读取的文档，并检查企业应用权限。");
    if (Buffer.byteLength(document.content, "utf8") > 5 * 1024 * 1024) throw new Error("文档超过 5 MiB，暂不支持发送到 Codex。");
    const documentId = typeof document.document_id === "string" ? document.document_id : nodeToken;
    return {
      title: title.trim().slice(0, 200), url, documentId,
      ...(typeof document.revision_id === "string" || typeof document.revision_id === "number" ? { revisionId: document.revision_id } : {}),
      content: document.content
    };
  }

  async publish(input: PublishWorkspaceMarkdownInput): Promise<FeishuPublishResult> {
    if (input.mode === "update") {
      if (!input.target) throw new Error("请选择或输入需要更新的飞书文档。");
      validateTarget(input.target);
    }
    const cli = await resolveCli();
    const directory = await mkdtemp(join(tmpdir(), "superthread-feishu-"));
    const contentPath = join(directory, "content.md");
    try {
      await writeFile(contentPath, input.content, { encoding: "utf8", flag: "wx", mode: 0o600 });
      const contentArg = "@./content.md";
      if (input.mode === "update") {
        const raw = await run(cli, ["docs", "+update", "--doc", input.target!, "--command", "overwrite", "--doc-format", "markdown", "--content", contentArg, "--as", "user", "--format", "json"], directory);
        return parseResult(raw, input);
      }

      if (!input.spaceId) throw new Error("请选择目标知识库。");
      if (input.parentNodeToken) {
        const raw = await run(cli, ["docs", "+create", "--doc-format", "markdown", "--content", contentArg, "--title", input.title, "--parent-token", input.parentNodeToken, "--as", "user", "--format", "json"], directory);
        return parseResult(raw, input);
      }

      const createdRaw = await run(cli, ["wiki", "+node-create", "--space-id", input.spaceId, "--obj-type", "docx", "--title", input.title, "--as", "user", "--format", "json"], directory);
      const created = parseJson(createdRaw, "知识库文档创建");
      const nodeToken = created?.data?.node_token;
      const objToken = created?.data?.obj_token;
      if (typeof nodeToken !== "string" || typeof objToken !== "string") throw new Error("飞书已创建知识库节点，但没有返回可写入的文档 token。");
      const url = typeof created?.data?.url === "string" ? created.data.url : `https://feishu.cn/wiki/${nodeToken}`;
      const bodyRaw = await run(cli, ["docs", "+update", "--doc", objToken, "--command", "overwrite", "--doc-format", "markdown", "--content", contentArg, "--as", "user", "--format", "json"], directory);
      const bodyResult = parseJson(bodyRaw, "文档正文写入");
      if (bodyResult?.data?.result === "failed") throw new Error(`知识库节点已创建，但正文写入失败。请在飞书中检查：${url}`);
      return { url, title: input.title, mode: "create" };
    } finally { await rm(directory, { recursive: true, force: true }); }
  }
}
