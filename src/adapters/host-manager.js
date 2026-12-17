import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { HARNESS_RULES } from "./harness-probe.js";
import { inspectMcpConfig } from "./vscode-config.js";
import { readJsonFile } from "../core/util.js";

const LINK_NAME = "semantipath";
const WORKBUDDY = "workbuddy-desktop";
const COMMAND_TIMEOUT = 5000;

// One row per host, loaded from harness-rules.json. This is the only place
// that knows where a host keeps its MCP configuration and which key it reads.
// Adding a host is a data change; the engine below stays untouched.
const RULES = Object.fromEntries(HARNESS_RULES.map(rule => [rule.id, rule]));
const pairingOf = id => RULES[id]?.pairing || null;
const isJsonHost = id => pairingOf(id)?.kind === "json-mcp";

function jsonHostSettings(id) {
  const pairing = pairingOf(id);
  return pairing?.kind === "json-mcp"
    ? { key: pairing.key, strict: pairing.format !== "jsonc", label: pairing.label }
    : null;
}

// Expand the portable path templates used by the rule table. `~` is the user
// profile, `%APPDATA%` is the roaming app data directory. A named environment
// override replaces the profile root (COPILOT_HOME, CODEX_HOME).
function expandPath(template, env, home) {
  if (typeof template !== "string" || !template) return null;
  if (template.startsWith("%APPDATA%/")) {
    const base = env.APPDATA;
    return base && path.isAbsolute(base) ? path.join(base, template.slice("%APPDATA%/".length)) : null;
  }
  if (!template.startsWith("~/")) return path.resolve(template);
  const rest = template.slice(2);
  return path.join(home, rest);
}

function pairingTarget(id, env, home) {
  const pairing = pairingOf(id);
  if (!pairing) return null;
  const override = pairing.envHome && env[pairing.envHome] ? path.resolve(env[pairing.envHome]) : null;
  // An envHome override replaces the entire configuration root. CODEX_HOME and
  // COPILOT_HOME already point at the `.codex` / `.copilot` directory itself.
  const expand = template => {
    if (!template) return null;
    if (override && template.startsWith("~/")) {
      const parts = template.slice(2).split("/");
      if (pairing.envHomeStrips && parts[0] === pairing.envHomeStrips) parts.shift();
      return path.join(override, parts.join("/"));
    }
    return expandPath(template, env, home);
  };
  const configPath = expand(pairing.path);
  const requireDir = expand(pairing.exists);
  return configPath ? { configPath, requireDir: requireDir || path.dirname(configPath), pairing } : null;
}

function executable(name, env) {
  const suffixes = process.platform === "win32" ? [".exe", ".cmd", ""] : [""];
  for (const folder of String(env.PATH || env.Path || "").split(path.delimiter).filter(Boolean)) {
    for (const suffix of suffixes) {
      const candidate = path.join(folder, name + suffix);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return path.resolve(candidate);
    }
  }
  return null;
}

function run(command, args, env) {
  if (process.platform === "win32" && /\.(?:cmd|bat)$/i.test(command)) {
    const quote = value => "'" + String(value).replace(/'/g, "''") + "'";
    const script = `& ${quote(command)} ${args.map(quote).join(" ")}; if ($LASTEXITCODE -ne $null) { exit $LASTEXITCODE }`;
    const powershell = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64")], { encoding: "utf8", windowsHide: true, env, timeout: COMMAND_TIMEOUT, maxBuffer: 1024 * 1024 });
    if (powershell.error) throw powershell.error;
    return { code: powershell.status ?? 1, stdout: powershell.stdout || "", stderr: powershell.stderr || "" };
  }
  const result = spawnSync(command, args, { encoding: "utf8", windowsHide: true, env, timeout: COMMAND_TIMEOUT, maxBuffer: 1024 * 1024 });
  if (result.error) throw result.error;
  return { code: result.status ?? 1, stdout: result.stdout || "", stderr: result.stderr || "" };
}

function parseJson(text, label) {
  try { return JSON.parse(text); }
  catch { throw new Error(`${label} contains invalid JSON. Inspect the configuration and any saved backup before retrying.`); }
}

function hash(text) { return crypto.createHash("sha256").update(text).digest("hex"); }
function fingerprint(value) {
  const canonical = item => Array.isArray(item) ? item.map(canonical) : item && typeof item === "object"
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, canonical(item[key])])) : item;
  return hash(JSON.stringify(canonical(value)));
}

function pairingsPath(options) {
  const env = options.env || process.env;
  const dir = options.dataDir || env.SEMANTIPATH_HOME || path.join(options.home || os.homedir(), ".semantipath");
  return path.join(dir, "host-pairings.json");
}

function readPairings(options) {
  const file = pairingsPath(options);
  if (!fs.existsSync(file)) return { version: 1, hosts: {} };
  const value = parseJson(fs.readFileSync(file, "utf8"), "SemantiPath host pairing ledger");
  if (!value || value.version !== 1 || !value.hosts || typeof value.hosts !== "object" || Array.isArray(value.hosts))
    throw new Error("SemantiPath host pairing ledger is invalid; no host configuration was changed.");
  return value;
}

