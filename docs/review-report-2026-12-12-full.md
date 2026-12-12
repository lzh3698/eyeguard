# REVIEW_SPEC 全量复审报告（2026-12-12）

- 审查对象：工作区相对 `HEAD 6a7a021` 的全部未提交变更（63 个文件，+1,340 / −310；
  其中 4 个新增测试文件为本轮补充）。
- 依据：`REVIEW_SPEC.md` 阶段 0–8；上一轮台账 `docs/coverage-ledger.md`、
  `docs/review-report-2026-12-10.md`、`docs/review-report-2026-12-11-incremental.md`。
- 环境：Windows 11，Node v24.22.3（`.tools/node/node.exe`），TypeScript 7.0.2。
- 结论：本次不是增量确认，而是重新校验功能宇宙、组合矩阵、状态机、权限/配置/故障
  矩阵后的全量复审。**发现 9 个真实缺陷（1 个 P1、5 个 P2、3 个 P3），全部已修复并
  附回归**；其中 6 个是本轮工作区变更直接引入或未修完的。修复后 `npm test` **479/479**、
  受影响验收套件全部通过。未发现新的未修复 P1/P2 运行时缺陷；剩余风险见第 10 节。

> 边界：本轮没有重跑分片 2–5 的全量 40 套件、真实 Godot/Unity/Unreal/Cocos、物理
> 串口/CAN、WSL/Linux 桌面、真实视觉模型与容器安全专项。未跑项在第 9 节逐条登记，
> 不用历史记录冒充本轮结果。

---

## 0. 阶段 7 先做的“新审查者”独立复核

为避免沿用上一轮结论，先只从类型定义和真实调用链重新枚举：

1. 从 `SceneVerdictInput`、`BaselineStatus`、`DiffResult.status` 反推可发生组合；
2. 从 `evaluateBaselineAndDiff()`（`src/run.ts:1794`）反推基线/差异的真实返回；
3. 从 `scenes/<safeSegment>` 产物路径反推场景名冲突面；
4. 从 `window_title` 的配置校验（`src/config/load.ts:802-806`）反推桌面匹配语义；
5. 从 `CostSummary`、`RunSummary` 的字段消费者反推新增字段的兼容性。

独立复核直接推翻了上一轮的 3 条“已覆盖”结论：

- 上一轮把 `candidate + compared_*` 当成“自动批准分支”计入合法组合，但
  `src/run.ts:1834-1881` 的自动批准返回的是 `approved`，不是 `candidate`；
- 上一轮把 `mismatch + no_screenshot` 计入合法组合，但 `mismatch` 只在截图已采集后
  （哈希/视口/尺寸）产生；
- 上一轮新增的场景名冲突检测只比较 `safeSegment` 原值，没有按文件系统语义折叠，
  在 Windows/macOS 上并未真正阻止目录覆盖。

这三条都在本轮修正，详见 F-03/F-04。

---

## 1. 阶段 0：功能宇宙复校验（F01–F34）

变更没有新增 CLI 路由或 MCP 工具，全部落在既有入口内。复核后的功能点如下
（只列本轮实际验证方式；“未跑”在第 9 节说明）：

