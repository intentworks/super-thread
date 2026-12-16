# Workspace Runtime MVP Spec

## 新用户入门引导

全新安装首次成功加载数据后进入中文四步入门页：Device → Project → Work Thread → Workspace。远程 SSH Device 为主要路径，本机为次要入口；设备保存后须连接验证成功才继续，Codex 记录安装结果不影响已验证的 SSH 连接。Project 默认使用所选 Device，可导入普通目录、Git 仓库或 Clone，也可复用已有项目在该设备上的 checkout。Work Thread 定义与 Workspace 配置复用现有创建向导，最终一起提交；定义未提交时标为“已定义，待创建”，整个批次与默认 Terminal 全部初始化后才显示完成，提供打开 Terminal 的入口。

只有不存在远程设备、项目、checkout、线程、Workspace、Session 和独立 TODO 且没有引导记录时自动展示；已有用户不自动进入。引导进度及关联 ID 在 renderer 本机持久化，不混入领域快照，也不保存凭据或表单内容。暂时离开后侧栏保留继续入口；明确跳过或完成后不自动展示，Settings 可重新打开。已关联对象失效时未完成引导回到缺失步骤。关闭创建弹窗保留本次运行内草稿，退出应用不恢复未提交配置；已创建线程与工作区保留，重启后可为该线程补齐工作区。创建失败沿用现有修正、重试与不重复创建规则。离开引导后异步完成不会抢占当前页面。

应用固定使用深色主题，不提供浅色主题或跟随系统的选项；原生窗口与对话框、界面控件、提示消息和应用生成的 Markdown 预览均保持深色。参考 Codex 使用中性灰层次、柔和边界与圆角选中态。正文为 14px，侧栏导航为 13px，文档为 16px / 1.75 行高，阅读区域最大宽度 840px；工作区工具栏保持紧凑尺寸。侧栏标题栏下通过 Work Threads / Workspaces Tab 切换独立列表，不提供分组折叠。各 Tab 的 All threads / All workspaces 及新建入口独立，切换仅改变侧栏内容，保留当前 Doc、Workspace 和 Terminal，记忆 Tab 选择和各列表滚动位置。Todos、Projects、Devices 与 Settings 固定在底部，Activity 视图也保留。Todos 显示全部未完成 TODO 的数量，其余底部入口不展示总数。不设 Browse 菜单或独立 Pinned 区域。完整颜色与尺寸规范见 `docs/mac-native-ui-framework.md` 第 15 节。

侧栏选中态只高亮当前打开的条目：打开 Workspace 时，仅工作区行使用圆角选中背景，父级 WorkThread 保持透明底色并加强名称与图标；打开线程文档时，才高亮线程行。当前条目提供 `aria-current="page"`，保留常规字重、键盘焦点环及独立的悬停反馈。

首次读取应用快照失败且重试耗尽时，启动动画退出，显示可复制的错误说明与 Reload 操作；恢复后重新加载可进入正常工作台。错误页面仍保留窗口拖动区与 no-drag 控件。

All work threads 中点击整条记录打开文档，列表不显示 Terminal 或重复的 Doc 按钮；Reopen 与 More 保持独立操作。Pending / Finish / Delete 位于 More 菜单，Finished 列表保留 Reopen。文档抽屉作为内容区右侧覆盖层打开，宽度为 Work Threads 内容区的 2/3，不挤压或隐藏底层列表；所有窗口宽度均采用相同布局。底层 Work Threads 标题与列表保持尺寸、位置和滚动，打开期间设为 inert / aria-hidden，并由页面内遮罩拦截点击；点击露出的底层页面、关闭按钮或 Escape 均收起抽屉，底层操作不会同时触发；遮罩悬停显示普通箭头，按下时保持原遮罩背景，不继承普通按钮的按下填充或闪白。resize 不重建编辑器。文档抽屉在固定布局宽度下用 220ms 位移动画从右侧滑入、关闭时向右滑出；退出期间保持挂载并设为 inert / aria-hidden，动画完成后清理详情、恢复列表滚动和焦点。关闭立即触发既有自动保存，不等待动画完成；快速关闭/重开沿同一动画进度反向播放，resize 不重播入场。减少动态效果时直接切换。

All work threads 的 Last update 使用本机时区，按 `yyyy-MM-dd HH:mm` 显示文档更新时间（未编辑时使用创建时间）。Pending 和 Finished 显示冻结的累计 Active 时长，连续 24 小时计一天并向下取整，不足一天为 `<1d`；Finished 另显示结束时间，推算历史时间标注 estimated。无法确定的时长不显示。

Doc 使用40px单行标题栏与32px Document/Todos 切换栏，保存反馈与关闭/返回始终可见。WorkThread 名称区域可按住拖动整个窗口，独立文档页与文档抽屉保持一致；按钮与正文编辑区保持 no-drag。普通年龄并入切换栏；提醒及强提醒仍在标题下显示完整文字和语义色。格式通过 Document 的提示说明，正文仍为16px且保持原自动保存与错误重试行为。

Workspace 概览以名称、项目/设备、线程/分支分层展示，长字段有完整提示。本地计数标为 local active（仅busy活动），远程计数标为 remote connected；不改既有监测与排序。两者均为零时显示 No terminal activity，不将空闲但仍存活的终端误称为不存在。

## 1. Goal

构建一个面向本地及远程开发环境的 Workspace Manager。

MVP 只解决一个问题：

> 用户可以用 WorkThread 组织相关工作，在不同 Device 上管理 Project，创建独立 Workspace 或用 WorkThread 组织 Workspace，并在 Workspace 中创建和恢复持久 Terminal Session 与 Browser 标签。

核心模型：

```text
WorkThread
   │ optionally groups 1:N
   ▼
Workspace ─── Project × Device
   │
   │ contains
   ▼
Terminal Session / BrowserTab / FilePreviewTab
```

其中：

- WorkThread：组织一组相关 Workspace 的顶级对象
- Project：项目记录，可对应普通目录或 Git 仓库
- Device：实际执行工作的机器
- Workspace：Project 在某个 Device 上的工作目录，可直接使用项目目录或创建 Git worktree
- Session：Workspace 中一个持久 Terminal / PTY
- BrowserTab：Workspace 持有的本机网页视图及其最后访问地址
- FilePreviewTab：Workspace 持有的只读文件预览标签，通过所属 Device 读取文件

MVP 不包含：

- Agent Task / 自动执行任务
- Agent
- Agent workflow
- Review workflow
- Automation
- Memory
- Cloud Relay
- PR 管理
- 多用户
- 权限系统
- SaaS

---

# 2. Design Principles

## 2.1 Project supports directories with optional Git

Project 用于组织项目内容，不要求目录中存在 Git 或 origin remote。

新增项目时，由所选 Device 解析并验证实际目录，按 `(deviceId, resolvedPath)` 判重。路径去除 `.`、`..`、尾随分隔符并解析软链接；同一目录的别名不能重复添加。不同 Device 可以使用相同路径；不同目录可以使用相同 Project name 或 Git remote，但必须填写不同的 Project code，不按 remote 自动合并。

用户仍可通过 Set Up Project 显式把已有 Project 关联到其他 Device 的目录；已有 Project、checkout 与 Workspace 关联保留。

---

## 2.2 Workspace owns runtime context

Workspace 是一次工作的 runtime container。

它拥有：

```text
Workspace
├── Device
├── Project
├── Working Directory
├── Git Worktree
├── Git Branch
├── Terminal Sessions
└── Browser Tabs
```

而不是把：

```text
cwd
branch
worktree
session
```

挂到 Project 上。

---

## 2.3 Session is ephemeral process, Workspace is durable context

Session 可以结束、重启或重新创建。

Workspace 保留：

```text
filesystem
git changes
branch
working directory
```

因此：

```text
Session #1
     ↓
   exit

Workspace still exists

     ↓

Session #2
```

Session #2 可以继续之前的工作。

---

## 2.4 Device owns execution

任何文件系统、Git、PTY 操作都必须由 Workspace 所属 Device 执行。

Control Plane 不直接操作远程文件系统。

```text
Desktop App
     │
     │ command
     ▼
Device Runtime
     │
     ├── filesystem
     ├── git
     ├── PTY
     └── process
```

---

# 3. Domain Model

核心对象包括 Workspace 所持有的 BrowserTab：

```text
WorkThread
Project
Device
Workspace
Session
BrowserTab
FilePreviewTab
```

关系：

```text
                 WorkThread
                      │ optional 1:N
                      ▼
                  Workspace
                      │ 1:N
                      ▼
                   Session

                   Project
                      │
                      │ 1:N
                      ▼
              ProjectCheckout
                      ▲
                      │
                    Device
                      │
                      │
                      ▼
                  Workspace
```

其中 `ProjectCheckout` 是内部数据结构，不作为主要 UI 对象暴露。

---

# 4. Project

Project 是项目记录，Git remote 与默认分支是可选元数据，不作为唯一标识。

数据结构：

```ts
interface Project {
  id: string

  code: string
  name: string

  // Optional Git metadata
  repositoryUrl?: string
  defaultBranch?: string

  createdAt: Date
  updatedAt: Date
}
```

例如：

```json
{
  "id": "proj_llamacpp",
  "code": "llama.cpp",
  "name": "llama.cpp",
  "repositoryUrl": "git@github.com:ggml-org/llama.cpp.git"
}
```

Project 不保存：

```text
cwd
local path
branch
worktree
device
```

这些都不是 Project identity。

规则：

- Add Project 校验 code 全局唯一及同一 Device 上解析后的实际目录唯一；相同 remote、相同名称但不同路径可以使用不同 code 分别添加。
- Project code 必填且全局唯一，去除首尾空白后保存，按 Unicode NFC 与大小写不敏感判重；最长 80 字符，不允许 `.`、`..`、路径分隔符或控制字符。Add Project 与 Edit Project 均提供 code 输入及校验，持久化事务内再次检查唯一性，防止并发冲突。
- Project name 用于展示，可以重名；同名项目在选择列表中展示 Device 与路径以便区分。新 worktree 路径使用 `~/.superthread/workspaces/<project code>/<workspace name>`。
- schema 16 为已有项目补齐 code：优先使用 Git remote URL 最后的仓库名，去掉 `.git`；无 remote 时使用 Project name。非法路径字符替换为 `-`，无有效名称时使用 `project`，重名追加 `-2`、`-3` 等数字后缀，并保留已有有效 code。
- 修改 code 仅影响以后创建的 worktree。历史 Workspace 的记录、路径、分支与设备目录均不处理、不迁移。
- Project name 不能是 `.`、`..`，也不能包含路径分隔符。
- All projects 页面用于新增、编辑名称与 code、删除 Project，并展示其 checkout、workspace 与 device 关联。
- 删除 Project 前必须先删除其全部 Workspace；删除只清理 SuperThread 中的 Project 与 checkout 记录，不删除设备上的仓库目录。

---

# 5. Device

Device 表示一台能够实际执行 Workspace 的机器。

MVP 支持：

```text
Local Device
Remote Device
```

数据结构：

```ts
interface Device {
  id: string

  name: string

  type: "local" | "remote"

  status:
    | "online"
    | "offline"
    | "unknown"

  createdAt: Date
}
```

例如：

```json
{
  "id": "dev_local",
  "name": "MacBook",
  "type": "local",
  "status": "online"
}
```

远程：

```json
{
  "id": "dev_cuda",
  "name": "dev-cuda",
  "type": "remote",
  "status": "online"
}
```

远程设备新增与编辑支持三种 SSH 认证方式：

- **SSH config / Agent**（默认）：Host 可填 `dev3-cuda` 这样的本机 `~/.ssh/config` 别名，User 与 Port 可留空，分别沿用 OpenSSH 配置与默认值；不强行覆盖为本机用户名或 22。显式填写时覆盖对应配置，保留 ProxyJump、ForwardAgent 等既有配置。
- **Password**：填写 User 与密码；使用 OpenSSH password 认证，不自动回答 MFA / keyboard-interactive 挑战。编辑同一连接时留空保留已存密码；修改 Host、User、Port 或认证方式后需重新输入。
- **Private key**：填写 User，通过本机原生文件选择器选择私钥（可显示隐藏的 `.ssh` 目录），可填加密私钥的 passphrase；只保存本机文件路径，不复制或上传私钥。公开的 `.pub` 文件不能作为私钥选择。

远程设备编辑表单的 Save & Connect 在保存后主动检查 SSH 连通性，检查期间保持提交忙碌状态；卡片按实际结果显示 Online / Offline。连接失败仍保留已保存的配置，并显示连接失败提示，不把保存或端口转发启动当作设备连接成功。

密码与 passphrase 由主进程通过 Electron safeStorage 加密，独立原子保存到 `ssh-credentials.json`（0600），密文绑定 Host、User、Port、认证方式及私钥路径。领域快照和 renderer 查询仅包含不可用于取回明文的 credential ID；凭据输入不进入 localStorage、查询缓存、命令参数、终端输出、日志或临时文件。加解密不可用时报错，不回退明文。关闭表单即清除未提交的密码/passphrase。替换认证或删除设备时删除旧凭据。

所有应用内部 SSH 执行（状态检查、文件/Git、采集器、内嵌终端及隧道重连）复用相同认证参数。主进程通过私有 Unix socket 的 askpass broker 向 OpenSSH 提供密码/passphrase，helper 不含秘密；只响应当前目标或所选私钥的精确提示，不将目标凭据交给 ProxyJump 跳板或主机信任提示。首次连接请先在系统终端连接并核验主机密钥；有保存凭据时强制验证 known_hosts，不自动信任未知或已更换的服务器。

---

# 6. Device Runtime

每台 Device 运行一个轻量 Runtime。

```text
Device Runtime
│
├── Project Manager
├── Workspace Manager
├── Git Manager
├── Session Manager
└── PTY Manager
```

Local Device：

```text
Desktop App
     │
     ▼
Local Runtime
```

Remote Device：

```text
Desktop App
     │
     │ transport
     ▼
Remote Runtime
```

MVP 不定义 Cloud Relay。

Remote transport 可以先使用：

```text
SSH
```

未来可以替换：

```text
SSH
Tailscale
WebSocket Relay
Cloud Relay
```

Runtime API 不应该感知 transport。

---

# 7. ProjectCheckout

ProjectCheckout 表示：

> 一个 Project 在某个 Device 上的物理目录，可以是普通文件夹或 Git checkout。

数据结构：

```ts
interface ProjectCheckout {
  id: string

  projectId: string
  deviceId: string

  path: string
  isGit?: boolean
  defaultBranch?: string

  createdAt: Date
}
```

`isGit` 在新记录中明确标识目录是否为 Git 根目录；旧记录缺少该字段时按原有 Git checkout 处理。普通目录不保存虚构的 remote 或 branch。

例如：

```text
Project:
llama.cpp

        │

        ├── ProjectCheckout
        │   device = MacBook
        │   path = ~/code/llama.cpp
        │
        └── ProjectCheckout
            device = dev-cuda
            path = /data/allen/llama.cpp
```

唯一约束：

```text
(deviceId, resolvedPath)
```

同一 Device 的同一路径不能归属多个 Project。Set Up Project 仍为一个 Project 在每个 Device 关联一个 base 目录；若要在同一 Device 添加其他目录，使用 Add Project 创建独立记录。

---

# 8. Project Setup

Project 创建后，不代表它已经存在于某台 Device。

Project：

```text
llama.cpp
```

可能显示：

```text
MacBook      ✓ Setup
dev-cuda     Not Setup
dev3-cuda    Not Setup
```

用户可以执行：

### Clone

```text
Setup Project
→ Device: MacBook
→ Parent Directory: ~/code
```

Runtime：

```bash
git clone <repository-url> ~/code/llama.cpp
```

然后创建 ProjectCheckout。

