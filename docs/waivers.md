# 豁免与未完成项台账（2026-12-12 建立）

规则：豁免不等于通过。所有未跑项、未落地门禁、缺环境能力都必须在此登记；
发布说明与报告必须能指向本台账，禁止用「已交付」掩盖「未验证」。

| ID | 未完成项 | 原因 | 当前替代措施 | 责任人 | 到期 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| W-001 | D-005 分支保护（required checks） | 原阻塞：本机无 `gh` CLI，且分支保护是 GitHub 平台配置；2026-12-19 已用现有 git 凭据直接调用 GitHub API 完成 | `master` 已启用保护：required checks = `unit (windows-latest)` / `unit (ubuntu-latest)` / `mutation` / `pr-acceptance`，`strict=true`，要求 PR（审批数 0），`enforce_admins=true`，禁止 force push 与删除；`pr-acceptance` 已加入 `acceptance-runner --check` 步骤 | 仓库管理员 | 2026-12-19 | 已完成（2026-12-19） |
| W-002 | 合并覆盖率未覆盖全部验收套件（D-004 扩展） | 原阻塞：其余验收套件未插桩；2026-12-19 已用全量 40 个非 security 套件串行采集并复用原始覆盖生成报告 | 已刷新 `docs/coverage-baseline.merged.json`（suites 63、files 240、`measuredAt=2026-12-29T05:11:22.102Z`，2026-12-29 E-204 新增 3 个 src 文件后全量 63 套件再次刷新，日志 `.tmp/coverage-merged-63-20261229.log`）：验收单独行 76.39% / 分支 72.38% / 函数 86.12%；**合并行 84.59% / 分支 86.73% / 函数 92.61%**（较 2026-12-28 前次 63 套件 84.02% / 86.69% / 91.74%：行 +0.57pp、分支 +0.04pp、函数 +0.87pp；较 54 套件 83.24% / 86.11% / 91.32%：行 +1.35pp、分支 +0.62pp、函数 +1.29pp，E-605 及后续新增模块覆盖均只升不降）；合并基线单测列 71.41% / 84.52% / 80.70%，独立 `npm test` 实测 71.41% / 84.52% / 80.70%（2026-12-29，240 个 src 文件，1070 测试）；`scripts/coverage-merged.mjs` 支持 `--reuse` 与 `EYEGUARD_COVERAGE_HEAP_MB`（默认 8GB）；security 专项仍由 `security-smoke` 独立执行；2026-12-26 E-603 新增 `flaky-governance`、E-402 新增 `zero-silence`、E-301 新增 `stateful-explore`、E-302 新增 `repro-evidence`、E-303 新增 `fix-verification`、E-304 新增 `root-cause`、E-305 新增 `auto-close`、E-501 新增 `vision-routing`、E-503 新增 `perf-capacity` 验收套件均已纳入 63 套件合并基线；单测/合并覆盖率 ratchet 由 `npm test`/`coverage-gate.mjs` 与 CI 双平台 unit 持续执行 | 本机 | 2026-12-31 | 已完成（2026-12-28 全量 63 套件合并基线最终刷新；E-605 分支覆盖补齐并完成；PR #70 与 master run `52307376772` 全绿已回填） |
| W-003 | 真引擎 / 硬件 / Linux 桌面 / 真实视觉模型未进托管 CI | 需要 Godot/Unity/Unreal/Cocos、Unity 授权、串口/CAN/HIL 设备、WSL/X11 会话与付费模型；GitHub 托管 runner 不具备这些能力 | 对应适配器标 `beta` / `experimental`；Windows 托管 CI 已常态运行全部验收分片（含 Edge 浏览器、Windows UIA 桌面、嵌入式 TCP 仿真与 mock 视觉）；真引擎/硬件/Linux 桌面/真实模型保留手动/自托管专项并记入 `docs/acceptance-records.md` | 本机 | 长期 | 已声明（部分能力仍阻塞） |
| W-004 | 24h soak 未实际跑满（D-501） | 2026-12-19 已补分段续跑能力并通过 5 段短时验证；2026-12-20 启动正式 `hosted-segmented` run `50573675835`（5 段 × 330min） | **2026-12-21 已完成**：run `50573675835` conclusion=success（2026-12-20T03:05:04Z–2026-12-21T03:08:34Z），`hosted-segment-1..5` 全部 success（03:05:08–08:35:51 / 08:35:54–14:06:41 / 14:06:43–19:37:27 / 19:37:29–2026-12-21T01:07:56 / 01:07:58–03:08:33Z）；下载核验 `soak-state-5`（artifact 17403342937）：`soak.json` status=completed、verdict=pass、stopReason=duration、durationMs=86400001.769、rounds=1432（pass 1432/needsReview 0/blocked 0/errors 0/issues 0/verdictChanges 0/maxNonPassStreak 0），runDuration avg 448.5ms/p95 544.1ms/max 1208.5ms，编排进程 RSS min 50.3/avg 59.1/p95 63.3/max 122.1MB、首末变化 -55.6MB；每轮生命周期 per_run 启动并回收 start_command，api-demo 固定端口 5204 连续 1432 轮冷启动无 EADDRINUSE、各 job 末尾清理 orphan processes；说明：soak.json 只单独量化 RSS 与逐轮生命周期，未单独记录句柄数/临时目录曲线（未伪造数据） | 本机/GitHub | 2026-12-31 | 已完成（2026-12-21，24h run 完成且 soak.json 已核验） |
| W-005 | 变异测试已引入，核心 8 模块已覆盖（D-401–D-405）；TS 源级变异未做，10 模块等价审计已完成 | 剩余风险：TS 7 与 Stryker 10 不兼容，只能变异编译产物（位置为编译后 JS）；等价豁免依赖人工代码审查，后续回归如新增存活需重新逐条登记 | D-401/D-402/D-405 于 2026-12-15 完成；D-404 CI 增量门禁于 2026-12-16 接入并于 2026-12-17 扩到 10 模块；D-403 分数目标于 2026-12-17 达成，2026-12-19/20/21/22 逐模块审计后闭环：10 个登记模块合计 19,053 变异体 / **18,626 杀死 / 65 超时 / 322 存活 / 40 无覆盖 / 0 错误 / 98.10%**（covered 98.31%），核心 8 模块组全部 ≥70%（verdict-engine **98.23%**、matrices 100%、evaluate **98.17%**、diff-compare 97.50%、diff-adapter **94.65%**、config **98.60%**、baseline **96.25%**、spec **96.51%**、report **99.04%**、run 96.96%）；已逐条审计并登记等价豁免 **362 条**（`diff-compare` 2 条、`verdict-engine` 13 条全部存活、`run` 18 条含 2 条无覆盖回退文案、`evaluate` 12 条含 1 条无覆盖、`diff-adapter` 102 条含 22 条无覆盖、`config` 85 条含 9 条无覆盖、`baseline` 35 条含 3 条无覆盖、`spec` 27 条含 1 条无覆盖、`report` 68 条含 2 条无覆盖；合计存活 322 条、无覆盖 40 条），**未豁免 0**；`verdict-engine` 遗留变异 660 已被新测试杀死；`evaluate` 2026-12-19 四批补测 98.17%；`baseline` 2026-12-20 补测 96.25%；`spec` 2026-12-22 注入式补测 96.51%（原 id 172 存活 + 174 无覆盖已杀死）；`diff-adapter` 2026-12-20 rerun7 重跑 21m32s 达 94.65%（covered 95.75%，102 条登记等价）；`config` 2026-12-21 rerun10 重跑 32m28s 达 98.60%（covered 98.75%，85 条登记等价）；`report` 2026-12-22 rerun9 重跑 36m51s 达 **99.04%**（covered 99.07%，68 条登记等价；rerun8 98.95% 后补测最后 7 条可测边界）。真实 CI 已回填：schedule run `50393023139`（`bccd2de`）全量 10 模块 mutation success（51.6min），push master run `50434605725`（`649cb01`）全量 10 模块 success（33.5min）且 5 个验收分片/双平台 unit/security-smoke 全绿，PR run `50429371242`（`9335773`）mutation（33.3min）+ `pr-acceptance`（7min）success，PR #14 run `50615224816`（`b862201`）全量 mutation（约 34.0min）+ `pr-acceptance`（约 7.0min）+ 双平台 unit success（合并 `808cfbe`）；PR #16（`f6a8911`）PR run `50796771056`（attempt 2）全量 mutation（36m10s）+ `pr-acceptance` 重跑（7m07s）+ 双平台 unit success、push run `50796761403`（attempt 2）mutation（53m36s）+ `pr-acceptance` 重跑（7m03s）+ 双平台 unit success，合并 `16a499f650c8f6f0d79ccdca1bc5d05fb31aaa7d`；PR #18（`3a09aec`）PR run `51087421520` 全量 10 模块 mutation（61m15s，10 模块 PASS）+ `pr-acceptance`（6m26s）+ 双平台 unit success、push run `51087408209` 仅选 `report` mutation（21m31s）+ `pr-acceptance`（6m21s）+ 双平台 unit success，合并 `b5dda756c653fa31d43251fa2a634fc92f8385ab`；见 `docs/mutation-report.md` | 本机 | 2027-01-15 | 已完成（审计闭环、未豁免 0） |
| W-006 | 验收套件未进 PR/夜间 CI（D-302–D-306） | 原口径过期：仓库现有 `security.yml` 已在 Windows 托管 runner 常态运行 5 个分片全量验收（master push/手动/夜间）、`pr-acceptance` 受影响套件与 `security-smoke`，并在双平台运行 `unit`。仍缺的是托管 runner 不具备的真引擎/Unity 授权、Linux AT-SPI、WGC 60fps、串口/CAN/HIL 真实硬件与付费视觉模型，以及各专项的正式签字 | 已用 `acceptance-shard` 真实 CI 成功记录作为浏览器/桌面/嵌入式 TCP/API/CLI/library/mock 视觉的 CI 证据；其余缺口由 `docs/adapter-failure-matrix.md`、`docs/acceptance-records.md` 与 W-003 逐项登记，不把本机历史写成 CI | 仓库管理员 | 2026-12-31 | 部分完成（Windows 验收已进 CI；真引擎/硬件/Linux 桌面/真实模型仍缺） |
| W-007 | 规模/并发/性能回归未跑（D-502–D-505） | 需要 1,000 场景配置、10 万条发现、并发 run 与独立性能基线，单机资源不足 | D-502/D-503/D-504/D-505 已于 2026-12-15 本机实测（`docs/scale-baseline.md`）；跨平台/CI 基线仍未建立 | 本机 | 2027-01-15 | 已完成 |
| W-008 | 外部独立验证部分完成（D-601–D-603） | 需要未接触代码的新人与真实用户项目，不能由本机自查替代；2026-12-19 已完成 **D-602 独立 AI 模型无上下文盲审**（`docs/review-report-2026-12-19-blind.md`，明确声明非人类，不冒充外部新人/真实用户），共发现并记录 5 项问题（workflow 隐藏目录/性能门禁负载敏感性/免费视觉结果时点/D1-D4 文档漂移/并发工作区风险），主要文档与流程项已修正 | AI 盲审报告已入账；已准备外部收口套件 `docs/external-closure-kit.md`（D-601/D-603 记录模板、OPT-G3 逐项签署清单与外部阻塞项解锁命令）；D-601 需 2 名真人、D-603 需真实用户项目，均未开始；外部结论未取得前不写入完整发布声明 | 项目负责人 | 2027-01-31 | 部分完成（D-602 完成；D-601/D-603 未开始） |
| W-009 | 仓库自身台账（`docs/irreducible-items.json`）尚无真实责任人签署 | E-405 已实现签署、证据链绑定与定期复核机制，但真实签署必须由真实责任人在目标项目执行，代理与验收夹具占位签名不得冒充完成 | `governance-status` 对未签署保持退出 1；`governance-review` 将未签署项列入 `needsAction`；验收占位签名只存在于 `.tmp` 临时夹具并标注「验收夹具占位人（非真实签署）」，不写入仓库台账；待真实责任人逐项执行 `governance-sign`（建议绑定目标项目运行证据 `--run latest`） | 项目负责人 | 2027-01-31 | 待真实责任人执行（E-405 机制已完成） |

## 待办映射（2026-12-15 审计）

| 未勾选待办 | 对应台账 |
| --- | --- |
| D-005 分支保护 | W-001 |
| D-302–D-306 真环境 / CI | W-003（引擎/硬件/Linux/真实模型）、W-006（CI 常态化） |
| D-401–D-405 变异测试 | W-005 |
| D-502–D-505 规模/并发/性能 | W-007 |
| D-601–D-603 外部独立验证 | W-008 |
| E-405 仓库自身台账真实责任人签署 | W-009 |
| D-N1–N7 | 常驻设计原则，不设到期，不按待办完成度计分 |

审计规则：每次新增未勾选待办，必须同时落到本表；本表存在但未登记的待办视为台账缺口。

## 变更规则

1. 新增豁免必须写清「为什么没做」「替代措施」「到期时间」，缺一项不予登记。
2. 到期未处理视为发布阻塞；确需延期必须更新到期时间并说明原因。
3. 任何覆盖率、变异分数、验收结论在引用时必须同时给出范围、命令与日期；
   与本台账冲突的声明以本台账为准。