| ID | 入口/功能 | 输入维度 | 前置状态/副作用 | 失败模式 | 证据/行号 | 本轮 |
| --- | --- | --- | --- | --- | --- | --- |
| F01 | `eyeguard init` | 目录、模板 | 写配置/示例 | 不可写、模板缺失 | `src/cli/index.ts:244` | 未重跑（历史 p0） |
| F02 | `eyeguard run <project>` | 配置、场景、适配器、门禁 | 运行目录、result/report、退出码 | 场景失败、门禁、超时、端口 | `src/cli/index.ts:277` | shard 1 p0/p1/matrix |
| F03 | `eyeguard security` | 安全配置、目标、扫描器 | SARIF/SBOM/报告/门禁 | 扫描器缺失/超时/畸形报告/越权 | `src/cli/index.ts:297` | security 132/132 |
| F04 | `eyeguard explore` | explorer/chaos | 状态图、轨迹、发现 | 预算耗尽、模型失败、页面崩溃 | `src/cli/index.ts:330` | 未重跑（历史 p2b/p2i/p3b） |
| F05 | `eyeguard soak` | 时长/并发/轮次 | soak 产物 | 资源泄漏、超时、进程残留 | `src/cli/index.ts:390` | 单测 soak 计数；真实 soak 未跑 |
| F06 | `eyeguard monitor` | 目标、webhook、抑制 | 告警、回归种子 | 不可达、webhook 失败、重复告警 | `src/cli/index.ts:441` | monitor 15/15 |
| F07 | `formal-check` | 状态机、TLA+ 工具链 | TLA/TLC 结论 | 工具链缺失、死锁/活锁 | `src/cli/index.ts:506` | 未重跑（历史 formal） |
| F08 | `governance-status/sign` | 台账、密钥、到期 | 签署/审计 | 篡改、过期、缺签署人 | `src/cli/index.ts:553,569` | 单测；验收未重跑 |
| F09 | `approve`/`spec-approve`/`spec-status` | runId、场景、基线、规格 | 基线/审批状态 | 越界路径、未批准覆盖、结构畸形 | `src/cli/index.ts:611,652,713` | C-I-16、p3d |
| F10 | `exception-add/list/revoke` | 指纹、签名、路径 | 例外台账 | 重复指纹、路径越界、签名错误 | `src/cli/index.ts:743,783,808` | security 132/132 |
| F11 | `approve-perf`/`baseline` | 性能/截图基线 | 基线文件、审计 | 篡改、视口不一致、未批准候选 | `src/cli/index.ts:826,864` | p3d/p3j |
| F12 | `report/diff/soak-report/list/trend/triage` | 运行目录、历史 | Markdown/HTML/JSON、趋势 | 产物缺失、旧 schema、脱敏失败 | `src/cli/index.ts:914-1022` | p3e 71/71；旧报告兼容手工回归 |
| F13 | `engines/adapters/bugs/strategy/causal` | 注册表、历史、证据 | 清单/策略/因果 | 未知适配器、证据不足、跨项目污染 | `src/cli/index.ts:1044-1231` | 单测；p3c 未重跑 |
| F14 | `eyeguard mcp` 15 工具 | stdio、项目/场景/runId | 运行/报告/审批/趋势 | 配置越界、超时、队列阻塞 | `src/mcp/server.ts:846-1550` | shard 1 + matrix MCP 行 |
| F15 | 9 个适配器 | web/api/cli/game2d/desktop/game3d/library/embedded/perf | 场景执行与证据 | 引擎/硬件/浏览器不可用 | `src/adapters/registry.ts:16+` | api/cli/library 全组合；p2f 176/176 |
| F16 | 配置加载 | YAML、默认值、范围、环境 | 规范化 Config | 缺失、非法、越界、未知字段 | `src/config/load.ts:3191-3230` | C-I-14、p2f、p3d |
| F17 | 三态结论引擎 | 检查/截图/基线/差异/评审/门禁 | pass/needs_review/blocked | 静默通过、错误升级、基线误判 | `src/verdict/engine.ts:52-357` | 479 单测 + 58/138 组合行 |
| F18 | 覆盖率门禁 | required scenes/types/states | 覆盖结论 | 未完成场景算已覆盖 | `src/coverage/engine.ts:36-87` | C-I-15 |
| F19 | 组合验收矩阵 | 3 适配器×2 结果×2 入口 + 联合 | 12 行运行 | 端口、MCP 超时、断言弱化 | `scripts/acceptance-matrix.mjs` | 72/72 |
| F20 | 验收运行器 | 分片/受影响文件 | 选择并执行套件 | 漏选、分片重复 | `scripts/acceptance-runner.mjs` | `--check` 通过 |
| F21 | 覆盖阵列生成器 | 维度、strength、约束、上限 | 覆盖行、独立复核 | 标签碰撞、上限失效、非法行 | `src/coverage/matrix.ts:128-268` | C-P/C-T-MATRIX |
| F22 | 安全扫描/DAST | 安全配置、容器、目标 | 发现、SARIF、门禁 | 扫描器失败、部分报告、越权 | `src/security/*` | security 132/132，784 断言 |
| F23 | 时序/闪烁检测 | 帧、FPS、频带、阈值 | 异常、采样注记 | 采样不足、噪声误报、漏报 | `src/temporal/*` | 单测（temporal-*） |
| F24 | 协议客户端 | proto/gRPC/MQTT/WS/串口 | 契约/压测结论 | 帧长度、非 0 状态、提前关闭 | `src/adapters/*-client.ts` | 单测；p2f |
| F25 | 报告/脱敏/SARIF | 结果、发现、日志 | 报告、指纹、脱敏 | 泄密、HTML 注入、指纹碰撞 | `src/report/*`, `src/security/*` | p3e/p3j + claims |
| F26 | 基线/治理/规格状态机 | 基线、签署、规格 | 审计链、批准状态 | 篡改、过期、回滚、根节点畸形 | `src/baseline/*`, `src/spec/*` | C-I-16、p3d |
| F27 | 联合作业 | api+web+cli、api+library | 变量贯通、联合检查 | 变量丢失、通道失败、部分失败 | `src/joint/run.ts` | matrix 两条联合链路 |
| F28 | 视觉/评审 | 截图、providers、规则 | 投票、critic、成本 | 模型超时、冲突、低分 | `src/vision/*`, `src/critic/*` | 单测；p2c 历史 112/112 |
| F29 | 2D/3D 游历 | 网格、导航网格、目标 | 路径、发现 | 不可达、撞墙、超时 | `src/game/*` | C-I-15 状态；真实引擎未跑 |
| F30 | 构建/CI/声明校验 | tsconfig、workflow、README | 编译、分片、声明门禁 | 漏编译、声明夸大、分片遗漏 | `package.json`, `.github/workflows` | build + claims + `--check` |
| **F31** | **桌面窗口标题匹配** | `window_title` 正则/原生标题 | `Find-Window` 选中窗口 | 正则失效、括号标题不匹配 | `src/adapters/desktop-script.ts:65-106`、`desktop-record-script.ts:57-98` | C-I-13 |
| **F32** | **场景名→产物目录映射** | 场景名、平台文件系统 | `scenes/<dir>`、基线目录 | 大小写/尾随点折叠后互相覆盖 | `src/config/load.ts:86-91,3048,3210` | C-I-14 |
| **F33** | **start_command 日志流生命周期** | 日志路径、磁盘状态 | stop 清理 | 写流已 error 时 stop 挂起 | `src/runner/start-command.ts:50-114` | C-I-11 |
| **F34** | **依赖 purl 坐标生成** | 生态、包名、版本 | SBOM/OSV 去重 | namespace `/` 被编码成 `%2F` | `src/security/supply-chain.ts:72-85` | C-I-12 |

