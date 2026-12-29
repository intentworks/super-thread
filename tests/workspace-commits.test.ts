import { comparisonKey, repositoryMarkdown } from "../src/shared/workspace-changes";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { WorkspaceService } from "../src/main/application/workspace-service";
import { JsonStore } from "../src/main/persistence/json-store";
import { GitRuntime } from "../src/main/runtime/git-runtime";
import { ProcessCommandRunner, DeviceCommandRunner, type CommandRunner } from "../src/main/runtime/command-runner";
import type { Device, DeviceConnection } from "../src/shared/domain";

const local: Device = { id: "local", name: "Mac", type: "local", status: "online", createdAt: "now" };
const connection: DeviceConnection = { deviceId: "local", transport: "local", config: {} };

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "superthread-commits-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo ' 中文");
  await mkdir(repo);
  const runner = new ProcessCommandRunner();
  const git = async (path: string, ...args: string[]) => (await runner.run("git", ["-C", path, ...args])).stdout;
  await git(repo, "init", "-b", "main");
  const commit = (path: string, subject: string) => git(path, "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgSign=false", "commit", "--allow-empty", "-m", subject);
  const runtime = new GitRuntime(local, connection, runner);
  return { root, repo, runner, git, commit, runtime };
}

test("project comparison survives restart without changing the deletion target or mixing branch ranges", async t => {
  const f = await fixture(t);
  await f.commit(f.repo, "Base");
  const path = join(f.root, "work");
  await f.git(f.repo, "worktree", "add", "-b", "work/test", path, "main");
  const gitBaseline = await f.runtime.captureWorkspaceBaseline(path);
  await writeFile(join(path, "change.txt"), "new content");
  await f.git(path, "add", "change.txt");
  await f.commit(path, "First");
  await f.git(path, "branch", "develop");
  await f.commit(path, "Second");
  await f.git(path, "branch", "integrated");
  const file = join(f.root, "state.json");
  const store = new JsonStore(file);
  const service = new WorkspaceService(store);
  await service.initialize();
  const deviceId = "dev_local";
  const { projectId, checkoutId } = await service.addProject({ mode: "import", path: f.repo, deviceId, projectCode: "demo" });
  await store.update(draft => {
    draft.workspaces.push({ id: "test", name: "Test", projectId, checkoutId, deviceId, path, kind: "worktree",
      branch: "work/test", baseBranch: "main", status: "ready", createdAt: "then", updatedAt: "then", gitBaseline });
  });
  const subjects = async (app: WorkspaceService) => (await app.inspectBranchCommits("test", true))?.commits.map(c => c.subject);
  assert.deepEqual(await subjects(service), ["Second", "First"]);
  const project = { id: projectId, name: "Demo", code: "demo" };
  for (const baseBranch of ["--all", "main..develop", "bad branch", "a/.hidden", "bad:ref"])
    await assert.rejects(service.updateProject({ ...project, baseBranch }));
  await service.updateProject({ ...project, baseBranch: " develop " });
  await service.updateProject(project);
  const reopened = new WorkspaceService(new JsonStore(file));
  await reopened.initialize();
  assert.deepEqual(await subjects(reopened), ["Second"]);
  const check = await reopened.inspectWorkspaceDeletion("test");
  assert.equal(check.error, undefined);
  assert.equal(check.changes?.repository?.comparison?.base, "develop");
  await reopened.updateProject({ ...project, baseBranch: "integrated" });
  assert.deepEqual(await subjects(reopened), []);
  const integrated = await reopened.inspectWorkspaceDeletion("test");
  assert.equal(integrated.error, undefined);
  assert.ok(integrated.risks.length, "the original main branch still lacks both commits");
  await reopened.updateProject({ ...project, baseBranch: "" });
  assert.deepEqual(await subjects(reopened), ["Second", "First"]);
  assert.equal(reopened.snapshot().workspaces[0]?.baseBranch, "main");
});

