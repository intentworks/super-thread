# SuperThread Product Guide

SuperThread is a macOS and Windows development workbench. **A Work Thread tracks what you want to do, and a Workspace provides the environment where you do it.** A thread can span projects and devices. You can also use workspaces on their own.

On Windows 10 and 11 x64, local workspaces use Windows PowerShell by default. SuperThread checks PowerShell at startup and opens Windows workspaces with Windows-installed tools.

PowerShell opens the workspace’s original Windows path. Feynman installation uses its PowerShell installer on Windows, and its shell installer on macOS, Linux, and remote Linux devices. Codex session recording, the built-in Codex skill, and the terminal’s SuperThread MCP integration are available on macOS and SSH devices.

Windows terminals use **Ctrl+Shift+C** to copy selected text and **Ctrl+Shift+V** to paste clipboard text. **Ctrl+C** always sends an interrupt to the terminal, including when text is selected. **Ctrl+Insert** also copies, and **Ctrl+V** and **Shift+Insert** also paste. These shortcuts work in PowerShell and SSH terminals.

On macOS and Windows, right-click in a document or terminal to open its clipboard menu with Copy, Cut, and Paste and see the matching keyboard shortcuts. Copy and Cut are enabled when document text is selected. In terminals, Copy is enabled when terminal text is selected and Cut is unavailable.

## Two projects in one thread

In a Sign-in Redesign thread, the frontend runs on a Mac and the backend runs on a remote development machine. Each workspace has its own terminals and pages. The document and todos on the right are shared across the thread.

```mermaid
flowchart TB
    T["Work Thread · Sign-in Redesign"]
    T --> F["Frontend workspace · Local"]
    T --> D["Shared document and todos"]
    T --> B["Backend workspace · SSH"]
    F --> FT["Run the frontend in Terminal<br/>View the sign-in page in Browser"]
    D --> DT["Record the API contract<br/>Todo: verify expired links"]
    B --> BT["Run API tests in Terminal<br/>Preview the test report"]
```

Click a thread name in the sidebar to view its document or click a workspace to open its terminal. **Activity** takes you to a terminal with a running program or an active Codex session. You can also open the workspace directory in VS Code or run a [local plugin](plugin-development.md). Plugin actions can process Markdown or pasted text. Open interactive plugins in a dialog from the workspace menu or in a tab from **＋** on the tab bar. With your permission, plugins can read and write local or SSH workspace files. After you confirm, they can paste text into the most recently active terminal. Manage plugin configuration, network origins, and persistent data under **Settings → Plugins**.

Choose **⋯ → Files…** in the upper-right corner to browse your local or SSH workspace. Select a single regular file and click **Download…** to save the original file to your Mac. Downloads are available from existing ready workspaces while the thread is pending.

The official **File Preview** plugin ships enabled. Open it from **＋** in the workspace tab bar or select Markdown, HTML, or PDF in **Files…** and click **Preview**. **Files…** defaults to **All files**. The preview entry point and the toolbar folder button open the picker in **Previewable files**. While the plugin is enabled, you can switch views without leaving the current directory. The preview toolbar can also download the current file.

You can disable or remove **File Preview** in **Settings → Plugins**. Disabling it keeps its tabs available when you re-enable it. Removing it closes its existing tabs and persists across restarts. Click **Restore File Preview** to enable it again. **Files…** continues to support browsing and downloads.

In remote workspaces, **Open in VS Code** opens the directory through VS Code Remote - SSH. If the device has no SSH username, Remote - SSH resolves the device hostname or alias using your local SSH configuration.

## Agent terminals

Settings includes an Agents section for installing and configuring terminal-based Agents. Codex and Feynman are provided as presets, and plugins can contribute additional Agent definitions. After an Agent is available on the Workspace's Device, choose it from **＋** to open it in the current Workspace directory. Agent terminals use the same input, output, resize, switch, restore and close behavior as regular terminals. Missing Agents can be installed or verified from Settings, while interactive login remains in the Agent terminal.

