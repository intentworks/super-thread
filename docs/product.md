# SuperThread Product Guide

SuperThread is a macOS development workbench. **A Work Thread tracks what you want to do, and a Workspace provides the environment where you do it.** A thread can span projects and devices. You can also use workspaces on their own.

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

## From project to first terminal

```mermaid
flowchart LR
    D["Use this Mac<br/>or verify SSH"] --> P["Import a directory<br/>or clone a repository"]
    P --> T["Define a work thread<br/>and write down the goal"]
    T --> W["Configure a workspace"]
    P -->|Use on its own| W
    W --> S["Open Terminal"]
```

On first use, follow the guide to create a thread and workspace. The sidebar's **Threads** tab groups workspaces by thread. **Standalone** lists independent workspaces. To open a directory on its own, create a standalone workspace with **＋** in **Standalone**. Click the up arrow next to Settings at the bottom of the sidebar and choose **Workspaces** to see standalone workspaces and those belonging to active threads. Regular folders can also be projects.

The terminal accepts Chinese and English punctuation according to the current macOS input method settings. Remote terminals require Python 3 on the target device. On first connection or after an app update, SuperThread installs terminal helper scripts under the SSH user's `~/.superthread/`, which must be writable. File and Git operations run on that device. The built-in browser runs on the Mac and can reach remote services through SSH port forwarding.

Browser downloads save automatically to the Mac’s Downloads folder (`~/Downloads`), including in SSH workspaces. Duplicate names receive a number before the extension. The download list opens below the address bar when a transfer starts. Use **Downloads** in any Browser tab to view progress and the 20 most recent finished transfers during this app session. Choose **Show in Finder** to select a completed file.

### Which workspace directory should I choose?

| Use case | Choice | Effect on files |
| --- | --- | --- |
| Work directly with existing files | Project directory (Main) | Workspaces sharing the directory share files and the current branch, while each has its own terminals |
| Develop in parallel or fix a bug in the same repository | Isolated worktree (Git worktree) | Creates a directory and branch from an existing local base branch and leaves the original directory intact |

Worktrees require a Git repository root. Creating one uses the current local base branch without pulling remote changes. Files manually linked into the worktree stay shared with the main directory, so editing them affects the source files.

If the workspace's device still needs setup, **Initializing device…** shows the current step. For a remote device, setup checks SSH connectivity, prepares the terminal environment, checks the built-in Skill, and ensures SuperThread MCP is available. The workbench pauses interaction during initialization and opens the workspace when it completes. Close the dialog or press Escape to return to the workspace list while shared setup continues in the background. Before sleep, SuperThread closes its managed MCP tunnels and reconnects on wake when a window is open. If a remote MCP port is busy during setup or reconnection, SuperThread asks SSH to assign an available port. Your configured port mappings stay unchanged. On failure, you can retry or return to the workspace list.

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
| Close a terminal tab | The session ends and the tab is removed. The working directory and other terminals are kept |
| Quit and relaunch the app | Workspaces, documents, and open tabs are kept. The app tries to start a new shell in the recorded directory |
| Lose the SSH connection | Remote terminal jobs are cleaned up. Reconnecting starts a new shell. Port forwarding can reconnect independently |

Documents autosave as Markdown on your Mac. In **All threads**, search by name or body and filter by status, project, and time. **Todos** collects thread and standalone todos. To see completed todos for one thread, click **Completed history** in that thread's **Todos** panel.

With **Enable Codex Session Recording** selected, the thread saves session information. The conversation stays in Codex. In a thread's **Codex** tab, click a session title to see its ID, directory, and recording time. If the thread is Active and the original workspace is ready, click **Resume** to continue the conversation on the original device and in the original directory. **Remove link** drops the association from the current thread. The session stays in Codex and continuing it leaves the association removed.

SuperThread checks the local device on launch and automatically installs or updates the bundled `plan-superthread-okr` Skill after confirming an SSH device is online. After a successful check, the app skips further checks for that device connection until its next run. Installation requires Python 3 and is available even with Codex session recording off. Run interactive Codex in a SuperThread Terminal to read and write the current thread's document and query or create Work Threads through **SuperThread MCP**. If the SuperThread MCP tunnel is still coming up in an SSH workspace, Codex briefly retries the connection on startup.

## Update Super Thread

The app checks GitHub for stable releases on startup and while running. You can also choose **Check for Updates…** from the application menu. The source build provides instructions to pull and restart. In the installed app, confirming the update downloads and verifies the disk image for your Mac and opens the installer. Quit Super Thread, replace the old version in Applications, and reopen it. On quit, the app still checks for running terminals and unsaved documents.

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

- **Changes** shows commits on each workspace’s current branch that are absent from the merge request target, including local commits you haven’t pushed. It compares against the target on `origin` when available, otherwise the local base. Opening **Changes** checks each workspace once. Leave and reopen the tab to see newer commits. If a check fails, **Retry** checks only that workspace. The tab count sums the latest results across active workspaces. Current and saved commit lists appear in full. Click a commit hash to copy it.
- **Finish checks** show a green message for each workspace that passes deletion checks without warnings. Submodules start collapsed. When changes are detected, expand the summary to review them. Deletion risks remain visible even when the summary is collapsed.
- **Finish progress** stays visible at the bottom of the dialog while checks and cleanup run. It shows the current operation, workspace name and position in each pass, then indicates when the thread outcome is being saved.
- **Finish and Delete** save the branch comparison in **Changes → History**. A normal merge into the target removes those commits from the comparison. Squash merges can leave the original commits listed even when the deletion check finds no remaining code to merge. Older summaries and submodule changes keep their original starting point.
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