---

## 2. 阶段 1–2：组合维度与矩阵过期复核

### 2.1 结论引擎两两/三三矩阵（重新生成，不沿用旧数字）

实际运行生成器（`node .tmp/matrix-counts2.mjs`）得到：

```text
pair  current rows= 58 tuples= 434   ← 旧台账（含 3 个不可能元组）
pair  corrected rows= 58 tuples= 431 ← 本轮修正
triple current rows= 94 tuples= 477  ← 旧台账（含 69 个不可能元组）
triple corrected rows= 138 tuples= 563 ← 本轮修正（补充 no_baseline/error）
```

修正内容（`src/coverage/matrices.ts:64-87,102`）：

- `candidate` 只允许 `no_baseline`（`run.ts:1838` 的候选分支）；
- `mismatch` 不允许 `no_screenshot`（`run.ts:1888-1968` 只在截图后产生）；
- `approved` 允许 `compared_*` / `no_screenshot` / `error`；
- 三三 `diff` 维度补 `no_baseline`、`error`，否则候选基线与比对异常无法进入三三覆盖。

复核结果：`test/combination.test.ts` 逐行执行真实 `evaluateSceneVerdict()`，58 + 138 行
全部通过；`C-P-VERDICT 约束必须与 evaluateBaselineAndDiff 的真实返回路径一致`
断言 8 个真实路径允许、5 个不可发生组合拒绝。

### 2.2 状态机全转移

