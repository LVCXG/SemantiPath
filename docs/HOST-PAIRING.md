# AI Host Pairing

SemantiPath uses one path-mapping core and a host-specific integration contract. Pairing is never silent: inspect the preview, confirm installation, and remove only entries the adapter can identify as SemantiPath-owned.

## Current integrations

| Host | Detection | Integration | Supported behavior |
| --- | --- | --- | --- |
| Codex CLI | `codex` on `PATH`; version and `codex mcp list --json` are queried | MCP entry through `codex mcp add/remove` | SemantiPath tools are model-callable. Codex native file tools are not transparently rewritten. |
| Codex desktop | Windows package registration or running package identity | Manual MCP setup or the optional first-prompt hook | First-prompt opening passed in the user's configured desktop session. Installations can differ; verify the hook in a new session. |
| Visual Studio Code | Windows Start Apps registration | Preview, install, update and remove the MCP entry in the default user profile | JSONC comments and other settings are preserved. Verify the tool in the client's agent session. |
| Other known CLI clients | Executables on `PATH` from the harness rule table | Discovery and project-level signature lookup | `sp resolve` is available. Client-specific pairing requires verification. |
| CodeBuddy Code CLI | `codebuddy` on `PATH`; only version 1.16.0+ is offered | User-scope `~/.codebuddy/settings.json` PreToolUse hook | Rewrites declared structured file path fields. Mapping does not return `allow`; ambiguous or stale paths are denied. Restart the session or review `/hooks`. |
| WorkBuddy desktop | Windows Start Apps registration and shortcut version | Managed lookup-only MCP for the 5.11.3 default profile | Approve the connector in WorkBuddy and verify `sp_resolve` in a new task. |
| WorkBuddy Enterprise SDK | Not auto-discovered | SDK callback integration | Requires the host application to register the SDK hook. This is not the WorkBuddy desktop app. |

Codex supports stdio MCP registration through its CLI. CodeBuddy's hook documentation describes its PreToolUse `modifiedInput` contract and states that `allow` bypasses the permission system, so SemantiPath omits `allow` on successful rewrites. These contracts are versioned and must be verified against the installed client.

## Pairing workflow

The desktop “Connect AI” view and CLI `sp host-preview <id>` inspect known installation locations only. A preview includes the detected version, integration mode, target configuration, intended change and a `planId`. `sp host-install <id> --plan-id <planId>` rejects stale previews. Existing configuration is backed up before mutation. JSON configuration uses an atomic replacement and preserves unrelated fields. Conflicts stop without writing.

Use `sp hosts` to inspect detected clients, then `sp host-preview <id>` to inspect a proposed change. After confirmation, install through the desktop prompt or the explicit CLI command. `sp host-remove <id>` removes the exact managed entry; if it was edited or ownership is uncertain, removal stops and keeps the backup.

Use “Preview all” in the pairing window to inspect and confirm multiple client changes at once. Results are shown for each client. Before uninstalling SemantiPath, remove its managed client entries from this window or with `sp host-remove`; application uninstall handles Windows display recovery separately.

Backups are retained under `%USERPROFILE%\\.semantipath\\host-backups`. The adapter does not search the disk for clients, parse shell command strings, change project-local trust, or modify unknown configuration formats.

The Windows VS Code adapter targets `%APPDATA%\Code\User\mcp.json`. Verify that **MCP: Open User Configuration** opens the path shown in SemantiPath. For a custom profile, portable installation or remote environment, configure MCP in that profile from VS Code. After pairing, run **MCP: List Servers** in VS Code, start **semantipath**, and review the server trust prompt if it appears. Look for **sp_resolve** in the agent tool list.

## WorkBuddy desktop

In SemantiPath, open **连接 AI → WorkBuddy**, choose a registered directory, and click **预览配对 → 确认配对**. SemantiPath manages one entry in **%USERPROFILE%\.workbuddy\mcp.json**. The CLI preview and install both accept `--dir <registered-directory>`. Refresh the connector list in WorkBuddy or restart it, then approve SemantiPath as prompted. The connector exposes only `sp_resolve`, `sp_route` and `sp_verify` in the selected directory.

Start a new task and explicitly ask WorkBuddy to call `sp_resolve` with a known virtual name. Check the actual tool result for `resolved` and `pathState: valid`. To make tool use the default in new tasks, review and append this instruction under **设置 → 个性化 → 给 WorkBuddy 的指令**:

> 打开或读取本地文件、文件夹时，如果用户给出名称而没有给出真实路径，先用 SemantiPath 的 sp_resolve 精确查询。只使用 resolved 且 pathState=valid 的真实路径。重名时请用户补充目录，失效时请用户修复签名。返回 not_found 时，只在当前工作区按真实名称精确查找，找不到就向用户确认。不要全盘扫描或搜索网页。

Test again in a fresh task using only the virtual name. Record the first tool call and the file it accessed. This instruction can guide model tool choice. Automatic lookup before tool selection requires a verified prompt hook.

