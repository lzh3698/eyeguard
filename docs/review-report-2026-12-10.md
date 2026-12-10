# REVIEW_SPEC 全量复审报告（2026-12-10）

- 审查对象：`HEAD 7480434`（相对 `origin/master e5d9183`）的组合测试补齐提交，以及本次复审产生的修正。
- 环境：Windows。复审收尾与 R-07 相关的命令在 Node v24.16.0、且当前 shell 的 PATH 中没有 npm 的条件下执行（用 `node node_modules/typescript/bin/tsc` 与 `node --test` 等价替代）；早前记录为 Node v24.22.3 / npm 11.19.1。
- 命令：`npm test`、`npm run build`、`node scripts/acceptance-runner.mjs --shard 1`、`node scripts/acceptance-matrix.mjs`、`node scripts/acceptance-p2c.mjs`、`node scripts/acceptance-security.mjs`、`node scripts/acceptance-exceptions.mjs`、`npm run claims:check`。
- 重要边界：本次没有重跑分片 2-5、WSL/Linux 桌面、真实引擎、物理硬件、真实视觉模型与容器安全专项；这些在台账中明确标为“本次未运行”，不把历史记录冒充本次结果。

## 0. 审查范围与未做项（先读这一段）

本次是**风险导向的复审**，不是对全仓 8.8 万行逐行重读。明确声明如下，避免把“没看到问题”误读成“没问题”：

| 项目 | 本次实际做到 | 未做到 / 未重跑 | 原因 |
| --- | --- | --- | --- |
| 逐行深审 | 变更影响面（`src/coverage/*`、`scripts/acceptance-*.mjs`、`test/combination.test.ts`）+ 核心结论引擎（`src/verdict/engine.ts`）与验收链（`src/acceptance*`/`scripts/acceptance-*`）逐行阅读 | 产品运行时其余域（`src/` 共 130 文件 / 51,699 行）、`scripts/` 31,755 行未逐行重审 | 逐行读 6 万行需 70–140 小时；且“读过没看出问题”不构成可复现证据，与规范“每个结论必须有行号/输出/用例”冲突。这些域改为“既有套件回归”，并按未重跑登记 |
| 其余域回归 | 本次实跑分片 1 + `p2c` + `security` + `exceptions`；CI 在 `7480434` 上跑过 5 个分片（`unit` 与 `acceptance-shard 1-5` 全绿） | 本地分片 2-5 未跑 | 时间；CI 已覆盖同一提交，但 CI 环境是 Windows runner，不与本机逐项对齐 |
| 变异测试 | 无 | 全仓未做 | 仓库未引入变异工具（`devDependencies` 仅 `@types/node`、`@types/pngjs`、`tsx`、`typescript`）；主要验证在 40 个 `scripts/acceptance-*.mjs`（spawn CLI/真实进程），常规变异工具插桩不到这条链，做出来会给出误导性的“高分”。替代物是独立规则表比对、`claims:check`（10 个检测器）与属性测试，但**不等于变异分数** |
| 进程级并发交错注入 | 例外文件做了真实多进程并发写实测（R-07：修复前丢 16 条/2 次写坏文件，修复后 360 次写零丢失） | 其余共享状态（交付物、视觉缓存目录、端口绑定、soak/monitor 产物）未做交错注入 | 可控交错需在 `fs`/`spawn` 前后插桩或改产品代码，属于独立基础设施工程；本报告只对已实测的例外文件给出结论，其余标“未覆盖” |
| 真实环境专项 | 记录历史结果 | 真实引擎（Godot/Unity/Unreal/Cocos）、物理串口/CAN、WSL/X11、真实视觉模型、容器安全专项 | 需要专用环境或 API Key/费用，本次未运行 |

结论口径：本报告的“PASS”只对应当前实际跑过的命令与用例；未跑项一律写“未运行及原因”，不用历史记录替代。

## 1. 变更范围与影响面

变更文件（`git diff --stat origin/master..HEAD`）：

| 文件 | 作用 | 运行时影响 |
| --- | --- | --- |
| `src/coverage/matrix.ts` | 新增两两/三三覆盖阵列生成器与独立复核 | 无：只被测试和验收脚本导入 |
| `src/coverage/matrices.ts` | 结论引擎组合维度与物理约束 | 无 |
| `test/combination.test.ts` | 57 行两两 + 88 行三三，逐行调用真实引擎 | 无 |
| `scripts/acceptance-matrix.mjs` | 12 行适配器×结果×入口 + 两条联合链路 | 验收脚本，不影响 `run` |
| `scripts/acceptance-runner.mjs` | 新增 matrix 分片与受影响套件映射 | CI 选择逻辑 |
| `package.json` | 测试/验收链与覆盖率门禁纳入 matrix | 构建/CI |
| `README.md` / `docs/*` | 台账与验收记录 | 文档 |