| 状态机 | 合法转移 | 非法/恢复 | 本轮证据 |
| --- | --- | --- | --- |
| 三态结论 | pass → needs_review → blocked；worst 聚合 | unknown/uncompiled/失败升级 | 58+138 组合行、479 单测 |
| 基线 | missing → candidate → approved；approved → drift watch → alert | 哈希/视口/尺寸篡改、候选未批准、场景失败不建基线 | p3d 78/78、C-I-01、`run.ts:1805` |
| 差异 | not_applicable / no_baseline / compared / no_screenshot / error / size_mismatch | 比对异常、尺寸不一致 | 矩阵 `error`；`size_mismatch` 明确豁免 |
| 成本预算 | 未配置 → 有上限；under → equal → over | 未计价调用 fail-closed | C-I-02、p3j 56/56 |
| 监控种子 | 首次 → 复发；occurrences 累加 | 中断/最终持久化不重复累加 | C-I-04、monitor 15/15 |
| 规格审批 | missing → valid → changed | JSON 根节点 null/数组/标量 → invalid | C-I-16 |
| 安全门禁 | pass → needs_review/blocked | 扫描器 error/skipped、external 缺失 | security 132/132 |
| 覆盖率 | 全 required → passed | 场景 error、游历 failed 不计覆盖 | C-I-15 |

### 2.3 权限矩阵（不适用 → 等价维度）

本工具无角色/租户模型，权限矩阵的等价维度是“可信配置根 × 执行入口 × 操作”：

| 资源/操作 | CLI | MCP | 证据 |
| --- | --- | --- | --- |
| 运行/报告/趋势（可信根内） | 允许 | 允许 | matrix MCP 6 行、p3e |
| 配置根外路径/junction | 拒绝 | 拒绝 | security 套件 |
| 宿主安全执行（release） | 拒绝 | 拒绝 | security 套件 |
| 例外签名/撤销 | 允许（需签名） | 允许（同引擎） | security |
| 审批/基线写入 | 允许（runId 校验） | dry-run 不写 | p3d、C-I-07 |

### 2.4 配置与故障注入矩阵

| 配置维度 | 取值 | 覆盖 |
| --- | --- | --- |
| `allow_unknown` | false/true | 两两/三三矩阵 |
| `baseline.require_approval` | true/false | C-I-01、p3d（自动批准分支） |
| `gate.require_all_checks_compiled` | true/false | verdict 单测（矩阵豁免） |
| `gate.risk_budget.max_cost_usd` | 未配置/0/0.5/1 | C-I-02、p3j |
| 未计价调用 | 0/2 | C-I-02、p3j |
| `baseline.drift_alert_runs` | 1/2/3 | C-I-01、p3d |
| `ready_wait_ms` | 0/300/1200/2000 | C-I-08、C-I-11 |
| `window_title` | 正则/原生括号/不匹配 | C-I-13 |
| 场景名 | 相同/大小写/尾随点/可区分 | C-I-14 |
| 安全 mode/profile | audit/enforce、standard/release | security |
| 沙箱 network/mode | host/bridge/none | security |
| 依赖生态 | npm/pypi/cargo/go/nuget/composer/gem/maven | C-I-12 + security |
| 外部依赖故障 | 超时/报错/畸形/部分失败 | p2c/p2f/security 历史与本次 p2f |

---

## 3. 阶段 3：本轮新增组合测试（真实执行）

| 组合 ID | 测试文件 | 覆盖维度 | 结果 |
| --- | --- | --- | --- |
| C-I-11 | `test/incremental-combinations.test.ts` | 只读日志 × 非 HTTP 启动 × stop 竞争 | 1/1 |
| C-I-12 | 同上 | go.mod / composer.lock × namespace | 2/2 |
| C-I-13 | 同上 | helper/recorder × 正则/原生标题 × 不匹配 | 5/5 |
| C-I-14 | `test/scene-collision.test.ts` | `Home/home`、`home/home.`、可区分名 × 平台 | 3/3 |
| C-I-15 | `test/incremental-combinations.test.ts` | 场景 error × 游历 failed × required | 4/4 |
| C-I-16 | `test/spec-approval-null.test.ts` | `null`/`[]`/标量审批根节点 | 3/3 |
| C-I-17 | `test/issue-count.test.ts` | deterministic（含 protocol/metric/probe）× vision | 4/4 |
| C-P-VERDICT 约束 | `test/combination.test.ts` | 真实/不可发生基线-差异路径 | 1/1 |