for (const merge of ["ordinary", "squash"]) {
  test(`branch history survives ${merge} merge, without a 20-commit limit`, async (t) => {
    const f = await fixture(t);
    await f.commit(f.repo, "Before workspace");
    const work = join(f.root, "work");
    await f.git(f.repo, "worktree", "add", "-b", "work/test", work, "main");
    const baseline = await f.runtime.captureWorkspaceBaseline(work);
    for (let i = 0; i < 23; i++) await f.commit(work, `期间提交 ${i} <tag> [link]`);
    if (merge === "ordinary") await f.git(f.repo, "merge", "--ff-only", "work/test");
    else { await f.git(f.repo, "merge", "--squash", "work/test"); await f.commit(f.repo, "Squashed work"); }
    const risk = await f.runtime.inspectWorkspaceDeleteRisk(f.repo, work, "work/test", "main", baseline);
    assert.equal(risk.unmergedCommitCount, 0);
    const repository = risk.changes!.repository!;
    assert.deepEqual(repository, await f.runtime.inspectBranchCommits(work, "main", false, undefined, baseline));
    assert.equal(repository.commits.length, 23);
    assert.equal(repository.commits[0]!.hash, repository.currentCommit);
    assert.equal(repository.commits[0]!.subject, "期间提交 22 <tag> [link]");
    assert.equal(repository.commits.at(-1)!.subject, "期间提交 0 <tag> [link]");
    if (merge === "ordinary") assert.match(repository.warning ?? "", /includes this branch/);
    else assert.equal(repository.warning, undefined);
    assert.ok(repository.commits.every((commit) => commit.hash !== baseline.commit));
  });
}

test("branch comparisons report empty repositories, the base branch and detached HEAD", async (t) => {
  const f = await fixture(t);
  const empty = await f.runtime.captureWorkspaceBaseline(f.repo);
  assert.equal(empty.unborn, true);
  assert.deepEqual((await f.runtime.inspectWorkspaceChanges(f.repo, "main", empty)).repository?.commits, []);
  await f.commit(f.repo, "First commit");
  assert.equal((await f.runtime.inspectWorkspaceChanges(f.repo, "main", empty)).repository?.comparison?.unavailable, "On base branch");
  const baseline = await f.runtime.captureWorkspaceBaseline(f.repo);
  assert.deepEqual((await f.runtime.inspectWorkspaceChanges(f.repo, "main", baseline)).repository!.commits, []);
  await f.git(f.repo, "checkout", "--detach");
  await f.commit(f.repo, "Detached work");
  assert.equal((await f.runtime.inspectWorkspaceChanges(f.repo, "main", baseline)).repository?.comparison?.unavailable, "Detached HEAD");
});

test("branch comparison reports inferred baselines and works with unknown or rewritten starting points", async (t) => {
  const f = await fixture(t);
  await f.commit(f.repo, "Original");
  const baseline = await f.runtime.captureWorkspaceBaseline(f.repo);
  await f.git(f.repo, "checkout", "-b", "work/test");
  await f.commit(f.repo, "Work");
  const inferred = await f.runtime.inspectWorkspaceChanges(f.repo, "main");
  assert.equal(inferred.baseline.source, "inferred");
  assert.deepEqual(inferred.repository!.commits.map((commit) => commit.subject), ["Work"]);
  assert.match(inferred.repository!.warning!, /inferred/);
  const unknown = await f.runtime.inspectWorkspaceChanges(f.repo, "main", { source: "unknown", capturedAt: "then" });
  assert.deepEqual(unknown.repository!.commits.map(commit => commit.subject), ["Work"]);
  await f.git(f.repo, "checkout", "--orphan", "rewritten");
  await f.commit(f.repo, "Rewritten");
  const rewritten = await f.runtime.inspectWorkspaceChanges(f.repo, "main", baseline);

  assert.deepEqual(rewritten.repository!.commits.map((commit) => commit.subject), ["Rewritten"]);
});

