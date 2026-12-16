# Superset macOS 桌面 UI 实现与可复用框架

新用户 Guide 使用工作台内容页和四步有序清单，保留侧栏与76px页面标题栏，侧栏收起时留112px交通灯安全区。Device、Project、Work Thread、Workspace 的用途与注意事项使用中文解释，操作打开现有 Modal，避免叠加引导弹窗。当前步骤使用 aria-current="step"，完成、待开始与连接结果均有文字说明；切步及返回清单时聚焦步骤标题，弹窗保持原焦点约束。列表正文独立滚动，操作可换行，所有交互 no-drag，并使用现有深色语义 token、34px 控件和焦点环。完成页面显式提供打开 Terminal，不自动抢占工作台。Settings 可重新打开，未完成时侧栏底部显示继续入门。

双列表单统一从顶部对齐字段，单侧错误或多行帮助文字只增加该行所需高度，不改变同排标签及输入框的顶部位置。Device 的 Save & Connect 完成 SSH 检查后再反馈结果；成功与失败提示明确区分，设备卡片同步显示实际连通性。

> 基于当前仓库 `apps/desktop`（应用版本 1.30.0）整理。本文的目标不是复刻 Superset 的业务，而是说明它如何做出 macOS 原生观感，并把其中可迁移的 UI 框架抽象成一套可以用于新 App 的结构。

## 1. 先说结论

Superset Desktop **不是 SwiftUI/AppKit 原生 UI**。它采用的是：

```text
Electron 原生窗口壳
  + React 19 渲染界面
  + Tailwind CSS 4 设计令牌
  + shadcn/ui 风格组件（底层主要是 Radix UI）
  + TanStack Router / Query / DB
  + Zustand 状态管理
  + tRPC + preload bridge 调用本机能力
```

它的“mac 原生感”主要来自以下组合，而不是把页面写成 AppKit 控件：

1. 使用无普通标题栏的 `BrowserWindow`，保留并重新定位 macOS 红黄绿交通灯。
2. React 页面主动给交通灯留出安全区，并用 CSS 声明可拖拽区。
3. 使用 Electron 的原生应用菜单、系统通知、Dock、文件选择器、深链和自动更新。
4. 跟随系统明暗模式，使用系统字体和细边框、低对比度填充等桌面设计语言。
5. 主进程、preload、renderer 三层隔离，renderer 不直接访问 Node.js。
6. 以侧栏、顶部工具条、页签、多分栏 pane、右侧检查器组成桌面工作台，而不是网页式的纵向页面。

因此，如果目标是“快速实现一个像 macOS 原生 App 的跨平台桌面应用”，可以沿用本文抽出的 Electron 框架。如果目标是“真正的 macOS 原生控件、原生可访问性树和最小运行体积”，则应使用 SwiftUI + AppKit；本文第 11 节给出了对应关系。

## 2. 当前实现的整体分层

```text
┌─────────────────────────────────────────────────────────────┐
│ macOS                                                       │
│ 原生窗口 / 交通灯 / 菜单 / Dock / 通知 / 文件面板 / 权限     │
└──────────────────────────────┬──────────────────────────────┘
                               │ Electron main process
┌──────────────────────────────▼──────────────────────────────┐
│ Main                                                        │
│ BrowserWindow、应用生命周期、菜单、协议、更新、系统能力       │
└──────────────────────────────┬──────────────────────────────┘
                               │ preload + contextBridge + tRPC IPC
┌──────────────────────────────▼──────────────────────────────┐
│ Renderer foundation                                         │
│ React、路由、错误边界、主题、i18n、Query、全局 Provider      │
└──────────────────────────────┬──────────────────────────────┘
                               │
┌──────────────────────────────▼──────────────────────────────┐
│ Workbench                                                    │
│ Sidebar │ Top bar │ Tabs / Split panes │ Right sidebar       │
└──────────────────────────────┬──────────────────────────────┘
                               │
┌──────────────────────────────▼──────────────────────────────┐
│ Feature panes                                                │
│ Terminal / File / Diff / Browser / Chat / Page / PR 等       │
└─────────────────────────────────────────────────────────────┘
```

对应源码入口：

| 层 | 关键位置 | 职责 |
| --- | --- | --- |
| 主进程 | `apps/desktop/src/main/index.ts` | Electron 生命周期、协议、系统权限 |
| 窗口 | `apps/desktop/src/main/windows/main.ts` | `BrowserWindow` 参数、窗口恢复、多窗口 |
| 原生菜单 | `apps/desktop/src/main/lib/menu.ts` | macOS application menu 和快捷键 |
| 安全桥 | `apps/desktop/src/preload/index.ts` | `contextBridge`、低层 IPC、tRPC IPC |
| IPC API | `apps/desktop/src/lib/trpc/routers/` | 类型安全的系统能力接口 |
| Renderer 入口 | `apps/desktop/src/renderer/index.tsx` | React、Router、全局错误处理 |
| 根 Provider | `apps/desktop/src/renderer/routes/-layout.tsx` | Query、鉴权、主题关联、Toast |
| 工作台布局 | `apps/desktop/src/renderer/routes/_authenticated/_dashboard/layout.tsx` | 侧栏、TopBar、主内容、右栏插槽 |
| Pane 框架 | `packages/panes/` | tab、split tree、pane registry、拖拽布局 |
| 设计系统 | `packages/ui/` | shadcn/Radix primitives 和公共组件 |
| 主题 | `apps/desktop/src/shared/themes/`、renderer theme store | UI/终端颜色、明暗模式、持久化 |

## 3. macOS 原生窗口壳是怎么做的

### 3.1 隐藏普通标题栏，但保留交通灯

主窗口的关键配置位于 `apps/desktop/src/main/windows/main.ts`：

```ts
const window = new BrowserWindow({
  minWidth: 400,
  minHeight: 400,
  backgroundColor: prefersDark ? "#252525" : "#ffffff",
  acceptFirstMouse: true,
  autoHideMenuBar: true,
  titleBarStyle: "hidden",
  frame: false,
  trafficLightPosition: { x: 16, y: 16 },
  webPreferences: {
    preload,
    partition: "persist:app",
  },
});
```

其中：

- `titleBarStyle: "hidden"` 让网页内容延伸到标题栏区域。
- macOS 分支使用 `trafficLightPosition` 把交通灯固定在侧栏顶部。
- `backgroundColor` 在 React 尚未挂载时也能避免白屏闪烁。
- `acceptFirstMouse: true` 让非激活窗口中的第一次点击直接传给内容，交互更像原生工具 App。
- 当前项目没有实际调用 `setVibrancy`；原生观感主要靠配色和布局，不应把它误解成依赖毛玻璃效果。
- 项目在 macOS 上关闭了 renderer background throttling，规避后台或最小化后 GPU 合成层异常。

### 3.2 页面自己负责拖动窗口

隐藏标题栏以后，必须由 renderer 标记哪些区域可以拖动窗口：

```css
.drag {
  -webkit-app-region: drag;
}

.no-drag {
  -webkit-app-region: no-drag;
}
```

框架约束：

- 标题栏空白区域使用 `.drag`。
- 按钮、输入框、菜单触发器、页签关闭按钮必须使用 `.no-drag`。
- 全屏错误页也必须保留一条独立 drag strip，否则异常时窗口无法移动。
- 交通灯的位置是物理像素概念；页面缩放时不要让安全区跟着错误缩放或被内容覆盖。

推荐把标题栏安全区做成框架组件，而不是让每个页面自己拼：

```tsx
export function WindowDragRegion({ children }: { children?: React.ReactNode }) {
  return (
    <header className="drag relative h-12 shrink-0">
      <div className="no-drag flex h-full items-center pl-20 pr-3">
        {children}
      </div>
    </header>
  );
}
```

