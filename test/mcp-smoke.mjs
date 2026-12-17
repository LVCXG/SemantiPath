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
for (const expected of ["sp_find", "sp_resolve", "sp_route", "sp_plan", "sp_describe", "sp_verify", "sp_list", "sp_roots", "sp_propose", "sp_capabilities", "sp_context", "sp_probe", "sp_adapt",
  "sp_hosts", "sp_pairPreview", "sp_pairApply"]) {
  if (!names.includes(expected)) die(`tools/list 缺少 ${expected}(现有: ${names.join(", ")})`);
}
if (names.includes("sp_preflight")) die("sp_preflight must stay opt-in and absent by default");
step(`工具齐备: ${names.join(", ")}`);
const findTool = tools.result.tools.find((tool) => tool.name === "sp_find");
if (!findTool?.description.includes("adapterMode") || names.includes("sp_sign"))
  die("tool descriptions must be capability-aware");
// Tool descriptions are the only instruction a fresh session sees. They must
// tell the model when to call the resolver, not talk it out of calling it.
const byName = Object.fromEntries(tools.result.tools.map((tool) => [tool.name, tool.description]));
if (!/FIRST choice/i.test(byName.sp_resolve) || !/before native file tools/i.test(byName.sp_resolve) ||
    /not required|Fallback resolver/i.test(byName.sp_resolve) ||
    !/Deferred MCP tools may be hidden/i.test(byName.sp_resolve) || !/full-workspace scan/i.test(byName.sp_resolve))
  die("sp_resolve description must state an explicit first-call trigger and deferred-tool discovery");
if (!/FIRST choice/i.test(byName.sp_route) || !/sp_verify/i.test(byName.sp_route) ||
    !/do not scan the whole workspace/i.test(byName.sp_route))
  die("sp_route description must state when to call and how to finish");
if (!/discovery only/i.test(byName.sp_find) || /Call sp_capabilities/i.test(byName.sp_find))
  die("sp_find must not demand an unrelated preflight call");
if (!/not a resolution/i.test(byName.sp_context))
  die("sp_context must be described as discovery, not resolution");
if (!/read-only/i.test(byName.sp_hosts) || !/read-only/i.test(byName.sp_pairPreview) ||
    !/explicitly confirms/i.test(byName.sp_pairApply) || !/planId/i.test(byName.sp_pairApply))
  die("pairing tool descriptions must state preview/confirm semantics");
if (!/several files or folders/i.test(byName.sp_plan) || !/strict semantics/i.test(byName.sp_plan) ||
    !/does not need to mention MCP/i.test(byName.sp_plan))
  die("sp_plan must state batch scope, strict semantics, and no mandatory MCP wording");
if (!/signed:false/i.test(byName.sp_describe) || !/registered scope/i.test(byName.sp_describe))
  die("sp_describe must state reverse lookup and scope");
for (const tool of tools.result.tools) {
  if (!/does not need to mention MCP/i.test(tool.description) || !/mcp__<server>__/.test(tool.description) ||
      !/search for SemantiPath/i.test(tool.description))
    die(`${tool.name} description must state no mandatory MCP wording, host-generated prefix, and deferred search`);
}
const applyTool = tools.result.tools.find(tool => tool.name === "sp_pairApply");
if (applyTool?.annotations?.readOnlyHint !== false || applyTool?.annotations?.destructiveHint !== false)
  die("sp_pairApply must be annotated as a non-destructive write tool");
for (const pairingTool of ["sp_pairPreview", "sp_pairApply"]) {
  const registered = tools.result.tools.find(tool => tool.name === pairingTool);
  if (!registered?.inputSchema?.properties?.lookupRoot ||
      !/workbuddy-desktop/i.test(registered.description) || !/sp_roots/i.test(registered.description))
    die(`${pairingTool} must expose lookupRoot and explain the WorkBuddy root requirement`);
}
const missingRoot = await request(18, "tools/call", { name: "sp_pairPreview", arguments: { id: "workbuddy-desktop" } });
const missingRootPayload = JSON.parse(missingRoot.result?.content?.[0]?.text || "{}");
if (!missingRoot.result?.isError || !/lookupRoot/i.test(missingRootPayload.error || ""))
  die("sp_pairPreview must reject workbuddy-desktop without lookupRoot");
