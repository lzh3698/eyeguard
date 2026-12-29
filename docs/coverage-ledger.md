# 组合测试与覆盖台账

本台账对应 `REVIEW_SPEC.md` 阶段 2/3 的组合覆盖要求：小空间全组合、核心维度两两、
高风险三三、组合 ID、未覆盖原因。台账中的数字由生成器实际运行得出，不是手写估计。
2026-12-10 的全量复审、红队反例与独立复审记录见
`docs/review-report-2026-12-10.md`。2026-12-12 的全量复审（功能宇宙复校验、
矩阵过期修正、变更面深审与新组合回归）见 `docs/review-report-2026-12-12-full.md`。

## 1. 生成器

- 实现：`src/coverage/matrix.ts`
- 维度与约束：`src/coverage/matrices.ts`
- 算法：枚举全部满足约束的完整组合 → 拆成 strength 元组 → 按“最稀缺元组优先 +
  单行新增覆盖最大”的贪心策略选行，直到每个合法元组至少出现一次
- 可复核：`verifyCoverage()` 独立枚举合法元组并与结果比对；缺失列表非空即失败
- 保护：组合空间超过 `maxAssignments`（默认 250000）直接报错，不静默降级
- 约束返回 `false` 的组合是“物理上不存在”，不计入覆盖，也不允许出现在结果中；
  未覆盖/豁免必须在本台账登记

## 2. 单元级：结论引擎组合

### 2.1 结论引擎核心 6 维两两组合（C-P-VERDICT）

维度与取值：

| 维度 | 取值 | 取值数 |
| --- | --- | --- |
| checkType | deterministic / protocol / metric / vision / subjective / probe / uncompiled | 7 |
| status | pass / fail / unknown_evaluated / unknown_unevaluated / manual / uncompiled | 6 |
| allowUnknown | false / true | 2 |
| baseline | not_applicable / approved / candidate / mismatch / missing | 5 |
| diff | not_applicable / compared_same / compared_over / no_screenshot / no_baseline / error | 6 |
| critic | off / evaluated_pass / evaluated_low / evaluated_conflict / evaluated_issues / rules_only / all_failed / no_screenshot | 8 |

- 全组合空间：20,160
- 约束（双向）：
  - 基线与差异必须同时为 `not_applicable`（非 Web 路径）；
  - `checkType=uncompiled` 与 `status=uncompiled` 互为充要条件；
  - `status=manual` 与 `checkType=subjective` 互为充要条件（主观项只由人工复核产出）；
  - 基线与差异必须符合真实运行路径（2026-12-12 逐条对照 `src/run.ts`
    `evaluateBaselineAndDiff` 修正）：`missing` 只伴随 `no_screenshot`；`candidate`
    只伴随 `no_baseline`（`require_approval` 首跑分支；自动批准分支返回 `approved`）；
    `approved` 伴随比对结果、`no_screenshot` 或 `error`；`mismatch` 只在截图已采集后
    产生，因此不能伴随 `no_screenshot`；
  - 孤立 `status=not_run` 不计入：真实运行中它只在场景动作失败时产生，并同时带
    `input.error`；本矩阵不建模 `error` 维度，该路径由 `test/verdict-engine.test.ts`
    的“场景异常与未编译检查”用例覆盖。
- 合法两两元组：**431**
- 生成行数：**58**
- 覆盖：**431/431（0 缺失）**，非法行 0
- 测试：`test/combination.test.ts` 中逐行注册子用例，名称带 `C-P-VERDICT-001…058`；
  另有 `C-P-VERDICT 约束必须与 evaluateBaselineAndDiff 的真实返回路径一致` 用例
  断言真实路径允许、不可发生组合拒绝
- 判定方式：每行调用真实 `evaluateSceneVerdict()`，再与测试内独立重写的规则表比对，
  不复用引擎实现

### 2.2 高风险三三组合（C-T-VERDICT）

维度与取值（代表性取值）：

| 维度 | 取值 | 取值数 |
| --- | --- | --- |
| checkType | deterministic / protocol / metric / vision / subjective / probe | 6 |
| status | pass / fail / unknown_evaluated / unknown_unevaluated / manual | 5 |
| allowUnknown | false / true | 2 |
| baseline | not_applicable / approved / candidate / missing | 4 |
| diff | not_applicable / compared_same / compared_over / no_screenshot / no_baseline / error | 6 |

- 全组合空间：1,440
- 约束：与两两矩阵相同（基线/差异成对且符合真实路径、manual/subjective 成对）
- 合法三元组：**563**
- 生成行数：**138**
- 覆盖：**563/563（0 缺失）**，非法行 0
- 测试名称带 `C-T-VERDICT-001…138`
- 重点覆盖两两容易漏掉的交互：视觉 unknown × `allow_unknown` × 基线候选/缺失 ×
  差异超阈值/无截图、主观项失败不误阻断等。`diff` 必须进入三三维度，且必须包含
  `no_baseline` 与 `error`：候选基线只可能在 `no_baseline` 出现，`approved`/`mismatch`
  的比对异常是高风险恢复路径；缺这两个取值会把候选/异常路径排除在覆盖之外。

### 2.3 其它单元组合

| 组合 | 位置 | 说明 |
| --- | --- | --- |
| 生成器自身（两两/三三、约束、稳定性、错误输入、缺行检出、分隔符标签、NaN 上限） | `C-P-MATRIX` / `C-T-MATRIX` | 7 个顶层用例，全部通过 |
| proto 编解码随机组合 | `test/property.test.ts` | 300 轮随机字段值往返 |
| p95 / 脱敏随机组合 | `test/property.test.ts` | 各 200 轮 |
| 检测器投票 2~8 组合 | `scripts/acceptance-consensus.mjs` | pass/fail/absent/unknown/conflict/例外 |
| 视觉评审状态机 | `scripts/acceptance-p2c.mjs` | 10 种状态 × 80 条断言 |
| 基线状态机 | `scripts/acceptance-p3d.mjs` | 首次/未变/漂移/大改/篡改/视口/审计 |

### 2.4 增量修改组合（C-I，2026-12-12 全量复审更新）

针对本次工作区变更，测试文件 `test/incremental-combinations.test.ts`（14 个顶层用例）、
`test/scene-collision.test.ts`（C-I-14）、`test/spec-approval-null.test.ts`（C-I-16）与
`test/issue-count.test.ts`（C-I-17）。`node --test test/incremental-combinations.test.js`
实际输出 **83/83 通过**（含子用例）；C-I-14 为 1 个顶层 + 3 个子用例：

| 组合 ID | 涉及功能 | 维度取值 | 子用例 | 结果 |
| --- | --- | --- | --- | --- |
| C-I-01 | 三态结论 × 基线漂移 | baseline `approved/candidate/missing` × drift `ok/watch/alert` | 9 | 9/9 |
| C-I-02 | 风险预算 × 成本上限 | maxCostUsd `未配置/1` × unpriced `0/2` × cost `0.5/1/1.5` | 12 | 12/12 |
| C-I-03 | 变形关系终态比较 | state_path `有/无` × 取值 `相等/不等/缺失` | 5 | 5/5 |
| C-I-04 | 监控回归种子合并 | 首次/复发 × 本次出现 `1/3` | 4 | 4/4 |
| C-I-05 | 基线 meta 结构校验 | 合法 + viewport 长度/类型、approvedAt、runId、sha256 畸形 | 6 | 6/6 |
| C-I-06 | 桌面日志尾部读取 | 短文件/恰好上限/超上限/多字节边界/缺失/目录 | 6 | 6/6 |
| C-I-07 | 运行目录与 result 结构 | runId `合法/../a/b/a\\b` × result `合法/null/缺 summary/scenes 非数组/目录缺失` | 8 | 8/8 |
| C-I-08 | 非 HTTP 启动命令就绪 | 晚监听 `400ms/ready_wait_ms=1200` × 立即退出 `exit 3` | 2 | 2/2 |
| C-I-09 | 安全发现指纹 | 行号 `10/99` × 重复合并 × 包版本 `1.0.0/2.0.0` | 3 | 3/3 |
| C-I-10 | SBOM 许可证 | 单许可证/SPDX 表达式/同坐标重复合并冲突 | 3 | 3/3 |
| C-I-11 | 启动日志不可写 × stop 清理 | 只读日志文件 × 非 HTTP 启动 × stop 超时竞争 | 1 | 1/1 |
| C-I-12 | 非 npm 生态 purl | `go.mod` / `composer.lock` × namespace 分隔符 | 2 | 2/2 |
| C-I-13 | 桌面窗口标题匹配 | helper/recorder × 正则/原生括号标题 × 不匹配 | 5 | 5/5 |
| C-I-14 | 场景名 × 文件系统折叠 | `Home/home`、`home/home.`、可区分名 × win32/darwin/Linux | 3 | 3/3 |
| C-I-15 | 覆盖率门禁 × 未完成证据 | 场景 `error/正常` × 游历 `failed/completed` × required 场景/检查类型 | 4 | 4/4 |
| C-I-16 | 规格审批根节点 × 畸形 JSON | `null` / `[]` / 标量 → 可控 `invalid` | 3 | 3/3 |
| C-I-17 | 趋势/soak 问题计数 × 失败类型 | deterministic（含 protocol/metric/probe）× vision × visual conflict | 4 | 4/4 |

