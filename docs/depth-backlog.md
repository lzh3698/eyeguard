# 深度提升待办（DEPTH-D1…D7，2026-12-12）

来源：2026-12-12 对全仓的深度评估（独立复跑构建、单测、全量覆盖率、p0 验收与 CLI 端到端）。
状态：**未开工**。本文把「深度」拆成可测量的 7 个维度与可验收的任务，按投入产出比排序；
每项独立提交、独立验收，完成一项勾掉一项，不允许用历史结果冒充本轮结果。

## 总则（沿用项目既有原则）

1. 不改变三态判定口径（pass / needs_review / blocked），不放宽任何 fail-closed 门禁。
2. 零静默：覆盖率、变异分数、未跑项、环境缺失都必须显式可见；不允许「跳过但不记录」。
3. 每个结论必须有命令输出、产物路径或用例名作为证据；没跑就写「未跑及原因」。
4. 深度分只对**声明为 stable 的能力**计分；experimental 能力不计入分母，但必须显式标注。
5. 先测量、后优化：任何覆盖率/变异目标必须先有基线数字，禁止直接写目标值了事。

---

## 0. 实测基线（2026-12-12，本机 Node v24.16.0）

### 0.1 两种覆盖口径的差距

| 口径 | 行 | 分支 | 函数 | 统计范围 |
| --- | --- | --- | --- | --- |
| `npm test` 旧门禁（D-002 前） | 87.13% | 79.91% | 91.96% | **仅 13 个文件**（编译产物 202,005 B） |
| 全 `src/**` 单测口径（2026-12-12 基线） | **29.25%** | 64.57% | 40.01% | 全部模块（123 个文件，2,153,048 B） |

- 门禁口径覆盖的代码量约占全仓编译产物的 **9.4%**；「87%」不是假数据，但它是窄口径。
- 复现命令（2026-12-12 起由 `npm test` 统一执行，基线见 `docs/coverage-baseline.json`）：

```bash
npm test                    # build:test + 全 src 覆盖率 + ratchet
npm run test:update-coverage  # 人工确认后重写基线
```

- 口径缺陷：验收套件（`scripts/acceptance-*.mjs` spawn 真实 CLI）**没有插桩**，所以
  `run.ts` 这类「只在端到端里跑」的模块显示 2%，真实行为覆盖高于该数字但**未知**。
  P0 的首要任务就是把单测与验收覆盖率合并成唯一口径。

### 0.2 零直接单测的模块（17 个，约 20,145 行，占 src 约 38%）

`assertions`、`capture`、`causal`、`cli`、`consensus`、`critic`、`diff`、`explore`、
`game`、`history`、`joint`、`mcp`、`probe`、`record`、`report`、`strategy`、`vision`。
（判定方式：`test/*.ts` 中没有任何文件 import 该目录；验收脚本的间接覆盖不计入。）

### 0.3 目测最严重的深度空洞（行覆盖）

