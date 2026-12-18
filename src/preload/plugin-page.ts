import { contextBridge, ipcRenderer } from "electron";
import type { PluginPageAPI } from "../../plugins/sdk";

// This sandboxed preload bundles only the guest bridge. Never import the workbench preload.
function invoke<T>(method: string, ...args: unknown[]): Promise<T> {
  return ipcRenderer.invoke("plugin-page:invoke", method, args);
}

const api: PluginPageAPI = {
  env: ipcRenderer.sendSync("plugin-page:environment"),
  workspace: { getContext: () => invoke("workspace.getContext") },
  files: {
    pickFile: access => invoke("files.file", access),
    pickFiles: access => invoke("files.files", access),
    pickDirectory: access => invoke("files.directory", access),
    pickSaveFile: () => invoke("files.save"),
    list: (directory, path) => invoke("files.list", directory, path),
    readBytes: (file, path) => invoke("files.read", file, path),
    readText: async (file, path) => new TextDecoder("utf-8", { fatal: true }).decode(await invoke<Uint8Array>("files.read", file, path)),
    writeText: (file, text, path) => invoke("files.write", file, path, new TextEncoder().encode(text)),
    writeBytes: (file, bytes, path) => invoke("files.write", file, path, bytes),
    createFile: (directory, path) => invoke("files.create", directory, path)
  },
  http: {
    request: async input => {
      const { status, headers, body } = await invoke<{ status: number; headers: Record<string, string>; body: Uint8Array }>("http.request", input);
      const text = async () => new TextDecoder().decode(body);
      return { status, headers, text, json: async () => JSON.parse(await text()), bytes: async () => body.slice() };
    },
    cancel: requestId => invoke("http.cancel", requestId)
  },
  terminal: { paste: text => invoke("terminal.paste", text) },
  storage: {
    get: key => invoke("storage.get", key),
    set: (key, value) => invoke("storage.set", key, value),
    keys: () => invoke("storage.keys"),
    delete: key => invoke("storage.delete", key),
    clear: () => invoke("storage.clear")
  }
};

contextBridge.exposeInMainWorld("superthread", api);