覆盖结论：
- 新增 C-I-08 直接证明了本次修复的“非 HTTP 启动命令不能只等 250ms”语义；回归前
  固定 250ms 时，`p2f` 的 embedded protocol-session 出现 `ECONNREFUSED 127.0.0.1:5213`
  （真实运行输出见 `docs/review-report-2026-12-11-incremental.md`）。
- C-I-01 使 `verdict/engine.js` 行覆盖从 98.18% 提升到 100.00%（`npm test` 输出）。
- C-I-09/C-I-10 直接回归本轮发现的两个安全回归：指纹加入行号导致例外失效、
  SBOM 许可证改成 CycloneDX `{ license: { name } }` 后重复坐标合并丢失许可证；
  修复后 `acceptance-security.mjs` **132/132、784 断言**通过。
- C-I-11 复现并回归 2026-12-12 复审发现的 `start-command` 清理挂起：日志文件只读时
  写流在 cleanup 前已 `error`，旧实现等待不会到达的 `finish`，`stop()` 超时；修复后
  `stop()` 在 2s 竞争内返回。修复前本机实测 `result: TIMEOUT`，修复后 `78/78`。
- C-I-12 回归 Go/Composer purl 的 namespace 编码：旧实现整体 encodeURIComponent 生成
  `pkg:golang/github.com%2Fgorilla%2Fmux`，修复后保留 `/`。
- C-I-13 回归桌面窗口标题语义：`config/load.ts` 把 `window_title` 当正则校验，旧实现
  无条件 `[regex]::Escape` 使 `Notepad.*untitled` 这类正则永远匹配不到；PowerShell 实测
  正则标题 True / 转义后 False，修复为「正则 OR 字面量」双模式。
- C-I-14 回归场景名目录折叠：新加的冲突检测按 `safeSegment` 原值比较，Windows/macOS
  大小写不敏感、Windows 忽略尾随点，`Home/home`、`home/home.` 仍会写同一目录；
  修复后按平台折叠，配置加载阶段拒绝。
- C-I-15 回归覆盖率门禁：`failed` 游历不再算 `probe` 覆盖，带 `error` 的场景不计入
  `required_scenes` 且 note 明确列出未完成场景；修复前两条路径都会虚增覆盖。
- C-I-16 回归规格审批根节点畸形：`null`/`[]`/标量原本在 `approval.schema` 处抛
  TypeError，现在返回可控 `invalid`。
- C-I-17 回归趋势/soak 问题计数：`deterministicFailures` 已含 protocol/metric/probe，
  趋势不得再单独相加；同时必须补 `visionFailures`，否则视觉失败在趋势/soak 中消失。
- 日志截断语义：`DesktopLogInfo` 新增 `truncated` 标志，桌面/嵌入式超限日志不再写
  `error: '日志已截断'`（该字段被因果证据当作“日志不可读”），报告显示
  “N 字符（已截断）”。旧报告兼容：成本字段缺失时报告用 `?? 0`，手工用真实
  `result.json` 删除 `unpricedCalls` 后渲染，输出“0 次调用未计价”，无 `undefined`。
- 未纳入 C-I：`src/adapters/*-client.ts` 的网络故障矩阵继续由既有
  grpc / mqtt / ws 套件覆盖；本次只改错误处理与边界，未改变协议状态机。

## 3. 验收级：适配器 × 结果 × 入口（C-E）

`scripts/acceptance-matrix.mjs` 生成 3×2×2 的小空间全组合（12 行），全部真实执行：

| 组合 ID | adapter | variant | entry |
| --- | --- | --- | --- |
| C-E-001 | api | bug | cli |
| C-E-002 | api | bug | mcp |
| C-E-003 | api | pass | cli |
| C-E-004 | api | pass | mcp |
| C-E-005 | cli | bug | cli |
| C-E-006 | cli | bug | mcp |
| C-E-007 | cli | pass | cli |
| C-E-008 | cli | pass | mcp |
| C-E-009 | library | bug | cli |
| C-E-010 | library | bug | mcp |
| C-E-011 | library | pass | cli |
| C-E-012 | library | pass | mcp |

每行断言：CLI 入口断言退出码、三态结论、适配器声明、运行目录；MCP 入口断言三态结论、
适配器声明、运行 ID。pass 行断言零失败；CLI pass 行额外断言
`deterministic + protocol + metric` 三类检查同时存在。MCP 摘要没有 deterministic 计数，
只断言 `protocol_checks` / `metric_checks` 大于 0；三类型同时存在由同 adapter 的 CLI 行
证明。bug 行断言失败计数大于 0、结论为 `blocked`。MCP 入口通过 stdio 启动
`eyeguard mcp` 并调用 `run_check`。

## 4. 验收级：联合通道（C-T-JOINT-001 / C-P-JOINT-001）

现有演示只有 2 通道链路（api+web、api+cli）。本组合新增两条链路：

- **C-T-JOINT-001（三通道）**：api + web + cli，按顺序执行并验证：
  - API 创建商品 → 提取 `productId` / `productTitle`
  - Web 打开 `/product/{{productId}}`，断言标题来自 API
  - CLI 执行审计命令 → 提取 `auditOutput`
  - 联合检查读取三通道结论与变量
  - 断言：3 通道全部 `pass`、4 项提取且 0 失败、2 条联合检查通过、场景带联合标签
- **C-P-JOINT-001（双通道）**：api + library，验证 API 造数 + 库测试命令的跨适配器组合：
  - API 创建商品并提取 `productId`
  - library 通道执行 `node test-runner.mjs`，断言 `report.failed === 0`
  - 联合检查读取 API 变量与库通道结论
  - 断言：2 通道全部 `pass`、变量贯通、2 条联合检查通过

## 5. 未覆盖与豁免

| 项目 | 状态 | 原因 |
| --- | --- | --- |
| 适配器 × 全部 7 种检查类型 | 部分覆盖 | `vision` / `subjective` 需要真实模型或人工；`uncompiled` 由 p2a/p0 覆盖；E2E 只组合 deterministic/protocol/metric |
| 9 个适配器两两联合（C(9,2)=36） | 未覆盖 | 真实引擎（game2d/game3d/desktop）、硬件（embedded）、性能（perf）无法在同一 CI runner 稳定组合；当前覆盖 api+web、api+cli、api+library、api+web+cli |
| 真实引擎 / 硬件 / Linux 桌面 / 外部视觉模型 | 未覆盖 | 需要 Godot/Unity/Unreal/Cocos、物理串口/CAN、WSL/X11、真实模型服务；由对应手动专项覆盖，结果不混入 CI |
| 配置校验的维度组合 | 已由既有套件覆盖，未重复 | `acceptance-p2a`（66 条断言）、`p3h`（非法联合配置）、`p3f/p2f`（超时/畸形/部分失败） |
| 场景名 Windows 设备名（`CON`/`NUL`/`COM1`） | 未拒绝，风险低 | `safeSegment` 只做字符替换；以设备名命名的场景可能在 `ensureDir` 阶段得到系统错误而不是配置错误。本次未改动，登记为剩余风险 |
| `library.report_path` mtime 容差 | 语义收紧，未单独回归 | 2026-12-12 变更把 `mtime + 1000 < startedAt` 改为 `mtime < startedAt`；同一毫秒写入的旧报告可能被当成新产物。p2f 的“旧产物”用例使用明显过期时间，未覆盖同毫秒边界 |
| 真实 desktop / UIA / `window_title` | 脚本级回归，未跑真实窗口 | C-I-13 用 PowerShell 执行脚本中的 `Test-WindowTitle`（正则 + 原生括号标题），但未启动真实 UIA 应用验证 `Find-Window` 全链路 |
| 启动日志写入失败 | 已覆盖只读文件，未覆盖磁盘满/中途删除 | C-I-11 真实制造 EPERM 打开失败并断言 `stop()` 不挂起；ENOSPC、运行中删除目录等其它写错误未逐一注入 |
| 权限矩阵（角色×资源×操作） | 不适用 | 本工具无角色/租户模型；等价维度是“命令白名单/可信配置根 × 执行入口”，由 security 套件覆盖 |
| 产物检查项 `not_run` | 不在组合矩阵内 | 只在场景动作失败时产生，必然同时带 `input.error`；由 `test/verdict-engine.test.ts` 的“场景异常”用例覆盖，矩阵不把孤立 `not_run` 当作可发生状态 |
| `gate.requireAllChecksCompiled=false`、`diff=size_mismatch`、视觉 `severity=high`、控制台/网络开关 | 不在两两/三三矩阵内 | 这些是结论引擎的其它输入维度，已由 `test/verdict-engine.test.ts` 的专项用例覆盖；本矩阵只声明“核心 6 维两两/三三”，不声称覆盖全部引擎分支 |
| 逐行深审范围 | 部分覆盖 | 只对变更影响面 + 核心结论引擎（`src/verdict/engine.ts`）/验收链逐行阅读；`src/` 130 文件 51,699 行、`scripts/` 65 文件 31,755 行中其余域按既有套件回归，未逐行重审（“读过没看出问题”不作为证据） |
| 变异测试 | 未覆盖 | 仓库未引入变异工具（`devDependencies` 只有 `@types/node`/`@types/pngjs`/`tsx`/`typescript`）；主要验证在 `scripts/acceptance-*.mjs`（spawn CLI、真实进程），常规变异工具插桩不到这条链；全量运行还会显著拉长 CI。当前用独立规则表比对、`claims:check` 与属性测试补充，但不等于变异分数 |
| 并发/竞态组合 | 部分覆盖 | 例外文件（review-exceptions）已实测进程级并发写并加锁修复：`test/review-exceptions-concurrency.test.ts`（24 路同进程并发 + 添加/撤销混跑 + 过期锁接管）；黑盒实测 20 进程 × 18 轮共 360 次写零丢失（含加锁令牌校验后的复测；修复前 12 进程 6 轮丢 16 条、2 次写坏文件）。soak / monitor / 多分片并行仍只做冒烟；全局进程级交错注入未做 |
| monitor 强杀时的种子持久化 | 语义取舍，未注入 | 回归种子只在最终 `persist` 合并（消除逐轮重复累加）；进程在 finally 之前被强杀时，本轮新种子可能不落盘。C-I-04 只覆盖正常合并路径 |

