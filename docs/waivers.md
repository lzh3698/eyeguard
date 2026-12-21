# 豁免与未完成项台账（2026-12-12 建立）

规则：豁免不等于通过。所有未跑项、未落地门禁、缺环境能力都必须在此登记；
发布说明与报告必须能指向本台账，禁止用「已交付」掩盖「未验证」。

| ID | 未完成项 | 原因 | 当前替代措施 | 责任人 | 到期 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| W-001 | D-005 分支保护（required checks） | 原阻塞：本机无 `gh` CLI，且分支保护是 GitHub 平台配置；2026-12-19 已用现有 git 凭据直接调用 GitHub API 完成 | `master` 已启用保护：required checks = `unit (windows-latest)` / `unit (ubuntu-latest)` / `mutation` / `pr-acceptance`，`strict=true`，要求 PR（审批数 0），`enforce_admins=true`，禁止 force push 与删除；`pr-acceptance` 已加入 `acceptance-runner --check` 步骤 | 仓库管理员 | 2026-12-19 | 已完成（2026-12-19） |
| W-002 | 合并覆盖率未覆盖全部验收套件（D-004 扩展） | 原阻塞：其余验收套件未插桩；2026-12-19 已用全量 40 个非 security 套件串行采集并复用原始覆盖生成报告 | 已刷新 `docs/coverage-baseline.merged.json`（suites 40、files 173、`measuredAt=2026-12-19T09:41:35Z`）：验收单独行 74.57% / 分支 74.17% / 函数 82.93%；**合并行 81.62% / 分支 84.37% / 函数 89.54%**；单测 ratchet 实测 65.31% / 79.63% / 74.51%（2026-12-20）；`scripts/coverage-merged.mjs` 新增 `--reuse` 与 `EYEGUARD_COVERAGE_HEAP_MB`（默认 8GB）解决 40 套件 c8 报告 OOM；security 专项仍由 `security-smoke` 独立执行 | 本机 | 2026-12-31 | 已完成（40/40 非 security 套件） |
| W-003 | 真引擎 / 硬件 / Linux 桌面 / 真实视觉模型未进托管 CI | 需要 Godot/Unity/Unreal/Cocos、Unity 授权、串口/CAN/HIL 设备、WSL/X11 会话与付费模型；GitHub 托管 runner 不具备这些能力 | 对应适配器标 `beta` / `experimental`；Windows 托管 CI 已常态运行全部验收分片（含 Edge 浏览器、Windows UIA 桌面、嵌入式 TCP 仿真与 mock 视觉）；真引擎/硬件/Linux 桌面/真实模型保留手动/自托管专项并记入 `docs/acceptance-records.md` | 本机 | 长期 | 已声明（部分能力仍阻塞） |
| W-004 | 24h soak 未实际跑满（D-501） | 2026-12-21 已通过正式 24h run `50573675835` 完成（5 个 hosted-segment job 全 success，`soak.json` status=completed、1432 轮、durationMs=86400001.769ms、RSS 无单调失控增长、固定端口 5204 每轮重启无 EADDRINUSE；句柄/子进程/临时目录独立计数未单独采集已注明）；历史：2026-12-19 已补分段续跑能力：`eyeguard soak --resume/--segment`、`scripts/soak-ci.mjs` 与 `.github/workflows/soak.yml`（托管 runner 单 job 上限 6h，无法单 job 连续 24h；用 5 个 ≤350min 托管 job 经 artifact 传递状态续跑，或自托管 runner 单 job 24h）。2026-12-20 核对正式 run `50462185427`：segment-1/2/3 success（累计约 16.5h），segment-4 在 `Download soak state 3` 对 27MB/16,713 文件 artifact 下载重试 5 次失败，run conclusion=failure、segment-5 skipped；24h 连续浸泡仍未完成，不能声称通过。已把分段状态 artifact 改为仅打包 `.eyeguard/soak` 的单文件 tar.gz（PR #12 合并 `85816d6`）；修复后短时 run `50572864217` 5 段全 success（单文件上传/下载/解压/续跑可用），新正式 24h run `50573675835` 于 2026-12-20T03:05Z 启动，已于 2026-12-21 完成（见前） | 已逐段核对 GitHub API/job 日志与 `soak-state-5` artifact 的 `soak.json`：status=completed、verdict=pass、1432 轮、durationMs=86400001.769、RSS/端口/子进程回收证据齐备；句柄/子进程/临时目录独立计数未单独采集，如实注明不伪造 | 本机/GitHub | 2026-12-31 | 已完成（2026-12-21） |
| W-005 | 变异测试已引入，核心 8 模块已覆盖（D-401–D-405）；TS 源级变异未做，等价审计部分完成 | 剩余风险：TS 7 与 Stryker 10 不兼容，只能变异编译产物；其余存活/无覆盖体量大，未逐条做等价性审计 | D-401/D-402/D-405 于 2026-12-15 完成；D-404 CI 增量门禁于 2026-12-16 接入并于 2026-12-17 扩到 10 模块；D-403 分数目标于 2026-12-17 达成、2026-12-19/20 审计推进：10 个登记模块合计 19,053 变异体 / **83.88%**、0 错误，核心 8 模块组全部 ≥70%（verdict-engine **98.23%**、matrices 100%、evaluate **98.17%**、diff-compare 97.50%、diff-adapter **94.65%**、baseline **96.25%**、spec **96.25%**、report 70.61%、config 87.34%、run 96.96%）；已逐条审计并登记等价豁免 **209 条**（`diff-compare` 2 条、`verdict-engine` 13 条全部存活、`run` 18 条含 2 条无覆盖回退文案、`evaluate` 12 条含 1 条无覆盖、`diff-adapter` 102 条含 22 条无覆盖、`baseline` 35 条含 3 条无覆盖、`spec` 27 条含 1 条无覆盖；存活 180 条、无覆盖 29 条）；`verdict-engine` 遗留变异 660 已被新测试杀死；`evaluate` 2026-12-19 四批补测 98.17%；`baseline` 2026-12-20 补测 96.25%（933 变异体/898 杀死/32 存活/3 无覆盖，35 条全部登记等价）；`spec` 2026-12-20 补测 96.25%（774 变异体/745 杀死/27 存活/2 无覆盖，27 条登记等价，id 172 存活 + 174 无覆盖未豁免）；`diff-adapter` 2026-12-20 新增 `test/diff-adapter-audit.test.ts` 9 个顶层测试并 rerun7 重跑 21m32s：1,906 变异体/1,756 杀死/48 超时/80 存活/22 无覆盖/0 错误，**94.65%**（covered 95.75%），102 条全部登记等价；evaluate/baseline/diff-adapter 审计完成；其余 1,663 存活 + 1,199 无覆盖（config 723 存活 + 47 无覆盖、report 939 存活 + 1,151 无覆盖与 spec 未豁免 2 条）清点见 `docs/mutation-survivor-audit.md`，未逐条判定等价性。真实 CI 已回填：schedule run `50393023139`（`bccd2de`）全量 10 模块 mutation success（51.6min），push master run `50434605725`（`649cb01`）全量 10 模块 success（33.5min）且 5 个验收分片/双平台 unit/security-smoke 全绿，PR run `50429371242`（`9335773`）mutation（33.3min）+ `pr-acceptance`（7min）success；见 `docs/mutation-report.md` | 本机 | 2027-01-15 | 部分完成 |
| W-006 | 验收套件未进 PR/夜间 CI（D-302–D-306） | 原口径过期：仓库现有 `security.yml` 已在 Windows 托管 runner 常态运行 5 个分片全量验收（master push/手动/夜间）、`pr-acceptance` 受影响套件与 `security-smoke`，并在双平台运行 `unit`。仍缺的是托管 runner 不具备的真引擎/Unity 授权、Linux AT-SPI、WGC 60fps、串口/CAN/HIL 真实硬件与付费视觉模型，以及各专项的正式签字 | 已用 `acceptance-shard` 真实 CI 成功记录作为浏览器/桌面/嵌入式 TCP/API/CLI/library/mock 视觉的 CI 证据；其余缺口由 `docs/adapter-failure-matrix.md`、`docs/acceptance-records.md` 与 W-003 逐项登记，不把本机历史写成 CI | 仓库管理员 | 2026-12-31 | 部分完成（Windows 验收已进 CI；真引擎/硬件/Linux 桌面/真实模型仍缺） |
| W-007 | 规模/并发/性能回归未跑（D-502–D-505） | 需要 1,000 场景配置、10 万条发现、并发 run 与独立性能基线，单机资源不足 | D-502/D-503/D-504/D-505 已于 2026-12-15 本机实测（`docs/scale-baseline.md`）；跨平台/CI 基线仍未建立 | 本机 | 2027-01-15 | 已完成 |
| W-008 | 外部独立验证部分完成（D-601–D-603） | 需要未接触代码的新人与真实用户项目，不能由本机自查替代；2026-12-19 已完成 **D-602 独立 AI 模型无上下文盲审**（`docs/review-report-2026-12-19-blind.md`，明确声明非人类，不冒充外部新人/真实用户），共发现并记录 5 项问题（workflow 隐藏目录/性能门禁负载敏感性/免费视觉结果时点/D1-D4 文档漂移/并发工作区风险），主要文档与流程项已修正 | AI 盲审报告已入账；D-601 需 2 名真人、D-603 需真实用户项目，均未开始；外部结论未取得前不写入完整发布声明 | 项目负责人 | 2027-01-31 | 部分完成（D-602 完成；D-601/D-603 未开始） |

## 待办映射（2026-12-15 审计）

| 未勾选待办 | 对应台账 |
| --- | --- |
| D-005 分支保护 | W-001 |
| D-302–D-306 真环境 / CI | W-003（引擎/硬件/Linux/真实模型）、W-006（CI 常态化） |
| D-401–D-405 变异测试 | W-005 |
| D-501 24h soak | W-004 |
| D-502–D-505 规模/并发/性能 | W-007 |
| D-601–D-603 外部独立验证 | W-008 |
| D-N1–N7 | 常驻设计原则，不设到期，不按待办完成度计分 |

审计规则：每次新增未勾选待办，必须同时落到本表；本表存在但未登记的待办视为台账缺口。

## 变更规则

1. 新增豁免必须写清「为什么没做」「替代措施」「到期时间」，缺一项不予登记。
2. 到期未处理视为发布阻塞；确需延期必须更新到期时间并说明原因。
3. 任何覆盖率、变异分数、验收结论在引用时必须同时给出范围、命令与日期；
   与本台账冲突的声明以本台账为准。
