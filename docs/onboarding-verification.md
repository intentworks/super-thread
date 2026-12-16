# 新用户入门引导验证

验证日期：2026-12-11。

## 自动化检查

- `npm test`：431 项全部通过。完整终端测试需要沙箱外的 `ps` 进程检查权限。
- `npm run build`：类型检查及 main / preload / renderer 生产构建通过。
- 新增覆盖首次使用识别、所选设备上的 checkout 依赖、对象失效、整批工作区与 Terminal 恢复条件、取消不推进、关联持久化、连接验证不持久化、失败重试及跳过状态。
- Device 和 Project 服务测试验证返回实际创建的对象 ID。

## Electron 实际流程

使用生产构建和独立的 `/tmp` 应用数据、项目目录及 HOME 验证；没有修改日常使用的应用数据。

- 本机：首次自动进入四步清单，取消 Device 表单不推进；添加普通目录后默认选中正确 Device / Project，使用项目目录创建 Workspace，并打开真实 Terminal 验证输入输出。
- SSH：使用仅监听环回地址的临时 SSH 服务和临时密钥；保存不可连接的设备仍停留第一步，修正端口并重新检查后继续。远程设备默认带入 Project / Workspace，真实 SSH Terminal 输入输出通过。未完成引导重启后须重新验证连接。
- Git：临时 Git 仓库默认选择 Isolated worktree，创建的分支和目录位于临时 HOME，真实 Terminal 输入输出通过。
- 进度：暂时离开后侧栏可继续；关闭创建表单再打开保留配置；未完成引导重启保留设备与项目选择；完成状态重启保留，Settings 可重新打开。
- 兼容：已有数据的用户不自动进入；明确跳过后刷新不再展示，也不显示继续入口；Settings 仍可重新打开。
- 中断恢复：模拟已创建 Work Thread、尚未创建 Workspace 的持久状态，从引导为原线程创建 Workspace，默认选择正确，完成后没有重复线程。
- 外观：1320×840、880×560、侧栏收起；系统 light / dark 均保持深色，无横向溢出；交通灯安全区、drag / no-drag、表单提示与底部操作可用。切步聚焦标题，Modal 保留键盘焦点约束。
- 原生 Browser：打开实际网页后进入 Settings，再打开引导；确认真实 WebContentsView 从可见变为隐藏，没有覆盖引导内容。

代表性截图和结构化检查结果保存在本次 Codex 会话的 `onboarding` 可视化目录，未加入仓库。

## Device 表单与状态反馈修复

同日补充验证：Name 单侧报错、Host 单侧报错以及 SSH User / Port 帮助文字长短不同时，同排输入框顶部保持一致。覆盖 1320×840 / 880×560、系统 light / dark、键盘焦点、no-drag 与固定底部操作。

使用独立 Electron 数据和临时环回 SSH 服务验证 Save & Connect：原 Unknown 设备成功连接后显示 Online；改为不可连接端口后显示 Offline 和失败提示，配置仍保存；修正端口后重新显示 Online。`npm test` 431 项通过，`npm run build` 通过。截图与测量结果保存在本次会话的 `device-feedback` 可视化目录。