function savePairing(options, id, record) {
  const file = pairingsPath(options);
  const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  const data = readPairings(options);
  data.hosts[id] = record;
  atomicWrite(file, JSON.stringify(data, null, 2) + "\n", before == null ? null : hash(before));
}

function clearPairing(options, id) {
  const file = pairingsPath(options);
  if (!fs.existsSync(file)) return;
  const before = fs.readFileSync(file, "utf8"), data = readPairings(options);
  delete data.hosts[id];
  atomicWrite(file, JSON.stringify(data, null, 2) + "\n", hash(before));
}

function ownedRecord(options, id) { return readPairings(options).hosts[id] || null; }
function ownsConfig(record, value) {
  const current = fingerprint(value);
  return record?.fingerprint === current || record?.status === "pending" && record.desiredFingerprint === current;
}

function backup(file, dataDir, id) {
  if (!fs.existsSync(file)) return null;
  const dir = path.join(dataDir, "host-backups");
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `${id}-${Date.now()}-${crypto.randomBytes(3).toString("hex")}${path.extname(file)}`);
  fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL);
  return target;
}

function atomicWrite(file, text, expectedHash) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  if ((current == null ? null : hash(current)) !== expectedHash)
    throw new Error("Host configuration changed after preview. Refresh the preview before applying.");
  const temp = `${file}.${crypto.randomBytes(8).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(temp, text, { flag: "wx" });
    fs.renameSync(temp, file);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

function locateCodexDesktop(env, runCommand) {
  if (process.platform !== "win32") return null;
  const powershell = path.join(env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = String.raw`
$package = Get-AppxPackage -Name OpenAI.Codex -ErrorAction SilentlyContinue | Select-Object -First 1
if ($package) { $package.Version.ToString(); return }
# The desktop executable can be named ChatGPT.exe. Check its package identity.
$session = (Get-Process -Id $PID).SessionId
foreach ($app in (Get-Process -Name ChatGPT,Codex -ErrorAction SilentlyContinue)) {
  if ($app.SessionId -eq $session -and $app.Path -match '\\WindowsApps\\OpenAI\.Codex_([0-9.]+)_[^\\]+\\') {
    $Matches[1]; return
  }
}`;
  try {
    const { code, stdout } = runCommand(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], env);
    const version = stdout.trim();
    return code === 0 && /^\d+(?:\.\d+){3}$/.test(version) ? version : null;
  } catch { return null; }
}

function locateStartApps(env, runCommand) {
  if (process.platform !== "win32") return [];
  const powershell = path.join(env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  try {
    const result = runCommand(powershell, ["-NoProfile", "-NonInteractive", "-Command",
      "Get-StartApps | Where-Object { $_.AppID -in 'WorkBuddy.WorkBuddy','Microsoft.VisualStudioCode' } | Select-Object -ExpandProperty AppID"], env);
    return result.code === 0 ? result.stdout.trim().split(/\r?\n/) : [];
  } catch { return []; }
}

function workBuddyVersion(env, runCommand) {
  if (process.platform !== "win32") return null;
  const powershell = path.join(env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = String.raw`