豁免项必须在发布说明中保留，不能把“CI 全绿”表述为“全量组合已验证”。

## 6. 复现

```bat
rem 单元级两两/三三
node node_modules\typescript\bin\tsc -p tsconfig.test.json
node --test .tmp\test-build\test\combination.test.js

rem 验收级 12 行 + 三通道联合（需要先 build）
node node_modules\typescript\bin\tsc -p tsconfig.json
node scripts\acceptance-matrix.mjs
```

最近一次本地结果（2026-12-13，全量复审 + D-105 判定表 + D-201 编排 + D-202 报告转义 +
D-203 配置组装层 + D-204 表达式分支 + D-205 差异报告 + D-206 供应链 + D-207 状态机 +
D-208 verdict 分支 + D-209 MCP + D-210 CLI + D-211a 探索纯决策层 + D-212a 视觉投票后）：
单元 **591/591 通过**；全 `src` 覆盖率为单测 **50.29%** / 合并验收 **43.78%**
（c8 口径，
详见第 7 节），`matrix.js` 行覆盖 94.44%，`verdict/engine.js` 100.00%；组合验收
**72/72** 断言通过（12 行 + 三通道联合 + api+library 双通道）。两两矩阵 58 行 / 431
合法元组，三三矩阵 138 行 / 563 合法元组，均 0 缺失。CI 由分片 1 的 `matrix` 套件执行，
`--affected` 对 `src/coverage/`、`test/combination.test.ts`、`src/verdict/` 与四个演示
目录都会选中 `matrix`。`node scripts/acceptance-runner.mjs --shard 1` 本次 7 个套件
全部通过。

## 7. 全量覆盖率基线（2026-12-13，D-002/D-003/D-004）

> **2026-12-24 单测与合并刷新（当前）**
>
> - 单测（`npm test`，Windows，Node v24.22.3，177 个 `src` 文件）：2026-12-24 实测行 **66.29%** / 分支 **83.52%** / 74.90%（合并基线单测列为 66.27% / 83.50% / 74.90%，差异属 V8 计数抖动 ≤0.03pp），ratchet 通过。
> - 合并（2026-12-24 全部 **41 个非 security 验收套件**，含新增 `review-coverage`；`--update --keep` + `--reuse`，`measuredAt=2026-12-24T07:31:57.172Z`，日志 `.tmp/coverage-merged-41-20261224.log` / `.tmp/coverage-merged-41-reuse.log`）：验收单独行 **74.68%** / 分支 74.24% / 82.97%；单测列 66.27% / 83.50% / 74.90%；**合并行 81.78% / 分支 86.35% / 函数 89.58%**（177 文件），基线已刷新为 `docs/coverage-baseline.merged.json`（suites=41）。较 2026-12-23（40 套件）行 +0.09pp / 分支 +0.10pp / 函数 +0.04pp；`security` 专项仍由 `security-smoke` 独立，不混入合并口径。
> - 关键模块合并行（2026-12-24）：`run.ts` **100%**、`cli/index.ts` **84.60%**、`mcp/server.ts` **87.45%**、`report/html.ts` 与 `report/markdown.ts` 均 100%、`adapters/evaluate.ts` 99.59%、`config/load.ts` **100%**、`verdict/engine.ts` 100%。
> - 复现（2026-12-24，41 套件）：`EYEGUARD_COVERAGE_HEAP_MB=10240 node scripts/coverage-merged.mjs --suites=<全部 41 个非 security 套件，含 review-coverage> --update --keep`；若只需重建 c8 报告可加 `--reuse`（复用 `.tmp/v8cov-unit` / `.tmp/v8cov-acceptance`，不重跑构建/单测/验收）。
>
> **2026-12-23 单测与合并刷新（历史）**
>
> - 单测（`npm test`，Windows，Node v24.22.3，173 个 `src` 文件）：2026-12-23 实测行 **66.03%** / 分支 **83.35%** / 74.71%（合并基线单测列为 66.04% / 83.37% / 74.71%，差异属 V8 计数抖动 ≤0.03pp；2026-12-21 为 65.35%/79.95%/74.51%，2026-12-20 为 65.31%/79.63%/74.51%，2026-12-19 刷新时为 65.29%/79.38%/74.51%，盲审复跑 65.27%/79.35%/74.51%），ratchet 通过；`docs/coverage-baseline.json` 保留 50.29% / 68.85% / 60.71% 的保守下限。
> - 合并（2026-12-23 全部 **40 个非 security 验收套件**依次运行后，以 `node scripts/coverage-merged.mjs --suites=<40套件> --update --keep` + `EYEGUARD_COVERAGE_HEAP_MB=10240` 生成，`measuredAt=2026-12-23T11:00:24.840Z`，日志 `.tmp/coverage-merged-20261223-rerun.log`）：验收单独行 **74.57%** / 分支 74.16% / 82.93%；单测列 66.04% / 83.37% / 74.71%；**合并行 81.69% / 分支 86.25% / 函数 89.54%**（173 文件），基线已刷新为 `docs/coverage-baseline.merged.json`（suites=40）。较 2026-12-12 的 2 套件 43.78% 提升 37.91pp；2026-12-19 历史值（单测 65.27% / 验收 74.57%、分支 74.17% / 合并 81.62%、84.37%、89.54%）已被本轮刷新取代；`security` 专项仍由 `security-smoke` 独立，不混入合并口径；c8 报告在默认 4GB 堆 OOM 后已为脚本增加 `--reuse` 与 `EYEGUARD_COVERAGE_HEAP_MB`（默认 8GB）。
> - 关键模块合并行（2026-12-19 全 40 套件）：`run.ts` **100%**、`cli/index.ts` **84.60%**、`mcp/server.ts` **87.45%**、`report/html.ts` 与 `report/markdown.ts` 均 100%、`adapters/evaluate.ts` 99.59%、`config/load.ts` **99.43%**、`verdict/engine.ts` 100%、`adapters/library.ts` 83.64%。
> - 2026-12-19 新增 `test/soak-resume.test.ts`（3 个用例）与 `test/library-mtime.test.ts`（1 个用例），单测总数 826 → 830；2026-12-20 W-005 审计新增 evaluate 5 + baseline 3 + spec 3 + diff-adapter 9 共 20 个顶层用例，单测总数 830 → 850；2026-12-21 config 审计新增 16 个顶层用例（`test/config-audit.test.ts` 11 批），单测总数 850 → 866；2026-12-22 spec 注入式补测新增 1 个顶层用例、report 审计新增 21 个顶层用例（`test/report-audit.test.ts`），单测总数 866 → 888；2026-12-23 补跨平台变异回归测试（`test/scene-collision.test.ts` 新增 1 个子测试，`baseline-audit`/`config-submodules` 增加断言），单测总数 888 → **889**（`node --test --test-reporter=spec ".tmp/test-build/test/*.test.js"` 实测 889/889，0 失败/0 跳过）；合并采集全部 40 个非 security 验收套件均通过（含 p2c 超时场景 119/119、p3m 26/26、desktop-notepad 8/8、matrix 72/72）。
> - 复现：`node scripts/coverage-merged.mjs --suites=<40套件列表> --update --keep`；若仅 c8 报告阶段 OOM，可用 `EYEGUARD_COVERAGE_HEAP_MB=10240 node scripts/coverage-merged.mjs --reuse --update --suites=<40套件列表>`（`--reuse` 复用 `.tmp/v8cov-unit` / `.tmp/v8cov-acceptance`，不重跑构建/单测/验收；未加 `--keep` 时成功结束会清理临时目录）。
>
> 以下为 2026-12-12～13 建立基线时的历史记录，保留可追溯性。

2026-12-12 起 `npm test` 的覆盖率口径从「13 个文件白名单」改为「全 `src`」（含未加载
文件，按 0% 计），并用 **`NODE_V8_COVERAGE` + c8** 统一采集；ratchet 只升不降。
基线记录录制平台（`platform`）：单文件 ratchet 只在同一平台执行，跨平台只校验总体覆盖率，
避免 `process.platform` 专用分支被误判为覆盖率回退（2026-12-14 起）。

