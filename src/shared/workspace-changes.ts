export interface WorkspaceGitBaseline {
  commit?: string;
  /** The repository had an unborn branch and no starting commit. */
  unborn?: true;
  source: "created" | "inferred" | "unknown";
  capturedAt: string;
  submodules?: Array<{ path: string; commit: string; dirty?: boolean }>;
  warning?: string;
  lastBranchRange?: { branch: string; baseCommit: string; headCommit: string };
}

export interface SubmoduleChange {
  path: string;
  hasUncommittedChanges: boolean;
  hasUntrackedFiles: boolean;
  unmergedCommitCount: number;
  warning?: string;
  activity?: "unchanged" | "modified" | "version" | "added" | "removed" | "unknown";
  initialized?: boolean;
  startCommit?: string;
  currentCommit?: string;
  recordedCommit?: string;
  files?: string[];
  commits?: Array<{ hash: string; subject: string }>;
  detailsTruncated?: boolean;
}

export interface BranchComparison {
  branch: string;
  base: string;
  baseCommit?: string;
  unavailable?: string;
}

export interface WorkspaceChangeInspection {
  baseline: WorkspaceGitBaseline;
  /** Absent on summaries saved before repository commit collection was supported. */
  repository?: {
    /** Present on legacy summaries that compared against a moving target. */
    comparison?: BranchComparison;
    startingPoint?: WorkspaceGitBaseline;
    branch?: string;
    currentCommit?: string;
    commits: Array<{ hash: string; subject: string; committedAt?: string }>;
    warning?: string;
  };
  submodules: SubmoduleChange[];
}

export type RepositoryCommits = NonNullable<WorkspaceChangeInspection["repository"]>;

export function comparisonKey(repository: RepositoryCommits): string {
  return JSON.stringify([repository.comparison?.branch, repository.comparison?.base, repository.comparison?.baseCommit, repository.currentCommit, repository.branch, repository.startingPoint?.commit, repository.startingPoint?.unborn, repository.startingPoint?.source, repository.startingPoint?.lastBranchRange?.baseCommit, repository.startingPoint?.lastBranchRange?.headCommit, repository.warning]);
}

export type WorkspaceDeletionRecovery = "directory" | "missing" | "missing-with-changed-registration";

export interface WorkspaceChangeRecord {
  projectId?: string;
  workspaceId: string;
  name: string;
  projectName: string;
  deviceName: string;
  path: string;
  branch: string;
  checkedAt: string;
  keepsDirectory: boolean;
  gitSkipped?: boolean;
  risks: string[];
  changes?: WorkspaceChangeInspection;
  outcome: "pending" | "deleted" | "failed";
  recovery?: WorkspaceDeletionRecovery;
  updatedAt: string;
  error?: string;
}

export const submoduleActivityLabel = (activity: SubmoduleChange["activity"]): string => ({
  unchanged: "No changes found", modified: "Changes involved", version: "Version changed",
  added: "Added", removed: "Removed", unknown: "Cannot determine"
})[activity ?? "unknown"];

export function submoduleStateLabel(change: SubmoduleChange): string {
  if (change.activity === "removed") return "Removed from workspace";
  const parts: string[] = [];
  if (change.initialized === false) parts.push("Not initialized");
  if (change.hasUncommittedChanges) parts.push("Uncommitted changes");
  if (change.hasUntrackedFiles) parts.push("Untracked files");
  if (change.unmergedCommitCount) parts.push(`${change.unmergedCommitCount} commit(s) not included in current base`);
  if (!parts.length) parts.push(change.warning ? "Check incomplete" : "Clean · included in current base");
  return parts.join(" · ");
}