`pl-20` 是概念示例。实际项目会根据展开侧栏、折叠 rail、TopBar 与 pane tab bar 的组合分别安排交通灯空间。

### 3.3 原生菜单而不是 HTML 菜单

`apps/desktop/src/main/lib/menu.ts` 使用 Electron `Menu.buildFromTemplate` 构建真正的系统菜单：

- macOS app menu：About、Settings、Services、Hide、Quit。
- File/Edit/View/Window/Help 菜单。
- `undo`、`redo`、`cut`、`copy`、`paste`、`selectAll` 等系统 role。
- Window 菜单使用 `windowMenu` role，自动列出多窗口。
- 使用 `CmdOrCtrl`、macOS 专属 `Cmd+Shift+N` 等 accelerator。
- 菜单动作通过事件或 tRPC 通知 renderer 导航，而不是让主进程持有 React 状态。

这部分对“原生感”很重要。只在页面里实现一个汉堡菜单，会失去 macOS 用户期望的菜单栏、系统快捷键和窗口切换能力。

### 3.4 系统能力仍由主进程提供

当前项目还在主进程处理：

- 系统通知和通知点击回到对应页面。
- Dock 图标与 badge。
- `dialog.showOpenDialog` 文件/目录选择。
- `shell.openExternal` 和 Finder 打开路径。
- 自定义 URL scheme 深链。
- Apple Events、本地网络、麦克风权限说明。
- 自动更新、签名、hardened runtime 和 notarization。
- 系统字体协议；例如通过自定义协议加载 macOS 自带的 SF Mono，而不是把字体文件打包进应用。

原则是：**UI 意图在 renderer，系统副作用在 main，preload 只提供窄而明确的桥。**

## 4. Renderer UI 技术栈与依赖

以下版本来自当前 `apps/desktop/package.json` 和 `packages/ui/package.json`。

### 4.1 必需的框架依赖

| 用途 | 依赖 | 当前版本 |
| --- | --- | --- |
| 桌面运行时 | `electron` | 41.10.3 |
| Electron 构建 | `electron-vite` | 4.0.1 |
| 打包、签名、发布 | `electron-builder` | 26.8.1 |
| UI runtime | `react`、`react-dom` | 19.2.3 |
| 语言与构建 | `typescript`、`vite` | 6.0.3、7.3.5 |
| React 编译 | `@vitejs/plugin-react` | 5.2.0 |
| 样式 | `tailwindcss`、`@tailwindcss/vite` | 4.2.2、4.2.2 |
| 动画 utilities | `tw-animate-css` | 1.4.0 |
| class 合并 | `clsx`、`tailwind-merge` | 2.1.1、3.5.0 |
| 组件变体 | `class-variance-authority` | 0.7.1 |
| 图标 | `lucide-react`、`react-icons` | 0.563.0、5.6.0 |

### 4.2 组件系统

`packages/ui` 是一个 shadcn/ui 风格的源码组件包，不是运行时“黑盒组件库”。组件实现主要建立在 Radix primitives 上：

- Dialog / AlertDialog / Sheet
- DropdownMenu / ContextMenu / Menubar
- Popover / HoverCard / Tooltip
- Select / Checkbox / Radio / Switch / Slider
- Tabs / Accordion / Collapsible
- ScrollArea / Separator / Progress / Avatar
- `@radix-ui/react-slot` 用于 `asChild` 组合
- `cmdk` 1.1.1 用于命令面板
- `sonner` 2.0.7 用于 toast
- `vaul` 1.1.2 用于 drawer
- `react-hook-form` 7.72.0 + `@hookform/resolvers` 5.2.2 + `zod` 4.4.3 用于表单

项目通过 `@superset/ui/button`、`@superset/ui/dialog` 这种子路径导出组件。基础组件使用 Tailwind utility、CVA 变体和 `cn(clsx + tailwind-merge)` 组合 class。

### 4.3 路由、服务端状态与本地状态

| 用途 | 依赖 | 当前版本 | 框架中的位置 |
| --- | --- | --- | --- |
| 文件路由 | `@tanstack/react-router` | 1.170.16 | 页面导航、route layout、错误页 |
| 异步数据 | `@tanstack/react-query` | 5.101.4 | 请求缓存、mutation、失效策略 |
| 类型安全 RPC | `@trpc/client`、`@trpc/react-query`、`@trpc/server` | 11.16.0 | renderer ↔ main / service |
| Electron RPC transport | `trpc-electron` | 0.1.2 | preload IPC 通道 |
| 本地 UI 状态 | `zustand` | 5.0.12 | 侧栏、主题、页签、偏好 |
| reactive collections | `@tanstack/db`、`@tanstack/react-db` | 0.6.17、0.1.95 | 本地集合与 live query |
| 缓存持久化 | `idb-keyval` | 6.2.2 | IndexedDB Query cache |

推荐的状态边界：

- URL 可表达的页面状态放 Router。
- 异步资源和主进程调用放 Query/tRPC。
- 短生命周期、跨组件 UI 状态放 Zustand。
- 大量 entity 数据放数据库或 IndexedDB，不要无限写入 `localStorage`。
- `localStorage` 只保留小而有界的单例偏好，并为废弃 key 提供清理策略。

### 4.4 桌面工作台与富内容依赖

这些依赖不是最小 UI 壳必需的，可按产品能力选择：

| 能力 | 依赖 | 当前版本 |
| --- | --- | --- |
| 拖拽排序 | `@dnd-kit/core`、`@dnd-kit/sortable` | 6.3.1、10.0.0 |
| 跨组件拖放 | `react-dnd`、`react-dnd-html5-backend` | 16.0.1 |
| 可调面板 | `react-resizable-panels` | 3.0.6 |
| mosaic 工作区 | `react-mosaic-component` | 6.1.1 |
| 动画 | `framer-motion` / `motion` | 12.38.0 |
| 终端 | `@xterm/xterm` 及 addons | 6.1 beta 系列 |
| 代码编辑器 | CodeMirror 6 packages | 6.x |
| 富文本编辑器 | Tiptap packages | 3.30.5 |
| 图表 | `recharts` | 2.15.4 |
| 国际化 | `@lingui/core`、`@lingui/react` | 6.6.0 |
| 错误监控 | `@sentry/electron` | 7.16.0 |

### 4.5 原生/系统集成依赖

| 能力 | 依赖 | 当前版本 |
| --- | --- | --- |
| PTY | `node-pty` | 1.2.0-beta.14 |
| 原生键盘映射 | `native-keymap` | 3.3.9 |
| 本地 SQLite | `better-sqlite3` | 12.11.1 |
| 自动更新 | `electron-updater` | 6.8.3 |
| 日志 | `electron-log` | 5.4.3 |

如果自己的 App 没有终端、代码编辑器、内嵌浏览器或本地数据库，不要照搬这些重量级依赖。

## 5. 设计系统是怎么组织的

### 5.1 CSS 变量是设计令牌的单一接口

全局样式把语义颜色定义为 CSS variables，再映射给 Tailwind：

```css
:root {
  --background: #151110;
  --foreground: #eae8e6;
  --card: #201e1c;
  --muted: #2a2827;
  --muted-foreground: #a8a5a3;
  --border: #2a2827;
  --accent: #2a2827;
  --sidebar: #1a1716;
  --sidebar-foreground: #eae8e6;
  --radius: 0.625rem;
}
```

组件只能依赖 `bg-background`、`text-foreground`、`border-border` 这样的语义 token，不应直接依赖某个主题的 hex 值。这样主题切换时只更新变量，不重写组件。

