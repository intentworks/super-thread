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

Click a thread name in the sidebar to view its document or click a workspace to open its terminal. **Activity** takes you to a terminal with a running program or an active Codex session. For ordinary programs, Activity shows the launch command and its arguments so you can distinguish servers by port. Hover over a truncated row to see the full command. If the command line is unavailable, Activity shows the process name. HTTP and HTTPS links clicked in terminal output open in a Browser tab in the current workspace. You can also open the workspace directory in VS Code or run a [local plugin](plugin-development.md). Plugin actions can process Markdown or pasted text. Open interactive plugins in a dialog from the workspace menu or in a tab from **＋** on the tab bar. With your permission, plugins can read and write local or SSH workspace files. After you confirm, they can paste text into the most recently active terminal. Manage plugin configuration, network origins, and persistent data under **Settings → Plugins**.

Choose **⋯ → Files…** in the upper-right corner to browse your local or SSH workspace. Select a file and click **Download…** to save it locally. Choose **Preview** for Markdown, HTML, or PDF to open it in a workspace tab. The preview toolbar can download the current file or reopen the picker in its directory. Downloads from ready workspaces and switching files in existing preview tabs are available while the thread is pending.

The official **Files** plugin ships enabled. Manage it in **Settings → Plugins**. Disabling hides the Files menu and keeps existing preview tabs for when you re-enable it. Removing closes those tabs. Click **Restore Files** to bring the plugin back.

In remote workspaces, **Open in VS Code** opens the directory through VS Code Remote - SSH. If the device has no SSH username, Remote - SSH resolves the device hostname or alias using your local SSH configuration.

### Pass context to another Codex session

Select text in a terminal, right-click and choose **Send context to…**. Search for a destination and check the project, device and session. Idle sessions in the same Work Thread come first. Review or edit the plain text, then choose **Paste into terminal**. SuperThread switches to the destination. Check the input and submit it yourself. The clipboard is unchanged.

Only recorded Codex sessions that report an idle state and support bracketed paste can receive text. Open a new terminal after enabling recording. If the destination changes, select it again. Keep the selection within 16,384 characters and remove tabs and control characters. Closing the dialog discards the preview.

**Organize with AI** optionally rewrites the editable selection for its destination. It sends the preview text, display names and saved response language to local Codex in a temporary conversation. Check for secrets first. Stop or restore the original at any time before pasting. SuperThread does not save this request in Personal Agent chats.

### Remember a terminal selection

In an unfinished Work Thread, select terminal text and choose **Remember this…**. Choose **Decision**, **Finding**, **Solution** or **Open question**. Edit the note directly or use **Organize with AI** to draft it for that category. Choose **Append to Document** to save the note with the workspace and time. If the document changed, review the latest text and confirm again. Find saved notes in the Document, through **All threads** search, or in **Weekly Review** after weekly archiving.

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

On first use, follow the guide to create a thread and workspace. The sidebar's **Threads** tab groups workspaces by thread. Right-click a thread to set or clear its color tag. Threads appear in **Active**, **Planned**, then **Pending** sections, each with a visible heading. Within each section, threads are grouped in red, orange, yellow, green, blue, purple, then untagged order, with pinned threads first within each color. A colored vertical line identifies each tag, and untagged threads use a neutral line. Drag threads or use **Option+↑/↓** on macOS (**Alt+↑/↓** on Windows) to reorder within the same status, color and pinned group. Changing status moves the thread to the corresponding section. Tags and ordering survive restart. **Standalone** lists independent workspaces. To open a directory on its own, create a standalone workspace with **＋** in **Standalone**. Click the up arrow next to Settings at the bottom of the sidebar and choose **Workspaces** to see standalone workspaces and those belonging to active threads. Regular folders can also be projects.

The terminal accepts Chinese and English punctuation according to the current macOS input method settings. Remote terminals require Python 3 on the target device. On first connection or after an app update, SuperThread installs terminal helper scripts under the SSH user's `~/.superthread/`, which must be writable. File and Git operations run on that device. The built-in browser runs on the Mac and can reach remote services through SSH port forwarding.