Clone 是独立于 New Workspace 的 Project Setup 操作。Local 与 Remote Device 均可选择 base directory，并由所属 Device Runtime 在该目录下执行 `git clone`；新建项目的 Clone URL 同样支持选择 Local 或 Remote Device，并在所选设备浏览或输入父目录；切换设备清空目录选择。父目录由目标设备解析（包括 `~` 和软链接），clone 成功并读取仓库信息后才记录 Project 与该设备的 ProjectCheckout；失败保留表单以便修正重试。远端 clone 与 fetch 共用 SSH 命令执行器，沿用本机 `~/.ssh/config`（包括 `ForwardAgent`）及 SSH Agent 环境；已配置 Agent 转发时可使用本机 Agent 中的密钥访问 Git 远端，无需把私钥复制到设备。

### Import Existing Directory

如果已经存在：

```text
/data/allen/llama.cpp
```

用户选择：

```text
Import Existing
→ Device: dev-cuda
→ Browse: /data/allen/llama.cpp
```

Runtime 首先验证目录存在且可访问，并通过所属 Device 上的 `pwd -P` 解析实际路径（包括 `~` 和软链接）。Git 为可选能力：仅在所选目录本身为 Git 根目录时检测 origin 与默认分支；没有 origin 的仓库也可导入，没有 Git 命令或不是 Git 仓库的目录按普通目录导入。选择 Git 仓库的子目录时保留所选目录，不自动替换为仓库根目录。

在串行持久化事务内检查 Device 与实际目录的唯一性后创建 ProjectCheckout；重复提交与并发导入不能生成重复记录。显式 Set Up Project 的 Import 同样只要求有效且未被占用的目录，不要求匹配 remote。没有 Git remote 的 Project 只能 Import，不能 Clone。

---

# 9. WorkThread

WorkThread 是组织 Workspace 的顶级对象，不是 Task、Workflow 或执行状态。

### 提前规划和前后顺序

- New Work Thread 默认 Start now，保留现有三步创建和入门引导。Plan for later 使用两步向导，先填写名称、Doc 和前序关系，再按需配置 Workspace。第二步的 Projects & devices 默认折叠，可按需展开编辑或导入关联，也可直接保存计划。Planned 表示尚未开始，允许写 Doc、添加 TODO、置顶和搜索，不启动终端、不计时、不提醒。首次进入 Active 后按配置创建 Workspace。
- 在未结束线程的 Doc、侧栏右键或列表 More 选择 Plan next work thread，可预填当前线程为前序。独立 Doc 和抽屉中的 Plan next 入口都使用带悬停提示的图标按钮。连续建立 A → B → C，也可让 B、C 同时等待 A。后续列表由当前等待关系反查，点击可打开对应 Doc。每个线程分别保留 Plan next 和 Plan previous 草稿，与 New Work Thread 向导独立。草稿按发起线程 ID 和计划方向关联，修改前序选择后仍从原入口恢复。草稿保留名称、内容和环境配置，保存成功或放弃时仅清除当前草稿。新线程的两个入口各自从新草稿开始。草稿仅在当前应用运行期间保留。
- Planned 与 Pending 均可选择一个未结束的前序，也可独立手动激活。挂起时可同时设置说明与前序。通过 Edit plan 或 Edit note & plan 更换或清除前序。禁止自引用、间接循环和删除仍有等待者的前序。计划按线程 ID 保存，重命名不影响关联。
- 默认手动激活。前序 Finish 选择 Completed 时，可逐项勾选手动后续，自动后续默认勾选且不可取消。全部清理成功后，主进程在同一事务内保存前序完成记录和直接后续的激活时间。仅激活勾选和自动的线程，后续的后续仍需等待。不自动切换当前页面。配置了 Workspace 的 Planned 后续在事务提交后开始创建。
- 未勾选的手动后续保持原状态，前序为 Finished 且结果为 Completed 才能 Start 或 Continue。取消、历史结果未知、重开及清理失败均不满足条件，可编辑计划解除等待。激活或结束等待中的线程会清除其前序关系，重开前序不重复激活已开始的线程。原有 Pending 工作区、终端、累计时间及说明保留。
- `createWorkThread` 省略 `plan` 立即开始，传 `null` 创建独立计划，传 `{ predecessorId, mode: "manual" | "automatic" }` 创建有前序的计划。批量创建 Workspace 的接口不接收计划。新增 `startWorkThread(id)` 和 `setWorkThreadPlan({ id, plan, note? })`，后者允许用 null 清除前序。旧快照无需补写。

### 工作环境与前序插入

- Configuration 支持名称、类型、等待关系、多个已准备的 Project × Device 组合及 Planned 的 Workspace 配置。项目筛选包含关联 checkout。关联本身不启动任何进程。Workspace 配置复用现有目录模式、名称、基础分支和可选链接，普通目录仅允许 main。Doc 的 Configuration 入口位于内容切换栏右侧，只显示带悬停提示的图标。Planned 的 Edit plan 可同时修改等待关系与 Workspace，包括新增、修改和移除，提交时一起保存。Projects & devices 默认折叠。Doc 保留创建进度与错误操作。
- Plan previous / Plan next 复制当前线程显式关联和真实 Workspace 使用的 checkout，按 ID 去重。配置独立修改，不复制旧 Workspace、分支、链接或进程。也可显式导入前序的关联。旧线程由实际 Workspace 推导，历史 projectIds 不推断设备。
- 插入前序 X 时，A → B 变为 A → X → B，X 承接 B 原来的等待关系和模式，B 对 X 默认手动，可选自动。B 为 Active 时，点击 Save plan 后先确认将 B 转为 Pending，已有终端和程序继续运行。返回或关闭确认保留草稿。确认时勾选 Don’t ask again 并成功保存后，本机后续此类操作直接提交。可在 Settings → Work threads → Confirmations 重新开启提示。创建、挂起和改链一次提交，校验失败全部不生效。Finished 不提供插入入口。
- WorkThread 可选 environment 保存 checkoutIds 和未执行的 workspaces，provisioning 保存已完成数量、当前预留 Workspace ID 和错误。createWorkThread 支持 environment 和 insertBefore，configureThread 支持 save、retry、discard。仅 Planned 允许预配置，Active / Pending 可维护关联。被未执行配置引用的 Project 不允许删除，删除仅有关联的 Project 同步清理关联。
- 手动 Start、前序 Completed 自动激活及 Finish 勾选共用同一首次激活逻辑。计时与待执行清单原子提交，主进程在提交后逐项创建，每项启动一个默认 Terminal。不同线程独立执行，不占用立即创建向导。每项成功后从清单移除。Continue / Reopen 不重新创建。
- 创建失败保留 Active、已完成项和原前序的完成结果。错误显示在 Doc，可编辑重试或放弃剩余项。创建中禁止挂起、结束和删除；失败时先重试或放弃。重启核对预留 ID、工作区及 Session，未确定项暂停等待检查，残留工作区先经现有安全删除流程处理，不盲目重建或清理目录。

### 生命周期、Pending 与计时（schema 20）

- 支持 Planned（未开始）、Active（进行中）、Pending（挂起）、Finished（结束）。Planned → Start → Active；Active → Pending，Pending → Continue → Active；Active 或 Pending → Finish → Finished；Finished → Reopen → Active。Finished 与 Completed 结果不同，Finish 仍提供 Completed / Cancelled。
- Pending 从侧栏菜单、列表 More 和 Doc 标题栏进入，弹窗提供可选的阻塞说明（最多 5,000 字符，保留空白）。说明独立于 Doc。保留 Workspace、Session 和标签，不停止程序、不修改目录；当前打开页继续显示。保存失败保持原状态。
- 侧栏 Work Threads Tab 合并显示 Active、Planned 与 Pending，不设状态分组标题。Pending 统一排在 Active 和 Planned 下方。上方与底部各自按置顶优先及已保存的线程顺序排列。Active 使用线程图标与时长；Pending 使用柔和的暂停图标及稍淡文字，悬停／无障碍名称说明状态和阻塞说明。Planned 与 Pending 在侧栏均以单行显示。Pending 的已有 Workspace 可通过 Doc 的 Open 打开，不自动 Continue。仅 Active 支持拖动及 Option+↑/↓ 排序。Continue 后按原置顶、排序和展开偏好显示，不自动打开或启动终端。Finished 通过 All threads 进入。
- Pending Doc 和 Workspace 显示中性状态条、冻结时长、等待时间、说明、Continue 和 Edit note & plan；Doc 顶部操作栏统一提供 Open：只有一个 Workspace 时直接打开，多个时弹出带项目／设备上下文的选择列表，点击目标即打开；取消保留当前页，没有 Workspace 时禁用。打开前保存 Doc 并复核归属，不自动 Continue；正文不再逐个平铺 Workspace 按钮。最近一次挂起起止和说明在 Continue / Finish 后保留。Pending 列表按最近挂起排序，其余列表按文档更新时间；五个筛选项共享名称／Doc 搜索、项目和时间筛选。
- `elapsedMs` 保存已结算 Active 时间，`activeSince` 保存当前 Active 区间起点；展示为累计值加当前区间，Pending / Finished 只展示累计值。状态、时间和说明经主进程串行原子保存；前端不持久化计时 tick。无效旧时间不伪造时长，未来起点当前增量按零计算。
- Doc 与 TODO 可在 Pending 继续编辑和新增，不自动 Continue。All todos 保留所有状态、未完成计数和 Pending / Finished 标签，选择器可选 Active、Planned 或 Pending。新建 Workspace、Terminal、Codex Resume、Browser / File Preview 标签以及显式重启终端要求 Active；已有终端的输入、输出、resize、关闭与正常启动恢复机制不因 Pending 改变。Activity 保留真实程序活动并标注 Pending。
- Pending 与 Workspace／Terminal 初始化、Finish、Workspace 删除、MR 发布互斥；重复状态请求不能重复结算或覆盖挂起说明。Continue 和 Reopen 使用各自明确的源状态，禁止错误转换。状态变化不改 `documentUpdatedAt`。
- schema 19 及更早的 Archived 全部转为 Finished，累计时长为创建至有效 archivedAt；缺失时优先 completion.finishedAt 再 updatedAt，并标注估算；无法确定时隐藏时长。保留已有完成结果，无结果不伪造 Completed。Active 以原 createdAt 初始化计时。
- 迁移在 runtime 恢复之前执行：收集旧 Archived 的 Workspace ID，将项目去重保留到 projectIds，保留已有删除证据，再从快照移除这些 Workspace、Session、BrowserTab、FilePreviewTab。保留 Project、Device、Connection、Checkout、Doc、TODO、Codex、Changes；历史 Workspace 引用允许指向已移除的记录。
- 迁移仅改 metadata，禁止目录／分支／Git worktree 清理、SSH、PTY 启动或进程终止。升级前快照以 `.before-v20.bak` 备份，既有备份不覆盖；新快照原子保存失败则停止启动，重试幂等。前端丢弃失效 Workspace／标签选择。原目录不再归这些记录管理，Reopen 不自动收编或清理。
- 窄 typed bridge：`pendingWorkThread({ id, note?, plan? })`、`updateWorkThreadPendingNote({ id, note? })`、`continueWorkThread(id)`、`reopenWorkThread(id)`；输入严格校验。Finish 支持可选的 startThreadIds。

### 线程和 TODO 汇总

- 侧栏、All threads 和 All todos 使用统一的线程列表。Todos 未完成计数包含所有线程及独立 TODO。
- 快照 schema 21 移除旧 Work / Life 分类字段，保留所有线程、文档、TODO、排序、置顶及工作区关联。

### 定义模板与时长提醒

- New work thread 立即开始时使用三步向导：填写名称与 Markdown → 配置至少一个 Workspace（可多个）→ 确认并创建。内容预填可编辑模板，默认包含「目标、范围、完成标准」及引导文字，允许修改或清空。模板仅初始化新草稿，不覆盖已有草稿。
- 向导仅选择已存在 checkout 的 Project × Device；缺少时提示先到项目管理准备。每项复用独立 Workspace 的类型、名称、基础分支、可选链接表单。提交前检查线程重名、已有及批内 Workspace 名称冲突、checkout 可用性和同线程内的 main 重复；跨线程共用主目录时在配置及确认页显示非阻断提醒。
- 主进程按稳定操作 ID 与配置项 ID 管理单个运行时创建流程：先原子保存名称与正文并返回真实 thread ID，再依次创建 Workspace。所有 Workspace 及默认 Terminal 初始化成功才提示整体完成；弹窗可见时打开 Doc 并展开线程，弹窗已关闭时仅通知，不切换页面。
- 某项失败暂停后续创建，保留成功项，允许修改失败及未执行项再继续；成功项锁定，重试不重复创建线程、Workspace 或终端，也不覆盖已保存的 Doc。单项失败沿用 Workspace 回滚；若回滚残留记录，显示记录与错误，删除残留前禁止重试。
- 关闭、Escape 或点击遮罩保留草稿和进度；创建中关闭弹窗不取消主进程操作，再次点击 New Work Thread 恢复。运行时保留一个独立的 New Work Thread 向导草稿及其创建进度，运行中禁止放弃及删除/结束对应线程，相关 Workspace 也不能删除。未提交可 Discard draft；暂停时可 Discard remaining，保留已创建实体。完全退出应用后仅保留已创建实体，不持久化向导配置或自动继续。
- Settings 可从侧栏底部、应用菜单及 `Cmd+,` 打开独立页面。左侧菜单按 Work threads、Code hosting、Getting started 分类，右侧显示所选内容；左侧分类菜单上方提供 `Back` 按钮，回到进入前的主界面，保留 scope、Workspace、Terminal 选择和主界面列表状态。Settings 页面状态不持久化。模板与两个提醒阈值归入 Work threads，底部固定保存、取消、恢复默认操作。保存成功后留在设置页面，分类切换保留模板与提醒草稿，返回或取消丢弃未保存草稿。恢复默认仅修改设置草稿，保存后生效；空模板有效。模板更新仅影响之后打开的创建弹窗，不覆盖已有 Doc 或正在填写的创建内容。
- 应用设置保存在 `AppSnapshot.settings`：`workThreadTemplate`、`workThreadReminderDays`、`workThreadStrongReminderDays`，模板上限与 Doc 同为 2,000,000 字符且不裁剪空白；两个阈值须为正安全整数，且加强阈值大于首次阈值。默认 3 天／7 天。快照 schema 15 为旧快照补充默认设置，不修改既有 WorkThread、文档、TODO 或运行数据。
- 时长按 Active 区间的自然经过时间累计，Pending 和 Finished 均冻结；退出应用不暂停 Active，重命名、编辑、置顶不改变计时。Continue / Reopen 开启新的 Active 区间并沿用累计值。仅 Active 展示基于累计值的 3 天／7 天提醒；每分钟及窗口重新聚焦刷新。
- 侧栏显示 `<1d`、`3d` 等紧凑时长，列表显示完整时长，悬停可查看创建时间与建议；独立 Doc、列表详情和 Workspace 文档抽屉仅显示时长图标，悬停或键盘聚焦时查看时长及达到阈值后的建议：检查完成标准，及时 review、合并及收尾，或拆分剩余工作。使用语义色与文字／图标共同区分中性、首次提醒和加强提醒。排序仍遵循原有规则。
- 不增加通知弹窗、自动结束、自动拆分、review 状态或自动 Git 操作。描述直接使用已有文档的搜索能力，不另设独立描述字段。
- Typed bridge 增加 `saveSettings(AppSettings): Promise<void>` 与 `settings` 菜单动作；`createWorkThread` 输入支持可选 `content`，省略时保持空文档兼容行为，返回真实 thread ID。新增 `submitWorkThreadCreation`、`workThreadCreation`、`discardWorkThreadCreation` 与进度订阅；配置项禁止传入归属线程 ID。IPC 输入在主进程校验，设置及创建使用现有串行原子保存机制。