真实输出（节选）：

```text
node --test .tmp/test-build/test/incremental-combinations.test.js
ℹ tests 83
ℹ pass 83
ℹ fail 0

npm test
ℹ tests 479
ℹ pass 479
ℹ fail 0
ℹ all files          |  87.13 |  79.93 |  91.96
ℹ     matrix.js      |  94.44 |  86.96 | 100.00
ℹ     engine.js      | 100.00 |  98.71 | 100.00
```

---

## 4. 阶段 4：变更面深审 —— BUG 表

| ID | 严重度 | 位置 | 复现/证据 | 期望 vs 实际 | 根因 | 修复 | 回归 | 组合 | 置信 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| F-01 | P2（desktop 发布阻断） | `src/adapters/desktop-script.ts:65-106`、`desktop-record-script.ts:57-98` | PowerShell 实测：标题 `Notepad - untitled.txt`，模式 `Notepad.*untitled` 直接匹配 True，`[regex]::Escape` 后 False；`App (x64)` 反而只有转义后 True | 配置把 `window_title` 当正则校验（`config/load.ts:802-806`），应保留正则能力，同时兼容原生括号标题；旧实现无条件转义，正则标题永远找不到窗口 | 把“更安全”误当成“只做字面量” | 改为 `Test-WindowTitle`：正则匹配 OR 字面量匹配，`.NET` 正则非法时自动退化为字面量 | C-I-13（真实 PowerShell 执行脚本函数） | F31 | 确定 |
| F-02 | P2 | `src/runner/start-command.ts:50-114` | 只读 `start-command.log`，非 HTTP 启动命令，`stop()` 与 3s 竞争：修复前 `result: TIMEOUT`；`logStreamError` 已有值、`logStream.destroyed=true`，cleanup 仍等不会到达的 `finish` | stop 必须结束；原先无 error 监听会崩溃，新增监听后变成挂起 | 只监听了 cleanup 时刻之后的 `error/finish`，没处理“错误已发生” | cleanup 前检查 `logStreamError/destroyed/writableFinished`；补充 `close` 兜底 | C-I-11（真实 EPERM）；修复后 `result: stopped` | F33 | 确定 |
| F-03 | P2（覆盖证据失真） | `src/coverage/matrices.ts:64-87` | 生成器实测：旧约束 434/477 合法元组；对照 `run.ts:1834-1881`/`1888-1968` 有 3+69 个物理不存在 | 只统计真实可发生状态 | 上一轮把自动批准误读为 `candidate`，且 `mismatch` 未排除 `no_screenshot`；三三缺 `no_baseline/error` | 收紧约束；三三 `diff` 补 `no_baseline/error` | C-P 约束断言 + 58/138 行全绿 | C-P/C-T | 确定 |
| F-04 | P1（产物覆盖/数据污染） | `src/config/load.ts:86-91,3048,3210` | `Home`/`home` 配置在 Windows 实际加载成功；修复后抛“规范化后都指向目录 home”。`home`/`home.` 同类 | 同一产物/基线目录必须在配置阶段拒绝 | 新 guard 只比较 `safeSegment` 原值，未按 win32/darwin 折叠 | `sceneDirectoryKey`：win32 小写+去尾随点/空格，darwin 小写 | C-I-14（平台分支） | F32 | 确定 |
| F-05 | P2 | `src/adapters/desktop.ts:477-482`、`embedded.ts:809`、`causal/evidence.ts:357-366` | 300KB 桌面日志：`error='日志已截断'`；因果证据把它标成 `bad: true`“日志不可读”，报告显示“存在读取失败” | 截断是告警，不是读取失败 | 复用 `error` 字段承载截断 | `DesktopLogInfo.truncated`；桌面/嵌入式改标志；报告显示“N 字符（已截断）”；因果不再误判失败 | C-I-06（改断言）、embedded-helpers 单测 | F25/F31 | 确定 |
| F-06 | P2 | `src/trend/trend.ts:126-141`、`src/soak/run.ts:128-142` | `deterministicFailures` 已含 protocol/metric/probe（`run.ts:2541`），趋势又单独相加；`visionFailures` 无人相加 | 一次失败只计一次，视觉失败不能丢 | 汇总口径拆分后消费者未同步 | 趋势移除 protocol/metric/probe 重复项并补 `visionFailures`；soak 补 `visionFailures` | C-I-17（4 用例），p3e 71/71 | F12/F25 | 确定 |
| F-07 | P3 | `src/spec/engine.ts:319-337` | 审批文件写入 `null`，`compareSpecApproval` 抛 `TypeError: Cannot read properties of null (reading 'schema')` | 返回可控 `invalid` | 根节点校验晚于 `approval.schema` 解引用 | 解析后先拒绝 null/数组/标量 | C-I-16（3 用例） | F09/F26 | 确定 |
| F-08 | P3 | `src/security/supply-chain.ts:72-85` | Go/Composer 包名整体 `encodeURIComponent`，生成 `pkg:golang/github.com%2Fgorilla%2Fmux` | 保留 namespace `/` | 只处理了 npm scoped 与 maven | go/composer 按 `/` 分段编码 | C-I-12（2 用例） | F03/F24 | 确定 |
| F-09 | P3 | `src/report/{summary,markdown,html}.ts`、`src/mcp/server.ts:232` | 旧 `result.json` 无 `cost.unpricedCalls`，报告插值出 `undefined` | 缺字段按 0 展示 | 新字段未做向后兼容 | 全部读取点 `?? 0` | 手工：真实 result.json 删除字段后渲染“0 次调用未计价”，三格式无 `undefined` | F12/F14 | 确定 |

