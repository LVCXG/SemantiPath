import fs from "node:fs";
import path from "node:path";
import { proposeSignature } from "./scan.js";
import { addRoot, setEntry } from "./store.js";
import { SKIP_DIRS } from "./util.js";

export function rememberSeen(seen, full, now = Date.now(), maxSeen = 1000) {
  seen.set(full, now);
  if (seen.size <= maxSeen) return;
  for (const key of seen.keys()) {
    seen.delete(key);
    if (seen.size <= maxSeen) break;
  }
}

/**
 * 监听根目录:新出现的文件夹自动生成签名(仅本地启发式,零 token)。
 * 规则:
 *  - 新文件夹的父目录已有 .alias.json → 视为签名库,自动写入(需 --write);
 *  - 新文件夹是根目录的直接子项 → 提示(或写入);
 *  - 更深层且父目录未注册 → 忽略(等它所属的项目被签名)。
 */
export function watchRoots(roots, { write = false, log = console.log } = {}) {
  const DEBOUNCE_MS = 400;
  const COOLDOWN_MS = 5000;
  const seen = new Map();

  function schedule(full) {
    const now = Date.now();
    if (now - (seen.get(full) || 0) < COOLDOWN_MS) return;
    rememberSeen(seen, full, now);
    setTimeout(() => handle(full), DEBOUNCE_MS);
  }

  function handle(full) {
    if (path.basename(full) === ".alias.json") return;
    if (path.resolve(full).split(path.sep).some((segment) => SKIP_DIRS.has(segment))) return;
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      return;
    }
    if (!stat.isDirectory()) return;

    const parent = path.dirname(full);
    const registered = fs.existsSync(path.join(parent, ".alias.json"));
    const isRootChild = roots.some((root) => path.resolve(root).toLowerCase() === parent.toLowerCase());
    if (!registered && !isRootChild) return;

    let proposal;
    try {
      proposal = proposeSignature(full);
    } catch {
      return;
    }

    if (write && registered) {
      try {
        // Match sp sign: a directory that receives signatures must become
        // discoverable, otherwise the entry is written where nothing can find it.
        addRoot(parent);
        setEntry(parent, path.basename(full), { signature: proposal.signature, aliases: [], source: "scan" });
      } catch (error) {
        log(`✗ 自动签名失败  ${full}`);
        log(`    ${error.message}`);
        return;
      }
      log(`✔ 自动签名  ${full}`);
      log(`    → ${proposal.signature}  [${proposal.basis}]`);
    } else if (write) {
      log(`… 跳过(父目录未注册签名库)  ${full}`);
      log(`    先执行: sp scan "${parent}" --write`);
    } else {
      log(`✚ 新增目录  ${full}`);
      log(`    建议签名: ${proposal.signature}  [${proposal.basis}]`);
    }
  }

  const watchers = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) {
      log(`(跳过不存在的根目录) ${root}`);
      continue;
    }
    watchers.push(
      fs.watch(root, { recursive: true }, (event, filename) => {
        if (!filename) return;
        schedule(path.join(root, filename.toString()));
      }),
    );
  }
  log(`正在监听 ${watchers.length} 个根目录(Ctrl+C 退出)${write ? " · 自动写入已开启" : ""}`);
  return watchers;
}
