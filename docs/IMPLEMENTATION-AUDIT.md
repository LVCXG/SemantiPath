# SemantiPath 0.6.0 implementation audit

This report records the 0.6.0 baseline and is retained for historical evidence. The 0.7 host pairing implementation status is in HOST-PAIRING.md.

Audit date: 2026-10-25. Target: Windows 11 24H2 x64, build 26100.7171.

## Completed

| Area | Evidence |
| --- | --- |
| Desktop display and restore | docs/desktop-acceptance.json: 20/20 edits under 1 second, 50/50 cycles, Explorer unchanged, INI and attributes restored |
| Off stability | Same report: 10/10 reads over 5 seconds stayed on the real names while agent-style queries ran |
| Icon stability | Same report: originalIconsMoved: 0, layoutVerified: true, auto-arrange preserved |
| Native compatibility | docs/native-compatibility.json: folder, LNK, TXT, PDF, DOCX, PNG, ZIP and JS round trips passed |
| UI feedback | docs/app-preview.png; UI automation found every editor action button visible |
| Install lifecycle | Versioned installer acceptance records under `docs/installer-acceptance-*.json` (the original unversioned record is preserved as [0.8.0](installer-acceptance-0.8.0.json)): bundled CLR/Node, upgrade ID preservation, uninstall restoration, production registry unchanged |
| AI and data contracts | npm test and node test/windows-smoke.mjs passed, including ambiguity, stale IDs, read-only sync and explicit write repair |
| Memory | .artifacts/memory-0.6-final.json: one idle controller, 47,583,232-byte working set and 14,090,240 private bytes |
| Package contents | Package contract passed with no Windows build outputs or DLL/EXE files |
| Agent context | Core contract covers direct-child browse, schemaVersion semantipath.agent.v1, AGENTS.md preservation, hash-aware updates and Cursor export |
| Agent adapters | Synthetic WorkBuddy Enterprise SDK, CodeBuddy CLI, Codex and generic-profile tests cover transparent mapping and ambiguity handling; live harness acceptance remains outstanding |

## Behavior boundary

Only the eight classes with recorded native round-trip evidence are enabled for desktop display. Other files remain searchable and resolvable, but the UI reports “暂不支持显示”. Saving a signature and background watcher refresh never apply Shell names; the user must explicitly apply the current folder. MCP and CLI do not enable desktop display implicitly.

## Remaining limits

Clean-VM installation was not tested. Compatibility evidence is for the listed Windows build and classes; other Windows builds and extensions need separate verification. Manual flashing assessment is represented by timing and UI automation, not a video capture. NuGet vulnerability metadata was unavailable during restore (NU1900), so no vulnerability audit claim is made.

All acceptance samples use isolated directories. Recovery journals were empty before task-owned test directories were removed; the real desktop baseline and Explorer process were preserved.

The 0.6 installer is dist/SemantiPath-0.6.0-win-x64-setup.exe. Its SHA-256 is recorded in dist/SHA256SUMS.txt.