test("missing bases and failed log reads block cleanup instead of returning an empty history", async (t) => {
  const f = await fixture(t);
  await f.commit(f.repo, "Initial");
  const baseline = await f.runtime.captureWorkspaceBaseline(f.repo);
  await f.git(f.repo, "checkout", "-b", "feature");
  await assert.rejects(() => f.runtime.inspectBranchCommits(f.repo, "missing", true, undefined, baseline));
  await assert.rejects(() => f.runtime.inspectWorkspaceDeleteRisk(f.repo, f.repo, "feature", "missing", baseline));
  const runner: CommandRunner = { run: (program, args, options) => {
    if (args.includes("log")) throw new Error("SSH disconnected");
    return f.runner.run(program, args, options);
  } };
  await assert.rejects(() => new GitRuntime(local, connection, runner).inspectWorkspaceDeleteRisk(f.repo, f.repo, "feature", "main", baseline), /Could not collect repository commits.*SSH disconnected/);
  assert.equal(await f.git(f.repo, "rev-parse", "HEAD"), baseline.commit);
});

test("commit history uses the SSH device runner with quoted paths and preserves Unicode subjects", async () => {
  const start = "a".repeat(40), end = "b".repeat(40);
  const committedAt = "2026-12-24T12:00:00+00:00";
  let readLog = false;
  const runner = new DeviceCommandRunner({ deviceId: "remote", transport: "ssh", config: { host: "example.invalid", user: "builder" } }, { run: async (program, args, options) => {
    assert.equal(program, "ssh");
    assert.ok(args.at(-1)!.includes("'/srv/repo '\\'' 中文'"));
    const command = args.at(-1)!;
    if (command.includes("'log'")) {
      readLog = true;
      assert.ok(command.includes(`'${start}..${end}'`));
      assert.equal(options?.preserveOutput, true);
      return { stdout: `${end}\0远程提交 中文\0${committedAt}\0`, stderr: "", exitCode: 0 };
    }
    if (command.includes("'--show-current'")) return { stdout: "feature", stderr: "", exitCode: 0 };
    if (command.includes("refs/heads/main^{commit}")) return { stdout: start, stderr: "", exitCode: 0 };
    return { stdout: command.includes("'rev-parse'") ? end : "", stderr: "", exitCode: 0 };
  } });
  const changes = await new GitRuntime({ ...local, type: "remote" }, connection, runner).inspectWorkspaceChanges("/srv/repo ' 中文", "main", { commit: start, source: "created", capturedAt: "then" });
  assert.equal(readLog, true);
  assert.deepEqual(changes.repository!.commits, [{ hash: end, subject: "远程提交 中文", committedAt }]);
});

test("live history retains commits after merging into origin, reuses cached ranges and works offline", async (t) => {
  const f = await fixture(t);
  await f.commit(f.repo, "Start");
  const baseline = await f.runtime.captureWorkspaceBaseline(f.repo);
  const remote = join(f.root, "origin.git");
  await f.git(f.repo, "clone", "--bare", f.repo, remote);
  await f.git(f.repo, "remote", "add", "origin", remote);
  await f.git(f.repo, "switch", "-c", "feature");
  await f.commit(f.repo, "Local only");
  let saved = baseline;
  const read = (previous?: string) => f.runtime.inspectBranchCommits(f.repo, "main", true, previous, saved);
  const first = (await read())!;
  saved = first.startingPoint!;
  assert.equal(first.startingPoint?.commit, baseline.commit);
  assert.match(repositoryMarkdown(first), new RegExp(`Base commit: ${baseline.commit}`));
  assert.equal(await read(comparisonKey(first)), null);
  await f.git(f.repo, "push", "origin", "feature:main");
  await f.git(f.repo, "branch", "-f", "main", "feature");
  const merged = (await read(comparisonKey(first)))!;
  assert.deepEqual(merged.commits, first.commits);
  assert.equal(await read(comparisonKey(merged)), null);
  await f.git(f.repo, "remote", "set-url", "origin", join(f.root, "missing.git"));
  assert.deepEqual((await read())!.commits, first.commits);
  const restarted = new GitRuntime(local, connection, f.runner);
  assert.deepEqual((await restarted.inspectBranchCommits(f.repo, "main", true, undefined, saved))!.commits, first.commits);
  await f.commit(f.repo, "More work");
  const next = (await read(comparisonKey(first)))!;
  assert.deepEqual(next.commits.map(c => c.subject), ["More work"]);
});