| 文件 | 行数 | 行覆盖 | 风险 |
| --- | --- | --- | --- |
| `src/run.ts` | 2,988 | **2.06%** | 运行编排/结论聚合无单测，回归只能靠端到端 |
| `src/report/html.ts` | 1,813 | 5.14% | 转义/XSS、超长文本、旧 schema 兼容无保护 |
| `src/report/markdown.ts` | 1,513 | 5.04% | 同上 |
| `src/adapters/perf.ts` | 527 | 2.10% | 压测统计、错误率、未隔离降级无单测 |
| `src/adapters/library.ts` | 212 | 8.04% | 结构化报告解析、陈旧产物判定无单测 |
| `src/adapters/desktop.ts` | 564 | 18.95% | 重试/超时/日志截断路径未覆盖 |
| `src/adapters/evaluate.ts` | 263 | 39.11% | 适配器判定表有近 4 成分支未走 |
| `src/explore/loop.ts` | 697 | 2.75% | 探索主循环、预算、崩溃恢复无单测 |
| `src/explore/chaos.ts` | 648 | 4.49% | 混沌轨迹、最小化、安全边界无单测 |
| `src/explore/repro.ts` | 556 | 2.79% | Bug 单复现链路无单测 |
| `src/game/navmesh.ts` | 1,097 | 2.08% | 寻路/出界/坠落判定无单测 |
| `src/temporal/timeline.ts` | 219 | 1.81% | 三通道采样编排无单测 |
| `src/vision/judge.ts` | 306 | 3.61% | 投票/冲突/失败闭合无单测 |
| `src/security/sandbox.ts` | 247 | 5.79% | 沙箱授权矩阵无单测 |
| `src/security/dynamic.ts` | 485 | 3.90% | DAST 失败/部分失败路径无单测 |
| `src/security/supply-chain.ts` | 1,821 | 17.96% | 8 生态坐标、许可证合并、OSV 映射 |
| `src/diff/adapter.ts` | 1,021 | 1.77% | 递归比较、脱敏、上限、循环引用 |
| `src/strategy/strategy.ts` | 968 | 10.49% | 跨项目策略档案清洗/相关度 |
| `src/trend/trend.ts` | 675 | 5.25% | 聚合口径、升降方向、复核指标 |
| `src/config/load.ts` | 3,646 | 52.85%（分支 31.66%） | 配置校验分支近 7 成未走 |
| `src/cli/index.ts` / `src/mcp/server.ts` | 1,273 / 1,626 | **0%（单测未加载）** | 参数解析、错误码、JSON-RPC 边界 |

### 0.4 本次已独立复现（非历史记录）

| 项 | 结果 |
| --- | --- |
| `npm run build` | 通过 |
| `npm test` | **479/479**，约 12s |
| `node scripts/acceptance-p0.mjs` | **17/17**（起 Edge、截图、批准基线、4 条阻断路径） |
| `node dist/cli/index.js run cli-demo` | 结论「可发布」，报告/产物/适配器差异齐全 |
| `node scripts/acceptance-runner.mjs --check` | 5 分片 / 39 套件校验通过 |
| `node scripts/check-claims.mjs` | 通过（10 个检测器、0 条绝对声明） |

结论：核心闭环可信，缺口在「覆盖面与真环境」，不在「能不能跑通」。这也是本文按
D1/D3 优先、而不是重写核心的原因。

---

## 1. 深度评分卡（D1–D7）

| 维度 | 权重 | 现状 | 满分线（可验收） | 对应阶段 |
| --- | --- | --- | --- | --- |
| D1 核心单测 | 25% | 全仓 29.23%；核心 8 模块中 7 个 <55% | 全仓行 ≥70%、分支 ≥70%；核心 8 模块行 ≥90%、分支 ≥80% | P1/P2 |
| D2 组合与故障注入 | 20% | 仅结论引擎/部分安全项 | 每个外部依赖四件套：超时/报错/畸形返回/部分失败；状态机合法+非法+恢复全转移 | P2/P4 |
| D3 适配器真环境 | 20% | 部分 mock + 历史记录 | 每个 stable 适配器有「正常/失败/恢复」三类可复跑验收与签字 | P3 |
| D4 变异测试 | 15% | **无** | 核心模块 mutation score ≥70%（首期 ≥60%） | P4 |
| D5 规模与长稳 | 10% | 有脚本，未常态化 | 24h soak 内存平稳、句柄不增长、p95 有回归门禁 | P5 |
| D6 外部独立验证 | 5% | 0 | ≥2 名外部使用者独立复现；≥1 次无上下文盲审 | P6 |
| D7 可维护性 | 5% | 7 个文件 >1,500 行 | 核心文件 ≤800 行；I/O 全部可注入；模块边界有 ADR | P1 |

「核心 8 模块」定义（本台账口径）：`run.ts`、`verdict/engine.ts`、`config/load.ts`、
`report/*`、`adapters/evaluate.ts`、`baseline/*`、`spec/*`、`diff/*`。

---

## 2. 分级声明（先缩面，再谈满分）

