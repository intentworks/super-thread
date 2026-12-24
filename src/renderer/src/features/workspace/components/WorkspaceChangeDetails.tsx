import { toast } from "sonner";
import type { WorkspaceDeleteInspection } from "@/shared/work-thread-finish";
import { submoduleActivityLabel, submoduleStateLabel, type RepositoryCommits, type WorkspaceChangeInspection, type WorkspaceChangeRecord } from "@/shared/workspace-changes";

export function CommitList({ repository, inline }: { repository: RepositoryCommits; inline?: boolean }) {
  const { comparison, startingPoint, commits, warning, currentCommit } = repository;
  const startCommit = startingPoint?.commit ?? comparison?.baseCommit;
  const copyHash = async (hash: string) => {
    try { await window.desktop.writeClipboard(hash); toast.success("Commit hash copied"); }
    catch { toast.error("Could not copy commit hash"); }
  };
  const list = <>
    {!comparison && <p className="creation-note">Saved history since the workspace starting point.</p>}
    {!inline && <p className="creation-note selectable">{startCommit && <>{startingPoint ? "Start" : "Base"} <code>{startCommit.slice(0, 12)}</code> · </>}HEAD <code>{currentCommit?.slice(0, 12) ?? "No commits yet"}</code></p>}
    {commits.length ? <ul>{commits.map(({ hash, subject }) => <li key={hash} className="commit-row selectable">
      <button type="button" className="commit-hash" title={`Copy ${hash}`} onClick={() => void copyHash(hash)}>{hash.slice(0, 12)}</button>
      <span className="commit-subject" title={subject}>{subject}</span>
    </li>)}</ul> : <p>{comparison ? "No commits ahead of base." : warning ? "No commits could be identified for this range." : "No commits since starting point."}</p>}
  </>;
  return <>
    {comparison?.base && <p className="creation-note selectable">{comparison.branch || "HEAD"} → {comparison.base}</p>}
    {warning && <p className="workspace-change-warning">{warning}</p>}
    {comparison?.unavailable ? <p className="creation-note">{comparison.unavailable}</p> :
      inline ? <div className="workspace-repository-commits">{list}</div> :
      <details className="workspace-repository-commits">
        <summary>Repository commits ({commits.length})</summary>
        {list}
      </details>}
  </>;
}

export function WorkspaceChangeDetails({ inspection, inline = false, collapseSubmodules = false }: { inspection: WorkspaceDeleteInspection | WorkspaceChangeRecord; inline?: boolean; collapseSubmodules?: boolean }): React.ReactNode {
  if (inspection.gitSkipped) return null;
  const changes = inspection.changes;
  return <div className="workspace-changes no-drag">
    {!inline && <p className="creation-note">Checked: {inspection.checkedAt ? new Date(inspection.checkedAt).toLocaleString() : "Unknown"}</p>}
    {changes ? <>
      {(!changes.repository?.comparison || (!collapseSubmodules && changes.submodules.length > 0)) && <StartingPoint changes={changes} />}
      {changes.repository ? <CommitList repository={changes.repository} inline={inline} /> : <p className="creation-note">Repository commits were not collected in this saved summary.</p>}
      {changes.submodules.length > 0 ? <SubmoduleDetails changes={changes} collapsed={collapseSubmodules} /> : !collapseSubmodules && <p>No submodules found.</p>}
    </> : <p className="creation-note">Git change details are unavailable for this workspace.</p>}
    {"outcome" in inspection && inspection.risks.length > 0 && <details><summary>Deletion warnings at inspection</summary><ul>{inspection.risks.map((risk) => <li key={risk}>{risk}</li>)}</ul></details>}
  </div>;
}

function StartingPoint({ changes }: { changes: WorkspaceChangeInspection }) {
  return <>
    <p className="creation-note">{changes.repository?.comparison ? "Submodule starting point" : "Starting point"}: {changes.baseline.source === "created" ? "Workspace creation" : changes.baseline.source === "inferred" ? "Inferred from Git history" : "Unknown"} · <code>{changes.baseline.commit?.slice(0, 12) ?? (changes.baseline.unborn ? "Empty repository" : "unavailable")}</code></p>
    {changes.baseline.warning && <p className="workspace-change-warning">{changes.baseline.warning}</p>}
  </>;
}

function SubmoduleDetails({ changes, collapsed }: { changes: WorkspaceChangeInspection; collapsed: boolean }) {
  const content = <>
    {collapsed && changes.repository?.comparison && <StartingPoint changes={changes} />}
    <p className="creation-note">Submodules compare starting and current versions. Edits later reverted may not appear.</p>
    <div className="workspace-change-table"><table>
      <thead><tr><th scope="col">Submodule / this workspace</th><th scope="col">Current state</th></tr></thead>
      <tbody>{changes.submodules.map((sub) => <tr key={sub.path}>
        <td><strong className="selectable">{sub.path}</strong><span className={`workspace-change-label ${sub.activity === "unchanged" ? "" : "has-changes"}`}>{submoduleActivityLabel(sub.activity)}</span></td>
        <td><p>{submoduleStateLabel(sub)}</p><p className="creation-note selectable"><code>{sub.startCommit?.slice(0, 12) ?? "unknown / absent"}</code> → <code>{sub.currentCommit?.slice(0, 12) ?? "unknown / absent"}</code></p>
          {sub.recordedCommit && sub.recordedCommit !== sub.currentCommit && <p className="creation-note selectable">Parent index: <code>{sub.recordedCommit.slice(0, 12)}</code></p>}
          {sub.warning && <p className="workspace-change-warning">{sub.warning}</p>}
          {Boolean(sub.files?.length || sub.commits?.length) && <details><summary>Files and commits</summary>
            {Boolean(sub.files?.length) && <><p>Files with changes</p><ul>{sub.files!.map((file) => <li key={file} className="selectable">{file}</li>)}</ul></>}
            {Boolean(sub.commits?.length) && <><p>Commits since starting point</p><ul>{sub.commits!.map((commit) => <li key={commit.hash} className="commit-row selectable"><code>{commit.hash.slice(0, 12)}</code><span className="commit-subject" title={commit.subject}>{commit.subject}</span></li>)}</ul></>}
            {sub.detailsTruncated && <p className="creation-note">Details truncated; warnings and totals still apply.</p>}
          </details>}
        </td>
      </tr>)}</tbody>
    </table></div>
  </>;
  if (!collapsed) return content;

  const changed = changes.submodules.filter((sub) =>
    sub.hasUncommittedChanges || sub.hasUntrackedFiles ||
    (sub.activity && sub.activity !== "unknown" && sub.activity !== "unchanged")
  ).length;
  return <details className="finish-submodules">
    <summary>Submodules ({changes.submodules.length}){changed > 0 &&
      <span className="workspace-change-warning"> · {changed} changed · Expand to review</span>}
    </summary>
    {content}
  </details>;
}