const plain = (text: string): string => text.replace(/[\r\n]/g, " ").replace(/[\\`*_{}\[\]<>#|]/g, "\\$&");

export function repositoryMarkdown(repository: RepositoryCommits): string {
  const { comparison, startingPoint, currentCommit, commits, warning } = repository;
  const lines = ["### Repository commits"];
  if (!comparison && startingPoint) {
    lines.push(`- Starting commit: ${startingPoint.commit ?? (startingPoint.unborn ? "Empty repository" : "Unknown")}`);
    if (repository.branch) lines.push(`- Branch: ${plain(repository.branch)}`);
  } else if (comparison) {
    lines.push(`- Comparison: ${plain(comparison.branch || "HEAD")} → ${plain(comparison.base)}`);
    if (comparison.baseCommit) lines.push(`- Base commit: ${comparison.baseCommit}`);
  } else lines.push("Commits reachable from the current commit, excluding the starting history; includes merged commits and may include work by others.");
  lines.push(`- Current commit: ${currentCommit ?? "No commits yet"}`);
  if (warning) lines.push(`- Warning: ${plain(warning)}`);
  if (commits.length) lines.push("", ...commits.map((commit) => `- ${commit.hash} ${plain(commit.subject)}`));
  else lines.push(comparison?.unavailable ?? (comparison ? "No commits ahead of base." : warning ? "No commits could be identified for this range." : "No commits since starting point."));
  return lines.join("\n");
}

export function workspaceChangesMarkdown(record: Omit<WorkspaceChangeRecord, "outcome" | "updatedAt" | "checkedAt"> & { checkedAt?: string; outcome?: WorkspaceChangeRecord["outcome"] }): string {
  const missing = record.recovery === "missing" || record.recovery === "missing-with-changed-registration";
  const directory = record.keepsDirectory ? "Kept" : missing ? "Already missing" : "Removed on successful deletion";
  const lines = [`## Workspace changes: ${plain(record.name)}`, "",
    `- Project: ${plain(record.projectName)}`, `- Device: ${plain(record.deviceName)}`,
    `- Workspace: ${plain(record.path)}`, `- Branch: ${plain(record.branch)}`,
    `- Checked: ${record.checkedAt ?? "Unknown"}`,
    `- Directory: ${directory}`,
    `- Result: ${record.outcome === "deleted" ? "Deleted" : record.outcome === "failed" ? "Failed" : record.outcome === "pending" ? "Deletion started; result unconfirmed" : "Preview"}`];
  if (record.recovery === "missing-with-changed-registration") lines.push("- Git registration and branches: Kept");
  if (record.error) lines.push(`- Error: ${plain(record.error)}`);
  const changes = record.changes;
  if (changes) {
    if (!changes.repository?.comparison || changes.submodules.length) lines.push(`- Starting point: ${changes.baseline.source} · ${changes.baseline.commit ?? (changes.baseline.unborn ? "Empty repository" : "unknown")}`);
    if (changes.baseline.warning) lines.push(`- Starting point warning: ${plain(changes.baseline.warning)}`);
    lines.push("", "This is a change summary, not a complete history of edits that were later reverted.");
    const repository = changes.repository;
    lines.push("", repository ? repositoryMarkdown(repository) : "Repository commits were not collected in this saved summary.");
    for (const sub of changes.submodules) {
      lines.push("", `### ${plain(sub.path)} — ${submoduleActivityLabel(sub.activity)}`,
        `- State: ${submoduleStateLabel(sub)}`,
        `- Version: ${sub.startCommit ?? "unknown / absent"} → ${sub.currentCommit ?? "unknown / absent"}`);
      if (sub.recordedCommit && sub.recordedCommit !== sub.currentCommit) lines.push(`- Version recorded in parent index: ${sub.recordedCommit}`);
      if (sub.warning) lines.push(`- Warning: ${plain(sub.warning)}`);
      if (sub.files?.length) lines.push("- Files:", ...sub.files.map((path) => `  - ${plain(path)}`));
      if (sub.commits?.length) lines.push("- Commits since starting point:", ...sub.commits.map((commit) => `  - ${commit.hash.slice(0, 12)} ${plain(commit.subject)}`));
      if (sub.detailsTruncated) lines.push("- Details truncated; totals and warnings still apply.");
    }
    if (!changes.submodules.length) lines.push("", "No submodules found.");
  }
  if (record.risks.length) lines.push("", "### Deletion warnings", ...record.risks.map((risk) => `- ${plain(risk)}`));
  return `${lines.join("\n")}\n`;
}