$shell = New-Object -ComObject WScript.Shell
foreach ($base in @($env:APPDATA, $env:ProgramData)) {
  if (!$base) { continue }
  $link = Join-Path $base 'Microsoft\Windows\Start Menu\Programs\WorkBuddy.lnk'
  if (!(Test-Path -LiteralPath $link -PathType Leaf)) { continue }
  $app = $shell.CreateShortcut($link)
  if ($app.Arguments -or [IO.Path]::GetFileName($app.TargetPath) -ne 'WorkBuddy.exe') { return }
  (Get-Item -LiteralPath $app.TargetPath).VersionInfo.FileVersion
  return
}`;
  try {
    const result = runCommand(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], env);
    return result.code === 0 ? result.stdout.trim() : null;
  } catch { return null; }
}

// A host may declare that its config directory alone is not proof of a real
// installation (the VS Code Copilot extension leaves lock files in ~/.copilot/ide).
function hostDirectoryPresent(directory, pairing) {
  if (!directory) return false;
  try {
    if (!fs.lstatSync(directory).isDirectory()) return false;
    const only = pairing?.detect?.rejectDirOnly;
    return !only || fs.readdirSync(directory).some(name => name !== only);
  } catch { return false; }
}

// Capability probe: a host is pairable when the configuration directory it
// actually reads is present and no rule-level blocker applies. No version list
// is involved — an update cannot silently invalidate pairing.
function pairingProbe(id, options, env, home) {
  const pairing = pairingOf(id);
  if (!pairing || pairing.kind === "manual") return { configurable: false, reason: pairing?.reason || "该宿主需要手动接入。" };
  const target = pairingTarget(id, env, home);
  if (!target) return { configurable: false, reason: `无法确定 ${RULES[id].name} 的用户级配置路径。` };
  const detect = pairing.detect || {};
  const denied = (detect.denyEnv || []).some(name => env[name]);
  // A declared config directory blocks pairing only when it points somewhere
  // other than the default. WorkBuddy exports the default to child processes.
  const customDir = (detect.configDirVars || []).some(name => {
    const value = env[name];
    return value && path.resolve(value).toLowerCase() !== path.resolve(target.requireDir).toLowerCase();
  });
  if (denied || customDir) return { configurable: false, reason: "检测到自定义配置目录或实例号，请按文档手动接入。" };
  if (detect.startApp && !(options.startApps?.() || []).includes(detect.startApp))
    return { configurable: false, reason: "未在已安装应用列表中找到该宿主。", target };
  if (!hostDirectoryPresent(target.requireDir, pairing))
    return { configurable: false, reason: `未找到 ${RULES[id].name} 的用户级配置目录。请先在客户端中启动一次。`, target };
  return { configurable: true, reason: `已找到 ${RULES[id].name} 的用户级 MCP 配置。配对后请在客户端刷新连接器并确认工具可用。`, target };
}

export function discoverHosts(options = {}) {
  const env = options.env || process.env;
  const home = options.home || os.homedir();
  const exists = options.exists || fs.existsSync;
  const runCommand = options.run || run;
  const hosts = [];
  const findExecutable = options.executable || executable;
  const apps = !options.only || ["workbuddy-desktop", "vscode"].includes(options.only)
    ? locateStartApps(env, runCommand) : [];
  const startApps = () => options.detectWorkBuddy && !apps.includes("WorkBuddy.WorkBuddy")
    ? [...apps, "WorkBuddy.WorkBuddy"] : apps;
  const emit = (id, detail) => {
    const rule = RULES[id];
    if (!rule) return;
    hosts.push({ id, name: rule.name, detected: true, ...detail });
  };

  const codex = findExecutable(pairingOf("codex-cli")?.executable || "codex", env);
  if (codex && (!options.only || options.only === "codex-cli")) {
    const version = runCommand(codex, ["--version"], env).stdout.trim();
    const list = runCommand(codex, pairingOf("codex-cli")?.detect?.probe || ["mcp", "list", "--json"], env);
    options.rememberCodexList?.(list);
    const target = pairingTarget("codex-cli", env, home);
    emit("codex-cli", { version, integration: "mcp", mode: "tool-call", configurable: list.code === 0,
      configPath: target?.configPath,
      reason: list.code === 0 ? "MCP server registration is available; file access remains an explicit MCP tool call." : list.stderr.trim() });
  }

  const codebuddy = findExecutable(pairingOf("codebuddy-cli")?.executable || "codebuddy", env);
  if (codebuddy && (!options.only || options.only === "codebuddy-cli")) {
    const version = runCommand(codebuddy, ["--version"], env).stdout.trim();
    const configPath = pairingTarget("codebuddy-cli", env, home)?.configPath;
    // Capability probe: a hook that spawns a shell needs a shell. Version is
    // reported for diagnostics only and never gates pairing.
    const knownBash = [env.CODEBUDDY_CODE_GIT_BASH_PATH, findExecutable("bash", env),
      process.platform === "win32" && path.join(env.ProgramFiles || "C:\\Program Files", "Git", "bin", "bash.exe")].find(item => item && exists(item) && item);
    emit("codebuddy-cli", { version, integration: "pre-tool-hook",
      mode: knownBash ? "transparent-structured-files" : "manual", configurable: Boolean(knownBash),
      configPath, ...(knownBash ? { shellPath: knownBash } : {}),
      reason: knownBash ? "Hook support detected; user-scope changes apply across projects and require /hooks review or a new session." :
        "Git Bash was not found; hook execution cannot be verified." });
  }

  if (!options.only || options.only === "codex-desktop") {
    const version = locateCodexDesktop(env, runCommand);
    if (version) emit("codex-desktop", { version, integration: "manual-mcp", mode: "manual", configurable: false,
      reason: "选择签名库后复制配对命令，在 PowerShell 中执行。重开 Codex 后，在设置 → 插件 → MCPs 核对服务，并在本地新会话调用 sp_resolve。" });
  }

  if ((!options.only || options.only === WORKBUDDY) && (options.detectWorkBuddy?.() ?? apps.includes("WorkBuddy.WorkBuddy"))) {
    const version = workBuddyVersion(env, runCommand);
    const probe = pairingProbe(WORKBUDDY, { ...options, startApps }, env, home);
    emit(WORKBUDDY, { version, integration: probe.configurable ? "mcp" : "manual-mcp",
      mode: probe.configurable ? "tool-call" : "manual", configurable: probe.configurable,
      ...(probe.target?.configPath ? { configPath: probe.target.configPath } : {}), reason: probe.reason });
  }

  if ((!options.only || options.only === "vscode") && apps.includes("Microsoft.VisualStudioCode")) {
    const probe = pairingProbe("vscode", { ...options, startApps }, env, home);
    emit("vscode", { integration: probe.configurable ? "mcp" : "manual-mcp",
      mode: probe.configurable ? "tool-call" : "manual", configurable: probe.configurable,
      ...(probe.target?.configPath ? { configPath: probe.target.configPath } : {}), reason: probe.reason });
  }

  for (const rule of HARNESS_RULES) {
    if (["vscode", WORKBUDDY, "codex-cli", "codebuddy-cli", "codex-desktop"].includes(rule.id)) continue;
    if (options.only && options.only !== rule.id) continue;
    const command = rule.executables.map(name => findExecutable(name, env)).find(Boolean);
    const target = pairingTarget(rule.id, env, home);
    const isExtension = Boolean(target && target.pairing.path.startsWith("%APPDATA%/Code/User/globalStorage") &&
      hostDirectoryPresent(target.requireDir, target.pairing));
    if (!command && !isExtension) continue;
    if (command && target?.pairing.detect?.rejectExecutableDir &&
        path.basename(path.dirname(command)).toLowerCase() === target.pairing.detect.rejectExecutableDir) continue;
    const probe = pairingProbe(rule.id, { ...options, startApps }, env, home);
    emit(rule.id, {
      integration: probe.configurable ? "mcp" : "resolve-first", mode: probe.configurable ? "tool-call" : "manual",
      configurable: probe.configurable,
      ...(probe.target?.configPath ? { configPath: probe.target.configPath } : {}), reason: probe.reason,
    });
  }
  return hosts;
}

function getCodexServers(host, options) {
  const result = options.codexList || (options.run || run)(host.executable, ["mcp", "list", "--json"], options.env || process.env);
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Codex MCP list failed.");
  const parsed = parseJson(result.stdout, "Codex MCP list");
  if (!Array.isArray(parsed)) throw new Error("Unknown Codex MCP list format; no configuration was changed.");
  return parsed.map(item => {
    if (item.name !== LINK_NAME) return item;
    const detail = (options.run || run)(host.executable, ["mcp", "get", LINK_NAME, "--json"], options.env || process.env);
    if (detail.code !== 0) throw new Error("Codex MCP entry changed during inspection; refresh the preview.");
    return canonicalCodexEntry(parseJson(detail.stdout, "Codex MCP entry"));
  });
}

function readCodeBuddy(text) {
  const config = text == null ? {} : parseJson(text, "CodeBuddy settings");
  if (!config || typeof config !== "object" || Array.isArray(config) || config.hooks != null &&
      (typeof config.hooks !== "object" || Array.isArray(config.hooks)) ||
      config.hooks?.PreToolUse != null && (!Array.isArray(config.hooks.PreToolUse) ||
      config.hooks.PreToolUse.some(item => !item || typeof item !== "object" || !Array.isArray(item.hooks))))
    throw new Error("Unknown CodeBuddy hooks configuration; no changes were made.");
  return config;
}

function assertScope(record, file) {
  if (record?.configPath && path.resolve(record.configPath).toLowerCase() !== path.resolve(file).toLowerCase())
    throw new Error("The managed pairing belongs to a different host configuration directory. Remove it from that directory before changing scope.");
}

function assertObserved(file, expectedHash) {
  const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  if ((current == null ? null : hash(current)) !== expectedHash)
    throw new Error("Host configuration changed after preview. Refresh the preview before applying.");
}

function canonicalCodexEntry(raw) {
  if (!raw || raw.name !== LINK_NAME || !raw.transport || typeof raw.transport !== "object")
    throw new Error("Unknown Codex MCP entry format; no configuration was changed.");
  const transport = raw.transport;
  return { name: raw.name, enabled: raw.enabled ?? true,
    transport: { ...transport, ...(transport.type === "stdio" ? {
      args: transport.args || [], env: transport.env || {}, env_vars: transport.env_vars || [], cwd: transport.cwd ?? null,
    } : {}) }, enabled_tools: raw.enabled_tools ?? null, disabled_tools: raw.disabled_tools ?? null,
    startup_timeout_sec: raw.startup_timeout_sec ?? null, tool_timeout_sec: raw.tool_timeout_sec ?? null };
}

function desiredCodexEntry(files) {
  return canonicalCodexEntry({ name: LINK_NAME, transport: { type: "stdio", command: files.node,
    args: [files.server], env: { ...(files.app ? { SEMANTIPATH_APP: files.app } : {}),
      ...(files.home ? { SEMANTIPATH_HOME: files.home } : {}) } } });
}

function installFiles(options) {
  const env = options.env || process.env;
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const node = env.SEMANTIPATH_NODE || process.execPath;
  const server = env.SEMANTIPATH_MCP_SERVER || path.resolve(moduleDir, "../mcp/server.js");
  // Only an explicit declaration or a real installation may be paired. A build
  // output directory is deliberately not a candidate: pairing it once made a
  // host load a server.js that was days behind the source it was edited from.
  const appCandidates = [path.resolve(moduleDir, "../../SemantiPath.exe"),
    path.resolve(moduleDir, "../../../SemantiPath.exe"),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs", "SemantiPath", "SemantiPath.exe")].filter(Boolean);
  const app = env.SEMANTIPATH_APP || appCandidates.find(candidate => fs.existsSync(candidate)) || null;
  return { node, server, app, home: env.SEMANTIPATH_HOME };
}

function previewJsonHost(host, options) {
  const current = inspectMcpConfig(host.configPath, jsonHostSettings(host.id));
  const owned = ownedRecord(options, host.id);
  const rule = RULES[host.id];
  const lookupRootEnabled = Boolean(rule?.pairing?.lookupRoot);
  const lookupRoot = lookupRootEnabled ? options.lookupRoot ?? owned?.lookupRoot : undefined;
  if (lookupRootEnabled && options.lookupRoot != null) {
    const roots = readJsonFile(path.join(path.dirname(pairingsPath(options)), "config.json"))?.roots;
    if (!path.isAbsolute(lookupRoot) || lookupRoot.startsWith("\\\\") || !Array.isArray(roots) ||
        !roots.some(root => path.resolve(root).toLowerCase() === path.resolve(lookupRoot).toLowerCase()) ||
        !fs.lstatSync(lookupRoot, { throwIfNoEntry: false })?.isDirectory() || fs.realpathSync(lookupRoot).startsWith("\\\\"))
      throw new Error("请选择可用且已登记的本地签名库。");
  }
  const { command, args, env } = desiredCodexEntry(installFiles(options)).transport;
  const desired = { type: "stdio", command, args: lookupRootEnabled ? [...args, "--lookup-root", lookupRoot] : args,
    env: lookupRootEnabled ? { SEMANTIPATH_HOME: path.dirname(pairingsPath(options)) } : env,
    ...(rule?.pairing?.extra || {}) };
  if (![command, ...args].every(file => path.isAbsolute(file) && fs.statSync(file, { throwIfNoEntry: false })?.isFile()))
    throw new Error("SemantiPath 的 Node 或 MCP 入口文件不存在，请检查安装目录。");
  const existing = current.entry;
  const present = existing !== undefined;
  const matches = present && fingerprint(existing) === fingerprint(desired);
  let action = owned ? "repair-missing" : "install";
  let warning = host.reason;
  if (present && ownsConfig(owned, existing)) action = matches ? "managed" : "update";
  else if (present) {
    action = matches ? "external" : "conflict";
    warning = matches ? "已有兼容的 SemantiPath 条目，由宿主用户管理。"
      : `${host.name} 已有同名条目或受管条目已被编辑。请核对后重试。`;
  }
  if (lookupRootEnabled && !lookupRoot && !present) action = "select-root";
  const changes = ["install", "repair-missing", "update"].includes(action)
    ? [{ file: host.configPath, operation: action === "update" ? "replace-owned-mcp-server" : "add-mcp-server",
      name: LINK_NAME, command: desired }] : [];
  const result = { host, action, changes, observedHash: current.raw == null ? null : hash(current.raw), warnings: [warning],
    ...(lookupRootEnabled ? { lookupRoot } : {}) };
  return { ...result, planId: hash(JSON.stringify(result)) };
}

function codebuddyHook(options) {
  const env = options.env || process.env;
  const node = (env.SEMANTIPATH_NODE || process.execPath).replace(/\\/g, "/");
  const script = (env.SEMANTIPATH_CODEBUDDY_HOOK || fileURLToPath(new URL("./codebuddy-cli-hook.mjs", import.meta.url))).replace(/\\/g, "/");
  const quote = value => process.platform === "win32"
    ? `"${value.replace(/"/g, '\\"')}"`
    : `'${value.replace(/'/g, "'\\''")}'`;
  return { matcher: "^(Read|Write|Edit|NotebookEdit|mcp__[^ ]+__(read_file|write_file|edit_file))$",
    hooks: [{ type: "command", command: `${quote(node)} ${quote(script)}`, timeout: 10 }] };
}