Select a Device in Settings → Agents to see each Agent’s readiness, version or error, and commands. Expand a row to inspect commands or error details. Lists with more than six Agents include a name filter. Only verified installations show an Enabled switch, which saves immediately. Missing Agents show Not installed and offer Install when an installer is configured. Agents are enabled by default and appear in the Workspace menu after verification. Add Agent creates a named configuration on this Device with a launch command and optional install command. Custom Agents use the executable’s `--version` check. Edit opens a separate form for the commands. Removing a custom Agent deletes its configuration only and prevents resuming its saved sessions. Install shows elapsed time, recent output and verification progress. You can cancel or retry an installation without blocking other Agents. Save applies to that Device only. Disabled Agents remain editable and cannot start or resume. Workspace **＋** refreshes checks independently and offers enabled, ready Agents for that Device.

## From project to first terminal

```mermaid
flowchart LR
    D["Use this Mac<br/>or verify SSH"] --> P["Import a directory<br/>or clone a repository"]
    P --> T["Define a work thread<br/>and write down the goal"]
    T --> W["Configure a workspace"]
    P -->|Use on its own| W
    W --> S["Open Terminal"]
```

Use **Hide sidebar** to give the workspace more room. **Show sidebar** restores the previous width and scroll position. The sidebar slides in and out unless Reduce Motion is enabled in macOS.

On first use, follow the guide to create a thread and workspace. The sidebar's **Threads** tab groups workspaces by thread. Threads appear in **Active**, **Planned**, then **Pending** order, with pinned threads first within each status. **Standalone** lists independent workspaces. To open a directory on its own, create a standalone workspace with **＋** in **Standalone**. Click the up arrow next to Settings at the bottom of the sidebar and choose **Workspaces** to see standalone workspaces and those belonging to active threads. Regular folders can also be projects.

The terminal accepts Chinese and English punctuation according to the current macOS input method settings. Remote terminals require Python 3 on the target device. On first connection or after an app update, SuperThread installs terminal helper scripts under the SSH user's `~/.superthread/`, which must be writable. File and Git operations run on that device. The built-in browser runs on the Mac and can reach remote services through SSH port forwarding.

Browser downloads save automatically to the Mac’s Downloads folder (`~/Downloads`), including in SSH workspaces. Duplicate names receive a number before the extension. The download list opens below the address bar when a transfer starts. Use **Downloads** in any Browser tab to view progress and the 20 most recent finished transfers during this app session. Choose **Show in Finder** to select a completed file.

### Which workspace directory should I choose?

| Use case | Choice | Effect on files |
| --- | --- | --- |
| Work directly with existing files | Project directory (Main) | Workspaces sharing the directory share files and the current branch, while each has its own terminals |
| Develop in parallel or fix a bug in the same repository | Isolated worktree (Git worktree) | Creates a directory and branch from an existing local base branch and leaves the original directory intact |

Worktrees require a Git repository root. Creating one uses the current local base branch without pulling remote changes. Files manually linked into the worktree stay shared with the main directory, so editing them affects the source files.

If the workspace's device still needs setup, **Initializing device…** shows the current step. For a remote device, setup checks SSH connectivity, prepares the terminal environment, checks the built-in Skill, and ensures SuperThread MCP is available. The workbench pauses interaction during initialization and opens the workspace when it completes. Close the dialog or press Escape to return to the workspace list while shared setup continues in the background. Before sleep, SuperThread closes its managed MCP tunnels and reconnects on wake when a window is open. If a remote MCP port is busy during setup or reconnection, SuperThread asks SSH to assign an available port. Your configured port mappings stay unchanged. On failure, you can retry or return to the workspace list.

## Personal Agent

Open **Personal Agent** at the top of the sidebar to return to your last global selection. Hover over the row or focus it with the keyboard and choose **＋** to start an independent chat. The entry stays above **Threads** and **Standalone** and remains visible in **Activity**. The first visit after launch checks for a local Codex CLI. Use a version that includes Codex App Server. If it is missing, install it on the Mac and click **Check again**. Sign in with Codex in a local terminal if prompted. No project or workspace is required.

Personal Agent helps you clarify goals, break down work and review progress. When you ask for implementation, such as writing code or building a project, it guides you back to planning and suggests where to do the work. For execution, open the relevant Workspace and run Codex in its terminal.

