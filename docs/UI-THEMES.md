# 界面风格与动效

SemantiPath 0.10 提供五套可切换的桌面风格。默认“游戏余烬”改为蓝→紫→橙的暮色渐变，另外四套面向偏好在专业开发者工具里工作的用户：信息密度稳定、装饰少、默认没有卡片翻牌和大幅位移。

打开 **设置 → 界面风格**，点选风格后点 **应用外观**。选择会写入 `%USERPROFILE%\.semantipath\tray.json` 的 `uiTheme`，动效开关写入 `reduceMotion`；主窗口按新外观重建，不重启后台控制进程、MCP 连接器或 Windows 显示状态。未保存的选择会在“外观已应用”处保持置灰；“完成”位于弹窗右下角，窗口标题与状态不受影响。

![主题选择](theme-picker.png)

## 五套风格

| ID | 名称 | 参考 | 特征 | 动效 |
|---|---|---|---|---|
| `game` | 游戏余烬 | 蓝→紫→橙暮色渐变 + 像素切角与砖墙纹 | 深蓝紫画布、蓝紫橙三段渐变标题区与边框、切角像素卡片、橙色主操作与蓝色辅助 | 语言预览翻牌 210 ms，卡片交错上滑 |
| `graphite` | 石墨 | Linear / Cursor 类开发者工具 | 近黑冷灰、可见细线、单一靛蓝强调、6 px 圆角、靛蓝底纹 | 无翻牌；卡片 130 ms 轻微上滑 |
| `paper` | 纸白 | Vercel / Geist 极简 + Catppuccin Latte 的分层表面 | 冷调灰蓝画布、米白卡片、清晰灰蓝边、蓝色强调；不再大面积纯白 | 无翻牌；卡片 130 ms 轻微上滑 |
| `ember` | 暖石 | Claude Code / Codex 终端风 | 暖炭黑、赤陶强调、鼠尾草绿辅助、暖色底纹 | 无翻牌；卡片 130 ms 轻微上滑 |
| `mist` | 雾青 | Catppuccin Latte / Rosé Pine Dawn / Everforest Light | 柔和鼠尾草绿画布与米白纸面、青绿强调、陶土辅助、浅绿底纹 | 无翻牌；卡片 130 ms 轻微上滑 |

核心 token（均为 GDI 绘制，不依赖第三方字体或图片素材）：

| Token | 游戏余烬 | 石墨 | 纸白 | 暖石 | 雾青 |
|---|---|---|---|---|---|
| Canvas | `#0B1022` | `#0B0C0F` | `#E7EDF3` | `#161310` | `#E8EEE8` |
| Panel | `#141B34` | `#15171C` | `#F3F6FA` | `#211C18` | `#F4F7F2` |
| Line | `#4E5598` | `#343A46` | `#ADBCCD` | `#463B32` | `#A9BFB0` |
| Ink | `#F7F3EE` | `#F4F6FA` | `#1A2433` | `#F5ECDD` | `#1F2C26` |
| Muted | `#A8AEDC` | `#9AA3B2` | `#566579` | `#B3A696` | `#586E62` |
| Accent | `#FF8B4D` | `#5667E8` | `#2F5FD0` | `#D97757` | `#3F7D6A` |
| Secondary | `#6FB7FF` | `#64CBA9` | `#1E7A6B` | `#9DBFA3` | `#9A5F52` |

## 设计取向

- **游戏余烬（蓝紫橙暮色渐变）**：延续原有切角像素卡片、砖墙纹标题区、菱形标题与翻牌动效，但配色改为冷色到暖色的过渡：深蓝底 `#0B1022` → 靛紫面板 `#141B34`，标题区右侧使用蓝 `#4C8DFF` → 紫 `#A56BFF` → 橙 `#FF9A57` 的三段渐变底纹（`ArtStart/ArtMid/ArtEnd` 暗色版本），主窗口顶栏、标题区与摘要区上边框、摘要角标也走同一渐变；主操作为橙色 `#FF8B4D`，辅助与同步色为亮蓝 `#6FB7FF`，选中/悬停为紫色 `#7C5CFF` / `#3D2B6B`。
- **Linear / Cursor（石墨）**：近黑画布配靛蓝单色强调，1px 边框保持克制但可辨；标题区加入极轻的靛蓝渐变底纹，避免纯平深灰的单调。
- **Vercel / Geist + Catppuccin Latte（纸白）**：不再使用纯白铺满。画布改为冷调灰蓝 `#E7EDF3`，卡片用米白 `#F3F6FA`，顶栏略深，边框 `#ADBCCD` 让输入框、主题按钮和未选选项卡有清楚轮廓；输入框保留白色以突出可编辑区。结构参考 Latte 的「低亮度画布 + 分层表面 + 明显控件边界」。
- **Claude Code / Codex（暖石）**：暖炭黑底、赤陶主操作、鼠尾草绿辅助，右侧标题区带暖色底纹；保留等宽小标签的终端气质。
- **雾青（Mist）**：柔和浅色方案，参考 Catppuccin Latte 的柔和低饱和、Rosé Pine Dawn 的暖象牙与青绿搭配、Everforest Light 的森林绿纸面；灰绿画布 + 米白面板 + 青绿主操作 + 陶土辅助，边线用可见的灰绿 `#A9BFB0`，长期注视不刺眼。
- 四套极简风格统一：收紧标题区（178 vs 206 DIP）与标题字号（24 vs 30 pt）、卡片高度 94 vs 102 DIP、间距 12 vs 16 DIP，保证信息密度；标题区右侧使用柔和的 `Panel → Glow` 渐变底纹、左侧 1px 分隔线和短强调线。
- 这些参考只影响配色、边框、间距与控件语气；SemantiPath 仍使用自绘的圆角/切角路径、系统字体（Microsoft YaHei UI、Consolas）与原有结构，不嵌入任何第三方素材。

