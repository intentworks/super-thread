import { ChevronUp, Folder, FolderOpen, RefreshCw } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { DirectoryListing } from "@/shared/domain";
import { desktopError } from "../desktop-error";

export function DirectoryField({ value, onChange, remote, deviceId, placeholder }: { value: string; onChange(value: string): void; remote?: boolean; deviceId?: string; placeholder: string }): ReactNode {
  const [open, setOpen] = useState(false);
  const [listing, setListing] = useState<DirectoryListing | null>(null);
  const [loading, setLoading] = useState(false);
  const [browseError, setBrowseError] = useState("");
  const load = async (path?: string): Promise<void> => {
    if (!remote || !deviceId) return;
    setLoading(true); setBrowseError("");
    try {
      const next = await window.desktop.browseDirectory({ deviceId, path: path || value || undefined });
      setListing(next);
      onChange(next.path);
      setOpen(true);
    } catch (error) {
      const reason = desktopError(error);
      setBrowseError(reason);
      toast.error(reason);
    } finally { setLoading(false); }
  };
  return (
    <div className="directory-field">
      <div className="path-control">
        <input value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} required />
        {remote
          ? <button type="button" className="icon-button" title="Browse remote folders" disabled={!deviceId || loading} onClick={() => void load(value)}>{loading ? <RefreshCw className="spinning" size={15} /> : <FolderOpen size={16} />}</button>
          : <button type="button" className="icon-button" title="Choose folder" onClick={async () => { const path = await window.desktop.selectDirectory(); if (path) onChange(path); }}><FolderOpen size={16} /></button>}
      </div>
      {remote && open && <div className="directory-browser">
        <div className="directory-browser-bar">
          <button type="button" className="icon-button" title="Parent folder" disabled={loading || !listing?.parentPath} onClick={() => void load(listing?.parentPath || undefined)}><ChevronUp size={15} /></button>
          <code className="selectable">{listing?.path || value || "~"}</code>
          <button type="button" className="icon-button" title="Refresh" disabled={loading} onClick={() => void load(listing?.path || value)}><RefreshCw className={loading ? "spinning" : ""} size={15} /></button>
        </div>
        {browseError && <div className="directory-error">{browseError}</div>}
        <div className="directory-list">
          {listing?.entries.map((entry) => <button type="button" key={entry.path} onClick={() => void load(entry.path)}><Folder size={14} /><span>{entry.name}</span></button>)}
          {listing && listing.entries.length === 0 && <span className="directory-empty">No child folders</span>}
        </div>
        <div className="directory-browser-footer">
          <button type="button" className="button" onClick={() => setOpen(false)}>Close</button>
          <button type="button" className="button primary" disabled={!listing} onClick={() => { if (listing) onChange(listing.path); setOpen(false); }}>Choose This Folder</button>
        </div>
      </div>}
    </div>
  );
}
