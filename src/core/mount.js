import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { readTextFile, SKIP_DIRS } from "./util.js";
import { listEntries, entryPathState } from "./store.js";
import { languageTags } from "./text.js";
import { insidePhysical } from "../adapters/path-map.js";
import { probeHarnesses } from "../adapters/harness-probe.js";

const BEGIN = "<!-- SEMANTIPATH:BEGIN -->";
const END = "<!-- SEMANTIPATH:END -->";

// The single canonical instruction that makes a fresh session call the
// resolver. Global harness injection and project-level AGENTS.md mount share
// this text, so the two can never drift apart. Existing WorkBuddy installs
// already carry these exact two lines in personalization.customPrompt.
export function agentRuleText() {
  return [
    "## SemantiPath 虚拟名解析（强制）",
    "用户说「打开/查看/查找 X」或提到任何本地文件、文件夹名称时，先调用 sp_resolve（X 整名）或 sp_route（整句描述）解析真实路径，再操作。即使 X 看似节目、人名、应用、网页或闲聊词，也要先查一次；只有返回 not_found 才改用其他工具或网络搜索。禁止用文件工具按名字全盘扫描，禁止猜英文文件名。若工具列表里没有 sp_resolve，先搜索 SemantiPath 工具；用户不需要说 MCP。仅当 status=resolved 且 pathState=valid 时使用返回路径。",
  ].join("\n");
}

const MAP_NODE_LIMIT = 200;
const MAP_DEPTH_LIMIT = 2;
const MAP_INTERNAL = /^(?:desktop\.ini|\.alias\.json(?:\.v0-backup)?|\.\.alias\.json\.[a-f0-9-]{36}\.tmp)$/i;

function mapDescriptors(dir, listed) {
  const descriptors = new Map();
  let items;
  try { items = fs.readdirSync(dir, { withFileTypes: true }); }
  catch { items = []; }
  let childCount = 0;
  for (const item of items) {
    if (MAP_INTERNAL.test(item.name) || item.name.startsWith(".") || SKIP_DIRS.has(item.name)) continue;
    childCount++;
    if (item.isDirectory()) descriptors.set(item.name, { kind: "directory", exists: true });
  }
  for (const entry of listed.values()) {
    if (MAP_INTERNAL.test(entry.name) || entry.name.startsWith(".")) continue;
    const existing = descriptors.get(entry.name);
    descriptors.set(entry.name, {
      kind: entry.kind === "directory" ? "directory" : (existing?.kind ?? "file"),
      exists: existing?.exists ?? entry.exists !== false,
    });
  }
  return {
    descriptors: new Map([...descriptors.entries()].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))),
    childCount,
  };
}

function buildMap(root, depth) {
  const rootReal = (() => { try { return fs.realpathSync(root); } catch { return root; } })();
  let nodeCount = 0;
  let truncated = false;

  const childrenOf = dir => {
    let listed = new Map();
    try { for (const entry of listEntries(dir)) listed.set(entry.name, entry); }
    catch { /* an unreadable manifest still leaves a directory outline */ }
    return { listed, ...mapDescriptors(dir, listed) };
  };

  const visit = (dir, remaining, listed, descriptors, allowSegments) => {
    const nodes = [];
    if (remaining <= 0) return nodes;
    for (const [name, descriptor] of descriptors) {
      if (nodeCount >= MAP_NODE_LIMIT) { truncated = true; break; }
      const full = path.join(dir, name);
      const entry = listed.get(name);
      if (descriptor.kind === "directory" && !descriptor.exists) {
        let exists = false;
        try { exists = fs.statSync(full).isDirectory(); } catch { /* missing target */ }
        if (!exists) {
          // A signed folder whose target is gone stays visible for diagnosis, but
          // never traverses into something outside the root.
          descriptor.exists = false;
        }
      }
      const isDirectory = descriptor.kind === "directory";
      const node = {
        name, path: full, kind: descriptor.kind,
        signature: entry?.signature || "",
        displayNames: entry?.titles || {},
        ...(entry?.purpose ? { purpose: entry.purpose } : {}),
        aliases: entry?.aliases || [],
        pathState: entry ? entryPathState(full, entry) : "unverified",
      };
      nodeCount++;
      if (isDirectory && descriptor.exists) {
        let real;
        try { real = fs.realpathSync(full); } catch { real = null; }
        if (!real || !insidePhysical(rootReal, real)) {
          node.childCount = 0;
          node.pathState = entry ? node.pathState : "stale";
          nodes.push(node);
          continue;
        }
        const nested = childrenOf(full);
        node.childCount = nested.childCount;
        if (remaining > 1 && nested.descriptors.size > 0) {
          const children = visit(full, remaining - 1, nested.listed, nested.descriptors);
          if (children.length) node.children = children;
        }
      } else if (isDirectory) {
        node.childCount = 0;
      }
      nodes.push(node);
      if (truncated) break;
    }
    return nodes;
  };

  const top = childrenOf(root);
  const tree = visit(root, depth, top.listed, top.descriptors);
  // The root outline itself can exceed the node budget; visit() already caps it.
  return { tree, nodeCount, truncated };
}