建议为新 App 保留的最小 token：

```text
background / foreground
surface / surfaceForeground
popover / popoverForeground
primary / primaryForeground
secondary / secondaryForeground
muted / mutedForeground
accent / accentForeground
destructive / warning / success
border / input / ring
sidebar / sidebarForeground / sidebarAccent / sidebarBorder
radius
```

### 5.2 主题由 store 解析，再同步各渲染器

主题 store 的职责不只是切换 `.dark`：

1. 解析 `system`、light theme、dark theme 和自定义 theme。
2. 把 UI 色写入 `document.documentElement.style`。
3. 同步 `.dark` / `.light` class。
4. 生成终端主题。
5. 把必要的启动期颜色写入持久化存储，避免首帧闪烁。
6. 在 Windows/Linux 同步 Electron title-bar overlay 颜色；macOS 的交通灯不需要这一步。
7. 监听系统配色变化，在选择 `system` 时重新解析主题。

应把“主题定义”和“主题应用器”拆开。业务组件只消费 token，不直接操作 DOM 或 Electron。

### 5.3 UI 包只放跨页面组件

当前仓库的组件组织原则很适合抽成通用框架：

- 一个组件一个目录：`Component/Component.tsx + index.ts`。
- 只被一个父组件使用的组件放到父组件 `components/` 下。
- 被两个以上兄弟使用时，提升到它们最近的共同父级。
- 真正跨页面的 primitive 才进入 `packages/ui`。
- shadcn primitive 保持 `components/ui/button.tsx` 这种单文件 kebab-case，以兼容 CLI 更新。

## 6. 抽出的 UI 框架

下面是去掉 Superset 业务后的通用工作台框架。

### 6.1 框架由六层组成

```text
1. NativeShell
   窗口、菜单、Dock、通知、文件面板、权限、更新

2. SafeBridge
   preload contextBridge + typed RPC；renderer 不能直接碰 Node

3. AppKernel
   ErrorBoundary、i18n、Theme、Query、Router、Toast

4. DesignSystem
   tokens、primitives、icons、交互规范、可访问性

5. Workbench
   WindowChrome、Sidebar、TopBar、TabStrip、SplitPane、RightInspector

6. Features
   业务页面和 pane，通过 registry 注入 Workbench
```

最重要的依赖方向是：

```text
Features → Workbench → DesignSystem
             ↓
          AppKernel → SafeBridge → NativeShell
```

DesignSystem 不能反向依赖业务；SafeBridge 不能导出任意 `ipcRenderer.send(channel)` 给业务代码。

### 6.2 可复用目录骨架

```text
apps/desktop/
├── src/
│   ├── main/
│   │   ├── index.ts
│   │   ├── windows/createMainWindow.ts
│   │   ├── menu/createApplicationMenu.ts
│   │   └── native/
│   │       ├── dialogs.ts
│   │       ├── notifications.ts
│   │       └── updater.ts
│   ├── preload/
│   │   ├── index.ts
│   │   └── contract.ts
│   └── renderer/
│       ├── index.tsx
│       ├── app/AppKernel.tsx
│       ├── routes/
│       ├── features/
│       └── styles/globals.css
packages/
├── ui/
│   └── src/
│       ├── components/ui/
│       ├── components/WindowDragRegion/
│       ├── components/WindowControlsInset/
│       ├── tokens/
│       └── lib/cn.ts
├── workbench/
│   └── src/
│       ├── AppFrame/
│       ├── Sidebar/
│       ├── TopBar/
│       ├── TabStrip/
│       ├── SplitPane/
│       ├── RightInspector/
│       └── ResizablePanel/
└── platform-contract/
    └── src/index.ts
```

如果 pane 系统是产品核心，再单独增加 `packages/panes`。如果 App 只有普通列表 + detail 页面，不要一开始就引入 split tree。

### 6.3 AppFrame 的稳定插槽

通用工作台不应该知道具体业务，只定义插槽：

```ts
export interface AppFrameProps {
  sidebar: React.ReactNode;
  topBar?: React.ReactNode;
  content: React.ReactNode;
  rightSidebar?: React.ReactNode;
  overlays?: React.ReactNode;
  sidebarMode: "expanded" | "rail" | "closed";
}
```

布局结构：

```tsx
export function AppFrame(props: AppFrameProps) {
  const sidebarOutsideTopBar = props.sidebarMode === "expanded";

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-background text-foreground">
      {sidebarOutsideTopBar && props.sidebar}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {props.topBar}
        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          {!sidebarOutsideTopBar && props.sidebar}
          <main className="relative min-h-0 min-w-0 flex-1">
            {props.content}
          </main>
        </div>
      </div>

      {props.rightSidebar}
      {props.overlays}
    </div>
  );
}
```

这个结构保留了项目里最有价值的布局思想：

- 根节点固定为 viewport，不让 body 自己滚动。
- 每一级 flex 容器都显式使用 `min-w-0 min-h-0`，防止内容撑破工作区。
- 滚动属于具体 pane，而不是整个窗口。
- expanded sidebar 可以独立占据整高；collapsed rail 可以进入 TopBar 所在列。
- 右栏使用稳定 slot，避免业务 pane 直接改根布局。
- modal、toast、command palette 等全局浮层统一挂载。

### 6.4 Pane 模型

`packages/panes` 的核心不是 UI，而是一棵可序列化 split tree：

```ts
type LayoutNode =
  | { type: "pane"; paneId: string }
  | {
      type: "split";
      direction: "horizontal" | "vertical";
      first: LayoutNode;
      second: LayoutNode;
      splitPercentage?: number;
    };

interface Tab<TData> {
  id: string;
  activePaneId: string | null;
  layout: LayoutNode;
  panes: Record<string, Pane<TData>>;
}
```

在新 App 中继续采用这个模型，可以自然支持：

- 一个 tab 中水平或垂直拆分多个 pane。
- pane 拆分、移动、关闭、替换和尺寸持久化。
- 将 pane 移到其他 tab 或新 tab。
- pane 类型 registry；框架不需要 import 每个业务 pane。
- 工作区布局序列化后恢复。

推荐 registry contract：

```ts
export interface PaneDefinition<TData> {
  kind: string;
  render(data: TData, context: PaneContext): React.ReactNode;
  getTitle(data: TData): string;
  getIcon?(data: TData): React.ReactNode;
  canClose?(data: TData): boolean | Promise<boolean>;
}

export type PaneRegistry<TData> = Record<string, PaneDefinition<TData>>;
```

这里应复用“模型与交互”，不要把 Superset 的 Terminal、PR、Agent 等业务 pane 一起抽走。

### 6.5 Provider 顺序

建议让 AppKernel 保持稳定，避免 feature 任意向根部叠 Provider：

```tsx
<EmergencyErrorBoundary>
  <I18nProvider>
    <ThemeProvider>
      <TypedRpcProvider>
        <QueryClientProvider>
          <RouterProvider />
          <Toaster />
          <GlobalDialogs />
        </QueryClientProvider>
      </TypedRpcProvider>
    </ThemeProvider>
  </I18nProvider>
</EmergencyErrorBoundary>
```

EmergencyErrorBoundary 必须尽量无依赖：即使鉴权、RPC、主题或路由初始化失败，也要能显示可拖动、可滚动、可重试的错误界面。

## 7. 最小 Electron 壳的实现模板

### 7.1 主窗口

```ts
import { BrowserWindow, nativeTheme } from "electron";
import { join } from "node:path";

export function createMainWindow() {
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 480,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#181818" : "#f7f7f7",
    titleBarStyle: "hidden",
    frame: false,
    trafficLightPosition: { x: 16, y: 16 },
    acceptFirstMouse: true,
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  window.once("ready-to-show", () => window.show());
  return window;
}
```

