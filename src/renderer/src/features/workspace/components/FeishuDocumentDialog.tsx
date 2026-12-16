import { useEffect, useMemo, useState } from "react";
import { BookOpen, ChevronRight, FileText, Folder, LoaderCircle, Search, X } from "lucide-react";
import type { AppSnapshot, Workspace } from "@/shared/domain";
import type { FeishuDocumentFetchResult, FeishuWikiNode, FeishuWikiSpace } from "@/shared/workspace-markdown";
import { toast } from "sonner";
import { Field, Modal } from "./Modal";

export function FeishuDocumentDialog({ workspace, snapshot, onClose }: { workspace: Workspace; snapshot: AppSnapshot; onClose(): void }): React.ReactNode {
  const [spaces, setSpaces] = useState<FeishuWikiSpace[]>([]);
  const [spaceId, setSpaceId] = useState("");
  const [path, setPath] = useState<FeishuWikiNode[]>([]);
  const [nodes, setNodes] = useState<FeishuWikiNode[]>([]);
  const [pageToken, setPageToken] = useState<string | undefined>();
  const [hasMore, setHasMore] = useState(false);
  const [selected, setSelected] = useState<FeishuWikiNode[]>([]);
  const [query, setQuery] = useState("");
  const [request, setRequest] = useState("阅读选中的飞书文档，根据内容完成我的任务，并注明文档来源。");
  const [terminalId, setTerminalId] = useState("");
  const [loadingSpaces, setLoadingSpaces] = useState(true);
  const [loadingNodes, setLoadingNodes] = useState(false);
  const [sending, setSending] = useState(false);
  const [fetchProgress, setFetchProgress] = useState("");
  const [directoryError, setDirectoryError] = useState("");
  const [sendError, setSendError] = useState("");

  const runningSessions = useMemo(() => snapshot.sessions.filter((item) => item.workspaceId === workspace.id && item.status === "running"), [snapshot.sessions, workspace.id]);
  const codexIds = useMemo(() => {
    const recorded = (snapshot.runningCodexSessions ?? []).map((item) => item.terminalId);
    const detected = (snapshot.terminalPrograms ?? []).filter((item) => item.programs.some((program) => /(^|\/)codex(?:\s|$)/i.test(program))).map((item) => item.sessionId);
    return new Set([...recorded, ...detected]);
  }, [snapshot.runningCodexSessions, snapshot.terminalPrograms]);
  const selectedTerminalId = terminalId || [...codexIds].find((id) => runningSessions.some((session) => session.id === id)) || runningSessions[0]?.id || "";
  const visibleNodes = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return nodes.filter((node) => (["docx", "doc"].includes(node.objType.toLowerCase()) || node.hasChild)
      && (!needle || node.title.toLocaleLowerCase().includes(needle)));
  }, [nodes, query]);

  useEffect(() => {
    let active = true;
    setLoadingSpaces(true); setDirectoryError("");
    void window.desktop.listFeishuWikiSpaces().then((result) => {
      if (!active) return;
      setSpaces(result);
      setSpaceId((current) => current || result.find((space) => space.spaceId !== "my_library")?.spaceId || result[0]?.spaceId || "");
    }).catch((cause) => { if (active) setDirectoryError(cause instanceof Error ? cause.message : String(cause)); })
      .finally(() => { if (active) setLoadingSpaces(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!spaceId) return;
    let active = true;
    setLoadingNodes(true); setDirectoryError(""); setNodes([]); setPageToken(undefined); setHasMore(false);
    void window.desktop.listFeishuWikiNodes({ spaceId, parentNodeToken: path.at(-1)?.nodeToken }).then((page) => {
      if (!active) return;
      setNodes(page.nodes); setPageToken(page.pageToken); setHasMore(page.hasMore);
    }).catch((cause) => { if (active) setDirectoryError(cause instanceof Error ? cause.message : String(cause)); })
      .finally(() => { if (active) setLoadingNodes(false); });
    return () => { active = false; };
  }, [spaceId, path]);

  const loadMore = async (): Promise<void> => {
    if (!spaceId || !pageToken || loadingNodes) return;
    setLoadingNodes(true); setDirectoryError("");
    try {
      const page = await window.desktop.listFeishuWikiNodes({ spaceId, parentNodeToken: path.at(-1)?.nodeToken, pageToken });
      setNodes((current) => [...current, ...page.nodes]); setPageToken(page.pageToken); setHasMore(page.hasMore);
    } catch (cause) { setDirectoryError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setLoadingNodes(false); }
  };

  const send = async (): Promise<void> => {
    if (!selected.length || !selectedTerminalId || !request.trim()) return;
    setSending(true); setSendError("");
    try {
      const documents: FeishuDocumentFetchResult[] = [];
      for (const [index, node] of selected.entries()) {
        setFetchProgress(`正在读取文档 ${index + 1}/${selected.length}…`);
        documents.push(await window.desktop.fetchFeishuWikiDocument({ nodeToken: node.nodeToken, title: node.title }));
      }
      setFetchProgress("正在暂存并发送给 Codex…");
      const staged = await window.desktop.sendFeishuDocumentToCodex({
        workspaceId: workspace.id, terminalId: selectedTerminalId, documents, request: request.trim()
      });
      toast.success(`${documents.length} 篇飞书文档已暂存并发送给 Codex`);
      onClose();
      void staged;
    } catch (cause) { setSendError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setSending(false); setFetchProgress(""); }
  };

  const toggleSelected = (node: FeishuWikiNode): void => setSelected((current) => {
    if (current.some((item) => item.nodeToken === node.nodeToken)) return current.filter((item) => item.nodeToken !== node.nodeToken);
    if (current.length >= 10) { toast.error("一次最多选择 10 篇文档。"); return current; }
    return [...current, node];
  });

  const currentSpace = spaces.find((space) => space.spaceId === spaceId)?.name ?? "知识库";

  return <Modal className="feishu-document-dialog" open title="获取飞书文档" description="选择知识库中的文档，读取后暂存到当前工作区的 Codex 服务器，并自动发送临时文件路径。" busy={sending} onClose={onClose} onSubmit={(event) => { event.preventDefault(); void send(); }} footer={<>
    <span className="experiment-selection-count">已选 {selected.length} / 10 篇文档</span>
    <button type="button" className="button" disabled={sending} onClick={onClose}>关闭</button>
    <button type="submit" className="button primary" disabled={sending || !selected.length || !selectedTerminalId || !request.trim()}>{sending ? (fetchProgress || "读取并发送中…") : "获取并发送给 Codex"}</button>
  </>}>
    <div className="feishu-document-toolbar">
      <label className="feishu-document-space"><span>知识库</span><select value={spaceId} disabled={loadingSpaces || sending || !spaces.length} onChange={(event) => { setSpaceId(event.target.value); setPath([]); setSelected([]); }}>
        {loadingSpaces && <option value="">正在读取知识库…</option>}
        {!loadingSpaces && !spaces.length && <option value="">没有可访问的知识库</option>}
        {spaces.map((space) => <option key={space.spaceId} value={space.spaceId}>{space.name}</option>)}
      </select></label>
      <div className="feishu-document-search"><Search size={14} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="筛选当前目录" aria-label="筛选当前目录" /></div>
    </div>
    <div className="feishu-document-location"><BookOpen size={14} /><button type="button" onClick={() => setPath([])}>{currentSpace}</button>{path.map((node, index) => <span key={node.nodeToken}><ChevronRight size={13} /><button type="button" onClick={() => setPath((current) => current.slice(0, index + 1))}>{node.title}</button></span>)}</div>
    <div className="feishu-document-list" aria-busy={loadingNodes}>
      {loadingNodes && !nodes.length ? <div className="experiment-results-state"><LoaderCircle size={18} className="spinning" /> 正在读取目录…</div> : directoryError ? <div className="experiment-results-error" role="alert"><strong>无法读取飞书知识库</strong><span>{directoryError}</span></div> : !visibleNodes.length ? <div className="experiment-results-state">当前目录没有匹配的文档或子目录。</div> : visibleNodes.map((node) => {
        const isDocument = ["docx", "doc"].includes(node.objType.toLowerCase());
        const isSelected = selected.some((item) => item.nodeToken === node.nodeToken);
        return <div key={node.nodeToken} className={`feishu-document-row ${isSelected ? "selected" : ""}`}>
          {isDocument ? <label className="feishu-document-select"><input type="checkbox" checked={isSelected} disabled={sending} onChange={() => toggleSelected(node)} /><FileText size={16} /><span title={node.title}>{node.title}</span><small>{node.objType}</small></label> : <button type="button" className="feishu-document-select" disabled={sending} onClick={() => { setPath((current) => [...current, node]); setQuery(""); }}><Folder size={16} /><span title={node.title}>{node.title}</span><small>打开目录</small></button>}
          {isDocument && node.hasChild && <button type="button" className="feishu-document-open" title="浏览此节点的子项" disabled={sending} onClick={() => { setPath((current) => [...current, node]); setQuery(""); }}><ChevronRight size={15} /></button>}
        </div>;
      })}
      {hasMore && <button className="markdown-wiki-more" type="button" disabled={loadingNodes || sending} onClick={() => void loadMore()}>{loadingNodes ? "正在读取…" : "加载更多"}</button>}
    </div>
    {!!selected.length && <div className="feishu-document-selected" aria-label="已选文档"><strong>已选文档</strong>{selected.map((node) => <span key={node.nodeToken} title={node.title}>{node.title}<button type="button" aria-label={`移除 ${node.title}`} disabled={sending} onClick={() => toggleSelected(node)}><X size={12} /></button></span>)}</div>}
    {sendError && <p className="field-error selectable" role="alert">{sendError}</p>}
    {runningSessions.length ? <label className="feishu-document-target"><span>发送到</span><select value={selectedTerminalId} onChange={(event) => setTerminalId(event.target.value)}>{runningSessions.map((session) => <option key={session.id} value={session.id}>{codexIds.has(session.id) ? "Codex · " : "终端 · "}{session.name}</option>)}</select></label> : <p className="experiment-no-codex">当前工作区没有运行中的终端，请先启动远程 Codex。</p>}
    <Field label="给 Codex 的任务"><textarea className="experiment-task" value={request} onChange={(event) => setRequest(event.target.value)} maxLength={4000} rows={2} /></Field>
    <p className="experiment-results-footnote">文档以 Markdown 只读读取，临时 JSON 存放在 Codex 所在服务器的权限受限缓存目录，5 天后自动删除；不会修改飞书原文。</p>
  </Modal>;
}
