import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { AppSnapshot, Workspace } from "@/shared/domain";
import type { PluginPrompt, PromptAnswer } from "@/shared/plugins/page-contract";
import { useWorkbenchStore } from "../../state/workbench-store";
import { Field, Modal } from "../workspace/components/Modal";
import { WorkspaceFilePicker } from "../workspace/components/WorkspaceFilePicker";
import { toast } from "sonner";
import { pluginError } from "./use-plugins";

export const pluginPasteModes = new Map<string, () => boolean | undefined>();

function FilePrompt({ prompt, workspace, answer }: {
  prompt: Extract<PluginPrompt, { writable: boolean }>;
  workspace: Workspace;
  answer(value: PromptAnswer): void;
}) {
  const [directory, setDirectory] = useState<string>();
  const [files, setFiles] = useState<Set<string>>(new Set());
  const [name, setName] = useState("");
  const filename = name.trim();
  const save = prompt.kind === "save";
  const chooseDirectory = prompt.kind === "directory";
  const many = prompt.kind === "files";
  const validName = filename && filename !== "." && filename !== ".." && !/[\/\\\x00-\x1f]/.test(filename) && filename.length <= 255;
  const target = save && directory && validName ? (directory === "." ? filename : `${directory}/${filename}`) : undefined;
  const selected = save ? target ? [target] : [] : chooseDirectory ? directory ? [directory] : [] : [...files];
  const title = save ? "Choose plugin save destination" : chooseDirectory ? "Choose folder for plugin" : "Choose files for plugin";
  return <Modal open stacked title={title} description={`${prompt.plugin} requests ${prompt.writable ? "write" : "read"} access in ${workspace.name}.`}
    onClose={() => answer(null)} submitLabel={prompt.writable ? "Allow write access" : "Allow read access"}
    submitDisabled={!selected.length || selected.length > 32}
    onSubmit={event => { event.preventDefault(); if (selected.length && selected.length <= 32) answer({ paths: selected }); }}>
    <WorkspaceFilePicker workspace={workspace} initialFilter="all" selectedFiles={files} onBrowse={() => {
      setDirectory(undefined);
      if (!many) setFiles(new Set());
    }} onDirectory={item => setDirectory(item.path)} onFile={entry => {
      if (save) setName(entry.path.split("/").at(-1) ?? entry.name);
      else if (!chooseDirectory) setFiles(prior => {
        if (!many) return new Set([entry.path]);
        const next = new Set(prior);
        if (next.has(entry.path)) next.delete(entry.path);
        else if (next.size < 32) next.add(entry.path);
        return next;
      });
    }} />
    {save && <Field label="File name"><input value={name} onChange={event => setName(event.target.value)} /></Field>}
    {chooseDirectory && directory && <p className="settings-hint">Folder and descendants · {directory}</p>}
    {many && <p className="settings-hint">{files.size} selected</p>}
  </Modal>;
}

export function PluginPrompts({ blocked = false }: { blocked?: boolean }) {
  const client = useQueryClient();
  const [prompt, setPrompt] = useState<PluginPrompt>();
  useEffect(() => window.desktop.plugins.onPrompt(event => {
    if (event.kind === "cancel") setPrompt(value => value?.id === event.id ? undefined : value);
    else setPrompt(event);
  }), []);
  useEffect(() => window.desktop.plugins.onTerminalPasted((workspaceId, terminalId) => {
    useWorkbenchStore.getState().setActiveSession(workspaceId, terminalId);
  }), []);
  if (!prompt || blocked) return null;
  const workspace = client.getQueryData<AppSnapshot>(["snapshot"])?.workspaces.find(item => item.id === prompt.workspaceId);
  const answer = (value: PromptAnswer) => {
    setPrompt(undefined);
    void window.desktop.plugins.answer(prompt.id, value).catch(cause => toast.error(pluginError(cause)));
  };
  if (!workspace) return <Modal open stacked title="Workspace unavailable" onClose={() => answer(null)}
    footer={<button className="button" type="button" onClick={() => answer(null)}>Close</button>}>{null}</Modal>;
  if (prompt.kind === "terminal") return <Modal open stacked title={`Paste into ${prompt.terminal}?`}
    description={`${prompt.plugin} requests terminal input in ${workspace.name}. Press Return in the terminal to submit it.`}
    onClose={() => answer(null)} submitLabel="Paste" onSubmit={event => {
      event.preventDefault();
      const bracketedPaste = pluginPasteModes.get(prompt.terminalId)?.();
      if (bracketedPaste === undefined || (prompt.text.includes("\n") && !bracketedPaste)) {
        toast.error("This terminal cannot accept the requested paste. Use a running terminal with bracketed paste for multiple lines.");
        answer(null);
      } else answer({ bracketedPaste });
    }}><pre className="plugin-text selectable">{prompt.text}</pre></Modal>;
  if (prompt.kind === "overwrite") return <Modal open stacked title="Replace file?" onClose={() => answer(null)}
    submitLabel="Replace" onSubmit={event => { event.preventDefault(); answer(true); }}>
    <p>{prompt.plugin} will replace <strong>{prompt.file}</strong> in {workspace.name}.</p>
  </Modal>;
  return <FilePrompt key={prompt.id} prompt={prompt} workspace={workspace} answer={answer} />;
}
