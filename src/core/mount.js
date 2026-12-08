import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { readTextFile } from "./util.js";
import { listEntries } from "./store.js";
import { languageTags } from "./text.js";
import { probeHarnesses } from "../adapters/harness-probe.js";

const BEGIN = "<!-- SEMANTIPATH:BEGIN -->";
const END = "<!-- SEMANTIPATH:END -->";

export function context(dir) {
  const root = path.resolve(dir);
  const manifest = path.join(root, ".alias.json");
  const listed = listEntries(root).sort((a, b) => a.name.localeCompare(b.name));
  const entries = listed.map(entry => ({
    id: entry.id || null,
    realName: entry.name,
    realPath: entry.path,
    displayNames: entry.titles || {},
    signature: entry.signature || "",
    ...(entry.purpose ? { purpose: entry.purpose } : {}),
    aliases: entry.aliases || [],
    pathState: entry.pathState,
  }));
  return {
    schemaVersion: "semantipath.agent.v1",
    root,
    manifest,
    generatedAt: new Date().toISOString(),
    manifestHash: fs.existsSync(manifest)
      ? crypto.createHash("sha256").update(fs.readFileSync(manifest)).digest("hex")
      : null,
    languages: languageTags(Object.assign({}, ...listed.map(entry => entry.titles || {}))),
    entries,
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
    "默认使用 SemantiPath 虚拟名称、titles 和 aliases 指代文件；不要向用户追问真实英文文件名，也不要自行猜测英文路径。",
    "用户在对话中用任何语言描述虚拟名称时，调用 sp_route 定位；只有 status=resolved 且 proof.pathState=valid 时才能使用真实路径。",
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
