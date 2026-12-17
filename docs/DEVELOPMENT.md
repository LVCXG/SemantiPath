# 构建、测试与技术路线

## 构建

开发环境使用 PowerShell 和 Node.js 24 LTS；`package.json` 的 `engines` 声明的是最低支持版本（Node.js 18.17），开发和发布构建在 24 LTS 上验证。引导脚本准备构建工具，Windows 应用和资源种子均由 .NET 10 SDK 构建；未安装项目内工具链时 `build.ps1` 会回退到系统 `dotnet`，并要求主版本不低于 10。安装包自带运行时。

~~~powershell
npm ci
.\scripts\bootstrap-build.ps1
.\scripts\build.ps1
~~~

构建工具下载到 .artifacts/tools，版本与官方校验值记录在 scripts/build-tools.lock.json。仅主动更新工具时使用 -RefreshLock。

构建脚本不改系统 PATH。Inno Setup 使用项目目录中的便携模式。输出为 dist 下的安装包和 SHA256SUMS.txt。

## 结构

- C# WinForms 控制进程负责窗口、托盘、当前用户命名管道、原生显示和恢复。
- Node 工作进程按首次查询需求启动，负责签名、扫描、索引、对象解析；空闲 20 秒后释放（空闲定时器为一次性，不周期唤醒进程），下次查询再启动。
- GUI、已安装 CLI 和 MCP 共用控制进程；管道只允许当前用户访问，控制进程串行处理请求。
- 无窗口启动使用 ApplicationContext，首次显示主窗口才分配 Form；状态查询不会在退出后重新启动应用。查询复用内存索引，文件系统变化只触发去抖同步，绝不自动重新应用 Shell 名称。
- 主窗口是直接子项文件夹浏览器；保存签名只写 .alias.json，应用和恢复必须由用户明确选择当前文件夹。
- 界面风格由 `src/windows/UiTheme.cs` 的语义 token 表驱动，`WorkbenchPalette` 只做转发；`WorkbenchVisuals.cs` 按游戏/极简分支绘制控件，`WorkspaceTheme.cs` 统一菜单、输入、标题栏与对话框。切换写入 `tray.json` 的 `uiTheme`/`reduceMotion`，由 `TrayContext` 重建窗口与托盘菜单。
- .alias.json 原子写入，追加稳定 UUID，文件身份以字符串保存，避免大整数精度丢失。
- 显示前先写恢复日志，资源字符串存于按内容哈希命名的版本化 DLL；恢复不完整时不得删除资源。

## 测试

~~~powershell
npm test
node test/windows-smoke.mjs
~~~

npm test 在临时目录运行核心契约、MCP、身份追踪和 watch 测试。Windows 集成测试使用 .artifacts 中的独立样本。

独立电脑实测记录安装包版本与 SHA-256、Windows 构建号与缩放比例、是否装过 SemantiPath、AI 客户端版本。用隔离样本验证混合批量签名、同步与恢复、退出重开、覆盖升级和卸载。记录资源管理器是否闪屏、测试图标是否移位、文件哈希及恢复日志是否正确。已有应用或开发环境的电脑记为「独立电脑实测」。首次安装是否通过另行记录。

应用和 Shell 资源模板使用同一 .NET 10 SDK 构建。构建保留使用中的 Windows Shell 接口。升级运行时或依赖前核对官方支持周期与修补版本，并重新验收安装包。

test/desktop-acceptance.mjs 会在真实桌面创建一个专用样本，必须在交互会话中运行；它恢复并核对原签名清单、INI、属性和桌面条目，禁止用于无授权的用户桌面。

test/native/DesktopProbe.cs 同时回读 Shell 名称与真实桌面 UI Automation 名称。资源生成、API 返回和画面观测分别记录。docs/desktop-acceptance.json 为应用完整路径的循环验收证据。

docs/app-*.png 是脱敏后的 UI 截图。test/ui-qa.ps1 默认不覆盖它们；只有设置 SEMANTIPATH_QA_UPDATE_SCREENSHOTS=1 才重新采集。采集时设置 SEMANTIPATH_QA_LIBRARY 指向中性演示目录（例如 `C:\Users\Public\Documents\SemantiPath Demo\library`），截图只出现该演示路径，不出现本机用户名、工作区或 `.artifacts\ui-qa-*` 临时路径；采集后仍应人工核对再提交。docs/theme-*.png 是五套风格的预览，由相同测试样本采集。

test/theme-qa.ps1 使用隔离数据目录启动应用，验证石墨/纸白/雾青切换、应用按钮启用条件、减少动效持久化与主窗口重建后的明暗画面；`-PickerScreenshot` 可导出风格选择器截图。也可用 SEMANTIPATH_UI_THEME 临时指定主题运行完整界面流程。

## 桌面图标布局

src/windows/DesktopLayout.cs 使用 Shell IFolderView 按真实解析身份记录坐标，同名翻译不再共用一个键。快照必须连续两次稳定且枚举无漏项；只在一次操作内缓存 PIDL 到解析名的映射。显示操作在专用 STA 线程执行，布局检查在请求完成前有界等待；退出后不会遗留后台纠偏任务。