When you bring a new idea, Personal Agent asks one question at a time to clarify the outcome, scope and how you’ll know it worked. Once those points are clear, it summarizes them and asks whether to draft a Work Thread preview. Reply with corrections or confirm in chat to generate the preview. Even a detailed opening message gets a chance for review. Progress checks and ordinary questions can be answered directly.

Each Work Thread has one conversation. Opening **Agent** beside **Document** adds it to the global list with the Work Thread name below the chat title. Both entry points share the discussion and prioritize that thread while allowing relevant context from other threads. Renaming the chat leaves its binding intact. **New chat** always starts an independent conversation. **Todos** stays beside **Agent**. Open **⋯** for **Changes** or **Codex**.

- Click **New chat** above the global chat list. Right-click a chat or use its **⋯** menu to rename it in place or confirm removal from SuperThread (Codex keeps its own history). Work threads and todos are kept. Deleting a thread’s chat starts a fresh discussion the next time you use its Agent tab.
- Replies appear as Markdown while Codex writes. The status distinguishes context preparation, Codex startup, conversation setup, waiting for a response, writing, and generating Work Threads. Proposed Work Threads appear together after the complete plan has been validated. Scroll up to read earlier messages and use the down arrow to return to the latest reply. **Copy** copies the completed reply as Markdown. Links display as text and remote images stay unloaded.
- **Stop** cancels generation and keeps your question in the input. Only completed exchanges enter SuperThread chat history. Codex may retain interrupted turns. After an interrupted submission, the next message starts a new Codex thread with recent completed exchanges.
- Chats appear in order of last update, newest first, grouped by local date. Today (今天) and yesterday (昨天) come first. Other dates use MM-DD this year and YYYY-MM-DD in other years.
- Show or hide the chat list on the right with the list icon beside **Working preferences** in the upper-right header. It starts collapsed each time the app launches. The list slides in from the right as the conversation and input adjust together. With Reduce Motion enabled, the layout changes immediately. Drag the divider to resize the list. Double-click to follow the workbench sidebar width again. Width is saved independently of the sidebar.
- Open the **Working preferences** slider icon at the upper right of Personal Agent to edit working preferences for all chats, including Work Thread Agent conversations. Set **Response language** to **English** (default) or **中文** (Simplified Chinese). Save applies the language to future replies and proposed plans. Cancel leaves saved preferences unchanged and never blocks message sending.
- Chats and **Working preferences** live under `~/Library/Application Support/super-thread/personal-agent/`. Codex runs from this directory with your existing login. Sent messages and the selected chat survive restarts. Unsent drafts are kept separately during the workbench session.
- Click **Related items** beside **Working preferences** in the upper-right header to open a dialog and search Work Threads and Todos linked to or created in that chat. Work Thread Agent provides the same entry at the upper right of its conversation. Results use current names and statuses and open the owning thread or Todos page. Deleted entities remain labeled as deleted. New plan creation and **Add Todo** save entity IDs with the conversation, including across restarts. Older creation records that only saved names cannot be reliably linked. Removing a chat keeps its entities.
- **Context** below the input explains what is shared with Codex. Each chat uses a persistent Codex thread. SuperThread reuses the local App Server and resumes the thread after restart. Your message appears in Codex as you sent it. SuperThread supplies language, preferences and the focused thread separately and skips unchanged context on consecutive messages. Confirmation and preview data travel through tool calls and may be visible in Codex tool details. For older chats or missing Codex history, the next send starts a new Codex thread with excerpts from up to eight recent completed exchanges. Previous Codex records and your SuperThread chat history remain intact. For questions about work, Codex can search across projects and request thread details, saved document pages, Todos or progress separately. Ordinary conversation needs no work lookup. Ordinary discussion uses low reasoning effort. Plan confirmation and recognized planning or analysis questions use medium effort. Results can miss older records. The assistant does not load terminal output, workspace files or recorded Codex conversation bodies as context.