Browser downloads save automatically to the Mac’s Downloads folder (`~/Downloads`), including in SSH workspaces. Duplicate names receive a number before the extension. The download list opens below the address bar when a transfer starts. Use **Downloads** in any Browser tab to view progress and the 20 most recent finished transfers during this app session. Choose **Show in Finder** to select a completed file.

### Which workspace directory should I choose?

| Use case | Choice | Effect on files |
| --- | --- | --- |
| Work directly with existing files | Project directory (Main) | Workspaces sharing the directory share files and the current branch, while each has its own terminals |
| Develop in parallel or fix a bug in the same repository | Isolated worktree (Git worktree) | Creates a directory and branch from an existing local base branch and leaves the original directory intact |

In **Projects → Edit project → Base branch**, enter a branch such as `develop` or `origin/main` for **Changes** across this project's isolated worktrees. Clear it to use each worktree's original base. The setting applies to live comparisons and newly saved commit summaries. It leaves existing archives, worktree creation, merge request targets and deletion checks unchanged.

Worktrees require a Git repository root. Creating one uses the current local base branch without pulling remote changes. Files manually linked into the worktree stay shared with the main directory, so editing them affects the source files.

If the workspace's device still needs setup, **Initializing device…** shows the current step. For a remote device, setup checks SSH connectivity, prepares the terminal environment, installs or updates Git commit tracking, checks the built-in Skill, and ensures SuperThread MCP is available. The workbench pauses interaction during initialization and opens the workspace when it completes. Git tracking uses Python 3. On macOS and SSH devices it supports Git 2.31 and later. Windows requires Git with named hook support. If Git tracking setup fails, choose Retry or Continue without tracking. The Device page shows the failure and offers setup again. Changes and archives mark gaps in Main commit tracking. Open a new terminal after fixing the setup so it receives the hook configuration. Close the dialog or press Escape to return to the workspace list while shared setup continues in the background. Before sleep, SuperThread closes its managed MCP tunnels and reconnects on wake when a window is open. If a remote MCP port is busy during setup or reconnection, SuperThread asks SSH to assign an available port. Your configured port mappings stay unchanged. On failure, you can retry or return to the workspace list.

## Data & Server

Local mode is the default. To keep overnight memory updates running with your computer asleep, connect one desktop installation to a dedicated Linux or macOS account running SuperThread Server. The server needs Node 24, its own Codex login and a persistent service. Verify the SSH host key before connecting.

In **Settings → Data & Server**, choose a saved **Remote device** and select **Deploy server**. SuperThread detects the operating system over SSH, checks for Node.js 24 or newer, verifies the upload and checks the running service.

- **macOS** uses a per-user LaunchAgent. Turn on Remote Login and sign in to the Mac desktop with the same account used for SSH. Keep that account signed in and the Mac awake at the scheduled time. Locking the screen is fine. The service starts again at login.
- **Linux** uses a systemd user service and enables lingering for the account so it can run after logout.

You can leave Settings and return to the same device to see progress. The desktop retains deployment output for this app session. **View service logs** shows service status and the latest 80 log lines. Use **Refresh service logs** to fetch new entries. After fixing a failed step, choose **Retry deployment**. Sign in with `codex login` on the device before checking the connection.

To use an existing server with key authentication, choose **Manual SSH host** and enter the SSH alias.

Set the time zone (for example `Asia/Shanghai`), and choose **Check connection**. **Upload local data** stages a copy and keeps Local mode active. Check the thread count, then choose **Switch to Server** to include the latest saves and move scheduling. SuperThread keeps a backup in the desktop data directory. **Download and switch to Local** retrieves the latest memory and verifies the cached work records before resuming local scheduling. If interrupted, use **Retry switch** with the same server. The server retains its copy after return.

The upload contains project metadata, work threads, saved documents, Todos, tasks and their execution histories, archives, commit and session metadata, workspace associations, work settings, agent preferences, suggestion feedback and memory including edits and forgotten keys. Review saved text before uploading. The desktop keeps a cache, device setup, repository URLs, local paths, credentials, terminal processes and chat history. Requests are limited to 128 MiB including the encoded data.