step("tool descriptions give fresh sessions an explicit first-call trigger ✓");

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
if ("tree" in (contextResult.result?.structuredContent || {})) die("sp_context depth 0 must keep the flat shape");
const contextMap = await request(70, "tools/call", { name: "sp_context", arguments: { dir: sandbox, depth: 2 } });
const mapped = contextMap.result?.structuredContent;
if (contextMap.result?.isError || !Array.isArray(mapped?.tree) || mapped?.truncated !== false ||
    mapped?.depth !== 2 || !mapped.tree.some(node => node.name === "opener" && node.childCount >= 1))
  die("sp_context depth 2 did not return the bounded project map: " + JSON.stringify(contextMap.result));
if (JSON.stringify(mapped).includes("correct fixture")) die("sp_context map must not return file contents");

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

const preflightClient = new Client({ name: "sp-preflight-smoke", version: "1.0.0" });
let preflightFailure;
try {
  await preflightClient.connect(new StdioClientTransport({
    command: process.execPath, args: [server], env: { ...env, SEMANTIPATH_PREFLIGHT: "1" },
  }));
  const preflightNames = (await preflightClient.listTools()).tools.map(tool => tool.name);
  if (!preflightNames.includes("sp_preflight"))
    throw new Error("SEMANTIPATH_PREFLIGHT=1 did not register sp_preflight");
  const callPreflight = args => preflightClient.callTool({ name: "sp_preflight", arguments: args });
  const allowed = await callPreflight({ action: "read", target: "打开器/读取说明", dir: sandbox, intent: "对照测试" });
  if (allowed.isError || allowed.structuredContent?.verdict !== "allow" || allowed.structuredContent?.intent !== "对照测试" ||
      allowed.structuredContent?.resolved?.path !== checked.path ||
      !/目标核对/.test(allowed.structuredContent?.boundary || "") ||
      !/不是安全沙箱/.test(allowed.structuredContent?.boundary || ""))
    throw new Error("sp_preflight allow failed: " + JSON.stringify(allowed.structuredContent ?? allowed.content));
  const ambiguousPreflight = await callPreflight({ action: "write", target: "读取说明", dir: sandbox });
  if (ambiguousPreflight.isError || ambiguousPreflight.structuredContent?.verdict !== "block" ||
      (ambiguousPreflight.structuredContent?.candidates?.length ?? 0) < 2)
    throw new Error("sp_preflight ambiguous must block with candidates: " + JSON.stringify(ambiguousPreflight.structuredContent ?? ambiguousPreflight.content));
  const missingPreflight = await callPreflight({ action: "delete", target: path.join(sandbox, "never.txt") });
  if (missingPreflight.isError || missingPreflight.structuredContent?.verdict !== "block")
    throw new Error("sp_preflight missing target must block");
  const outsidePreflight = await callPreflight({ action: "read", target: path.join(home, "outside.txt") });
  if (outsidePreflight.isError || outsidePreflight.structuredContent?.verdict !== "block")
    throw new Error("sp_preflight out-of-scope path must block");
} catch (error) {
  preflightFailure = error;
} finally {
  try { await preflightClient.close(); } catch { /* never mask the failure */ }
}
if (preflightFailure) die("MCP preflight flow failed: " + preflightFailure.message);
step("SEMANTIPATH_PREFLIGHT=1 注册 sp_preflight：allow / ambiguous block / out-of-scope block ✓");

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
  const scopedToolNames = (await scopedClient.listTools()).tools.map(tool => tool.name);
  const names = scopedToolNames.slice().sort().join(",");
  if (names !== "sp_capabilities,sp_context,sp_describe,sp_plan,sp_probe,sp_resolve,sp_route,sp_verify")
    throw new Error("Scoped connector exposed unexpected tools: " + names);
  for (const forbidden of ["sp_find", "sp_list", "sp_roots", "sp_adapt", "sp_propose", "sp_hosts", "sp_pairPreview", "sp_pairApply"])
    if (scopedToolNames.includes(forbidden)) throw new Error("Scoped connector must not expose " + forbidden);
  const scopedContext = await scopedClient.callTool({ name: "sp_context", arguments: { dir: sandbox } });
  if (scopedContext.isError || scopedContext.structuredContent?.schemaVersion !== "semantipath.agent.v1")
    throw new Error("Scoped sp_context must work inside the selected lookup root");
  const defaultContext = await scopedClient.callTool({ name: "sp_context", arguments: {} });
  const defaultRoot = defaultContext.structuredContent?.root;
  if (defaultContext.isError || !defaultRoot || fs.realpathSync(defaultRoot) !== fs.realpathSync(sandbox))
    throw new Error("Scoped sp_context without dir must fall back to the lookup root");
  const scopedContextOutside = await scopedClient.callTool({ name: "sp_context", arguments: { dir: signRoot } });
  if (!scopedContextOutside.isError)
    throw new Error("Scoped sp_context must reject a directory outside the lookup root");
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
  const scopedPlan = await scopedClient.callTool({ name: "sp_plan", arguments: { refs: [{ text: "lookalike/读取说明" }] } });
  if (scopedPlan.isError || scopedPlan.structuredContent?.items?.[0]?.proof?.path !== checked.structuredContent.path)
    throw new Error("Scoped sp_plan must compile references inside the lookup root");
  const scopedPlanOutside = await scopedClient.callTool({ name: "sp_plan", arguments: { refs: [{ text: "读取说明", dir: signRoot }] } });
  if (!scopedPlanOutside.isError) throw new Error("Scoped sp_plan must reject a dir outside the lookup root");
  const described = await scopedClient.callTool({ name: "sp_describe", arguments: { path: checked.structuredContent.path } });
  if (described.isError || described.structuredContent?.signed !== true ||
      described.structuredContent?.titles?.zh !== "读取说明" || described.structuredContent?.pathState !== "valid")
    throw new Error("Scoped sp_describe must describe inside the lookup root");
  const describeOutside = await scopedClient.callTool({ name: "sp_describe", arguments: { path: path.join(signRoot, "sample") } });
  if (!describeOutside.isError) throw new Error("Scoped sp_describe must reject a path outside the lookup root");
} catch (error) {
  scopedFailure = error;
} finally {
  await scopedClient.close();
}
if (scopedFailure) die(scopedFailure.message);
step("独立连接器仅公开当前范围的自省、解析与核验 ✓");

