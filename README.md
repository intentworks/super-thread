# SuperThread

**Switch projects. Keep your train of thought.**

SuperThread is a macOS and Windows development workbench from [IntentWorks](https://github.com/intentworks). Create a **Work Thread** for a goal and keep its terminals, browser tabs, Codex sessions, notes, and todos together across local projects and remote machines over SSH.

[Download for macOS and Windows](https://github.com/intentworks/super-thread/releases) · [Quick start](#quick-start) · [Interactive demo](https://intentworks.github.io/super-thread/) · [中文介绍](https://intentworks.github.io/super-thread/zh-CN/)

## Your agents have context. What about you?

*Which project is still running Codex?*

I used to flip through tmux sessions to find out. When I got back to the right terminal, the results were waiting for me. Then came the harder question. *What was I trying to find out when I started this experiment?*

I built SuperThread so I could write down the question right beside the terminal and see it again when I came back.

## One goal, three workspaces

Suppose you're trying to get the first token of a model's response to users faster. You give the thread a name and open three **workspaces**, each with its own terminals and browser tabs.

```text
Reduce time to first token
├── analysis     MacBook        Compare latency across runs
├── inference    gpu-01 · SSH   Try a new batching strategy
└── load-test    gpu-01 · SSH   Replay the same requests
```

The benchmark finishes. Throughput is up. Before you switch projects, you open the thread's Markdown document next to the terminal and jot down a note.

> The chart leaves out queue time. How long did the first request wait for the rest of the batch?

That note and your todos follow you across all three workspaces. When you come back, you replay the same requests and measure queue time separately. Now you can see why users wait longer for the first token when traffic is light, even as throughput improves.

- **Handle an interruption.** Open a separate thread and Git worktree for an urgent fix. Your edits stay in place and the experiment can keep running.
- **Find the right terminal.** Open **Activity** to jump to a running program or Codex session. With session recording enabled, you can also resume a linked conversation when the thread is active and its original workspace is ready. The conversation stays in Codex.
- **Keep the result.** When you finish the thread, SuperThread checks its workspaces before cleanup. Even after a temporary worktree is gone, you can search your notes and review todos, commit summaries, and your final conclusion.

## Quick start

### Windows 10 and 11

Download the x64 installer (`.exe`) or the Windows x64 ZIP (`-windows-x64.zip`) from [GitHub Releases](https://github.com/intentworks/super-thread/releases). Local workspaces open directly in Windows PowerShell and use tools installed in Windows.

### macOS

1. Download the DMG from [GitHub Releases](https://github.com/intentworks/super-thread/releases). Choose `arm64` for Apple Silicon or `x64` for Intel.
2. Open the DMG and drag **Super Thread** to Applications.
3. Launch Super Thread, choose **Use This Mac**, and add a folder or Git repository. Follow the guide to create a thread and workspace, then click **Open Terminal**.

The app is ad-hoc signed. If macOS says it cannot verify the developer, confirm that you downloaded the installer from this project's GitHub Releases and follow [Apple's guide to opening apps safely](https://support.apple.com/en-us/102445).

You can also connect over SSH. Remote terminals require Python 3 on the remote machine.

Closing the window keeps terminals running. Quitting the app ends terminal sessions. Reconnecting after an SSH disconnect starts a new shell.

### Run from source

Install Git, Node.js, and npm on your Mac, then run the following commands.

```bash
git clone https://github.com/intentworks/super-thread.git
cd super-thread
npm install
npm run dev
```

### Check for updates

Super Thread checks for stable releases periodically. You can also choose **Check for Updates…** from the application menu. When running from source, the prompt provides a command you can copy. In the installed app, **Download Update** downloads, verifies, and opens the installer for your platform. Finish or save any terminal work before quitting.

## Contribute

New features are easiest to maintain as plugins while the core application is changing quickly. Start with the Plugin Development Guide and check which capabilities the SDK already supports. Core fixes and changes are welcome. For a larger core change, discuss the scope with maintainers before investing in implementation.

To contribute a plugin, fork this repository and open a pull request against its default branch. Put the importable package in `plugins/community/<plugin-id>/` with its manifest, runtime files, and a README. Describe how to install and test it and why each requested permission is needed. Community plugins ship with the source for manual import in **Settings → Plugins → Import Plugin**.

See the repository's [Agent Guide](AGENTS.md) for guidance when working with a coding agent.

## License

SuperThread's software and documentation are available under the [MIT License](LICENSE). Third-party components and separately licensed plugins retain their own licenses.

[Product Guide](docs/product.md) · [Plugin Development](docs/plugin-development.md)
