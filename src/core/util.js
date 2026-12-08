import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";

export const ALIAS_FILE = ".alias.json";

export const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".svn",
  ".hg",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".venv",
  "venv",
  "__pycache__",
  ".idea",
  ".cache",
  "target",
]);

export function readTextFile(file, fallback = "") {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return fallback;
  }
}

export function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new Error("JSON 读取失败: " + file + ": " + error.message, { cause: error });
  }
}

export function writeJsonFile(file, data) {
  const temp = path.join(path.dirname(file), "." + path.basename(file) + "." + randomUUID() + ".tmp");
  let fd;
  try {
    fd = fs.openSync(temp, "wx", 0o600);
    fs.writeFileSync(fd, JSON.stringify(data, null, 2) + "\n", "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temp, file);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

/**
 * Content hash of a shared JSON file, used for optimistic concurrency.
 * A timestamp alone can miss two writes inside the same clock tick, so the bytes decide.
 */
export function fileStamp(file) {
  try { return createHash("sha256").update(fs.readFileSync(file)).digest("hex"); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

const hiddenOnce = new Set();

/**
 * Windows:把文件/目录设为隐藏,让用户的主目录与文件夹保持干净。
 * 仅设 Hidden(不设 System),不影响程序自身读写;同一进程内去重。
 */
export function hideOnWindows(target, { force = false } = {}) {
  if (process.platform !== "win32") return;
  const key = path.resolve(target).toLowerCase();
  if (hiddenOnce.has(key) && !force) return;
  hiddenOnce.add(key);
  try {
    spawnSync("attrib", ["+h", target], { stdio: "ignore", windowsHide: true });
  } catch {
    /* 属性设置失败不影响功能 */
  }
}

/**
 * libuv 在 Windows 上拒写带 Hidden/System 属性的文件(EPERM)。
 * 凡是"写后再隐藏"的文件,重写前先调用它清掉隐藏属性,写完再 hideOnWindows 恢复。
 */
export function clearHiddenOnWindows(target) {
  if (process.platform !== "win32") return;
  const key = path.resolve(target).toLowerCase();
  hiddenOnce.delete(key);
  try {
    spawnSync("attrib", ["-h", target], { stdio: "ignore", windowsHide: true });
  } catch {
    /* 忽略 */
  }
}

export function nowIso() {
  return new Date().toISOString();
}

export function short(value, max = 80) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}
