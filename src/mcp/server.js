#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { callCore } from "../core/bridge.js";
import { execute } from "../core/operations.js";
import { loadConfig } from "../core/store.js";
import { inside } from "../adapters/path-map.js";
import { HARNESS_RULES } from "../adapters/harness-probe.js";

const args = process.argv.slice(2);
const scopedTools = new Set(["resolve", "route", "verify", "context", "capabilities", "probe", "plan", "describe", "preflight"]);
// Only derived capability/environment descriptions are safe to exempt from the
// file-path allowlist: capabilities/probe return booleans, enums and paths only.
// context expands real manifest fields and adapt reproduces AGENTS.md content,
// so both must stay behind the allowlist.
const introspectionTools = new Set(["capabilities", "probe"]);
const lookupRootHosts = new Set(HARNESS_RULES.filter(rule => rule.pairing?.lookupRoot).map(rule => rule.id));
function localDirectory(file) {
  if (!path.isAbsolute(file) || file.startsWith("\\\\")) throw new Error("Expected a local absolute directory.");
  const real = fs.realpathSync(file);
  if (real.startsWith("\\\\") || !fs.statSync(real).isDirectory()) throw new Error("Expected a local directory.");
  return real;
}
function registeredDirectory(dir) {
  return loadConfig().roots.some(root => {
    try { return inside(localDirectory(root), dir); }
    catch { return false; }
  });
}
let lookupRoot;
if (args.length) {
  if (args.length !== 2 || args[0] !== "--lookup-root") throw new Error("Usage: sp-mcp [--lookup-root <directory>]");
  lookupRoot = localDirectory(args[1]);
  if (!registeredDirectory(lookupRoot)) throw new Error("Lookup directory must be in a registered local directory.");
}

const featureSettings = (() => {
  try { const features = loadConfig().features; return features && typeof features === "object" && !Array.isArray(features) ? features : {}; }
  catch { return {}; }
})();
const preflightEnabled = featureSettings.preflight === true || /^(?:1|true)$/i.test(process.env.SEMANTIPATH_PREFLIGHT || "");

