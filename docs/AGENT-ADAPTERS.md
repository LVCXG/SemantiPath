# Agent harness adapters

The product contract is shared across agent harnesses; integration code is host-specific. A harness can treat a virtual name as a first-class workspace path only when its normal file operation reaches an alias-aware adapter. An instruction file alone cannot rewrite file tool arguments.

## Shared contract

The path mapper accepts a workspace root, a host file tool name, structured tool input, path fields declared by that tool schema, and tool matchers declared by the harness profile.

It returns unchanged, mapped, ambiguous, stale, outside_workspace, or an error. It resolves one path segment at a time, checks stable identity, rejects symlink escapes, and does not parse shell command strings. Literal real paths continue to work. A literal path that collides with a different virtual name is ambiguous rather than silently redirected.

## Host profiles

The profile in src/adapters/profiles.js declares:

- The event name and event fields for workspace directory, tool name, and structured input.
- Explicit tool matchers and path fields for each supported tool schema.
- The host input-rewrite output format and permission behavior.

When a harness uses another event envelope, add a small wrapper that normalizes its event to those values, calls adaptHostEvent, then serializes the result in the host-documented format. Do not broaden tool matchers to shell or terminal commands.

The first adapter examples cover three Tencent/OpenAI harness surfaces. They are not a claim of universal client support; each installed harness/version needs its own acceptance:

| Profile | Structured tools covered | Permission behavior |
| --- | --- | --- |
| WorkBuddy Enterprise SDK | Read, Write, Edit, NotebookEdit and common MCP read/write/edit file tools | SDK callback profile; requires the SDK host application to register it |
| CodeBuddy Code CLI 1.16+ | Read, Write, Edit, NotebookEdit and common MCP read/write/edit file tools | CLI input-rewrite profile; mapped input does not set an allow decision, ambiguous/stale input is denied |
| Codex | MCP read_file tools only | Codex updatedInput requires an allow decision; profile is read-only and must be explicitly installed |

WorkBuddy Enterprise embeds onPreToolUse from workbuddy-sdk-adapter.mjs. This is distinct from the WorkBuddy desktop app. CodeBuddy Code CLI uses codebuddy-cli-hook.mjs as a stdin/stdout command hook and is only offered for detected versions 1.16.0 or newer. Codex can be paired through its MCP CLI; that provides model-callable SemantiPath tools, not transparent rewriting of Codex's native filesystem tools. The Codex hook example remains read-only because its updatedInput response requires an allow decision. Other harnesses need a documented hook contract and version-specific acceptance before pairing is offered. WorkBuddy SDK registration is only inferred from a structured `.workbuddy/semantipath.json` marker (`adapter`, `integration`, `enabled`) or the explicit `SEMANTIPATH_WORKBUDDY_SDK=1` flag; a plain text mention is not enough. Generic harness detection rules live in `src/adapters/harness-rules.json` and can be replaced by callers of `probeHarnesses({ rules })`.

## Model context

The project instruction block is intentionally small: virtual names are the default workspace names, an adapter may map them transparently, and `sp_route` is the strict fallback for conversational mentions. It does not inline the whole manifest. `sp adapt` keeps AGENTS.md as the single instruction source; Claude/Cursor/Copilot files are generated as thin pointers rather than parallel rule sets. `sp context` discovers names and user-defined language tags once per directory.

When no adapter is installed, `sp_route` handles natural-language mentions and `sp_resolve` handles exact names. Only a resolved, identity-valid result is usable; re-check it with `sp_verify` before the native file operation. Ask the user only for genuine ambiguity; do not ask them to translate a name that the manifest already resolves.

## Validation

npm test includes synthetic event-contract tests for WorkBuddy Enterprise SDK, CodeBuddy CLI, Codex, and a future harness with a different event envelope. These verify the mapper and serializers, not a live application installation. Real compatibility requires an in-client test for each harness and version:

1. Open a file using only its virtual name.
2. Confirm one normal file tool call succeeds without a model-visible resolver call.
3. Confirm the real path stays inside the workspace.
4. Confirm ambiguous and stale names stop safely.
5. Confirm host read/write approval settings remain as documented.
