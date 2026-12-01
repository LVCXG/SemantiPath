# SemantiPath

在原桌面显示母语名称，保留真实英文路径，让人和 AI 按同一份签名定位文件。

~~~text
桌面显示：年度总结.txt
真实路径：C:\Users\Alice\Desktop\annual-report.txt
AI 查询：sp_resolve("年度总结") → 唯一有效对象的真实路径
~~~

## Windows 0.8.0 测试版

- C# / .NET 10 WinForms 主窗口、托盘和原生 Shell 本地化名称。
- 保存、按目录应用、切换语言和恢复都有状态反馈；不主动重启 Explorer。
- 打开主窗口时，自动同步上次确认应用且未变更的虚拟签名。后台启动不触发自动同步。
- 保存签名与应用显示分离；应用和恢复范围均为当前文件夹的直接子项。
- 关闭窗口收起到托盘。退出前恢复全部显示名，手动恢复则同时清除相应的自动同步记录。
- 手动编辑短名称、用途和别名；支持选择、拖入、搜索、打开、定位、复制路径和文件重新绑定。
- 签名工作台只显示当前文件夹的直接子项。点击卡片可切换语言、编辑签名并查看真实路径。首次同步或同步新版签名时，点击“应用到 Windows”。
- 可为文件夹与普通文件保存多语言签名；可复核的显示兼容性以测试报告为准，不宣称所有类型已通过测试。
- 退出（托盘“退出并恢复原显示”或 `sp exit`）会还原原有显示设置；遇到冲突会保留记录并提示，不强制结束 Explorer。
- 当前用户安装，附带 Node 和 .NET 运行时。仅新增自身右键入口，不改变现有菜单模式。

平台：Windows 11 24H2+、x64。仓库不含安装包，按下方“构建和验证”自行生成；详细操作见 [使用说明](docs/USER-GUIDE.md)。

## AI 接口

Agent 默认使用虚拟签名：`sp adapt` 自动探测 harness，以 AGENTS.md 为唯一指令源；CLAUDE/Cursor/Copilot 只生成指向 AGENTS.md 的最小 shim，`sp mount` 写入目录级规则，`sp context --json` 导出机器可读签名与自定义语言列表。用户用任意语言在对话中描述虚拟签名时，`sp route` 严格定位唯一对象；只有 `resolved` 且 `proof.pathState=valid` 才返回真实路径，歧义或失效不猜路径。`sp verify` 在操作前用 proof 的 ID、身份和路径状态二次核验。`sp probe` 只读扫描已安装的 AI harness 与适配器能力。MCP 提供 sp_find、sp_resolve、sp_route、sp_verify、sp_list、sp_roots、sp_propose、sp_capabilities、sp_context、sp_probe、sp_adapt。

精确解析返回 resolved、ambiguous、not_found 或 stale，不把重名或失效对象伪装成唯一有效路径。响应同时提供 structuredContent 和 JSON 文本。

指定已登记的项目目录后，可用 `财务/年度总结` 消歧。`年度总结` 和 Windows 可能显示的 `年度总结.txt` 都可用于解析；目录内仍有重名时，需选定目标后再继续。

独立启动 MCP 不开启桌面显示；AI 的文件内容访问由客户端自己的本地工具负责。0.7.3 起 MCP 只提供只读工具，不再提供 `sp_sign` 写入；签名写入使用 CLI `sp sign` 或桌面界面。

点击“连接 AI”可检查已发现的宿主，并在预览后配对。Codex CLI 通过 MCP 注册，属于工具调用接入；CodeBuddy Code CLI 1.16+ 可使用结构化文件工具 hook；VS Code 可配对用户级 MCP。WorkBuddy 桌面端仅在已核对的版本与默认配置下配对为只读签名查询连接器，其他情况仍需手动接入。详见 [宿主配对边界](docs/HOST-PAIRING.md)。

`sp_propose` 支持文件和文件夹签名建议材料；CLI 与 MCP 永不返回源文件正文。桌面 UI 可预览一个已选文本文件，并在用户确认后复制；候选可通过对象身份和材料摘要校验后再保存。签名生成是辅助功能，路径映射仍是核心。

开发环境 CLI：

~~~powershell
npm ci
node src/cli/index.js init "D:\Projects"
node src/cli/index.js sign "D:\Projects\image-compressor" "图片压缩工具" --title zh=图片压缩 --title "en=Image Compressor" --title "我的语言=图片压缩"
node src/cli/index.js find 图片压缩 --json
node src/cli/index.js resolve 图片压缩 --json
node src/cli/index.js route "打开图片压缩工具" --json
node src/cli/index.js adapt . --write
~~~

签名存于父目录 .alias.json。兼容旧数据，迁移前备份，损坏清单明确报错；真实文件不改名、不移动。开发源码中的桌面命令要求已构建的 Windows 应用。

## 构建和验证

~~~powershell
.\scripts\bootstrap-build.ps1
.\scripts\build.ps1
npm test
node test/windows-smoke.mjs
~~~

构建工具仅下载到项目 .artifacts。安装版用户无需安装 SDK 或 Node。

源码结构、测试边界、接口和学习资料见 [开发说明](docs/DEVELOPMENT.md)。
0.6 的桌面循环证据见 [桌面验收](docs/desktop-acceptance.json)。各宿主实测范围见 [宿主配对](docs/HOST-PAIRING.md)。
2026-11-30 的 0.8.0 本机回归通过了签名解析、MCP、隔离目录的 Shell 应用和恢复、192 DPI 下的工作台，以及安装、同版覆盖和卸载恢复。另用独立安装身份验证了从源码重建的 0.7.2 覆盖到 0.8.0，签名 ID 保留，显示名正确恢复，文件内容校验一致。干净虚拟机和从 0.5.x 直接升级仍待验证。详见 [安装验收](docs/installer-acceptance.json)。
0.7 的本机复验还覆盖隔离目录的 Shell 应用与恢复、主窗口关键按钮可见性，以及后台进程空闲退出。恢复后 8 秒内，37 次 Shell 回读均为原名称，期间签名解析正常。0.5.0 核心生成的清单也由 0.7 成功解析，ID、真实路径及清单字节保持一致。
2026-11-25 的空闲抽样中，Node 在第 77 秒检查时已退出，控制进程工作集 51.3 MiB、私有内存 13.6 MiB；查询可重新启动 Node。
2026-11-26 的 0.7.1 本机复验通过了安装版导航和保存、隔离目录 50 次 Shell 应用与恢复，以及异常退出后的启动恢复。首次出现窗口实测 0.90–1.00 秒（3 次）。原桌面图标坐标与全屏闪烁仍待在干净虚拟机复验。
第三方组件说明见 [THIRD-PARTY](docs/THIRD-PARTY.md)。

0.4 的 PowerShell 托盘、旧启动器及 labels.js 已移除。可通过安装包或构建后的 SemantiPath.exe 启动。旧显示数据由 LegacyRecovery 处理。

## License

MIT。首版安装包为未签名测试版。
