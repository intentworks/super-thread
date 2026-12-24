# SuperThread Plugin Development Guide

## Official Files plugin

Files ships enabled. Open **⋯ → Files…** in a workspace to browse and download files or preview Markdown, HTML, and PDF. You can disable or remove the plugin in **Settings → Plugins** and bring it back with **Restore Files**. Files uses the app’s native preview view. The import workflow and SDK below apply to v1 and v2 plugins. [Files plugin source](../plugins/official/file-preview)

## What v1 plugins can do

Users choose an action from the workspace menu. The plugin runs locally and synchronously and can process a workspace summary, a Markdown file selected by the user, or pasted text. It returns plain text or a list that SuperThread lets users filter, preview, select from, and copy.

Existing plugins continue to use `apiVersion` 1 with their original manifest and `run(actionId, context)` entry point. Plugins for remote workspaces also run on the Mac. The host manages file selection and read-only access and passes a copy of the file content to the plugin. The sandbox exposes only the declared inputs. Paths, credentials, terminal I/O, system APIs, file writes, networking, command execution, task submission, and background execution are outside the v1 API.

## Agent contributions

A plugin can contribute Agent terminal definitions through `contributes.agents`. The host owns the definition, checks the executable on the Workspace's Device, and starts the Agent through the normal PTY session service. Plugin code does not receive process or terminal APIs.

Each Agent declares an ID, display name, executable, argument list, and a version check command. An optional installer command can be exposed in Settings. Installation runs on the selected Device and must be explicitly started by the user. Agent sessions keep their Agent ID when persisted so they can be restored or reported as unavailable if the plugin is disabled.

SuperThread includes Codex and Feynman presets. Their credentials and interactive login remain in the Agent terminal. Custom Agent definitions use the same Workspace `+` menu and do not require changes to SuperThread.

Users can override launch and installation commands or disable an Agent per Device in Settings → Agents. Launch accepts an executable and literal arguments with quoting. Changing the executable replaces the declared check with a version check using `--version`. Clearing the installation command selects manual installation. Saving never runs the installer. The Enabled switch appears after verification and takes effect immediately on the selected Device. Users can also choose Add Agent to configure a CLI directly on a Device without writing a plugin. Installers run without interactive input. Write progress to stdout or stderr so users can follow it in Settings. Installation times out after ten minutes and each verification command after thirty seconds.

On the local Windows device, Agent checks and installers run in Windows PowerShell. Use PowerShell-compatible commands for Windows Agents.

## Try the example

Choose the repository's `plugins/examples/workspace-summary` folder under **Settings → Plugins → Import Plugin**. Review the source, ID, version, and permissions, then click **Install**. In a ready workspace with no deletion in progress, open **⋯ → Plugins → Workspace Summary** in the upper-right corner.

## Create a plugin that displays the current branch

Create a folder with the following two regular UTF-8 files at its root. The folder and files must be free of symlinks. The app imports only these two files.

`manifest.json` (up to 64 KiB)

```json
{
  "id": "example.branch",
  "name": "Branch Tool",
  "version": "1.0.0",
  "apiVersion": 1,
  "main": "index.js",
  "permissions": ["workspace.read"],
  "contributes": {
    "workspaceActions": [
      { "id": "branch", "title": "Show Current Branch" }
    ]
  }
}
```

`index.js` (up to 1 MiB)

```js
export function run(actionId, { workspace }) {
  return {
    type: "text",
    title: "Current Branch",
    content: workspace.branch || "No branch"
  }
}
```

Import the folder and run **Show Current Branch**. A regular folder without a branch displays **No branch**.

