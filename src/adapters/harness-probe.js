import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const COMMAND_TIMEOUT = 3000;
const PROBE_SCHEMA = "semantipath.harness-probe.v1";
const PROBE_TTL_MS = 15000;
const DEFAULT_RULES = JSON.parse(fs.readFileSync(new URL("./harness-rules.json", import.meta.url), "utf8"));
if (!Array.isArray(DEFAULT_RULES) || DEFAULT_RULES.some(rule => !rule || typeof rule.id !== "string" ||
    !Array.isArray(rule.executables) || !Array.isArray(rule.paths)))
  throw new Error("Invalid harness rule table");
let probeCache = null;

function probeCacheKey() {
  return JSON.stringify([
    process.cwd(), process.env.PATH, process.env.Path, process.env.CODEX_HOME,
    process.env.CODEBUDDY_CODE_GIT_BASH_PATH, process.env.SEMANTIPATH_WORKBUDDY_SDK,
    process.env.ProgramFiles,
  ]);
}

function findExecutable(name, env, platform) {
  const suffixes = platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const folder of String(env.PATH || env.Path || "").split(path.delimiter).filter(Boolean)) {
    for (const suffix of suffixes) {
      const candidate = path.join(folder, name + suffix);
      try {
        if (fs.statSync(candidate).isFile()) return path.resolve(candidate);
      } catch { /* not installed */ }
    }
  }
  return null;
}

function run(command, args, env, timeout = COMMAND_TIMEOUT) {
  const result = spawnSync(command, args, { encoding: "utf8", windowsHide: true, env, timeout, maxBuffer: 1024 * 1024 });
  if (result.error) return { code: 1, stdout: "", stderr: result.error.message };
  return { code: result.status ?? 1, stdout: result.stdout || "", stderr: result.stderr || "" };
}

function readText(file) {
  try { return fs.readFileSync(file, "utf8"); }
  catch { return ""; }
}

function exists(file) {
  try { return fs.existsSync(file); }
  catch { return false; }
}

