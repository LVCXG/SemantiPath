import fs from "node:fs";
import path from "node:path";
import { collectAliasDirs, readAliasFile, recordIdentity, writeAliasFile } from "./store.js";
import { fileIdentity, identityKey, identityMatches } from "./identity.js";
import { SKIP_DIRS, nowIso } from "./util.js";

/**
 * 在根目录树里找出"某文件 ID 现在住在哪"。
 * 只为目标(丢失的)条目建索引,减少无谓 stat。
 */
function indexByIdentity(roots, wantedKeys) {
  const found = new Map();
  const visited = new Set();
  const stack = roots.map((root) => ({ dir: path.resolve(root), depth: 0 }));

  function note(candidate, key) {
    if (!key || !wantedKeys.has(key)) return;
    const list = found.get(key) || [];
    if (!list.some((item) => item.toLowerCase() === candidate.toLowerCase())) list.push(candidate);
    found.set(key, list);
  }

  while (stack.length > 0) {
    const { dir, depth } = stack.pop();
    const visitKey = dir.toLowerCase();
    if (visited.has(visitKey)) continue;
    visited.add(visitKey);

    note(dir, identityKey(fileIdentity(dir)));

    let items;
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const item of items) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        if (SKIP_DIRS.has(item.name) || depth >= 10) continue;
        stack.push({ dir: full, depth: depth + 1 });
      } else if (item.isFile()) {
        note(full, identityKey(fileIdentity(full)));
      }
    }
  }
  return found;
}

/**
 * 修复因重命名/移动而"失联"的签名(靠文件 ID 追回);
 * 顺带给已有条目补录文件 ID。--prune 可清理确认删除的条目。
 */
export function syncRoots(roots, { write = false, prune = false, migrate = true } = {}) {
  const aliasDirs = collectAliasDirs(roots);
  const actions = [];
  const missing = [];
  let total = 0;
  let recorded = 0;

  for (const { dir, entries } of aliasDirs) {
    for (const entry of entries) {
      total++;
      if (!migrate && !entry.id) continue;
      if (fs.existsSync(entry.path)) {
        if (entry.id && entry.identity && !identityMatches(entry.identity, fileIdentity(entry.path))) {
          actions.push({ kind: "stale", entry, reason: "此路径的对象身份已变化，请确认后重新签名" });
          continue;
        }
        if (write && (migrate || entry.id) && recordIdentity(dir, entry.name)) recorded++;
        continue;
      }
      missing.push(entry);
    }
  }

  const wanted = new Set();
  for (const entry of missing) {
    const key = identityKey(entry.identity);
    if (key) wanted.add(key);
  }
  const index = wanted.size > 0 ? indexByIdentity(roots, wanted) : new Map();

  for (const entry of missing) {
    const key = identityKey(entry.identity);
    const candidates = key
      ? (index.get(key) || []).filter((candidate) => candidate.toLowerCase() !== entry.path.toLowerCase() && identityMatches(entry.identity, fileIdentity(candidate)))
      : [];
    if (candidates.length === 0) {
      actions.push({ kind: "missing", entry });
      continue;
    }
    const target = candidates[0];
    const sameDir = path.dirname(target).toLowerCase() === entry.dir.toLowerCase();
    actions.push({
      kind: sameDir ? "renamed" : "moved",
      entry,
      from: entry.path,
      to: target,
      newName: path.basename(target),
      newDir: path.dirname(target),
      ambiguous: candidates.slice(1),
    });
  }

  if (write) {
    for (const action of actions) {
      if (action.ambiguous?.length) { action.reason = "同一文件身份存在多个候选，请手动确认"; continue; }
      if (action.kind === "renamed") {
        const data = readAliasFile(action.entry.dir);
        const record = data.entries?.[action.entry.name];
        if (!record) continue;
        if (data.entries[action.newName]) {
          action.reason = "目标位置已存在同名签名,跳过";
          continue;
        }
        delete data.entries[action.entry.name];
        const identity = fileIdentity(action.to);
        data.entries[action.newName] = { ...record, ...(identity ? { identity } : {}), updatedAt: nowIso() };
        writeAliasFile(action.entry.dir, data);
        action.applied = true;
      } else if (action.kind === "moved") {
        const fromData = readAliasFile(action.entry.dir);
        const record = fromData.entries?.[action.entry.name];
        if (!record) continue;
        const toData = readAliasFile(action.newDir);
        toData.version = toData.version ?? 0;
        toData.entries = toData.entries || {};
        if (toData.entries[action.newName]) {
          action.reason = "目标目录已存在同名签名,跳过";
          continue;
        }
        // Write the destination first. A crash then leaves a detectable duplicate
        // ID instead of losing the signature entirely.
        const identity = fileIdentity(action.to);
        toData.entries[action.newName] = { ...record, ...(identity ? { identity } : {}), updatedAt: nowIso() };
        writeAliasFile(action.newDir, toData);
        delete fromData.entries[action.entry.name];
        writeAliasFile(action.entry.dir, fromData);
        action.applied = true;
      } else if (action.kind === "missing" && prune) {
        const data = readAliasFile(action.entry.dir);
        if (data.entries?.[action.entry.name]) {
          delete data.entries[action.entry.name];
          writeAliasFile(action.entry.dir, data);
          action.applied = true;
        }
      }
    }
  }

  return { directories: aliasDirs.length, total, actions, recorded };
}
