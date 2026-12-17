# Changelog

All notable changes to SemantiPath. Dates are local build dates.

## 0.10.0 — 2026-12-15

Virtual namespace, living signatures and opt-in preflight. Signature resolution semantics and existing defaults are unchanged; default MCP surface grows from 14 to 16 read-only tools.

### Added

- `sp_plan`: batch-compile 1–20 virtual names, qualified virtual paths or conversational references into verified paths and proofs in one call (`semantipath.plan.v1`). Reuses strict `sp_route` semantics; ambiguous/stale/not_found items never carry a proof.
- `sp_describe`: reverse-lookup a real path inside the registered scope to its virtual name, titles, purpose, aliases, kind and pathState (`semantipath.describe.v1`); read-only, no file bodies.
- `sp_context` optional `depth` 1–2: bounded hierarchical project map (name, virtual name, purpose, childCount; max 200 nodes, `truncated` flag). Default `depth: 0` output is unchanged. Read-only manifests and directory names only.
- Trigger hardening: every MCP tool description now states that the user does not need to mention MCP, that the host generates any `mcp__<server>__` prefix, and that deferred tools should be searched for SemantiPath.
- `doctor` gaps report (`semantipath.gaps.v1`): aggregates `activity.log` (including rotated archives) `not_found`/`ambiguous`/`stale` queries deterministically and matches them against existing signature, titles, aliases and purpose with concrete suggestions.
- `doctor --scan`: coverage over registered roots (signed vs unsigned items, stale/missing/unverified counts, deterministic unsigned samples) and reviewable `candidateDocument` drafts that flow through the existing candidate review/import confirmation. Doctor stays read-only.
- Optional `sp_preflight`: read-only target check (目标核对) for read/write/delete/rename; verifies uniqueness, identity and scope, returns `allow`/`block` with reasons and candidates. Not registered by default; enable with `features.preflight: true` in config.json or `SEMANTIPATH_PREFLIGHT=1` at server start. Also available via explicit CLI `sp preflight`. It is not a sandbox and does not intercept execution-layer errors.
- `sp_context`/CLI `--depth`, `sp doctor --scan`, and `sp preflight` support in the desktop controller whitelist.

### Changed

- CLI `sp doctor` prints failure-query suggestions, coverage and candidate-draft hints; `--json` returns the complete gaps report.
- CLI help documents `plan`, `describe`, `context --depth`, `doctor --scan` and `preflight`.
- Docs: README, USER-GUIDE, HOST-PAIRING, DEVELOPMENT and ROADMAP-0.10 updated for the 0.10 tools and boundaries.
- [Installer acceptance](docs/installer-acceptance-0.10.0.json) records the 0.10.0 local installer QA (clean VM and direct upgrade from 0.5.x remain pending).

### UI

