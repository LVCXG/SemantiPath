# Changelog

All notable changes to SemantiPath. Dates are local build dates.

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
- [Installer acceptance](docs/installer-acceptance.json)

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