说明：当前 Superset 因内嵌浏览器能力开启了 `webviewTag`。新 App 默认不要开启；确有需求时再增加隔离、导航 allowlist 和 guest 权限策略。

### 7.2 preload contract

不要把完整 `ipcRenderer` 暴露给页面。按能力定义白名单 API：

```ts
export interface DesktopBridge {
  platform: NodeJS.Platform;
  selectDirectory(): Promise<string | null>;
  openExternal(url: string): Promise<boolean>;
  onMenuAction(listener: (action: MenuAction) => void): () => void;
}
```

```ts
import { contextBridge, ipcRenderer } from "electron";

const bridge: DesktopBridge = {
  platform: process.platform,
  selectDirectory: () => ipcRenderer.invoke("dialog:select-directory"),
  openExternal: (url) => ipcRenderer.invoke("external:open", url),
  onMenuAction: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, action: MenuAction) =>
      listener(action);
    ipcRenderer.on("menu:action", wrapped);
    return () => ipcRenderer.removeListener("menu:action", wrapped);
  },
};

contextBridge.exposeInMainWorld("desktop", bridge);
```

对于中大型 App，建议像当前项目一样使用 tRPC 把输入校验、类型推断和 React Query hooks 串起来；小型 App 使用手写 typed bridge 即可。

### 7.3 Renderer 全局 CSS

```css
html,
body,
#root {
  width: 100vw;
  height: 100vh;
  margin: 0;
  overflow: hidden;
}

html,
body {
  user-select: none;
  -webkit-font-smoothing: antialiased;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
}

input,
textarea,
[contenteditable="true"],
.selectable {
  user-select: text;
}

.drag { -webkit-app-region: drag; }
.no-drag { -webkit-app-region: no-drag; }
```

不要全局禁止文本选择后忘记给编辑器、日志、Markdown 和输入框恢复选择能力。

## 8. 哪些代码适合抽取，哪些不适合

### 8.1 可以抽成框架

- `packages/ui/src/components/ui/` 中通用 primitives。
- `packages/ui/src/lib/utils.ts` 的 `cn` 工具。
- CSS semantic tokens 和主题应用模式。
- Window drag region、traffic-light inset、TopBar、ResizablePanel。
- `packages/panes` 的 split-tree 模型、store 和 registry 思路。
- Renderer 的错误边界分层。
- main / preload / renderer 的 typed bridge 模式。
- 原生菜单和 renderer action 的事件边界。

### 8.2 应保留在业务层

- 登录、组织、计费和 feature flags。
- workspace、agent、task、PR 等实体模型。
- Terminal/File/Diff/Browser/Chat 各 pane 的实现。
- Superset 品牌颜色、图标和文案。
- PostHog、Sentry、更新服务端地址等产品基础设施。
- 面向当前数据库结构的 CollectionsProvider。

### 8.3 不建议机械复制的部分

当前桌面 App 已经是成熟产品，根 Provider 和 dashboard layout 承担了大量兼容逻辑。直接复制会把新项目带入以下负担：

- 多窗口、旧版/新版 workspace 共存逻辑。
- 大量本地持久化 schema 和迁移。
- 终端、浏览器、远程 host、云服务的生命周期。
- 产品专属的 telemetry、auth 和 subscription。

正确方法是先复制边界和 contract，再按自己的 feature 一项项接入。

## 9. 建议的最小依赖集

如果新 App 继续使用 Electron，第一阶段只需要：

```json
{
  "dependencies": {
    "@radix-ui/react-dialog": "1.1.15",
    "@radix-ui/react-dropdown-menu": "2.1.16",
    "@radix-ui/react-popover": "1.1.15",
    "@radix-ui/react-tooltip": "1.2.8",
    "@tanstack/react-query": "5.101.4",
    "@tanstack/react-router": "1.170.16",
    "class-variance-authority": "0.7.1",
    "clsx": "2.1.1",
    "lucide-react": "0.563.0",
    "react": "19.2.3",
    "react-dom": "19.2.3",
    "sonner": "2.0.7",
    "tailwind-merge": "3.5.0",
    "tw-animate-css": "1.4.0",
    "zod": "4.4.3",
    "zustand": "5.0.12"
  },
  "devDependencies": {
    "@tailwindcss/vite": "4.2.2",
    "@vitejs/plugin-react": "5.2.0",
    "electron": "41.10.3",
    "electron-builder": "26.8.1",
    "electron-vite": "4.0.1",
    "tailwindcss": "4.2.2",
    "typescript": "6.0.3",
    "vite": "7.3.5"
  }
}
```

这不是从当前 `package.json` 复制出来的完整集合，而是从中裁剪出的 UI 壳起点。版本应在新项目创建时统一锁定和测试，不要把不同时间的 Radix/shadcn 文件混装。

第二阶段按需求增加：

- 多 pane：先实现自有 split tree，或抽取 `packages/panes`。
- 类型安全 IPC：`@trpc/*` + `trpc-electron` + `superjson`。
- 表单：`react-hook-form` + resolvers。
- 排序拖拽：`@dnd-kit/*`。
- 国际化：Lingui。
- 终端、编辑器、富文本等最后加入。

## 10. 实施顺序

推荐按以下顺序实现自己的 App：

1. **NativeShell**：先做窗口、交通灯、拖拽区、菜单和安全 preload。
2. **Design tokens**：只实现 light/dark 两套语义色，保证首帧不闪烁。
3. **AppKernel**：错误边界、Router、Query、Toast。
4. **AppFrame**：Sidebar + TopBar + Content + Right slot。
5. **基础组件**：Button、Input、Dialog、Menu、Tooltip、ScrollArea。
6. **持久化偏好**：只保存 sidebar width、theme、最近页面等有界数据。
7. **Pane system**：确实需要多任务/分屏时再加入。
8. **业务 feature**：通过 route 和 pane registry 注入，不修改壳层。
9. **macOS 收尾**：菜单 role、键盘快捷键、Dock、通知、签名、公证、权限说明。
10. **故障体验**：测试 renderer 未挂载、RPC 不可用、离线、主题损坏和窗口恢复失败。

第一版完成标准：

- 窗口启动无白闪。
- 交通灯不遮挡任何交互元素。
- 所有可点击控件都不在 drag hit area 中。
- Cmd+C/V/Z、Cmd+,、Cmd+W 和 Window 菜单符合 macOS 预期。
- light/dark 切换后窗口背景、popover、terminal/editor（若有）一致。
- renderer 无 Node 全局对象，系统调用只通过白名单 bridge。
- 侧栏缩放不会造成主内容溢出。
- 根错误页不依赖业务 Provider，且窗口仍可拖动。

## 11. 如果要做真正的 SwiftUI/AppKit 原生 App

Electron 框架可以保留信息架构，但技术实现应按下表替换：

| 当前 Electron/React | 原生 macOS 对应 |
| --- | --- |
| `BrowserWindow` | SwiftUI `WindowGroup` + 必要时获取 `NSWindow` |
| hidden title bar + traffic lights | `NSWindow` full-size content view / transparent titlebar |
| CSS drag region | AppKit window drag area 或窗口背景拖动策略 |
| Electron `Menu` role | SwiftUI `Commands` / `CommandMenu` |
| React + Tailwind | SwiftUI View + modifier + 自定义 Design Tokens |
| CSS variables | Asset Catalog + Environment 中的 theme/token |
| Radix Dialog/Menu/Popover | SwiftUI `sheet`、`alert`、`Menu`、`popover` |
| TanStack Router | `NavigationStack` 或 enum 驱动的 app router |
| Zustand | Observation framework 的 `@Observable` model |
| React Query | service protocol + async/await + 显式 cache actor/model |
| tRPC preload bridge | Swift service protocols；不再需要 JS bridge |
| IndexedDB / localStorage | SwiftData、SQLite 或 `UserDefaults`（仅小偏好） |
| split-tree pane | 递归 `HSplitView` / `VSplitView` + 可序列化布局模型 |
| Sonner toast | 自定义 overlay / notification presenter |

