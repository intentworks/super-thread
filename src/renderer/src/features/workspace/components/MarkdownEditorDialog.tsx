import MarkdownIt from "markdown-it";
import { FileUp, Save, ExternalLink } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import type { Workspace } from "@/shared/domain";
import type { FeishuWikiNode, FeishuWikiSpace } from "@/shared/workspace-markdown";
import { Modal } from "./Modal";

const markdown = new MarkdownIt({ html: false, linkify: true, breaks: false });

export function MarkdownEditorDialog({ workspace, path, onClose }: { workspace: Workspace; path: string; onClose(): void }): React.ReactNode {
  const [content, setContent] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [hash, setHash] = useState("");
  const [busy, setBusy] = useState(true);
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState("");
  const [mode, setMode] = useState<"create" | "update">("create");
  const [target, setTarget] = useState("");
  const [spaces, setSpaces] = useState<FeishuWikiSpace[]>([]);
  const [spaceId, setSpaceId] = useState("");
  const [wikiPath, setWikiPath] = useState<FeishuWikiNode[]>([]);
  const [wikiNodes, setWikiNodes] = useState<FeishuWikiNode[]>([]);
  const [spacesLoading, setSpacesLoading] = useState(false);
  const [nodesLoading, setNodesLoading] = useState(false);
  const [nodesHasMore, setNodesHasMore] = useState(false);
  const [nodesPageToken, setNodesPageToken] = useState<string | undefined>();
  const [destinationError, setDestinationError] = useState("");
  const [title, setTitle] = useState(path.split("/").at(-1)?.replace(/\.(md|markdown)$/i, "") ?? "Untitled");
  const dirty = content !== savedContent;
  const preview = useMemo(() => ({ __html: markdown.render(content) }), [content]);

  useEffect(() => {
    let active = true;
    void window.desktop.readWorkspaceMarkdown({ workspaceId: workspace.id, path }).then((document) => {
      if (!active) return;
      setContent(document.content); setSavedContent(document.content); setHash(document.hash);
      const firstHeading = document.content.match(/^#\s+(.+)\s*$/m)?.[1];
      if (firstHeading) setTitle(firstHeading.trim());
    }).catch((cause) => { if (active) setError(String(cause)); }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [workspace.id, path]);

  useEffect(() => {
    if (mode !== "create" || spaces.length) return;
    let active = true;
    setSpacesLoading(true); setDestinationError("");
    void window.desktop.listFeishuWikiSpaces().then((result) => {
      if (!active) return;
      setSpaces(result);
      setSpaceId((current) => current || result[0]?.spaceId || "");
    }).catch((cause) => {
      if (active) setDestinationError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => { if (active) setSpacesLoading(false); });
    return () => { active = false; };
  }, [mode, spaces.length]);

  useEffect(() => {
    if (mode !== "create" || !spaceId) return;
    let active = true;
    setNodesLoading(true); setDestinationError(""); setWikiNodes([]); setNodesPageToken(undefined); setNodesHasMore(false);
    void window.desktop.listFeishuWikiNodes({ spaceId, parentNodeToken: wikiPath.at(-1)?.nodeToken }).then((page) => {
      if (!active) return;
      setWikiNodes(page.nodes); setNodesPageToken(page.pageToken); setNodesHasMore(page.hasMore);
    }).catch((cause) => {
      if (active) setDestinationError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => { if (active) setNodesLoading(false); });
    return () => { active = false; };
  }, [mode, spaceId, wikiPath]);

  const save = async (): Promise<boolean> => {
    if (!dirty) return true;
    setBusy(true); setError("");
    try {
      const result = await window.desktop.saveWorkspaceMarkdown({ workspaceId: workspace.id, path, content, expectedHash: hash });
      setHash(result.hash); setSavedContent(content); toast.success("Saved to the workspace."); return true;
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); return false; }
    finally { setBusy(false); }
  };

  const publish = async (): Promise<void> => {
    if (mode === "update" && !target.trim()) { setError("Enter the Feishu document URL or token."); return; }
    if (mode === "create" && !spaceId) { setError("Choose a Wiki space first."); return; }
    setPublishing(true); setError("");
    try {
      if (!await save()) return;
      const result = await window.desktop.publishWorkspaceMarkdown({
        mode, title: title.trim(), content,
        ...(mode === "create" ? { spaceId, ...(wikiPath.at(-1) ? { parentNodeToken: wikiPath.at(-1)!.nodeToken } : {}) } : { target: target.trim() })
      });
      setTarget(result.url); setMode("update");
      toast.success("Synced to Feishu.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setPublishing(false); }
  };

  const loadMoreNodes = async (): Promise<void> => {
    if (!spaceId || !nodesPageToken || nodesLoading) return;
    setNodesLoading(true); setDestinationError("");
    try {
      const page = await window.desktop.listFeishuWikiNodes({ spaceId, parentNodeToken: wikiPath.at(-1)?.nodeToken, pageToken: nodesPageToken });
      setWikiNodes((current) => [...current, ...page.nodes]); setNodesPageToken(page.pageToken); setNodesHasMore(page.hasMore);
    } catch (cause) { setDestinationError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setNodesLoading(false); }
  };

  return <Modal open title={path.split("/").at(-1) ?? "Markdown"} description={`${workspace.name} · ${path}`} busy={busy || publishing} onClose={() => { if (!dirty || window.confirm("Discard unsaved Markdown changes?")) onClose(); }}
    onSubmit={(event) => { event.preventDefault(); }}
    footer={<>
      <button type="button" className="button" disabled={busy || publishing || !dirty} onClick={() => void save()}><Save size={14} /> Save to server</button>
      <button type="button" className="button primary" disabled={busy || publishing || !content.trim() || !title.trim()} onClick={() => void publish()}><FileUp size={14} />{publishing ? "Syncing…" : "Sync to Feishu"}</button>
    </>}>
    {error && <p className="field-error selectable" role="alert">{error}</p>}
    <div className="markdown-editor-controls">
      <label>Feishu action <select value={mode} onChange={(event) => setMode(event.target.value as "create" | "update")} disabled={publishing}><option value="create">Create in Wiki</option><option value="update">Replace document content</option></select></label>
      <label>Document title <input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} /></label>
      {mode === "create" ? <div className="markdown-wiki-destination">
        <label>Knowledge Base<select aria-label="Knowledge Base" value={spaceId} disabled={spacesLoading || publishing || !spaces.length} onChange={(event) => { setSpaceId(event.target.value); setWikiPath([]); }}>
          {spacesLoading && <option value="">Loading knowledge bases…</option>}
          {!spacesLoading && !spaces.length && <option value="">No accessible knowledge bases</option>}
          {spaces.map((space) => <option key={space.spaceId} value={space.spaceId}>{space.name}</option>)}
        </select></label>
        <div className="markdown-wiki-location">
          <span className="markdown-wiki-location-label">Publish location</span>
          <div className="markdown-wiki-breadcrumb">{spaces.find((space) => space.spaceId === spaceId)?.name ?? "Choose a knowledge base"}{wikiPath.map((node) => <span key={node.nodeToken}> / {node.title}</span>)}</div>
          <div className="markdown-wiki-browser">
            <button type="button" className="button" disabled={!wikiPath.length || nodesLoading || publishing} onClick={() => setWikiPath((current) => current.slice(0, -1))}>Parent folder</button>
            <select aria-label="Browse Wiki folders" value="" disabled={!spaceId || nodesLoading || publishing} onChange={(event) => {
              const node = wikiNodes.find((item) => item.nodeToken === event.target.value);
              if (node) setWikiPath((current) => [...current, node]);
            }}>
              <option value="">{nodesLoading ? "Loading folders…" : "Choose a folder to open…"}</option>
              {wikiNodes.map((node) => <option key={node.nodeToken} value={node.nodeToken}>{node.title}</option>)}
            </select>
          </div>
          {nodesHasMore && <button type="button" className="markdown-wiki-more" disabled={nodesLoading || publishing} onClick={() => void loadMoreNodes()}>{nodesLoading ? "Loading…" : "Load more folders"}</button>}
          <p className="markdown-wiki-hint">The new document will be created inside the location shown above. Choose the root to publish at the top level.</p>
          {destinationError && <p className="field-error selectable" role="alert">{destinationError}</p>}
        </div>
      </div> : <label>Feishu document URL or token<input value={target} onChange={(event) => setTarget(event.target.value)} placeholder="Feishu document link" /></label>}
    </div>
    {mode === "update" && <p className="markdown-editor-warning">This replaces the document body with the Markdown draft. Existing rich blocks, comments, and unsupported content may not be preserved.</p>}
    {busy && !content ? <p className="file-picker-status">Loading Markdown…</p> : <div className="markdown-editor-layout">
      <textarea className="markdown-editor-source" aria-label="Markdown source" value={content} onChange={(event) => setContent(event.target.value)} spellCheck={false} />
      <article className="markdown-editor-preview" aria-label="Markdown preview" dangerouslySetInnerHTML={preview} />
    </div>}
    {target.startsWith("https://") && mode === "update" && <button className="markdown-editor-link" type="button" onClick={() => void window.desktop.openDocumentLink(target)}><ExternalLink size={13} /> Open Feishu target</button>}
  </Modal>;
}
