import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { addRoot, setEntry } from "../src/core/store.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "src", "cli", "index.js");
const server = path.join(root, "src", "mcp", "server.js");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "sp-smoke-"));
const sandboxRoot = path.join(home, "sandbox");
const sandbox = path.join(sandboxRoot, "编程沙盒");
const env = { ...process.env, SEMANTIPATH_HOME: home, SEMANTIPATH_APP: path.join(home, "not-built.exe") };
process.env.SEMANTIPATH_HOME = home;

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

for (const [name, title, body] of [["opener", "打开器", "correct fixture"], ["lookalike", "器", "wrong fixture"]]) {
  const dir = path.join(sandbox, name);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "guide.txt"), body);
  setEntry(sandbox, name, { titles: { zh: title } });
  setEntry(dir, "guide.txt", { titles: { zh: "读取说明" } });
}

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
const [icon] = initRes.result.serverInfo.icons ?? [];
if (icon?.mimeType !== "image/png" || !icon.src.startsWith("data:image/png;base64,") ||
    !Buffer.from(icon.src.split(",")[1], "base64").equals(fs.readFileSync(path.join(root, "src/mcp/semantipath-mcp.png"))))
  die("MCP 握手未返回 SemantiPath 图标");
step(`握手完成: ${initRes.result.serverInfo.name}@${initRes.result.serverInfo.version}`);

notify("notifications/initialized");

const tools = await request(2, "tools/list", {});
const names = (tools.result?.tools || []).map((tool) => tool.name);
for (const expected of ["sp_find", "sp_resolve", "sp_route", "sp_verify", "sp_list", "sp_roots", "sp_propose", "sp_capabilities", "sp_context", "sp_probe", "sp_adapt"]) {
  if (!names.includes(expected)) die(`tools/list 缺少 ${expected}(现有: ${names.join(", ")})`);
}
step(`工具齐备: ${names.join(", ")}`);
const findTool = tools.result.tools.find((tool) => tool.name === "sp_find");
if (!findTool?.description.includes("adapterMode") || names.includes("sp_sign"))
  die("tool descriptions must be capability-aware");

const capabilities = await request(6, "tools/call", { name: "sp_capabilities", arguments: {} });
const capability = JSON.parse(capabilities.result?.content?.[0]?.text || "{}");
if (typeof capability.requiresResolveBeforeOpen !== "boolean" ||
    !["transparent", "resolve-first", "mixed"].includes(capability.adapterMode) ||
    !Array.isArray(capability.transparentAdapters) ||
    capability.virtualNamesDefault !== true || capability.naturalLanguageRoute !== true ||
    capability.strictResolution !== true || capability.customLanguageTags !== true ||
    !capability.aliasAwareHostAdapterRecommended) die("sp_capabilities contract missing");
const rootsResult = await request(10, "tools/call", { name: "sp_roots", arguments: {} });
const rootsPayload = rootsResult.result?.structuredContent;
if (!rootsPayload || !Array.isArray(rootsPayload.roots) || rootsPayload.roots.length === 0 ||
    typeof rootsPayload.totalSignatures !== "number") die("sp_roots must return registered roots and signature count");
step(`sp_roots 返回 ${rootsPayload.roots.length} 个根目录 ✓`);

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

const scopedRequest = async (id, name, args) =>
  (await request(id, "tools/call", { name, arguments: args })).result?.structuredContent;
const multiple = await scopedRequest(12, "sp_route", { text: "读取说明", dir: sandbox, limit: 1 });
if (multiple?.status !== "ambiguous" || multiple.proof !== null || multiple.matches.length !== 1)
  die("MCP limit=1 must keep ambiguous results blocked");
const scoped = await scopedRequest(13, "sp_route", { text: "打开 打开器/读取说明", dir: sandbox });
if (scoped?.status !== "resolved" || scoped.proof?.pathState !== "valid") die("MCP scoped route failed");
const checked = await scopedRequest(14, "sp_verify", { proof: scoped.proof });
if (!checked?.verified || !checked.path || fs.readFileSync(checked.path, "utf8") !== "correct fixture")
  die("MCP scoped route did not lead to the correct file content");
const exact = await scopedRequest(15, "sp_resolve", { query: "打开器/读取说明", dir: sandbox });
if (exact?.status !== "resolved" || exact.matches[0]?.path !== checked.path) die("MCP scoped resolve differs from route");
step("同名样本经 MCP 路由、核验并读取正确正文 ✓");

fs.renameSync(checked.path, path.join(path.dirname(checked.path), "moved.txt"));
fs.writeFileSync(checked.path, "different object at the old path");
const stale = await scopedRequest(16, "sp_route", { text: "打开器/读取说明", dir: sandbox });
const oldProof = await scopedRequest(17, "sp_verify", { proof: scoped.proof });
if (stale?.status !== "stale" || stale.proof !== null || oldProof?.verified !== false || oldProof.path !== null)
  die("MCP must reject a stale signature and its old proof after a path is reused");
step("原路径被其他文件占用时，MCP 拒绝旧签名和旧凭证 ✓");

const signRoot = path.join(home, "sign-test");
const signTarget = path.join(signRoot, "sample");
fs.mkdirSync(signTarget, { recursive: true });
const denied = await request(5, "tools/call", {
  name: "sp_sign",
  arguments: {
    path: signTarget,
    signature: "签名测试文件夹",
    aliases: ["测试"],
    titles: { en: "Sign Test Folder" },
  },
});
if (!(denied.error || denied.result?.isError) || fs.existsSync(path.join(signRoot, ".alias.json")))
  die("MCP must reject sp_sign without writing");
const outside = await request(11, "tools/call", { name: "sp_context", arguments: { dir: signTarget } });
if (!outside.result?.isError) die("MCP must reject an unregistered path");

addRoot(signRoot);
setEntry(signRoot, "sample", { titles: { zh: "不在选定目录" } });
const scopedClient = new Client({ name: "sp-scoped-smoke", version: "1.0.0" });
let scopedFailure;
try {
  await scopedClient.connect(new StdioClientTransport({
    command: process.execPath, args: [server, "--lookup-root", sandbox], env,
  }));
  const names = (await scopedClient.listTools()).tools.map(tool => tool.name).sort().join(",");
  if (names !== "sp_resolve,sp_route,sp_verify") throw new Error("Scoped connector exposed other tools");
  const resolve = args => scopedClient.callTool({ name: "sp_resolve", arguments: args });
  const found = await resolve({ query: "lookalike/读取说明" });
  const hidden = await resolve({ query: "不在选定目录" });
  const rejected = await resolve({ query: "不在选定目录", dir: signRoot });
  if (found.structuredContent?.status !== "resolved" || hidden.structuredContent?.status !== "not_found" || !rejected.isError)
    throw new Error("Scoped connector failed to confine lookup to the selected directory");
  const proof = (await scopedClient.callTool({ name: "sp_route", arguments: { text: "lookalike/读取说明" } })).structuredContent.proof;
  const checked = await scopedClient.callTool({ name: "sp_verify", arguments: { proof } });
  if (checked.structuredContent?.path !== found.structuredContent.matches[0].path)
    throw new Error("Scoped connector failed to verify the result");
} catch (error) {
  scopedFailure = error;
} finally {
  await scopedClient.close();
}
if (scopedFailure) die(scopedFailure.message);
step("独立连接器仅公开当前范围的解析与核验 ✓");

clearTimeout(timeout);
child.kill();
cleanup();
console.log("[smoke] PASS ✔");
process.exit(0);
