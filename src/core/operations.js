import fs from "node:fs";
import path from "node:path";
import { addRoot, collectEntries, listEntries, loadConfig, readAliasFile, setEntry, writeAliasFile, entryPathState } from "./store.js";
import { collectMaterial, scan } from "./scan.js";
import { importCandidates, previewCandidates } from "./candidates.js";
import { findInEntries, logicalNames, resolveQuery } from "./find.js";
import { ROUTE_SCHEMA, routeExpression, virtualPathPart } from "./router.js";
import { inside, resolveWorkspacePath } from "../adapters/path-map.js";
import { syncRoots } from "./sync.js";
import { context } from "./mount.js";
import { adaptHarness, applyHarnessAdaptation } from "./adapt.js";
import { discoverHosts, hostStatuses, installHost, previewHost, removeHost } from "../adapters/host-manager.js";
import { probeHarnesses } from "../adapters/harness-probe.js";
import { fileIdentity, identityMatches } from "./identity.js";
import { displayText, isLanguageTag, normalizeLanguageTag, searchKey } from "./text.js";

const VERIFY_SCHEMA = "semantipath.verify.v1";

function verifyProof(proof) {
  const reasons = [];
  if (!proof || typeof proof !== "object" || typeof proof.path !== "string" ||
      typeof proof.id !== "string" || !proof.identity || typeof proof.identity !== "object" ||
      proof.pathState !== "valid")
    return { schemaVersion: VERIFY_SCHEMA, status: "mismatch", verified: false,
      reasons: ["proof 格式无效或 pathState 不是 valid"], path: null, entry: null };
  const target = path.resolve(proof.path);
  if (proof.realName !== undefined && proof.realName !== path.basename(target)) reasons.push("真实名称与路径不一致");
  const entry = listEntries(path.dirname(target)).find(item => item.path === target);
  if (!entry) reasons.push("当前签名记录不存在");
  else {
    if (entry.id !== proof.id) reasons.push("对象 ID 与当前签名不一致");
    if (!identityMatches(proof.identity, entry.identity)) reasons.push("proof 身份与当前签名不一致");
    if (entryPathState(target, entry) !== "valid") reasons.push("目标文件身份已变化");
  }
  const verified = reasons.length === 0;
  return { schemaVersion: VERIFY_SCHEMA, status: verified ? "verified" : "mismatch", verified,
    reasons, path: verified ? target : null, entry: verified ? { ...entry, pathState: "valid" } : null };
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

export function execute(method, args = {}) {
  const roots = loadConfig().roots;
  switch (method) {
    case "snapshot": return snapshot(Boolean(args.refresh));
    case "find": {
      const entries = snapshot().entries.map(entry => ({ ...entry,
        pathState: entryPathState(entry.path, entry), exists: fs.existsSync(entry.path) }));
      return { query: args.query, scannedRoots: roots, totalSignatures: entries.length,
        matches: findInEntries(entries, args.query, args.limit ?? 10) };
    }
    case "verify": return verifyProof(args.proof);
    case "resolve":
    case "route": {
      const text = displayText(args.text ?? args.query);
      const parts = text.split(/[\\/]/).map(part => part.trim());
      const qualified = parts.length > 1;
      const blocked = status => method === "resolve" ? { status, matches: [] } :
        { schemaVersion: ROUTE_SCHEMA, status, text, matches: [], proof: null };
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
      if (method === "resolve") return resolveQuery(entries, query);
      return { ...routeExpression(entries, query, args.limit ?? 10, qualified), text };
    }
    case "list": return args.dir ? { dir: path.resolve(args.dir), entries: listEntries(args.dir) } :
      { roots, totalSignatures: snapshot().entries.length };
    case "browse": {
      const dir = path.resolve(args.dir);
      if (!fs.statSync(dir).isDirectory()) throw new Error("只能浏览文件夹");
      const aliases = readAliasFile(dir).entries || {};
      const entries = fs.readdirSync(dir, { withFileTypes: true })
        .filter(item => ![".alias.json", ".alias.json.v0-backup", "desktop.ini"].includes(item.name.toLowerCase()))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
        .map(item => {
          const record = aliases[item.name] || {};
          const target = path.join(dir, item.name);
          return {
            ...record, name: item.name, dir, path: target,
            kind: item.isDirectory() ? "directory" : "file",
            exists: true, pathState: record.id ? entryPathState(target, record) : "unverified",
            signed: Boolean(aliases[item.name]),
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
    case "context": return context(args.dir);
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
    case "hostStatuses": return { hosts: hostStatuses({ refresh: args.refresh === true }) };
    case "hostPreview": return previewHost(args.id, { lookupRoot: args.lookupRoot });
    case "hostInstall": return installHost(args.id, { previewId: args.previewId, lookupRoot: args.lookupRoot });
    case "hostRemove": return removeHost(args.id);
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
    case "sign": {
      const target = path.resolve(args.path);
      if (!fs.existsSync(target)) throw new Error("路径不存在: " + target);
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
      if (!signature) throw new Error("签名用途说明不能为空");
      const aliases = args.aliases ?? [];
      const titles = args.titles ?? {};
      if (!Array.isArray(aliases) || !titles || typeof titles !== "object" || Array.isArray(titles) ||
          Object.entries(titles).some(([lang, value]) => !isLanguageTag(lang) || typeof value !== "string"))
        throw new Error("名称、语言标记或别名格式无效");
      const cleanAliases = aliases.map(displayText).filter(Boolean);
      const cleanTitles = Object.fromEntries(Object.entries(titles).map(([lang, value]) =>
        [normalizeLanguageTag(lang), displayText(value)]));
      const fields = [signature, ...cleanAliases, ...Object.values(cleanTitles)];
      if (fields.some(value => /[\u0000-\u001f\u007f]/.test(value))) throw new Error("名称、说明和别名须为单行文本");
      const parent = path.dirname(target);
      if (parent === target) throw new Error("不能给磁盘根目录签名");
      setEntry(parent, path.basename(target), { signature, ...(args.aliases ? { aliases: cleanAliases } : {}),
        ...(args.titles ? { titles: cleanTitles } : {}), source: args.source || (args.expectedMaterialHash ? "generated" : "agent") });
      // A manually selected target must be discoverable immediately by every client.
      if (!roots.some(root => target.toLowerCase().startsWith(path.resolve(root).toLowerCase() + path.sep))) addRoot(parent);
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
