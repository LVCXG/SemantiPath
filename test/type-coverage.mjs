// Desktop Shell display coverage probe.
// For each file type: sign -> apply -> check Shell readback -> restore -> check success.
// applyFolder's "applied" status already includes a Shell display-name readback
// (DisplayManager.Apply -> LabelMatches), so no slow external observer is needed.
// Uses an isolated SEMANTIPATH_HOME for app state; sign() still writes token-prefixed
// entries into the desktop .alias.json, which the finally block removes on exit.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";

const probe = path.resolve(".artifacts/native-probe/DesktopProbe.exe");
const root = fs.mkdtempSync(path.resolve(".artifacts/type-coverage-"));
process.env.SEMANTIPATH_HOME = path.join(root, "home");
process.env.SEMANTIPATH_APP = path.resolve(".artifacts/app/SemantiPath.exe");
process.env.SEMANTIPATH_INSTANCE = "types-" + randomUUID().slice(0, 8);
const token = randomUUID().slice(0, 8);
const desktop = path.resolve(JSON.parse(spawnSync(probe, ["info"], { encoding: "utf8" }).stdout.trim()).desktop);
const { callCore } = await import("../src/core/bridge.js");

const KINDS = [
  "folder", "lnk", "txt", "pdf", "docx", "png", "zip", "js", // current whitelist
  "url", "md", "markdown", "json", "log", "csv", "html", "htm", "xml", "yaml", "yml",
  "xlsx", "pptx", "xls", "doc", "odt", "rtf", "epub",
  "jpg", "jpeg", "gif", "bmp", "svg", "ico", "webp", "tiff",
  "mp3", "wav", "flac", "mp4", "avi", "mkv", "mov",
  "exe", "dll", "bat", "ps1", "cmd", "sh", "py", "java", "c", "cpp", "h", "go", "rs", "noext",
];

function sample(target, kind) {
  if (kind === "folder") { fs.mkdirSync(target); return; }
  if (kind === "lnk") {
    const ps = spawnSync("powershell.exe", ["-NoProfile", "-Command",
      `$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${target}');$s.TargetPath='C:\\Windows\\System32\\notepad.exe';$s.Save()`],
      { encoding: "utf8" });
    assert.equal(ps.status, 0, "lnk creation failed: " + (ps.stderr || "").slice(0, 100));
    return;
  }
  if (kind === "url") {
    fs.writeFileSync(target, "[InternetShortcut]\r\nURL=https://example.com/\r\n", "ascii");
    return;
  }
  if (["png", "jpg", "jpeg", "gif", "bmp", "ico", "webp"].includes(kind)) {
    const bytes = {
      png: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2S8AAAAASUVORK5CYII=",
      jpg: "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwcJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPDIzM//AABEIAAEAAQMBIgACEQEDEQH/xAAfAAABBQEBAQEBAQAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/aAAwDAQACEQMRAD8A/f6KKKAP/2Q==",
      jpeg: "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwcJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPDIzM//AABEIAAEAAQMBIgACEQEDEQH/xAAfAAABBQEBAQEBAQAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/aAAwDAQACEQMRAD8A/f6KKKAP/2Q==",
      gif: "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
      bmp: "Qk02AAAAAAAAAAAASAAAAAQABAAAIAAMAAP8A/wD/AP+AAAAAAAAAA=",
      ico: "AAABAAEAAQEAAAEAIABWAAAAFgAAACgAAAABAAAAAgAAAAEAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD//////////wA=",
      webp: "UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==",
    }[kind];
    fs.writeFileSync(target, Buffer.from(bytes, "base64"));
    return;
  }
  if (["zip", "docx", "xlsx", "pptx", "odt", "epub"].includes(kind)) {
    const tmpZip = path.join(root, "seed.zip");
    const zip = spawnSync("powershell.exe", ["-NoProfile", "-Command",
      `Compress-Archive -LiteralPath '${path.join(root, "seed.txt")}' -DestinationPath '${tmpZip}' -Force`],
      { encoding: "utf8" });
    assert.equal(zip.status, 0, "zip creation failed: " + (zip.stderr || "").slice(0, 100));
    fs.copyFileSync(tmpZip, target);
    return;
  }
  if (kind === "pdf") {
    fs.writeFileSync(target, "%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n", "ascii");
    return;
  }
  if (kind === "exe" || kind === "dll") {
    // Minimal PE-less stub is enough: Supported() only checks extension on desktop.
    fs.writeFileSync(target, "MZ-stub", "ascii");
    return;
  }
  const content = {
    url: "[InternetShortcut]\r\nURL=https://example.com/\r\n",
    json: '{"probe":true}\n', html: "<html><body>probe</body></html>\n",
    htm: "<html><body>probe</body></html>\n", xml: "<?xml version=\"1.0\"?><probe/>\n",
  }[kind] || `SemantiPath type probe ${token}\n`;
  fs.writeFileSync(target, content, "utf8");
}