export function previewHost(id, options = {}) {
  const host = options.discoveredHost || discoverHosts({ ...options, only: id }).find(item => item.id === id);
  if (!host) throw new Error("The selected AI host is not installed or was not discovered.");
  if (host.configPath) assertScope(ownedRecord(options, id), host.configPath);
  if (!host.configurable) {
    const result = { host, action: "manual", changes: [], warnings: [host.reason] };
    result.planId = hash(JSON.stringify(result));
    return result;
  }
  if (isJsonHost(id)) return previewJsonHost(host, options);
  if (id === "codex-cli") {
    const codex = (options.executable || executable)("codex", options.env || process.env);
    const current = getCodexServers({ ...host, executable: codex }, options);
    const existing = current.find(item => item.name === LINK_NAME);
    const files = installFiles(options);
    const desired = desiredCodexEntry(files);
    const compatible = existing && fingerprint(existing) === fingerprint(desired);
    const owned = ownedRecord(options, id);
    const isOwned = existing && ownsConfig(owned, existing);
    const action = !existing ? owned ? "repair-missing" : "install" :
      isOwned ? compatible ? "managed" : "update" : compatible ? "external" : "conflict";
    const result = { host, action,
      changes: action === "install" || action === "repair-missing" ? [{ file: host.configPath, operation: "add-mcp-server", name: LINK_NAME, command: desired }] :
        action === "update" ? [{ file: host.configPath, operation: "replace-owned-mcp-server", previous: existing, command: desired }] : [],
      observedHash: fs.existsSync(host.configPath) ? hash(fs.readFileSync(host.configPath, "utf8")) : null,
      warnings: action === "external" ? ["A compatible SemantiPath MCP entry exists but was not installed by this SemantiPath instance; it will not be removed or changed."] :
        action === "conflict" ? ["A different MCP server already uses the name semantipath; it will not be overwritten."] :
        action === "update" ? ["The previously managed MCP entry differs from the current app version and will be replaced after confirmation."] : [] };
    result.planId = hash(JSON.stringify(result));
    return result;
  }
  if (id === "codebuddy-cli") {
    const file = host.configPath;
    let raw = null, config = {};
    if (fs.existsSync(file)) {
      raw = fs.readFileSync(file, "utf8");
      config = readCodeBuddy(raw);
    }
    const hook = codebuddyHook(options);
    const links = config.hooks?.PreToolUse || [];
    const matching = links.filter(item => item.matcher === hook.matcher);
    const existing = matching[0];
    const owned = ownedRecord(options, id);
    const isOwned = existing && matching.length === 1 && ownsConfig(owned, existing);
    const exact = existing && JSON.stringify(existing.hooks) === JSON.stringify(hook.hooks);
    const action = !existing ? owned ? "repair-missing" : "install" :
      matching.length !== 1 ? "conflict" : isOwned ? exact ? "managed" : "update" : exact ? "external" : "conflict";
    const result = { host, action,
      changes: action === "install" || action === "repair-missing" ? [{ file, operation: "append-pre-tool-hook", hook }] :
        action === "update" ? [{ file, operation: "replace-owned-hook", previous: existing, hook }] : [],
      observedHash: raw == null ? null : hash(raw),
      warnings: action === "external" ? ["A matching hook exists but is not owned by this SemantiPath installation; it will not be removed or changed."] :
        action === "conflict" ? ["A different or duplicate PreToolUse hook matches the same tools; no configuration will be changed."] :
        action === "update" ? ["The previously managed hook differs from the current app version and will be replaced after confirmation."] :
        ["This user-scope hook applies to matching file tools across projects. CodeBuddy loads a session snapshot; review with /hooks or start a new session after installation."] };
    result.planId = hash(JSON.stringify(result));
    return result;
  }
  return { host, action: "manual", changes: [], warnings: [host.reason] };
}

