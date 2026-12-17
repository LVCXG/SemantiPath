import fs from "node:fs";
import path from "node:path";
import { addRoot, collectEntries, listEntries, loadConfig, readAliasFile, readEntry, setEntry, setEntries, writeAliasFile, entryPathState } from "./store.js";
import { collectMaterial, scan, proposeEntrySignature } from "./scan.js";
import { importCandidates, previewCandidates } from "./candidates.js";
import { findInEntries, logicalNames, resolveQuery } from "./find.js";
import { ROUTE_SCHEMA, routeExpression, virtualPathPart } from "./router.js";
import { inside, insidePhysical, physicalPath, resolveWorkspacePath } from "../adapters/path-map.js";
import { syncRoots } from "./sync.js";
import { context } from "./mount.js";
import { adaptHarness, applyHarnessAdaptation } from "./adapt.js";
import { discoverHosts, hostStatuses, installHost, previewHost, removeHost, hostConfigFormat } from "../adapters/host-manager.js";
import { injectInstruction, removeInstruction, instructionStatus, previewInstruction } from "./instructions.js";
import { probeHarnesses } from "../adapters/harness-probe.js";
import { fileIdentity, identityMatches } from "./identity.js";
import { displayText, isLanguageTag, normalizeLanguageTag, searchKey, CONTROL_CHARS } from "./text.js";
import { appendActivity, readActivity, clearActivity } from "./activity.js";
import { doctor } from "./doctor.js";

const VERIFY_SCHEMA = "semantipath.verify.v1";
const PLAN_SCHEMA = "semantipath.plan.v1";
const DESCRIBE_SCHEMA = "semantipath.describe.v1";
const PREFLIGHT_SCHEMA = "semantipath.preflight.v1";
const PREFLIGHT_BOUNDARY = "目标核对（只读）：核对目标身份与已注册范围，不是安全沙箱，不拦截执行层错误。";
const EARLY_BLOCK = Symbol("earlyBlock");
const isInternalName = name => /^(?:desktop\.ini|\.alias\.json(?:\.v0-backup)?|\.\.alias\.json\.[a-f0-9-]{36}\.tmp)$/i.test(name);
const MAX_PURPOSE = 200;
// Pairing consent is bound to a preview generated in this controller session.
// A deterministic planId alone is not enough: an old value must never reopen a
// write after the session or configuration has moved on.
const PREVIEW_SESSION_TTL_MS = 10 * 60 * 1000;
const previewSessions = new Map();

function rememberHostPreview(id, result) {
  if (typeof id === "string" && result?.planId)
    previewSessions.set(id, { planId: result.planId, at: Date.now() });
}

function assertHostPreview(id, previewId) {
  const session = typeof id === "string" ? previewSessions.get(id) : null;
  if (!session || session.planId !== previewId || Date.now() - session.at > PREVIEW_SESSION_TTL_MS)
    throw new Error("A current preview from this session is required before pairing.");
}

function hostInstructionState(id, options) {
  try { return instructionStatus(id, options); }
  catch (error) { return { id, present: false, file: null, action: "error", error: error.message }; }
}

/**
 * A bad limit must fail loudly. Silently clamping turns a uniquely resolved route
 * into not_found, which reads as "the object does not exist" instead of "bad input".
 */
function boundedLimit(value, fallback = 10) {
  if (value === undefined || value === null) return fallback;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error("limit 须为 1–50 的整数");
  return limit;
}

/**
 * purpose is descriptive data for the agent, never an instruction and never
 * part of an identity proof. Single line only, bounded length.
 */
function cleanPurpose(value) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new Error("AI 提示必须是单行文本");
  const text = displayText(value);
  if (!text) return undefined;
  if (CONTROL_CHARS.test(text)) throw new Error("AI 提示必须是单行文本");
  if (text.length > MAX_PURPOSE) throw new Error(`AI 提示不能超过 ${MAX_PURPOSE} 字符`);
  return text;
}