In Server mode, wait for a document save to finish before closing the laptop. Cached records and existing local shells remain available during an outage. The editor keeps unsaved drafts locally. Reconnect and use **Refresh status** to reconcile an interrupted save. If the Server and pending edit have diverged, **Back up pending edit and use Server copy** saves the pending edit to a local JSON file and restores the current Server records. Settings shows the backup path for review. Memory queries and shared writes require connectivity. The last connection result reflects the latest request.

When Super Thread starts in Server mode, it compares the installed Server bundle digest with the desktop bundle. A mismatch triggers deployment and a digest check before the workbench opens. Deployment progress blocks workbench interaction. If deployment or verification fails, choose **Retry** to try again or quit the app.

Enable Personal Agent to run nightly extraction at midnight in the selected time zone. Check **Refresh status** for the latest run date, completion time, processed thread count or failure. The server retries failed daily runs after five minutes and checks for a missed day when it starts.

## Personal Agent

On macOS, open **Settings → Personal Agent → Working preferences**, select **Enable Personal Agent** and save. This uses the Codex CLI, login and allowance on the selected host. Set your preferred response language and working preferences here. **Chat history** opens previous conversations and plans for reading. Run Codex in a workspace to discuss plans or carry out work.

Expand **Saved memories** on the Personal Agent page to search by text or filter by scope. The collapsed library shows the active memory count. **Review memory** opens the library at the cited entry.

Open **Settings → Memory extraction** to inspect the latest 30 extraction attempts on the active data host, including catch-up runs and manual updates. Select a run to see its status and timing, expand each model request to read its instructions, prompt, input records and preferences, or inspect the memory records written or retired for each thread. These snapshots preserve what was processed at the time, including after a memory is edited or forgotten. Recording starts with the first extraction after upgrading.

On first enablement Personal Agent processes historical Work Threads, starting with recent work. At midnight in the selected time zone it checks for changes to saved documents, Todos, blockers, commit summaries, weekly archives, outcomes and Codex session titles and activity dates. Missed runs catch up on launch or wake. **Update memory** retries or checks now. Unchanged records skip analysis. Review sensitive material before enabling. Saved notes can include pasted text. SuperThread does not collect raw terminal output, files, browser content, chat history or Codex conversation bodies for this analysis.

When you return after a day or more, a reminder offers to review the last recorded progress. Open it or select **Agent** beside **Document** to see progress, suggested next steps and related memories. Simply opening a thread or workspace does not generate suggestions. Dismiss the reminder to clear the dot. Several days away produce one combined review. Opening Agent shows the saved review while work, selected memories and preferences remain unchanged. If there is no current review, choose **Generate suggestions**. Returning during generation joins the existing request. A document's last save time alone cannot establish when particular work happened.

Open **Generation details** on a review to inspect the developer instructions, prompt, input records, working preferences, model response and number of published suggestions. The dialog uses the snapshot saved with that review. A failed attempt can be inspected until retry or restart. Older saved reviews may have no generation details.

Saved document questions and intentions can inform next steps. For example, a step waiting for a Todo becomes eligible when you complete that Todo. If a condition needs your input, the Agent can ask about it. A review may show progress alone. Each suggestion includes a reason and its basis. Follow a related memory to see the source thread. After this update the next memory pass rechecks older records once.

Choose **Worth trying** to keep a suggestion for follow-up. **Not a fit** lets you wait until tomorrow or another open Todo is complete, mark the work as already done, flag incorrect evidence or repetitive advice, or hide the target in this thread. These choices never edit your work records. If the evidence is wrong, use **Review memory** when available to check and edit the underlying memory separately.

Use **Result** to report progress, an unsuccessful attempt or that you didn't try it. You can add a reason, revise a result, or choose **Undo**. Return to **Feedback in this thread** to review past choices. An accepted suggestion may get one optional follow-up on a later day or after its linked Todo is checked off. Checking a Todo does not submit a rating. No new notifications are sent.