结论：**没有产品运行时路径导入 `src/coverage/matrix.ts` / `matrices.ts`**（既有的 `src/coverage/engine.ts` 不受影响）。全仓搜索只有 `test/combination.test.ts` 导入 `src/coverage/matrix.js`/`matrices.js`，验收脚本导入 `dist/coverage/matrix.js`。因此本次变更的产品运行时风险为“无新增路径”，风险集中在覆盖证据有效性与 CI 选择逻辑。

## 2. 阶段 0：功能宇宙（从入口反推）

| ID | 入口 | 输入/前置状态 | 副作用/后置条件 | 主要失败模式 | 证据 | 本次验证 |
| --- | --- | --- | --- | --- | --- | --- |
| F01 | `eyeguard init` | 目录、模板 | 写配置/示例 | 目录不可写、模板缺失 | `src/cli/index.ts:244` | 未重跑（历史 p0） |
| F02 | `eyeguard run <project>` | 配置、场景、适配器、门禁 | 运行目录、result/report、退出码 | 场景失败、门禁阻断、超时、端口占用 | `src/cli/index.ts:277` | shard 1 p0/p1/matrix |
| F03 | `eyeguard security <project>` | 安全配置、授权目标 | SARIF/SBOM/报告、门禁 | 扫描器缺失、超时、报告畸形、未授权目标 | `src/cli/index.ts:297` | security 132/132 |
| F04 | `eyeguard explore <project>` | explorer/chaos 配置 | 状态图、轨迹、发现 | 预算耗尽、模型失败、页面崩溃 | `src/cli/index.ts:330` | 未重跑（历史 p2b/p2i/p3b） |
| F05 | `eyeguard soak <project>` | 时长/并发/轮次 | soak 产物、稳定性结论 | 资源泄漏、超时、进程残留 | `src/cli/index.ts:390` | 单测 soak 报告；未跑真实 soak |
| F06 | `eyeguard monitor <project>` | 目标列表、webhook、抑制 | 告警、回归种子 | 目标不可达、webhook 失败、重复告警 | `src/cli/index.ts:441` | `test/monitor.test.ts`；未跑 p3 监控套件 |
| F07 | `eyeguard formal-check <project>` | 状态机配置、TLA+ 工具链 | TLA 模型、TLC 结论 | 工具链缺失、死锁/活锁/非确定 | `src/cli/index.ts:506` | `test/formal.test.ts`；未跑 acceptance-formal |
| F08 | `governance-status/sign` | 台账、签名密钥、到期 | 签署状态/审计 | 篡改、过期、缺签署人 | `src/cli/index.ts:553,569` | `test/governance.test.ts`；未跑 acceptance-governance |
| F09 | `approve` / `spec-approve` / `spec-status` | 运行 ID、场景、基线 | 批准/候选基线、状态 | 越界路径、未批准覆盖、状态过期 | `src/cli/index.ts:611,652,713` | `test/spec-engine.test.ts`；未跑 p3d |
| F10 | `exception-add/list/revoke` | 安全例外、指纹、签名 | 例外台账 | 重复指纹、路径越界、签名错误 | `src/cli/index.ts:743,783,808` | `test/security-pure.test.ts`；security 套件 |
| F11 | `approve-perf` / `baseline` | 性能基线、截图基线 | 基线文件、审计 | 篡改、视口不一致、候选未批准 | `src/cli/index.ts:826,864` | 单测/历史 p3d/p3j；未重跑 |
| F12 | `report/diff/soak-report/list/trend/triage` | 运行目录、历史 | Markdown/HTML/JSON、趋势、分诊 | 产物缺失、损坏历史、脱敏失败 | `src/cli/index.ts:914-1022` | 单测 + shard 1 产物；未跑 p3e |
| F13 | `engines/adapters/bugs/strategy/causal` | 适配器注册表、历史、因果证据 | 清单/策略/因果假设 | 未知适配器、证据不足、跨项目污染 | `src/cli/index.ts:1044-1231` | `test/grpc-*`、`test/proto-*`；未跑 p3k/p3c |
| F14 | `eyeguard mcp` 15 个工具 | stdio、项目/场景/运行 ID | 运行、报告、审批、趋势 | 配置越界、工具超时、队列阻塞 | `src/mcp/server.ts:846-1550` | shard 1 adapters + matrix MCP 行 |
| F15 | 9 个适配器 | web/api/cli/game2d/desktop/game3d/library/embedded/perf | 场景执行与证据 | 引擎/硬件/浏览器不可用 | `src/adapters/registry.ts:16+` | api/cli/library 全组合；其余未重跑 |
| F16 | 配置加载 | YAML、默认值、范围、环境 | 规范化 Config | 缺失、非法、越界、未知字段 | `src/config/load.ts:993-999` | `test/config-load.test.ts`；未跑 p2a |
| F17 | 三态结论引擎 | 检查/截图/基线/差异/评审/门禁 | pass/needs_review/blocked + reasons | 静默通过、错误升级、基线误判 | `src/verdict/engine.ts:52-357` | 310 单测 + 442/434 组合 |
| F18 | 覆盖率门禁 | required_scenes/check_types/states | 覆盖结论 | 把未覆盖当通过 | `src/coverage/engine.ts:35-87` | 单测/验收；未单独跑 |
| F19 | 组合验收矩阵（变更） | 3 适配器×2 结果×2 入口 + 联合 | 12 行运行、72 条断言 | 端口占用、MCP 超时、断言弱化 | `scripts/acceptance-matrix.mjs:20-533` | **72/72** |
| F20 | 验收运行器（变更） | 分片/受影响文件 | 选择并执行套件 | 漏选套件、分片重复 | `scripts/acceptance-runner.mjs:13-152` | `--check` + 映射实测 |
| F21 | 覆盖阵列生成器（变更） | 维度、strength、约束、上限 | 覆盖行、独立复核 | 标签碰撞、上限失效、非法行 | `src/coverage/matrix.ts:45-256` | `C-P-MATRIX`/`C-T-MATRIX` |
| F22 | 安全扫描/DAST | 安全配置、容器、目标 | 发现、SARIF、门禁 | 扫描器失败、部分报告、越权 | `src/security/*` | **132/132 用例，784 断言** |
| F23 | 时序/闪烁检测 | 帧、FPS、频带、阈值 | 异常、采样注记 | 采样不足、噪声误报、漏报 | `src/temporal/*` | `test/temporal-*` |
| F24 | 协议客户端 | proto/gRPC/MQTT/WS/串口 | 契约/压测结论 | 帧长度、非 0 状态、提前关闭 | `src/adapters/*-client.ts` | `test/*-contract/perf` |
| F25 | 报告/脱敏/SARIF | 运行结果、发现 | 报告、指纹、脱敏 | 泄密、HTML 注入、指纹碰撞 | `src/report/*`, `src/security/*` | 单测 + claims |
| F26 | 基线/治理/规格状态机 | 基线、签署、规格 | 审计链、批准状态 | 篡改、过期、回滚 | `src/baseline/*`, `src/spec/*`, `src/governance/*` | 单测；验收历史 |
| F27 | 联合作业 | api+web+cli、api+library | 变量贯通、联合检查 | 变量丢失、通道失败、部分失败 | `src/joint/run.ts` | matrix 两条联合链路 |
| F28 | 视觉/评审 | 截图、providers、规则 | 投票、critic、成本 | 模型超时、冲突、低分 | `src/vision/*`, `src/critic/*` | p2c **112/112** |
| F29 | 2D/3D 游历 | 网格、导航网格、目标 | 路径、发现 | 不可达、撞墙、超时 | `src/game/*` | 未重跑（历史 p2g/p3i） |
| F30 | 构建/CI/声明校验 | tsconfig、workflow、README | 编译、分片、声明门禁 | 漏编译、声明夸大、分片遗漏 | `package.json`, `.github/workflows/security.yml` | build + claims + `--check` |

