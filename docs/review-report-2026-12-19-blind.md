# EyeGuard 独立盲审报告（2026-12-19）

## 0. 审查身份、边界与快照

**身份声明：本报告由 AI 模型独立子会话撰写，是「无上下文的 AI 模型盲审者」，不是人类外部新人、不是真实用户、不是项目开发者或维护者，也没有参与本项目实现。** 本报告只依据仓库文件、`REVIEW_SPEC.md`、`README.md`、`docs/depth-backlog.md`、本机只读/测试命令和公开 GitHub API 结果得出结论；未沿用维护者结论作为事实，未编造运行结果。它不能替代 `D-601`（真人 30 分钟复现）和 `D-603`（真实用户真实项目试用）。

- 审查日期：2026-12-19（Asia/Shanghai）。
- 审查开始时快照：`master` @ `7625711`（工作区干净；本地 `origin/master` 跟踪引用仍为 `420eed7`，实际远端 `master` 经 GitHub API 查询为 `2bc0d30`，即 PR #3 的合并提交）。
- **审查期间工作区被其他会话并发更新**：观察到分支从 `master` 短暂切换到 `fix/soak-workflow-hidden-artifact`（`920fede`），PR #4 随后在远端合并为 `6159ab4`，本地 `master` 前进到 `5c0cdd1`，随后又切换到 `fix/free-vision-provider-input` 且 `scripts/acceptance-free-vision-real.mjs` 有未提交修改。这些变更**均不是本盲审者所做**；本报告除本文件外未写入/修改任何仓库文件，也未提交、推送或触发 workflow。报告中对基线问题的判断以 `7625711`/`2bc0d30` 为准，并对审查期间已出现的修复单独注明。
- 限制：本报告是聚焦 D1–D5 数字与声明的发布前独立复审，不是对全仓每个导出函数做逐行形式化证明，也不把「没看到问题」表述为「没有问题」。

---

## 1. 实际执行命令与结果摘要

以下命令均在仓库根目录、Windows 10 x64（Intel Core i3-9100 @ 3.60GHz，4 逻辑核，16GB 内存，`.tools/node` Node `v24.22.3`）上执行。测试/基准产生的文件仅位于已被 `.gitignore` 忽略的 `.tmp/`、`dist/` 或工具临时目录；报告写入时其他会话的未提交修改不计入本次审查结果。

| 命令 | 实际输出摘要 | 结论 |
| --- | --- | --- |
| `git status --porcelain=v1; git log --oneline -8; git ls-remote origin refs/heads/master` | 开始 `HEAD=7625711`，`master...origin/master [ahead 2]`；远端 `master=2bc0d30`；审查期间远端前进到 `6159ab4`，本地出现 `5c0cdd1` 及另一分支未提交脚本修改 | 记录快照漂移；非本审查者改动 |
| `$env:PATH="$PWD\.tools\node;$env:PATH"; npm test` | `[coverage-gate] 全 src 口径：行 65.27% / 分支 79.35% / 函数 74.51%`；文件 173 个（基线 170 个）；`覆盖率 ratchet 通过` | 单测门禁通过；与文档声称的 `65.29% / 79.38% / 74.51%` 有 0.02/0.03pp 偏差 |
| `node --test --test-reporter=spec ".tmp/test-build/test/*.test.js"` | `tests 830`, `pass 830`, `fail 0`, `cancelled 0`, `skipped 0`, `duration_ms 49898.6548` | 830/830 通过；耗时约 49.9s，非文档旧写的约 20s |
| `node --test --test-reporter=spec ".tmp/test-build/test/adapter-contract.test.js"` | `tests 9`, `pass 9`, `fail 0` | 9 个适配器顶层契约测试通过；TAP 仅列 9 个 `test()`，每个内部由 `runAdapterContract` 串行执行 6 类模式（9×6=54 个契约模式） |
| `node scripts/mutation-gate.mjs --check` | `配置校验通过：10 个模块，源码/测试/Stryker 配置一致`，exit 0 | 10 个变异模块注册表一致 |
| 独立重算 `.tmp/mutation/*.json`（10 个 JSON，逐 mutant 计数） | 合计 `19053` 变异体：杀死 `15443`、超时 `62`、存活 `2290`、无覆盖 `1258`、错误 `0`；total `81.38%`、covered `87.13%` | 与 `docs/mutation-report.md` 合计逐项一致 |
| 对比 Stryker JSON 内嵌 `source` 与当前编译产物（CRLF 归一后） | 10 个 JSON、所有登记文件 `real content mismatches after CRLF normalization: 0` | 原始变异结果对应的编译源代码与当前测试构建一致 |
| `node node_modules/@stryker-mutator/core/bin/stryker.js run stryker.matrices.json --reporters clear-text` | `All files 100.00%`，`183 killed`、`0 timeout`、`0 survived`、`0 no cov`、`0 errors`，耗时 `4m48s` | 独立复跑 `matrices` 模块，100% 可复现 |
| `node scripts/check-file-size.mjs` | 扫描 173 个 `src` 文件；存量债务 12 个 >800 行；门禁通过，exit 0 | 通过（注意文档写 14 个 >800 行旧值，见 F-04） |
| `node scripts/acceptance-runner.mjs --check` | `5 个分片覆盖 40 个套件（security 由 security-smoke 执行）`，exit 0 | 通过；40 个非 security 套件口径一致 |
| `node scripts/check-claims.mjs` | `PASS ... 10 个检测器, 8 条禁用绝对声明`，`声明校验通过`，exit 0 | 通过 |
| 读取/聚合 `docs/coverage-baseline.merged.json` 与 `.tmp/cov-report-merged/coverage-summary.json` | `measuredAt=2026-12-19T04:13:48.264Z`；合并 `173` 文件 `68.51 / 81.74 / 78.03`；核心 8 模块聚合 `39` 文件 `98.04 / 92.92 / 99.48` | 合并基线 JSON 与已有合并报告内部一致；本次未重新跑 9 套件合并采集 |
| `node scripts/acceptance-p2c.mjs` | 末尾 `验收结果：119/119 通过` | 独立复跑 mock 视觉/Critic 套件通过（本地浏览器与 mock 服务） |
| `node scripts/scale-bench.mjs --suite config --scenes 1000 --repeat 3 --out .tmp/blind-review-scale --json ...` | 与并发检查并行时中位 `551.8ms`；单独重跑中位 `302.9ms`（min 255.3 / max 445.4），峰值 RSS `121.7 MiB` | 内存接近文档（123.7 MiB），耗时明显高于文档 170.1ms；观察时系统 CPU 负载 100% |
| `node scripts/scale-bench.mjs --suite artifacts --findings 100000 --repeat 3 --out .tmp/blind-review-scale --json ...` | SARIF `920.9ms / 934.0MiB / 92,539,784B`；Markdown `630.1ms / 447.7MiB / 34,522,033B`；HTML `985.3ms / 655.5MiB / 59,137,149B` | 产物字节数与文档完全一致、RSS 基本一致、耗时同量级（文档 923.7/584.0/872.6ms） |
| `node scripts/check-concurrency.mjs --runs 8` | `exitCodes [0,0,0,0,0,0,0,0]`, `runDirs 8`, `uniqueRunDirs 8`, `validResults 8`, `elapsedMs 3962` | 8 并发跨进程通过 |
| `node scripts/perf-gate.mjs --self-test` | 5/5 项确定性 25% 退化被拦截，exit 0 | 门禁比较逻辑自检通过 |
| `node scripts/perf-gate.mjs`（3 次） | 并行干扰那轮 3 项超限；单独第 1 轮 5/5 超限（verdict 1.22x、sarif 1.50x、markdown 1.28x、html 1.20x、config 2.00x）；单独第 2 轮 html 1.59x 超限；均 exit 1 | **未复现文档“连续 6 轮通过、最大 1.13x”**；观察时系统 CPU 负载 100%，见 F-02 |
| 解析 `.tmp/*real-acceptance*/verification.json` | Godot `6/6, 60/60`；Cocos `3/3, 58/58`；Unity `8/8, 99/99, passed`；Unreal `1/2, 12/12, blocked_missing_official_engine`；hardware `1/4, 3 blocked, blocked_missing_real_hardware`；free-vision latest `2/5 passed, 8/9 assertions, 3 failed` | 引擎/硬件证据与文档一致；免费视觉最新证据与 README 表格不一致，见 F-03 |
| GitHub API 查询 runs `50393023139 / 50434605725 / 50429371242 / 50442682693 / 50444894163 / 49795911838` | 6 个 run 均 `conclusion=success`；job 名称、结论和由时间戳算出的耗时与文档大致相符（如 50393023139 mutation 51.55min；50434605725 mutation 33.5min；50429371242 mutation 33.27min + pr-acceptance 7.03min；50442682693 mutation 5.45min + pr-acceptance 21.4min；50444894163 mutation 5.3min + 5 分片 6.5/15.9/10.4/11.4/6.7min） | CI run/job 结论独立确认；job 日志接口返回 403，未能独立读取日志内 PASS 明细 |
| GitHub API 查询 PR #4 / runs `50459778374`, `50461501169`, `50462185427` | `50459778374`（`2bc0d30`）`hosted-segment-1` 的 `Upload soak state 1` step failure；PR #4 合并于 `6159ab4`；`50461501169`（`6159ab4`）5 个 hosted-segment job 与上传/下载 step 全 success；`50462185427` 观察时 `in_progress` | 证实基线 soak workflow 有真实缺陷；修复后的短时 5 段接力通过；24h 长跑结果尚不可得 |
| GitHub API `/branches/master/protection` | 401（未认证）；job logs `/actions/jobs/{id}/logs` 返回 403 | 分支保护配置与 job 日志正文列为本轮无法独立验证项 |
| `node dist/cli/index.js --version` / `--help` / `adapters` | 版本 `0.26.0`；CLI 命令面完整；`adapters` 输出 nine adapters，含 stable/beta/experimental 成熟度 | 入口基本可用，支持阶段 0 功能域枚举 |

