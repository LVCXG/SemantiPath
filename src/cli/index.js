#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { callCore } from "../core/bridge.js";
import { mount, context, renderBlock } from "../core/mount.js";
import { watchRoots } from "../core/watch.js";
import { loadConfig, writeAliasFile } from "../core/store.js";

const HELP = [
  "SemantiPath — 母语显示名，真实路径保持不变",
  "sp init [目录]                         注册签名库",
  "sp sign <路径> <签名> [--purpose AI提示] [--alias 词] [--title lang=名称]",
  "sp find <关键词> [--json] [--limit N]   搜索签名",
  "sp resolve <名称或 ID> [--dir 目录] [--json]  只解析唯一有效对象",
  "sp route <对话描述> [--dir 目录] [--json]     从自然语言中严格定位唯一虚拟签名",
  "sp plan <引用>... [--dir 目录] [--json]   一次编译多个虚拟名/描述为已验证路径",
  "sp describe <真实路径> [--json]           真实路径反查虚拟名、用途和状态",
  "sp verify <proof-json|-> [--json]        核验 route/proof 是否仍指向有效对象",
  "sp list [目录] [--json] / sp roots      查看签名与目录",
  "sp activity [--tail N] / sp activity-clear  查看或清空定位留痕",
  "sp doctor [--dir 目录] [--scan] [--limit N] [--json]",
  "                                        只读健康检查 + 失败查询建议；--scan 统计覆盖率",
  "sp preflight <read|write|delete|rename> <目标> [--intent 说明] [--dir 目录] [--json]",
  "                                        只读目标核对（不是安全沙箱，不拦截执行层错误）",
  "sp scan [目录] [--write]                生成本地签名建议",
  "sp propose <文件或目录>                      收集元数据签名建议素材",
  "sp hosts / sp host-preview <ID>         检测 AI 宿主并预览配对配置",
  "sp probe [目录] [--json] [--refresh]    扫描 AI harness 与适配器能力",
  "sp adapt [目录] [--write]               自主选择宿主指令格式并适配",
  "sp host-install <ID> --plan-id <ID>     应用刚预览的宿主配置",
  "sp host-remove <ID>                     移除 SemantiPath 管理的宿主配置",
  "sp sync [目录] [--write] [--prune]      默认只读；显式 --write 才修复",
  "sp bulk <TSV 文件或 ->                  批量保存签名",
  "sp bulk-fill [目录] [--write]           批量补签未签名项，默认只预览",
  "sp watch [目录] [--write]               监听新增项目",
  "sp off / sp status / sp open / sp exit",
  "sp open / sp tray                      唤出主窗口",
  "sp exit / sp quit                      先还原显示，再退出",
  "sp mount [目录] [--format agents|claude|cursor|copilot] [--check]",
  "                                        写入所选 Agent 指令文件",
  "sp context [目录] [--depth 0|1|2] [--json|--markdown]  导出签名上下文或项目地图",
  "sp install / sp uninstall              查看安装、卸载方式",
].join("\n");

function parse(argv) {
  const flags = { aliases: [], titles: [] }, args = [];
  const booleans = new Set(["write", "json", "markdown", "check", "prune", "refresh", "scan"]);
  const values = new Set(["alias", "title", "limit", "source", "format", "plan-id", "dir", "tail", "purpose", "depth", "intent"]);
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (!token.startsWith("--")) { args.push(token); continue; }
    const key = token.slice(2);
    if (booleans.has(key)) { flags[key] = true; continue; }
    if (!values.has(key)) throw new Error("未知选项: " + token);
    const value = argv[++index];
    if (!value || value.startsWith("--")) throw new Error("缺少选项参数: " + token);
    if (key === "alias") flags.aliases.push(value);
    else if (key === "title") flags.titles.push(value);
    else flags[key] = value;
  }
  if (flags.limit && (!Number.isInteger(Number(flags.limit)) || Number(flags.limit) < 1 || Number(flags.limit) > 50))
    throw new Error("--limit 须为 1–50 的整数");
  if (flags.tail && (!Number.isInteger(Number(flags.tail)) || Number(flags.tail) < 1 || Number(flags.tail) > 1000))
    throw new Error("--tail 须为 1–1000 的整数");
  if (flags.depth !== undefined && (!Number.isInteger(Number(flags.depth)) || Number(flags.depth) < 0 || Number(flags.depth) > 2))
    throw new Error("--depth 须为 0–2 的整数");
  return { flags, args };
}

