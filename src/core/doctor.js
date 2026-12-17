import fs from "node:fs";
import path from "node:path";
import { ALIAS_FILE, SKIP_DIRS } from "./util.js";
import { loadConfig, listEntries, entryPathState } from "./store.js";
import { logicalNames } from "./find.js";
import { searchKey } from "./text.js";
import { buildGapReport, scanCoverage } from "./gaps.js";

/**
 * Read-only health check for signature manifests.
 * Reports findings and suggests commands; never modifies a manifest.
 */

const LEVEL = { error: "error", warning: "warning", info: "info" };
const MAX_DEPTH = 8;

function finding(level, kind, entry, detail, fix) {
  return { level, kind, path: entry?.path ?? null, name: entry?.name ?? null, detail, fix: fix ?? null };
}

export function doctor(root, options = {}) {
  const config = loadConfig();
  const roots = root ? [path.resolve(root)] : config.roots.map(item => path.resolve(item));
  const findings = [];
  let entriesSeen = 0;
  const byName = new Map();
  const byId = new Map();
  const visited = new Set();
  const allEntries = [];
  const seenPaths = new Set();

  for (const base of roots) {
    if (!fs.existsSync(base) || !fs.statSync(base).isDirectory()) {
      findings.push(finding(LEVEL.error, "root_missing", { path: base, name: path.basename(base) },
        "已注册根目录不存在", "从配置中移除该目录，或重新挂载"));
      continue;
    }
    // Same traversal rules as collectAliasDirs, so the report covers exactly the
    // manifests the resolver can actually reach.
    const stack = [{ dir: base, depth: 0 }];
    while (stack.length) {
      const { dir, depth } = stack.pop();
      const key = dir.toLowerCase();
      if (visited.has(key)) continue;
      visited.add(key);
      let items;
      try { items = fs.readdirSync(dir, { withFileTypes: true }); }
      catch { continue; }
      if (items.some(item => item.isFile() && item.name === ALIAS_FILE)) {
        let listed;
        try { listed = listEntries(dir); }
        catch (error) {
          findings.push(finding(LEVEL.error, "manifest_unreadable", { path: path.join(dir, ALIAS_FILE), name: ALIAS_FILE },
            "清单无法解析: " + error.message, "修复或移除该 .alias.json 后重试"));
          continue;
        }
        for (const entry of listed) {
          entriesSeen++;
          const pathKey = entry.path.toLowerCase();
          if (!seenPaths.has(pathKey)) { seenPaths.add(pathKey); allEntries.push(entry); }
          const state = entryPathState(entry.path, entry);
          if (state === "stale")
            findings.push(finding(LEVEL.error, "stale", entry, "身份已变化，签名不再指向原对象",
              "sp sync --write 核验迁移，或重新签名"));
          else if (state === "missing")
            findings.push(finding(LEVEL.error, "orphan", entry, "文件已不存在",
              "sp sync --write --prune 移除，或重新绑定"));
          else if (state === "unverified")
            findings.push(finding(LEVEL.warning, "no_identity", entry, "缺少本机文件身份，通常是旧格式",
              "sp sync --write 补录身份"));

          if (entry.id) {
            if (!byId.has(entry.id)) byId.set(entry.id, []);
            byId.get(entry.id).push(entry);
          }

          // route matches on every logical name, so a collision on any of them is
          // exactly what makes it answer ambiguous. Group across all roots: an
          // unqualified route compares the whole snapshot, not a single directory.
          for (const name of logicalNames(entry)) {
            if (name === entry.id) continue;
            const normalized = searchKey(name);
            if (!normalized) continue;
            if (!byName.has(normalized)) byName.set(normalized, { name, entries: [] });
            const group = byName.get(normalized);
            if (!group.entries.some(item => item.path === entry.path)) group.entries.push(entry);
          }
        }
      }
      if (depth >= MAX_DEPTH) continue;
      for (const item of items) {
        if (!item.isDirectory() || SKIP_DIRS.has(item.name)) continue;
        stack.push({ dir: path.join(dir, item.name), depth: depth + 1 });
      }
    }
  }

  for (const [id, entries] of byId) {
    if (entries.length < 2) continue;
    for (const entry of entries)
      findings.push(finding(LEVEL.error, "duplicate_id", entry,
        `对象 ID ${id} 被 ${entries.length} 项共用，通常是重新绑定被中断`,
        "确认保留哪一项后重新绑定，或移除多余条目"));
  }

  for (const { name, entries } of byName.values()) {
    if (entries.length < 2) continue;
    const directories = new Set(entries.map(entry => entry.dir));
    for (const entry of entries)
      findings.push(finding(LEVEL.warning, "duplicate_name", entry,
        `${entries.length} 项共用名称「${name}」（${directories.size} 个目录），route 会判为歧义`,
        "改为可区分的名称"));
  }

  const counts = { error: 0, warning: 0, info: 0 };
  for (const item of findings) counts[item.level]++;
  const coverage = options.scan === true ? scanCoverage(roots) : undefined;
  const gaps = buildGapReport(allEntries, { limit: options.limit, coverage });
  return { schemaVersion: "semantipath.doctor.v1", roots: roots.length, entries: entriesSeen,
    counts, passed: counts.error === 0, findings, gaps };
}