真正原生版的最小系统依赖可以只用 Apple SDK：

```text
SwiftUI
AppKit
Observation
Foundation
UniformTypeIdentifiers
UserNotifications
OSLog
```

架构仍建议保持本文六层，只是删除 SafeBridge，把 NativeShell 与 SwiftUI AppKernel 直接连接：

```text
AppKit/SwiftUI NativeShell
        ↓
AppKernel（Router / Theme / Services / Error presentation）
        ↓
Workbench（Sidebar / Toolbar / Tabs / Split panes / Inspector）
        ↓
Features
```

不要逐像素把 Web 组件翻译成 SwiftUI。应该复用的是：语义 token、布局槽、pane 数据模型、命令模型和状态边界。

## 12. 关键风险与注意事项

1. **“原生观感”不等于“原生 UI”**：Electron 仍携带 Chromium，内存、包体积、文本输入和可访问性细节与 AppKit 不同。
2. **交通灯与页面缩放**：标题栏安全区必须被当成框架基础设施，不能散落在 feature 页面。
3. **拖拽区吞点击**：任何交互控件都必须显式 `no-drag`。
4. **首帧主题**：窗口背景色、HTML fallback token 和持久化主题必须一致。
5. **不要暴露通用 IPC**：bridge 应按能力授权并在 main 端用 schema 校验输入。
6. **不要滥用 localStorage**：它同步加载、容量小且生命周期长；实体集合放 SQLite/IndexedDB。
7. **不要过早引入 pane 系统**：它会显著增加焦点、快捷键、拖拽、恢复和关闭确认的复杂度。
8. **原生菜单与 renderer 快捷键要分工**：避免同一组合键被菜单 role 和页面同时消费。
9. **窗口异常页也属于窗口壳**：错误时仍要能拖动、关闭、复制错误和重试。
10. **系统权限需要打包配置**：开发环境可用并不代表签名、公证后的安装包可用。

## 13. 推荐阅读的仓库文件

按理解顺序阅读：

1. `apps/desktop/src/main/windows/main.ts`
2. `apps/desktop/src/main/lib/menu.ts`
3. `apps/desktop/src/preload/index.ts`
4. `apps/desktop/src/renderer/index.tsx`
5. `apps/desktop/src/renderer/globals.css`
6. `apps/desktop/src/renderer/routes/-layout.tsx`
7. `apps/desktop/src/renderer/routes/_authenticated/_dashboard/layout.tsx`
8. `apps/desktop/src/renderer/stores/theme/store.ts`
9. `packages/ui/src/components/ui/button.tsx`
10. `packages/ui/src/globals.css`
11. `packages/panes/src/types.ts`
12. `packages/panes/src/core/store/store.ts`
13. `apps/desktop/electron-builder.ts`

## 14. 最终抽象

如果只保留一句架构原则，可以记成：

> 用原生窗口承载一个受严格边界保护的 Web renderer；用语义化设计令牌和无网页滚动范式的工作台布局获得桌面感；用 typed bridge 把系统能力送进 UI；用 registry 把业务页面和 pane 插入框架，而不是让业务反过来控制窗口壳。

这套框架适合 IDE、数据库工具、AI 工作台、文件管理器、运维面板等高密度桌面应用。普通单窗口表单 App 则应删掉 pane、DND、collection persistence 等复杂层，只保留 NativeShell、SafeBridge、AppKernel、DesignSystem 和简化版 AppFrame。

## 15. SuperThread 当前视觉实现规范

侧栏默认 Workspace 视图，标题栏右侧提供 Activity 图标按钮，参考 Codex 的活动视图入口；不显示 tab 或 segmented 切换栏。点击切换 Activity，再次点击返回 Workspace；选中时使用 ring 语义色的图标、浅填充及内边框，以原生 button 与 aria-pressed 表达状态，保留 Activity view 可访问名称、悬停提示、Tab / Enter / Space、focus-visible 和 no-drag。Activity 同时显示运行中的 Codex 与被前台程序占用的普通 Terminal，标题为 Activity 与去重数量，旁边提供带可访问名称的 24px Refresh 图标按钮，检查期间禁用重复刷新；远程存在时提示打开视图或 Refresh 后更新。无法检查的终端在原生 details/summary 中单独列出，不计入 active 数量。空态同时说明普通程序与 Codex 会话。底部 Settings 固定，列表使用有名称的 nav、ul/li 和双行终端按钮；选中项使用 aria-current、--accent，Codex 优先使用会话名称，名称缺失时回退提问摘要或短 ID；标题保持单行并省略。Codex 条目悬停 350ms 或键盘聚焦显示完整标题提示框，使用带 role=tooltip 的原生 popover，支持移入阅读、Escape、失焦及点击外部关闭；Electron 33 不支持 hint 模式，使用 manual popover 配合显式状态和事件处理补齐单一提示框及关闭行为，不抢焦点，点击条目继续切换终端。提示框按视口限制尺寸、长词换行并允许滚动，同时作为原生 Browser/文件预览的覆盖遮挡区。普通程序名和上下文省略并在 title 展示完整信息。标题栏保留 56px 高度及 76px 交通灯安全区；侧栏窄于 216px 时使用 24px 图标按钮，184px 下不重叠。切换视图不移动内容区，最窄侧栏及浅/深色均需验证。

Codex 采集说明以普通 `codex` 同时记录与保留桌面共享为默认路径；空列表提示开启设备记录并打开新 Terminal。只有可选的显式 `--no-daemon` 模式需要 `/hooks` 信任提示，不能让用户以为共享模式必须关闭 daemon。

Devices 的新增/编辑表单及设备卡片提供「启用 Codex 会话记录」原生 checkbox，使用完整 label、关联的说明、44px label 点击区域和现有 focus-visible / disabled 样式；卡片开关、简短状态与操作使用可换行的紧凑行，仅修改后显示显式 Save recording setting，正在保存时禁用重复操作。通用说明在 All devices 集中展示一次，新增/编辑表单各自提供，均使用默认收起的原生 details/summary，保留键盘展开、原生三角与 Codex `/hooks` 信任提示。设备卡片直接展示安装失败详情和重试按钮，关闭并保存后焦点返回记录开关。Codex 列表复用 WorkThread tablist，包含唯一会话数量，支持左右方向键及 Home/End；按项目分组，标题、ID、设备/Workspace、路径、时间均可换行及选择复制，窄 Doc 内只滚动 tablist 和记录正文，不撑宽窗口。全部交互保留 no-drag；浅深色、1320×840 与 880×560、新增/编辑 Device、首次空列表和结束记录均需检查。

侧栏标题栏右侧保留 Activity 和收起按钮，按钮使用显式 no-drag。其下方的 Work Threads 与 Workspaces 标签切换侧栏列表。

本节描述 SuperThread 的实际实现；前文 Superset 示例仅作为架构研究资料。

Workspace 删除/Finish 摘要和 WorkThread Changes 在起点信息之后显示 Repository commits（数量），使用原生 details/summary 展开 hash 与标题列表，保留原生键盘操作和指示三角。起点不明、历史改写及旧摘要未采集均使用文字说明，旧记录不误显示零提交；长标题在窄 Doc 内换行，复用语义 token 和 no-drag。列表文本作为 React 文本节点渲染，Markdown 导出转义仓库提供的标题。

