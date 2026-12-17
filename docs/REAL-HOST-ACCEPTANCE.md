# 实机验收清单（0.10.0）

单元测试、MCP 冒烟和界面自动化都在隔离目录完成。真实客户端是否自动调用工具、是否接受写入，需要在这台机器上逐项确认，把结果填回本文件。

## 通用步骤

1. 打开应用，点击顶部 **MCP 配置**，在「签名库」里选一个已登记目录。
2. 选中宿主，确认配置/方式/指令三行显示正常；点 **写入 MCP**，按提示确认。
3. 按宿主要求刷新连接器或重开新会话，再说一个已知的虚拟名（例如「打开 年度总结」），不要带 “MCP” 前缀。
4. 检查：工具调用里出现 `sp_resolve` / `sp_route`，返回 `resolved` 且 `pathState: valid`，宿主能读到正确文件。
5. 结束后在窗口里点 **移除配置**，确认宿主配置里没有 `semantipath`、指令文件恢复原状。

## 四个宿主

| 宿主 | 配置位置 | 验证步骤 | 通过标准 |
| --- | --- | --- | --- |
| WorkBuddy 桌面端 | `%USERPROFILE%\.workbuddy\mcp.json` | 选好签名库 → 写入 MCP → 在 WorkBuddy 刷新连接器或重开会话 → 新任务说「打开 年度总结」 | 新任务自动调用 `sp_resolve`/`sp_route` 并打开正确文件；`mcp.json` 条目与 `app-config.json` 的 `personalization.customPrompt` 规则块存在 |
| Visual Studio Code | `%APPDATA%\Code\User\mcp.json` | 写入 MCP → 刷新 MCP 列表/开新对话 → 说「打开 年度总结」 | 工具列表出现 SemantiPath 工具，调用返回 valid 并读到正确文件 |
| Codex CLI | `~/.codex/config.toml` | 写入 MCP → `codex mcp list` → 新本地会话说「打开 年度总结」 | `codex mcp list` 有 `semantipath`，新会话调用解析成功 |
| Codex 桌面版 | 手动接入 | 选中后点 **复制配置** → 在 PowerShell 执行 → `codex mcp list` → 重开会话测试 | `codex mcp list` 有 `semantipath`，当前会话可查询并读到正确文件 |

## 0.10 新增工具抽查（配对流程不变）

- `sp_plan`：新会话一次给出 2 条以上引用（可含一个歧义项），应一次编译：唯一项带 `proof`，歧义/失效/缺失项 `proof` 为 `null` 且不返回可用路径。
- `sp_describe`：给出已签名文件的真实路径，应返回虚拟名、用途与 `pathState: valid`，不返回文件正文。
- `sp_context`：带 `depth: 1` 调用应返回有界项目地图（≤200 节点，超出时带 `truncated`）；默认 `depth: 0` 输出与 0.9.1 相同。
- 可选 `sp_preflight` 默认不出现在工具表中；只有配置 `features.preflight: true` 或设置 `SEMANTIPATH_PREFLIGHT=1` 并重启连接器后才出现，且仍只读、不是沙箱。

## 指令补写（0.9.1 新增）

对已经「已配置/已写入」但显示 `指令 未注入` 或 `指令 待更新` 的宿主，点 **写入 MCP**：

- 结果应显示 `已补写指令 N 项` / `· 已补写指令`，MCP 配置文件内容不变；
- 再打开详情应显示 `指令 已注入`；
- 若宿主本身没有指令文件规则（例如仅手动接入），显示 `指令 不适用`，不要报错。

## 记录

| 日期 | 宿主与版本 | 配置路径 | 写入前 → 写入后 | 新会话工具调用结果 | 移除/回滚 | 备注 |
| --- | --- | --- | --- | --- | --- | --- |
|  |  |  |  |  |  |  |
|  |  |  |  |  |  |  |

## 回滚与备份

- 每次写入前，`%USERPROFILE%\.semantipath\host-backups` 保留宿主配置备份。
- 移除配置只删除 SemantiPath 管理的条目；被手动改过的条目会拒绝删除并保留备份。
- 全局指令块用 `<!-- SEMANTIPATH:BEGIN -->` / `<!-- SEMANTIPATH:END -->` 标记，移除时只删这一块。

## 已知边界

- WorkBuddy 只走受控 MCP + 全局指令的软路径，没有 hook；若模型不主动调工具，先检查指令是否已注入、连接器是否已刷新。
- 不承诺「无闪屏」、干净虚拟机和 0.5.x 直升级；这些不在此清单范围。
- 验收只覆盖工具是否被调用、解析是否正确，不代表文件内容或命令执行安全。
