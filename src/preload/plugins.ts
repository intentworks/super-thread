import { ipcRenderer } from "electron";
import { pluginChannels as channels, type PluginBridge } from "../shared/plugins/contract";

import { filePreviewChannels as preview } from "../shared/plugins/file-preview";
import { pluginPageChannels as pages } from "../shared/plugins/page-contract";

export const plugins: PluginBridge = {
  filePreview: {
    open: input => ipcRenderer.invoke(preview.open, input),
    navigate: input => ipcRenderer.invoke(preview.navigate, input),
    refresh: id => ipcRenderer.invoke(preview.refresh, id),
    layout: input => ipcRenderer.invoke(preview.layout, input),
    capture: id => ipcRenderer.invoke(preview.capture, id),
    states: () => ipcRenderer.invoke(preview.states),
    onStateChanged: listener => {
      const wrapped = (_event: unknown, state: Parameters<typeof listener>[0]) => listener(state);
      ipcRenderer.on(preview.stateChanged, wrapped);
      return () => ipcRenderer.removeListener(preview.stateChanged, wrapped);
    },
    onCreated: listener => {
      const wrapped = (_event: unknown, tab: Parameters<typeof listener>[0]) => listener(tab);
      ipcRenderer.on(preview.created, wrapped);
      return () => ipcRenderer.removeListener(preview.created, wrapped);
    }
  },
  restoreBundled: id => ipcRenderer.invoke(channels.restoreBundled, id),
  list: () => ipcRenderer.invoke(channels.list),
  listAgents: deviceId => ipcRenderer.invoke(channels.agents, deviceId),
  removeCustomAgent: (deviceId, agentId) => ipcRenderer.invoke(channels.removeCustomAgent, { deviceId, agentId }),
  saveAgent: (deviceId, settings) => ipcRenderer.invoke(channels.saveAgent, { deviceId, settings }),
  verifyAgent: (deviceId, agentId) => ipcRenderer.invoke(channels.verifyAgent, { deviceId, agentId }),
  agentInstalls: deviceId => ipcRenderer.invoke(channels.agentInstalls, deviceId),
  cancelAgentInstall: (deviceId, agentId) => ipcRenderer.invoke(channels.cancelAgentInstall, { deviceId, agentId }),
  installAgent: (deviceId, agentId) => ipcRenderer.invoke(channels.installAgent, { deviceId, agentId }),
  importFromFolder: () => ipcRenderer.invoke(channels.importFromFolder),
  confirmInstall: token => ipcRenderer.invoke(channels.confirmInstall, token),
  setEnabled: (id, enabled) => ipcRenderer.invoke(channels.setEnabled, id, enabled),
  uninstall: (id, removeData) => ipcRenderer.invoke(channels.uninstall, id, removeData),
  openPage: input => ipcRenderer.invoke(pages.open, input),
  closePage: (id, tab) => ipcRenderer.invoke(pages.close, id, tab),
  pageLayout: input => ipcRenderer.invoke(pages.layout, input),
  noteTerminal: (workspace, id) => ipcRenderer.invoke(pages.activeTerminal, workspace, id),
  configuration: id => ipcRenderer.invoke(pages.configuration, id),
  configure: (id, input) => ipcRenderer.invoke(pages.configure, id, input),
  clearStorage: id => ipcRenderer.invoke(pages.clearStorage, id),
  restoreData: (id, restore) => ipcRenderer.invoke(pages.restoreData, id, restore),
  answer: (id, answer) => ipcRenderer.invoke(pages.answer, id, answer),
  onPrompt: listener => {
    const wrapped = (_event: unknown, prompt: Parameters<typeof listener>[0]) => listener(prompt);
    ipcRenderer.on(pages.prompt, wrapped);
    return () => ipcRenderer.removeListener(pages.prompt, wrapped);
  },
  onTerminalPasted: listener => {
    const wrapped = (_event: unknown, workspaceId: string, terminalId: string, pageId: string) => listener(workspaceId, terminalId, pageId);
    ipcRenderer.on(pages.pasted, wrapped);
    return () => ipcRenderer.removeListener(pages.pasted, wrapped);
  },
  onPageClosed: listener => {
    const wrapped = (_event: unknown, id: string) => listener(id);
    ipcRenderer.on(pages.closed, wrapped);
    return () => ipcRenderer.removeListener(pages.closed, wrapped);
  },
  runAction: input => ipcRenderer.invoke(channels.runAction, input),
  cancelAction: id => ipcRenderer.invoke(channels.cancelAction, id),
  onChanged: listener => {
    const wrapped = () => listener();
    ipcRenderer.on(channels.changed, wrapped);
    return () => ipcRenderer.removeListener(channels.changed, wrapped);
  }
};
