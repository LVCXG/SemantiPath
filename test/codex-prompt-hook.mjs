import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { addRoot, setEntry } from "../src/core/store.js";

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "sp-prompt-hook-"));
const hook = fileURLToPath(new URL("../src/adapters/codex-prompt-hook.mjs", import.meta.url));
process.env.SEMANTIPATH_HOME = path.join(sandbox, "data");
try {
  const root = path.join(sandbox, "registered");
  const foreign = path.join(sandbox, "other-project");
  const finance = path.join(root, "finance");
  const target = path.join(finance, "report.txt");
  fs.mkdirSync(finance, { recursive: true });
  fs.mkdirSync(foreign);
  fs.writeFileSync(target, "test file");
  addRoot(root);
  setEntry(root, "finance", { titles: { zh: "财务" } });
  setEntry(finance, "report.txt", { titles: { zh: "年度总结", en: "Annual Report.txt" } });

  const event = (prompt, cwd = root) => ({ hook_event_name: "UserPromptSubmit", prompt, cwd });
  const run = (args, input) => spawnSync(process.execPath, [hook, ...args], { input, encoding: "utf8" });
  function hookResponse(prompt, cwd, selectedRoot) {
    const child = run(selectedRoot ? [selectedRoot] : [], JSON.stringify(event(prompt, cwd)));
    assert.equal(child.status, 0, child.stderr);
    return child.stdout ? JSON.parse(child.stdout) : undefined;
  }
  function submit(prompt, cwd, selectedRoot) {
    const result = hookResponse(prompt, cwd, selectedRoot);
    if (!result) return;
    assert.equal(result.hookSpecificOutput.hookEventName, "UserPromptSubmit");
    return result.hookSpecificOutput.additionalContext;
  }
  function expectBlock(prompt, reason) {
    const result = hookResponse(prompt);
    assert.deepEqual(Object.keys(result).sort(), ["decision", "reason"]);
    assert.equal(result.decision, "block");
    assert.match(result.reason, reason);
    assert.ok(!result.reason.includes(root));
  }
  const open = "打开“财务/年度总结”";
  const resolved = submit(open);
  assert.deepEqual(JSON.parse(resolved.split("\n").at(-1)), { realPath: target, pathState: "valid" });
  assert.equal(submit("打开“财务/年度总结.txt”"), resolved);
  assert.equal(submit('open "Annual Report"'), resolved);
  assert.equal(submit(open, foreign), undefined);
  assert.equal(submit(open, foreign, root), resolved);
  assert.equal(submit(open, foreign, foreign), undefined);
  assert.equal(submit("搜索 年度总结"), undefined);
  assert.notEqual(run([], JSON.stringify(event("打开 ../年度总结"))).status, 0);

  fs.writeFileSync(path.join(root, "another.txt"), "another file");
  setEntry(root, "another.txt", { titles: { zh: "年度总结" } });
  expectBlock("打开年度总结", /同名签名/);
  assert.equal(submit(open), resolved);
  fs.renameSync(target, path.join(finance, "moved.txt"));
  fs.writeFileSync(target, "unrelated file at the old path");
  expectBlock(open, /签名已失效/);

  if (process.platform === "win32") {
    const plan = run(["--preview", root]);
    assert.equal(plan.status, 0, plan.stderr);
    const command = JSON.parse(plan.stdout).hooks.UserPromptSubmit[0].hooks[0].command;
    const encoded = Buffer.from(command, "utf16le").toString("base64");
    const powershell = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const result = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
      input: JSON.stringify(event('open "another.txt"', foreign)), encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(JSON.parse(result.stdout).hookSpecificOutput.additionalContext, /another\.txt/);
  }
  console.log("[prompt hook] PASS: first-prompt mapping, explicit cross-project scope, no guessing, ambiguity and stale blocking");
} finally {
  fs.rmSync(sandbox, { recursive: true, force: true });
}
