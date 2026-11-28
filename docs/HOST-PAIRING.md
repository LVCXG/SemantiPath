# AI Host Pairing

SemantiPath uses one path-mapping core and a host-specific integration contract. Pairing is never silent: inspect the preview, confirm installation, and remove only entries the adapter can identify as SemantiPath-owned.

## Current integrations

| Host | Detection | Integration | Supported behavior |
| --- | --- | --- | --- |
| Codex CLI | `codex` on `PATH`; version and `codex mcp list --json` are queried | MCP entry through `codex mcp add/remove` | SemantiPath tools are model-callable. Codex native file tools are not transparently rewritten. |
| CodeBuddy Code CLI | `codebuddy` on `PATH`; only version 1.16.0+ is offered | User-scope `~/.codebuddy/settings.json` PreToolUse hook | Rewrites declared structured file path fields. Mapping does not return `allow`; ambiguous or stale paths are denied. Restart the session or review `/hooks`. |
| WorkBuddy desktop | Windows Start Apps registration | Detection only; manual setup is informational | No desktop-app config path is changed because a public writable contract has not been verified. |
| WorkBuddy Enterprise SDK | Not auto-discovered | SDK callback integration | Requires the host application to register the SDK hook. This is not the WorkBuddy desktop app. |

Codex supports stdio MCP registration through its CLI. CodeBuddy's hook documentation describes its PreToolUse `modifiedInput` contract and states that `allow` bypasses the permission system, so SemantiPath omits `allow` on successful rewrites. These contracts are versioned and must be verified against the installed client.

## Pairing workflow

The desktop “Connect AI” view and CLI `sp host-preview <id>` inspect known installation locations only. A preview includes the detected version, integration mode, target configuration, intended change and a `planId`. `sp host-install <id> --plan-id <planId>` rejects stale previews. Existing configuration is backed up before mutation. JSON configuration uses an atomic replacement and preserves unrelated fields. Conflicts stop without writing.

Use `sp hosts` to inspect detected clients, then `sp host-preview <id>` to inspect a proposed change. After confirmation, install through the desktop prompt or the explicit CLI command. `sp host-remove <id>` removes the exact managed entry; if it was edited or ownership is uncertain, removal stops and keeps the backup.

Use “Preview all” in the pairing window to inspect and confirm multiple client changes at once. Results are shown for each client. Before uninstalling SemantiPath, remove its managed client entries from this window or with `sp host-remove`; application uninstall handles Windows display recovery separately.

Backups are retained under `%USERPROFILE%\\.semantipath\\host-backups`. The adapter does not search the disk for clients, parse shell command strings, change project-local trust, or modify unknown configuration formats.

## Gen material and reviewed signatures

`sp_propose` supports one file or directory and returns object identity plus a material hash. CLI and MCP calls never return source-file bodies. Directory proposals include direct child names, file-type counts, a bounded README excerpt, a local heuristic, and an allowlisted subset of `package.json` fields. In the desktop UI, content preview is limited to the single selected text file and 16 KiB. The user must inspect the exact preview, confirm, and copy it; SemantiPath does not send content to the AI. The user then chooses whether to paste it into a paired AI conversation.

In the desktop candidate review, paste or load the AI's JSON, preview its validation, and select the candidates to import. Programmatic callers can pass `expectedIdentity`, `expectedMaterialHash`, and the corresponding `contentPaths` to `sp_sign`. SemantiPath rejects changes to object identity or material, records accepted entries as `source=generated`, and saves the manifest. Applying a Windows Shell display name requires a separate action.

## Validation boundary

Automated tests use isolated temporary directories and mocked host command responses to verify discovery rules, preview gating, idempotence, backup creation, stale preview rejection, conflict handling, unrelated configuration preservation and removal. Existing path mapper tests cover segment mapping, ambiguity and stale-object blocking.

On November 25, 2026, real Codex CLI `0.171.0-alpha.13.2` passed pairing install, two updates and removal in an isolated `CODEX_HOME`. Codex App Server discovered `sp_resolve` and resolved `年度总结` and `Annual Report` to the same fixture path through MCP. The scope was client transport and tool behavior. Live model behavior and native file operations remain unverified. WorkBuddy desktop registration was detected, and the CodeBuddy CLI was unavailable for runtime testing.

On November 26, 2026, the installed 0.7.1 app again paired the same Codex version in an isolated configuration. Status remained **managed** after restarting SemantiPath. Repeating installation preserved the configuration bytes, and removal preserved the existing comment.

Local installer QA used a separate installer identity and data directory. It verified bundled runtimes, a 0.7 overwrite upgrade, and display restoration before uninstall. See [the installer acceptance record](installer-acceptance.json). Clean-VM setup and 0.5-to-0.7 installer migration are pending.

Official references:

- [Codex MCP configuration](https://developers.openai.com/codex/mcp)
- [Codex hooks](https://developers.openai.com/codex/hooks)
- [CodeBuddy Code CLI hooks](https://cloud.tencent.cn/document/product/1831/137030)
- [WorkBuddy Enterprise SDK hooks](https://cloud.tencent.cn/document/product/1831/137032)