```ts
interface WorkThread {
  id: string
  name: string
  status: "planned" | "active" | "pending" | "finished"
  plan?: { predecessorId: string; mode: "manual" | "automatic" }
  pinned: boolean
  sidebarOrder?: number
  document?: string
  documentUpdatedAt?: Date
  todos?: Todo[]
  projectIds?: string[] // successfully deleted Workspaces' projects, retained for filtering
  completion?: { outcome: "completed" | "cancelled"; note: string; finishedAt: Date } // last successful Finish
  createdAt: Date
  updatedAt: Date
  elapsedMs?: number
  activeSince?: Date
  lastPending?: { startedAt: Date; endedAt?: Date; note: string }
  finishedAt?: Date
  finishedAtEstimated?: boolean
  timingUnknown?: boolean
}
```

规则：

- 名称在 active、planned、pending 与 finished 范围内忽略大小写唯一。
- 侧栏右键 WorkThread 可重命名；名称去除首尾空格后须为 1–80 个字符，且不得与 active、planned、pending 或 finished 的其他 WorkThread 重名。重命名只更新名称和 `updatedAt`，保留文档、Workspace 和 Session。
- 一个 Workspace 可以独立存在，也可以在创建时归属于一个活跃 WorkThread。旧快照保留原有关联。
- 历史或创建中/失败后保留的 WorkThread 可以暂时为空，也可以包含多个 Workspace；立即开始的向导要求至少配置一个 Workspace，Planned 允许暂不配置。
- 点击 WorkThread 默认打开 Document 页；即使还没有 Workspace，也可以独立写文档。Document 不在侧栏单独显示，点击 WorkThread 名称即可进入；其下只显示 Workspace 入口，继续打开终端。
- 每个 WorkThread 拥有一份 Markdown 文档，使用飞书式单栏所见即所得编辑器，输入 Markdown 标记时原地转换成标题、列表、引用、加粗等格式，无需切换编辑和预览；支持选中文字后的格式工具栏、斜杠块菜单、表格和撤销/重做。底层仍以 Markdown 自动保存。文档不属于任何 Project 或 Device 的仓库文件。
- Doc 正文及链接预览浮层中的 HTTP(S) 链接单击后在应用内新建 Browser 标签，无需 Cmd/Ctrl。仅选择当前 active WorkThread 下 ready 的 Workspace：一个时直接打开并切换，多个时弹窗选择 Workspace（显示项目和设备），取消不创建标签；没有可用 Workspace 时提示先创建或修复，结束线程提示先恢复。打开失败保留文档和选择并显示错误，离开文档沿用自动保存。邮件链接仍调用系统邮件应用，页内锚点保持原行为，其他协议继续阻止；链接浮层的编辑、复制和删除操作保留。不自动识别裸文本网址，不复用已有同地址标签。
- 文档在输入停止 500ms 后自动保存；切换页面或窗口失去焦点时立即保存，并显示保存中、已保存或保存失败。失败时保留本地恢复草稿并提供重试，不覆盖正在编辑的内容。
- 文档随 WorkThread 本地持久化，结束、恢复和应用重启不清除文档；永久删除 WorkThread 同时删除文档。文档上限为 2,000,000 个字符，IPC 不裁剪 Markdown 空白。
- 每个 WorkThread 可管理每日 TODO，Document 与 Todos 在同一页面通过标签切换；All work threads 的文档抽屉也复用该界面。TODO 是本地清单，不包含执行、Agent 或 Workflow 状态。
- 所属活跃 WorkThread 的 ready Workspace 在主界面右侧提供 Doc 抽屉，复用同一份 Document / Todos 与自动保存。默认展开，宽度为 Workspace 内容区的 1/3，与 Terminal 区域（包含标签栏）同顶同底并排显示；Workspace Header 不在抽屉高度内。标签栏右侧按钮可主动展开或收起，Doc 关闭按钮也可收起；收起时立即保存，Terminal 占满内容区，PTY 和标签选择保持。独立 Workspace 不显示 Doc。不提供 Focus Mode。
- Doc 左边界可拖动调宽，也可聚焦分隔条后用左右方向键调整；双击或 Enter 恢复 1/3，Home / End 调到最小 / 最大比例。宽度偏好限定 20%–65%，窄窗口额外保证 Doc 至少 260px、Terminal 至少 240px；因此默认比例在窄窗口可被最小尺寸约束。宽度及收起状态作为本地 workbench 偏好跨 Workspace 与重启保留。缩放不重建文档编辑器或终端，Browser / File Preview 原生视图随内容边界同步，拖动期间暂时隐藏。
- TODO 保存 id、1–500 字符标题、创建/更新时间、可选的 `YYYY-MM-DD` 计划完成日期以及可选的实际完成时间。新建时计划日期默认留空，编辑时可设置、更改或清除。既有 `date` 值沿用为计划完成日期。每行用图标和数字格式显示本地创建时间，悬停及屏幕阅读器可识别 Created；计划日期标为 Due，未设置时显示 No due date。所有修改经校验 IPC 在主进程串行持久化，与 Markdown 保存互不覆盖，TODO 修改不改变文档更新时间。
- 新建和编辑 TODO 时，计划日期用日期控件前的行内 Due 标签说明。编辑时标题输入框、日期输入框和操作按钮底部对齐，窄窗允许换行。点击编辑行外自动保存，Save 或 Enter 也可提交，Cancel 或 Escape 放弃编辑。标题无效或保存失败时保留当前编辑内容。
- 线程 Todos 面板宽度在 360px 及以下时，标题输入框独占一行。事项卡片首行显示复选框和可换行的完整标题，次行左侧显示日期，右侧并排放置编辑与删除按钮。未完成事项与完成历史采用同一布局。调整抽屉宽度时，切换栏会滚动到当前标签，使标签完整可见。
- All todos 与 WorkThread 的 Todos 默认只显示未完成事项，依次显示 Overdue、Due today、Upcoming、No planned date，空分组隐藏。有计划日期的事项按日期升序排列，同日和未排期事项按创建时间倒序排列。逾期与今天到期按本地日历判断，页面定时及窗口重新聚焦时刷新。All todos 汇总各状态的线程与独立事项，每行显示所属 WorkThread 或 No work thread，侧栏数字表示未完成总数。线程内仅显示所属事项，新建自动关联当前线程。
- All todos 页头与线程 Todos 工具栏均提供 Completed history，按本地实际完成日期查看当前范围内的全部完成记录。日期由近到远排列，同日按实际完成时间倒序。历史无时间限制，可编辑、重新打开或删除。重新打开的事项回到未完成列表。
- All todos 新建表单的 Work thread 选择器支持输入名称检索，不区分大小写、标点按字面匹配，提供所有 active、planned 和 pending 线程；即使只有一个活跃线程也保留选择器。默认选择 No work thread，可不关联线程直接创建 TODO，没有线程时同样可新增。支持鼠标、方向键、Enter 选择、Escape 取消搜索及 Tab 离开，中文组合输入不会误选择或提交。选中线程结束或删除后必须重新选择，不自动改存其他位置；主进程也拒绝向 finished 线程新增 TODO，但其历史 TODO 仍可编辑、完成、重开和删除。
- 独立 TODO 作为 `AppSnapshot.standaloneTodos` 清单数据保存，每项沿用 Todo 字段，不创建隐藏 WorkThread 或执行任务。All todos 与侧栏未完成计数均包含独立项，所属位置显示 No work thread；线程内 Todos 不包含独立项。独立项支持相同的编辑、完成、重开、删除及重启保留行为，不受线程结束或删除影响。schema 19 为旧快照补充空清单，保留原线程 TODO。既有 TODO IPC 的 `workThreadId` 改为可选，省略表示独立项，空/无效关联 ID 被拒绝，提供了关联 ID 时不能回退修改独立项。
- TODO 随 WorkThread 结束、恢复及应用重启保留；永久删除 WorkThread 同时删除全部 TODO，确认文案须说明文档和 TODO 都将删除。旧快照升级至 schema 12 时为 WorkThread 补充空 TODO 列表，不改变既有文档与运行数据。
- 关闭窗口前等待未完成的文档保存；保存失败时保留窗口和草稿。
- WorkThread 置顶由用户手动设置，默认为非置顶；置顶条目保留在 Work Threads 分组内并排在未置顶条目前；置顶与非置顶条目分别支持拖动调整组内顺序，拖动时显示插入位置，顺序本地持久化并在应用重启后恢复。尚未手动排序时保持创建顺序，新建条目追加到非置顶组末尾。聚焦条目后也可用 Option+↑/↓ 调整组内顺序。排序不改变置顶状态、文档更新时间或 All work threads 页的排序。在侧栏点击行末图钉或右键 WorkThread 可选择置顶或取消置顶。
- 置顶使用各 Tab 内排序，不显示 Pinned 标题、分隔线或空态。置顶的 Active 和 Planned WorkThread 排在列表顶部，置顶的 Pending 排在底部的 Pending 条目之前。独立 Workspace 在 Workspaces Tab 内按置顶在前、各组原列表顺序展示，置顶项使用 Layers 图标并保留设备/项目上下文。每个条目仅显示一次。行末 16px 斜向图钉为独立按钮：置顶时常显普通图钉，未置顶时使用同一图钉加斜线；未置顶图标只在悬停行或图钉按钮获得键盘焦点时显示，鼠标选择条目和取消置顶后的残留焦点不保持图标显示，点击不打开条目。右键菜单的 Pin / Unpin 使用普通／带斜线图钉表达动作。线程内 Workspace 随所属线程置顶，不单独置顶。保留旧快照与置顶数据，旧分组折叠偏好不再影响条目可见性。
- Workspace 的可选 `pinned` 布尔字段随快照持久化，旧快照缺省为未置顶，无需迁移。`setWorkspacePinned({ id, pinned })` 经严格 IPC 校验并串行保存，只修改置顶状态及更新时间；删除 Workspace 自然清除置顶。置顶线程结束后隐藏、恢复后重新出现。
- 侧栏缩到最小宽度时，菜单、WorkThread、Workspace 与 Project 名称在右侧 padding 内显示省略号，不能撑宽列表或贴到分隔边线；悬停名称可查看完整文字。
- All work threads 页不显示置顶状态；提供 All / Active / Planned / Pending / Finished，默认 Active；Pending 按最近挂起时间排序，其他列表按文档更新时间从新到旧排序，未编辑过的文档使用 WorkThread 创建时间。All 将四种状态合并排序，且仅在 All 的每行显示 Active / Planned / Pending / Finished 标识。列表不提供 Terminal 或 Doc 按钮，点击记录打开 Doc；Reopen 及 More 中的操作根据每个线程的真实状态提供。结束、恢复或置顶变更不改变文档排序时间。
- All work threads 页提供项目与时间筛选，搜索框缩窄，All / Active / Planned / Pending / Finished 使用固定 418px 总宽及固定分段宽度，数量采用等宽数字并预留 2 位数空间；更长数量省略展示，悬停及可访问名称保留完整值。筛选结果数量变化不改变状态控件或后续控件的位置。普通宽度下全部控件在同一行；窄列表可换行，但项目下拉与时间控件保持同一行。去掉 Project / Last update 的可见标签，保留 aria-label 和悬停说明；项目下拉固定 200px 宽度；清空筛选图标始终预留固定位置，无有效筛选时仅隐藏并禁用，不移出布局，避免日期筛选开关造成位移。默认 All projects，时间数字为 0、单位为周。Project 按线程任一 Workspace 的 projectId 匹配，包含结束线程及跨项目/设备的 Workspace，同一线程只出现一次；项目选项显示名称与 code，名称相同时可区分。成功删除 Workspace（包括 Finish）在同一持久化事务中将其项目 ID 去重保留到 WorkThread 的可选 projectIds；创建失败的回滚不新增历史关联。删除 Project 时清理对应历史 ID。原快照无需迁移，保留的可选字段可直接读写；旧版本已删除 Workspace 且没有关联记录的线程无法反推项目。
- 时间使用 0–12 的数字下拉框，后接可点击选中的「周｜月」，单位按钮通过 aria-pressed 表达选择，选中项使用高对比实心背景和反色文字，不显示勾选图标。数字为 0 时选中项改用灰色实心背景和反色文字，保持灰显且仍可区分单位。0 代表不进行时间筛选，整组时间控件呈灰色但仍可操作；切换周/月时保留数字，数字为 0 时切换单位不启用筛选。1–12 代表最近相应周或月，按文档更新时间（未编辑时为创建时间）筛选，不使用结束、重命名、TODO 或运行状态的时间。周为连续 7 × 24 小时，月按本地日历回退并将月底夹到目标月最后一天，边界包含。每分钟及窗口重新聚焦时刷新。项目、时间与关键词按交集组合，五个筛选项的数量均反映当前组合；切换状态及打开/关闭文档保留全部筛选，筛选变化不关闭文档，无结果时提供清空筛选，页面离开后不持久化这些筛选。
- All work threads 页提供名称与已保存 Document 可见文字的本地搜索，All / Active / Planned / Pending / Finished 共用关键词并分别显示匹配数量，切换标签保留关键词；任一字段命中即展示，保留原文档更新时间排序。搜索不区分大小写，首尾空白去除、连续空白归一化，按连续文本匹配，标点按字面处理；不包含 TODO、Workspace 文件、终端和未保存草稿。输入防抖 150ms，中文组合输入完成后再搜索，空关键词恢复当前项目/时间范围内的列表，搜索词仅在当前页面保留。
- 搜索结果高亮名称命中，文档命中时展示首个命中附近至多约 180 字符的纯文本片段并高亮，覆盖 Markdown 标题、列表、表格、代码与链接文字；不执行文档 HTML。无匹配结果时显示独立空态及清空操作。点击继续打开现有 Doc 抽屉，不在编辑器内定位或高亮；改变搜索不关闭已打开的文档，关闭抽屉时若原触发结果已被过滤则将焦点返回搜索框。自动保存成功后搜索结果随快照更新，文档提取结果按内容缓存。
- 列表显示 Last update，使用用户本地时间、24 小时制及 `MMDD HH:mm` 格式（如 `1008 09:05`）。
- 点击列表记录（包括卡片留白）打开页面内覆盖式 Markdown 编辑抽屉，键盘可聚焦记录并通过 Enter / Space 打开；Reopen / More 不触发文档打开。列表不再提供 Terminal 跳转或重复的 Doc 按钮。抽屉使用固定布局宽度，从右侧滑入、关闭时滑出，不在动画期间反复缩放编辑器；快速关闭/重开反转当前动画。所有窗口中抽屉均覆盖在当前列表上方，宽度为 Work Threads 内容区的 2/3；底层列表不缩窄、不换行重排，遮罩点击只关闭抽屉，不执行被遮挡的列表或标题栏动作；悬停显示普通箭头，按下时不变色或闪白。收起后保留筛选与滚动。抽屉复用自动保存，关闭立即保存草稿，支持关闭按钮和 Escape；退出动画结束后卸载编辑器并恢复焦点。系统开启减少动态效果时直接切换；Finished 文档也可编辑。
- Finish 是独立的收尾操作，可从侧栏 WorkThread 菜单、All work threads 的 More 和 Active / Pending Doc 标题栏进入。先展示全部 Workspace 的项目/设备、路径、目录保留或 worktree/branch 删除后果、运行终端数量及与单独删除相同的 Git 风险检查；风险项逐个勾选确认强制删除，检查失败不能强制绕过。返回或关闭弹窗不删除任何数据。
- Finish 弹窗可选择完成情况 Completed（完成，默认）或 Cancelled（取消），并填写可选的多行说明（最多 5,000 字符，保留空白）。两种结果均执行相同的 Workspace 清理与结束；Go back 仅关闭弹窗，不执行 Finish。刷新检查及失败重试保留当前完成情况与说明，重新打开弹窗默认完成、空说明。
- 主进程接收 `finishWorkThread({ id, workspaceIds, forceWorkspaceIds, startThreadIds?, outcome?, note? })`，校验确认列表与当前归属完全一致、force ID 不越界；先复查整组，删除时逐项再次检查。未提交改动、未跟踪文件、未合并提交均沿用 `deleteWorkspace` 的检查；main/普通目录及历史 base alias 仅删除 metadata 与终端/浏览器/预览记录，保留项目目录。`inspectWorkThreadFinish(id)` 返回确认所需的逐项检查结果，不改变数据。
- Finish 适用于 active 与 pending，创建或终端初始化中不能执行；执行期间禁止重复 Finish、Pending、Continue、Reopen、Delete 及 Workspace／Terminal 创建和删除。全部 Workspace 清理后进入 finished；文档、TODO、项目与 checkout 保留。空线程可以直接 Finish。
- 全部清理成功后，`completion: { outcome, note, finishedAt }`、finished 状态和计时结算在同一事务保存；默认 completed／空说明，IPC 校验结果与长度。旧归档没有 completion 时不推断 Completed。Doc 顶部展开最近 Finish 记录，Reopen 后显示 Last finish，下次成功 Finish 覆盖；不改变文档更新时间。
- 删除中途失败立即停止，显示已删除数量和原因，保留原 Active／Pending 状态和上次完成记录；已删除 Workspace 不回滚，重试只处理剩余项。Active 继续计时，Pending 继续冻结。确认列表或风险改变后重新检查。Reopen 不恢复已删除的 worktree 或进程。
- 只有没有 Workspace 的 WorkThread 可以永久删除；删除确认必须说明其文档和全部 TODO 也将永久删除。

