import type { WeeklyCommit, WeeklyCommitHistory } from "../../shared/weekly-review";
import os from "node:os";
import { lstat, realpath } from "node:fs/promises";
import { basename, join, posix } from "node:path";
import type { Device, DeviceConnection, WorkspaceLinkCandidate } from "../../shared/domain";
import { isWorkspaceLinkPath } from "../../shared/workspace-links";
import { projectCodeSchema } from "../../shared/project-code";
import { DeviceCommandRunner, type CommandRunner } from "./command-runner";
import { DirectoryRuntime } from "./directory-runtime";
import { SubmoduleChanges } from "./submodule-changes";
import { comparisonKey, type RepositoryCommits, type SubmoduleChange, type WorkspaceChangeInspection, type WorkspaceDeletionRecovery, type WorkspaceGitBaseline } from "../../shared/workspace-changes";
import { normalizeWindowsPath } from "./windows-paths";

const commitLogOptions = ["--no-color", "--no-decorate", "--no-show-signature", "--no-notes", "--encoding=UTF-8", "--format=%H%x00%s%x00%cI", "-z"];

function parseCommitLog(stdout: string): WeeklyCommit[] {
  const fields = stdout.split("\0");
  if (fields.at(-1) === "") fields.pop();
  if (fields.length % 3) throw new Error("Incomplete commit history output");
  const commits: WeeklyCommit[] = [];
  for (let i = 0; i < fields.length; i += 3) {
    commits.push({ hash: fields[i]!, subject: fields[i + 1]!, committedAt: fields[i + 2]! });
  }
  return commits;
}

interface RefreshedBase { commit: string; ref?: string; warning?: string; }

export type WorktreeRemovalState = "intact" | WorkspaceDeletionRecovery;

export interface RepositoryInfo { root: string; name: string; remote?: string; defaultBranch?: string; }
export type SubmoduleDeleteRisk = SubmoduleChange;
export interface WorkspaceDeleteRisk {
  hasUncommittedChanges: boolean;
  hasUntrackedFiles: boolean;
  unmergedCommitCount: number;
  submodules?: SubmoduleDeleteRisk[];
  changes?: WorkspaceChangeInspection;
}

export class GitRuntime {
  private readonly runner: CommandRunner;
  constructor(private readonly device: Device, private readonly connection: DeviceConnection, runner?: CommandRunner) {
    this.runner = runner ?? new DeviceCommandRunner(connection);
  }