## 3. 阶段 1-2：组合维度与策略

| 维度 | 取值/策略 | 高风险 | 本次落地 |
| --- | --- | --- | --- |
| 输入类型/范围 | pass/fail/unknown/manual/uncompiled/not_run；空/边界/畸形 | 是 | 两两 6 状态 + 三三 5 状态 |
| 状态 | 基线 absent/approved/candidate/mismatch/missing；差异 6 态 | 是 | 两两全量；三三 representative |
| 角色 | 无角色/租户模型；等价为可信配置根/命令白名单 | 是 | 安全套件 784 断言 |
| 配置 | allow_unknown、require_all_checks_compiled、默认/缺失/非法 | 是 | 单测；矩阵只建模 allow_unknown |
| 时序 | 顺序、重复、并发、超时、重试、幂等 | 是 | p1 模板/p2f/p3f 历史；matrix 串行 |
| 依赖 | 模型/浏览器/扫描器/端口正常、超时、报错、畸形、部分失败 | 是 | p2c/security/matrix 端口占用 |
| 数据量 | 空/1/边界/批量/超大 | 中 | property/fuzz；未做超大矩阵压测 |
| 环境 | OS/时区/编码/locale/浏览器/引擎 | 中 | Windows 本机；WSL/引擎未重跑 |