---

# 10. Workspace

Workspace 是整个系统最核心的 runtime abstraction。

定义：

> Workspace 是 Project 在某个 Device 上的工作目录；普通文件夹直接使用项目目录，Git 仓库也可以使用隔离的 Git worktree。

数据结构：

```ts
interface Workspace {
  id: string

  name: string

  workThreadId?: string
  projectId: string
  deviceId: string
  checkoutId: string

  kind: "main" | "worktree"

  path: string

  branch: string
  baseBranch: string

  // 旧快照兼容 metadata；不再提供 tmux / iTerm 集成
  tmuxSessionName?: string

  status:
    | "creating"
    | "ready"
    | "error"

  createdAt: Date
  updatedAt: Date
}
```

例如：

```json
{
  "id": "ws_nvfp4",
  "name": "nvfp4-kernel",
  "projectId": "proj_llamacpp",
  "deviceId": "dev_cuda",
  "path": "~/.superthread/workspaces/llama.cpp/nvfp4-kernel",
  "branch": "work/nvfp4-kernel",
  "baseBranch": "master",
  "status": "ready"
}
```

规则：

- All workspaces 打开独立总览，不自动进入 Workspace；点击列表项后进入对应 Workspace。总览和对应 Project 视图显示独立 Workspace 与活跃 WorkThread 的 Workspace，隐藏结束 WorkThread 的 Workspace。页面与每行分别展示本机正在执行工作的 Terminal 数量（`status=running && activityStatus=busy`）以及已连接的远程 Terminal 数量（`status=running && activityStatus=unknown`）。远程不做忙闲探测，连接数不代表正在执行工作。按两者合计降序排列，同数量保持原顺序，并随运行状态更新。
- Workspace 名称在创建时决定 worktree 路径与 `work/{workspace-name}` 分支，且在同一 Device 上唯一。
- 侧栏右键和 Workspace 操作菜单可编辑 Workspace 信息；只有名称可以修改，归属、Project、Device、路径、分支与 Base branch 均只读。
- 重命名只更新展示名称与 `updatedAt`，不重命名目录、不改分支、不改 tmux session 名称，也不影响已存在的 Session 与其工作目录。
- 重命名后的名称仍受与创建相同的约束：去除首尾空格、不能为空、不超过 80 个字符，只允许字母、数字、`.`、`_`、`-`，且不能与同一 Device 上其他 Workspace 重名。

---

# 11. Workspace Creation

就绪的 Git Workspace 在操作菜单中提供 **Push & create MR…**（GitHub 为 PR）。点击后打开面板并显示检查进度，读取真实 Git 分支，再从 Mac 分页查询 origin 推送仓库的 MR/PR，按源仓库和源分支匹配。同分支已有打开或关闭但未合并的请求时，面板提供已有请求链接并阻止创建。只有已合并的请求匹配时，面板显示原请求地址与 **Open Request** 按钮，选择 **Push & Create a New MR** 即确认复用分支并开始推送与创建。普通目录无入口；无 origin、detached HEAD、当前分支等于基础分支或多个 origin push URL 时，面板显示原因。未连接平台时进入 Connect code hosting；查询失败时在面板显示错误与恢复操作。

首次使用在统一面板配置 GitHub.com、GitLab.com 或自托管 GitLab。Mac 管理 API Token，设备仅负责 Git 操作，均无需 gh/glab。表单提供平台类型、HTTP/HTTPS 地址、Token 权限说明、系统浏览器创建 Token 链接、可显示/隐藏的密码式输入框；验证账号与当前仓库读取权限后保存并进入确认页，不自动推送。GitHub 引导 Fine-grained Token，指定仓库及 Pull requests 写入、Contents 读取；GitLab 引导 api scope。只读验证不保证创建权限，403/组织审批/SSO 等错误在创建时明确展示。GitLab 支持自定义端口及部署路径前缀；SSH 别名映射按设备与 Git 远端主机保存，可显式选择已有连接。每个平台地址保留一个账号，供本机各 Workspace 复用。

Settings 的 Code hosting connections 支持查看账号与平台地址、重新验证、替换 Token 和移除连接；移除删除本机 Token 及映射，不撤销平台 Token。Token 在主进程使用当前 Electron 的 safeStorage 加密，独立原子保存到应用数据目录 git-hosting.json，文件权限 0600；密文绑定平台类型和地址，加密或解密不可用时阻止保存/使用，不回退明文。Token 仅经受校验 IPC 输入一次，不可回读，不进入领域快照、workbench 持久化、查询缓存、终端、SSH 或日志。API 请求由 Mac 发起，凭据仅发送到确认的平台 API，拒绝重定向。Mac 须能访问 API；网络、代理/VPN、证书错误可修改连接及重试，不自动改用远端 CLI 或跳过证书验证。

确认页只读展示仓库、设备、API 账号、源/目标分支和待推送提交；标题预填最新提交主题，正文默认空，均可编辑。存在未提交文件时说明只推送已提交内容。提交前重新验证分支、HEAD、目标、推送地址、连接版本及已确认的合并请求链接，变化时要求刷新重审并保留输入；推送固定 URL、提交及明确同名分支 refspec，不自动提交、强制推送、推送其他分支/标签或递归推送子模块。API 创建目标为 Workspace 基础分支，仅支持同仓库请求，不自动创建 fork。

同一面板展示 Checking → Pushing → Creating → Success/Failed；主进程按目录去重并保留进度，运行中可 Hide，重开恢复，禁止删除该目录的 Workspace 或 Finish 清理。Git push 使用设备既有 SSH key/credential helper，失败提供所属设备的新 Git push repair Terminal；不注入命令或复制 API Token，修复后重开面板刷新重试。API 401 可重新连接，权限/仓库/限流/网络错误分类显示并保留草稿；若分支已推送明确标记部分成功。POST 失败或超时先查询是否已有请求，重试同样先查询，避免重复创建。成功显示请求链接。草稿、进度与结果仅在当前应用运行时保留；重启后使用加密连接重新检查，不恢复或自动重放推送。领域数据无需迁移，已有 CLI 登录不自动导入。

侧栏 Workspaces 分组的加号和 All workspaces 的 New Workspace 打开独立创建表单，省略 Work Thread 字段。在线程内创建时默认选中当前活跃线程。⌘⇧N 按当前范围选择创建表单。独立 Workspace 创建成功后直接打开，详情显示 Standalone。

Workspace 有两种创建模式：

- 普通文件夹自动选择 `main`，禁用 worktree、base branch 和 Link files and folders；主进程同样拒绝普通目录的 worktree 与链接请求。终端、浏览器与文件预览继续可用，branch/baseBranch 为空，界面不展示空的 Git 分支项。
- `main`：直接使用所选 `Project × Device` 的 base checkout，不创建 worktree 或分支。不同 WorkThread 可以共用同一主目录，独立 Workspace 也可与线程共用；每个 WorkThread 内及独立 Workspace 分组内，同一 `Project × Device` 最多保留一个 main Workspace，主进程以串行事务校验。Workspace 名称仍在同一设备内唯一。配置表单及向导确认页列出共用目录的 Workspace 名称和所属 WorkThread（包括结束线程）或 Standalone，并非阻断地提醒文件改动、Git 分支切换会相互影响，建议需要隔离时使用 worktree。各 Workspace 保持独立记录及终端；删除或 Finish 只清理自己的记录及会话，保留主目录与其他共用者。
- `worktree`：从 base checkout 的本地 ref 创建隔离的 Git worktree 和 `work/{workspace-name}` 分支。

用户：

```text
New Workspace

Work Thread:
Improve NVFP4

Project:
llama.cpp

Device:
dev-cuda

Name:
nvfp4-kernel

Base Branch:
master
```

系统首先查：

```text
ProjectCheckout(project, device)
```

不存在则：

```text
Project not setup on dev-cuda
```

要求先 Setup。

存在：

```text
/data/allen/llama.cpp
```

Runtime 执行：

```bash
git -C /data/allen/llama.cpp worktree add \
  -b work/nvfp4-kernel \
  ~/.superthread/workspaces/llama.cpp/nvfp4-kernel \
  master
```

Workspace 必须从 Setup/Import 时记录的 base checkout 及其本地已有 ref 创建。创建流程不隐式执行 `fetch`，也不要求 Device 拥有 origin 的网络访问或 SSH 凭据；如果需要最新远端提交，用户应先在 base checkout 中自行同步。`baseBranch` 在该 checkout 中不存在时，创建应直接报告对应的 Git 错误。

新建 `worktree` Workspace 时，可以展开可选的 Link files and folders，勾选 base checkout 中未被 Git 跟踪的文件或目录（包括 ignored 内容与空目录）。完全未跟踪的目录作为整体提供选择，已包含 tracked 文件的目录只列出其未跟踪子项。默认不选；切换 Project、Device 或重新打开创建窗口时清空选择。`main` 模式不提供此选项。

由所属 Device Runtime 在新 worktree 中按相同的相对路径建立 `ln -s` 软链接，指向该 Device 上 base checkout 的原始路径；嵌套条目保留相对目录结构。链接共享原文件内容，修改会作用于 base checkout 中的源文件，不复制内容或自动跟踪文件。创建前重新验证选择，拒绝越界、Git metadata、已被跟踪或消失的源路径；不覆盖新 worktree 中已有的文件、目录或软链接，也不沿目标父目录软链接写入。链接失败时回滚 worktree、branch 与 Workspace metadata，回滚失败时保留 error 记录供处理。删除 worktree 只移除链接，不删除源内容；未被新 worktree 的忽略规则排除的链接按普通未跟踪文件参与删除风险检查。

得到：

```text
Project
llama.cpp

base checkout
/data/allen/llama.cpp

        │
        ├── Workspace A
        │   ~/.superthread/workspaces/llama.cpp/nvfp4-kernel
        │
        └── Workspace B
            ~/.superthread/workspaces/llama.cpp/benchmark
```

本机和远程 Device 都使用所属 Device 用户的 home 目录：

```text
~/.superthread/workspaces/{project-id}/{workspace-name}
```

Runtime 必须在对应 Device 上解析 home 目录，不能把带引号的字面 `~` 当作路径传给远程命令。

---

# 12. Workspace Lifecycle

MVP 生命周期保持极简：

```text
creating
   │
   ▼
 ready
   │
   ▼
 delete
```

失败：

```text
creating
   │
   ▼ rollback metadata
 not created
```

创建 Git worktree 失败时，不保留一个可见的 Workspace 记录。旧版本遗留且没有 worktree path 的 `error` Workspace 可以直接删除 metadata，不执行 Git 命令。

不引入：

```text
Executing
Blocked
Review
Done
```

这些属于 Task / Workflow，而不是 Workspace。

---

# 13. Workspace Delete

### Submodule 改动摘要与留存

- Finish 与单独删除在清理前同时采集主仓库 commits，存入各 Workspace 的 `workspaceChanges[].changes.repository`（可选，含 `currentCommit`、完整 `commits: { hash, subject }[]` 与可选 `warning`）。范围为创建时固定 commit 到本次固定 HEAD 的 Git 可达差集，不依赖当前 base 或是否已合并，不按日期或作者过滤，包含 merge 带入的历史；主仓库不使用子模块的 20 条展示上限。main 目录 Workspace 同样采集。Changes 页提供带数量的可展开列表，并复用复制、导出及明确追加到 Doc；不自动改写正文。记录沿用 pending/deleted/failed、按 workspace ID 重试及结束/恢复/重启保留规则。
- 创建时为空 Git 仓库记录 `gitBaseline.unborn: true`，之后从首个 commit 开始采集。旧 Workspace 仍使用明确标注的 inferred 起点；unknown 起点显示不能确定期间提交。已保存的旧摘要没有 repository 字段时显示「当时未采集」，不反推已删除 worktree 的历史，不需要快照迁移。重写或切换历史导致起点不再为 HEAD 祖先时显示警告；被 reset/rebase 丢弃、不再可达的提交不包含在范围中，也不声称所有提交均由本次工作作者创建。已知起点但对象缺失或 Git log/SSH 读取失败会阻止清理，不保存假空列表。

- schema 17 为 Workspace 增加可选 `gitBaseline`，为 WorkThread 增加可选 `workspaceChanges`；均为所属对象的嵌入数据，不引入新的顶级领域对象。旧快照不回填虚假的创建起点。
- 新 Git Workspace 在启动默认终端前记录固定主仓库 commit 和可读取的各级 submodule 起始 commit；worktree 在复制/链接文件之前捕获。未初始化 submodule 的起点由该固定 commit 中的 gitlink 解析，之后初始化不会重新设置起点。直接目录 Workspace 可记录当时已检出的子模块版本；起始已带未提交文件时标记归属不确定，避免将既有工作归为本次开发。创建时无法捕获则记录 unknown，不阻止工作区创建。
- 旧 Workspace 使用当前 Git 历史的 merge-base 推导起点，明确标为 inferred，说明原始创建点未知；无法推导或缺少对象时标记 unknown。当前 base branch 的移动不能改变新 Workspace 的固定起点。
- 单独删除采用应用 Modal，和 Finish 共用逐项摘要，显示路径、本次是否涉及改动（未发现变化/文件变化/版本更新/新增/删除/无法确认）、起始/当前 commit、未提交/未跟踪状态、相对当前 base gitlink 尚未合入的提交。父仓库 index 中记录的版本与实际检出 HEAD 不同时单独显示，已暂存但未检出的版本更新仍计入本次变化和未合入风险。详情列出文件路径和起点后的提交 hash/subject，每个子模块最多显示 100 个文件和 20 个提交，截断时明确说明。纯版本变化不推断代码作者；摘要不是对改过后完全撤销的编辑行为的完整审计。
- 当前删除风险与本次改动分开：已合入当前 base 的提交仍能显示为本次版本变化；检查不完整仍是可确认警告。未初始化且无风险的子模块无需额外 force。main Workspace 仅展示摘要，继续保留项目目录，不因子模块改动要求 force。
- 预检查、刷新与取消不写入删除记录、不停止终端；worktree 检查可 fetch 更新 Git 远端跟踪 ref，但不修改本地分支、文件或 index。用户确认后，线程所属 Workspace 的完整摘要先保存为 pending，再清理 Git/终端，成功后与 metadata 删除一起保存为 deleted；清理失败保存 failed 和错误。应用中断遗留的 pending 显示“结果未确认”，不能声称删除成功。重试按 workspace ID 更新同一记录，保留已成功项的摘要，整组 Finish 仍仅在全部清理成功后结束。
- 删除开始前同时将摘要保存为 Workspace 的可选 `deletion` 清理凭据，独立 Workspace 也保留，成功清理时随 Workspace metadata 移除；无需迁移旧快照。部分删除或应用中断后，Delete / Finish 只向前继续，不重建 Git 或目录。只有存在匹配 Workspace ID、路径和分支的 pending/failed 凭据时，才允许进入恢复；旧 WorkThread 可使用 Changes 中已有的同类记录。Git worktree 完整时仍执行最新 base/risk/commit 检查；Git registration 或 `.git` 已被移除时保留原起点、commits、submodule 摘要和检查时间，不再尝试从残缺目录重新采集历史，并提示剩余文件无法检查新增改动，要求显式逐项确认后继续清理。
- 恢复清理重新检查所属 Device 的目录与精确 worktree registration：目录尚存时重试删除，目录或对应分支已不存在时按该步骤已完成继续，仅清理对应 registration、branch、Session/tabs 和 Workspace metadata，不全局 prune，不使用 sudo。权限不足继续保存失败记录，提示用户在所属设备修复权限或手动移除目录，再 Refresh checks 并重试 Delete / Finish；不能将 SSH、权限或探测失败当成目录不存在。远端恢复探测要求 Python 3；清理拒绝指向其他位置的 Workspace 软链接及 base checkout（包括别名）或其祖先目录。全部 Workspace 清理成功后 Finish 才结束，保留原摘要、Doc、TODO 和项目关联；
- WorkThread 的 Changes 页签提供摘要、结果、复制 Markdown、原生保存对话框导出 `.md`，在 Workspace 删除、Finish、结束与重启后保留。Add summary to Doc 明确追加到当前本地草稿后自动保存，不由删除流程自动重写用户文档。导出取消或失败不影响已有目标文件。
- 独立 Workspace 提供相同的复制和导出能力，成功删除后结果对话框保持打开，Done 才关闭；独立摘要不作为新的全局历史集合保存。
- 新窄 IPC `inspectWorkspaceDeletion(id)` 预检查（含必要的 base fetch）；`exportWorkspaceChanges(markdown)` 校验有界文本并通过所属窗口的原生保存对话框写入本机，renderer 不获得通用文件写入能力。`deleteWorkspace` 返回删除结果摘要，执行前仍重新 fetch 并检查风险。