---

## 2. REVIEW_SPEC 阶段 0–8 结论

### 阶段 0：建立功能宇宙（域级枚举，聚焦 D1–D5）

本仓库不存在传统服务器路由、数据库迁移或多租户角色认证；核心是本地 CLI/MCP 驱动的验收门禁。根据 `package.json`、`src/`、`README.md` 和 CLI `--help` 枚举的功能域如下（未声称逐导出符号穷举）：

| ID | 功能域/入口 | 主要输入维度 | 副作用/后置条件 | 主要失败模式 | 相关文件/行号 |
| --- | --- | --- | --- | --- | --- |
| FU-01 | CLI 命令面（29 个子命令 + help） | 项目名、`--config`、run/scene/limit/path 等参数、stdin/MCP 请求 | 写运行目录/报告/基线/审批/趋势/签署记录；设置退出码 0/1/2 | 缺参、路径越界、项目不匹配、配置错误、异常退出 | `src/cli/index.ts`；README §2 L900-928 |
| FU-02 | 配置加载与校验（11 个 config 模块） | YAML 缺省/非法/冲突、release/standard profile、适配器类型、URL/路径/上下界 | 合并默认值、生成配置快照；拒绝不合法配置 | 缺失依赖、非法组合、URL/主机限制、未知键 | `src/config/*`；depth L171-183；README L934+ |
| FU-03 | 三态判定/门禁/覆盖率/风险预算 | 检查结果、unknown、视觉冲突、成本/风险上限、覆盖项 | 生成 pass/needs_review/blocked 与原因；不静默放行 | 规则误聚合、必需项缺失、预算超限、基线缺失 | `src/verdict/engine.ts`、`src/coverage/*`、`src/perf/gate.ts` |
| FU-04 | Web 适配器与浏览器生命周期 | URL、动作序列、回退/超时/截图、视口、基线、浏览器通道 | 截图/差异、控制台/网络证据、基线候选、资源释放 | 启动失败、超时、浏览器关闭、像素差异、基线未批准 | `src/adapters/web*`、`src/pipeline/run-scene.ts` |
| FU-05 | API/CLI/Library 适配器 | 请求/命令/测试命令、环境变量、超时、文件变更、JSON 报告 | 请求/exec/库运行证据、自动协议检查、文件变更断言 | 连接失败、非 0 退出、非法 JSON、旧报告、超时 | `src/adapters/{api,cli,library}.ts`、`test/adapter-contract.test.ts` |
| FU-06 | Desktop UI Automation / Linux AT-SPI | 窗口标题/进程/控件名、重试/超时、键盘/点击/填写、日志 | 窗口截图、控件树、尝试诊断、桌面探索/录屏 | 窗口晚出现、控件超时、助手超时、无 UIA、非 Windows/Linux 限制 | `src/adapters/desktop.ts`、`desktop-*-script.ts`、README L324-403 |
| FU-07 | 游戏 2D/3D / 引擎探针桥 / VLM 游历 | 探针表达式/端点、网格/导航图、脚本路径、模型目标、桥标记 | 探针快照、游历证据、节点覆盖率、模型决策成本 | 探针缺失/契约不匹配、卡住/出界/穿墙/坠落、模型无效目标 | `src/game/*`、`src/probe/*`、`bridges/*`、`test/temporal-game-integration.test.ts` |
| FU-08 | 性能压测与基线治理 | HTTP/WS/MQTT/gRPC、并发/时长/隔离/容差/基线批准 | p50/p95/p99、错误率、基线文件与审批日志 | 超时、错误率、非隔离降级、基线缺失/回退/环境不一致 | `src/adapters/perf.ts`、`src/baseline/perf.ts`、README L455-547 |
| FU-09 | 嵌入式仿真/串口桥/HIL | TCP 帧、外部桥进程、日志、掉电/固件夹具 | 帧证据、RTT/抖动、HIL 操作与可靠度 | 连接失败、帧超时、非法 JSON、夹具不可达、log 模式降级 | `src/adapters/embedded.ts`、`examples/embedded-demo` |
| FU-10 | 自主探索/混沌/Critic/录屏/时序/重放/剧本断言 | 模型配置、预算、状态图、设计规则、录屏/帧采样/时间线/种子 | 探索/混沌证据、Bug 单、Critic JSON、视频/时序产物 | 模型超时/非法 JSON、预算耗尽、采样不足 unknown、规则层异常 | `src/explore/*`、`src/critic/*`、`src/temporal/*`、`src/record/*` |
| FU-11 | 安全审查与供应链 | 扫描器配置/镜像/OSV/SBOM/许可证/规则、动态目标授权 | SARIF/JSON/SBOM、发现、失败闭合、容器/仓库扫描 | 扫描器缺失/失败、部分发现、网络失败、越权目标、密钥脱敏 | `src/security/*`、`test/security-*.test.ts`、`.tmp` 安全证据 |
| FU-12 | 基线/规格审批/例外/治理/共识/联合场景 | HMAC 密钥、section 哈希、审批人/过期/匹配、共识组、joint 通道 | 批准/归档、审批日志、spec/exceptions/consensus/joint JSON、三态影响 | 篡改/过期/签名无效/根节点畸形、基线变化、通道失败、脱敏 | `src/baseline/*`、`src/spec/*`、`src/review-exceptions/*`、`src/consensus/*`、`src/joint/*` |
| FU-13 | 历史/Bug/趋势/复核/triage/因果/策略/差异/监控/形式化 | run 历史、triage 处置、证据包、策略档案、监控目标、TLA 配置 | 历史索引、trend/causal/strategy/diff/monitor/formal 产物 | 损坏历史、证据缺失、路径越界、模型错误、TLC 超时/工具链缺失 | `src/history/*`、`src/trend/*`、`src/causal/*`、`src/strategy/*`、`src/monitor/*`、`src/formal/*` |
| FU-14 | 报告与 MCP 出口 | result/既有 schema、HTML/MD/SARIF/SBOM、MCP 15 工具 | 报告文件、MCP JSON-RPC 返回、摘要 | XSS/注入、超长文本、旧 schema 缺字段、工具参数错误、并发队列 | `src/report/*`、`src/mcp/server.ts`、README L560-579、L1327+ |
| FU-15 | 构建/CI/发布门禁/长稳 | `npm test`、mutation gate、acceptance shards、soak workflow、perf gate、scope aliases | GitHub Actions 结果、基线/ratchet、workflow artifact、性能门禁 | 覆盖率回退、变异超时/存活、CI 权限/artifact 隐藏目录、性能噪声、24h 未跑 | `scripts/{coverage-gate,coverage-merged,mutation-gate,perf-gate,scale-bench,check-concurrency,soak-ci}.mjs`、`.github/workflows/{security,soak}.yml` |

