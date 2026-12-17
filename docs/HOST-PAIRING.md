# AI Host Pairing

SemantiPath uses one path-mapping core and a host-specific integration contract. Pairing is explicit: the user starts it from the desktop button or an MCP/CLI call, every write is preceded by a validated preview, and removal only touches entries the adapter identifies as SemantiPath-owned.

## Current integrations

| Host | Detection | Integration | Supported behavior |
| --- | --- | --- | --- |
| Codex CLI | `codex` on `PATH`; version and `codex mcp list --json` are queried | MCP entry through `codex mcp add/remove` | SemantiPath tools are model-callable. Codex native file tools are not transparently rewritten. |
| Codex desktop | Windows package registration or running package identity | Copy a scoped MCP registration command, or set up the optional first-prompt hook separately | Verify the entry in **Settings → Plugins → MCPs** and call `sp_resolve` in a new local session. |
| Visual Studio Code | Windows Start Apps registration | Preview, install, update and remove the MCP entry in the default user profile | JSONC comments and other settings are preserved. Verify the tool in the client's agent session. |
| Cursor | `cursor` on `PATH` and an existing `~/.cursor` | Preview, install, update and remove the entry in `~/.cursor/mcp.json` (`mcpServers`) | Sibling servers and unrelated keys are preserved. |
| Windsurf | `windsurf` on `PATH` and an existing `~/.codeium/windsurf` | Preview, install, update and remove the entry in `mcp_config.json` (`mcpServers`) | Sibling servers and unrelated keys are preserved. |
| Gemini CLI | `gemini` on `PATH` and an existing `~/.gemini` | Preview, install, update and remove the entry in `settings.json` (`mcpServers`) | Sibling servers and unrelated keys are preserved. |
| GitHub Copilot CLI | `copilot` on `PATH` and a `~/.copilot` that holds more than the extension's `ide` folder | Preview, install, update and remove the entry in `mcp-config.json` (`mcpServers`) | The entry declares `deferTools: "never"` so tool search cannot hide `sp_resolve`. |
| Cline / Roo Code | Existing VS Code `globalStorage` directory for the extension | Preview, install, update and remove the entry in the extension's MCP settings (`mcpServers`) | Pairing is offered only when that extension is actually installed. |
| Other known CLI clients | Executables on `PATH` from the harness rule table | Discovery and project-level signature lookup | `sp resolve` is available. Client-specific pairing requires verification. |
| CodeBuddy Code CLI | `codebuddy` on `PATH` and Git Bash available; version is diagnostic only | User-scope `~/.codebuddy/settings.json` PreToolUse hook | Rewrites declared structured file path fields. Mapping does not return `allow`; ambiguous or stale paths are denied. Restart the session or review `/hooks`. |
| WorkBuddy desktop | Windows Start Apps registration and default user profile | Managed lookup-only MCP; custom profile or instance number is refused | Approve the connector in WorkBuddy and verify `sp_resolve` in a new task. |
| WorkBuddy Enterprise SDK | Not auto-discovered | SDK callback integration | Requires the host application to register the SDK hook. This is not the WorkBuddy desktop app. |

Codex supports stdio MCP registration through its CLI. CodeBuddy's hook documentation describes its PreToolUse `modifiedInput` contract and states that `allow` bypasses the permission system, so SemantiPath omits `allow` on successful rewrites. These contracts are versioned and must be verified against the installed client.

### Hosts deliberately left unpaired

| Host | Reason |
| --- | --- |
| Claude Code | User-scope servers live in `~/.claude.json`, a file that also holds every project's history. Editing it in place risks corrupting unrelated state, so register SemantiPath with `claude mcp add --scope user` instead. |
| Continue | Its MCP servers live in `~/.continue/config.yaml`. SemantiPath does not rewrite YAML. |
| Aider | No MCP client support. |
| Codex desktop | The copied PowerShell command registers MCP through `codex mcp add` for the active Codex profile. It checks for an existing entry with the same name. |

### Adding or updating a host

All host-specific knowledge lives in [`src/adapters/harness-rules.json`](../src/adapters/harness-rules.json). Each row declares how the host is detected and how it is paired; the engine in `host-manager.js` contains no per-host paths, keys or version lists. To support another JSON-configured client, add one row:

```json
{
  "id": "example",
  "name": "Example IDE",
  "executables": ["example"],
  "paths": [".example"],
  "pairing": {
    "kind": "json-mcp",
    "path": "~/.example/mcp.json",
    "exists": "~/.example",
    "key": "mcpServers",
    "format": "json",
    "label": "Example mcp.json"
  }
}
```