Feedback is saved with your memory. It controls which targets can be offered again in this thread and does not train a model or personalize project rankings. Follow-up and outcome records expire after 90 days. Explicit hides and evidence corrections remain until their conditions change or you undo them. **Working preferences → Clear suggestion feedback…** removes feedback across threads, even when Personal Agent is off. Your memories and Todos are kept.

Automatic memories cite saved records. If a supporting Todo changes or a source paragraph disappears, SuperThread stops using the old memory before the next scheduled update. Older automatic records without evidence stay inactive until reprocessed. Manually edited memories keep your corrections. A change in whether a predecessor is complete refreshes the next review without copying its notes or sending a new reminder.

In **Memory**, search recent updates, follow a source, edit a record or choose **Forget**. Automatic updates can retire outdated records. Choose **inactive** to restore one. Changes here do not edit the original notes. Personal preferences can inform all threads, project experience follows the project, and thread progress stays with its thread. Confirmed Codex sessions in linked local and SSH terminals can request matching records through read-only MCP tools. Standalone workspaces have no memory access. Turning the feature off stops analysis and memory access through MCP while keeping local records.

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

## Keep an ongoing thread and review the week

For maintenance and small fixes, enable **Ongoing work** in the New Work Thread form or the thread's **Configuration**. The sidebar shows a repeat icon in place of the duration badge. SuperThread continues to accumulate time while the thread is Active and turns off its duration reminders. Turn off Ongoing work to resume reminders using the accumulated time. Pending, Finish, and Reopen work as usual.

Open **⋯ → Weekly Review** in an ongoing Work Thread. The review uses local calendar weeks, Monday through Sunday. On the first open of the thread or any of its workspaces in a new week, SuperThread saves the previous Document with two Markdown tables for Changes and Codex sessions. It then opens a blank Document and starts the Changes and Codex views on the new week. The workbench pauses interaction while it switches, and existing terminal processes keep running. If saving fails, the original document is available for retry. Weeks with recorded work are archived even when SuperThread was closed for several weeks.

- Use the arrows in Weekly Review to open previous weeks. Archived documents are read-only and can be copied as Markdown. The current week shows daily activity, including completed Todos. Unfinished Todos carry forward.
- **Codex** uses the activity days from session recording. Older records use the first and last recorded days. A session active in several weeks appears in each corresponding week.
- **Changes** uses Git commit dates. Isolated worktrees use branch history. Main workspaces use commits recorded from the thread’s own terminal. Weekly rollover keeps historical summaries.

## What is kept when I switch or leave?

| Action | When you return |
| --- | --- |
| Switch workspaces or close only the Mac window | The app stays running and can reattach to the original terminal. Reopening the window reloads browser pages |
| Close a terminal tab | The confirmation shows the running program or the live Codex conversation title when available. Hover to read truncated text. An unsuccessful check also requires confirmation. Confirming ends the session and removes the tab. The working directory and other terminals are kept |
| Quit and relaunch the app | An app dialog lists running terminals with their command lines or Codex titles and separately lists failed checks. Cancel keeps the app running. Workspaces, documents, and open tabs are kept. The app tries to start a new shell in the recorded directory |
| Lose the SSH connection | Remote terminal jobs are cleaned up. Reconnecting starts a new shell. Port forwarding can reconnect independently |

At the start of a paragraph in **Document**, type `[]` followed by a space to create a checkbox, then enter the todo text. Checking the box strikes through the text. Uncheck it to reopen the todo. Press Enter after the text to start an unchecked todo. At the start of a todo, press Backspace to remove the checkbox and its indentation. These todos live only in the document.

Documents autosave as Markdown in the selected mode. Pasted image files are embedded in the Markdown and count toward the two-million-character limit after Base64 encoding. In **All threads**, search by name or body and filter by status, project, and time. **Todos** collects thread and standalone todos. To see completed todos for one thread, click **Completed history** in that thread's **Todos** panel. Checking or reopening a Todo updates the list and counts immediately. You can keep working on other Todos while it saves. If the save fails, the list shows the last saved state for that Todo and an error appears.