function verifyProof(proof, roots) {
  const reasons = [];
  if (!proof || typeof proof !== "object" || typeof proof.path !== "string" ||
      typeof proof.id !== "string" || !proof.identity || typeof proof.identity !== "object" ||
      proof.pathState !== "valid")
    return { schemaVersion: VERIFY_SCHEMA, status: "mismatch", verified: false,
      reasons: ["proof 格式无效或 pathState 不是 valid"], path: null, entry: null };
  // Resolve junctions and symlinks before any check. A lexical test would accept a
  // path that physically leaves the registered roots, and readEntry would then read
  // a manifest from outside the signature scope.
  const target = physicalPath(proof.path);
  if (proof.realName !== undefined && proof.realName !== path.basename(target)) reasons.push("真实名称与路径不一致");
  // A proof must never resolve outside the registered roots, even when the
  // target directory happens to carry a manifest with a matching id and identity.
  if (!roots.some(root => insidePhysical(root, target))) reasons.push("目标不在已注册范围内");
  let entry = null, manifestError = null;
  try { entry = readEntry(path.dirname(target), path.basename(target)); }
  catch (error) { manifestError = error.message; }
  if (manifestError) reasons.push("签名清单无法读取: " + manifestError);
  else if (!entry) reasons.push("当前签名记录不存在");
  else {
    if (entry.id !== proof.id) reasons.push("对象 ID 与当前签名不一致");
    if (!identityMatches(proof.identity, entry.identity)) reasons.push("proof 身份与当前签名不一致");
    if (entryPathState(target, entry) !== "valid") reasons.push("目标文件身份已变化");
  }
  const verified = reasons.length === 0;
  return { schemaVersion: VERIFY_SCHEMA, status: verified ? "verified" : "mismatch", verified,
    reasons, path: verified ? target : null, entry: verified ? { ...entry, exists: true, pathState: "valid" } : null };
}

let cachedSnapshot;
function snapshot(refresh = false) {
  const roots = loadConfig().roots;
  if (refresh || !cachedSnapshot || JSON.stringify(roots) !== JSON.stringify(cachedSnapshot.roots))
    cachedSnapshot = { roots, entries: collectEntries(roots) };
  return cachedSnapshot;
}
function refreshDirectory(dir) {
  const current = snapshot();
  current.entries = current.entries.filter(entry => entry.dir.toLowerCase() !== dir.toLowerCase()).concat(listEntries(dir));
}

function readScopedRoute(args, method, roots) {
  const text = displayText(args.text ?? args.query);
  const parts = text.split(/[\\/]/).map(part => part.trim());
  const qualified = parts.length > 1;
  const blocked = status => {
    const result = method === "resolve" ? { status, matches: [] } :
      { schemaVersion: ROUTE_SCHEMA, status, text, matches: [], proof: null };
    result[EARLY_BLOCK] = true;
    return result;
  };
  let query = text, entries, scopeDir = args.dir;
  if (qualified && !scopeDir) {
    // Infer the registered root only when the leading virtual directory is unique.
    const segment = searchKey(virtualPathPart(parts[0]));
    const candidates = [...new Map(snapshot(true).entries.filter(entry =>
      entry.kind === "directory" && segment &&
      logicalNames(entry).some(name => searchKey(name) === segment) &&
      entryPathState(entry.path, entry) === "valid" &&
      roots.some(root => inside(path.resolve(root), path.resolve(entry.path)))
    ).map(entry => [entry.path, entry])).values()];
    if (candidates.length > 1) return blocked("ambiguous");
    if (candidates.length === 1) scopeDir = roots.find(root => inside(path.resolve(root), path.resolve(candidates[0].path)));
  }
  if (scopeDir) {
    const scope = fs.realpathSync(scopeDir);
    if (!roots.some(root => inside(path.resolve(root), scope))) throw new Error("查询目录不在已注册范围内");
    if (qualified) {
      if (parts.some(part => !part || /^\.{1,2}$|:/.test(part))) throw new Error("请输入目录内的相对虚拟路径");
      query = parts.pop();
      // Prefer the exact first segment. A missing deeper segment must not redirect to another tree.
      let parent = resolveWorkspacePath(scope, parts[0], true);
      while (!args.literal && parent.status === "not_found") {
        const next = virtualPathPart(parts[0]);
        if (!next || next === parts[0] || /^\.{1,2}$|:/.test(next)) break;
        parts[0] = next;
        parent = resolveWorkspacePath(scope, next, true);
      }
      if (parts.length > 1 && ["mapped", "unchanged"].includes(parent.status))
        parent = resolveWorkspacePath(scope, parts.join(path.sep), true);
      if (["not_found", "not_directory"].includes(parent.status)) return blocked("not_found");
      if (["ambiguous", "stale"].includes(parent.status)) return blocked(parent.status);
      if (!["mapped", "unchanged"].includes(parent.status)) throw new Error("无法确定虚拟路径的父目录: " + parent.status);
      const directory = fs.realpathSync(path.resolve(scope, parent.path));
      if (!inside(scope, directory)) throw new Error("父目录超出查询范围");
      if (!fs.statSync(directory).isDirectory()) return blocked("not_found");
      entries = listEntries(directory);
    } else entries = collectEntries([scope]);
    entries = entries.filter(entry => !entry.exists || inside(scope, fs.realpathSync(entry.path)));
  } else entries = snapshot().entries;
  return method === "resolve" ? resolveQuery(entries, query) :
    { ...routeExpression(entries, query, boundedLimit(args.limit), qualified), text };
}