### 阶段 1：定义组合维度

| 维度组 | 已识别取值（含高风险） | 高风险标记与证据/缺口 |
| --- | --- | --- |
| 输入 | 空/零/负、边界、超长、Unicode、畸形 JSON、路径穿越、注入文本、超大报告 | 高：配置/报告/差异/安全均需边界；`test/report-escape.test.ts`、`test/config-*`、`test/diff-adapter-*` 已存在；本轮未逐一重放所有输入 |
| 状态 | 未初始化、正常、边界、异常、恢复、重复提交、撤销、回滚 | 高：基线/规格/例外/soak/适配器状态机；`test/state-machines.test.ts`、`test/soak-resume.test.ts`、`test/adapter-contract.test.ts` |
| 角色/权限 | 本地操作者、审批人、治理签署人、CI runner、沙箱/容器内进程、MCP 调用方 | 高：无多租户 RBAC；重点为审批 HMAC、路径边界、生产压测授权、容器只读；`src/baseline/*`、`src/spec/*`、`src/review-exceptions/*`、`src/security/sandbox.ts` |
| 配置 | 缺失/错误/默认/环境差异、release vs standard、能力开关、模型/成本配置 | 高：release 强制项、unknown fail-closed、未计价调用、禁用扫描器显式 skipped；`src/config/security.ts`、`src/config/vision.ts` |
| 时序/并发 | 顺序、重复、并发、竞态、超时、重试、幂等、取消释放 | 高：8 并发运行、同缓存键、workflow artifact 隐藏目录、适配器取消释放；本轮复跑 8 并发、契约、p2c，soak 真实 workflow 发现缺陷 |
| 依赖故障 | 正常、超时、报错、畸形返回、部分失败、不可达 | 高：9 适配器六类契约、mock 视觉 4 类、扫描器失败闭合、HIL 夹具；`test/adapter-contract.test.ts`、`scripts/acceptance-p2c.mjs`、`docs/adapter-failure-matrix.md` |
| 数据量 | 空/1/边界/批量/1,000 场景/100,000 发现/8 并发 | 高：本轮复跑 D-502/D-503/D-504；D-505 性能门禁不稳定；24h 未跑 |
| 环境 | Windows/Linux/macOS、headless、WSL、CI runner、浏览器/引擎/真实模型/硬件 API Key | 高：Windows 本机与托管 CI 证据较全；Linux AT-SPI、WGC 60fps、真引擎、真实硬件、真实付费模型受环境阻塞；免费视觉最新证据失败 |