A preview stays in the conversation across restarts. Select threads and their predecessors, then review each proposed document, Todo and dependency before clicking **Create planned threads** inside the **Planned Work Threads** block. New plans have no configured workspaces and start manually. In an unfinished thread’s **Agent** tab, expand **Save to…** to edit the latest reply before appending it to the saved document or adding a Todo. Finish and cleanup remain separate actions.

## Plan, pause, and continue

```mermaid
stateDiagram-v2
    state "Planned" as P
    state "Active" as A
    state "Pending" as H
    state "Finished" as F
    [*] --> P : Plan for later
    [*] --> A : Start now
    P --> A : Start
    A --> H : Pending
    H --> A : Continue
    A --> F : Finish
    H --> F : Finish
    F --> A : Reopen
```

- **While planning**, you can write the document, add todos, and configure workspaces. Starting the thread for the first time creates the configured workspaces and default terminals. If batch creation fails partway through, successful items are kept and only the remaining items are retried.
- **While pending**, you can record the blocker, keep existing terminals running, and edit the document. Click **Continue** before creating terminals or workspaces. Time accrues only while the thread is Active.
- **When sequencing work**, each planned or pending thread can wait for one predecessor. When the predecessor finishes as Completed, its successor can start manually or automatically. A Cancelled outcome or cleanup failure leaves the successor waiting.

## What is kept when I switch or leave?

| Action | When you return |
| --- | --- |
| Switch workspaces or close only the Mac window | The app stays running and can reattach to the original terminal. Reopening the window reloads browser pages |
| Close a terminal tab | If a running process is detected, SuperThread asks for confirmation in an app dialog. Confirming ends the session and removes the tab. The working directory and other terminals are kept |
| Quit and relaunch the app | Workspaces, documents, and open tabs are kept. The app tries to start a new shell in the recorded directory |
| Lose the SSH connection | Remote terminal jobs are cleaned up. Reconnecting starts a new shell. Port forwarding can reconnect independently |

Documents autosave as Markdown on your Mac. In **All threads**, search by name or body and filter by status, project, and time. **Todos** collects thread and standalone todos. To see completed todos for one thread, click **Completed history** in that thread's **Todos** panel.

With **Enable Codex Session Recording** selected, the thread saves session information. The conversation stays in Codex. In a thread's **Codex** tab, sessions are sorted by last recorded activity, newest first, and grouped by local calendar date, with today's date marked **Today**. Each row includes its project, device, and workspace. Click a session title to see its ID, directory, and recording time. If the thread is Active and the original workspace is ready, click **Resume** to continue the conversation on the original device and in the original directory. **Remove link** drops the association from the current thread. The session stays in Codex and continuing it leaves the association removed.

SuperThread checks the local device on launch and automatically installs or updates the bundled `plan-superthread-okr` Skill after confirming an SSH device is online. After a successful check, the app skips further checks for that device connection until its next run. Installation requires Python 3 and is available even with Codex session recording off. Run interactive Codex in a SuperThread Terminal to read and write the current thread's document and query or create Work Threads through **SuperThread MCP**. If the SuperThread MCP tunnel is still coming up in an SSH workspace, Codex briefly retries the connection on startup.

## Update Super Thread

Each stable GitHub release includes macOS installers for Apple Silicon and Intel and a Windows x64 installer. The app checks for stable releases on startup and while running. You can also choose **Check for Updates…** from the application menu. The source build provides instructions to pull and restart. In the installed app, confirming the update downloads, verifies, and opens the installer for your platform. On quit, the app still checks for running terminals and unsaved documents.

## Finish work and clean up directories

If the work needs review, first push committed changes from the Git workspace and create a same-repository GitHub PR or GitLab MR. **Finish cleans up all workspaces in the thread** for both Completed and Cancelled outcomes. Choose Pending to step away temporarily.

```mermaid
flowchart TD
    R{"Workspace and Git checks"}
    R -->|Check failed| X["Stop cleanup, fix the issue, and retry"]
    R -->|Risk found| C["Review each risk"]
    R -->|No risk found| S["Confirm Finish and save a change summary"]
    C -->|Go back to address risks| X
    C -->|Confirm force deletion| S
    S --> M["Project directory<br/>Keep the directory and files"]
    S --> W["Isolated worktree<br/>Delete the directory and its branch"]
    M --> F["Cleanup complete<br/>Move to Finished"]
    W --> F
```