- Five selectable interface styles in **Settings → Interface style**: Game (blue → purple → orange dusk gradient with pixel corners, brick-pattern header art, orange primary and bright-blue secondary), Graphite (Linear/Cursor-style cool charcoal, indigo accent, visible hairlines), Paper (Vercel/Geist + Catppuccin Latte-style cool blue-gray canvas, off-white cards, clear borders, blue accent), Ember (Claude Code/Codex-style warm charcoal, terracotta accent, sage secondary) and Mist (soft sage parchment with muted teal accent and clay secondary, inspired by Rosé Pine Dawn / Catppuccin Latte / Everforest Light). Applying reloads the main window and tray menu and persists `uiTheme` in `tray.json`; no controller or MCP restart.
- Game theme now uses a three-stop blue `#4C8DFF` → purple `#A56BFF` → orange `#FF9A57` gradient for the hero art, top bars, heading/summary borders and corner accents (dark art stops `#163770`/`#4E2474`/`#96422E`), with palette `#0B1022` canvas, `#141B34` panels, `#FF8B4D` primary, `#6FB7FF` secondary and `#7C5CFF` selection.
- Paper was reworked to avoid large pure-white areas: tinted canvas `#E7EDF3`, off-white panels `#F3F6FA`, stronger borders `#ADBCCD` and white inputs make cards, options and input boxes clearly distinguishable without glare.
- Minimal styles draw rounded flat controls/cards, omit brick/shard ornament and diamond headings, tighten the hero (178 vs 206 DIP, 24 vs 30 pt title), use 94 DIP cards and a soft `Panel → Glow` header wash, keep a static two-layer signature preview (no flip/rotation), and expose a 130 ms subtle card reveal. **Reduce motion** disables all card flip/slide; system animation settings and High Contrast are still honored. Accent text picks ink/white by luminance (`InkOn`) and disabled buttons no longer draw focus cues; see [UI themes](docs/UI-THEMES.md).
- Settings dialog is widened to 760 DIP for five style options; its action rows share the full-width table column, fixing the clipped **Done** button and removing the stray scroll thumb.
- Game language retained for every window and hidden dialog: blue/purple/orange dusk palette, berry selection and sky-blue synced markers, chamfered pixel cards, brick-pattern header/summary panels; original shapes drawn in GDI, no game assets copied.
- Card and stack transitions: language preview flips the signature card stack (~210 ms), page/filter/language changes reveal workbench cards with a staggered slide-up, and language-only changes trigger the stack exchange. Animations respect Windows animation settings and High Contrast.
- Larger, consistent touch targets: 40 px buttons, 42 px dropdown triggers/dialogs, roomy menu items (10.5 pt, extra padding), 42–60 px inputs, 12 px dialog insets; custom themed checkbox and dark scrollbars in text/detail/list controls.
- Removed the duplicate “恢复中心…” item and editor “审核候选签名…” duplicate; review stays under the workbench “⋯” menu. Settings now states accurately whether any display names are active, disables restore when nothing needs restoring, and labels the data directory accurately.
- Candidate review replaced the light ListView with a fully themed DataGridView: dark headers, single-click custom checkboxes, row-height and tooltips, detail panel only appears when a row is selected, and the JSON box has a persistent helper line.
- Host pairing shows active row marker/status tooltips; tray menu shares the dark themed menu style and disables restore when there is nothing to restore.
- Dropdown menus now use a custom themed renderer instead of the system check box: checked entries show a clean accent check mark instead of a white square, hover rows use a rounded tinted pill, separators and borders follow the active theme, and disabled entries use muted text. Editor feedback also exposes its full text as a tooltip.
- Saving a signature no longer calls `mkdir` on an already existing drive root (which surfaced as a raw `EPERM: mkdir 'D:\'`). Root-level items such as `D:\Electronics Design Contest` still need write access to the drive root for `<root>\.alias.json`; when that permission is missing the save now reports a clear Chinese message naming the root, the manifest location and the two fixes (move the item into a normal folder or grant root write access).
- Atomic JSON writes retry briefly when the destination is transiently held (for example during upgrade while a just-exited controller or scanner releases `endpoint.json`).
- Lower idle footprint: the desktop worker's 20-second idle timer is now one-shot (armed after each call, disarmed while idle) instead of waking the process every few seconds forever; the Node worker still exits after 20 seconds without calls (50 MB working set, 26 MB private). A pending screenshot refresh is also dropped if the window is hidden to the tray.
- `test/ui-qa.ps1` accepts `SEMANTIPATH_QA_LIBRARY` so documentation screenshots can use a neutral demo path instead of a local workspace/test path; all `docs/*.png` screenshots were recaptured with `C://Users//Public//Documents//SemantiPath Demo\library` and no longer display local usernames or workspace directories.
- Build payload hygiene: `scripts/build.ps1` removes dependency test suites (`test/`, `tests/`, `__tests__/`, `spec/`, `*.test*.js`, `*.test-d.ts`, `tests.js`, `test-core-js.js`) from the shipped `node_modules` copy after syncing. The installer payload (3,713 files, about 230 MB) contains runtime source, dependencies, the compiled app and three user documents only — no project tests, QA records, logs, acceptance output or local paths.