const pairHome = fs.mkdtempSync(path.join(os.tmpdir(), "sp-pair-smoke-"));
const pairBin = path.join(pairHome, "bin"), cursorHome = path.join(pairHome, ".cursor");
fs.mkdirSync(pairBin, { recursive: true });
fs.mkdirSync(cursorHome, { recursive: true });
fs.writeFileSync(path.join(pairBin, process.platform === "win32" ? "cursor.cmd" : "cursor"), "");
const pairEnv = { ...env, HOME: pairHome, USERPROFILE: pairHome,
  APPDATA: path.join(pairHome, "AppData", "Roaming"), LOCALAPPDATA: path.join(pairHome, "AppData", "Local"),
  PATH: pairBin + path.delimiter + (process.env.PATH || ""), SEMANTIPATH_HOME: path.join(pairHome, "data"),
  SEMANTIPATH_APP: path.join(pairHome, "not-built.exe") };
const pairClient = new Client({ name: "sp-pair-smoke", version: "1.0.0" });
let pairFailure;
try {
  await pairClient.connect(new StdioClientTransport({ command: process.execPath, args: [server], env: pairEnv }));
  const hosts = await pairClient.callTool({ name: "sp_hosts", arguments: { refresh: true } });
  const cursorRow = hosts.structuredContent?.hosts?.find(row => row.host?.id === "cursor");
  if (hosts.isError || !cursorRow) throw new Error("isolated sp_hosts did not discover the cursor fixture");
  if (cursorRow.action !== "install" || cursorRow.instruction?.action !== "install")
    throw new Error("unexpected cursor status: " + JSON.stringify({ action: cursorRow.action, instruction: cursorRow.instruction }));
  const preview = await pairClient.callTool({ name: "sp_pairPreview", arguments: { id: "cursor" } });
  const planId = preview.structuredContent?.planId;
  if (preview.isError || !planId) throw new Error("sp_pairPreview did not return a planId");
  const configFile = path.join(cursorHome, "mcp.json");
  if (fs.existsSync(configFile)) throw new Error("sp_pairPreview must not write the host config");
  const applied = await pairClient.callTool({ name: "sp_pairApply", arguments: { id: "cursor", planId } });
  if (applied.isError || applied.structuredContent?.ok !== true)
    throw new Error("sp_pairApply failed: " + (applied.isError ? applied.content?.[0]?.text : "no ok"));
  const saved = JSON.parse(fs.readFileSync(configFile, "utf8"));
  if (!saved.mcpServers?.semantipath) throw new Error("sp_pairApply did not write mcpServers.semantipath");
  const instructionFile = path.join(cursorHome, "rules", "semantipath.mdc");
  if (!fs.readFileSync(instructionFile, "utf8").includes("SEMANTIPATH:BEGIN"))
    throw new Error("sp_pairApply did not inject the global instruction");
  const replay = await pairClient.callTool({ name: "sp_pairApply", arguments: { id: "cursor", planId } });
  if (!replay.isError) throw new Error("a used planId must be rejected");
  const after = await pairClient.callTool({ name: "sp_hosts", arguments: { refresh: true } });
  const afterRow = after.structuredContent?.hosts?.find(row => row.host?.id === "cursor");
  if (afterRow?.action !== "managed" || afterRow?.instruction?.action !== "current")
    throw new Error("expected managed config and current instruction after apply: " + JSON.stringify({ action: afterRow?.action, instruction: afterRow?.instruction }));
} catch (error) {
  pairFailure = error;
} finally {
  try { await pairClient.close(); } catch { /* never mask the pair failure */ }
  fs.rmSync(pairHome, { recursive: true, force: true });
}
if (pairFailure) die("MCP pair flow failed: " + pairFailure.message);
step("sp_hosts → sp_pairPreview → sp_pairApply 经 MCP 写入配置与指令，planId 重放被拒 ✓");