### 阶段 2：组合覆盖策略

- **小空间全组合**：`test/combination.test.ts` 声称 58 行覆盖 434 个合法两两元组、94 行覆盖 477 个高风险三元组；`scripts/acceptance-runner.mjs --check` 通过；本轮 `npm test` 830/830 通过，未重新生成矩阵台账。
- **全维度两两/高风险三三**：主要登记在 `docs/coverage-ledger.md`；本轮核对了 README L562 与台账存在性，未发现无证据的“全覆盖”措辞，但未独立重新计算全部元组。
- **状态机全转移**：`test/state-machines.test.ts`、`test/soak-resume.test.ts` 与 `test/verdict-engine-*.test.ts` 纳入 830 个通过测试；本轮没有逐状态手工重放。
- **权限矩阵**：见阶段 8 权限表；本轮通过配置/审批/安全/容器相关测试与文档审阅，未做完整的角色×资源×操作逐格人工验证。
- **外部依赖故障注入**：9 个适配器 × 6 类契约测试通过（顶层 9 tests，`runAdapterContract` 循环 6 模式），`acceptance-p2c` 119/119 独立通过。
- **核心旅程/长稳**：`acceptance-p2c` 独立通过；`check-concurrency` 8/8 独立通过；D-501 24h 未执行，D-505 本轮未通过。
- **未覆盖原因**：真正引擎/硬件/真实模型缺少环境或授权；全量合并覆盖率（9 套件）和全 10 模块变异全量重跑耗时较长，本轮仅做既有证据复核 + 单模块 `matrices` 重跑。

### 阶段 3：组合测试代码与执行

本轮未新增/修改永久测试代码（用户限制仅写报告），执行了现有测试与专项脚本：
- `npm test`：830/830 通过，全 `src` 单测覆盖率 65.27% / 79.35% / 74.51%，ratchet 通过。
- 契约测试：9/9 顶层适配器契约通过，覆盖正常/超时/畸形/部分失败/取消释放/重试幂等；`adapter-contract.test.ts` 的 9 个测试内部通过 `CONTRACT_MODES` 各执行 6 类，共 54 个契约模式结果。
- `acceptance-p2c.mjs`：119/119 通过，覆盖 mock 视觉成功/超时/非法 JSON/冲突等；`perf-gate --self-test` 5/5 通过；`mutation-gate --check`、`check-file-size`、`acceptance-runner --check`、`check-claims` 通过；`check-concurrency --runs 8` 通过；`matrices` 变异独立重跑 183/183 killed（100%）。

### 阶段 4：逐功能深审 + 组合审查

- 通过项：核心三态/契约/覆盖率 ratchet/变异数据一致性/1000 场景内存/10 万发现产物规模/8 并发/合并覆盖率 JSON 与核心 8 模块聚合（98.04/92.92/99.48）在本轮检查中未发现新的确定功能缺陷。
- 发现的确定/疑似问题见第 4 节：soak hosted-segmented artifact 上传隐藏目录缺陷（已在审查期间由其他会话通过 PR #4 修复并短跑验证）；D-505 性能门禁无法在本次环境复现通过；README 免费视觉 5/5 与最新证据 2/5 冲突；多处文档数字/状态不一致。
- 未把“已有通过测试”扩大为“该功能所有组合无缺陷”。

### 阶段 5：红队与反例

主动检查了以下「单功能正常、组合后出错」反例：
1. **soak 分段 × GitHub artifact 隐藏目录**：`.eyeguard` 以点开头；`actions/upload-artifact@v4` 默认排除隐藏文件。基线 `7625711` 的 `.github/workflows/soak.yml` 6 处上传均无 `include-hidden-files: true`（L71-78、L105-112、L139-146、L173-180、L207-214、L237-244）。GitHub run `50459778374` 的 `hosted-segment-1` step 7 `Upload soak state 1` 实测 failure，后续 segment 被跳过；PR #4 的短时 5 段 run `50461501169` 修复后全部 success。
2. **性能门禁 × 主机负载/时序噪声**：`perf-gate` 在基线同 CPU 上 3 次运行均未全通过；即便 `--self-test` 5/5，真实对比存在负载敏感性（F-02）。
3. **真实模型 API Key/配额 × README 结果表**：最新 `.tmp/free-vision-real-acceptance-OSvmCM/verification.json` 2/5、3 failed，而 README 仍写 5/5；模拟出“历史成功掩盖当前失败”（F-03）。
4. **报告/文档数字 × 刷新后的基线**：D1 的 65.29/79.38 与合并基线 JSON/本次 `npm test` 的 65.27/79.35 不一致；D-403 `[x]` 与“不宣称完成”并存（F-04）。
5. **取消/资源释放 × 适配器**：9 适配器契约测试通过，未发现新的取消泄漏；但桌面超时/真实环境仍归外部部分验证。

### 阶段 6：修复与回归

- 本盲审按限制**没有修改源码、测试或配置，没有提交/推送/触发 workflow**；因此本报告不对产品代码做修复。
- 审查期间其他会话已合并 PR #4（远端 `6159ab4`，本地 `920fede` 等）：在 `.github/workflows/soak.yml` 的 6 个上传步骤加入 `include-hidden-files: true`；截至观察，短时 5 段 workflow run `50461501169` 全部 job/step success，run `50462185427` 仍 `in_progress`。该修复**不是本盲审者所做**，且 24h 长稳结果仍需回归。
- 当前另一分支 `fix/free-vision-provider-input` 对 `scripts/acceptance-free-vision-real.mjs` 有未提交修改；本报告未将其计入已验证结果。

### 阶段 7：新审查者独立复审