function printEntries(entries) {
  for (const entry of entries) console.log("  " + entry.path + "\n    " + (entry.signature || "") + "  [" + entry.pathState + "]");
}

async function main() {
  const [command = "help", ...argv] = process.argv.slice(2);
  if (["help", "--help", "-h"].includes(command)) { console.log(HELP); return; }
  const { flags, args } = parse(argv);
  const dir = args[0] || process.cwd();
  let method = command, params = {}, result;
  switch (command) {
    case "init": params = { dir }; break;
    case "sign": {
      if (args.length < 2) throw new Error("用法: sp sign <路径> <用途>");
      const titles = Object.fromEntries(flags.titles.map(value => {
        const separator = value.indexOf("=");
        if (separator < 1) throw new Error("--title 格式为 lang=名称");
        return [value.slice(0, separator), value.slice(separator + 1)];
      }));
      params = { path: args[0], signature: args.slice(1).join(" "), source: flags.source || "user",
        ...(flags.aliases.length ? { aliases: flags.aliases } : {}), ...(flags.titles.length ? { titles } : {}),
        ...(flags.purpose ? { purpose: flags.purpose } : {}) };
      break;
    }
    case "find": case "resolve":
      if (!args.length) throw new Error("查询不能为空");
      params = { query: args.join(" "), limit: Number(flags.limit || 10), dir: flags.dir }; break;
    case "route":
      if (!args.length) throw new Error("对话描述不能为空");
      params = { text: args.join(" "), limit: Number(flags.limit || 10), dir: flags.dir }; break;
    case "plan":
      if (!args.length) throw new Error("用法: sp plan <引用> [<引用>...] [--dir 目录]");
      params = { refs: args.map(text => ({ text })), dir: flags.dir }; break;
    case "describe":
      if (!args.length) throw new Error("用法: sp describe <真实路径>");
      params = { path: path.resolve(args[0]) }; break;
    case "verify": {
      if (!args.length) throw new Error("用法: sp verify <proof-json|->");
      const raw = args.join(" ") === "-" ? fs.readFileSync(0, "utf8") : args.join(" ");
      try { params = { proof: JSON.parse(raw) }; }
      catch { throw new Error("proof 必须是 JSON 对象"); }
      break;
    }
    case "list": params = { dir: args[0] }; break;
    case "roots": method = "list"; break;
    case "activity": method = "activity"; params = { tail: Number(flags.tail || 20) }; break;
    case "activity-clear": method = "activityClear"; break;
    case "doctor": method = "doctor"; params = { dir: flags.dir, scan: Boolean(flags.scan),
      limit: flags.limit === undefined ? undefined : Number(flags.limit) }; break;
    case "preflight":
      if (args.length < 2) throw new Error("用法: sp preflight <read|write|delete|rename> <目标> [--intent 说明] [--dir 目录]");
      method = "preflight";
      params = { action: args[0], target: args.slice(1).join(" "), intent: flags.intent, dir: flags.dir };
      break;
    case "propose": params = { path: dir }; break;
    case "hosts": method = "hosts"; break;
    case "probe": params = { dir: args[0], refresh: Boolean(flags.refresh) }; break;
    case "adapt": method = flags.write ? "adaptApply" : "adapt"; params = { dir: args[0], refresh: Boolean(flags.refresh) }; break;
    case "host-preview": method = "hostPreview"; params = { id: args[0], lookupRoot: flags.dir }; break;
    case "host-install":
      if (!args[0] || !flags["plan-id"]) throw new Error("用法: sp host-install <宿主 ID> --plan-id <预览 ID>");
      method = "hostInstall"; params = { id: args[0], previewId: flags["plan-id"], lookupRoot: flags.dir }; break;
    case "host-remove": method = "hostRemove"; params = { id: args[0] }; break;
    case "scan": params = { dir, write: Boolean(flags.write) }; break;
    case "sync": params = { roots: args.length ? args.map(item => path.resolve(item)) : undefined,
      write: Boolean(flags.write), prune: Boolean(flags.prune), migrate: Boolean(flags.write) }; break;
    case "watch":
      watchRoots(args.length ? [path.resolve(dir)] : loadConfig().roots, { write: Boolean(flags.write) }); return;
    case "mount": {
      const result = mount(dir, { check: Boolean(flags.check), format: flags.format || "agents" });
      console.log(flags.check ? JSON.stringify({ file: result.file, current: result.current }, null, 2) : result);
      return;
    }
    case "context": {
      const depth = flags.depth === undefined ? 0 : Number(flags.depth);
      if (flags.markdown && depth > 0) throw new Error("--markdown 仅支持 --depth 0");
      const value = context(dir, { depth });
      if (flags.markdown) console.log(renderBlock(dir));
      else console.log(JSON.stringify(value, null, flags.json ? 2 : 0));
      return;
    }
    case "bulk": {
      const text = fs.readFileSync(args[0] && args[0] !== "-" ? args[0] : 0, "utf8");
      const rows = [];
      for (const line of text.split(/\r?\n/).filter(line => line.trim() && !line.startsWith("#"))) {
        const [target, signature, aliases = ""] = line.split("\t");
        if (!target || !signature) throw new Error("每行需要路径<TAB>签名[<TAB>别名]");
        rows.push({ path: path.resolve(target), signature,
          aliases: aliases.split(",").map(value => value.trim()).filter(Boolean) });
      }
      // Capture identities before the first write: a file that changes mid-batch
      // must be refused, not signed against a preview nobody reviewed.
      const planned = [];
      for (const row of rows) {
        let material;
        try { material = await callCore("propose", { path: row.path }); }
        catch (error) { throw new Error("无法读取签名目标 " + row.path + "：" + error.message); }
        planned.push({ ...row, expectedIdentity: material.identity });
      }
      const snapshots = new Map();
      for (const row of planned) {
        const dir = path.dirname(row.path);
        if (snapshots.has(dir)) continue;
        const file = path.join(dir, ".alias.json");
        snapshots.set(dir, fs.existsSync(file) ? fs.readFileSync(file) : null);
      }
      const signed = [];
      try {
        for (const row of planned) {
          await callCore("sign", { path: row.path, signature: row.signature, aliases: row.aliases,
            expectedIdentity: row.expectedIdentity, source: "user" });
          signed.push(row.path);
        }
      } catch (error) {
        const rollbackErrors = [];
        for (const [dir, before] of snapshots) {
          const file = path.join(dir, ".alias.json");
          try {
            if (before === null) { if (fs.existsSync(file)) fs.unlinkSync(file); }
            else writeAliasFile(dir, JSON.parse(before.toString("utf8")), { force: true });
          } catch (rollbackError) { rollbackErrors.push(dir + "：" + rollbackError.message); }
        }
        throw new Error(`批量签名在第 ${signed.length + 1} 项失败` +
          (rollbackErrors.length ? "；回滚未完成：" + rollbackErrors.join("；") : "；已回滚全部写入") +
          "：" + error.message);
      }
      console.log(JSON.stringify({ signed: signed.length })); return;
    }
    case "bulk-fill": {
      params = { dir: args[0] || process.cwd(), write: Boolean(flags.write) };
      method = "bulkSign"; result = await callCore(method, params);
      console.log(flags.json ? JSON.stringify(result, null, 2) :
        (result.items.length ? result.items.map(item =>
          `${item.status}\t${item.path}\t${item.signature || ""}${item.reason ? "\t" + item.reason : ""}`).join("\n") + "\n" : "") +
        `共 ${result.total} 项，${result.write ? "已签名" : "待签名"} ${result.signed} 项，跳过 ${result.total - result.signed - result.failed} 项，失败 ${result.failed} 项。`);
      return;
    }
    case "install": case "uninstall": {
      const root = fileURLToPath(new URL("../..", import.meta.url));
      const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
      console.log(command === "install" ? "运行安装程序注册本应用右键入口: " + path.join(root, "dist", "SemantiPath-" + version + "-win-x64-setup.exe") :
        "请在 Windows 设置 → 应用 中卸载 SemantiPath"); return;
    }
    case "tray": case "open": method = "show"; break;
    case "exit": case "quit": method = "shutdown"; break;
    case "toggle": throw new Error("全局启用已移除。请在打开器中选择文件夹并点击“应用当前文件夹”。");
    case "on": throw new Error("全局启用已移除。请在打开器中选择文件夹并点击“应用当前文件夹”。");
    case "off": case "status": break;
    default: throw new Error("未知命令: " + command + "\n" + HELP);
  }
  result = await callCore(method, params);
  if (flags.json) { console.log(JSON.stringify(result, null, 2)); return; }
  if (command === "init") console.log("已注册: " + result.abs);
  else if (command === "find") { console.log("匹配 " + result.matches.length + " 项"); printEntries(result.matches); }
  else if (command === "resolve") {
    if (result.status === "resolved") console.log(result.matches[0].path);
    else { console.log(JSON.stringify(result, null, 2)); process.exitCode = 1; }
  } else if (command === "route") {
    if (result.status === "resolved" && result.proof?.pathState === "valid") console.log(result.proof.path);
    else { console.log(JSON.stringify(result, null, 2)); process.exitCode = 1; }
  } else if (command === "verify") {
    if (result.verified) console.log(result.path);
    else { console.log(JSON.stringify(result, null, 2)); process.exitCode = 1; }
  } else if (command === "plan") {
    for (const item of result.items)
      console.log(`${item.status}\t${item.text}\t${item.proof?.path ?? ""}`);
    if (result.items.some(item => item.status !== "resolved")) process.exitCode = 1;
  } else if (command === "describe") {
    console.log((result.signed ? result.signature : "未签名") + "\t" + result.path);
  } else if (command === "adapt") {
    const files = [{ format: result.format, file: result.file, current: result.current }, ...(result.shims || [])];
    for (const item of files) console.log((item.current ? "已同步" : "待写入") + "  " + item.format + "  " + item.file);
  } else if (command === "sync") {
    console.log("检查 " + result.total + " 条签名" + (flags.write ? "（允许写入）" : "（只读）"));
    for (const action of result.actions) console.log(({ renamed: "重命名", moved: "移动", missing: "丢失", stale: "待确认" }[action.kind] || action.kind) + " " + action.entry.name + (action.applied ? " ✔ 已修复" : ""));
  } else if (command === "preflight") {
    if (result.verdict === "allow") console.log("allow\t" + (result.resolved?.path || ""));
    else {
      console.log("block\t" + result.reasons.join("；"));
      for (const candidate of result.candidates || [])
        console.log(`  候选\t${candidate.path}\t${candidate.signature || ""}\t[${candidate.pathState}]`);
      process.exitCode = 1;
    }
    console.log(result.boundary);
  } else if (command === "doctor") {
    const label = { error: "✗", warning: "⚠", info: "·" };
    for (const item of result.findings)
      console.log(`${label[item.level]} ${item.kind}  ${item.path || ""}  ${item.detail}${item.fix ? "  → " + item.fix : ""}`);
    const gaps = result.gaps;
    if (gaps?.failures?.length) {
      console.log(`失败查询（共 ${gaps.totalFailures} 次，${gaps.distinctFailures} 个不同查询，显示前 ${gaps.failures.length} 个）：`);
      for (const item of gaps.failures) {
        const statuses = Object.entries(item.statuses).filter(([, count]) => count > 0)
          .map(([status, count]) => `${status}×${count}`).join(" ");
        console.log(`  ${item.count}×  ${item.text}  (${statuses}${item.lastAt ? " · " + item.lastAt : ""})`);
        if (item.candidates?.length)
          console.log("    候选：" + item.candidates.map(candidate =>
            `${candidate.path}（${candidate.signature || "未命名"}，${candidate.reason}）`).join("；"));
        console.log("    建议：" + item.suggestion.detail);
      }
    }
    if (gaps?.coverage) {
      const coverage = gaps.coverage;
      console.log(`覆盖率：已签名 ${coverage.signed}/${coverage.scanned}（${coverage.coveragePercent}%），` +
        `未签名 ${coverage.unsigned} 项（${coverage.unsignedPercent}%），失效 ${coverage.stale}，` +
        `缺失 ${coverage.missing}，未核验 ${coverage.unverified}${coverage.truncated ? "（扫描已截断）" : ""}`);
    }
    if (gaps?.candidateDocument?.candidates?.length)
      console.log(`候选草稿 ${gaps.candidateCount} 项：用 --json 取 gaps.candidateDocument 粘贴到「审核候选签名」核对；不会自动写入。`);
    console.log(`共扫描 ${result.roots} 个根目录、${result.entries} 个条目；错误 ${result.counts.error}，警告 ${result.counts.warning}。`);
    if (!result.passed) process.exitCode = 1;
  } else console.log(JSON.stringify(result, null, 2));
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