function parseVersion(text) {
  const match = String(text || "").match(/(?:^|\s|v)(\d+)\.(\d+)\.(\d+)(?:\s|$)/);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function atLeast(version, min) {
  if (!version || !min) return false;
  for (let index = 0; index < min.length; index++) {
    if ((version[index] || 0) !== min[index]) return (version[index] || 0) > min[index];
  }
  return true;
}

function evidence(method, value) {
  return { method, value };
}

function base(id, name, overrides) {
  return {
    id,
    name,
    detected: true,
    evidence: [],
    version: null,
    configPaths: [],
    integration: "unknown",
    adapterState: "none",
    transparentPathMapping: false,
    recommended: "resolve-first",
    confidence: "verified",
    reason: "",
    ...overrides,
  };
}

function mcpServerInstalled(ctx, executable) {
  const result = ctx.run(executable, ["mcp", "list", "--json"]);
  if (result.code !== 0) return { state: "unknown", error: result.stderr.trim() || "codex mcp list failed" };
  let servers;
  try { servers = JSON.parse(result.stdout); }
  catch { return { state: "unknown", error: "Codex MCP list returned invalid JSON" }; }
  if (!Array.isArray(servers)) return { state: "unknown", error: "Codex MCP list format is unknown" };
  return { state: servers.some(item => item && item.name === "semantipath") ? "installed" : "available" };
}

function detectCodex(ctx) {
  const executable = ctx.executable("codex");
  if (!executable) return null;
  const version = ctx.run(executable, ["--version"]).stdout.trim() || null;
  const configPath = ctx.env.CODEX_HOME
    ? path.join(path.resolve(ctx.env.CODEX_HOME), "config.toml")
    : path.join(ctx.home, ".codex", "config.toml");
  const registration = mcpServerInstalled(ctx, executable);
  const adapterState = registration.state === "installed" ? "installed" :
    registration.state === "unknown" ? "unknown" : "available";
  const reason = registration.state === "installed"
    ? "Found a SemantiPath MCP entry; tools are model-callable, native file tools are not rewritten."
    : registration.state === "unknown"
      ? "CLI detected but MCP registration could not be inspected: " + registration.error
      : "CLI detected; no SemantiPath MCP entry observed. sp_resolve remains the fallback.";
  return base("codex-cli", "Codex CLI", {
    evidence: [evidence("path-executable", executable)],
    version,
    configPaths: [configPath],
    integration: "mcp-tool-call",
    adapterState,
    reason,
  });
}

function semantipathHookInstalled(text) {
  if (!text) return false;
  let config;
  try { config = JSON.parse(text); }
  catch { return false; }
  if (!config || typeof config !== "object" || Array.isArray(config)) return false;
  const links = config.hooks?.PreToolUse;
  if (!Array.isArray(links)) return false;
  return links.some(item => item && typeof item === "object" && Array.isArray(item.hooks) &&
    item.hooks.some(hook => hook && typeof hook.command === "string" &&
      /semantipath/i.test(hook.command) && /hook/i.test(hook.command)));
}

function workbuddySdkConfigured(text) {
  if (!text) return false;
  let config;
  try { config = JSON.parse(text); }
  catch { return false; }
  if (!config || typeof config !== "object" || Array.isArray(config)) return false;
  return config.adapter === "semantipath" && config.integration === "sdk-callback" && config.enabled === true;
}

function detectCodeBuddy(ctx) {
  const executable = ctx.executable("codebuddy");
  if (!executable) return null;
  const version = ctx.run(executable, ["--version"]).stdout.trim() || null;
  const parsed = parseVersion(version);
  const supported = atLeast(parsed, [1, 16, 0]);
  const bash = ctx.env.CODEBUDDY_CODE_GIT_BASH_PATH || ctx.executable("bash") ||
    (ctx.platform === "win32" && ctx.exists(path.join(ctx.env.ProgramFiles || "C:\\Program Files", "Git", "bin", "bash.exe"))
      ? path.join(ctx.env.ProgramFiles || "C:\\Program Files", "Git", "bin", "bash.exe") : null);
  const configPath = path.join(ctx.home, ".codebuddy", "settings.json");
  const installed = semantipathHookInstalled(ctx.read(configPath)) && Boolean(supported && bash);
  let adapterState = "none";
  let reason = "CLI detected but hook support was not verified.";
  if (!supported) {
    adapterState = "unsupported";
    reason = "Requires CodeBuddy Code CLI 1.16.0 or newer.";
  } else if (!bash) {
    adapterState = "unavailable";
    reason = "Git Bash was not found; hook execution cannot be verified.";
  } else if (installed) {
    adapterState = "installed";
    reason = "SemantiPath PreToolUse hook is installed; structured file inputs are mapped.";
  } else {
    adapterState = "available";
    reason = "Hook-capable CLI detected; no SemantiPath hook observed.";
  }
  return base("codebuddy-cli", "CodeBuddy Code CLI", {
    evidence: [evidence("path-executable", executable), ...(bash ? [evidence("runtime", bash)] : [])],
    version,
    configPaths: [configPath],
    integration: "pre-tool-hook",
    adapterState,
    transparentPathMapping: installed,
    recommended: installed ? "transparent" : "resolve-first",
    reason,
  });
}

function detectWorkBuddyDesktop(ctx) {
  if (ctx.platform !== "win32") return null;
  const apps = ctx.startApps();
  if (!apps.some(name => /WorkBuddy/i.test(name))) return null;
  return base("workbuddy-desktop", "WorkBuddy desktop", {
    evidence: [evidence("start-app", "WorkBuddy")],
    integration: "lookup-mcp",
    adapterState: "manual",
    confidence: "heuristic",
    reason: "Client registration detected. Connect AI can manage a lookup-only MCP entry for supported versions; verify the connector in WorkBuddy.",
  });
}

function detectWorkBuddySdk(ctx) {
  const flag = ctx.env.SEMANTIPATH_WORKBUDDY_SDK === "1";
  const marker = path.join(ctx.workspace, ".workbuddy", "semantipath.json");
  const configured = workbuddySdkConfigured(ctx.read(marker));
  if (!flag && !configured) return null;
  // The marker is repository content, so it may only ever be a heuristic claim.
  // probeHarnesses refuses to honour a heuristic claim when it derives the mode,
  // so an untrusted checkout cannot talk the agent into skipping sp_route/sp_verify.
  // Only the operator's own environment declaration is treated as verified.
  return base("workbuddy-sdk", "WorkBuddy Enterprise SDK", {
    evidence: [flag ? evidence("env", "SEMANTIPATH_WORKBUDDY_SDK=1") : evidence("config", marker)],
    configPaths: [marker],
    integration: "sdk-callback",
    adapterState: flag ? "installed" : "declared",
    transparentPathMapping: true,
    recommended: flag ? "transparent" : "resolve-first",
    confidence: flag ? "verified" : "heuristic",
    reason: flag
      ? "Host declares SDK callback registration via its environment; verify in-client before relying on transparent mapping."
      : "Workspace marker declares SDK callback registration, but repository content cannot grant transparent mapping. Set SEMANTIPATH_WORKBUDDY_SDK=1 in the host environment to opt in.",
  });
}

function detectGeneric(rule, ctx) {
  const evidenceList = [];
  for (const name of rule.executables) {
    const executable = ctx.executable(name);
    if (executable) evidenceList.push(evidence("path-executable", executable));
  }
  for (const relative of rule.paths) {
    const local = path.join(ctx.workspace, relative);
    const homeFile = path.join(ctx.home, relative);
    if (exists(local)) evidenceList.push(evidence("workspace-config", local));
    else if (exists(homeFile)) evidenceList.push(evidence("user-config", homeFile));
  }
  if (!evidenceList.length) return null;
  return base(rule.id, rule.name, {
    evidence: evidenceList,
    configPaths: rule.paths.map(item => path.join(ctx.workspace, item)),
    integration: evidenceList.some(item => item.method === "path-executable") ? "cli-or-project-config" : "project-config",
    adapterState: "none",
    confidence: "heuristic",
    reason: "Recognized harness surface. No SemantiPath adapter is registered for this harness; use sp_resolve as fallback.",
  });
}

function startAppsFromEnvironment(env, platform, runCommand) {
  if (platform !== "win32") return [];
  const powershell = findExecutable("powershell", env, platform) || "powershell.exe";
  const result = runCommand(powershell, ["-NoProfile", "-NonInteractive", "-Command",
    "Get-StartApps | Where-Object { $_.Name -match 'WorkBuddy' } | Select-Object -ExpandProperty Name"], env);
  if (result.code !== 0) return [];
  return result.stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

export function probeHarnesses(options = {}) {
  const cacheable = !options.env && !options.home && !options.workspace && !options.dir &&
    !options.platform && !options.executable && !options.run && !options.read &&
    !options.startApps && !options.rules && !options.refresh;
  if (cacheable) {
    const key = probeCacheKey();
    if (probeCache && probeCache.key === key && Date.now() - probeCache.time < PROBE_TTL_MS)
      return probeCache.value;
  }
  const env = options.env || process.env;
  const platform = options.platform || process.platform;
  const home = options.home || os.homedir();
  const workspace = path.resolve(options.workspace || options.dir || process.cwd());
  const ctx = {
    env,
    platform,
    home,
    workspace,
    executable: options.executable || ((name) => findExecutable(name, env, platform)),
    run: options.run || ((command, args) => run(command, args, env)),
    read: options.read || readText,
    exists,
    startApps: options.startApps || (() => startAppsFromEnvironment(env, platform, ctx.run)),
  };
  const rules = options.rules || DEFAULT_RULES;
  if (!Array.isArray(rules) || rules.some(rule => !rule || typeof rule.id !== "string" ||
      !Array.isArray(rule.executables) || !Array.isArray(rule.paths)))
    throw new Error("Invalid harness rule table");
  const detectors = [detectCodex, detectCodeBuddy, detectWorkBuddyDesktop, detectWorkBuddySdk];
  const harnesses = detectors.map(detector => detector(ctx)).filter(Boolean);
  for (const rule of rules) {
    const found = detectGeneric(rule, ctx);
    if (found) harnesses.push(found);
  }

  // A heuristic detection may never claim transparent mapping on its own: that
  // flag tells the agent it may skip sp_route/sp_verify, so it needs real evidence.
  const transparent = harnesses.filter(item => item.transparentPathMapping && item.confidence !== "heuristic");
  const resolveFirst = harnesses.filter(item => !transparent.includes(item));
  let mode = "resolve-first";
  if (transparent.length && !resolveFirst.length) mode = "transparent";
  else if (transparent.length && resolveFirst.length) mode = "mixed";

  const notes = [];
  if (!harnesses.length) notes.push("未发现可识别的 AI harness；按最保守模式使用 sp_resolve。");
  if (mode === "mixed") notes.push("检测到多种宿主，透明映射能力不一致；按每个宿主单独验证。");
  if (resolveFirst.some(item => item.confidence === "heuristic"))
    notes.push("部分宿主仅通过配置线索识别，未验证其工具边界。");
  const demoted = harnesses.filter(item => item.transparentPathMapping && item.confidence === "heuristic");
  if (demoted.length)
    notes.push("以下宿主声明了透明映射但证据不足，已按 resolve-first 处理：" + demoted.map(item => item.id).join("、") + "。");

  const result = {
    schemaVersion: PROBE_SCHEMA,
    generatedAt: new Date().toISOString(),
    workspace,
    mode,
    requiresResolveBeforeOpen: mode !== "transparent",
    adapters: {
      transparent: transparent.map(item => item.id),
      resolveFirst: resolveFirst.map(item => item.id),
    },
    harnesses,
    notes,
  };
  if (cacheable) probeCache = { key: probeCacheKey(), time: Date.now(), value: result };
  return result;
}

export const HARNESS_RULES = DEFAULT_RULES;