- 门禁脚本：`scripts/coverage-gate.mjs`（由 `npm test` 执行，约 40–60s）
- 合并脚本：`scripts/coverage-merged.mjs`（`npm run coverage:merged`）
- 单测基线：`docs/coverage-baseline.json`（schema `eyguard.coverage-baseline/2`）
- 合并基线：`docs/coverage-baseline.merged.json`（schema `eyguard.coverage-merged/1`）
- 更新基线：`npm run test:update-coverage` / `npm run coverage:merged:update`（需人工确认）
- 统计范围：source map 映射回 `src/**/*.ts`，共 **171 个文件**
- 容差：单文件 0.5pp；总体 0.5pp（V8 计数在两次运行间有约 0.1pp 抖动）

| 指标 | 单测（CI 门禁） | 单测 + p0/adapters 验收 | 旧口径（13 文件） |
| --- | --- | --- | --- |
| 行 | **50.29%** | **43.78%** | 87.13% |
| 分支 | **68.85%** | **62.68%** | 79.91% |
| 函数 | **60.71%** | **49.14%** | 91.96% |

关键模块（行覆盖，单测 → 合并）：`run.ts` 单测 **98.07%**（D-201 定向测量；语句口径，
分支 82.23%）、`cli/index.ts` 0% → **38.78%**、`mcp/server.ts` 0% → **39.74%**、
`adapters/evaluate.ts` 78.92% → **95.58%**、`config/*`（11 文件汇总）54.63% → **61.57%**；
拆分出的 `pipeline/aggregate.ts` 合并 **91.92%**、`pipeline/artifacts.ts` **70.41%**、
`pipeline/scene-finalize.ts` **25.54%**；`report/partials/*` 合并行 **25.80%–81.57%**，
两个入口薄壳 100%（各 1 行）。

口径说明：

- 旧口径只覆盖 202,005 B（约占编译产物 9.4%），不能代表全仓；新口径覆盖全部 169 个源文件。
- 合并口径目前只纳入 `acceptance-p0` 与 `acceptance-adapters` 两个套件（其余 36 个
  套件尚未采集），因此 43.78% 是**下界**。
- 未加载（单测 0%）的入口：`src/cli/index.ts`、`src/mcp/server.ts`；合并口径已由验收
  覆盖约 39%，直接单测仍由 D-209/D-210 补。
- 验证方式：把单测基线临时改成 99% 后门禁退出码 1；恢复后 `npm test` 通过（2026-12-12 实跑）。
- 度量为 c8/istanbul 行口径（只统计有语句的行）；与旧 Node 文本表（含空行/注释）不可直接比较，
  因此旧口径 87.13% 只作历史记录。
- D-101（2026-12-12）把 `config/load.ts` 拆成 11 个文件（薄壳 325 行）；配置汇总行覆盖
  单测 54.63% / 合并 61.57%，基线文件数 134 → 144。拆分只搬代码，未改任何配置语义。
- D-102（2026-12-12）把 `run.ts`（2,988 行）拆成 8 个 `pipeline/` 模块，最大 723 行；
  单测基线文件数 144 → 153，单测行 31.41% → 31.54%、合并 43.07% → 43.29%。各模块
  合并覆盖：`run.ts` 56.04%、`aggregate.ts` 91.92%、`artifacts.ts` 70.41%、
  `run-scene.ts` 23.43%、`scene-finalize.ts` 25.54%。拆分只搬代码，未改运行语义。
- D-103（2026-12-13）引入 `src/deps` 依赖注入：`default.ts`（真实 I/O）与 `fake.ts`
  （内存 fs / 固定时钟 / 确定性随机）分离，`explore`、`soak`、`record`、`runner` 四个
  目录不再直接 import `node:fs` / `node:child_process`。基线文件数 153 → 157，
  单测行 31.54% → 31.69%、合并 43.29% → 43.40%；新增 7 个 deps 用例把
  `record/keyframes.ts` 从 25.24% 拉回 33.98%（合并口径）。
- D-104（2026-12-13）把 `report/html.ts`（1,815 行）与 `report/markdown.ts`（1,514 行）
  拆成 10 个 `report/partials/*` 文件，入口各保留 1 行再导出；golden 快照证明 6 份
  输出逐字节未变。基线文件数 157 → 167，单测行 31.69% → 33.95%、函数 32.08% →
  35.50%，合并 43.40% → 43.49%。单测分支 62.50% → 59.13% 是**口径修正**而非回退：
  拆分前 c8 未能为这两个超大文件映射分支（基线分支为 0），拆分后首次计入
  504 个分支分母（已覆盖 166）；行与函数覆盖同时上升。已在 `docs/depth-backlog.md`
  D-104 条目显式记录，避免后续把该下降误读为质量退化。
- D-105（2026-12-13）把 `adapters/evaluate.ts` 的 schema 判定改为 23 条显式
  `SCHEMA_RULES`，`applySchemaRules` 返回命中规则 ID；新增 5 个用例逐条触发全部规则。
  单测行 33.95% → 34.29%、分支 59.13% → 60.64%、函数 35.50% → 36.91%，合并
  43.49% → 43.78%；`adapters/evaluate.ts` 单测行 44.72% → 78.92%、合并 76.40% →
  95.58%，分支 91.48%。
- D-201（2026-12-13）新增 `test/run-project.test.ts` 35 个编排用例，并把测试注入点与
  降级产物拆到 `pipeline/run-runtime.ts`（34 行）与 `pipeline/fallbacks.ts`（66 行），
  `run.ts` 723 → 661 行。定向测量 `run.ts` 语句覆盖 **98.07%**、分支 **82.23%**，仅
  `defaultLaunchBrowser`（需真实 Chromium）与联合场景浏览器回调未覆盖；全量单测行
  34.29% → **42.15%**、分支 60.64% → **65.59%**、函数 36.91% → **50.47%**。基线文件数
  167 → 169。覆盖提升来自真实编排分支，并连带覆盖 API/CLI 适配器、报告与落盘路径；
  不改变任何运行语义；合并口径未随本次重采，仍以 43.78% 作为下界。
- D-202（2026-12-13）新增 `test/report-escape.test.ts` 6 个用例，覆盖全字段 HTML 注入、
  属性转义、超长文本、空字段、旧 schema `cost.unpricedCalls` 兼容与三格式关键字段
  一致性。修复 HTML `verdictLabel` 未转义、`escapeHtml` 未剥离双向/不可见控制符、
  Markdown 直接输出原始 HTML 三类问题；Markdown 最终阶段仅保留有意输出的 `<br>`。
  单测行 42.15% → **42.16%**、分支 65.59% → **65.74%**、函数 50.47% → **50.54%**；
  3 个 golden 样例字节未变。
- D-203（2026-12-13）新增 `test/config-load-branches.test.ts`：44 个非法/冲突场景
  加缺省值、未知键、文件缺失与 release 联合场景用例。`config/load.ts` 组装层分支
  **92.66%**（定向测量）→ 超过 85% 目标；全量单测行 42.16% → **42.72%**、分支
  65.74% → **67.60%**、函数 50.54% → **50.91%**。拆分后的子模块分支仍低（`web.ts`
  约 17%、`security.ts` 约 38%、`vision.ts` 约 29%、`adapters.ts` 约 35%），已另立
  D-203b，不把 `load.ts` 的薄壳高分当作整层达标。
- D-204（2026-12-13）新增 `test/adapter-evaluate-branches.test.ts` 7 个用例，覆盖
  `getPath`、`p95`、表达式沙箱宿主函数/循环引用/非法类型/语法错误、`evaluateAdapterExpr`
  真值与错误详情、23 条规则的放行分支与循环元素 uniqueItems 兜底。`evaluate.ts`
  定向测量行 **99.60%**、分支 **96.89%**（此前单测行 78.92%）；全量单测行 42.72% →
  **42.76%**、分支 67.60% → **67.97%**。9 适配器声明与不可用路径由
  `acceptance-adapters` 复验 245/245。
- D-205（2026-12-13）新增 `test/diff-adapter.test.ts` 6 个用例，覆盖无参考、相同/新增/
  移除/变更、敏感键与 Bearer/JWT/脱敏哈希、JSON 深度/节点/文本变更上限、证据缺失/
  非法 JSON/结构无效/路径越界降级与标签映射。`diff/adapter.ts` 定向测量行 40.17% →
  **84.58%**、分支 **64.29%**；全量单测行 42.76% → **43.60%**、分支 67.97% →
  **68.31%**、函数 50.91% → **52.86%**。循环引用无法由磁盘 JSON 构造，已在
  `docs/depth-backlog.md` D-205 条目显式登记为后续扩展条件。
- D-206（2026-12-13）新增 `test/security-supply-chain.test.ts` 7 个用例，覆盖 8 生态
  purl、SBOM 许可证合并/冲突、许可证允许/禁止/复核/未知与 `failOnUnknown` 闭合、
  内置漏洞基线与 OSV 批量/详情查询失败闭合。`supply-chain.ts` 定向测量行 23.77% →
  **49.71%**、分支 **58.11%**；全量单测行 43.60% → **44.49%**、分支 68.31% →
  **68.31%**（V8 抖动 0.01pp，在 0.5pp 容差内）、函数 52.86% → **54.19%**。
