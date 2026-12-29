import { openConfiguration } from "./ThreadEnvironment";
import { useQueryClient } from "@tanstack/react-query";
import { FolderGit2, GitBranch, HardDrive, Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import type { AppSnapshot, Project } from "@/shared/domain";
import { projectBaseBranchSchema } from "@/shared/contract";
import { projectCodeError } from "@/shared/project-code";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { Field, Modal } from "./Modal";
import { SidebarReopenButton } from "../../../workbench/WorkbenchFrame";

const cleanError = (error: unknown): string => error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': /, "") : String(error);

export function ProjectList({ snapshot }: { snapshot: AppSnapshot }): React.ReactNode {
  const client = useQueryClient();
  const openDialog = useWorkbenchStore((state) => state.openDialog);
  const openSetupProject = useWorkbenchStore((state) => state.openSetupProject);
  const setProjectFilter = useWorkbenchStore((state) => state.setProjectFilter);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const editing = snapshot.projects.find((project) => project.id === editingId);

  const remove = async (project: Project): Promise<void> => {
    const workspaceCount = snapshot.workspaces.filter((workspace) => workspace.projectId === project.id).length;
    if (workspaceCount > 0) return;
    if (!confirm(`Delete the project “${project.name}” from SuperThread?\n\nIts checkout records will be removed, but project files on your devices will not be deleted.`)) return;
    setBusyId(project.id);
    try {
      await window.desktop.deleteProject(project.id);
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      toast.success(`${project.name} deleted`);
    } catch (error) { toast.error(cleanError(error)); }
    finally { setBusyId(null); }
  };

  return (
    <main className="project-page">
      <header className="project-page-header drag">
        <SidebarReopenButton />
        <div><h1>Projects</h1><p>Manage project directories across your devices. Git is optional.</p></div>
        <button className="button primary no-drag" onClick={() => openDialog("project")}><Plus size={14} /> Add Project</button>
      </header>
      <section className="project-page-body no-drag">
        <div className="project-summary"><span><strong>{snapshot.projects.length}</strong> projects</span><span><strong>{snapshot.checkouts.length}</strong> checkouts</span><span><strong>{snapshot.workspaces.length}</strong> workspaces</span></div>
        <div className="project-cards">
          {snapshot.projects.length === 0 && <div className="project-list-empty"><FolderGit2 size={28} /><h2>No projects yet</h2><p>Add an existing folder or clone a Git repository onto a local or remote device.</p><button className="button primary" onClick={() => openDialog("project")}><Plus size={14} /> Add Project</button></div>}
          {snapshot.projects.map((project) => {
            const checkouts = snapshot.checkouts.filter((checkout) => checkout.projectId === project.id);
            const workspaces = snapshot.workspaces.filter((workspace) => workspace.projectId === project.id);
            const checkoutDevices = checkouts.map((checkout) => snapshot.devices.find((device) => device.id === checkout.deviceId)?.name).filter(Boolean);
            const locations = checkouts.map((checkout) => `${snapshot.devices.find((device) => device.id === checkout.deviceId)?.name ?? "Device"}: ${checkout.path}`).join(" · ");
            const busy = busyId === project.id;
            const planned = snapshot.workThreads.filter(t => t.environment?.workspaces.some(e => e.configuration.projectId === project.id));
            const missingDevice = snapshot.devices.find((device) => !checkouts.some((checkout) => checkout.deviceId === device.id));
            return (
              <article className="project-card" key={project.id}>
                <div className="project-card-icon"><FolderGit2 size={19} /></div>
                <div className="project-card-content">
                  <div className="project-card-title"><strong>{project.name}</strong><span title={`Project code: ${project.code}`}>{project.code}</span>{project.baseBranch ? <span title={project.baseBranch}>Changes · {project.baseBranch}</span> : project.defaultBranch && <span>{project.defaultBranch}</span>}</div>
                  {planned.map(t => <button key={t.id} className="button" disabled={!!t.provisioning && !t.provisioning.error} onClick={() => openConfiguration(t.id)}>Planned · {t.name}</button>)}
                  <code title={locations || project.repositoryUrl}>{locations || project.repositoryUrl}</code>
                  <div className="project-usage"><span><HardDrive size={12} /> {checkouts.length} {checkouts.length === 1 ? "checkout" : "checkouts"}{checkoutDevices.length > 0 ? ` · ${checkoutDevices.join(", ")}` : ""}</span><span><GitBranch size={12} /> {workspaces.length} {workspaces.length === 1 ? "workspace" : "workspaces"}</span></div>
                </div>
                <div className="project-card-actions">
                  {missingDevice && <button className="button" disabled={busy} onClick={() => openSetupProject(project.id, missingDevice.id)}><Plus size={14} /> Set up device</button>}
                  {workspaces.length > 0 && <button className="button" disabled={busy} onClick={() => setProjectFilter(project.id)}>View workspaces</button>}
                  <button className="icon-button" disabled={busy} title="Edit project" onClick={() => setEditingId(project.id)}><Pencil size={14} /></button>
                  <button className="icon-button danger-button" disabled={busy || workspaces.length > 0 || !!planned.length} title={planned.length ? "Remove planned workspaces first" : workspaces.length > 0 ? "Remove every workspace before deleting this project" : "Delete project"} onClick={() => void remove(project)}><Trash2 size={14} /></button>
                </div>
              </article>
            );
          })}
        </div>
      </section>
      <EditProjectDialog project={editing} projects={snapshot.projects} onClose={() => setEditingId(null)} />
    </main>
  );
}

function EditProjectDialog({ project, projects, onClose }: { project?: Project; projects: Project[]; onClose(): void }): React.ReactNode {
  const client = useQueryClient();
  const [name, setName] = useState("");
  const [baseBranch, setBaseBranch] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setName(project?.name ?? "");
    setCode(project?.code ?? "");
    setBaseBranch(project?.baseBranch ?? "");
  }, [project?.id, project?.name, project?.code, project?.baseBranch]);
  const branch = projectBaseBranchSchema.safeParse(baseBranch);
  const codeError = projectCodeError(code, projects, project?.id);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!project || !branch.success) return;
    setBusy(true);
    try {
      await window.desktop.updateProject({ id: project.id, name, code, baseBranch: branch.data });
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      toast.success(`${name.trim()} updated`);
      onClose();
    } catch (error) { toast.error(cleanError(error)); }
    finally { setBusy(false); }
  };

  return (
    <Modal open={Boolean(project)} title="Edit project" description="Project names can be reused. Code changes apply to new worktrees; existing workspace paths stay the same." busy={busy} submitDisabled={!name.trim() || Boolean(codeError) || !branch.success} submitLabel="Save Changes" onClose={onClose} onSubmit={submit}>
      <Field label="Project name"><input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} autoFocus /></Field>
      <Field label="Project code" hint="Required and unique across projects. Used as the folder name for new worktrees." error={codeError}><input value={code} disabled={busy} onChange={(event) => setCode(event.target.value)} required maxLength={80} /></Field>
      <Field label="Base branch" hint="Changes compares worktrees against this branch. Leave blank to use each worktree’s original base."
        error={branch.error?.issues[0]?.message}>
        <input value={baseBranch} disabled={busy} onChange={event => setBaseBranch(event.target.value)} maxLength={255} placeholder="e.g. main or origin/main" />
      </Field>
      {project?.repositoryUrl && <Field label="Git remote"><input value={project.repositoryUrl} readOnly /></Field>}
    </Modal>
  );
}