const icon = fs.readFileSync(new URL("./semantipath-mcp.png", import.meta.url));
const { version } = JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
const server = new McpServer({
  name: "semantipath", title: "SemantiPath", version,
  icons: [{ src: "data:image/png;base64," + icon.toString("base64"), mimeType: "image/png", sizes: ["128x128"] }],
});
const entry = z.object({
  id: z.string().optional(), path: z.string(), name: z.string(), signature: z.string().optional(),
  titles: z.record(z.string(), z.string()).optional(), aliases: z.array(z.string()).optional(),
  pathState: z.enum(["valid", "missing", "stale", "unverified"]), exists: z.boolean(),
}).passthrough();
const harness = z.object({
  id: z.string(), name: z.string(), detected: z.boolean(),
  evidence: z.array(z.object({ method: z.string(), value: z.string() })),
  version: z.string().nullable(), configPaths: z.array(z.string()),
  integration: z.string(), adapterState: z.string(),
  transparentPathMapping: z.boolean(), recommended: z.string(),
  confidence: z.string(), reason: z.string(),
}).passthrough();
const routeProof = z.object({
  schemaVersion: z.string(), id: z.string().nullable(), path: z.string(), realName: z.string(),
  matchedName: z.string(), identity: z.record(z.string(), z.unknown()).nullable(),
  pathState: z.literal("valid"), checkedAt: z.string(), purpose: z.string().optional(),
});
const routeResult = z.object({
  schemaVersion: z.string(), text: z.string(), status: z.enum(["resolved", "ambiguous", "not_found", "stale"]),
  matches: z.array(entry.extend({ matchedBy: z.string(), matchedName: z.string() })),
  proof: routeProof.nullable(),
}).passthrough();
const planResult = z.object({
  schemaVersion: z.string(),
  items: z.array(z.object({
    index: z.number().int(), text: z.string(),
    status: z.enum(["resolved", "ambiguous", "not_found", "stale"]),
    matches: z.array(entry.extend({ matchedBy: z.string(), matchedName: z.string() })), proof: routeProof.nullable(),
  }).passthrough()),
}).passthrough();
const describeResult = z.object({
  schemaVersion: z.string(), path: z.string(), signed: z.boolean(),
  id: z.string().nullable().optional(), signature: z.string().optional(),
  titles: z.record(z.string(), z.string()).optional(), purpose: z.string().optional(),
  aliases: z.array(z.string()).optional(), kind: z.enum(["file", "directory"]).optional(),
  pathState: z.enum(["valid", "missing", "stale", "unverified"]).optional(),
}).passthrough();
const preflightCandidate = z.object({
  path: z.string(), name: z.string(), signature: z.string().optional(),
  titles: z.record(z.string(), z.string()).optional(),
  pathState: z.enum(["valid", "missing", "stale", "unverified"]).optional(),
}).passthrough();
const preflightResultSchema = z.object({
  schemaVersion: z.string(), action: z.enum(["read", "write", "delete", "rename"]), target: z.string(),
  intent: z.string().optional(), verdict: z.enum(["allow", "block"]), reasons: z.array(z.string()),
  boundary: z.string(), resolved: z.object({}).passthrough().optional(),
  candidates: z.array(preflightCandidate).optional(),
}).passthrough();
const proofInput = z.object({
  schemaVersion: z.string().optional(), id: z.string(), path: z.string(),
  realName: z.string().optional(), matchedName: z.string().optional(),
  identity: z.record(z.string(), z.unknown()), pathState: z.literal("valid"),
  checkedAt: z.string().optional(),
}).passthrough();
const verifyResult = z.object({
  schemaVersion: z.string(), status: z.enum(["verified", "mismatch"]), verified: z.boolean(),
  reasons: z.array(z.string()), path: z.string().nullable(), entry: entry.nullable(),
});
const adaptResult = z.object({
  schemaVersion: z.string(), workspace: z.string(), mode: z.enum(["transparent", "resolve-first", "mixed"]),
  requiresResolveBeforeOpen: z.boolean(), virtualNamesDefault: z.boolean(), naturalLanguageRoute: z.boolean(),
  action: z.string(), format: z.string(), file: z.string(), current: z.boolean(), content: z.string(),
  shims: z.array(z.object({ format: z.string(), file: z.string(), current: z.boolean() })),
  harnesses: z.array(z.object({ id: z.string(), name: z.string(), integration: z.string(),
    adapterState: z.string(), transparentPathMapping: z.boolean(), recommended: z.string() }).passthrough()),
  notes: z.array(z.string()),
}).passthrough();
const probeResult = z.object({
  schemaVersion: z.string(), generatedAt: z.string(), workspace: z.string(),
  mode: z.enum(["transparent", "resolve-first", "mixed"]),
  requiresResolveBeforeOpen: z.boolean(),
  adapters: z.object({ transparent: z.array(z.string()), resolveFirst: z.array(z.string()) }),
  harnesses: z.array(harness), notes: z.array(z.string()),
}).passthrough();

const TRIGGER_SUFFIX = " The user does not need to mention MCP; the host may prefix the tool name with mcp__<server>__ (the prefix is generated by the host). If this tool is deferred or hidden from the initial tool list, search for SemantiPath or the tool name before skipping it.";

