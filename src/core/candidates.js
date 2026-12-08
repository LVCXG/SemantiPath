import fs from "node:fs";
import path from "node:path";
import { fileIdentity, identityMatches } from "./identity.js";
import { collectMaterial } from "./scan.js";
import { readAliasFile, setEntry, writeAliasFile } from "./store.js";
import { ALIAS_FILE } from "./util.js";
import { displayText, isLanguageTag, normalizeLanguageTag, searchKey, CONTROL_CHARS } from "./text.js";

const normalize = searchKey;
const plain = value => value && typeof value === "object" && !Array.isArray(value);
const line = value => typeof value === "string" && value.trim() && !CONTROL_CHARS.test(value);
const reserved = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
const name = value => line(value) && value === value.trim() && value !== "." && value !== ".." &&
  !/[<>:"/\\|?*]/.test(value) && !/[. ]$/.test(value) && !reserved.test(value);

function candidatesFrom(document) {
  const value = typeof document === "string" ? JSON.parse(document) : document;
  if (!plain(value) || !Array.isArray(value.candidates) || !value.candidates.length)
    throw new Error("候选 JSON 必须包含非空 candidates 数组。");
  return value.candidates;
}

function validate(candidate, index) {
  const item = { key: "candidate-" + index, status: "invalid", reason: "", path: "", realName: "",
    signature: "", titles: {}, aliases: [] };
  try {
    if (!plain(candidate)) throw new Error("候选必须是对象。");
    if (!line(candidate.path) || !path.isAbsolute(candidate.path)) throw new Error("path 必须是完整真实路径。");
    item.path = path.resolve(candidate.path);
    item.realName = path.basename(item.path);
    if ([".alias.json", ".alias.json.v0-backup", "desktop.ini"].includes(normalize(item.realName)))
      throw new Error("不能为签名清单、恢复备份或 Shell 配置文件导入候选。");
    const parent = path.dirname(item.path);
    if (parent === item.path) throw new Error("不能给磁盘根目录导入签名。");
    const expected = candidate.expectedIdentity;
    if (!plain(expected) || ![expected.ino, expected.dev].every(value => typeof value === "string" && /^\d+$/.test(value)) ||
        expected.birthtimeMs !== undefined && (typeof expected.birthtimeMs !== "string" || !/^\d+$/.test(expected.birthtimeMs)))
      throw new Error("expectedIdentity 必须使用素材中原样复制的字符串文件身份。");
    if (typeof candidate.expectedMaterialHash !== "string" || !/^[a-f0-9]{64}$/i.test(candidate.expectedMaterialHash))
      throw new Error("缺少有效 expectedMaterialHash，请重新复制已审核素材。");
    if (candidate.contentPaths !== undefined && (!Array.isArray(candidate.contentPaths) ||
        !candidate.contentPaths.every(value => line(value) && path.isAbsolute(value))))
      throw new Error("contentPaths 必须是完整路径数组。");
    if (candidate.expectedId !== undefined && !line(candidate.expectedId)) throw new Error("expectedId 必须是非空字符串。");
    if (candidate.signature !== undefined && !line(candidate.signature)) throw new Error("签名必须是非空单行文本。");
    if (candidate.titles !== undefined && (!plain(candidate.titles) || Object.entries(candidate.titles).some(([language, title]) =>
        !isLanguageTag(language) || !name(title))))
      throw new Error("多语言名称必须是语言代码到合法单层名称的映射。");
    // Normalize tag keys on import so NFC/NFD variants cannot create duplicate languages.
    if (candidate.titles !== undefined)
      candidate = { ...candidate, titles: Object.fromEntries(Object.entries(candidate.titles)
        .map(([language, title]) => [normalizeLanguageTag(language), title])) };
    if (candidate.aliases !== undefined && (!Array.isArray(candidate.aliases) || !candidate.aliases.every(name)))
      throw new Error("别名必须是合法单层名称数组。");
    const previous = readAliasFile(parent).entries[item.realName] || {};
    item.signature = candidate.signature ?? previous.signature ?? "";
    item.titles = candidate.titles ?? previous.titles ?? {};
    item.aliases = candidate.aliases ?? previous.aliases ?? [];
    if (!item.signature && !Object.keys(item.titles).length && !item.aliases.length)
      throw new Error("候选至少需要签名、多语言名称或别名。");
    const actual = fileIdentity(item.path);
    if (!actual || !identityMatches(expected, actual) || candidate.expectedId !== undefined && previous.id !== candidate.expectedId) {
      item.status = "stale";
      throw new Error("目标身份或对象 ID 已变化，请重新生成素材。");
    }
    if (collectMaterial(item.path, { includeContentPaths: candidate.contentPaths || [] }).materialHash !== candidate.expectedMaterialHash) {
      item.status = "stale";
      throw new Error("素材已变化，请重新生成并审核候选。");
    }
    item.status = "ready";
    item.reason = "身份与素材校验通过；导入只保存签名，不应用 Windows 显示名。";
  } catch (error) { item.reason = error.message; }
  return item;
}

function logicalNames(realName, record) {
  const extension = record.kind === "directory" ? "" : path.extname(realName);
  return [...Object.values(record.titles || {}), ...(record.aliases || [])].filter(value => typeof value === "string")
    .flatMap(value => extension && !normalize(value).endsWith(normalize(extension)) ? [value, value + extension] : [value]);
}

function preview(document, selectedKeys) {
  const candidates = candidatesFrom(document);
  const items = candidates.map(validate);
  const selected = items.filter(item => item.status === "ready" && (!selectedKeys || selectedKeys.has(item.key)));
  const groups = new Map();
  for (const item of selected) {
    const directory = path.dirname(item.path), directoryKey = normalize(directory);
    if (!groups.has(directoryKey)) groups.set(directoryKey, { directory, items: [] });
    groups.get(directoryKey).items.push(item);
  }
  for (const { directory, items: group } of groups.values()) {
    const records = { ...readAliasFile(directory).entries };
    const owners = new Map();
    const paths = new Map();
    const add = (logical, owner) => {
      const key = normalize(logical);
      if (!owners.has(key)) owners.set(key, new Set());
      owners.get(key).add(normalize(owner));
    };
    for (const item of group) {
      const key = normalize(item.path);
      if (!paths.has(key)) paths.set(key, []);
      paths.get(key).push(item);
      records[item.realName] = { ...item, kind: fs.statSync(item.path).isDirectory() ? "directory" : "file" };
    }
    for (const realName of fs.readdirSync(directory)) add(realName, path.join(directory, realName));
    for (const [realName, record] of Object.entries(records))
      for (const logical of logicalNames(realName, record)) add(logical, path.join(directory, realName));
    for (const item of group) {
      const duplicates = paths.get(normalize(item.path));
      const collision = logicalNames(item.realName, item).find(logical => owners.get(normalize(logical))?.size > 1);
      if (duplicates.length > 1 || collision) {
        item.status = "conflict";
        item.reason = duplicates.length > 1 ? "同一真实对象在候选中重复，请保留一项。" : "同目录名称冲突：" + collision;
      }
    }
  }
  return { items, total: items.length, readyCount: items.filter(item => item.status === "ready").length };
}

export function previewCandidates(document) {
  return preview(document);
}

export function importCandidates(document, selectedKeys, options = {}) {
  if (!Array.isArray(selectedKeys) || !selectedKeys.length || !selectedKeys.every(value => typeof value === "string") ||
      new Set(selectedKeys).size !== selectedKeys.length) throw new Error("请勾选要导入的候选，且不能重复选择。");
  // Revalidate the original document immediately before the first write. A preview is not authorization.
  const checked = preview(document, new Set(selectedKeys));
  const selected = selectedKeys.map(key => checked.items.find(item => item.key === key));
  if (selected.some(item => !item || item.status !== "ready"))
    throw new Error("所选候选未通过导入前检查：" + selected.map((item, index) => item?.status === "ready" ? "" :
      (item?.path || selectedKeys[index]) + "：" + (item?.reason || "候选不存在")).filter(Boolean).join("；"));
  const writeEntry = options.writeEntry || setEntry;
  const snapshots = new Map();
  const saved = [];
  const remember = directory => {
    const resolved = path.resolve(directory);
    const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
    if (snapshots.has(key)) return;
    const file = path.join(directory, ALIAS_FILE);
    snapshots.set(key, { directory, data: fs.existsSync(file) ? readAliasFile(directory) : null });
  };
  try {
    for (const item of selected) {
      const directory = path.dirname(item.path);
      remember(directory);
      writeEntry(directory, item.realName, { signature: item.signature, titles: item.titles, aliases: item.aliases, source: "generated" });
      saved.push({ key: item.key, path: item.path, id: readAliasFile(directory).entries[item.realName].id });
    }
  } catch (error) {
    const rollbackErrors = [];
    for (const snapshot of snapshots.values()) {
      const file = path.join(snapshot.directory, ALIAS_FILE);
      try {
        // Rollback deliberately restores an older snapshot over newer content.
        if (snapshot.data) writeAliasFile(snapshot.directory, snapshot.data, { force: true });
        else if (fs.existsSync(file)) fs.unlinkSync(file);
      } catch (rollbackError) { rollbackErrors.push(snapshot.directory + "：" + rollbackError.message); }
    }
    const detail = rollbackErrors.length ? "；回滚未完成：" + rollbackErrors.join("；") : "；已回滚全部写入";
    throw new Error("候选导入失败，已保存 " + saved.length + " 项" + detail + "：" + error.message);
  }
  return { ok: true, imported: saved.length, items: saved, displayStatus: "saved" };
}
