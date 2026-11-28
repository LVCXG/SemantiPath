import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const LINK_NAME = "semantipath";
const COMMAND_TIMEOUT = 5000;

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

function locateWorkBuddy(env) {
  if (process.platform !== "win32") return false;
  const powershell = executable("powershell", env) || "powershell.exe";
  const result = run(powershell, ["-NoProfile", "-NonInteractive", "-Command",
    "Get-StartApps | Where-Object { $_.Name -match 'WorkBuddy' } | Select-Object -First 1 -ExpandProperty AppID | ConvertTo-Json -Compress"], env);
  return result.code === 0 && result.stdout.trim() && result.stdout.trim() !== "null";
}

export function discoverHosts(options = {}) {
  const env = options.env || process.env;
  const home = options.home || os.homedir();
  const exists = options.exists || fs.existsSync;
  const runCommand = options.run || run;
  const hosts = [];
  const findExecutable = options.executable || executable;
  const codex = findExecutable("codex", env);
  if (codex && (!options.only || options.only === "codex-cli")) {
    const version = runCommand(codex, ["--version"], env).stdout.trim();
    const list = runCommand(codex, ["mcp", "list", "--json"], env);
    options.rememberCodexList?.(list);
    hosts.push({ id: "codex-cli", name: "Codex CLI", detected: true, version,
      integration: "mcp", mode: "tool-call", configurable: list.code === 0,
      configPath: path.join(env.CODEX_HOME ? path.resolve(env.CODEX_HOME) : path.join(home, ".codex"), "config.toml"),
      reason: list.code === 0 ? "MCP server registration is available; file access remains an explicit MCP tool call." : list.stderr.trim() });
  }
  const codebuddy = findExecutable("codebuddy", env);
  if (codebuddy && (!options.only || options.only === "codebuddy-cli")) {
    const version = runCommand(codebuddy, ["--version"], env).stdout.trim();
    const configPath = path.join(home, ".codebuddy", "settings.json");
    const versionMatch = version.match(/(?:^|\s|v)(\d+)\.(\d+)\.(\d+)(?:\s|$)/);
    const versionSupported = versionMatch && (Number(versionMatch[1]) > 1 || Number(versionMatch[1]) === 1 && Number(versionMatch[2]) >= 16);
    const knownBash = [env.CODEBUDDY_CODE_GIT_BASH_PATH, findExecutable("bash", env),
      process.platform === "win32" && path.join(env.ProgramFiles || "C:\\Program Files", "Git", "bin", "bash.exe")].find(candidate => candidate && exists(candidate) && candidate);
    const supported = Boolean(versionSupported && knownBash);
    hosts.push({ id: "codebuddy-cli", name: "CodeBuddy Code CLI", detected: true, version,
      integration: "pre-tool-hook", mode: "transparent-structured-files", configurable: supported,
      configPath, ...(knownBash ? { shellPath: knownBash } : {}),
      reason: supported ? "Hook support detected; user-scope changes apply across projects and require /hooks review or a new session." :
        !versionSupported ? "Requires CodeBuddy Code 1.16.0 or newer." : "Git Bash was not found; hook execution cannot be verified." });
  }
  if ((!options.only || options.only === "workbuddy-desktop") && (options.detectWorkBuddy?.() ?? locateWorkBuddy(env))) {
    hosts.push({ id: "workbuddy-desktop", name: "WorkBuddy", detected: true,
      integration: "manual-mcp", mode: "manual", configurable: false,
      reason: "No documented writable client configuration was found; use the client MCP settings to add SemantiPath." });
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
  const appCandidates = [path.resolve(moduleDir, "../../SemantiPath.exe"),
    path.resolve(moduleDir, "../../.artifacts/app/SemantiPath.exe"), path.resolve(moduleDir, "../../../SemantiPath.exe"),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs", "SemantiPath", "SemantiPath.exe")].filter(Boolean);
  const app = env.SEMANTIPATH_APP || appCandidates.find(candidate => fs.existsSync(candidate)) || null;
  return { node, server, app, home: env.SEMANTIPATH_HOME };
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
    try {
      const { action, warnings } = previewHost(host.id, { ...options, discoveredHost: host, codexList });
      return { host, action, warnings, checkedAt };
    } catch (error) {
      return { host, action: "error", warnings: [error.message], checkedAt };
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
  if (preview.action === "external" || preview.action === "conflict" || preview.action === "manual")
    throw new Error(preview.warnings.join(" ") || "This host configuration is not owned by SemantiPath.");
  const env = options.env || process.env;
  const dataDir = options.dataDir || env.SEMANTIPATH_HOME || path.join(os.homedir(), ".semantipath");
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

export function removeHost(id, options = {}) {
  statusCache = undefined;
  const hosts = discoverHosts({ ...options, only: id }), host = hosts.find(item => item.id === id);
  if (!host) throw new Error("The selected AI host is not installed.");
  if (host.configPath) assertScope(ownedRecord(options, id), host.configPath);
  const env = options.env || process.env;
  const dataDir = options.dataDir || env.SEMANTIPATH_HOME || path.join(os.homedir(), ".semantipath");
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
