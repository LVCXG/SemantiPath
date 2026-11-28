import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rememberSeen } from "../src/core/watch.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "src", "cli", "index.js");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "sp-watch-home-"));
const tree = fs.mkdtempSync(path.join(os.tmpdir(), "sp-watch-tree-"));
const env = { ...process.env, SEMANTIPATH_HOME: home, SEMANTIPATH_APP: path.join(home, "not-built.exe") };

function step(message) {
  console.log(`[watch] ${message}`);
}

function cleanup() {
  for (const dir of [tree, home]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

function die(message) {
  console.error(`[watch] FAIL: ${message}`);
  cleanup();
  process.exit(1);
}

const seen = new Map();
for (let index = 0; index < 1005; index++) rememberSeen(seen, "/tmp/" + index, index, 1000);
if (seen.size !== 1000) die(`seen cache must stay bounded, got ${seen.size}`);

// 已注册的签名库(空表),watch --write 才会自动写入
fs.writeFileSync(path.join(tree, ".alias.json"), JSON.stringify({ version: 0, entries: {} }, null, 2), "utf8");

step("启动 sp watch --write");
const child = spawn(process.execPath, [cli, "watch", tree, "--write"], { env, stdio: ["ignore", "pipe", "pipe"] });
let output = "";
child.stdout.on("data", (chunk) => {
  output += chunk.toString("utf8");
});
child.stderr.on("data", (chunk) => process.stderr.write(`[watch:err] ${chunk}`));

setTimeout(() => {
  try {
    fs.mkdirSync(path.join(tree, "newproj"));
    fs.writeFileSync(path.join(tree, "newproj", "README.md"), "# New Proj\n\n一个刚下载的演示项目。\n", "utf8");
    step("模拟新下载:创建 newproj/");
  } catch (error) {
    die(`创建目录失败: ${error.message}`);
  }
}, 1500);

setTimeout(() => {
  child.kill();
  let data;
  try {
    data = JSON.parse(fs.readFileSync(path.join(tree, ".alias.json"), "utf8"));
  } catch (error) {
    die(`读取 .alias.json 失败: ${error.message}`);
  }
  const entry = data.entries?.newproj;
  if (!output.includes("自动签名")) die(`watch 未报告自动签名。输出:\n${output}`);
  if (!entry) die(`未自动签名。输出:\n${output}`);
  if (!entry.signature.includes("演示项目")) die(`签名内容异常: ${entry.signature}`);
  if (!entry.identity?.ino) die("未记录文件 ID");
  step(`自动签名: ${entry.signature}`);
  step(`文件 ID 已记录: ${entry.identity.ino}`);
  cleanup();
  console.log("[watch] PASS ✔");
  process.exit(0);
}, 6000);

setTimeout(() => die("等待超时(15s)"), 15000);
