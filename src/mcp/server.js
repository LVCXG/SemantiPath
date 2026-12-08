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

const args = process.argv.slice(2);
const scopedTools = new Set(["resolve", "route", "verify"]);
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
const routeResult = z.object({
  schemaVersion: z.string(), text: z.string(), status: z.enum(["resolved", "ambiguous", "not_found", "stale"]),
  matches: z.array(entry.extend({ matchedBy: z.string(), matchedName: z.string() })),
  proof: z.object({
    schemaVersion: z.string(), id: z.string().nullable(), path: z.string(), realName: z.string(),
    matchedName: z.string(), identity: z.record(z.string(), z.unknown()).nullable(),
    pathState: z.literal("valid"), checkedAt: z.string(), purpose: z.string().optional(),
  }).nullable(),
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

function tool(name, method, description, input, output, readOnly = true) {
  if (lookupRoot && !scopedTools.has(method)) return;
  server.registerTool(name, {
    description, inputSchema: input, outputSchema: output,
    annotations: { readOnlyHint: readOnly, destructiveHint: false, openWorldHint: false },
  }, async args => {
    try {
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
      const inputPath = args.dir ?? args.path ?? args.proof?.path;
      if (inputPath !== undefined) {
        const target = path.resolve(inputPath);
        const roots = loadConfig().roots.filter(root => path.isAbsolute(root) && !root.startsWith("\\\\") && inside(root, target));
        if (!roots.length) throw new Error("MCP 路径必须位于已登记的本地目录内");
        const missingProofTarget = args.proof && !fs.existsSync(target);
        const resolved = fs.realpathSync(missingProofTarget ? path.dirname(target) : target);
        if (!roots.some(root => inside(root, resolved)) || (lookupRoot && !inside(lookupRoot, resolved)))
          throw new Error("MCP 路径必须位于已登记的本地目录内");
      }
      const withCaller = ["route", "resolve", "verify"].includes(method)
        ? { ...args, caller: "mcp" } : args;
      const result = lookupRoot ? execute(method, withCaller) : await callCore(method, withCaller);
      return { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    } catch (error) {
      const result = { error: error.message };
      return { isError: true, content: [{ type: "text", text: JSON.stringify(result) }] };
    }
  });
}

tool("sp_find", "find", "Search the workspace's first-class virtual names. Call sp_capabilities (or sp_probe) first: only when adapterMode is transparent and the detected adapter is active may native file tools accept virtual names directly. In resolve-first or mixed hosts, use sp_route or sp_resolve before native file operations.",
  { query: z.string().min(1), limit: z.number().int().min(1).max(50).optional() },
  z.object({ query: z.string(), scannedRoots: z.array(z.string()), totalSignatures: z.number(), matches: z.array(entry) }));
tool("sp_resolve", "resolve", lookupRoot
  ? "Use first when asked to open or find a local file or folder by name without a real path. Pass the exact name and omit dir to search the paired signature library. Open only a resolved match with pathState=valid. Ask for a directory on ambiguity and report stale signatures."
  : "Fallback resolver for hosts without alias-aware filesystem tools. It is not required before every operation. A resolved, identity-valid result maps the virtual workspace name to its real path; ask only for ambiguous names and refresh stale entries.",
  { query: z.string().min(1), dir: z.string().min(1).optional().describe("Absolute registered directory or subdirectory. Allows exact relative virtual paths such as 财务/年度总结.") },
  z.object({ status: z.enum(["resolved", "ambiguous", "not_found", "stale"]), matches: z.array(entry) }));
tool("sp_route", "route", (lookupRoot ? "Omit dir to search the paired signature library. " : "") +
  "Strictly locate one virtual signature from conversational text in any language. Use this when the user describes a virtual name instead of typing it exactly. Never use a path unless status is resolved, proof.pathState is valid, and the proof identity matches the target.",
  { text: z.string().min(1), limit: z.number().int().min(1).max(50).optional(), dir: z.string().min(1).optional().describe("Absolute registered directory or subdirectory. For a qualified virtual path, pass the path itself as text.") }, routeResult);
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
tool("sp_context", "context", "Load the current directory's first-class virtual names as workspace context. Virtual names are the default; use sp_route for conversational mentions and sp_resolve only for exact-name fallback.",
  { dir: z.string() }, z.object({ schemaVersion: z.string(), root: z.string(), manifest: z.string(),
    generatedAt: z.string(), manifestHash: z.string().nullable(), languages: z.array(z.string()),
    entries: z.array(z.object({ id: z.string().nullable(), realName: z.string(), realPath: z.string(),
      displayNames: z.record(z.string(), z.string()), signature: z.string(), purpose: z.string().optional(),
      aliases: z.array(z.string()),
      pathState: z.enum(["valid", "missing", "stale", "unverified"]) })) }));

await server.connect(new StdioServerTransport());
console.error("[semantipath] MCP server ready on stdio");