Workspace 删除使用 Modal 的固定头尾和正文滚动，风险确认、刷新、取消与执行态遵循 Finish 的规则。子模块摘要表在弹窗及 WorkThread Changes 页签中复用，路径、状态、起始/当前版本均可换行，详情通过原生 details/summary 展开文件与提交，使用语义正文/警告 token 和显式文本状态；复制/导出按钮允许换行。WorkThread 的 Document / Todos / Changes 使用同一 tablist，支持左右方向键和 Home/End；窄 Doc 中仅分段控件水平滚动，不能撑宽页面。Changes 独立滚动且在结束线程中可查看；Add summary to Doc 明确触发追加并切回 Document。所有按钮为 no-drag；打开弹窗继续隐藏 Browser/预览原生 pane。需检查浅深色、1320×840/880×560、窄 Doc、长路径/列表、取消、失败重试、成功结果、Doc 草稿追加与原生 Markdown 保存。

Work Threads 文档抽屉采用内容区内的绝对定位覆盖层：右侧对齐，宽度为 Work Threads 内容区的 2/3，高度填满标题栏以下的内容区；所有窗口宽度均不改变底层列表的宽度、位置或排版。页面内遮罩覆盖列表及标题栏，使用 --overlay-background，文档使用 --shadow 表达上层；点击遮罩（含底层标题栏）收起抽屉且不透传动作；遮罩 cursor 为 default，使用显式 :active 覆盖全局 button:active 的填充，按下期间保持 --overlay-background，避免闪白。底层标题与列表在覆盖期间保持挂载、inert 且 aria-hidden，抽屉通过关闭按钮或 Escape 收起后恢复滚动与打开条目的焦点；窗口 resize 复用同一个编辑器。列表卡片采用72px最小高度及稳定的名称/动作两列，More 菜单通过 portal 渲染并复用 `.work-thread-context-menu`，支持键盘导航、关闭与焦点恢复。点击记录正文或留白打开 Doc，正文保留可聚焦按钮及 Enter / Space 行为；列表不显示 Terminal 或重复的 Doc 按钮。Continue / Reopen 与 More 独立响应，不打开文档，结束/删除置于菜单，已有约束及确认保留。

Work Threads 筛选工具栏采用紧凑搜索框（最大 280px）、固定 246px 总宽的状态切换（分段为 62/80/94px，计数预留 2 位数字并使用 tabular-nums，更长数量省略但保留完整 tooltip 与可访问名称）、固定 200px 的项目下拉与时间组合；足够宽时共用一行。项目和时间不显示前置标签，保留可访问名称和完整项目名称/code 的悬停提示。时间组合为 0–12 下拉及「周｜月」按钮，非零时单位选中态采用 primary 实心背景、primary-foreground 反色文字，不显示勾选图标；0 时整组灰显，选中态使用 control-disabled-foreground 背景和 control-disabled-background 文字，控件仍可交互；非零时按所选单位启用筛选。窄窗口允许搜索/状态换行，项目与时间保持同一行，项目名称省略以避免溢出。清空图标始终占据固定空间，无筛选时 visibility:hidden 并禁用，避免项目下拉或时间控件位移；保持焦点环、34px 控件高度和 no-drag。

Doc 标题栏是普通页面76px头部规则的明确例外：通常使用40px高度、16px标题与28px控件；内容切换栏为32px，右侧使用28px时长图标和 Configuration 图标按钮。侧栏收起时，独立 Doc 的 drag 标题栏与 Workspace Header 改为52px，保留112px交通灯安全区；AppKit 的原生按钮实际高16px，顶部边距18px，中心为26px，不能按12px的可见圆点直径计算。两类标题栏的分隔线使用内阴影而非占高度的 border，确保按钮、图标和文字中心也为26px。列表内 no-drag 详情和内嵌 Doc 保持40px，不重复增加该安全区。侧栏展开且标题栏和内容切换栏之间没有状态消息时，编辑器可视区域自 Doc 顶部72px开始。

Workspace 的 Doc 使用内容区右侧并排抽屉，起点为 Terminal 标签栏顶部，底部与 Terminal 对齐，不覆盖或阻断终端交互。初始宽度 1/3，左侧 5px no-drag 分隔条支持指针捕获及键盘调宽，hover / focus / 拖动采用 ring token；最小 Doc 260px、最小 Terminal 240px，比例偏好限制 20%–65%。双击或 Enter 重置宽度，左右方向键每次调整24px。标签栏右侧保留固定可见的28px图标按钮及 aria-expanded，Doc 关闭按钮收起后将焦点返回入口。宽度和收起状态持久化，缩放不重建编辑器。Doc 使用紧凑水平留白、独立滚动与语义色；Workspace Header 和交通灯安全区保持原布局。原生 Browser / File Preview 在调宽期间隐藏，结束后根据实际内容矩形恢复，避免抢占分隔条的指针。

输入区域使用独立 `--input-border` / `--input-border-hover`，不加深容器边框。深色输入边界相对填充约4.00:1；搜索框的边界和焦点由外层容器绘制，普通字段使用立即出现的2px焦点轮廓。按下态消费 `--control-pressed`，主要按钮保持自身配色；禁用态使用独立填充/文字token及真实disabled属性。Settings无效阈值提供aria-invalid、边界色及错误文字，不能只依赖颜色表达失败。

Workspace 概览采用图标、弹性上下文、活动信息、进入指示四列布局。项目与设备独立省略，线程和分支置于次行并提供完整提示；无活动时使用普通文字替代零计数胶囊。有活动时保留本地活动和远程连接的不同标签，统计与运行边界不变。

详情开关不动画改变布局宽度；文档容器通过 Web Animations API 在固定宽度下以 220ms 从右侧滑入，关闭时反向滑出。退出期间保持布局与编辑器挂载，并禁用交互及辅助技术访问；关闭立即 flush 草稿，动画 finished 后卸载详情、恢复列表滚动与焦点。快速重开反转同一动画时间线，窗口 resize 不重播入场，页面卸载时取消动画；动画结束时 transform 为 none，避免静态文字模糊。prefers-reduced-motion 时跳过动画并同步清理。标签关闭悬停、弹窗遮罩、控件阴影均通过theme token消费，保持原有终端与浮层视觉。

侧栏使用固定 56px 标题栏、32px 双 Tab 切换条、独立可滚动列表与固定底部导航。Work Threads / Workspaces Tab 不改变右侧页面或终端选择，保存选中 Tab；两面板保持挂载，以 hidden 切换并保留各自滚动位置。Tab 使用原生 button、tablist / tab / tabpanel、aria-selected、roving tabindex 与左右方向键、Home / End；Electron 33 不依赖 focusgroup。Tab 选中背景和边框共同表达状态，选中不改变几何尺寸。面板顶部 28px 工具栏左侧为 All threads / All workspaces 与 ArrowUpRight，右侧 24px 新建按钮，不显示 Active / Pending 标题、状态数量或整个分组折叠。Tab 底部间距 2px，工具栏下方间距 2px，列表左右留白 8px，避免工具栏前后大块空白。有实际 Workspace 的 Active 线程显示展开箭头。Planned 与 Pending 仅保留占位，箭头列 20px，子 Workspace 左缩进 36px；独立 Workspace 使用普通两行列表，无树形空列。线程行高 32px、Workspace 最小高 44px、上下文间隔 3px，名称 13px / 1.35、上下文 12px / 1.25。底部依次为 Todos（未完成数量）、Projects、Devices、Settings（⌘ ,），Activity 同样保留。拖动排序的边缘自动滚动只作用于当前面板。顶部使用 ListFilter / PanelLeftClose，收起后使用 PanelLeftOpen；保留 76px 交通灯安全区、drag/no-drag 边界、28px 标题栏控件及窄侧栏 24px 控件。184px 最窄宽度下两个 Tab 名称、All / 新建、时长和置顶按钮均可见。

