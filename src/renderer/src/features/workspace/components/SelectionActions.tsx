import { useEffect, useRef } from "react";
import type { MemoryKind } from "@/shared/contract";
import { Sparkles } from "lucide-react";
import { desktopError } from "../desktop-error";

interface Props {
  draft: string;
  original: string;
  from: string;
  to?: string;
  kind?: MemoryKind;
  disabled: boolean;
  organizing: boolean;
  setOrganizing(value: boolean): void;
  setDraft(text: string): void;
  setError(message: string): void;
}

export function SelectionActions({draft, original, from, to, kind, disabled, organizing, setOrganizing, setDraft, setError}: Props) {
  const request = useRef<string | undefined>(undefined);
  const cancel = () => {
    const id = request.current;
    request.current = undefined;
    if (id) void window.desktop.organizeSelection({action:"cancel", id});
  };
  useEffect(() => cancel, []);
  async function organize() {
    if (!to || disabled || request.current) return;
    const id = request.current = crypto.randomUUID();
    setOrganizing(true);
    setError("");
    try {
      const response = await window.desktop.organizeSelection({action:"organize", id, text:draft, from, to, kind});
      if (request.current === id && response) setDraft(response);
    } catch (error) {
      if (request.current === id) setError(desktopError(error));
    } finally {
      if (request.current === id) {
        request.current = undefined;
        setOrganizing(false);
      }
    }
  }
  return <div className="selection-actions">
    {organizing ? <button type="button" className="button" onClick={() => { cancel(); setOrganizing(false); }}>Stop organizing</button> :
      <button type="button" className="button" disabled={disabled || !to} onClick={() => void organize()}>
        <Sparkles size={14} aria-hidden="true" /> Organize with AI
      </button>}
    <button type="button" className="button" disabled={organizing || draft === original} onClick={() => {setDraft(original); setError("");}}>Restore original</button>
    <small>Organizing sends this text, source and destination names{kind ? ", note type" : ""}, and your response language to Codex in a temporary session.</small>
  </div>;
}
