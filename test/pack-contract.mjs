import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
const cache = fs.mkdtempSync(path.join(os.tmpdir(), "sp-pack-"));
try {
  const npm = process.env.npm_execpath || path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  const result = spawnSync(process.execPath, [npm, "pack", "--dry-run", "--json", "--ignore-scripts", "--cache", cache], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const [pack] = JSON.parse(result.stdout);
  assert.ok(pack.files.some(file => file.path === "src/mcp/server.js"));
  assert.ok(pack.files.some(file => file.path === "src/mcp/semantipath-mcp.png"));
  assert.ok(pack.files.some(file => file.path === "src/mcp/semantipath-mcp.svg"));
  assert.ok(pack.files.some(file => file.path === "src/adapters/path-map.js"));
  assert.ok(pack.files.some(file => file.path === "src/cli/index.js"));
  assert.deepEqual(pack.files.filter(file => /(^|\/)(bin|obj|node_modules|\.artifacts)(\/|$)|\.(dll|exe|pdb)$/i.test(file.path)), []);
  console.log("[pack] PASS: " + pack.files.length + " files, no Windows build outputs or dependencies");
} finally { fs.rmSync(cache, { recursive: true, force: true }); }