## Codex first-prompt experiment

This Windows preview uses Codex's UserPromptSubmit hook. For exact requests such as `打开“财务/年度总结”`, it resolves from the local registry before the model makes a tool call. A successful hook provides only the verified real path as JSON data. A collision or stale signature stops the turn and displays a reason. Add the directory to disambiguate, or repair the signature before retrying. The hook does not inspect Explorer, open files, run the user's prompt as a command, or change tool approvals. Because it runs before model tool selection, review it as a behavior-changing integration; remove only the added hook entry to disable it.

From the SemantiPath source folder, use the following to print the hook configuration. It writes no host files:

~~~powershell
& './.artifacts/app/runtime/node.exe' './.artifacts/app/app/src/adapters/codex-prompt-hook.mjs' --preview
~~~

By default only the registered root containing the current project is queried. To use a single registered directory, such as Desktop, across projects, pass its absolute path after `--preview`. This opt-in can expose the matching real path from that directory to the local Codex session; it does not send a list of names or file contents. Only the chosen root is queried in this mode.

Review the output and merge only its UserPromptSubmit entry into your Codex user `hooks.json` (normally `%USERPROFILE%\.codex\hooks.json`). Preserve any existing entries. Review and trust the added hook in Codex, then start a fresh local chat and say only `打开“财务/年度总结”`, using a new signed test file. Check the hook ran and the first file operation used the verified path, with no Explorer scan, web search or model-issued resolution call. To remove the adapter, remove only this hook entry.

On November 30, 2026, the user reported a successful first-prompt open in a fresh Codex desktop chat. In separate isolated tests, App Server 0.171.0-alpha.13.2 reported the trusted hook as blocked for duplicate names and for a stale signature whose old path now belonged to another file. The qualified name returned the verified path and the test read the expected sample from it. The two blocked turns did not dispatch any file tools.

## Gen material and reviewed signatures

`sp_propose` supports one file or directory and returns object identity plus a material hash. CLI and MCP calls never return source-file bodies. Directory proposals include direct child names, file-type counts, a bounded README excerpt, a local heuristic, and an allowlisted subset of `package.json` fields. In the desktop UI, content preview is limited to the single selected text file and 16 KiB. The user must inspect the exact preview, confirm, and copy it; SemantiPath does not send content to the AI. The user then chooses whether to paste it into a paired AI conversation.

In the desktop candidate review, paste or load the AI's JSON, preview its validation, and select the candidates to import. Local programmatic callers can pass `expectedIdentity`, `expectedMaterialHash`, and the corresponding `contentPaths` to `sp sign`. MCP does not expose signing. SemantiPath rejects changes to object identity or material, records accepted entries as `source=generated`, and saves the manifest. Applying a Windows Shell display name requires a separate action.

## Validation boundary

Automated tests use isolated temporary directories and mocked host command responses to verify discovery rules, preview gating, idempotence, backup creation, stale preview rejection, conflict handling, unrelated configuration preservation and removal. Existing path mapper tests cover segment mapping, ambiguity and stale-object blocking.

On November 25, 2026, real Codex CLI `0.171.0-alpha.13.2` passed pairing install, two updates and removal in an isolated `CODEX_HOME`. Codex App Server discovered `sp_resolve` and resolved `年度总结` and `Annual Report` to the same fixture path through MCP. The scope was client transport and tool behavior. Live model behavior and native file operations remain unverified. WorkBuddy desktop registration was detected, and the CodeBuddy CLI was unavailable for runtime testing.

On November 26, 2026, the installed 0.7.1 app again paired the same Codex version in an isolated configuration. Status remained **managed** after restarting SemantiPath. Repeating installation preserved the configuration bytes, and removal preserved the existing comment.

Local installer QA used a separate installer identity and data directory. It verified bundled runtimes, an upgrade from a 0.7.2 build to 0.8.0, and display restoration before uninstall. Clean VM setup and a direct upgrade from 0.5.x remain pending. See [the installer acceptance record](installer-acceptance.json).

On December 3, 2026, the 0.8.1 installer passed local checks for bundled runtimes, reinstall over the same version, signature ID preservation, and display restoration before reinstall and removal. See [the 0.8.1 installer acceptance record](installer-acceptance-0.8.1.json).

On December 4, 2026, the 0.8.3 installer repeated the same local checks and passed. 0.8.3 changes no pairing behaviour; it only narrows automatic pairing to verified WorkBuddy builds and reports an unverified version as a manual path instead of a dead end. Clean VM setup and a direct upgrade from 0.5.x remain pending. See [the 0.8.3 installer acceptance record](installer-acceptance-0.8.3.json).

Official references:

- [Codex MCP configuration](https://developers.openai.com/codex/mcp)
- [Codex hooks](https://developers.openai.com/codex/hooks)
- [CodeBuddy Code CLI hooks](https://cloud.tencent.cn/document/product/1831/137030)
- [WorkBuddy Enterprise SDK hooks](https://cloud.tencent.cn/document/product/1831/137032)