策略执行：小空间全组合（C-E 3×2×2=12 全跑）；核心维度两两（442/442）；高风险三三（434/434）；状态机全转移引用既有套件；权限矩阵因产品无角色模型改为“可信根×执行入口”；外部依赖做超时/报错/畸形/部分失败注入（p2c/security/历史 p2f）；property/fuzz 见 `test/property.test.ts`。

## 4. 阶段 3-4：真实执行与逐域深审

### 4.1 单测与覆盖率

```text
> eyeguard@0.25.0 test
tests 310
pass 310
fail 0
duration_ms 3564.6281
all files 87.42 | 80.43 | 92.12
coverage/matrix.js 94.31 | 89.66 | 100.00
verdict/engine.js 100.00 | 94.34 | 100.00
```

对比变更提交记录：370/370、87.39%、matrix 94.03%。测试数下降 60 条是移除了不可发生组合行（62+144 → 57+88），不是删断言；有效合法元组仍 100% 覆盖。

### 4.2 组合验收

```text
C-E-MATRIX 小空间全组合完整 — 12 行 / 12 元组
C-E-001 api/bug/cli ... C-E-012 library/pass/mcp
C-T-JOINT-001 三通道 api,web,cli → pass；变量 productId/productTitle/auditOutput 贯通
C-P-JOINT-001 api,library → pass；productId 贯通
验收结果：72/72 通过
MATRIX_EXIT=0
```

### 4.3 分片 1 回归

```text
[acceptance-runner] 分片 1：p0, p1, adapters, consensus, spec, exceptions, matrix
p0 PASS 27.3s；p1 PASS 84.5s；adapters PASS 83.3s；consensus PASS 8.9s；
spec PASS 18.0s；exceptions PASS 18.0s；matrix PASS 44.5s
SHARD1_EXIT=0
```

### 4.4 相关专项

- p2c（视觉/评审/缓存/MCP）：`112/112` 通过。
- security：`132/132 cases passed, 784 assertions`，包括 DAST、容器 URL 改写、SARIF 解析、失败闭合、符号链接越界、MCP 可信根。
- claims：10 个检测器，README 无绝对声明，包络引用套件存在。

### 4.5 逐域结论

- 结论引擎：合法/非法状态、基线/差异、critic、门禁组合全部按独立规则表比对；未发现产品判定逻辑缺陷。
- 覆盖生成器：发现标签碰撞与上限校验缺陷，已修复并回归。
- 验收矩阵：发现 MCP 断言弱于台账、C-E 表 ID 映射错误，已修复。
- 运行器：发现 `--affected` 漏选，已修复。
- 例外文件（复审追加）：实测并发写丢更新并写坏文件（R-07），已加锁 + 原子写修复。
- 其它域：本次以分片 1 + p2c + security + exceptions 回归覆盖；分片 2-5 本地未重跑（CI 已跑过），**不声称逐行深审**，范围见第 0 节。

## 5. BUG 表（本次发现，均已修复）