test("restoring a merged comparison excludes commits originally inherited from the base", async (t) => {
  const f = await fixture(t);
  await f.commit(f.repo, "Start");
  const baseline = await f.runtime.captureWorkspaceBaseline(f.repo);
  await f.commit(f.repo, "Base only");
  await f.git(f.repo, "switch", "-c", "feature");
  await f.commit(f.repo, "Branch work");
  const before = (await f.runtime.inspectBranchCommits(f.repo, "main", false, undefined, baseline))!;
  assert.deepEqual(before.commits.map(commit => commit.subject), ["Branch work"]);
  await f.git(f.repo, "branch", "-f", "main", "feature");
  const after = (await f.runtime.inspectBranchCommits(f.repo, "main", false, undefined, before.startingPoint))!;
  assert.deepEqual(after.commits, before.commits);
  await f.git(f.repo, "switch", "main");
  await f.commit(f.repo, "Base after merging");
  await f.git(f.repo, "switch", "feature");
  await f.git(f.repo, "merge", "--ff-only", "main");
  const synchronized = (await f.runtime.inspectBranchCommits(f.repo, "main", false, undefined, before.startingPoint))!;
  assert.deepEqual(synchronized.commits, before.commits);
});

test("weekly Git history filters committed dates and project-directory authors, and reads the worktree range", async (t) => {
  const f = await fixture(t);
  await f.git(f.repo, "config", "user.email", "test@example.com");
  const datedCommit = (path: string, subject: string, date: string, author = "test@example.com") =>
    f.runner.run("git", ["-C", path, "-c", "user.name=Test", "-c", `user.email=${author}`, "-c", "commit.gpgSign=false", "commit", "--allow-empty", "-m", subject],
      { env: { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  await datedCommit(f.repo, "Before start", "2026-12-20T23:59:59Z");
  await datedCommit(f.repo, "At start 中文", "2026-12-21T00:00:00Z");
  await datedCommit(f.repo, "Other author", "2026-12-22T12:00:00Z", "other@example.com");
  await datedCommit(f.repo, "Before end", "2026-12-27T23:59:59Z");
  await datedCommit(f.repo, "At end", "2026-12-28T00:00:00Z");
  const start = Date.parse("2026-12-21T00:00:00Z");
  const end = Date.parse("2026-12-28T00:00:00Z");
  const main = await f.runtime.weeklyCommits(f.repo, start, end);
  assert.equal(main.branch, "main");
  assert.deepEqual(main.commits.map(({ subject }) => subject), ["Before end", "At start 中文"]);
  assert.equal(Date.parse(main.commits[1]!.committedAt), start);
  const work = join(f.root, "work");
  await f.git(f.repo, "worktree", "add", "-b", "work/test", work, "main");
  const baseline = await f.runtime.captureWorkspaceBaseline(work);
  await datedCommit(work, "Worktree-owned history", "2026-12-27T12:00:00Z", "other@example.com");
  const isolated = await f.runtime.weeklyCommits(work, start, end, "main", baseline);
  assert.deepEqual(isolated.commits.map(({ subject }) => subject), ["Worktree-owned history"]);
  assert.deepEqual(await f.runtime.weeklyCommits(work, start, end, "main"), isolated);
});