本报告即新审查者独立复审：从代码入口、文档、原始产物和公开 GitHub API 重新取证，而不是沿用上一轮结论。对比发现的漏项/偏差：
- 上一轮文档将“D-505 已完成”“soak 已接入 workflow”作为已完成/可用描述，但未覆盖 *artifact 默认排除隐藏目录* 这一组合；本轮通过 GitHub run 实测发现。
- 上一轮未明确说明最新免费视觉实测失败与 README 5/5 的时点差异；本轮核对 `.tmp` verification.json 发现不一致。
- 上一轮刷新了合并覆盖率但保留了旧的单测/合并数字段落与“约 20s”“14 个 >800”等旧描述，本轮逐项对照发现漂移。
- D-403 复选框 `[x]` 与正文“D-403 不宣称完成”、W-005 “部分完成”互相矛盾；本轮在 D4 核验表和 F-04 中标注。

### 阶段 8：最终报告与发布判定

- **发布阻断项（按证据视图）**：
  1. D-501 24h soak 仍未实际完成；且基线 master 上 hosted-segmented workflow 实际失败（虽随后由 PR #4 修复并短跑验证，24h 长跑仍需执行/确认）。
  2. D-505 性能回归门禁在本次同平台机器上未能复现通过，不能把“已强制通过”作为当前发布证据。
  3. D3 免费视觉当前证据失败（2/5），README 仍展示 5/5；D-302/D-304/D-305 及正式签字仍未完成。
  4. D-601/D-603 仍需真人与真实项目验证；AI 盲审不能替代 D-603；W-008 只能按“已获得一次 AI 盲审”调整，不能冒充完整外部独立验证。
- **非阻断但需更正的发布说明**：单测覆盖率精确数字、D-403 状态、`核心 8 模块` 与“核心 28 模块”的笔误、旧耗时/旧债务数量、workflow 注释。
- **停止条件核对**：`REVIEW_SPEC.md` 的“P0/P1 全有回归测试、核心功能单值全覆盖、两两/三三组合、状态/权限/故障注入、测试全绿、未覆盖项签字”在本轮独立证据下**未全部满足**（尤其 24h 长稳、真实环境专门项、部分等价存活审计和性能门禁复现性）。因此本报告不建议声称“发布前穷尽审查已完成”。

---

## 3. D1–D5 独立核验表

| 维度 | 文档关键声明与位置 | 本轮独立证据 | 结论 |
| --- | --- | --- | --- |
| **D1 核心单测/覆盖率** | depth L41/L98/L670、README L560/L2631：单测 `65.29%/79.38%/74.51%`，173 文件；合并 9 套件 `68.51%/81.74%/78.03%`，173 文件；核心 8 模块目标行≥90/分支≥80；830 tests；约 20s；`run.ts` 100%、`cli` 47.76%、`mcp` 55.42% 等 | `npm test` 实测 `65.27%/79.35%/74.51%`，173 文件，ratchet 通过；`node --test` 830/830，约 49.9s；合并基线 JSON 与 `.tmp/cov-report-merged` 合并 `68.51/81.74/78.03`，核心 8 聚合并算 `98.04/92.92/99.48`；`run.ts` 100%、`verdict/engine.ts` 100%、`evaluate 99.59%`、`config/load 98.57%`、`cli 47.76%`、`mcp 55.42%` 与基线 JSON 一致；但 depth L42-44 仍写旧值 `run 56.04/38.78/39.74` 等；README L560 “核心 28 模块”与 L106-107 的 8 模块定义冲突；本次未重新执行 9 套件合并采集 | **部分通过/数字有偏差**：主体口径与合并/核心目标可核对，单测精确数字 0.02/0.03pp 不符且文档内部有陈旧段落；需要刷新文档/基线记录 |
| **D2 组合与故障注入** | depth L99：9/9 适配器六类契约完成并随双平台 unit CI 运行（54/54）；p2c 成功/超时/非法 JSON/冲突齐全 | `test/adapter-contract.test.ts` 9/9 顶层通过，每个内部循环 6 个 `CONTRACT_MODES` = 54 个契约模式；`scripts/acceptance-p2c.mjs` 独立复跑 119/119；CI 双平台 `unit` 在已查询 runs 中均为 success；`adapter-failure-matrix.md` 登记 9×6；注意 54/54 是契约模式口径，not 54 个 node:test 用例 | **通过（契约口径）**；真实环境部分归 D3，不能把 fake 驱动通过当成真机通过 |
| **D3 适配器真环境/CI 回填** | depth L100/L303-L306/L478-L482/L540-L554/L775-L776、README L568-579/L2633：Windows 5 分片 CI 全绿；无上下文/真实环境缺项（引擎/硬件/Linux/真实付费模型）；Godot/Cocos/Unity 复跑；free vision 5/5 19/19；PR #2/master 全量 CI 回填 | GitHub API 核对 6 个历史 run 均 success，job 名称/结论/时间匹配；`.tmp` verification.json 核对 Godot 6/6 60/60、Cocos 3/3 58/58、Unity 8/8 99/99、Unreal 1/2 blocked、hardware 1/4 blocked；最新 free-vision verification.json 为 2/5、8/9 断言、3 failed（含 `Cannot read properties of undefined (reading 'map')`、`vision.providers must be数组`）；未独立重跑真实引擎/硬件/WSL，job logs 403 无法核对日志内 PASS 行；branch protection API 401 无法验证 | **部分通过**：CI/引擎/硬件证据基本可确认，但 README 免费视觉 5/5 与最新证据冲突；D-302/D-304/D-305 及正式签字仍缺；真实模型当前不可复现 |
| **D4 变异测试** | depth L101/L505-L529、docs/mutation-report.md L69-81/L168-175：10 模块 19,053 变异体、81.38%、0 错误；核心 8 模块均≥70%；33 条等价豁免；D-404 schedule/push/PR 三路径 CI 回填 | 独立重算 10 个 `.tmp/mutation/*.json`：`19053/15443/62/2290/1258/0`，total `81.38%`、covered `87.13%`，逐模块与文档一致；Stryker 内嵌源码与当前编译产物 CRLF 归一后 0 差异；`mutation-gate --check` 10 模块通过；独立重跑 `matrices` 183/183 killed 100%（4m48s）；GitHub API 确认 schedule/push/PR runs 的 mutation job 均 success，耗时匹配；未全量重跑 10 模块（约 101 分钟）；D-403 复选框 `[x]` 但正文 L529 明确“不宣称完成”，W-005 为部分完成，仍有 2,259 存活 + 1,256 无覆盖未审计 | **数据一致性通过，状态声明不通过（部分完成）**：合计数字与已跑模块可复算；D-403 不应以 `[x]` 表示完成，且 33/3548 豁免外仍有大量未审计存活/无覆盖 |
| **D5 规模/性能/长稳** | depth L102/L563-L595、docs/scale-baseline.md：D-502 1,000 场景 170.1ms/123.7MiB；D-503 10 万发现 SARIF/MD/HTML 923.7/584.0/872.6ms；D-504 8 并发 8/8；D-505 5 路径 p95 门禁连续 6 轮通过、max 1.13x；soak `--resume/--segment` 接入 `.github/workflows/soak.yml`；24h 未执行 | D-502 本轮单独复跑 config 中位 302.9ms（系统 100% CPU 负载下）vs 文档 170.1ms，RSS 121.7 vs 123.7MiB；D-503 独立复跑 920.9/630.1/985.3ms，大小字节精确一致、峰值 RSS 934.0/447.7/655.5MiB 基本一致；D-504 `--runs 8` 8/8 exit 0/8 目录/8 有效结果（3962ms）；D-505 `--self-test` 5/5，但普通 compare 3 次均失败（隔离 2 次仍失败：5/5 与 1/5 超限）；基线 master run `50459778374` 的 soak workflow 在 `Upload soak state 1` 失败；审查期间 PR #4 修复后 `50461501169` 短时 5 段全 success，`50462185427` 观察时 in_progress；24h 实际曲线仍无结果 | **部分通过/不通过**：D-503/D-504 可复现；D-502 耗时未复现（环境负载需说明）；D-505 门禁当前不通过；D-501 24h 未执行且基线 workflow 曾真实失败（修复后短跑通过，长跑待证） |

