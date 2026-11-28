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
  const matches = [];
  for (const entry of entries) {
    const hit = matchEntry(entry, terms);
    if (hit) matches.push({ ...entry, ...hit });
  }
  return matches
    .sort((a, b) =>
      Number(b.pathState === "valid") - Number(a.pathState === "valid") ||
      b.score - a.score ||
      a.path.localeCompare(b.path))
    .slice(0, limit);
}

export function resolveExact(entries, query) {
  const needle = normalized(String(query).trim());
  if (!needle) return [];
  const byId = entries.filter(entry => entry.id && normalized(entry.id) === needle);
  if (byId.length) return byId;
  return entries.filter(
    (entry) =>
      [entry.name, entry.signature, entry.displayName, ...Object.values(entry.titles || {}), ...(entry.aliases || [])]
        .filter(Boolean).some(value => normalized(value) === needle),
  );
}

export function resolveQuery(entries, query) {
  const matches = resolveExact(entries, query).map(entry => ({ ...entry, pathState: entryPathState(entry.path, entry) }));
  if (!matches.length) return { status: "not_found", matches };
  if (matches.length > 1) return { status: "ambiguous", matches };
  return { status: matches[0].pathState === "valid" ? "resolved" : "stale", matches };
}