删除 `main` Workspace 只停止其 Session 并删除 Workspace、Session、BrowserTab 与 FilePreviewTab metadata；保留 base checkout 目录、文件、Git 分支及 ProjectCheckout 记录。即使选择 Force Delete，也不删除 main 目录。旧记录缺少或错误标记 `kind` 时，如果 Workspace 路径与 base checkout 路径相同，仍按此规则处理。

删除 `worktree` Workspace：

1. 在所属 Device 的 base checkout 中先 fetch 最新远端 base，再检查未提交修改、未跟踪文件，以及相对该 base 尚未合并的提交。优先使用本地 base branch 配置的 upstream remote/branch；无 upstream 但存在 origin 时使用 origin 同名分支；base 本身是远端跟踪 ref 时刷新其对应 remote/branch（支持 remote HEAD）。无可用远端映射的本地 ref、仅本地 upstream、tag 或固定 commit 继续在本地比较。fetch 仅更新对应远端跟踪 ref，不 pull、不切换或移动本地分支、不递归 fetch 子模块；每次检查固定 fetch 后的 commit，主仓库与 submodule 共用该版本。fetch 最长等待 30 秒；远端不可用、分支删除或认证失败时检查报错，不能回退到旧 ref 或通过 force 绕过，且不停止终端或删除 Workspace。打开删除弹窗、刷新与实际删除前的复查均采用该规则；创建 worktree 仍不隐式 fetch。提交历史不包含原分支时，补充检查合并结果；若无冲突且合并后的 tree 与 base 相同，视为内容已合入，兼容 squash merge 及其后 base 的更新。检查不修改 checkout/worktree 的文件或 index；仍有内容差异、合并冲突或 Git 不支持该检查时，保留未合并警告。单独删除与 Work Thread Finish 使用相同规则。
   - 递归检查已初始化的 submodule，按路径提示未提交修改、未跟踪文件和当前 HEAD 中尚未合入刷新后 base 所记录 submodule 版本的提交；嵌套 submodule 沿 base 中记录的 gitlink 逐级比较，不以 Workspace 中已暂存或已提交的新 gitlink 作为基准。子模块自身不 fetch；忽略 submodule 的用户配置不能隐藏这些风险。无法验证 submodule 状态、base 缺少对应 gitlink 或本地缺少比较所需对象时，提示检查不完整及潜在代码丢失风险，仍允许用户确认后删除。
   - 相对起点未变化、没有自身未提交/未跟踪文件且检查完整的 submodule 不产生删除警告，也不要求额外 force 确认，即使其已有版本相对当前 base 存在未合入提交。起点已检出 HEAD 与父仓库记录的 gitlink 可以不同，分别比较对应的起始版本，不能把已有差异算作本次版本更新。嵌套模块的文件和版本变化在所属模块单独检查，不把嵌套状态向上重复标成父模块的未提交文件。实际改动的未合入提交、未提交/未跟踪文件及检查不完整仍为可确认警告；用户取消时不停止终端、不删除目录或记录。通过风险检查及必要的用户确认后，已初始化的 submodule 自动使用 Git 所要求的 `git worktree remove --force`，单独删除与 Finish 共用该流程。未初始化的 submodule 不额外要求 force。
2. 停止所有 Session
3. 删除 Git Worktree
4. 删除对应 Branch
5. 删除 Workspace、Session、BrowserTab 和 FilePreviewTab metadata

Runtime：

```bash
git worktree remove <workspace-path>
git branch -D <workspace-branch>
```

如果存在未提交修改、未跟踪文件或未合并提交：

```text
Workspace delete blocked.
```

默认禁止删除。

用户必须明确选择：

```text
Force Delete
```

才允许：

```bash
git worktree remove --force
git branch -D <workspace-branch>
```

只有在 PTY/连接、Git worktree 和 branch 删除成功后，才删除持久化 Workspace、Session、BrowserTab 与 FilePreviewTab 记录。失败时必须保留 metadata，避免 UI 状态与实际 Git 状态失配。

---

# 14. Session

Session 表示 Workspace 中一个 Terminal Session。

```ts
interface Session {
  id: string

  workspaceId: string

  name: string

  status:
    | "running"
    | "exited"
    | "restore-failed"

  kind: "shell"

  order: number

  shell: string

  pid?: number
  cwd?: string
  activityStatus?: "idle" | "busy" | "waiting-input" | "unknown"
  exitReason?: "process-exit" | "user-closed" | "runtime-stopped" | "restore-failed"
  exitCode?: number
  restoreError?: string
  resultUnread?: boolean

  createdAt: Date
  exitedAt?: Date
}
```

例如：

```json
{
  "id": "session_123",
  "workspaceId": "ws_nvfp4",
  "name": "Terminal 1",
  "status": "running",
  "kind": "shell",
  "order": 0,
  "cwd": "/data/workspaces/nvfp4-kernel",
  "activityStatus": "idle",
  "shell": "/bin/zsh"
}
```

`status` 描述 PTY 生命周期；`activityStatus` 描述能可靠观测到的活动。本地 Terminal 通过本地进程组采样区分
`busy` 与空闲，命令完成后未读结果为 `waiting-input`，查看后为 `idle`。远程 Terminal 只保留交互 SSH
连接，存活时活动标记为 `unknown`；不得为了判断忙闲周期性创建 SSH，也不得把未知状态展示为空闲或忙碌。

---

# 15. Terminal Runtime

- Terminal 的选区通过系统剪贴板复制，支持 Cmd+C 和原生 Edit → Copy；Ctrl+C 保留中断进程语义。全屏应用接管鼠标且没有终端自身选区时，Copy 转发标准 Ctrl+Insert 复制请求，由应用复制其内部选区。macOS 仍可按住 Option 拖动强制选择终端文字。
- 支持 tmux、Codex 等 CLI 发出的 OSC 52 剪贴板写入（UTF-8 文本，最多 2,000,000 字节），使 tmux 配置的鼠标选中后自动复制可到达本机系统剪贴板。本机和 SSH 终端使用相同处理；不读取或向 CLI 返回剪贴板内容，忽略无效、空或超限请求，历史重放不触发剪贴板写入。

Workspace 的新建 Terminal 菜单提供 `Custom…`，可创建、编辑和删除 Device 下的自定义终端入口。每个入口包含名称和启动目录，名称在同一 Device 下忽略大小写唯一；不同 Device 可使用相同名称。入口作为 Device 配置持久化，不引入新的顶级领域对象。Workspace 菜单只显示其所属 Device 的入口，同一 Device 的多个 Workspace 复用同一组入口。

点击入口会在该 Workspace 中新建普通 shell Session，由 Workspace 所属 Device 在指定目录启动。保存和启动时均验证目录存在并可访问，`~` 按所属 Device 的用户 home 解析；目录不存在、Device 不可用或入口不属于当前 Device 时显示错误，不回退到 Workspace 目录。Session 保存实际启动目录，恢复时继续使用该目录。编辑或删除入口不影响已创建的 Session，也不修改 Workspace 的路径、worktree 或 Git 分支。

创建 Session 只支持普通 shell Terminal：

- `shell`：普通 Terminal，在 Workspace 当前目录启动 shell。

不提供 Workspace tmux / iTerm 集成；用户可在普通 Terminal 中自行运行 tmux 等 CLI。旧快照的 tmux 名称仅作为兼容 metadata 保留，不再探测、创建或 attach tmux，不启动 iTerm。

新建 Terminal 后，Renderer 必须立即展示并选中仅存在于 UI 状态中的初始化标签页；
成功后用持久化 Session 替换该标签页，失败后保留错误、Retry 和 Close，且 Retry 复用同一标签页。
未创建成功的初始化标签页不得写入持久领域数据。

Terminal 输入保留 xterm 的原生 IME composition 处理，并补齐输入法在按键按下期间直接提交
`insertText`、没有 keypress 的路径，确保中文全角标点首次输入即生效且不重复。普通 Enter
仍发送回车；非 composition 期间的 Shift+Enter 发送标准 CSI-u `ESC [ 13 ; 2 u`，让 Codex
等 CLI 区分换行与提交。本机和 SSH 终端使用相同编码，不探测前台应用；输入法候选确认键
继续交给 xterm，不将候选确认误编码为 CLI 换行。

普通本地 Session 的周期性活动检查只运行本地 `ps`，不得启动登录 shell。远程 Session 不进行后台
SSH 活动查询，不创建 PID 探测文件，不读取 Codex index，也不为工具查找或会话恢复建立周期查询。
关闭 Terminal tab 或退出应用时即时检查真实进程树，只把仍有前台、后台或暂停任务的 Terminal
列入运行程序确认，显示 Workspace、Terminal 名称和程序名；只有空闲登录 shell 时直接关闭或退出。
不使用持久化 PID、`status=running`、历史活动状态或远程 `unknown` 推断正在运行程序。
远程 shell 启动时通过原交互 PTY 的带随机标识 OSC 帧一次性报告 shell PID，主进程剥离帧并仅在
当前 runtime 内保存；不落盘、不增加后台 SSH。显式关闭/退出时按设备合并一次有超时的 SSH `ps`
查询；无法检查（如连接建立中、SSH 不通、权限或命令不支持）单独列为「无法确认」，不冒充运行程序。
取消确认保留 Terminal；重复退出或关闭同一 Terminal 不叠加弹窗。已退出任务和 zombie 不算运行，
已脱离终端且不再属于 shell 进程树的服务不在此检查范围。macOS 仅关闭窗口仍保留 PTY，不做终止确认。
创建 Session 的 UI、IPC 和 runtime 只接受 shell；Codex Resume 仅在新 shell 中一次性执行 CLI 恢复命令，不新增 Codex Session kind、后台探测或持久化的自动恢复命令。不提供 tmux / iTerm 集成。
用户仍可自行在普通 shell 中运行任何 CLI。

### Codex 会话记录

Device 增加 `codexRecordingEnabled` 配置，界面标签为「启用 Codex 会话记录」。新 Device（含首次安装创建的本机 Device）默认开启；旧 Device 缺失该字段时保持关闭，不回填、不读取历史 Codex ID 或记录。已有 Device 可以在 Devices 页勾选并保存；远程 Device 的新增、编辑配置也提供开关。关闭立即停止保存新观察，已有记录继续保留；开启后需新建或重新启动内嵌 Terminal 才能加载集成。

All devices 中，每台设备以紧凑的一行展示记录开关、简短安装状态和操作，空间不足时换行；仅有未保存更改时显示 Save recording setting，已开启且无更改时提供 Reinstall collector。通用使用方式、依赖及可选 `/hooks` 信任说明在页面集中展示一次，默认折叠，安装失败详情直接显示在对应设备卡片内。新增/编辑设备表单的通用说明也默认折叠。

新增/开启时通过该 Device 已有的执行方式自动部署 Python 3 采集脚本到 `~/.superthread/integrations/codex/`，不需要 root。仅合并 `$CODEX_HOME/hooks.json`（默认 `~/.codex/hooks.json`）中的 SuperThread `SessionStart` / `UserPromptSubmit` 命令，保留其他 Hook，修改前备份。安装幂等、原子写入，格式无效时保留原文件并显示错误。安装失败不阻止保存 Device 或使用普通 Terminal；Devices 提供错误详情及 Reinstall collector 重试。安装成功只表示文件已安装，不宣称 Hook 已受信任；用户需要在 Codex `/hooks` 首次确认信任，SuperThread 不绕过信任检查。

仅覆盖 WorkThread 下的本机/SSH 内嵌 bash、zsh Terminal，不覆盖 iTerm、tmux 或其他 shell。直接运行 `codex` 时，集成不添加 `--no-daemon`，而是在设备用户私有的临时目录中为本次启动建立 Unix socket 转发层，通过 Codex 自带的 `app-server proxy` 连接原共享 daemon；CLI 增加指向该转发层的 `--remote unix://…`，原有参数继续传递。新会话必须显式通过 `--cd` 传入本次终端实际 cwd，不能使用 daemon 的默认目录；用户明确指定的 `-C` / `--cd` 优先，其中相对路径按终端 cwd 转为绝对路径。resume/fork 未明确指定目录时不注入默认 `--cd`，保留已有会话的目录选择。缺少 daemon 时使用其官方 start 命令启动，不另建隔离 daemon，不停止或重启既有 daemon。原 WebSocket 握手、协议字节、请求和通知原样转发，运行会话仍能被连接同一设备服务的本地 Codex 发现与接管。共享模式不依赖 Hook 信任或 daemon 继承的环境，不新建网络监听、SSH 连接或周期查询。

关联只依据该连接发出的 `thread/start` / `thread/resume` / `thread/fork` 请求与相同 request ID 的成功响应；从响应取真实会话 ID 和 cwd，不按目录、进程 PID、时间或其他客户端的广播通知猜测。从已确认响应的 `thread.name` 以及已关联会话的 `thread/name/updated` 通知采集原生会话标题，重命名时更新，清空名称时回退到提问摘要；未关联会话和临时辅助会话的名称不能建立关联。完整标题限制为 4096 个 Unicode 字符，不按提问摘要规则截短。记录已关联会话的 `turn/start` / `turn/steer` 成功响应对应的首条提问摘要，不从恢复响应中的历史正文提取，也不记录仅由其他客户端提交的提示词。不同 Terminal 即使 cwd 相同、RPC request ID 相同或共享 daemon 早于它们启动，也保持独立关联。未知或超限协议数据仅停止观察，仍原样转发；不确定、失败和重复响应不能新增记录。请求参数或响应 thread 明确标记 `ephemeral: true` 的临时辅助会话（包括自动标题生成）不建立记录关联，也不记录其后续 turn 提问；缺失、null 或 false 标记保持旧协议兼容。不按标题文本、目录或时间合并不同 ID 的正常会话。旧记录未保存临时标记，升级不按提问摘要猜测删除历史记录。内存缓冲、待确认请求和关联数量均有上限，不落盘对话正文或请求日志。