function describePath(args, roots) {
  if (typeof args.path !== "string" || !args.path.trim()) throw new Error("path 不能为空");
  if (!path.isAbsolute(args.path) || args.path.startsWith("\\\\")) throw new Error("path 必须是本地绝对路径");
  const target = physicalPath(args.path);
  if (!roots.some(root => insidePhysical(root, target))) throw new Error("路径不在已注册范围内");
  const parent = path.dirname(target);
  // Never read a manifest from a parent outside the registered scope.
  if (!roots.some(root => insidePhysical(root, parent)))
    return { schemaVersion: DESCRIBE_SCHEMA, path: target, signed: false };
  if (isInternalName(path.basename(target)))
    return { schemaVersion: DESCRIBE_SCHEMA, path: target, signed: false };
  const entry = readEntry(parent, path.basename(target));
  if (!entry) return { schemaVersion: DESCRIBE_SCHEMA, path: target, signed: false };
  const pathState = entryPathState(entry.path, entry);
  let kind = entry.kind;
  if (!kind) {
    try { kind = fs.statSync(target).isDirectory() ? "directory" : "file"; }
    catch { kind = "file"; }
  }
  return { schemaVersion: DESCRIBE_SCHEMA, path: target, signed: true,
    id: entry.id || null, signature: entry.signature || "",
    titles: entry.titles || {}, ...(entry.purpose ? { purpose: entry.purpose } : {}),
    aliases: entry.aliases || [], kind, pathState };
}

function preflightResolved(entry, target) {
  let kind = entry.kind;
  if (!kind) {
    try { kind = fs.statSync(target).isDirectory() ? "directory" : "file"; }
    catch { kind = "file"; }
  }
  return {
    path: target, id: entry.id || null, name: path.basename(target),
    signature: entry.signature || "", titles: entry.titles || {}, aliases: entry.aliases || [],
    ...(entry.purpose ? { purpose: entry.purpose } : {}), kind, pathState: "valid",
  };
}

/**
 * Optional read-only target check. It verifies uniqueness, identity and scope and
 * never performs the planned action. It is not a sandbox: execution-layer errors
 * and process-level mistakes are outside its reach.
 */
