import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execute } from "../src/core/operations.js";
import { setEntry, setEntries } from "../src/core/store.js";
import { agentRuleText, context } from "../src/core/mount.js";
import { HARNESS_RULES } from "../src/adapters/harness-probe.js";

const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "sp-context-map-"));
process.env.SEMANTIPATH_HOME = path.join(root, "control");
try {
  const lib = path.join(root, "lib");
  const finance = path.join(lib, "finance");
  const sub = path.join(finance, "sub");
  const extra = path.join(lib, "extra");
  for (const dir of [lib, finance, sub, extra]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(lib, "report.txt"), "SECRET_BODY_REPORT");
  fs.writeFileSync(path.join(lib, "unsigned.txt"), "SECRET_BODY_UNSIGNED");
  fs.writeFileSync(path.join(finance, "summary.txt"), "SECRET_BODY_SUMMARY");
  fs.writeFileSync(path.join(sub, "deep.txt"), "SECRET_BODY_DEEP");
  fs.writeFileSync(path.join(extra, "inner.txt"), "SECRET_BODY_INNER");
  execute("init", { dir: lib });
  setEntry(lib, "report.txt", { signature: "年度报告", aliases: ["年度总结"],
    titles: { zh: "年度报告", en: "Annual Report" }, purpose: "年度报告用途" });
  setEntry(lib, "finance", { signature: "财务", titles: { zh: "财务" } });
  setEntry(finance, "summary.txt", { signature: "季度总结", purpose: "季度报告用途" });
  setEntry(finance, "sub", { signature: "子目录" });
  setEntry(sub, "deep.txt", { signature: "深层文件" });
  execute("snapshot", { refresh: true });

  // depth 0 keeps the exact public shape used by existing callers.
  const flat = execute("context", { dir: lib });
  assert.equal(flat.schemaVersion, "semantipath.agent.v1");
  assert.ok(Array.isArray(flat.entries));
  assert.equal("tree" in flat, false, "default context must not add tree fields");
  assert.equal("depth" in flat, false);
  assert.equal("truncated" in flat, false);
  assert.equal(context(lib).schemaVersion, flat.schemaVersion);

  const depth1 = execute("context", { dir: lib, depth: 1 });
  assert.equal(depth1.depth, 1);
  assert.equal(depth1.truncated, false);
  assert.equal("entries" in depth1, false, "depth > 0 returns the bounded tree instead of the flat list");
  const top = new Map(depth1.tree.map(node => [node.name, node]));
  assert.deepEqual([...top.keys()], ["extra", "finance", "report.txt"], "deterministic numeric name order");
  const report = top.get("report.txt");
  assert.equal(report.kind, "file");
  assert.equal(report.signature, "年度报告");
  assert.equal(report.purpose, "年度报告用途");
  assert.deepEqual(report.aliases, ["年度总结"]);
  assert.equal(report.pathState, "valid");
  assert.equal("children" in report, false);
  const financeNode = top.get("finance");
  assert.equal(financeNode.kind, "directory");
  assert.equal(financeNode.signature, "财务");
  assert.equal(financeNode.childCount, 2, "signed file summary.txt plus signed subdirectory sub");
  assert.equal("children" in financeNode, false, "depth 1 stops at root children");
  const extraNode = top.get("extra");
  assert.equal(extraNode.kind, "directory");
  assert.equal(extraNode.signature, "", "unsigned directories are listed as placeholders");
  assert.equal(extraNode.childCount, 1);
  assert.equal(top.has("unsigned.txt"), false, "unsigned files stay out of the signature map");
  assert.ok(!JSON.stringify(depth1).includes("SECRET_BODY"), "context map must not read file bodies");

  const depth2 = execute("context", { dir: lib, depth: 2 });
  assert.equal(depth2.depth, 2);
  assert.equal(depth2.truncated, false);
  const finance2 = depth2.tree.find(node => node.name === "finance");
  const childNames = finance2.children.map(node => node.name);
  assert.deepEqual(childNames, ["sub", "summary.txt"]);
  const summary = finance2.children.find(node => node.name === "summary.txt");
  assert.equal(summary.signature, "季度总结");
  assert.equal(summary.purpose, "季度报告用途");
  const subNode = finance2.children.find(node => node.name === "sub");
  assert.equal(subNode.childCount, 1);
  assert.equal("children" in subNode, false, "depth 2 does not expand grandchildren");
  assert.equal(depth2.nodeCount, depth2.tree.length + finance2.children.length);
  assert.ok(!JSON.stringify(depth2).includes("SECRET_BODY"));

  for (const bad of [3, -1, 1.5]) assert.throws(() => execute("context", { dir: lib, depth: bad }), /depth/);
  assert.throws(() => context(lib, { depth: "1" }), /depth/, "context itself rejects a non-numeric depth");

  // 200-node cap and truncation flag, deterministic ordering.
  const many = path.join(root, "many");
  fs.mkdirSync(many);
  const names = Array.from({ length: 210 }, (_, index) => `item-${String(index).padStart(3, "0")}.txt`);
  for (const name of names) fs.writeFileSync(path.join(many, name), "x");
  execute("init", { dir: many });
  setEntries(many, names.map(name => ({ name, entry: { signature: name } })));
  execute("snapshot", { refresh: true });
  const capped = execute("context", { dir: many, depth: 1 });
  assert.equal(capped.tree.length, 200, "project map is capped at 200 nodes");
  assert.equal(capped.nodeCount, 200);
  assert.equal(capped.truncated, true);
  assert.equal(capped.tree[0].name, names[0]);

  // Trigger hardening: canonical global rule and host extra stay in sync.
  const rule = agentRuleText();
  assert.match(rule, /即使 X 看似节目、人名、应用、网页或闲聊词/);
  assert.match(rule, /用户不需要说 MCP/);
  const copilot = HARNESS_RULES.find(rule => rule.id === "copilot");
  assert.equal(copilot?.pairing?.extra?.deferTools, "never");
  for (const host of HARNESS_RULES) {
    if (host.id === "copilot") continue;
    assert.equal(host.pairing?.extra?.deferTools, undefined, host.id + " must not guess undeclared deferral fields");
  }
  console.log("[context-map] PASS: depth 0 unchanged, depth 1/2 tree, 200-node cap, no bodies, trigger rule");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