const configFile = path.join(home, "config.json");
const configData = JSON.parse(fs.readFileSync(configFile, "utf8"));
configData.features = { ...(configData.features || {}), preflight: true };
fs.writeFileSync(configFile, JSON.stringify(configData, null, 2));
const configClient = new Client({ name: "sp-preflight-config-smoke", version: "1.0.0" });
let configFailure;
try {
  await configClient.connect(new StdioClientTransport({ command: process.execPath, args: [server], env }));
  const configToolNames = (await configClient.listTools()).tools.map(tool => tool.name);
  if (!configToolNames.includes("sp_preflight"))
    throw new Error("features.preflight=true did not register sp_preflight");
  const blocked = await configClient.callTool({ name: "sp_preflight",
    arguments: { action: "read", target: path.join(home, "outside.txt") } });
  if (blocked.isError || blocked.structuredContent?.verdict !== "block")
    throw new Error("config-enabled sp_preflight must block an out-of-scope path");
} catch (error) {
  configFailure = error;
} finally {
  try { await configClient.close(); } catch { /* never mask the failure */ }
}
if (configFailure) die("MCP config-gated preflight failed: " + configFailure.message);
step("features.preflight=true 注册 sp_preflight 并拒绝越界路径 ✓");

clearTimeout(timeout);
child.kill();
cleanup();
console.log("[smoke] PASS ✔");
process.exit(0);