let statusCache;

export function hostStatuses(options = {}) {
  const cacheable = !options.run && !options.home && !options.env && !options.dataDir && !options.executable && !options.exists && !options.detectWorkBuddy;
  if (cacheable && !options.refresh && statusCache && Date.now() - statusCache.time < 30_000)
    return statusCache.rows;
  let codexList;
  const checkedAt = new Date().toISOString();
  const rows = discoverHosts({ ...options, rememberCodexList: list => { codexList = list; } }).map(host => {
    const lookupRootScoped = Boolean(pairingOf(host.id)?.lookupRoot);
    try {
      const { action, warnings, lookupRoot } = previewHost(host.id, { ...options, discoveredHost: host, codexList });
      return { host, action, warnings, checkedAt, lookupRoot, ...(lookupRootScoped ? { lookupRootScoped: true } : {}) };
    } catch (error) {
      return { host, action: "error", warnings: [error.message], checkedAt,
        ...(lookupRootScoped ? { lookupRootScoped: true } : {}) };
    }
  });
  if (cacheable) statusCache = { time: Date.now(), rows };
  return rows;
}

export function installHost(id, options = {}) {
  statusCache = undefined;
  const preview = previewHost(id, options);
  if (options.previewId !== preview.planId) throw new Error("A current configuration preview is required before installation.");
  if (preview.action === "managed") return { ok: true, unchanged: true, host: preview.host };
  if (pairingOf(id)?.lookupRoot && !options.lookupRoot) throw new Error("请选择签名库并重新预览。");
  if (preview.action === "external" || preview.action === "conflict" || preview.action === "manual")
    throw new Error(preview.warnings.join(" ") || "This host configuration is not owned by SemantiPath.");
  const env = options.env || process.env;
  const dataDir = options.dataDir || env.SEMANTIPATH_HOME || path.join(os.homedir(), ".semantipath");
  if (isJsonHost(id)) {
    const { file, command } = preview.changes[0];
    const current = inspectMcpConfig(file, jsonHostSettings(id));
    if ((current.raw == null ? null : hash(current.raw)) !== preview.observedHash)
      throw new Error("Host configuration changed after preview. Refresh and retry.");
    const next = current.edit(command);
    const previous = ownedRecord(options, id);
    const backupPath = backup(file, dataDir, id);
    const desiredFingerprint = fingerprint(command);
    const record = { configPath: file, status: "pending", backupPath, lookupRoot: preview.lookupRoot,
      fingerprint: current.entry === undefined ? undefined : fingerprint(current.entry), desiredFingerprint,
      createdServers: !current.hasServers || previous?.createdServers === true,
      createdFile: current.raw == null || previous?.createdFile === true };
    savePairing(options, id, record);
    atomicWrite(file, next, preview.observedHash);
    const saved = inspectMcpConfig(file, jsonHostSettings(id)).entry;
    if (saved === undefined || fingerprint(saved) !== desiredFingerprint)
      throw new Error("无法核对宿主配置，原文件的备份已保留。");
    savePairing(options, id, { ...record, status: "installed", fingerprint: desiredFingerprint });
    return { ok: true, backupPath, host: preview.host, mode: "tool-call" };
  }
  if (id === "codex-cli") {
    const host = preview.host, codex = (options.executable || executable)("codex", env), files = installFiles(options);
    assertObserved(host.configPath, preview.observedHash);
    const backupPath = backup(host.configPath, dataDir, id);
    const previous = preview.changes[0]?.previous;
    savePairing(options, id, { status: "pending", configPath: host.configPath,
      fingerprint: ownedRecord(options, id)?.fingerprint,
      desiredFingerprint: fingerprint(desiredCodexEntry(files)), backupPath });
    if (previous) {
      const remove = (options.run || run)(codex, ["mcp", "remove", LINK_NAME], env);
      if (remove.code !== 0) throw new Error(remove.stderr.trim() || "Codex could not replace the managed MCP entry.");
    }
    const command = ["mcp", "add", LINK_NAME];
    for (const [key, value] of Object.entries(desiredCodexEntry(files).transport.env))
      command.push("--env", `${key}=${value}`);
    command.push("--", files.node, files.server);
    const result = (options.run || run)(codex, command, env);
    if (result.code !== 0) {
      if (previous) {
        const restore = ["mcp", "add", LINK_NAME];
        for (const [key, value] of Object.entries(previous.transport.env || {})) restore.push("--env", `${key}=${value}`);
        restore.push("--", previous.transport.command, ...(previous.transport.args || []));
        const rollback = (options.run || run)(codex, restore, env);
        if (rollback.code === 0) savePairing(options, id, { status: "installed", configPath: host.configPath,
          fingerprint: fingerprint(previous), backupPath });
      }
      throw new Error(result.stderr.trim() || "Codex MCP registration failed.");
    }
    const saved = getCodexServers({ ...host, executable: codex }, options).find(item => item.name === LINK_NAME);
    if (!saved || fingerprint(saved) !== fingerprint(desiredCodexEntry(files)))
      throw new Error("Codex did not persist the SemantiPath MCP entry; inspect its configuration and retry.");
    savePairing(options, id, { status: "installed", configPath: host.configPath, fingerprint: fingerprint(saved), backupPath });
    return { ok: true, backupPath, host: preview.host, mode: "tool-call" };
  }
  if (id === "codebuddy-cli") {
    const { file } = preview.changes[0], before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
    assertObserved(file, preview.observedHash);
    const config = readCodeBuddy(before);
    const change = preview.changes[0], hook = change.hook;
    config.hooks = config.hooks || {};
    const existingIndex = (config.hooks.PreToolUse || []).findIndex(item => item.matcher === hook.matcher);
    if (change.operation === "replace-owned-hook" && existingIndex < 0)
      throw new Error("The managed CodeBuddy hook changed after preview; generate a new preview.");
    if (change.operation === "replace-owned-hook") config.hooks.PreToolUse.splice(existingIndex, 1, hook);
    else config.hooks.PreToolUse = [...(config.hooks.PreToolUse || []), hook];
    const backupPath = backup(file, dataDir, id);
    savePairing(options, id, { status: "pending", configPath: file, fingerprint: ownedRecord(options, id)?.fingerprint,
      desiredFingerprint: fingerprint(hook), backupPath });
    atomicWrite(file, JSON.stringify(config, null, 2) + "\n", before == null ? null : hash(before));
    const saved = parseJson(fs.readFileSync(file, "utf8"), "Updated CodeBuddy settings");
    const installed = (saved.hooks?.PreToolUse || []).find(item => item.matcher === hook.matcher && JSON.stringify(item.hooks) === JSON.stringify(hook.hooks));
    if (!installed)
      throw new Error("CodeBuddy did not persist the SemantiPath hook; inspect the configuration and restore the saved backup if needed.");
    savePairing(options, id, { status: "installed", configPath: file, fingerprint: fingerprint(installed), backupPath });
    return { ok: true, backupPath, host: preview.host, mode: "transparent-structured-files", restartRequired: true };
  }
  throw new Error("No installer is available for this AI host.");
}

