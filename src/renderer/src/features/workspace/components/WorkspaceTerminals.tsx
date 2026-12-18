import { memo, type ReactNode } from "react";
import type { AppSnapshot, Workspace } from "@/shared/domain";
import { TerminalPane } from "./TerminalPane";
import { WorkspaceDocumentLayout } from "./WorkspaceDocumentLayout";

// Keep ready panes mounted across page changes so terminal buffers, selection and pending tabs survive.
export const WorkspaceTerminals = memo(function WorkspaceTerminals({ snapshot, active }: {
  snapshot: AppSnapshot;
  active?: Workspace;
}): ReactNode {
  return (
    <WorkspaceDocumentLayout snapshot={snapshot} workspace={active}>
      <div className={`workspace-terminal-stack ${active ? "active" : ""}`}>
        {snapshot.workspaces.filter(workspace => workspace.status === "ready").map(workspace => {
          const visible = workspace.id === active?.id;
          return (
            <div key={workspace.id} className={`workspace-terminal-view ${visible ? "active" : ""}`} aria-hidden={!visible}>
              <TerminalPane snapshot={snapshot} workspace={workspace} visible={visible} />
            </div>
          );
        })}
      </div>
    </WorkspaceDocumentLayout>
  );
});
