import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileIdentity, identityKey, identityMatches } from "./identity.js";
import { randomUUID } from "node:crypto";
import { ALIAS_FILE, SKIP_DIRS, clearHiddenOnWindows, fileStamp, hideOnWindows, nowIso, readJsonFile, writeJsonFile } from "./util.js";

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

/** Content stamp captured on read, so a stale read-modify-write cannot lose entries. */
const STAMP = Symbol("aliasStamp");

export function readAliasFile(dir) {
  const file = path.join(dir, ALIAS_FILE);
  const data = readJsonFile(file);
  if (!data) return Object.assign({ version: 0, entries: {} }, { [STAMP]: null });
  if (!data.entries || typeof data.entries !== "object" || Array.isArray(data.entries) || data.version !== 0)
    throw new Error("签名清单格式或版本无效: " + file);
  return Object.defineProperty(data, STAMP, { value: fileStamp(file), enumerable: false, configurable: true });
}

/**
 * Write back a manifest read by readAliasFile. If another process changed the file
 * in between, refuse instead of silently dropping its entries. Rollback paths pass
 * force because they intentionally restore an older snapshot.
 */
/**
 * Turn raw filesystem permission failures into an actionable message. A manifest
 * for a drive-root child lives at `<drive>\.alias.json`; if that root is not
 * writable the error must name the real problem instead of a bare EPERM.
 */
export function manifestWriteError(dir, error) {
  const abs = path.resolve(dir);
  const root = path.parse(abs).root;
  const atRoot = abs.toLowerCase() === root.toLowerCase();
  const denied = error && (error.code === "EPERM" || error.code === "EACCES" || error.code === "EROFS");
  if (!denied) return error;
  if (atRoot)
    return new Error(`无法在磁盘根目录 ${root} 写入签名清单（权限不足）。请把项目移到普通文件夹后重试，或给当前账户授予根目录写权限。`, { cause: error });
  return new Error(`无法写入 ${abs} 的签名清单：当前账户没有该文件夹的写权限，请检查权限后重试。`, { cause: error });
}

export function writeAliasFile(dir, data, { force = false } = {}) {
  const abs = path.resolve(dir);
  // Only create a missing directory: mkdir on a drive root that already exists
  // can still raise EPERM for a standard user and hides the actual write error.
  if (!fs.existsSync(abs)) {
    try {
      fs.mkdirSync(abs, { recursive: true });
    } catch (error) {
      throw manifestWriteError(abs, error);
    }
  }
  const file = path.join(abs, ALIAS_FILE);
  if (!force && data && STAMP in data && data[STAMP] !== fileStamp(file))
    throw new Error("签名清单已被其他程序修改，请重新读取后再试: " + file);
  try {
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
  } catch (error) {
    throw manifestWriteError(abs, error);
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

export function readEntry(dir, name) {
  if (!isValidEntryName(name)) return null;
  const abs = path.resolve(dir);
  const { entries } = readAliasFile(abs);
  if (!Object.hasOwn(entries, name)) return null;
  return { ...entries[name], name, dir: abs, path: path.join(abs, name) };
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
  setEntries(dir, [{ name, entry }]);
  return path.join(path.resolve(dir), name);
}

export function setEntries(dir, changes) {
  const data = readAliasFile(dir);
  const entries = Object.assign(Object.create(null), data.entries);
  for (const { name, entry, expectedIdentity } of changes) {
    if (!isValidEntryName(name)) throw new Error("非法签名条目名称");
    const previous = Object.hasOwn(entries, name) ? entries[name] ?? {} : {};
    const target = path.join(path.resolve(dir), name);
    const identity = fileIdentity(target);
    if (!identity) throw new Error("签名目标不存在或无法读取: " + name);
    if (expectedIdentity && (Object.hasOwn(entries, name) || !identityMatches(expectedIdentity, identity)))
      throw new Error("项目已变化或已有签名，请重新预览: " + name);
    entries[name] = { ...previous, ...entry, id: previous.id || randomUUID(), updatedAt: nowIso(),
      identity, kind: fs.statSync(target).isDirectory() ? "directory" : "file" };
  }
  migrationBackup(dir, data);
  data.entries = entries;
  writeAliasFile(dir, data);
  return entries;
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
  const broken = [];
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
        // One unreadable manifest must not take down every other root: skip it
        // and expose the failure so doctor can report it.
        try { found.push({ dir, entries: listEntries(dir) }); }
        catch (error) { broken.push({ dir, message: error.message }); }
      }
      if (depth >= 8) continue;
      for (const item of items) {
        if (!item.isDirectory() || SKIP_DIRS.has(item.name)) continue;
        stack.push({ dir: path.join(dir, item.name), depth: depth + 1 });
      }
    }
  }
  return Object.defineProperty(found, "broken", { value: broken, enumerable: false });
}

export function collectEntries(roots) {
  return collectAliasDirs(roots).flatMap((found) => found.entries);
}
