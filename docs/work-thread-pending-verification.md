# Work Thread Pending / Finished verification

Verified on macOS on 2026-12-11. Electron used synthetic data and ordinary project directories under `/tmp/super-thread-pending-electron`; the normal application snapshot was not opened.

## Automated checks

- `npm test`: 443 tests, including repeated Active intervals, Pending/Finished clock freezing, reminder thresholds, duplicate requests, note validation, failed writes, and concurrent workspace/terminal initialization.
- Finish from Pending covers successful cleanup and partial cleanup failure: the thread remains Pending with the same settled time, and retry touches only remaining workspaces.
- Schema 19 migration converts Archived to Finished, removes only those threads' Workspace/Session/Browser/File Preview records, retains active and standalone workspaces and active tabs, and preserves project/checkouts, Doc, TODO, Codex history and existing deletion evidence.
- Migration tests retain actual files in a retired directory, forbid Git/runtime creation, verify the original backup, repeat migration without changes, and retry a failed snapshot write without publishing partial state.
- `npm run build` and `git diff --check` pass. `CSC_IDENTITY_AUTO_DISCOVERY=false npm run pack` produces the unpacked macOS app and rebuilds `node-pty` for Electron. The default signed packaging attempt failed in local certificate signing; verification uses the unsigned app.

## Electron checks

- Started the real Electron main/preload/renderer against a schema 19 fixture. Its Archived thread appeared in Finished, the old Workspace record disappeared, and its `keep.txt` remained on disk.
- Opened Pending from the Doc toolbar. The labelled textarea received focus, Escape cancelled without changing status, and submitting a Chinese note persisted it and moved the pinned thread into Pending.
- Confirmed the original terminal PID survived Pending, with attach, input/output, resize and selection of the existing workspace. Continue resumed the clock without replacing the terminal.
- Reloaded the renderer while Pending and verified the same PID and post-reload terminal output. Destroyed and reopened the native window while the app runtime stayed alive; the PTY and frozen elapsed time survived.
- Closed a real terminal, finished a Pending thread, and reopened it. Completed outcome/note remained and cleaned Workspace records were not recreated.
- Restarted the complete app process while Pending and verified the exact frozen millisecond value. Editing the pending note left that value unchanged.
- Checked 1320×840 and 880×560, plus a real sidebar resize to 184px. The page had no horizontal overflow; sidebar title retained 76px left clearance, document title reported `drag`, and state controls reported `no-drag`.
- Emulated system light and dark preferences; the workbench remained dark. Native theme source remained explicitly dark.
- Checked the four list status filters, Pending note/waiting duration/Continue, the document drawer and workspace view. A single Pending banner remains available with Doc open, Doc collapsed and Focus mode.

Representative captures were inspected during verification: the pending dialog, Doc, live terminal, narrow sidebar, Pending list and Focus view. Remote SSH transport and Git deletion algorithms are unchanged; existing automated coverage remains in the full suite.