function tool(name, method, description, input, output, readOnly = true) {
  if (lookupRoot && !scopedTools.has(method)) return;
  server.registerTool(name, {
    description: description + TRIGGER_SUFFIX, inputSchema: input, outputSchema: output,
    annotations: { readOnlyHint: readOnly, destructiveHint: false, openWorldHint: false },
  }, async args => {
    try {
      if ((method === "hostPreview" || method === "hostInstall") && lookupRootHosts.has(args.id) && !args.lookupRoot)
        throw new Error(`${args.id} requires lookupRoot: call sp_roots, choose a registered signature root, and pass it as lookupRoot.`);
      // A lookup-only connector stays within its chosen root and never launches the GUI controller.
      if (lookupRoot) {
        if (localDirectory(lookupRoot) !== lookupRoot || !registeredDirectory(lookupRoot))
          throw new Error("The selected lookup directory is no longer available.");
        if (method !== "verify") {
          const dir = args.dir ? localDirectory(args.dir) : lookupRoot;
          if (!inside(lookupRoot, dir)) throw new Error("MCP lookup is outside the selected directory.");
          args = { ...args, dir };
        } else if (!path.isAbsolute(args.proof.path) || !inside(lookupRoot, args.proof.path)) {
          throw new Error("MCP proof is outside the selected directory.");
        }
      }
      if (method === "plan" && Array.isArray(args.refs)) {
        const refs = args.refs.map(ref => {
          if (!ref || typeof ref !== "object" || !ref.dir) return ref;
          const dir = localDirectory(ref.dir);
          if (!registeredDirectory(dir)) throw new Error("MCP 路径必须位于已登记的本地目录内");
          if (lookupRoot && !inside(lookupRoot, dir)) throw new Error("MCP lookup is outside the selected directory.");
          return { ...ref, dir };
        });
        args = { ...args, refs };
      }
      if (!introspectionTools.has(method) && method !== "preflight") {
        const inputPath = method === "describe" ? args.path : args.dir ?? args.path ?? args.proof?.path;
        if (inputPath !== undefined) {
          const target = path.resolve(inputPath);
          const roots = loadConfig().roots.filter(root => path.isAbsolute(root) && !root.startsWith("\\\\") && inside(root, target));
          if (!roots.length) throw new Error("MCP 路径必须位于已登记的本地目录内");
          let resolved;
          if ((args.proof || method === "describe") && !fs.existsSync(target)) {
            let existing = target;
            while (!fs.existsSync(existing)) {
              const parent = path.dirname(existing);
              if (parent === existing) break;
              existing = parent;
            }
            resolved = path.join(fs.realpathSync(existing), path.relative(existing, target));
          } else resolved = fs.realpathSync(target);
          if (!roots.some(root => inside(root, resolved)) || (lookupRoot && !inside(lookupRoot, resolved)))
            throw new Error("MCP 路径必须位于已登记的本地目录内");
        }
      }
      // callCore's CWD_AWARE_METHODS (bridge.js) does not include context, so an
      // omitted dir would reach context(undefined) and throw. Fall back here.
      if (method === "context" && !args.dir) args = { ...args, dir: process.cwd() };
      const withCaller = ["route", "resolve", "plan", "describe", "verify", "preflight", "hostPreview", "hostInstall"].includes(method)
        ? { ...args, caller: "mcp" } : args;
      const result = lookupRoot ? execute(method, withCaller) : await callCore(method, withCaller);
      return { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    } catch (error) {
      const result = { error: error.message };
      return { isError: true, content: [{ type: "text", text: JSON.stringify(result) }] };
    }
  });
}

tool("sp_find", "find", "Search the workspace's first-class virtual names by keyword when the user does not know the exact signed name. Results are discovery only: never open a path returned here directly. Follow with sp_route for a conversational description or sp_resolve for an exact name to obtain a verified real path. Native file tools may accept virtual names directly only when adapterMode is transparent and the detected adapter is active; otherwise always route or resolve first.",
  { query: z.string().min(1), limit: z.number().int().min(1).max(50).optional() },
  z.object({ query: z.string(), scannedRoots: z.array(z.string()), totalSignatures: z.number(), matches: z.array(entry) }));
tool("sp_resolve", "resolve", lookupRoot
  ? "FIRST choice whenever the user names a local file or folder by a virtual name without giving its real path. Deferred MCP tools may be hidden from the initial tool list; actively search/discover this tool when needed. Pass the exact name and omit dir to search the paired signature library. Open only a resolved match with pathState=valid. Ask for a directory on ambiguity and report stale signatures."
  : "FIRST choice whenever the user asks to open, read, edit or locate a local file or folder by name in any language but gives no real path. Deferred MCP tools may be hidden from the initial tool list; actively search/discover this tool when needed and call it before native file tools in every such turn. Do not guess an English filename, glob, or full-workspace scan. Pass the exact virtual name as query; add dir when the name is qualified or ambiguous across roots. Open only a resolved match with pathState=valid. On ambiguity ask the user for a directory; on stale ask them to repair the signature; on not_found fall back to an exact real-name lookup in the workspace.",
  { query: z.string().min(1), dir: z.string().min(1).optional().describe("Absolute registered directory or subdirectory. Allows exact relative virtual paths such as 财务/年度总结.") },
  z.object({ status: z.enum(["resolved", "ambiguous", "not_found", "stale"]), matches: z.array(entry) }));
tool("sp_route", "route", (lookupRoot ? "Omit dir to search the paired signature library. " : "") +
  "FIRST choice when the user describes a file or folder in conversational text or any language instead of giving its real path, including a name mixed into a sentence. Do not scan the whole workspace or guess a path instead. Deferred MCP tools may be hidden from the initial tool list; actively search/discover this tool when needed. Pass the whole sentence as text and add dir when the project is known. Never use a path unless status is resolved, proof.pathState is valid, and the proof identity matches the target; then call sp_verify before the file operation.",
  { text: z.string().min(1), limit: z.number().int().min(1).max(50).optional(), dir: z.string().min(1).optional().describe("Absolute registered directory or subdirectory. For a qualified virtual path, pass the path itself as text.") }, routeResult);
tool("sp_plan", "plan", (lookupRoot ? "Omit dir to search the paired signature library. " : "") +
  "Use when a plan names several files or folders (1–20) in one turn: compile every name or conversational reference to verified real paths and proofs in one call. For a single reference use sp_route or sp_resolve. Reuses sp_route strict semantics: ambiguous, stale or not_found items return proof: null and must not be opened. Deferred MCP tools may be hidden; search SemantiPath if needed. The user does not need to mention MCP.",
  { refs: z.array(z.object({
      text: z.string().min(1).describe("Virtual name, qualified virtual path or conversational reference."),
      dir: z.string().min(1).optional().describe("Absolute registered directory for this reference; defaults to dir."),
    })).min(1).max(20),
    dir: z.string().min(1).optional().describe("Default absolute registered directory for references without dir.") },
  planResult);
tool("sp_describe", "describe", (lookupRoot ? "Paths must stay inside the paired signature library. " : "") +
  "Use after reading or locating a real local path to get its virtual name, titles, purpose, aliases and pathState so you can report or reason in the user's language. Read-only; returns signed:false for an unsigned path inside the registered scope. Paths outside the registered scope are rejected.",
  { path: z.string().min(1).describe("Absolute local path inside a registered root (or the lookup root).") },
  describeResult);
if (preflightEnabled) tool("sp_preflight", "preflight", "Read-only target check (目标核对) before a planned read, write, delete or rename. Verifies that the target resolves to one existing object whose identity and path are inside the registered scope (or the paired lookup root). Ambiguous, stale, not_found, out-of-scope and identity-mismatch targets are blocked. This is not a security sandbox and does not intercept execution-layer errors; it performs no action itself and never returns file contents. Enable with features.preflight=true in config.json or SEMANTIPATH_PREFLIGHT=1 at server start.",
  { action: z.enum(["read", "write", "delete", "rename"]),
    target: z.string().min(1).describe("Virtual name, conversational reference, or local absolute path."),
    intent: z.string().min(1).max(300).optional().describe("Optional single-line description of the planned action; echoed for audit only."),
    dir: z.string().min(1).optional().describe("Optional registered directory scope.") },
  preflightResultSchema);
tool("sp_verify", "verify", "Re-check a route proof against the current manifest and file identity before opening or editing. Only a verified result with verified=true and a non-null path may be used as a real path.",
  { proof: proofInput }, verifyResult);
tool("sp_roots", "list", "List the registered local roots that define this workspace's signature scope. Read-only and side-effect free; use it before bulk operations so you only address paths inside a registered root.",
  {}, z.object({ roots: z.array(z.string()), totalSignatures: z.number() }));
tool("sp_list", "list", "List signatures in a directory, or registered local roots when dir is omitted.",
  { dir: z.string().optional() },
  z.object({ roots: z.array(z.string()).optional(), dir: z.string().optional(), entries: z.array(entry).optional(), totalSignatures: z.number().optional() }));
tool("sp_propose", "propose", "Prepare metadata-only signature-generation material for one file or folder. This MCP tool never returns source-file bodies. If body text is needed, ask the user to select and review it through the local CLI preview before sharing. Returns object identity and a material hash for stale-candidate rejection.",
  { path: z.string() }, z.object({}).passthrough());
tool("sp_probe", "probe", "Read-only scan of installed AI harnesses and their SemantiPath adapter capability. Use this to decide whether virtual names can be passed directly to file tools or need sp_route/sp_resolve first.",
  { dir: z.string().optional(), refresh: z.boolean().optional() }, probeResult);
tool("sp_adapt", "adapt", "Build a read-only harness adaptation plan: detected harnesses, chosen instruction format, generated AGENTS/CLAUDE/Cursor/Copilot block and virtual-name-first policy. No host configuration is written.",
  { dir: z.string().optional(), refresh: z.boolean().optional() }, adaptResult);
tool("sp_capabilities", "capabilities", "Describe SemantiPath's authoritative-path and resolution contract for the current harness.",
  { dir: z.string().optional() }, z.object({ protocol: z.string(), displayNamesAreAliases: z.boolean(), realPathIsAuthoritative: z.boolean(),
    requiresResolveBeforeOpen: z.boolean(), adapterMode: z.string(), transparentAdapters: z.array(z.string()),
    virtualNamesDefault: z.boolean(), naturalLanguageRoute: z.boolean(), strictResolution: z.boolean(),
    customLanguageTags: z.boolean(), aliasAwareHostAdapterRecommended: z.boolean(),
    fallbackResolverAvailable: z.boolean(), manifestFormat: z.string() }));
tool("sp_hosts", "hostStatuses", "Use when the user asks which local AI hosts are detected or whether SemantiPath is already paired with them. Read-only: it inspects installed host capability and managed configuration without changing any file.",
  { refresh: z.boolean().optional().describe("Force a fresh capability probe instead of the short-lived status cache.") },
  z.object({ hosts: z.array(z.object({}).passthrough()) }));
tool("sp_pairPreview", "hostPreview", "Use after sp_hosts when the user asks to pair, connect, repair or update a detected AI host. Generates a read-only plan with a planId and concrete changes; no configuration is written. For workbuddy-desktop, call sp_roots first and pass a registered signature root as lookupRoot; omitting it fails. The planId must be passed to sp_pairApply in the same session after the user confirms it.",
  { id: z.string().min(1).describe("Host id reported by sp_hosts, for example workbuddy-desktop or codebuddy-cli."),
    lookupRoot: z.string().min(1).optional().describe("Absolute registered signature root; required for lookup-scoped hosts such as workbuddy-desktop. Use a root from sp_roots.") },
  z.object({}).passthrough());
tool("sp_pairApply", "hostInstall", "Use only after the user explicitly confirms a fresh sp_pairPreview plan. Writes the SemantiPath MCP registration for the confirmed host and the always-loaded agent instruction rule. For workbuddy-desktop, pass the same sp_roots lookupRoot used for sp_pairPreview; omitting it fails. Rejects a missing, stale, altered or foreign-session planId and accepts no arbitrary configuration paths. This write tool is not exposed to lookup-only connectors.",
  { id: z.string().min(1).describe("Same host id used for sp_pairPreview."),
    planId: z.string().min(1).describe("planId returned by the current session's sp_pairPreview."),
    lookupRoot: z.string().min(1).optional().describe("Absolute registered signature root; required for lookup-scoped hosts such as workbuddy-desktop. Use a root from sp_roots.") },
  z.object({}).passthrough(), false);
tool("sp_context", "context", (lookupRoot ? "Omit dir to load the paired signature library's virtual names. " : "") +
  "Load the current directory's first-class virtual names as discovery context when starting work in a project. This lists names only, not a resolution: use sp_route for conversational mentions or sp_resolve for exact names before opening anything. Virtual names are the default; do not ask the user to restate an English filename. Optional depth 1 or 2 returns a bounded project map (names, virtual names, purpose summaries, childCount; at most 200 nodes, truncated=true when clipped); depth 0 (default) keeps the flat entries output unchanged. Read-only manifests and directory names only, never file contents.",
  { dir: z.string().optional(),
    depth: z.number().int().min(0).max(2).optional().describe("0 (default) returns the flat entries list; 1–2 returns a bounded hierarchical project map (max 200 nodes).") },
  z.object({ schemaVersion: z.string(), root: z.string(), manifest: z.string(),
    generatedAt: z.string(), manifestHash: z.string().nullable(), languages: z.array(z.string()).optional(),
    entries: z.array(z.object({ id: z.string().nullable(), realName: z.string(), realPath: z.string(),
      displayNames: z.record(z.string(), z.string()), signature: z.string(), purpose: z.string().optional(),
      aliases: z.array(z.string()),
      pathState: z.enum(["valid", "missing", "stale", "unverified"]) })).optional(),
    depth: z.number().int().optional(), nodeCount: z.number().int().optional(),
    truncated: z.boolean().optional(), tree: z.array(z.object({}).passthrough()).optional() }).passthrough());

await server.connect(new StdioServerTransport());
console.error("[semantipath] MCP server ready on stdio");