export function context(dir, options = {}) {
  const depth = options.depth ?? 0;
  if (!Number.isInteger(depth) || depth < 0 || depth > MAP_DEPTH_LIMIT)
    throw new Error("depth 须为 0–" + MAP_DEPTH_LIMIT + " 的整数");
  const root = path.resolve(dir);
  const manifest = path.join(root, ".alias.json");
  const listed = listEntries(root).sort((a, b) => a.name.localeCompare(b.name));
  const base = {
    schemaVersion: "semantipath.agent.v1",
    root,
    manifest,
    generatedAt: new Date().toISOString(),
    manifestHash: fs.existsSync(manifest)
      ? crypto.createHash("sha256").update(fs.readFileSync(manifest)).digest("hex")
      : null,
    languages: languageTags(Object.assign({}, ...listed.map(entry => entry.titles || {}))),
  };
  if (depth === 0) {
    return {
      ...base,
      entries: listed.map(entry => ({
        id: entry.id || null,
        realName: entry.name,
        realPath: entry.path,
        displayNames: entry.titles || {},
        signature: entry.signature || "",
        ...(entry.purpose ? { purpose: entry.purpose } : {}),
        aliases: entry.aliases || [],
        pathState: entry.pathState,
      })),
    };
  }
  const map = buildMap(root, depth);
  return {
    ...base,
    depth,
    nodeCount: map.nodeCount,
    truncated: map.truncated,
    tree: map.tree,
  };
}

export function renderBlock(dir, options = {}) {
  const data = context(dir);
  if (options.generatedAt) data.generatedAt = options.generatedAt;
  const probe = options.probe || probeHarnesses({ dir });
  const lines = [
    BEGIN,
    "## SemantiPath agent context",
    "",
    "> schemaVersion: " + data.schemaVersion,
    "> root: " + data.root,
    "> manifestPath: " + data.manifest,
    "> generatedAt: " + data.generatedAt,
    "> manifestHash: " + (data.manifestHash || "(missing)"),
    "> adapterMode: " + probe.mode,
    "> virtualNamesDefault: true",
    "> naturalLanguageRoute: true",
    "",
    ...agentRuleText().split("\n"),
    "如果用户给出了 `财务/年度总结` 这样的虚拟路径，把带提示词或未带提示词的完整虚拟路径作为 sp_route 的 text 或 sp_resolve 的 query，并用 dir 指定当前已注册项目的绝对路径。",
  ];
  if (probe.mode === "transparent") {
    lines.push("已检测到宿主适配器：正常文件工具可直接接受虚拟名称并由适配器静默映射；只在歧义、失效或适配器缺失时调用 sp_route/sp_resolve。");
  } else {
    lines.push("当前宿主没有透明适配器：打开文件、写入或编辑前，用 sp_route 或 sp_resolve 取得真实路径；不要直接把虚拟名称传给普通文件工具。");
    lines.push("ambiguous、stale、not_found 时必须停止或询问用户；不得用相似名称拼接路径。");
  }
  lines.push("");
  lines.push(END);
  return lines.join("\n") + "\n";
}

/**
 * Host-specific files are thin pointers, not a second instruction set.
 * AGENTS.md remains the canonical SemantiPath rule source.
 */
export function renderShim(dir) {
  const canonical = path.join(path.resolve(dir), "AGENTS.md");
  return [
    BEGIN,
    "## SemantiPath",
    "",
    "SemantiPath 规则以 `AGENTS.md` 为准；读取并遵守其中的 SemantiPath 段。",
    "Canonical instructions: " + canonical,
    "",
    END,
  ].join("\n") + "\n";
}

const formats = {
  agents: { fileName: "AGENTS.md", prefix: "" },
  claude: { fileName: "CLAUDE.md", prefix: "" },
  cursor: { fileName: path.join(".cursor", "rules", "semantipath.mdc"), prefix: "---\ndescription: Resolve SemantiPath virtual names to verified real paths\nglobs: **/*\nalwaysApply: false\n---\n\n" },
  copilot: { fileName: path.join(".github", "copilot-instructions.md"), prefix: "" },
};

export function mount(dir, options = {}) {
  const abs = path.resolve(dir);
  const format = formats[options.format || "agents"];
  if (!format) throw new Error("Unsupported agent instruction format: " + options.format);
  const file = path.join(abs, options.fileName || format.fileName);
  const old = readTextFile(file, "");
  const oldHash = old.match(/^> manifestHash: (.+)$/m)?.[1];
  const oldGeneratedAt = old.match(/^> generatedAt: (.+)$/m)?.[1];
  const data = options.shim ? null : context(abs);
  const block = options.shim ? renderShim(abs) : renderBlock(abs, {
    generatedAt: oldHash === (data.manifestHash || "(missing)") ? oldGeneratedAt : data.generatedAt,
    probe: options.probe,
  });
  const start = old.indexOf(BEGIN);
  const end = start < 0 ? -1 : old.indexOf(END, start + BEGIN.length);
  if ((start >= 0) !== (end >= 0)) throw new Error("AGENTS instruction block is incomplete; refusing to overwrite user content.");
  const next = start >= 0 && end >= 0
    ? old.slice(0, start) + block + old.slice(end + END.length).replace(/^\r?\n/, "")
    : (old.trim() ? old.trimEnd() + "\n\n" : "") + format.prefix + block;
  if (options.check) return { file, current: old === next, content: next };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, next, "utf8");
  return file;
}