// Read-only format description used by the desktop UI when it copies a manual
// MCP snippet or registration command. The kind, key and extra fields come
// from the same rule table the installer uses, so the two cannot drift apart.
export function hostConfigFormat(id) {
  const rule = RULES[id];
  const pairing = pairingOf(id);
  if (!rule || !pairing) return null;
  if (pairing.kind === "json-mcp") return { id, kind: "json", key: pairing.key, format: pairing.format,
    label: pairing.label, extra: { ...(pairing.extra || {}) } };
  if (pairing.kind === "manual" && pairing.copy === "codex-cli")
    return { id, kind: "codex-cli", label: rule.name };
  return null;
}

export function removeHost(id, options = {}) {
  statusCache = undefined;
  const hosts = discoverHosts({ ...options, only: id }), host = hosts.find(item => item.id === id);
  if (!host) throw new Error("The selected AI host is not installed.");
  if (host.configPath) assertScope(ownedRecord(options, id), host.configPath);
  const env = options.env || process.env;
  const dataDir = options.dataDir || env.SEMANTIPATH_HOME || path.join(os.homedir(), ".semantipath");
  if (isJsonHost(id) && host.configurable) {
    const file = host.configPath;
    const current = inspectMcpConfig(file, jsonHostSettings(id));
    const ownership = ownedRecord(options, id);
    if (current.entry === undefined) { clearPairing(options, id); return { ok: true, unchanged: true }; }
    if (!ownsConfig(ownership, current.entry))
      throw new Error("SemantiPath 条目不属于本次安装或已被编辑。请在宿主中核对后重试。");
    const next = current.edit(undefined, ownership.createdServers);
    const backupPath = backup(file, dataDir, id);
    const observedHash = hash(current.raw);
    if (ownership.createdFile && next === "{}\n") {
      assertObserved(file, observedHash);
      fs.unlinkSync(file);
    } else atomicWrite(file, next, observedHash);
    if (inspectMcpConfig(file, jsonHostSettings(id)).entry !== undefined)
      throw new Error("SemantiPath 条目仍存在，请核对配置与备份。");
    clearPairing(options, id);
    return { ok: true, backupPath, removed: LINK_NAME };
  }
  if (id === "codex-cli") {
    const current = getCodexServers({ ...host, executable: (options.executable || executable)("codex", env) }, options);
    const existing = current.find(item => item.name === LINK_NAME);
    if (!existing) { clearPairing(options, id); return { ok: true, unchanged: true }; }
    const ownership = ownedRecord(options, id);
    if (!ownsConfig(ownership, existing))
      throw new Error("The Codex MCP entry is not owned by this SemantiPath installation or was edited; refusing to remove it.");
    const before = fs.existsSync(host.configPath) ? fs.readFileSync(host.configPath, "utf8") : null;
    const backupPath = backup(host.configPath, dataDir, id);
    const result = (options.run || run)((options.executable || executable)("codex", env), ["mcp", "remove", LINK_NAME], env);
    if (result.code !== 0) throw new Error(result.stderr.trim() || "Codex MCP removal failed.");
    if (getCodexServers({ ...host, executable: (options.executable || executable)("codex", env) }, options).some(item => item.name === LINK_NAME))
      throw new Error("Codex still reports the SemantiPath MCP entry after removal; inspect the saved backup.");
    clearPairing(options, id);
    return { ok: true, backupPath, removed: LINK_NAME, previousHash: before == null ? null : hash(before) };
  }
  if (id === "codebuddy-cli") {
    if (!fs.existsSync(host.configPath)) { clearPairing(options, id); return { ok: true, unchanged: true }; }
    const before = fs.readFileSync(host.configPath, "utf8"), config = readCodeBuddy(before);
    const hook = codebuddyHook(options), links = config.hooks?.PreToolUse || [];
    if (links.filter(item => item.matcher === hook.matcher).length > 1)
      throw new Error("Duplicate hooks match the SemantiPath entry; refusing to remove an uncertain configuration.");
    const matching = links.findIndex(item => item.matcher === hook.matcher);
    if (matching < 0) { clearPairing(options, id); return { ok: true, unchanged: true }; }
    const ownership = ownedRecord(options, id);
    const owned = links.map((item, index) => ({ item, index })).filter(({item}) => ownsConfig(ownership, item));
    const index = owned.length === 1 ? owned[0].index : -1;
    if (index < 0)
      throw new Error("The CodeBuddy hook is not owned by this SemantiPath installation or was edited; refusing to remove it.");
    const backupPath = backup(host.configPath, dataDir, id);
    config.hooks.PreToolUse.splice(index, 1);
    if (!config.hooks.PreToolUse.length) delete config.hooks.PreToolUse;
    if (!Object.keys(config.hooks).length) delete config.hooks;
    atomicWrite(host.configPath, JSON.stringify(config, null, 2) + "\n", hash(before));
    const saved = parseJson(fs.readFileSync(host.configPath, "utf8"), "Updated CodeBuddy settings");
    if ((saved.hooks?.PreToolUse || []).some(item => item.matcher === hook.matcher))
      throw new Error("The SemantiPath hook remains after removal; inspect the saved backup.");
    clearPairing(options, id);
    return { ok: true, backupPath, removed: LINK_NAME, restartRequired: true };
  }
  throw new Error("This AI host uses manual MCP configuration; remove it in the client settings.");
}