function preflight(args, roots) {
  const actions = new Set(["read", "write", "delete", "rename"]);
  if (!actions.has(args.action)) throw new Error("action 须为 read、write、delete 或 rename");
  if (typeof args.target !== "string" || !displayText(args.target)) throw new Error("target 不能为空");
  const target = displayText(args.target);
  let intent;
  if (args.intent !== undefined) {
    if (typeof args.intent !== "string") throw new Error("intent 必须是单行文本");
    intent = displayText(args.intent);
    if (CONTROL_CHARS.test(intent)) throw new Error("intent 必须是单行文本");
    if (intent.length > 300) throw new Error("intent 不能超过 300 字符");
  }
  if (args.dir !== undefined && (typeof args.dir !== "string" || !args.dir.trim())) throw new Error("dir 不能为空");
  const base = { schemaVersion: PREFLIGHT_SCHEMA, action: args.action, target,
    ...(intent ? { intent } : {}) };
  const finish = (verdict, reasons, extra = {}) => {
    const result = { ...base, verdict, reasons, ...extra, boundary: PREFLIGHT_BOUNDARY };
    appendActivity({ op: "preflight", caller: args.caller, text: target, status: verdict,
      path: result.resolved?.path });
    return result;
  };
  const block = (reasons, extra) => finish("block", reasons, extra);

  let scope = null;
  if (args.dir !== undefined) {
    let real = null;
    try {
      const dir = path.resolve(args.dir);
      real = fs.realpathSync(dir);
      if (!fs.statSync(real).isDirectory()) real = null;
    } catch { real = null; }
    if (!real || !roots.some(root => insidePhysical(root, real)))
      return block(["查询范围不在已注册范围内"]);
    scope = real;
  }
  const within = candidate => roots.some(root => insidePhysical(root, candidate)) &&
    (!scope || insidePhysical(scope, candidate));

  if (path.isAbsolute(target)) {
    if (target.startsWith("\\\\")) return block(["目标不在已注册范围内"]);
    let resolved;
    try { resolved = physicalPath(target); }
    catch { return block(["目标不在已注册范围内"]); }
    if (!within(resolved)) return block(["目标不在已注册范围内"]);
    if (!fs.existsSync(resolved)) return block(["目标不存在"]);
    const name = path.basename(resolved), parent = path.dirname(resolved);
    if (isInternalName(name)) return block(["目标不是可签名的普通文件或文件夹"]);
    let entry = null, manifestError = null;
    try { entry = readEntry(parent, name); }
    catch (error) { manifestError = error.message; }
    if (manifestError) return block(["签名清单无法读取: " + manifestError]);
    if (!entry) return block(["目标未签名，无法核对身份"]);
    const state = entryPathState(resolved, entry);
    if (state === "stale") return block(["目标身份已变化，签名已过期"]);
    if (state === "missing") return block(["目标不存在"]);
    if (state === "unverified") return block(["目标缺少已核验的文件身份"]);
    const proof = { schemaVersion: VERIFY_SCHEMA, id: entry.id || null, path: resolved,
      realName: name, matchedName: name, identity: entry.identity, pathState: "valid" };
    const checked = verifyProof(proof, roots);
    if (!checked.verified) return block(checked.reasons);
    return finish("allow", [], { resolved: { ...preflightResolved(entry, resolved),
      matchedBy: "path", matchedName: name, proof } });
  }

  let route;
  try { route = readScopedRoute({ text: target, dir: scope ?? undefined, limit: 10 }, "route", roots); }
  catch (error) {
    if (/已注册范围/.test(error.message)) return block(["目标不在已注册范围内"]);
    throw error;
  }
  if (route.status === "resolved") {
    const checked = verifyProof(route.proof, roots);
    if (!checked.verified) return block(checked.reasons);
    const match = route.matches[0];
    const entry = readEntry(path.dirname(route.proof.path), path.basename(route.proof.path));
    if (!entry) return block(["当前签名记录不存在"]);
    return finish("allow", [], { resolved: { ...preflightResolved(entry, route.proof.path),
      matchedBy: match.matchedBy, matchedName: match.matchedName, proof: route.proof } });
  }
  if (route.status === "ambiguous") {
    const candidates = route.matches.map(match => ({
      path: match.path, name: match.name, signature: match.signature || "",
      titles: match.titles || {}, pathState: match.pathState,
    }));
    return block(["目标存在歧义：存在多个匹配候选"], candidates.length ? { candidates } : undefined);
  }
  if (route.status === "stale") return block(["签名已过期或目标身份已变化"]);
  return block(["未找到匹配的目标"]);
}

