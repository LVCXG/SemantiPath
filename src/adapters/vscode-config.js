import fs from "node:fs";
import { applyEdits, createScanner, getNodeValue, modify, parseTree, SyntaxKind } from "jsonc-parser";

const serverName = "semantipath";

function property(object, key, label) {
  const matches = object?.children.filter(node => node.children[0].value === key) ?? [];
  if (matches.length > 1) throw new Error(label + " has duplicate properties for " + key + ". Resolve the conflict before pairing.");
  return matches[0];
}

function readFile(file, label) {
  try {
    if (!fs.lstatSync(file).isFile()) throw new Error(label + " must be a regular file.");
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(file));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function removeProperty(text, node) {
  const scanner = createScanner(text, true);
  const edits = [{ offset: node.offset, length: node.length, content: "" }];
  scanner.setPosition(node.offset + node.length);
  if (scanner.scan() !== SyntaxKind.CommaToken) {
    const siblings = node.parent.children;
    const previous = siblings[siblings.indexOf(node) - 1];
    if (previous) {
      scanner.setPosition(previous.offset + previous.length);
      scanner.scan();
    }
  }
  // Edit the property and comma separately so comments between entries survive.
  if (scanner.getToken() === SyntaxKind.CommaToken)
    edits.push({ offset: scanner.getTokenOffset(), length: 1, content: "" });
  return applyEdits(text, edits);
}

/**
 * Read an MCP configuration file without changing it, and return an editor that
 * writes one server entry back while preserving every sibling key and comment.
 *
 * `options` accepts `{ key, strict, label }`. A boolean is still accepted for
 * the original two callers: `true` means WorkBuddy, `false` means VS Code.
 */
export function inspectMcpConfig(file, options = {}) {
  const settings = typeof options === "boolean"
    ? (options
      ? { key: "mcpServers", strict: true, label: "WorkBuddy mcp.json" }
      : { key: "servers", strict: false, label: "VS Code mcp.json" })
    : { key: "mcpServers", strict: true, label: "MCP configuration", ...options };
  const { key, strict, label } = settings;
  const raw = readFile(file, label);
  if (strict && raw !== null) {
    try { JSON.parse(raw); }
    catch { throw new Error(label + " requires strict JSON. Fix it in the host before pairing."); }
  }
  const bom = raw?.startsWith("\uFEFF") ? "\uFEFF" : "";
  const text = raw == null ? "{}\n" : raw.slice(bom.length);
  const errors = [];
  const root = parseTree(text, errors, { allowTrailingComma: true });
  if (errors.length || root?.type !== "object")
    throw new Error(label + (strict ? " requires strict JSON." : " has invalid JSONC.") + " Fix it in the host before pairing.");
  const serversProperty = property(root, key, label);
  const servers = serversProperty?.children[1];
  if (servers && servers.type !== "object") throw new Error(label + " requires a " + key + " object.");
  const entryProperty = property(servers, serverName, label);
  const entry = entryProperty ? getNodeValue(entryProperty.children[1]) : undefined;
  return {
    raw, entry, hasServers: Boolean(servers),
    edit(value, removeContainer = false) {
      if (value !== undefined)
        return bom + applyEdits(text, modify(text, [key, serverName], value, { getInsertionIndex: () => 0 }));
      const removeServers = removeContainer && servers?.children.length === 1 &&
        text.slice(servers.offset, servers.offset + servers.length) === JSON.stringify({ [serverName]: entry });
      return bom + removeProperty(text, removeServers ? serversProperty : entryProperty);
    },
  };
}