- D-207（2026-12-13）新增 `test/state-machines.test.ts` 8 个用例，覆盖基线安装/
  归档/畸形 meta、审批影响 create/unchanged/replace/size_mismatch/force、审批日志
  容错、性能基线 missing/matched/regressed/environment_mismatch、规格
  missing/approved/幂等/篡改/expired、例外 none/applied/审计/过期/invalid/撤销，
  并修复 `validateExceptions` 对 null/数组根节点的 TypeError。定向测量：
  `baseline/store.ts` 100%、`baseline/approve.ts` 100%、`baseline/perf.ts` 92.69%、
  `baseline/governance.ts` 73.43%、`spec/engine.ts` 70.90%、
  `review-exceptions/engine.ts` 77.31%。全量单测行 44.49% → **45.98%**、分支
  68.31% → **69.06%**、函数 54.19% → **57.00%**。
- D-208（2026-12-13）新增 `test/verdict-engine-boundaries.test.ts` 4 个用例，覆盖
  视觉 unknown / Critic / 录屏 / 帧间 / 时序 / 探针 / 重放 / 剧本 / 游历 / 基线差异的
  缺省分支。`verdict/engine.ts` 定向测量行 **100%**、分支 **100%**（此前分支 85.71%）；
  全量单测分支 69.06% → **69.43%**。变异门禁按 D-208「与 P4 联动」保留在 P4，不在
  本次冒充完成。
- D-209（2026-12-13）新增 `test/mcp-server.test.ts` 3 个用例，通过 `InMemoryTransport`
  覆盖 15 个 MCP 工具、非法参数/目标缺失/未启用能力/结果缺失四类错误路径与并发队列；
  给 `startMcpServer()` 增加 `transport` 注入口，修复 `version.ts` 在测试编译目录找不到
  `package.json` 的路径问题。`mcp/server.ts` 定向测量行 0% → **53.89%**、分支 **41.48%**；
  全量单测行 45.98% → **48.01%**、函数 57.00% → **58.24%**，分支 69.43% → **68.97%**。
  分支下降是 MCP 大量未走分支首次进入分母的度量归一化（与 D-104 同类），不是回退；
  已在 depth-backlog D-209 显式记录。
- D-210（2026-12-13）新增 `test/cli.test.ts` 4 个用例，覆盖 29 个子命令 `--help`、
  15 个必填参数缺失、未知命令、配置缺失/项目不匹配/运行 ID 路径越界，以及真实
  `run` 的 0/2 退出码。`cli/index.ts` 定向测量行 0% → **29.09%**、分支 **89.47%**；
  全量单测行 48.01% → **48.90%**，分支 68.97% → **68.80%**、函数 58.24% → **58.15%**。
  后两者是 CLI action 实现首次进入分母的度量归一化，已在 D-210 记录。
- D-211a（2026-12-13）新增 `test/explore-pure.test.ts` 5 个用例，覆盖预算解析/合并、
  三态结论、不变式、快照指纹与规划器的模型失败/解析重试。定向测量 `budget.ts`
  100%、`verdict.ts` 100% / 分支 88.24%、`invariants.ts` 95.77%、`planner.ts`
  78.45%、`snapshot.ts` 27.21%；全量单测行 48.90% → **49.51%**、分支 68.80% →
  **68.71%**（探索分支首次进入分母）、函数 58.15% → **59.43%**。浏览器集成
  （页面崩溃/状态图重建/混沌最小化/buildBugs）另立 D-211b。
- D-212a（2026-12-13）新增 `test/vision-judge.test.ts` 4 个用例，覆盖视觉 schema
  降级、双模型一致/冲突/unknown/高严重度失败、单模型失败闭合与全部失败
  `all_failed`、未启用/无截图/only_on_diff 短路。定向测量 `vision/judge.ts` 行
  **87.92%** / 分支 **87.50%**、`schema.ts` 94.49%、`provider.ts` 94.74%；全量单测
  行 49.51% → **50.29%**、分支 68.71% → **68.85%**、函数 59.43% → **60.71%**。
  game/temporal 浏览器集成另立 D-212b。
- D-212b（2026-12-14）新增 `test/temporal-game-integration.test.ts` 10 个用例，使用
  可注入 fake Page / fake CDP session / fake 帧源覆盖 `frame-decode`（亮度/色度/子块
  /区域裁剪）、`compareReplayRuns`（失败、帧数、块数、阈值、异常上限）、
  `captureTimeline`（完成/页面错误/超时/执行异常，新增测试注入点 `deadlineMs` /
  `pollIntervalMs`，生产默认不变）、`captureScreencast`（双帧 worker 解码、时间归一化、
  宽度上限、逐帧 ack、零帧/坏帧闭合）、`runGridTraversal`（脚本路径/出界/穿墙/卡住/
  探针异常/非法航点）、`runNavmeshTraversal`（路径/坠落/探针异常/节点缺失/无边/步数
  上限）与 `evaluateScriptedExpectations`（命中/缺失/多余/越界/探针失败/采样失败）。
  全量单测行 50.29% → **52.69%**、函数 60.71% → **64.35%**，分支 68.85% → 68.83%
  （新增文件首次进入分母的归一化，0.02pp 在容差内）；`npm test` 601/601。
- D-211b（2026-12-14）新增 `test/explore-browser-integration.test.ts` 6 个用例，使用
  可注入 fake Page/BrowserContext 覆盖：base_url 打开失败闭合；状态图创建/回访与
  S1→S2→S1 两条边、步骤与策略档案落盘；空页面直接结束且不调用决策模型；步数/tokens
  预算耗尽与决策模型连续非法 JSON 收尾；死按钮识别 → `buildBugs` 复现为 `BUG-001`
  （最小化只保留探针）；3 条长轨迹在 24 次重放预算下得到
  reproduced/reproduced/budget_exhausted，耗尽后不再打开页面。定向测量
  `explore/loop.ts` 行 **71.40%** / 分支 **64.81%**、`repro.ts` 行 **68.88%** /
  分支 **45.65%**、`planner.ts` 行 **82.56%**、`actions.ts` 行 **68.96%**；
  `snapshot.ts` 的 DOM 遍历在浏览器执行，Node 侧 fake `evaluate` 无法计入，仍为
  27.21%。全量单测行 52.69% → **55.17%**、函数 64.35% → **66.94%**，分支 68.83% →
  68.46%（新集成文件首次进入分母的归一化，0.37pp 在门禁容差内）；`npm test` 607/607。
- D-203b（2026-12-14）新增 `test/config-submodules.test.ts` 33 用例、
  `test/config-actions.test.ts` 17 用例、`test/config-adapters.test.ts` 13 用例、
  `test/config-security.test.ts` 15 用例，覆盖 `config/` 8 个子模块：基础动作/
  模板/蜕变关系分派（actions）、API/CLI/库/perf 四种传输/嵌入式/桌面/游戏
  （adapters）、风险预算/门禁 profile/覆盖率门槛/容器镜像/沙箱/外部扫描器/
  DAST/许可证（security），以及 Web/场景/视觉/联合通道的缺省与冲突。全量单测
  定向测量：`web.ts` 100% / 分支 100% / 函数 100%、`scenes.ts` 100/100/100、
  `vision-provider.ts` 100/100/100、`vision.ts` 100/100/100、`joint.ts` 行
  99.01% / 分支 **96.78%**、`actions.ts` 行 100% / 分支 **97.99%**、`adapters.ts`
  行 99.61% / 分支 **99.45%**、`security.ts` 行 100% / 分支 **99.71%**。全量单测
  行 55.17% → **57.06%**、分支 68.46% → **76.72%**、函数 66.94% → **67.57%**；
  `npm test` 685/685。
- D-213（2026-12-14）新增 `scripts/assertion-audit.mjs`：从 `config/` 11 个源码文件
  的 332 条 `throw new ConfigError` 校验中，按种子 20261214 随机抽 50 条，删除
  单条 `throw` 后运行对应测试文件。结果 50/50 测试失败（变异被杀），存活率
  **0.0%**，低于 10% 阈值。逐条明细见 `docs/assertion-audit-2026-12-14.md`；
  该抽查是 W-005 中 Stryker 接入前的替代证据，不替代 D-401 的全仓变异分数。
- D-301a（2026-12-14）新增 `test/contract/adapter-kit.ts` 与
  `test/adapter-contract.test.ts`：api / cli / library / perf / embedded 各 6 类契约
  （正常、超时、畸形返回、部分失败、取消释放、重试幂等），全部本地假驱动、无浏览器/
  无设备。全量单测行 57.06% → **58.12%**、分支 76.72% → **76.69%**、函数 67.57% →
  **68.46%**，`npm test` **690/690**；分支 0.03pp 波动属新增用例文件进入分母的归一化，
  在 0.5pp 容差内。`web/game2d/game3d/desktop` 归 D-301b，未计分。
- D-301b（2026-12-14）新增 `test/contract/browser-driver.ts`（可注入失败模式的
  fake Page/BrowserContext）与 web/game2d/game3d 各 6 类契约。全量单测行 58.12% →
  **58.97%**、分支 76.69% → **76.16%**、函数 68.46% → **68.75%**，`npm test`
  **693/693**；分支下降是新增 driver 分支首次进入分母的归一化。`desktop` 归 D-301c。