export function execute(method, args = {}) {
  const roots = loadConfig().roots;
  switch (method) {
    case "snapshot": return snapshot(Boolean(args.refresh));
    case "find": {
      const entries = snapshot().entries;
      return { query: args.query, scannedRoots: roots, totalSignatures: entries.length,
        matches: findInEntries(entries, args.query, boundedLimit(args.limit)) };
    }
    case "verify": {
      const result = verifyProof(args.proof, roots);
      appendActivity({ op: "verify", caller: args.caller, status: result.status, path: result.path });
      return result;
    }
    case "activity": return { entries: readActivity(args.tail ?? 20) };
    case "activityClear": return { ok: clearActivity() };
    case "doctor": return doctor(args.dir, { scan: args.scan === true, limit: args.limit === undefined ? undefined : Number(args.limit) });
    case "resolve":
    case "route": {
      const result = readScopedRoute(args, method, roots);
      if (!result[EARLY_BLOCK]) {
        const text = displayText(args.text ?? args.query);
        appendActivity({ op: method, caller: args.caller, text,
          status: result.status, path: result.proof?.path ?? result.matches?.[0]?.path });
      }
      return result;
    }
    case "plan": {
      const refs = args.refs;
      if (!Array.isArray(refs) || refs.length < 1 || refs.length > 20)
        throw new Error("refs 须为 1–20 项的数组");
      if (args.dir !== undefined && (typeof args.dir !== "string" || !args.dir.trim()))
        throw new Error("dir 不能为空");
      const items = [];
      for (let index = 0; index < refs.length; index++) {
        const ref = refs[index];
        if (!ref || typeof ref !== "object" || typeof ref.text !== "string" || !ref.text.trim())
          throw new Error(`refs[${index}].text 不能为空`);
        if (ref.dir !== undefined && (typeof ref.dir !== "string" || !ref.dir.trim()))
          throw new Error(`refs[${index}].dir 不能为空`);
        const text = displayText(ref.text);
        const result = readScopedRoute({ text, dir: ref.dir ?? args.dir, limit: 10 }, "route", roots);
        items.push({ index, text, status: result.status, matches: result.matches, proof: result.proof });
        appendActivity({ op: "plan", caller: args.caller, text,
          status: result.status, path: result.proof?.path ?? result.matches?.[0]?.path });
      }
      return { schemaVersion: PLAN_SCHEMA, items };
    }
    case "describe": return describePath(args, roots);
    case "preflight": return preflight(args, roots);
    case "list": return args.dir ? { dir: path.resolve(args.dir), entries: listEntries(args.dir) } :
      { roots, totalSignatures: snapshot().entries.length };
    case "browse": {
      const dir = path.resolve(args.dir);
      if (!fs.statSync(dir).isDirectory()) throw new Error("只能浏览文件夹");
      const aliases = readAliasFile(dir).entries || {};
      const entries = fs.readdirSync(dir, { withFileTypes: true })
        .filter(item => !isInternalName(item.name))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
        .map(item => {
          const signed = Object.hasOwn(aliases, item.name);
          const record = signed ? aliases[item.name] ?? {} : {};
          const target = path.join(dir, item.name);
          return {
            ...record, name: item.name, dir, path: target,
            kind: item.isDirectory() ? "directory" : "file",
            exists: true, pathState: record.id ? entryPathState(target, record) : "unverified",
            signed,
          };
        });
      const parent = path.dirname(dir), name = path.basename(dir);
      let folder = null, folderError = null;
      if (args.includeFolder && parent !== dir) {
        try {
          const records = readAliasFile(parent).entries;
          const record = Object.hasOwn(records, name) ? (records[name] ?? {}) : {};
          folder = { ...record, name, dir: parent, path: dir, kind: "directory", pathState: record.id ? entryPathState(dir, record) : "unverified" };
        } catch (error) { folderError = error.message; }
      }
      return { dir, roots, entries, folder, folderError };
    }
    case "context": return context(args.dir, { depth: args.depth === undefined ? 0 : Number(args.depth) });
    case "probe": return probeHarnesses({ dir: args.dir || process.cwd(), refresh: args.refresh === true });
    case "adapt": return adaptHarness(args.dir || process.cwd(), { refresh: args.refresh === true });
    case "adaptApply": return applyHarnessAdaptation(args.dir || process.cwd(), { refresh: args.refresh === true });
    case "capabilities": {
      const probe = probeHarnesses({ dir: args.dir || process.cwd() });
      return {
        protocol: "semantipath.agent.v1", displayNamesAreAliases: true,
        realPathIsAuthoritative: true, requiresResolveBeforeOpen: probe.requiresResolveBeforeOpen,
        adapterMode: probe.mode,
        transparentAdapters: probe.adapters.transparent,
        virtualNamesDefault: true,
        naturalLanguageRoute: true,
        strictResolution: true,
        customLanguageTags: true,
        aliasAwareHostAdapterRecommended: true, fallbackResolverAvailable: true,
        manifestFormat: "alias-manifest.v0",
      };
    }
    case "hosts": return { hosts: discoverHosts() };
    case "hostStatuses": {
      const rows = hostStatuses({ refresh: args.refresh === true });
      return { hosts: rows.map(row => ({ ...row, instruction: hostInstructionState(row.host.id, args.options || {}) })) };
    }
    case "hostPreview": {
      const result = previewHost(args.id, { ...(args.options || {}), lookupRoot: args.lookupRoot ?? args.options?.lookupRoot });
      if (args.caller === "mcp") rememberHostPreview(args.id, result);
      return result;
    }
    case "hostInstall": {
      // MCP exposes the proof as planId; the desktop/CLI path calls it previewId.
      // Normalize once here so both callers share the same session-bound check.
      const previewId = args.previewId ?? args.planId;
      // MCP tools are the only callers that must prove a same-session preview;
      // the CLI and desktop controller manage their own consent flow.
      if (args.caller === "mcp") assertHostPreview(args.id, previewId);
      const result = installHost(args.id, { ...(args.options || {}), previewId,
        lookupRoot: args.lookupRoot ?? args.options?.lookupRoot });
      if (result.ok && args.caller === "mcp") previewSessions.delete(args.id);
      if (result.ok) {
        try { result.instruction = injectInstruction(args.id, args.options || {}); }
        catch (error) {
          result.instruction = { id: args.id, action: "error", error: error.message };
          result.warnings = [...(result.warnings || []),
            "MCP 配置已写入或已就绪，但全局指令注入失败：" + error.message + "。模型可能不会自动调用 sp_resolve，请检查宿主指令文件。"];
        }
      }
      return result;
    }
    case "hostRemove": {
      const result = removeHost(args.id, args.options || {});
      if (result.ok) {
        try { result.instruction = removeInstruction(args.id, args.options || {}); }
        catch (error) {
          result.instruction = { id: args.id, action: "error", error: error.message };
          result.warnings = [...(result.warnings || []),
            "MCP 配置已移除或不存在，但全局指令未撤销：" + error.message + "。请检查宿主指令文件。"];
        }
      }
      return result;
    }
    case "hostConfigFormat": return hostConfigFormat(args.id);
    case "hostInstructionStatus": return hostInstructionState(args.id, args.options || {});
    case "hostInstructionPreview": return previewInstruction(args.id);
    case "candidatePreview": return previewCandidates(args.document);
    case "candidateImport": {
      const result = importCandidates(args.document, args.selectedKeys);
      for (const dir of new Set(result.items.map(item => path.dirname(item.path)))) {
        if (!roots.some(root => {
          const relative = path.relative(root, dir);
          return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
        })) addRoot(dir);
        refreshDirectory(dir);
      }
      return result;
    }
    case "init": {
      const result = addRoot(args.dir);
      snapshot(true);
      return result;
    }
    case "sync": {
      const result = syncRoots(args.roots || roots, { write: args.write === true, prune: Boolean(args.prune), migrate: Boolean(args.migrate) });
      snapshot(true);
      return result;
    }
    case "scan": {
      const results = scan(path.resolve(args.dir), { write: args.write === true });
      if (args.write) snapshot(true);
      return { results };
    }
    case "propose": {
      const target = path.resolve(args.path);
      return collectMaterial(target, { includeContentPaths: args.includeContentPaths || [] });
    }
    case "bulkSign": {
      // Batch-fill unsigned direct children of each requested directory.
      // Already-signed items and system files are left untouched.
      const requested = Array.isArray(args.dirs) && args.dirs.length ? args.dirs : args.dir ? [args.dir] : [];
      const dirs = requested.filter(value => typeof value === "string" && value).map(item => path.resolve(item));
      if (!dirs.length) throw new Error("请指定要批量补签的目录");
      const write = args.write === true;
      const workspace = args.workspace === true && dirs.length === 1 && !dirs[0].startsWith("\\\\");
      const edits = args.edits === undefined ? null : new Map(args.edits.map(edit => [path.resolve(edit.path), edit]));
      if (edits && (!write || dirs.length !== 1 || !edits.size || edits.size !== args.edits.length))
        throw new Error("批量保存必须包含同一目录下互不重复的项目");
      const items = [];
      const writtenDirs = new Set();
      let willRegisterRoot = false;
      const rootPaths = roots.map(root => path.resolve(root));
      const inRoots = target => {
        const real = fs.realpathSync(target);
        return rootPaths.some(root => fs.existsSync(root) && inside(fs.realpathSync(root), real));
      };
      for (const dir of dirs) {
        if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
          items.push({ path: dir, name: path.basename(dir), status: "skipped", reason: "目录不存在或不是文件夹", signature: null });
          continue;
        }
        let scoped;
        try { scoped = inRoots(dir); }
        catch { scoped = false; }
        if (!scoped && !workspace) {
          items.push({ path: dir, name: path.basename(dir), status: "skipped", reason: "目录不在已注册范围内", signature: null });
          continue;
        }
        const existing = new Set(Object.keys(readAliasFile(dir).entries).map(name => name.toLowerCase()));
        const paths = edits ? [...edits.keys()] : args.paths;
        const allowed = Array.isArray(paths)
          ? new Map(paths.filter(value => typeof value === "string" &&
              path.dirname(path.resolve(value)).toLowerCase() === dir.toLowerCase())
              .map(value => [path.basename(value).toLowerCase(), path.resolve(value)]))
          : null;
        const children = fs.readdirSync(dir, { withFileTypes: true })
          .filter(item => !isInternalName(item.name))
          .filter(item => !item.name.startsWith(".") || (workspace && allowed !== null))
          .filter(item => !allowed || allowed.has(item.name.toLowerCase()))
          .filter(item => !existing.has(item.name.toLowerCase()));
        const changes = [];
        const realDir = fs.realpathSync(dir);
        for (const child of children) {
          const target = path.join(dir, child.name);
          try {
            let linkedOutside = false;
            try { linkedOutside = !inside(realDir, fs.realpathSync(target)) || child.isSymbolicLink(); }
            catch { linkedOutside = true; }
            if (linkedOutside) {
              items.push({ path: target, name: child.name, signature: null, status: "skipped", reason: "路径链接到注册范围之外" });
              continue;
            }
            const identity = fileIdentity(target);
            if (!identity) throw new Error("无法读取文件身份");
            const edit = edits?.get(target);
            if (edits && (!edit?.expectedIdentity || !identityMatches(edit.expectedIdentity, identity)))
              throw new Error("项目已变化，请重新预览");
            if (edit && typeof edit.signature !== "string") throw new Error("请输入非空的单行签名");
            const { signature, basis } = edit
              ? { signature: displayText(edit.signature), basis: "reviewed" } : proposeEntrySignature(target);
            if (!signature || CONTROL_CHARS.test(signature)) throw new Error("请输入非空的单行签名");
            const purpose = edit ? cleanPurpose(edit.purpose) : undefined;
            changes.push({ name: child.name, entry: { signature, ...(purpose ? { purpose } : {}), source: "bulk" }, expectedIdentity: identity });
            items.push({ path: target, name: child.name, id: null, signature, basis,
              ...(purpose ? { purpose } : {}), identity,
              status: write ? "signed" : "preview", reason: null });
          } catch (error) {
            items.push({ path: target, name: child.name, signature: null, status: "failed", reason: error.message });
          }
        }
        if (workspace && allowed && !write) {
          const reported = new Set(items.map(item => item.name.toLowerCase()));
          for (const [key, target] of allowed) {
            if (reported.has(key)) continue;
            const name = path.basename(target);
            const reason = existing.has(key) ? "已有签名" : isInternalName(name) ? "系统或清单文件" : "项目已移动或删除";
            items.push({ path: target, name, signature: null, status: "skipped", reason });
          }
        }
        if (edits && changes.length !== edits.size) {
          const ready = new Set(changes.map(change => path.join(dir, change.name)));
          throw new Error("以下项目无法保存，请重新预览: " + [...edits.keys()]
            .filter(target => !ready.has(target)).map(target => path.basename(target)).join("、"));
        }
        if (!write && !scoped && changes.length) willRegisterRoot = true;
        if (write && changes.length) {
          if (!scoped) addRoot(dir);
          const records = setEntries(dir, changes);
          for (const item of items) if (item.status === "signed" && path.dirname(item.path) === dir)
            item.id = records[item.name].id;
          writtenDirs.add(dir);
        }
      }
      for (const dir of writtenDirs) refreshDirectory(dir);
      const signed = items.filter(item => item.status === (write ? "signed" : "preview")).length;
      const failed = items.filter(item => item.status === "failed").length;
      const skipped = items.filter(item => item.status === "skipped").length;
      return { dirs, write, willRegisterRoot, total: items.length, signed, failed, skipped,
        status: failed ? "failed" : signed === 0 ? "skipped" : "ok",
        message: failed ? `${failed} 项签名失败` : signed === 0 ? "没有可补签的项目" : null,
        items };
    }
    case "sign": {
      const target = path.resolve(args.path);
      if (!fs.existsSync(target)) throw new Error("路径不存在: " + target);
      if (isInternalName(path.basename(target))) throw new Error("不能给签名清单、恢复备份或 Shell 配置文件签名");
      if (args.expectedMaterialHash && !args.expectedIdentity)
        throw new Error("候选导入必须同时提供 expectedIdentity。");
      if (args.expectedId || args.expectedIdentity || args.expectedMaterialHash) {
        const existing = readAliasFile(path.dirname(target)).entries?.[path.basename(target)];
        const actualIdentity = fileIdentity(target);
        if (!actualIdentity || (args.expectedId && existing?.id !== args.expectedId) ||
            (args.expectedIdentity && !identityMatches(args.expectedIdentity, actualIdentity)))
          throw new Error("候选签名目标身份已变化，请重新生成素材。");
        if (args.expectedMaterialHash && collectMaterial(target, { includeContentPaths: args.contentPaths || [] }).materialHash !== args.expectedMaterialHash)
          throw new Error("候选签名素材已变化，请重新生成并审核。");
      }
      const signature = displayText(args.signature);
      if (!signature) throw new Error("签名不能为空");
      const aliases = args.aliases ?? [];
      const titles = args.titles ?? {};
      if (!Array.isArray(aliases) || !titles || typeof titles !== "object" || Array.isArray(titles) ||
          Object.entries(titles).some(([lang, value]) => !isLanguageTag(lang) || typeof value !== "string"))
        throw new Error("名称、语言标记或别名格式无效");
      const cleanAliases = aliases.map(displayText).filter(Boolean);
      const cleanTitles = Object.fromEntries(Object.entries(titles).map(([lang, value]) =>
        [normalizeLanguageTag(lang), displayText(value)]));
      const fields = [signature, ...cleanAliases, ...Object.values(cleanTitles)];
      if (fields.some(value => CONTROL_CHARS.test(value))) throw new Error("名称、签名和别名须为单行文本");
      const purpose = cleanPurpose(args.purpose);
      const parent = path.dirname(target);
      if (parent === target) throw new Error("不能给磁盘根目录签名");
      setEntry(parent, path.basename(target), { signature, ...(purpose ? { purpose } : {}), ...(args.aliases ? { aliases: cleanAliases } : {}),
        ...(args.titles ? { titles: cleanTitles } : {}), source: args.source || (args.expectedMaterialHash ? "generated" : "agent") });
      // A manually selected target must be discoverable immediately by every client.
      // inside() also covers target === root and drive-letter roots, which a prefix
      // test misses and would silently widen the registered scope to the parent.
      if (!roots.some(root => insidePhysical(root, target))) addRoot(parent);
      refreshDirectory(parent);
      const entry = listEntries(parent).find(item => item.path === target);
      return { ok: true, saved: true, displayStatus: "pending", path: target, ...entry, aliasFile: path.join(parent, ".alias.json") };
    }
    case "rebind": {
      const target = path.resolve(args.path);
      if (!fs.existsSync(target)) throw new Error("新路径不存在");
      const dir = path.dirname(target), name = path.basename(target);
      const destination = readAliasFile(dir);
      const existing = destination.entries[name];
      // Resume before requiring a unique ID: an interrupted rebind leaves the
      // same ID on both source and target until the source record is removed.
      if (existing?.rebindFrom && existing.id === args.id) {
        const sourcePath = existing.rebindFrom;
        const sourceDir = path.dirname(sourcePath), sourceName = path.basename(sourcePath);
        delete existing.rebindFrom;
        if (path.resolve(sourceDir).toLowerCase() === path.resolve(dir).toLowerCase()) {
          // Same manifest: remove the old entry from the object we write back,
          // otherwise the stale source entry is resurrected.
          delete destination.entries[sourceName];
          writeAliasFile(dir, destination);
        } else {
          const source = readAliasFile(sourceDir);
          if (source.entries[sourceName]?.id === args.id) {
            delete source.entries[sourceName];
            writeAliasFile(sourceDir, source);
          }
          writeAliasFile(dir, destination);
        }
        addRoot(dir);
        snapshot(true);
        return { ok: true, id: args.id, path: target, recovered: true };
      }
      const matches = snapshot().entries.filter(entry => entry.id === args.id);
      if (matches.length !== 1) throw new Error("需要唯一的对象 ID 才能重新绑定");
      const old = matches[0];
      if (existing) throw new Error("新路径已有签名，请先确认目标");
      const source = readAliasFile(old.dir);
      const record = source.entries[old.name];
      const identity = fileIdentity(target);
      if (!identity) throw new Error("新路径无法读取身份");
      destination.entries[name] = { ...record, id: old.id, identity,
        kind: fs.statSync(target).isDirectory() ? "directory" : "file",
        rebindFrom: old.path, updatedAt: new Date().toISOString() };
      writeAliasFile(dir, destination);
      delete source.entries[old.name];
      writeAliasFile(old.dir, source);
      const completed = readAliasFile(dir);
      delete completed.entries[name].rebindFrom;
      writeAliasFile(dir, completed);
      addRoot(dir);
      snapshot(true);
      return { ok: true, id: old.id, path: target };
    }
    default: throw new Error("未知核心操作: " + method);
  }
}