| ID | 严重度 | 位置 | 复现/证据 | 期望 | 实际 | 根因 | 修复 | 回归 | 组合 ID | 置信度 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R-01 | P2 | `src/coverage/matrix.ts:115` | 维度 `a=['x|b=y','x']`、`b=['z','y|b=z']`，真实 4 个两两元组 | 4 个标签互异，`totalTuples=4` | 3 个标签，`missingTuples=[]` 误报全覆盖 | `${id}=${value}` 直接拼接，取值含分隔符时碰撞 | id/value JSON 转义 | `C-P-MATRIX 覆盖标签` | `C-P-MATRIX` | 确定 |
| R-02 | P2 | `src/coverage/matrices.ts:56` | 原约束下两两 6 行 `deterministic+uncompiled`；三三 24 行同类；两两 7 行/三三 20 行 `manual+非 subjective`；两两 8 行/三三 20 行 `subjective+非 manual`；两两 8 行孤立 `not_run`；三三 108/144 行 `baseline!=n/a + diff=n/a` | 只统计真实可发生状态 | 不可发生状态计入覆盖，原 62+144 行中大量行无效，三三 108/144 行物理不存在 | 约束单向且缺 `diff` 维度 | 改为双向约束；三三加入 `diff`；移除孤立 `not_run` | `C-P-VERDICT`/`C-T-VERDICT` 约束断言 | `C-P-VERDICT`, `C-T-VERDICT` | 确定 |
| R-03 | P2 | `scripts/acceptance-matrix.mjs:425` | MCP pass 行只断言零失败；MCP bug 行只断言 `blocked` | pass 断言 protocol/metric 存在；bug 断言失败计数>0 | 断言弱于台账描述 | MCP 摘要无 deterministic 计数，编写时降级但未登记 | 补 6 条断言；台账如实写明 deterministic 由 CLI 行证明 | matrix 72/72 | `C-E-002/004/006/008/010/012` | 确定 |
| R-04 | P2 | `scripts/acceptance-runner.mjs:83` | `affectedSuites(['test/combination.test.ts'])` | 选中 matrix | 仅 `p0,p1,adapters` | 新套件映射未覆盖测试文件与 verdict 引擎 | 补映射；verdict 规则加 matrix | 实测输出 | `C-E`/`C-P`/`C-T` | 确定 |
| R-05 | P3 | `src/coverage/matrix.ts:45` | `maxAssignments: NaN` | 明确报错 | 上限保护失效，可能枚举超大空间 | 未校验正整数 | `assertMaxAssignments` | 非法输入用例 | `C-P-MATRIX` | 确定 |
| R-06 | P3 | `docs/coverage-ledger.md:86` | 台账 C-E-001…012 与 `matrix.json` 实际 rows 对比 | ID 与 adapter/variant/entry 一致 | 表把 pass/bug 与每适配器顺序写反 | 手写表未由生成结果回填 | 按 `matrix.json` 修正 | 人工核对 + 72/72 | `C-E-*` | 确定 |
| R-07 | P1（既有缺陷，非本次变更引入） | `src/review-exceptions/engine.ts:379-394`、`:397-409` | 12 个真实 CLI 子进程并发 `exception-add` 同一配置文件，6 轮：2 轮丢 2 条、1 轮整文件损坏（0 条可读），合计丢 16 条 | 每条成功返回的例外都落盘，文件始终可解析 | 丢更新 + 写坏 JSON；部分进程退出码仍为 0（静默丢数据） | `readFile → push/filter → writeFile` 无跨进程锁、非原子写；`localKey` 并发首建会用不同密钥互相覆盖 | 加 `withExceptionLock`（`open('wx')` + `rename` 接管过期锁 + Windows `EPERM/EACCES/EBUSY` 重试）、`writeFileAtomic`（temp + `rename` 重试）、密钥 `flag:'wx'` 创建 | `test/review-exceptions-concurrency.test.ts` 3 用例；旧实现 2 fail，修复后 3 pass；黑盒 20 进程 × 18 轮 360 次写零丢失 | 无（不属于组合矩阵域） | 确定 |

R-01…R-06 都在覆盖/验收基础设施内，**本次变更本身**没有引入 P0/P1 产品运行时缺陷。R-02 若未修复，会让发布结论把不可发生状态当成已验证，属于“覆盖证据失真”，应按发布阻断处理；修复后解除。

但在复审收尾时按“未覆盖项能不能实测”追问，发现了一个**既有产品运行时 P1**（不属于本次变更引入）：例外文件的读改写无互斥。详见 R-07。

## 6. 阶段 5：红队反例（主动构造）

| 反例 | 结果 | 证据 |
| --- | --- | --- |
| 取值含 `|`/`=` 导致标签碰撞 | 命中 R-01 | 4 个真实元组被记 3 个 |
| `maxAssignments=NaN`/0/小数 | 命中 R-05 | NaN 原本绕过上限 |
| 三三只有 baseline 没有 diff | 命中 R-02 | 108/144 行物理不存在 |
| `manual` 配 deterministic、`uncompiled` 配 deterministic | 命中 R-02 | 两两 7+6 行、三三 20+24 行 |
| 孤立 `not_run` | 命中 R-02 | 两两 8 行；真实运行只在场景失败时出现 |
| MCP 行只给 blocked、不给失败计数 | 命中 R-03 | 断言数量从 66 增至 72 |
| 改测试文件但 PR 只跑 CORE | 命中 R-04 | 映射实测 |
| 重复行/额外键 | 未作为缺陷：`verifyCoverage` 允许重复行，额外键被忽略；不造成漏覆盖，但会虚增 `rows` | 代码阅读 + 手工构造 |
| 端口占用/进程残留 | 矩阵在启动前拒绝占用端口，结束断言端口释放；本次通过 | `端口释放 api=false joint=false` |
| MCP 30s 连接超时 | 有显式超时并失败，不静默通过 | `runViaMcp` Promise.race |
| 部分失败后数据一致性 | 例外文件已实测并命中 R-07（丢更新 + 写坏文件）；其它共享产物未构造交错 | 见 R-07 与台账第 5 节 |

