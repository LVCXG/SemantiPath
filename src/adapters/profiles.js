export function defineHostProfile(profile) {
  if (!profile?.name || !profile.event?.name || !profile.event?.fields ||
      !Array.isArray(profile.tools) || !profile.output?.format)
    throw new Error("Invalid SemantiPath host adapter profile.");
  for (const tool of profile.tools) {
    if (!(tool.pattern instanceof RegExp) || !Array.isArray(tool.pathFields) || tool.pathFields.length === 0)
      throw new Error("Each host tool schema needs a matcher and path fields.");
  }
  return Object.freeze(profile);
}

export const HOST_PROFILES = Object.freeze({
  workbuddy: defineHostProfile({
    name: "workbuddy",
    event: { name: "PreToolUse", fields: { event: "hook_event_name", cwd: "cwd", tool: "tool_name", input: "tool_input" } },
    tools: [
      { pattern: /^Read$|^Write$|^Edit$|^NotebookEdit$/i, pathFields: ["file_path", "filePath"] },
      { pattern: /^mcp__[^ ]+__(?:read_file|write_file|edit_file)$/i, pathFields: ["path", "file_path", "filePath", "target_file"] },
    ],
    output: { format: "updatedInput", eventField: "hookEventName", blockStyle: "decision", denyStyle: "decision" },
  }),
  codebuddyCli: defineHostProfile({
    name: "codebuddy-cli",
    event: { name: "PreToolUse", fields: { event: "hook_event_name", cwd: "cwd", tool: "tool_name", input: "tool_input" } },
    tools: [
      { pattern: /^Read$|^Write$|^Edit$|^NotebookEdit$/i, pathFields: ["file_path", "filePath"] },
      { pattern: /^mcp__[^ ]+__(?:read_file|write_file|edit_file)$/i, pathFields: ["path", "file_path", "filePath", "target_file"] },
    ],
    // Rewriting an input must not turn an ordinary file operation into an approval.
    output: { format: "modifiedInput", eventField: "hookEventName", blockStyle: "deny" },
  }),
  codex: defineHostProfile({
    name: "codex",
    event: { name: "PreToolUse", fields: { event: "hook_event_name", cwd: "cwd", tool: "tool_name", input: "tool_input" } },
    // Codex hooks can rewrite structured MCP tool inputs. Shell commands do not
    // expose a safe path field and are intentionally excluded.
    tools: [
      { pattern: /^mcp__[^ ]+__read_file$/i, pathFields: ["path", "file_path"] },
    ],
    output: { format: "updatedInput", eventField: "hookEventName", permissionDecision: "allow", readOnly: true },
  }),
});

export function adaptHostEvent(profile, event, mapper) {
  const fields = profile.event.fields;
  if (event?.[fields.event] !== profile.event.name) return null;
  const toolName = event[fields.tool];
  const toolSchema = profile.tools.find(item => item.pattern.test(String(toolName || "")));
  if (!toolSchema) return null;
  const result = mapper({
    cwd: event[fields.cwd],
    toolName,
    toolInput: event[fields.input],
    toolPatterns: [toolSchema.pattern],
    pathFields: toolSchema.pathFields,
  });
  if (result.status === "unchanged") return null;

  const specific = { [profile.output.eventField]: profile.event.name };
  if (result.status === "mapped") {
    specific[profile.output.format] = result.input;
    if (profile.output.permissionDecision) specific.permissionDecision = profile.output.permissionDecision;
    if (profile.output.format === "modifiedInput") return {
      continue: true, suppressOutput: true, hookSpecificOutput: specific,
    };
    return { continue: true, hookSpecificOutput: specific };
  }

  const issue = result.issues[0];
  const reason = issue.status === "ambiguous"
    ? "SemantiPath virtual name is ambiguous; ask the user which object they mean."
    : "SemantiPath could not safely resolve this virtual path (" + issue.status + ").";
  if (profile.output.blockStyle === "decision")
    return { decision: "block", reason };
  if (profile.output.blockStyle === "deny")
    return {
      hookSpecificOutput: {
        [profile.output.eventField]: profile.event.name,
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    };
  specific.permissionDecision = "deny";
  specific.permissionDecisionReason = reason;
  return profile.output.format === "modifiedInput"
    ? { continue: true, hookSpecificOutput: specific }
    : { hookSpecificOutput: specific };
}

export function createProfile({ name, eventName = "PreToolUse", fields, tools, output }) {
  return defineHostProfile({
    name,
    event: { name: eventName, fields },
    tools: tools.map(tool => ({ ...tool, pattern: new RegExp(tool.pattern, "i") })),
    output,
  });
}
