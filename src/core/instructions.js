import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { HARNESS_RULES } from "../adapters/harness-probe.js";
import { agentRuleText } from "./mount.js";
import { readJsonFile } from "./util.js";
import { configDir } from "./store.js";

// A paired MCP server is only half the integration. A fresh model session must
// also be told to call the resolver; WorkBuddy proved this by injecting the
// rule into personalization.customPrompt. This module does the same for every
// harness that has an always-loaded instruction file, driven by the rule table.

const RULES = Object.fromEntries(HARNESS_RULES.map(rule => [rule.id, rule]));
const BEGIN = "<!-- SEMANTIPATH:BEGIN -->";
const END = "<!-- SEMANTIPATH:END -->";
const MDC_PREFIX = "---\ndescription: Resolve SemantiPath virtual names to verified real paths\nalwaysApply: true\n---\n\n";

function hash(text) { return crypto.createHash("sha256").update(text).digest("hex"); }

// Backup to the same host-backups directory the MCP installer uses, so a
// write to a global instruction file always has a restore point. Callers may
// pass options.backup to override (tests use an isolated data directory).
function defaultBackup(file, id) {
  if (!fs.existsSync(file)) return null;
  const dir = path.join(configDir(), "host-backups");
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `${id}-instructions-${Date.now()}-${crypto.randomBytes(3).toString("hex")}${path.extname(file)}`);
  fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL);
  return target;
}

function expand(template, env, home) {
  if (typeof template !== "string" || !template) return null;
  if (template.startsWith("%APPDATA%/")) {
    const base = env.APPDATA;
    return base && path.isAbsolute(base) ? path.join(base, template.slice("%APPDATA%/".length)) : null;
  }
  if (!template.startsWith("~/")) return path.resolve(template);
  return path.join(home, template.slice(2));
}

// An env-home override is user-controlled and can be inherited from a polluted
// shell. Refuse locations that are never a host's configuration directory, so
// a stray COPILOT_HOME/CODEX_HOME cannot redirect a global instruction write
// into a system folder or a UNC share.
function safeOverride(value, env) {
  const full = path.resolve(value);
  if (!path.isAbsolute(value) || full.startsWith("\\\\")) return null;
  const forbidden = [env.SystemRoot || "C:\\Windows", env.ProgramFiles || "C:\\Program Files",
    env["ProgramFiles(x86)"] || "C:\\Program Files (x86)"];
  const upper = full.toLowerCase();
  if (path.parse(full).root.toLowerCase() === upper) return null;
  for (const root of forbidden) {
    const base = path.resolve(root).toLowerCase();
    if (upper === base || upper.startsWith(base + path.sep)) return null;
  }
  return full;
}

export function instructionTarget(id, options = {}) {
  const spec = RULES[id]?.instructions;
  if (!spec) return null;
  const env = options.env || process.env;
  const home = options.home || os.homedir();
  const declared = spec.envHome && env[spec.envHome] ? env[spec.envHome] : null;
  const override = declared ? safeOverride(declared, env) : null;
  if (declared && !override) throw new Error(spec.envHome + " points to a disallowed location; refusing to write host instructions.");
  const resolve = template => {
    if (!template) return null;
    if (override && template.startsWith("~/")) {
      const parts = template.slice(2).split("/");
      if (spec.envHomeStrips && parts[0] === spec.envHomeStrips) parts.shift();
      return path.join(override, parts.join("/"));
    }
    return expand(template, env, home);
  };
  const file = resolve(spec.path);
  return file ? { file, spec, exists: resolve(spec.exists) || path.dirname(file) } : null;
}

// Render the managed block for a target. Markdown files get an HTML-comment
// block so surrounding user content survives; Cursor rules need frontmatter
// and are a dedicated file; WorkBuddy stores the text in a JSON string.
export function renderInstruction(target) {
  const rule = agentRuleText();
  const block = BEGIN + "\n" + rule + "\n" + END + "\n";
  return target.spec.format === "mdc" ? MDC_PREFIX + block : block;
}

// For a dedicated mdc rule, preserve any content the user already wrote.
// A new file gets frontmatter + block; an existing file keeps its frontmatter
// and body and only gains/replaces our marked block.
function renderMdcInto(text) {
  const block = BEGIN + "\n" + agentRuleText() + "\n" + END + "\n";
  if (!text.trim()) return MDC_PREFIX + block;
  if (text.includes("---")) return withBlock(text, block);
  return MDC_PREFIX + text.trimEnd() + "\n\n" + block;
}

function readText(target) {
  if (target.spec.format === "customPrompt") {
    const config = readJsonFile(target.file);
    if (!config) return { config: null, text: "", present: false };
    const parts = String(target.spec.field || "").split(".");
    let node = config;
    for (const part of parts) node = node && typeof node === "object" ? node[part] : undefined;
    return { config, text: typeof node === "string" ? node : "", present: true };
  }
  try { return { text: fs.readFileSync(target.file, "utf8"), present: true }; }
  catch (error) {
    if (error.code === "ENOENT") return { text: "", present: false };
    throw error;
  }
}

