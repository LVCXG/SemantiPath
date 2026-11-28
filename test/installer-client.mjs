import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { callCore } from "../src/core/bridge.js";

const [mode, root] = process.argv.slice(2);
const target = path.join(root, "library", "report.txt");
const saved = path.join(root, "object.json");
if (mode === "seed") {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, "Installer QA content\n");
  await callCore("sign", { path: target, signature: "安装验收样本", titles: { zh: "安装验收", en: "Installer QA" } });
  const result = await callCore("resolve", { query: "安装验收" });
  assert.equal(result.status, "resolved");
  fs.writeFileSync(saved, JSON.stringify({ id: result.matches[0].id, path: target }));
} else {
  const original = JSON.parse(fs.readFileSync(saved));
  const result = await callCore("resolve", { query: original.id });
  assert.equal(result.status, "resolved");
  assert.equal(result.matches[0].path, original.path);
  assert.equal((await callCore("status")).enabled, false, "Upgrade query must not reactivate display");
}
const display = await callCore("on");
assert.equal(display.items[0].status, "applied", JSON.stringify(display));
console.log("[installer-client] " + mode + " passed; display intentionally left enabled for the installer restore test");
