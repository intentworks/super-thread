# Remote Markdown and Feishu Wiki sync

SuperThread can edit `.md` and `.markdown` files in a ready local or SSH workspace. Select the pencil icon next to a Markdown file in the workspace File Preview picker. The editor shows source and a safe rendered preview; **Save to server** writes back to the workspace.

Before saving, SuperThread checks that the file still matches the version opened in the editor. If Codex or another process changed it, the draft stays open and the save is rejected so the newer server version is not silently overwritten. Reload the latest file and reapply the draft manually.

## Feishu setup

Install and configure the official Lark/Feishu CLI on this Mac:

```bash
npx @larksuite/cli@latest install
lark-cli config init
lark-cli auth login --recommend
lark-cli auth status
```

The logged-in user's enterprise permissions govern access. The enterprise app may need admin approval for the Wiki/Docs scopes, and the user must be able to edit the target knowledge space/document. SuperThread runs the CLI as the `user` identity. CLI credentials remain in the CLI's own local credential storage; SuperThread does not copy them to the remote server or workspace snapshot.

## Publish

In the editor:

- **Create in Wiki** loads the knowledge spaces available to the logged-in user. Select a space, then use the folder dropdown to browse into the desired parent location; the displayed breadcrumb is where the document will be created. The root is a valid destination.
- **Replace document content** accepts an existing Feishu document URL/token and replaces its Markdown body.

Sync first saves the server file, then asks the local CLI to publish. On creation success, the new document URL becomes the selected update target to avoid accidental duplicate creation on the next sync. Creating at a Wiki space root uses the Wiki node API to create the document, then writes its Markdown body. Replacing the whole body can remove rich blocks, comments, or content that Markdown cannot represent; review the warning and use a test document first.

If the CLI cannot be found when SuperThread was opened from Finder, install it in a standard executable location (`/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`, `~/.npm-global/bin`, or an nvm Node `bin` directory), or launch SuperThread from a shell whose `PATH` includes it.