  async inspect(repositoryPath: string): Promise<RepositoryInfo> {
    // Resolve the selected directory first: Git is optional, but an accessible directory is required.
    const root = await new DirectoryRuntime(this.device, this.connection, this.runner).resolve(repositoryPath);
    const name = (this.device.type === "remote" ? posix.basename(root) : basename(root)) || "project";
    const gitRoot = this.device.type === "local" && process.platform === "win32"
      ? await this.runner.run("git", ["-C", root, "rev-parse", "--show-toplevel"], { cwd: root }).then(result => normalizeWindowsPath(result.stdout)).catch(() => "")
      : await this.runner.run("sh", ["-c", "git rev-parse --show-toplevel 2>/dev/null || :"], { cwd: root }).then((result) => result.stdout);
    // Importing a subdirectory must preserve that directory, rather than silently selecting its parent repository.
    if (gitRoot !== (this.device.type === "local" && process.platform === "win32" ? normalizeWindowsPath(root) : root)) return { root, name };
    const [remote, branch] = this.device.type === "local" && process.platform === "win32"
      ? await Promise.all([
        this.runner.run("git", ["-C", root, "remote", "get-url", "origin"], { cwd: root }).then(result => result.stdout).catch(() => ""),
        this.runner.run("git", ["-C", root, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"], { cwd: root })
          .then(result => result.stdout.replace(/^origin\//, "")).catch(() => this.runner.run("git", ["-C", root, "branch", "--show-current"], { cwd: root }).then(result => result.stdout))
      ])
      : await Promise.all([
        this.runner.run("sh", ["-c", "git remote get-url origin 2>/dev/null || :"], { cwd: root }).then((result) => result.stdout),
        this.runner.run("sh", ["-c", "git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null || git branch --show-current"], { cwd: root })
          .then((result) => result.stdout.replace(/^origin\//, ""))
      ]);
    return { root, name, remote: remote || undefined, defaultBranch: branch || "HEAD" };
  }

  async clone(repositoryUrl: string, parentDirectory: string): Promise<RepositoryInfo> {
    const rawName = repositoryUrl.split(/[/:]/).at(-1)?.replace(/\.git$/, "") || "repository";
    const parent = await new DirectoryRuntime(this.device, this.connection, this.runner).resolve(parentDirectory);
    const target = this.device.type === "remote" ? posix.join(parent, rawName) : join(parent, rawName);
    await this.runner.run("git", ["clone", "--", repositoryUrl, target], { timeoutMs: 10 * 60_000 });
    return this.inspect(target);
  }

  async createWorktree(checkoutPath: string, projectCode: string, workspaceName: string, baseBranch: string): Promise<{ path: string; branch: string }> {
    projectCode = projectCodeSchema.parse(projectCode);
    const home = await this.homeDirectory();
    const parent = this.device.type === "remote"
      ? posix.join(home, ".superthread", "workspaces", projectCode)
      : join(home, ".superthread", "workspaces", projectCode);
    const workspacePath = this.device.type === "remote" ? posix.join(parent, workspaceName) : join(parent, workspaceName);
    const branch = `work/${workspaceName}`;
    await this.runner.run("mkdir", ["-p", parent]);
    await this.git(checkoutPath, ["worktree", "add", "-b", branch, workspacePath, baseBranch], 10 * 60_000);
    return { path: workspacePath, branch };
  }

  async listWorkspaceLinkCandidates(checkoutPath: string): Promise<WorkspaceLinkCandidate[]> {
    // Without exclude flags, Git includes ignored entries and collapses entirely untracked directories.
    const { stdout } = await this.runner.run("git", ["-C", checkoutPath, "ls-files", "--others", "--directory", "-z"], { preserveOutput: true });
    return stdout.split("\0").filter(Boolean).map((entry): WorkspaceLinkCandidate => ({
      path: entry.replace(/\/$/, ""), kind: entry.endsWith("/") ? "directory" : "file"
    })).filter((entry) => isWorkspaceLinkPath(entry.path)).sort((left, right) => left.path.localeCompare(right.path));
  }

  async linkWorktreePaths(checkoutPath: string, workspacePath: string, paths: string[]): Promise<void> {
    if (!paths.length) return;
    if (paths.length > 256 || paths.some((path) => !isWorkspaceLinkPath(path)) || new Set(paths).size !== paths.length) {
      throw new Error("Invalid workspace link selection");
    }
    const available = new Set((await this.listWorkspaceLinkCandidates(checkoutPath)).map((entry) => entry.path));
    for (const path of paths) {
      if (!available.has(path)) throw new Error(`Cannot link ${path}: it is no longer an untracked checkout entry`);
      if (paths.some((other) => path.startsWith(`${other}/`))) throw new Error(`Overlapping workspace link paths: ${path}`);
    }
    for (const path of paths) {
      // Positional arguments preserve filenames on both local and SSH devices. Never follow a target parent symlink.
      await this.runner.run("sh", ["-c", `
set -eu
source_path="$1/$3"
target_path="$2/$3"
if [ ! -e "$source_path" ] && [ ! -L "$source_path" ]; then
  printf 'Cannot link missing checkout entry: %s\\n' "$3" >&2; exit 1
fi
parent="$2"
remaining="$3"
while [ "\${remaining#*/}" != "$remaining" ]; do
  parent="$parent/\${remaining%%/*}"
  remaining="\${remaining#*/}"
  if [ -L "$parent" ] || { [ -e "$parent" ] && [ ! -d "$parent" ]; }; then
    printf 'Cannot link through existing file or symlink: %s\\n' "$parent" >&2; exit 1
  fi
  if [ ! -d "$parent" ]; then mkdir "$parent"; fi
done
if [ -e "$target_path" ] || [ -L "$target_path" ]; then
  printf 'Workspace link destination already exists: %s\\n' "$3" >&2; exit 1
fi
ln -s "$source_path" "$target_path"
`, "workspace-link", checkoutPath, workspacePath, path]);
    }
  }

  async inspectWorkspaceDeleteRisk(checkoutPath: string, workspacePath: string, branch: string, baseBranch: string, baseline?: WorkspaceGitBaseline): Promise<WorkspaceDeleteRisk> {
    const refreshed = await this.resolveBranchBase(checkoutPath, baseBranch);
    const base = refreshed.commit;
    const [status, unmergedCommitCount, changes] = await Promise.all([
      // Inspect submodule worktrees separately so a broken submodule cannot turn its warning into a hard failure here.
      this.git(workspacePath, ["status", "--porcelain", "--ignore-submodules=all"]),
      this.countUnmergedCommits(checkoutPath, branch, base),
      this.inspectWorkspaceChanges(workspacePath, baseBranch, baseline, refreshed)
    ]);
    const lines = status.split("\n").filter(Boolean);
    return {
      hasUncommittedChanges: lines.some((line) => !line.startsWith("??")),
      hasUntrackedFiles: lines.some((line) => line.startsWith("??")),
      unmergedCommitCount,
      submodules: changes.submodules, changes
    };
  }

  async countMissingWorktreeUnmergedCommits(checkoutPath: string, branch: string, baseBranch: string): Promise<number> {
    const ref = `refs/heads/${branch}`;
    if (!await this.hasLocalBranch(checkoutPath, ref)) return 0;
    const base = await this.resolveBranchBase(checkoutPath, baseBranch);
    return this.countUnmergedCommits(checkoutPath, ref, base.commit);
  }

  private async countUnmergedCommits(checkoutPath: string, branch: string, base: string): Promise<number> {
    const count = Number.parseInt(await this.git(checkoutPath, ["rev-list", "--count", `${base}..${branch}`]), 10) || 0;
    return count > 0 && await this.isMergeAlreadyIncluded(checkoutPath, branch, base) ? 0 : count;
  }

  private async resolveBranchBase(checkoutPath: string, baseBranch: string, refresh = true, useCached = false): Promise<RefreshedBase> {
    const ref = await this.git(checkoutPath, ["rev-parse", "--symbolic-full-name", baseBranch]);
    if (!ref.startsWith("refs/heads/") && !ref.startsWith("refs/remotes/")) return { commit: baseBranch };
    let remote: string | undefined;
    let source: string | undefined;
    let target: string | undefined;
    if (ref.startsWith("refs/heads/")) {
      const branches = await this.git(checkoutPath, ["for-each-ref", "--format=%(refname)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)", ref]);
      const upstream = branches.split("\n").map((line) => line.split("\0")).find(([name]) => name === ref);
      if (upstream?.[1]) {
        [, remote, source, target] = upstream;
        // A local upstream has no remote to refresh.
        if (remote === ".") return { commit: baseBranch };
      }
    }
    if (!remote) {
      const remotes = (await this.git(checkoutPath, ["remote"])).split("\n").filter(Boolean);
      if (ref.startsWith("refs/remotes/")) {
        const name = ref.slice("refs/remotes/".length);
        remote = remotes.sort((a, b) => b.length - a.length).find((item) => name.startsWith(`${item}/`));
        if (!remote) throw new Error(`Cannot resolve the remote for base branch "${baseBranch}"`);
        source = `refs/heads/${name.slice(remote.length + 1)}`;
        target = ref;
      } else if (remotes.includes("origin")) {
        remote = "origin";
        source = ref;
        target = `refs/remotes/origin/${ref.slice("refs/heads/".length)}`;
      } else return { commit: baseBranch };
    }
    if (!source || !target?.startsWith("refs/remotes/")) throw new Error(`Cannot resolve the remote base branch "${baseBranch}"`);
    if (refresh) {
      try { return await this.fetchBase(checkoutPath, baseBranch, remote, source, target); }
      catch (error) { if (!useCached) throw error; }
    }
    return {
      ref: target, commit: await this.git(checkoutPath, ["rev-parse", "--verify", `${target}^{commit}`]),
      warning: refresh ? `Could not refresh ${target.replace("refs/remotes/", "")}. Showing the last fetched base.` : undefined
    };
  }

  private async fetchBase(checkoutPath: string, baseBranch: string, remote: string, source: string, target: string): Promise<RefreshedBase> {
    try {
      // Fetch refs only: never pull into the checkout or change either index.
      // Pin one commit so concurrent inspections cannot change this comparison's base.
      await this.git(checkoutPath, ["fetch", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", "--", remote, `+${source}:${target}`], 30_000);
      return { ref: target, commit: await this.git(checkoutPath, ["rev-parse", "--verify", `${target}^{commit}`]) };
    } catch (error) {
      throw new Error(`Unable to refresh base branch "${baseBranch}" from "${remote}": ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async hasGitMetadata(path: string): Promise<boolean> {
    if (this.device.type === "local" && process.platform === "win32") {
      try { await lstat(join(path, ".git")); return true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
    }
    // Check the directory itself, without discovering a repository in a parent directory.
    const { stdout } = await this.runner.run("sh", ["-c",
      'if [ -e .git ] || [ -L .git ]; then echo git; else echo plain; fi'
    ], { cwd: path });
    if (stdout !== "git" && stdout !== "plain") throw new Error("Could not check project directory");
    return stdout === "git";
  }

  async captureWorkspaceBaseline(workspacePath: string): Promise<WorkspaceGitBaseline> {
    if (!await this.workspaceHead(workspacePath)) return { source: "created", unborn: true, capturedAt: new Date().toISOString(), submodules: [] };
    return new SubmoduleChanges(this.runner).capture(workspacePath);
  }

  private async workspaceHead(path: string): Promise<string | undefined> {
    try { return await this.git(path, ["rev-parse", "--verify", "HEAD^{commit}"]); }
    catch (error) {
      // Distinguish a valid, empty repository from inaccessible or corrupt Git data.
      if (await this.git(path, ["rev-parse", "--is-inside-work-tree"]) !== "true") throw error;
      const ref = await this.git(path, ["symbolic-ref", "--quiet", "HEAD"]);
      if (await this.git(path, ["for-each-ref", "--format=%(refname)", ref])) throw error;
      return undefined;
    }
  }

  async inspectWorkspaceChanges(workspacePath: string, baseBranch: string, baseline?: WorkspaceGitBaseline, refreshed?: RefreshedBase): Promise<WorkspaceChangeInspection> {
    const repository = await this.inspectBranchCommits(workspacePath, baseBranch, true, undefined, baseline, refreshed);
    if (!repository) throw new Error("Missing workspace history");
    baseline ??= repository.startingPoint;
    const changes = await new SubmoduleChanges(this.runner).inspect(workspacePath, refreshed?.commit ?? baseBranch, baseline, (path, branch, base) => this.isMergeAlreadyIncluded(path, branch, base));
    return { ...changes, repository };
  }

  async inspectBranchCommits(workspacePath: string, baseBranch: string, refresh: boolean, previous?: string, baseline?: WorkspaceGitBaseline, refreshed?: RefreshedBase): Promise<RepositoryCommits | null> {
    const [branch, currentCommit] = await Promise.all([
      this.git(workspacePath, ["branch", "--show-current"]),
      this.workspaceHead(workspacePath)
    ]);
    const target = baseBranch === "HEAD" && !refreshed
      ? await this.git(workspacePath, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])
      : baseBranch;
    const unavailable = !branch ? "Detached HEAD" : !currentCommit ? "No commits yet" :
      branch === target.replace(/^refs\/heads\//, "") ? "On base branch" : undefined;
    if (!currentCommit || unavailable) return { currentCommit, comparison: { branch, base: target, unavailable }, commits: [] };

    const resolved = refreshed ?? await this.resolveBranchBase(workspacePath, target, refresh, true);
    const localRef = resolved.commit === "HEAD" || resolved.commit.startsWith("refs/") ? resolved.commit : `refs/heads/${resolved.commit}`;
    const baseCommit = resolved.ref ? resolved.commit : await this.git(workspacePath, ["rev-parse", "--verify", `${localRef}^{commit}`]);
    const base = resolved.ref?.replace(/^refs\/remotes\//, "") ?? target;
    const comparison = { branch, base, baseCommit };
    const repository: RepositoryCommits = { currentCommit, comparison, commits: [], warning: resolved.warning };
    if (!baseline) {
      try {
        const commit = await this.git(workspacePath, ["merge-base", baseBranch === "HEAD" ? baseCommit : baseBranch, currentCommit]);
        baseline = { commit, source: "inferred", capturedAt: new Date().toISOString(),
          warning: "Starting point inferred from current Git history. Earlier work may be missing." };
      } catch {
        baseline = { source: "unknown", capturedAt: new Date().toISOString(), warning: "Could not determine the workspace starting point." };
      }
    }
    repository.commits = await this.readCommitRange(workspacePath, `${baseCommit}..${currentCommit}`);
    if (repository.commits.length) {
      repository.startingPoint = { ...baseline, lastBranchRange: { branch, baseCommit, headCommit: currentCommit } };
    } else {
      const last = baseline.lastBranchRange;
      const savedRange = last?.branch === branch ? last : undefined;
      const fallback = savedRange?.baseCommit ?? baseline.commit;
      const preservedHead = savedRange?.headCommit ?? currentCommit;
      if (fallback && fallback !== preservedHead) {
        // Keep the last nonempty branch range when the workspace advances with the merged base.
        repository.commits = await this.readCommitRange(workspacePath, `${fallback}..${preservedHead}`);
        if (repository.commits.length) {
          comparison.baseCommit = fallback;
          repository.warning = [repository.warning, "The base includes this branch. Showing its history from before the merge."].filter(Boolean).join(" ");
        }
      }
      repository.startingPoint = baseline;
    }
    if (baseline.warning && (baseline.source === "inferred" || !repository.commits.length)) {
      repository.warning = [repository.warning, baseline.warning].filter(Boolean).join(" ");
    }
    return previous === comparisonKey(repository) ? null : repository;
  }

  async weeklyCommits(workspacePath: string, start: number, end: number, baseBranch?: string, baseline?: WorkspaceGitBaseline): Promise<WeeklyCommitHistory> {
    const [branchName, head] = await Promise.all([
      this.git(workspacePath, ["branch", "--show-current"], 15_000),
      this.workspaceHead(workspacePath)
    ]);
    const branch = branchName || "Detached HEAD";
    if (!head) return { branch, commits: [], truncated: false };
    let range = head;
    const authorFilter: string[] = [];
    if (baseBranch !== undefined) {
      if (!baseline?.unborn) {
        const base = baseline?.commit || await this.git(workspacePath, ["merge-base", "--", baseBranch, head], 15_000);
        range = `${base}..${head}`;
      }
    } else {
      const email = await this.git(workspacePath, ["config", "--get", "user.email"], 15_000).catch((error: unknown) => {
        if (error instanceof Error && error.message === "git exited with 1") return "";
        throw error;
      });
      if (!email) throw new Error("Set Git user.email in this repository to see your authored commits.");
      authorFilter.push("--fixed-strings", `--author=<${email}>`);
    }
    const limit = 250;
    const { stdout } = await this.runner.run("git", ["-C", workspacePath, "log",
      ...commitLogOptions, `--max-count=${limit + 1}`, `--since-as-filter=@${Math.ceil(start / 1000)}`,
      `--until=@${Math.ceil(end / 1000) - 1}`, ...authorFilter, range, "--"], { preserveOutput: true, timeoutMs: 15_000 });
    const commits = parseCommitLog(stdout);
    return { branch, commits: commits.slice(0, limit), truncated: commits.length > limit };
  }

  private async readCommitRange(workspacePath: string, range: string): Promise<RepositoryCommits["commits"]> {
    try {
      const { stdout } = await this.runner.run("git", ["-C", workspacePath, "log", ...commitLogOptions, range, "--"], { preserveOutput: true });
      return parseCommitLog(stdout);
    } catch (error) {
      throw new Error(`Could not collect repository commits: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async isMergeAlreadyIncluded(checkoutPath: string, branch: string, baseBranch: string): Promise<boolean> {
    try {
      // Squash merges lose ancestry. A clean merge that leaves the base tree unchanged
      // proves the workspace adds no content, even if the base has since advanced.
      // merge-tree writes only Git objects, leaving both worktrees and indexes untouched.
      const [mergedTree, baseTree] = await Promise.all([
        this.git(checkoutPath, ["merge-tree", "--write-tree", baseBranch, branch]),
        this.git(checkoutPath, ["rev-parse", `${baseBranch}^{tree}`])
      ]);
      return Boolean(baseTree) && mergedTree === baseTree;
    } catch {
      // Conflicts, older Git versions and command failures must retain the warning.
      return false;
    }
  }

  async deleteWorktree(checkoutPath: string, workspacePath: string, branch: string, force: boolean): Promise<void> {
    if (posix.resolve(checkoutPath) === posix.resolve(workspacePath)) {
      throw new Error("Cannot delete the base checkout as a workspace worktree");
    }
    await this.git(checkoutPath, ["worktree", "remove", ...(force ? ["--force"] : []), workspacePath]);
    await this.deleteBranchIfPresent(checkoutPath, branch);
  }

  private async removalRegistration(checkoutPath: string, workspacePath: string, canonicalPath: string, branch: string): Promise<"matched" | "changed" | undefined> {
    const listing = await this.git(checkoutPath, ["worktree", "list", "--porcelain", "-z"]);
    const paths = new Set([posix.resolve(workspacePath), canonicalPath]);
    const entry = listing.split("\0\0").map((record) => record.split("\0")).find((fields) => fields[0]?.startsWith("worktree ") && paths.has(posix.resolve(fields[0].slice(9))));
    if (!entry) return undefined;
    return entry.includes(`branch refs/heads/${branch}`) ? "matched" : "changed";
  }

  async inspectWorktreeRemoval(checkoutPath: string, workspacePath: string, branch: string): Promise<WorktreeRemovalState> {
    return (await this.worktreeRemovalState(checkoutPath, workspacePath, branch)).state;
  }

  private async worktreeRemovalState(checkoutPath: string, workspacePath: string, branch: string): Promise<{ state: WorktreeRemovalState; registered: boolean }> {
    const containsCheckout = (path: string, checkout: string): boolean => path === checkout || checkout.startsWith(`${path.replace(/\/$/, "")}/`);
    if (!posix.isAbsolute(workspacePath) || containsCheckout(posix.resolve(workspacePath), posix.resolve(checkoutPath))) {
      throw new Error("Cannot delete the base checkout as a workspace worktree");
    }
    let state: { exists: boolean; git: boolean; symbolic: boolean; path: string; checkout: string };
    if (this.connection.transport === "local") {
      const stat = async (path: string) => lstat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      const resolvePath = async (path: string): Promise<string> => realpath(path).catch(async (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return join(await resolvePath(posix.dirname(path)), basename(path));
      });
      const directory = await stat(workspacePath);
      state = { exists: Boolean(directory), symbolic: Boolean(directory?.isSymbolicLink()),
        git: Boolean(directory && !directory.isSymbolicLink() && await stat(join(workspacePath, ".git"))),
        path: await resolvePath(workspacePath), checkout: await realpath(checkoutPath) };
    } else {
      // lstat distinguishes a removed directory from permission and connection errors. Never
      // interpret a failed SSH/stat command as evidence that cleanup has already succeeded.
      const result = await this.runner.run("python3", ["-c", `
import json, os, stat, sys
def probe(path):
    try: return os.lstat(path)
    except FileNotFoundError: return None
path, checkout = sys.argv[1:]
info = probe(path)
symbolic = info is not None and stat.S_ISLNK(info.st_mode)
print(json.dumps(dict(exists=info is not None, symbolic=symbolic,
    git=bool(info is not None and not symbolic and probe(os.path.join(path, '.git'))),
    path=os.path.realpath(path), checkout=os.path.realpath(checkout))))
`, workspacePath, checkoutPath], { timeoutMs: 15_000 });
      state = JSON.parse(result.stdout);
      if (typeof state.exists !== "boolean" || typeof state.git !== "boolean" || typeof state.symbolic !== "boolean" || typeof state.checkout !== "string" || typeof state.path !== "string") throw new Error("Could not verify the remaining workspace directory");
    }
    if (state.symbolic || containsCheckout(state.path, state.checkout)) throw new Error("Refusing to clean up a symlink or the base checkout directory");
    const registration = await this.removalRegistration(checkoutPath, workspacePath, state.path, branch);
    if (registration === "changed") {
      if (state.exists) throw new Error("The worktree registration has changed. Review this directory before deleting it.");
      return { state: "missing-with-changed-registration", registered: false };
    }
    const registered = registration === "matched";
    return { state: !state.exists ? "missing" : registered && state.git ? "intact" : "directory", registered };
  }

  async resumeWorktreeDeletion(checkoutPath: string, workspacePath: string, branch: string, expectedRecovery?: WorkspaceDeletionRecovery): Promise<void> {
    const { state, registered } = await this.worktreeRemovalState(checkoutPath, workspacePath, branch);
    if (expectedRecovery === "missing-with-changed-registration" && state === expectedRecovery) return;
    if (state === "missing-with-changed-registration" || expectedRecovery === "missing-with-changed-registration") {
      throw new Error("The worktree registration changed during cleanup. Refresh the deletion checks before retrying.");
    }
    if (state === "intact" || (expectedRecovery === "missing" && state !== "missing")) throw new Error("The workspace directory is available again. Refresh the deletion checks before retrying.");
    try {
      if (registered) {
        await this.git(checkoutPath, ["worktree", "remove", "--force", workspacePath]);
      } else if (state === "directory") {
        await this.runner.run("rm", ["-rf", "--", workspacePath]);
      }
      if (await this.inspectWorktreeRemoval(checkoutPath, workspacePath, branch) !== "missing") throw new Error("The workspace directory still exists");
      await this.deleteBranchIfPresent(checkoutPath, branch);
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}. Cleanup is incomplete. If directory removal needs elevated permissions, remove "${workspacePath}" on this device, then refresh and retry deletion or Finish.`);
    }
  }

  private async deleteBranchIfPresent(checkoutPath: string, branch: string): Promise<void> {
    if (await this.hasLocalBranch(checkoutPath, `refs/heads/${branch}`)) await this.git(checkoutPath, ["branch", "-D", "--", branch]);
  }

  private async hasLocalBranch(checkoutPath: string, ref: string): Promise<boolean> {
    const refs = await this.git(checkoutPath, ["for-each-ref", "--format=%(refname)", ref]);
    return refs.split("\n").includes(ref);
  }

  private git(cwd: string, args: string[], timeoutMs?: number): Promise<string> {
    return this.runner.run("git", ["-C", cwd, ...args], { timeoutMs }).then((result) => result.stdout);
  }

  private async homeDirectory(): Promise<string> {
    if (this.device.type === "local") return os.homedir();
    const home = await this.runner.run("sh", ["-lc", "printf %s \"$HOME\""]);
    if (!home.stdout) throw new Error("Unable to resolve the remote home directory");
    return home.stdout;
  }
}
