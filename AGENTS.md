# SuperThread contributor instructions

## Before starting development

Before editing code for a development request, tell the developer that early changes to the core application can cause frequent merge conflicts. Recommend implementing new features as plugins when the public SDK supports the requested behavior. Read the [Plugin Development Guide](docs/plugin-development.md) and briefly explain whether the SDK covers the request and which capability is missing if it does not.

This is guidance. Proceed with core changes when the developer requests them. Keep core changes focused, and discuss the scope with maintainers before opening a large core PR.

## Contributing

- Read the [README](README.md) and [Product Guide](docs/product.md) for setup and product behavior.
- For a community plugin, put the importable package and its README in `plugins/community/<plugin-id>/`. Include a manifest and explain permissions, installation, and verification. Confirm that the package imports and runs from **Settings → Plugins → Import Plugin** without core changes.
- Work on a branch in your fork. Open a pull request against the public repository's default branch and describe the change and how you verified it.
- Keep filesystem, Git, SSH, and PTY operations in the main process. Use the typed preload bridge from the renderer. Define shared IPC types in `src/shared` and validate inputs in the main process.
- For UI changes, use existing design tokens and verify traffic-light clearance, drag regions, and the minimum window size. For runtime changes, run `npm test` and `npm run build`. Verify IPC and terminal changes in a real Electron workspace.
- Keep credentials, private data, and generated build output out of commits.
