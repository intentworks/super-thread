import type { AgentEntityReference } from "./contract";
import type { AppSnapshot } from "./domain";

// Resolve identities against current records so renames and completion stay visible.
export function agentRelations(references: AgentEntityReference[], snapshot: AppSnapshot) {
  const seen = new Set<string>();
  return references.filter(ref => {
    const key = JSON.stringify([ref.type, ref.workThreadId, ref.id]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map(ref => {
    const thread = snapshot.workThreads.find(t => t.id === (ref.type === "work-thread" ? ref.id : ref.workThreadId));
    const todo = ref.type === "todo" ? (ref.workThreadId ? thread?.todos : snapshot.standaloneTodos)?.find(t => t.id === ref.id) : undefined;
    return { ...ref, title: ref.type === "work-thread" ? thread?.name ?? ref.title : todo?.title ?? ref.title,
      status: ref.type === "work-thread" ? thread?.status : todo ? (todo.completedAt ? "completed" : "open") : undefined,
      parent: ref.type === "todo" ? thread?.name : undefined,
      available: ref.type === "work-thread" ? !!thread : !!todo };
  });
}
