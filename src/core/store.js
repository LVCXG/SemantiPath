import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileIdentity, identityKey, identityMatches } from "./identity.js";
import { randomUUID } from "node:crypto";
import { ALIAS_FILE, SKIP_DIRS, clearHiddenOnWindows, hideOnWindows, nowIso, readJsonFile, writeJsonFile } from "./util.js";

export function configDir() {
  return process.env.SEMANTIPATH_HOME || path.join(os.homedir(), ".semantipath");
}

export function loadConfig() {
  const config = readJsonFile(path.join(configDir(), "config.json")) || { version: 0, roots: [] };
  if (!Array.isArray(config.roots)) config.roots = [];
  return config;
}

export function saveConfig(config) {
  fs.mkdirSync(configDir(), { recursive: true });
  writeJsonFile(path.join(configDir(), "config.json"), config);
  hideOnWindows(configDir());
}

export function addRoot(dir) {
  const abs = path.resolve(dir);
  if (!fs.statSync(abs).isDirectory()) throw new Error("签名库必须是文件夹");
  if (process.platform === "win32" && abs.startsWith("\\\\")) throw new Error("首版只支持本地目录");
  const config = loadConfig();
  const exists = config.roots.some((root) => root.toLowerCase() === abs.toLowerCase());
  if (!exists) {
    config.roots.push(abs);
    saveConfig(config);
  }
  return { abs, exists };
}

export function readAliasFile(dir) {
  const data = readJsonFile(path.join(dir, ALIAS_FILE));
  if (!data) return { version: 0, entries: {} };
  if (!data.entries || typeof data.entries !== "object" || Array.isArray(data.entries) || data.version !== 0)
    throw new Error("签名清单格式或版本无效: " + path.join(dir, ALIAS_FILE));
  return data;
}

export function writeAliasFile(dir, data) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, ALIAS_FILE);
  try {
    writeJsonFile(file, data);
  } catch (error) {
    // Windows/libuv 拒绝覆写隐藏文件(EPERM):清隐藏 → 重写 → 由 hideOnWindows 恢复。
    if (process.platform === "win32" && error && error.code === "EPERM" && fs.existsSync(file)) {
      clearHiddenOnWindows(file);
      writeJsonFile(file, data);
    } else {
      throw error;
    }
  }
  hideOnWindows(file, { force: true });
}

const RESERVED_DEVICE_NAMES = new Set([
  "CON", "PRN", "AUX", "NUL",
  "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
  "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
]);

/** 清单键必须是"目录内单层的合法名字":防路径遍历、控制字符与 Windows 保留设备名。 */
function isValidEntryName(name) {
  const text = String(name ?? "");
  if (!text || text === "." || text === "..") return false;
  if (/[\\/\u0000-\u001f]/.test(text)) return false;
  if (RESERVED_DEVICE_NAMES.has(text.split(".")[0].toUpperCase())) return false;
  return true;
}

export function listEntries(dir) {
  const abs = path.resolve(dir);
  const data = readAliasFile(abs);
  return Object.entries(data.entries || {})
    .filter(([name]) => isValidEntryName(name))
    .map(([name, entry]) => ({
      ...entry,
      name,
      dir: abs,
      path: path.join(abs, name),
      exists: fs.existsSync(path.join(abs, name)),
      pathState: entryPathState(path.join(abs, name), entry),
    }));
}

export function entryPathState(target, entry) {
  const actual = fileIdentity(target);
  if (!actual) return "missing";
  if (!entry.identity || !entry.id) return "unverified";
  return identityMatches(entry.identity, actual) ? "valid" : "stale";
}

function migrationBackup(dir, data) {
  const source = path.join(dir, ALIAS_FILE);
  if (!fs.existsSync(source) || !Object.values(data.entries).some(entry => !entry.id || typeof entry.identity?.ino === "number")) return;
  const backup = source + ".v0-backup";
  if (!fs.existsSync(backup)) {
    fs.copyFileSync(source, backup, fs.constants.COPYFILE_EXCL);
    hideOnWindows(backup);
  }
}