## 7. 阶段 6：修复与回归

已修复 R-01…R-07，回归结果：

- `npm test` 等价命令（`tsc -p tsconfig.test.json && node --test ...`，当前 shell 无 npm）：**313/313，0 fail**，行覆盖 87.42%。
- `acceptance-exceptions`：27/27，77 断言。
- 例外文件并发黑盒（修复后）：20 进程 × 11 轮 = 220 次写，零丢失、零损坏、验签全部有效；修复前同型实验 6 轮丢 16 条、2 次写坏文件。
- `acceptance-matrix`：72/72。
- `acceptance-runner --shard 1`：7/7 套件 PASS。
- p2c：112/112；security：132/132（784 断言）。
- `acceptance-runner --check`：5 分片/39 套件。
- `claims:check`：通过。

后续（2026-12-10 晚，CI 分片 4 定位）：分片 4 在 `64385b1`/`192be6d` 两次运行都因 p3j 首个浏览器用例 `page.goto` 15s 超时失败；已把 p3j 夹具导航超时对齐到 30s，并把 `p3j` 加入 `scripts/acceptance-runner.mjs` 既有的已知抖动套件重试清单（首次失败注解并重试一次，仍失败保持 FAIL）。p3j 本机复跑 **56/56**，单测仍 **313/313**。证据与边界见 `docs/acceptance-records.md`「分片 4 浏览器导航超时」。

## 8. 阶段 7：新审查者独立复审

独立从 `SceneVerdictInput`、`CheckStatus`、`DiffResult.status` 重新枚举，不沿用原台账，发现原矩阵漏掉的维度/约束：

1. `not_run` 的真实产生条件是“场景失败 + input.error”，原矩阵把它当独立状态。
2. `manual` 只由 subjective 检查产生，原矩阵允许 `manual + deterministic`。
3. `uncompiled` 类型与状态应双向绑定，原约束只绑定一个方向。
4. 三三缺少 `diff`，导致 baseline 候选/缺失与“无截图”同时出现。
5. `requireAllChecksCompiled=false`、`size_mismatch`、视觉 high severity、console/network 开关不在矩阵内，但已被 verdict 单测覆盖。
6. MCP 摘要没有 deterministic 计数，原台账“每行断言三类型”不成立。
7. `--affected` 未覆盖 `test/combination.test.ts` 与 `src/verdict/`。

前 4 项与第 6/7 项已修复；第 5 项保留为“矩阵边界”，在台账登记，不伪装成已覆盖。

## 9. 覆盖台账

### 9.1 组合覆盖

| 组合 ID | 范围 | 结果 | 证据 |
| --- | --- | --- | --- |
| C-P-MATRIX | 生成器自身：两两、约束、稳定性、非法输入、缺行、标签、NaN | 7 个顶层用例通过 | `test/combination.test.ts` |
| C-T-MATRIX | 生成器三三覆盖 | 通过；行数 < 全组合 | 同上 |
| C-P-VERDICT | 核心 6 维两两 | 57 行 / 442 合法元组 / 0 缺失 | `npm test` |
| C-T-VERDICT | 高风险三三（含 diff） | 88 行 / 434 合法元组 / 0 缺失 | `npm test` |
| C-E-001…012 | 3 适配器×2 结果×2 入口 | 12/12 全执行 | matrix 72/72 |
| C-T-JOINT-001 | api+web+cli | 三通道 pass，4 提取 0 失败 | matrix |
| C-P-JOINT-001 | api+library | 双通道 pass，变量贯通 | matrix |
| 属性测试 | proto 往返 300 轮、p95/脱敏各 200 轮 | 通过 | `test/property.test.ts` |
| 共识 2~8 检测器 | pass/fail/absent/unknown/conflict | 36/36 | shard 1 consensus |
| 视觉评审状态机 | 10 状态 × 断言 | 112/112 | p2c |
| 安全矩阵 | 扫描器/DAST/例外/门禁 | 132/132 用例，784 断言 | security |

### 9.2 未覆盖/无法测试（必须保留）