- [ ] **D-008 能力分级（P0）**：在 `eyeguard adapters`、MCP `list_adapters`、README 与
      `docs/coverage-ledger.md` 中统一标注 `stable / beta / experimental`。
      建议（**待责任人确认**）：
      - stable：`cli`、`api`、`library`、`web`（Edge/Chromium headless）
      - beta：`perf`、`embedded`（TCP 仿真）、`desktop`（Windows UIA）
      - experimental：`game2d`、`game3d`、`desktop`（Linux）、HIL、VLM/混沌、真实引擎桥
      完成标准：深度分分母只含 stable；experimental 不计分但必须在报告中标 `experimental`。
      证据：`adapters` 输出快照 + README 对照表。

> 不缩面的代价：9 适配器 × 3 环境 × 6 故障类 = 162 条真环境用例，单人无法维护。
> 缩面不是放弃能力，而是**把「已交付」改成「已声明」**。

---

## 3. 阶段待办

### P0 基线治理（1–2 天，必须最先做）

- [x] **D-001 提交工作区**：63 个未提交文件已提交为 `9600c74`，深度待办为 `47dee79`，
      版本升至 `0.26.0`，tag `v0.26.0`。证据：`git status` 干净、`git log --oneline -3`。
- [x] **D-002 覆盖率统一口径**：删除 `package.json` 中硬编码的 13 个
      `--test-coverage-include`，改为全量 `src/**` + `scripts/coverage-gate.mjs`
      解析覆盖表并映射回 `src/**/*.ts`（123 个文件）。
      完成（2026-12-12）：`npm test` 直接输出全量覆盖率并执行 ratchet。
- [x] **D-003 覆盖率 ratchet**：以 `docs/coverage-baseline.json`（29.25%/64.57%/40.01%）
      为下限，只许升不许降；单文件允许 0.5pp 抖动。
      完成（2026-12-12）：把基线临时改为 99% 后门禁退出码 1；恢复基线后通过。
      CI 的 `unit` job 运行 `npm test`，自动继承该门禁，无需改 workflow。
- [ ] **D-004 验收覆盖率合并**：`acceptance-*.mjs` spawn CLI 时设置
      `NODE_V8_COVERAGE=.tmp/v8cov`，用 c8/nyc 与单测覆盖率 merge。
      完成标准：`run.ts`、`mcp/server.ts`、`cli/index.ts` 不再是 0%/2%，报告标注「单测/验收/合并」三列。
- [ ] **D-005 分支保护**：`npm test`、`claims:check`、`acceptance-runner --check`、
      覆盖率 ratchet 设为 required checks。
- [x] **D-006 深度基线入账**：全量覆盖率基线、命令与口径已写入
      `docs/coverage-ledger.md` 第 7 节（2026-12-12），并与 `docs/coverage-baseline.json` 同源。
- [ ] **D-007 清理调试产物**：`.tmp` 121MB 中只保留可复现证据，其余归档；
      `.gitignore` 已覆盖，但需确认无敏感信息。证据：`.tmp` 文件清单 + gitleaks 结果。

### P1 可测化重构（1–2 周，深度的真正瓶颈）

> 现在很多代码不是「不想测」，而是没有测试缝。不做这一步，P2 的 90% 目标只能靠堆集成测试。

- [ ] **D-101 拆 `config/load.ts`**（3,646 行）→ `schema.ts` / `defaults.ts` /
      `validate.ts` / `normalize.ts`；导出纯函数，文件读取留在薄壳。
      完成标准：每个文件 ≤800 行；现有 `config-load.test.ts` 不改断言仍通过。
- [ ] **D-102 拆 `run.ts`**（2,988 行）→ `pipeline/prepare.ts`、`pipeline/run-scene.ts`、
      `pipeline/evaluate.ts`、`pipeline/aggregate.ts`、`pipeline/persist.ts`。
      完成标准：`evaluateBaselineAndDiff` 可从测试直接调用；每段有独立 fixture。
- [ ] **D-103 依赖注入**：统一 `deps` 对象（`fs` / `clock` / `net` / `spawn` / `random` /
      `now`），默认实现与测试假实现分离。
      完成标准：`explore/loop.ts`、`soak/run.ts`、`record/*`、`runner/*` 不再直接 import `node:fs`/`child_process`。
- [ ] **D-104 报告模板拆分**：`report/html.ts`、`markdown.ts` 拆为 `partials/`，
      输出改 golden file 快照。完成标准：3 个报告样例逐字节可复现。