### 核心 8 模块聚合口径（独立计算）

从 `.tmp/cov-report-merged/coverage-summary.json` 按 `src/run.ts`、`src/verdict/engine.ts`、`src/adapters/evaluate.ts`、`src/config/*`、`src/report/*`、`src/baseline/*`、`src/spec/*`、`src/diff/*` 汇总（39 个文件）：行 **98.04%**、分支 **92.92%**、函数 **99.48%**、语句 **98.04%**，满足文档满分目标（行≥90、分支≥80）；这是从既有合并报告独立重算，不是本轮重新采集 9 套件。

---

## 4. 发现的问题

### F-01（高 / P1）soak hosted-segmented workflow 首段上传隐藏目录失败，导致分段接力中断

- **位置/证据**：审查基线提交 `7625711` 的 `.github/workflows/soak.yml` 6 个 `actions/upload-artifact@v4` 步骤（L71-78、L105-112、L139-146、L173-180、L207-214、L237-244）均上传 `path: examples/api-demo/.eyeguard`，未设置 `include-hidden-files: true`。GitHub Actions run **50459778374**（`workflow_dispatch`，`hosted-segmented`，sha `2bc0d30`）的 `hosted-segment-1` job 中 `Upload soak state 1` step 结论为 **failure**，`hosted-segment-2..5` 全部被跳过，整个 run `conclusion=failure`。这与 `docs/depth-backlog.md` L563-572 的“已接入可选 GitHub workflow”“D-501 可以放在 GitHub 上运行”以及 README L734-738 的描述不符。
- **影响**：在托管 runner 上无法把 `.eyeguard` 状态传递给下一段，`hosted-segmented` 24h 方案实际不可用；D-501 的 CI 路径不能工作。
- **修复/现状**：PR #4 在 6 个上传步骤加入 `include-hidden-files: true`（本地 `920fede`，远端合并提交 `6159ab4`）。审查期间 GitHub run **50461501169**（`6159ab4`）显示 5 个 hosted-segment job、下载/上传 step 均 success；run `50462185427` 观察时 `in_progress`。**该修复由其他会话完成，本盲审未修改或触发 workflow。**
- **建议**：保留全部 6 个上传步骤的 `include-hidden-files: true`；将短时 hosted-segmented 作为 workflow 改动的小型冒烟验证（人工/计划任务触发，不在盲审中触发）；在受控环境实际完成 24h 或至少完整执行 hosted-segmented 并保留 RSS/句柄/端口曲线后再勾选 D-501。

### F-02（中 / P2）D-505 性能回归门禁在当前同平台主机上不能复现“通过”

- **位置/证据**：`docs/scale-baseline.md` L111-146、`docs/depth-backlog.md` L588-595 声称 5 条路径 p95 门禁“连续 6 轮 compare 均通过（最大比例 1.13x）”；`docs/perf-baseline.json` 记录 `win32-x64`、i3-9100 基线（verdict 31.21ms、sarif-1k 113.03ms、markdown-1k 106.62ms、html-1k 101.67ms、config-100 95.51ms）。
- **独立复现**：本机同 CPU/OS 下 `node scripts/perf-gate.mjs --self-test` 5/5 拦截通过；但普通 `node scripts/perf-gate.mjs` 三次运行全部 exit 1：
  - 与并发测试并行时：markdown 1.27x、html 1.24x、config 1.98x 超限；
  - 单独第 1 次：verdict 1.22x、sarif 1.50x、markdown 1.28x、html 1.20x、config 2.00x（5/5）；
  - 单独第 2 次：html 1.59x（1/5）。
  观察期间 `Win32_Processor.LoadPercentage=100`，存在其他 opencode/浏览器进程占用 CPU；因此不能仅据此断言代码性能退化，但证明该门禁在当前非空闲环境下不可稳定复现，且文档未记录负载/quota 条件。
- **建议**：在空闲受控 runner 上复跑并记录 CPU 负载；若用于发布门禁，应记录负载阈值或采用更稳健的统计（更多样本/多轮重试/负载门控），或把 D-505 从“当前已通过”改为“本机历史基线，需空闲主机复核”。不要把本次失败直接归因于代码回归，也不要继续声称当前环境已通过。

### F-03（中 / P2）README 的免费视觉 5/5 结果与最新本地证据矛盾

