import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execute } from "../src/core/operations.js";
import { setEntry } from "../src/core/store.js";
import { readActivity } from "../src/core/activity.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "sp-plan-"));
process.env.SEMANTIPATH_HOME = path.join(root, "control");
try {
  const lib = path.join(root, "lib");
  const finance = path.join(lib, "finance");
  fs.mkdirSync(finance, { recursive: true });
  const report = path.join(lib, "report.txt");
  const summary = path.join(finance, "summary.txt");
  const unsigned = path.join(lib, "unsigned.txt");
  for (const [name, file] of [["report", report], ["summary", summary], ["unsigned", unsigned]]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, name + " body");
  }
  for (const name of ["dupe-a.txt", "dupe-b.txt", "gone.txt"])
    fs.writeFileSync(path.join(lib, name), name + " body");
  execute("init", { dir: lib });
  setEntry(lib, "report.txt", { signature: "年度报告", aliases: ["年度总结"],
    titles: { en: "Annual Report" }, purpose: "年度报告用途" });
  setEntry(lib, "finance", { signature: "财务", titles: { zh: "财务" } });
  setEntry(finance, "summary.txt", { signature: "季度总结", titles: { zh: "季度总结" } });
  setEntry(lib, "dupe-a.txt", { signature: "重复名" });
  setEntry(lib, "dupe-b.txt", { signature: "重复名" });
  setEntry(lib, "gone.txt", { signature: "已删除" });
  fs.rmSync(path.join(lib, "gone.txt"));
  execute("snapshot", { refresh: true });

  const plan = execute("plan", { caller: "cli", refs: [
    { text: "打开 年度报告" },
    { text: "财务/季度总结" },
    { text: "重复名" },
    { text: "已删除" },
    { text: "完全不存在" },
  ] });
  assert.equal(plan.schemaVersion, "semantipath.plan.v1");
  assert.equal(plan.items.length, 5);
  assert.deepEqual(plan.items.map(item => item.status), ["resolved", "resolved", "ambiguous", "stale", "not_found"]);
  assert.equal(plan.items[0].index, 0);
  assert.equal(plan.items[0].proof?.path, report);
  assert.equal(plan.items[0].proof?.pathState, "valid");
  assert.equal(plan.items[0].matches.length, 1);
  assert.equal(plan.items[1].proof?.path, summary);
  for (const item of plan.items.slice(2)) {
    assert.equal(item.proof, null, item.text + " must not carry a proof");
    if (item.status === "ambiguous") assert.equal(item.matches.length, 2);
    if (item.status === "not_found") assert.equal(item.matches.length, 0);
  }
  assert.ok(!JSON.stringify(plan).includes("report body"), "plan must not return file bodies");

  // dir scoping and per-ref override reuse route semantics.
  const scopedPlan = execute("plan", { dir: finance, refs: [{ text: "季度总结" }, { text: "年度报告" }] });
  assert.equal(scopedPlan.items[0].status, "resolved");
  assert.equal(scopedPlan.items[0].proof?.path, summary);
  assert.equal(scopedPlan.items[1].status, "not_found");
  const override = execute("plan", { dir: finance, refs: [{ text: "年度报告", dir: lib }] });
  assert.equal(override.items[0].proof?.path, report);

  // Input validation and unregistered scope.
  assert.throws(() => execute("plan", { refs: [] }), /1–20/);
  assert.throws(() => execute("plan", { refs: Array.from({ length: 21 }, (_, index) => ({ text: "项" + index })) }), /1–20/);
  assert.throws(() => execute("plan", { refs: [{ text: "   " }] }), /text/);
  assert.throws(() => execute("plan", { refs: [{ text: "年度报告", dir: "" }] }), /dir/);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "sp-plan-outside-"));
  fs.writeFileSync(path.join(outside, "secret.txt"), "secret");
  assert.throws(() => execute("plan", { refs: [{ text: "年度报告", dir: outside }] }), /已注册范围内/);
  assert.throws(() => execute("describe", { path: path.join(outside, "secret.txt") }), /已注册范围/);
  assert.throws(() => execute("describe", { path: "relative.txt" }), /绝对路径/);
  fs.rmSync(outside, { recursive: true, force: true });

  const described = execute("describe", { path: report });
  assert.equal(described.schemaVersion, "semantipath.describe.v1");
  assert.equal(described.signed, true);
  assert.equal(described.signature, "年度报告");
  assert.deepEqual(described.titles, { en: "Annual Report" });
  assert.deepEqual(described.aliases, ["年度总结"]);
  assert.equal(described.purpose, "年度报告用途");
  assert.equal(described.kind, "file");
  assert.equal(described.pathState, "valid");
  assert.ok(described.id);
  assert.ok(!JSON.stringify(described).includes("report body"), "describe must not return file bodies");
  const directory = execute("describe", { path: finance });
  assert.equal(directory.signed, true);
  assert.equal(directory.signature, "财务");
  assert.equal(directory.kind, "directory");
  const plain = execute("describe", { path: unsigned });
  assert.equal(plain.signed, false);
  assert.equal(plain.signature, undefined);
  const stale = execute("describe", { path: path.join(lib, "gone.txt") });
  assert.equal(stale.signed, true);
  assert.equal(stale.signature, "已删除");
  assert.equal(stale.pathState, "missing");
  const absent = execute("describe", { path: path.join(lib, "never-existed.txt") });
  assert.equal(absent.signed, false);

  // A junction pointing out of a registered root must be rejected.
  const escaped = fs.mkdtempSync(path.join(os.tmpdir(), "sp-plan-escape-"));
  fs.writeFileSync(path.join(escaped, "secret.txt"), "secret");
  setEntry(escaped, "secret.txt", { signature: "越界文件" });
  let linked = false;
  try {
    fs.symlinkSync(escaped, path.join(lib, "escape-link"), process.platform === "win32" ? "junction" : "dir");
    linked = true;
  } catch { /* junctions may be unavailable */ }
  if (linked) {
    assert.throws(() => execute("describe", { path: path.join(lib, "escape-link", "secret.txt") }), /已注册范围/);
    fs.rmSync(path.join(lib, "escape-link"), { recursive: true, force: true });
  }
  fs.rmSync(escaped, { recursive: true, force: true });

  assert.ok(readActivity(100).some(entry => entry.op === "plan" && entry.status === "not_found" && entry.text === "完全不存在"),
    "plan outcomes must be recorded in the activity log");
  console.log("[plan] PASS: batch compile, dir scope, ambiguity/stale blocking, reverse describe and activity");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
