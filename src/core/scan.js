import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { short } from "./util.js";
import { entryPathState, listEntries, recordIdentity, setEntry } from "./store.js";
import { fileIdentity } from "./identity.js";

const README_NAMES = ["README.md", "readme.md", "README.markdown", "README.txt", "readme.txt"];
const MAX_CONTEXT_BYTES = 64 * 1024;

function readLimitedText(file, limit = MAX_CONTEXT_BYTES) {
  const buffer = Buffer.alloc(limit);
  const descriptor = fs.openSync(file, "r");
  try { const length = fs.readSync(descriptor, buffer, 0, limit, 0); return buffer.subarray(0, length).toString("utf8"); }
  finally { fs.closeSync(descriptor); }
}

function projectFile(dir, name) {
  const file = path.join(dir, name);
  try { return fs.lstatSync(file).isFile() ? file : null; }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

function firstReadmeLine(dir) {
  for (const name of README_NAMES) {
    const file = projectFile(dir, name);
    if (!file) continue;
    let firstHeading = null;
    for (const raw of readLimitedText(file).split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      if (line.startsWith("![") || line.startsWith("[![")) continue;
      if (/^[-=*_]{3,}$/.test(line)) continue;
      if (line.startsWith("#")) {
        // 标题行优先让位于正文;没有正文时再兜底使用
        if (firstHeading === null) firstHeading = short(line.replace(/^#+\s*/, ""), 90);
        continue;
      }
      return short(line, 90);
    }
    if (firstHeading) return firstHeading;
  }
  return null;
}

function extSummary(dir) {
  const counts = new Map();
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!item.isFile() || item.name.startsWith(".")) continue;
    const ext = path.extname(item.name).toLowerCase().replace(/^\./, "") || "无扩展名";
    counts.set(ext, (counts.get(ext) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([ext, count]) => `${count} 个 ${ext}`)
    .join("、");
}

export function readmeHead(dir, maxLines = 15) {
  for (const name of README_NAMES) {
    const file = projectFile(dir, name);
    if (file) return readLimitedText(file).split(/\r?\n/).slice(0, maxLines).join("\n");
  }
  return null;
}

export function topFileTypes(dir) {
  const counts = new Map();
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!item.isFile()) continue;
    const ext = path.extname(item.name).toLowerCase() || "(无扩展名)";
    counts.set(ext, (counts.get(ext) || 0) + 1);
  }
  return Object.fromEntries([...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5));
}

/**
 * 为一个目录收集"写签名要用的素材"(爬素材零成本;总结交给AI或人)。
 */
const TEXT_EXTENSIONS = new Set([".txt", ".md", ".markdown", ".json", ".jsonc", ".yaml", ".yml", ".toml", ".xml", ".html", ".htm", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py", ".cs", ".java", ".go", ".rs", ".c", ".h", ".cpp", ".sql", ".sh", ".ps1"]);
const MAX_CONTENT_BYTES = 16 * 1024;

function safeProjectManifest(dir) {
  const file = projectFile(dir, "package.json");
  if (!file || fs.statSync(file).size > MAX_CONTEXT_BYTES) return null;
  let source;
  try { source = JSON.parse(readLimitedText(file)); } catch { return null; }
  if (!source || typeof source !== "object" || Array.isArray(source)) return null;
  const result = {};
  for (const key of ["name", "description", "version", "license", "keywords"]) {
    if (typeof source[key] === "string" || Array.isArray(source[key]) && source[key].every(value => typeof value === "string"))
      result[key] = source[key];
  }
  return Object.keys(result).length ? result : null;
}

export function collectMaterial(target, { includeContentPaths = [] } = {}) {
  const abs = path.resolve(target);
  const stats = fs.statSync(abs);
  const isDirectory = stats.isDirectory();
  if (!isDirectory && !stats.isFile()) throw new Error("Only regular files and directories can be proposed.");
  const current = listEntries(path.dirname(abs)).find(entry => entry.name === path.basename(abs));
  const material = isDirectory ? {
    path: abs, name: path.basename(abs), kind: "directory", identity: fileIdentity(abs), id: current?.id || null,
    modifiedAt: String(stats.mtimeMs),
    pathState: current ? entryPathState(abs, current) : "unverified",
    localProposal: proposeSignature(abs), manifest: safeProjectManifest(abs),
    readmeHead: readmeHead(abs), children: fs.readdirSync(abs).sort((a, b) => a.localeCompare(b)).slice(0, 40), fileTypes: topFileTypes(abs),
  } : {
    path: abs, name: path.basename(abs), kind: "file", identity: fileIdentity(abs), id: current?.id || null,
    modifiedAt: String(stats.mtimeMs),
    pathState: current ? entryPathState(abs, current) : "unverified",
    extension: path.extname(abs).toLowerCase(), size: stats.size,
  };

  const requested = [...new Set(includeContentPaths.map(value => path.resolve(String(value))))];
  if (requested.length) {
    const allowedRoot = isDirectory ? fs.realpathSync(abs) : fs.realpathSync(path.dirname(abs));
    material.content = requested.map(file => {
      if (!isDirectory && file !== abs) throw new Error("Content preview can include only the selected file.");
      if (isDirectory && path.dirname(file).toLowerCase() !== abs.toLowerCase())
        throw new Error("Content preview is limited to files directly inside the selected folder.");
      const real = fs.realpathSync(file);
      const relative = path.relative(allowedRoot, real);
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Selected content escapes the proposal scope.");
      const fileStats = fs.statSync(real);
      if (!fileStats.isFile()) throw new Error("Only regular files can be included in content preview.");
      if (!TEXT_EXTENSIONS.has(path.extname(real).toLowerCase())) throw new Error("This file type is not eligible for text preview.");
      if (fileStats.size > MAX_CONTENT_BYTES) throw new Error(`Content preview is limited to ${MAX_CONTENT_BYTES} bytes per file.`);
      const content = fs.readFileSync(real, "utf8");
      if (content.includes("\u0000")) throw new Error("Binary content is not eligible for text preview.");
      return { path: real, sha256: crypto.createHash("sha256").update(content).digest("hex"), content };
    });
  }
  // modifiedAt is kept for display but not hashed: a mere timestamp change
  // must not invalidate a reviewed candidate.
  const hashable = { ...material };
  delete hashable.modifiedAt;
  material.materialHash = crypto.createHash("sha256").update(JSON.stringify(hashable)).digest("hex");
  return material;
}

export function proposeSignature(dir) {
  const manifest = safeProjectManifest(dir);
  if (manifest && (manifest.description || manifest.name)) {
    return { signature: short(manifest.description || manifest.name, 90), basis: "package.json" };
  }
  const readme = firstReadmeLine(dir);
  if (readme) return { signature: readme, basis: "README" };
  const summary = extSummary(dir);
  const base = path.basename(dir);
  return { signature: summary ? `${base} · 含 ${summary}` : base, basis: "files" };
}

/** 批量补签用的单条建议:目录复用元数据规则,文件用去扩展名的可读名称。 */
export function proposeEntrySignature(target) {
  const stats = fs.statSync(target);
  if (stats.isDirectory()) return proposeSignature(target);
  const base = path.basename(target, path.extname(target));
  const signature = base.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  return { signature: short(signature || path.basename(target), 90), basis: "filename" };
}

export function scan(dir, { write = false } = {}) {
  const abs = path.resolve(dir);
  const existing = new Map(listEntries(abs).map((entry) => [entry.name, entry]));
  const results = [];
  const children = fs
    .readdirSync(abs, { withFileTypes: true })
    .filter((item) => item.isDirectory())
    .map((item) => item.name);

  for (const name of children) {
    const current = existing.get(name);
    if (current?.signature) {
      if (write && !current.identity) recordIdentity(abs, name);
      results.push({ name, signature: current.signature, basis: "existing", written: false });
      continue;
    }
    const { signature, basis } = proposeSignature(path.join(abs, name));
    if (write) setEntry(abs, name, { signature, aliases: current?.aliases || [], source: "scan" });
    results.push({ name, signature, basis, written: write });
  }
  return results;
}
