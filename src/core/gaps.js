import fs from "node:fs";
import path from "node:path";
import { readAllActivity } from "./activity.js";
import { collectMaterial, proposeEntrySignature } from "./scan.js";
import { listEntries } from "./store.js";
import { displayText, searchKey, CONTROL_CHARS } from "./text.js";
import { virtualPathPart } from "./router.js";
import { SKIP_DIRS } from "./util.js";

/**
 * Read-only "living signatures" report.
 *
 * Failure queries from activity.log and optional coverage scans are turned into
 * deterministic, human-reviewable suggestions and candidate-draft JSON. Nothing
 * here writes a manifest or renames a file; imports still go through the normal
 * candidate review/confirmation flow.
 */

const GAPS_SCHEMA = "semantipath.gaps.v1";
const FAILURE_STATUSES = new Set(["not_found", "ambiguous", "stale"]);
const FAILURE_OPS = new Set(["route", "resolve", "plan"]);
const DEFAULT_LIMIT = 20;
const MAX_CANDIDATES = 5;
const MAX_SCAN_ITEMS = 5000;
const MAX_SCAN_DEPTH = 8;
const MAX_SAMPLES = 30;
const MAX_DRAFTS = 60;
const MAP_INTERNAL = /^(?:desktop\.ini|\.alias\.json(?:\.v0-backup)?|\.\.alias\.json\.[a-f0-9-]{36}\.tmp)$/i;
const RESERVED_NAME = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
const FIELD_ORDER = { signature: 0, titles: 1, aliases: 2, purpose: 3 };

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cleanAlias(text) {
  const value = displayText(virtualPathPart(displayText(text)));
  if (!value || CONTROL_CHARS.test(value) || /[<>:"/\\|?*]/.test(value)) return null;
  if (value === "." || value === ".." || /[. ]$/.test(value) || RESERVED_NAME.test(value)) return null;
  return value;
}

function tokensOf(value) {
  const key = searchKey(value);
  const words = key.split(/[\s\p{P}\p{S}]+/u).filter(token => token.length >= 2);
  const grams = [];
  for (const run of key.match(/[\u3400-\u9fff]+/g) || [])
    if (run.length >= 2) for (let index = 0; index < run.length - 1; index++) grams.push(run.slice(index, index + 2));
  return new Set([...words, ...grams]);
}

function describeMatch(failureKey, field, value) {
  const key = searchKey(value);
  if (!key) return null;
  let score = 0;
  let reason = "";
  if (key === failureKey) { score = 120 + Math.min(key.length, 20); reason = `与${field}「${value}」完全一致`; }
  else if (failureKey.includes(key) && key.length >= 2) { score = 80 + Math.min(key.length, 20); reason = `失败查询包含${field}「${value}」`; }
  else if (key.includes(failureKey) && failureKey.length >= 2) { score = 60 + Math.min(failureKey.length, 20); reason = `${field}「${value}」包含失败查询词`; }
  else {
    const left = tokensOf(failureKey), right = tokensOf(key);
    const overlap = [...left].filter(token => right.has(token));
    if (!overlap.length) return null;
    score = 30 + Math.min(overlap.length, 5) * 4;
    reason = `词重叠（${overlap.slice(0, 4).join("、")}）：${field}「${value}」`;
  }
  return { score, reason, field, value };
}

function fieldsOf(entry) {
  const fields = [];
  if (typeof entry.signature === "string" && entry.signature) fields.push({ field: "signature", value: entry.signature });
  for (const [language, value] of Object.entries(entry.titles || {}).sort(([a], [b]) => compare(a, b)))
    if (typeof value === "string" && value) fields.push({ field: "titles", value });
  for (const value of entry.aliases || [])
    if (typeof value === "string" && value) fields.push({ field: "aliases", value });
  if (typeof entry.purpose === "string" && entry.purpose) fields.push({ field: "purpose", value: entry.purpose });
  return fields;
}

function candidatesFor(failureKey, allEntries) {
  const scored = [];
  for (const entry of allEntries) {
    let best = null;
    for (const { field, value } of fieldsOf(entry)) {
      const match = describeMatch(failureKey, field, value);
      if (!match) continue;
      if (!best || match.score > best.score ||
          match.score === best.score && (FIELD_ORDER[field] - FIELD_ORDER[best.field] || compare(match.value, best.value)) < 0)
        best = match;
    }
    if (!best) continue;
    scored.push({
      path: entry.path,
      name: entry.name,
      id: entry.id || null,
      signature: entry.signature || "",
      titles: entry.titles || {},
      aliases: entry.aliases || [],
      ...(entry.purpose ? { purpose: entry.purpose } : {}),
      pathState: entry.pathState,
      matchedOn: best.field,
      matchedValue: best.value,
      score: best.score,
      reason: best.reason,
    });
  }
  return scored.sort((a, b) => b.score - a.score || compare(a.path, b.path) ||
    FIELD_ORDER[a.matchedOn] - FIELD_ORDER[b.matchedOn] || compare(a.matchedValue, b.matchedValue))
    .slice(0, MAX_CANDIDATES);
}

function aggregateFailures(activity, limit) {
  const groups = new Map();
  let totalEvents = 0;
  for (const item of activity) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    if (!FAILURE_OPS.has(item.op) || !FAILURE_STATUSES.has(item.status)) continue;
    if (typeof item.text !== "string") continue;
    const text = displayText(item.text);
    const normalized = searchKey(text);
    if (!normalized) continue;
    let group = groups.get(normalized);
    if (!group) {
      group = { normalized, texts: new Map(), count: 0, lastAt: "", statuses: { not_found: 0, ambiguous: 0, stale: 0 } };
      groups.set(normalized, group);
    }
    totalEvents++;
    group.count++;
    group.texts.set(text, (group.texts.get(text) || 0) + 1);
    group.statuses[item.status]++;
    if (typeof item.ts === "string" && /^\d{4}-\d{2}-\d{2}T/.test(item.ts) && item.ts > group.lastAt) group.lastAt = item.ts;
  }
  const ordered = [...groups.values()].map(group => ({
    ...group,
    text: [...group.texts.entries()].sort((a, b) => b[1] - a[1] || compare(a[0], b[0]))[0][0],
  })).sort((a, b) => b.count - a.count || compare(b.lastAt, a.lastAt) || compare(a.normalized, b.normalized));
  return { totalEvents, distinct: ordered.length, top: ordered.slice(0, limit) };
}

function draftForEntry(entry, alias) {
  try {
    if (!fs.existsSync(entry.path)) return null;
    const material = collectMaterial(entry.path);
    if (!material.identity || !material.materialHash) return null;
    const aliases = [...new Set([...(entry.aliases || []), alias])];
    return {
      path: entry.path,
      expectedIdentity: material.identity,
      expectedMaterialHash: material.materialHash,
      ...(entry.id ? { expectedId: entry.id } : {}),
      aliases,
    };
  } catch { return null; }
}

function draftForUnsigned(sample) {
  if (!sample.suggestedSignature || !fs.existsSync(sample.path)) return null;
  try {
    const material = collectMaterial(sample.path);
    if (!material.identity || !material.materialHash) return null;
    return {
      path: sample.path,
      expectedIdentity: material.identity,
      expectedMaterialHash: material.materialHash,
      signature: sample.suggestedSignature,
    };
  } catch { return null; }
}

/**
 * Coverage scan over actual directory entries vs manifest records.
 * Skips the same system/hidden directories the resolver ignores, bounds work and
 * returns deterministic samples. Only metadata is inspected; file contents are
 * never read into the report.
 */
export function scanCoverage(roots) {
  const coverage = { roots: roots.length, scanned: 0, signed: 0, unsigned: 0, stale: 0,
    missing: 0, unverified: 0, coveragePercent: 100, unsignedPercent: 0,
    truncated: false, unsignedSamples: [] };
  const visited = new Set();
  for (const root of roots) {
    const base = path.resolve(root);
    if (!fs.existsSync(base) || !fs.statSync(base).isDirectory()) continue;
    const stack = [{ dir: base, depth: 0 }];
    while (stack.length) {
      const { dir, depth } = stack.pop();
      const key = dir.toLowerCase();
      if (visited.has(key)) continue;
      visited.add(key);
      let manifest = new Map();
      try {
        for (const entry of listEntries(dir)) {
          manifest.set(entry.name, entry);
          if (entry.pathState === "stale") coverage.stale++;
          else if (entry.pathState === "missing") coverage.missing++;
          else if (entry.pathState === "unverified") coverage.unverified++;
        }
      } catch { /* broken manifest: count its directory items as unsigned */ }
      let items;
      try { items = fs.readdirSync(dir, { withFileTypes: true }); }
      catch { continue; }
      items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      for (const item of items) {
        if (MAP_INTERNAL.test(item.name) || item.name.startsWith(".")) continue;
        const isDirectory = item.isDirectory();
        if (isDirectory && SKIP_DIRS.has(item.name)) continue;
        if (coverage.scanned >= MAX_SCAN_ITEMS) { coverage.truncated = true; break; }
        const entry = manifest.get(item.name);
        const signed = Boolean(entry && (entry.signature || Object.keys(entry.titles || {}).length || (entry.aliases || []).length));
        coverage.scanned++;
        if (signed) coverage.signed++;
        else {
          coverage.unsigned++;
          if (coverage.unsignedSamples.length < MAX_SAMPLES) {
            const full = path.join(dir, item.name);
            let suggestion = null;
            try { suggestion = proposeEntrySignature(full); } catch { /* skip suggestion, keep sample */ }
            coverage.unsignedSamples.push({
              path: full, name: item.name, kind: isDirectory ? "directory" : "file",
              suggestedSignature: suggestion?.signature || "", basis: suggestion?.basis || null,
            });
          }
        }
        if (isDirectory) {
          if (depth >= MAX_SCAN_DEPTH) coverage.truncated = true;
          else stack.push({ dir: path.join(dir, item.name), depth: depth + 1 });
        }
      }
    }
  }
  coverage.coveragePercent = coverage.scanned ? Math.round(coverage.signed * 1000 / coverage.scanned) / 10 : 100;
  coverage.unsignedPercent = coverage.scanned ? Math.round(coverage.unsigned * 1000 / coverage.scanned) / 10 : 0;
  return coverage;
}

export function buildGapReport(allEntries, options = {}) {
  const limit = options.limit ?? DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error("gaps limit 须为 1–50 的整数");
  const aggregated = aggregateFailures(readAllActivity(), limit);
  const candidates = [];
  const seenDraft = new Set();
  const addDraft = draft => {
    if (!draft || candidates.length >= MAX_DRAFTS) return;
    const key = draft.path.toLowerCase();
    if (seenDraft.has(key)) return;
    seenDraft.add(key);
    candidates.push(draft);
  };
  const failures = aggregated.top.map(group => {
    const matches = candidatesFor(group.normalized, allEntries);
    const best = matches[0] || null;
    const alias = cleanAlias(group.text);
    let suggestion;
    if (!best) {
      suggestion = {
        action: "create-signature",
        ...(alias ? { alias } : {}),
        detail: `未匹配到现有条目：为「${alias ?? group.text}」新建签名（sp propose / sp sign；不会自动写入）`,
      };
    } else if (best.matchedOn === "purpose") {
      suggestion = {
        action: "add-purpose",
        path: best.path,
        detail: `「${group.text}」出现在用途中：补写/澄清 ${best.path} 的用途，并考虑增加别名「${alias ?? group.text}」`,
      };
    } else {
      const already = best.aliases.some(value => searchKey(value) === searchKey(alias || ""));
      suggestion = {
        action: "add-alias",
        path: best.path,
        ...(alias ? { alias } : {}),
        detail: alias
          ? (already ? `${best.path} 已有别名「${alias}」，失败可能来自歧义/失效：核对候选并区分名称`
            : `给 ${best.path} 增加别名「${alias}」（需在候选审核中确认）`)
          : `核对 ${best.path} 是否应覆盖「${group.text}」`,
      };
      if (alias && !already && best.pathState === "valid" && best.matchedOn !== "purpose")
        addDraft(draftForEntry(best, alias));
    }
    return {
      text: group.text,
      normalized: group.normalized,
      count: group.count,
      lastAt: group.lastAt || null,
      statuses: group.statuses,
      candidates: matches,
      suggestion,
    };
  });
  const report = {
    schemaVersion: GAPS_SCHEMA,
    totalFailures: aggregated.totalEvents,
    distinctFailures: aggregated.distinct,
    failures,
  };
  if (options.coverage) {
    report.coverage = options.coverage;
    for (const sample of options.coverage.unsignedSamples || []) addDraft(draftForUnsigned(sample));
  }
  report.candidateDocument = { candidates };
  report.candidateCount = candidates.length;
  return report;
}
