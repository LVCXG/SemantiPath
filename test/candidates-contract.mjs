import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { collectMaterial } from "../src/core/scan.js";
import { previewCandidates, importCandidates } from "../src/core/candidates.js";
import { readAliasFile, setEntry, writeAliasFile } from "../src/core/store.js";

const temporaryRoot = fs.realpathSync(os.tmpdir());
const root = fs.mkdtempSync(path.join(temporaryRoot, "sp-candidates-"));
const child = (directory, name, content = name) => {
  fs.mkdirSync(directory, { recursive: true });
  const target = path.join(directory, name); fs.writeFileSync(target, content); return target;
};
const candidate = (target, fields = {}, contentPaths = []) => {
  const material = collectMaterial(target, { includeContentPaths: contentPaths });
  return { path: target, expectedIdentity: material.identity, expectedMaterialHash: material.materialHash,
    ...(material.id ? { expectedId: material.id } : {}), contentPaths,
    signature: "AI 提出的用途说明", titles: { zh: "候选名称", en: "Candidate name" }, aliases: [], ...fields };
};
try {
  const first = child(path.join(root, "preserve"), "report.txt", "do not change");
  setEntry(path.dirname(first), "report.txt", { signature: "original", titles: { zh: "原名称" }, custom: { retained: true } });
  const manifest = path.join(path.dirname(first), ".alias.json");
  const original = readAliasFile(path.dirname(first)); original.projectSetting = "keep";
  writeAliasFile(path.dirname(first), original);
  const originalBytes = fs.readFileSync(manifest);
  const originalId = original.entries["report.txt"].id;
  const document = { candidates: [candidate(first)] };
  const preview = previewCandidates(document);
  assert.equal(preview.items[0].status, "ready");
  assert.equal(preview.items[0].key, "candidate-0");
  assert.ok(fs.readFileSync(manifest).equals(originalBytes), "preview must not write a manifest");
  assert.throws(() => importCandidates(document, []), /勾选/);
  assert.throws(() => importCandidates(document, ["candidate-99"]), /候选不存在/);
  const result = importCandidates(document, [preview.items[0].key]);
  assert.equal(result.imported, 1);
  const saved = readAliasFile(path.dirname(first));
  assert.equal(saved.version, 0); assert.equal(saved.projectSetting, "keep");
  assert.equal(saved.entries["report.txt"].id, originalId);
  assert.deepEqual(saved.entries["report.txt"].custom, { retained: true });
  assert.equal(saved.entries["report.txt"].source, "generated");
  assert.equal(saved.entries["report.txt"].titles.zh, "候选名称");
  assert.equal(fs.readFileSync(first, "utf8"), "do not change");

  const selectionDir = path.join(root, "selection");
  const selected = child(selectionDir, "selected.txt"), skipped = child(selectionDir, "skipped.txt");
  const selection = { candidates: [candidate(selected, { titles: { zh: "已选" } }), candidate(skipped, { titles: { zh: "未选" } })] };
  assert.equal(previewCandidates(selection).readyCount, 2);
  importCandidates(selection, ["candidate-0"]);
  assert.ok(readAliasFile(selectionDir).entries["selected.txt"]);
  assert.equal(readAliasFile(selectionDir).entries["skipped.txt"], undefined);

  const staleDir = path.join(root, "stale");
  const valid = child(staleDir, "valid.txt"), changed = child(staleDir, "changed.js", "export const value = 1;");
  const batch = { candidates: [candidate(valid, { titles: { zh: "有效" } }),
    candidate(changed, { titles: { zh: "已变更" } }, [changed])] };
  assert.equal(previewCandidates(batch).readyCount, 2);
  fs.writeFileSync(changed, "export const value = 2;");
  const stale = previewCandidates(batch);
  assert.equal(stale.items[1].status, "stale");
  assert.throws(() => importCandidates(batch, ["candidate-0", "candidate-1"]), /素材已变化/);
  assert.equal(fs.existsSync(path.join(staleDir, ".alias.json")), false, "all selected candidates must pass before any write");
  const wrongIdentity = { candidates: [{ ...batch.candidates[0], expectedIdentity: { ino: "0", dev: "0" } }] };
  assert.equal(previewCandidates(wrongIdentity).items[0].status, "stale");
  const wrongId = { candidates: [{ ...document.candidates[0], expectedId: "a-different-object" }] };
  assert.equal(previewCandidates(wrongId).items[0].status, "stale");

  const collisionDir = path.join(root, "collision");
  const a = child(collisionDir, "a.txt"), b = child(collisionDir, "b.txt");
  let collisions = { candidates: [candidate(a, { titles: { zh: "同名" } }), candidate(b, { titles: { en: "同名" } })] };
  assert.equal(previewCandidates(collisions).items.every(item => item.status === "conflict"), true);
  assert.throws(() => importCandidates(collisions, ["candidate-0", "candidate-1"]), /名称冲突/);
  assert.equal(fs.existsSync(path.join(collisionDir, ".alias.json")), false);
  setEntry(collisionDir, "b.txt", { signature: "Existing", aliases: ["已占用"] });
  collisions = { candidates: [candidate(a, { aliases: ["已占用"], titles: {} })] };
  assert.equal(previewCandidates(collisions).items[0].status, "conflict");
  const literal = { candidates: [candidate(a, { titles: { zh: "b" } })] };
  assert.equal(previewCandidates(literal).items[0].status, "conflict", "translated name plus extension may collide with a literal path");
  const duplicate = { candidates: [candidate(a), candidate(a)] };
  assert.equal(previewCandidates(duplicate).items.every(item => item.status === "conflict"), true);

  for (const fields of [{ path: "relative.txt" }, { expectedIdentity: { ino: 12, dev: 1 } }, { expectedMaterialHash: "bad" },
    { contentPaths: ["relative.txt"] }, { titles: { zh: "../escape" } }, { titles: ["not a record"] },
    { aliases: ["bad\nname"] }, { signature: "line\nbreak" }, { titles: { zh: "CON" } }])
    assert.equal(previewCandidates({ candidates: [{ ...candidate(a), ...fields }] }).items[0].status, "invalid");
  const hashDir = path.join(root, "hash-stable");
  fs.mkdirSync(hashDir, { recursive: true });
  const hashB = path.join(hashDir, "b.txt"), hashA = path.join(hashDir, "a.txt");
  fs.writeFileSync(hashB, "b"); fs.writeFileSync(hashA, "a");
  const firstMaterial = collectMaterial(hashDir);
  assert.deepEqual(firstMaterial.children, ["a.txt", "b.txt"]);
  fs.utimesSync(hashB, new Date(), new Date(Date.now() + 60000));
  assert.equal(collectMaterial(hashDir).materialHash, firstMaterial.materialHash, "mtime changes must not invalidate material");

  const rollbackDir = path.join(root, "rollback");
  const rollbackA = child(rollbackDir, "a.txt"), rollbackB = child(rollbackDir, "b.txt");
  const rollbackDoc = { candidates: [candidate(rollbackA, { titles: { zh: "回滚一" } }),
    candidate(rollbackB, { titles: { zh: "回滚二" } })] };
  const rollbackKeys = previewCandidates(rollbackDoc).items.map(item => item.key);
  let writes = 0;
  assert.throws(() => importCandidates(rollbackDoc, rollbackKeys, {
    writeEntry: (directory, name, entry) => {
      writes++;
      if (writes === 2) throw new Error("注入写入失败");
      return setEntry(directory, name, entry);
    },
  }), /回滚全部写入.*注入写入失败/);
  assert.equal(fs.existsSync(path.join(rollbackDir, ".alias.json")), false, "failed import must roll back new manifests");

  assert.equal(previewCandidates(JSON.stringify({ candidates: [candidate(a)] })).items.length, 1);
  assert.throws(() => previewCandidates({ candidates: [] }), /candidates/);
  assert.throws(() => previewCandidates("not json"), /JSON/);
  const brokenDir = path.join(root, "broken"), broken = child(brokenDir, "file.txt");
  const brokenCandidate = candidate(broken);
  fs.writeFileSync(path.join(brokenDir, ".alias.json"), "{broken");
  assert.equal(previewCandidates({ candidates: [brokenCandidate] }).items[0].status, "invalid");
  assert.throws(() => importCandidates({ candidates: [brokenCandidate] }, ["candidate-0"]), /JSON/);
  assert.equal(fs.readFileSync(path.join(brokenDir, ".alias.json"), "utf8"), "{broken");
  console.log("[candidates] PASS: read-only preview, identity/material checks, collisions, explicit selection, preserve IDs and unknown fields");
} finally {
  const resolved = fs.realpathSync(root);
  assert.equal(path.dirname(resolved).toLowerCase(), temporaryRoot.toLowerCase());
  assert.ok(path.basename(resolved).startsWith("sp-candidates-"));
  fs.rmSync(resolved, { recursive: true, force: true });
}