### Tests

- New `test/theme-qa.ps1` verifies persisted Graphite → Paper → Mist → Graphite switching, apply-button state, reduce-motion persistence, window rebuild and light/dark tone in an isolated home; `-PickerScreenshot` exports the style picker screenshot for docs.
- New `test/context-map.mjs` (M2), `test/gaps-contract.mjs` (M3), `test/preflight-contract.mjs` (M4).
- `test/mcp-smoke.mjs` checks the 16-tool default surface, absence of `sp_preflight` by default, trigger wording on every tool, `sp_context` depth map, and opt-in preflight through both env and config.

## 0.9.1 — 2026-12-15

Multi-host MCP pairing closure; signature resolution semantics are unchanged.

### Added

- [Real-host acceptance checklist](docs/REAL-HOST-ACCEPTANCE.md) for WorkBuddy, VS Code, Codex CLI and Codex desktop.
- `sp_hosts` / `hostStatuses` rows now include the host's global instruction state (`instruction`).

### Fixed

- `sp_pairApply` accepts the `planId` returned by `sp_pairPreview` (previously only the desktop `previewId` was read).
- A managed host whose global instruction is missing or stale can be repaired with **写入 MCP**; the MCP configuration is left untouched.
- Removing a pairing also removes a leftover instruction block when the MCP entry is already gone.
- Instruction injection receives the same options as host installation, keeping custom homes isolated.
- The desktop MCP window derives lookup-root scoping and copy format from `harness-rules.json`; no host ids remain in the UI.
- The MCP window refreshes status on open and reports `未注入` / `待更新` / `不适用` instruction states.

### Changed

- `docs/installer-acceptance-0.9.1.json` records the installer acceptance for this version.

## 0.9.0 — 2026-12-05

Three new capabilities on the resolution path, plus the security and robustness fixes from a
full code audit. Ambiguity judgement and verification semantics are unchanged.

See [audit report](docs/audit-0.9.0.md) for reproduction steps and a per-item table.

### Added

- `purpose`: a descriptive hint for the agent (single line, ≤200 characters). Deliberately
  excluded from identity verification, so changing it does not invalidate an existing proof.
- `sp activity` / `sp activity-clear`: append-only trace of route, resolve and verify calls.
  Records time, caller, signature text and returned path — never file contents. Disable with
  `SEMANTIPATH_ACTIVITY_LOG=0`.
- `sp doctor`: read-only manifest health check. Reports stale, orphan, missing-identity,
  duplicate-name, duplicate-ID and unreadable-manifest findings with suggested commands; never
  modifies a manifest.
- Desktop editor gains an "AI 提示" field; the workbench status bar shows the stale count.
- [Installer acceptance](docs/installer-acceptance-0.9.0.json)

### Security

- **`sp_verify` no longer accepts a path that physically leaves the registered roots.**
  The scope check compared unresolved paths, so a directory junction inside a registered
  root could make a proof verify against a target outside every registered root. Both sides
  are now resolved before comparison.
- **A workspace marker can no longer grant transparent mapping.**
  `.workbuddy/semantipath.json` inside a repository is still reported, but a heuristic claim
  never raises the aggregate mode, so an untrusted checkout cannot instruct an agent to skip
  `sp_route` / `sp_verify`. Only `SEMANTIPATH_WORKBUDDY_SDK=1` in the host environment opts in.
- **`sp sign` no longer widens the registered scope.** Signing a path that was itself a
  registered root used to register its parent directory; drive-letter roots never matched.

### Fixed

- `sp doctor` reports the name collisions that actually make `sp_route` answer `ambiguous`
  (previously only duplicate `signature` values, not `titles` or `aliases`), and scans the same
  directories the resolver can reach.
- One corrupt `.alias.json` no longer makes every operation fail; the directory is skipped
  and reported.
