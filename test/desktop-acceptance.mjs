import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync, spawn } from "node:child_process";
import readline from "node:readline";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const probe = path.resolve(".artifacts/native-probe/DesktopProbe.exe");
const app = path.resolve(".artifacts/app/SemantiPath.exe");
const environment = JSON.parse(spawnSync(probe, ["info"], { encoding: "utf8", windowsHide: true }).stdout.trim());
const root = fs.mkdtempSync(path.resolve(".artifacts/desktop-qa-"));
const report = path.resolve("docs/desktop-acceptance.json");
process.env.SEMANTIPATH_HOME = path.join(root, "home");
process.env.SEMANTIPATH_APP = app;
process.env.SEMANTIPATH_INSTANCE = "test-" + randomUUID().slice(0, 8);
const { callCore } = await import("../src/core/bridge.js");
const token = randomUUID().slice(0, 8);
const folder = path.join(environment.desktop, "SemantiPathAcceptance_" + token);
const duplicate = folder + "_duplicate";
const ini = path.join(environment.desktop, "desktop.ini");
const beforeIni = fs.existsSync(ini) ? fs.readFileSync(ini) : null;
const aliasFile = path.join(environment.desktop, ".alias.json");
const beforeAlias = fs.existsSync(aliasFile) ? fs.readFileSync(aliasFile) : null;
const backupFile = aliasFile + ".v0-backup";
const backupExisted = fs.existsSync(backupFile);
if (beforeAlias) fs.writeFileSync(path.join(root, "desktop-alias.before.bin"), beforeAlias);
const observer = spawn(probe, ["watch"], { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
const observations = readline.createInterface({ input: observer.stdout })[Symbol.asyncIterator]();
assert.equal(JSON.parse((await observations.next()).value).ready, true);
async function observe(target, expected) {
  observer.stdin.write(JSON.stringify({ path: target, expected }) + "\n");
  return JSON.parse((await observations.next()).value);
}
const layoutTool = path.resolve(".artifacts/contracts/SemantiPath.Windows.Tests.exe");
const layoutObserver = spawn(layoutTool, ["watch-layout"], { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
const layouts = readline.createInterface({ input: layoutObserver.stdout })[Symbol.asyncIterator]();
assert.equal(JSON.parse((await layouts.next()).value).ready, true);
async function layout() {
  layoutObserver.stdin.write("{}\n");
  return JSON.parse((await layouts.next()).value);
}
const originalLayout = await layout();
fs.writeFileSync(path.join(root, "layout-before.json"), JSON.stringify(originalLayout));
function moved(before, after) {
  const points = new Map(after.items.map(item => [item.path.toLowerCase(), item]));
  return before.items.filter(item => {
    // Explorer can retain entries for test folders removed by an earlier run.
    // A missing Shell item with no backing filesystem object is stale cache, not a moved user icon.
    if (!fs.existsSync(item.path)) return false;
    const current = points.get(item.path.toLowerCase());
    return !current || current.x !== item.x || current.y !== item.y;
  }).length;
}
const results = [];
let failures = [];
const originalDesktopEntries = fs.readdirSync(environment.desktop).sort();
async function applyTestEntries(paths) {
  const listing = await callCore("list", { dir: environment.desktop });
  const ids = paths.map(target => {
    const entry = listing.entries.find(item => item.path === target);
    assert.ok(entry?.id, "Expected a stable ID for test entry " + target);
    return entry.id;
  });
  return callCore("applyFolder", { dir: environment.desktop, ids });
}
fs.mkdirSync(folder);
try {
  await callCore("sign", { path: folder, signature: "签名验收_" + token, titles: { zh: "验收中文_" + token, en: "Acceptance_" + token } });
  await applyTestEntries([folder]);
  assert.equal((await observe(folder, "验收中文_" + token)).found, true, "initial desktop display must become visible");
  for (let i = 0; i < 20; i++) {
    const text = (i % 2 ? "Name_" : "名字_") + token + "_" + i;
    const start = performance.now();
    await callCore("sign", { path: folder, signature: "专用验收样本", titles: { zh: text, en: text } });
    await applyTestEntries([folder]);
    const result = await observe(folder, text);
    const milliseconds = Math.round(performance.now() - start);
    results.push({ phase: "edit", index: i, milliseconds, found: result.found, pathUnchanged: result.path === folder,
      layoutMoved: moved(originalLayout, await layout()) });
    if (i % 5 === 4) console.log("[desktop] Edits observed: " + (i + 1));
  }
  fs.mkdirSync(duplicate);
  const commonLabel = "同名验收_" + token;
  for (const target of [folder, duplicate])
    await callCore("sign", { path: target, signature: "专用同名验收", titles: { zh: commonLabel, en: commonLabel } });
  await applyTestEntries([folder, duplicate]);
  const sameNames = await observe(folder, commonLabel);
  assert.equal(sameNames.count, 2, "both distinct objects must show the duplicate title");
  const activeLayout = await layout();
  for (let i = 0; i < 50; i++) {
    await callCore("off");
    const off = await observe(folder, path.basename(folder));
    const offMoved = moved(activeLayout, await layout());
    const on = await applyTestEntries([folder, duplicate]);
    const label = on.items.find(item => item.path === folder).displayName;
    const shown = await observe(folder, label);
    results.push({ phase: "cycle", index: i, restored: off.found, shown: shown.found,
      offMoved, onMoved: moved(activeLayout, await layout()) });
    if (i % 10 === 9) console.log("[desktop] Cycles observed: " + (i + 1));
  }
  await callCore("off");
  await callCore("sign", { path: folder, signature: "off-state watcher regression", titles: { zh: "关闭期间仅保存" } });
  await delay(1200);
  assert.equal((await observe(folder, path.basename(folder))).found, true,
    "saving a changed signature while off must not cause the watcher to reapply it");
  let stableOffReads = 0;
  for (let i = 0; i < 10; i++) {
    const visible = await observe(folder, path.basename(folder));
    assert.equal(visible.found, true, "disabled display must remain the real name");
    stableOffReads++;
    await callCore("find", { query: "专用验收样本" });
    await delay(500);
  }
  results.push({ phase: "off-stability", reads: stableOffReads, durationMs: 5000, restored: true });
  await callCore("shutdown");
  await delay(500);
  assert.equal((await observe(folder, path.basename(folder))).found, true, "exit must restore the visible name");
  assert.equal((await callCore("status")).running, false, "status after exit must not restart the process");
  results.push({ phase: "exit", restored: true, layoutMoved: moved(activeLayout, await layout()) });
} catch (error) {
  failures.push(error.stack);
} finally {
  try {
    const state = await callCore("status");
    if (state.count > 0) await callCore("off");
    await callCore("shutdown");
  } catch (error) { failures.push("Recovery: " + error.message); }
  await delay(500);
  // An empty, specifically created directory only; no recursive desktop deletion.
  if (path.dirname(folder) !== environment.desktop || !path.basename(folder).startsWith("SemantiPathAcceptance_" + token)) throw new Error("Unexpected cleanup target");
  fs.rmdirSync(folder);
  if (fs.existsSync(duplicate)) fs.rmdirSync(duplicate);
  observer.stdin.end();
  // Refuse to overwrite a manifest changed by another actor during this test.
  const live = JSON.parse(fs.readFileSync(aliasFile, "utf8"));
  delete live.entries[path.basename(folder)];
  delete live.entries[path.basename(duplicate)];
  const original = beforeAlias ? JSON.parse(beforeAlias) : { version: 0, entries: {} };
  assert.deepEqual(live, original, "Unrelated manifest edits detected; preserved backup for manual recovery.");
  if (beforeAlias) {
    const fd = fs.openSync(aliasFile, "r+");
    try { fs.writeFileSync(fd, beforeAlias); fs.ftruncateSync(fd, beforeAlias.length); } finally { fs.closeSync(fd); }
  } else fs.unlinkSync(aliasFile);
  if (!backupExisted && fs.existsSync(backupFile)) {
    assert.ok(beforeAlias && fs.readFileSync(backupFile).equals(beforeAlias));
    fs.unlinkSync(backupFile);
  }
}
const finalLayout = await layout();
const originalIconsMoved = moved(originalLayout, finalLayout);
if (originalIconsMoved) {
  const restore = spawnSync(layoutTool, ["restore-layout", path.join(root, "layout-before.json")], { encoding: "utf8", windowsHide: true });
  if (restore.status !== 0) failures.push("Layout recovery failed: " + restore.stderr);
}
layoutObserver.stdin.end();
const afterEnvironment = JSON.parse(spawnSync(probe, ["info"], { encoding: "utf8", windowsHide: true }).stdout.trim());
const edits = results.filter(item => item.phase === "edit");
const cycles = results.filter(item => item.phase === "cycle");
const afterIni = fs.existsSync(ini) ? fs.readFileSync(ini) : null;
const evidence = {
  testedAt: new Date().toISOString(), windowsBuild: environment.windowsBuild,
  explorerUnchanged: JSON.stringify(environment.explorer) === JSON.stringify(afterEnvironment.explorer),
  desktopAttributesRestored: environment.desktopAttributes === afterEnvironment.desktopAttributes,
  desktopEntriesRestored: JSON.stringify(originalDesktopEntries.filter(name => name !== path.basename(folder))) === JSON.stringify(fs.readdirSync(environment.desktop).sort()),
  desktopIniRestored: beforeIni === null ? afterIni === null : afterIni !== null && beforeIni.equals(afterIni),
  editsWithinOneSecond: edits.filter(item => item.found && item.pathUnchanged && item.milliseconds <= 1000).length,
  stableOffReads: results.find(item => item.phase === "off-stability")?.reads ?? 0,
  editCount: edits.length, successfulCycles: cycles.filter(item => item.restored && item.shown).length,
  cycles: cycles.length, results, failures,
  originalIconsMoved, layoutVerified: originalIconsMoved === 0 && results.every(item =>
    (item.layoutMoved ?? 0) === 0 && (item.offMoved ?? 0) === 0 && (item.onMoved ?? 0) === 0),
  autoArrangePreserved: finalLayout.autoArrange === originalLayout.autoArrange,
};
fs.writeFileSync(report, JSON.stringify(evidence, null, 2));
assert.equal(failures.length, 0, JSON.stringify(failures));
assert.ok(evidence.editsWithinOneSecond >= 19, JSON.stringify(evidence));
assert.equal(evidence.successfulCycles, 50);
assert.equal(evidence.stableOffReads, 10, "AI queries must not reapply labels after explicit off");
assert.equal(evidence.explorerUnchanged, true);
assert.equal(evidence.desktopEntriesRestored, true);
assert.equal(evidence.desktopIniRestored, true);
assert.equal(evidence.desktopAttributesRestored, true);
assert.equal(evidence.layoutVerified, true, "desktop coordinates must remain stable, including duplicate display names");
assert.equal(evidence.autoArrangePreserved, true);
console.log("[desktop] PASS " + JSON.stringify({ editsWithinOneSecond: evidence.editsWithinOneSecond, cycles: evidence.successfulCycles, restored: true, report }));