- **位置/证据**：`README.md` L570 表格“免费视觉模型 | `npm run acceptance:free-vision-real` | 5/5 用例、19/19 断言通过；GLM-4.6V 仍 429，改用 …”作为当前本机结果；`docs/depth-backlog.md` L478 则说明该 5/5 是 **2026-11-28** 历史记录且正式人工签字仍缺。最新本地证据 `.tmp/free-vision-real-acceptance-OSvmCM/verification.json`（`finished_at=2026-12-19T07:24:22.460Z`）显示：`unique_cases=5, passed_cases=2, failed_cases=3, assertions=9, passed_assertions=8, failed_assertions=1`；失败项包括 `GLM-4.6V 429 真实复测`、`免费视觉模型逐项实测并选出两路` 的 `Cannot read properties of undefined (reading 'map')`，以及完整门禁的 `vision.providers 必须是数组`。
- **影响**：外部读者会把历史 5/5 当作当前可复现结果；在无 API Key/额度/环境异常时验收脚本自身也有未处理异常，导致结果不可复现。
- **建议**：README 表格明确标注日期与“历史记录、最新 2026-12-19 复跑失败/环境受限”；保持 D-302 未勾选；修复 `acceptance-free-vision-real.mjs` 在模型清单/凭据缺失时的显式失败文案与结构校验（当前分支已有未提交修改，需审查并回归）；不要将 mock 视觉与真实模型结果混算。

### F-04（低 / P3）D1/D4 文档数字与状态多处不一致，可能误导发布说明

- **证据集合**：
  1. `docs/depth-backlog.md` L41、L98、L670 和 `README.md` L560、L2631 写单测 `65.29% / 79.38% / 74.51%`；本轮 `npm test` 与 `docs/coverage-baseline.merged.json` 的 unit 字段均为 `65.27% / 79.35% / 74.51%`。差 0.02pp/0.03pp 虽小，但属精确数字不一致。
  2. `docs/depth-backlog.md` L42-44 仍写旧合并值：`run.ts 56.04%`、`cli 38.78%`、`mcp 39.74%`、配置模块 `61.57%`；同页 L41 和合并基线显示 `run.ts 100%`、`cli 47.76%`、`mcp 55.42%`，配置模块按 11 个文件聚合并算约 `99.61%`（`.tmp/cov-report-merged`）。这是旧 2 套件口径残留。
  3. `README.md` L560 写“核心 **28** 模块”，而 `docs/depth-backlog.md` L106-107 明确定义“核心 **8** 模块”，本轮核验也是 8 组/39 文件。
  4. `docs/depth-backlog.md` L101 与 L505 将 `D-403` 标为 `[x]`，但 L529 明确“其余 2,259 存活 + 1,256 无覆盖仍未审计……D-403 不宣称完成”，`docs/waivers.md` W-005 为“部分完成”；状态标记互相矛盾。
  5. `docs/depth-backlog.md` L83 写 `npm test` 约 20s；本轮实测 49.9s（受环境负载影响但明显非 20s）。`docs/depth-backlog.md` L707 写“当前存量债务 14 个文件 >800 行”，本轮 `check-file-size.mjs` 输出 12 个 >800 行；`.github/workflows/security.yml` 注释 L50 还写“当前 10 模块注册表的 CI 实测尚未回填”，与 L168-175 的已回填说明不一致。
- **建议**：以 `docs/coverage-baseline*.json` 和脚本输出为单一事实源重新生成 L41-44/§0.3/§6 的刷新数字；把 8 模块术语统一；D-403 改为未勾选或拆分为“分数目标达成/审计完成”两个状态，避免用 `[x]` 掩盖未审计存活体；更新耗时/债务/CI 注释或明确标注历史版本。

### F-05（流程风险 / 非产品缺陷）盲审期间工作区被并发改动，影响证据可复现性

- **证据**：审查开始 `HEAD=7625711`（master），审查中工作区先后变为 `fix/soak-workflow-hidden-artifact@920fede`、本地 `master@5c0cdd1`、`fix/free-vision-provider-input@5c0cdd1` 且有未提交 `scripts/acceptance-free-vision-real.mjs` 修改；PR #4 在远端由其他会话合并为 `6159ab4`。
- **影响**：若不固定 worktree/commit 做盲审，不同时间点的证据会混用；本报告已按命令执行时的快照标注，但建议未来盲审在独立 clone/worktree + 固定 SHA 进行，并由不参与实现的会话执行。

---

## 5. 状态转移、权限与故障注入覆盖摘要（阶段 8 要求）

### 5.1 状态转移覆盖表

| 状态机/对象 | 本轮核对到的转移证据 | 独立执行/结论 |
| --- | --- | --- |
| 基线批准/归档/篡改 | `test/state-machines.test.ts`、`test/baseline-*.test.ts`（830 测试内通过） | 测试随 `npm test` 全绿；未手工逐转移重放 |
| 规格审批与基线绑定 | `test/spec-engine.test.ts`、`test/spec-approval-null.test.ts`、`test/spec-targeted.test.ts` | 同上，通过 |
| 复核例外签发/生效/过期/撤销 | `test/state-machines.test.ts`、`test/review-exceptions-concurrency.test.ts` | 同上，通过 |
| 适配器六类生命周期（正常/超时/畸形/部分失败/取消释放/重试幂等） | `test/adapter-contract.test.ts` 9 适配器 × 6 模式 | 独立执行 9/9 顶层通过（54 契约模式） |
| soak 分段续跑 `paused/segment -> running/interrupted/paused -> completed/stopped/failed` | `test/soak-resume.test.ts`（3 用例）+ `scripts/soak-ci.mjs` | 单元测试随 830 通过；真实 workflow 基线缺陷见 F-01，修复后短跑 5 段通过、24h 未验证 |
| 三态聚合 / 共识 / 例外门禁 | `test/verdict-engine*.test.ts`、`test/combination.test.ts`、`test/state-machines.test.ts` | 随 `npm test` 通过；未独立重算全部组合元组 |

### 5.2 权限矩阵覆盖摘要