- `sp sign` refuses `.alias.json`, its backup and `desktop.ini`.
- Manifest writes are guarded by a content hash: a stale read-modify-write is refused
  instead of dropping another writer's entries.
- A transient background refresh failure no longer blocks applying display names, and the
  observed changes are retried.
- One malformed IPC connection no longer takes the endpoint down for the session.
- `sp bulk` captures identities before writing and rolls back the whole batch on failure.
- `--tail` and `limit` are validated; an invalid `limit` fails loudly instead of reporting a
  unique match as `not_found`.
- `purpose` and signature text reject C1 control characters, matching the language-tag rule.
- `sp watch --write` registers the directory it writes to, matching `sp sign`.
- Follow-move notifications target the new path.

### Changed

- `signature` is labelled 签名 / Purpose and `purpose` is labelled AI 提示 / Agent hint
  throughout CLI messages, so the two fields no longer share a name.

## 0.8.5 — 2026-12-05

Security fix. `sp verify` now requires the target to be inside a registered root. Previously a
structurally valid proof with matching ID and identity verified even when it pointed at a
directory that was no longer registered.

## 0.8.4 — 2026-12-04

Documentation only; no behaviour change.

- Positions the signature layer as a deterministic language → real-path lookup, not a personal
  alias system and not a team document.
- States that multilingual `titles` are different renderings of one signature, not one set per person.
- States that `identity` is a local fingerprint and does not transfer across machines.
- [Installer acceptance](docs/installer-acceptance-0.8.4.json)

## 0.8.3 — 2026-12-04

Consolidation of 0.8.1. No new features, no change to signature semantics.

- Bulk-sign preview warns that an unregistered directory will join the search scope.
- UI QA theme pixel assertions warn by default; `-StrictPixels` restores them as failures.
- Tighter host detection and build-tool version checks.
- [Installer acceptance](docs/installer-acceptance-0.8.3.json)

## 0.8.1 — 2026-12-03

- Bundled runtime; same-version overwrite keeps signature IDs and restores display names
  before overwrite and before uninstall.
- [Installer acceptance](docs/installer-acceptance-0.8.1.json)

## 0.8.0 — 2026-11-30

Scoped virtual signatures and host verification.

- Verified locally: signature resolution, MCP, Shell apply/restore in an isolated directory,
  the workbench at 192 DPI, and install / same-version overwrite / uninstall restore.
- Verified with a separate install identity: 0.7.2 → 0.8.0 keeps signature IDs, restores
  display names correctly and preserves file content.
- [Installer acceptance](docs/installer-acceptance-0.8.0.json)

## 0.7.3 — 2026-11-30

MCP becomes read-only. `sp_sign` is no longer exposed; signing goes through the CLI or the
desktop UI.

## 0.7.2 — 2026-11-29

Virtual signatures with native desktop display. Reopening the main window automatically
resumes the last confirmed signatures.

## 0.7.1 — 2026-11-26

Verified installed-build navigation and save, 50 Shell apply/restore cycles in an isolated
directory, and startup recovery after an abnormal exit. First window appearance measured at
0.90–1.00 s across three runs.

## 0.7.0 — 2026-11-25

Verified Shell apply and restore in an isolated directory, main-window button visibility, and
idle exit of the background worker. 37 Shell read-backs within 8 s of restore all returned the
original names. A manifest generated by the 0.5.0 core resolves with identical ID, real path and
manifest bytes. Idle sampling: Node had exited by the 77 s check; control process 51.3 MiB
working set, 13.6 MiB private.

## 0.6.0 — 2026-10-29

Desktop apply/restore loop evidence: [desktop acceptance](docs/desktop-acceptance.json).

## 0.5.1 — 2026-10-25

Patch release.

## 0.5.0

First core manifest format. Manifests from this version remain readable by current builds.

## 0.4 and earlier

The PowerShell tray, the old launcher and `labels.js` were removed. Start the app from the
installer or the built `SemantiPath.exe`. Legacy display data is handled by `LegacyRecovery`.
