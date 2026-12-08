import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { probeHarnesses } from "../src/adapters/harness-probe.js";
import { absolutize, withCallerDir } from "../src/core/bridge.js";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "sp-probe-home-"));
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "sp-probe-workspace-"));
try {
  const empty = probeHarnesses({
    env: { PATH: "" }, platform: "linux", home, workspace,
    executable: () => null, run: () => ({ code: 1, stdout: "", stderr: "" }),
    startApps: () => [], read: () => "",
  });
  assert.equal(empty.schemaVersion, "semantipath.harness-probe.v1");
  assert.equal(empty.mode, "resolve-first");
  assert.equal(empty.requiresResolveBeforeOpen, true);
  assert.equal(empty.harnesses.length, 0);

  const hook = { hooks: { PreToolUse: [{ matcher: "^(Read|Write|Edit|NotebookEdit)$", hooks: [
    { type: "command", command: "\"node\" \"C:/app/semantipath/codebuddy-cli-hook.mjs\"", timeout: 10 },
  ] }] } };
  const transparent = probeHarnesses({
    env: { PATH: "" }, platform: "win32", home, workspace,
    executable: (name) => name === "codebuddy" ? "C:/bin/codebuddy.exe" : name === "bash" ? "C:/bin/bash.exe" : null,
    run: (command, args) => args[0] === "--version"
      ? { code: 0, stdout: "CodeBuddy Code 1.16.2\n", stderr: "" }
      : { code: 1, stdout: "", stderr: "" },
    startApps: () => [],
    read: (file) => file.endsWith(path.join(".codebuddy", "settings.json")) ? JSON.stringify(hook) : "",
  });
  assert.equal(transparent.mode, "transparent");
  assert.equal(transparent.requiresResolveBeforeOpen, false);
  assert.deepEqual(transparent.adapters.transparent, ["codebuddy-cli"]);
  const codebuddy = transparent.harnesses.find(item => item.id === "codebuddy-cli");
  assert.equal(codebuddy.adapterState, "installed");
  assert.equal(codebuddy.transparentPathMapping, true);
  assert.ok(codebuddy.evidence.some(item => item.method === "path-executable"));

  fs.mkdirSync(path.join(workspace, ".cursor", "rules"), { recursive: true });
  const heuristic = probeHarnesses({
    env: { PATH: "" }, platform: "linux", home, workspace,
    executable: () => null, run: () => ({ code: 1, stdout: "", stderr: "" }),
    startApps: () => [], read: () => "",
  });
  const cursor = heuristic.harnesses.find(item => item.id === "cursor");
  assert.ok(cursor, "project config should reveal a harness without an executable");
  assert.equal(cursor.confidence, "heuristic");
  assert.equal(cursor.transparentPathMapping, false);
  assert.equal(heuristic.mode, "resolve-first");

  const falsePositive = probeHarnesses({
    env: { PATH: "", ProgramFiles: "C:/none" }, platform: "win32", home, workspace,
    executable: (name) => name === "codebuddy" ? "C:/bin/codebuddy.exe" : name === "bash" ? "C:/bin/bash.exe" : null,
    run: (command, args) => args[0] === "--version"
      ? { code: 0, stdout: "CodeBuddy Code 1.16.2\n", stderr: "" }
      : { code: 1, stdout: "", stderr: "" },
    startApps: () => [],
    read: (file) => file.endsWith(path.join(".codebuddy", "settings.json"))
      ? JSON.stringify({ hooks: { PreToolUse: [{ matcher: "^Read$", hooks: [
        { type: "command", command: "echo semantipath docs", timeout: 10 },
      ] }] } }) : "",
  });
  const unpaired = falsePositive.harnesses.find(item => item.id === "codebuddy-cli");
  assert.equal(unpaired.adapterState, "available", "plain text mention must not count as a hook");
  assert.equal(unpaired.transparentPathMapping, false);
  assert.equal(falsePositive.requiresResolveBeforeOpen, true);

  assert.equal(withCallerDir("adaptApply", {}, workspace).dir, workspace);
  assert.equal(withCallerDir("probe", {}, workspace).dir, workspace);
  assert.equal(withCallerDir("find", {}, workspace).dir, undefined);
  assert.equal(withCallerDir("adaptApply", { dir: "/explicit" }, workspace).dir, "/explicit");
  assert.equal(absolutize({ proof: { path: "relative.txt" } }).proof.path, path.resolve("relative.txt"));

  const codexUnknown = probeHarnesses({
    env: { PATH: "" }, platform: "linux", home, workspace,
    executable: (name) => name === "codex" ? "C:/bin/codex.exe" : null,
    run: (command, args) => args[0] === "--version"
      ? { code: 0, stdout: "codex 1.0.0\n", stderr: "" }
      : { code: 1, stdout: "", stderr: "mcp list failed" },
    startApps: () => [], read: () => "",
  });
  const codex = codexUnknown.harnesses.find(item => item.id === "codex-cli");
  assert.equal(codex.adapterState, "unknown");
  assert.equal(codex.transparentPathMapping, false);

  const marker = path.join(workspace, ".workbuddy", "semantipath.json");
  const sdkFalse = probeHarnesses({
    env: { PATH: "" }, platform: "linux", home, workspace,
    executable: () => null, run: () => ({ code: 1, stdout: "", stderr: "" }),
    startApps: () => [], read: (file) => file === marker ? '{"note":"semantipath docs"}' : "",
  });
  assert.equal(sdkFalse.harnesses.some(item => item.id === "workbuddy-sdk"), false);

  // A marker file is repository content. Its claim stays visible for auditing, but
  // the aggregate mode must refuse it: that flag tells the agent it may skip sp_route.
  const markerOnly = probeHarnesses({
    env: { PATH: "" }, platform: "linux", home, workspace,
    executable: () => null, run: () => ({ code: 1, stdout: "", stderr: "" }),
    startApps: () => [], read: (file) => file === marker
      ? JSON.stringify({ adapter: "semantipath", integration: "sdk-callback", enabled: true }) : "",
  });
  const declared = markerOnly.harnesses.find(item => item.id === "workbuddy-sdk");
  assert.equal(declared?.confidence, "heuristic");
  assert.equal(declared?.recommended, "resolve-first");
  assert.equal(markerOnly.mode, "resolve-first", "a heuristic claim must not raise the mode");
  assert.equal(markerOnly.requiresResolveBeforeOpen, true);
  assert.equal(markerOnly.adapters.transparent.includes("workbuddy-sdk"), false);
  assert.ok(markerOnly.notes.some(note => note.includes("证据不足")), "the demotion must be explained");

  // Only the operator's own environment declaration opts in.
  const sdkTrue = probeHarnesses({
    env: { PATH: "", SEMANTIPATH_WORKBUDDY_SDK: "1" }, platform: "linux", home, workspace,
    executable: () => null, run: () => ({ code: 1, stdout: "", stderr: "" }),
    startApps: () => [], read: () => "",
  });
  const sdk = sdkTrue.harnesses.find(item => item.id === "workbuddy-sdk");
  assert.equal(sdk?.transparentPathMapping, true);
  assert.equal(sdk?.confidence, "verified");
  assert.equal(sdkTrue.adapters.transparent.includes("workbuddy-sdk"), true,
    "an explicit environment declaration is honoured");

  const customRules = [{ id: "custom-harness", name: "Custom", executables: ["custom"], paths: [".custom"] }];
  const customProbe = probeHarnesses({
    env: { PATH: "" }, platform: "linux", home, workspace, rules: customRules,
    executable: (name) => name === "custom" ? "C:/bin/custom" : null,
    run: () => ({ code: 1, stdout: "", stderr: "" }),
    startApps: () => [], read: () => "",
  });
  assert.equal(customProbe.harnesses.some(item => item.id === "custom-harness"), true);
  assert.equal(customProbe.harnesses.some(item => item.id === "cursor"), false);

  console.log("[probe] PASS: empty scan, installed hook, heuristic detection, text false-positive rejection, cwd injection, marker cannot grant transparency, replaceable rules");
} finally {
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(workspace, { recursive: true, force: true });
}
