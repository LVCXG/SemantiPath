import fs from "node:fs";
import path from "node:path";
import { callCore } from "../src/core/bridge.js";
const root = path.resolve(process.argv[2]);
fs.mkdirSync(root, { recursive: true });
const target = path.join(root, "annual-report.txt");
fs.writeFileSync(target, "SemantiPath UI test sample.");
for (const name of ["brief-v2.pdf", "client-feedback.md", "cover-concept.png", "archive.zip"])
  fs.writeFileSync(path.join(root, name), "Unsigned UI fixture.");
const reference = path.join(root, "reference");
fs.mkdirSync(reference);
fs.writeFileSync(path.join(reference, "nested.txt"), "Folder navigation fixture.");
await callCore("sign", { path: target, signature: "年度工作总结与项目进展记录", aliases: ["总结", "报告"], titles: { zh: "年度总结", en: "Annual Report" } });
await callCore("show", { path: target });
console.log(target);
