import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

export function ExtractionHistory() {
  const [id, setId] = useState<string>();
  const query = useQuery({
    queryKey: ["memory-extractions", id ?? null],
    queryFn: () => window.desktop.assistant({ action: "extractions", id }),
    gcTime: 0,
    refetchInterval: (q) => q.state.data?.busy ? 3000 : false,
  });
  const runs = query.data?.extractions;
  const run = query.data?.extraction;
  return <section className="settings-group">
    <button className="button" disabled={query.isFetching} onClick={() => void query.refetch()}>Refresh history</button>
    {query.isPending && <p role="status">Loading history…</p>}
    {query.error && <p className="field-error" role="alert">{query.error.message}</p>}
    {runs?.length === 0 && <p>No extraction runs recorded yet.</p>}
    {!!runs?.length && <label className="field">Extraction run
      <select value={id ?? ""} onChange={(event) => setId(event.target.value || undefined)}>
        <option value="">Choose a run…</option>
        {runs.map((item) => <option key={item.id} value={item.id}>{new Date(item.started).toLocaleString()} · {item.trigger} · {item.status}</option>)}
      </select>
    </label>}
    {run && <div className="generation-details selectable">
      <h3>{run.day} · {run.trigger} · {run.status}</h3>
      <p>Started {new Date(run.started).toLocaleString()}{run.ended && <> · Ended {new Date(run.ended).toLocaleString()}</>}</p>
      {run.error && <p className="field-error">{run.error}</p>}
      <h3>Model requests ({run.calls})</h3>
      {run.batches.map((batch, index) => <details key={index}>
        <summary>{index + 1}. {batch.threadName}</summary>
        <h4>Developer instructions</h4><pre>{batch.instructions}</pre>
        <h4>Prompt</h4><pre>{batch.prompt}</pre>
        <h4>Input records</h4><pre>{JSON.stringify(JSON.parse(batch.records), null, 2)}</pre>
        <h4>Working preferences</h4><pre>{JSON.stringify(JSON.parse(batch.preferences), null, 2)}</pre>
      </details>)}
      <h3>Committed memory changes</h3>
      {run.processed === 0 && <p>No thread updates committed.</p>}
      {run.changes.map((change) => <details key={change.threadId}>
        <summary>{change.threadName} · {change.written.length} written · {change.retired.length} retired</summary>
        {[...change.written, ...change.retired].map((memory) => <details key={memory.id}>
          <summary>{memory.inactive ? "Inactive" : "Saved"} · {memory.text}</summary>
          <pre>{JSON.stringify(memory, null, 2)}</pre>
        </details>)}
      </details>)}
    </div>}
  </section>;
}
