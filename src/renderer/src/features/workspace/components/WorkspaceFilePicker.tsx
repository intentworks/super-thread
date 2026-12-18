import { ArrowUp, FileText, Folder, LoaderCircle, RotateCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Workspace, WorkspaceFileEntry, WorkspaceFileFilter, WorkspaceFileLocation } from "@/shared/domain";
import { desktopError } from "../desktop-error";

const fileFilters = [
  { value: "preview", label: "Previewable files" },
  { value: "all", label: "All files" }
] as const;

export function WorkspaceFilePicker({
  workspace, initialDirectory = "", initialFilter, showFilter = false, selectedFile, selectedFiles, disabled, onBrowse, onDirectory, onFile
}: {
  workspace: Workspace;
  initialDirectory?: string;
  initialFilter: WorkspaceFileFilter;
  showFilter?: boolean;
  selectedFile?: WorkspaceFileEntry;
  selectedFiles?: ReadonlySet<string>;
  disabled?: boolean;
  onBrowse?(): void;
  onDirectory?(location: WorkspaceFileLocation): void;
  onFile(entry: WorkspaceFileEntry): void;
}): React.ReactNode {
  const [filter, setFilter] = useState(initialFilter);
  const [listing, setListing] = useState<{ location: WorkspaceFileLocation; filter: WorkspaceFileFilter }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const pendingPath = useRef<string | undefined>(undefined);
  const location = listing?.location;
  const entries = listing?.filter === filter ? location?.entries : undefined;
  const visit = async (path: string, nextFilter = filter): Promise<void> => {
    const current = ++generation.current;
    pendingPath.current = path;
    setBusy(true);
    setError("");
    onBrowse?.();
    try {
      const result = await window.desktop.browseWorkspaceFiles({ workspaceId: workspace.id, path, filter: nextFilter });
      if (current !== generation.current) return;
      if (result.kind !== "directory") throw new Error("Select a directory.");
      setListing({ location: result, filter: nextFilter });
      onDirectory?.(result);
    } catch (cause) {
      if (current === generation.current) setError(desktopError(cause));
    } finally {
      if (current === generation.current) {
        pendingPath.current = undefined;
        setBusy(false);
      }
    }
  };
  useEffect(() => {
    setFilter(initialFilter);
    setListing(undefined);
    void visit(initialDirectory, initialFilter);
    return () => { generation.current++; };
  }, [workspace.id, initialDirectory, initialFilter]);
  const unavailable = busy || disabled;
  const segments = location?.path === "." ? [] : location?.path.split("/") ?? [];
  return <>
    {showFilter && <div className="segmented file-picker-filter" role="group" aria-label="File types">
      {fileFilters.map(({ value, label }) => <button key={value} type="button" className={value === filter ? "active" : ""}
        disabled={disabled} aria-pressed={value === filter} onClick={() => {
          if (value === filter) return;
          setFilter(value);
          void visit(pendingPath.current ?? location?.path ?? initialDirectory, value);
        }}>{label}</button>)}
    </div>}
    <div className="file-picker-path"><input aria-label="Workspace file path" value={location?.path ?? (initialDirectory || ".")} readOnly spellCheck={false} /><button type="button" className="icon-button" aria-label="Refresh directory" disabled={unavailable} onClick={() => void visit(location?.path ?? initialDirectory)}><RotateCw size={15} /></button></div>
    <nav className="file-picker-breadcrumbs" aria-label="File location">
      <button type="button" disabled={unavailable} title={workspace.path} onClick={() => void visit("")}>{workspace.name}</button>
      {segments.map((segment, index) => <span key={index}> / <button type="button" disabled={unavailable} onClick={() => void visit(segments.slice(0, index + 1).join("/"))}>{segment}</button></span>)}
    </nav>
    {error && <p className="field-error selectable" role="alert">{error}</p>}
    <div className="file-picker-list" aria-busy={busy}>
      {location?.parentPath != null && <button type="button" className="file-picker-entry" disabled={unavailable} onClick={() => void visit(location.parentPath!)}><ArrowUp size={16} /><span>Parent directory</span></button>}
      {entries?.map((entry) => <button type="button" className="file-picker-entry" key={`${entry.path}:${entry.name}`} disabled={unavailable} title={entry.name}
        aria-pressed={entry.kind === "file" ? selectedFiles?.has(entry.path) ?? (selectedFile?.path === entry.path && selectedFile.name === entry.name) : undefined}
        onClick={() => {
          if (entry.kind === "directory") void visit(entry.path);
          else { setError(""); onFile(entry); }
        }}>
        {entry.kind === "directory" ? <Folder size={16} /> : <FileText size={16} />}<span>{entry.name}</span>
      </button>)}
      {busy && <div className="file-picker-status"><LoaderCircle size={16} className="spinning" /> Loading files…</div>}
      {!busy && entries?.length === 0 && <p className="file-picker-status">{filter === "all" ? "This directory is empty." : "No matching files in this directory."}</p>}
    </div>
  </>;
}