转发目录权限 0700，socket 权限 0600；CLI 结束时关闭它自己的连接与 proxy 子进程并移除 socket，不能终止共享 daemon 或其他客户端。转发层随原 shell PTY 运行，关闭窗口或 renderer 断开不影响其运行；关闭 Terminal / 退出应用沿用现有程序确认流程。协议能力探测或初始准备失败时，显示提示并以原参数运行 Codex，不静默强制隔离模式。会话启动后传输失败由原 CLI 报错，不自动重发创建或提问请求。显式 `--remote`、非交互 exec/review、管理子命令以及自定义配置/执行器等可能改变 daemon 选择的启动不接管；其 CLI 行为保持原样。升级后在设备上新建 Terminal 或 Reinstall collector 替换已安装脚本。

用户显式运行 `codex --no-daemon` 时保留 Hook 采集，需通过 `/hooks` 信任已安装的 Hook；该模式绕过共享服务，运行会话不能同时在本地 Codex 中共享。Hook 只使用本次明确隔离进程的标识，并拒绝旧版本残留的记录上下文。所有模式保留正常登录 shell 启动文件，不修改用户的 shell 配置，不绕过 Hook 信任或权限确认。

Terminal 启动时生成只用于当前 PTY 的随机标识。转发层（或明确隔离进程的 Hook）将真实 Codex `session_id`、事件、cwd、原生标题或截断至 160 字符的提问摘要，通过原 PTY/SSH 输出通道的私有 OSC 帧回传。主进程增量解析、校验标识/事件/大小，剥离帧后才发送到 renderer 和 replay；无新后台 SSH、HTTP 服务或周期查询。通过 Terminal → Workspace → WorkThread / Project / Device 关联，不能按 cwd 猜测归属。同目录多个 WorkThread 不混记；独立 Workspace 没有 WorkThread，因此不生成此类记录。

记录是 WorkThread 的 `codexSessions` 值记录，不改变代表 shell PTY 的 `Session`，不引入 Agent / Task / Workflow。保存 Codex ID、项目 ID/名称/code、设备 ID/名称、Workspace ID/名称、首次 Terminal ID、cwd、可选原生会话标题 `sessionTitle`，以及首条观察到的提问摘要（独立保留为 `title` / `titleSource: prompt`，回退展示时明确标注「提问摘要」）、首次/最近观察时间。不保存完整提示词、会话正文或历史日志。按 `(workThreadId, projectId, deviceId, codexSessionId)` 去重；resume / compact 同一 ID 不增加数量；新建、clear 或 fork 产生新 ID 时新增。一个 ID 在不同 WorkThread 中被使用时，各线程记录自己观察到的关联。

WorkThread 的 Document / Todos / Changes 后增加 **Codex (数量)** 页签，支持同样的键盘导航，按 Project 分组、组内按最近观察时间倒序展示记录；数量为唯一会话数，不是进程启动数、提问数或完整历史总数。没有记录时说明开启、新 Terminal 和普通 `codex` 即可同时记录与保留桌面共享；版本不兼容时优先升级，显式 `--no-daemon` 配合受信任 Hook 是可选方案。每条记录末尾提供 Resume 按钮；正文查看和删除记录仍不支持。关闭 Terminal、删除 Workspace、Finish、结束、重启均保留记录及项目/设备名称快照；删除整个 WorkThread 才随之删除。

#### Codex 读写 WorkThread Document

当前 Mac 或 SSH Device 的 WorkThread Workspace 内，新建 Bash / Zsh Terminal 并运行普通交互式 `codex`，在共享 daemon 的会话内接入 `superthread_document` MCP。会话记录开关独立控制元数据采集。独立 Workspace、外部终端和绕过共享 relay 的启动方式没有新文档授权。主进程根据真实的 Session / Workspace 关联签发凭证。模型可以按需读取已保存 Markdown，按版本追加或替换唯一匹配的原文。终端关闭或断开时释放它持有的授权。同一应用运行期内从正确 WorkThread 恢复时可重新取得该会话的绑定。通过内置 relay 从另一 WorkThread 恢复或 fork 已绑定会话会收到明确错误。新启动的 Mac 进程会使旧桥凭证失效，仍在共享 daemon 内加载的旧会话可能需要卸载后重新恢复。

本地终端连接 Mac 回环 MCP 服务。每个已保存的 SSH Device 自动拥有独立的 **Codex Document** 反向转发，远端回环端口由应用分配，转发到 Mac 回环 MCP 服务。在设备卡和编辑页面的 SSH tunnels 区域常驻展示实际映射及连接状态。设备卡仅折叠自定义映射。该项由运行时生成，不能编辑、移除或作为自定义映射保存。沿用现有连接保活和重连规则。SSH 设备需允许 reverse TCP forwarding，且 `GatewayPorts` 不强制公开监听。转发失败不会阻断普通终端，新 Codex 会话可以在没有 Document 工具的情况下启动。

主进程在串行持久化事务内核对文档版本。旧文档初始版本为 0。每次成功修改更新现有文档的时间、版本和搜索结果。打开的干净编辑器应用新正文，存在冲突的草稿保留在编辑器和本地恢复存储中。冲突可查看当前保存版本，再明确采用保存版本或以草稿替换，并再次校验版本。CLI 的过期写入返回冲突，避免重试时重复追加。

#### Codex 创建有序 Work Threads

在 Work Thread 或独立 Workspace 的本地或 SSH Bash / Zsh Terminal 中启动交互式 Codex，SuperThread 将 `$plan-superthread-okr` 安装到该设备的 Codex 技能目录。用户可提供 OKR，或请 Codex 读取当前 Work Thread 的 Doc。Terminal 的来源由实际 Workspace 关联决定，切换工作目录后仍可使用。授权独立于 Codex 会话记录开关。

- `list_work_threads` 返回全局 Active、Planned、Pending 线程的 ID、名称、状态、前序 ID 和保存的 Doc 摘要。每页最多 25 项，用 `nextAfterId` 继续分页。Codex 对照现有工作识别重复、重叠和依赖冲突，展示整批方案，待用户确认后复查并创建。比如「读完两本书并写一篇比较笔记」可安排为「精读第一本 → 精读第二本 → 写比较笔记」，每条 Doc 标明对应的关键结果与完成标准，Todo 保存具体行动。

- `create_work_threads({ threads })` 接收按顺序提交的 1–20 条计划。每条包含唯一临时 `key`、`name`、Markdown `content`，可附最多 30 个原生 `todos`，每项包含 `title` 和可选 `date`（YYYY-MM-DD）。
- `predecessor` 可引用本批较早条目的 key。Work Thread Workspace 也可使用保留值 `current` 指向来源线程。省略时可独立开始。存在前序时，`activation` 默认 `manual`，也可指定 `automatic`。多个条目可等待同一前序。
- 主进程在单次事务内复核会话授权和前序，验证名称与 TODO，再一起保存。失败时整批无效。返回结果按提交顺序给出临时 key、真实 ID、名称、状态、前序 ID、激活方式和 TODO 数量。
- 新线程以 Planned 状态按提交顺序加入侧栏。它们继承来源线程的项目和设备关联，或独立 Workspace 的 checkout。Workspace 配置保持为空，全部新线程留待后续激活。前序以 Completed 结束后，后续按原有手动或自动规则开始。

#### 侧栏 Activity 视图

侧栏默认为 Workspace 视图，通过标题栏的 Activity 图标按钮切换到活动视图，再次点击返回 Workspace；不使用 tab 或 segmented 切换栏。Activity 按钮在选中时高亮，使用 aria-pressed 表达状态。切换只改变侧栏内容，保留当前 Workspace 和 Terminal；选择偏好保存在 renderer 本地，旧版 Codex 视图偏好重置为 Workspace。Activity 视图汇总本应用已采集、仍打开的 Codex CLI 会话，以及真实进程树检查确认有程序的普通 Terminal，涵盖所有线程（含 Pending）与独立 Workspace。Codex 优先展示原生会话标题，未命名时回退到首条提问摘要，再缺失时使用短 ID；标题单行超长省略，悬停或键盘聚焦条目时显示包含完整标题的提示框，支持鼠标移入提示框阅读、Escape 关闭，点击条目仍直接切换终端，普通条目展示 Terminal 名称与程序名；均保留线程、Workspace、设备、项目上下文。点击打开原 Workspace 并选中原 Terminal，不新建或 resume 会话；Pending 线程可从详情和 Activity 打开已有 Workspace，仍保持挂起且不加入全局 Workspace 列表。

普通 Terminal 的 active 指有前台程序占用终端，尚未回到原登录 shell 的可输入提示符。`TerminalRuntime.inspectForegroundPrograms` 按真实 `pgid` / `tpgid` 判断：终端前台进程组必须与 shell 进程组不同，且有仍存活的前台子进程；后台、暂停、zombie 任务和已交还 shell 输入的终端不纳入，不使用历史 busy、运行标记或输出频率推断。关闭 Terminal / 退出 SuperThread 继续使用独立的 `inspectPrograms` 检查全部前台、后台与暂停任务，不将退出检查结果写入 Activity 缓存。已有 Codex 条目的 Terminal 不再重复展示普通程序条目；无法检查的 Terminal 单独列入可展开的「Could not check terminals」，不计入确认 active 数量。

`inspectTerminalActivity({ scope: "local" | "remote" })` 是严格校验的窄 IPC，不能指定 PID、命令或任意路径。主进程按设备选择终端并合并同 scope 并发请求；前台检查结果仅在内存保存为 `terminalPrograms` 并合并到读取快照，不落盘。Activity 打开时每两秒检查本地进程树及前台进程组；切出视图或窗口隐藏后停止此类检查。远程只在打开视图、新增远程 Terminal 或手动 Refresh 时按设备合并 SSH ps，不因焦点、网络恢复或定时器创建周期查询。查询超时、PID 尚未报告或前台进程组不可用时显示无法确认。前台程序结束、转入后台或暂停并交还 shell 输入后，下一次成功检查移除普通条目；PTY 关闭或 SSH 断开时立即清理，查询期间退出不能重建条目。远程结果为最近一次按需检查所得，界面说明打开视图或 Refresh 时更新；关闭或退出仍重新检查真实进程。

Codex 运行状态独立于历史 `codexSessions`：采集 launcher 每次生成随机 `runId`，通过原有私有 OSC 帧随 SessionStart / UserPromptSubmit / SessionTitle 回传，launcher 退出时发送 LaunchEnd。同一 invocation 切换或 fork 会话时替换当前关联；不同终端或 invocation 各自保留。等待输入仍算运行；退出 CLI、PTY 结束或 SSH 断开时移除。显式隔离模式由 launcher 等待 CLI 并在退出后回传事件，保留原前台进程组与信号行为。主进程仅以内存 map 管理并将 `runningCodexSessions` 合并到读取快照，不写入持久化数据；重开窗口保留，应用重启不信任历史 PID/状态。Codex 元数据链路无需周期查询或新增 SSH 连接。旧版无 runId 元数据只更新历史，不能据此认定仍在运行；升级后使用新 Terminal/采集器的下一次 CLI 启动。未开启记录、不兼容或明确跳过采集的启动不会生成 Codex 条目，但仍可在真实进程检查后作为普通 Terminal 显示。

#### 从记录恢复 Codex

`resumeCodexSession({ workThreadId, projectId, deviceId, codexSessionId })` 是独立、严格校验的窄 IPC，只接受记录标识，不能指定 shell 命令或任意路径。主进程按完整标识查找 WorkThread 已保存的记录，验证线程 active、原 Workspace ready 且仍属于同一线程/项目/设备，阻止 Finish 或 Workspace 删除期间启动。结束、已删除或不可用的原 Workspace/设备在记录旁显示不可用原因，不自动恢复线程或创建替代 Workspace。

主进程在记录所属 Device 验证 cwd 可访问，创建新的普通 shell Session（不复用首次观察 Terminal），在真实登录/交互 shell 的启动文件加载后执行 `codex resume <安全引用的 session ID>`，并在界面选中该 Workspace 和 Terminal。本机和 SSH 共用此流程；远程仍只有该 Terminal 的一个交互 SSH 连接，目录验证只在点击时按需执行。检查期间结束、删除等状态变化须重新验证；同一记录的并发点击只创建一个 Terminal。

保持原 Codex 配置、权限确认与共享 daemon 行为；记录开关关闭时仍允许恢复已有记录。recording 开启时继续使用采集集成，resume 同一 ID 不增加 Codex 记录。找不到命令、会话不可用或设备连接错误由原生终端/CLI 展示，不创建新 Codex 会话作为替代。退出 Codex 后回到可用 shell；一次性恢复命令不写入 Session，也不会在重开窗口、应用重启或恢复退出的 shell 时重放。

创建普通 Session：

```text
Workspace
/data/workspaces/nvfp4-kernel

        ↓

PTY
cwd=/data/workspaces/nvfp4-kernel

        ↓

/bin/zsh
```

Runtime：

```text
Session Manager
       │
       ▼
PTY Manager
       │
       ▼
Shell Process
```

需要支持：

```text
stdin
stdout
stderr
resize
exit
rename
reorder
mark viewed
```

UI 和 Runtime 之间：

```text
Terminal UI
     │
     │ websocket / local IPC
     ▼
Session Runtime
     │
     ▼
PTY
```

---

# 16. Session Persistence

MVP 的“持久”定义：

> UI 页面关闭或 Desktop App 断开，不杀掉 PTY process。

例如：

```text
Terminal
$ make -j32

Desktop App closed

        ↓

make continues running
```

重新打开：

```text
Desktop App
     ↓
Workspace
     ↓
Session
     ↓
Reconnect PTY
```

重新连接时，Runtime 返回带单调序号的终端历史快照；UI 必须先完成历史解析，再接通输入转发，并只追加快照序号之后的实时输出。历史回放不得把终端能力查询产生的响应再次写入 PTY。

Desktop Runtime 启动时必须核对持久化 Session 与真实 runtime 状态，不能信任旧 PID。上次退出或连接中断时仍标记为 `running` 的 Session 会按 Workspace 批量恢复；恢复时使用各自记录的 `cwd` 启动普通 shell。schema 13 将旧 Codex 标签迁移为已退出的普通 shell，保留 id、名称、目录、顺序与旧 conversation ID 参考值，清除旧 PID 与专用运行状态；用户可手动 Resume，不自动执行 Codex。旧快照中的内嵌 tmux Session 迁移为 Workspace 的唯一 `tmuxSessionName`，不再恢复内嵌 PTY。

单个 Session 恢复失败时只影响自身：状态变为 `restore-failed`，保留 `restoreError`，UI 提供 Resume 重试和新建同类型 Session 入口。其他 Session 的恢复继续执行。

用户主动关闭 Terminal tab 时，Runtime 关闭当前 PTY 或远程连接，并删除该 Session 的持久化记录。主动关闭的 Terminal 不会在下次打开 Workspace 时自动恢复。Terminal 名称、顺序、类型、工作目录和恢复标识需要持久化。

Session 进入 `exited` 或 `restore-failed` 状态后，Terminal 页面中央提供 Resume 操作。Resume 保留原 Session 的 id、名称与标签页，在记录的 cwd 或 Workspace 路径中重新启动 PTY，并将 Session 状态更新为 `running`；它不承诺恢复已经退出的 shell 进程内存或历史终端缓冲。

切入 Workspace 时，若当前显示的 Terminal 为 `exited` 或 `restore-failed`，自动调用同一 Resume 流程，无需点击。每次进入只自动尝试一次；失败后保留错误和手动 Resume，再次离开并返回时可重新自动尝试。后台 Workspace、未选中的 Terminal、Browser 和 File Preview 不触发恢复；停留期间的进程退出也不触发循环重启，同一 Workspace 恢复进行中不重复提交。

Remote Session 的交互式 SSH 连接必须配置连接超时和 server keepalive。SSH 在 Session 创建、恢复或网络中断时退出，即使退出发生在持久化启动状态之前，也必须把原 Session 记录为 `exited` 并显示 Resume；不得遗留没有真实 PTY 的 `running` 状态。Resume 必须复用原 Session metadata。

