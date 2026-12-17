# SemantiPath 0.10 路线图：虚拟命名空间 + 自生长签名

状态：已完成（2026-12-15），版本 0.10.0。基线：0.9.1（多宿主 MCP 接入收口，WorkBuddy / VS Code / Codex 已实机验证）。**M1–M4 均已实现并通过自动测试；0.10.0 构建与本地安装验收已完成，待三宿主 0.10.0 实机抽查与提交发版。**

## 1. 方向

0.9.x 解决的是「AI 能不能找到并调用虚拟签名」。0.10 解决「AI 怎么用这些名字工作，以及名字怎么长期保持准确」。

两件主线，一件可选：

1. **虚拟命名空间**：AI 的计划用人类名字，执行前批量编译成已验证真实路径；真实路径可以反查回人类名字。
2. **自生长签名**：从 AI 的失败查询和文件变化里产生候选签名/别名，人工审核后入库，覆盖率随使用上升。
3. **预检（可选，默认关）**：写/删/改名前只读核对目标身份与范围；不接宿主 hook，不做安全承诺。

保持轻量：默认 MCP 工具从 14 个增加到 16 个（`sp_plan`、`sp_describe`），`sp_preflight` 仅在显式开启后注册。不引入模型、向量库、云端或跨机器共享。

## 2. 为什么是这两件事

- 模型思考用的是语言，文件工具用的是英文路径；今天每找一个文件就打断一次。让计划天然使用虚拟名、由工具一次性编译，能把「查名」从每一步摩擦变成一次前置动作。
- 一次性命名会腐烂：新文件没人起名、失败查询没人回看。失败记录（`activity.log`）和 `watch` 已经存在，缺的是把它们变成可审核的建议，以及覆盖率视角。
- 上下文/文档堆给模型的收益有限；确定性的调用点编译更轻、更可验证。

## 3. 工作项

### 3.1 虚拟命名空间（主）

#### `sp_plan`：批量把计划里的引用编译成已验证路径

- 输入：`refs: [{ text, dir? }]`，1–20 项；顶层 `dir` 可选作为默认目录。
- 每项复用 `sp_route` 的严格路由（`routeExpression`），不新增匹配语义：
  - `resolved`：返回匹配对象与 `proof`；
  - `ambiguous` / `stale` / `not_found`：`proof` 为 `null`，`ambiguous` 带候选，禁止给可用路径；
  - 不返回文件正文。
- 输出：`{ schemaVersion: "semantipath.plan.v1", items: [{ index, text, status, matches, proof }] }`；`resolved` 的 `matches` 为唯一匹配且带 `proof`，其余状态 `proof` 为一律 `null`。
- 范围校验与 `sp_route` 相同：`dir` 必须在已注册目录内；`--lookup-root` 连接器里被限制在所选签名库；连接器只暴露范围内结果。
- 调用一次替代多次 `sp_route`，减少 MCP 往返与工具名（`mcp__...` 前缀）出现次数。

#### `sp_describe`：真实路径 → 虚拟名/用途

- 输入：`{ path }`（已注册范围内的本地绝对路径）。
- 输出：`{ path, signed: true, signature, titles, purpose?, aliases, id, kind, pathState }`；无签名返回 `{ path, signed: false }`。
- 只读父目录 `.alias.json` 的对应条目，不读文件内容，不扫描全盘。
- 越界路径拒绝；在 `--lookup-root` 连接器中同样受范围限制。

#### 项目地图（扩展现有 `sp_context`，不新增工具）

- `sp_context` 增加可选 `depth`（0/1/2，默认 0，保持现有输出不变）。
- `depth > 0` 时有界返回分层结构：名称、虚拟名、用途摘要、子项数量；总节点上限 200，超出截断并标记。
- 只读清单与目录名，不含文件内容；`--lookup-root` 下保持现有范围。

#### 触发加固（去掉「必须说 MCP」）

- 0.9.1 已更新全局规则文案：文件/文件夹提及、疑似节目/人名/应用/网页也先查一次；看不到工具先搜 SemantiPath。
- 0.10 固化：
  - 所有工具描述明确「用户无需提 MCP；工具名前缀由宿主生成」；deferred 工具说明先搜索。
  - 宿主规则表里文档确认支持「不延迟工具」的配置继续由 `extra` 声明（现为 Copilot CLI 的 `deferTools: never`）；不再猜其它客户端字段。
  - 回归测试锁定关键描述与全局规则包含上述语义。

### 3.2 自生长签名（主）

#### 失败信号

- 读取 `activity.log` 中的 `not_found` / `ambiguous` / `stale` 查询，按规范化文本聚合次数、最近时间。
- 每个失败词与现有条目的签名、`titles`、`aliases`、`purpose` 做确定性匹配（`searchKey` 子串/词重叠），给出现有路径候选。

#### 建议与审核

- `sp doctor` 增加只读的 `gaps` 报告：
  - 失败查询 Top N 与对应候选（建议给某条目加别名、补用途、或新建签名）；
  - 可选 `--scan` 统计已注册根内的未签名项占比与 stale 数，给出覆盖率；
  - 输出可用 JSON；CLI 打印可直接作为候选导入/审核素材。
- 复用现有「审核候选签名」流程：建议先生成候选 JSON，用户核对勾选后才保存；**不自动写签名**。
- `watch` 已经自动处理新增目录签名；0.10 只补「新文件/改名进入候选审核」与失败词建议，不改变已有 `watch --write` 语义。

#### 验收要点