- [ ] **D-105 适配器判定表导出**：把 `adapters/evaluate.ts` 的判定规则做成显式表，
      测试可枚举全部行。完成标准：判定表行数 = 分支数，无 `default` 黑洞。
- [ ] **D-106 模块边界 ADR**：为 `pipeline`、`deps`、报告模板、适配器契约各写 1 页 ADR。
- [ ] **D-107 代码规模门禁**：新增文件 ≤800 行、修改后核心文件不得增长；
      CI 用脚本检查。完成标准：`scripts/check-file-size.mjs` 入 CI。

### P2 核心单测补到 90%（2–3 周）

> 顺序按「算错结论的代价」排，不按目录顺序。每条都要求：失败时输出输入 + 期望 + 实际。

- [ ] **D-201 `run.ts` 编排**：场景失败/超时/取消/部分成功；基线候选 vs 自动批准；
      证据写入失败；多场景并发；`ready_wait_ms` 边界。目标行 ≥90%。
- [ ] **D-202 `report/*`**：HTML 转义/XSS（`<script>`、属性注入、Unicode 控制符）、
      超长文本、空字段、旧 schema 兼容（对齐 F-09 `unpricedCalls`）、3 格式一致性。
- [ ] **D-203 `config/load.ts`**：每个配置项的缺省/边界/非法/未知/冲突组合；
      目标分支 ≥85%。
- [ ] **D-204 `adapters/evaluate.ts`**：判定表全分支 + 9 适配器失败返回 + 不可用降级。
- [ ] **D-205 `diff/*`**：递归比较、脱敏、深度/节点上限、循环引用、敏感值指纹。
- [ ] **D-206 `security/supply-chain.ts`**：8 生态 purl、许可证合并/冲突、OSV 映射失败闭合。
- [ ] **D-207 `baseline/*` + `spec/*` + `review-exceptions`**：状态机全转移、
      篡改/过期/并发写、根节点畸形。
- [ ] **D-208 `verdict/engine.ts`** 边界补强：把当前 100% 行覆盖升级为
      分支/变异双门禁（与 P4 联动）。
- [ ] **D-209 `mcp/server.ts`**：15 工具的入参校验、错误码、超时、并发队列；
      至少覆盖「非法参数 / 目标不存在 / 运行中冲突 / 结果缺失」四类。
- [ ] **D-210 `cli/index.ts`**：每个子命令的 `--help`、必填缺失、路径越界、退出码矩阵。
- [ ] **D-211 `explore/*`**：预算耗尽、模型失败、页面崩溃、状态图重建、混沌轨迹最小化。
- [ ] **D-212 `game/*`、`temporal/*`、`vision/*`**：寻路/出界/坠落、
      采样编排、投票冲突与失败闭合；优先纯函数与状态机，不依赖浏览器。
- [ ] **D-213 断言质量抽查**：随机抽 50 个用例，人工确认「删掉实现能让测试失败」；
      结果记入台账。完成标准：抽查失败率 <10%，否则回到对应用例重写。

### P3 适配器契约测试与真环境（2–4 周）

- [ ] **D-301 契约套件**：新建 `test/contract/adapter-kit.ts`，9 个适配器各实现一组
      driver 假件，强制 6 类用例：正常 / 超时 / 畸形返回 / 部分失败 / 取消后资源释放 /
      重试×幂等。完成标准：无浏览器、无设备即可跑全部适配器判定逻辑。
- [ ] **D-302 web 真环境**：Edge/Chromium headless 进 CI；视觉模型用 mock provider
      做「成功/超时/非法 JSON/冲突」四类；真实模型单独签字，不进 CI。
- [ ] **D-303 api/cli/library 真环境**：进 CI，含失败与恢复；library 补 FAT/exFAT
      同秒 mtime 的已知边界（见复审第 9 节）。
- [ ] **D-304 desktop**：Windows UIA 在 CI runner 上跑最小链路（记事本窗口）；
      Linux AT-SPI 用 WSL 单独 runner；macOS 明确标 unsupported。