## Queue tasks for autonomous execution

Open **Agent Tasks** at the top of the sidebar to see tasks across Work Threads. All seven status columns stay visible, including empty ones. Filter by thread or use the arrows to reach more columns. Click a card to open a dialog with its description, acceptance criteria, previous attempts and available actions. Changing status moves the card to its new column. Finished threads and offline copies are read-only.

Open **Tasks → New task** in an unfinished Work Thread. Enter a title, a Markdown description and optional acceptance criteria. **Save draft** keeps the task out of the queue until you select **Enqueue**. Use the arrows or drag the grip to change the order. **Withdraw** returns a queued task to drafts for editing. The Tasks count includes queued and running tasks.

Only tasks you enqueue can run. Codex receives only the task title as a Markdown heading and the description as the body. Include any requirements for Codex in the description. Acceptance criteria are for your review. During execution, Codex can use SuperThread MCP to identify the current Work Thread and read its latest saved Document and Todos on demand. The task’s MCP access is read-only, limited to that thread and expires when the attempt ends. Editing those records or accepting an Agent suggestion never adds tasks. The queue starts empty on upgrade. Existing run history remains available in **Autonomous execution**.

Codex can reply in plain text or Markdown. SuperThread looks for completion, failure and blocker phrases in English and Chinese. An unclear result moves to Blocked for review. This interpretation can be wrong. Check the final answer in Details before resolving or retrying a task. An empty reply or execution error fails the attempt.

You can manage tasks in Local mode. To execute them, switch to Server mode, open **Task execution settings**, select a ready Workspace, enable automatic execution and set the daily time and time zone. Choose **Run now** for an immediate batch. The Server checks the schedule once per day, including when the queue is empty. If the Server starts after the scheduled time it catches up that day. An empty queue makes no Codex request.

Each trigger captures the current queue in order. New tasks and changes to ordering apply next time. Withdrawing a task removes it from the current batch. A completed task moves to History. **Details** shows previous attempts, results and checks. A blocked or failed task stops the batch and moves to Needs attention. Choose **Mark completed** or **Mark cancelled** to close it manually. History shows when you made the decision. The original attempts and their results remain in Details. Neither action starts another task. **Cancel run** stops the current task and the rest of the batch. The next trigger skips these tasks and continues with the remaining queue. **Retry in queue** adds a new attempt at the end. **Reopen** returns a task to drafts and preserves its history. Deleting a draft removes its previous attempts.

While a task runs, **Tasks** shows its Codex session ID and recent activity. Open **Resume** on the task, in **Autonomous execution** or in the thread’s **Codex** tab. In an Active thread, this opens a separate interactive terminal in the current ready workspace on the execution device, falling back to the original workspace. Check the displayed destination before opening. Sending a message can steer the running turn. Later turns do not update the task. Closing the terminal leaves the task running.

New attempts use a persistent conversation in the execution device’s shared Codex app server, even with terminal recording disabled. Update SuperThread Server and use a Codex CLI that supports `app-server daemon start` and `app-server proxy`. To find the conversation in Codex Desktop, connect to the same device, user and Codex home and look for the task title under the execution workspace. A remote task does not create a copy in local Codex history. Older attempts keep their original links. Sessions created by `codex exec` may remain hidden in Desktop or locked until that process exits.

Disabling execution, finishing the thread, deleting the assigned Workspace or switching back to Local stops the active batch. Review changes before retrying interrupted work. Cancellation leaves changes already made to workspace files in place. Finished threads retain read-only tasks. After reopening a thread, configure a ready Workspace again. Permanently deleting a thread removes its tasks and attempts.

The Server Device runs its own Workspace directly. Other remote Devices use SSH from the Server account. Configure SSH access, allow reverse port forwarding for SuperThread MCP and sign in to Codex on the target Device. A local Workspace on another computer is unavailable as a Server execution target until it has a Server-side SSH route.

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

