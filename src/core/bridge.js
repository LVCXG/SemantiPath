import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { configDir } from "./store.js";
import { execute } from "./operations.js";

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let starting;

function pipeCall(pipe, method, params) {
  return new Promise((resolve, reject) => {
    const socket = net.connect("\\\\.\\pipe\\" + pipe);
    socket.setEncoding("utf8");
    let data = "";
    socket.setTimeout(65000, () => socket.destroy(new Error("SemantiPath 操作超时")));
    socket.on("connect", () => socket.write(JSON.stringify({ method, params }) + "\n"));
    socket.on("data", chunk => {
      data += chunk;
      if (!data.includes("\n")) return;
      try {
        const response = JSON.parse(data.slice(0, data.indexOf("\n")));
        socket.end();
        if (response.error) reject(Object.assign(new Error(response.error.message), { operationError: true }));
        else resolve(response.result);
      } catch (error) { reject(error); socket.destroy(); }
    });
    socket.on("error", reject);
    socket.on("end", () => { if (!data.includes("\n")) reject(new Error("SemantiPath 控制进程断开连接")); });
  });
}

function resolveExe() {
  if (process.env.SEMANTIPATH_APP) return path.resolve(process.env.SEMANTIPATH_APP);
  const candidates = [
    fileURLToPath(new URL("../../../SemantiPath.exe", import.meta.url)),
    fileURLToPath(new URL("../../.artifacts/app/SemantiPath.exe", import.meta.url)),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs", "SemantiPath", "SemantiPath.exe")
  ].filter(Boolean);
  for (const candidate of candidates) if (fs.existsSync(candidate)) return candidate;
  return candidates[candidates.length - 1];
}

// The controller runs from the install directory, so relative paths must be resolved by the caller.
export function absolutize(params) {
  const next = { ...params };
  for (const key of ["dir", "path"]) if (typeof next[key] === "string" && next[key]) next[key] = path.resolve(next[key]);
  if (Array.isArray(next.roots)) next.roots = next.roots.map(root => typeof root === "string" ? path.resolve(root) : root);
  for (const key of ["dirs", "paths"]) if (Array.isArray(next[key]))
    next[key] = next[key].map(item => typeof item === "string" ? path.resolve(item) : item);
  if (next.proof && typeof next.proof === "object" && typeof next.proof.path === "string" && next.proof.path)
    next.proof = { ...next.proof, path: path.resolve(next.proof.path) };
  return next;
}

const CWD_AWARE_METHODS = new Set(["probe", "capabilities", "adapt", "adaptApply"]);

export function withCallerDir(method, params = {}, cwd = process.cwd()) {
  return !params.dir && CWD_AWARE_METHODS.has(method) ? { ...params, dir: cwd } : params;
}

export async function callCore(method, params = {}) {
  params = withCallerDir(method, absolutize(params));
  // The Node worker keeps the install directory as its cwd. Probe/capabilities
  // and adaptation must describe the caller's workspace, not the app directory.
  const exe = resolveExe();
  const endpoint = path.join(configDir(), "endpoint.json");
  const readPipe = () => {
    try { return JSON.parse(fs.readFileSync(endpoint, "utf8")).pipe; }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
  };
  let pipe = readPipe();
  if (pipe) {
    try { return await pipeCall(pipe, method, params); }
    catch (error) { if (error.operationError) throw error; }
  }
  if (!fs.existsSync(exe)) {
    if (["on", "off", "restore", "status", "show", "language", "shutdown"].includes(method))
      throw new Error("请先构建并运行 Windows 应用；开发源码不会自动修改桌面");
    return execute(method, params);
  }
  if (method === "status") {
    const load = file => {
      try { return JSON.parse(fs.readFileSync(path.join(configDir(), file), "utf8")); }
      catch (error) { if (error.code === "ENOENT") return {}; throw error; }
    };
    const recovery = load("display-recovery.json").entries || [];
    return { running: false, enabled: false, count: recovery.length, language: load("tray.json").lang ?? null,
      recovery, startupError: recovery.length ? "存在待恢复记录，请运行 sp exit 或打开应用处理" : null, display: null, workerPid: null };
  }
  if (method === "shutdown") {
    await new Promise((resolve, reject) => {
      const child = spawn(exe, ["--shutdown"], { stdio: "ignore", windowsHide: true,
        env: { ...process.env, SEMANTIPATH_HOME: configDir() } });
      child.on("error", reject);
      child.on("exit", code => code === 0 ? resolve() : reject(new Error("显示恢复未完成，程序和恢复资源已保留")));
    });
    return { success: true, remaining: 0, stopped: true };
  }
  if (!starting) {
    starting = (async () => {
      // The WinExe creates no window in headless mode. A hidden startup flag
      // can also hide its first user-requested window.
      const child = spawn(exe, ["--headless"], { detached: true, stdio: "ignore",
        env: { ...process.env, SEMANTIPATH_HOME: configDir() } });
      let startupError;
      child.on("error", error => { startupError = error; });
      child.unref();
      for (let attempt = 0; attempt < 100; attempt++) {
        if (startupError) throw startupError;
        await delay(100);
        const endpointPipe = readPipe();
        if (!endpointPipe) continue;
        try { await pipeCall(endpointPipe, "status", {}); return endpointPipe; }
        catch (error) { if (error.operationError) throw error; }
      }
      throw new Error("SemantiPath 启动超时，请打开主窗口查看错误");
    })().finally(() => { starting = undefined; });
  }
  pipe = await starting;
  return pipeCall(pipe, method, params);
}
