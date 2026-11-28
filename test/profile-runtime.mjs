import fs from "node:fs";
import path from "node:path";
import { spawnSync, spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";

const app = path.resolve(process.argv[2]);
const report = path.resolve(process.argv[3]);
const home = path.resolve(".artifacts", "profile-" + randomUUID());
process.env.SEMANTIPATH_APP = app;
process.env.SEMANTIPATH_HOME = home;
process.env.SEMANTIPATH_INSTANCE = "profile-" + randomUUID();
const { callCore } = await import("../src/core/bridge.js");
let state;
try {
  const child = spawn(app, ["--headless"], { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
  for (let i = 0; i < 100 && !fs.existsSync(path.join(home, "endpoint.json")); i++) await delay(100);
  state = await callCore("status");
  if (state.enabled || state.count) throw new Error("A profiling run must not enable desktop display.");
  await delay(1800);
  const endpoint = JSON.parse(fs.readFileSync(path.join(home, "endpoint.json")));
  const command = "$p = Get-Process -Id " + endpoint.pid + "; $children = @(Get-CimInstance Win32_Process -Filter 'ParentProcessId=" + endpoint.pid + "'); " +
    "$rows = @($p) + @($children | ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }); " +
    "@($rows | ForEach-Object { [pscustomobject]@{pid=$_.Id;name=$_.ProcessName;workingSet=$_.WorkingSet64;privateBytes=$_.PrivateMemorySize64;mainWindow=$_.MainWindowHandle.ToInt64()} }) | ConvertTo-Json -Compress";
  const measured = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { encoding: "utf8", windowsHide: true });
  if (measured.status !== 0) throw new Error(measured.stderr);
  const processes = JSON.parse(measured.stdout);
  const rows = Array.isArray(processes) ? processes : [processes];
  const result = { testedAt: new Date().toISOString(), processCount: rows.length,
    workingSet: rows.reduce((n, p) => n + p.workingSet, 0), privateBytes: rows.reduce((n, p) => n + p.privateBytes, 0),
    enabled: state.enabled, processes: rows };
  fs.writeFileSync(report, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
} finally {
  try { await callCore("shutdown"); } catch (error) { console.error("Profile instance recovery: " + error.message); }
  fs.writeFileSync(path.join(home, "profile-owned.json"), JSON.stringify({ app, report }));
}
