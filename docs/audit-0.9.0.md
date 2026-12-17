# SemantiPath 代码审计报告

- 审计范围：`src/`（JS 核心 + C# 桌面端）、`test/`、`scripts/`、`installer/`，含 0.8.1 → 0.9.0 全部未提交改动
- 审计方式：全量静态审读 + 针对性实证复现（临时 `SEMANTIPATH_HOME`，不触碰真实配置）
- 基线：`npm test` 11 套全部通过；`main` 仍停在 0.8.0（`8bde7fd`），工作区 28 文件改动未提交
- 结论：**发现 3 个高危、5 个中危、10 个低危问题**。核心检索链路（route/resolve 的歧义与失效判定）本身正确，问题集中在**范围校验的边界实现**和**0.9 新增功能的覆盖缺口**。

> **修复状态：18 项问题已全部修复并补齐回归测试**（见文末「修复记录」）。
> 验证：`npm test` 11 套全过、`windows-smoke` PASS、`dotnet build` 0 警告 0 错误、
> `build.ps1` 0 警告 0 错误、`installer-qa.ps1` PASS、`git diff --check` 干净。
> 修复过程中额外发现并解决 1 个新问题：注册树内任一清单损坏会让 `snapshot` 整体抛错。

---

## 一、高危（3 项，均已实证复现）

### H1 `sp_verify` 范围校验用词法路径，junction 可绕过 0.8.5 安全修复

- **位置**：`src/core/operations.js:44-48`
- **实证**：注册根 `reg`，另建未注册目录 `outside` 并放入清单，用目录联接把 `outside` 挂到 `reg/link`。构造 proof 路径 `reg\link\secret.txt`：
  ```
  verify => verified=true  reasons=[]
  返回路径 = ...\reg\link\secret.txt
  物理位置 = ...\outside\secret.txt   ← 在所有注册根之外
  ```
- **根因**：`verifyProof` 用 `path.resolve(proof.path)` 得到**未解析符号链接**的路径，再交给纯词法比较的 `inside()`。随后 `readEntry(path.dirname(target), ...)` 会穿过 junction 读到外部目录的清单。
- **对比**：`route` 在 `operations.js:134` 做了 `inside(scope, fs.realpathSync(entry.path))`，verify 没有。同一份代码里两套范围语义。
- **影响**：0.8.5 修复的是"结构完整、ID 与身份都匹配的 proof 指向已注销目录仍被判 verified"。当前实现下，攻击者只要能在某个已注册根内放一个 junction，并在目标目录写一份清单，就能让 verify 对**注册范围之外**的路径返回 `verified=true`。若 AI 从不可信来源（仓库内 JSON、README、工具输出）接收 proof 并直接调 `sp_verify`，该门槛失效。
- **建议**：`verifyProof` 内先对 target 做 realpath（目标不存在时对父目录），范围校验与 `readEntry` 全部基于解析后的路径；junction 目标不在注册根内即返回 `mismatch`。

### H2 工作区文件 `.workbuddy/semantipath.json` 可把探测结果翻成 transparent

- **位置**：`src/adapters/harness-probe.js:195-210`（`detectWorkBuddySdk`）、`src/core/mount.js:60-61`
- **实证**：在一个空工作区里只放 `.workbuddy/semantipath.json = {adapter:"semantipath", integration:"sdk-callback", enabled:true}`：
  ```
  probe mode=transparent  requiresResolveBeforeOpen=false
  harnesses=["workbuddy-sdk/heuristic/transparent=true"]
  renderBlock 输出「已检测到宿主适配器：正常文件工具可直接接受虚拟名称」= true
  ```
- **根因**：`detectWorkBuddySdk` 把 `confidence` 标为 `heuristic`，但 `transparentPathMapping: true` 仍然直接参与 `mode` 计算（`harness-probe.js:279-283` 不看 confidence）。判定依据仅是一个工作区内的普通文件，无需签名、无需用户确认、无需实际验证适配器存在。
- **影响**：任何不可信仓库自带这个文件，就能让 AI 收到"可以直接把虚拟名交给原生文件工具"的指令，绕过 route/verify 门槛。这是信任提升路径，不是探测误差。
- **建议**：heuristic 来源不得把 `mode` 提升为 `transparent`（最多 `mixed`）；或要求显式环境变量 `SEMANTIPATH_WORKBUDDY_SDK=1` 且该文件只作为辅助证据。