- **Changes** records Main commits made by the thread’s terminal or its child processes. It associates those commits with the thread at commit time, so shared directories and Git authors do not mix activity across threads. For isolated worktrees, it compares each branch with its base and shows commits ahead of the base, including local commits. Refreshing after the base incorporates the branch keeps its previous commit range visible. New commits use the current branch comparison. Reopen the tab to refresh, or click **Retry** for a failed workspace check. Click a commit hash to copy it and hover over a long subject to read it in full.
- **Finish checks** show a green message for each workspace that passes deletion checks without warnings. Submodules start collapsed. When changes are detected, expand the summary to review them. Deletion risks remain visible even when the summary is collapsed.
- **Finish progress** stays visible at the bottom of the dialog while checks and cleanup run. It shows the current operation, workspace name and position in each pass, then indicates when the thread outcome is being saved.
- **Finish and Delete** save the worktree’s commit comparison and submodule summary in **Changes** before removing its directory or branch. Finished threads show worktree summaries from the latest successful Finish. Expand **History** to see earlier deletions and previous finishes. History starts collapsed and includes all saved summaries for reopened threads and older threads without a saved workspace list. History reads the saved summary after branch deletion and does not require the original Git objects. It retains commit summaries, without archiving full diffs. Existing saved summaries keep their original comparison semantics. Deletion safety remains a separate comparison against the current target, including squash-merge detection.
- **Project directory workspaces** skip Git checks and change recording. Finish and Delete remove the workspace and keep its directory and files.
- **Before deleting a worktree**, SuperThread checks for uncommitted changes, untracked files, and unmerged commits. A remote base is refreshed first when available, and a failed refresh blocks forced cleanup. If cleanup fails partway through, the thread keeps its original status and a retry handles only the remaining workspaces.
- **If a worktree directory was deleted outside the app**, you can still delete the workspace or finish the thread. If the Git registration matches the workspace, SuperThread removes the stale registration and branch. A leftover branch with unmerged commits still requires explicit confirmation. If the registration points to another branch or a detached HEAD, SuperThread removes the workspace record and preserves the Git registration and branch.
- A successful **Finish** appends Changes and Codex session tables to the Document, including the thread’s activity across earlier weeks. A later Finish following Reopen appends newly recorded activity.
- **After finishing**, you can review the document, todos, finish note, Codex records, and commit and submodule summaries in **Changes**. **Reopen** resumes time tracking. Recreate any workspaces you need.
- **Permanently deleting a thread** also deletes its document and todos. To delete a Planned thread, confirm **Delete work thread** from its Doc, sidebar menu, or Work Threads list. Any threads waiting for it can then start independently. For other threads, first remove their workspaces and unlink any threads waiting for them.

## Entity relationships

```mermaid
erDiagram
    Project ||--o{ ProjectCheckout : "has directories"
    Device ||--o{ ProjectCheckout : "hosts directories"
    ProjectCheckout ||--o{ Workspace : "provides the base directory"
    WorkThread |o--o{ Workspace : "organizes"
    WorkThread ||--o{ WorkThreadTask : queues
    WorkThreadTask ||--o{ AutonomousRun : attempts
    WorkThread |o--o{ Todo : "tracks"
    Workspace ||--o{ Session : "has terminal sessions"
    Workspace ||--o{ BrowserTab : "has browser tabs"
    Workspace ||--o{ PluginTab : "has plugin tabs"
```

- A **ProjectCheckout** is the project's actual directory on a device. Project codes are globally unique. A physical directory can be registered only once on a given device.
- A **Workspace** belongs to a project and a device and can exist independently. A **Session** belongs to one workspace. The workspace can remain after its terminal process exits.
- A **WorkThread** can exist without workspaces. Its document is stored with the thread. Todos can also be created independently.

SuperThread is for individual development, work organization, and launching development tools. Team collaboration, cloud relays, automatic generation of executable tasks, and code review workflows are outside its scope.

[Quick Start](../README.md) · [Plugin Development](plugin-development.md) · [Domain Model](../src/shared/domain.ts) · [Bridge Contract](../src/shared/contract.ts)