侧栏树只给当前打开的条目绘制 `--accent` 圆角背景，避免线程与其子工作区同时出现两块选中填充。Workspace 打开时父级线程使用透明背景，名称和图标使用正文色表达所属关系；线程文档打开时才绘制线程行的选中背景。选中的工作区图标继承正文色，辅助设备/项目信息保留次级文字色。当前条目带 `aria-current="page"`，hover、focus-visible、no-drag 与原有尺寸保持一致。

- `src/renderer/src/styles/globals.css` 是字体、颜色、间距、尺寸和终端配色 token 的统一入口。业务组件消费语义变量；修改既有规则，避免在文件末尾叠加重复覆盖。系统 UI 字体使用 antialiased 平滑，不设置页面缩放来补偿字号。
- 文字层级为 12/13/14/16/20px，对应辅助信息、控件及侧栏导航、正文、文档正文及局部标题、页面标题，字重使用 400/500/600。文档内标题独立按 26/21/18px 排版，正文行高 1.75，容器最大宽 840px。
- 使用 4px 间距基准；普通控件高 34px，侧栏使用上述紧凑尺寸；Workspace 顶部单独使用 28px 紧凑控件，Workspace Header 高 40px、混合标签栏与 Browser / 文件工具栏各高 32px，控件/容器/弹窗圆角为 8/12/16px。浮层使用柔和阴影，列表和常驻控件通过背景与弱边框表达层次，工具图标默认无边框，悬停与键盘焦点提供反馈。主要页面头部最小高度为 76px、水平留白 28px；侧栏选中时保持常规字重。主要内容不使用次级文字色来表达未选中状态。
- 当前 SuperThread 固定使用深色主题，删除浅色 token 与系统明暗切换逻辑；HTML meta、根元素 color-scheme、Toast 和 Markdown 预览均显式声明深色，主进程在创建窗口前设置 nativeTheme.themeSource 为 dark，原生控件与对话框同步使用深色。配色参考 Codex 的中性层次，正文底色 `#181818`、侧栏与工作区顶部 `#222222`、浮层与列表 `#242424`、输入框 `#282828`、选中背景 `#343434`。`--control-background` 与 `--chrome` 分别管理输入控件和工作区顶部背景。黑白反色用于主要按钮，蓝色用于链接、焦点和插入位置，行内代码采用中性底色与正文色。普通文字的对比度至少为 4.5:1。所有可交互控件需具备 hover、selected、focus-visible 和 disabled 状态。
- 第三方 xterm 与 Milkdown 样式统一在 renderer 入口中先导入，应用样式最后导入；编辑器的字体、主题、焦点和滚动覆盖写在文档样式区域。
- Browser 的原生视图加载底色固定为 `#181818`，并继承主进程的深色偏好。Browser PDF 在隔离 session 所属的内置阅读器 guest 中应用屏幕反色，仅处理 Chromium PDF viewer 的固定内部地址及 shadow root 中的 `#plugin`。普通网页不注入脚本，工具栏、原文件与打印不反色；PDF 图片和图表随正文反色。刷新及 guest 重建后重新应用，关闭期间的异步失败不影响导航。
- `terminal-appearance.ts` 从 CSS token 读取 xterm 字体与完整 ANSI 主题，终端始终保持深色，避免 xterm 与外层容器背景产生色差。仅调整显示选项，PTY 和 renderer/window 生命周期继续由既有架构管理。
- `.terminal-host .xterm` 使用 `text-spacing-trim: space-all`，并继承到字符测量节点与显示行，禁用 Chromium 的中文标点压缩，避免 xterm DOM renderer 的测量与绘制宽度不一致、混排行尾累积偏移后被裁剪。终端视觉回归需包含接近右边缘的中英文与全角标点长行。
- BrowserWindow 启动背景固定为 `#181818`，与 renderer 深色背景一致。Workspace Header 在窄窗口中保持单行，名称和上下文省略并提供完整文字提示，标签横向滚动；其他页面操作区可换行。Workspace 只常显更多操作图标，不提供 Focus Mode，完整上下文通过详情浮层查看，VS Code、New Workspace 与 Delete 收入菜单；状态合并为带悬停说明的计数标记。侧栏收起时展开按钮缩到 28px，并在 52px 标题栏内与原生交通灯共用 26px 中心线，交通灯安全区与 drag/no-drag 边界保留。弹窗采用限制总高的 flex 布局，只有正文滚动；浏览器的原生视图继续根据实际内容矩形更新边界。
- Workspace 文件预览与 Browser 共用原生 pane 的 renderer 布局同步机制：resize 保持原生视图可见，弹窗、菜单与拖动期间隐藏，切换时归还焦点。文件预览使用独立内存 session 和 `workspace-preview` 协议，不扩大普通 Browser 的 HTTP(S) 地址范围。协议在 app ready 前注册 standard/secure 特性，并绑定到对应预览 session；HTML 在沙箱内启用脚本以渲染内嵌数据，允许 Workspace 脚本和 Blob Worker，并通过 CSP 与 session 请求过滤阻止外部连接；Markdown 禁用脚本，所有文件预览均无应用 preload，PDF 独立启用内置查看器。预览工具栏与 Browser 共用 32px 高的单行地址栏与 28px 控件，复用 Browser 风格的只读路径框和刷新控件，并提供下载和文件夹按钮；下载使用应用主进程的独立窄 IPC，通过所属窗口的原生保存对话框保存原始文件到本机，按钮忙碌期间禁用并显示进度图标，成功/失败使用现有 toast，取消不提示错误；预览沙箱仍不能自行下载。下载保持 32px 工具栏高度、28px 点击区域和 no-drag，不缩小弹窗控件。点击文件夹从当前文件所在目录选择文件，在当前标签切换预览。工具栏和选择弹窗均不接受手动路径输入；弹窗打开时暂停标签快捷键并隐藏原生视图，取消后恢复。选择弹窗复用 Modal、语义 token 和 no-drag 控件，路径过长时省略，目录列表在弹窗内滚动。

视觉回归需检查 Retina 像素比、实际生效字体、100% 应用缩放、系统浅色/深色下应用均保持深色、1320×840 与 880×560 窗口、侧栏收起与 184px 最窄宽度，并保留代表性截图。交互验证覆盖交通灯与拖动区、焦点环、弹窗/抽屉、编辑与保存、TODO、浏览器遮挡及真实终端的完整生命周期。

Work Thread 创建复用 Modal 的固定头尾及正文滚动布局；弹窗通过 inset 与 auto margin 居中，静止时不保留 transform，避免小数像素平移造成文字插值模糊。Markdown 多行输入使用统一输入框边界、焦点环和 14px 常规字重的等宽字体，正文不继承字段标签的中等字重，所有输入及按钮保持 no-drag。Settings 可通过侧栏底部、应用菜单和 `Cmd+,` 打开独立页面：左侧为 Work threads、Code hosting、Getting started 分类，右侧包含标题、独立滚动正文与固定保存操作，左侧分类菜单上方提供 `Back` 返回主界面按钮。左侧顶部保留 56px 交通灯安全区与拖动区，右侧顶部使用 drag，导航、表单与返回操作均 no-drag；分类通过 aria-current 与勾选表达选中，切换后焦点进入内容标题。进入 Settings 时隐藏原工作台、暂停终端交互与原生 Browser／文件视图展示，PTY 继续运行，返回恢复原页面与终端选择。页面使用语义 token，在 880×560 下保持左右布局与保存操作可见。侧栏时长标记不挤出名称和置顶标记，名称继续省略；列表、Doc 页面和抽屉使用同一时长规则，提醒采用 `--warning` / `--danger` 语义色并搭配文字或图标。Doc 的时长提示在图标悬停或键盘聚焦时浮出，在窄抽屉内换行且不占用正文布局。浅深色、最窄侧栏与最小窗口需要验证图标、提示及底部操作均可见。

