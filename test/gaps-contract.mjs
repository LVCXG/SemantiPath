import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execute } from "../src/core/operations.js";
import { setEntry } from "../src/core/store.js";
import { previewCandidates } from "../src/core/candidates.js";

const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "sp-gaps-"));
const home = path.join(root, "control");
process.env.SEMANTIPATH_HOME = home;
try {
  const lib = path.join(root, "lib");
  const finance = path.join(lib, "finance");
  const unsignedDir = path.join(lib, "unsignedDir");
  for (const dir of [lib, finance, unsignedDir]) fs.mkdirSync(dir, { recursive: true });
  const write = (name, body = name) => {
    const file = path.join(lib, name);
    fs.writeFileSync(file, body);
    return file;
  };
  const report = write("report.txt", "SECRET_REPORT_BODY");
  const budget = write("budget.txt", "SECRET_BUDGET_BODY");
  const unsigned = write("unsigned.txt", "SECRET_UNSIGNED_BODY");
  fs.writeFileSync(path.join(finance, "summary.txt"), "SECRET_SUMMARY_BODY");
  fs.writeFileSync(path.join(unsignedDir, "child.txt"), "SECRET_CHILD_BODY");
  const deleted = write("deleted.txt");
  execute("init", { dir: lib });
  setEntry(lib, "report.txt", { signature: "年度报告", aliases: ["年度总结"],
    titles: { zh: "年度报告" }, purpose: "年度财务报表" });
  setEntry(lib, "budget.txt", { signature: "年度预算", aliases: ["Budget Plan"] });
  setEntry(finance, "summary.txt", { signature: "季度总结" });
  setEntry(lib, "deleted.txt", { signature: "已删除" });
  fs.rmSync(deleted);
  execute("snapshot", { refresh: true });

  const record = (values) => JSON.stringify(values);
  const logFile = path.join(home, "activity.log");
  const lines = [
    record({ ts: "2026-12-15T10:00:00.000Z", op: "route", caller: "mcp", text: "Budget", status: "not_found" }),
    record({ ts: "2026-12-15T11:00:00.000Z", op: "route", caller: "mcp", text: "budget", status: "not_found" }),
    record({ ts: "2026-12-15T09:00:00.000Z", op: "resolve", caller: "cli", text: "打开 年度报表", status: "not_found" }),
    record({ ts: "2026-12-15T10:00:00.000Z", op: "route", caller: "mcp", text: "预算", status: "ambiguous" }),
    record({ ts: "2026-12-15T10:00:00.000Z", op: "resolve", caller: "cli", text: "已删除", status: "stale" }),
    record({ ts: "2026-12-15T10:00:00.000Z", op: "route", caller: "mcp", text: "完全陌生词", status: "not_found" }),
    record({ ts: "2026-12-15T10:00:00.000Z", op: "route", caller: "mcp", text: "正常查询", status: "resolved" }),
    record({ ts: "2026-12-15T10:00:00.000Z", op: "verify", caller: "mcp", status: "mismatch" }),
    record({ ts: "2026-12-15T10:00:00.000Z", op: "preflight", caller: "mcp", text: "允许目标", status: "allow" }),
    record({ ts: "2026-12-15T10:00:00.000Z", op: "route", caller: "mcp", text: "   ", status: "not_found" }),
    "{broken json line",
    "",
  ];
  fs.writeFileSync(logFile, lines.join("\n") + "\n");
  // A rotated archive must still contribute without throwing.
  fs.writeFileSync(logFile + ".1", record({ ts: "2026-12-14T08:00:00.000Z", op: "route", caller: "mcp", text: "转储查询", status: "not_found" }) + "\n");

  const manifestBefore = fs.readFileSync(path.join(lib, ".alias.json"), "utf8");
  const report1 = execute("doctor", { dir: lib, scan: true, limit: 10 });
  assert.equal(report1.schemaVersion, "semantipath.doctor.v1");
  assert.equal(fs.readFileSync(path.join(lib, ".alias.json"), "utf8"), manifestBefore, "doctor gaps must stay read-only");
  const gaps = report1.gaps;
  assert.equal(gaps.schemaVersion, "semantipath.gaps.v1");
  assert.equal(gaps.totalFailures, 7, "rotated + current failure queries across route/resolve/plan only");
  assert.equal(gaps.distinctFailures, 6);
  // Deterministic order: count desc, lastAt desc, normalized asc.
  assert.deepEqual(gaps.failures.map(item => [item.normalized, item.count]), [
    ["budget", 2],
    ["完全陌生词", 1],
    ["已删除", 1],
    ["预算", 1],
    ["打开 年度报表", 1],
    ["转储查询", 1],
  ]);
  const budgetGroup = gaps.failures[0];
  assert.equal(budgetGroup.text, "Budget", "tie uses lexicographically smallest display text");
  assert.equal(budgetGroup.lastAt, "2026-12-15T11:00:00.000Z");
  assert.deepEqual(budgetGroup.statuses, { not_found: 2, ambiguous: 0, stale: 0 });
  assert.equal(budgetGroup.suggestion.action, "add-alias");
  assert.equal(budgetGroup.suggestion.path, budget);
  assert.equal(budgetGroup.candidates[0]?.path, budget);
  assert.equal(budgetGroup.candidates[0]?.matchedOn, "aliases");
  assert.match(budgetGroup.candidates[0]?.reason || "", /Budget Plan/);

  const aliasGroup = gaps.failures.find(item => item.text === "打开 年度报表");
  assert.equal(aliasGroup.suggestion.action, "add-alias");
  assert.equal(aliasGroup.suggestion.alias, "年度报表");
  assert.equal(aliasGroup.suggestion.path, report);
  assert.ok(aliasGroup.candidates.some(candidate => candidate.path === report && candidate.matchedOn === "signature"));
  assert.match(aliasGroup.candidates.find(candidate => candidate.path === report)?.reason || "", /词重叠|年度报告/);

  const ambiguousGroup = gaps.failures.find(item => item.text === "预算");
  assert.equal(ambiguousGroup.statuses.ambiguous, 1);
  assert.equal(ambiguousGroup.candidates[0]?.path, budget);

  const staleGroup = gaps.failures.find(item => item.text === "已删除");
  assert.equal(staleGroup.statuses.stale, 1);
  assert.equal(staleGroup.suggestion.path, path.join(lib, "deleted.txt"));

  const unknownGroup = gaps.failures.find(item => item.text === "完全陌生词");
  assert.equal(unknownGroup.candidates.length, 0);
  assert.equal(unknownGroup.suggestion.action, "create-signature");
  assert.ok(!JSON.stringify(gaps).includes("SECRET_"), "gaps report must not include file contents");

  // Coverage scan.
  const coverage = gaps.coverage;
  assert.equal(coverage.roots, 1);
  assert.equal(coverage.signed, 3, "report.txt, budget.txt, finance/summary.txt");
  assert.equal(coverage.unsigned, 4, "unsigned.txt, unsignedDir, finance, child.txt");
  assert.equal(coverage.scanned, 7);
  assert.equal(coverage.missing, 1);
  assert.equal(coverage.stale, 0);
  assert.equal(coverage.coveragePercent, 42.9);
  assert.equal(coverage.unsignedPercent, 57.1);
  assert.equal(coverage.truncated, false);
  assert.ok(coverage.unsignedSamples.some(sample => sample.path === unsigned && sample.suggestedSignature));
  assert.ok(coverage.unsignedSamples.every(sample => !("content" in sample)));

  // Candidate drafts are immediately reviewable through the existing flow.
  assert.ok(gaps.candidateCount >= 4);
  const preview = previewCandidates(gaps.candidateDocument);
  assert.equal(preview.readyCount, preview.total, "every generated suggestion must pass candidate preview: " +
    JSON.stringify(preview.items.filter(item => item.status !== "ready").map(item => [item.path, item.reason])));
  const reportDraft = preview.items.find(item => item.path === report);
  assert.ok(reportDraft?.aliases.includes("年度报表"));
  assert.equal(fs.readFileSync(path.join(lib, ".alias.json"), "utf8"), manifestBefore, "preview does not write");

  // Identical log + manifest produce byte-identical suggestions.
  const report2 = execute("doctor", { dir: lib, scan: true, limit: 10 });
  assert.equal(JSON.stringify(report2.gaps), JSON.stringify(gaps), "gap report must be deterministic");

  // Without --scan there is no coverage section; log-only failures still work.
  const noScan = execute("doctor", { dir: lib, limit: 3 });
  assert.equal("coverage" in noScan.gaps, false);
  assert.equal(noScan.gaps.failures.length, 3, "limit applies to the top-N list");

  // Import remains explicit: selecting a draft key saves only that reviewed item.
  const imported = execute("candidateImport", { document: gaps.candidateDocument, selectedKeys: [reportDraft.key] });
  assert.equal(imported.imported, 1);
  const saved = JSON.parse(fs.readFileSync(path.join(lib, ".alias.json"), "utf8"));
  assert.ok(saved.entries["report.txt"].aliases.includes("年度报表"));
  assert.equal(saved.entries["report.txt"].signature, "年度报告");
  assert.deepEqual(saved.entries["report.txt"].titles, { zh: "年度报告" });

  // Empty / missing logs are safe and produce no failures.
  fs.rmSync(logFile, { force: true });
  fs.rmSync(logFile + ".1", { force: true });
  const empty = execute("doctor", { dir: lib });
  assert.deepEqual(empty.gaps.failures, []);
  assert.equal(empty.gaps.totalFailures, 0);
  assert.deepEqual(empty.gaps.candidateDocument.candidates, []);
  assert.throws(() => execute("doctor", { dir: lib, limit: 0 }), /limit/);
  console.log("[gaps] PASS: failure aggregation, deterministic suggestions, coverage scan, explicit candidate import");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
