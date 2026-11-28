import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { setEntry } from "../src/core/store.js";
import { adaptHostEvent, createProfile, HOST_PROFILES } from "../src/adapters/profiles.js";
import { rewriteFileToolInput } from "../src/adapters/path-map.js";
import { onPreToolUse as workbuddySdkHook } from "../src/adapters/workbuddy-sdk-adapter.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "sp-adapter-"));
try {
  fs.writeFileSync(path.join(root, "report.txt"), "report");
  setEntry(root, "report.txt", { signature: "annual report", titles: { zh: "年度报告" }, aliases: ["总结"] });
  const codebuddyCli = path.resolve("src/adapters/codebuddy-cli-hook.mjs");
  const codex = path.resolve("src/adapters/codex-hook.mjs");
  const run = (script, event) => spawnSync(process.execPath, [script], {
    cwd: root, input: JSON.stringify(event), encoding: "utf8",
    env: { ...process.env, SEMANTIPATH_HOME: path.join(root, ".control") },
  });
  const base = { hook_event_name: "PreToolUse", cwd: root, tool_name: "Read",
    tool_input: { file_path: "年度报告.txt" } };
  const workbuddyOutput = workbuddySdkHook(base);
  assert.equal(workbuddyOutput.continue, true);
  assert.equal(workbuddyOutput.hookSpecificOutput.updatedInput.file_path, path.join(root, "report.txt"));

  const mapped = run(codebuddyCli, base);
  assert.equal(mapped.status, 0, mapped.stderr);
  const codebuddyOutput = JSON.parse(mapped.stdout);
  assert.equal(codebuddyOutput.hookSpecificOutput.permissionDecision, undefined,
    "path rewriting must preserve the host's existing permission decision");
  assert.equal(codebuddyOutput.hookSpecificOutput.modifiedInput.file_path, path.join(root, "report.txt"));

  const codexRead = run(codex, { ...base, tool_name: "mcp__filesystem__read_file", tool_input: { path: "年度报告.txt" } });
  assert.equal(codexRead.status, 0, codexRead.stderr);
  const codexOutput = JSON.parse(codexRead.stdout);
  assert.equal(codexOutput.hookSpecificOutput.permissionDecision, "allow");
  assert.equal(codexOutput.hookSpecificOutput.updatedInput.path, path.join(root, "report.txt"));

  const codexWrite = run(codex, { ...base, tool_name: "mcp__filesystem__write_file", tool_input: { path: "年度报告.txt" } });
  assert.equal(codexWrite.status, 0, codexWrite.stderr);
  assert.equal(codexWrite.stdout, "", "Codex adapter leaves writes to native permissions");

  fs.writeFileSync(path.join(root, "second.txt"), "second");
  setEntry(root, "second.txt", { signature: "another", titles: { zh: "年度报告" } });
  assert.equal(workbuddySdkHook(base).decision, "block");
  const ambiguous = run(codebuddyCli, base);
  const ambiguousOutput = JSON.parse(ambiguous.stdout);
  assert.equal(ambiguousOutput.hookSpecificOutput.permissionDecision, "deny");
  const futureHost = createProfile({
    name: "future-harness",
    eventName: "BeforeFileCall",
    fields: { event: "kind", cwd: "workspaceRoot", tool: "operation", input: "arguments" },
    tools: [{ pattern: "^open_document$", pathFields: ["document"] }],
    output: { format: "modifiedInput", eventField: "eventName" },
  });
  const futureResult = adaptHostEvent(futureHost, {
    kind: "BeforeFileCall", workspaceRoot: root, operation: "open_document",
    arguments: { document: "总结.txt" },
  }, rewriteFileToolInput);
  assert.equal(futureResult.hookSpecificOutput.modifiedInput.document, path.join(root, "report.txt"));
  assert.equal(HOST_PROFILES.codex.tools.length, 1, "Codex profile is limited to structured read tools");
  console.log("[adapters] PASS: transparent mapping, ambiguity denial, Codex read-only permissions");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