- 相同日志与清单产生确定性建议，无随机排序；
- 日志为空、损坏、轮转后仍能安全输出；
- 只读：`doctor` 不写清单；导入仍走显式确认。

### 3.3 预检（可选，默认关闭）

- 默认不注册 `sp_preflight`，默认 MCP 工具数不增加。
- 开启方式（实现定稿：两种都支持，任一开启即可；配置优先读取）：
  - `~/.semantipath/config.json` 增加 `features.preflight: true`；
  - 或 `SEMANTIPATH_PREFLIGHT=1` 环境变量（服务器启动时读取，需重启连接器）。
- 开启后的工具输入：`{ action: "read"|"write"|"delete"|"rename", target, intent? }`。
  - `target` 可为虚拟名/描述或绝对路径；解析与校验复用现有 route/resolve/verify；
  - 输出：`{ verdict: "allow"|"block", reasons: string[], resolved?: {...}, candidates?: [...] }`；
  - 只读，不写文件、不读内容；`ambiguous`/`stale`/`not_found`/越界/身份不符一律 `block`。
- 只提供显式调用与 CLI `sp preflight ...`；**0.10 不接任何宿主 hook**。
- 文案固定为「目标核对」，明确不是安全沙箱，不拦截执行层错误。

## 4. 接口与兼容性

- 现有 14 个 MCP 工具、CLI 命令、清单格式、配对流程默认行为不变。
- 新增只读工具 2 个；可选工具 1 个仅在开启后出现。
- `sp_context` 默认输出不变，仅新增可选参数。
- 所有新输出遵守：不返回文件正文、路径必须在已注册根（或 lookup root）内、错误不泄露未授权路径。

## 5. 不做

- 不把 MCP 变成文件内容通道（内容读取继续由宿主原生工具按自身权限执行）。
- 不做向量/语义 embedding 检索，不引入外部模型或云服务。
- 不做跨机器共享签名（此前已否）。
- 不做执行层沙箱或命令拦截；`sp_preflight` 不接 hook、不承诺安全。
- 不修改真实文件名，不改变多语言 `titles` 的语义。

## 6. 阶段与验收

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| M1 | `sp_plan` + `sp_describe` 核心、CLI、MCP 暴露、范围校验（已完成） | plan/describe 契约测试；lookup-root 正负例；`npm test` 全过 |
| M2（已完成） | `sp_context` 地图扩展 + 触发文案/描述测试 | 默认输出不变断言；depth/节点上限/范围；mcp-smoke 描述断言 |
| M3（已完成） | `activity` 聚合 + `doctor gaps` + 覆盖率；审核流程接入 | 确定性、只读、损坏日志；候选导入不自动写 |
| M4（已完成） | 可选 `sp_preflight`（配置/环境开启）+ CLI | 默认工具表不含它；开启后 allow/block 矩阵；越界/歧义拒绝 |
| 发版（自动部分已完成） | 版本 0.10.0、文档、CHANGELOG、安装验收 | `npm test`、`check:shipped`、`dotnet build`、`ui-qa.ps1`、`installer-qa.ps1`；三宿主实机抽查 |

整体上先做 M1（收益最直接、零外部依赖），M2/M3 独立，M4 最后；任一阶段不通过全量测试不进入下一阶段。

## 7. 风险

- **工具表膨胀**：新增 2 个只读工具可能分散模型注意力；描述必须短、触发条件明确，必要时把 `sp_plan` 作为多引用场景首选、单引用仍用 `sp_route`/`sp_resolve`。
- **返回过大**：`sp_plan` 限 20 项，`sp_context` 限 200 节点；字段与现有 route/context 保持一致，避免重复长对象。
- **自生长建议偏差**：只做确定性文本匹配，全部人工审核，不自动入库。
- **预检被误解**：默认关闭、文案与文档反复声明不是沙箱、不接 hook；若验证发现价值不足可在 0.10 保持实验性不推广。
- **宿主差异**：触发仍受各客户端工具加载策略影响；不承诺所有客户端自动调用，只保证规则文案与描述一致、可被搜索到。

## 8. 实现记录（0.10.0）

- `sp_plan` / `sp_describe`：`src/core/operations.js`、`src/mcp/server.js`、`src/cli/index.js`；契约测试 `test/plan-contract.mjs`。
- 项目地图与触发加固：`src/core/mount.js` 的 `context(dir, { depth })`（默认 0 不变，depth 1–2 最多 200 节点）；MCP 工具描述统一追加“无需提 MCP、宿主生成前缀、延迟加载先搜索”的提示；`test/context-map.mjs` 与 `test/mcp-smoke.mjs` 锁定。
- 自生长签名：`src/core/activity.js` 新增只读全量读取（含轮转归档）；`src/core/gaps.js` 负责确定性聚合、候选匹配、覆盖率扫描与候选草稿；`src/core/doctor.js` 输出 `gaps`；`test/gaps-contract.mjs` 覆盖空/损坏/轮转日志、只读性、显式导入。
- 可选预检：`src/core/operations.js` 的 `preflight`；MCP 仅在 `features.preflight: true` 或 `SEMANTIPATH_PREFLIGHT=1` 时注册；CLI `sp preflight` 始终显式可用；不接 hook。测试见 `test/preflight-contract.mjs` 与 `test/mcp-smoke.mjs`。
- 限制保持：不引入内容通道、向量/模型、跨机器共享、执行沙箱；`sp_preflight` 默认关闭且不宣传安全承诺。