- D-301c（2026-12-14）`desktop.ts` 助手启动改走 `getDeps().spawn`，新增
  `test/contract/desktop-driver.ts`（假 PowerShell 助手 + 失败注入）与 desktop 6 类
  契约。全量单测行 58.97% → **59.97%**、分支 76.16% → **75.94%**、函数 68.75% →
  **70.03%**，`npm test` **694/694**；分支小幅下降同样是新增驱动分支进入分母。
  真实 Windows UIA 链路仍归 D-304，未计分。
- D-301c 稳定性补丁（2026-12-15）cli「取消后资源释放」用例先删除旧 PID 文件，
  再以 2s 超时并发等待子进程写 PID，修复高负载下 Node 启动慢于 300ms 时的
  `child.pid` ENOENT 假失败。契约 9/9 连续两轮通过，全量 **694/694**；行
  **59.97%**、分支 **75.95%**、函数 **70.03%**（分支 0.01pp 属执行路径波动，
  在 0.5pp 容差内）。
- D-504（2026-12-15）新增 `test/run-concurrency.test.ts`（8 个并发 run、8 个视觉
  缓存键、8 次趋势构建/保存）与 `scripts/check-concurrency.mjs`（8 个独立 CLI
  进程）。跨进程 **8/8 退出码 0、8 个唯一运行目录、8 份有效 result.json**；修复
  `ensureSafeDir` 首次创建 `.eyeguard` 的 EEXIST 竞态。全量单测 **700/700**；行
  **60.80%**、分支 **75.39%**、函数 **71.15%**（新覆盖 run 路径进入分支分母，
  仍高于 ratchet 下限 68.85%）。
- D-505（2026-12-15）新增 `src/perf/gate.ts`（比较逻辑）与 `scripts/perf-gate.mjs`
  （5 条核心路径 × 25 采样，每样本重复多轮）；基线 31.21/113.03/106.62/101.67/
  95.51ms，compare 6 轮通过（≤1.13x），`--self-test` 5/5 拦截确定性 25% 退化。全量单测 **700/700**；行 **60.80%**、
  分支 **75.39%**、函数 **71.15%**（171 文件，ratchet 通过）。
- D-404（2026-12-16 接入，2026-12-17 扩到 10 模块）新增 `scripts/mutation-gate.mjs` 与
  `test/mutation-gate.test.ts`（4 个用例）：按源码/测试相对 import 依赖闭包选择变异模块，
  全局文件与空清单回退全量，文档变更显式跳过；`security.yml` 增加 `mutation` job（PR 增量、
  夜间全量，180 分钟超时）与双平台 `mutation:check`。D-403（2026-12-17 分数目标达成，2026-12-22 审计闭环）：
  `run.ts` 96.96%、`config/*` **98.60%**、`report/*` **99.04%** 与 `diff/adapter.ts` **94.65%**（2026-12-20 rerun7；2026-12-17 分数目标达成时为 86.67%）全部登记；`config/*` 2026-12-21 rerun10 补测 11 批 16 个顶层测试后 5,998 杀死/76 存活/9 无覆盖、85 条全部登记等价；`report/*` 2026-12-22 新增 `test/report-audit.test.ts` 21 个顶层测试后 rerun9（36m51s）7,044 杀死/0 超时/66 存活/2 无覆盖、68 条全部登记等价；
  新增 `test/run-targeted.test.ts`（16 → 45 用例，新增 29 个）、`test/config-template.test.ts`、报告扩测（含 48 个场景变体、
  231 个结果变体、48 条复核规则的哈希快照与 `rich.json`）以及 `test/diff-adapter-*.test.ts` 6 个
  测试文件/20 个用例与 `test/config-audit.test.ts`。已登记 10 模块全部 ≥70%，核心 8 模块组全部达标（2026-12-22 更新：verdict-engine **98.23%**，722 杀死/13 存活全部豁免；diff-adapter **94.65%**，1,756 杀死/48 超时/80 存活/22 无覆盖并全部登记等价；config **98.60%**，5,998 杀死/76 存活/9 无覆盖并全部登记等价；report **99.04%**，7,044 杀死/66 存活/2 无覆盖并全部登记等价）：verdict-engine 98.23%、
  matrices 100.00%、evaluate **98.17%**、diff-compare 97.50%、diff-adapter **94.65%**、baseline **96.25%**、
  spec **96.51%**、report **99.04%**、config **98.60%**、run 96.96%；合计 19,053 变异体、18,626 杀死、
  65 超时、322 存活、40 无覆盖、0 错误，98.10%（covered 98.31%）。
  已逐条审计并登记等价豁免 362 条（`diff-compare` 2 条、`verdict-engine` 13 条、`run` 18 条含 2 条无覆盖回退文案、`evaluate` 12 条含 1 条无覆盖、`diff-adapter` 102 条含 22 条无覆盖、`config` 85 条含 9 条无覆盖、`baseline` 35 条含 3 条无覆盖、`spec` 27 条含 1 条无覆盖、`report` 68 条含 2 条无覆盖；合计存活 322 条、无覆盖 40 条），**未豁免 0**，按模块与文件清点见 `docs/mutation-survivor-audit.md`。全量单测 Windows **889/889**（2026-12-23 实测，0 跳过、0 失败）与 WSL Ubuntu **823 项（820 通过、3 项平台条件跳过、0 失败，2026-12-18 版本，未随 2026-12-19/20/21/22/23 新用例重跑）**（修正摘要 golden 路径分隔符跨平台比较）；
  行 **66.03%**、分支 **83.35%**、函数 **74.71%**（173 文件，2026-12-23 实测，ratchet 通过）。真实 CI（2026-12-19/20 回填）：schedule run `50393023139`（`bccd2de`）全量 10 模块 mutation success（51.6min）；push master run `50434605725`（`649cb01`）全量 10 模块 mutation success（33.5min）且双平台 unit、5 个验收分片、security-smoke 全绿；PR run `50429371242`（`9335773`）mutation（33.3min）+ `pr-acceptance`（7min）success；PR #14 run `50615224816`（`b862201`）全量 mutation success（约 34.0min）+ `pr-acceptance` success（约 7.0min）+ 双平台 unit success，合并 `808cfbe`；PR #16（`f6a8911`）PR run `50796771056`（attempt 2）mutation 全量 success（36m10s）+ pr-acceptance 重跑 success（7m07s）+ 双平台 unit success，push run `50796761403`（attempt 2）mutation（53m36s）+ pr-acceptance 重跑 success（7m03s）+ 双平台 unit success，合并 `16a499f650c8f6f0d79ccdca1bc5d05fb31aaa7d`；PR #18（`3a09aec`）PR run `51087421520` 全量 10 模块 mutation success（61m15s，10 模块均 PASS；Linux 下 baseline 96.14%/config 98.54%/run 96.96% 与 Windows 96.25%/98.60%/96.96% 存在平台差异，主表仍以 Windows 为准）+ `pr-acceptance` success（6m26s）+ 双平台 unit success，push run `51087408209` 按变更闭包仅选 `report` mutation success（21m31s）+ `pr-acceptance` success（6m21s）+ 双平台 unit success，合并 `b5dda756c653fa31d43251fa2a634fc92f8385ab`。

## 7.1 2026-12-26 合并覆盖率基线刷新（W-002，53 套件）

- 命令：`EYEGUARD_COVERAGE_HEAP_MB=10240 node scripts/coverage-merged.mjs --suites=<全部 53 个非 security 套件> --update --keep`（日志 `.tmp/coverage-merged-53-20261226.log`）。
- 基线：`docs/coverage-baseline.merged.json`（`measuredAt=2026-12-26T01:23:45.713Z`，suites 53、files 208）。
- 结果：单测 68.70% / 83.68% / 77.57%，验收单独行 76.69% / 72.71% / 87.12%，合并 **83.21% / 86.08% / 91.32%**（行/分支/函数）；较 2026-12-24 的 41 套件基线（81.78% / 86.35% / 89.58%）行 +1.43pp、函数 +1.74pp、分支 -0.27pp（新增规则扫描分支计入分母，仍高于 ratchet 下限）。
- 新增纳入套件：`diff-review`、`proof-evidence`、`review-clusters`、`metrics`、`config-review`、`code-review`；全部 53 套件真实执行通过。

## 7.2 2026-12-26 合并覆盖率基线刷新（W-002，54 套件）

- 命令：`EYEGUARD_COVERAGE_HEAP_MB=10240 node scripts/coverage-merged.mjs --suites=<全部 54 个非 security 套件> --update --keep`（日志 `.tmp/coverage-merged-54-20261226.log`）。
- 基线：`docs/coverage-baseline.merged.json`（`measuredAt=2026-12-26T04:48:03.294Z`，suites 54、files 209）。
- 结果：单测 68.78% / 83.69% / 77.64%，验收单独行 76.71% / 72.72% / 87.12%，合并 **83.24% / 86.11% / 91.32%**（行/分支/函数）；较 53 套件基线（83.21% / 86.08% / 91.32%）行 +0.03pp、分支 +0.03pp、函数持平。
- 新增纳入：`mutation-exemptions` 与 E-205 权限模型/`src/formal/builtin.ts`（209 个 src 文件）；全部 54 套件真实执行通过。

