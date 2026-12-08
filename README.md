# SemantiPath

**Give every file a name in your own language — without renaming it. Then let your AI agent find files by that name, deterministically.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/LVCXG/SemantiPath?label=release)](https://github.com/LVCXG/SemantiPath/releases)
[![Platform](https://img.shields.io/badge/platform-Windows%2011%2024H2%2B%20x64-0078D4)](docs/USER-GUIDE.md)
[![MCP](https://img.shields.io/badge/MCP-stdio-8A2BE2)](docs/AGENT-INTEGRATION.md)

![Signature workbench](docs/app-preview.png)

---

## The problem

Programming languages and file ecosystems are English. Developers are not.

So your desktop is full of `annual-report.txt`, `brief-v2.pdf`, `client-feedback.md` — and when you ask an AI agent in your own language for "the annual summary", it has to **guess**. It globs directories, tries similar names, reads candidates, and sometimes opens the wrong file. Every guess costs tokens, and a wrong guess costs trust.

Renaming the files is not an option: it breaks scripts, git history, and everyone else on the team.

## What SemantiPath does

It adds a **deterministic lookup layer from language to real path**, stored next to your files and shared by you and your agent.

```text
Explorer shows:   年度总结.txt          ← your language, via Windows Shell
Real path:        C:\Users\Alice\Desktop\annual-report.txt   ← never changed
Agent asks:       sp_route("open the annual summary")
Agent gets:       one verified real path — or an explicit refusal
```

- **Real filenames never change.** Signatures live in a `.alias.json` beside the files. Nothing is renamed or moved.
- **One signature, many languages.** A single entry carries `titles` for every language you need. It is one shared record, not one per person.
- **Ambiguity never resolves.** Duplicate names, stale identities and missing targets return `ambiguous` / `stale` / `not_found` — never a plausible-looking guess.
- **Verification before action.** `sp_verify` re-checks object ID, file identity and registered scope, so a proof cannot be replayed onto a different file or outside your registered roots.
- **Explorer can show the same names.** Optional: apply signatures as native Windows localized names, fully restorable on exit.

## Quick start

### Desktop app

1. Run the installer from [Releases](https://github.com/LVCXG/SemantiPath/releases) (Windows 11 24H2+, x64).
2. Open a folder in the workbench, click a card, type a name in your language, **Save signature**.
3. Click **Apply to Windows** to make Explorer show it. **Restore current folder** undoes it.
4. Click **Connect AI** to pair a detected host.

![Signature editor](docs/app-editor-preview.png)

### CLI

```powershell
npm ci
node src/cli/index.js init "D:\Projects"
node src/cli/index.js sign "D:\Projects\image-compressor" "Image compressor" `
  --title zh=图片压缩 --title en="Image Compressor" --purpose "Read-only reference; do not modify"
node src/cli/index.js route "打开图片压缩工具" --json
node src/cli/index.js verify - --json          # re-check a proof before acting
node src/cli/index.js doctor                   # read-only manifest health check
```

## How it works

| Layer | Mechanism |
|---|---|
| **Storage** | `.alias.json` in each directory: `signature`, multilingual `titles`, `aliases`, `purpose`, `id`, `identity`. Versioned, with migration backup and corruption detection. |
| **Resolution** | `sp_route` strips conversational filler in any language and matches logical names. Exactly one verified hit produces a `proof`; anything else produces a refusal. |
| **Verification** | `sp_verify` re-reads the manifest and the file's NTFS file ID, and requires the target to resolve inside a registered root. Identity is a local fingerprint and does not transfer across machines. |
| **Windows display** | Native Shell localized names via `desktop.ini`, applied per folder with a write-ahead recovery journal. Restore is verified by reading the name back. |
| **Agent rules** | `sp adapt` writes `AGENTS.md` as the single instruction source; CLAUDE / Cursor / Copilot get a minimal pointer shim. |

## MCP tools

Read-only by design — SemantiPath exposes **no write tools over MCP**. Signing happens through the CLI or the desktop UI.

| Tool | Purpose |
|---|---|
| `sp_route` | Locate one signature from conversational text in any language |
| `sp_resolve` | Exact-name fallback resolver |
| `sp_verify` | Re-check a proof before opening or editing |
| `sp_find` | Ranked search over virtual names |
| `sp_context` | Current directory's signatures as agent context |
| `sp_propose` | Metadata-only material for generating a signature |
| `sp_roots` / `sp_list` | Registered scope and per-directory listing |
| `sp_probe` / `sp_adapt` / `sp_capabilities` | Host detection and adaptation |

## Boundaries — please read

- **This is lookup determinism, not execution safety.** It stops an agent from opening the wrong file. It does not stop `rm -rf`. Do not present it as a sandbox.
- **`purpose` is descriptive data, not an instruction.** It is single-line, ≤200 characters, and deliberately excluded from identity verification. Your agent may read it; the software does not enforce it.
- **The activity log records paths, never file contents.** `sp activity` stores time, caller, signature text and returned path. Disable with `SEMANTIPATH_ACTIVITY_LOG=0`.
- **A workspace marker cannot grant transparent mapping.** Only an explicit `SEMANTIPATH_WORKBUDDY_SDK=1` in the host environment can. A `.workbuddy/semantipath.json` shipped inside a repository is reported but never trusted, so an untrusted checkout cannot talk an agent into skipping verification.
- **Not yet verified:** installation on a clean VM, and direct upgrade from 0.5.x. See [installer acceptance](docs/installer-acceptance-0.9.0.json) for what *was* tested.

## Documentation

| Document | Contents |
|---|---|
| [User guide](docs/USER-GUIDE.md) | Install, sign, apply, restore, connect AI |
| [Host pairing](docs/HOST-PAIRING.md) | Per-host integration scope and verified versions |
| [Agent integration](docs/AGENT-INTEGRATION.md) | AGENTS.md, shims, adapter profiles |
| [Alias manifest](docs/alias-manifest.md) | `.alias.json` format and field semantics |
| [Development](docs/DEVELOPMENT.md) | Source layout, test boundaries, interfaces |
| [Changelog](CHANGELOG.md) | Version history |
| [Release process](docs/RELEASE.md) | Code signing and publishing a release |
| [Third-party](docs/THIRD-PARTY.md) | Bundled runtimes and licenses |

## Build from source

```powershell
.\scripts\bootstrap-build.ps1    # downloads the pinned toolchain into .artifacts
.\scripts\build.ps1              # app + installer
npm test                         # 11 contract and smoke suites
node test/windows-smoke.mjs      # native Shell apply/restore
```

Toolchain downloads land in `.artifacts` only. Installed users need neither an SDK nor Node.

---

## 中文摘要

SemantiPath 为真实英文路径附加一层「语言 → 真实路径」的**确定性检索层**，供人和 AI 共用。真实文件名永不改动，签名存于父目录 `.alias.json`。

- **一份签名，多语言 `titles`** —— 不是每人各自维护一套。
- **歧义、失效、缺失一律不给路径** —— 返回 `ambiguous` / `stale` / `not_found`，不做相似名称拼接。
- **`sp_verify` 二次核验** —— 校验对象 ID、文件身份，并要求目标解析后位于已注册根目录内。
- **MCP 只读** —— 不暴露任何写入工具，签名通过 CLI 或桌面界面保存。
- **Windows 原生显示** —— 可选将签名应用为 Shell 本地化名称，退出前完整还原。

**边界**：签名层是定位确定性，不是执行安全；它能防止 AI 认错文件，拦不住 `rm -rf`。`purpose`（界面称「AI 提示」）是描述性数据，不参与身份核验。定位留痕只记路径，不记文件内容。

平台：Windows 11 24H2+、x64。完整说明见 [使用说明](docs/USER-GUIDE.md)，版本历史见 [CHANGELOG](CHANGELOG.md)。

---

## License

MIT. Bundled runtime notices: [THIRD-PARTY](docs/THIRD-PARTY.md).