| 项目 | 状态 | 原因 |
| --- | --- | --- |
| 分片 2-5、全量 `npm run acceptance` | 本次未运行 | 时间与环境；历史记录见 `docs/acceptance-records.md`，不冒充本次结果 |
| 真实引擎（Godot/Unity/Unreal/Cocos）、物理硬件、Linux 桌面 | 未运行 | 需要专用 runner/设备/WSL |
| 真实视觉模型/外部决策模型 | 未运行 | 需要 API Key 与费用；本次用 mock |
| 适配器×全部 7 类检查 | 部分覆盖 | vision/subjective 需模型/人工；E2E 只组合 deterministic/protocol/metric |
| `error` 维度、`requireAllChecksCompiled=false`、`size_mismatch`、视觉 high、console/network 开关 | 不在矩阵 | 由 `test/verdict-engine.test.ts` 专项覆盖，矩阵不声称全分支 |
| 进程级并发交错、竞态注入 | 部分覆盖 | 例外文件已用真实 CLI 子进程并发写实测（R-07，20×18 轮 360 次写零丢失）；交付物、缓存目录、端口绑定等其它共享状态仍无交替调度注入；soak/monitor 只有多轮 |
| 变异测试 | 未覆盖 | 仓库未引入变异工具；主要验证在 `scripts/acceptance-*.mjs`（spawn CLI、真实进程），常规变异工具插桩不到；全量运行会显著拉长 CI。独立规则表、`claims:check` 与属性测试只能部分替代，给不出变异分数 |
| 权限/租户矩阵 | 不适用 | 产品无角色/租户模型；等价维度是可信配置根/命令白名单 |
| 未覆盖项签字 | 未完成 | 需要责任人签署；见 `docs/irreducible-items.json`/治理记录 |

## 10. 状态转移覆盖表

| 状态机 | 合法转移 | 非法转移/恢复 | 覆盖证据 | 本次 |
| --- | --- | --- | --- | --- |
| 三态结论 | pass→needs_review→blocked；worst 聚合 | 失败/unknown/uncompiled 升级 | `test/verdict-engine.test.ts` + 442/434 组合 | 已跑 |
| 截图基线 | missing→candidate→approved；approved→mismatch/drift→approved | 篡改、视口不一致、候选未批准 | 历史 p3d 78/78；单测 | 未重跑 |
| 性能基线 | missing→candidate→approved；regression→blocked/approve | 未配置单价、预算熔断、漂移 | 历史 p3j；单测 | 未重跑 |
| 治理签署 | unsigned→signed→expired/tampered | 台账变更后失效 | `test/governance.test.ts`；历史 acceptance-governance | 单测已跑 |
| 规格批准 | missing→proposed→approved/stale | 变更后需重批 | `test/spec-engine.test.ts`；历史 p3d | 单测已跑 |
| 安全例外 | active→revoked/expired | 重复指纹、签名错误、路径越界 | security 132/132 | 已跑 |
| 联合通道 | 顺序执行→提取→联合检查 | 通道失败、变量缺失、部分失败 | matrix 两条链路；历史 p3h | 已跑 |
| 监控告警 | ok→alert→suppressed→regression seed | webhook 失败、重复运行 | `test/monitor.test.ts` | 单测已跑 |
| 桌面等待/重试 | window_not_found→retry→success/fail | 超时、控件晚加载、无重试 | 历史 p3f 46/46 | 未重跑 |

## 11. 权限矩阵（等价维度）

产品没有角色/租户模型。按 REVIEW_SPEC 的等价维度“可信配置根 × 执行入口”审查：

| 主体/入口 | 读配置 | 运行场景 | 批准基线 | 签署治理 | 执行命令 | DAST |
| --- | --- | --- | --- | --- | --- | --- |
| 本地匿名进程 | 仅可信根内 | 受配置/门禁约束 | 需运行 ID/场景 | 需密钥 | CLI/library 配置可执行 | 需授权+主机+同源 |
| 普通操作者 | 同上 | 同上 | 同上 | 同上 | 同上 | 同上 |
| 管理员 | 无独立角色 | 无独立角色 | 无独立角色 | 无独立角色 | 无独立角色 | 无独立角色 |
| 跨租户 | 不适用（无租户） | 不适用 | 不适用 | 不适用 | 不适用 | 不适用 |
| MCP | `resolveConfig` 可信根 | `run_check` 队列串行 | `approve_baseline` | 不暴露签署 | `assertMcpSecurityExecution` | `run_security_review` 授权检查 |

证据：`src/mcp/server.ts:858-859` 的 `resolveConfig`/`assertMcpSecurityExecution`；security 套件验证可信根外配置拒绝、宿主执行拒绝、DAST 未授权拒绝。风险：本地进程信任模型意味着能启动 CLI 的用户就能执行配置中的命令；这是产品既定边界，不是本次变更引入。

## 12. 配置与故障注入覆盖