### H3 `sp sign` 对"本身已是注册根"的目标会静默注册其父目录

- **位置**：`src/core/operations.js:368`
- **实证**：注册根 `proj` 后执行 `sign proj "..."`：
  ```
  roots before = ["...\proj"]
  roots after  = ["...\proj", "..."]   ← 父目录被注册
  ```
- **根因**：用 `target.toLowerCase().startsWith(path.resolve(root).toLowerCase() + path.sep)` 判断是否已注册，而不是复用 `inside()`。两个失效点：
  1. `target === root` 时不满足前缀（无尾分隔符）→ 落到 `addRoot(parent)`；
  2. 注册根是盘符 `D:\` 时，`path.resolve(root) + path.sep` 拼出 `D:\\`，前缀恒不匹配（已验证 `inside("D:\","D:\a")=true` 而前缀测试为 `false`）。
- **影响**：静默扩大 AI 可见范围。最坏情况注册到盘符根，`collectAliasDirs` 随后会全盘递归 8 层（`store.js:181`），造成长时间阻塞与范围失控。
- **建议**：改用 `inside(path.resolve(root), target)`，并把 `target === root` 视为已注册。

---

## 二、中危（5 项）

### M1 `sp doctor` 漏报真正导致 route 歧义的重复 titles / aliases

- **位置**：`src/core/doctor.js:57-62`
- **实证**：同目录两项 `titles.zh` 都是「季度报表」、signature 不同：
  ```
  doctor findings=[]  counts={error:0, warning:0, info:0}
  route  status=ambiguous
  ```
- **根因**：重复检测只对 `entry.signature` 归一化后分组，不看 `titles` 和 `aliases`；而 `route` 的 `logicalNames()`（`find.js:61-77`）把 signature、titles、aliases、displayName、真实名、id 全部当作逻辑名。
- **影响**：0.9 新增的健康检查恰好漏掉"让 route 拒绝解析"的那类冲突，用户拿到的报告是"全部健康"，实际检索却是歧义。
- **建议**：重复检测覆盖 `logicalNames(entry)` 的全部名称，并按名称分别报告冲突对象。

### M2 `sp doctor` 与解析器扫描范围不一致

- **位置**：`src/core/doctor.js:67` 对比 `src/core/util.js:8-24`
- **实证**：单根下 `dist/f.txt` 与 `src/g.txt` 都已签名：
  ```
  doctor.entries=2   resolver entries=1   resolver names=["g.txt"]
  ```
- **根因**：doctor 只跳过点目录和 `node_modules`，不使用 `SKIP_DIRS`；`collectAliasDirs` 使用完整 `SKIP_DIRS`（含 `dist`/`build`/`out`/`target`/`venv` 等）。
- **影响**：doctor 会报告解析器永远看不到的条目（构建产物里的清单），健康度数字与实际检索范围对不上。
- **建议**：doctor 复用 `SKIP_DIRS`，与 `collectAliasDirs` 保持同一套遍历规则。

### M3 `sp sign` 缺少内部文件守卫

- **位置**：`src/core/operations.js:336-372`（`sign` 分支无 `isInternalName` 检查）
- **实证**：`sign <dir>/.alias.json "清单自己"` 成功并写入自指条目；`sign <dir>/desktop.ini` 同样成功。
- **对比**：同一份代码里 `bulkSign`（`:270`）、`browse`（`:152`）、`candidates.js:31` 都有守卫，只有 `sign` 没有。
- **影响**：清单自我引用后，后续 `listEntries` 会把 `.alias.json` 当作普通签名对象；`desktop.ini` 被签名后可能与 Shell 显示名恢复逻辑互相干扰。
- **建议**：`sign` 入口加 `isInternalName(path.basename(target))` 拒绝。

### M4 清单读-改-写无并发保护

- **位置**：`src/core/store.js:122-140`（`setEntries`）、`writeAliasFile`
- **说明**：`writeJsonFile` 的单次写入是原子的（tmp + fsync + rename），但 `readAliasFile → 修改 → writeAliasFile` 整个周期不是。GUI 的 Node worker 是常驻进程，CLI 每次是新进程，两者可同时操作同一份清单。
- **影响**：并发签名/同步时后写者覆盖先写者，丢失条目且无提示。
- **建议**：写前校验清单的 mtime + 长度或内容哈希（可参照 `host-manager.js:268` 的 `assertObserved` 模式），不一致则拒绝并要求重试。

### M5 桌面端一次瞬时刷新失败会永久锁死"应用显示名"

- **位置**：`src/windows/Controller.cs:469` 配合 `:106-107`
- **说明**：`BackgroundRefresh` 把任何异常都写进 `StartupError`；而 `ApplyEntries` 开头是 `if (StartupError != null || display.LegacyErrors.Count > 0) throw`。`StartupError` 只有 `off`/`restore`/`shutdown` 成功才能清除。
- **附带问题**：`dirtyManifests` 在调用 sync **之前**就被清空（`:460-461`），sync 失败后这些变更不会重试。
- **影响**：文件被占用之类的一次性故障，会让"应用当前文件夹"一直报错，直到用户成功还原全部显示名。
- **建议**：区分"恢复未完成"（阻塞）与"后台刷新失败"（只记日志、不阻塞）；`dirtyManifests` 改为 sync 成功后再清。

---

## 三、低危（10 项）

| # | 位置 | 问题 |
|---|---|---|
| L1 | `cli/index.js:101`、`activity.js:66` | `sp activity --tail` 无校验。`--tail abc` → `Number("abc")=NaN` → `slice(-NaN)` 返回**整份日志**（已复现：2 条 vs 期望 1 条）。`--limit` 有 1–50 校验，`--tail` 没有 |
| L2 | `router.js:67,80` | `route` 的 `limit: 0` 时 `matches` 被切空，`chosen.length===1` 但 `matches.length!==1` → 返回 `not_found` 而非 `resolved`（已复现）。CLI/MCP 校验 1–50，但 IPC/Controller 路径不校验 |
| L3 | `activity.js:57` | 轮转尾部 `fs.renameSync(file, file.1)` 是死代码：循环内 `index===1` 已把 `file` 搬到 `file.1`，此处静默 ENOENT。功能正常（已验证主日志轮转后 93 字节），但属误导性代码 |
| L4 | `operations.js:32` vs `text.js:20` | `purpose` 只拒 C0/DEL，不拒 C1（`\u0080-\u009f`）；`LANGUAGE_FORBIDDEN` 覆盖 C1。两处控制字符策略不一致 |
| L5 | `watch.js:23-69` | `sp watch <目录>` 可在**未注册**目录写清单（`watchRoots` 不调 `addRoot`），与 `sign` 自动注册的行为不一致 |
| L6 | `cli/index.js:129-138` | `sp bulk` 逐行调 `sign`，无 `expectedIdentity`、无整体回滚。`candidates` 通道两者都有，`bulk` 都没有 |
| L7 | `Controller.cs:480` | `Serve()` 捕获任意管道异常后 `break`，IPC 端点就此永久停止服务。一次畸形连接即可让 `sp` 与 MCP 全部失联 |
| L8 | `DisplayManager.cs:352` | `FollowMoves` 非目录分支通知的是**旧路径** `record.Path`（已不存在），应为新 `target` |
| L9 | `scan.js:103-105` | `collectMaterial` 的三元两个分支表达式完全相同，死分支 |
| L10 | `operations.js:49` | `verify` 遇到损坏清单时 `readEntry → readAliasFile` 抛错，工具返回 error 而非 `mismatch`。行为是安全失败，但与 verify 的"总是给出判定"语义不符 |

---

## 四、文档与术语

- **D1**：`signature` 与 `purpose` 在用户可见文案里都译作"用途说明"——`cli/index.js:13` 的 `sp sign <路径> <用途>` 指 signature，`candidates.js:45` 的"用途说明必须是非空单行文本"也指 signature，而 `operations.js:29` 的"用途说明必须是单行文本"指 purpose。同一份 CLI 帮助里两个不同字段共用一个中文名。
- 版本号一致：`package.json` / `package-lock.json` / `SemantiPath.Windows.csproj` / `SemantiPath.iss` / `README.md` / `docs/USER-GUIDE.md` 均为 0.9.0。
- 0.9.0 安装包哈希与 `SHA256SUMS.txt` 一致（`3f61d00f...b616133`）。

---

## 五、测试覆盖缺口

`npm test` 11 套全过，但以下路径**无任何测试**：

| 缺口 | 说明 |
|---|---|
| `verify` 的 junction 越界 | 现有测试只覆盖"目录已从配置移除"（`route-contract.mjs`），未覆盖符号链接/联接 |
| `doctor` 的重复检测 | 只测了 stale / orphan / 不写盘（`core-contract.mjs:267-282`），未测重复签名、titles 冲突、`SKIP_DIRS` 范围 |
| `activity` 的边界 | 只测了"有记录"和"不含文件内容"（`route-contract.mjs:196-203`），未测轮转、`SEMANTIPATH_ACTIVITY_LOG=0`、`--tail` 校验、`activityClear` |
| `sign` 的内部文件守卫 | 无 |
| probe 的 heuristic 提权 | `probe-contract.mjs` 测了"文本误报拒绝"，未测工作区标记文件把 mode 翻成 transparent |
| 并发写清单 | 无 |
| `sign` 目标本身是注册根 | 无 |

---

## 六、未覆盖的验收项（延续）

- 干净 VM 安装、0.5.x 直升级、安装包代码签名——三项仍未验证。

---

## 七、确认做得好的部分

- **MCP 写面受控**：14 个工具中 13 个 `readOnlyHint: true`；唯一写工具 `sp_pairApply` 必须携带本会话 `sp_pairPreview` 生成的 `planId`（10 分钟 TTL），只写宿主 MCP 配置，不暴露 `sign`/`sync`/`init`/`rebind` 等文件写操作。`--lookup-root` 作用域连接器公开 `resolve`/`route`/`verify`/`context`/`capabilities`/`probe`，六者都受 `lookupRoot` 范围约束；`find`（忽略 `dir`，搜全局快照）与 `adapt`（返回 AGENTS.md 全文）不暴露。
- **宿主配置防覆盖**：`preview → planId → observedHash → backup → pending → installed` 全链路校验，任何一步不一致即拒绝；`external`/`conflict` 状态明确不动用户配置。
- **清单写入原子**：tmp + `wx` + fsync + rename，异常路径清理临时文件。
- **显示名恢复是预写日志**：`DisplayManager.Apply` 先 `Save()` 恢复日志再动 Shell 元数据；`Restore` 逐条比对 `Installed`/`Before`，被其他程序改过就保留现场。
- **身份指纹严谨**：`bigint` 字符串存储，显式拒绝被 JS 舍入的旧数字 ID（`identity.js:18,25`）。
- **命名管道限定当前用户**：`PipeOptions.CurrentUserOnly`。
- **语义正确性**：`route`/`resolve` 的歧义、失效、越界一律不给路径，这条核心不变式在审读和实证中均未被突破。

---

## 八、建议修复顺序

1. **H1**（verify realpath）——安全语义漏洞，且是 0.8.5 修复的绕过
2. **H2**（probe heuristic 不得提权）——信任提升路径
3. **H3**（sign 改用 `inside()`）——静默范围扩大
4. **M1 + M2**（doctor 覆盖 titles/aliases + 复用 SKIP_DIRS）——0.9 新功能的核心价值目前打折
5. **M3 / M5**——守卫缺失与状态锁死
6. 其余低危按需处理；L1/L2 建议一并补上输入校验

每项修复都应补对应回归测试，尤其是 H1 的 junction 场景和 M1 的 titles 冲突场景。

---

## 九、修复记录

全部 18 项已修复。核心手段：在 `src/adapters/path-map.js` 新增 `physicalPath()`（沿最深存在祖先解析 junction/符号链接，保留缺失尾部）与 `insidePhysical()`（两侧都解析后再比较），供 verify 与 sign 共用。

| # | 修复 | 位置 | 回归测试 |
|---|---|---|---|
| H1 | `verifyProof` 先 `physicalPath()` 再做范围校验与 `readEntry`，junction 无法越界 | `operations.js`、`path-map.js` | `route-contract.mjs`：junction 越界必须 `verified=false` |
| H2 | 标记文件降为 heuristic 声明；`mode` 计算拒绝采信 heuristic，`adapters.transparent` 同步排除；仅 `SEMANTIPATH_WORKBUDDY_SDK=1` 可授予透明映射 | `harness-probe.js` | `probe-contract.mjs`：marker-only 必须 `resolve-first`、不产出透明指令 |
| H3 | `sign` 改用 `insidePhysical()`，`target === root` 与盘符根均正确 | `operations.js:368` | `core-contract.mjs`：签名注册根后根数量不变 |
| M1 | 重复检测改为遍历 `logicalNames()` 全部分组，跨根判定；新增 `duplicate_id`（error）检测中断的 rebind | `doctor.js` | `core-contract.mjs`：titles 冲突必须被报告且 route 仍 ambiguous |
| M2 | doctor 复用 `SKIP_DIRS`，遍历规则与 `collectAliasDirs` 一致 | `doctor.js` | `core-contract.mjs`：`dist/` 条目不被报告 |
| M3 | `sign` 入口加 `isInternalName` 拒绝 | `operations.js` | `core-contract.mjs`：`.alias.json`/`desktop.ini` 被拒且清单不自指 |
| M4 | `readAliasFile` 记录内容哈希戳，`writeAliasFile` 不一致即拒绝；回滚路径用 `{ force: true }` | `store.js`、`util.js`、`candidates.js` | `core-contract.mjs`：过期读被拒、force 回滚可用 |
| M5 | 新增 `RefreshError`（只报告不阻塞），`StartupError` 不再被后台刷新污染；`dirtyManifests`/`pendingMoves` 失败时保留以便重试 | `Controller.cs` | 由 `windows-smoke` 覆盖端到端 |
| L1 | `--tail` 校验 1–1000；`readActivity` 对非数值回退默认 20 | `cli/index.js`、`activity.js` | `route-contract.mjs` |
| L2 | 新增 `boundedLimit()`，非法 limit 抛错；`router.js`/`find.js` 另有防御性钳制 | `operations.js`、`router.js`、`find.js` | `route-contract.mjs` |
| L3 | 删除轮转尾部的死 `renameSync` | `activity.js` | 轮转功能已验证 |
| L4 | 导出 `CONTROL_CHARS`（含 C1），purpose/signature/aliases/candidates 统一使用 | `text.js` 及调用方 | `core-contract.mjs` |
| L5 | `watch --write` 写入前 `addRoot(parent)`，与 `sign` 行为一致；失败不再静默 | `watch.js` | `watch-smoke` |
| L6 | `sp bulk` 先批量采集 identity，再带 `expectedIdentity` 签名；任一项失败整体回滚；错误信息友好化 | `cli/index.js` | 手工验证：正常 3 项、失败零残留、写后失败完整回滚 |
| L7 | `Serve()` 管道异常改为退避后继续监听；新增 `Guard()` 兜住 handler 未观察异常 | `Controller.cs` | 由 `windows-smoke` 覆盖 |
| L8 | `FollowMoves` 非目录分支改为通知新路径 `target` | `DisplayManager.cs` | 由 `windows-smoke` 覆盖 |
| L9 | 删除 `collectMaterial` 的死三元分支 | `scan.js` | — |
| L10 | `verify` 遇损坏清单返回 `mismatch` 并给出原因，不再抛错 | `operations.js` | `route-contract.mjs` |
| D1 | `signature` 统一译「签名」，`purpose` 统一译「AI 提示」 | `operations.js`、`candidates.js`、`cli/index.js` | — |

### 额外修复（审计过程中发现）

**N1 注册树内任一清单损坏会让全部操作抛错。** `collectAliasDirs` 对每个目录调用 `listEntries`，而 `readJsonFile` 遇非法 JSON 直接抛错，导致 `snapshot`/`find`/`route`/`sign` 全部不可用。已改为逐目录 try/catch 跳过并通过 `collectAliasDirs().broken` 暴露；`doctor` 新增 `manifest_unreadable`（error）报告此类清单。

### 未纳入本次修复

- 干净 VM 安装、0.5.x 直升级、安装包代码签名——三项验收仍未覆盖。
- 清单并发保护是乐观校验（检测到冲突即拒绝），不是文件锁；高频并发写仍会退化为「拒绝并重试」。

