import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setEntry, listEntries, readAliasFile, writeAliasFile, entryPathState, manifestWriteError } from "../src/core/store.js";
import { resolveQuery } from "../src/core/find.js";
import { syncRoots } from "../src/core/sync.js";
import { execute } from "../src/core/operations.js";
import { context, mount } from "../src/core/mount.js";
import { resolveWorkspacePath, rewriteFileToolInput } from "../src/adapters/path-map.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "sp-contract-"));
process.env.SEMANTIPATH_HOME = path.join(root, "control");
try {
  for (const name of ["report.txt", "other.txt"]) fs.writeFileSync(path.join(root, name), name);
  setEntry(root, "report.txt", { signature: "年度总结", aliases: ["总结"], titles: { zh: "年度报告", en: "Annual Report", fr: "Café" }, custom: { retained: true } });
  const mapped = resolveWorkspacePath(root, "年度报告.txt");
  assert.equal(mapped.status, "mapped");
  assert.equal(mapped.path, path.join(root, "report.txt"));

  const selectedSource = path.join(root, "source.js");
  fs.writeFileSync(selectedSource, "export const value = 1;\n");
  const metadataOnly = execute("propose", { path: selectedSource });
  assert.equal(metadataOnly.kind, "file");
  assert.equal(metadataOnly.content, undefined, "source content is excluded unless explicitly selected");
  const reviewedMaterial = execute("propose", { path: selectedSource, includeContentPaths: [selectedSource] });
  assert.equal(reviewedMaterial.content[0].content, "export const value = 1;\n");
  assert.throws(() => execute("sign", { path: selectedSource, signature: "missing identity",
    expectedMaterialHash: reviewedMaterial.materialHash, contentPaths: [selectedSource] }), /expectedIdentity/);
  execute("sign", { path: selectedSource, signature: "source module", expectedIdentity: reviewedMaterial.identity,
    expectedMaterialHash: reviewedMaterial.materialHash, contentPaths: [selectedSource] });
  assert.equal(listEntries(root).find(entry => entry.name === "source.js").source, "generated");
  const nfdTag = "Cafe\u0301";
  execute("sign", { path: selectedSource, signature: "nfc tag", titles: { [nfdTag]: "归一化的名称" } });
  const tagged = readAliasFile(root).entries["source.js"];
  assert.equal(Object.hasOwn(tagged.titles, "Café"), true, "sign stores language tags in NFC");
  assert.equal(Object.hasOwn(tagged.titles, nfdTag), false);
  fs.writeFileSync(selectedSource, "export const value = 2;\n");
  assert.throws(() => execute("sign", { path: selectedSource, signature: "stale proposal",
    expectedIdentity: reviewedMaterial.identity, expectedMaterialHash: reviewedMaterial.materialHash,
    contentPaths: [selectedSource] }), /素材已变化/);
  const absoluteVirtual = resolveWorkspacePath(root, path.join(root, "年度报告.txt"));
  assert.equal(absoluteVirtual.status, "mapped");
  assert.equal(absoluteVirtual.path, path.join(root, "report.txt"));
  const nestedMapped = rewriteFileToolInput({ cwd: root, toolName: "Read", toolInput: { file_path: "年度报告.txt" } });
  assert.equal(nestedMapped.status, "mapped");
  assert.equal(nestedMapped.input.file_path, path.join(root, "report.txt"));
  const notShell = rewriteFileToolInput({ cwd: root, toolName: "Bash", toolInput: { command: "cat 年度总结.txt" } });
  assert.equal(notShell.status, "unchanged", "adapter must not parse or rewrite shell commands");
  let entries = listEntries(root);
  assert.equal(resolveQuery(entries, "年度报告").status, "resolved");
  assert.equal(resolveQuery(entries, "annual report").status, "resolved");
  assert.equal(resolveQuery(entries, "Cafe\u0301").status, "resolved");
  assert.equal(resolveQuery(entries, entries[0].id).status, "resolved");
  assert.equal(resolveQuery(entries, "不存在").status, "not_found");
  const id = entries[0].id;
  setEntry(root, "report.txt", { signature: "年度总结（修订）" });
  assert.equal(readAliasFile(root).entries["report.txt"].id, id);
  assert.deepEqual(readAliasFile(root).entries["report.txt"].custom, { retained: true });
  setEntry(root, "other.txt", { signature: "其他报告", aliases: ["总结"] });
  assert.equal(resolveQuery(listEntries(root), "总结").status, "ambiguous");
  assert.equal(resolveWorkspacePath(root, "总结.txt").status, "ambiguous");
  fs.writeFileSync(path.join(root, "年度报告.txt"), "literal collision");
  assert.equal(resolveWorkspacePath(root, "年度报告.txt").status, "ambiguous",
    "a physical filename colliding with another object's virtual name must not silently shadow it");
  fs.mkdirSync(path.join(root, "nested"));
  fs.writeFileSync(path.join(root, "nested", "child.txt"), "child");
  const browser = execute("browse", { dir: root });
  assert.ok(browser.entries.some(entry => entry.name === "nested" && entry.kind === "directory"));
  assert.ok(!browser.entries.some(entry => entry.name === "child.txt"), "browse only lists direct children");
  const agentContext = context(root);
  assert.equal(agentContext.schemaVersion, "semantipath.agent.v1");
  assert.ok(agentContext.entries.every(entry => entry.realPath.startsWith(root)));
  const agentsFile = path.join(root, "AGENTS.md");
  fs.writeFileSync(agentsFile, "Project instructions stay intact.\n");
  const probe = { mode: "resolve-first", adapters: { transparent: [], resolveFirst: [] }, notes: [] };
  mount(root, { probe });
  const generated = fs.readFileSync(agentsFile, "utf8");
  assert.ok(generated.startsWith("Project instructions stay intact."));
  assert.ok(generated.includes("> adapterMode: resolve-first"));
  assert.ok(generated.includes("当前宿主没有透明适配器"));
  assert.ok(generated.includes("sp_route"));
  assert.ok(generated.length < 1400, "agent instructions should not inline the full manifest");
  assert.equal(mount(root, { check: true, probe }).current, true);
  mount(root, { format: "cursor", probe });
  const cursorFile = path.join(root, ".cursor", "rules", "semantipath.mdc");
  const cursorContent = fs.readFileSync(cursorFile, "utf8");
  assert.ok(cursorContent.startsWith("---\ndescription:"));
  mount(root, { format: "cursor", probe });
  assert.equal(fs.readFileSync(cursorFile, "utf8"), cursorContent, "repeated Cursor mount must be idempotent");
  fs.renameSync(path.join(root, "report.txt"), path.join(root, "renamed.txt"));
  assert.equal(resolveQuery(listEntries(root), "年度报告").status, "stale");
  syncRoots([root], { write: true });
  assert.equal(resolveQuery(listEntries(root), "年度报告").matches[0].name, "renamed.txt");
  fs.renameSync(path.join(root, "renamed.txt"), path.join(root, "original-retained.txt"));
  fs.writeFileSync(path.join(root, "renamed.txt"), "different object");
  assert.equal(resolveQuery(listEntries(root), "年度报告").status, "stale");
  syncRoots([root], { write: true });
  assert.equal(resolveQuery(listEntries(root), "年度报告").status, "stale");
  const legacy = path.join(root, "legacy");
  fs.mkdirSync(legacy); fs.writeFileSync(path.join(legacy, "old.txt"), "legacy");
  const original = JSON.stringify({ version: 0, unknown: "keep", entries: { "old.txt": { signature: "旧签名", note: "keep" } } });
  fs.writeFileSync(path.join(legacy, ".alias.json"), original);
  assert.equal(entryPathState(path.join(legacy, "old.txt"), readAliasFile(legacy).entries["old.txt"]), "unverified");
  syncRoots([legacy], { write: true });
  assert.equal(fs.readFileSync(path.join(legacy, ".alias.json.v0-backup"), "utf8"), original);
  assert.equal(readAliasFile(legacy).unknown, "keep");
  assert.equal(readAliasFile(legacy).entries["old.txt"].note, "keep");
  const readonly = path.join(root, "readonly");
  fs.mkdirSync(readonly); fs.mkdirSync(path.join(readonly, "before"));
  setEntry(readonly, "before", { signature: "只读同步" });
  fs.renameSync(path.join(readonly, "before"), path.join(readonly, "after"));
  const manifest = path.join(readonly, ".alias.json");
  const bytes = fs.readFileSync(manifest);
  assert.equal(execute("sync", { roots: [readonly] }).actions[0].kind, "renamed");
  assert.ok(fs.readFileSync(manifest).equals(bytes), "sync without write=true must not mutate");
  execute("sync", { roots: [readonly], write: true });
  assert.ok(readAliasFile(readonly).entries.after);
  const rebindRoot = path.join(root, "rebind");
  const rebindFromDir = path.join(rebindRoot, "from"), rebindToDir = path.join(rebindRoot, "to");
  fs.mkdirSync(rebindFromDir, { recursive: true }); fs.mkdirSync(rebindToDir, { recursive: true });
  const rebindFrom = path.join(rebindFromDir, "source.txt"), rebindTo = path.join(rebindToDir, "target.txt");
  fs.writeFileSync(rebindFrom, "source"); fs.writeFileSync(rebindTo, "target");
  setEntry(rebindFromDir, "source.txt", { signature: "重绑测试" });
  const rebindId = readAliasFile(rebindFromDir).entries["source.txt"].id;
  execute("init", { dir: rebindFromDir }); execute("init", { dir: rebindToDir });
  execute("rebind", { id: rebindId, path: rebindTo });
  assert.equal(readAliasFile(rebindFromDir).entries["source.txt"], undefined);
  assert.equal(readAliasFile(rebindToDir).entries["target.txt"].id, rebindId);
  assert.equal(readAliasFile(rebindToDir).entries["target.txt"].rebindFrom, undefined);

  const resumeRoot = path.join(root, "rebind-resume");
  const resumeFromDir = path.join(resumeRoot, "from"), resumeToDir = path.join(resumeRoot, "to");
  fs.mkdirSync(resumeFromDir, { recursive: true }); fs.mkdirSync(resumeToDir, { recursive: true });
  const resumeFrom = path.join(resumeFromDir, "source.txt"), resumeTo = path.join(resumeToDir, "target.txt");
  fs.writeFileSync(resumeFrom, "source"); fs.writeFileSync(resumeTo, "target");
  setEntry(resumeFromDir, "source.txt", { signature: "中断恢复" });
  const resumeId = readAliasFile(resumeFromDir).entries["source.txt"].id;
  const interrupted = readAliasFile(resumeToDir);
  interrupted.entries["target.txt"] = { ...readAliasFile(resumeFromDir).entries["source.txt"], id: resumeId, rebindFrom: resumeFrom };
  writeAliasFile(resumeToDir, interrupted);
  execute("init", { dir: resumeFromDir }); execute("init", { dir: resumeToDir });
  assert.equal(execute("rebind", { id: resumeId, path: resumeTo }).recovered, true);
  assert.equal(readAliasFile(resumeFromDir).entries["source.txt"], undefined);
  assert.equal(readAliasFile(resumeToDir).entries["target.txt"].rebindFrom, undefined);

  const sameDir = path.join(root, "rebind-same");
  fs.mkdirSync(sameDir);
  const sameFrom = path.join(sameDir, "from.txt"), sameTo = path.join(sameDir, "to.txt");
  fs.writeFileSync(sameFrom, "from"); fs.writeFileSync(sameTo, "to");
  setEntry(sameDir, "from.txt", { signature: "同目录恢复" });
  const sameId = readAliasFile(sameDir).entries["from.txt"].id;
  const sameManifest = readAliasFile(sameDir);
  sameManifest.entries["to.txt"] = { ...sameManifest.entries["from.txt"], id: sameId, rebindFrom: sameFrom };
  writeAliasFile(sameDir, sameManifest);
  execute("init", { dir: sameDir });
  assert.equal(execute("rebind", { id: sameId, path: sameTo }).recovered, true);
  assert.equal(readAliasFile(sameDir).entries["from.txt"], undefined);
  assert.equal(readAliasFile(sameDir).entries["to.txt"].id, sameId);
  assert.equal(readAliasFile(sameDir).entries["to.txt"].rebindFrom, undefined);

  const rankRoot = path.join(root, "rank");
  fs.mkdirSync(rankRoot);
  fs.writeFileSync(path.join(rankRoot, "valid.txt"), "valid");
  fs.writeFileSync(path.join(rankRoot, "stale.txt"), "stale");
  setEntry(rankRoot, "valid.txt", { signature: "zzz排序测试 有效" });
  setEntry(rankRoot, "stale.txt", { signature: "zzz排序测试" });
  execute("init", { dir: rankRoot });
  fs.unlinkSync(path.join(rankRoot, "stale.txt"));
  const ranked = execute("find", { query: "zzz排序测试" }).matches;
  assert.equal(ranked[0].pathState, "valid", "valid hits must outrank stale exact matches");
  assert.equal(ranked.find(item => item.path.endsWith("stale.txt"))?.pathState, "missing");
  const bulkRoot = path.join(root, "bulk");
  fs.mkdirSync(bulkRoot);
  fs.writeFileSync(path.join(bulkRoot, "approval-workflow.ts"), "code");
  fs.mkdirSync(path.join(bulkRoot, "payment_module"));
  fs.writeFileSync(path.join(bulkRoot, "already.txt"), "keep");
  fs.writeFileSync(path.join(bulkRoot, "desktop.ini"), "[.ShellClassInfo]");
  fs.writeFileSync(path.join(bulkRoot, ".hidden"), "hidden");
  setEntry(bulkRoot, "already.txt", { signature: "已有签名" });
  execute("init", { dir: bulkRoot });
  const bulkPreview = execute("bulkSign", { dir: bulkRoot });
  assert.equal(bulkPreview.write, false);
  assert.equal(bulkPreview.total, 2, "preview skips signed, hidden and system files");
  assert.equal(bulkPreview.signed, 2);
  assert.equal(bulkPreview.status, "ok");
  assert.equal(bulkPreview.items.find(item => item.name === "approval-workflow.ts").signature, "approval workflow");
  assert.equal(bulkPreview.items.find(item => item.name === "approval-workflow.ts").basis, "filename");
  assert.equal(readAliasFile(bulkRoot).entries["approval-workflow.ts"], undefined, "preview must not write");
  const bulkApplied = execute("bulkSign", { dir: bulkRoot, write: true });
  assert.equal(bulkApplied.signed, 2);
  assert.equal(bulkApplied.status, "ok");
  assert.equal(readAliasFile(bulkRoot).entries["already.txt"].signature, "已有签名", "existing signature is preserved");
  assert.equal(readAliasFile(bulkRoot).entries["payment_module"].source, "bulk");
  const fresh = readAliasFile(bulkRoot).entries["approval-workflow.ts"];
  assert.ok(fresh.id && fresh.identity, "bulk sign records id and identity");
  assert.equal(entryPathState(path.join(bulkRoot, "approval-workflow.ts"), fresh), "valid");
  const emptyPass = execute("bulkSign", { dir: bulkRoot });
  assert.equal(emptyPass.status, "skipped", "nothing to sign is reported as skipped");
  assert.equal(emptyPass.message, "没有可补签的项目");
  assert.equal(emptyPass.total, 0);

  // paths filter must be proven on unsigned items, not inferred from already-signed ones.
  const scopedRoot = path.join(root, "scoped");
  fs.mkdirSync(scopedRoot);
  fs.writeFileSync(path.join(scopedRoot, "pick.ts"), "pick");
  fs.writeFileSync(path.join(scopedRoot, "skip.ts"), "skip");
  execute("init", { dir: scopedRoot });
  const scoped = execute("bulkSign", { dirs: [scopedRoot], paths: [path.join(scopedRoot, "pick.ts")] });
  assert.equal(scoped.total, 1, "paths filter limits candidates to selected items");
  assert.equal(scoped.items[0].name, "pick.ts");
  assert.equal(execute("bulkSign", { dirs: [scopedRoot], paths: [path.join(scopedRoot, "PICK.ts")] }).total, 1,
    "path basename comparison is case-insensitive");
  const outside = path.join(root, "outside.txt");
  fs.writeFileSync(outside, "outside");
  assert.equal(execute("bulkSign", { dirs: [scopedRoot], paths: [outside] }).total, 0,
    "paths outside the directory are ignored");
  assert.equal(execute("bulkSign", { dir: path.join(root, "missing") }).status, "skipped");
  assert.equal(execute("bulkSign", { dir: path.join(scopedRoot, "pick.ts") }).items[0].reason, "目录不存在或不是文件夹");
  const reviewed = execute("bulkSign", { dir: scopedRoot }).items.map(item =>
    ({ path: item.path, expectedIdentity: item.identity, signature: "已审核 " + item.name }));
  const saveReviewed = () => execute("bulkSign", { dir: scopedRoot, write: true, edits: reviewed });
  assert.equal(saveReviewed().signed, 2);
  assert.equal(readAliasFile(scopedRoot).entries["pick.ts"].signature, "已审核 pick.ts");
  assert.equal(execute("resolve", { query: "已审核 pick.ts" }).matches[0].path, reviewed.find(item => item.path.endsWith("pick.ts")).path);
  assert.throws(saveReviewed, /重新预览/, "reviewed save must not overwrite an existing signature");
  fs.writeFileSync(path.join(scopedRoot, "new.txt"), "new");
  fs.writeFileSync(path.join(scopedRoot, "moved.txt"), "original");
  const staleReview = execute("bulkSign", { dir: scopedRoot }).items.map(item =>
    ({ path: item.path, expectedIdentity: item.identity, signature: item.signature }));
  fs.renameSync(path.join(scopedRoot, "moved.txt"), path.join(scopedRoot, "old.txt"));
  fs.writeFileSync(path.join(scopedRoot, "moved.txt"), "replacement");
  assert.throws(() => execute("bulkSign", { dir: scopedRoot, write: true, edits: staleReview }), /moved\.txt/);
  assert.equal(readAliasFile(scopedRoot).entries["new.txt"], undefined, "a stale item blocks the whole reviewed save");
  const unregistered = fs.mkdtempSync(path.join(os.tmpdir(), "sp-unreg-"));
  fs.writeFileSync(path.join(unregistered, "x.ts"), "x");
  try {
    const rejected = execute("bulkSign", { dir: unregistered, write: true });
    assert.equal(rejected.status, "skipped");
    assert.equal(rejected.items[0].reason, "目录不在已注册范围内");
    assert.equal(fs.existsSync(path.join(unregistered, ".alias.json")), false, "unregistered directory must not be written");
    const preview = execute("bulkSign", { dir: unregistered, workspace: true });
    assert.equal(preview.willRegisterRoot, true);
    const [pick] = preview.items;
    assert.equal(pick.status, "preview");
    assert.equal(fs.existsSync(path.join(unregistered, ".alias.json")), false);
    assert.ok(!execute("list").roots.includes(unregistered), "preview must not register the folder");
    assert.equal(execute("bulkSign", { dir: unregistered, workspace: true, write: true,
      edits: [{ path: pick.path, expectedIdentity: pick.identity, signature: "本地工作区项目" }] }).signed, 1);
    assert.equal(execute("resolve", { query: "本地工作区项目" }).status, "resolved");
    fs.writeFileSync(path.join(unregistered, "y.ts"), "y");
    assert.equal(execute("bulkSign", { dir: unregistered, workspace: true }).willRegisterRoot, false);
  } finally { fs.rmSync(unregistered, { recursive: true, force: true }); }

  // purpose: descriptive data for the agent, not part of identity verification.
  const withPurpose = execute("sign", { path: path.join(root, "other.txt"), signature: "其他文件", purpose: "只读参考，不要修改" });
  assert.equal(withPurpose.purpose, "只读参考，不要修改");
  assert.equal(readAliasFile(root).entries["other.txt"].purpose, "只读参考，不要修改");
  assert.throws(() => execute("sign", { path: path.join(root, "other.txt"), signature: "x", purpose: "第一行\n第二行" }), /单行/);
  assert.throws(() => execute("sign", { path: path.join(root, "other.txt"), signature: "x", purpose: "a".repeat(201) }), /200/);
  const purposeRoute = execute("route", { text: "其他文件" });
  assert.equal(purposeRoute.proof.purpose, "只读参考，不要修改");
  const changedPurpose = execute("sign", { path: path.join(root, "other.txt"), signature: "其他文件", purpose: "换一种描述" });
  assert.equal(changedPurpose.purpose, "换一种描述");
  assert.equal(execute("verify", { proof: purposeRoute.proof }).verified, true, "purpose changes must not invalidate an identity proof");

  // doctor: read-only health check, never repairs anything.
  const healthy = execute("doctor", { dir: root });
  assert.equal(healthy.schemaVersion, "semantipath.doctor.v1");
  assert.ok(healthy.entries >= 1);
  const manifestBefore = fs.readFileSync(path.join(root, ".alias.json"), "utf8");
  execute("doctor", { dir: root });
  assert.equal(fs.readFileSync(path.join(root, ".alias.json"), "utf8"), manifestBefore, "doctor must not write");
  const orphanRoot = path.join(root, "doctor-case");
  fs.mkdirSync(orphanRoot);
  fs.writeFileSync(path.join(orphanRoot, "gone.txt"), "x");
  setEntry(orphanRoot, "gone.txt", { signature: "已删除" });
  fs.unlinkSync(path.join(orphanRoot, "gone.txt"));
  const report = execute("doctor", { dir: orphanRoot });
  assert.ok(report.findings.some(item => item.kind === "orphan" && item.name === "gone.txt"));
  assert.equal(report.passed, false);
  assert.equal(fs.readFileSync(path.join(orphanRoot, ".alias.json"), "utf8").includes("已删除"), true, "doctor reports but does not prune");

  const broken = path.join(root, "broken");
  fs.mkdirSync(broken); fs.writeFileSync(path.join(broken, "target.txt"), "target");
  fs.writeFileSync(path.join(broken, ".alias.json"), '{"entries":');
  assert.throws(() => setEntry(broken, "target.txt", { signature: "must fail" }), /JSON/);
  assert.equal(fs.readFileSync(path.join(broken, ".alias.json"), "utf8"), '{"entries":');
  assert.equal(fs.readdirSync(root).some(name => name.endsWith(".tmp")), false);

  // purpose rejects C1 controls too, matching the language-tag rule.
  assert.throws(() => execute("sign", { path: path.join(root, "other.txt"), signature: "x", purpose: "a\u0085b" }), /单行/);
  assert.throws(() => execute("sign", { path: path.join(root, "other.txt"), signature: "a\u009fb" }), /单行/);

  // sign must refuse internal files: bulkSign, browse and candidates already do.
  fs.writeFileSync(path.join(root, "desktop.ini"), "[.ShellClassInfo]\n");
  assert.throws(() => execute("sign", { path: path.join(root, "desktop.ini"), signature: "shell 配置" }), /签名清单|Shell/);
  assert.throws(() => execute("sign", { path: path.join(root, ".alias.json"), signature: "清单自己" }), /签名清单|Shell/);
  assert.equal(readAliasFile(root).entries[".alias.json"], undefined, "the manifest must not describe itself");

  // Signing a target that is itself a registered root must not register its parent.
  const scopeProbe = path.join(root, "scope-probe");
  fs.mkdirSync(scopeProbe);
  execute("init", { dir: scopeProbe });
  const rootsBefore = JSON.parse(fs.readFileSync(path.join(process.env.SEMANTIPATH_HOME, "config.json"), "utf8")).roots.length;
  execute("sign", { path: scopeProbe, signature: "根本身" });
  const rootsAfter = JSON.parse(fs.readFileSync(path.join(process.env.SEMANTIPATH_HOME, "config.json"), "utf8")).roots.length;
  assert.equal(rootsAfter, rootsBefore, "signing a registered root must not widen the registered scope");
  assert.equal(readAliasFile(root).entries["scope-probe"].signature, "根本身");

  // doctor must see the same manifests the resolver can reach, and must report the
  // name collisions that actually make route answer ambiguous.
  const skipped = path.join(root, "dist");
  fs.mkdirSync(skipped);
  fs.writeFileSync(path.join(skipped, "built.txt"), "built");
  setEntry(skipped, "built.txt", { signature: "构建产物" });
  const skipReport = execute("doctor", { dir: root });
  assert.equal(skipReport.findings.some(item => item.name === "built.txt"), false,
    "doctor must skip the same directories the resolver skips");
  const collision = path.join(root, "collision");
  fs.mkdirSync(collision);
  fs.writeFileSync(path.join(collision, "a.txt"), "a");
  fs.writeFileSync(path.join(collision, "b.txt"), "b");
  setEntry(collision, "a.txt", { signature: "签名甲", titles: { zh: "季度报表" } });
  setEntry(collision, "b.txt", { signature: "签名乙", titles: { zh: "季度报表" } });
  const collisionReport = execute("doctor", { dir: collision });
  assert.ok(collisionReport.findings.some(item => item.kind === "duplicate_name"),
    "doctor must report the title collision that makes route ambiguous");
  assert.equal(execute("route", { text: "季度报表", dir: collision }).status, "ambiguous");

  // An interrupted rebind leaves one object id on two records; doctor must flag it.
  const twin = path.join(root, "twin");
  fs.mkdirSync(twin);
  fs.writeFileSync(path.join(twin, "one.txt"), "one");
  fs.writeFileSync(path.join(twin, "two.txt"), "two");
  const twinData = readAliasFile(twin);
  twinData.entries["one.txt"] = { signature: "一号", id: "shared-object-id" };
  twinData.entries["two.txt"] = { signature: "二号", id: "shared-object-id" };
  writeAliasFile(twin, twinData, { force: true });
  assert.ok(execute("doctor", { dir: twin }).findings.some(item => item.kind === "duplicate_id"));

  // A stale read-modify-write must be refused instead of dropping the other writer's entries.
  const racing = path.join(root, "racing");
  fs.mkdirSync(racing);
  fs.writeFileSync(path.join(racing, "first.txt"), "first");
  const staleRead = readAliasFile(racing);
  setEntry(racing, "first.txt", { signature: "先写者" });
  assert.throws(() => writeAliasFile(racing, { ...staleRead, entries: { "first.txt": { signature: "后写者" } } }),
    /已被其他程序修改/, "a stale manifest read must not overwrite newer content");
  assert.equal(readAliasFile(racing).entries["first.txt"].signature, "先写者");
  writeAliasFile(racing, { ...staleRead, entries: { "first.txt": { signature: "回滚" } } }, { force: true });
  assert.equal(readAliasFile(racing).entries["first.txt"].signature, "回滚", "rollback must be able to force a restore");

  // Drive-root manifests must explain the permission problem instead of exposing raw EPERM.
  assert.match(manifestWriteError("D:\\", Object.assign(new Error("EPERM: mkdir 'D:\\'"), { code: "EPERM" })).message,
    /磁盘根目录 D:\\/);
  assert.match(manifestWriteError("D:\\", { code: "EPERM" }).message, /根目录写权限/);
  assert.match(manifestWriteError(path.join(root, "locked"), { code: "EACCES" }).message, /没有该文件夹的写权限/);
  assert.equal(manifestWriteError(root, { code: "ENOSPC" }).code, "ENOSPC");

  console.log("[contract] PASS: Unicode, ID/title resolution, ambiguity, moves, stale identity, migration backup, corruption protection, find ranking, bulk sign, scope and doctor coverage");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
