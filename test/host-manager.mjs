import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { discoverHosts, hostStatuses, installHost, previewHost, removeHost } from "../src/adapters/host-manager.js";

const temporaryRoot = fs.realpathSync(os.tmpdir());
const root = fs.mkdtempSync(path.join(temporaryRoot, "sp-host-manager-"));
const failures = [];
let completed = 0;
const clone = value => JSON.parse(JSON.stringify(value));
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
};
const readJson = file => JSON.parse(fs.readFileSync(file, "utf8"));
const ok = stdout => ({ code: 0, stdout, stderr: "" });
const fail = message => ({ code: 1, stdout: "", stderr: message });

function scenario(name, run) {
  try { run(); completed++; }
  catch (error) { failures.push({ name, error }); console.error("[hosts] FAIL " + name + ": " + error.message); }
}

function fixture(name, kind = "codebuddy", { version = "1.16.2", hasBash = true, customCodexHome = false } = {}) {
  const folder = path.join(root, name), home = path.join(folder, "home"), bin = path.join(folder, "bin");
  fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(bin, { recursive: true });
  const command = path.join(bin, kind + (process.platform === "win32" ? ".exe" : ""));
  const bash = path.join(bin, "bash" + (process.platform === "win32" ? ".exe" : ""));
  const hook = path.join(folder, "app", "hook-a.mjs");
  const server = path.join(folder, "app", "server-a.mjs");
  const app = path.join(folder, "SemantiPath.exe");
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  for (const file of [command, hook, server, app, ...(hasBash ? [bash] : [])]) fs.writeFileSync(file, "test fixture\n");
  const env = { PATH: bin, ProgramFiles: path.join(folder, "Program Files"), SEMANTIPATH_HOME: path.join(folder, "data"),
    SEMANTIPATH_NODE: process.execPath, SEMANTIPATH_APP: app, SEMANTIPATH_MCP_SERVER: server,
    SEMANTIPATH_CODEBUDDY_HOOK: hook };
  if (customCodexHome) env.CODEX_HOME = path.join(folder, "custom-codex-home");
  const configPath = kind === "codex" ? path.join(env.CODEX_HOME || path.join(home, ".codex"), "config.toml")
    : path.join(home, ".codebuddy", "settings.json");
  const ledgerPath = path.join(env.SEMANTIPATH_HOME, "host-pairings.json");
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const state = { servers: [], mutations: [], failNextAdd: false, version };
  if (kind === "codex") fs.writeFileSync(configPath, "model = 'keep'\n# user configuration\n");
  else writeJson(configPath, { model: "keep", custom: { preserve: true } });
  const persistCodexServers = () => {
    const before = fs.readFileSync(configPath, "utf8").replace(/# TEST MCP BEGIN\n[\s\S]*?# TEST MCP END\n/g, "");
    const records = state.servers.map(item => "[mcp_servers." + item.name + "]\ncommand = " + JSON.stringify(item.transport.command) +
      "\nargs = " + JSON.stringify(item.transport.args) + "\n").join("\n");
    fs.writeFileSync(configPath, before + (records ? "# TEST MCP BEGIN\n" + records + "# TEST MCP END\n" : ""));
  };
  const run = (_command, args) => {
    if (args[0] === "--version") return ok(kind === "codex" ? "codex-cli 0.165.0-alpha.1.2\n" : state.version + "\n");
    if (kind !== "codex") return fail("unexpected CodeBuddy command: " + args.join(" "));
    if (args[0] === "mcp" && args[1] === "list") return ok(JSON.stringify(state.servers.map(item => {
      const result = clone(item); delete result.enabled_tools; delete result.disabled_tools;
      return { ...result, auth_status: "unsupported" };
    })));
    if (args[0] === "mcp" && args[1] === "get") {
      const server = state.servers.find(item => item.name === args[2]);
      return server ? ok(JSON.stringify(server)) : fail("No MCP server named '" + args[2] + "' found.");
    }
    if (args[0] === "mcp" && args[1] === "add") {
      state.mutations.push(clone(args));
      if (state.failNextAdd) { state.failNextAdd = false; return fail("simulated Codex add failure"); }
      if (state.servers.some(item => item.name === args[2])) return fail("server already exists");
      const separator = args.indexOf("--"), environment = {};
      assert.ok(separator >= 3, "Codex add must delimit the server command");
      for (let index = 3; index < separator; index++) {
        assert.equal(args[index], "--env");
        const setting = args[++index], equals = setting.indexOf("=");
        assert.ok(equals > 0); environment[setting.slice(0, equals)] = setting.slice(equals + 1);
      }
      state.servers.push(codexServer(args[2], args[separator + 1], args.slice(separator + 2),
        Object.keys(environment).length ? environment : null));
      persistCodexServers(); return ok("");
    }
    if (args[0] === "mcp" && args[1] === "remove") {
      state.mutations.push(clone(args));
      const index = state.servers.findIndex(item => item.name === args[2]);
      if (index >= 0) state.servers.splice(index, 1);
      persistCodexServers(); return ok("");
    }
    return fail("unexpected Codex command: " + args.join(" "));
  };
  const options = { env, home, dataDir: env.SEMANTIPATH_HOME, run, detectWorkBuddy: () => false,
    executable: name => name === kind ? command : name === "bash" && hasBash ? bash : null,
    exists: candidate => candidate === bash && hasBash || fs.existsSync(candidate) };
  return { folder, home, configPath, ledgerPath, state, options, persistCodexServers };
}

// Preserve Codex's public CLI envelope rather than flattening transport fields.
function codexServer(name, command, args, env) {
  return { name, enabled: true, transport: { type: "stdio", command, args, env, env_vars: [], cwd: null },
    startup_timeout_sec: null, tool_timeout_sec: null, enabled_tools: null, disabled_tools: null };
}

function install(id, options) {
  const preview = previewHost(id, options);
  return installHost(id, { ...options, previewId: preview.planId });
}

function failLedgerFinalization(file, operation) {
  const rename = fs.renameSync;
  let ledgerWrites = 0;
  fs.renameSync = function (from, to) {
    if (path.resolve(String(to)) === path.resolve(file) && ++ledgerWrites === 2)
      throw new Error("simulated crash before installed ledger was persisted");
    return rename.call(fs, from, to);
  };
  try { assert.throws(operation, /simulated crash/); }
  finally { fs.renameSync = rename; }
  const ledger = readJson(file);
  assert.equal(ledger.hosts[Object.keys(ledger.hosts)[0]].status, "pending");
}

try {
  if (process.platform === "win32") scenario("WorkBuddy pairing binds consent to one registered root", () => {
    const { home, options } = fixture("workbuddy-lifecycle");
    const profile = path.join(home, ".workbuddy"), file = path.join(profile, "mcp.json"), id = "workbuddy-desktop";
    const roots = ["first", "second", "unregistered"].map(name => fs.mkdtempSync(path.join(home, name)));
    const [lookupRoot, second, unregistered] = roots;
    const wb = { ...options, executable: () => null, detectWorkBuddy: () => true,
      run: (_command, args) => args.at(-1).includes("WorkBuddy.lnk") ? ok("5.11.3") : ok("") };
    const original = { setting: 1, mcpServers: { other: { command: "keep" } } };
    writeJson(file, original);
    writeJson(path.join(options.dataDir, "config.json"), { roots: [lookupRoot, second] });
    assert.equal(previewHost(id, wb).action, "select-root");
    assert.throws(() => previewHost(id, { ...wb, lookupRoot: unregistered }), /已登记/);
    const scoped = { ...wb, lookupRoot }, preview = previewHost(id, scoped);
    assert.throws(() => installHost(id, { ...wb, lookupRoot: second, previewId: preview.planId }), /preview/i);
    assert.deepEqual(readJson(file), original);
    const saved = installHost(id, { ...scoped, previewId: preview.planId });
    assert.deepEqual(readJson(saved.backupPath), original);
    assert.deepEqual(readJson(file).mcpServers.semantipath, { type: "stdio", command: process.execPath,
      args: [options.env.SEMANTIPATH_MCP_SERVER, "--lookup-root", lookupRoot], env: { SEMANTIPATH_HOME: options.dataDir } });
    assert.equal(hostStatuses(wb)[0].lookupRoot, lookupRoot);
    assert.equal(install(id, scoped).unchanged, true);
    assert.equal(install(id, { ...wb, lookupRoot: second }).ok, true);
    const edited = readJson(file);
    edited.mcpServers.semantipath.disabled = true;
    writeJson(file, edited);
    assert.throws(() => removeHost(id, wb), /已被编辑/);
    delete edited.mcpServers.semantipath.disabled;
    writeJson(file, edited);
    assert.equal(removeHost(id, wb).ok, true);
    assert.deepEqual(readJson(file), original);
    assert.equal(previewHost(id, { ...wb, env: { ...wb.env, WORKBUDDY_CONFIG_DIR: profile } }).action, "manual");
  });

  if (process.platform === "win32") scenario("Pairing discovers VS Code and known CLI entries without running them", () => {
    const { options } = fixture("known-harnesses");
    const discovered = { ...options, env: { ...options.env, APPDATA: path.join(options.home, "Roaming") },
      executable: name => ({ cursor: "C:/Cursor/cursor.cmd",
      copilot: "C:/Code/bin/copilot-shim/copilot.exe" })[name], run: (_command, args) =>
      args.at(-1).includes("Get-StartApps") ? ok("Microsoft.VisualStudioCode\n") : fail("not found") };
    const rows = hostStatuses(discovered);
    assert.deepEqual(rows.map(({ host, action }) => [host.id, action]), [["vscode", "install"], ["cursor", "manual"]]);
    const entry = previewHost("vscode", discovered).changes[0].command;
    assert.equal(entry.type, "stdio");
    assert.equal(entry.command, process.execPath);
    assert.deepEqual(entry.args, [options.env.SEMANTIPATH_MCP_SERVER]);
  });

  if (process.platform === "win32") scenario("VS Code pairing preserves JSONC, profile scope, and ownership", () => {
    const { folder, options, ledgerPath } = fixture("vscode-lifecycle");
    const appData = path.join(folder, "appdata");
    const vs = { ...options, env: { ...options.env, APPDATA: appData }, executable: () => null,
      run: (_command, args) => args.at(-1).includes("Get-StartApps") ? ok("Microsoft.VisualStudioCode\n") : fail("not found") };
    const file = path.join(appData, "Code", "User", "mcp.json");
    const portable = { ...vs, env: { ...vs.env, VSCODE_PORTABLE: path.join(folder, "portable") } };
    assert.equal(previewHost("vscode", portable).action, "manual");
    assert.equal(previewHost("vscode", vs).host.configPath, file);
    assert.equal(fs.existsSync(file), false, "preview must be read-only");
    assert.equal(install("vscode", vs).ok, true);
    assert.equal(readJson(file).servers.semantipath.type, "stdio");
    assert.equal(removeHost("vscode", vs).ok, true);
    assert.equal(fs.existsSync(file), false);

    const original = '\uFEFF{\r\n  // Keep profile defaults\r\n  "servers": {\r\n    // Keep other server\r\n    "other": {"type":"http","url":"https://example.invalid"},\r\n  },\r\n  "inputs": [],\r\n}\r\n';
    fs.writeFileSync(file, original);
    const oldPreview = previewHost("vscode", vs);
    const current = original + "// External edit\r\n";
    fs.writeFileSync(file, current);
    assert.throws(() => installHost("vscode", { ...vs, previewId: oldPreview.planId }), /preview/i);
    const installed = install("vscode", vs);
    assert.equal(fs.readFileSync(installed.backupPath, "utf8"), current);
    assert.equal(hostStatuses(vs).find(row => row.host.id === "vscode").action, "managed");
    const installedText = fs.readFileSync(file, "utf8");
    assert.equal(install("vscode", vs).unchanged, true);
    assert.equal(fs.readFileSync(file, "utf8"), installedText);
    const newerServer = path.join(folder, "new-server.mjs");
    fs.writeFileSync(newerServer, "// New install fixture\n");
    const newer = { ...vs, env: { ...vs.env, SEMANTIPATH_MCP_SERVER: newerServer } };
    assert.equal(previewHost("vscode", newer).action, "update");
    assert.equal(install("vscode", newer).ok, true);
    const edited = fs.readFileSync(file, "utf8").replace('"type":"stdio"', '"type":"http"');
    fs.writeFileSync(file, edited);
    assert.equal(previewHost("vscode", newer).action, "conflict");
    assert.throws(() => removeHost("vscode", newer), /已被编辑/);
    assert.equal(fs.readFileSync(file, "utf8"), edited);
    fs.writeFileSync(file, edited.replace('"semantipath": {"type":"http"', '"semantipath": {"type":"stdio"'));
    assert.equal(removeHost("vscode", newer).ok, true);
    assert.equal(fs.readFileSync(file, "utf8"), current);

    for (const corrupt of ['{"servers": []}', '{"servers": {"semantipath":{},"semantipath":{}}}', '{"servers":']) {
      fs.writeFileSync(file, corrupt);
      assert.throws(() => previewHost("vscode", vs), /VS Code mcp\.json/);
      assert.equal(fs.readFileSync(file, "utf8"), corrupt);
    }
    fs.writeFileSync(file, original);
    failLedgerFinalization(ledgerPath, () => install("vscode", vs));
    assert.equal(previewHost("vscode", vs).action, "managed");
    assert.equal(removeHost("vscode", vs).ok, true);
    assert.equal(fs.readFileSync(file, "utf8"), original);
  });

  if (process.platform === "win32") scenario("Codex Desktop discovery does not need a CLI on PATH", () => {
    const { options } = fixture("codex-desktop-detection");
    const desktop = { ...options, executable: () => null, detectWorkBuddy: () => true,
      run: (_command, args) => {
        assert.match(args.at(-1), /Get-AppxPackage -Name OpenAI\.Codex/);
        return ok("26.1120.6357.0\n");
      } };
    const rows = hostStatuses(desktop);
    assert.deepEqual(rows.map(({ host, action }) => [host.id, action]),
      [["codex-desktop", "manual"], ["workbuddy-desktop", "manual"]]);
    assert.equal(rows[0].host.configurable, false);
    assert.deepEqual(previewHost("codex-desktop", desktop).changes, []);
    assert.deepEqual(hostStatuses({ ...desktop, run: () => ok("") }).map(row => row.host.id), ["workbuddy-desktop"]);
  });

  scenario("CodeBuddy discovery rejects unsupported versions and missing Bash", () => {
    const supported = fixture("discovery-supported");
    assert.equal(discoverHosts(supported.options)[0].configurable, true);
    for (const version of ["1.15.9", "not-a-version", "0.99.0"]) {
      const f = fixture("discovery-" + version.replace(/[^a-z0-9]/gi, "_"), "codebuddy", { version });
      assert.equal(discoverHosts(f.options)[0].configurable, false, version + " must not be auto-paired");
      assert.equal(previewHost("codebuddy-cli", f.options).action, "manual");
    }
    const missing = fixture("discovery-no-bash", "codebuddy", { hasBash: false });
    assert.equal(discoverHosts(missing.options)[0].configurable, false);
    assert.equal(previewHost("codebuddy-cli", missing.options).action, "manual");
  });

  scenario("CodeBuddy preview, install, idempotence and unrelated settings", () => {
    const f = fixture("codebuddy-lifecycle");
    const first = previewHost("codebuddy-cli", f.options);
    assert.equal(first.action, "install");
    assert.throws(() => installHost("codebuddy-cli", f.options), /preview/i);
    const changed = readJson(f.configPath); changed.custom.concurrentEdit = true; writeJson(f.configPath, changed);
    assert.throws(() => installHost("codebuddy-cli", { ...f.options, previewId: first.planId }), /preview/i);
    const before = fs.readFileSync(f.configPath, "utf8"), installed = install("codebuddy-cli", f.options);
    assert.equal(installed.ok, true);
    assert.equal(fs.readFileSync(installed.backupPath, "utf8"), before);
    assert.equal(readJson(f.configPath).hooks.PreToolUse.length, 1);
    assert.deepEqual(readJson(f.configPath).custom, { preserve: true, concurrentEdit: true });
    assert.equal(previewHost("codebuddy-cli", f.options).action, "managed");
    const [connection] = hostStatuses(f.options);
    assert.equal(connection.action, "managed");
    assert.ok(connection.checkedAt && !("changes" in connection), "status lookup must verify read-only without exposing a mutation plan");
    const installedText = fs.readFileSync(f.configPath, "utf8");
    assert.equal(install("codebuddy-cli", f.options).unchanged, true);
    assert.equal(fs.readFileSync(f.configPath, "utf8"), installedText);
    assert.equal(removeHost("codebuddy-cli", f.options).ok, true);
    assert.deepEqual(readJson(f.configPath), changed);
    assert.equal(removeHost("codebuddy-cli", f.options).unchanged, true);
  });

  scenario("CodeBuddy external matching and conflicting hooks remain user-owned", () => {
    const f = fixture("codebuddy-external");
    const hook = previewHost("codebuddy-cli", f.options).changes[0].hook;
    for (const matching of [true, false]) {
      const config = { custom: "keep", hooks: { PreToolUse: [{ ...clone(hook),
        ...(!matching ? { hooks: [{ type: "command", command: "user-owned-command" }] } : {}) }] } };
      writeJson(f.configPath, config);
      const before = fs.readFileSync(f.configPath, "utf8"), preview = previewHost("codebuddy-cli", f.options);
      assert.equal(preview.action, matching ? "external" : "conflict");
      assert.throws(() => installHost("codebuddy-cli", { ...f.options, previewId: preview.planId }));
      assert.throws(() => removeHost("codebuddy-cli", f.options), /owned|edited/i);
      assert.equal(fs.readFileSync(f.configPath, "utf8"), before);
      assert.equal(fs.existsSync(f.ledgerPath), false);
    }
  });

  scenario("CodeBuddy owned edits and duplicate matchers stop before mutation", () => {
    const f = fixture("codebuddy-owned-conflicts"); install("codebuddy-cli", f.options);
    const original = readJson(f.configPath);
    const edited = clone(original); edited.hooks.PreToolUse[0].hooks[0].command = "user-edited";
    writeJson(f.configPath, edited);
    assert.equal(previewHost("codebuddy-cli", f.options).action, "conflict");
    const beforeEdit = fs.readFileSync(f.configPath, "utf8");
    assert.throws(() => removeHost("codebuddy-cli", f.options), /owned|edited/i);
    assert.equal(fs.readFileSync(f.configPath, "utf8"), beforeEdit);
    const duplicate = clone(original); duplicate.hooks.PreToolUse.push({ ...clone(original.hooks.PreToolUse[0]), hooks: [{ type: "command", command: "user-owned" }] });
    writeJson(f.configPath, duplicate);
    const beforeDuplicate = fs.readFileSync(f.configPath, "utf8");
    assert.equal(previewHost("codebuddy-cli", f.options).action, "conflict");
    assert.throws(() => removeHost("codebuddy-cli", f.options));
    assert.equal(fs.readFileSync(f.configPath, "utf8"), beforeDuplicate, "conflict removal must not partially remove the owned hook");
  });

  scenario("CodeBuddy update, repair and removal across application relocation", () => {
    const f = fixture("codebuddy-update"); install("codebuddy-cli", f.options);
    const oldConfig = readJson(f.configPath);
    const newer = { ...f.options, env: { ...f.options.env, SEMANTIPATH_CODEBUDDY_HOOK: path.join(f.folder, "new app", "hook-b.mjs") } };
    assert.equal(previewHost("codebuddy-cli", newer).action, "update");
    const update = install("codebuddy-cli", newer);
    assert.deepEqual(readJson(update.backupPath), oldConfig);
    assert.match(readJson(f.configPath).hooks.PreToolUse[0].hooks[0].command, /hook-b\.mjs/);
    assert.equal(previewHost("codebuddy-cli", newer).action, "managed");
    const missing = readJson(f.configPath); delete missing.hooks; writeJson(f.configPath, missing);
    assert.equal(previewHost("codebuddy-cli", newer).action, "repair-missing");
    assert.equal(install("codebuddy-cli", newer).ok, true);
    const relocatedAgain = { ...newer, env: { ...newer.env, SEMANTIPATH_CODEBUDDY_HOOK: path.join(f.folder, "future", "hook-c.mjs") } };
    assert.equal(previewHost("codebuddy-cli", relocatedAgain).action, "update");
    assert.equal(removeHost("codebuddy-cli", relocatedAgain).ok, true, "removal must use recorded ownership rather than the new install path");
    assert.equal(readJson(f.configPath).hooks, undefined);
  });

  scenario("CodeBuddy pending ownership survives a final ledger write failure", () => {
    const f = fixture("codebuddy-pending");
    failLedgerFinalization(f.ledgerPath, () => install("codebuddy-cli", f.options));
    assert.equal(readJson(f.configPath).hooks.PreToolUse.length, 1);
    assert.equal(previewHost("codebuddy-cli", f.options).action, "managed");
    assert.equal(removeHost("codebuddy-cli", f.options).ok, true);
    assert.equal(readJson(f.configPath).hooks, undefined);
  });

  scenario("Invalid pairing ledger prevents configuration changes", () => {
    const f = fixture("codebuddy-corrupt-ledger");
    install("codebuddy-cli", f.options);
    const before = fs.readFileSync(f.configPath, "utf8");
    for (const corrupt of ["{broken", '{"version":99,"hosts":{}}', '{"version":1,"hosts":[]}']) {
      fs.mkdirSync(path.dirname(f.ledgerPath), { recursive: true }); fs.writeFileSync(f.ledgerPath, corrupt);
      assert.throws(() => previewHost("codebuddy-cli", f.options), /ledger|invalid/i);
      assert.throws(() => installHost("codebuddy-cli", { ...f.options, previewId: "untrusted" }));
      assert.throws(() => removeHost("codebuddy-cli", f.options), /ledger|invalid/i);
      assert.equal(fs.readFileSync(f.configPath, "utf8"), before);
      assert.equal(fs.readFileSync(f.ledgerPath, "utf8"), corrupt);
    }
  });

  scenario("Codex native transport, stale preview and config preservation", () => {
    const f = fixture("codex-lifecycle", "codex");
    f.state.servers.push(codexServer("user-tool", "user-command", ["keep"], null)); f.persistCodexServers();
    const detected = discoverHosts({ ...f.options, detectWorkBuddy: () => true });
    assert.deepEqual(detected.map(host => host.id), ["codex-cli", "workbuddy-desktop"]);
    assert.equal(detected[1].configurable, false, "desktop WorkBuddy is distinct from the SDK and CodeBuddy CLI");
    const initial = previewHost("codex-cli", f.options); assert.equal(initial.action, "install");
    fs.appendFileSync(f.configPath, "# external change\n");
    assert.throws(() => installHost("codex-cli", { ...f.options, previewId: initial.planId }), /preview/i);
    assert.equal(f.state.mutations.length, 0);
    const before = fs.readFileSync(f.configPath, "utf8"), result = install("codex-cli", f.options);
    assert.equal(result.mode, "tool-call");
    assert.equal(fs.readFileSync(result.backupPath, "utf8"), before);
    assert.equal(previewHost("codex-cli", f.options).action, "managed");
    const commands = f.state.mutations.length;
    assert.equal(install("codex-cli", f.options).unchanged, true);
    assert.equal(f.state.mutations.length, commands, "managed configuration must not invoke add/remove");
    assert.equal(removeHost("codex-cli", f.options).removed, "semantipath");
    assert.deepEqual(f.state.servers.map(item => item.name), ["user-tool"]);
    assert.ok(fs.readFileSync(f.configPath, "utf8").includes("# external change\n"));
  });

  scenario("Codex user-owned same-name entries are never adopted or deleted", () => {
    const f = fixture("codex-external", "codex");
    for (const matching of [true, false]) {
      f.state.servers = [codexServer("semantipath", matching ? process.execPath : "user-owned-command",
        matching ? [f.options.env.SEMANTIPATH_MCP_SERVER] : ["unrelated"],
        matching ? { SEMANTIPATH_APP: f.options.env.SEMANTIPATH_APP, SEMANTIPATH_HOME: f.options.env.SEMANTIPATH_HOME } : {})];
      f.persistCodexServers();
      const before = fs.readFileSync(f.configPath, "utf8"), serversBefore = clone(f.state.servers);
      const preview = previewHost("codex-cli", f.options);
      assert.equal(preview.action, matching ? "external" : "conflict");
      assert.throws(() => installHost("codex-cli", { ...f.options, previewId: preview.planId }));
      assert.throws(() => removeHost("codex-cli", f.options), /owned|edited/i);
      assert.equal(f.state.mutations.length, 0);
      assert.deepEqual(f.state.servers, serversBefore);
      assert.equal(fs.readFileSync(f.configPath, "utf8"), before);
    }
  });

  scenario("Codex owned edits block removal and update failures restore the prior entry", () => {
    const f = fixture("codex-update", "codex"); install("codex-cli", f.options);
    const owned = clone(f.state.servers[0]); f.state.servers[0].transport.args = ["edited-by-user"];
    const mutations = f.state.mutations.length;
    assert.equal(previewHost("codex-cli", f.options).action, "conflict");
    assert.throws(() => removeHost("codex-cli", f.options), /owned|edited/i);
    assert.equal(f.state.mutations.length, mutations);
    f.state.servers[0] = owned;
    const newer = { ...f.options, env: { ...f.options.env, SEMANTIPATH_MCP_SERVER: path.join(f.folder, "server-b.mjs") } };
    assert.equal(previewHost("codex-cli", newer).action, "update");
    f.state.failNextAdd = true;
    assert.throws(() => install("codex-cli", newer), /simulated Codex add failure/);
    assert.deepEqual(f.state.servers, [owned], "failed replacement must restore command, args and environment");
    assert.equal(previewHost("codex-cli", f.options).action, "managed");
    assert.equal(install("codex-cli", newer).ok, true);
    assert.deepEqual(f.state.servers[0].transport.args, [newer.env.SEMANTIPATH_MCP_SERVER]);
    assert.equal(previewHost("codex-cli", newer).action, "managed");
    f.state.servers = []; f.persistCodexServers();
    assert.equal(previewHost("codex-cli", newer).action, "repair-missing");
    assert.equal(install("codex-cli", newer).ok, true);
    assert.equal(removeHost("codex-cli", f.options).ok, true, "older desired paths do not prevent removal of a newer owned entry");
  });

  scenario("Codex pending ownership recognizes the public transport envelope", () => {
    const f = fixture("codex-pending", "codex");
    failLedgerFinalization(f.ledgerPath, () => install("codex-cli", f.options));
    assert.equal(f.state.servers.length, 1);
    assert.equal(f.state.servers[0].transport.type, "stdio");
    assert.equal(previewHost("codex-cli", f.options).action, "managed");
    assert.equal(removeHost("codex-cli", f.options).ok, true);
    assert.equal(f.state.servers.length, 0);
  });

  scenario("Codex CODEX_HOME scopes preview and backup to the configuration actually edited", () => {
    const f = fixture("codex-custom-home", "codex", { customCodexHome: true });
    const defaultConfig = path.join(f.home, ".codex", "config.toml");
    fs.mkdirSync(path.dirname(defaultConfig), { recursive: true }); fs.writeFileSync(defaultConfig, "# must stay untouched\n");
    const preview = previewHost("codex-cli", f.options);
    assert.equal(preview.host.configPath, f.configPath);
    const before = fs.readFileSync(f.configPath, "utf8"), result = install("codex-cli", f.options);
    assert.equal(fs.readFileSync(result.backupPath, "utf8"), before);
    assert.equal(fs.readFileSync(defaultConfig, "utf8"), "# must stay untouched\n");
    assert.equal(removeHost("codex-cli", f.options).ok, true);
    assert.equal(fs.readFileSync(defaultConfig, "utf8"), "# must stay untouched\n");
  });

  scenario("No temporary write files remain", () => {
    const walk = directory => fs.readdirSync(directory, { withFileTypes: true }).flatMap(item => item.isDirectory()
      ? walk(path.join(directory, item.name)) : [path.join(directory, item.name)]);
    assert.deepEqual(walk(root).filter(file => file.endsWith(".tmp")), []);
  });
} finally {
  const resolved = fs.realpathSync(root), relative = path.relative(temporaryRoot, resolved);
  if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative) || !path.basename(resolved).startsWith("sp-host-manager-"))
    throw new Error("Refusing to clean a test directory outside the temporary root.");
  fs.rmSync(resolved, { recursive: true, force: true });
}

assert.equal(failures.length, 0, failures.map(({ name, error }) => name + ": " + error.message).join("\n"));
console.log(`[hosts] PASS: ${completed} scenarios cover discovery, preview, ownership, upgrade rollback, pending recovery and scoped cleanup`);