export function setEntry(dir, name, entry) {
  if (!isValidEntryName(name)) throw new Error("非法签名条目名称");
  const abs = path.join(path.resolve(dir), name);
  const data = readAliasFile(dir);
  migrationBackup(dir, data);
  data.version = data.version ?? 0;
  data.entries = data.entries || {};
  const previous = data.entries[name] || {};
  const next = { ...previous, ...entry, id: previous.id || randomUUID(), updatedAt: nowIso() };
  const identity = fileIdentity(abs);
  if (!identity) throw new Error("签名目标不存在或无法读取: " + abs);
  next.identity = identity;
  next.kind = fs.statSync(abs).isDirectory() ? "directory" : "file";
  data.entries[name] = next;
  writeAliasFile(dir, data);
  return abs;
}

/**
 * 批量签名:按父目录分组,每个目录只读写一次清单文件。
 * items: [{ path, signature, aliases? }]
 * 返回 { signed, skipped, dirs }
 */
export function setEntriesBulk(items) {
  const groups = new Map();
  let skipped = 0;
  for (const item of items) {
    const abs = path.resolve(String(item.path || ""));
    if (!abs || !fs.existsSync(abs)) {
      skipped++;
      continue;
    }
    const parent = path.dirname(abs);
    if (parent === abs) {
      skipped++;
      continue;
    }
    const key = parent.toLowerCase();
    if (!groups.has(key)) groups.set(key, { dir: parent, items: [] });
    groups.get(key).items.push({
      name: path.basename(abs),
      abs,
      signature: item.signature,
      aliases: Array.isArray(item.aliases) ? item.aliases : [],
    });
  }

  let signed = 0;
  for (const group of groups.values()) {
    const data = readAliasFile(group.dir);
    migrationBackup(group.dir, data);
    data.version = data.version ?? 0;
    data.entries = data.entries || {};
    for (const item of group.items) {
      const previous = data.entries[item.name] || {};
      const next = { ...previous, id: previous.id || randomUUID(), signature: item.signature, aliases: item.aliases, source: "user", updatedAt: nowIso() };
      const identity = fileIdentity(item.abs);
      if (identity) next.identity = identity;
      data.entries[item.name] = next;
      signed++;
    }
    writeAliasFile(group.dir, data);
  }
  return { signed, skipped, dirs: groups.size };
}

/**
 * 只刷新某个已存在条目的文件 ID(签名内容不动)。
 * 用于 scan --write / sync --write 给老条目补录身份。
 */
export function recordIdentity(dir, name) {
  const abs = path.join(path.resolve(dir), name);
  const identity = fileIdentity(abs);
  if (!identity) return false;
  const data = readAliasFile(dir);
  const entry = data.entries?.[name];
  if (!entry) return false;
  if (entry.id && identityMatches(entry.identity, identity)) return false;
  if (entry.id && entry.identity && !identityMatches(entry.identity, identity)) return false;
  migrationBackup(dir, data);
  entry.id = entry.id || randomUUID();
  entry.identity = identity;
  writeAliasFile(dir, data);
  return true;
}

export function collectAliasDirs(roots) {
  const found = [];
  const visited = new Set();
  for (const root of roots) {
    const stack = [{ dir: path.resolve(root), depth: 0 }];
    while (stack.length > 0) {
      const { dir, depth } = stack.pop();
      const key = dir.toLowerCase();
      if (visited.has(key)) continue;
      visited.add(key);
      let items;
      try {
        items = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      if (items.some((item) => item.isFile() && item.name === ALIAS_FILE)) {
        found.push({ dir, entries: listEntries(dir) });
      }
      if (depth >= 8) continue;
      for (const item of items) {
        if (!item.isDirectory() || SKIP_DIRS.has(item.name)) continue;
        stack.push({ dir: path.join(dir, item.name), depth: depth + 1 });
      }
    }
  }
  return found;
}

export function collectEntries(roots) {
  return collectAliasDirs(roots).flatMap((found) => found.entries);
}
