import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "src", "cli", "index.js");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "sp-sync-home-"));
const tree = fs.mkdtempSync(path.join(os.tmpdir(), "sp-sync-tree-"));
const env = { ...process.env, SEMANTIPATH_HOME: home, SEMANTIPATH_APP: path.join(home, "not-built.exe"),
  SEMANTIPATH_INSTANCE: "test-" + Math.random().toString(16).slice(2, 10) };

function step(message) {
  console.log(`[sync] ${message}`);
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
  console.error(`[sync] FAIL: ${message}`);
  cleanup();
  process.exit(1);
}

function run(...args) {
  const res = spawnSync(process.execPath, [cli, ...args], { env, encoding: "utf8" });
  if (res.status !== 0) die(`命令失败: sp ${args.join(" ")}\n${res.stdout}\n${res.stderr}`);
  return res.stdout;
}

function readAlias(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, ".alias.json"), "utf8"));
}

fs.mkdirSync(path.join(tree, "alpha"));
fs.writeFileSync(path.join(tree, "alpha", "README.md"), "# Alpha 工具\n\nAlpha 工具是一个演示用的命令行工具。\n", "utf8");
fs.mkdirSync(path.join(tree, "beta"));
fs.writeFileSync(path.join(tree, "beta", "note.txt"), "beta\n", "utf8");

step("init + scan --write");
run("init", tree);
run("scan", tree, "--write");

const initial = readAlias(tree);
if (!initial.entries.alpha?.signature?.includes("Alpha 工具")) die("scan 未生成 alpha 签名");
if (!initial.entries.alpha?.identity?.ino) die("scan 未记录 alpha 文件 ID");
const inoBefore = initial.entries.alpha.identity.ino;

step("重命名 alpha → alpha-renamed,sync --write");
fs.renameSync(path.join(tree, "alpha"), path.join(tree, "alpha-renamed"));
const out1 = run("sync", tree, "--write");
if (!out1.includes("重命名")) die(`sync 未报告重命名:\n${out1}`);
const afterRename = readAlias(tree);
if (afterRename.entries.alpha) die("旧键 alpha 仍存在");
if (!afterRename.entries["alpha-renamed"]) die("新键 alpha-renamed 未写入");
if (afterRename.entries["alpha-renamed"].signature !== initial.entries.alpha.signature) die("签名内容丢失");
if (afterRename.entries["alpha-renamed"].identity?.ino !== inoBefore) die("文件 ID 不一致");

step("移动 alpha-renamed → sub/,sync --write");
fs.mkdirSync(path.join(tree, "sub"));
fs.renameSync(path.join(tree, "alpha-renamed"), path.join(tree, "sub", "alpha-renamed"));
const out2 = run("sync", tree, "--write");
if (!out2.includes("移动")) die(`sync 未报告移动:\n${out2}`);
if (readAlias(tree).entries["alpha-renamed"]) die("已移走的条目仍在原目录");
const subAlias = readAlias(path.join(tree, "sub"));
if (!subAlias.entries["alpha-renamed"]) die("新目录未获得条目");
if (subAlias.entries["alpha-renamed"].signature !== initial.entries.alpha.signature) die("移动后签名不一致");

step("删除 beta,sync --write --prune");
fs.rmSync(path.join(tree, "beta"), { recursive: true, force: true });
const out3 = run("sync", tree, "--write", "--prune");
if (!out3.includes("丢失")) die(`sync 未报告丢失:\n${out3}`);
if (readAlias(tree).entries.beta) die("beta 未被清理");

step("find 仍能命中(用别名/签名)");
const findOut = run("find", "Alpha", "--json");
const found = JSON.parse(findOut);
if (!found.matches?.some((match) => match.path.includes("sub"))) die("find 未命中移动后的目录");

cleanup();
console.log("[sync] PASS ✔");
