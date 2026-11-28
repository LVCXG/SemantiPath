#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { callCore } from "../core/bridge.js";
import { mount, context, renderBlock } from "../core/mount.js";
import { watchRoots } from "../core/watch.js";
import { loadConfig } from "../core/store.js";

const HELP = [
  "SemantiPath — 母语显示名，真实路径保持不变",
  "sp init [目录]                         注册签名库",
  "sp sign <路径> <用途> [--alias 词] [--title lang=名称]",
  "sp find <关键词> [--json] [--limit N]   搜索签名",
  "sp resolve <名称或 ID> [--json]         只解析唯一有效对象",
  "sp route <对话描述> [--json]             从自然语言中严格定位唯一虚拟签名",
  "sp verify <proof-json|-> [--json]        核验 route/proof 是否仍指向有效对象",
  "sp list [目录] [--json] / sp roots      查看签名与目录",
  "sp scan [目录] [--write]                生成本地签名建议",
  "sp propose <文件或目录>                      收集元数据签名建议素材",
  "sp hosts / sp host-preview <ID>         检测 AI 宿主并预览配对配置",
  "sp probe [目录] [--json] [--refresh]    扫描 AI harness 与适配器能力",
  "sp adapt [目录] [--write]               自主选择宿主指令格式并适配",
  "sp host-install <ID> --plan-id <ID>     应用刚预览的宿主配置",
  "sp host-remove <ID>                     移除 SemantiPath 管理的宿主配置",
  "sp sync [目录] [--write] [--prune]      默认只读；显式 --write 才修复",
  "sp bulk <TSV 文件或 ->                  批量保存签名",
  "sp watch [目录] [--write]               监听新增项目",
  "sp off / sp status / sp open / sp exit",
  "sp open / sp tray                      唤出主窗口",
  "sp exit / sp quit                      先还原显示，再退出",
  "sp mount [目录] [--format agents|claude|cursor|copilot] [--check]",
  "                                        写入所选 Agent 指令文件",
  "sp context [目录] [--json|--markdown]  导出 Agent 可读签名上下文",
  "sp install / sp uninstall              查看安装、卸载方式",
].join("\n");

function parse(argv) {
  const flags = { aliases: [], titles: [] }, args = [];
  const booleans = new Set(["write", "json", "markdown", "check", "prune", "open", "refresh"]);
  const values = new Set(["alias", "title", "limit", "lang", "source", "format", "plan-id"]);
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
        ...(flags.aliases.length ? { aliases: flags.aliases } : {}), ...(flags.titles.length ? { titles } : {}) };
      break;
    }
    case "find": case "resolve":
      if (!args.length) throw new Error("查询不能为空");
      params = { query: args.join(" "), limit: Number(flags.limit || 10) }; break;
    case "route":
      if (!args.length) throw new Error("对话描述不能为空");
      params = { text: args.join(" "), limit: Number(flags.limit || 10) }; break;
    case "verify": {
      if (!args.length) throw new Error("用法: sp verify <proof-json|->");
      const raw = args.join(" ") === "-" ? fs.readFileSync(0, "utf8") : args.join(" ");
      try { params = { proof: JSON.parse(raw) }; }
      catch { throw new Error("proof 必须是 JSON 对象"); }
      break;
    }
    case "list": params = { dir: args[0] }; break;
    case "roots": method = "list"; break;
    case "propose": params = { path: dir }; break;
    case "hosts": method = "hosts"; break;
    case "probe": params = { dir: args[0], refresh: Boolean(flags.refresh) }; break;
    case "adapt": method = flags.write ? "adaptApply" : "adapt"; params = { dir: args[0], refresh: Boolean(flags.refresh) }; break;
    case "host-preview": method = "hostPreview"; params = { id: args[0] }; break;
    case "host-install":
      if (!args[0] || !flags["plan-id"]) throw new Error("用法: sp host-install <宿主 ID> --plan-id <预览 ID>");
      method = "hostInstall"; params = { id: args[0], previewId: flags["plan-id"] }; break;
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
      const value = context(dir);
      if (flags.markdown) console.log(renderBlock(dir));
      else console.log(JSON.stringify(value, null, flags.json ? 2 : 0));
      return;
    }
    case "bulk": {
      const text = fs.readFileSync(args[0] && args[0] !== "-" ? args[0] : 0, "utf8");
      const entries = [];
      for (const line of text.split(/\r?\n/).filter(line => line.trim() && !line.startsWith("#"))) {
        const [target, signature, aliases = ""] = line.split("\t");
        if (!target || !signature) throw new Error("每行需要路径<TAB>用途[<TAB>别名]");
        entries.push(await callCore("sign", { path: target, signature, aliases: aliases.split(",").map(value => value.trim()).filter(Boolean), source: "user" }));
      }
      if (flags.show) await callCore("on");
      console.log(JSON.stringify({ signed: entries.length })); return;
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
  if (command === "on" && flags.lang) await callCore("language", { lang: flags.lang });
  result = await callCore(method, params);
  if (command === "on" && flags.open) await callCore("show");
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
  } else if (command === "adapt") {
    const files = [{ format: result.format, file: result.file, current: result.current }, ...(result.shims || [])];
    for (const item of files) console.log((item.current ? "已同步" : "待写入") + "  " + item.format + "  " + item.file);
  } else if (command === "sync") {
    console.log("检查 " + result.total + " 条签名" + (flags.write ? "（允许写入）" : "（只读）"));
    for (const action of result.actions) console.log(({ renamed: "重命名", moved: "移动", missing: "丢失", stale: "待确认" }[action.kind] || action.kind) + " " + action.entry.name + (action.applied ? " ✔ 已修复" : ""));
  } else console.log(JSON.stringify(result, null, 2));
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