- **Changes** shows all commits reachable from the workspace HEAD since its fixed starting commit, including local commits you haven’t pushed and commits made directly on the base branch. The starting commit is captured when the workspace is created and stays unchanged after refresh, merge, and restart. Reading Changes does not fetch the target branch. Opening **Changes** checks each workspace once. Leave and reopen the tab to see newer commits. If a check fails, **Retry** checks only that workspace and previous results remain visible. The tab count sums the latest results across active workspaces. Current and saved commit lists include every commit, with one commit per line. Long messages are truncated with an ellipsis; hover over a message to read its full text. Click a commit hash to copy it. Older workspaces without a saved starting point infer it once from current Git history, persist it, and show a warning that earlier work may be missing. An unknown starting point or unreadable history reports an error instead of an empty result.
- **Finish checks** show a green message for each workspace that passes deletion checks without warnings. Submodules start collapsed. When changes are detected, expand the summary to review them. Deletion risks remain visible even when the summary is collapsed.
- **Finish progress** stays visible at the bottom of the dialog while checks and cleanup run. It shows the current operation, workspace name and position in each pass, then indicates when the thread outcome is being saved.
- **Finish and Delete** persist the fixed starting point, final HEAD, and full commit hashes and subjects in **Changes** before deleting directories or branches. Merging into the target does not remove these records. Finished threads show the workspaces present at the start of the latest successful Finish. Expand **History** to see earlier deletions and previous finishes. History starts collapsed and includes all saved summaries for reopened threads and older threads without a saved workspace list. History reads the saved summary after branch deletion and does not require the original Git objects. It retains commit summaries, without archiving full diffs. Existing saved summaries keep their original comparison semantics. Deletion safety remains a separate comparison against the current target, including squash-merge detection.
- **Non-Git project directories** skip Git checks in Finish and Delete. SuperThread marks the workspace safe to remove and keeps the directory and its files.
- **Before deleting a worktree**, SuperThread checks for uncommitted changes, untracked files, and unmerged commits. A remote base is refreshed first when available, and a failed refresh blocks forced cleanup. If cleanup fails partway through, the thread keeps its original status and a retry handles only the remaining workspaces.
- **If a worktree directory was deleted outside the app**, you can still delete the workspace or finish the thread. If the Git registration matches the workspace, SuperThread removes the stale registration and branch. A leftover branch with unmerged commits still requires explicit confirmation. If the registration points to another branch or a detached HEAD, SuperThread removes the workspace record and preserves the Git registration and branch.
- **After finishing**, you can review the document, todos, finish note, Codex records, and commit and submodule summaries in **Changes**. **Reopen** resumes time tracking. Recreate any workspaces you need.
- **Permanently deleting a thread** also deletes its document and todos. First remove its workspaces and unlink any threads waiting for it.

## Entity relationships

```mermaid
erDiagram
    Project ||--o{ ProjectCheckout : "has directories"
    Device ||--o{ ProjectCheckout : "hosts directories"
    ProjectCheckout ||--o{ Workspace : "provides the base directory"
    WorkThread |o--o{ Workspace : "organizes"
    WorkThread |o--o{ Todo : "tracks"
    Workspace ||--o{ Session : "has terminal sessions"
    Workspace ||--o{ BrowserTab : "has browser tabs"
    Workspace ||--o{ PluginTab : "has plugin tabs"
```

- A **ProjectCheckout** is the project's actual directory on a device. Project codes are globally unique. A physical directory can be registered only once on a given device.
- A **Workspace** belongs to a project and a device and can exist independently. A **Session** belongs to one workspace. The workspace can remain after its terminal process exits.
- A **WorkThread** can exist without workspaces. Its document is stored with the thread. Todos can also be created independently.

SuperThread is for individual development, work organization, and launching development tools. Team collaboration, cloud relays, automatic task execution, and code review workflows are outside its scope.

[Quick Start](../README.md) · [Plugin Development](plugin-development.md) · [Domain Model](../src/shared/domain.ts) · [Bridge Contract](../src/shared/contract.ts)
