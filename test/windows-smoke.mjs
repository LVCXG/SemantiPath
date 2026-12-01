import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { spawn, spawnSync } from "node:child_process";

const app = path.resolve(process.argv[2] || ".artifacts/app/SemantiPath.exe");
const root = fs.mkdtempSync(path.resolve(".artifacts/windows-qa-"));
const home = path.join(root, "home");
const tree = path.join(root, "library");
fs.mkdirSync(tree, { recursive: true });
process.env.SEMANTIPATH_HOME = home;
process.env.SEMANTIPATH_APP = app;
process.env.SEMANTIPATH_INSTANCE = "test-" + Math.random().toString(16).slice(2, 10);
const { callCore } = await import("../src/core/bridge.js");
async function waitForExit(pid) {
  const command = "$deadline=(Get-Date).AddSeconds(5); while ((Get-Process -Id " + pid +
    " -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 200 }; " +
    "if (Get-Process -Id " + pid + " -ErrorAction SilentlyContinue) { exit 1 }";
  const check = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command],
    { encoding: "utf8", windowsHide: true, timeout: 20000 });
  if (check.error) throw check.error;
  if (check.status === 0) return;
  if (check.status !== 1) throw new Error(check.stderr || "Could not inspect the SemantiPath process.");
  await callCore("shutdown");
  const retry = "$deadline=(Get-Date).AddSeconds(10); while ((Get-Process -Id " + pid +
    " -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 200 }; " +
    "if (Get-Process -Id " + pid + " -ErrorAction SilentlyContinue) { exit 1 }";
  const retried = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", retry],
    { encoding: "utf8", windowsHide: true, timeout: 15000 });
  if (retried.error) throw retried.error;
  if (retried.status !== 0) throw new Error(retried.stderr || "SemantiPath controller did not exit after recovery.");
}
const target = path.join(tree, "annual-report.txt");
fs.writeFileSync(target, "Original contents\n");
const hash = () => createHash("sha256").update(fs.readFileSync(target)).digest("hex");
const originalHash = hash();
let exited = false;
let passed = false;
try {
  console.log("[windows] Start controller through MCP/CLI bridge without enabling display");
  const initial = await callCore("status");
  assert.equal(initial.enabled, false);
  await callCore("sign", { path: target, signature: "年度报告用途说明", aliases: ["总结"], titles: { zh: "年度总结", en: "Annual Report" }, source: "user" });
  assert.equal((await callCore("resolve", { query: "年度总结" })).status, "resolved");
  assert.equal((await callCore("status")).count, 0);
  console.log("[windows] Enable native display and change language");
  let on = await callCore("on");
  assert.equal(on.items[0].status, "applied", JSON.stringify(on));
  assert.ok(on.items[0].displayName.includes("年度总结"));
  const samples = new Map();
  for (const ext of [".exe", ".pak", ".dll", ".dat", ".spunknown", ""]) {
    const file = path.join(tree, "original" + ext);
    const contents = [".exe", ".dll"].includes(ext)
      ? fs.readFileSync(ext === ".exe" ? app : path.join(path.dirname(app), "ResourceSeed.dll"))
      : Buffer.from("original file contents");
    fs.writeFileSync(file, contents);
    const signature = !ext ? "无扩展名" : ext === ".pak" ? "包" : "译" + ext;
    await callCore("sign", { path: file, signature });
    const resolved = await callCore("resolve", { query: signature });
    assert.equal(resolved.status, "resolved");
    assert.equal(resolved.matches[0].path, file);
    samples.set(file, { signature, contents });
  }
  const generalApply = await callCore("applyFolder", { dir: tree });
  for (const item of generalApply.items.filter(item => samples.has(item.path))) {
    assert.equal(item.status, "applied", JSON.stringify(item));
    const ext = path.extname(item.path);
    const signature = samples.get(item.path).signature;
    const label = ext && signature.endsWith(ext) ? signature.slice(0, -ext.length) : signature;
    assert.ok([label, label + ext].includes(item.displayName));
  }
  assert.equal(generalApply.items.filter(item => samples.has(item.path)).length, samples.size);
  const pending = await callCore("sign", { path: target, signature: "年度报告用途说明", titles: { zh: "新版年度总结", en: "Annual Report" } });
  assert.equal(pending.shellStatus, "pending");
  assert.equal((await callCore("status")).display.items.find(item => item.path === target).status, "pending");
  let lang = await callCore("language", { lang: "en" });
  const translated = lang.items.find(item => item.path === target);
  assert.equal(translated.status, "applied");
  assert.ok(translated.displayName.includes("Annual Report"));
  assert.equal(hash(), originalHash);
  console.log("[windows] Serialize concurrent writes and resolve duplicate titles");
  await Promise.all(Array.from({ length: 8 }, (_, i) => callCore("sign", { path: target, signature: "Report " + i, titles: { zh: "年度总结", en: "Annual Report" } })));
  const second = path.join(tree, "other.txt"); fs.writeFileSync(second, "other");
  await callCore("sign", { path: second, signature: "另一个总结", titles: { zh: "年度总结" } });
  assert.equal((await callCore("resolve", { query: "年度总结" })).status, "ambiguous");
  console.log("[windows] Restore preserves unrelated INI content");
  const ini = path.join(tree, "desktop.ini");
  const text = fs.readFileSync(ini);
  const utf16 = text[0] === 255 && text[1] === 254;
  // Clear only the test INI attributes through the app's native restore first.
  await callCore("off");
  fs.writeFileSync(ini, "[CustomSection]\r\nRetain=unchanged\r\n", "utf8");
  await callCore("on");
  const off = await callCore("off");
  assert.equal(off.success, true, JSON.stringify(off));
  for (const [file, { contents }] of samples) assert.ok(fs.readFileSync(file).equals(contents), file);
  assert.ok(fs.readFileSync(ini, "utf8").includes("Retain=unchanged"));
  assert.equal(hash(), originalHash);
  console.log("[windows] Apply and restore current directory without descending into child folders");
  const workspace = path.join(tree, "workspace");
  const nested = path.join(workspace, "nested");
  fs.mkdirSync(nested, { recursive: true });
  const note = path.join(workspace, "notes.txt");
  const nestedFile = path.join(nested, "secret.txt");
  fs.writeFileSync(note, "direct child");
  fs.writeFileSync(nestedFile, "nested child");
  await callCore("sign", { path: note, signature: "工作区说明", titles: { zh: "工作说明" } });
  await callCore("sign", { path: nested, signature: "子目录", titles: { zh: "嵌套目录" } });
  await callCore("sign", { path: nestedFile, signature: "深层私密文件" });
  const preview = await callCore("browse", { dir: workspace });
  assert.ok(!preview.entries.some(entry => entry.path === nestedFile));
  const folderApply = await callCore("applyFolder", { dir: workspace });
  assert.deepEqual(folderApply.items.map(item => item.path).sort(), [note, nested].sort());
  const folderRecovery = (await callCore("status")).recovery.map(entry => entry.path || entry.Path);
  assert.ok(folderRecovery.includes(note) && folderRecovery.includes(nested));
  assert.ok(!folderRecovery.includes(nestedFile));
  const scopedLanguage = await callCore("language", { lang: "zh" });
  assert.deepEqual(scopedLanguage.items.map(item => item.path).sort(), [note, nested].sort());
  assert.equal((await callCore("applyFolder", { dir: nested })).items[0].path, nestedFile);
  assert.equal((await callCore("restoreFolder", { dir: nested })).success, true);
  const afterChildRestore = await callCore("status");
  assert.ok(afterChildRestore.recovery.some(entry => (entry.path || entry.Path) === nested));
  assert.equal(afterChildRestore.display.items.find(item => item.path === nested).status, "applied");
  assert.equal((await callCore("restoreFolder", { dir: workspace })).success, true);
  assert.equal((await callCore("status")).recovery.length, 0);
  console.log("[windows] Round-trip a Chinese-named shortcut and preserve the original INI bytes");
  const shortcut = path.join(workspace, "实验.lnk");
  const shortcutScript = "$shell = New-Object -ComObject WScript.Shell; " +
    "$link = $shell.CreateShortcut($env:SP_TEST_SHORTCUT); $link.TargetPath = Join-Path $env:windir notepad.exe; $link.Save()";
  const created = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", shortcutScript],
    { env: { ...process.env, SP_TEST_SHORTCUT: shortcut }, encoding: "utf8", windowsHide: true, timeout: 10000 });
  assert.equal(created.status, 0, String(created.error || created.stderr));
  const scopeIni = path.join(workspace, "desktop.ini");
  const originalIni = Buffer.from("[Custom]\r\nKeep=原始设置\r\n");
  fs.writeFileSync(scopeIni, originalIni);
  const signed = await callCore("sign", { path: shortcut, signature: "虚拟名称" });
  assert.ok(fs.readFileSync(scopeIni).equals(originalIni));
  for (let i = 0; i < 2; i++) {
    const result = await callCore("applyFolder", { dir: workspace, ids: [signed.entry.id] });
    assert.equal(result.items[0].displayName, "虚拟名称", JSON.stringify(result));
    assert.equal(result.items[0].status, "applied");
  }
  assert.equal((await callCore("restoreFolder", { dir: workspace })).success, true);
  assert.ok(fs.readFileSync(scopeIni).equals(originalIni));
  assert.equal((await callCore("status")).recovery.length, 0);
  console.log("[windows] Rename follows object ID while display is disabled");
  const before = await callCore("resolve", { query: "Annual Report" });
  const moved = path.join(tree, "renamed-report.txt");
  fs.renameSync(target, moved);
  await callCore("sync");
  assert.equal((await callCore("resolve", { query: before.matches[0].id })).status, "stale", "read-only sync must not repair the manifest");
  await callCore("sync", { write: true });
  const after = await callCore("resolve", { query: before.matches[0].id });
  assert.equal(after.status, "resolved"); assert.equal(after.matches[0].path, moved);
  console.log("[windows] Exit restores and leaves startup disabled");
  await callCore("on");
  const stopped = await callCore("shutdown");
  assert.equal(stopped.success, true);
  exited = true;
  await delay(500);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, "tray.json"), "utf8")).displayOn, false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, "display-recovery.json"), "utf8")).entries.length, 0);
  const offline = await callCore("status");
  assert.equal(offline.enabled, false);
  assert.equal(offline.running, false, "status must not restart the app after exit");
  await callCore("find", { query: "Annual Report" });
  assert.equal((await callCore("status")).enabled, false, "a headless AI query must not restore displayOn intent");
  const endpoint = JSON.parse(fs.readFileSync(path.join(home, "endpoint.json"), "utf8"));
  assert.equal((await callCore("shutdown")).success, true);
  await waitForExit(endpoint.pid);
  passed = true;
  console.log("[windows] PASS");
} finally {
  if (!exited) {
    try { await callCore("shutdown"); exited = true; } catch (error) { console.error("Recovery required at " + home + ": " + error.message); }
  }
  fs.writeFileSync(path.join(root, "qa-result.json"), JSON.stringify({ passed, restored: exited, originalHash, app }, null, 2));
  if (passed && exited) {
    const artifacts = fs.realpathSync(path.resolve(".artifacts")) + path.sep;
    const resolved = fs.realpathSync(root);
    const journal = JSON.parse(fs.readFileSync(path.join(home, "display-recovery.json"), "utf8"));
    if (!resolved.startsWith(artifacts) || !path.basename(resolved).startsWith("windows-qa-") || journal.entries.length !== 0)
      throw new Error("Refusing to remove a fixture without verified recovery inside .artifacts.");
    fs.rmSync(resolved, { recursive: true, force: true });
    console.log("[windows] Isolated fixture removed after recovery verification.");
  } else console.log("[windows] Evidence retained for recovery: " + root);
}
