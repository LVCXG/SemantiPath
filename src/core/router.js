import path from "node:path";
import { entryPathState } from "./store.js";
import { displayText, searchKey } from "./text.js";

const ROUTE_SCHEMA = "semantipath.route.v1";
const PROMPT_WORDS = [
  "帮我打开", "请帮我", "帮我", "打开", "查找", "找一下", "定位", "读取", "编辑", "修改", "运行",
  "文件夹", "文件", "工具", "项目", "一下", "看看", "请问", "请", "的", "吗",
  "open", "find", "locate", "read", "edit", "folder", "file", "tool", "project", "please",
];

function conversationCore(needle) {
  let core = needle;
  for (const word of [...PROMPT_WORDS].sort((a, b) => b.length - a.length)) {
    const key = searchKey(word);
    if (key) core = core.replaceAll(key, " ");
  }
  return core.replace(/[\s,，。.!！?？:：;；、'"“”()[\]{}<>]+/g, " ").trim();
}

function logicalNames(entry) {
  const extension = entry.kind === "file" ? path.extname(entry.name) : "";
  const values = [entry.id, entry.name, entry.signature, entry.displayName,
    ...Object.values(entry.titles || {}), ...(entry.aliases || [])]
    .map(displayText).filter(Boolean);
  const names = new Set(values);
  if (extension) {
    for (const value of values) {
      if (!searchKey(value).endsWith(searchKey(extension))) names.add(value + extension);
    }
  }
  return [...names];
}

/**
 * Resolve a conversational mention of a virtual signature.
 * Only one verified object can succeed. Ambiguous, stale or missing targets
 * never produce a usable real path.
 */
export function routeExpression(entries, expression, limit = 10) {
  const text = displayText(expression);
  const needle = searchKey(text);
  if (!needle) return { schemaVersion: ROUTE_SCHEMA, status: "not_found", text, matches: [], proof: null };

  const core = conversationCore(needle);
  const exactHits = new Map();
  const mentionHits = new Map();
  const termHits = new Map();
  for (const entry of entries) {
    let exact = null;
    let mention = null;
    let term = null;
    for (const name of logicalNames(entry)) {
      const key = searchKey(name);
      if (!key) continue;
      if ((key === needle || core && key === core) && (!exact || key.length > exact.key.length))
        exact = { entry, name, key, kind: "exact" };
      if (key.length >= 2 && needle.includes(key) && (!mention || key.length > mention.key.length))
        mention = { entry, name, key, kind: "mention" };
      if (core.length >= 2 && key.includes(core) && (!term || key.length < term.key.length))
        term = { entry, name, key, kind: "term" };
    }
    const id = entry.id || entry.path;
    if (exact) exactHits.set(id, exact);
    if (mention) mentionHits.set(id, mention);
    if (term) termHits.set(id, term);
  }

  // Exact names win, then full logical names mentioned in the sentence, then
  // a unique conversational term embedded in a logical name. Ambiguity never resolves.
  const chosen = exactHits.size ? [...exactHits.values()] :
    mentionHits.size ? [...mentionHits.values()] : [...termHits.values()];
  const matches = chosen
    .sort((a, b) => b.key.length - a.key.length || a.entry.path.localeCompare(b.entry.path))
    .slice(0, limit)
    .map(item => {
      const entry = { ...item.entry, pathState: entryPathState(item.entry.path, item.entry) };
      return {
        ...entry,
        matchedBy: item.kind,
        matchedName: item.name,
      };
    });

  let status = "not_found";
  let proof = null;
  if (matches.length > 1) status = "ambiguous";
  else if (matches.length === 1) {
    const match = matches[0];
    if (match.pathState !== "valid") status = "stale";
    else {
      status = "resolved";
      proof = {
        schemaVersion: ROUTE_SCHEMA,
        id: match.id || null,
        path: match.path,
        realName: match.name,
        matchedName: match.matchedName,
        identity: match.identity || null,
        pathState: "valid",
        checkedAt: new Date().toISOString(),
      };
    }
  }

  return { schemaVersion: ROUTE_SCHEMA, status, text, matches, proof };
}

export { ROUTE_SCHEMA };
