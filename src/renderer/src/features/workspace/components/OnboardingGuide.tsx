import { openGuidedDialog } from "./OnboardingHint";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, FolderGit2, Layers3, MessagesSquare, Server, Terminal } from "lucide-react";
import type { AppSnapshot } from "@/shared/domain";
import { useOnboardingStore } from "../../../state/onboarding-store";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { onboardingContext } from "../onboarding";
import { SidebarReopenButton } from "./Sidebar";
import { initialWorkspaceConfiguration } from "./WorkspaceConfigurationForm";

export function OnboardingGuide({ snapshot }: { snapshot: AppSnapshot }): ReactNode {
  const { progress, update, selectDevice, selectProject, checkedDeviceId, markDeviceChecked } = useOnboardingStore();
  const store = useWorkbenchStore();
  const client = useQueryClient();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const { device, project, checkout, thread, workspaces, selectedWorkspace } = onboardingContext(snapshot, progress);
  const draft = progress?.operationId === store.workThreadDraft?.operationId ? store.workThreadDraft : null;
  const creation = progress?.operationId === store.workThreadCreation?.operationId ? store.workThreadCreation : null;
  const defined = Boolean(thread || draft && draft.step > 0);
  const completed = progress?.status === "completed";
  const connected = device?.status === "online" && (device.type === "local" || checkedDeviceId === device.id);
  const current = completed ? 4 : !connected ? 0 : !checkout ? 1 : !defined ? 2 : 3;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (!store.dialog) heading.current?.focus(); }, [current, store.dialog]);
  const locked = Boolean(thread || draft || creation);
  const local = snapshot.devices.find((item) => item.type === "local");
  const remoteDevices = snapshot.devices.filter((item) => item.type === "remote");
  const checkConnection = async (): Promise<void> => {
    setChecking(true); setError("");
    try {
      await window.desktop.pingDevices();
      if (device) markDeviceChecked(device.id);
      await client.invalidateQueries({ queryKey: ["snapshot"] });
    }
    catch (cause) { setError(String(cause)); }
    finally { setChecking(false); }
  };
  const startThread = (): void => {
    if (store.workThreadDraft?.plan !== undefined) {
      setError("请先在 New Work Thread 中保存或放弃当前计划，再继续创建带 Workspace 的线程。");
      return;
    }
    if (!store.workThreadDraft) {
      const operationId = crypto.randomUUID();
      store.beginWorkThreadDraft({ operationId, name: "", content: snapshot.settings.workThreadTemplate,
        workspaces: [{ entryId: crypto.randomUUID(), configuration: initialWorkspaceConfiguration(snapshot, project?.id, device?.id) }], step: 0 });
      update({ operationId, threadId: undefined, expectedWorkspaces: 1, workspaceIds: [] });
    } else {
      // An existing draft is always resumed explicitly; never replace it to start the guide.
      const first = store.workThreadDraft.workspaces[0]?.configuration;
      if (first && snapshot.checkouts.some((item) => item.projectId === first.projectId && item.deviceId === first.deviceId)) {
        selectProject(first.projectId, first.deviceId);
      } else if (first && !first.projectId && !first.deviceId) {
        store.setWorkThreadDraft({ ...store.workThreadDraft, workspaces: [{ ...store.workThreadDraft.workspaces[0]!, configuration: initialWorkspaceConfiguration(snapshot, project?.id, device?.id) }, ...store.workThreadDraft.workspaces.slice(1)] });
      }
      update({ operationId: store.workThreadDraft.operationId });
    }
    openGuidedDialog("workThread");
  };
  const openTerminal = (): void => {
    const workspace = selectedWorkspace ?? workspaces.find((item) => progress?.workspaceIds?.includes(item.id));
    if (!workspace) return;
    const session = snapshot.sessions.find((item) => item.workspaceId === workspace.id && item.status === "running");
    store.openWorkspace(workspace);
    if (session) store.setActiveSession(workspace.id, session.id);
  };
  const titles = ["连接 Device", "添加 Project", "定义 Work Thread", "创建 Workspace"];
  const icons = [Server, FolderGit2, MessagesSquare, Layers3];
  const bodies = [
    <>
      <p>Device 是实际执行命令的机器。连接远程开发机后，项目目录、工作区和 Terminal 都在这台机器上运行。</p>
      <div className="onboarding-actions"><button type="button" className="button primary" disabled={locked} onClick={() => openGuidedDialog("device")}>添加远程 Device</button>{local && <button type="button" className="button" disabled={locked} onClick={() => { selectDevice(local.id); setError(""); }}>使用本机</button>}</div>
      {remoteDevices.length > 0 && <label className="field"><span>选择已有远程 Device</span><select value={device?.type === "remote" ? device.id : ""} disabled={locked} onChange={(event) => { if (event.target.value) selectDevice(event.target.value); setError(""); }}><option value="" disabled>选择远程设备</option>{remoteDevices.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.status}</option>)}</select></label>}
      {device && <p role="status">{device.name} · {connected ? "连接已验证" : "设备已保存，尚未验证连接。检查网络、SSH 地址和认证配置后重试。"}</p>}
      {device?.type === "remote" && !connected && <div className="onboarding-actions"><button type="button" className="button" disabled={checking} onClick={() => void checkConnection()}>{checking ? "检查中…" : "重新检查连接"}</button><button type="button" className="button" onClick={store.showAllDevices}>进入设备配置</button></div>}
      <p className="onboarding-note">使用 SSH config 时可以直接填写 Host 别名；也可使用密码或私钥。首次连接新主机，请先在系统终端确认主机密钥。端口转发和 Codex 会话记录可稍后配置。</p>
    </>,
    <>
      <p>Project 对应一个项目目录，可以是 Git 仓库，也可以是普通文件夹。接下来选择的是 <strong>{device?.name}</strong> 上的目录。</p>
      <div className="onboarding-actions"><button type="button" className="button primary" onClick={() => openGuidedDialog("project")}>添加 Project</button></div>
      {snapshot.projects.length > 0 && <label className="field"><span>或使用已有 Project</span><select value={project?.id ?? ""} disabled={locked} onChange={(event) => {
        const existing = snapshot.checkouts.find((item) => item.projectId === event.target.value && item.deviceId === device?.id);
        selectProject(event.target.value, device!.id, existing?.id);
      }}><option value="" disabled>选择项目</option>{snapshot.projects.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.code}</option>)}</select></label>}
      {project && !checkout && <div className="callout"><span>此 Project 还未在 {device?.name} 上准备好。</span><button type="button" className="button" onClick={() => openGuidedDialog("setupProject")}>Set Up Project</button></div>}
      <p className="onboarding-note">Import existing 使用已有目录；Clone URL 将仓库下载到所选设备。Project code 是全局唯一标识，也用于新 worktree 的目录名称。</p>
    </>,
    <>
      <p>Work Thread 组织一次相关工作，例如“改进登录体验”。填写名称，并在文档中写下目标、范围和完成标准；后续可随时编辑。</p>
      <button type="button" className="button primary" onClick={startThread}>{store.workThreadDraft ? "继续定义 Work Thread" : "定义 Work Thread"}</button>
      <p className="onboarding-note">下一步配置 Workspace，确认后一起创建。关闭表单会保留本次应用运行中的草稿；退出应用不会恢复尚未提交的内容。</p>
    </>,
    <>
      <p>Workspace 是实际工作的目录和运行环境。同一 Work Thread 可以包含多个 Workspace，每个 Workspace 都有自己的 Terminal。</p>
      <p>Git 项目推荐使用 <strong>Isolated worktree</strong> 隔离文件和分支；<strong>Project directory</strong> 直接使用已有项目目录，文件修改和分支切换会影响共享该目录的工作区。普通目录使用后者。</p>
      <div className="onboarding-actions">{draft || creation ? <button type="button" className="button primary" onClick={() => openGuidedDialog("workThread")}>{creation?.status === "running" ? "查看创建进度" : "继续配置 Workspace"}</button> : thread ? <button type="button" className="button primary" onClick={() => openGuidedDialog("workspace")}>为已有 Work Thread 添加 Workspace</button> : <button type="button" className="button primary" onClick={startThread}>重新定义 Work Thread</button>}</div>
      {thread && !draft && !creation && <p className="onboarding-note">已保留 Work Thread。继续添加尚未创建的 Workspace，无需重复创建线程。</p>}
      {thread && !draft && !creation && snapshot.workspaces.filter((item) => item.workThreadId === thread.id).map((workspace) => <div className="callout" key={workspace.id}><span>{workspace.name} · {workspace.status === "ready" ? "已创建，可打开检查或重新创建 Terminal" : "创建未就绪，请打开检查错误并清理后重试"}</span><button type="button" className="button" onClick={() => store.openWorkspace(workspace)}>打开 Workspace</button></div>)}
      {creation?.status === "paused" && <p role="status">创建已暂停：{creation.error}。打开表单修正并继续，已创建的 Workspace 会保留。</p>}
      <p className="onboarding-note">确认页会显示实际目录与分支信息。所有 Workspace 和默认 Terminal 初始化成功后，才算完成入门。</p>
    </>
  ];
  return <main className="onboarding-page" lang="zh-CN">
    <header className="onboarding-header drag"><SidebarReopenButton /><div><h1>开始使用 SuperThread</h1><p>从连接设备到打开第一个 Terminal</p></div><div className="onboarding-actions no-drag"><button type="button" className="button" onClick={store.showAllWorkspaces}>暂时离开</button>{!completed && <button type="button" className="button" onClick={() => { update({ status: "skipped" }); store.showAllWorkspaces(); }}>跳过引导</button>}</div></header>
    <div className="onboarding-body no-drag">
      <section className="onboarding-intro"><h2 ref={heading} tabIndex={-1}>{completed ? "准备好了，开始工作吧" : `第 ${current + 1} 步，共 4 步`}</h2><p>Device 决定在哪里运行，Project 决定处理哪些文件，Work Thread 组织工作，Workspace 提供实际工作环境。</p></section>
      {completed ? <section className="onboarding-complete" role="status"><Check size={24} /><h2>入门已完成</h2><p>{device?.name ?? "Device"} → {project?.name ?? "Project"} → {thread?.name ?? "Work Thread"}</p><p>{workspaces.map((item) => item.name).join("、") || "创建记录已保留；可在工作台查看现有工作区。"}</p><div className="onboarding-actions"><button type="button" className="button primary" disabled={!selectedWorkspace} onClick={openTerminal}><Terminal size={16} /> 打开 Terminal</button><button type="button" className="button" onClick={store.showAllWorkspaces}>返回工作台</button></div><p className="onboarding-note">在 Terminal 中运行你熟悉的命令。Work Thread 的 Doc 可记录目标和进展；同一 Workspace 可再开 Terminal 或 Browser 标签。</p></section> : <ol className="onboarding-steps" aria-label="入门步骤">{titles.map((title, index) => {
        const Icon = icons[index]!;
        const done = index < current;
        return <li key={title} className={index === current ? "is-current" : ""} aria-current={index === current ? "step" : undefined}><div className="onboarding-step-title"><span className="onboarding-step-icon">{done ? <Check size={18} /> : <Icon size={18} />}</span><h2>{index + 1}. {title}</h2>{done && index < 2 && !locked && <button type="button" className="button" onClick={() => index === 0 ? selectDevice("") : selectProject("", device!.id)}>更换</button>}<span>{done ? index === 2 && !thread ? "已定义，待创建" : "已完成" : index === current ? "当前步骤" : "待开始"}</span></div>{done && <p className="onboarding-step-summary">{[device?.name, checkout?.path, thread?.name ?? draft?.name][index]}</p>}{index === current && <div className="onboarding-step-body">{bodies[index]}</div>}</li>;
      })}</ol>}
      {!completed && locked && current < 2 && (draft || creation) && <button type="button" className="button" onClick={() => openGuidedDialog("workThread")}>返回创建表单，继续或丢弃草稿</button>}
      {!completed && locked && <p className="onboarding-note">当前创建沿用已选设备与项目。如需更换，请先在创建表单中丢弃草稿；已创建的内容会保留。</p>}
      {error && <p className="field-error" role="alert">{error}</p>}
    </div>
  </main>;
}
