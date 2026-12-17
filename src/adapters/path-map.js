import fs from "node:fs";
import path from "node:path";
import { listEntries } from "../core/store.js";
import { resolveQuery } from "../core/find.js";
import { searchKey } from "../core/text.js";

const normalize = searchKey;
export const inside = (root, target) => {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative));
};

/**
 * Resolve junctions and symlinks on the deepest existing ancestor and keep any
 * missing tail, so a scope check stays correct for a target that does not exist yet.
 */
export function physicalPath(target) {
  const tail = [];
  let current = path.resolve(target);
  for (let depth = 0; depth < 64; depth++) {
    try { return path.join(fs.realpathSync(current), ...[...tail].reverse()); }
    catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      tail.push(path.basename(current));
      current = parent;
    }
  }
  return path.resolve(target);
}

/**
 * inside() on resolved paths. A lexical check alone accepts a path that physically
 * leaves its root through a junction, so both sides must be resolved first.
 */
export function insidePhysical(root, target) {
  try { return inside(fs.realpathSync(path.resolve(root)), physicalPath(target)); }
  catch { return false; }
}

function candidates(directory, segment, requireIdentity) {
  let entries;
  try { entries = listEntries(directory); }
  catch (error) { return { error: error.message }; }
  const needle = normalize(segment);
  const matches = [];
  const realMatches = [];
  for (const entry of entries) {
    const extension = entry.kind === "file" ? path.extname(entry.name) : "";
    const titles = Object.values(entry.titles || {}).map(value => extension && normalize(value).endsWith(normalize(extension))
      ? value : value + extension);
    const aliases = (entry.aliases || []).flatMap(value => {
      const alias = String(value);
      return extension && !normalize(alias).endsWith(normalize(extension))
        ? [alias, alias + extension]
        : [alias];
    });
    if (normalize(entry.name) === needle) realMatches.push(entry);
    if ([entry.id, ...titles, ...aliases, ...(requireIdentity ? [entry.signature, entry.displayName] : [])].filter(Boolean).some(name => normalize(name) === needle))
      matches.push(entry);
  }
  return { matches, realMatches };
}

export function resolveWorkspacePath(cwd, requestedPath, requireIdentity = false) {
  let root;
  try { root = fs.realpathSync(path.resolve(cwd)); }
  catch { return { status: "error", path: requestedPath, message: "Workspace root is not accessible." }; }
  if (typeof requestedPath !== "string" || !requestedPath.trim())
    return { status: "unchanged", path: requestedPath };
  const drivePath = /^[a-z]:[\\/]/i.test(requestedPath);
  const uriPath = /^[a-z][a-z0-9+.-]*:/i.test(requestedPath) && !drivePath;
  const uncPath = requestedPath.startsWith("\\\\");
  if (uriPath || uncPath)
    return { status: "unchanged", path: requestedPath };

  const absolute = path.isAbsolute(requestedPath)
    ? path.resolve(requestedPath)
    : path.resolve(root, requestedPath);
  if (!inside(root, absolute)) return { status: "outside_workspace", path: requestedPath };

  const relative = path.relative(root, absolute);
  const parts = relative.split(path.sep).filter(part => part && part !== ".");
  if (!parts.length) return { status: "unchanged", path: requestedPath };
  let parent = root;
  let mapped = false;
  const ids = [];

  for (let index = 0; index < parts.length; index++) {
    const segment = parts[index];
    const last = index === parts.length - 1;
    const found = candidates(parent, segment, requireIdentity);
    if (found.error) return { status: "error", path: requestedPath, message: found.error };
    const literalPath = path.resolve(parent, segment);
    const literalExists = fs.existsSync(literalPath);
    let literalRealPath;
    if (literalExists) {
      try { literalRealPath = fs.realpathSync(literalPath); }
      catch { return { status: "error", path: requestedPath, message: "Could not inspect the literal workspace path." }; }
      if (!inside(root, literalRealPath)) return { status: "outside_workspace", path: requestedPath };
      if (requireIdentity && found.realMatches.some(entry => entry.pathState !== "valid"))
        return { status: "stale", path: requestedPath };
      const otherVirtualMatches = found.matches.filter(entry => {
        try { return fs.realpathSync(entry.path) !== literalRealPath; }
        catch { return true; }
      });
      if (otherVirtualMatches.length)
        return { status: "ambiguous", path: requestedPath, candidates: [
          { id: found.realMatches.find(entry => entry.path === literalPath)?.id ?? null, path: literalRealPath, name: segment, kind: "real_name" },
          ...otherVirtualMatches.map(entry => ({ id: entry.id, path: entry.path, name: entry.name, kind: "virtual_name" })),
        ] };
      if (!last && !fs.statSync(literalRealPath).isDirectory())
        return { status: "not_directory", path: requestedPath, segment };
      parent = literalRealPath;
      continue;
    }
    const matches = requireIdentity ? [...new Set([...found.matches, ...found.realMatches])] : found.matches;
    if (matches.length > 1)
      return { status: "ambiguous", path: requestedPath, candidates: matches.map(entry => ({ id: entry.id, path: entry.path, name: entry.name, kind: "virtual_name" })) };

    if (matches.length === 1) {
      const entry = matches[0];
      if (entry.pathState !== "valid")
        return { status: "stale", path: requestedPath, id: entry.id, pathState: entry.pathState };
      let next;
      try { next = fs.realpathSync(entry.path); }
      catch { return { status: "stale", path: requestedPath, id: entry.id, pathState: "missing" }; }
      if (!inside(root, next)) return { status: "outside_workspace", path: requestedPath };
      if (!last && entry.kind !== "directory") return { status: "not_directory", path: requestedPath, segment };
      parent = next;
      ids.push(entry.id);
      mapped = true;
      continue;
    }

    if (requireIdentity) return { status: "not_found", path: requestedPath, segment };
    // Allow a new literal leaf under a mapped virtual directory for create/write tools.
    if (last && mapped) return { status: "mapped", path: literalPath, ids, createdLeaf: true };
    return { status: "unchanged", path: requestedPath };
  }

  return mapped
    ? { status: "mapped", path: parent, ids }
    : { status: "unchanged", path: requestedPath };
}

