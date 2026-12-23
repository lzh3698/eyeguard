# 深度提升待办（DEPTH-D1…D7，2026-12-12）

来源：2026-12-12 对全仓的深度评估（独立复跑构建、单测、全量覆盖率、p0 验收与 CLI 端到端）。
状态（2026-12-22 更新）：**主体已落地，剩余缺口明确**——P0/P1/P2 全部完成；P3 的 Windows 浏览器/API/CLI/library/桌面/嵌入式 TCP 验收已进入真实 CI 并全绿，library mtime 边界与记事本 UIA 最小链路已补；P4 的 10 模块变异门禁三个 CI 路径已回填成功、10 模块 322 存活 + 40 无覆盖共 362 条等价豁免全部逐条登记（未豁免 0，D-403 已勾选）、`verdict-engine`/`evaluate`/`baseline`/`spec`/`diff-adapter`/`config` 等 8 个模块存活体逐条审计完成（`diff-adapter` 2026-12-20 rerun7 后 80 存活 + 22 无覆盖共 102 条全部登记等价；`config` 2026-12-21 rerun10 后 76 存活 + 9 无覆盖共 85 条全部登记等价；`spec` 2026-12-22 注入式补测后原 2 条不可读分支被杀死、剩余 27 条等价；`report` 2026-12-22 rerun9 后 99.04%、68 条全部登记等价；D-403 已审计闭环并勾选）；P5 的规模/性能已完成，soak 已补分段续跑并接入 GitHub workflow；2026-12-21 正式 24h run `50573675835` 5 段全部 success，下载 `soak-state-5` 核验 `soak.json` status=completed、rounds=1432（全 pass/0 errors）、durationMs=86400001.769、RSS 稳定（avg 59.1/p95 63.3/max 122.1MB，首末 -55.6MB），D-501/W-004 已完成（句柄/临时目录未单独量化，见 `docs/waivers.md` W-004）；P6 已完成 1 次 AI 模型无上下文盲审（报告 `docs/review-report-2026-12-19-blind.md`，不能替代真人 D-601/真实用户 D-603）。逐项状态见正文与 `docs/waivers.md`。本文把「深度」拆成可测量的 7 个维度与可验收的任务，按投入产出比排序；
每项独立提交、独立验收，完成一项勾掉一项，不允许用历史结果冒充本轮结果。

## 总则（沿用项目既有原则）

1. 不改变三态判定口径（pass / needs_review / blocked），不放宽任何 fail-closed 门禁。
2. 零静默：覆盖率、变异分数、未跑项、环境缺失都必须显式可见；不允许「跳过但不记录」。
3. 每个结论必须有命令输出、产物路径或用例名作为证据；没跑就写「未跑及原因」。
4. 深度分只对**声明为 stable 的能力**计分；experimental 能力不计入分母，但必须显式标注。
5. 先测量、后优化：任何覆盖率/变异目标必须先有基线数字，禁止直接写目标值了事。

---

## 0. 实测基线（2026-12-12，本机 Node v24.16.0）

### 0.1 三种覆盖口径的差距

| 口径 | 行 | 分支 | 函数 | 统计范围 |
| --- | --- | --- | --- | --- |
| 旧门禁（D-002 前） | 87.13% | 79.91% | 91.96% | **仅 13 个文件**（编译产物 202,005 B） |
| 全 `src` 单测（`npm test`） | **34.29%** | 60.64% | 36.91% | 167 个文件，未加载按 0% 计 |
| 单测 + `p0` + `adapters` 验收（合并） | **43.78%** | 62.68% | 49.14% | 同左；验收单独贡献 33.96% |

- 旧门禁覆盖的代码量约占全仓编译产物的 **9.4%**；「87%」不是假数据，但它是窄口径。
- 2026-12-12 起统一用 **c8 + `NODE_V8_COVERAGE`**：单测、验收、合并三列同一口径，
  不再使用 Node 原生文本表（其行计数包含空行/注释，且无法与验收合并）。
- 复现命令（基线见 `docs/coverage-baseline.json` / `docs/coverage-baseline.merged.json`）：

```bash
npm test                       # 单测 + 全 src 覆盖率 + ratchet（CI 用这条）
npm run coverage:merged        # 单测 + p0 + adapters 采集并合并（约 6–10 分钟）
npm run test:update-coverage   # 人工确认后重写单测基线
npm run coverage:merged:update # 人工确认后重写合并基线
```

- 合并口径仍只含 `p0` 与 `adapters` 两个验收套件；其余 36 个套件尚未纳入（D-004 后续），
  因此 43.78% 是**下界**，不是上限。
- **2026-12-23 刷新**：单测 **66.03% / 83.35% / 74.71%**（行/分支/函数，173 文件，`npm test`，889/889 单测；2026-12-21 为 65.35% / 79.95% / 74.51%，866/866；2026-12-20 为 65.31%/79.63%/74.51%，850/850；2026-12-19 为 65.29%/79.38%/74.51%，盲审复跑 65.27%/79.35%/74.51%，V8 计数抖动 ≤0.03pp）；合并扩面到**全部 40 个非 security 验收套件**（`p0`…`matrix`；security 仍由 `security-smoke` 独立）并于 2026-12-23 全量重跑刷新基线 `docs/coverage-baseline.merged.json`：单测 66.04% / 验收 74.57% / **合并 81.69% 行、86.25% 分支、89.54% 函数**（173 文件，`measuredAt=2026-12-23T11:00:24.840Z`，40 个套件全部通过；2026-12-19 历史值为 65.27% / 74.57% / 合并 81.62%/84.37%/89.54%）；`run.ts` 合并 100%、`verdict/engine.ts` 100%、`adapters/evaluate.ts` 99.59%、`config/load.ts` 100%（2026-12-23；历史 99.43%）、`cli/index.ts` 84.60%、`mcp/server.ts` 87.45%。W-002 已完成（40/40 套件）；40 套件原始 V8 覆盖导致 c8 默认 4GB 堆 OOM，已为 `coverage-merged.mjs` 增加 `--reuse` 与 `EYEGUARD_COVERAGE_HEAP_MB`（默认 8GB）；2026-12-23 以 `--update --keep` + `EYEGUARD_COVERAGE_HEAP_MB=10240` 一次跑通（首次在 adapters 子项遇偶发崩溃，单独复跑 245/245 后完整重跑通过）（行/分支/函数，173 文件，`npm test`；同轮独立盲审复跑 65.27% / 79.35% / 74.51%，V8 计数抖动 ≤0.03pp；2026-12-20 审计补测后实测 **65.31% / 79.63% / 74.51%**，850/850 单测；2026-12-21 config 审计补测后实测 **65.35% / 79.95% / 74.51%**，866/866 单测）；合并扩面到**全部 40 个非 security 验收套件**（`p0`…`matrix`；security 仍由 `security-smoke` 独立）并刷新基线 `docs/coverage-baseline.merged.json`：单测 65.27% / 验收 74.57% / **合并 81.62% 行、84.37% 分支、89.54% 函数**（173 文件，`measuredAt=2026-12-19T09:41:35Z`，全部 40 个套件通过）；`run.ts` 合并 100%、`verdict/engine.ts` 100%、`adapters/evaluate.ts` 99.59%、`config/load.ts` 99.43%、`cli/index.ts` 84.60%、`mcp/server.ts` 87.45%。W-002 已完成（40/40 套件）；40 套件原始 V8 覆盖 943 文件（3.4GB）导致 c8 报告 OOM（默认 4GB），已为 `coverage-merged.mjs` 增加 `--reuse` 与 `EYEGUARD_COVERAGE_HEAP_MB`（默认 8GB）并用 `--reuse` 成功生成报告。
- 2026-12-19 核心 8 模块合并聚合（盲审独立按 `.tmp/cov-report-merged/coverage-summary.json` 汇总 39 文件）：行 **98.04%** / 分支 **92.92%** / 函数 **99.48%**（行≥90、分支≥80 目标达成）。历史 2026-12-12（仅 p0+adapters 2 套件）口径为 `run.ts` 56.04%、`cli/index.ts` 38.78%、`mcp/server.ts` 39.74%、配置模块 61.57%，已被 9 套件刷新取代；配置 11 文件按 2026-12-19 合并报告汇总约 99.61%。

### 0.2 零直接单测的模块（17 个，约 20,145 行，占 src 约 38%）

`assertions`、`capture`、`causal`、`cli`、`consensus`、`critic`、`diff`、`explore`、
`game`、`history`、`joint`、`mcp`、`probe`、`record`、`report`、`strategy`、`vision`。
（判定方式：`test/*.ts` 中没有任何文件 import 该目录；验收脚本的间接覆盖不计入。）

### 0.3 最严重的深度空洞（行覆盖，单测 / 合并）

| 文件 | 行数 | 单测 | 合并 | 风险 |
| --- | --- | --- | --- | --- |
| `src/run.ts` | 723 | 20.98% | 56.04% | 编排薄壳；场景执行移入 `pipeline/scene-*` 后仍未直测 |
| `src/pipeline/scene-finalize.ts` | 623 | 2.80% | 25.54% | 时域/录屏/视觉收尾刚拆出，单测尚未跟上 |
| `src/report/partials/*`（10 文件） | 67–567 | 23.9%–81.6% | 23.9%–81.6% | 报告分片；golden 已锁输出字节，但 XSS/超长文本/旧 schema 分支仍未直测（D-202） |
| `src/adapters/perf.ts` | 527 | 6.20% | 6.20% | 压测统计、错误率、未隔离降级无单测 |
| `src/adapters/library.ts` | 212 | 12.78% | 12.77% | 结构化报告解析、陈旧产物判定无单测 |
| `src/adapters/desktop.ts` | 564 | 24.83% | 24.83% | 重试/超时/日志截断路径未覆盖 |
| `src/adapters/evaluate.ts` | 477 | 78.92% | 95.58% | 判定表 23 条已逐条覆盖；剩余为表达式沙箱异常路径 |
| `src/explore/loop.ts` | 697 | 6.37% | 6.36% | 探索主循环、预算、崩溃恢复无单测 |
| `src/explore/chaos.ts` | 648 | 14.16% | 14.16% | 混沌轨迹、最小化、安全边界无单测 |
| `src/explore/repro.ts` | 556 | 13.98% | 13.97% | Bug 单复现链路无单测 |
| `src/game/navmesh.ts` | 1,097 | 9.23% | 9.23% | 寻路/出界/坠落判定无单测 |
| `src/temporal/timeline.ts` | 219 | 27.78% | 27.77% | 三通道采样编排无单测 |
| `src/vision/judge.ts` | 306 | 12.69% | 24.16% | 投票/冲突/失败闭合无单测 |
| `src/security/sandbox.ts` | 247 | 16.48% | 16.47% | 沙箱授权矩阵无单测 |
| `src/security/dynamic.ts` | 485 | 11.89% | 11.89% | DAST 失败/部分失败路径无单测 |
| `src/security/supply-chain.ts` | 1,821 | 23.77% | 23.77% | 8 生态坐标、许可证合并、OSV 映射 |
| `src/diff/adapter.ts` | 1,021 | 12.65% | 42.65% | 递归比较、脱敏、上限、循环引用 |
| `src/strategy/strategy.ts` | 968 | 20.06% | 20.05% | 跨项目策略档案清洗/相关度 |
| `src/trend/trend.ts` | 675 | 21.99% | 21.98% | 聚合口径、升降方向、复核指标 |
| `src/config/*`（11 个文件，D-101 拆分后） | 3,875 | 54.63% | 61.57% | 配置校验分支仍有近 4 成未走，`joint.ts` 13.72% |
| `src/cli/index.ts` / `src/mcp/server.ts` | 1,273 / 1,628 | **0%** | 38.78% / 39.74% | 参数解析、错误码、JSON-RPC 边界 |

### 0.4 本次已独立复现（非历史记录）