- Plugin and action IDs are up to 100 characters. Use lowercase ASCII letters and digits, with periods or hyphens between segments. Use an organization prefix for plugin IDs. `superthread.file-preview` is reserved for the built-in plugin.
- Use a three-part numeric `version`. An optional `description` can be up to 500 characters. Set `apiVersion` and `main` as shown above. See the next section for `permissions`. The manifest accepts only defined fields.
- `workspaceActions` can declare 1 to 32 actions. Each action ID is unique within the plugin. The first argument to `run` is the selected action ID.
- `name`, action `title`, and result `title` are single-line strings of 1 to 100 characters. For a `"text"` result, return `title` and `content`. The content limit is 64 KiB and it is displayed as plain text.

## Declare permissions for an action

`permissions` lists what the plugin may request. An action selects permissions with an optional `uses` field. Every entry in `uses` must appear in `permissions`.

| Permission | Data the action receives |
| --- | --- |
| `workspace.read` | Workspace, project, device, thread, and terminal and todo counts |
| `input.markdown` | UTF-8 contents of one `.md` or `.markdown` file in the selected workspace |
| `input.paste` | Text pasted or entered in the host's input box |

Omitting `uses` defaults to `workspace.read`. An action can declare both workspace access and text access. If it declares both text permissions, users choose one source per run. Text is capped at 1 MiB in UTF-8 bytes. An empty Markdown file arrives as an empty string. The host rejects reads when a symlink points outside the workspace or the target type is wrong.

## Inputs to `run(actionId, context, input)`

When the action uses a text permission, the third argument is `{ text: string }`. Without `workspace.read`, `context` is `undefined`. Actions that only read workspace information still receive two arguments. TypeScript developers can use `ActionRun` from the SDK or continue using `Run`.

`context` contains a copy of the data for this call. See the [TypeScript SDK](../plugins/sdk/index.d.ts) for the full types.

- `workspace` provides `name`, `kind`, `branch`, `baseBranch`, and `status`. `kind` is `main` or `worktree`, and `status` is `ready`.
- `project` provides `name` and `code`. `device` provides `name`, `type`, and `status`. Its `type` is `local` or `remote`.
- `thread` provides `name` and `status`. It is `null` for standalone workspaces.
- `stats.totalTerminals` and `stats.runningTerminals` count terminals in the current workspace.
- `stats.openTodos` and `stats.completedTodos` count todos in the associated thread. Both are zero for standalone workspaces. Standalone todos are excluded.

## Return a list of choices

A paste action can turn multiline text into a searchable list that supports multiple selections. Set both the manifest's `permissions` and the action's `uses` to `["input.paste"]`.

```js
export function run(actionId, context, { text }) {
  return {
    type: "list",
    title: "Text Snippets",
    format: "lines",
    maxSelection: 10,
    items: text.split(/\r?\n/).filter(Boolean).map((content, index) => ({
      id: String(index),
      label: content.replace(/[\x00-\x1F\x7F]/g, " ").trim().slice(0, 100) || "Text snippet",
      content
    }))
  }
}
```

Each item supplies a unique `id`, single-line `label`, and `content`, with an optional `description`. Search matches the label and description. After selection, the host joins the selected items' content with newlines in original list order. For `"json-array"` format, each item's content must be valid JSON. The host combines the selected items into a JSON array.

A run can return up to 500 items. Each item's content is capped at 64 KiB, its description at 1 KiB, and the serialized list at 2 MiB. Users can select up to 100 items, or fewer if the plugin sets a lower `maxSelection`. The combined result is capped at 1 MiB. All byte limits are measured in UTF-8. If a limit is exceeded, the user sees an error and can reduce the input or selection.

## Run and debug

Each call starts a fresh QuickJS environment with a 3-second time limit and a 32 MiB script heap limit. Use JavaScript built-ins. Node.js, the DOM, timers, and persistent storage are unavailable. Bundle dependencies into one ES2022 module and export a synchronous `run` function. Keep the module self-contained and return the result directly.

For TypeScript, install dependencies at the repository root and run

    npx tsc -p plugins/templates/typescript

Then import the `plugins/templates/typescript` folder. The SDK provides types through `import type`. If developing outside the repository, keep the template and SDK in the same relative positions.