// Replace only our own block. Incomplete markers are a hard refusal: guessing
// where user content ends risks destroying it. A legacy install (WorkBuddy was
// injected by hand before markers existed) carries the bare rule text; adopt it
// into a managed block instead of appending a second copy.
function withBlock(text, block) {
  const start = text.indexOf(BEGIN);
  const end = start < 0 ? -1 : text.indexOf(END, start + BEGIN.length);
  if ((start >= 0) !== (end >= 0))
    throw new Error("SemantiPath instruction block is incomplete; refusing to overwrite user content.");
  if (start >= 0) return text.slice(0, start) + block + text.slice(end + END.length).replace(/^\r?\n/, "");
  const rule = agentRuleText();
  const legacy = text.indexOf(rule);
  if (legacy >= 0) {
    const before = text.slice(0, legacy).trimEnd();
    const after = text.slice(legacy + rule.length).replace(/^\s*/, "");
    return (before ? before + "\n\n" : "") + block + (after ? "\n" + after : "");
  }
  return (text.trim() ? text.trimEnd() + "\n\n" : "") + block;
}

function withoutBlock(text) {
  const start = text.indexOf(BEGIN);
  const end = start < 0 ? -1 : text.indexOf(END, start + BEGIN.length);
  if (start < 0 || end < 0) return text;
  return (text.slice(0, start) + text.slice(end + END.length).replace(/^\r?\n/, "")).trimEnd() + "\n";
}

function writeText(target, state, next) {
  if (target.spec.format === "customPrompt") {
    const config = state.config || {};
    const parts = String(target.spec.field || "").split(".");
    let node = config;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!node[parts[i]] || typeof node[parts[i]] !== "object") node[parts[i]] = {};
      node = node[parts[i]];
    }
    node[parts[parts.length - 1]] = next.trimEnd();
    fs.mkdirSync(path.dirname(target.file), { recursive: true });
    fs.writeFileSync(target.file, JSON.stringify(config, null, 2) + "\n", "utf8");
    return;
  }
  fs.mkdirSync(path.dirname(target.file), { recursive: true });
  fs.writeFileSync(target.file, next, "utf8");
}

// Safe boundary: never fabricate a host's configuration tree. If the host's
// instruction root is absent the host is not installed, so skip injection.
function hostPresent(target) {
  try { return fs.lstatSync(target.exists, { throwIfNoEntry: false })?.isDirectory() === true; }
  catch { return false; }
}

export function previewInstruction(id, options = {}) {
  const target = instructionTarget(id, options);
  if (!target) return { id, action: "unsupported" };
  if (!hostPresent(target)) return { id, action: "absent", file: target.file };
  const state = readText(target);
  const block = renderInstruction(target);
  const next = target.spec.format === "mdc" ? renderMdcInto(state.text) : withBlock(state.text, block);
  // customPrompt is persisted trimEnd()-ed, so compare in the same normalized form.
  const same = target.spec.format === "customPrompt" ? next.trimEnd() === state.text.trimEnd() : next === state.text;
  const action = same ? "current" : state.present ? "update" : "install";
  return { id, action, file: target.file, format: target.spec.format, observedHash: hash(state.text) };
}

export function injectInstruction(id, options = {}) {
  const preview = previewInstruction(id, options);
  if (preview.action !== "install" && preview.action !== "update") return preview;
  const target = instructionTarget(id, options);
  const state = readText(target);
  if (options.check === true) return preview;
  // Preserve a user-authored mdc rule body; only add or replace our marked block.
  const next = target.spec.format === "mdc" ? renderMdcInto(state.text) : withBlock(state.text, renderInstruction(target));
  if (hash(readText(target).text) !== preview.observedHash)
    throw new Error("Host instructions changed after preview. Refresh and retry.");
  const doBackup = options.backup || defaultBackup;
  let backupPath;
  if (state.present) backupPath = doBackup(target.file, id);
  writeText(target, state, next);
  const saved = readText(target).text;
  if (!saved.includes(agentRuleText())) throw new Error("Host instruction injection did not persist; inspect the file and restore the backup if needed.");
  return { ...preview, action: "installed", backupPath };
}

export function removeInstruction(id, options = {}) {
  const target = instructionTarget(id, options);
  if (!target) return { id, action: "unsupported" };
  if (!fs.existsSync(target.file)) return { id, action: "unchanged", file: target.file };
  const state = readText(target);
  if (!state.text.includes(BEGIN)) return { id, action: "unchanged", file: target.file };
  const next = withoutBlock(state.text);
  if (options.check === true) return { id, action: "remove", file: target.file };
  const backupPath = (options.backup || defaultBackup)(target.file, id);
  writeText(target, state, next);
  const saved = readText(target).text;
  if (saved.includes(BEGIN) || saved.includes(agentRuleText()))
    throw new Error("SemantiPath instruction block remains after removal; inspect the file and restore the backup if needed.");
  return { id, action: "removed", file: target.file, backupPath };
}

export function instructionStatus(id, options = {}) {
  const target = instructionTarget(id, options);
  if (!target) return { id, present: false, file: null, action: "unsupported" };
  const preview = previewInstruction(id, options);
  const state = fs.existsSync(target.file) ? readText(target) : { text: "" };
  return { id, present: state.text.includes(agentRuleText()), file: target.file,
    format: target.spec.format, action: preview.action };
}