---

## 5. 阶段 5：红队反例（主动构造）

| 反例 | 预期 | 实际/结果 |
| --- | --- | --- |
| 正则标题 `Notepad.*untitled` + 原生标题 `App (x64)` | 两者都能命中 | 命中 F-01；修复后 C-I-13 两条 PowerShell 用例均 True |
| 日志文件只读 + 非 HTTP 启动 + 立即 stop | stop 返回 | 命中 F-02；修复前 TIMEOUT，修复后 stopped |
| 场景名 `Home`/`home`（Windows） | 配置拒绝 | 命中 F-04；修复前加载成功，修复后拒绝 |
| 三三矩阵 `candidate + compared_same`、`mismatch + no_screenshot` | 不应计入覆盖 | 命中 F-03；修复后约束拒绝，合法元组 431/563 |
| 规格审批根节点 `null`/`[]`/`"x"` | invalid | 命中 F-07；修复后 3/3 invalid |
| 旧运行报告删掉 `cost.unpricedCalls` | 不出现 undefined | 命中 F-09；修复后输出 0 |
| 场景动作失败 + 截图存在 | 失败现场不能成为基线 | `run.ts:1805` 返回 missing/no_screenshot；C-I-15 覆盖 |
| 场景 error + required_scenes | 不算已覆盖 | C-I-15 覆盖，note 明确列出 |
| 扫描器 error 但命中的发现都已接受 | 不能判 pass | `consensus/engine.ts` 先判 error；security 套件 |
| 外部扫描器显式禁用 + required_scanners 含 external | 判缺失/阻断 | `security/model.ts` + security 132/132 |
| 未计价模型调用 + 配置成本上限 | 失败关闭 | C-I-02、p3j 56/56 |
| WebSocket 服务端不读 close | 客户端 200ms 后强制销毁，不挂起 | `ws-client.ts`；单测通过 |
| MQTT 4 字节 Remaining Length | 正确解析而不是永久等待 | `mqtt-client.ts`；mqtt 单测通过 |
| 监控种子逐轮 + final 双写 | occurrences 不翻倍 | C-I-04；monitor 15/15 |
| 旧报告确定性失败计数 | 不重复计 protocol/metric/probe | 命中 F-06；C-I-17 覆盖 |

---

## 6. 阶段 6：修复与回归（真实输出）

