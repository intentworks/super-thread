import { useState } from "react";
import type { AgentLanguage } from "@/shared/contract";
import { Field, Modal } from "./Modal";

export function AgentPreferences({instructions, language, version, onSave, onClose, onCloseAutoFocus}: {
  instructions: string;
  language: AgentLanguage;
  version: string;
  onSave(text: string, language: AgentLanguage): Promise<void>;
  onClose(): void;
  onCloseAutoFocus(event: Event): void;
}) {
  const [draft, setDraft] = useState(instructions);
  const [draftLanguage, setDraftLanguage] = useState(language);
  const unchanged = draft === instructions && draftLanguage === language;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  return <Modal open title="Working preferences"
    description="Applies to all Personal Agent chats, including Agent in Work Threads."
    busy={saving} submitLabel="Save" submitDisabled={unchanged}
    onClose={onClose} onCloseAutoFocus={onCloseAutoFocus} onSubmit={async event => {
      event.preventDefault();
      if (saving || unchanged) return;
      setError("");
      setSaving(true);
      try {
        await onSave(draft, draftLanguage);
        onClose();
      } catch (error) {
        setError(String(error).split("Error: ").pop()!);
      } finally { setSaving(false); }
    }}>
    <Field label="Response language">
      <select value={draftLanguage} disabled={saving}
        onChange={event => setDraftLanguage(event.target.value as AgentLanguage)}>
        <option value="en">English</option>
        <option value="zh">中文</option>
      </select>
    </Field>
    <Field label="Preferences" hint="Describe how the agent should challenge ideas or break down work.">
      <textarea className="agent-preferences-input" rows={8} maxLength={8000} value={draft}
        disabled={saving} onChange={event => setDraft(event.target.value)}
        placeholder="How should I challenge ideas or break down work?"/>
    </Field>
    <small className="agent-preferences-version">{version}</small>
    {error && <p role="alert">{error}</p>}
  </Modal>;
}
