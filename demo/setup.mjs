import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const sandboxRoot = process.argv[2] ? path.resolve(process.argv[2]) : path.join(here, "sandbox");
const sandbox = path.join(sandboxRoot, "编程沙盒");

if (process.argv[2]) fs.mkdirSync(sandboxRoot);
else fs.rmSync(sandboxRoot, { recursive: true, force: true });

function write(rel, content) {
  const file = path.join(sandbox, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf8");
}

function writeBuffer(rel, buffer) {
  const file = path.join(sandbox, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buffer);
}

const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const MINIMAL_PDF = [
  "%PDF-1.4",
  "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
  "2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj",
  "trailer << /Root 1 0 R >>",
  "%%EOF",
  "",
].join("\n");

// 1) 图片压缩 CLI —— package.json 里写了中文描述
write(
  "project-2024-final-v2/package.json",
  JSON.stringify(
    {
      name: "img-opt",
      version: "0.3.1",
      description: "批量图片压缩与优化工具(PNG/JPG,支持目录递归)",
      bin: { "img-opt": "./compress.mjs" },
    },
    null,
    2,
  ) + "\n",
);
write("project-2024-final-v2/README.md", "# img-opt\n\n批量图片压缩与优化 CLI:递归扫描目录,输出体积更小的 PNG / JPG。\n");
write("project-2024-final-v2/compress.mjs", "export function compress(dir, options = {}) {\n  // demo stub\n}\n");
write("project-2024-final-v2/sample.config.json", JSON.stringify({ quality: 82, maxWidth: 1920 }, null, 2) + "\n");

// 2) 网页小游戏 —— README 是英文
write("test-upload-3/README.md", "# Canvas Doodle\n\nA tiny Canvas practice game (doodle / snake) for learning.\n");
write(
  "test-upload-3/index.html",
  '<!doctype html>\n<html>\n<body>\n<canvas id="stage"></canvas>\n<script src="game.js"></script>\n</body>\n</html>\n',
);
write("test-upload-3/game.js", "const canvas = document.getElementById('stage');\n");

// 3) 设计资料 —— 没有 README,签名靠人补(演示 sp sign)
write("新建文件夹 (2)/说明.txt", "设计师给的参考图和规范,别删 :)\n");
writeBuffer("新建文件夹 (2)/登录页参考.png", PNG_1PX);
writeBuffer("新建文件夹 (2)/配色规范.pdf", Buffer.from(MINIMAL_PDF, "utf8"));

// 4) 视频转码
write("abc-tool/README.md", "# abc-tool\n\nffmpeg 视频转码封装脚本,批量转换 mp4 / webm / gif。\n");
write("abc-tool/convert.py", "# ffmpeg wrapper (demo)\nimport subprocess\n");

// 5) 学习笔记
write("scratch-0713/README.md", "# 学习笔记合集\n\nRust async、数据库索引、分布式基础的学习笔记。\n");
write("scratch-0713/rust-async.md", "# Rust async 笔记\n\n- tokio runtime\n- async trait\n");
write("scratch-0713/db-index.md", "# 数据库索引笔记\n\n- B+ 树\n- 联合索引最左前缀\n");

// 6) 抓取数据备份 —— README.txt + JSON
write("data-bak/README.txt", "某招聘网站抓取的岗位数据(JSON 备份,2025-06)\n");
for (let page = 1; page <= 3; page++) {
  write(`data-bak/jobs-${page}.json`, JSON.stringify({ page, jobs: [] }, null, 2) + "\n");
}

console.log(`✔ 演示沙盒已生成: ${sandbox}`);
console.log("下一步:");
console.log('  node src/cli/index.js init "demo/sandbox/编程沙盒"');
console.log('  node src/cli/index.js scan "demo/sandbox/编程沙盒" --write');
console.log("  node src/cli/index.js find 图片压缩");
