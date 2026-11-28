import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "src", "cli", "index.js");
const server = path.join(root, "src", "mcp", "server.js");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "sp-smoke-"));
const sandboxRoot = path.join(home, "sandbox");
const sandbox = path.join(sandboxRoot, "编程沙盒");
const env = { ...process.env, SEMANTIPATH_HOME: home, SEMANTIPATH_APP: path.join(home, "not-built.exe") };

function step(message) {
  console.log(`[smoke] ${message}`);
}

function cleanup() {
  try {
    spawnSync(process.execPath, [cli, "exit"], { env, encoding: "utf8", timeout: 20000 });
  } catch {
    /* the controller is best-effort: never fail the test on cleanup */
  }
  try {
    fs.rmSync(home, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

function die(message) {
  console.error(`[smoke] FAIL: ${message}`);
  cleanup();
  process.exit(1);
}

step("在临时目录生成演示沙盒");
const setup = spawnSync(process.execPath, [path.join(root, "demo", "setup.mjs"), sandboxRoot], { env, encoding: "utf8" });
if (setup.status !== 0) die(`demo/setup.mjs 失败:\n${setup.stderr}`);

step("注册根目录(使用临时 SEMANTIPATH_HOME)");
const init = spawnSync(process.execPath, [cli, "init", sandbox], { env, encoding: "utf8" });
if (init.status !== 0) die(`sp init 失败:\n${init.stderr}`);
if (!init.stdout.includes("已注册")) die(`sp init 输出异常: ${init.stdout}`);

step("执行 scan --write");
const scan = spawnSync(process.execPath, [cli, "scan", sandbox, "--write"], { env, encoding: "utf8" });
if (scan.status !== 0) die(`sp scan 失败:\n${scan.stderr}`);

step("启动 MCP server(stdio)");
const child = spawn(process.execPath, [server], { env, stdio: ["pipe", "pipe", "pipe"] });
child.stderr.on("data", (chunk) => process.stderr.write(`[mcp] ${chunk}`));

let buffer = "";
const pending = new Map();
const timeout = setTimeout(() => die("等待 MCP 响应超时(20s)"), 20000);

child.stdout.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      die(`无法解析 server 输出: ${line}`);
    }
    if (message.id != null && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
  }
});

function request(id, method, params) {
  return new Promise((resolve) => {
    pending.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

function notify(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
}

const initRes = await request(1, "initialize", {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "sp-smoke", version: "0.0.1" },
});
if (initRes.error) die(`initialize 返回错误: ${JSON.stringify(initRes.error)}`);
if (initRes.result?.serverInfo?.name !== "semantipath") {
  die(`serverInfo 异常: ${JSON.stringify(initRes.result)}`);
}
step(`握手完成: ${initRes.result.serverInfo.name}@${initRes.result.serverInfo.version}`);

notify("notifications/initialized");

const tools = await request(2, "tools/list", {});
const names = (tools.result?.tools || []).map((tool) => tool.name);
for (const expected of ["sp_find", "sp_resolve", "sp_route", "sp_verify", "sp_list", "sp_propose", "sp_sign", "sp_capabilities", "sp_context", "sp_probe", "sp_adapt"]) {
  if (!names.includes(expected)) die(`tools/list 缺少 ${expected}(现有: ${names.join(", ")})`);
}
step(`工具齐备: ${names.join(", ")}`);
const findTool = tools.result.tools.find((tool) => tool.name === "sp_find");
const signTool = tools.result.tools.find((tool) => tool.name === "sp_sign");
if (!findTool?.description.includes("adapterMode") || !signTool?.description.includes("sp_capabilities"))
  die("tool descriptions must be capability-aware");

const capabilities = await request(6, "tools/call", { name: "sp_capabilities", arguments: {} });
const capability = JSON.parse(capabilities.result?.content?.[0]?.text || "{}");
if (typeof capability.requiresResolveBeforeOpen !== "boolean" ||
    !["transparent", "resolve-first", "mixed"].includes(capability.adapterMode) ||
    !Array.isArray(capability.transparentAdapters) ||
    capability.virtualNamesDefault !== true || capability.naturalLanguageRoute !== true ||
    capability.strictResolution !== true || capability.customLanguageTags !== true ||
    !capability.aliasAwareHostAdapterRecommended) die("sp_capabilities contract missing");
const contextResult = await request(7, "tools/call", { name: "sp_context", arguments: { dir: sandbox } });
if (contextResult.result?.structuredContent?.schemaVersion !== "semantipath.agent.v1") die("sp_context schema missing");

const call = await request(3, "tools/call", { name: "sp_find", arguments: { query: "图片压缩" } });
const payload = call.result?.content?.[0]?.text || "";
if (!payload.includes("project-2024-final-v2")) die(`sp_find("图片压缩") 未命中:\n${payload}`);
step('sp_find("图片压缩") 命中 project-2024-final-v2 ✓');

const call2 = await request(4, "tools/call", { name: "sp_find", arguments: { query: "canvas game" } });
const payload2 = call2.result?.content?.[0]?.text || "";
if (!payload2.includes("test-upload-3")) die(`sp_find("canvas game") 未命中:\n${payload2}`);
step('sp_find("canvas game") 命中 test-upload-3 ✓');

const routed = await request(8, "tools/call", { name: "sp_route", arguments: { text: "请打开 图片压缩 工具" } });
if (routed.result?.structuredContent?.status !== "resolved" ||
    routed.result.structuredContent.proof?.pathState !== "valid") die("sp_route strict route failed");
step("sp_route 从对话描述定位真实路径 ✓");
const verified = await request(9, "tools/call", { name: "sp_verify", arguments: { proof: routed.result.structuredContent.proof } });
if (verified.result?.structuredContent?.verified !== true || !verified.result.structuredContent.path)
  die("sp_verify failed to confirm a fresh proof");
step("sp_verify 二次核验 proof ✓");
const cliVerify = spawnSync(process.execPath, [cli, "verify", "-"], {
  env, encoding: "utf8", input: JSON.stringify(routed.result.structuredContent.proof),
});
if (cliVerify.status !== 0 || cliVerify.stdout.trim() !== routed.result.structuredContent.proof.path)
  die(`CLI sp_verify 失败: ${cliVerify.stdout}${cliVerify.stderr}`);
step("CLI sp_verify 输出真实路径 ✓");

step("sp_sign 写入 titles(多语言显示名)");
const signRoot = path.join(home, "sign-test");
const signTarget = path.join(signRoot, "sample");
fs.mkdirSync(signTarget, { recursive: true });
await request(5, "tools/call", {
  name: "sp_sign",
  arguments: {
    path: signTarget,
    signature: "签名测试文件夹",
    aliases: ["测试"],
    titles: { en: "Sign Test Folder" },
  },
});
const aliasData = JSON.parse(fs.readFileSync(path.join(signRoot, ".alias.json"), "utf8"));
if (aliasData.entries?.sample?.titles?.en !== "Sign Test Folder") {
  die(`sp_sign titles 未写入: ${JSON.stringify(aliasData.entries?.sample)}`);
}
step("sp_sign titles ✓");

clearTimeout(timeout);
child.kill();
cleanup();
console.log("[smoke] PASS ✔");
process.exit(0);
