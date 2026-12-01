#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inside } from "./path-map.js";
import { execute } from "../core/operations.js";
import { loadConfig } from "../core/store.js";

const eventName = "UserPromptSubmit";
const unsafeText = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

function directory(value) {
  if (typeof value !== "string" || !path.isAbsolute(value) || value.startsWith("\\\\")) return null;
  try {
    const real = fs.realpathSync(value);
    return !real.startsWith("\\\\") && fs.statSync(real).isDirectory() ? real : null;
  } catch { return null; }
}

function scopeFor(cwd, selectedRoot) {
  const roots = loadConfig().roots.map(directory).filter(Boolean);
  if (selectedRoot) {
    const selected = directory(selectedRoot);
    return selected && roots.find(root => inside(root, selected) && inside(selected, root));
  }
  const current = directory(cwd);
  return current && roots.filter(root => inside(root, current)).sort((a, b) => b.length - a.length)[0];
}

function handle(event, selectedRoot) {
  if (event?.hook_event_name !== eventName || typeof event.prompt !== "string" ||
      event.prompt.length > 300 || unsafeText.test(event.prompt)) return;
  const request = /^(?:(?:请\s*)?(?:帮我\s*)?(?:打开|读取)\s*|(?:please\s+)?(?:open|read)\s+)(.+)$/i.exec(event.prompt.trim());
  const token = request?.[1].trim();
  if (!token) return;
  const quoted = /^(?:"([^"]+)"|“([^”]+)”|「([^」]+)」|\x60([^\x60]+)\x60)$/.exec(token);
  const query = quoted?.slice(1).find(Boolean) ?? token;
  if (/["“”「」\x60:]/.test(query)) return;
  if (!directory(event.cwd)) return;
  const scope = scopeFor(event.cwd, selectedRoot);
  if (!scope) return;
  const result = execute("resolve", { query, dir: scope, literal: true });
  const output = additionalContext => ({ hookSpecificOutput: { hookEventName: eventName, additionalContext } });
  if (result.status === "ambiguous")
    return { decision: "block", reason: "SemantiPath：有多个同名签名。请加上目录后重试，例如「打开 财务/年度总结」。" };
  if (result.status === "stale")
    return { decision: "block", reason: "SemantiPath：签名已失效。请在 SemantiPath 中检查原文件并修复签名后重试。" };
  if (result.status !== "resolved") return;
  const { id, path: target, name, identity, pathState } = result.matches[0];
  if (unsafeText.test(target) || target.length > 1024) return;
  const check = execute("verify", { proof: { id, path: target, realName: name, identity, pathState } });
  if (!check.verified)
    return { decision: "block", reason: "SemantiPath：核验时文件已变化。请修复签名后重试。" };
  return output(JSON.stringify({ realPath: check.path, pathState: "valid" }));
}

function preview(root) {
  if (root && !scopeFor(undefined, root)) throw new Error("Choose an absolute, already registered local directory.");
  const quote = value => {
    if (unsafeText.test(value) || /[‘’]/.test(value)) throw new Error("Unsupported character in the hook command path.");
    return "'" + value.replaceAll("'", "''") + "'";
  };
  if (process.platform !== "win32") throw new Error("This preview is for the Windows PowerShell host.");
  const command = "& " + [process.execPath, fileURLToPath(import.meta.url), ...(root ? [root] : [])].map(quote).join(" ");
  return { hooks: { [eventName]: [{ hooks: [{ type: "command", command, timeout: 5 }] }] } };
}

try {
  const [arg, root] = process.argv.slice(2);
  const result = arg === "--preview" ? preview(root) : handle(JSON.parse(fs.readFileSync(0, "utf8")), arg);
  if (result) process.stdout.write(JSON.stringify(result, null, arg === "--preview" ? 2 : 0) + "\n");
} catch (error) {
  process.stderr.write("SemantiPath prompt hook: " + (process.argv[2] === "--preview" ? error.message : "Unable to resolve in the configured scope.") + "\n");
  process.exitCode = 1;
}