const results = [];
fs.writeFileSync(path.join(root, "seed.txt"), "seed");
let currentTarget = null;
try {
  for (const kind of KINDS) {
    const name = "SpType_" + token + "_" + kind + (kind === "folder" || kind === "noext" ? "" : "." + kind);
    const target = path.join(desktop, name);
    const label = "虚拟_" + token + "_" + kind;
    currentTarget = target;
    const row = { kind, name, status: "", supported: false, applied: false, displayName: "", restored: false, note: "" };
    try {
      sample(target, kind);
      const signed = await callCore("sign", { path: target, signature: "类型覆盖 " + kind, titles: { zh: label } });
      const id = signed.id ?? signed.entry?.id;
      assert.ok(id, "sign did not return an id: " + JSON.stringify(signed).slice(0, 200));
      const applied = await callCore("applyFolder", { dir: desktop, ids: [id], rememberDirectory: false });
      const item = applied.items?.find(x => x.path === target);
      row.status = item?.status || "no-result";
      row.supported = row.status !== "unsupported";
      row.applied = row.status === "applied";
      row.displayName = item?.displayName || "";
      row.message = item?.message || "";
      if (row.supported) {
        let restored;
        for (let attempt = 0; attempt < 5; attempt++) {
          restored = await callCore("restoreFolder", { dir: desktop });
          if (restored.success) break;
          await new Promise(r => setTimeout(r, 200));
        }
        row.restored = restored.success === true;
        if (!restored.success) row.note = JSON.stringify(restored.errors || []).slice(0, 150);
      }
    } catch (error) {
      row.note = (error.message || String(error)).slice(0, 150);
    } finally {
      // Explorer/preview/indexers can hold a file for a while; retry with backoff.
      let removed = false;
      for (let attempt = 0; attempt < 30 && !removed; attempt++) {
        try {
          if (fs.existsSync(target)) {
            if (fs.lstatSync(target).isDirectory()) fs.rmSync(target, { recursive: true, force: true });
            else fs.unlinkSync(target);
          }
          removed = true;
        } catch { await new Promise(r => setTimeout(r, 300)); }
      }
      if (!removed) {
        // Last resort: schedule deletion on next logon so no junk is left behind.
        spawnSync("powershell.exe", ["-NoProfile", "-Command",
          `Move-Item -LiteralPath '${target}' -Destination (Join-Path ([IO.Path]::GetTempPath()) ([IO.Path]::GetRandomFileName())) -Force -ErrorAction SilentlyContinue`],
          { encoding: "utf8" });
      }
      currentTarget = null;
    }
    results.push(row);
    console.log(`[type] ${kind.padEnd(7)} status=${row.status.padEnd(12)} restored=${String(row.restored).padEnd(5)} ${row.note}`);
  }
} finally {
  if (currentTarget) {
    try {
      if (fs.lstatSync(currentTarget).isDirectory()) fs.rmSync(currentTarget, { recursive: true, force: true });
      else fs.unlinkSync(currentTarget);
    } catch {}
  }
  try { await callCore("restoreFolder", { dir: desktop }); } catch {}
  try { await callCore("shutdown"); } catch {}
  // sign() writes into the desktop's real .alias.json regardless of SEMANTIPATH_HOME.
  // Remove only this run's entries (token prefix) so the user's signatures stay intact.
  // The file is Hidden, so use PowerShell to clear/restore attributes around the write.
  const aliasPath = path.join(desktop, ".alias.json");
  if (fs.existsSync(aliasPath)) {
    const before = JSON.parse(fs.readFileSync(aliasPath, "utf8"));
    const junk = Object.keys(before.entries || {}).filter(k => k.startsWith("SpType_" + token + "_"));
    if (junk.length) {
      for (const k of junk) delete before.entries[k];
      const cleanPath = path.join(root, "alias-clean.json");
      fs.writeFileSync(cleanPath, JSON.stringify(before, null, 2) + "\n");
      const ps = spawnSync("powershell.exe", ["-NoProfile", "-Command",
        `$p='${aliasPath}';$s='${cleanPath}';Set-ItemProperty -LiteralPath $p -Name Attributes -Value ([IO.FileAttributes]::Archive) -Force;` +
        `Copy-Item -LiteralPath $s -Destination $p -Force;` +
        `Set-ItemProperty -LiteralPath $p -Name Attributes -Value ([IO.FileAttributes]::Hidden -bor [IO.FileAttributes]::Archive) -Force`],
        { encoding: "utf8" });
      if (ps.status !== 0) console.log("[type] WARN: alias cleanup failed: " + (ps.stderr || "").slice(0, 120));
    }
  }
  fs.writeFileSync(path.resolve("docs/type-coverage.json"), JSON.stringify({ testedAt: new Date().toISOString(), desktop, results }, null, 2));
}
const pass = results.filter(r => r.applied && r.restored).map(r => r.kind);
const unsupported = results.filter(r => r.status === "unsupported").map(r => r.kind);
const failed = results.filter(r => r.supported && !(r.applied && r.restored)).map(r => r.kind);
console.log("[type] APPLIED+RESTORED: " + pass.join(", "));
console.log("[type] UNSUPPORTED: " + unsupported.join(", "));
console.log("[type] FAILED: " + (failed.join(", ") || "(none)"));
