# SuperThread

**SuperThread is a macOS development workbench for organizing local and remote environments around a feature or issue.**

Keep the terminals, browser tabs, notes, and todos for related projects in one Work Thread. When you switch back after an interruption, you can pick up where you left off without hunting for windows, checking branches, or piecing together your progress.

## Need to fix a bug in the middle of a feature?

Suppose you are redesigning sign-in. Your frontend runs on your Mac and your backend runs on an SSH server. Both projects can share a Sign-in Redesign thread while keeping separate workspaces.

- **To fix the bug**, create a thread and use a Git worktree to check out the fix branch in a separate directory. Your redesign changes stay in place and your dev servers can keep running.
- **Back in Sign-in Redesign**, use the notes and todos next to your terminal to resume integration work. With Codex session recording enabled, you can continue your last conversation in the original workspace.
- **When the work is finished**, you can still search notes and review the thread's todos and Git commit summaries after cleaning up its workspaces.

## Quick start

Download the DMG for your Mac from [GitHub Releases](https://github.com/intentworks/super-thread/releases). Choose `arm64` for Apple Silicon or `x64` for Intel. Open the DMG and drag Super Thread to Applications. This build is ad-hoc signed, so macOS may say it cannot verify the developer. Confirm that you downloaded the installer from the project's GitHub Releases, then follow the macOS prompts. [Apple's guide to opening apps safely](https://support.apple.com/en-us/102445)

### Run from source

Install Node.js and npm on your Mac, download the source, and run the following commands from the repository root.

```bash
npm install
npm run dev
```

On first launch, choose **Use This Mac**, add a regular folder or Git repository, and follow the guide to create a work thread and workspace. Then click **Open Terminal**. You can also connect to a remote machine over SSH. Remote terminals require Python 3.

Terminals keep running when you close the window. Quitting the app ends terminal sessions. Reconnecting after an SSH disconnect starts a new shell.

### Check for updates

Super Thread checks for stable releases periodically. You can also choose **Check for Updates…** from the application menu. When running from source, the prompt provides a command you can copy. In the installed app, **Download Update** downloads and verifies the DMG before opening it. Follow the prompts to quit the app, replace the old version in Applications, and reopen it. Finish or save any terminal work before quitting.

## Contribute

New features are easiest to maintain as plugins while the core application is changing quickly. Start with the Plugin Development Guide and check which capabilities the SDK already supports. Core fixes and changes are welcome. For a larger core change, discuss the scope with maintainers before investing in implementation.

To contribute a plugin, fork this repository and open a pull request against its default branch. Put the importable package in `plugins/community/<plugin-id>/` with its manifest, runtime files, and a README. Describe how to install and test it and why each requested permission is needed. Community plugins ship with the source for manual import in **Settings → Plugins → Import Plugin**.

See the repository's [Agent Guide](AGENTS.md) for guidance when working with a coding agent.

[Product Guide](docs/product.md) · [Plugin Development](docs/plugin-development.md)