| 项 | 结果 |
| --- | --- |
| `npm run build` | 通过 |
| `npm test` | **483/483**，约 20s（含 c8 采集；2026-12-19 盲审复跑 830 测试耗时 49.9s，机器负载相关） |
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
| D1 核心单测 | 25% | 单测行 **66.03%** / 分支 **83.35%** / 函数 **74.71%**（2026-12-23 实测，173 文件，889/889 单测；2026-12-21 为 65.35%/79.95%/74.51%，866/866；2026-12-20 为 65.31%/79.63%/74.51%；2026-12-19 为 65.29%/79.38%/74.51%，盲审复跑 65.27%/79.35%/74.51%）；合并 **81.69% / 86.25% / 89.54%**（2026-12-23，全部 40 个非 security 验收套件，173 文件，单测列 66.04%/83.37%/74.71%；2026-12-19 历史值 81.62%/84.37%/89.54%；此前 2026-12-12 仅 2 套件 43.78%）；核心 8 模块合并聚合 98.04/92.92/99.48（盲审按 9 套件时点重算） | 合并行 ≥70%、合并分支 ≥65%；核心 8 模块合并行 ≥90%、分支 ≥80% | P1/P2 |
| D2 组合与故障注入 | 20% | 9/9 适配器六类契约已完成并随双平台 `unit` CI 运行（54/54）；p2c 新增 mock 视觉超时场景，成功/超时/非法 JSON/冲突四类齐全 | 每个外部依赖四件套：超时/报错/畸形返回/部分失败；状态机合法+非法+恢复全转移 | P2/P4 |
| D3 适配器真环境 | 20% | Windows 托管 CI 5 个分片全量验收常态化（Edge 浏览器、API/CLI/library、Windows UIA 桌面、嵌入式 TCP、mock 视觉）；WSL2 Alpine 独立 runner 的 Linux AT-SPI 2026-12-19 修复残留 X socket/lock 后复跑 11/11；真引擎本机复跑 Godot/Cocos/Unity 通过（Unreal 阻塞）、硬件阻塞；真实付费模型仍缺 | 每个 stable 适配器有「正常/失败/恢复」三类可复跑验收与签字 | P3 |
| D4 变异测试 | 15% | 10 个已登记模块（2026-12-22 Windows 实测）：核心 8 模块组全部 ≥70%（`run.ts` 96.96%、`verdict-engine` **98.23%**、`config/*` **98.60%**、`report/*` **99.04%**、`evaluate` **98.17%**、`baseline` **96.25%**、`spec` **96.51%**、`diff-compare` 97.50% + `diff-adapter` **94.65%**），加 `matrices` 100%；合计 19,053 变异体、**98.10%**、0 错误（covered 98.31%，killing 18,691 = 18,626 杀死 + 65 超时）；等价豁免 **362 条**（`diff-compare` 2、`verdict-engine` 13、`run` 18 含 2 条无覆盖回退文案、`evaluate` 12 含 1 条无覆盖、`diff-adapter` 102 含 22 条无覆盖、`config` 85 含 9 条无覆盖、`baseline` 35 含 3 条无覆盖、`spec` 27 含 1 条无覆盖、`report` 68 含 2 条无覆盖；共计存活 322 条 + 无覆盖 40 条），**未豁免 0**；`spec` 2026-12-22 注入式补测重跑 96.51%（原 id 172/174 已杀死），`report` 2026-12-22 rerun9 重跑 99.04%（7,044 杀死/0 超时/66 存活/2 无覆盖，68 条全部登记等价），`config` 2026-12-21 rerun10 重跑 98.60%，`diff-adapter` 2026-12-20 rerun7 重跑 94.65%；D-404 CI 门禁三个路径已回填成功（schedule 全量 51.6min、master push 全量 33.5min、PR 33.3min + pr-acceptance 7min；PR #14 全量 mutation 约 34.0min、PR #16 PR/push 全量 mutation 36m10s/53m36s 且合并 `16a499f`、PR #18 PR run 全量 10 模块 mutation 61m15s（10 模块 PASS）与 push run 仅选 `report` 21m31s 且合并 `b5dda75`） | 核心模块 mutation score ≥70%（首期 ≥60%） | P4 |
| D5 规模与长稳 | 10% | D-502/D-503/D-504/D-505 已有本机基线（1,000 场景、10 万条发现、8 并发、5 条核心路径 p95 门禁）；soak 已支持 `--resume/--segment` 分段续跑并接入 `.github/workflows/soak.yml`；**2026-12-21 正式 24h run `50573675835`（5 段 × 330min）5 段全部 success**，下载 `soak-state-5` 核验 `soak.json` status=completed、rounds=1432（全 pass/0 errors）、durationMs=86400001.769、RSS avg 59.1/p95 63.3/max 122.1MB、首末 -55.6MB，D-501/W-004 完成（句柄/临时目录未单独量化，已如实登记） | 24h soak 内存平稳、句柄不增长、p95 有回归门禁 | P5 |
| D6 外部独立验证 | 5% | 已获得 **1 次 AI 模型无上下文盲审**（2026-12-19，`docs/review-report-2026-12-19-blind.md`；非人类，不能替代 D-601/真实用户 D-603）；D-601/D-603 未开始 | ≥2 名外部使用者独立复现；≥1 次无上下文盲审 | P6 |
| D7 可维护性 | 5% | 6 个文件 >1,500 行（`config/load.ts` 已拆分） | 核心文件 ≤800 行；I/O 全部可注入；模块边界有 ADR | P1 |

「核心 8 模块」定义（本台账口径）：`run.ts`、`verdict/engine.ts`、`config/*`、
`report/*`、`adapters/evaluate.ts`、`baseline/*`、`spec/*`、`diff/*`。

---

## 2. 分级声明（先缩面，再谈满分）

