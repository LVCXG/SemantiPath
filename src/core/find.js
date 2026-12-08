import path from "node:path";
import { entryPathState } from "./store.js";
import { displayText, searchKey } from "./text.js";

const normalized = searchKey;

function matchEntry(entry, terms) {
  const name = normalized(entry.name);
  const signature = normalized(entry.signature);
  const aliases = (entry.aliases || []).map(normalized);
  const titles = [...Object.values(entry.titles || {}), entry.displayName || ""].map(normalized);

  let total = 0;
  const reasons = new Set();
  for (const term of terms) {
    const needle = normalized(term);
    let score = 0;
    let reason = "";
    if (aliases.some((alias) => alias === needle)) {
      score = 100;
      reason = "alias";
    } else if (titles.some((title) => title === needle)) {
      score = 90;
      reason = "title";
    } else if (aliases.some((alias) => alias.includes(needle))) {
      score = 80;
      reason = "alias~";
    } else if (titles.some((title) => title.includes(needle))) {
      score = 70;
      reason = "title~";
    } else if (signature.includes(needle)) {
      score = 60;
      reason = "signature";
    } else if (name.includes(needle)) {
      score = 40;
      reason = "name";
    }
    if (score === 0) return null;
    total += score;
    reasons.add(reason);
  }
  return { score: total, matchedBy: [...reasons].join("+") };
}

export function findInEntries(entries, query, limit = 10) {
  const terms = String(query).trim().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  const bounded = Number.isInteger(limit) && limit > 0 ? limit : 10;
  const matches = [];
  for (const entry of entries) {
    const hit = matchEntry(entry, terms);
    if (hit) matches.push({ ...withPathState(entry), ...hit });
  }
  return matches
    .sort((a, b) =>
      Number(b.pathState === "valid") - Number(a.pathState === "valid") ||
      b.score - a.score ||
      a.path.localeCompare(b.path))
    .slice(0, bounded);
}

export function logicalNames(entry) {
  const extension = entry.kind === "file" ? path.extname(entry.name) : "";
  const labels = [entry.signature, entry.displayName, ...Object.values(entry.titles || {})];
  const names = new Set([entry.id, entry.name, ...labels, ...(entry.aliases || [])].map(displayText).filter(Boolean));
  if (extension) {
    const extensionKey = normalized(extension);
    for (const name of [...names]) {
      if (!normalized(name).endsWith(extensionKey)) names.add(name + extension);
    }
    // Explorer can show the label without the extension stored in the signature.
    for (const label of labels.map(displayText)) {
      if (label.length > extension.length && normalized(label.slice(-extension.length)) === extensionKey)
        names.add(label.slice(0, -extension.length));
    }
  }
  return [...names];
}

function resolveExact(entries, query) {
  const needle = normalized(String(query).trim());
  if (!needle) return [];
  const byId = entries.filter(entry => entry.id && normalized(entry.id) === needle);
  if (byId.length) return byId;
  return entries.filter(entry => logicalNames(entry).some(value => normalized(value) === needle));
}

function withPathState(entry) {
  const pathState = entryPathState(entry.path, entry);
  return { ...entry, pathState, exists: pathState !== "missing" };
}

export function resolveQuery(entries, query) {
  const matches = resolveExact(entries, query).map(withPathState);
  if (!matches.length) return { status: "not_found", matches };
  if (matches.length > 1) return { status: "ambiguous", matches };
  return { status: matches[0].pathState === "valid" ? "resolved" : "stale", matches };
}
