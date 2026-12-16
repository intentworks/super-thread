import { useEffect, useMemo, useState } from "react";
import { Database, LoaderCircle, Search } from "lucide-react";
import type { AppSnapshot, Workspace } from "@/shared/domain";
import type { ExperimentResultRecord } from "@/shared/experiment-results";
import { toast } from "sonner";
import { Field, Modal } from "./Modal";

type Facet = { token: string; label: string };
type ResultSelection = { recordId: number; fileIndex: number; benchmarkIndex: number };
const displayField = (record: ExperimentResultRecord, field: string): string => {
  const value = record[field];
  if (value == null || value === "") return "—";
  if (typeof value === "string" || typeof value === "number") return String(value);
  return Array.isArray(value) ? value.map(String).join(", ") : "—";
};

const formatTimestamp = (value: unknown): string => {
  if (typeof value !== "string" || !value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.slice(0, 16).replace("T", " ");
  const pad = (part: number): string => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

const selectionFor = (record: ExperimentResultRecord): ResultSelection => ({
  recordId: record.__superthread_id,
  fileIndex: Number(record.__superthread_file_index ?? 0),
  benchmarkIndex: Number(record.__superthread_benchmark_index ?? 0)
});
const selectionKey = (record: ExperimentResultRecord): string => {
  const selection = selectionFor(record);
  return `${selection.recordId}:${selection.fileIndex}:${selection.benchmarkIndex}`;
};

function facetOptions(records: ExperimentResultRecord[], field: string, format: (value: unknown) => string = (value) => String(value ?? "")): Facet[] {
  const options = new Map<string, Facet>();
  for (const record of records) {
    const value = format(record[field]);
    if (!value || value === "—" || value.length > 180) continue;
    if (!options.has(value)) options.set(value, { token: value, label: value });
  }
  return [...options.values()].sort((a, b) => a.label.localeCompare(b.label, "zh-CN"));
}

export function ExperimentResultsDialog({ workspace, snapshot, onClose }: { workspace: Workspace; snapshot: AppSnapshot; onClose(): void }): React.ReactNode {
  const [records, setRecords] = useState<ExperimentResultRecord[]>([]);
  const [databasePath, setDatabasePath] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("");
  const [date, setDate] = useState("");
  const [params, setParams] = useState("");
  const [request, setRequest] = useState("根据选中的实验组、实验名称、参数集、模型、flexible acc 和时间撰写分析文档，并说明数据来源。");
  const [terminalId, setTerminalId] = useState("");
  const [sourceDeviceId, setSourceDeviceId] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);

  const remoteDevices = useMemo(() => snapshot.devices.filter((item) => item.type === "remote"), [snapshot.devices]);
  const preferredSourceDeviceId = remoteDevices.some((item) => item.id === workspace.deviceId) ? workspace.deviceId : remoteDevices[0]?.id ?? "";
  const selectedSourceDeviceId = sourceDeviceId || preferredSourceDeviceId;
  const sourceDeviceName = remoteDevices.find((item) => item.id === selectedSourceDeviceId)?.name ?? "选择远程服务器";
  const runningSessions = useMemo(() => snapshot.sessions.filter((item) => item.workspaceId === workspace.id && item.status === "running"), [snapshot.sessions, workspace.id]);
  const codexSessions = useMemo(() => {
    const recorded = (snapshot.runningCodexSessions ?? []).filter((item) => runningSessions.some((session) => session.id === item.terminalId)).map((item) => item.terminalId);
    const active = (snapshot.terminalPrograms ?? []).filter((item) => item.programs.some((program) => /(^|\/)codex(?:\s|$)/i.test(program))).map((item) => item.sessionId);
    return new Set([...recorded, ...active]);
  }, [runningSessions, snapshot.runningCodexSessions, snapshot.terminalPrograms]);
  const selectedTerminalId = terminalId || [...codexSessions][0] || runningSessions[0]?.id || "";
  const groupOptions = useMemo(() => facetOptions(records, "experiment_group"), [records]);
  const paramOptions = useMemo(() => facetOptions(records, "parameter_set"), [records]);
  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return records.filter((record) => {
      if ((group && displayField(record, "experiment_group") !== group)
        || (date && formatTimestamp(record.run_at).slice(0, 10) !== date)
        || (params && displayField(record, "parameter_set") !== params)) return false;
      const searchable = ["experiment_group", "experiment_name", "parameter_set", "model", "flexible_acc"]
        .map((field) => displayField(record, field)).join(" ");
      return !needle || searchable.toLocaleLowerCase().includes(needle);
    });
  }, [date, group, params, query, records]);

  useEffect(() => {
    let live = true;
    setLoading(true); setError("");
    if (!selectedSourceDeviceId) {
      setLoading(false);
      setError("请先在 SuperThread 中添加可通过 SSH 访问实验服务器的远程设备。");
      return () => { live = false; };
    }
    void window.desktop.listExperimentResults({ deviceId: selectedSourceDeviceId }).then((result) => {
      if (!live) return;
      setRecords(result.records);
      setDatabasePath(result.databasePath);
      setSelected([]);
    }).catch((cause) => {
      if (live) { setRecords([]); setDatabasePath(""); setError(cause instanceof Error ? cause.message : String(cause)); }
    }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [refresh, selectedSourceDeviceId]);

  const send = async (): Promise<void> => {
    if (!selectedTerminalId || !selected.length || !request.trim()) return;
    setSending(true); setError("");
    try {
      const workspaceDevice = snapshot.devices.find((device) => device.id === workspace.deviceId);
      const inspected = await window.desktop.inspectTerminalActivity({ scope: workspaceDevice?.type === "local" ? "local" : "remote" });
      const detectedCodex = inspected.some((item) => item.sessionId === selectedTerminalId && item.programs.some((program) => /(^|\/)codex(?:\s|$)/i.test(program)));
      if (!detectedCodex) {
        setError("所选终端没有运行 Codex，任务文本未发送。请先在该终端运行 codex，等它显示输入提示后再试。");
        return;
      }
      const selections = records.filter((record) => selected.includes(selectionKey(record))).map(selectionFor);
      const result = await window.desktop.sendExperimentResultsToCodex({ workspaceId: workspace.id, sourceDeviceId: selectedSourceDeviceId, terminalId: selectedTerminalId, selections, request: request.trim() });
      toast.success(`${result.recordCount} 条实验结果已发送给 Codex`);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { setSending(false); }
  };

  const setFacet = (setter: (value: string) => void, value: string): void => setter(value);
  const toggleSelection = (key: string): void => setSelected((current) => {
    if (current.includes(key)) return current.filter((item) => item !== key);
    if (current.length >= 100) { toast.error("一次最多发送 100 条实验结果。"); return current; }
    return [...current, key];
  });
  const allVisibleSelected = visible.length > 0 && visible.every((record) => selected.includes(selectionKey(record)));

  return <Modal className="experiment-results-dialog" open title="实验结果" description="只读查看服务器实验数据；筛选并选择结果后直接发送给 Codex。" busy={sending} onClose={onClose} onSubmit={(event) => { event.preventDefault(); void send(); }} footer={<>
    <span className="experiment-selection-count">已选 {selected.length} 条</span>
    <button type="button" className="button" disabled={sending} onClick={onClose}>关闭</button>
    <button type="submit" className="button primary" disabled={sending || loading || !selected.length || !selectedTerminalId || !request.trim()}>{sending ? "检查 Codex 并发送…" : "发送选中结果给 Codex"}</button>
  </>}>
    <div className="experiment-results-toolbar">
      <div className="experiment-results-source"><Database size={15} /><span title={databasePath}>{databasePath ? `${sourceDeviceName} · ${databasePath} · 只读` : `${sourceDeviceName} · 正在连接实验数据库…`}</span><label className="experiment-source-target"><span>实验服务器</span><select value={selectedSourceDeviceId} onChange={(event) => { setSourceDeviceId(event.target.value); setRecords([]); setSelected([]); setGroup(""); setDate(""); setParams(""); }} disabled={!remoteDevices.length}>{remoteDevices.map((device) => <option key={device.id} value={device.id}>{device.name}</option>)}</select></label></div>
      <div className="experiment-results-filters">
        <label><span>实验组</span><select value={group} onChange={(event) => setFacet(setGroup, event.target.value)} disabled={!groupOptions.length}><option value="">全部实验组</option>{groupOptions.map((option) => <option value={option.token} key={option.token}>{option.label}</option>)}</select></label>
        <label><span>日期</span><input type="date" value={date} onChange={(event) => setDate(event.target.value)} aria-label="选择实验日期" /></label>
        <label><span>参数集</span><select value={params} onChange={(event) => setFacet(setParams, event.target.value)} disabled={!paramOptions.length}><option value="">全部参数集</option>{paramOptions.map((option) => <option value={option.token} key={option.token}>{option.label}</option>)}</select></label>
        <div className="experiment-results-search"><Search size={14} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索实验、参数集、模型、flexible acc" aria-label="搜索实验结果" /></div>
      </div>
    </div>
    <div className="experiment-results-table-wrap" aria-busy={loading}>
      {loading ? <div className="experiment-results-state"><LoaderCircle size={18} className="spinning" /> 正在从服务器读取实验结果…</div> : error ? <div className="experiment-results-error" role="alert"><strong>无法读取实验数据库</strong><span>{error}</span><p>会先检查 SSH 主机路径，再尝试从 Docker 容器 llm-eval-web 只读查询。</p><button type="button" className="button" onClick={() => setRefresh((current) => current + 1)}>重试</button></div> : !visible.length ? <div className="experiment-results-state">没有符合筛选条件的实验结果。</div> : <table className="experiment-results-table">
        <thead><tr><th className="experiment-select-column"><input type="checkbox" aria-label="选择当前筛选结果" checked={allVisibleSelected} onChange={() => {
          const ids = visible.slice(0, 100).map(selectionKey);
          setSelected((current) => allVisibleSelected ? current.filter((id) => !ids.includes(id)) : [...new Set([...current, ...ids])].slice(0, 100));
        }} /></th><th>实验组</th><th>实验名称</th><th>参数集</th><th>模型</th><th>Flexible acc</th><th>时间（年月日 时分）</th></tr></thead>
        <tbody>{visible.map((record) => {
          const id = record.__superthread_id;
          const key = selectionKey(record);
          return <tr key={key} className={selected.includes(key) ? "selected" : ""}>
            <td><input type="checkbox" aria-label={`选择实验结果 ${record.experiment_name ?? id} · ${record.model ?? ""}`} checked={selected.includes(key)} onChange={() => toggleSelection(key)} /></td>
            <td title={displayField(record, "experiment_group")}>{displayField(record, "experiment_group")}</td>
            <td title={displayField(record, "experiment_name")}>{displayField(record, "experiment_name")}</td>
            <td title={displayField(record, "parameter_set")}>{displayField(record, "parameter_set")}</td>
            <td title={displayField(record, "model")}>{displayField(record, "model")}</td>
            <td title={displayField(record, "flexible_acc")}>{displayField(record, "flexible_acc")}</td>
            <td title={formatTimestamp(record.run_at)}>{formatTimestamp(record.run_at)}</td>
          </tr>;
        })}</tbody>
      </table>}
    </div>
    <div className="experiment-results-bottom">
      <span>显示 {visible.length} / {records.length} 条 · 最多读取 500 条实验记录</span>
      {runningSessions.length ? <><label className="experiment-codex-target"><span>发送到</span><select value={selectedTerminalId} onChange={(event) => setTerminalId(event.target.value)}>{runningSessions.map((session) => <option key={session.id} value={session.id}>{codexSessions.has(session.id) ? "Codex · " : "终端 · "}{session.name}</option>)}</select></label>{!codexSessions.has(selectedTerminalId) && <span className="experiment-no-codex">如果这里显示 Shell 提示符，请先在该终端运行 codex；发送前会检查 Codex 是否正在运行。</span>}</> : <span className="experiment-no-codex">当前工作区没有运行中的终端，请先启动远程 Codex。</span>}
    </div>
    <Field label="给 Codex 的任务">
      <textarea className="experiment-task" value={request} onChange={(event) => setRequest(event.target.value)} maxLength={4000} rows={2} />
    </Field>
    <p className="experiment-results-footnote">发送前会检查选中终端正在运行 Codex；普通 Shell 不会收到任务文本。请等 Codex 显示输入提示后再发送。数据库以只读方式查询；选中结果通过 SuperThread 主进程转到 Codex 服务器的权限受限缓存，不修改实验数据库；临时 JSON 会在 5 天后自动删除。</p>
  </Modal>;
}