| 命令 | 结果 |
| --- | --- |
| `npm test` | **479/479，fail 0**；行覆盖 87.13%，`matrix.js` 94.44%，`verdict/engine.js` 100.00% |
| `npm run build` | 通过 |
| `npm run claims:check` | 通过（10 个检测器、0 条绝对声明） |
| `node scripts/acceptance-runner.mjs --check` | 通过（5 分片 / 39 套件） |
| `node scripts/acceptance-runner.mjs --shard 1` | **PASS 7/7**，`SHARD1_EXIT=0`（matrix 72/72） |
| `acceptance-matrix.mjs` | **72/72**，`MATRIX_EXIT=0` |
| `acceptance-p2f.mjs` | **176/176**，`P2F_EXIT=0`（embedded/serial/perf） |
| `acceptance-security.mjs` | **132/132，784 断言**，`SEC_EXIT=0` |
| `acceptance-p3d.mjs` | **78/78**，`P3D_EXIT=0` |
| `acceptance-p3e.mjs` | **71/71**，`P3E_EXIT=0` |
| `acceptance-p3j.mjs` | **56/56**，`P3J_EXIT=0` |
| `acceptance-monitor.mjs` | **15/15** |
| 修复前 F-02 复现 | `started; now stopping` → `result: TIMEOUT` |
| 修复后 F-02 复现 | `started; now stopping` → `result: stopped` |
| 修复后 F-04 复现 | `REJECTED: 场景名「home」与「Home」规范化后都指向目录「home」…` |

---

## 7. 阶段 7：独立复审对比（上一轮 vs 本轮）

| 项目 | 上一轮结论 | 本轮独立复核 | 处理 |
| --- | --- | --- | --- |
| 两两合法元组 | 434 | 431（3 个不可能） | F-03 修正 |
| 三三合法元组 | 477，diff 4 值 | 563，diff 6 值 | F-03 修正 |
| 场景名冲突 | 已加 guard | guard 未折叠大小写/尾随点 | F-04 修正 |
| 桌面标题 | 已改为字面量匹配 | 与配置的正则语义冲突 | F-01 修正 |
| 启动日志清理 | 已 memoize | 错误已发生时仍会挂起 | F-02 修正 |
| 日志截断 | 写 `error` | 因果证据误判“不可读” | F-05 修正 |
| 问题计数 | 未复核 | trend/soak 重复计或漏计 | F-06 修正 |
| 规格审批 | 已做结构校验 | 根节点 null 仍崩 | F-07 修正 |
| purl | 只换 `go→golang` | namespace `/` 仍被编码 | F-08 修正 |
| 旧报告成本 | 未复核 | 缺字段渲染 `undefined` | F-09 修正 |

漏掉的功能点/状态/错误分支已补入 F31–F34、C-I-11～C-I-17 与第 2 节矩阵。

---

## 8. 阶段 8：覆盖台账与发布阻断

### 8.1 组合覆盖台账（本轮）

| 组合 | 结果 | 证据 |
| --- | --- | --- |
| C-P-VERDICT | 58 行 / 431 合法元组 / 0 缺失 | `npm test` |
| C-T-VERDICT | 138 行 / 563 合法元组 / 0 缺失 | `npm test` |
| C-E-001…012 | 12/12 | matrix 72/72 |
| C-T-JOINT-001 / C-P-JOINT-001 | 通过 | matrix |
| C-I-01…C-I-17 | 全部通过 | 见第 3 节 |
| 属性/模糊 | proto 300 轮、p95/脱敏各 200 轮 | `test/property.test.ts` |
| 安全矩阵 | 扫描器/DAST/例外/门禁 | security 132/132，784 断言 |
| 视觉评审状态机 | 历史 112/112 | p2c（本轮未重跑） |

### 8.2 发布阻断项

| 项 | 状态 |
| --- | --- |
| F-01 桌面正则标题失效 | 已修复，C-I-13 通过；真实 UIA 全链路未跑，desktop 专项发布前需签字 |
| F-02 stop 挂起 | 已修复，C-I-11 通过 |
| F-04 场景目录折叠覆盖 | 已修复，C-I-14 通过 |
| F-03 覆盖矩阵虚增 | 已修复，矩阵重生成 + 约束断言 |
| F-05/F-06 报告/证据误导 | 已修复，C-I-06/C-I-17 + p3e/p3j |
| 未修复 P0/P1 | **无** |
| 未签字豁免 | 真实引擎/硬件/Linux 桌面/真实模型/变异测试/全量 40 套件 |