不分配或读写 Explorer 进程内存，不更改自动排列、排序或网格设置。桌面成员、网格或鼠标交互状态发生变化时不套用旧坐标，并在结果中提供 layoutWarning。启用自动排列时，Windows 可能不允许还原坐标，此时明确报告限制，不偷偷关闭该设置。旧 LayoutProbe 只保留为历史诊断源码，新验收使用 test/windows-contract 中的 Shell 接口探针。

## 通知策略

ShellNative.Notify 只对目标项发送 SHCNE_UPDATEITEM，不发送整目录刷新。恢复时通过 SHRemoveLocalizedName 清除本应用名称，再合并原始 INI 字段并恢复属性；相同内容不重复写入，不靠目录刷新掩盖缓存问题。

Core sync 默认 write=false。CLI --write、界面内的移动追踪和后台同步均显式指定写入意图；任何 watcher 或只读 sync 都不触发显示重应用。应用显示使用 applyFolder，恢复使用 restoreFolder。

0.4 的 PowerShell 托盘实现（src/tray、src/native、labels.js、tray.vbs/cmd、launch-hidden.vbs）已在 0.5 移除；`sp install/uninstall` 只提示由安装程序注册右键入口。legacy `~/.semantipath/labels.json` 仍由 LegacyRecovery 读取，用于升级时恢复旧显示名。

## 接口约定

命名管道请求：{ "method": "...", "params": { ... } }，每行一个 JSON；响应为 { "result": ... } 或 { "error": { "message": "..." } }。

核心方法：snapshot、find、resolve、route、plan、describe、preflight、verify、list、browse、context、capabilities、probe、adapt、adaptApply、sign、propose、init、sync、rebind。`route` 从对话文本严格定位唯一虚拟对象；`plan` 批量编译 1–20 个引用；`describe` 从真实路径反查虚拟名；`context` 的 `depth` 1–2 返回最多 200 节点的项目地图；`preflight` 只读核对目标并返回 allow/block（MCP 默认不注册，配置 `features.preflight` 或 `SEMANTIPATH_PREFLIGHT=1` 才注册）；`doctor` 只读健康检查并附带失败查询建议与可选覆盖率；`verify` 用 proof 二次核验当前签名和身份；`adapt` 只读生成宿主指令适配计划：AGENTS.md 是唯一指令源，其他宿主格式只做 shim；`adaptApply` 显式写入指令文件和 shim。

Windows 方法：show、status、applyFolder、restoreFolder、restore、language、autostart、shutdown。旧 on/off 仅保留内部兼容，不作为 0.6 CLI 入口。

MCP 使用输出 schema、structuredContent 和兼容 JSON 文本。工具错误设置 isError。不提供网络监听、文件内容读取或任意代码执行接口。

宿主配对只发现已知客户端和已知配置位置。Codex CLI、Codex 桌面、CodeBuddy、VS Code 与 WorkBuddy 使用各自的接入方式，支持的版本、权限与已验证范围见 [宿主配对](HOST-PAIRING.md)。

签名建议默认只使用元数据、README 摘录和筛选后的 package.json 字段。用户明确选择的文本正文每个文件最多 16 KiB；`sp_sign` 可要求匹配目标身份及材料摘要后才接受候选。

## 建议一起学习与讨论

| 技术 | 讨论重点 | 官方资料 |
| --- | --- | --- |
| Shell 本地化名称 | 显示名和解析路径如何分离 | [SHSetLocalizedName](https://learn.microsoft.com/en-us/windows/win32/api/shellapi/nf-shellapi-shsetlocalizedname) |
| 更新通知与缓存 | 通知送达与用户可见更新的区别 | [SHChangeNotify](https://learn.microsoft.com/en-us/windows/win32/api/shlobj_core/nf-shlobj_core-shchangenotify) |
| 桌面定位 | 兼容目录重定向 | [Known Folders](https://learn.microsoft.com/en-us/windows/win32/shell/known-folders) |
| 资源字符串 | Unicode 资源与版本化更新 | [UpdateResourceW](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-updateresourcew) |
| WinForms 异步界面 | 立即反馈、后台执行、状态一致性 | [WinForms overview](https://learn.microsoft.com/en-us/dotnet/desktop/winforms/overview/) |
| IPC | 当前用户隔离及串行写入 | [PipeOptions](https://learn.microsoft.com/en-us/dotnet/api/system.io.pipes.pipeoptions) |
| MCP | 工具发现、输入输出 schema、歧义结果 | [MCP tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) |
| 文件身份 | 路径与对象身份、大整数表示 | [Node filesystem](https://nodejs.org/docs/latest-v24.x/api/fs.html) |
| Unicode | 等价字符的 NFC 规范化 | [Unicode normalization](https://www.unicode.org/reports/tr15/) |
| 安装与分发 | 当前用户安装、自包含运行时 | [Inno Setup](https://jrsoftware.org/ishelp/)、[.NET deployment](https://learn.microsoft.com/en-us/dotnet/core/deploying/) |

后续研究：更多文件类型和 Windows 构建验证、目录跨盘绑定界面、现代第一层右键菜单、跨语言语义召回。

0.8 之后评估团队共享虚拟签名。候选方案是经 Git 共享对象 ID、仓库相对路径和多语言名称，每个工作副本独立确认文件身份。先验证不同机器和宿主能解析到各自工作副本中的同一逻辑目标，再测正确打开率与查找成本。
