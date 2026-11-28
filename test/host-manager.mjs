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