---

## 9. 未覆盖项与剩余风险（必须保留）

| 项目 | 原因 | 风险 |
| --- | --- | --- |
| 分片 2–5 / 全量 40 套件 | 时间与环境；本轮只跑 shard 1 + 6 个受影响专项 | 中：跨模块交互仍需 CI 分片补齐 |
| 真实 Godot/Unity/Unreal/Cocos、物理串口/CAN、WSL/X11 | 需要专用 runner/设备/WSL | 中：由手动专项覆盖，不混入 CI |
| 真实视觉/决策模型 | 需要 API Key 与费用 | 中：本轮用 mock/历史 p2c |
| 真实 desktop UIA 全链路 | C-I-13 只执行脚本中的标题匹配函数 | 中：`Find-Window` 与 UIA 交互未在真实窗口验证 |
| FAT/exFAT/SMB 的 mtime 精度 | `library.ts` 收紧为 `mtime < startedAt` | 低：同秒内完成的合法报告可能被判旧产物；未改回 1s 容差 |
| 场景名 Windows 设备名（`CON`/`NUL`/`COM1`） | `safeSegment` 未拒绝 | 低：会在 `ensureDir` 阶段得到系统错误而不是配置错误 |
| 启动日志 ENOSPC/运行中删除目录 | C-I-11 只注入只读文件 | 低：其它写错误路径未逐一注入 |
| monitor 被强杀（非 finally） | 回归种子只在最终 persist 合并 | 低：本轮新种子可能不落盘，这是消除重复累加的代价 |
| POSIX detached 子进程在父进程被强杀后残留 | 进程组清理只在正常 stop/超时路径 | 低：用户中断/父进程崩溃可能留下命令子进程；start-command 在组长已退出时也不再组杀 |
| 非 HTTP 启动固定等待 `ready_wait_ms` | 恢复既有契约的代价 | 低：默认最多 5s/场景；monitor/soak 会放大耗时，但不是正确性风险 |
| 变异测试 | 仓库无变异工具；验收链是 spawn 真实进程 | 中：没有变异分数，只有独立规则表/属性测试/claims 补充 |
| 进程级并发交错 | 例外文件已实测；交付物/缓存/端口仍只做冒烟 | 中：全局交错注入未做 |
| 权限/租户矩阵 | 产品无角色/租户模型 | 不适用；等价维度已由 security 套件覆盖 |

---

## 10. 本次变更是否引入新风险

**是，且已闭环。** 本轮工作区变更直接引入或未修完 6 个缺陷：

1. 桌面 `window_title` 被无条件转义，破坏配置层声明的正则语义（F-01）；
2. 启动日志错误监听把“未捕获 error 崩溃”变成“stop 挂起”（F-02）；
3. 覆盖矩阵把 3 个两两、69 个三三不可能状态计入合法覆盖（F-03，上一轮未修完）；
4. 新增的场景目录冲突 guard 未按 Windows/macOS 文件系统折叠，仍可跨场景覆盖产物/基线（F-04）；
5. 桌面日志截断复用 `error` 字段，导致因果证据把正常大日志判为“不可读”（F-05）；
6. `summary.deterministicFailures` 拆分后，trend/soak 仍重复计 protocol/metric/probe 且漏计 vision（F-06）。

另有 3 个兼容/健壮性缺陷（F-07/F-08/F-09）也由本次变更暴露，已修复。

修复后：

- `npm test` **479/479**，受影响验收 **matrix 72/72、p2f 176/176、security 132/132
  （784 断言）、p3d 78/78、p3e 71/71、p3j 56/56、monitor 15/15**，shard 1 **7/7**；
- 未新增外部依赖、未改变持久化 schema、未放宽安全门禁；
- 仍未修复的只有第 9 节登记的残余风险（环境/未注入/未签字），**没有已知的未修复
  P0/P1 运行时缺陷**。

结论口径：本轮可以声明“变更影响面 + 核心组合矩阵 + 受影响验收链已回归”，
**不能**声明“全仓 8.8 万行逐行审完”或“全量组合已验证”；未跑项与豁免按第 9 节保留。
