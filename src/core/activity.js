import fs from "node:fs";
import path from "node:path";
import { configDir } from "./store.js";

/**
 * Append-only local activity log for signature resolution.
 *
 * Scope: records which real path a caller was given, never file contents.
 * This is an audit aid, not an enforcement mechanism.
 */

const LOG_NAME = "activity.log";
const MAX_BYTES = 10 * 1024 * 1024;
const KEEP = 3;
const MAX_TEXT = 200;

function logPath() {
  return path.join(configDir(), LOG_NAME);
}

function truncate(value, limit) {
  const text = String(value ?? "");
  return text.length > limit ? text.slice(0, limit) + "…" : text;
}

/** Disable with SEMANTIPATH_ACTIVITY_LOG=0. Never throw into the caller. */
export function appendActivity(entry) {
  try {
    if (process.env.SEMANTIPATH_ACTIVITY_LOG === "0") return false;
    const file = logPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      const size = fs.statSync(file).size;
      if (size >= MAX_BYTES) rotate(file);
    } catch { /* absent file is expected on first write */ }
    const record = {
      ts: new Date().toISOString(),
      op: truncate(entry.op, 32),
      caller: truncate(entry.caller ?? "cli", 32),
      ...(entry.text !== undefined ? { text: truncate(entry.text, MAX_TEXT) } : {}),
      status: truncate(entry.status, 32),
      ...(entry.path ? { path: truncate(entry.path, 1024) } : {}),
    };
    fs.appendFileSync(file, JSON.stringify(record) + "\n", "utf8");
    return true;
  } catch {
    return false;
  }
}

function rotate(file) {
  // Shift the oldest archive out first so nothing is overwritten in the chain.
  for (let index = KEEP - 1; index >= 1; index--) {
    const from = index === 1 ? file : `${file}.${index - 1}`;
    const to = `${file}.${index}`;
    try { if (fs.existsSync(from)) fs.renameSync(from, to); } catch { /* best effort */ }
  }
}

/**
 * Read the current log plus rotated archives for read-only aggregation.
 * Corrupt lines, missing archives and unreadable files are skipped, never thrown.
 */
export function readAllActivity() {
  const file = logPath();
  const files = [];
  for (let index = KEEP; index >= 1; index--) files.push(`${file}.${index}`);
  files.push(file);
  const entries = [];
  for (const item of files) {
    let text;
    try { text = fs.readFileSync(item, "utf8"); } catch { continue; }
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const value = JSON.parse(line);
        if (value && typeof value === "object" && !Array.isArray(value)) entries.push(value);
      } catch { /* corrupt or truncated line: ignore */ }
    }
  }
  return entries;
}

/** Read the most recent lines. Used by `sp activity --tail N`. */
export function readActivity(tail = 20) {
  try {
    const file = logPath();
    if (!fs.existsSync(file)) return [];
    // A non-numeric tail must fall back, not become NaN and dump the whole log.
    const count = Number.isFinite(Number(tail)) && Number(tail) >= 1 ? Math.trunc(Number(tail)) : 20;
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean);
    return lines.slice(-count).map(line => {
      try { return JSON.parse(line); } catch { return { raw: truncate(line, MAX_TEXT) }; }
    });
  } catch {
    return [];
  }
}

export function clearActivity() {
  try {
    const file = logPath();
    if (fs.existsSync(file)) fs.unlinkSync(file);
    for (let index = 1; index <= KEEP; index++) {
      const older = `${file}.${index}`;
      if (fs.existsSync(older)) fs.unlinkSync(older);
    }
    return true;
  } catch {
    return false;
  }
}
