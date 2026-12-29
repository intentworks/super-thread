import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import type { AppSnapshot, WorkThread } from "@/shared/domain";
import { localCalendarWeek } from "@/shared/weekly-review";
import { desktopError } from "./desktop-error";
import { threadDocumentAutosave } from "./document-autosave";

export function useWeeklyDocument(thread: WorkThread | undefined, destination: object | string | undefined) {
  const openingWeek = useMemo(() => localCalendarWeek(new Date()).firstDay, [destination]);
  const client = useQueryClient();
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<{ destination: typeof destination; attempt: number; error: string }>();
  const blocked = !!(thread?.ongoing && thread.status !== "finished" && thread.documentWeek && thread.documentWeek < openingWeek);
  const threadId = thread?.id;
  useEffect(() => {
    if (!blocked || !threadId) return;
    let active = true;
    void (async () => {
      const latest = client.getQueryData<AppSnapshot>(["snapshot"])?.workThreads.find(item => item.id === threadId);
      if (!latest) return;
      const document = threadDocumentAutosave(latest);
      await document.flush();
      if (document.getSnapshot().status !== "saved") throw new Error("Save or resolve the draft before switching weeks. Your draft is still available.");
      await window.desktop.rotateWeeklyDocument({ id: threadId, revision: document.revision });
      const snapshot = await window.desktop.snapshot();
      const updated = snapshot.workThreads.find(item => item.id === threadId);
      if (updated) document.reconcile({ content: updated.document ?? "", revision: updated.documentRevision ?? 0 });
      client.setQueryData(["snapshot"], snapshot);
    })().catch(error => {
      if (active) setFailure({ destination, attempt, error: desktopError(error) });
    });
    return () => { active = false; };
  }, [attempt, blocked, client, destination, threadId]);
  const error = failure?.destination === destination && failure?.attempt === attempt ? failure.error : undefined;
  const draft = error && thread ? threadDocumentAutosave(thread) : undefined;
  const retry = () => setAttempt(value => value + 1);
  const conflict = draft?.getSnapshot().status === "conflict" ? {
    useSaved: () => { draft.useSavedVersion(); retry(); },
    keepDraft: () => { draft.keepDraft(); retry(); }
  } : undefined;
  return { blocked, error, conflict, retry };
}
