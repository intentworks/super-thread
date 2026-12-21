import { useState } from "react";
import { Modal } from "./Modal";
import { agentRelations } from "@/shared/agent-relations";
import type { AgentEntityReference } from "@/shared/contract";
import type { AppSnapshot } from "@/shared/domain";
import { useWorkbenchStore } from "../../../state/workbench-store";

export function AgentRelations({ references, snapshot, onClose, onCloseAutoFocus }: {references: AgentEntityReference[]; snapshot: AppSnapshot; onClose():void; onCloseAutoFocus(event:Event):void}) {
  const [query, setQuery] = useState("");
  const items = agentRelations(references, snapshot);
  const matches = items.filter(item => [item.title, item.type, item.parent, item.status].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  return <Modal open title={`Related items (${items.length})`} description="Work Threads and Todos linked to or created in this conversation."
    onClose={onClose} onCloseAutoFocus={onCloseAutoFocus} footer={<button type="button" className="button" onClick={onClose}>Close</button>}>
    <div className="agent-relations-body">
      <input type="search" aria-label="Search related items" placeholder="Search related items…" value={query} onChange={e => setQuery(e.target.value)}/>
      {!matches.length && <p role="status">{items.length ? "No matching items." : "No related items yet."}</p>}
      <ul>{matches.map(item => <li key={`${item.type}:${item.workThreadId ?? ""}:${item.id}`}>
        <button type="button" disabled={!item.available} title={item.title} onClick={() => {
          onClose();
          const store = useWorkbenchStore.getState();
          if (item.type === "work-thread") store.setWorkThreadFilter(item.id);
          else if (item.workThreadId) store.setWorkThreadFilter(item.workThreadId);
          else store.showAllTodos();
        }}>
          <span>{item.title}</span>
          <small>{item.type === "work-thread" ? "Work Thread" : "Todo"} · {item.status ?? "Deleted"}{item.parent && ` · ${item.parent}`}</small>
        </button>
      </li>)}</ul>
    </div>
  </Modal>;
}