const pathFields = ["file_path", "path", "target_file"];
const supportedTools = /^(?:Read|Write|Edit|NotebookEdit|read_file|write_file|edit_file|readFile|writeFile|editFile|mcp__[^ ]+__(?:read_file|write_file|edit_file))$/i;

// A mapped path must stay physically inside the hook's workspace, and an
// existing target must still be uniquely signed. resolveQuery is the same
// exact-name resolver used by MCP; it prevents a stale or ambiguous alias from
// being silently turned into a real path by a command hook.
function verifyMapping(cwd, result) {
  if (result.status !== "mapped") return result;
  let root;
  try { root = fs.realpathSync(path.resolve(cwd)); }
  catch { return { status: "error", path: result.path, message: "Workspace root is not accessible." }; }
  const target = path.resolve(result.path);
  if (!inside(root, physicalPath(target))) return { status: "outside_workspace", path: result.path };
  if (!fs.existsSync(target)) return result;
  let check;
  try { check = resolveQuery(listEntries(path.dirname(physicalPath(target))), path.basename(physicalPath(target))); }
  catch (error) { return { status: "error", path: result.path, message: error.message }; }
  if (check.status === "ambiguous") return { status: "ambiguous", path: result.path, candidates: check.matches };
  if (check.status === "stale") return { status: "stale", path: result.path, id: check.matches[0]?.id };
  if (check.status === "not_found") return { status: "not_found", path: result.path };
  return result;
}

export function rewriteFileToolInput({ cwd, toolName, toolInput, toolPatterns = [supportedTools], pathFields: fields = pathFields }) {
  if (!toolPatterns.some(pattern => pattern.test(String(toolName || ""))) ||
      !toolInput || typeof toolInput !== "object" || Array.isArray(toolInput))
    return { status: "unchanged", input: toolInput };

  const input = { ...toolInput };
  const mappings = [];
  const issues = [];
  for (const field of fields) {
    if (typeof input[field] !== "string") continue;
    const resolved = verifyMapping(cwd, resolveWorkspacePath(cwd, input[field]));
    if (resolved.status === "mapped") {
      input[field] = resolved.path;
      mappings.push({ field, from: toolInput[field], to: resolved.path, ids: resolved.ids });
    } else if (["ambiguous", "stale", "not_found", "outside_workspace", "error", "not_directory"].includes(resolved.status)) {
      issues.push({ field, ...resolved });
    }
  }
  return { status: issues.length ? "issue" : mappings.length ? "mapped" : "unchanged", input, mappings, issues };
}