内嵌 Remote shell 采用「断连后清理，重连新建 shell」策略，不承诺跨休眠保留程序。远端必须有 Python 3；缺失时显示安装说明并退出，不降级为无法清理的普通 SSH shell。每个交互连接启动一个非持久监督进程，通过内部 PTY 启动原登录 shell（包括可选的 Codex 采集/一次性 Resume），并报告该 shell PID。主进程收到就绪帧后每 5 秒经同一连接发送心跳；输入采用独立编码帧，心跳/缩放/关闭帧由监督进程消费，不进入 shell。SSH 认证期间仍允许正常输入，不发送协议帧；不新增周期 SSH 连接、远端 daemon 或 PID 文件。

远端连续 30 秒未收到心跳、收到关闭帧、连接 EOF/HUP 或 shell 自然退出时，监督进程清理自己创建的 OS session 内的 shell 和前台、后台、暂停作业；恢复暂停作业并发送 HUP/TERM，短暂宽限后发送 KILL。清理前核验当前 OS session 归属，不按用户名或缓存 PID 批量杀进程，不影响其他 Terminal 或共享 Codex daemon。通过 setsid 等方式主动脱离该 OS session 的独立服务不在范围内。进程不可中断的内核等待、系统权限限制等仍受操作系统约束。输出阻塞不能阻止心跳过期和清理；窗口关闭期间主进程继续发送心跳，停止整个 runtime 或电脑休眠才会失去租约。该机制仅覆盖升级后创建/恢复的内嵌 Remote shell，旧孤儿须先人工确认归属再清理。

应用监督保证的是终端作业的生命周期；sshd 的底层失效连接回收仍需服务器管理员在实际生效的 OpenSSH `sshd_config` 中配置 `ClientAliveInterval 15`、`ClientAliveCountMax 3`（约 45 秒），先 `sshd -t` 验证再 reload 对应 SSH 服务，重新建立连接后生效。客户端 `ServerAlive*` 仅保证本机发现断连，不能替代服务端设置。应用不自动修改管理员配置或按进程名终止 sshd。

退出整个应用时，如果存在本地忙碌 Session 或活动未知的远程连接，主进程必须展示确认提醒并列出这些 Session，避免关闭无法判断忙闲的远程工作。本地已知空闲 Session 不触发提醒。macOS 上只关闭窗口不触发该提醒，窗口关闭期间 PTY 和已经建立的 SSH 隧道继续存活并可重新附着，但不得不断创建新的 SSH。窗口关闭时取消待执行的隧道重试，禁止断线或系统唤醒触发后台重连；重新打开窗口后只恢复已断开的隧道，保留健康连接。原连接上的 keepalive 不创建新 SSH 进程或 shell。

---

# 17. Main UI

MVP 只实现一个主界面。

不做：

```text
Project Settings Page
Workspace Detail Page
Task Page
Agent Page
```

所有核心操作都在主界面完成。

布局：

```text
┌───────────────────────────────────────────────────────────┐
│ WorkThread / Project / Workspace               + New      │
├───────────────┬───────────────────────────────────────────┤
│               │                                           │
│ All workspaces│  Improve FP4 / llama.cpp / nvfp4-kernel   │
│ All threads   │  dev-cuda · work/nvfp4-kernel             │
│ All devices   │                                           │
│               │                                           │
│ Projects      │                                           │
│ llama.cpp     │                                           │
│ modelopt      ├───────────────────────────────────────────┤
│ sglang        │                                           │
│               │                                           │
│ ───────────   │              Terminal                     │
│               │                                           │
│ Work Threads  │  $ git status                             │
│ ▾ Improve FP4 │  On branch work/nvfp4-kernel              │
│   nvfp4-kernel│                                           │
│   llama.cpp   │                                           │
│ ▸ Benchmarks  │                                           │
│               │                                           │
├───────────────┴───────────────────────────────────────────┤
│ nvfp4-kernel     benchmark      quant-test                │
└───────────────────────────────────────────────────────────┘
```

---

# 18. UI Information Architecture

左侧栏通过 Tab 展示线程或独立工作区，完整总览入口分布在当前列表工具栏与底部，均一键可达：

```text
[Work Threads] [Workspaces]
All threads ↗           +
▾ Improve FP4           pin
  nvfp4-kernel
  quant-test
▸ Benchmarks
  ⏸ Waiting for server

切换 Workspaces Tab：
All workspaces ↗        +
  local-sandbox        pin

──────── 固定底部 ────────
Todos                  8
Projects
Devices
Settings             ⌘ ,
```

Work Threads 与 Workspaces 使用独立 Tab，默认选中 Work Threads，不再提供整个分组折叠。Tab 切换保留当前页面、终端选择、线程节点展开状态与各列表滚动位置，并跨重启记忆选中 Tab；支持左右方向键、Home / End 切换。Workspaces Tab 只列出独立 Workspace，线程所属 Workspace 继续显示在对应线程下。All threads / All workspaces 属于整个列表，单独进入总览；新建按钮位于同一工具栏右侧。

侧栏的 Workspace 统一使用两行布局：第一行显示 Workspace 名称，第二行显示「Device 名称 · Project 名称」，同项目在不同设备上的 Workspace 可直接通过设备名称区分。保留本机／远程图标，设备名称始终显示，不依赖颜色或悬停辨认。窄侧栏中设备名称最多占上下文行的 65%，项目名使用剩余空间，两者独立省略；悬停整行及无障碍名称提供完整 Workspace、Device 和 Project 信息。线程内与独立 Workspace 使用相同规则，保留现有分组、排序和点击／右键行为。

Project 和单个 WorkThread 都是 Workspace filter。侧栏中的 WorkThread 提供右键菜单，用于调整优先级或结束；展开后的 Workspace 提供右键菜单，用于编辑 Workspace 信息，其中只有名称可以修改。All projects 打开 Project 管理页面，可新增、重命名和删除未被 Workspace 使用的 Project。All work threads 打开 All / Active / Planned / Pending / Finished 管理页面，支持项目和文档更新时间筛选；All devices 打开 Device 管理页面，可查看连接状态和资源占用、添加或编辑 Remote Device、检测连接，并删除未被 checkout 使用的 Remote Device。Local Device 由应用管理，不能编辑或删除。结束 WorkThread 及其 Workspace 不出现在其他 active scope。

例如点击：

```text
Project: llama.cpp
```

显示所有 Device 上：

```text
llama.cpp

nvfp4-kernel
benchmark
loader-fix
```

点击 WorkThread 显示它包含的 Workspace：

```text
Improve FP4
├── nvfp4-kernel
│   llama.cpp
└── quant-test
    modelopt
```

---

# 19. Workspace Switcher

底部或顶部提供 Workspace Tabs：

```text
[nvfp4-kernel] [benchmark] [loader-fix] [+]
```

切换 Workspace：

```text
Workspace A
     ↓
Terminal Sessions A

Workspace B
     ↓
Terminal Sessions B
```

Terminal 永远属于 Workspace。

每个 Workspace 分别记住最后访问的 Session。切换到其他 Workspace 再返回时，恢复该 Workspace 上次选中的 Session；只有记录的 Session 已不存在时才回退到第一个可用 Session。

左侧栏和 All work threads 页面按 WorkThread 优先级排序。左侧栏的 WorkThread 行在悬停、键盘聚焦或右键点击时提供优先级快捷菜单；修改后立即持久化和重新排序，但不得改变当前 scope、展开状态或 Workspace 选择。创建 WorkThread 时可以选择优先级，默认为 Normal。

左侧栏可以整栏隐藏。隐藏时主界面只保留左上角展开按钮，按钮必须避开 macOS 交通灯。侧栏展开/隐藏状态、原宽度以及每个 WorkThread 的展开状态是本地 workbench 偏好，重开应用后保持。

侧栏隐藏时，独立 Doc 与 Workspace 的紧凑标题栏使用 52px 高度，与 AppKit 实际 16px 高、顶部边距 18px 的交通灯共用距顶部 26px 的中心线；保留左侧 112px 安全区。展开按钮、标题图标与文字垂直居中，底部分隔线以内阴影绘制，不占布局高度。侧栏展开及内嵌 Doc 的标题栏保持 40px。

---

# 20. Workspace Header

Workspace Header 固定为 40px 的单行，显示：

```text
nvfp4-kernel ▾ · dev-cuda · work/nvfp4-kernel       [⋯]
```

Workspace 名称优先保留，Device 与 Branch 使用次级文字。宽度不足时省略并可悬停查看完整文字，Header 与操作区均不换行；侧栏收起时保留 macOS 交通灯与展开侧栏按钮的安全区。点击名称展开现有详情浮层，查看 WorkThread、Project、Device、Type、Branch、Base 与完整 Path。

右侧提供 Workspace actions 菜单，不提供 Focus Mode。菜单提供 `Open in VS Code`、`New Workspace`、`Rename workspace…` 和 `Delete workspace`；标签栏 `＋` 仍负责新建 Terminal、Browser 和 File Preview。VS Code 对本地 Workspace 使用本地文件 URI，对 Remote Workspace 使用 Remote-SSH URI，并沿用 Device 已保存的 SSH user、host 和非默认 port。两类 URI 均携带 `windowId=_blank`：由 VS Code 按完整目录 URI 匹配并置前已打开的窗口，没有匹配时新建窗口，不替换其他目录的窗口；同项目的不同 worktree 按各自目录分别打开。Workspace 尚未 ready 时禁用外部打开操作；外部打开期间禁用对应菜单项。菜单或详情可通过 Escape 或点击外部关闭，Escape 将焦点归还入口。

有需要注意的 Session 时只显示一个紧凑计数标记，汇总正在执行、等待输入与恢复失败的数量；悬停及辅助技术可读取各项数量，标记颜色优先表示恢复失败、其次等待输入。远程未知活动不推断为忙碌或等待。

Terminal、Browser 和文件预览共用的标签栏固定高 32px，保留关闭、拖动排序及 ⌘1–⌘9；标签过多时横向滚动。Browser 和文件预览工具栏均为 32px，使用 28px 控件，文件预览顶部总高为 104px。普通 Browser 地址可编辑，文件路径保持只读并通过文件夹入口选择文件。正文、弹窗和全局 34px 控件不缩放。

---

# 21. Terminal Area

Workspace 默认创建一个 Session：

```text
Terminal 1
```

新增普通终端的默认名称从当前 Workspace 的 Session 数量 + 1 开始递增，跳过已有的同名 Session（包括已退出或恢复失败的终端）。命名在持久化时使用最新数据检查，避免删除终端后或同时重命名时自动生成重名标签；其他 Workspace 的名称不占用本 Workspace 的编号。显式指定的名称和自定义终端预设名称保持原有行为。

允许：

```text
+ New Terminal
Double-click Terminal name to rename
Drag Terminal tabs to reorder
```

例如：

```text
[Terminal 1] [Build] [Benchmark] [+]
```

不同 Session：

```text
Terminal 1
$ codex

Build
$ cmake --build build

Benchmark
$ ./llama-bench
```

全部：

```text
cwd = session.cwd || workspace.path
```

---

# 22. New Workspace Flow

点击：

```text
+ New
```

弹出：

```text
New Workspace

Work Thread
[ Improve FP4 ▼ ]

Project
[ llama.cpp ▼ ]

Device
[ dev-cuda ▼ ]

Name
[ nvfp4-kernel ]

Base Branch
[ master ▼ ]

                Cancel   Create
```

如果 Project 未 setup：

```text
llama.cpp isn't available on dev-cuda.

[Import Existing]
```

New Workspace 只提示需要先 Setup，并提供前往独立 Project Setup 操作的入口；不在该弹窗内执行 clone 或 import。完成 Setup 后，用户重新创建 Workspace。

独立 Project Setup 支持在 Local 或 Remote Device 上选择 base directory 后 Clone Project，也支持 Import Existing。

---

# 23. Add Project Flow

左侧：

```text
Projects
+ Add Project
```

MVP 两种方式：

```text
Import Existing Directory
```

或者：

```text
Git Repository URL
```

Import：

```text
Device: MacBook or dev-cuda
/path/to/repo
```

系统解析目录并读取：

```text
resolved path
name (optional override, otherwise folder name)
origin URL (optional)
default branch (Git roots only)
```

创建：

```text
Project
+
ProjectCheckout
```

Import 支持本机和远端普通文件夹、没有 origin 的 Git 仓库及完整 Git 仓库。只拒绝同一 Device 的重复实际路径；项目名称与 remote 可以重复。表单提供可选 Project name，并说明 Git 可选。失败保留输入；成功后 Project 列表显示 Device 与完整目录，普通文件夹不展示虚构的 Git 信息。Clone 继续使用 Git URL，并在完成后使用同样的目录判重。

---

# 24. Add Device Flow

MVP：

```text
File → Add Device
```

Device 通过左侧栏的 All devices 管理页面集中展示，但单个 Device 不作为 Workspace filter；它仍参与 Workspace 创建和运行时选择。

Local Device 自动存在。

Remote Device：

```text
Name
dev-cuda

Host
dev-cuda

SSH User
allen

SSH Tunnels (optional)
Local 3000 → Remote 127.0.0.1:3000
Remote 5432 → Local 127.0.0.1:15432
```

底层 transport：

```text
SSH
```

但领域模型不保存 SSH-specific runtime state。

可以独立定义：

```ts
interface DeviceConnection {
  deviceId: string

  transport: "local" | "ssh"

  config: {
    host?: string
    user?: string
    port?: number
    tunnels?: Array<{
      direction: "local-to-remote" | "remote-to-local"
      sourcePort: number
      destinationHost: string
      destinationPort: number
    }>
  }
}
```

每个 Remote Device 可以配置多个 SSH tunnel。`local-to-remote` 在本机 loopback 地址监听，转发到从远程机器可访问的目标；`remote-to-local` 在远程 loopback 地址监听，反向转发到从本机可访问的目标。默认不暴露到局域网或公网。

Tunnel 配置属于持久连接配置，但 SSH tunnel 进程、PID、重试次数和连接状态都属于 runtime state。Desktop Runtime 使用 `ssh -N`、keepalive 与 `ExitOnForwardFailure` 维护每条映射独立的 tunnel 进程；有窗口打开时，断网或 SSH 退出后按指数退避自动重连，macOS 从睡眠恢复时重建连接；所有窗口关闭后暂停重试与唤醒重连，重新打开窗口时恢复已断开的隧道；应用退出时终止 tunnel 进程。

Device 页默认折叠 tunnel 明细，显示 active 数量及端口预览；端口预览和展开明细统一按源端口（监听端口）数字升序排列，同端口时 Local 在 Remote 前，仅影响展示，不改写已保存配置。展开可查看每条映射的方向、源端口、目标与实时状态。编辑时既有映射以摘要行展示，每次只展开一条；新增映射置顶、自动展开并聚焦端口，不需要滚动到底部。最多 32 条映射。

保存配置后立即自动连接，无需 Check connections；后者只检查 SSH 可达性，不代表 tunnel 生效。未保存映射标记 Unsaved，运行态区分 Connecting、Active、Retrying 与 Paused。只有 SSH 已确认监听建立后才显示 Active；反向映射等待服务端确认。Active 不代表目标应用已启动或应用请求一定成功。失败时显示 SSH 错误并自动退避重试，状态经独立 typed IPC 实时更新，不写入持久快照。未修改的映射在保存时保持原连接，单条映射失败不影响其他映射。

编辑时提前标出配置冲突并阻止保存，主进程在串行持久化事务内再次校验：本机源端口在所有 Device 的 local-to-remote 配置之间唯一；同一 host（忽略大小写）与 SSH port 的 remote-to-local 源端口唯一（不因 SSH user 不同而隔离）。不同 host 别名指向同一机器，或其他应用占用端口，只能由 SSH 实际建立时检测并显示失败原因。

这样未来：

```text
SSH → Relay
```

不会修改 Device / Workspace 模型。

---

# 25. Runtime API

Control Plane 与 Device Runtime 之间只暴露 primitive operations。

WorkThread 属于 Control Plane metadata，提供 create/plan/start/pending/continue/finish/reopen/delete；Pending / Continue / Reopen 不向 Device Runtime 发送命令；Finish 沿用已有清理流程。