- [x] **D-008 能力分级（P0，2026-12-12 已落地）**：`AdapterDeclaration` 新增
      `maturity: stable | beta | experimental`，`eyeguard adapters`、MCP `list_adapters` /
      `get_report`、HTML/Markdown 报告均展示；`result.json` schema 升至
      `eyeguard.p2-adapters/11`；README 增加分级对照表；单测
      `test/adapter-maturity.test.ts` 锁定 stable 集合。
      分级结果：
      - stable：`web`、`api`、`cli`、`library`
      - beta：`desktop`（Windows UIA）、`perf`、`embedded`（TCP 仿真）
      - experimental：`game2d`、`game3d`、桌面 Linux 分支、HIL、VLM/混沌、真实引擎桥
      完成标准：深度分分母只含 stable；experimental 不计分但必须在报告中标 `experimental`。
      证据：`node dist/cli/index.js adapters` 输出含「成熟度 稳定（stable）」。`

> 不缩面的代价：9 适配器 × 3 环境 × 6 故障类 = 162 条真环境用例，单人无法维护。
> 缩面不是放弃能力，而是**把「已交付」改成「已声明」**。

---

## 3. 阶段待办

### P0 基线治理（1–2 天，必须最先做）

- [x] **D-001 提交工作区**：63 个未提交文件已提交为 `9600c74`，深度待办为 `47dee79`，
      版本升至 `0.26.0`，tag `v0.26.0`。证据：`git status` 干净、`git log --oneline -3`。
- [x] **D-002 覆盖率统一口径**：删除 `package.json` 中硬编码的 13 个
      `--test-coverage-include`；改用 `NODE_V8_COVERAGE` + c8 采集，按 source map
      映射回 `src/**/*.ts`，含未加载文件（按 0% 计），共 **134 个文件**。
      完成（2026-12-12）：`npm test` 输出全量覆盖率并执行 ratchet，约 40s。
- [x] **D-003 覆盖率 ratchet**：以 `docs/coverage-baseline.json`（31.25%/62.45%/31.51%）
      为下限，只许升不许降；单文件与总体各 0.5pp 容差。
      完成（2026-12-12）：把基线临时改为 99% 后门禁退出码 1；恢复基线后通过。
      CI 的 `unit` job 运行 `npm test`，自动继承该门禁，无需改 workflow。
- [x] **D-004 验收覆盖率合并**（2026-12-19 已扩到全部 40 个非 security 套件：2026-12-23 刷新为合并 81.69%/86.25%/89.54%，W-002 完成）：新增 `scripts/coverage-merged.mjs`，用
      `NODE_V8_COVERAGE` 同时采集单测（`.tmp/test-build`）与验收（`dist`），
      c8 按 source map 合并到同一 `src/*.ts`，输出「单测 / 验收 / 合并」三列。
      完成（2026-12-12，套件 `p0` + `adapters`；D-101/D-102/D-103 后重测）：
      - 全部 src：合并 43.78%（单测 34.29%、验收 33.96%；分支 62.68%、函数 49.14%）
      - `run.ts` 5.24% → **56.04%**；`cli/index.ts` 0% → **38.78%**；`mcp/server.ts` 0% → **39.74%**
      - 基线 `docs/coverage-baseline.merged.json`；尚未纳入其余 36 个套件，数字为下界。
- [x] **D-005 分支保护（2026-12-19 已完成）**：`master` 已启用分支保护，
      required checks = `unit (windows-latest)` / `unit (ubuntu-latest)` / `mutation` / `pr-acceptance`；
      `npm test`、`claims:check`、覆盖率 ratchet 由 `unit` 覆盖，`acceptance-runner --check` 已加入
      `pr-acceptance` job。`strict=true`（要求分支最新）、要求 PR（审批数 0）、`enforce_admins=true`、
      禁止 force push 与删除。配置通过 GitHub API 写入，证据见 `docs/waivers.md` W-001 与
      `docs/acceptance-records.md`「D-005 分支保护」。
- [x] **D-006 深度基线入账**：全量覆盖率基线、命令与口径已写入
      `docs/coverage-ledger.md` 第 7 节（2026-12-12），并与 `docs/coverage-baseline.json` 同源。
- [x] **D-007 清理调试产物（2026-12-12）**：删除本轮分析产生的临时脚本与
      c8 中间报告（`cov-report-*`、`covtest*`、`covparse.cjs` 等），`.tmp` 由
      **132.7MB → 121.2MB**；保留可复现证据（验收运行目录、soak 夹具）。
      敏感信息扫描：对 `.tmp` 全量匹配 `ghp_` / `sk-` / `AKIA` / 私钥头，
      命中 9 条，全部是 `test/security-pure`、`test/property` 的**假 token 夹具**，
      无真实凭据。`.tmp` 已被 `.gitignore` 覆盖。
      证据：`Get-ChildItem .tmp` 体积统计 + ripgrep 结果（2026-12-12）。

### P1 可测化重构（1–2 周，深度的真正瓶颈）

> 现在很多代码不是「不想测」，而是没有测试缝。不做这一步，P2 的 90% 目标只能靠堆集成测试。

- [x] **D-101 拆 `config/load.ts`（2026-12-12 已落地）**：3,646 行 → 11 个模块，
      每个文件 ≤800 行，`load.ts` 只保留「读文件 + 组装 Config」薄壳（325 行）。
      拆分映射（只搬代码，不改语义）：
      - `primitives.ts`（88）：`ConfigError`、类型守卫、`sceneDirectoryKey`
      - `web.ts`（254）：视口/差异/基线/采集/录屏/时域/引擎
      - `adapters.ts`（512）：API/CLI/库/性能/桌面/嵌入式/游戏
      - `security.ts`（497）：风险预算/覆盖率/门禁/扫描器沙箱
      - `vision-provider.ts`（40）+ `vision.ts`（265）：模型价格、视觉/评审/混沌/探索/因果
      - `actions.ts`（699）：动作/检查/模板/蜕变
      - `scenes.ts`（167）：场景与类型校验
      - `joint.ts`（488）：联合场景
      - `template.ts`（371）：内置配置模板
      完成标准：每文件 ≤800 行；`config-load.test.ts` 断言未改仍通过。
      证据：`npm test` 483/483；`npm run build` 通过；`node scripts/check-file-size.mjs`
      显示 `config/load.ts` 已退出 >800 行清单；`eyeguard run cli-demo --config …` 冒烟通过。
- [x] **D-102 拆 `run.ts`（2026-12-12 已落地）**：2,988 行 → 8 个 `pipeline/` 模块，
      最大 `run.ts` 723 行、`scene-finalize.ts` 623 行、`run-scene.ts` 617 行，全部 ≤800 行。
      拆分映射（只搬代码，不改语义）：
      - `pipeline/run-scene.ts`（617）：Web/游戏场景动作循环（点击/截图/时域/重放/剧本采样）
      - `pipeline/scene-finalize.ts`（623）：收尾（时域与重放产物、录屏证据、视觉/评审、判定）
      - `pipeline/scene-state.ts`（102）：两段之间共享的状态类型与 `SceneRunOutcome`
      - `pipeline/run-desktop.ts`（360）：桌面 UIA 场景执行
      - `pipeline/evaluate.ts`（327）：`evaluateBaselineAndDiff` / `summarizeVision` / `summarizeCost`
      - `pipeline/aggregate.ts`（320）：`result.summary` 汇总
      - `pipeline/artifacts.ts`（165）：`environment` 与产物清单映射
      - `pipeline/persist.ts`（132）：result/coverage/risk/report 等落盘
      完成标准：`evaluateBaselineAndDiff` 已导出为纯函数、可在测试直接 `import`；每段有独立
      fixture（`p0` + `adapters` 验收覆盖 run.ts 56.04% / aggregate 91.92% / artifacts 70.41%）。
      证据：`npm test` 483/483；`npm run build` 通过；`npm run coverage:merged:update` →
      合并 43.29%（单测 31.54%）；`eyeguard run cli-demo --config …` 冒烟 exit 0；
      `size:list` 存量债务 15 → 14 个 >800 行。
- [x] **D-103 依赖注入（2026-12-12 已落地）**：新增 `src/deps/` 统一 `Deps` 契约
      （`fs` / `clock` / `random` / `spawn` / `net`），默认实现 `default.ts` 与测试假实现
      `fake.ts` 分离；业务模块通过 `getDeps()` 在调用点取依赖，测试用
      `withDeps()` / `setDeps()` 注入并自动恢复。
      已迁移：`explore/loop.ts`、`explore/chaos.ts`、`explore/desktop-loop.ts`、`record/*`、
      `runner/start-command.ts`、`soak/run.ts`。守卫测试
      `test/deps.test.ts` 逐文件断言这 4 个目录不再出现
      `node:fs` / `node:fs/promises` / `node:child_process` 导入。
      完成标准：4 个目录零直连内建 I/O；假 I/O 可驱动真实模块。
      证据：`npm test` 490/490（新增 7 个 deps 用例）；`moveVideo`/`resolveFfmpeg`
      在内存假 fs 下断言调用序列；单测 31.69%、合并 43.40%。
- [x] **D-104 报告模板拆分（2026-12-13 已落地）**：`report/html.ts`（1,815 行）与
      `report/markdown.ts`（1,514 行）拆为
      `report/partials/{html,markdown}/{common,scene,run,explore,document}.ts`，
      入口只保留 1 行再导出。新增 `test/report-golden.test.ts`：3 个真实运行样例
      （web / api / cli）的 Markdown 与 HTML 输出与 `test/golden/report/` 逐字节比对，
      `UPDATE_GOLDEN=1` 可显式重生成。
      完成标准：3 个报告样例逐字节可复现；partials 单文件 ≤700 行、入口保持薄壳。
      证据：拆分前后 6 份输出字节相同；`npm test` 492/492；单测 33.95%、合并 43.49%。
      注意：拆分后 c8 首次把两个大文件的分支映射计入分母，单测分支基线
      62.50% → 59.13% 属口径修正（行/函数同时上升），已在 `coverage-ledger.md` 记录。
- [x] **D-105 适配器判定表导出（2026-12-13 已落地）**：`adapters/evaluate.ts` 的 schema
      判定改为显式 `SCHEMA_RULES`（23 条规则，稳定 ID + 说明 + evaluate），
      `applySchemaRules()` 逐条执行并返回命中的 `ruleId`；表已冻结，顺序即判定顺序，
      末尾没有 `default` 兜底错误（全部 skip 时返回 `{ error: null, ruleId: null }`）。
      新增 `test/adapter-evaluate.test.ts`：规则 ID 快照、ID 唯一性、23 条规则
      各有且仅有一个可触发样例，并断言错误文案与命中 ID。
      完成标准：判定表行数 = 可触发分支数（23/23），无 default 黑洞。
      证据：`npm test` 497/497；`adapters/evaluate.ts` 单测行 44.72% → 78.92%、
      合并 76.40% → 95.58%；单测 34.29%、合并 43.78%。
- [x] **D-106 模块边界 ADR（2026-12-13 已落地）**：新增 `docs/adr/`（索引 + 4 页）：
      `0001-pipeline-orchestration`（编排/执行/收尾/计算/落盘分层，单向依赖）、
      `0002-dependency-injection`（`Deps` 契约、默认/假实现分离、守卫边界）、
      `0003-report-partials`（入口薄壳、分片分层、golden 逐字节锁定）、
      `0004-adapter-contract`（声明/成熟度/执行入口/23 条 schema 判定表）。
      每页包含状态、背景、决策、后果、证据与例外，明确「以后加代码要守什么规则」。
      完成标准：4 个主题各 1 页 ADR，且与现有代码/任务台账一致。
      证据：`docs/adr/README.md` 索引；`npm run claims:check` 通过；
      ADR 中引用的 D-102/D-103/D-104/D-105 证据均可在台账与提交中复核。
- [x] **D-107 代码规模门禁（2026-12-12）**：新增 `scripts/check-file-size.mjs` 与
      `docs/file-size-baseline.json`（37 个 >400 行文件，16 个 >800 行存量债务）。
      规则：新增文件核心目录 >800 行、非核心 >1,200 行失败；存量文件超过基线即失败
      （只许缩不许涨）；统计口径为非空行，与既有台账一致。已接入 `npm run size:check`
      与 CI `unit` job。
      验证：`src/config/` 放入 810 行新文件 → 退出码 1；给存量 `embedded.ts` 加 1 行 →
      退出码 1；删除/还原后通过。

### P2 核心单测补到 90%（2–3 周）

> 顺序按「算错结论的代价」排，不按目录顺序。每条都要求：失败时输出输入 + 期望 + 实际。

- [x] **D-201 `run.ts` 编排（2026-12-13 已落地）**：新增 `test/run-project.test.ts`（35 个用例）
      覆盖场景失败/超时/部分成功、多场景顺序执行、基线候选与规格/例外门禁、证据/报告写入
      失败、安全审查失败、`start_command` 启动/停止与启动失败、探索成功/录屏缺失/内部异常、
      桌面场景与桌面探索、因果假设 error/supported、共识冲突、覆盖率与风险预算阻断。
      为无浏览器/桌面环境提供 `RunProjectRuntime` 注入点（`src/pipeline/run-runtime.ts`），
      生产调用不设置；场景/探索降级产物拆到 `src/pipeline/fallbacks.ts`（`run.ts` 661 行）。
      完成标准：目标行 ≥90%；定向测量 `run.ts` 语句 **98.07%**、分支 **82.23%**，仅
      `defaultLaunchBrowser` 与联合场景浏览器回调（需真实浏览器）未覆盖。
      验证：`npm test` 532/532；`scripts/check-file-size.mjs` 通过。
      **未覆盖例外**：虚拟浏览器只验证编排，真实浏览器/桌面执行仍由验收套件负责；取消操作
      当前没有对外取消入口，故未单独构造「取消」用例，改为验证启动失败的等价中断路径。
- [x] **D-202 `report/*`（2026-12-13 已落地）**：新增 `test/report-escape.test.ts`（6 个用例）：
      全字段注入 `<script>` / `<img onerror>` / 引号 / NUL / 双向控制符；自由文本与
      `href`/`src` 属性上下文；5 万字符超长文本；空字段；旧 schema 缺少
      `cost.unpricedCalls`；3 个样例的 HTML/Markdown 关键字段一致性。
      修复：HTML 标题与结论徽章转义 `verdictLabel`；`escapeHtml` 统一剥离不可见控制符
      与双向文本控制符；Markdown 输出在最终阶段转义原始 HTML（仅保留有意输出的 `<br>`），
      避免 `.md` 预览执行注入标签。3 个 golden 样例字节未变。
      完成标准：HTML 与 Markdown 均不出现原始 `<script>`/注入 `<img>`；旧 schema 输出与
      当前 schema 逐字节一致。验证：`npm test` 538/538。
- [x] **D-203 `config/load.ts` 组装层（2026-12-13 已落地）**：新增
      `test/config-load-branches.test.ts`（44 个非法/冲突场景 + 缺省值/未知键/文件缺失/
      release 联合场景 5 个用例），覆盖 profile、adapter/type 一致性、base_url 规则、
      joint 互斥项、非 Web 适配器限制、场景重复/目录碰撞、perf 传输与动作冲突、
      library/embedded/API 专项校验、浏览器与就绪窗口边界、未知键保留与读取错误。
      完成标准：`config/load.ts` 分支 ≥85%；定向测量 **92.66%**（全量单测运行
      93.33%），行覆盖同步提升。验证：`npm test` 543/543。
      **范围说明**：D-203 只覆盖 `load.ts` 组装层；拆分后的子模块校验仍不足，
      另立 D-203b，不把薄壳高分当作整层已达标。
- [x] **D-203b 配置子模块校验（2026-12-14 已落地）**：新增
      `test/config-submodules.test.ts`（33 用例）、`test/config-actions.test.ts`
      （17 用例）、`test/config-adapters.test.ts`（13 用例）、
      `test/config-security.test.ts`（15 用例），覆盖 8 个子模块的缺省值、上下界、
      非法类型/组合、互斥项、URL/镜像/路径规范与 release 强制项。完成标准：分支
      ≥85%；全量单测实测 `web.ts` / `scenes.ts` / `vision-provider.ts` / `vision.ts`
      100%、`joint.ts` 96.78%、`actions.ts` 97.99%、`adapters.ts` 99.45%、
      `security.ts` 99.71%。全量行 57.06%、分支 76.72%、函数 67.57%；`npm test`
      685/685。逐文件数字见 `docs/coverage-ledger.md`。
- [x] **D-204 `adapters/evaluate.ts`（2026-12-13 已落地）**：新增
      `test/adapter-evaluate-branches.test.ts`（7 个用例），覆盖 `getPath` 数组/空值/
      非整数索引、`p95` 空集与非有限值、表达式沙箱的宿主函数/循环引用/非法类型/
      语法错误、`evaluateAdapterExpr` 真值/假值/字符串/undefined、23 条判定规则的
      放行分支与 skip 后命中后续规则、循环数组元素的 uniqueItems 兜底。
      完成标准：判定表全分支可枚举；定向测量 `evaluate.ts` 行 **99.60%**、分支
      **96.89%**。9 适配器声明/失败与不可用降级由 `acceptance-adapters` 复验
      **245/245**（含 MCP list_adapters 9 个、不可达端口与运行失败路径）。
      验证：`npm test` 550/550；`node scripts/acceptance-adapters.mjs` 通过。
- [x] **D-205 `diff/*`（2026-12-13 已落地）**：新增 `test/diff-adapter.test.ts`（6 个用例），
      覆盖无历史参考（`no_reference`）、相同/新增/移除/变更四类、敏感键与
      Bearer/JWT/脱敏哈希不泄漏原值、JSON 深度 12 / 节点 5000 / 文本 200 变更上限、
      证据缺失/非法 JSON/结构无效/路径越界的 error 降级、kind/status 标签全量映射。
      完成标准：递归比较与上限可枚举；定向测量 `diff/adapter.ts` 行 **84.58%**、
      分支 **64.29%**（此前行 40.17%）。
      验证：`npm test` 556/556。
      **循环引用说明**：差异证据来自磁盘 JSON 文件，JSON 本身无法表示循环引用；
      当前公开入口不存在可注入循环对象的路径。若后续支持直接传入 JS 对象，必须
      新增循环保护与用例，不能按「JSON 不会循环」默认安全。
- [x] **D-206 `security/supply-chain.ts`（2026-12-13 已落地）**：新增
      `test/security-supply-chain.test.ts`（7 个用例），覆盖 npm/pypi/cargo/go/
      nuget/composer/gem/maven **8 生态** purl（含 npm scoped、Go/Composer/Maven
      namespace 编码）、SBOM 多来源合并与许可证冲突标记、允许/禁止/复核/未知
      许可证与 `failOnUnknown` 失败闭合、根 `package.json` 许可证缺失、
      内置漏洞基线命中与非标准版本闭合、OSV 详情查询失败仍按漏洞 ID 产出 finding、
      批量查询失败/`max_queries` 截断/不可查询版本显式报错。
      完成标准：8 生态 purl、许可证合并/冲突、OSV 映射失败闭合均可枚举；
      定向测量 `supply-chain.ts` 行 **49.71%**、分支 **58.11%**（此前行 23.77%）。
      验证：`npm test` 563/563。
- [x] **D-207 `baseline/*` + `spec/*` + `review-exceptions`（2026-12-13 已落地）**：
      新增 `test/state-machines.test.ts`（8 个用例），覆盖：
      基线 `install → 重复安装归档 → 畸形 meta`、审批影响 `create → unchanged →
      replace → size_mismatch → 阻断需 force`、审批日志跳过 null/数组/损坏行；
      性能基线 `missing → matched → regressed → environment_mismatch` 与运行归属/
      多压测选择/force 转移；规格 `missing → approved → 幂等 → 篡改 invalid →
      expired`；例外 `none → applied → auto_close=false 审计 → 过期 ignored →
      invalid 根节点 → 撤销`。
      修复：`validateExceptions` 在例外文件根节点为 `null`/数组时直接读取 `.schema`
      抛 TypeError，现改为可控 `invalid`；`addException` 对畸形根节点给出明确错误。
      完成标准：三个状态机的合法/非法/过期/篡改/根节点畸形转移均可枚举。
      定向测量：`baseline/store.ts` 100% / 分支 97.30%、`baseline/approve.ts` 100% /
      分支 87.50%、`baseline/perf.ts` 行 92.69% / 分支 80.60%、`baseline/governance.ts`
      行 73.43% / 分支 77.95%、`spec/engine.ts` 行 70.90% / 分支 66.67%、
      `review-exceptions/engine.ts` 行 77.31% / 分支 60.71%。
      验证：`npm test` 571/571。
- [x] **D-208 `verdict/engine.ts` 边界补强（2026-12-13 已落地）**：新增
      `test/verdict-engine-boundaries.test.ts`（4 个用例），覆盖视觉 unknown 冲突计数与
      缺省详情、Critic 缺省原因/分数/严重度、录屏/帧间/视觉时序/探针/重放/剧本断言
      缺省原因与高严重度分支、游历未完成、基线与差异缺省消息、`ratio` 缺失边界。
      完成标准：分支覆盖从 85.71% 提升到 **100%**（行 100%，18 个 verdict 用例）。
      验证：`npm test` 575/575。
      **变异门禁**：按 D-208 原文「与 P4 联动」，变异测试仍归 P4；本条目只完成分支
      门禁，不把分支 100% 冒充为变异已覆盖。
- [x] **D-209 `mcp/server.ts`（2026-12-13 已落地）**：新增 `test/mcp-server.test.ts`（3 个用例），
      用 `InMemoryTransport` 直接连接 MCP server/client，覆盖全部 **15 个工具**的列出与
      至少一次调用；四类错误路径：非法参数（`project: 123` Zod 拒绝）、目标缺失
      （场景/运行不存在）、未启用能力（安全审查、探索）、结果缺失（`get_report` /
      `list_causal_hypotheses` / `triage_review` 的 run_id 不存在）；并发两个 `run_check`
      经 `serialize` 队列顺序执行且均成功。
      为可测试性给 `startMcpServer()` 增加可选 `transport` 注入口（测试传
      `InMemoryTransport`，生产仍用 stdio），同时修复 `version.ts` 在 `.tmp/test-build`
      下找不到 `package.json` 的路径问题（向上查找最近 manifest）。
      定向测量 `mcp/server.ts` 行 **53.89%**、分支 **41.48%**（此前 0%）。
      验证：`npm test` 578/578。
      **口径说明**：全量分支 69.43% → 68.98% 是 MCP server 大量未走分支首次进入分母
      导致的度量归一化（行/函数同时上升），不是覆盖回退；基线随本次更新。
- [x] **D-210 `cli/index.ts`（2026-12-13 已落地）**：新增 `test/cli.test.ts`（4 个用例），
      对全部 **29 个子命令**执行 `--help`（退出 0 且含用法）、全局帮助与 `--version`；
      15 个必填参数命令缺参返回非零并给出 required 提示；未知命令、配置缺失、
      项目不匹配、`report ../outside` 运行 ID 路径越界均返回明确错误；真实 `run`
      通过退出 0、场景不存在阻断退出 2。
      完成标准：子命令帮助/必填缺失/路径越界/退出码矩阵可枚举。
      定向测量 `cli/index.ts` 行 **29.09%**、分支 **89.47%**（此前 0%）。
      验证：`npm test` 582/582。
      **口径说明**：全量分支 68.97% → 68.80%、函数 58.24% → 58.15% 是 CLI 大量 action
      实现首次进入分母（行同步 48.01% → 48.90%），不是功能回退；基线随本次更新。
- [x] **D-211a `explore/*` 纯决策层（2026-12-13 已落地）**：新增
      `test/explore-pure.test.ts`（5 个用例），覆盖预算解析/合并（s/m/h、取整、
      1s–600m 边界）、三态结论（确定性异常优先阻断、预算耗尽/失败/自主/混沌状态）、
      不变式（横向溢出、表达式 false、执行异常、全部通过）、快照指纹与 `bufferHash`
      稳定性、探索规划器（模型连续返回非法 JSON 的失败闭合、第一次解析失败后重试
      成功、wait 动作）。定向测量：`budget.ts` 100%、`verdict.ts` 100% / 分支 88.24%、
      `invariants.ts` 95.77%、`planner.ts` 78.45%、`snapshot.ts` 27.21%。
      验证：`npm test` 587/587。
- [x] **D-211b `explore/*` 浏览器集成（2026-12-14 已落地）**：新增
      `test/explore-browser-integration.test.ts`（6 个用例，全部用可注入 fake
      Page/BrowserContext，无浏览器依赖）覆盖：base_url 打开失败时 `failed` 闭合并落盘
      空状态图；真实状态图创建/回访（同一指纹不重复建节点）、S1→S2→S1 两条边、步骤
      计数与 `state-graph.json`/`action-traces.json`/策略档案落盘；页面无可交互元素时
      不调用决策模型直接结束；步数上限、tokens 上限与决策模型连续非法 JSON 的显式收尾；
      死按钮识别 → `buildBugs` 自动复现为 `BUG-001`（`minimizedSteps` 只保留探针动作）；
      3 条 20 动作轨迹在 24 次重放预算下依次得到 reproduced/reproduced/budget_exhausted，
      预算耗尽后不再打开页面。定向测量：`explore/loop.ts` 行 **71.40%** / 分支
      **64.81%**、`repro.ts` 行 **68.88%** / 分支 **45.65%**、`planner.ts` 行
      **82.56%**、`actions.ts` 行 **68.96%**；`snapshot.ts` 的 DOM 遍历在浏览器执行，
      Node 侧 fake `evaluate` 无法计入，仍为 27.21%。验证：`npm test` **607/607**；
      全量行 52.69% → **55.17%**、函数 64.35% → **66.94%**，分支 68.83% → 68.46%
      （新集成文件首次进入分母的归一化，0.37pp 在门禁容差内）。
- [x] **D-212a 视觉投票与失败闭合（2026-12-13 已落地）**：新增
      `test/vision-judge.test.ts`（4 个用例），覆盖 JSON 提取/畸形检查项降级、双模型
      一致通过、pass/fail 冲突、unknown、高严重度失败、单模型失败按
      `require_agreement` 闭合、全部失败 `all_failed`、未启用/无截图/`only_on_diff`/
      无检查项短路。
      定向测量：`vision/judge.ts` 行 **87.92%** / 分支 **87.50%**、`schema.ts` 94.49%、
      `provider.ts` 94.74%、`prompt.ts` 87.23%、`chat.ts` 64.37%。
      验证：`npm test` 591/591。
- [x] **D-212b `game/*` + `temporal/*` 浏览器集成（2026-12-14 已落地）**：新增
      `test/temporal-game-integration.test.ts`（10 个用例，全部用可注入 fake Page /
      fake CDP session / fake 帧源，无浏览器依赖）覆盖：
      `frame-decode` 的亮度/色度/子块极值与区域裁剪、非法 PNG 闭合；
      `compareReplayRuns` 的基准失败/单次失败/帧数不一致/块数不一致/阈值边界/
      异常上限 8/命中块坐标；`captureTimeline` 完成、页面错误、等待超时与执行异常
      四条路径（新增测试注入点 `deadlineMs`/`pollIntervalMs`，生产默认不变）；
      `captureScreencast` 的双帧 worker 解码与时间归一化（100000ms 间隔）、
      startScreencast 宽度/高度参数、逐帧 ack、零帧与坏帧失败闭合；
      `runGridTraversal` 脚本路径走通、出界、穿墙、起始穿墙、航点不可走、
      探针异常与路径不存在；`runNavmeshTraversal` 路径走通与 3D 产物、
      坠落、探针异常、节点缺失、无边、步数上限与路径不存在；
      `evaluateScriptedExpectations` 的命中/缺失/多余/越界/块数不一致/探针读取失败/
      探针路径缺失/偏差超限/采样失败。全部断言落在返回值与落盘产物上，不依赖
      mock 调用次数。验证：`npm test` → 601/601；全量行 50.29% → **52.69%**、
      函数 60.71% → **64.35%**，分支 68.85% → 68.83%（新增文件首次进入分母的
      归一化，0.02pp 在容差内）。
- [x] **D-213 断言质量抽查（2026-12-14 已落地）**：新增
      `scripts/assertion-audit.mjs`，从 `config/` 11 个源码文件的 332 条校验语句中
      按固定种子随机抽 50 条，删除单条 `throw` 后运行对应测试文件，要求测试失败。
      结果：50/50 被杀、存活率 **0.0%**（阈值 <10%）；复现命令
      `npm run build:test && node scripts/assertion-audit.mjs 50 20261214`。
      明细见 `docs/assertion-audit-2026-12-14.md`。全仓变异分数仍由 D-401 负责，
      本项只替代 W-005 中「断言质量抽查」部分。

### P3 适配器契约测试与真环境（2–4 周）

- [x] **D-301a 契约套件（I/O 适配器，2026-12-14 已落地）**：新增
      `test/contract/adapter-kit.ts`（六类契约统一入口，不适用必须写明原因、禁止静默跳过；
      提供本地 HTTP 假驱动、连接统计、进程存活探测与条件等待）与
      `test/adapter-contract.test.ts`（5 个适配器 × 6 类用例，全部无浏览器、无真实设备）：
      - `api`：200 JSON / 150ms 超时 / 非法 JSON 保留原文 / 首请求成功次请求连接重置 /
        超时取消后连接关闭 / GET 重试一致且证据分号；
      - `cli`：退出码 0 与 stdout / 子进程超时 + `timed_out` 证据 / 非 JSON 输出原样保留 /
        首个命令成功次个超时 / 删除子进程后 PID 不存活 / watch_files 重跑无变化；
      - `library`：退出码 0 与 JSON 报告 / 超时 / 非法 JSON → `reportError` / 缺报告由
        `auto-library-N-report` 协议检查判失败 / 超时后子进程退出 / 报告重跑一致；
      - `perf`：正常成功计数 / 全部失败显式报错 / 连接重置保留错误样本 /
        成功与失败并存时 `errorRate` 可判定 / 到期后连接全部释放 / 重复压测互不影响；
      - `embedded`：TCP 帧成功与 RTT / 设备不响应 → `timeout` + 阻断 / 非 JSON →
        `mismatch` / 首帧成功次帧超时均保留 / `session.close()` 后服务端连接关闭 /
        同一帧连续两次响应一致。
      完成标准（本阶段）：无浏览器、无设备即可跑通 5 个 I/O 适配器的判定与失败闭合。
      证据：`npm test`（等价命令）**690/690**；全量单测行 58.12% / 分支 76.69% /
      函数 68.46%（基线 50.29% / 68.85% / 60.71%，ratchet 通过）；新增用例
      `test/adapter-contract.test.ts` 5/5。
      **未覆盖**：`web` / `game2d` / `game3d` / `desktop` 需要浏览器或真实窗口，归 D-301b，
      不用假页面冒充六类契约全部通过。
- [x] **D-301b 契约套件（浏览器通道，2026-12-14 已落地）**：新增
      `test/contract/browser-driver.ts`（可注入失败模式的 fake `Page` /
      `BrowserContext`，只实现契约用到的 goto/locator/keyboard/mouse/screenshot/
      evaluate/close 与事件订阅，截图固定为 1×1 PNG）与
      `test/adapter-contract.test.ts` 中的 web / game2d / game3d 三组六类用例：
      - 正常：goto → click → screenshot，基线自动建立且 `diff.status=compared`、
        差异 0、结论可发布；
      - 超时：点击超过 30s 超时 → 场景阻断、首个动作保留、检查项 `not_run`；
      - 畸形：`page.goto` 抛非 `Error` 值 → 转成可读错误、适配器不崩溃；
      - 部分失败：首个 goto 成功、第二个 click 畸形失败、后续 screenshot 不执行；
      - 取消释放：页面已关闭错误 → 场景阻断，收尾仍调用 `page.close()`；
      - 重试幂等：同一场景连续两次运行结论一致，第二次与基线差异 0。
      完成标准：无真实浏览器即可跑通三个浏览器通道适配器的错误闭合与资源释放。
      证据：`npm test`（等价命令）**693/693**；全量单测行 **58.97%** / 函数
      **68.75%**；新增契约 8/8（5 个 I/O + 3 个浏览器通道）。
      **未覆盖**：这台假驱动不模拟渲染、视觉与时序能力（由各自专项套件覆盖），
      不把 fake Page 的通过当作真实浏览器验收。
- [x] **D-301c 契约套件（桌面适配器，2026-12-14 已落地）**：`desktop.ts` 的助手
      启动改走 `getDeps().spawn`，不再直接 `import { spawn } from 'node:child_process'`；
      新增 `test/contract/desktop-driver.ts`：假 PowerShell 助手按 `-Out` 写 JSON、
      按 `-ScreenshotOut` 写 1×1 PNG，可注入 `normal` / `hang` / `malformed`，
      并支持按第 N 次 spawn 失败的 `failAt`。六类用例：
      - 正常：初始截图 → click → 动作截图 → 终态截图，快照与 attempts 落盘、差异 0；
      - 超时：助手悬挂超过 15s 宽限 → `helper_timeout`，`kill()` 后子进程句柄关闭；
      - 畸形：`--out` 写出非 JSON → `helper_no_result`，适配器不崩溃、retries=0 不重试；
      - 部分失败：首个点击成功、第二个点击 `control_not_found`、后续截图不执行；
      - 取消释放：初始采集即失败 → 场景中止、无场景动作、spawn=settled、attempts 落盘；
      - 重试幂等：同一场景连续两次运行结论一致，第二次与基线差异 0。
      完成标准：无 Windows 窗口即可跑通桌面适配器的错误闭合与子进程释放。
      证据：`npm test`（等价命令）**694/694**；全量单测行 **59.97%** / 分支
      **75.94%** / 函数 **70.03%**；新增契约 9/9（5 个 I/O + 3 个浏览器通道 + 桌面）。
      **未覆盖**：假助手不验证真实 UIA 控件树、权限与 DPI 行为；真实窗口链路仍归
      D-304，不把假助手的通过当作 Windows UIA 验收。
- [ ] **D-302 web 真环境**（部分完成，2026-12-19）：Edge/Chromium headless 与 5 个 Windows CI 分片已常态运行；`scripts/acceptance-p2c.mjs` 的 mock 视觉覆盖成功（pass）、超时（新增 timeout 场景，`providerTimeoutMs=1000`，mock 延迟 2500ms，两个 provider 记录 `请求超时（1000ms）` 且 `all_failed` 不阻断）、非法 JSON（`retry-pass` 首轮 malformed 后重试成功）与冲突（top/low 分歧 3 分）；本机 2026-12-19 复跑 **119/119**；PR #2 run `50442682693`（`5caad05`，合并提交 `420eed7`）的 `pr-acceptance` 21.4min success 包含 `p2c`（新超时场景）与 `p0/p1`，双平台 `unit` success；合并后 master run `50444894163` 分片 2 日志 `p2c PASS 68.5s（119/119）`。真实模型不进 CI：2026-11-28 历史免费视觉实测记录 **5/5 用例、19/19 断言**（GLM-4.6V 429 后改用两路官方免费模型）；2026-12-19 修复 `probeProvider` 旧字段 `imageDataUrl`→`imageDataUrls[]` 后真实复跑 **3/5、9/11**（ZHIPU `glm-4.1v-thinking-flash` 真实图片 pass；`glm-4.6v-flash` 仍不可用；OpenRouter 免费视觉 503/429 仅 1 路可用，双 provider 门禁如实失败，证据 `.tmp/free-vision-real-acceptance-545Ei2/verification.json`），2026-12-23 再次复跑真实免费视觉仍为 **3/5、9/11**（`glm-4.6v-flash` 429；ZHIPU `glm-4.1v-thinking-flash` 返回非合法 JSON；OpenRouter 免费模型 503/429，证据 `.tmp/free-vision-real-acceptance-HbISvr/verification.json`）；2026-12-23 晚第三次复跑仍为 **3/5、9/11**（OpenRouter 实时 8 个免费视觉候选全部因 429/503/403/400 不可用；`glm-4.6v-flash` 仍 429；`glm-4.1v-thinking-flash` 脚本本轮返回非合法 JSON、单独探针可 pass，但仅单路无法通过双 provider 门禁，证据 `.tmp/free-vision-real-acceptance-2Lv4tW/verification.json`），正式人工签字仍缺，故不勾选完成。
- [x] **D-303 api/cli/library 真环境**（2026-12-19 完成）：API/CLI/library 的正常、失败与恢复验收随 `acceptance-adapters`（分片 1）与 `acceptance-p2f`（分片 3）在 Windows CI 验证；run `50434605725` 两个分片 success；本机 `coverage-merged` 2026-12-19 复跑 adapters/p2f/p3a 通过。修复 library FAT/exFAT 同秒 mtime 边界：`snapshotLibraryReport` 在运行前记录存在性/大小/mtime/sha256，`readLibraryReport` 仅在 2s 粗粒度窗口内且快照证明本次新建或内容变化时放行，否则仍判旧产物；新增 `test/library-mtime.test.ts`（1 个测试含 6 组边界：不存在→截断 mtime 接受、未变旧产物拒绝、同长度改写按内容指纹接受、>2s 拒绝、无快照保持严格语义、非法 JSON 仍闭合）。PR #2 run `50442682693`（`5caad05`）与合并后 master run `50444894163`（`420eed7`）已证实：双平台 `unit` success（含 library-mtime 与 soak-resume 830 测试），`pr-acceptance` 21.4min success 的受影响套件含 `adapters`/`p2f`/`p3a`（windows-latest），master 全量分片 1/3 同样 success。
- [x] **D-304 desktop**（2026-12-19 完成，范围：Windows CI UIA + WSL Linux runner + macOS unsupported）：Windows UIA 在 CI runner 上已运行完整 WinForms 桌面专项 `desktop-game3d`（分片 2，run `50434605725` success；合并后 master run `50444894163` 分片 2 日志 `desktop-game3d PASS 40.9s（88/88）`）并新增记事本最小链路 `scripts/acceptance-desktop-notepad.mjs`（本机 8/8；PR #2 run `50442682693` 与 master run `50444894163` 分片 2 日志 `desktop-notepad PASS 4.1s（8/8）`）；Linux AT-SPI 使用 WSL2 Alpine 独立 runner（`node scripts/acceptance-desktop-linux-wsl.mjs`），2026-12-19 修复 WSL 关机后 `/tmp/.X11-unix/X99` 旧 socket 与 `/tmp/.X99-lock` 残留导致跳过 Xvfb、AT-SPI 找不到应用的缺陷（先探测 Unix socket 可连接性并清理死 socket/lock），修复后复跑 **11/11**（窗口/5 控件、EditableText 填写、点击改标题、快照、PNG 截图，证据 `.tmp/desktop-linux-wsl-20261219c.txt`）；macOS 在 adapters 声明中明确 unsupported。边界：WGC 60fps 未实现（Windows 仍 PrintWindow 约 15fps），Linux 只验证 X11 + AT-SPI、Wayland 原生未验证；Linux AT-SPI 为 WSL 独立 runner 而非 GitHub 托管 runner。
- [ ] **D-305 游戏适配器**（2026-12-19 部分完成）：Godot 2026-12-19 本机复跑 **6/6、60/60**（证据 `.tmp/godot-real-acceptance-szvhfo/verification.json`）、Cocos **3/3、58/58**（证据 `.tmp/cocos-real-acceptance-Bbnqfc/verification.json`）、Unity **8/8、99/99**（总状态 passed，证据 `.tmp/unity-real-acceptance-a8z3uB/verification.json`），均为真实引擎构建与探针/浏览器门禁；Unreal 2026-12-19 复跑仍 `blocked_missing_official_engine`（工程结构 1/2 用例通过、12/12 断言，官方引擎/UBT 缺失）。托管 CI 缺官方引擎与 Unity 授权，未接线；且 Unreal 阻塞，不勾选完成。
- [x] **D-306 embedded**（2026-12-19 完成，硬件项按 beta+W-003 豁免）：TCP 仿真已进 CI（`acceptance-adapters` 分片 1、`acceptance-p2f`/`acceptance-p3a` 分片 3，run `50434605725` 全绿，分别 8 / 10min 级；合并覆盖 2026-12-19 复跑通过）；串口/CAN/HIL 需真实设备，`acceptance-hardware-real` 2026-12-19 复跑 1/4 通过、3 阻塞，总状态 `blocked_missing_real_hardware`（仅逻辑 COM1，无 USB 串口/CAN/调试探针/HIL 台架）；`adapters` 已把 `embedded` 标为 `beta`（D-008）并登记 W-003 豁免，硬件长稳不在已完成声明内。
- [x] **D-307 适配器失败矩阵入账（2026-12-14 已落地）**：新增
      `docs/adapter-failure-matrix.md`，登记 9 个适配器 × 6 类故障的 **54/54**
      本地契约执行结果、每个单元格的可观察证据，以及真实环境/CI/设备未跑项与原因。
      契约矩阵与「真实环境执行状态」分表记账，不把 fake 驱动通过当作真机验收。
      证据：`node --test ".tmp/test-build/test/adapter-contract.test.js"` 9/9 适配器、
      54/54 子用例通过，0 个 `not_applicable`；真实链路状态与 D-302–D-306 对齐。
      复现命令与耗时见矩阵文档开头。

### P4 变异测试（1–2 周）

- [x] **D-401 引入 Stryker（2026-12-15 本机实测）**：`devDependencies` 增加
      `@stryker-mutator/core`、`@stryker-mutator/tap-runner`、
      `@stryker-mutator/typescript-checker`。npm 上不存在 `command` runner，改用 tap runner
      以 `node --test-reporter=tap` 复用原生 `node:test`，未引入第二套测试框架。
      TypeScript 7.0.2 缺少 Stryker 需要的 `ts.parseConfigFileTextToJson`，本轮变异
      编译后 JS（可用 `tsc` 重建），TS 源级变异与 typescript-checker 均未启用，见
      `docs/mutation-report.md` §1。
- [x] **D-402 首期 3 模块（2026-12-15 本机实测）**：`verdict/engine` **65.58%**
      （735 变异体）、`coverage/matrices` **61.75%**（183）、`adapters/evaluate`
      **77.06%**（654），均 ≥60%；合计 1,572 个变异体、1,099 杀死、431 存活、42 无覆盖、
      0 错误。配置 `stryker.conf.json` / `stryker.matrices.json` / `stryker.evaluate.json`，
      明细见 `docs/mutation-report.md`。
- [x] **D-403 二期扩到核心 8 模块（2026-12-17 分数目标达成，2026-12-22 逐条审计闭环并勾选）**，目标 ≥70%；不可杀死的等价变异登记豁免并说明理由。
      **2026-12-16 进展**：新增 `test/verdict-engine-targeted.test.ts`（7 用例）、
      `test/matrices-contract.test.ts`（5）、`test/baseline-governance-targeted.test.ts`（8）、
      `test/spec-targeted.test.ts`（7），并补齐 `stryker.conf.json` / `stryker.matrices.json` /
      `stryker.baseline.json` / `stryker.spec.json` 与注册表。6 模块合计 3,359 变异体、**85.80%**。
      **2026-12-17 补齐**：`test/run-targeted.test.ts`、`test/config-template.test.ts` 与报告扩测后登记
      `run` 76.73%、`config` 87.34%、`report` 70.61%；新增 `test/diff-adapter-*.test.ts` 6 个测试文件/
      20 个用例与公共夹具 `test/diff-adapter-helpers.ts`，`diff-adapter` 由 26.97% 提升到 **86.67%**
      （1,906 变异体：1,606 杀死、46 超时、229 存活、25 无覆盖、0 错误；covered 87.83%），登记为第 10 个模块。
      **2026-12-18 审计推进**：`diff-compare` 新增 3 个用例（仅宽度/仅高度尺寸不一致、差异图像素颜色、
      抗锯齿 `includeAA=false`）后由 90.00% 提升到 **97.50%**（80 变异体：74 杀死、4 超时、2 存活、
      0 无覆盖、0 错误）；剩余 2 个循环边界存活体逐条审计为等价并登记豁免。
      （截至 2026-12-18 口径：10 个已登记模块合计 19,053 变异体、15,442 杀死、62 超时、2,291 存活、1,258 无覆盖、0 错误，
      total 81.37%、covered 87.13%；核心 8 模块组全部 ≥70%。2026-12-19 重跑后的最新合计见下。）
      2026-12-18 同时补齐 `verdict-engine` 的可选证据为空/正常、Critic 分支、抑制候选过滤、遍历/基线/差异分支结论，
      由 90.75% 提升到 **98.10%**（735 变异体：721 杀死、14 存活、0 无覆盖、0 错误），12 个存活体逐条审计为等价。
      **2026-12-19 审计推进**：`run` 新增 29 个定向用例并补 `RunJointOptions.launchBrowser` 注入后由 76.73% 提升到
      **96.96%**（593 变异体：563 杀死、12 超时、16 存活、2 无覆盖、0 错误；covered 97.29%，17m24s），16 个存活体与
      2 个无覆盖回退文案逐条审计为等价并登记豁免。
      **2026-12-19 续跑复验**：`verdict-engine` 新增“已完成游历无发现不得判未完成”断言杀死 id 660 后重跑
      1m20s：735 变异体、722 杀死、13 存活、0 无覆盖、0 错误，**98.23%**；剩余 13 个存活体全部逐条审计
      （12 条原有 + id 450 箭头函数参数括号语法等价）。
      等价豁免 **362 条**（`diff-compare` 2 条 + `verdict-engine` 13 条 + `run` 18 条 + `evaluate` 12 条 + `diff-adapter` 102 条 + `config` 85 条 + `baseline` 35 条 + `spec` 27 条 + `report` 68 条，存活 322 条 + 无覆盖 40 条，逐条登记见 `docs/mutation-survivor-audit.md`）；
      2026-12-19 `evaluate` 四批审计：新增 5 个顶层测试，重跑 6m01s：
      654 变异体、641 杀死、1 超时、11 存活、1 无覆盖、0 错误，**98.17%**（原 77.06%，杀死 +137 + 1 超时）；
      剩余 11 存活 + 1 无覆盖逐条审计为等价并登记 12 条豁免，evaluate 审计完成。
      2026-12-20 `baseline` 审计：新增 `test/baseline-audit.test.ts` 3 个顶层测试，重跑 10m26s：
      933 变异体、898 杀死、0 超时、32 存活、3 无覆盖、0 错误，**96.25%**（原 86.50%，杀死 +91）；
      剩余 32 存活 + 3 无覆盖逐条登记等价/不可达豁免 35 条，baseline 审计完成。
      2026-12-20 `spec` 审计：新增 `test/spec-audit.test.ts` 3 个顶层测试，重跑 11m33s：
      774 变异体、745 杀死、0 超时、27 存活、2 无覆盖、0 错误，**96.25%**（原 83.85%，杀死 +96）；
      26 存活 + 1 无覆盖逐条登记等价豁免 27 条；id 172 存活 / 174 无覆盖不可读文件分支未豁免。
      2026-12-20 `diff-adapter` 审计：新增 `test/diff-adapter-audit.test.ts` 9 个顶层测试（9 批：敏感键矩阵与解析边界、动态敏感键/节点上限/标头/截断、历史选择与时间戳/文件混杂、块标量/续行/引号/脱敏/预览、预览脱敏/正文/截断/LCS、历史场景结构校验、脱敏标量回退/越界路径/历史平局、U+2028 行分隔符目录名、场景证据列表逐项 `every` 校验），
      `stryker.diff-adapter.json`（`disableTypeChecks: false`、`timeoutMS: 120000`）rerun7 重跑 21m32s：
      1,906 变异体、1,756 杀死、48 超时、80 存活、22 无覆盖、0 错误，**94.65%**（原 86.67%，covered 95.75%）；
      80 存活 + 22 无覆盖逐条登记等价豁免 102 条，diff-adapter 审计完成（无未豁免存活体）。
      2026-12-21 `config` 审计：新增 `test/config-audit.test.ts` 11 批 16 个顶层测试（标量原语/平台目录键、场景与模板/适配器校验、视觉/评审/混沌/探索/因果、release 模板、loadConfig 分支、动作解析、Web/适配器配置段、安全与门禁、边界值与继承/required/载荷/路径收敛等），
      `stryker.config.json`（`disableTypeChecks: false`、`timeoutMS: 120000`）rerun10 重跑 32m28s：
      6,083 变异体、5,998 杀死、0 超时、76 存活、9 无覆盖、0 错误，**98.60%**（原 87.34%，covered 98.75%）；
      76 存活 + 9 无覆盖逐条登记等价豁免 85 条，config 审计完成（无未豁免存活体）。
      2026-12-22 `spec` 注入式补测：`test/spec-audit.test.ts` 第 4 批用 `syncBuiltinESMExports()` 让 `createReadStream` 失败但保留 `readFile` 成功，稳定覆盖 `unreadable` 分支并杀死原 id 172/174；`stryker.spec.json`（`disableTypeChecks: false`、`timeoutMS: 120000`）重跑 5m18s：774 变异体、747 杀死、0 超时、26 存活、1 无覆盖、0 错误，**96.51%**（covered 96.64%），剩余 26 存活 + 1 无覆盖与既有 27 条豁免一一对应，未豁免归零。
      2026-12-22 `report` 审计：新增 `test/report-audit.test.ts` 21 个顶层测试与输出哈希快照，`stryker.report.json` 注册后 rerun8 42m40s 达 7,037 杀死/73 存活/2 无覆盖（98.95%）；补齐最后 7 条可测边界后 rerun9 36m51s：7,112 变异体、7,044 杀死、0 超时、66 存活、2 无覆盖、0 错误，**99.04%**（原 70.61%，covered 99.07%），68 条逐条登记等价豁免，report 审计完成。
      10 模块合计 19,053 变异体、18,626 杀死、65 超时、322 存活、40 无覆盖、0 错误，**98.10%**（covered 98.31%，killing 18,691）；
      等价豁免 362 条（存活 322 + 无覆盖 40），未豁免 0；D-403 审计闭环并勾选。
- [x] **D-404 CI 增量门禁（2026-12-16 接入，2026-12-17 扩到 10 模块）**：新增 `scripts/mutation-gate.mjs`
      （`--check` / `--list` / `--all` / `--affected` / `--dry-run`）与
      `test/mutation-gate.test.ts`（4/4）。按模块源码与测试的相对 import 依赖闭包选模块，
      共享文件、依赖/构建/Stryker 配置/门禁脚本变更与空清单均回退全量（fail-closed），
      仅文档变更显式跳过。`security.yml` 新增 `mutation` job（ubuntu-latest，180 分钟）：
      PR/push 跑受影响模块，夜间/手动触发跑全量；`unit` job 先跑 `mutation:check`。
      实测：`--check` 10 个模块一致，`--all --dry-run` 列出 verdict-engine, matrices, evaluate,
      diff-compare, diff-adapter, baseline, spec, report, config, run；
      全量单测 Windows **866/866**（2026-12-21 实测）、WSL Ubuntu 历史 **823 项（820 通过、3 项平台条件跳过、0 失败）**；
      覆盖率 65.35%/79.95%/74.51%（行/分支/函数，2026-12-21 实测；173 文件，ratchet 通过）。
      真实 CI（2026-12-19 通过 GitHub API 与 job 日志回填）：schedule run `50393023139`（`bccd2de`，
      2026-12-18T21:34Z）按 `--all` 全量 10 模块 `mutation` success（51.6min）；push master run
      `50434605725`（`649cb01`，命中 `security.yml` 全局触发按全量）`mutation` success（33.5min，
      10 个模块逐个 PASS）且双平台 `unit`、`security-smoke`、5 个 `acceptance-shard`
      （8 / 16.9 / 10 / 11.8 / 7.3min）全绿，run conclusion=success；PR run `50429371242`
      （`9335773`）`mutation` success（33.3min）+ `pr-acceptance` success（7min）；PR #2 run
      `50442682693`（`5caad05`，2026-12-19T04:20Z）按受影响模块跑 `verdict-engine`（27.1s）+
      `run`（285.6s）`mutation` success（5.4min），`pr-acceptance` 20 个受影响套件
      （含 `p2c`/`p2f`/`p3a`/`desktop-notepad`/`p3m` 等）success（21.4min），双平台 `unit`
      success（随 pr-acceptance 覆盖全部新增脚本与规则）；合并后 master run `50444894163`
      （`420eed7`）conclusion=success：`mutation` 受影响 `verdict-engine` 26.0s + `run` 278.4s
      success（5.3min），5 个 `acceptance-shard`（6.5 / 15.9 / 10.4 / 11.4 / 6.7min）、双平台
      `unit`、`security-smoke` 全绿（分片 2 日志 p2c 119/119、desktop-notepad 8/8、desktop-game3d 88/88）；
      历史 4 模块 run `49795911838`（`aae3766`）双平台 `unit` 与 `mutation` success。PR/push/夜间三条路径
      均已跑通并回填，不再写“未轮询”。
- [x] **D-405 变异报告入账（2026-12-15）**：新增 `docs/mutation-report.md`，记录
      3 模块的分数、存活类型分布、复现命令与限制；当时**未登记等价变异豁免**
      （D-403 逐条审计前不豁免；后续 2026-12-19～22 已按 D-403 逐条登记 362 条，未豁免 0）。

### P5 规模与长稳（1–2 周）

- [x] **D-501 24h soak**：RSS 曲线、句柄数、临时目录增长、端口回收、子进程残留；
      完成标准：无单调增长、无泄漏、失败有明确原因。
      **2026-12-21 完成**：`workflow_dispatch` `hosted-segmented` 正式 run `50573675835`（5 段 × 330min）5 段全部 success（2026-12-20T03:05:04Z–2026-12-21T03:08:34Z；segment-1 03:05:08–08:35:51Z、segment-2 08:35:54–14:06:41Z、segment-3 14:06:43–19:37:27Z、segment-4 19:37:29–2026-12-21T01:07:56Z、segment-5 01:07:58–03:08:33Z）；下载 `soak-state-5`（artifact 17403342937）核验 `soak.json`：status=completed、verdict=pass、stopReason=duration、durationMs=86400001.769、rounds=1432（pass 1432/needsReview 0/blocked 0/errors 0/issues 0/verdictChanges 0/recoveredRuns 0/maxNonPassStreak 0），单轮耗时 avg 448.5ms/p95 544.1ms/max 1208.5ms，编排进程 RSS min 50.3/avg 59.1/p95 63.3/max 122.1MB、首末变化 -55.6MB；生命周期 per_run 每轮启动并回收 start_command，api-demo 固定端口 5204 连续 1432 轮冷启动成功、日志无 EADDRINUSE，5 个 job 末尾完成 orphan processes 清理。限制：soak.json 仅单独量化 RSS 与逐轮生命周期，句柄数/临时目录未单独采集（未伪造曲线）；runs 产物留在各 runner 未跨段归档（按设计）。本地验证：`test/soak-resume.test.ts` 3 用例、`scripts/soak-ci.mjs` 两段续跑冒烟、`acceptance-p3m` **26/26**；证据 `.tmp/soak-state-5/extracted`。
- [x] **D-502 大配置（2026-12-15 本机实测）**：`scripts/scale-bench.mjs --suite config`
      生成 1,000 场景 YAML 并走真实 `loadConfig`（解析 + zod 校验），中位 **170.1ms**、
      峰值 RSS **123.7 MiB**；产物 `.tmp/scale-bench/config-1000-summary.json`。
      阈值候选与未测边界（不启动浏览器、不执行场景）见 `docs/scale-baseline.md`。
- [x] **D-503 大产物（2026-12-15 本机实测）**：10 万条安全发现下 SARIF 中位
      **923.7ms / 88.25 MiB / 峰值 935.3 MiB**，Markdown **584.0ms / 32.92 MiB /
      447.3 MiB**，HTML **872.6ms / 56.40 MiB / 655.8 MiB**；均未 OOM。
      产物回读校验条目数与首末条发现，方法、命令与阈值候选见 `docs/scale-baseline.md`。
- [x] **D-504 并发写（2026-12-15 本机实测）**：`test/run-concurrency.test.ts`
      用 8 个并发 `runProject` 验证运行目录/交付物唯一且完整、8 个视觉缓存键无交叉污染、
      8 次趋势构建与保存后仍能看到全部运行；`scripts/check-concurrency.mjs --runs 8`
      再跑 8 个独立 CLI 进程，**8/8 退出码 0、8 个唯一目录、8 份有效结果**。
      期间修复 `ensureSafeDir` 首次创建 `.eyeguard` 时的 `EEXIST` 竞态（仍保留 lstat
      目录/符号链接校验）。端口并发归 D-302，web 基线并发批准未覆盖，见
      `docs/scale-baseline.md` §3。
- [x] **D-505 性能回归门禁（2026-12-15 本机实测）**：`src/perf/gate.ts` 实现
      「缺基线/基线非法即失败、超过基线 20% 即失败」的比较逻辑（3 个单测）；
      `scripts/perf-gate.mjs` 在独立子进程中对 `verdict`、`sarif-1k`、`markdown-1k`、
      `html-1k`、`config-100` 各采样 25 次 p95（每个样本重复多轮以压住毫秒级噪声），
      基线写入 `docs/perf-baseline.json`。实测基线 **31.21 / 113.03 / 106.62 / 101.67 /
      95.51ms**，compare 连跑 6 轮均通过（最大 1.13x），`--self-test` 确定性注入
      25% 退化被 5/5 拦截。非基线平台明确跳过，见
      `docs/scale-baseline.md` §4。
      **复现性补充（2026-12-19 盲审）**：系统 CPU 100% 负载时盲审 3 次 compare 均超限（曾 5/5、1/5 超限，
      原因为并发 Stryker/浏览器占满 4 核）；负载回落且无并发任务时复跑 **exit 0，5 项比例 1.07 / 0.97 / 0.90 / 1.07 / 1.06，最大 1.07x**
      （.tmp/perf-gate-20261219.txt）。该门禁对主机负载敏感，应在空闲/受控 runner 上执行，不把高负载失败当代码回归，也不把低负载单次通过外推到所有环境。

### P6 外部独立验证（持续）

- [ ] **D-601 新人 30 分钟复现**：2 名未看过代码的人只给 README + 仓库，
      跑通 demo 并各提 1 个问题；记录卡点。
- [x] **D-602 无上下文盲审**（2026-12-19 完成）：独立 AI 模型子会话按 `REVIEW_SPEC.md` 完成复审并写入
      `docs/review-report-2026-12-19-blind.md`（明确声明是 AI 模型、非人类外部新人/真实用户，不能替代 D-601/D-603）。
      报告独立复现：830/830 单测、`matrices` 变异 183/183、p2c 119/119、9×6 契约、D-503/D-504、10 模块变异原始 JSON 合计与文档一致；
      发现并已处理/记录的问题：soak workflow 隐藏目录上传缺陷（PR #4 修复后短时 5 段 run `50461501169` 通过）、
      README 免费视觉 5/5 与最新复跑 3/5 冲突（已改为历史+最新分列，脚本输入字段 bug 修复）、D-505 性能门禁在高负载下失败
      （空闲复跑 2026-12-19 通过，最大 1.07x）、D1/D4 文档旧数字与 D-403 `[x]` 状态不一致（已更正）。
- [ ] **D-603 真实用户在真实项目上试用**：至少 1 个非示例项目，记录误报/漏报与人工复核率。
- [x] **D-604 豁免台账（2026-12-15 审计完成）**：`docs/waivers.md` 已登记
      W-001–W-008，覆盖当前全部未勾选待办（D-005、D-302–D-306、D-401–D-405、
      D-501–D-505、D-601–D-603）；D-N1–N7 作为常驻原则单列，不设到期。
      本次新增 W-006（验收未进 CI）、W-007（规模/并发/性能未跑）、W-008（外部独立
      验证未跑），并在台账内增加「待办映射」小节，发布时必须展示。
- [x] **D-605 对外声明收敛（2026-12-15）**：README 的单测数量从 591 更新为
      **694**，全 `src` 覆盖率改为「实测 59.97% / 75.94% / 70.03%（2026-12-14，
      170 文件）＋ ratchet 下限 50.29% / 68.85% / 60.71%」，合并覆盖 43.78% 明确
      标为 2026-12-12 基线且未刷新（W-002）；同时写明「全仓总体」与「核心 8 模块」
      不是同一分母。深度评分卡 D1 与 §6.1 阈值表同步到实测值，不再把 34.29% 当作
      当前状态。`npm run claims:check` 通过，README 未新增绝对声明。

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
| 1 | P0 全部 + 全量覆盖率基线 + 分级声明 | 单测 ratchet 进 CI；合并覆盖率有三列；`adapters` 标分级 |
| 2 | D-101/102/103 重构 | 核心文件 ≤800 行；`run.ts` 可直调 |
| 3–4 | P2 的 D-201～D-207 | 合并行 ≥60%、核心 ≥85% |
| 5 | P3 的 D-301/302/303 | 3 个 stable 适配器 6 类契约用例全绿 |
| 6 | P4 的 D-401/402 + P5 的 D-501 | mutation ≥60%；24h soak 平稳 |

6 周后的合理预期：**合并行 60–65% / 核心合并 85–90% / 变异 60–70% / stable 适配器有契约测试**。
最后 1 分（D6 外部验证与 D5 长期数据）只能靠时间和真实用户，不能压缩。

---

## 6. 门禁与命令（落地口径）

### 6.1 覆盖率

```bash
# 单测 + 全 src 覆盖率 + ratchet（D-002/D-003，CI 用这条）
npm test

# 单测 + 指定验收套件 → 合并覆盖（D-004）
npm run coverage:merged                    # 默认 p0 + adapters
node scripts/coverage-merged.mjs --suites=p0,adapters,p2a

# 基线更新（人工确认后）
npm run test:update-coverage
npm run coverage:merged:update
```

阈值（ratchet，只升不降；基线取 `docs/coverage-baseline.json` 与
`docs/coverage-baseline.merged.json`）：

| 阶段 | 单测行 | 单测分支 | 合并行 | 核心 8 模块合并行 |
| --- | --- | --- | --- | --- |
| 基线（2026-12-13） | 34.29% | 60.64% | 43.78% | 记录现状 |
| 当前实测（2026-12-23） | **66.03%** | **83.35%** | **81.69%**（全部 40 个非 security 套件，2026-12-23 合并基线；分支 86.25% / 函数 89.54% / 单测函数 74.71%；单测行 66.03% / 分支 83.35%，合并基线单测列 66.04% / 83.37%） | 见 §0.1、§6.1 与 `docs/coverage-ledger.md`；173 个文件，ratchet 与合并基线刷新通过 |
| P2 完成 | ≥45% | ≥65% | ≥60% | ≥85% |
| P4 完成 | ≥55% | ≥70% | ≥70% | ≥90% |
| 满分 | ≥55% | ≥70% | ≥70% | ≥90% |

> 单测行目标低于合并行是刻意的：端到端行为由验收覆盖，单测不必重复堆同一个数字。
> 单测门禁只保证「核心逻辑有直接用例」，合并门禁保证「真实行为被执行过」。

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

```bash
npm run size:check     # CI 执行
npm run size:list      # 存量债务清单
npm run size:update    # 人工确认后重写基线（集中拆分后使用）
```

`scripts/check-file-size.mjs`：新增文件核心目录 >800 行、非核心 >1,200 行失败；
存量文件以 `docs/file-size-baseline.json` 为上限，超过即失败（只许缩不许涨）；
统计非空行。豁免需在 `docs/waivers.md` 登记。当前存量债务 12 个文件 >800 行（2026-12-19 `check-file-size.mjs`；旧台账 14 个已随拆分变化），
最大的 `src/types.ts` 2,591 行；`run.ts` 已由 D-102 拆到 723 行（`config/load.ts` 由 D-101 拆到 325 行）。

---

## 7. 风险与依赖

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| 单人维护 + 功能面过大 | 深度永远追不上广度 | 先执行第 2 节分级声明，缩分母 |
| 真引擎/硬件/WSL 环境缺失 | D3 无法满分 | 保持阻塞记录 + 签字豁免，不造假 |
| 真实模型 API Key/费用 | D3 视觉部分不可复跑 | mock 覆盖判定逻辑；真实模型只做一次性签字验收 |
| 重构引入回归 | 深度没提升反而更糟 | P1 每步先跑现有 483 单测 + 受影响验收 |
| 覆盖率数字被用于营销 | 重演「9% 样本上的 87%」 | 所有报告必须同时给「范围 + 命令 + 日期」 |

---

## 8. 台账（完成后填写）

| 任务 | 负责人 | 开始 | 完成 | 证据（命令/产物/用例） | 备注 |
| --- | --- | --- | --- | --- | --- |
| D-001 | 本机 | 2026-12-12 | 2026-12-12 | `9600c74`、`47dee79`、tag `v0.26.0` | 工作区干净 |
| D-002 | 本机 | 2026-12-12 | 2026-12-12 | `npm test` → 167 文件 / 34.29% | c8 + NODE_V8_COVERAGE |
| D-003 | 本机 | 2026-12-12 | 2026-12-12 | 基线改 99% → exit 1；恢复 → exit 0 | 0.5pp 容差 |
| D-004 | 本机 | 2026-12-12 | 2026-12-12 | `npm run coverage:merged` → 43.78%（p0+adapters） | 其余 36 套件未纳入 |
| D-005 | 本机 | 2026-12-19 | 2026-12-19 | GitHub API 写入 `master` 保护；GET 校验 required checks / strict / enforce_admins / PR 要求 | 凭据来自现有 git credential；未使用 `gh` CLI |
| D-007 | 本机 | 2026-12-12 | 2026-12-12 | `.tmp` 132.7→121.2MB；9 条命中均为假 token 夹具 | 保留验收证据 |
| D-008 | 本机 | 2026-12-12 | 2026-12-12 | `eyeguard adapters` 含成熟度；schema `/11` | stable 4 / beta 3 / experimental 2 |
| D-101 | 本机 | 2026-12-12 | 2026-12-12 | config 拆 11 文件；`npm test` 483/483；load.ts 3,646→325 行 | 单测基线 31.41%、合并 43.07% |
| D-102 | 本机 | 2026-12-12 | 2026-12-12 | run.ts 2,988→723 行，拆 8 个 pipeline 模块；`npm test` 483/483；合并 43.29% | 存量债务 15 → 14 |
| D-103 | 本机 | 2026-12-12 | 2026-12-13 | `src/deps` 契约 + 假实现；4 目录零直连 fs/child_process；`npm test` 490/490 | 单测 31.69%、合并 43.40% |
| D-104 | 本机 | 2026-12-13 | 2026-12-13 | 报告拆 10 个 partial 文件；6 份 golden 输出逐字节一致；`npm test` 492/492 | 单测 33.95%、合并 43.49%；债务 14 → 12 |
| D-105 | 本机 | 2026-12-13 | 2026-12-13 | 23 条 `SCHEMA_RULES` 逐条命中；`npm test` 497/497 | evaluate 合并 95.58%、分支 91.48% |
| D-106 | 本机 | 2026-12-13 | 2026-12-13 | `docs/adr/` 索引 + 4 页 ADR；`claims:check` 通过 | 覆盖 pipeline/deps/report/adapter |
| D-201 | 本机 | 2026-12-13 | 2026-12-13 | `test/run-project.test.ts` 35 用例；`npm test` 532/532 | run.ts 语句 98.07%、分支 82.23%；单测 42.15% |
| D-202 | 本机 | 2026-12-13 | 2026-12-13 | `test/report-escape.test.ts` 6 用例；`npm test` 538/538 | HTML/Markdown 无原始注入标签；golden 未变 |
| D-203 | 本机 | 2026-12-13 | 2026-12-13 | `test/config-load-branches.test.ts` 44 场景 + 5 用例；`npm test` 543/543 | load.ts 分支 92.66%；子模块另立 D-203b |
| D-203b | 本机 | 2026-12-14 | 2026-12-14 | 4 个测试文件共 78 用例；`npm test` 685/685 | 8 子模块分支 96.78%–100%；全量行 57.06%、分支 76.72% |
| D-204 | 本机 | 2026-12-13 | 2026-12-13 | `test/adapter-evaluate-branches.test.ts` 7 用例；`npm test` 550/550；acceptance-adapters 245/245 | evaluate.ts 行 99.60%、分支 96.89% |
| D-205 | 本机 | 2026-12-13 | 2026-12-13 | `test/diff-adapter.test.ts` 6 用例；`npm test` 556/556 | diff/adapter.ts 行 84.58%、分支 64.29% |
| D-206 | 本机 | 2026-12-13 | 2026-12-13 | `test/security-supply-chain.test.ts` 7 用例；`npm test` 563/563 | 8 生态 purl、许可证冲突、OSV 失败闭合 |
| D-207 | 本机 | 2026-12-13 | 2026-12-13 | `test/state-machines.test.ts` 8 用例；`npm test` 571/571 | baseline/spec/exceptions 状态转移；修复根节点 null 崩溃 |
| D-208 | 本机 | 2026-12-13 | 2026-12-13 | `test/verdict-engine-boundaries.test.ts` 4 用例；`npm test` 575/575 | verdict 行/分支 100%；变异门禁归 P4 |
| D-209 | 本机 | 2026-12-13 | 2026-12-13 | `test/mcp-server.test.ts` 3 用例；`npm test` 578/578 | 15 工具 + 4 类错误路径；mcp 行 53.89% |
| D-210 | 本机 | 2026-12-13 | 2026-12-13 | `test/cli.test.ts` 4 用例；`npm test` 582/582 | 29 子命令帮助/缺参/越界/退出码；cli 行 29.09% |
| D-211a | 本机 | 2026-12-13 | 2026-12-13 | `test/explore-pure.test.ts` 5 用例；`npm test` 587/587 | budget/verdict 100%；planner 模型失败与重试 |
| D-212a | 本机 | 2026-12-13 | 2026-12-13 | `test/vision-judge.test.ts` 4 用例；`npm test` 591/591 | judge 行 87.92%/分支 87.50%；冲突/all_failed |
| D-212b | 本机 | 2026-12-14 | 2026-12-14 | `test/temporal-game-integration.test.ts` 10 用例；`npm test` 601/601 | 行 52.69%、函数 64.35%；fake Page/CDP/帧源 |
| D-211b | 本机 | 2026-12-14 | 2026-12-14 | `test/explore-browser-integration.test.ts` 6 用例；`npm test` 607/607 | 行 55.17%、函数 66.94%；loop 71.40%、repro 68.88% |
| D-213 | 本机 | 2026-12-14 | 2026-12-14 | `scripts/assertion-audit.mjs` 随机 50 条校验删除；50/50 测试失败 | 存活率 0.0%（阈值 <10%）；明细 `docs/assertion-audit-2026-12-14.md` |
| D-301a | 本机 | 2026-12-14 | 2026-12-14 | `test/contract/adapter-kit.ts` + `test/adapter-contract.test.ts`；api/cli/library/perf/embedded 各 6 类契约 | `npm test` 690/690；行 58.12%、分支 76.69%；浏览器/桌面归 D-301b |
| D-301b | 本机 | 2026-12-14 | 2026-12-14 | `test/contract/browser-driver.ts` + web/game2d/game3d 各 6 类契约 | `npm test` 693/693；行 58.97%、函数 68.75%；desktop 归 D-301c |
| D-301c | 本机 | 2026-12-14 | 2026-12-14 | `test/contract/desktop-driver.ts` + `Deps.spawn` 注入 + desktop 6 类契约 | `npm test` 694/694；行 59.97%、分支 75.94%、函数 70.03%；真实 UIA 归 D-304 |
| D-307 | 本机 | 2026-12-14 | 2026-12-14 | `docs/adapter-failure-matrix.md`；9 × 6 矩阵 | 54/54 通过、0 not_applicable；真实环境/CI/设备未跑项已列原因 |
| D-502 | 本机 | 2026-12-15 | 2026-12-15 | `scripts/scale-bench.mjs --suite config --scenes 1000` | 中位 170.1ms、峰值 123.7 MiB；仅配置层 |
| D-503 | 本机 | 2026-12-15 | 2026-12-15 | `scripts/scale-bench.mjs --suite artifacts --findings 100000` | SARIF/MD/HTML 中位 923.7/584.0/872.6ms；峰值 935.3/447.3/655.8 MiB |
| D-504 | 本机 | 2026-12-15 | 2026-12-15 | `test/run-concurrency.test.ts` 3 用例；`scripts/check-concurrency.mjs --runs 8` | 单进程 8 并发 + 跨进程 8/8 退出 0、8 份有效结果；修复 `.eyeguard` EEXIST 竞态 |
| D-505 | 本机 | 2026-12-15 | 2026-12-15 | `scripts/perf-gate.mjs`（5 条核心路径 × 25 采样）；`test/perf-gate.test.ts` | 基线 31.21/113.03/106.62/101.67/95.51ms；6 轮通过（≤1.13x）；`--self-test` 5/5 拦截 |
| D-401 | 本机 | 2026-12-15 | 2026-12-15 | `stryker run stryker.conf.json`（core + tap-runner） | 变异编译后 JS；TS 7 缺 `parseConfigFileTextToJson`，TS 源级变异未启用 |
| D-402 | 本机 | 2026-12-15 | 2026-12-15 | `stryker.conf.json` / `stryker.matrices.json` / `stryker.evaluate.json` | 65.58% / 61.75% / 77.06%，3/3 ≥60%；合计 69.91% |
| D-405 | 本机 | 2026-12-15 | 2026-12-15 | `docs/mutation-report.md` | 分数、存活类型、命令、限制入账；未登记等价豁免 |
| D-604 | 本机 | 2026-12-15 | 2026-12-15 | `docs/waivers.md` W-001–W-008 + 待办映射 | 覆盖当前全部未勾选待办；新增 CI/规模/外部验证三项缺口 |
| D-605 | 本机 | 2026-12-15 | 2026-12-15 | README 单测数/覆盖率口径/D1 评分卡同步；`claims:check` | 694 测试；实测 59.97%/75.94%/70.03%；合并 43.78% 标未刷新 |
| D-107 | 本机 | 2026-12-12 | 2026-12-12 | 810 行核心新文件 → exit 1；存量 +1 行 → exit 1 | 存量债务 14 个 >800 行 |
| D-303/501 补强 | 本机 | 2026-12-19 | 2026-12-21 | `test/library-mtime.test.ts`（1）、`test/soak-resume.test.ts`（3）、`scripts/soak-ci.mjs`、`.github/workflows/soak.yml`、`acceptance-p3m` 26/26、桌面记事本 8/8、p2c 119/119；24h run `50462185427` 前 3 段 success/第 4 段 artifact 下载失败；workflow 改为单文件 tar.gz 仅传 `.eyeguard/soak`；短时 run `50572864217` 5 段全 success；正式 24h run `50573675835` 5 段全 success（2026-12-20T03:05:04Z–2026-12-21T03:08:34Z），`soak-state-5` 核验 soak.json status=completed/rounds=1432/durationMs=86400001.769/errors=0/RSS avg59.1 max122.1 growth-55.6MB | 24h soak 完成；D-501/W-004 已勾选；句柄/临时目录未单独量化已登记限制 |
| W-002 合并全量 | 本机 | 2026-12-19 | 2026-12-19 | `node scripts/coverage-merged.mjs --suites=<全部40个非security套件> --update` 全部通过；c8 报告 OOM 后以 `--reuse` + 10GB heap 生成并恢复 suites 元数据 | 合并 81.62% / 84.37% / 89.54%（40 套件、173 文件）；单测 65.29% / 79.38% / 74.51%（2026-12-19 时点；2026-12-20 65.31%/79.63%/74.51% 850 单测；2026-12-21 config 审计后 65.35%/79.95%/74.51%，866 单测）；W-002 完成 |
| D-404 CI 回填 | 本机 | 2026-12-19 | 2026-12-19 | GitHub API + job 日志核对 run `50393023139` / `50434605725` / `50429371242` | 10 模块 schedule 51.6min、master push 33.5min、PR 33.3min + pr-acceptance 7min 全 success；5 分片 + 双 unit + security-smoke 全绿 |
| W-005 审计续推 | 本机 | 2026-12-19 | 2026-12-22 | verdict-engine 重跑 98.23%；evaluate 四批 5 测试重跑 6m01s 98.17%；baseline 3 测试重跑 10m26s 86.50→96.25（898 杀死/32 存活/3 无覆盖）；spec 注入式补测重跑 5m18s 96.25→96.51（747 杀死/26 存活/1 无覆盖，原 172/174 已杀死）；diff-adapter 9 测试 rerun7 重跑 21m32s 86.67→94.65（1,906/1,756 杀死/48 超时/80 存活/22 无覆盖）；config 11 批 16 测试 rerun10 重跑 32m28s 87.34→98.60（5,998 杀死/0 超时/76 存活/9 无覆盖）；report 21 测试 rerun8 42m40s 达 98.95 后补测最后 7 条可测边界，rerun9 36m51s 70.61→99.04（7,044 杀死/0 超时/66 存活/2 无覆盖） | verdict-engine 13、evaluate 12、baseline 35、spec 27、diff-adapter 102、config 85、report 68 豁免，合计 362 条（存活 322 + 无覆盖 40），未豁免 0；全局 19,053 / 98.10%（covered 98.31%）；D-403 审计闭环；单测 889/889，覆盖率 66.03%/83.35%/74.71%；合并基线 2026-12-23 刷新为 81.69%/86.25%/89.54% |
| PR #2 CI 验证 | GitHub | 2026-12-19 | 2026-12-19 | run `50442682693`（`5caad05`，PR #2，合并 `420eed7`）：双平台 unit、mutation（verdict-engine+run 5.4min）、pr-acceptance 20 套件 21.4min 全 success | 新增 p2c 超时、p2f/p3a/adapters、desktop-notepad、p3m 与 830 单测在真实 Windows CI 通过 |
| master 全量 CI 回填 | GitHub | 2026-12-19 | 2026-12-19 | run `50444894163`（`420eed7`）：双平台 unit、security-smoke、mutation 5.3min、5 个分片 6.5/15.9/10.4/11.4/6.7min 全 success | 分片 2 日志 p2c 119/119、desktop-notepad 8/8、desktop-game3d 88/88 |
| D-602 独立盲审 | AI 子会话 | 2026-12-19 | 2026-12-19 | `docs/review-report-2026-12-19-blind.md`；830/830、matrices 183/183、p2c 119/119、D-503/504、10 模块变异原始 JSON 独立复核 | 非人类；不替代 D-601/D-603；F-01 已由 PR #4 修复短跑验证，F-02/F-03/F-04 已补说明/更正 |
| soak workflow 修复验证 | GitHub | 2026-12-19 | 2026-12-21 | run `50459778374` 暴露隐藏目录上传失败；PR #4 合并 `6159ab4`；run `50461501169` 5 段短时全 success；24h run `50462185427` 前 3 段 success，第 4 段 `Download soak state 3` 对 16,713 文件 artifact 重试 5 次失败；PR #12 合并 `85816d6` 改为单文件 tar.gz 仅传 `.eyeguard/soak`，短时 run `50572864217` 5 段全 success；正式 24h run `50573675835` 5 段全 success（artifact `soak-state-5`：status=completed、1432 轮全 pass、0 错误、durationMs 86400001.769、RSS 稳定） | 短时与跨段状态传输可用；24h 完成，D-501/W-004 已勾选；句柄/临时目录未单独量化已登记 |
| … |  |  |  |  |  |

> 完成定义（DoD）：任务勾选前必须同时具备 ① 复现命令 ② 真实输出 ③ 产物路径
> ④ 受影响套件回归结果；缺一项视为未完成。
