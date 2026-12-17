#!/usr/bin/env node
// Guard against the paired MCP clients silently running stale code.
//
// VS Code / WorkBuddy / Codex launch .artifacts/app/app/src/mcp/server.js, not
// src/mcp/server.js. After editing src/ without rebuilding, the client keeps
// serving the old behaviour and it looks like the change never happened.
//
// Usage: node scripts/check-shipped.mjs [--quiet]
// Exit 1 when a shipped file is missing or differs from its source.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const parts = ["core", "cli", "mcp", "adapters"];
const shippedRoot = path.join(root, ".artifacts", "app", "app", "src");
const quiet = process.argv.includes("--quiet");

const sha = file => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(item => {
  const full = path.join(dir, item.name);
  return item.isDirectory() ? walk(full) : [full];
});

if (!fs.existsSync(shippedRoot)) {
  console.error(`FAIL: ${shippedRoot} does not exist. Run scripts/build.ps1.`);
  process.exit(1);
}

const problems = [];
let checked = 0;
for (const part of parts) {
  const sourceDir = path.join(root, "src", part);
  if (!fs.existsSync(sourceDir)) continue;
  for (const source of walk(sourceDir)) {
    if (!/\.(?:js|mjs)$/.test(source)) continue;
    checked++;
    const relative = path.relative(path.join(root, "src"), source);
    const shipped = path.join(shippedRoot, relative);
    if (!fs.existsSync(shipped)) { problems.push(`missing  ${relative}`); continue; }
    if (sha(source) !== sha(shipped)) problems.push(`stale    ${relative}`);
  }
}

// A shipped file with no source means a removed module was never cleaned up.
for (const shipped of walk(shippedRoot)) {
  if (!/\.(?:js|mjs)$/.test(shipped)) continue;
  const relative = path.relative(shippedRoot, shipped);
  if (!parts.some(part => relative.split(path.sep)[0] === part)) continue;
  if (!fs.existsSync(path.join(root, "src", relative))) problems.push(`orphan   ${relative}`);
}

if (problems.length) {
  console.error(`FAIL: ${problems.length} shipped file(s) differ from src/ (${checked} checked)`);
  for (const line of problems) console.error("  " + line);
  console.error("Run scripts/build.ps1 to rebuild, then retry.");
  process.exit(1);
}
if (!quiet) console.log(`OK: ${checked} shipped source files match src/`);
