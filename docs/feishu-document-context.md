# Feishu document context for Codex

Open **+ → Feishu Document** from a workspace terminal. The panel lists knowledge spaces visible to the logged-in Feishu user. Browse nodes and select up to 10 documents, including documents in different folders in the same knowledge space. The selection remains while you browse; remove any document from the selected list before sending. SuperThread reads each selected document as Markdown with the local official `lark-cli`, bundles them in one temporary JSON file, then sends the task and server-side JSON path to the selected Codex session once.

## Access and format

Install and log in to the official Feishu CLI on the Mac running SuperThread. Document access follows the signed-in user's enterprise permissions and the application's approved scopes. If a knowledge space or document is missing, ask the enterprise administrator to verify the user and app's knowledge-base access.

The panel reads the full document body as Markdown and records its title, Feishu URL, document ID, revision ID when provided, and fetch time. It does not change the source document. Current team documents are text-only, so Markdown is sufficient for this workflow.

## Temporary server file

The JSON bundle is created on the same server/device as the workspace's Codex terminal, under:

```text
~/.cache/superthread/experiment-context/lark-doc-<random-id>.json
```

The directory is restricted to the account that runs Codex, and each JSON file is owner-readable/writable only. A detached cleanup process removes it five days after creation. Sending another experiment or Feishu document also removes expired context files. The cleanup process only scans the SuperThread context directory and only removes its known JSON filename patterns.

The temporary document file is supplied as read-only evidence. Codex receives the user task and the quoted JSON path directly in its terminal input. SuperThread does not send the fetched body to the terminal prompt.