Work Thread 创建采用三步向导，复用 Modal 固定头尾与正文滚动布局。步骤指示包含当前步骤的可访问语义，切步后焦点及正文滚动回到内容起点；Workspace 配置卡片复用独立创建表单，使用语义边框与禁用状态。确认页逐项显示 Waiting / Creating / Created / Failed 与错误文字，不仅依赖颜色。创建中仍可通过关闭按钮、Escape、遮罩或 Hide 收起向导，主进程继续运行；再次打开恢复状态。底部提供 Back、Next / Create / Continue 与 Discard 操作，窄窗口允许换行且始终可见。需验证多个 Workspace 的长正文滚动、失败修正、浅深色及最小窗口。

Work Thread 的 Finish 使用 Modal 确认，侧栏菜单、列表 More 与 active Doc 标题栏均可进入。正文逐项显示目录保留/删除后果、设备/项目、终端数量及风险，风险须通过文字清单和单项 force checkbox 表达；失败检查阻止提交。复用现有语义 token、no-drag、固定头尾和正文滚动布局。提交前可取消或刷新检查；运行中禁用关闭/重复提交；失败后刷新剩余项并清空 force 确认。需检查浅深色、880×560、多 Workspace 长列表、Doc 窄标题栏及取消不改变数据。

Finish 正文开头使用原生 radio 与 fieldset/legend 选择 Completed（默认）/ Cancelled，随后为带可见 label 的可选多行 Note。关闭弹窗按钮使用 Go back，与取消结果区分；选择取消仍执行清理和结束。提交期间禁用字段；刷新及失败重试保留输入。Doc 顶部通过 details/summary 查看最近 Finish 记录，说明保留换行、长词换行并限制滚动高度，避免挤出正文；恢复后显示 Last finish。

置顶项融入各 Tab 的列表：Active 和 Planned 在前，Pending 排在底部，各组内置顶优先。独立 Workspace 在自己的 Tab 中先显示置顶项，不另设 Pinned 区域。线程使用 MessagesSquare，Pending 使用 CirclePause 和稍淡文字，暂停图标使用柔和 warning 色；状态及阻塞说明通过 title 和无障碍名称表达，不依赖颜色。置顶独立 Workspace 使用 Layers，保留设备/项目上下文。行末斜向图钉为 16px，点击区至少 24×28px，使用 aria-pressed；置顶时常显普通图钉，未置顶使用同一形状加斜线。SVG 的斜线下方使用唯一 useId mask 留出轮廓间隙；行图标表达当前状态，右键菜单用普通／带斜线图钉表达 Pin / Unpin 动作。未置顶按钮只在悬停行或自身 focus-visible 时显示，不使用整行 focus-within；coarse pointer 下始终显示。异步保存阻止重复激活，保持 React key 和键盘焦点。Active 保留原拖动及键盘排序，Pending 不产生排序 IPC；三种状态均可置顶。Pending 只显示线程行，省略 Workspace 子项，仍可通过 Doc 的 Open 打开已有 Workspace。

远程设备新增/编辑复用同一 SSH 认证表单。默认 SSH config / Agent 允许 User、Port 留空并明确提示继承本机配置；Password 与 Private key 显示必填 User，后者通过主进程原生文件选择器从本机选择私钥。密码及 passphrase 使用带可访问显示/隐藏按钮的 password 输入、current-password 自动填充语义，保留粘贴；切换认证方式及关闭表单清空秘密。编辑未变目标时，空密码表示保留，修改目标后必填新密码。认证 selector 在有限弹窗空间内使用原生 select，字段与按钮继续使用语义 token 和 no-drag；正文滚动，固定头尾不受新增字段影响。


WorkThread 生命周期使用 Planned / Active / Pending / Finished。侧栏 Active / Planned / Pending 合并为一个列表，Planned 使用 CalendarClock，侧栏只显示线程行，Pending 条目使用暂停图标及稍淡文字，保留省略、选中态、键盘操作和 no-drag；置顶线程只显示一次。列表五个筛选项（含 All）总宽 418px，最大为容器宽度，窄布局允许工具栏换行但保持项目与时间组合。Pending 弹窗复用现有 Radix Modal 的焦点管理、Escape／遮罩关闭及提交禁用机制；阻塞说明提供显式 label/textarea 关联、说明关联和可访问错误，不使用 placeholder 代替标签。Doc／Workspace 状态条使用中性语义 token、文字与暂停图标、Continue / Edit note & plan，可换行且长说明有独立高度限制。保持原终端与文档挂载；状态条不遮挡编辑、关闭和保存。Finished 显示 Reopen，Pending 保留 Finish。检查系统浅深色、1320×840 与 880×560、184px 侧栏、窄 Doc、取消／失败／重启及真实 PTY 持续运行。

Pending／Edit pending note 的 textarea 使用独立 `.pending-note` 多行样式：高度按四行内容计算，至少 100px、最多 240px，四周 10px 内边距与 1.5 行高，允许纵向调整，不继承单行控件 34px 高度和零纵向 padding。Pending Doc 的 Open 移至 40px 标题栏内，控件沿用 28px 与 no-drag；单 Workspace 直接导航，多个通过现有 Modal 展示可点击的 Workspace 名称及项目／设备，保留键盘焦点、Escape 取消与焦点返回。


New Work Thread 的 Plan for later 使用两步向导，先定义线程，再配置可选的 Workspace。Projects & devices 在第二步默认折叠，通过原生 disclosure 展开，支持键盘和焦点反馈。第二步可直接 Save plan。Doc 的 Plan next 在独立页和抽屉中均使用带悬停提示和可访问名称的图标按钮。Plan previous 在抽屉中也使用图标按钮。Planned 与 Pending 状态条说明前序、激活方式和可否开始，等待时禁用 Start / Continue，保留编辑入口。前序 Doc 以可折叠列表显示下一批线程。Finish 使用原生复选框区分可选手动后续与已选定的自动后续，Cancelled 提示后续仍会等待。

Work Thread Doc 的 Configuration 使用带悬停提示和可访问名称的图标按钮。项目设备及计划 Workspace 可在 Configuration 中查看和编辑。Planned 的 Edit plan 也复用 Workspace 表单，Projects & devices 默认折叠。Doc 在初始化期间及失败后显示创建进度和相应操作。新建前序和后续复用同一 Modal，每个线程的两个入口分别保留草稿。创建前序涉及暂停时显式确认。后台自动创建只通知结果，不切换当前终端。

SSH Device 的新增、编辑和设备卡常驻显示 **Codex Document** 内置 tunnel。用锁图标与名称说明为应用管理项，已连接设备复用端口映射和状态显示。内置项是静态内容，无 Tab 停靠、编辑或移除按钮。自定义映射继续使用原有控件。WorkThread Doc 收到外部保存且没有本地草稿时更新正文。产生冲突时，在编辑器上方保留文字提示和可展开的已保存版本，两个明确的操作可在窄窗换行，正文与预览各自滚动。