## Device

```text
device.ping()
device.info()
```

## Project

```text
project.setup()
project.import()
project.status()
```

## Workspace

```text
workspace.list()
workspace.create()
workspace.rename()
workspace.delete()
workspace.status()
```

## Session

```text
session.list()
session.create()
session.attach()
session.write()
session.resize()
session.kill()
session.rename()
```

不要提供：

```text
executeTask()
runAgent()
reviewTask()
```

Runtime 不理解这些高层业务概念。

---

# 26. Local Persistence

Control Plane 保存：

```text
projects.json
devices.json
work_threads.json
workspaces.json
checkouts.json
```

或者 MVP 直接 SQLite：

```text
projects
devices
work_threads
project_checkouts
workspaces
sessions
```

推荐 SQLite。

当前 JSON MVP 快照带有 `schemaVersion`。旧快照通过迁移保留数据；缺少文档的 WorkThread 使用空文档。文档自动保存与终端 runtime 更新串行写入同一份原子快照，避免并发覆盖。

关系：

```text
projects
   │
   └── project_checkouts ─── devices
                │
                └── workspaces ─── work_threads
                        │
                        └── sessions
```

---

# 27. Runtime State vs Persistent State

必须严格区分。

### Persistent

```text
Project
Device
WorkThread
ProjectCheckout
Workspace
Session metadata
```

### Runtime

```text
Device online/offline

Session PID
PTY handle
WebSocket connection
terminal client connection
SSH tunnel process / retry state
```

例如：

```text
Session
id = abc
status = running
```

不能只相信数据库。

Runtime 启动时应该 reconcile：

```text
DB says running
       +
PTY doesn't exist
       ↓
Session = exited
```

---

# 28. MVP Architecture

最终架构：

```text
┌──────────────────────────────────────┐
│              Mac App                 │
│                                      │
│ Project / WorkThread / Workspace UI  │
│                                      │
│            Terminal UI               │
└──────────────────┬───────────────────┘
                   │
             Control API
                   │
          ┌────────┴─────────┐
          │                  │
          ▼                  ▼
    Local Runtime       Remote Runtime
                         (via SSH)
          │                  │
     ┌────┴────┐        ┌────┴────┐
     │         │        │         │
     Git      PTY       Git      PTY
     │         │        │         │
 Workspace  Session  Workspace  Session
```

领域层：

```text
              WorkThread
                   │
                   ▼
               Workspace
                   │
                   ▼
                Session

                 Project
                    │
                    ▼
            ProjectCheckout
              /           \
         Device         Workspace
                            │
                            ▼
                         Session
```

---

# 29. MVP Scope

第一版完成标准只有五件事。

1. WorkThread

能够：

```text
create
list
pending / continue / finish / reopen
delete when empty
group workspaces
```

2. Project

能够：

```text
add
import
list
```

3. Device

能够：

```text
local device
add SSH device
online/offline detection
local and reverse SSH port forwarding
automatic tunnel reconnect after network loss or system wake
```

4. Workspace

能够：

```text
create
list
rename
switch
delete
open in VS Code (local and Remote-SSH)

git worktree isolation
```

5. Terminal Session

能够：

```text
create
attach
switch
close

PTY keeps running when UI disconnects
```

最终用户体验：

```text
打开 App

        ↓

创建 WorkThread
Improve FP4

        ↓

选择 llama.cpp

        ↓

选择 dev-cuda

        ↓

New Workspace
nvfp4-kernel

        ↓

自动创建 Git Worktree

        ↓

Terminal

$ codex
```

然后用户可以切换到：

```text
modelopt / fp4-test
```

再切回来：

```text
Improve FP4 / llama.cpp / nvfp4-kernel
```

原来的 Terminal Session 仍然存在。

---

# 30. MVP 最重要的架构约束

整个实现过程中始终保持：

```text
WorkThread
    = Which effort groups these workspaces?

Project
    = What codebase?

Device
    = Where does it run?

Workspace
    = Where does this work happen?

Session
    = What process am I interacting with?
```

不要让它们互相侵入：

```text
Project ≠ Git remote identity (directories belong to Device checkouts)

Device ≠ SSH connection

WorkThread ≠ Task / Workflow

Workspace ≠ Task

Session ≠ Workspace

Session ≠ Agent
```

尤其不要在 MVP 中加入：

```text
Task
Execution
Agent
Workflow
Step
Review
```

这些概念。

先验证：

> **WorkThread → Workspace × (Project × Device) → Persistent Terminal**

这条链路本身是否足以成为一个好用的多项目、多机器开发工作台。

如果成立，再在 Workspace 之上增加 Agent / Task 等高层语义，而不改变底层 Runtime Model。


## Workspace Browser Tabs

- Browser 默认使用深色外观，网页通过 `prefers-color-scheme: dark` 获得深色偏好；站点自行定义的颜色不强制覆盖。原生网页视图的加载底色为 `#181818`。Browser 中打开的 PDF 默认将白纸黑字显示为黑底白字，仅在屏幕上反色 PDF 内容，工具栏保留深色，原文件、下载和打印不变；PDF 内图片和图表也会反色。刷新、导航及窗口重开后继续应用，普通网页不执行 PDF 样式脚本。

- Browser 在窗口连续缩放时保持网页可见，只更新原生视图边界；切换标签或显示覆盖层时才隐藏。菜单、弹窗或拖动覆盖 Browser / File Preview 时，先获取当前视口快照并绘制在 renderer 中，再隐藏原生视图，避免内容区域变黑；关闭覆盖层后恢复同一原生页面，不重载或重置滚动位置。快照只在内存中保留，恢复、切换或关闭标签时释放，过期截图不得隐藏或覆盖新的页面。

BrowserTab 是 Workspace 持有的本机网页视图记录，不复用代表 PTY 进程的 Session。它保存 `id`、`workspaceId`、`url`、`title`、`order`、`createdAt` 和 `updatedAt`；旧快照迁移为没有 Browser 的集合。地址、标题、顺序属于持久数据，加载状态、错误和前进后退能力属于运行时状态。

- 在 Workspace 中持续按住 Command 3 秒后，前九个 Terminal / Browser / File Preview 标签（含初始化标签）按当前混合排序显示 ⌘1–⌘9；按 Command + 对应数字立即切换，无需等待提示，网页获得焦点时同样有效。数字切换、松开 Command、窗口失去焦点、切换 Workspace 或打开应用弹窗时立即隐藏提示并取消待显示计时；数字切换后本次长按不再显示提示，重新按住 Command 才重新计时。应用弹窗打开时暂停此快捷键。
- ⌘W 关闭当前 Workspace 的当前标签，Terminal、Browser、File Preview 和初始化标签均沿用各自关闭按钮的行为；没有当前标签时不关闭窗口。⌘R 刷新当前 Browser 页面或重新读取当前 File Preview，不重载应用、不切换 Workspace 或打开 WorkThread Doc；Terminal 不执行刷新。网页内容或工具栏获得焦点时同样有效，应用弹窗打开时暂停这两个标签操作。File 菜单的 Close Tab 和 View 菜单的 Reload Tab 使用相同分发；Close Window（⌘⇧W）与 Reload App（⌘⇧R）保留为独立的窗口级操作。
- 现有标签栏加号可创建多个 Browser，与 Terminal 并列选择、关闭和拖拽排序；排序覆盖同一 Workspace 的全部 Terminal 与 Browser。
- 地址栏只接受 HTTP(S)。裸域名默认 HTTPS，localhost 与本机回环地址默认 HTTP。输入地址后先保存再加载；主框架导航、重定向和站内地址变化更新最后访问地址。页面标题更新标签标题。
- 每个 Browser 使用主进程独立创建的 WebContentsView，禁止 Node integration、preload 注入、未授权权限和下载；网页不具有应用 IPC 权限。后退、前进、刷新、加载状态和错误提示由应用地址栏提供。
- 网页请求打开新的 HTTP(S) 窗口时，在原 Workspace 创建 Browser 标签；不允许其他协议打开新窗口或导航。
- 标签切换保留网页状态；窗口布局变化同步网页边界，应用弹窗、覆盖菜单或拖拽时隐藏网页视图。
- 关闭主窗口销毁网页视图；窗口重开或应用重启后，恢复全部未关闭 Browser 并自动加载各自最后访问地址。前进、后退历史不恢复。关闭标签删除其记录，删除 Workspace 一并清理 Browser 记录和视图。Terminal 的原有运行时生命周期保持独立。
- Remote Workspace 的 Browser 仍运行于 Mac 本机，localhost 指 Mac；远程网页可使用已有 SSH 端口转发访问。

验收覆盖多个 Browser 创建与地址独立保存、主框架及站内导航更新、混合排序、关闭删除、旧快照迁移、窗口重开和应用重启自动加载、Workspace 删除清理，以及真实 Electron 中网页加载、导航控件、安全隔离、弹窗遮挡、浅深色、窄窗口、交通灯间距、拖拽与 Terminal 输入输出及切换。

## Workspace 文件预览

- Workspace 标签栏「＋」提供 File Preview。新建预览的选择弹窗从 Workspace 根目录开始，可使用面包屑、上级目录及刷新浏览文件；目录和 PDF、HTML、Markdown 文件可选，支持 `.pdf`、`.html`、`.htm`、`.md`、`.markdown`，扩展名忽略大小写。路径保留合法文件名中的空格与换行；弹窗和工具栏均只读显示路径，只能通过目录浏览和文件选择打开文件。
- 文件通过所属 Device 读取。本地使用 Node 文件 API，远端使用现有系统 SSH 配置临时执行 Python 3 辅助代码，不部署常驻服务或开放端口。缺少 Python 3、连接失败、文件消失、权限不足及超限均显示明确错误并可重试。
- FilePreviewTab 独立于 PTY Session 和普通 BrowserTab，保存 id、workspaceId、规范化的 Workspace 相对路径、fileType、order、createdAt 和 updatedAt。重复打开同一 Workspace 的实际文件路径会聚焦已有标签。标签与 Terminal、Browser 混合排序、关闭及使用 ⌘1–⌘9 切换。
- schema 14 增加 `filePreviewTabs` 集合，旧数据迁移为空集合。重启及窗口重开后恢复标签与顺序，在首次选择时读取最新内容；加载状态、错误、文件字节和 SSH 子进程属于运行时数据，不写入快照。成功删除 Workspace 后清理其预览标签及运行时。
- 预览为只读。PDF 使用内置查看器支持翻页和缩放，协议支持 Range；HTML 支持内嵌 JavaScript、Workspace 内的 JS/module 文件和基于内嵌数据的动态图表（含表达式编译与 Blob Worker），同时阻止 fetch、XHR、WebSocket 等数据连接；Markdown 渲染标题、列表、表格、引用与代码块，关闭原始 HTML。不运行 Markdown 图表脚本。
- 主文件、目录及关联资源均检查实际路径，拒绝越界、目标位于 Workspace 外的软链接和非普通文件。相对资源从当前文件目录解析，根相对资源从 Workspace 根目录解析；仅自动加载 Workspace 内资源，不请求 CDN。受支持的文件链接打开预览标签，用户点击的 HTTP(S) 链接打开普通 Browser 标签。
- 工具栏采用 32px 高的单行地址栏，显示只读的 Workspace 相对路径、刷新按钮及文件夹按钮。文件夹按钮从当前文件所在目录打开选择弹窗，选择文件后在当前标签切换 PDF、HTML、Markdown，保留标签 id、顺序及创建时间，持久化更新后的路径和格式。目标已在其他预览标签打开时切到已有标签；取消选择保留原页面，选择失败在弹窗内提示错误；Escape 关闭弹窗。切换格式时重建对应的隔离视图，避免复用错误的脚本设置。刷新重新读取文件和关联资源；切换标签保留页面，不轮询 SSH。HTML/Markdown 上限 5 MiB，PDF 和单个关联资源上限 50 MiB，超限报错且不截断。文件缓存总量上限 256 MiB，最多同时进行四个读取请求；关闭标签或窗口释放其缓存并取消请求，旧请求结果不得覆盖新内容或重建标签。
- 文件工具栏提供 Download 图标，点击后使用绑定所属窗口的 macOS 保存对话框选择本机路径，默认保留源文件名。远程 Workspace 使用既有 SSH 配置重新读取当前文件，本地 Workspace 支持另存副本。只下载原始主文件，不保存 Markdown 渲染后的 HTML，不打包 HTML/CSS/图片等关联资源。下载沿用 Workspace 实际路径校验、Python 3 要求、30 秒 SSH 超时及 HTML/Markdown 5 MiB、PDF 50 MiB 上限，不使用预览缓存。读取完整文件后在目标目录暂存并原子替换；读取、写入失败或取消时保留已有目标文件并清理暂存内容。下载中按钮显示忙碌并禁用重复操作；取消不报错，成功或失败提供提示，失败可再次点击重试。关闭标签、切换该标签的文件、删除 Workspace 或关闭所属窗口时取消未完成下载。下载不改变标签、路径、排序或持久化 schema。
- Renderer 仅通过标签 id 请求下载，不传 SSH 参数、源路径、根目录或本机保存路径；主进程沿用 IPC 来源检查与 Zod 校验，目标位置仅由原生保存对话框返回。沙箱页面自身的自动下载仍被阻止。
- Renderer 仅使用校验过的窄 IPC：浏览 Workspace 文件、打开/关闭预览、刷新、下载、布局和运行状态。文件视图使用独立内存 session、沙箱 WebContentsView 和专用协议，无 Node 或应用 preload，禁止页面权限、页面发起的下载及任意导航；弹窗、菜单和拖动期间隐藏原生视图。

验收覆盖本地与真实 SSH 的三种文件、中文及特殊文件名、关联资源和相对路径、软链接边界、PDF 二进制与 Range、HTML 内嵌数据动态图表、Workspace 脚本加载、Markdown/SVG 脚本及外部连接阻止、刷新与断线重试、重复打开、混合排序与快捷键、旧快照迁移、窗口重开和 Workspace 删除清理，以及浅深色、窄窗口、交通灯、拖动区、弹窗遮挡和 Terminal 生命周期回归。

## UI 质感与可读性

- 应用采用中性灰配色并跟随系统浅色/深色外观；主要操作使用黑白反色，链接和键盘焦点使用蓝色，成功、警告与错误使用独立语义色。
- 使用系统 UI 字体与默认字体平滑策略，不强制修改应用缩放。正文和导航为 14px，按钮/菜单为 13px，辅助信息为 12px，页面标题为 20px，常规/强调/标题字重为 400/500/600。普通文字在实际背景上的对比度至少为 4.5:1。
- 新安装侧栏默认宽度为 240px；保留已保存宽度与 184–340px 调整范围。单行导航高 36px，普通按钮和输入框高 34px；最窄侧栏仍在右侧留白内省略长名称。
- 文档正文为 15px、1.65 行高，阅读容器最大宽度为 800px，代码为 13px；抽屉内自适应收窄，表格与代码块独立横向滚动。编辑器工具栏、TODO、菜单、弹窗和浏览器工具栏沿用统一 token。
- 终端在两种系统外观下均保留中性深色背景，使用 14px 等宽字体、1.3 行高和完整 ANSI 明暗色；终端容器、标签和空状态共享颜色来源。字体及布局变化应正确触发 fit/resize，保留既有 PTY attach 和剪贴板行为。
- 最小 880×560 窗口内，操作区可换行，表单正文可滚动且底部操作始终可达；交通灯安全区、窗口拖动区、控件 no-drag 和原生网页遮挡继续有效。

验收应在同一显示器、100% 应用缩放下保留前后截图，覆盖浅/深色、默认/最小窗口、侧栏展开/折叠/最窄、长中文名称与路径、文档抽屉、键盘焦点和弹窗。终端需实测创建、attach、输入输出、ANSI、中英文、resize、切换、复制粘贴、关闭以及关闭窗口后的重连；浏览器需实测工具栏导航、边界和弹窗遮挡。