## 7.3 2026-12-26 新增 flaky-governance 套件（W-002 合并基线待刷新）

- E-603 新增 `scripts/acceptance-flaky-governance.mjs` 并注册为第 55 个非 security 验收套件（分片 1）；`docs/coverage-baseline.merged.json` 仍为 2026-12-26T04:48:03.294Z 的 54 套件基线（209 个 src 文件），未伪造 55 套件覆盖数据，下次全量合并覆盖率刷新时纳入。
- E-603 后独立 `npm test` 最近复跑实测：985/985 测试，行 68.78% / 分支 83.71% / 函数 77.64%（209 个 src 文件；重复运行 68.78–68.79% / 83.71–83.72% / 77.64% 属 V8 计数抖动，ratchet 通过）；单文件基线仍为 `docs/coverage-baseline.json`（ratchet 下限 50.29% / 68.85% / 60.71%）。

## 7.4 2026-12-26 E-405 签署与例外治理（不新增验收套件）

- E-405 扩展既有 `acceptance-governance`（24/24），未新增非 security 验收套件，当前仍为 55 套件；`docs/coverage-baseline.merged.json` 仍为 2026-12-26T04:48:03.294Z 的 54 套件基线（209 个 src 文件），未伪造覆盖数据，待下次全量合并刷新纳入。
- E-405 拆分/新增 `src/governance/{canonical,schema,evidence,review}.ts`、`src/cli/governance-review-command.ts`、`src/review-exceptions/review-inspection.ts` 并扩展 `src/security/model.ts`、`src/governance/ledger.ts`、`src/governance/report.ts`；独立 `npm test` 复跑实测：995/995 测试，行 69.33% / 分支 83.70% / 78.56%（215 个 src 文件，ratchet 通过）；单文件基线仍为 `docs/coverage-baseline.json`（ratchet 下限 50.29% / 68.85% / 60.71%）。

## 7.5 2026-12-26 E-402 零静默全覆盖（新增 zero-silence 套件）

- E-402 新增 `scripts/acceptance-zero-silence.mjs` 并注册为第 56 个非 security 验收套件（分片 1）；`docs/coverage-baseline.merged.json` 仍为 2026-12-26T04:48:03.294Z 的 54 套件基线（209 个 src 文件），未伪造 56 套件覆盖数据，下次全量合并覆盖率刷新时纳入。
- E-402 新增 `src/visibility/zero-silence.ts`、`src/cli/zero-silence-command.ts`、`test/zero-silence.test.ts`，并扩展 `src/pipeline/persist.ts`、`src/report/partials/{markdown,html}/run.ts`、`src/run.ts`（记录显式 `--scene` 过滤 `sceneFilter`）、`src/types.ts`；独立 `npm test` 复跑实测：1001/1001 测试，行 69.58% / 分支 83.58% / 78.64%（217 个 src 文件，ratchet 通过）；单文件基线仍为 `docs/coverage-baseline.json`（ratchet 下限 50.29% / 68.85% / 60.71%）。

## 7.6 2026-12-27 E-301 状态化自主探索（新增 stateful-explore 套件）

- E-301 新增 `scripts/acceptance-stateful-explore.mjs` 并注册为第 57 个非 security 验收套件（分片 3）；`docs/coverage-baseline.merged.json` 仍为 2026-12-26T04:48:03.294Z 的 54 套件基线（209 个 src 文件），未伪造 57 套件覆盖数据，下次全量合并覆盖率刷新时纳入。
- E-301 新增 `src/config/explorer-stateful.ts`、`src/explore/stateful-types.ts`、`src/explore/stateful.ts`、`src/explore/capture-findings.ts`、`src/explore/finalize.ts`、`src/explore/artifacts.ts` 并扩展 `src/config/vision.ts`、`src/explore/loop.ts`、`src/report/partials/{markdown,html}/explore.ts`、`src/types.ts`；独立 `npm test` 复跑实测：1009/1009 测试，行 69.69% / 分支 83.34% / 函数 78.81%（223 个 src 文件，ratchet 通过）；单文件基线仍为 `docs/coverage-baseline.json`（ratchet 下限 50.29% / 68.85% / 60.71%）。

## 7.7 2026-12-27 E-302 自动复现与最小化（新增 repro-evidence 套件）

- E-302 新增 `scripts/acceptance-repro-evidence.mjs` 并注册为第 58 个非 security 验收套件（分片 3，加入已知环境抖动重试清单）；`docs/coverage-baseline.merged.json` 仍为 2026-12-26T04:48:03.294Z 的 54 套件基线（209 个 src 文件），未伪造 58 套件覆盖数据，下次全量合并覆盖率刷新时纳入。
- E-302 新增 `src/explore/repro-types.ts`、`src/explore/repro-replay.ts`、`src/explore/repro-evidence.ts` 并重构 `src/explore/repro.ts`（346 非空行，低于 560 基线），扩展 `src/explore/loop.ts`、`src/report/partials/{markdown,html}/explore.ts`、`src/types.ts`（压缩既有行保持 2591 基线）；独立 `npm test` 复跑实测：1012/1012 测试，行 69.83% / 分支 83.40% / 函数 78.91%（226 个 src 文件，ratchet 通过）；单文件基线仍为 `docs/coverage-baseline.json`（ratchet 下限 50.29% / 68.85% / 60.71%）。

## 7.8 2026-12-27 E-303 修复验证闭环（新增 fix-verification 套件）

- E-303 新增 `scripts/acceptance-fix-verification.mjs` 并注册为第 59 个非 security 验收套件（分片 3，加入已知环境抖动重试清单）；`docs/coverage-baseline.merged.json` 仍为 2026-12-26T04:48:03.294Z 的 54 套件基线（209 个 src 文件），未伪造 59 套件覆盖数据，下次全量合并覆盖率刷新时纳入。
- E-303 新增 `src/history/fix-verification.ts`、`src/cli/verify-fix-command.ts`、`test/fix-verification.test.ts`，扩展 `src/cli/index.ts`；独立 `npm test` 复跑实测：1018/1018 测试，行 69.90% / 分支 83.29% / 函数 78.97%（228 个 src 文件，ratchet 通过）；单文件基线仍为 `docs/coverage-baseline.json`（ratchet 下限 50.29% / 68.85% / 60.71%）。

## 7.9 2026-12-27 E-304 根因与归因（新增 root-cause 套件）

- E-304 新增 `scripts/acceptance-root-cause.mjs` 并注册为第 60 个非 security 验收套件（分片 3，加入已知环境抖动重试清单）；`docs/coverage-baseline.merged.json` 仍为 2026-12-26T04:48:03.294Z 的 54 套件基线（209 个 src 文件），未伪造 60 套件覆盖数据，下次全量合并覆盖率刷新时纳入。
- E-304 新增 `src/history/root-cause.ts`、`src/cli/root-cause-command.ts`、`test/root-cause.test.ts`，扩展 `src/cli/index.ts`、`src/benchmark/{types,manifest,engine}.ts`、`test/effectiveness-metrics.test.ts`；独立 `npm test` 复跑实测：1022/1022 测试，行 70.05% / 分支 83.15% / 函数 79.00%（230 个 src 文件，ratchet 通过）；单文件基线仍为 `docs/coverage-baseline.json`（ratchet 下限 50.29% / 68.85% / 60.71%）。

## 7.10 2026-12-27 E-305 自动归并与受控自动关闭（新增 auto-close 套件）

- E-305 新增 `scripts/acceptance-auto-close.mjs` 并注册为第 61 个非 security 验收套件（分片 3，加入已知环境抖动重试清单）；`docs/coverage-baseline.merged.json` 仍为 2026-12-26T04:48:03.294Z 的 54 套件基线（209 个 src 文件），未伪造 61 套件覆盖数据，下次全量合并覆盖率刷新时纳入。
- E-305 新增 `src/history/auto-closure.ts`、`src/cli/auto-close-command.ts`、`test/auto-closure.test.ts`，扩展 `src/cli/index.ts`；独立 `npm test` 复跑实测：1026/1026 测试，行 70.18% / 分支 83.10% / 函数 79.15%（232 个 src 文件，ratchet 通过）；单文件基线仍为 `docs/coverage-baseline.json`（ratchet 下限 50.29% / 68.85% / 60.71%）。

## 7.11 2026-12-27 E-501 模型路由与本地/离线兜底（新增 vision-routing 套件）

- E-501 新增 `scripts/acceptance-vision-routing.mjs` 并注册为第 62 个非 security 验收套件（分片 5，加入已知环境抖动重试清单）；`docs/coverage-baseline.merged.json` 仍为 2026-12-26T04:48:03.294Z 的 54 套件基线（209 个 src 文件），未伪造 62 套件覆盖数据，下次全量合并覆盖率刷新时纳入。
- E-501 新增 `src/vision/routing.ts`、`src/vision/routing-types.ts`、`test/vision-routing.test.ts`，扩展 `src/types.ts`、`src/config/vision.ts`、`src/config/vision-provider.ts`、`src/vision/{chat,provider,cache,judge,prompt}.ts`、`src/spec/engine.ts`、`test/config-submodules.test.ts`；独立 `npm test` 复跑实测：1032/1032 测试，行 70.30% / 分支 83.15% / 函数 79.29%（234 个 src 文件，ratchet 通过）；单文件基线仍为 `docs/coverage-baseline.json`（ratchet 下限 50.29% / 68.85% / 60.71%）。