## 动效与可读性

- “减少界面动效”关闭所有卡片翻牌和上滑；Windows 的“显示动画”关闭或高对比度模式同样会跳过动效。任何动效都不是操作前提。
- 四套极简风格不会执行翻牌/旋转，预览区固定为一个前置卡片 + 一个偏移底片的静态堆叠；切换签名版本时立即更新。
- 强调色上的文字使用 `InkOn()` 按亮度选择深色或白色；纸白与雾青的浅色表面统一使用深墨色文字，禁用按钮不绘制焦点框，对话框打开时焦点落在当前选中的风格按钮上。
- 非游戏风格不绘制砖墙、切角装饰、菱形标题前缀和像素感叹号；弹窗保留统一的 40 px 点击目标、42 px 输入与菜单间距。设置弹窗为五套风格加宽到 760 DIP，底部按钮使用全宽表单列，修复了“完成”被挤出右缘、只剩白色圆角碎片的问题。

## 实现位置

- `src/windows/UiTheme.cs`：风格目录、完整 token 表（含 `Glow` 底纹色）、`UiThemes.Apply/Normalize/MotionEnabled`；`UiTheme` 与 `ReduceMotion` 存入 `tray.json`，`Controller.SaveUiPreferences` 负责落盘。
- `src/windows/WorkbenchVisuals.cs`：`WorkbenchPalette` 从固定常量改为读取当前主题的语义属性；`CardPath` 在极简主题下改用圆角路径，`InkOn` 计算可读文字色，`TriBrush`/`FillTriGradient` 提供蓝紫橙三段渐变；按钮、复选框、签名卡片与预览堆叠分别有 game/minimal 绘制分支。
- `src/windows/WorkspaceTheme.cs`：标题栏（浅色主题改用浅色 caption）、菜单、输入框、边框、对话框统一随主题变化；滚动条只在深色主题启用深色模式。
- `src/windows/MainWindow.Workbench.cs` / `MainWindow.cs`：极简主题的标题区高度/字号/卡片高度与 `Panel → Glow` 底纹；游戏主题的项目地图艺术区使用 `TriBrush`（`ArtStart/ArtMid/ArtEnd`）渐变，标题/摘要边框与摘要角标同步渐变。设置弹窗局部显式设置 100% 宽列，保证底部按钮正确右对齐（不要全局修改 `WorkGrid()`，否则会影响编辑页预览堆叠）。
- `src/windows/TrayContext.cs`：应用外观后重建主窗口与托盘菜单，避免旧颜色残留在托盘菜单或滚动条上。
- QA/截图可临时设置 `SEMANTIPATH_UI_THEME=graphite|paper|ember|mist|game` 与 `SEMANTIPATH_REDUCE_MOTION=1`；日常使用只需在设置里选择并保存。

## 验收

- `test/theme-qa.ps1`：隔离数据目录与实例，预置 `graphite` 启动，确认深色画面；在设置里切换到 `paper`，确认按钮在变更前置灰、确认画面变浅且 `tray.json` 写入 `uiTheme=paper`；开启“减少界面动效”并确认落盘；再切到 `mist` 验证浅色画面与持久化；最后切回 `graphite` 并确认深色画面与持久化。每次窗口重建都由真实主窗口句柄验证；`-PickerScreenshot` 可同时导出设置弹窗截图。
- `test/ui-qa.ps1`：完整桌面与 Shell 流程分别在五套主题下通过。默认游戏主题继续运行 `-StrictPixels`；极简主题的配色断言按设计变为警告，但语言切换、批量签名、配对、候选审核与恢复仍由 UIA/状态断言严格检查。

## 预览

![石墨](theme-graphite.png)

![纸白](theme-paper.png)

![暖石](theme-ember.png)

![雾青](theme-mist.png)
