# SemantiPath Agent integration

SemantiPath names are first-class logical names in a workspace. A user can say “open 年度总结” as directly as they would say “open report.txt”; the agent should not ask the user to restate the real filename. The manifest binds that logical name to a stable object and its real path.

## Recommended setup

From the project directory, run:

~~~powershell
sp mount .
sp context . --json
~~~

The default mount updates only the SemantiPath marker block in AGENTS.md. Existing instructions outside that block remain intact. The block stays compact and does not inline manifest entries, so names are not repeatedly sent as prompt context. To export a different agent instruction file, select one explicitly:

~~~powershell
sp mount . --format claude
sp mount . --format cursor
sp mount . --format copilot
sp mount . --check
~~~

Do not generate every format automatically. Keep the chosen agent's project instructions under version control according to the project's own policy.

## Resolution contract

Virtual signatures are the default way to refer to workspace files. Do not ask the user to repeat an English filename and do not reconstruct an English path from a display name. When the host has an alias-aware filesystem adapter, normal file tools can receive virtual names and the adapter maps them in the same tool execution.

When the user mentions a virtual name in conversation, in any configured language, use the strict router:

~~~powershell
sp route "请打开年度总结" --json
sp route "打开 财务/年度总结" --dir . --json
~~~

Use `--dir` for `sp route` or `sp resolve` to query a registered directory or a subdirectory. For MCP, pass its absolute path as `dir` and the qualified virtual path as `text` or `query`. If `dir` is omitted for a qualified path, a unique leading virtual directory is inferred from registered roots; multiple candidates return `ambiguous` instead of a guessed path. The resolver tries the names as written first. A command prefix separated by a space, such as `打开 财务/年度总结`, is also supported. An ambiguous or stale parent directory stops resolution.

Use a returned path only when `status` is `resolved` and `proof.pathState` is `valid`. `matchedBy` reports exact, mention or term routing. Ambiguous, stale and not_found results must stop or ask the user; never guess a similar path. Re-check the proof immediately before opening or editing with `sp verify '<proof-json>' --json` (or MCP `sp_verify`); only `verified=true` with a non-null path is safe to use. For an exact-name fallback use `sp resolve "年度总结" --json`.

Run `sp adapt . --write` once per project. AGENTS.md is the single source of truth; detected host-specific files are generated only as thin pointers to it, so no rule set is duplicated. `sp adapt` also reports each generated file as synced or pending. `sp probe --json` reports adapter capability and the current `adapterMode`; in `resolve-first` or `mixed` mode, call `sp_route`/`sp_resolve` before every native file operation.

sp context emits schemaVersion semantipath.agent.v1 and lists only direct children of the requested directory. Each result includes stable ID, realName, realPath, displayNames, signature, aliases, and pathState. The `languages` array lists user-defined language tags found in titles; agents can use those tags in conversation without a separate localization step. This is for initial workspace discovery or fallback clients, not a required preflight before every open. Child directories are separate workspaces; enter one before loading its context.

## Optional MCP

The repository includes a shared path mapper and extensible host profiles in src/adapters/, with first adapter examples for WorkBuddy Enterprise, CodeBuddy CLI, and Codex. Their event and permission contracts differ, so do not infer broad client compatibility from the shared mapper. The Codex example is deliberately limited to structured MCP reads because its input-rewrite hook requires an explicit allow decision. See AGENT-ADAPTERS.md for profile boundaries and adding further harnesses.

MCP remains available for clients that support local stdio. It provides capabilities, context, search, proof verification, fallback resolution, listing, and proposal tools. Tools that take explicit paths require a registered local root. MCP alone is still a model-callable tool surface; transparent path mapping requires a host hook or filesystem adapter that intercepts the host's normal file tools. Keep MCP optional where that integration is unavailable.

## Boundaries

- A local AGENTS.md or manifest is readable only to an agent that can access that workspace.
- SemantiPath does not grant a web-hosted AI access to local files.
- Agent instructions are guidance, not an authorization system. File writes and destructive actions remain subject to the agent's own permissions and confirmation policies.
- Each harness can provide a small adapter profile for its event, tool schema and output format. Core mapping has synthetic contract tests; actual installation and in-client behavior still require acceptance on each harness and version.
- Generated context can become stale after a move. Resolve again immediately before operating on the target.
