/**
 * Display text is stored in NFC. Search identifiers use an NFKC-based
 * case-folded key so full-width letters, compatibility ligatures and combining
 * marks do not create false misses. Display text is never silently rewritten.
 */
export function displayText(value) {
  return String(value ?? "").normalize("NFC").trim();
}

export function searchKey(value) {
  if (value == null) return "";
  return String(value)
    .normalize("NFKC")
    .toLocaleLowerCase("und")
    .replaceAll("ß", "ss")
    .replaceAll("ς", "σ");
}

// Matches C# char.IsControl: C0, DEL and the C1 range (U+0080-U+009F).
const LANGUAGE_FORBIDDEN = /[\u0000-\u001f\u007f-\u009f<>:"/\\|?*=]/;

/** Single-line text everywhere: C0, DEL and C1 control characters are all rejected. */
export const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

/** Canonical storage form for a language tag, so NFC/NFD spellings cannot split into two keys. */
export function normalizeLanguageTag(value) {
  return String(value ?? "").normalize("NFC");
}

/**
 * Language tags are user-defined labels, not filesystem names. BCP-47 tags,
 * Chinese labels and project-specific tags are all accepted as long as they are
 * single-line and safe to embed in JSON/Markdown.
 */
export function isLanguageTag(value) {
  const text = normalizeLanguageTag(value);
  return text.length > 0 && text.length <= 35 && text === text.trim() &&
    !LANGUAGE_FORBIDDEN.test(text) && !text.startsWith(".") && !text.endsWith(".");
}

export function languageTags(titles) {
  if (!titles || typeof titles !== "object" || Array.isArray(titles)) return [];
  return [...new Set(Object.keys(titles).filter(isLanguageTag).map(normalizeLanguageTag))]
    .sort((a, b) => a.localeCompare(b));
}