## 7.12 2026-12-27 E-503 性能与容量基线（新增 perf-capacity 套件）

- E-503 新增 `scripts/acceptance-perf-capacity.mjs` 并注册为第 63 个非 security 验收套件（分片 5，加入已知环境抖动重试清单）；`docs/coverage-baseline.merged.json` 仍为 2026-12-26T04:48:03.294Z 的 54 套件基线（209 个 src 文件），未伪造 63 套件覆盖数据，下次全量合并覆盖率刷新时纳入。
- E-503 新增 `src/perf/capacity.ts`、`src/cli/capacity-command.ts`、`test/capacity.test.ts`，扩展 `src/perf/gate.ts`、`src/cli/index.ts`、`scripts/perf-gate.mjs`；独立 `npm test` 复跑实测：1036/1036 测试，行 70.35% / 分支 83.16% / 函数 79.31%（236 个 src 文件，ratchet 通过）；单文件基线仍为 `docs/coverage-baseline.json`（ratchet 下限 50.29% / 68.85% / 60.71%）。

## 7.13 2026-12-28 E-604 文件规模与架构债务（导航网格拆分）

- E-604 拆分 `src/game/navmesh.ts`（原 1,106 非空行）为 `src/game/navmesh-core.ts`（313 非空行）与 `src/game/navmesh.ts`（798 非空行），对外 API 通过 re-export 保持；存量 >800 行文件债务 12 → 11。
- 独立 `npm test` 复跑实测：1036/1036 测试，行 70.34% / 分支 83.13% / 函数 79.31%（237 个 src 文件，ratchet 通过）；单文件基线仍为 `docs/coverage-baseline.json`（ratchet 下限 50.29% / 68.85% / 60.71%）；未新增验收套件（仍 63 个非 security 套件）。

## 7.14 2026-12-28 E-605 63 套件合并覆盖率刷新与分支补测（完成）

- 首次刷新（部分完成记录）：`EYEGUARD_COVERAGE_HEAP_MB=10240 node scripts/coverage-merged.mjs --suites=<全部 63 个非 security 验收套件> --update --keep`（日志 `.tmp/coverage-merged-63-20261228.log`，全部套件通过），刷新 `docs/coverage-baseline.merged.json`（`measuredAt=2026-12-28T07:24:01.130Z`、suites=63、files=237）：单测列 70.36% / 83.16% / 79.31%，验收单独行 77.31% / 72.38% / 87.74%，合并 83.84% / 85.68% / 91.68%；对比 54 套件基线（83.24% / 86.11% / 91.32%，209 文件）行 +0.60pp、函数 +0.36pp、分支 -0.43pp，当时分支缺口约 97 个，E-605 保持未勾选并登记待补测。
- 分支补测：新增 `test/config-explorer-stateful-branches.test.ts`、`test/root-cause-branches.test.ts`、`test/fix-verification-branches.test.ts`、`test/auto-closure-branches.test.ts`、`test/vision-branches.test.ts`、`test/explore-stateful-branches.test.ts`，扩展 `test/capacity.test.ts`，共新增 **22 个用例**，覆盖 stateful 配置解析/会话应用/状态覆盖统计、根因归因、修复验证、自动关闭台账、视觉请求与路由健康检查、容量采样等低分支模块的错误与边界路径；全量单测 **1058/1058** 通过（237 个 src 文件），单测覆盖率行 70.61% / 分支 84.43% / 79.53%（前次 70.36% / 83.16% / 79.31%，ratchet 通过）。
- 抖动用例加固：`scripts/acceptance-exceptions.mjs` 短时例外夹具在慢 runner/高负载下原本 1500ms 有效窗口会在 `exception-add` 子进程完成前过期，导致“过期前例外有效”失败并中断 63 套件刷新；已将有效窗口调整为 5000ms、过期等待调整为 5200ms（仅夹具时序，不改三态/门禁口径），单跑 `acceptance-exceptions` 27/27 通过。
- 最终合并刷新：`EYEGUARD_COVERAGE_HEAP_MB=10240 node scripts/coverage-merged.mjs --suites=<全部 63 个非 security 验收套件> --update --keep`（日志 `.tmp/coverage-merged-63-20261228-c.log`，全部 63 套件通过，脚本已写入基线；PowerShell 仅把 Node DEP0190 警告作为 stderr 处理），刷新 `docs/coverage-baseline.merged.json`：`measuredAt=2026-12-28T12:33:03.017Z`、suites=63、files=237；单测列 70.61% / 84.43% / 79.53%，验收单独行 77.31% / 72.38% / 87.74%，**合并 84.02% / 86.69% / 91.74%**（合并分支 22,982 覆盖 19,923）。
- 对比：较前次 63 套件基线行 +0.18pp、分支 +1.01pp、函数 +0.06pp；较 54 套件基线行 +0.78pp、分支 +0.58pp、函数 +0.42pp；合并覆盖率不低于当前基线且只升不降，E-605 勾选完成，W-002 同步更新为最新 63 套件基线。
- CI 证据（2026-12-28）：PR #70（head `be720d7`，base `e8f42202`）PR run `52299975408` 全部 success（unit ubuntu/windows、pr-acceptance、mutation），push run `52299914122` 全部 success（mutation 12:59:03Z–13:40:59Z）；REST squash 合并为 `0a6b6f38f4b54339b4d1350902559d7f42645346`；合并后 master push run `52307376772` conclusion=success（14:00:37Z 完成，unit 双平台、security-smoke、acceptance-shard 1–5、mutation 全部 success）。

## 7.15 2026-12-29 E-204 新增模块后 63 套件合并覆盖率刷新

- 背景：E-204 安全审查深度新增 `src/security/depth.ts`、`src/security/depth-dynamic.ts`、`src/cli/security-depth-command.ts` 共 3 个 src 文件，src 文件数 237 → 240；为避免新模块进入分母后合并覆盖率失真，对全部 63 个非 security 验收套件再次执行 `EYEGUARD_COVERAGE_HEAP_MB=10240 node scripts/coverage-merged.mjs --suites=<全部 63 个非 security 验收套件> --update --keep`（日志 `.tmp/coverage-merged-63-20261229.log`，全部套件通过；PowerShell 仅将 Node DEP0190 警告记为 stderr，脚本完成并写入基线）。
- 刷新结果：`docs/coverage-baseline.merged.json`：`measuredAt=2026-12-29T05:11:22.102Z`、suites=63、files=240；单测列 71.41% / 84.52% / 80.70%（全量单测 1070/1070），验收单独行 76.39% / 72.38% / 86.12%，**合并 84.59% / 86.73% / 92.61%**（合并分支 20,542 / 23,686）。
- 对比：较 2026-12-28 前次 63 套件基线 84.02% / 86.69% / 91.74%（237 文件）行 +0.57pp、分支 +0.04pp、函数 +0.87pp；较 54 套件基线 83.24% / 86.11% / 91.32% 行 +1.35pp、分支 +0.62pp、函数 +1.29pp；覆盖率只升不降，W-002 同步更新为最新 63 套件/240 文件基线。
- 新增模块单测覆盖：`src/security/depth.ts` 行 100% / 分支 90.71% / 函数 100%，`src/security/depth-dynamic.ts` 行 100% / 分支 94.11% / 函数 100%，`src/cli/security-depth-command.ts` 行 100% / 分支 90.90% / 函数 100%。

## 8. 能力成熟度分级（2026-12-12，D-008）

深度评分只对声明为 `stable` 的能力计分；`beta` / `experimental` 不计入分母，但必须在
CLI、MCP 与报告中显式标注。

| 成熟度 | 适配器 | 说明 |
| --- | --- | --- |
| `stable` | `web`、`api`、`cli`、`library` | 有真实环境验收与契约测试，可作为发布门禁依据 |
| `beta` | `desktop`（Windows UIA）、`perf`、`embedded`（TCP 仿真） | 主链路可用，环境差异可能影响稳定性，需人工复核 |
| `experimental` | `game2d`、`game3d`、桌面 Linux 分支、HIL、VLM/混沌、真实引擎桥 | 能力已交付但缺稳定环境或外部依赖，不计分 |

- 代码：`src/adapters/maturity.ts`（`ADAPTER_MATURITY`、`ADAPTER_MATURITY_LABELS`），
  `AdapterDeclaration.maturity` 随 `result.json`（`eyguard.p2-adapters/11`）输出。
- 展示：`eyeguard adapters`、MCP `list_adapters` / `get_report`、HTML/Markdown 报告。
- 回归：`test/adapter-maturity.test.ts` 锁定 stable 集合为 `web/api/cli/library`，
  并校验 9 个适配器都有合法成熟度。
- 未来收窄/放宽分级必须同时改这里、README 对照表与上述单测，避免口径漂移。