`kind` is `json-mcp` for a JSON config file, `cli-mcp` for CLI registration, `hook` for a PreToolUse hook, or `manual`. Paths accept `~/` (user profile), `%APPDATA%/`, and an `envHome` override that replaces the profile root. `detect.startApp` matches a Start Apps registration; `detect.denyEnv` and `detect.configDirVars` block custom profiles; `detect.rejectDirOnly` ignores a directory holding only the named child.

Pairing is decided by capability, not version: the configuration directory must exist and no rule-level blocker may apply. Version strings are reported for diagnostics only, so a client update cannot silently disable pairing. The desktop "Copy MCP config" button reads `key` and `extra` from the same rule table through `hostConfigFormat`, so the installer and the copied snippet cannot drift apart.

### Global agent instructions

A paired MCP server alone is not enough: WorkBuddy showed that a fresh model session can have the tools connected yet never call them, because they are loaded on demand. Pairing therefore also injects one short always-loaded rule into the host's global instruction file. The rule is the same canonical text used by the project-level `AGENTS.md` mount, so the two cannot diverge. Each row declares its target under `instructions`:

```json
"instructions": {
  "path": "~/.claude/CLAUDE.md",
  "exists": "~/.claude",
  "format": "markdown"
}
```

`format` is `markdown` (append a marked block to a shared file), `mdc` (a dedicated Cursor rule with `alwaysApply: true`), or `customPrompt` (WorkBuddy's `personalization.customPrompt` JSON string, named by `field`). Injection is idempotent, keeps all surrounding user content, creates a backup, and is reversed when the pairing is removed. A host whose instruction root does not exist is skipped — SemantiPath never fabricates a client's configuration tree. Incomplete `<!-- SEMANTIPATH:BEGIN -->` / `END` markers are refused rather than overwritten. Status is available read-only through `hostInstructionStatus` and `hostInstructionPreview`.

| Host | Global instruction file |
|---|---|
| Claude Code | `~/.claude/CLAUDE.md` |
| Gemini CLI | `~/.gemini/GEMINI.md` |
| Copilot CLI | `~/.copilot/copilot-instructions.md` (`COPILOT_HOME`) |
| Codex CLI | `~/.codex/AGENTS.md` (`CODEX_HOME`) |
| Cursor | `~/.cursor/rules/semantipath.mdc` |
| Windsurf | `~/.codeium/windsurf/memories/global_rules.md` |
| Cline | `~/.cline/rules/semantipath.md` |
| Roo Code | `~/.roo/rules/semantipath.md` |
| VS Code (Copilot Chat) | `~/.copilot/copilot-instructions.md` |
| WorkBuddy | `~/.workbuddy/app/app-config.json` → `personalization.customPrompt` |

CodeBuddy uses a PreToolUse hook instead and needs no instruction file. Aider, Continue and Codex desktop have no writable global instruction file. Because these are global files, removing the pairing also removes only SemantiPath's marked block; review the file if you edited the block by hand.

### What a paired entry points at

Pairing writes absolute paths for the Node runtime and `server.js`, plus `SEMANTIPATH_APP` when an application path is known. The application path is taken only from `SEMANTIPATH_APP` or a real installation directory — never from a build output directory, because pairing a build output once made a host load a `server.js` that was days behind the source it was edited from. After changing `src/`, run `npm run check:shipped` (or `scripts/build.ps1`, which verifies the same thing) so no host keeps running stale code.

## Pairing workflow

The desktop “MCP 配置” view, CLI `sp host-preview <id>` and MCP tools `sp_hosts` / `sp_pairPreview` / `sp_pairApply` inspect known installation locations only. A preview includes the detected version, integration mode, target configuration, intended change and a `planId`. `sp host-install <id> --plan-id <planId>` and `sp_pairApply` reject stale, altered, foreign-session or expired previews. Existing configuration is backed up before mutation. JSON configuration uses an atomic replacement and preserves unrelated fields. Conflicts stop without writing.

Use `sp_hosts` (MCP) or `sp hosts` (CLI) to inspect detected clients, then `sp_pairPreview` to inspect a proposed change. `sp_pairApply` is the only MCP write tool and requires a fresh planId from the same session. The desktop “写入 MCP（N）” button validates every pending preview before writing any of them; “复制配置” stays visible and is enabled for hosts with a manual JSON or CLI registration. If a managed host reports `指令 未注入` or `指令 待更新`, the same button only restores the global instruction block and leaves the MCP configuration untouched. `sp host-remove <id>` and “移除配置” remove only the exact managed entry; if it was edited or ownership is uncertain, removal stops and keeps the backup. Real-client checks are listed in [REAL-HOST-ACCEPTANCE.md](REAL-HOST-ACCEPTANCE.md).

Before uninstalling SemantiPath, remove its managed client entries from this window or with `sp host-remove`; application uninstall handles Windows display recovery separately.

Backups are retained under `%USERPROFILE%\\.semantipath\\host-backups`. The adapter does not search the disk for clients, parse shell command strings, change project-local trust, or modify unknown configuration formats.

The Windows VS Code adapter targets `%APPDATA%\Code\User\mcp.json`. Verify that **MCP: Open User Configuration** opens the path shown in SemantiPath. For a custom profile, portable installation or remote environment, configure MCP in that profile from VS Code. After pairing, run **MCP: List Servers** in VS Code, start **semantipath**, and review the server trust prompt if it appears. Look for **sp_resolve** in the agent tool list.

## Codex desktop MCP

In SemantiPath, select **Connect AI → Codex desktop**, choose a registered signature library, and copy the pairing command. Review and run it in PowerShell. Reopen Codex, open **Settings → Plugins → MCPs**, and look for **semantipath** under **Servers**. In a new local chat, explicitly ask Codex to run `sp_resolve` with a known signature from that library.

`codex mcp list` confirms saved configuration. The tool result in the local desktop chat confirms that the desktop loaded the server. To test automatic tool selection, start a separate chat and ask for the file by its virtual name.

## WorkBuddy desktop

In SemantiPath, open **MCP 配置 → WorkBuddy**, choose a registered signature library from the “签名库” list, and click **写入 MCP**. SemantiPath manages one entry in **%USERPROFILE%\.workbuddy\mcp.json** and injects the resolver rule into **%USERPROFILE%\.workbuddy\app\app-config.json** (`personalization.customPrompt`). The CLI preview and install both accept `--dir <registered-directory>`. Refresh the connector list in WorkBuddy or restart it, then approve SemantiPath as prompted. The connector exposes `sp_resolve`, `sp_route`, `sp_plan`, `sp_describe`, `sp_verify` plus three read-only self-description tools (`sp_context`, `sp_capabilities`, `sp_probe`) in the selected directory. All eight are confined to the chosen lookup root; discovery tools such as `sp_find` and the instruction-writing `sp_adapt` are not exposed. If opt-in `sp_preflight` is enabled, it is also confined to the lookup root.

Start a new task and explicitly ask WorkBuddy to call `sp_resolve` with a known virtual name. Check the actual tool result for `resolved` and `pathState: valid`. Pairing already injects this rule under **设置 → 个性化 → 给 WorkBuddy 的指令**; review it there, but no manual paste is needed:

> 打开或读取本地文件、文件夹时，如果用户给出名称而没有给出真实路径，先用 SemantiPath 的 sp_resolve 精确查询。只使用 resolved 且 pathState=valid 的真实路径。重名时请用户补充目录，失效时请用户修复签名。返回 not_found 时，只在当前工作区按真实名称精确查找，找不到就向用户确认。不要全盘扫描或搜索网页。

Test again in a fresh task using only the virtual name. Record the first tool call and the file it accessed. WorkBuddy desktop has no verified command-hook channel; the always-loaded rule is the supported path. The Codex first-prompt hook below is a separate experiment for Codex.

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

Local installer QA used a separate installer identity and data directory. It verified bundled runtimes, an upgrade from a 0.7.2 build to 0.8.0, and display restoration before uninstall. Clean VM setup and a direct upgrade from 0.5.x remain pending. See [the 0.8.0 installer acceptance record](installer-acceptance-0.8.0.json).

On December 3, 2026, the 0.8.1 installer passed local checks for bundled runtimes, reinstall over the same version, signature ID preservation, and display restoration before reinstall and removal. See [the 0.8.1 installer acceptance record](installer-acceptance-0.8.1.json).

On December 4, 2026, the 0.8.3 installer repeated the same local checks and passed. 0.8.3 changes no pairing behaviour; it only narrows automatic pairing to verified WorkBuddy builds and reports an unverified version as a manual path instead of a dead end. Clean VM setup and a direct upgrade from 0.5.x remain pending. See [the 0.8.3 installer acceptance record](installer-acceptance-0.8.3.json).

On December 15 and 17, 2026, the 0.9.1 and 0.10.0 installers passed the same local QA (bundled runtimes, same-version install and upgrade, signature ID preservation, display restoration and production registry preservation). See the [0.9.1](installer-acceptance-0.9.1.json) and [0.10.0](installer-acceptance-0.10.0.json) installer acceptance records. Clean VM setup and a direct upgrade from 0.5.x remain pending.

Official references:

- [Codex MCP configuration](https://developers.openai.com/codex/mcp)
- [Codex hooks](https://developers.openai.com/codex/hooks)
- [CodeBuddy Code CLI hooks](https://cloud.tencent.cn/document/product/1831/137030)
- [WorkBuddy Enterprise SDK hooks](https://cloud.tencent.cn/document/product/1831/137032)