| 角色/主体 | 资源/操作 | 预期边界/证据 | 本轮结论 |
| --- | --- | --- | --- |
| 本地操作者 / MCP 调用方 | 运行、查看报告/历史/趋势、批准基线/性能、triage、治理签署 | CLI 参数校验、路径越界拒绝、MCP 参数错误测试（`test/cli.test.ts`、`test/mcp-server.test.ts` 在 830 内）；MCP 15 工具 | 通过现有单测；未做逐命令权限人工渗透 |
| 审批人/规格签署 | 基线批准（`--force` 例外）、spec-approve、例外 add/revoke | HMAC-SHA256、过期/篡改/根节点畸形处理、阻断场景默认拒绝（state/spec/exceptions tests） | 测试通过；密钥来源/真实责任人属于流程问题，不冒充已签 |
| 安全扫描/沙箱进程 | 扫描目标、容器只读、输出目录 | `src/security/sandbox.ts`、`acceptance:security`/容器与 git 历史扫描记录；W-003 记录真实容器证据 | 代码/历史证据存在；本轮未重跑 Docker/WSL 容器 |
| 性能压测发起者 | 非本机/生产目标 | `perf.allow_on_production` 前置拒绝；未隔离降级需复核（README L1044-1052、L511） | 相关配置/验收逻辑在测试中；本轮未向生产地址发流量 |
| CI runner | push/PR/schedule、artifact、分支保护 | `.github/workflows/security.yml`、`soak.yml`；GitHub API 验证多个 run/job success | CI run 结论通过；分支保护/日志正文因 401/403 未独立验证 |
| 多租户/网络服务角色 | 无服务器端 RBAC/租户隔离 | 仓库是本地 CLI/MCP 工具，不存在传统登录/租户模型 | 不适用，但不得将本地工具误述为具备服务端权限体系 |

### 5.3 配置与故障注入覆盖摘要

| 依赖/故障类 | 已有证据 | 本轮独立结果/缺口 |
| --- | --- | --- |
| API/CLI/Library/Perf/Embedded 六类故障 | 9 适配器契约测试（`test/adapter-contract.test.ts`） | 9/9 顶层通过；超时 15s 桌面契约等实际耗时包含在内 |
| 浏览器/游戏 fake-context 故障 | `test/adapter-contract.test.ts` web/game2d/game3d、`test/temporal-game-integration.test.ts` | 随 830 通过；真实浏览器仅验 `acceptance-p2c` 119/119 及其他历史 CI 证据 |
| Visual/Critic 成功/超时/非法 JSON/冲突 | `scripts/acceptance-p2c.mjs` | 独立复跑 119/119；真实免费模型最新失败见 F-03 |
| 安全扫描器失败/部分失败/禁用 | `test/security-*.test.ts`、`acceptance:security`、安全容器历史记录 | 单测通过；容器/扫描器真实环境本轮未重跑 |
| 配置缺失/错误/越界/release 强制项 | `test/config-*.test.ts`、`test/config-load*.test.ts` | 随 830 通过；未逐非法配置重放 |
| 规模/并发/性能 | `scale-bench`、`check-concurrency`、`perf-gate` | D-503/D-504 本轮复跑通过；D-502 耗时受负载影响；D-505 本轮未通过；24h soak 未完成 |
| CI artifact 隐藏目录/分段续跑 | PR #4、runs `50459778374`/`50461501169`/`50462185427` | 基线缺陷已复现；修复后短跑通过；24h 待实际运行 |

---

## 6. 无法验证项（明确未运行及原因）

1. **D-501 24h soak**：未实际运行满 24h，也没有 RSS/句柄/端口/子进程曲线；受审查时间、单机独占需求和禁止触发 workflow 限制。观察时 run `50462185427` 仍 `in_progress`，不能当作完成。
2. **全 9 套件合并覆盖率重新采集**：约 17 分钟且涉及浏览器/桌面环境；本轮仅对既有 `docs/coverage-baseline.merged.json` 与 `.tmp/cov-report-merged/coverage-summary.json` 做独立重算和对齐核验。
3. **全 10 模块变异全量重跑**：本机串行约 101 分钟；本轮重算 10 个原始 JSON、核对内嵌源码一致，并独立重跑 `matrices`（183/183，100%），其余 9 个模块未重新执行 Stryker。
4. **Godot/Cocos/Unity/Unreal/真实硬件/WSL AT-SPI 重新执行**：依赖真实引擎安装/许可证/设备/WSL 会话；本轮只核对 `.tmp/*real-acceptance*/verification.json` 的结果与结构。
5. **真实免费/付费视觉模型**：最新本地验证为 2/5、3 failed（见 F-03）；无稳定 API Key/配额，不能复现 README 的 5/5。
6. **CI job 日志正文与分支保护配置**：GitHub 未认证 API 对 job logs 返回 403、对 branch protection 返回 401；仅能验证 public API 可见的 run/job 元数据、结论、时间、PR/commit 状态，不能独立核对日志中的每个 PASS 计数或 required checks 平台配置。
7. **全量验收（40 个非 security 套件 + security）**：本轮未执行 `npm run acceptance`（历史记录约 30+ 分钟、含桌面/外部环境）；只独立复跑 p2c 与若干定向检查，其余依赖历史日志/文档记录。
8. **安全容器/Docker/WSL/Git 全历史扫描**：本轮未运行，无法独立确认 README L578-579 的外部容器与仓库历史扫描数字。

---

## 7. 结论

- 在本次独立可复现范围内，**核心单测 830/830、单测 ratchet、契约 9×6、p2c 119/119、D-503 10 万发现规模产物、D-504 8 并发、变异原始数据 10 模块合计 `19,053 / 81.38% / 0 错误`、`matrices` 独立 100% 重跑、多个 GitHub CI run conclusion=success** 均有真实命令/API 证据支持。
- 但 README/深度台账存在**必须更正的宣称偏差**：soak hosted-segmented 基线 workflow 曾因隐藏目录上传失败（PR #4 已修复并短跑通过，24h 未完成）；D-505 性能门禁在本机未能复现通过；免费视觉最新证据 2/5 与 README 5/5 冲突；D1 单测数字/旧段落/8 vs 28 模块/D-403 `[x]` 状态不一致。
- 建议：在修复/刷新上述文档与证据、取得 D-302/D-304/D-305 所需正式签字并完成 D-501 长稳之前，不将本仓库描述为“全部深度目标已完成”或“外部独立验证已完成”。本 AI 盲审报告仅可作为 D-602 的一次无上下文模型盲审证据，不能替代真人与真实用户验证。
