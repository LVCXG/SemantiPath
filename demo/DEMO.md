# 5 分钟演示剧本

> 全程在 `demo/sandbox/编程沙盒/` 里进行(脚本生成,可无限重放);
> 第 5 幕需要已安装的 Windows 版 SemantiPath，只在演示沙盒中应用显示名。

## 准备(一次性)

```powershell
npm install
node demo/setup.mjs          # 重置沙盒(录 demo 前建议重跑)
```

## 第 1 幕 · 痛点(30 秒)

给观众看沙盒目录——6 个项目,真实名字毫无线索:

```powershell
Get-ChildItem "demo\sandbox\编程沙盒" | Select-Object Name
```

```text
abc-tool
data-bak
project-2024-final-v2
scratch-0713
test-upload-3
新建文件夹 (2)
```

口播:"名字和数据都在盘上,**接下来一个字符都不会改**。"

## 第 2 幕 · 建签名(60 秒)

```powershell
node src/cli/index.js init "demo/sandbox/编程沙盒"
node src/cli/index.js scan "demo/sandbox/编程沙盒" --write
```

```text
  ▸ abc-tool
      → ffmpeg 视频转码封装脚本,批量转换 mp4 / webm / gif。   [来自 README]
  ▸ project-2024-final-v2
      → 批量图片压缩与优化工具(PNG/JPG,支持目录递归)   [来自 package.json]
  ...
✔ 已写入 .alias.json(6 条新增, 0 条已有)
```

一个名字没线索的文件夹(`新建文件夹 (2)`),当场补一条签名:

```powershell
node src/cli/index.js sign "demo/sandbox/编程沙盒/新建文件夹 (2)" "设计参考资料 · UI 截图与配色规范" --alias 设计 --alias ui --title "en=Design Reference"
```

```text
✔ 已签名: D:\...\新建文件夹 (2)
   签名  设计参考资料 · UI 截图与配色规范
   别名  设计, ui, design
   显示名  en=Design Reference
```

**现场验证**:`Get-ChildItem` 再看一遍——真实名字一个字符没变,只多了 `.alias.json`。

## 第 3 幕 · AI 寻址(60 秒,录屏重点)

终端版(快):

```powershell
node src/cli/index.js find 图片压缩
node src/cli/index.js find canvas game
node src/cli/index.js find 转码
```

三条查询,三个一击命中(中文、英文、模糊词都行)。

**Copilot 版(推荐录进 GIF)**:

1. VS Code 打开本仓库 → Copilot Chat → Agent 模式 → 启用 `semantipath` MCP server(首次点"信任");
2. 输入:**"帮我找一下那个做图片压缩的小工具"**;
3. Copilot 调用 `sp_find` → 返回:

```text
<repo>\demo\sandbox\编程沙盒\project-2024-final-v2
签名: 批量图片压缩与优化工具(PNG/JPG,支持目录递归)(来源 scan)
```

4. 你确认后,AI 就可以对它做任何事(打开、统计、清理……)。

## 第 4 幕 · 改名不丢签名(45 秒)

模拟"你手滑改了文件夹名":

```powershell
Rename-Item "demo\sandbox\编程沙盒\project-2024-final-v2" "project-2024-final-OK"
node src/cli/index.js sync "demo/sandbox/编程沙盒"
```

```text
检查 1 个签名目录,共 6 条签名
  ✎ 重命名  project-2024-final-v2 → project-2024-final-OK
      D:\...\project-2024-final-v2
      → D:\...\project-2024-final-OK

提示: 加 --write 执行修复(1 条可修复)
```

```powershell
node src/cli/index.js sync "demo/sandbox/编程沙盒" --write
node src/cli/index.js find 图片压缩        # 依然一击命中改名后的目录
```

口播:"签名绑定的是文件 ID(相当于身份证号),不是路径——改名、移动都甩不掉它。"

## 第 5 幕 · 在资源管理器显示签名(60 秒)

```powershell
node src/cli/index.js sign "demo/sandbox/编程沙盒/test-upload-3" "网页小游戏 · Canvas 练手项目" --alias 小游戏 --title "en=Canvas Game"
node src/cli/index.js sign "demo/sandbox/编程沙盒/abc-tool/convert.py" "转码脚本入口 · ffmpeg 封装" --alias convert
```

1. 从开始菜单打开 SemantiPath，在地址栏进入演示沙盒。选择 English 作为显示语言，再点击「应用当前文件夹」。
2. 在资源管理器打开同一目录，检查 `test-upload-3` 的显示名为 `Canvas Game`。真实路径仍使用 `test-upload-3`。
3. 要展示 `convert.py`，先进入 `abc-tool`，再应用该文件夹；应用不会递归处理子目录。
4. 演示结束后分别点击「恢复当前文件夹」，或在托盘选择「退出并恢复原显示」。关闭主窗口只会收起到托盘。

保存签名只更新 `.alias.json`，需要明确应用才会修改资源管理器显示。

## 第 6 幕 · 跨工具红利(30 秒)

```powershell
node src/cli/index.js mount "demo/sandbox/编程沙盒"
```

生成的 `AGENTS.md` 片段会被**任何**读 AGENTS.md 的 AI 看到——哪怕它没装 MCP。

## 对照实验(口播稿)

| | 不装 sp-mcp 的 AI | 装了 |
| --- | --- | --- |
| 方式 | 列目录 → 抽读 README/代码 → 猜 | 一次 `sp_find` 调用 |
| 耗时 | 数十秒起,目录越大越慢 | < 3 秒 |
| 成本 | 数千 token | < 500 token |
| 结果 | 猜,不稳定 | 约定命中,可追溯来源 |

## 红线(现场可验证)

1. 除 `.alias.json` / `AGENTS.md` / 被显式开启的 `desktop.ini` 外零写入;
2. 真实文件名、修改时间不变;
3. 删除类动作永远只是"AI 提议、人来确认";
4. 桌面显示名可一键关闭,还原后不留任何痕迹(含文件夹属性)。

## 工程验证(给懂行的人看)

```powershell
npm test
```

```text
[smoke] 握手完成: semantipath@0.10.0
[smoke] 工具齐备: sp_find, sp_resolve, sp_route, sp_plan, sp_describe, sp_verify, sp_roots, sp_list, sp_propose, sp_probe, sp_adapt, sp_capabilities, sp_hosts, sp_pairPreview, sp_pairApply, sp_context
[smoke] sp_roots 返回 1 个根目录 ✓
[smoke] sp_find("图片压缩") 命中 project-2024-final-v2 ✓
[smoke] sp_find("canvas game") 命中 test-upload-3 ✓
[smoke] sp_route 从对话描述定位真实路径 ✓
[smoke] sp_verify 二次核验 proof ✓
[smoke] CLI sp_verify 输出真实路径 ✓
[smoke] 同名样本经 MCP 路由、核验并读取正确正文 ✓
[smoke] 原路径被其他文件占用时，MCP 拒绝旧签名和旧凭证 ✓
[smoke] 独立连接器仅公开当前范围的解析与核验 ✓
[smoke] PASS ✔  |  [sync] PASS ✔
[desktop] 文件夹显示 'Demo Package' · 文件显示 '演示说明文件.txt' · '内部说明.txt'
[desktop] PASS ✔  |  [watch] PASS ✔
[tray] SelfTest 通过,无残留 ✔  |  sp tray 拉起的托盘进程存活 ✔
[tray] PASS ✔
```
