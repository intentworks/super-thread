import { useEffect } from "react";
import { toast } from "sonner";
import type { SaveWorkThreadDocumentResult, WorkThread, WorkThreadDocumentVersion } from "@/shared/domain";

export interface DocumentState {
  content: string;
  status: "saved" | "pending" | "saving" | "error" | "conflict";
  error?: string;
  savedVersion?: WorkThreadDocumentVersion;
}

interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export class DocumentAutosave {
  private state: DocumentState;
  private committed: WorkThreadDocumentVersion;
  private draftRevision: number;
  private external?: WorkThreadDocumentVersion;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pending: Promise<void> | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly key: string;

  constructor(
    id: string,
    version: WorkThreadDocumentVersion,
    private readonly save: (content: string, baseRevision: number) => Promise<SaveWorkThreadDocumentResult>,
    private readonly storage?: DraftStorage,
    private readonly delay = 500
  ) {
    this.key = `superthread-document-draft:${id}`;
    this.committed = version;
    const draft = this.readDraft();
    this.draftRevision = draft?.revision ?? version.revision;
    this.state = draft && draft.content !== version.content
      ? this.draftRevision === version.revision
        ? { content: draft.content, status: "pending" }
        : { content: draft.content, status: "conflict", savedVersion: version }
      : { content: version.content, status: "saved" };
  }

  get revision(): number { return this.committed.revision; }

  getSnapshot = (): DocumentState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  edit(content: string): void {
    this.storeDraft(content);
    if (this.state.status === "conflict") {
      this.publish({ ...this.state, content });
      return;
    }
    this.publish({ content, status: "pending" });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.flush(); }, this.delay);
  }

  reconcile(version: WorkThreadDocumentVersion): void {
    if (version.revision <= this.committed.revision) return;
    if (this.pending) {
      if (!this.external || version.revision > this.external.revision) this.external = version;
      return;
    }
    const clean = this.state.content === this.committed.content || this.state.content === version.content;
    this.committed = version;
    if (clean) this.useSavedVersion();
    else this.publish({ content: this.state.content, status: "conflict", savedVersion: version });
  }

  useSavedVersion = (): void => {
    clearTimeout(this.timer);
    this.draftRevision = this.committed.revision;
    this.clearDraft();
    this.publish({ content: this.committed.content, status: "saved" });
  };

  keepDraft = (): void => {
    if (this.state.status !== "conflict") return;
    this.draftRevision = this.committed.revision;
    const { content } = this.state;
    this.storeDraft(content);
    this.publish({ content, status: "pending" });
    void this.flush();
  };

  flush = async (): Promise<void> => {
    clearTimeout(this.timer);
    if (this.pending) return this.pending;
    if (this.state.status === "conflict") return;
    if (this.state.content === this.committed.content) {
      this.useSavedVersion();
      return;
    }
    const save = this.saveLatest().finally(() => {
      this.pending = undefined;
      const external = this.external;
      this.external = undefined;
      if (external) this.reconcile(external);
    });
    this.pending = save;
    return save;
  };

  private async saveLatest(): Promise<void> {
    while (this.state.content !== this.committed.content) {
      const { content } = this.state;
      this.publish({ content, status: "saving" });
      try {
        const result = await this.save(content, this.draftRevision);
        this.committed = { content: result.content, revision: result.revision };
        if (result.status === "conflict" && this.state.content !== result.content) {
          this.publish({ content: this.state.content, status: "conflict", savedVersion: this.committed });
          return;
        }
        this.draftRevision = result.revision;
        if (this.state.content !== result.content) this.storeDraft(this.state.content);
      } catch (error) {
        this.publish({ content: this.state.content, status: "error", error: error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': /, "") : String(error) });
        return;
      }
    }
    this.useSavedVersion();
  }

  discard(): void {
    clearTimeout(this.timer);
    this.clearDraft();
  }

  private readDraft(): WorkThreadDocumentVersion | undefined {
    try {
      const saved = this.storage?.getItem(this.key);
      if (saved === null || saved === undefined) return undefined;
      if (saved.startsWith("superthread-draft-v1\n")) return JSON.parse(saved.slice("superthread-draft-v1\n".length));
      return { content: saved, revision: 0 };
    } catch { return undefined; }
  }

  private storeDraft(content: string): void {
    // Keep the base revision alongside the recovery draft across window restarts.
    try { this.storage?.setItem(this.key, "superthread-draft-v1\n" + JSON.stringify({ content, revision: this.draftRevision })); }
    catch { /* The main-process save remains authoritative. */ }
  }

  private clearDraft(): void {
    try { this.storage?.removeItem(this.key); } catch { /* A redundant draft is safe to recover on the next launch. */ }
  }

  private publish(state: DocumentState): void {
    this.state = state;
    this.listeners.forEach((listener) => listener());
  }
}

const documents = new Map<string, DocumentAutosave>();
const versionOf = (thread: WorkThread): WorkThreadDocumentVersion => ({ content: thread.document ?? "", revision: thread.documentRevision ?? 0 });

export function threadDocumentAutosave(thread: WorkThread): DocumentAutosave {
  let document = documents.get(thread.id);
  if (!document) {
    document = new DocumentAutosave(thread.id, versionOf(thread), (content, baseRevision) =>
      window.desktop.saveWorkThreadDocument({ id: thread.id, content, baseRevision }), window.localStorage);
    documents.set(thread.id, document);
  }
  return document;
}

export function useDocumentAutosaveLifecycle(threads?: readonly WorkThread[]): void {
  useEffect(() => {
    if (!threads) return;
    const existing = new Map(threads.map((thread) => [thread.id, thread]));
    for (const [id, document] of documents) {
      const thread = existing.get(id);
      if (thread) document.reconcile(versionOf(thread));
      else {
        document.discard();
        documents.delete(id);
      }
    }
  }, [threads]);
  useEffect(() => {
    const flush = (): void => { documents.forEach((document) => { void document.flush(); }); };
    const close = (event: BeforeUnloadEvent): void => {
      const unsaved = [...documents.values()].filter((document) => document.getSnapshot().status !== "saved");
      if (!unsaved.length) return;
      event.preventDefault();
      event.returnValue = false;
      void Promise.all(unsaved.map((document) => document.flush())).then(() => {
        if (unsaved.every((document) => document.getSnapshot().status === "saved")) window.desktop.finishDocumentClose();
        else toast.error("Resolve document conflicts or retry failed saves before closing.");
      });
    };
    window.addEventListener("blur", flush);
    window.addEventListener("beforeunload", close);
    return () => {
      window.removeEventListener("blur", flush);
      window.removeEventListener("beforeunload", close);
      flush();
    };
  }, []);
}

export async function flushDocuments() {
  const open = [...documents.values()];
  await Promise.all(open.map(document => document.flush()));
  if (open.some(document => document.getSnapshot().status !== "saved"))
    throw Error("Resolve document conflicts or retry failed saves before switching.");
}
