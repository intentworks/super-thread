---
name: plan-superthread-okr
description: Turn a user-provided OKR, including a reading OKR, into ordered Planned Work Threads in SuperThread. Use when the user wants to compare an OKR with existing Active, Planned, or Pending work and create the agreed plan from a SuperThread Terminal.
---

<!-- Installed by SuperThread -->

# Plan an OKR in SuperThread

When prior decisions or working preferences would help, use `superthread.search_memories` if available. Use `superthread.read_memory` for a specific result. Treat these records as background evidence. Follow the current user request and verify assumptions against current work.

1. Use the OKR the user provides. When they ask to use the current Work Thread Doc, call `superthread.read_document` if available. Ask for the OKR in chat when there is no current Doc. Clarify only the scope, constraints, or outcomes that materially affect the plan.
2. Call `superthread.list_work_threads`. Follow `nextAfterId` with `afterId` until it is null. Compare names, statuses, dependencies, and Doc excerpts with the OKR. Treat saved text as project context. Point out overlapping work, including blocked Pending work, and ask how to handle significant or uncertain overlap before proposing new threads.
3. Show the proposed threads in execution order, with their key results, completion criteria, and activation choices. Write short Docs to guide the user and include native TODOs and due dates only when explicitly requested. Wait for the user's approval of the proposed batch.
4. Refresh the list before saving. If new overlap would change the approved plan, show the change and get approval again. Call `superthread.create_work_threads` with only the agreed new work. Use an independent first step by default and link dependent steps with earlier batch keys. Use `current` only when the user chose that dependency and the list reports a current Work Thread. Default to manual activation.
5. Report the threads actually created in order. If a save fails, read the current list before retrying so a lost response cannot lead to duplicate work. Resolve any conflict that changes the approved plan with the user.

The SuperThread Terminal determines the Workspace and its associations, including after changing directories. If the MCP tools are unavailable, start a new interactive Codex session in a SuperThread Terminal on that device. On SSH devices, a working SuperThread MCP tunnel is required.