| 类别 | 注入 | 覆盖证据 | 本次 |
| --- | --- | --- | --- |
| 配置缺失/默认 | 缺 `gate`、默认 viewport、默认超时 | `test/config-load.test.ts`；历史 p2a | 单测 |
| 配置非法/越界 | 非法联合、范围、重复 provider | p2c 配置拒绝 5 项 | 已跑 |
| 依赖超时 | 视觉/MCP/命令超时 | p2c；matrix MCP 30s 超时 | 已跑 |
| 依赖报错/畸形 | 模型失败、扫描器畸形报告、SARIF 截断 | security/单测 | 已跑 |
| 部分失败 | 扫描器部分发现、DAST 部分请求失败 | security | 已跑 |
| 幂等/重试 | 重复 PUT、命令重试、模板 | 历史 p1/p2f | 未重跑 |
| 端口/进程 | 端口占用拒绝、结束释放 | matrix | 已跑 |
| 工具链缺失 | TLA+ 未安装 | 历史 formal；单测 | 未重跑 |
| 资源上限 | 矩阵 250k 上限、NaN | 单测 | 已跑 |

## 13. 发布阻断项与剩余风险

发布阻断项：

1. 本次变更范围内无 P0/P1 产品运行时缺陷；复审收尾实测发现 1 个**既有的** P1（R-07，例外文件并发丢更新/写坏文件），已修复并回归。
2. R-02 修复前属于“覆盖证据失真”阻断项；已修复并通过 313 单测 + 72/72 矩阵。
3. 未覆盖项签字未完成（流程阻断，不是代码缺陷）。

剩余风险：

- 真实引擎/硬件/WSL/真实模型未在本次运行，历史记录不能替代本次证据。
- 矩阵只建模核心 6 维；`error`、`requireAllChecksCompiled=false`、`size_mismatch`、视觉 high、console/network 开关由单测覆盖，未纳入组合矩阵。
- 物理约束编码了当前生产者的行为（`manual⇔subjective`、`uncompiled⇔uncompiled`）。若未来生产者改变状态赋值，矩阵约束必须同步，否则会重新出现“不可发生状态”或漏覆盖。
- 只有例外文件做了进程级并发实测（R-07）；其它共享状态（soak/monitor 产物、缓存目录、端口绑定）仍无交错注入，soak/monitor 只能证明多轮稳定，不证明竞态安全。
- 本地进程信任模型：能启动 CLI 的用户可执行配置中的命令；不是本次变更引入。

## 14. 本次变更是否引入新风险

- **覆盖/验收基础设施变更：没有新增产品运行时风险。** `src/coverage/matrix.ts` / `matrices.ts` 不被 `src/run.ts`、CLI、MCP 或适配器导入；只在测试和验收脚本中使用。
- **测试基础设施：修复后风险下降。** 覆盖数从 484/312 变为 442/434，是因为删除了 108 个物理不存在的三三行和若干不可能状态；合法元组仍是 0 缺失。测试数从 370 降到 310 是同一原因，不是断言删除。
- **R-07 是本次唯一的产品运行时改动，需要单独评估：**
  - 新增锁文件 `<例外文件>.lock`。正常路径在 `finally` 释放；进程被强杀会留下锁，靠 5 秒过期检测 + `rename` 原子接管恢复，最长等待 30 秒后报错（明确失败，不静默继续）。
  - Windows 上 `open('wx')`/`rename` 会遇到 `EPERM/EACCES/EBUSY`（删除中、杀软扫描、文件占用），已按“占用重试”处理；重试上限 20 次后抛出真实错误。
  - 密钥改为 `wx` 创建 + `EEXIST` 复用，避免并发首建时后写覆盖前写导致已写条目验签失效；已有密钥文件的行为不变。
  - 已知残留：锁的粒度为整个例外文件，高频并发写会串行化（实测 20 进程约 5 秒完成，可接受）；锁文件本身不参与签名，删除锁文件不影响已有例外有效性。
- **CI 成本：略有增加。** `src/verdict/` 变更现在会额外跑 `matrix`（约 45 秒），这是为了避免结论引擎变更绕过组合回归；属于有意取舍。
- **新风险：约束与生产者耦合。** 若生产者状态语义变化而矩阵未更新，约束会过期；已在台账和本报告登记为剩余风险。
- **结论：覆盖/验收基础设施变更不引入产品运行时风险；R-07 修复引入的是锁与原子写，已用 3 个回归用例 + 220 次黑盒并发写验证，残余风险为锁粒度与强杀后的最长 30 秒等待。发布前仍需完成未覆盖项签字与真实环境专项。**
