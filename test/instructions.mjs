import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HARNESS_RULES } from "../src/adapters/harness-probe.js";
import { agentRuleText, renderBlock } from "../src/core/mount.js";
import { injectInstruction, removeInstruction, previewInstruction, instructionStatus, instructionTarget } from "../src/core/instructions.js";
import { execute } from "../src/core/operations.js";

const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "sp-instructions-"));
const failures = [];
let completed = 0;
function scenario(name, run) {
  try { run(); completed++; }
  catch (error) { failures.push({ name, error }); console.error("[instructions] FAIL " + name + ": " + error.message); }
}

// Every harness that can call MCP tools must declare where its always-loaded
// instructions live. Manual-only hosts are deliberately excluded.
scenario("Rule table declares a global instruction target for every MCP harness", () => {
  const expected = ["vscode", "workbuddy-desktop", "codex-cli", "claude-code", "cursor",
    "copilot", "windsurf", "gemini-cli", "cline", "roo-code"];
  for (const id of expected) {
    const spec = HARNESS_RULES.find(rule => rule.id === id)?.instructions;
    assert.ok(spec, id + " must declare instructions");
    assert.ok(spec.path, id + " must declare a path");
    assert.ok(["markdown", "mdc", "customPrompt"].includes(spec.format), id + " has an unknown format");
  }
  for (const id of ["aider", "continue", "codex-desktop", "codebuddy-cli"])
    assert.equal(HARNESS_RULES.find(rule => rule.id === id)?.instructions, undefined,
      id + " must not receive an instruction file");
});

scenario("Project mount and global injection share one canonical rule text", () => {
  const block = renderBlock(path.join(root, "project"), { probe: { mode: "resolve-first" } });
  assert.ok(block.includes(agentRuleText()), "AGENTS.md mount must carry the strong first-call trigger");
  assert.ok(block.length < 1400, "mount must stay compact");
});

function makeEnv(name) {
  const folder = path.join(root, name), home = path.join(folder, "home"), appdata = path.join(folder, "Roaming");
  fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(appdata, { recursive: true });
  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: appdata,
    COPILOT_HOME: path.join(home, ".copilot"), CODEX_HOME: path.join(home, ".codex") };
  return { folder, home, env, options: { env, home } };
}

const HOSTS = ["cursor", "claude-code", "gemini-cli", "copilot", "windsurf", "codex-cli", "vscode", "workbuddy-desktop"];

function seed(fixture, id) {
  const target = instructionTarget(id, fixture.options);
  fs.mkdirSync(target.exists, { recursive: true });
  if (target.spec.format === "customPrompt") {
    fs.mkdirSync(path.dirname(target.file), { recursive: true });
    fs.writeFileSync(target.file, JSON.stringify({ personalization: { customPrompt: "# 用户提示词\nKeep this line." } }, null, 2));
  } else if (!fs.existsSync(target.file)) {
    fs.mkdirSync(path.dirname(target.file), { recursive: true });
    fs.writeFileSync(target.file, "# 用户已有内容\nKeep this line.\n");
  }
  return target;
}

function content(target) {
  const raw = fs.readFileSync(target.file, "utf8");
  if (target.spec.format !== "customPrompt") return raw;
  const value = JSON.parse(raw);
  return String(value.personalization?.customPrompt || "");
}

scenario("All 8 harnesses inject idempotently, preserve user content and remove cleanly", () => {
  for (const id of HOSTS) {
    const fixture = makeEnv("cycle-" + id), target = seed(fixture, id);
    assert.equal(injectInstruction(id, fixture.options).action, "installed", id + " inject");
    const written = content(target);
    assert.ok(written.includes(agentRuleText()), id + " carries the rule");
    if (target.spec.format !== "mdc")
      assert.ok(written.includes("Keep this line."), id + " preserves user content");
    assert.equal(previewInstruction(id, fixture.options).action, "current", id + " is idempotent");
    assert.equal(instructionStatus(id, fixture.options).present, true, id + " reports present");
    assert.equal(removeInstruction(id, fixture.options).action, "removed", id + " removes");
    const after = content(target);
    assert.ok(!after.includes(agentRuleText()), id + " has no rule after removal");
    if (target.spec.format !== "mdc")
      assert.ok(after.includes("Keep this line."), id + " keeps user content after removal");
  }
});

scenario("Injection refuses to fabricate an uninstalled harness config tree", () => {
  const fixture = makeEnv("absent");
  assert.equal(previewInstruction("cursor", fixture.options).action, "absent");
  assert.equal(injectInstruction("cursor", fixture.options).action, "absent", "no directory created");
  assert.equal(fs.existsSync(fixture.home + "/.cursor"), false, "no host tree created");
});

scenario("Legacy bare rule text is adopted instead of duplicated", () => {
  const fixture = makeEnv("legacy"), target = instructionTarget("claude-code", fixture.options);
  fs.mkdirSync(target.exists, { recursive: true });
  fs.mkdirSync(path.dirname(target.file), { recursive: true });
  fs.writeFileSync(target.file, "Keep this line.\n\n" + agentRuleText() + "\n");
  assert.equal(injectInstruction("claude-code", fixture.options).action, "installed");
  const result = fs.readFileSync(target.file, "utf8");
  assert.equal(result.split(agentRuleText()).length - 1, 1, "only one copy of the rule");
  assert.ok(result.includes("<!-- SEMANTIPATH:BEGIN -->"), "legacy text became a managed block");
});