- [ ] **D-305 游戏适配器**：Godot/Unity/Unreal/Cocos 各 1 条真实构建 + 探针链路，
      产物与日志入 `docs/acceptance-records.md`；未跑环境保持阻塞记录。
- [ ] **D-306 embedded**：TCP 仿真进 CI；串口/CAN 桥接与 HIL 需真实设备，
      完成前在 `adapters` 中标 beta 并签字豁免。
- [ ] **D-307 适配器失败矩阵入账**：9 × 6 类故障的执行记录表（已跑/未跑/原因）。

### P4 变异测试（1–2 周）

- [ ] **D-401 引入 Stryker**：`devDependencies` 增加 `@stryker-mutator/core` 与
      `@stryker-mutator/typescript-checker`；仓库用 `node:test`，先接 `command` runner
      复用 `npm test`，不为变异测试引入第二套测试框架。
- [ ] **D-402 首期 3 模块**：`verdict/engine.ts`、`coverage/matrices.ts`、
      `adapters/evaluate.ts`，目标 mutation score ≥60%。
- [ ] **D-403 二期扩到核心 8 模块**，目标 ≥70%；不可杀死的等价变异登记豁免并说明理由。
- [ ] **D-404 CI 门禁**：每 PR 只跑受影响模块的增量变异；夜间跑全量。
- [ ] **D-405 变异报告入账**：`docs/mutation-report.md`（分数、存活变异、豁免清单）。

### P5 规模与长稳（1–2 周）

- [ ] **D-501 24h soak**：RSS 曲线、句柄数、临时目录增长、端口回收、子进程残留；
      完成标准：无单调增长、无泄漏、失败有明确原因。
- [ ] **D-502 大配置**：1,000 场景的加载/校验/汇总耗时与内存峰值；
      完成标准：有基线数字与回归阈值。
- [ ] **D-503 大产物**：10 万条安全发现的 SARIF/HTML/Markdown 生成时间与内存；
      完成标准：不 OOM，耗时有上限。
- [ ] **D-504 并发写**：8 个 run 同时写 `.eyguard`（交付物/缓存/端口/trend）；
      完成标准：无丢更新、无交叉污染；参照例外文件并发测试的方法。
- [ ] **D-505 性能回归门禁**：核心路径 p95 超过基线 20% 即失败。

### P6 外部独立验证（持续）

- [ ] **D-601 新人 30 分钟复现**：2 名未看过代码的人只给 README + 仓库，
      跑通 demo 并各提 1 个问题；记录卡点。
- [ ] **D-602 无上下文盲审**：换一个完全无上下文的审查者（或模型）按
      `REVIEW_SPEC.md` 阶段 0–8 独立复审，重点核 D1–D5 数字。
- [ ] **D-603 真实用户在真实项目上试用**：至少 1 个非示例项目，记录误报/漏报与人工复核率。
- [ ] **D-604 豁免台账**：`docs/waivers.md` 登记所有未跑项、责任人、到期时间；
      发布时必须展示。
- [ ] **D-605 对外声明收敛**：README 只保留条款式量化声明；深度分数与覆盖口径必须同源。

---

## 4. 明确不做（防止越补越假）

- [ ] **D-N1** 不为 `report` 模板、`types.ts` 等纯样板写无意义用例凑覆盖率。
- [ ] **D-N2** 不写「只断言 mock 被调用」的测试；断言必须落在可观察行为上。
- [ ] **D-N3** 在 D1 达到 70% 之前，不新增适配器、不扩 README 功能章节。
- [ ] **D-N4** 不把验收套件当单测用；两者职责分离（判定逻辑 vs 接线正确）。
- [ ] **D-N5** 不用历史通过记录替代本轮证据；未跑就写未跑。
- [ ] **D-N6** 不为提高分数放宽任何门禁或阈值。
- [ ] **D-N7** 不把 experimental 能力计入深度分母。

---

## 5. 6 周冲刺版（拿 80% 收益）