After changing the source, click **Update** in **Settings → Plugins** and select the folder with the same ID again. You can update with the same version while debugging. Updates preserve the enabled state. The app imports a snapshot of the source. **Remove** deletes the installed copy.

If an import fails, check filenames, sizes, manifest fields, and the `run` export. Import only inspects the script. If execution fails, check the result shape, the UTF-8 size of the content, loops, and memory use.

## v2 interactive plugins

Import [Workspace Text Tool](../plugins/examples/workspace-tool) in **Settings → Plugins → Import Plugin** and open it from **＋** in a ready workspace. It can read workspace files, edit and save text, paste text into a terminal, and process text through a configured JSON API. Set its API URL and extra network origins in **Configure**.

### Package and entry point

A v2 folder contains a UTF-8 `manifest.json` and static page assets. Use HTML, CSS, and JavaScript directly, or import a static build from a web framework. Keep the entry point and dependencies in the same directory tree. Load scripts from separate script files in the package. The package is capped at 512 entries and 24 MiB, and each asset is capped at 8 MiB. Use regular files and directories.

Set `apiVersion` to `2` and `main` to the entry HTML path relative to the package. Set `display` to `"modal"` for the workspace **⋯** menu or `"tab"` for **＋**. The app restores previous tab positions at restart and loads a fresh page on first activation. The page and file permissions survive tab or workspace switches and expire on close, update, or disable. Existing v1 manifests and `run` entry points remain supported.

### SDK and permissions

`window.superthread` exposes the following interfaces. TypeScript types are available in [PluginPageAPI](../plugins/sdk/index.d.ts).

| Manifest permission | Methods |
| --- | --- |
| `workspace.read` | `workspace.getContext()` returns the same summary as v1 |
| `files.read` | `files.pickFile()`, `pickFiles()`, `pickDirectory()`, `list()`, `readText()`, `readBytes()` |
| `files.write` | Pass `"write"` when picking or use `pickSaveFile()`, then call `createFile()`, `writeText()`, or `writeBytes()` |
| `network` | `http.request()` and `http.cancel(requestId)` |
| `terminal.input` | `terminal.paste(text)` returns a boolean after user confirmation |
| `storage` | `storage.get()`, `set()`, `keys()`, `delete()`, `clear()` |

The picker returns a handle for the current page or `null` if cancelled. Directory handles accept an optional relative path within the workspace, and `list()` returns handles for children. Write access covers the selected target and directory descendants. Before overwriting a file, the host compares file versions and requests confirmation. If the connection drops or the outcome is unknown, reread the target to check its content. Text uses UTF-8 and binary data uses `Uint8Array`. Each read or write is capped at 8 MiB.

HTTP requests originate on the Mac. Plugins can declare HTTPS origins in `network.origins`. Users can add HTTP(S) origins such as `http://localhost:8080`. Origins match by scheme, host, and port. Following a redirect requires a separate authorized request. Requests support JSON, text, binary data, timeouts, and cancellation. Request and response bodies are each capped at 8 MiB. Set `requestId` to a UUID to cancel an in-flight request. Responses expose `status`, `headers`, `json()`, `text()`, and `bytes()`.

Terminal paste targets the workspace's most recently active running terminal. The host shows the destination and text for user confirmation. Terminals with bracketed paste support can receive multiline text. The user presses Enter in the terminal.

### Configuration and storage

The `env` array can declare `key`, `label`, `description`, `required`, `secret`, and a `default` for nonsecret fields. Users can also define their own variables. Read the current plugin's read-only string values through `superthread.env.KEY`. The host stores secrets encrypted. A plugin page can read its own secrets in plaintext and make requests to approved origins.

Key-value storage is isolated by plugin ID and persists across workspaces and app restarts. It supports JSON and is capped at 5 MiB per plugin and 1 MiB per value. Updates and disabling preserve data. Uninstalling removes secrets and extra network grants and can also remove regular settings and data. On reinstall with the same ID, confirm in Settings whether to restore or discard retained data.
