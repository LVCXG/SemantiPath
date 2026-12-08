import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execute } from "../src/core/operations.js";
import { context, mount } from "../src/core/mount.js";
import { routeExpression } from "../src/core/router.js";
import { setEntry } from "../src/core/store.js";
import { adaptHarness, applyHarnessAdaptation } from "../src/core/adapt.js";
import { searchKey, isLanguageTag, normalizeLanguageTag, languageTags } from "../src/core/text.js";
import { readActivity } from "../src/core/activity.js";
import { clearHiddenOnWindows } from "../src/core/util.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "sp-route-"));
process.env.SEMANTIPATH_HOME = path.join(root, "control");
try {
  assert.equal(searchKey("ＣＡＦＥ"), "cafe");
  assert.equal(searchKey("Cafe\u0301"), "café");

  // Language tags: C1 controls rejected (same as C# char.IsControl); NFC canonical keys.
  const nfd = "Cafe\u0301";
  assert.equal(isLanguageTag("\u0085"), false);
  assert.equal(isLanguageTag(nfd), true);
  assert.equal(normalizeLanguageTag(nfd), "Café");
  assert.deepEqual(languageTags({ [nfd]: "a", "Café": "b" }), ["Café"]);

  const report = path.join(root, "report.txt");
  const other = path.join(root, "other.txt");
  fs.writeFileSync(report, "report");
  fs.writeFileSync(other, "other");
  setEntry(root, "report.txt", { signature: "年度报告", aliases: ["总结"],
    titles: { zh: "年度报告", en: "Annual Report", "我的语言": "年度总结" } });
  setEntry(root, "other.txt", { signature: "季度报告", titles: { zh: "季度报告" }, aliases: ["季度总结"] });
  execute("init", { dir: root });

  const entries = execute("snapshot", { refresh: true }).entries;
  assert.equal(execute("find", { query: "总结", limit: 1 }).matches[0].path, report);
  const routed = routeExpression(entries, "请帮我打开 年度总结 文件");
  assert.equal(routed.status, "resolved");
  assert.equal(routed.proof.path, report);
  assert.equal(routed.proof.pathState, "valid");
  assert.equal(routed.proof.matchedName, "年度总结");
  const verified = execute("verify", { proof: routed.proof });
  assert.equal(verified.status, "verified");
  assert.equal(verified.path, report);
  const tampered = execute("verify", { proof: { ...routed.proof, id: "wrong-id" } });
  assert.equal(tampered.status, "mismatch");
  assert.equal(tampered.path, null);

  // A structurally valid proof must still be refused once its directory is no
  // longer a registered root, even if the manifest and identity still match.
  // Use a sibling directory so no registered parent still covers it.
  const unregistered = fs.mkdtempSync(path.join(os.tmpdir(), "sp-unregistered-"));
  fs.writeFileSync(path.join(unregistered, "outside.txt"), "outside");
  execute("sign", { path: path.join(unregistered, "outside.txt"), signature: "外部条目" });
  const outsideEntry = execute("list", { dir: unregistered }).entries[0];
  const outsideProof = { path: outsideEntry.path, id: outsideEntry.id, identity: outsideEntry.identity,
    pathState: "valid", realName: outsideEntry.name };
  assert.equal(execute("verify", { proof: outsideProof }).status, "verified", "registered root still verifies");
  const configPath = path.join(process.env.SEMANTIPATH_HOME, "config.json");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  config.roots = config.roots.filter(item => path.resolve(item).toLowerCase() !== path.resolve(unregistered).toLowerCase());
  fs.writeFileSync(configPath, JSON.stringify(config));
  const outOfScope = execute("verify", { proof: outsideProof });
  assert.equal(outOfScope.status, "mismatch");
  assert.equal(outOfScope.verified, false);
  assert.equal(outOfScope.path, null);
  assert.ok(outOfScope.reasons.some(reason => reason.includes("已注册范围")), "unregistered root must be refused");

  const ambiguous = routeExpression(entries, "打开年度报告和季度报告");
  assert.equal(ambiguous.status, "ambiguous");
  assert.equal(ambiguous.proof, null);
  assert.equal(routeExpression(entries, "打开年度报告和季度报告", 1).proof, null);

  const finance = path.join(root, "finance");
  fs.mkdirSync(finance);
  setEntry(root, "finance", { titles: { zh: "财务" } });
  fs.writeFileSync(path.join(finance, "report.txt"), "finance report");
  setEntry(finance, "report.txt", { titles: { zh: "年度总结" } });
  assert.equal(execute("route", { text: "年度总结", dir: root, limit: 1 }).status, "ambiguous");
  assert.equal(execute("route", { text: "财务/年度总结", dir: root }).proof.path, path.join(finance, "report.txt"));
  assert.equal(execute("route", { text: "打开 财务/年度总结", dir: root }).proof.path, path.join(finance, "report.txt"));
  assert.equal(execute("resolve", { query: "请打开财务/年度总结", dir: root }).matches[0].path, path.join(finance, "report.txt"));
  const fullLabel = "财务/年度总结.txt";
  assert.equal(execute("resolve", { query: fullLabel, dir: root }).matches[0].path, path.join(finance, "report.txt"));
  assert.equal(execute("route", { text: fullLabel, dir: root }).proof.path, path.join(finance, "report.txt"));
  assert.equal(execute("resolve", { query: "年度总结.txt", dir: root }).status, "ambiguous");
  assert.equal(execute("resolve", { query: "Annual Report.TXT", dir: root }).matches[0].path, report);
  const bare = path.join(finance, "report");
  fs.writeFileSync(bare, "extensionless report");
  setEntry(finance, "report", { titles: { zh: "财务报表" } });
  setEntry(finance, "report.txt", { titles: { zh: "年度总结", "报表": "财务报表.txt" } });
  assert.equal(execute("resolve", { query: "财务/财务报表", dir: root }).status, "ambiguous");
  assert.equal(execute("resolve", { query: "财务/财务报表.txt", dir: root }).matches[0].path, path.join(finance, "report.txt"));
  assert.equal(execute("route", { text: "打开 财务/年度总结" }).proof.path, path.join(finance, "report.txt"));

  const secondFinance = path.join(root, "finance2");
  fs.mkdirSync(secondFinance);
  setEntry(root, "finance2", { titles: { zh: "财务" } });
  fs.writeFileSync(path.join(secondFinance, "report.txt"), "second finance report");
  setEntry(secondFinance, "report.txt", { titles: { zh: "年度总结" } });
  assert.equal(execute("route", { text: "打开 财务/年度总结" }).status, "ambiguous");
  assert.equal(execute("resolve", { query: "财务/年度总结" }).status, "ambiguous");
  assert.equal(execute("route", { text: "财务/年度总结", dir: root }).status, "ambiguous");

  const opens = path.join(root, "opener");
  const lookalike = path.join(root, "lookalike");
  for (const [dir, title] of [[opens, "打开器"], [lookalike, "器"]]) {
    fs.mkdirSync(path.join(dir, "notes"), { recursive: true });
    setEntry(root, path.basename(dir), { titles: { zh: title } });
    setEntry(dir, "notes", { titles: { zh: "读取文档" } });
    fs.writeFileSync(path.join(dir, "notes", "guide.txt"), title);
    setEntry(path.join(dir, "notes"), "guide.txt", { titles: { zh: "编辑说明" } });
  }
  const qualified = "打开器/读取文档/编辑说明";
  const guide = path.join(opens, "notes", "guide.txt");
  assert.equal(execute("resolve", { query: qualified, dir: root }).matches[0].path, guide);
  assert.equal(execute("route", { text: "请打开 " + qualified, dir: root }).proof.path, guide);
  assert.equal(execute("resolve", { query: "打开器/不存在/编辑说明", dir: root }).status, "not_found");
  setEntry(root, "lookalike", { titles: { zh: "打开器" } });
  const parentCollision = execute("route", { text: qualified, dir: root, limit: 1 });
  assert.equal(parentCollision.status, "ambiguous");
  assert.equal(parentCollision.proof, null);
  setEntry(root, "lookalike", { titles: { zh: "器" } });
  fs.renameSync(opens, path.join(root, "opener-moved"));
  assert.equal(execute("resolve", { query: qualified, dir: root }).status, "stale");

  const missing = routeExpression(entries, "打开不存在的项目");
  assert.equal(missing.status, "not_found");

  fs.renameSync(report, path.join(root, "renamed.txt"));
  const searchResults = execute("find", { query: "总结", limit: 1 }).matches;
  assert.equal(searchResults[0].path, other, "a missing higher score must not hide a valid result");
  const stale = routeExpression(execute("snapshot", { refresh: true }).entries, "打开 Annual Report");
  assert.equal(stale.status, "stale");
  assert.equal(stale.proof, null);
  assert.equal(execute("verify", { proof: routed.proof }).verified, false, "moved target must invalidate an old proof");
  const missingExact = execute("resolve", { query: "Annual Report.txt" });
  assert.equal(missingExact.status, "stale");
  assert.equal(missingExact.matches[0].exists, false);
  fs.writeFileSync(report, "replacement", { flag: "wx" });
  assert.equal(execute("verify", { proof: routed.proof }).path, null, "a replacement must not inherit the original proof");

  const custom = execute("sign", { path: other, signature: "另一个用途", titles: { "自定义语言": "季度材料" } });
  assert.equal(custom.titles["自定义语言"], "季度材料");
  assert.throws(() => execute("sign", { path: other, signature: "bad", titles: { "坏=键": "x" } }), /语言标记/);

  const loaded = context(root);
  assert.ok(loaded.languages.includes("我的语言"));
  assert.ok(loaded.languages.includes("自定义语言"));

  const probe = {
    schemaVersion: "semantipath.harness-probe.v1", mode: "resolve-first",
    requiresResolveBeforeOpen: true, adapters: { transparent: [], resolveFirst: ["codebuddy-cli"] },
    harnesses: [{ id: "codebuddy-cli", name: "CodeBuddy Code CLI", integration: "pre-tool-hook",
      adapterState: "available", transparentPathMapping: false, recommended: "resolve-first" }],
    notes: [], workspace: root,
  };
  const plan = adaptHarness(root, { probe });
  assert.equal(plan.format, "agents");
  assert.equal(plan.file, path.join(root, "AGENTS.md"));
  assert.deepEqual(plan.shims, []);
  assert.equal(plan.action, "hook-recommended");
  assert.equal(plan.virtualNamesDefault, true);
  assert.equal(plan.naturalLanguageRoute, true);
  assert.ok(plan.content.includes("> virtualNamesDefault: true"));
  assert.ok(plan.content.includes("sp_route"));

  const file = path.join(root, "AGENTS.md");
  mount(root, { probe });
  assert.ok(fs.readFileSync(file, "utf8").includes("sp_route"));

  const shimHarness = (id, name) => ({ id, name, integration: "project-config",
    adapterState: "none", transparentPathMapping: false, recommended: "resolve-first" });
  const multiProbe = { ...probe, harnesses: [...probe.harnesses,
    shimHarness("claude-code", "Claude Code"), shimHarness("copilot", "GitHub Copilot"), shimHarness("cursor", "Cursor")] };
  const multiPlan = adaptHarness(root, { probe: multiProbe });
  assert.equal(multiPlan.file, path.join(root, "AGENTS.md"));
  assert.deepEqual(multiPlan.shims.map(item => item.format), ["claude", "copilot", "cursor"]);
  assert.equal(multiPlan.shims.every(item => !item.current), true);
  const applied = applyHarnessAdaptation(root, { probe: multiProbe });
  assert.equal(applied.written, true);
  const shimFiles = [
    path.join(root, "CLAUDE.md"),
    path.join(root, ".github", "copilot-instructions.md"),
    path.join(root, ".cursor", "rules", "semantipath.mdc"),
  ];
  for (const shim of shimFiles) {
    const text = fs.readFileSync(shim, "utf8");
    assert.ok(text.includes("AGENTS.md"), shim + " must point to the canonical file");
    assert.ok(!text.includes("manifestHash"), shim + " must not duplicate the full instruction block");
  }
  const rescan = adaptHarness(root, { probe: multiProbe });
  assert.equal(rescan.current, true);
  assert.equal(rescan.shims.every(item => item.current), true);

  // Activity log: route and verify leave an append-only trace, no file bodies.
  const activity = execute("activity", { tail: 10 });
  assert.ok(activity.entries.length >= 2, "route and verify must both be recorded");
  const routeTrace = activity.entries.filter(item => item.op === "route").at(-1);
  assert.equal(routeTrace.status, "resolved");
  assert.equal(routeTrace.caller, "cli", "CLI calls are labelled cli by default");
  const logFile = path.join(process.env.SEMANTIPATH_HOME, "activity.log");
  const logText = fs.readFileSync(logFile, "utf8");
  assert.ok(!logText.includes("replacement"), "activity log must not contain file contents");
  process.env.SEMANTIPATH_ACTIVITY_LOG = "0";
  const beforeDisabled = fs.readFileSync(logFile, "utf8");
  execute("route", { text: "年度总结" });
  assert.equal(fs.readFileSync(logFile, "utf8"), beforeDisabled, "log can be disabled");
  delete process.env.SEMANTIPATH_ACTIVITY_LOG;
  assert.equal(readActivity(Number("abc")).length, Math.min(20, execute("activity", { tail: 1000 }).entries.length),
    "a non-numeric tail must fall back instead of dumping the whole log");
  assert.equal(readActivity(1).length, 1);
  assert.equal(execute("activityClear", {}).ok, true);
  assert.equal(execute("activity", { tail: 5 }).entries.length, 0, "clearing must empty the trace");

  // A bad limit must fail loudly: silently clamping would report a unique hit as not_found.
  assert.throws(() => execute("route", { text: "年度报告", limit: 0 }), /limit/);
  assert.throws(() => execute("route", { text: "年度报告", limit: 99 }), /limit/);
  assert.throws(() => execute("find", { query: "报告", limit: 0 }), /limit/);
  assert.equal(routeExpression(entries, "年度报告", 0).status !== "not_found", true,
    "a direct caller passing limit 0 must still get a verdict, not a silent not_found");

  // A proof whose path is lexically inside a registered root must still be refused
  // when a junction makes it resolve outside every registered root.
  const escaped = fs.mkdtempSync(path.join(os.tmpdir(), "sp-escape-"));
  fs.writeFileSync(path.join(escaped, "secret.txt"), "secret");
  setEntry(escaped, "secret.txt", { signature: "越界文件" });
  let linked = true;
  try { fs.symlinkSync(escaped, path.join(root, "escape-link"), process.platform === "win32" ? "junction" : "dir"); }
  catch { linked = false; }
  if (linked) {
    const record = JSON.parse(fs.readFileSync(path.join(escaped, ".alias.json"), "utf8")).entries["secret.txt"];
    const throughLink = path.join(root, "escape-link", "secret.txt");
    const smuggled = execute("verify", { proof: { path: throughLink, id: record.id, identity: record.identity,
      pathState: "valid", realName: "secret.txt" } });
    assert.equal(smuggled.verified, false, "a junction must not smuggle a target out of the registered roots");
    assert.equal(smuggled.path, null);
    assert.ok(smuggled.reasons.some(reason => reason.includes("已注册范围")));
    fs.rmSync(path.join(root, "escape-link"), { recursive: true, force: true });
  }
  fs.rmSync(escaped, { recursive: true, force: true });

  // A corrupt manifest must produce a verdict, not an exception.
  const unreadable = path.join(root, "unreadable");
  fs.mkdirSync(unreadable, { recursive: true });
  fs.writeFileSync(path.join(unreadable, "keep.txt"), "keep");
  setEntry(unreadable, "keep.txt", { signature: "保留项" });
  const keepRecord = JSON.parse(fs.readFileSync(path.join(unreadable, ".alias.json"), "utf8")).entries["keep.txt"];
  const keepProof = { path: path.join(unreadable, "keep.txt"), id: keepRecord.id, identity: keepRecord.identity,
    pathState: "valid", realName: "keep.txt" };
  assert.equal(execute("verify", { proof: keepProof }).verified, true);
  const unreadableManifest = path.join(unreadable, ".alias.json");
  clearHiddenOnWindows(unreadableManifest);
  fs.writeFileSync(unreadableManifest, "{ not json");
  const corrupt = execute("verify", { proof: keepProof });
  assert.equal(corrupt.status, "mismatch");
  assert.equal(corrupt.verified, false);
  assert.equal(corrupt.path, null);
  assert.ok(corrupt.reasons.some(reason => reason.includes("清单无法读取")));

  console.log("[route] PASS: natural-language routing, strict ambiguity, custom languages, canonical AGENTS and shims, activity log, physical scope and input validation");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
