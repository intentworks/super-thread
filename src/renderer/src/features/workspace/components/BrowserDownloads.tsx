import { Check, CircleAlert, Download, FolderSearch, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { BrowserDownload } from "@/shared/domain";

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

function DownloadRow({ entry }: { entry: BrowserDownload }): React.ReactNode {
  const [missing, setMissing] = useState(false);
  const { name, received, total, status } = entry;
  const active = status === "downloading";
  const complete = status === "completed";
  const Icon = active ? Download : complete ? Check : CircleAlert;
  return <div className="browser-download">
    <Icon size={14} aria-hidden />
    <bdi title={name}>{name}</bdi>
    {active ? <>
      <progress aria-label={name} value={total > 0 ? received : undefined} max={total > 0 ? total : 1} />
      <span>{total > 0 ? `${Math.min(100, Math.floor(received * 100 / total))}%` : size(received)}</span>
    </> : complete ? <>
      <span>{missing ? "File unavailable" : size(received)}</span>
      <button className="button" onClick={() => void window.desktop.revealBrowserDownload(entry.id).catch(() => setMissing(true))}>
        <FolderSearch size={14} /> Show in Finder
      </button>
    </> : <span role="alert">{status === "cancelled" ? "Cancelled" : "Download failed"}</span>}
  </div>;
}

export function BrowserDownloads(): React.ReactNode {
  const [entries, setEntries] = useState<BrowserDownload[]>([]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let disposed = false;
    let latest: string | undefined;
    const unsubscribe = window.desktop.onBrowserDownloadsChanged(next => {
      if (next[0]?.id !== latest) setOpen(true);
      latest = next[0]?.id;
      setEntries(next);
    });
    void window.desktop.browserDownloads().then(initial => {
      if (disposed || latest) return;
      latest = initial[0]?.id;
      setEntries(initial);
      setOpen(initial.some(entry => entry.status === "downloading"));
    });
    return () => { disposed = true; unsubscribe(); };
  }, []);
  if (!entries.length) return null;
  const active = entries.some(entry => entry.status === "downloading");
  return <>
    <button className="icon-button browser-download-toggle" title="Downloads" aria-label="Downloads"
      aria-expanded={open} data-active={active} onClick={() => setOpen(!open)}>
      {open ? <X size={15} /> : <Download size={15} />}
    </button>
    {open && <section className="browser-downloads no-drag" aria-label="Downloads">
      {entries.map(entry => <DownloadRow key={entry.id} entry={entry} />)}
    </section>}
  </>;
}
