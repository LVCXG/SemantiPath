import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { execute } from "../src/core/operations.js";
import { setEntry } from "../src/core/store.js";
import { readAllActivity } from "../src/core/activity.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, "..", "src", "cli", "index.js");
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "sp-preflight-"));
const home = path.join(root, "control");
process.env.SEMANTIPATH_HOME = home;
try {
  const lib = path.join(root, "lib");
  const finance = path.join(lib, "finance");
  const outside = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "sp-preflight-out-"));
  for (const dir of [lib, finance, outside]) fs.mkdirSync(dir, { recursive: true });
  const report = path.join(lib, "report.txt");
  const unsigned = path.join(lib, "unsigned.txt");
  const stale = path.join(lib, "old.txt");
  fs.writeFileSync(report, "SECRET_REPORT");
  fs.writeFileSync(unsigned, "SECRET_UNSIGNED");
  fs.writeFileSync(stale, "old object");
  fs.writeFileSync(path.join(lib, "dupe-a.txt"), "a");
  fs.writeFileSync(path.join(lib, "dupe-b.txt"), "b");
  fs.writeFileSync(path.join(finance, "summary.txt"), "summary");
  const secret = path.join(outside, "secret.txt");
  fs.writeFileSync(secret, "SECRET_OUTSIDE");
  execute("init", { dir: lib });
  execute("init", { dir: finance });
  setEntry(lib, "report.txt", { signature: "年度报告", aliases: ["年度总结"], purpose: "只读核对", titles: { zh: "年度报告" } });
  setEntry(lib, "dupe-a.txt", { signature: "重复名" });
  setEntry(lib, "dupe-b.txt", { signature: "重复名" });
  setEntry(lib, "old.txt", { signature: "旧文件" });
  setEntry(lib, "finance", { signature: "财务", titles: { zh: "财务" } });
  setEntry(finance, "summary.txt", { signature: "季度总结" });
  // Make old.txt stale by moving it away and putting a different object at the old path.
  fs.renameSync(stale, path.join(lib, "old-moved.txt"));
  fs.writeFileSync(stale, "different object");
  execute("snapshot", { refresh: true });

  const boundary = (result) => {
    assert.equal(result.schemaVersion, "semantipath.preflight.v1");
    assert.match(result.boundary, /目标核对/);
    assert.match(result.boundary, /不是安全沙箱/);
    assert.match(result.boundary, /不拦截执行层错误/);
  };
  const deny = (result, pattern) => {
    boundary(result);
    assert.equal(result.verdict, "block", JSON.stringify(result));
    assert.equal(result.resolved, undefined);
    assert.ok(result.reasons.length > 0);
    assert.ok(result.reasons.some(reason => pattern.test(reason)), JSON.stringify(result.reasons));
    assert.ok(!JSON.stringify(result).includes("SECRET_"), "preflight must never return bodies");
  };

  // Allow matrix: virtual reference and absolute path, all four action labels.
  for (const action of ["read", "write", "delete", "rename"]) {
    const virtual = execute("preflight", { action, target: "打开 年度报告", caller: "mcp", intent: "人工核对" });
    boundary(virtual);
    assert.equal(virtual.verdict, "allow");
    assert.deepEqual(virtual.reasons, []);
    assert.equal(virtual.action, action);
    assert.equal(virtual.intent, "人工核对");
    assert.equal(virtual.resolved.path, report);
    assert.equal(virtual.resolved.signature, "年度报告");
    assert.equal(virtual.resolved.purpose, "只读核对");
    assert.equal(virtual.resolved.pathState, "valid");
    assert.equal(virtual.resolved.proof.pathState, "valid");
    const absolute = execute("preflight", { action, target: report });
    assert.equal(absolute.verdict, "allow");
    assert.equal(absolute.resolved.path, report);
    assert.equal(absolute.resolved.matchedBy, "path");
  }
  const scopedAllow = execute("preflight", { action: "read", target: "打开 财务/季度总结" });
  assert.equal(scopedAllow.verdict, "allow");
  assert.equal(scopedAllow.resolved.path, path.join(finance, "summary.txt"));
  assert.ok(!JSON.stringify(scopedAllow).includes("SECRET_"));
  const scopedByDir = execute("preflight", { action: "read", target: "季度总结", dir: finance });
  assert.equal(scopedByDir.verdict, "allow");

  // Block matrix: ambiguous, stale, not_found, unsigned absolute path, missing, out of scope.
  const ambiguous = execute("preflight", { action: "delete", target: "重复名" });
  deny(ambiguous, /歧义/);
  assert.equal(ambiguous.candidates.length, 2);
  assert.ok(ambiguous.candidates.every(candidate => candidate.path === path.join(lib, "dupe-a.txt") ||
    candidate.path === path.join(lib, "dupe-b.txt")));
  deny(execute("preflight", { action: "rename", target: "旧文件" }), /过期|身份/);
  deny(execute("preflight", { action: "rename", target: stale }), /过期|身份/);
  deny(execute("preflight", { action: "read", target: "完全不存在" }), /未找到/);
  deny(execute("preflight", { action: "write", target: unsigned }), /未签名/);
  deny(execute("preflight", { action: "read", target: path.join(lib, "missing.txt") }), /不存在/);
  deny(execute("preflight", { action: "read", target: secret }), /已注册范围/);
  deny(execute("preflight", { action: "write", target: secret, intent: "越界写" }), /已注册范围/);
  // Scope blocks: dir outside roots, abs path outside a narrower scope, name outside scope.
  deny(execute("preflight", { action: "read", target: "年度报告", dir: outside }), /查询范围/);
  deny(execute("preflight", { action: "read", target: report, dir: finance }), /已注册范围/);
  deny(execute("preflight", { action: "read", target: "年度报告", dir: finance }), /未找到/);
  if (process.platform === "win32") deny(execute("preflight", { action: "read", target: "\\\\server\\share\\x" }), /已注册范围/);

  // Input validation.
  assert.throws(() => execute("preflight", { action: "execute", target: "年度报告" }), /action/);
  assert.throws(() => execute("preflight", { action: "read", target: "  " }), /target/);
  assert.throws(() => execute("preflight", { action: "read", target: "年度报告", intent: "a\nb" }), /intent|单行/);
  assert.throws(() => execute("preflight", { action: "read", target: "年度报告", intent: "x".repeat(301) }), /300/);
  assert.throws(() => execute("preflight", { action: "read", target: "年度报告", dir: "" }), /dir/);

  // Preflight results are audited but never become failure-query suggestions.
  const activity = readAllActivity().filter(item => item.op === "preflight");
  assert.ok(activity.some(item => item.status === "allow" && item.path === report));
  assert.ok(activity.some(item => item.status === "block"));
  const doctor = execute("doctor", { dir: lib });
  assert.equal(doctor.gaps.failures.some(item => item.text === "重复名"), false,
    "preflight audit records must not pollute failure-query gaps");

  // CLI explicit call.
  const env = { ...process.env, SEMANTIPATH_HOME: home, SEMANTIPATH_APP: path.join(root, "not-built.exe") };
  const allowed = spawnSync(process.execPath, [cli, "preflight", "read", "打开 年度报告", "--intent", "检查"], { env, encoding: "utf8" });
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.match(allowed.stdout, /^allow\t/m);
  assert.ok(allowed.stdout.includes(report));
  assert.match(allowed.stdout, /目标核对/);
  assert.match(allowed.stdout, /不是安全沙箱/);
  assert.match(allowed.stdout, /不拦截执行层错误/);
  const blocked = spawnSync(process.execPath, [cli, "preflight", "delete", "重复名"], { env, encoding: "utf8" });
  assert.equal(blocked.status, 1);
  assert.match(blocked.stdout, /^block\t/m);
  assert.match(blocked.stdout, /歧义/);
  const json = spawnSync(process.execPath, [cli, "preflight", "read", report, "--json"], { env, encoding: "utf8" });
  assert.equal(json.status, 0, json.stderr);
  assert.equal(JSON.parse(json.stdout).verdict, "allow");

  fs.rmSync(outside, { recursive: true, force: true });
  console.log("[preflight] PASS: allow/block matrix, scope and identity checks, audit separation, CLI wording");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