| 周 | 目标 | 验收 |
| --- | --- | --- |
| 1 | P0 全部 + 全量覆盖率基线 + 分级声明 | 真实合并覆盖率进 CI；`adapters` 标分级 |
| 2 | D-101/102/103 重构 | 核心文件 ≤800 行；`run.ts` 可直调 |
| 3–4 | P2 的 D-201～D-207 | 全仓 ≥55%、核心 ≥85% |
| 5 | P3 的 D-301/302/303 | 3 个 stable 适配器 6 类契约用例全绿 |
| 6 | P4 的 D-401/402 + P5 的 D-501 | mutation ≥60%；24h soak 平稳 |

6 周后的合理预期：**全仓 60–65% / 核心 85–90% / 变异 60–70% / stable 适配器有契约测试**。
最后 1 分（D6 外部验证与 D5 长期数据）只能靠时间和真实用户，不能压缩。

---

## 6. 门禁与命令（落地口径）

### 6.1 覆盖率

```bash
# 单测 + 全量覆盖率 + ratchet（D-002/D-003 已落地）
npm test
# 等价于：npm run build:test && node --test --experimental-test-coverage \
#   --test-coverage-include=".tmp/test-build/src/**/*.js" ".tmp/test-build/test/*.test.js"
# 然后由 scripts/coverage-gate.mjs 解析并对比 docs/coverage-baseline.json

# 验收合并（D-004 落地后）
NODE_V8_COVERAGE=.tmp/v8cov node scripts/acceptance-runner.mjs --shard 1
npx c8 report --temp-directory .tmp/v8cov --reporter=text --reporter=json-summary
```

阈值（ratchet，只升不降）：

| 阶段 | 全仓行 | 全仓分支 | 核心 8 模块行 | 核心分支 |
| --- | --- | --- | --- | --- |
| 基线（D-003） | 29.25% | 64.57% | 记录现状 | 记录现状 |
| P2 完成 | ≥55% | ≥65% | ≥85% | ≥70% |
| P4 完成 | ≥65% | ≥70% | ≥90% | ≥75% |
| 满分 | ≥70% | ≥70% | ≥90% | ≥80% |

### 6.2 变异测试（示例配置，D-401）

```json
{
  "mutate": [
    "src/verdict/engine.ts",
    "src/coverage/matrices.ts",
    "src/adapters/evaluate.ts"
  ],
  "testRunner": "command",
  "commandRunner": { "command": "npm test" },
  "thresholds": { "high": 80, "low": 60, "break": 60 }
}
```

> 仓库用 `node:test`，没有现成的 Stryker runner：优先用 `command` runner 直接复用
> `npm test`（零改造，但慢）；若全量太慢，先按模块缩小 `mutate` 范围，
> 不要为变异测试引入第二套测试框架。

### 6.3 文件规模门禁（D-107）

`scripts/check-file-size.mjs`：核心目录单文件 >800 行失败；非核心 >1,200 行失败；
豁免需在 `docs/waivers.md` 登记。

---

## 7. 风险与依赖

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| 单人维护 + 功能面过大 | 深度永远追不上广度 | 先执行第 2 节分级声明，缩分母 |
| 真引擎/硬件/WSL 环境缺失 | D3 无法满分 | 保持阻塞记录 + 签字豁免，不造假 |
| 真实模型 API Key/费用 | D3 视觉部分不可复跑 | mock 覆盖判定逻辑；真实模型只做一次性签字验收 |
| 重构引入回归 | 深度没提升反而更糟 | P1 每步先跑现有 479 单测 + 受影响验收 |
| 覆盖率数字被用于营销 | 重演「9% 样本上的 87%」 | 所有报告必须同时给「范围 + 命令 + 日期」 |

---

## 8. 台账（完成后填写）

| 任务 | 负责人 | 开始 | 完成 | 证据（命令/产物/用例） | 备注 |
| --- | --- | --- | --- | --- | --- |
| D-001 |  |  |  |  |  |
| D-002 |  |  |  |  |  |
| D-003 |  |  |  |  |  |
| D-004 |  |  |  |  |  |
| … |  |  |  |  |  |

> 完成定义（DoD）：任务勾选前必须同时具备 ① 复现命令 ② 真实输出 ③ 产物路径
> ④ 受影响套件回归结果；缺一项视为未完成。