scenario("Incomplete markers are refused rather than overwritten", () => {
  const fixture = makeEnv("broken"), target = instructionTarget("gemini-cli", fixture.options);
  fs.mkdirSync(target.exists, { recursive: true });
  fs.mkdirSync(path.dirname(target.file), { recursive: true });
  fs.writeFileSync(target.file, "user text\n<!-- SEMANTIPATH:BEGIN -->\nhalf block\n");
  assert.throws(() => injectInstruction("gemini-cli", fixture.options), /incomplete/);
});

scenario("Operations expose instruction status and wrap install/remove", () => {
  assert.equal(typeof execute("hostInstructionStatus", { id: "cursor" }).present, "boolean");
  assert.equal(execute("hostInstructionPreview", { id: "aider" }).action, "unsupported");
});

scenario("A supplied backup callback is invoked and its path reported", () => {
  const fixture = makeEnv("backup"), target = instructionTarget("claude-code", fixture.options);
  fs.mkdirSync(target.exists, { recursive: true });
  fs.mkdirSync(path.dirname(target.file), { recursive: true });
  fs.writeFileSync(target.file, "Keep this line before injection.\n");
  const callbacks = [];
  const result = injectInstruction("claude-code", { ...fixture.options,
    backup: (file, id) => { callbacks.push(id); return "/backup/" + id; } });
  assert.ok(result.backupPath, "a backup path is reported");
  assert.deepEqual(callbacks, ["claude-code"], "the supplied backup callback is used");
  assert.ok(fs.readFileSync(target.file, "utf8").includes("Keep this line before injection."));
});

scenario("Default backup writes a real restore point into host-backups", () => {
  const fixture = makeEnv("default-backup"), target = instructionTarget("claude-code", fixture.options);
  fs.mkdirSync(target.exists, { recursive: true });
  fs.mkdirSync(path.dirname(target.file), { recursive: true });
  fs.writeFileSync(target.file, "ORIGINAL_USER_CONTENT\n");
  const dataDir = path.join(fixture.folder, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const previous = process.env.SEMANTIPATH_HOME;
  process.env.SEMANTIPATH_HOME = dataDir;
  try {
    const options = { env: { ...fixture.env, SEMANTIPATH_HOME: dataDir }, home: fixture.home };
    const result = injectInstruction("claude-code", options);
    assert.ok(result.backupPath && fs.existsSync(result.backupPath), "a real backup file exists");
    assert.ok(result.backupPath.includes("host-backups"), "backup lands in host-backups");
    assert.ok(fs.readFileSync(result.backupPath, "utf8").includes("ORIGINAL_USER_CONTENT"),
      "the backup contains the pre-injection content");
  } finally {
    if (previous === undefined) delete process.env.SEMANTIPATH_HOME;
    else process.env.SEMANTIPATH_HOME = previous;
  }
});

scenario("envHome overrides refuse system, UNC and root locations", () => {
  const fixture = makeEnv("envhome");
  for (const rogue of ["C:\\Windows", "C:\\Program Files\\Evil", "\\\\server\\share", "C:\\"]) {
    const options = { env: { ...fixture.env, COPILOT_HOME: rogue }, home: fixture.home };
    assert.throws(() => instructionTarget("copilot", options), /disallowed location/, rogue + " must be refused");
  }
  const good = path.join(fixture.home, "my-copilot");
  const target = instructionTarget("copilot", { env: { ...fixture.env, COPILOT_HOME: good }, home: fixture.home });
  assert.equal(target.file, path.join(good, "copilot-instructions.md"), "a user-chosen home is still allowed");
});

scenario("Cursor mdc preserves a user-authored rule with or without frontmatter", () => {
  for (const [name, body, marker] of [
    ["plain", "# 我的规则\nIMPORTANT_CUSTOM_RULE\n", "IMPORTANT_CUSTOM_RULE"],
    ["frontmatter", "---\ndescription: mine\nalwaysApply: false\n---\n\nUSER_BODY_KEEP\n", "USER_BODY_KEEP"],
  ]) {
    const fixture = makeEnv("mdc-" + name), target = instructionTarget("cursor", fixture.options);
    fs.mkdirSync(target.exists, { recursive: true });
    fs.mkdirSync(path.dirname(target.file), { recursive: true });
    fs.writeFileSync(target.file, body);
    assert.equal(injectInstruction("cursor", fixture.options).action, "installed");
    const written = fs.readFileSync(target.file, "utf8");
    assert.ok(written.includes(marker), name + " keeps the user's body");
    assert.ok(written.includes(agentRuleText()), name + " adds the rule");
    assert.equal(previewInstruction("cursor", fixture.options).action, "current", name + " is idempotent");
    removeInstruction("cursor", fixture.options);
    assert.ok(fs.readFileSync(target.file, "utf8").includes(marker), name + " keeps the body after removal");
  }
});

fs.rmSync(root, { recursive: true, force: true });
if (failures.length) {
  console.error(`\n[instructions] ${failures.length} failed, ${completed} passed`);
  process.exitCode = 1;
} else console.log(`[instructions] PASS: ${completed} scenarios cover all global instruction targets`);
