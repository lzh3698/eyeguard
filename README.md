# 火眼 EyeGuard · 统一门禁内核 + 多适配器

火眼是一个独立的验收 QA 工具：**统一的三态门禁内核**（可发布 / 需复核 / 阻断）+ **多适配器**（Web / API / CLI / 桌面 / 2D / 3D 游戏 / 库 / 性能 / 嵌入式全部可用）。P0 完成确定性基线闭环与 API/CLI 适配器，P1 加入**视觉交叉投票、覆盖率门禁、风险预算、成本统计与 MCP Server**，P2-A 加入**AI 自主探索**，P2-B 加入**Composer 组合动作与混沌探索**，P2-C 加入**Critic 界面评审**，P2-D 加入**录屏与帧间异常检查**，P2-E 加入**引擎探针与 2D 游戏网格游历**，P2-F 加入**库 / 性能 / 嵌入式适配器**，P2-G 加入**3D 导航网格游历**，P2-H 加入**Windows 桌面应用自主探索**，P2-I 加入**桌面场景与桌面探索录屏**，P3-A 加入**嵌入式 HIL（掉电恢复、固件回滚与 RTT 抖动）**，P3-B 加入**跨运行 Bug 历史追踪（稳定指纹、复发与未再出现、证据链与损坏重建）**，P3-C 加入**跨系统因果假设（确定性证据包、接缝覆盖、严格校验，有据假设只进需复核）**，P3-D 加入**基线变更影响分析与自动治理（批准影响预览、完整性校验、漂移提示与项目审计）**，P3-E 加入**跨运行趋势报告（结论/问题/性能/Bug/成本聚合、场景热点与较上次变化）**，P3-F 加入**桌面链路稳定性加固（窗口/控件晚出现轮询重试、只读动作超时恢复、逐次尝试诊断与可复现演示）**，P3-G 加入**跨项目探索策略迁移（语义策略档案自动累积、跨项目相关度筛选、只读提示注入与导出/导入清洗）**，P3-H 加入**多适配器联合场景（按顺序共享提取变量、跨通道联合检查、API+UI 跨层回归）**，P3-I 加入**3D VLM 目标驱动游历（模型结合画面选择导航节点目标、导航网格校验并寻路、逐决策截图与成本统计，模型错误只进需复核）**，P3-J 加入**性能基线治理与成本/缓存治理（人工批准基线、容差比较与环境一致性、成本预算熔断、视觉缓存条目上限）**，P3-K 加入**引擎探针桥适配（Unity / Unreal / Godot / Cocos / Three.js / Phaser / PixiJS 统一桥契约、桥包与 CLI/MCP 发现）**，P4 加入**视觉时序检测（timeline 的 raf/step/screencast 三通道、重放一致性与剧本化断言）**，P1 适配器阶段加入**桌面窗口适配器（UI Automation）**与**2D/3D 游戏适配器**：

- 适配器路由：`type: web | api | cli | desktop | game2d | game3d | library | perf | embedded`（也接受 `game-2d` / `game-3d` 别名）选择适配器，每个适配器声明输入、能力、限制、能力成熟度、判定可靠性与人工介入点；
- 页面确定性断言（表达式 + 内置短语）、控制台错误 / 未捕获异常、资源 404 / 网络请求失败、基线像素差异；
- API 接口断言：请求序列、状态码、响应头、JSON 结构、业务字段、延迟 p95，产物保留请求/响应证据；
- CLI 命令断言：退出码、stdout/stderr、执行时长、文件哈希变更与幂等性，产物保留执行证据；
- 桌面断言：Windows 用 PowerShell + UI Automation，Linux 用 Python + AT-SPI 采集窗口截图、控件树、进程状态与日志，按控件名 click/fill、按快捷键 press；
- 桌面链路重试：窗口晚出现时按 `desktop.retries` 重试、控件晚加载时按 `desktop.control_timeout_ms` 轮询；只读动作在助手超时后也会重试，点击/输入只在窗口或控件未找到时安全重试，每次尝试写入 `desktop-*-attempts.json` 并在报告标注失败原因；
- 检查项能否编译；
- 两个及以上视觉模型对截图交叉判断，冲突交给人工；
- 覆盖率不足、风险预算超限时强制阻断；
- AI 自主探索：看页面 → 决策 → 操作 → 评估，输出状态图、动作轨迹、缺陷与可复现 Bug 单；
- 探索发现：死按钮、控制台/页面异常、网络失败、布局溢出、视觉缺陷；
- Composer 组合动作：快速双击、开合切换，暴露重复提交与状态竞争；
- 混沌探索：输入变异、混沌模式、接缝探测、LLM 破坏性假设，默认关闭、独立预算、发现最高只进入需复核；
- 混沌轨迹精确重放与贪心最小化，产出可复现 Bug 单；
- Critic 界面评审：设计规则查重叠/溢出/低对比度/过窄间距，两个视觉模型打布局与美观分，低分和评分冲突只进需复核；
- 录屏与帧间检查：Web 页面与 Windows 桌面窗口的场景、探索过程都可录 WebM，自动抽关键帧；`frames` 动作连续采帧（默认 8 帧 / 150ms，P5-5），抓闪白/闪黑、整屏突变、4×4 分区局部突变与纯色帧，最高只进需复核；更细的周期性闪烁/抖动/漂移请用 `timeline` 时序动作；
- 视觉时序检测（P4-2/P4-3）：`timeline` 动作支持三种采样通道——`raf` 逐帧读画布、`mode: step` 虚拟时间（可到 240fps）、`mode: screencast` 走 CDP `Page.startScreencast` 合成器帧（Web 通用，含非游戏页面）；按 10×6（可配）块级网格检测 `flicker`（周期性微闪）/ `color_flicker`（等亮度周期性色闪，P5-1，需 `channels: luma_chroma`）/ `jitter`（非周期抖动，含单帧阴影）/ `stutter`（帧间隔卡顿）/ `drift`（缓慢漂移，P5-2），周期频率以零交叉 + 128 点 FFT 频谱峰值判定，异常最高只进需复核，证据写入 `scenes/<scene>/timeline.json`（schema `eyeguard.timeline/1`）；检测灵敏度已用合成标注样本校准（P4-4，P5-1/P5-2/P5-3/P5-6 扩至 262 例），条款式量化声明见「视觉时序量化声明（P4-4）」；
- 采样充分性守卫（L1-1，2026-12-06）：`timeline` 每次运行都评估采样包络——帧数 ≥6、有效帧率 ≥2.5×频带下限（默认 3Hz 需 ≥7.5fps）、时长覆盖至少 2 个周期；任一项不满足（静态页单帧、时长非正、`adaptive_threshold` 把幅度门限抬到校准可靠线 6~8 以上等）时 `visualTimeline.status: unknown`、场景升为**需复核**，reason 写明具体缺口，不再静默返回「未发现」；采到但只覆盖部分声明频带（如 60fps 仅完整覆盖 3~24Hz，声明上限 50Hz）时判定不变，只在摘要与 `timeline.json` 的 `coverage` / `runs[].sampling` 显式标注覆盖上限与完整覆盖所需帧率；
- 抑制升级与证据（L1-2，2026-12-06）：`timeline` 不再只汇总 `suppressed` 计数——每个被过滤候选都记录块坐标、帧区间、幅度与抑制原因（`global_shift` / `motion_propagation` / `global_drift` / `periodic_dedup`），写入 `timeline.json` 的 `suppression.candidates`，摘要给出分原因计数；候选幅度显著高于同因候选中位（≥1.5× 且越过绝对下限）时标记 `escalate`、场景升为**需复核**，reason 列出坐标与倍数——合法运动与全局慢变不升级（真实页面与合成场景升级均为 0）；`motion_filter` 开启且确有抑制时自动做一次关闭复跑，`suppression.audit` 记录关过滤后多出的候选与分类计数，只展示、不改变判定，供人工抽查被过滤内容；
- 零静默降级路径（L1-3，2026-12-06）：所有「没做/没做成/退回降级」都显式可见——有界模糊测试统计网络失败数（全部失败报错；失败数 ≥ `max(3, 20%)` 时扫描器 `error` 标「结果不完整」，部分失败写入 reason 且不把网络失败计成漏洞）；界面评审规则层异常不再伪造「零问题 + 5 分」，规则层失败使评审状态为 `error`、场景进**需复核**；非必需且禁用的外置扫描器在 `security.json` 与报告扫描器表中以 `skipped` 显示「已禁用」，不再从清单消失；SARIF 解析中途失败时保留已完成的部分发现并在 `error` 中注明「已保留 N 项」，不再整体丢弃；OSV 模式所有依赖版本都不可查询（清单非空）时扫描器 `error` 指明「已退回内置基线、实时库未覆盖本次依赖」；覆盖率 `required_scenes` / `required_check_types` / `required_states` 全未配置时 notes 与报告显式「未配置（仅记录）」，风险预算未配置上限时显示「未配置上限（仅统计）」；自有 `security.sarif` 补 `invocations` 执行元数据，可被自带外置报告校验器再次消费；非 HTTP 启动命令在等待窗口内监听 `spawn` 异步失败（如内存压力下 `EAGAIN/ENOMEM`），不再静默返回「可用」句柄，而是立即报「启动命令无法执行」。三态口径不变：扫描错误与必需缺失照旧进入需复核（enforce + fail_closed 阻断）；
- 人工复核归因（L3-1，2026-12-06）：每轮运行把 `needs_review` 单元（场景 / 联合场景 / 探索）的原因按模板聚类（约 45 类，标注类别、是否可自动化与处理建议），统计复核率基线（needs_review / 全部单元）与 Top 原因，每个条目可下钻到场景证据（截图/图像/请求与执行产物/录屏；联合场景用 `@scene:name` 锚点、探索用 `@explore`）；未能归因的原因显式计数并保留样本（`unmatchedHits`，不静默丢弃）。产物 `review.json`（schema `eyguard.review/1`），Markdown / HTML 报告新增「人工复核归因」段，控制台摘要给出复核率与 Top，MCP `run_check` / `get_report` 返回 `review` 摘要。归因只基于原因模板文本与场景上下文，不推断业务语义，不替代人工判断；
- 人工复核率指标（L3-2，2026-12-06）：用 `triage` 命令把人工处置结论录入本次运行——单元级 `defect`（真实缺陷）/ `false_positive`（误报）/ `by_design`（预期行为）/ `not_reproducible`（无法复现），运行级（仅 pass 运行）`audit_pass`（抽检通过）/ `audit_missed_defect`（抽检发现漏检），存 `runs/<run_id>/triage.json`（schema `eyguard.triage/1`）；`trend` 聚合窗口内每千次运行的复核单元数、`needs_review` 中真实缺陷占比、误报率与假通过率（抽检漏检的 pass 运行占比），输出 `eyguard.review-metrics/1` 指标块与「复核指标」报告段，MCP `get_trend` 返回 `review_metrics`、`triage_review` 可录入处置。未录入处置/未抽检时比率保持「未计算」而不猜测；旧运行没有归因数据时按场景级 summary 近似并显式注记。处置只记录人工判断，不改变本次运行的三态结论；
- 变形关系模板（L2-2，2026-12-06）：API 场景的 `templates` 新增 `kind: metamorphic`，用没有 oracle 的变形关系判定业务正确性——`order_independence`（同一请求集合正向/反向各跑一遍，重置后终态必须一致）、`round_trip`（produce → consume 以 produce 响应为载荷 → 二次 produce 结果一致）、`scale_invariance`（同一计划重复两种规模，终态一致）；关系请求在场景动作后自动重放并逐条落盘 `requests/NN-*.json` 证据与动作留痕。失败输出最小反例：两个分支/往返前后的终态、首个差异路径（如 `$.total`、`$.theme`、`$.tags[1]`）与双方取值；重置或终态读取非 2xx、请求失败、载荷不可解析一律 `unknown`（结果不完整），不猜测通过。仅 api 适配器可用（cli 仍只支持 state_machine），模板失败按确定性检查阻断；
- `needs_review` 确定性化（E-105，2026-12-25）：新增 `src/report/determinization.ts` 与 `scripts/review-determinization.mjs`，从运行 `review.json`/`result.json` 聚合复核归因簇，输出高频原因 Top N（命中数/占比/示例/机制）、可形式化转化清单（`deterministic_check` / `invariant` / `state_machine` / `template`，附目标配置与 `recall 不得下降且无 false pass` 回归守卫）与保留人工项（不可确定性化与未归因原因），不自动修改配置、不静默改为通过；验收 `acceptance-review-determinization` 3/3 并重跑缺陷基准集确认 recall 100%/false pass 0；
- 检查器自验证（E-106，2026-12-25）：新增 `scripts/acceptance-checker-self.mjs` 与 `test/checker-self.test.ts`，故障注入假检查/空检查/未编译/unknown/异常结果与空证据覆盖/完备性均失败闭合，同一确定性输入重复 10 次结果完全一致，校验 10 个变异登记模块配置一致与 `--check` 通过；真实变异得分仍由 CI mutation job 与 `docs/mutation-report.md` 提供，不在自验证中伪造；
- 代码审查适配器（E-201，2026-12-26）：新增 `eyeguard code-review --target <dir> [--baseline <dir>] [--complexity <n>] [--duplication <n>] [--tool name=command] [--out <file>] [--json]`，内置确定性规则覆盖危险模式（eval/new Function/document.write、动态命令拼接）、SQL/HTML 污点汇聚、硬编码密钥脱敏、空 catch、圈复杂度、重复代码块、死代码（不可达语句/未使用导入）、API 兼容（相对基线删除导出阻断）与依赖可达性（未声明导入阻断/不可达依赖告警）；标准 finding 含 ruleId/category/severity/material/verdictImpact/file/line/evidence；外部工具不可用/失败显式记录 `tools[].status` 并产生阻断 finding，成功时可解析标准化 JSON findings；验收 `acceptance-code-review` 7/7（12 类缺陷基准 recall 100% / falsePass 0 / falsePositive 0，干净对照零误报，密钥不泄露）；
- 配置 / IaC / 部署 / 迁移审查（E-202，2026-12-26）：新增 `eyeguard config-review --target <dir> [--out <file>] [--json]`，确定性扫描 YAML/JSON/Dockerfile/Terraform/SQL：Kubernetes resources/probes/privileged/hostPath/hostNetwork/latest 镜像/容器 env 密钥、Dockerfile latest/root/ADD 远程密钥、Terraform 0.0.0.0/0 与通配 Action、SQL 破坏性迁移及缺少回滚标记、通用 timeout<=0/retries=0/明文密钥；密钥仅输出 `[REDACTED len=N]` 不落盘；critical/high 阻断、medium 需复核，坏配置/空目录失败闭合；验收 `acceptance-config-review` 6/6（干净零误报、15 类缺陷检出、材料性升级、密钥不泄露）；
- Diff 级审查（E-203，2026-12-26）：新增 `eyeguard diff-review --config <path> [--base <ref>|--files <file>] [--head <ref>] [--working-tree] [--run <run_id|latest>] [--no-follow-imports] [--json]`，以 `review_coverage.requirements[].paths` 为规则，只对变更路径与相对 import 依赖闭包触发命中，输出规则状态（hit/manual/unbound）、直接/依赖命中证据、必须重跑场景/检查类型/检查项、项目级配置/契约/基线映射与未覆盖路径缺口；`--run latest` 联动 E-003 历史运行漏跑核对并按最严结论退出；验收 `acceptance-diff-review` 8/8；
- 安全审查深度（E-204，2026-12-29 部分）：新增 `eyeguard security-depth --target <dir> [--findings <file>] [--vex <file>] [--history <file>] [--dynamic <file> --authorize <ref>] [--max-rotation-days <n>] [--out <file>] [--json]`（schema `eyguard.security-depth-report/1`）：解析 CycloneDX VEX / OpenVEX 并仅对精确匹配的 `not_affected`/`fixed` 依赖漏洞抑制、对其余保留并标注；静态 import/require/Python 引用分析漏洞可达性（`reachable`/`not_imported`/`unknown` 与显式不证明不可达边界）；密钥历史快照与当前快照比较输出仍有效未轮换/超期/已轮换 finding 且密钥脱敏；显式授权动态深度覆盖 BOLA 写/删负向测试、并发/重放/幂等检查、状态化 fuzz 多步状态链与本地回调确认的 SSRF/注入探针（未确认不冒充安全）；修复 DAST IDOR 负向对照访问同一 owner 对象路径消除自访问假阳性；边界：容器与真仓外置扫描可复跑验证依赖 Docker/Podman（W-003 环境阻塞，E-204 未勾选）；新增 3 个 src 文件后的 63 套件合并基线已于 2026-12-29 刷新为 84.59% / 86.73% / 92.61%（240 文件，`measuredAt=2026-12-29T05:11:22.102Z`，日志 `.tmp/coverage-merged-63-20261229.log`）；PR #72 与合并后 master run `52432831420` 全绿（unit 双平台、security-smoke、acceptance-shard 1–5、mutation）；
- 证据携带结论（E-401，2026-12-26）：每次运行落盘报告后生成 `evidence.json`（schema `eyeguard.evidence/1`），登记运行目录全部文件 SHA-256/大小与每个 pass 检查绑定的规则版本、证据哈希、工具版本、环境指纹、时间与复现命令；`eyeguard verify-evidence [--config <path> --run <id|latest>|--run-dir <dir>] [--json]` 离线复核，删除/篡改证据文件、缺失 evidence.json 或绑定不一致均降级 `needs_review`（退出码 1）；验收 `acceptance-proof-evidence` 8/8；
- `needs_review` 聚类与最小人工决策（E-403，2026-12-26）：新增 `eyeguard review-clusters --runs <dir> [--out <file>] [--json]`，跨运行聚合去重 review 归因簇与未归因原因，输出聚类前后数量/缩减率、每类最小证据与决策入口（`eyeguard triage` 模板）、总体/按项目/按运行人工复核率与 triage 统计；只分组给出建议，不自动关闭、不把未再出现当作已修复；验收 `acceptance-review-clusters` 5/5；
- 形式化与权限模型扩展（E-205，2026-12-26）：新增内置权限/发布门禁 TLA+ 模型 `formal/PermissionGate.tla` + `.cfg`（anonymous/user/admin × read/write/delete 默认拒绝白名单，不变量 `TypeOK`/`NoPrivilegeEscalation`/`AnonymousReadOnly`/`NoDeleteByNonAdmin`）与 `src/formal/builtin.ts` 统一执行三态聚合/权限模型，`eyeguard formal-check` 产出 `builtin-permission` 检查；验收 `acceptance-formal` 17/17（权限模型 18 状态通过；放宽 ALLOWED 的反例模型被 `AnonymousReadOnly` 阻断并输出 `role = "anonymous"` / `granted = TRUE` 轨迹；工具链缺失仍阻塞）；边界仅验证有限策略模型，不证明运行时鉴权实现逐行一致；
- 等价变异豁免机器清单与独立门禁（E-602 部分，2026-12-26）：新增 `docs/mutation-exemptions.json`（当前 370 条：位置/算子/替换/判定/逐条理由/审计日期/审计人/复核方式/机器签名；baseline 因 `run-store.ts` 新增 `findLatestRunResult` 重新审计 35→43 条并纳入 `test/change-impact.test.ts`）与 `scripts/lib/mutation-exemptions.mjs`、`scripts/check-mutation-exemptions.mjs`：校验字段完整、唯一、与 `docs/mutation-survivor-audit.md` §3 一致，并按 Stryker JSON 报告签名多重集核对存活/无覆盖变异（容忍 ID/行号漂移但新增未登记即失败）；验收 `acceptance-mutation-exemptions` 7/7；尚未接入 `mutation-gate` CI 阻断——2026-12-29 新增报告/探索/边界渲染快照测试、run 审查覆盖/完备性门禁用例与 config/vision/explorer 配置测试后本地重跑 Stryker：report 未登记 219→13（总存活/无覆盖 287→81，得分 98.93），run 未登记 32→12（总 49→30，得分 95.36），config 未登记 9（总 94，得分 98.47），合计未登记 34（较旧 252 下降，剩余集中在 report 边界模板、run 模板与 config vision 分支），仍未清零，待继续补测或逐条审计后再启用，不编造等价豁免、不调整 mutation score 口径；PR #75（合并 master run `52486976665`）、PR #76（合并 master run `52506114099`）、PR #77（合并 master run `52532573757`）全绿；
- Flaky 与稳定性治理（E-603，2026-12-26）：新增 `scripts/lib/flake-governance.mjs`、`scripts/flake-report.mjs` 与 `scripts/acceptance-flaky-governance.mjs`：验收运行器把每次套件尝试、环境指纹（平台/Node/CPU/CI 白名单字段，不采集密钥）与首次失败样本（含截断输出、超时标记、环境哈希）持久化到 `.tmp/flake-records`，首次失败先留样本再对已登记已知环境抖动套件做一次隔离重跑（`EYEGUARD_CI_RETRY=1`、`EYEGUARD_CI_ISOLATED=1`），重试仍失败保持非 0 并停止当前分片；支持套件硬超时终止整个子进程树、`--isolated <suite>` 隔离单跑与 `node scripts/flake-report.mjs [--dir <dir>] [--out <file>] [--json]` 输出 flaky 率/重试率/失败/超时及按套件与环境指纹分布（默认每次运行器记录，CI PR/分片任务输出摘要并在失败时上传 `.tmp/flake-records` 证据 artifact）；移除 `scripts/acceptance-p2i.mjs` 内静默重试，加固契约测试 150ms 超时、取消连接关闭与真实子进程回收等待窗口；边界：flaky 率仅基于持久化记录，重试只针对已登记抖动套件且不改变断言/三态口径，首次失败样本与重试结果同时保留，仍可能让真实间歇性缺陷第二次通过，需按首次失败样本人工复核；验收 `acceptance-flaky-governance` 18/18、`test/flake-governance.test.ts` 4/4。
- 签署与例外治理（E-405，2026-12-26）：在 OPT-G3 `governance-sign` 上新增 `--run <run_id|latest>`，把签署记录绑定到经 E-401 verifier 复核的 `evidence.json`（`runId`/`evidenceSha256`/`verifiedAt` 纳入 HMAC 载荷），证据缺失、被篡改或复核失败时签署失效；签署角色必须在签署时与台账责任角色一致；新增 `eyeguard governance-review [--ledger <path>] [--window-days <days>] [--out <file>] [--json]`，汇总不可消除项签署、复核例外与安全例外的有效/待复核/过期/篡改/文件错误状态，存在未签署、失效或窗口内待复核项时退出 1；验收 `acceptance-governance` 24/24（验收夹具占位签名明确标注，不冒充目标项目真实责任人签署）；边界：只记录人工接受残余风险，不证明缺陷已修复，仓库自身台账的真实责任人签署仍需真实责任人执行；
- 零静默全覆盖（E-402，2026-12-26）：新增 `src/visibility/zero-silence.ts` 与 `eyeguard zero-silence [--config <path> --run <run_id|latest>|--run-dir <dir>] [--out <file>] [--json]`：汇总运行结果中已记录的扫描器禁用/跳过/失败、提供方与模型输出异常、部分结果丢弃/未匹配、采样不足、未配置阈值/上限、跳过场景、无法判定/未编译检查、人工/跳过检查、例外/规格/共识失效等降级路径，按材料性分级为 `info`/`needs_review`/`blocked`；存在材料性降级时不得保持 `pass`——落盘前统一由 `applyZeroSilenceEscalation` 将原 `pass` 显式升级并把 `[零静默]` 原因写入结论，运行目录落盘 `zero-silence.json`（schema `eyguard.zero-silence/1`），Markdown/HTML 报告新增「零静默覆盖」段；`release` 缺少覆盖率/风险预算阈值升级为需复核，显式 `--scene` 过滤只作为信息不误报跳过；验收 `acceptance-zero-silence` 16/16（逐路径夹具、release/标准阈值、显式过滤、CLI 退出码与真实运行落盘集成）；
- 状态化自主探索（E-301，2026-12-27）：`explorer.stateful` 新增 `crawl_mode: model | deterministic | hybrid`（`deterministic` 纯确定性爬取，无需 `explorer.provider`；`hybrid` 确定性优先、模型引导补充），支持 `session`（Cookie、`local_storage`、Playwright `storage_state` 文件）、`roles[]` 多角色会话与独立入口、`database.sqlite_path/init_sql`（启动前 SQLite 初始化）、`flows[]` 多步骤流程脚本与 `fill_values` 确定性填表；`explore/state-coverage.json`（schema `eyguard.explore-coverage/1`）与 `result.json#explore.stateCoverage` 输出可达状态、状态转移覆盖、确定性/模型步数、按角色覆盖、数据库初始化结果和显式不可达原因（预算耗尽、模型结束、未尝试元素、无效模型目标、会话/流程错误），Markdown/HTML 报告同步展示；无效模型目标在规划层被拒绝，不执行动作、不移动页面、不把模型 findings 当作已证实问题；预算耗尽仍不把旧 Bug 标记为未再出现；验收 `acceptance-stateful-explore` 8/8（真实 Edge 浏览器 + 本地站点/SQLite/多角色/流程/预算/无效模型目标）；
- 自动复现与最小化（E-302，2026-12-27）：默认对每个可重放发现做 3 次独立重放（首次 + 2 次稳定确认，确认预算不挤占 `REPLAY_BUDGET=24` 最小化预算），按结果分类 `stable`/`unstable`/`not_reproduced`/`inconclusive`；稳定复现才做贪心最小化并仍按确定缺陷阻断，`unstable`/`not_reproduced` 的确定性发现显式降级 `needs_review` 并写明“未稳定复现…不冒充确定缺陷”；每个 Bug 在 `bugs/<id>.json`（schema `eyeguard.bug/2`，含 `stability`/`replay_runs`/证据路径）与 `bugs/<id>/` 保存 `trace.json`（`eyeguard.bug-trace/1`）、`console.json`、`network.json`、`run.log`、重放截图，并将探索录屏/片段写入 `evidence.video`/`video_clip`；Markdown/HTML 报告展示稳定性、重复运行结果与证据链接；验收 `acceptance-repro-evidence` 13/13（真实 Edge 稳定/flaky/连续未复现 + 证据包/报告），全量单测 1012/1012、行 69.83% / 分支 83.40% / 函数 78.91%（226 个 src 文件）；边界：重复 3 次只代表本次环境观测，不自动归并/关闭，不修改目标项目代码（`D-AUTO-FIX` 待决定）；
- 修复验证闭环（E-303，2026-12-27）：新增 `verify-fix --config <path> --before <run_id|latest> [--after <run_id|latest>] [--bug <id|fingerprint>] [--out <file>] [--json]`（schema `eyeguard.fix-verification/1`）：对比修复前/后运行，要求修复前 Bug 稳定复现且有完整 E-302 证据、修复后运行 `explored`/覆盖率通过/E-401 证据包复核通过、原最小复现步骤（否则原始步骤）在修复后动作轨迹逐条覆盖；同指纹仍出现判 `not_fixed`，步骤未覆盖/运行不完整/证据缺失或篡改判 `insufficient_evidence`，新增 Bug/发现/场景失败/结论恶化/覆盖率或状态覆盖下降/基线 mismatch、未批准、消失、漂移或超阈值差异判 `regressed`，全部通过才判 `verified_fixed` 并标记受控关闭候选；不修改 Bug 历史、不自动关闭、不重新执行浏览器复现；验收 `acceptance-fix-verification` 9/9（真实 Edge 正例/证据不足/回归/非法输入）、`test/fix-verification.test.ts` 6/6，全量单测 1018/1018、行 69.90% / 分支 83.29% / 函数 78.97%（228 个 src 文件）；
- 根因与归因（E-304，2026-12-27）：新增 `root-cause --config <path> --run <run_id|latest> [--run-dir <dir>] [--before <run_id|latest>] [--changed-files <file>] [--out <file>] [--json]`（schema `eyeguard.root-cause/1`）：从探索发现/Bug、失败检查、控制台/网络失败、基线变化/漂移、失败动作、历史复发与 before 新增/复发对比提取证据，输出 `change`/`interface`/`component`/`config` 候选与 `high`/`medium`/`low` 强度（≥5 可下结论，低/中仅线索）；无证据关联的变更文件与缺证据/引用不存在证据编号/未 supported 因果假设进入 `rejected`，不编造无依据结论；缺陷基准新增 `expected_root_cause`/`rootCauseCandidates`/`rootCauseExpected`/`rootCauseAccuracy` 统计；验收 `acceptance-root-cause` 7/7、`test/root-cause.test.ts` 4/4，全量单测 1022/1022、行 70.05% / 分支 83.15% / 函数 79.00%（230 个 src 文件）；边界：候选排序不证明唯一根因、不自动修复、不改变运行三态，变更关联依赖可读文件 token 匹配而非完整 AST/依赖图；
- 自动归并与受控自动关闭（E-305，2026-12-27）：新增 `auto-close --config <path> --before <run_id|latest> [--after <run_id|latest>] [--bug <id|fingerprint>] [--apply] [--out <file>] [--json]`（schema `eyguard.auto-closures/1`）：仅当 Bug 为 `.eyeguard/bug-history.json` 已登记历史复发模式（首见早于修复前运行）且 E-303 `verified_fixed` + E-302/E-401 完整证据链时才自动关闭；未知新模式即使修复验证通过也升级人工 `needs_review`；证据不足/预算耗尽/探索未完成/未修复/回归一律保持开放且不写台账；默认预演不落盘，`--apply` 原子写入 `.eyeguard/bug-closures.json` 记录修复前后证据链哈希、关闭时间、30 天复核到期与重开条件，重复应用幂等；报告汇总自动关闭/预演/升级/保持开放/已关闭计数与台账 `autoCloseAccuracy`，不修改 Bug 历史、不把“未再出现”写成“已修复”；验收 `acceptance-auto-close` 8/8、`test/auto-closure.test.ts` 4/4，全量单测 1026/1026、行 70.18% / 分支 83.10% / 函数 79.15%（232 个 src 文件）；边界：仅证明本次修复验证范围内问题消失且证据链完整，不证明其它环境/未观测路径已修复；不修改目标项目代码；
- 模型路由与本地/离线兜底（E-501，2026-12-27）：`vision` 新增 `health_check`/`health_path`/`health_timeout_ms`、`retry{max_attempts,base_delay_ms}`、`circuit{failure_threshold,cooldown_ms}`、可选 OpenAI-compatible `fallback`（`local: true`）与 provider `model_version` 版本锁定；主 provider 可用不足 2 个时用 fallback 补足双路交叉验证，fallback 也失败或无 fallback 时保持 `unknown`/`all_failed` 进入需复核，不伪造通过；429/503/504 按配置重试，超时/非法 JSON/版本不匹配均失败闭合；熔断打开后冷却期内不再请求上游；缓存键纳入模型版本/温度/max_tokens/本地标记；`vision-routing.json`/`vision.routing` 记录提示词版本/哈希、逐 provider 健康/熔断/角色/版本/缓存/尝试/错误，provider 产物记录 `modelVersion`/`promptHash`；提示词、参数、模型版本、fallback 与路由配置纳入规格审批 `vision` section 哈希；验收 `acceptance-vision-routing` 8/8（真实本地 HTTP 提供方）、`test/vision-routing.test.ts` 6/6，全量单测 1032/1032、行 70.30% / 分支 83.15% / 函数 79.29%（234 个 src 文件）；边界：fallback 是可选本地/离线 OpenAI-compatible 端点，不内置模型权重、不宣称离线视觉精度；健康检查默认关闭保持兼容；
- 性能与容量基线（E-503，2026-12-27）：`src/perf/gate.ts` 增加平台/硬件指纹（CPU 型号/核数/内存档位）基线匹配，环境不一致显式 `skipped_environment` 不伪造成通过；`classifyPerfGate` 区分主机噪声疑似（仅 p95 越界且中位数未回归并伴随高离散度或高负载）与真实回归（中位数与 p95 同时越界），`scripts/perf-gate.mjs` 对噪声只告警不阻断、对真实回归阻断、`--self-test` 确定性 25% 退化仍拦截；新增 `eyeguard capacity` CLI 与 `eyguard.resource-leak/1` 资源曲线（rss/heap/句柄/活动请求/临时目录条目、斜率与泄漏阈值）及 `eyguard.capacity/1` 报告，显式列出未采集边界（openPorts/childProcessTable/systemHandleTable），支持 `--slo`/`--metrics` SLO 回归评估与缺指标失败闭合；验收 `acceptance-perf-capacity` 6/6、`test/capacity.test.ts` 4/4，全量单测 1036/1036、行 70.35% / 分支 83.16% / 函数 79.31%（236 个 src 文件）；边界：资源曲线仅本次采样窗口、不证明长稳无泄漏，主机噪声为启发式分类；
- 文件规模与架构债务（E-604，2026-12-28）：拆分 `src/game/navmesh.ts`（1,106 非空行）为 `src/game/navmesh-core.ts`（313 非空行，纯解析/寻路/几何/随机/目标解析）与 `src/game/navmesh.ts`（798 非空行，页面执行/截图/VLM/产物），对外 API re-export 保持；`check-file-size.mjs --list` 存量 >800 行债务 12 → 11（其余如 `src/types.ts` 2,582 行仍保留在债务清单）；全量单测 1036/1036、行 70.34% / 分支 83.13% / 79.31%（237 个 src 文件）；
- 覆盖率与跨平台 CI ratchet（E-605，2026-12-28）：补测低分支模块（stateful 配置/会话/覆盖统计、根因、修复验证、自动关闭、视觉路由/健康检查、容量采样等，新增 22 个分支用例）并再次全量刷新 63 套件合并基线：全量单测 1058/1058、行 70.61% / 分支 84.43% / 函数 79.53%（237 个 src 文件）；合并基线 84.02% / 86.69% / 91.74%（验收单独行 77.31% / 72.38% / 87.74%，`measuredAt=2026-12-28T12:33:03.017Z`，日志 `.tmp/coverage-merged-63-20261228-c.log`），合并分支超过 54 套件基线 86.11%；同步加固 `scripts/acceptance-exceptions.mjs` 短时例外夹具过期窗口避免慢 runner 抖动；PR #70 与合并后 master run `52307376772` 全绿（unit 双平台、security-smoke、acceptance-shard 1–5、mutation）；2026-12-29 E-204 新增 3 个 src 文件后再次全量刷新 63 套件合并基线：全量单测 1070/1070、行 71.41% / 分支 84.52% / 函数 80.70%（240 个 src 文件），合并 **84.59% / 86.73% / 92.61%**（验收单独行 76.39% / 72.38% / 86.12%，`measuredAt=2026-12-29T05:11:22.102Z`，日志 `.tmp/coverage-merged-63-20261229.log`，合并分支 20,542/23,686），较前次行 +0.57pp、分支 +0.04pp、函数 +0.87pp；
- 审查效能指标（E-404，2026-12-26）：新增 `eyeguard metrics [--runs <dir>] [--benchmark <file>] [--pilot <file>] [--out <file>] [--json]`，确定性复算人工复核率、误报率/漏报率、基准 recall/falsePass/falsePositive、每千次运行人工工单数与自动关闭准确率；运行指标支持按项目/按日期对比；缺陷基准与真实试点严格分栏，真实试点仅接受显式 `source=real_pilot`、`nonExample=true`、`authorized=true` 且非 example/mock 的记录，无样本指标为 null；验收 `acceptance-metrics` 6/6；
- 桌面/游戏/嵌入式预言机（E-104，2026-12-25）：新增 `src/oracles/domain.ts` 与 `src/assertions/game-oracles.ts`，把客观域预言机注入真实运行上下文——桌面 `desktopOracle.*`（`controlState` 控件存在/可用/离屏/值、`inputSequence` 输入动作留痕顺序与成功、`focusTargets` 焦点目标可达、`windowLifecycle` 窗口几何/离屏/进程存活响应、`resourcesPresent` 资源/日志产物、`require` 失败时携带具体问题）；嵌入式 `embeddedOracle.*`（`protocolSequence` 协议帧序列与请求/响应载荷、`timing` 帧数/最大往返/抖动边界、`recovery` 要求 HIL 掉电/固件动作成功 + 恢复帧 + 启动/版本日志证据、`require`）；游戏浏览器 `gameOracle.*`（`frameTiming` 真实 rAF 帧间隔/P95/平均 FPS，`resourceLoaded` performance 资源条目，`navigationReachable` 导航图 BFS 可达性，`require`）及探针表达式 `domainOracle.evidence/navigationReachable`；缺少快照/探针/资源/导航图/HIL 证据一律不通过，不冒充真实设备或真实引擎通过；
- API/状态/业务预言机（E-103，2026-12-25）：`kind: metamorphic` 的 `relations` 新增五类带显式 `oracle` 的关系并接入既有模板执行/证据链——`permission_escalation`（高权限对照组 2xx + 低权限尝试必须被拒绝，2xx 判越权 fail）、`error_contract`（错误场景状态码 + `expected_error_path/value` 错误字段契约）、`pagination_order`（跨页 `items_path` 唯一键/排序方向/页大小上界/总数边界）、`concurrency_race`（并发请求后终态 `expected`/`max_items_path`/`unique_path` 不变量）、`retry_timeout`（重试/超时/取消步骤状态序列、`min_ms`/`max_ms` 时序界与响应字段）；失败输出包含期望/实际/请求/响应预览/路径的最小反例；证据不足、未声明不变量或无 oracle 的关系自动 `unknown` 转人工复核，不伪造通过或失败。配置坏输入/空集合/非法状态码/非法时序边界均失败闭合；本地验收见 `examples/oracle-site/` 与 `acceptance-oracles`（7/7）；
- 多检测器共识（L2-4，2026-12-07）：`consensus` 配置块把同一属性的多个检测器编成 2~8 个检测器的显式分组（场景检查项 id、该场景界面评审、运行级安全发现的 `ruleId` 或 `fingerprint`），要求全员通过才通过——任一检测器失败即失败；结论互相矛盾（有 fail 有 pass）记为冲突，`on_conflict` 默认升级为需复核、可配置为阻断；缺失、`unknown`、`manual`、未运行、未启用的检测器一律按证据不完整 fail-closed（`gate.allow_unknown: false` 时直接阻断），**不做少数服从多数**。默认关闭，不改变任何既有判定；开启后共识只影响本次运行的三态结论并写入场景原因。产物 `consensus.json`（schema `eyeguard.consensus/1`），Markdown / HTML / 控制台摘要与人工复核归因（`consensus-conflict` / `consensus-incomplete` / `consensus-fail`）均可下钻；
- 验证规格一次性审批（L3-3，2026-12-07；基线绑定 2026-12-07）：`spec` 配置启用后，把验证规则本身（场景动作/检查项/模板、门禁与覆盖率/风险预算、差异/采集/时序阈值、视觉/Critic/探索/因果配置、安全与外置扫描策略、适配器检查参数、契约 spec 文件内容）与**审批时刻的截图/性能基线版本**（图片、meta、性能指标文件的 sha256 与审批元数据）归一成 28 个 section 的规则哈希，用 `eyeguard spec-approve` 一次性签名审批（HMAC-SHA256；优先 `EYEGUARD_SPEC_KEY`，未设置时自动生成本地密钥文件）。运行期只比对哈希：未审批、已过期、签名无效、规则变更或已绑定基线变化（列出变更 section；基线变化归因为 `spec-baseline-changed`）一律升级为**需复核**并进入「规格审批」复核单元，绝不阻断也不静默通过；规则与基线都未变化时沿用原审批，无需逐次确认。批准基线（`approve` / `approve-perf`）后会提示重新执行 `spec-approve` 绑定新版本；基线损坏或未完成审批时默认拒绝批准规格，`--force` 才明确接受并记录。产物 `spec.json`、审批文件/`approvals.jsonl` 日志；`spec-status` 显示基线绑定计数与明细。例外治理属于 L3-4；
- 签名例外与自动关闭（L3-4，2026-12-07）：`review_exceptions` 启用后，可用 `exception-add` 为指定复核单元（场景 / `联合:<名称>` / 探索）+ 原因类别（可选 `--match` 子串）签发 HMAC 例外，必须带审批人、原因与过期时间；`exception-list` 审计、`exception-revoke` 撤销。运行期只有**未过期、签名有效、单元与类别匹配**的例外才生效，且必须覆盖该单元全部 `needs_review` 原因才自动改为**可发布**（`auto_close` 默认 true；设为 false 只审计不关闭）。阻断单元、未归因原因、`规格审批` 单元、安全/共识/覆盖率/风险预算等运行级门禁不可被例外关闭；例外文件/签名无效时本次不关闭任何项并升为需复核（零静默）；过期条目可见但不生效。产物 `exceptions.json`，报告/控制台/MCP 与复核率同步；例外不是缺陷修复，必须到期复核；
- 低频漂移检测（P5-2）：`timeline` 对每块亮度做 1 秒滑窗最小二乘线性回归，`|斜率|×窗跨度` ≥ `drift_min_delta`（默认 10，声明检出线 ≥12/秒）且 R² ≥ `drift_min_r2`（默认 0.6）判为 `drift`，被漂移命中的块不再重复报 jitter；默认 `drift_scope: local` 只报局部漂移，全局同向慢变（≥50% 块同窗同号越过一半阈值，典型如全局曝光渐变、场景过渡）计入 `suppressed` 不告警，`drift_scope: all` 解除抑制；严重度按 2×`drift_min_delta` 分档，描述含窗口秒数、方向与累计幅度，最高只进需复核；
- 色度闪烁检测（P5-1）：`temporal.timeline.channels: luma_chroma` 时采样器在每块亮度之外追加 Cb/Cr 色度均值，对色度残差做协方差主轴投影（保留有符号振荡、避免频率翻倍）后复用零交叉 + 128 点 FFT 频率链路，仅周期性与幅度同时达标才报 `color_flicker`——等亮度红↔绿色闪（亮度不变）也能检出，非周期色度变化（移动彩色物体等）不产出色度候选；异常最高只进需复核，描述含频率、色差幅度与最强帧；
- 噪声自适应阈值（P5-6）：`temporal.timeline.adaptive_threshold: true`（默认关闭）时按运行内噪声底自动抬高有效门限——逐块残差 MAD 估 σ、跨块取中位数得 noiseFloor，有效幅度/抖动门限 = `max(用户门限, 3×noiseFloor)`（只升不降，故不会放宽任何既有告警面）；`timeline.json` 的 `thresholds` 记录 `adaptive_threshold`、`runs[].adaptive` 记录当次 noiseFloor 与 effective 值便于解释。实测：σ2/σ3 白噪声 0 误报、峰峰 ≥6 闪烁在 σ2/σ3 下既有检出全部保留；`motion_filter: false` + σ4~6 强噪声的噪声抖动告警由 6→0/0/1 条。默认关闭时行为与固定门限逐项一致（校准数字不变）；开启后低于 `3×噪声底` 的弱信号会被主动忽略，属预期取舍；
- 亚块灵敏度（P5-3，2026-12-05 扩到 screencast）：`temporal.timeline.sub_block: true`（默认关闭）时，`raf`/`step` 由页面采样器以 2× 子网格读取每块 4 个子格的亮度 min/max，`screencast` 由 Node 解码线程把每块切成 2×2 子格做面积平均后取 min/max（与页面采样同口径），检测器对 min/max 时序复用同一套零交叉 + FFT 周期判定、门限独立（`sub_block_min_amplitude` 默认 8）：块均值静默（<4）但块内局部周期性微闪的小块缺陷由此补检，块均值已告警的块与漂移块不重复报，候选同样经 `motion_filter` 与邻近去重后最高只进需复核；产物 `thresholds` 记录 `sub_block` / `sub_block_min_amplitude`。页面侧采样增量实测约 0.75ms/帧（10×6 网格总采样约 1.6ms/帧）；screencast 解码增量实测约 +4.7ms/帧（960×540 合成图、+19%，worker 线程内消化，本机仍 60fps）。限制：2×2 子网格下小块约占块内 1/4 面积，块均值摆动约为子块极值的 1/4，确定性渲染下静默检出窗口约子块幅度 8~15，叠加采样噪声会收窄；
- 探针数值序列断言（P4-5）：`probe_series` 动作在采样窗口内按绝对时间持续读取探针快照的点分路径数值字段（如 `lighting.intensity`、`shadows.opacity`），相邻采样变化超过 `max_delta` 记为 `param_jitter` 异常（实测最大变化达到 2× 阈值时升为高严重度），最高只进需复核、不占风险预算；字段缺失或非数值时如实标为路径不可用、不伪造数值；序列证据写入 `scenes/<scene>/probe-series.json`（schema `eyguard.probe-series/1`），桥契约以可选 `lighting.*` / `shadows.*` 字段扩展、不升桥版本；
- 重放一致性检验（P4-6）：`replay_consistency` 动作把同一页面在固定种子与虚拟帧号下重放 2~4 遍并逐帧比对——CDP 在文档加载前接管 `requestAnimationFrame` 保证零真实帧先渲染、帧号确定性，URL 注入 `eyeguard_seed` 参数供页面播种；按 10×6（可配）块级亮度差统计，块差超过 `block_tolerance` 的块占比超过 `mismatch_ratio` 记为一帧 `replay_mismatch`（2× 阈值升为高严重度），最高只进需复核、不占风险预算；确定性渲染（含单帧阴影类确定性缺陷）重放零不一致，未播种随机数、渲染顺序与资源竞争类非确定性直接暴露；证据写入 `scenes/<scene>/replay.json`（schema `eyguard.replay/1`）；
- 时序频率分离与运动过滤（P4-7，2026-12-05 双轨判据）：`timeline` 检测器对 jitter 候选做两类过滤——全局位移（≥50% 块在同一帧出现幅度 ≥`flicker_min_amplitude` 的块均值台阶，方向不限，典型如场景过渡、全局曝光渐变，含阶跃边沿拖出的反向残差峰）与运动传播（±2 块邻域内 ≥2 个块在 ±0.25s 内出现同向残差事件且非同一帧，典型如移动光点/方块扫过）；运动证据按候选强度分轨：强候选（峰值 ≥6×块噪声底）要求邻居 0.1s 短窗均值出现同向位移 ≥`flicker_min_amplitude` 才抑制——单点噪声尖峰推不动短窗均值，σ2 下单帧 15/30 脉冲不再被邻块巧合压掉；噪声量级候选（峰值 <6×噪声底）与噪声尖峰无法区分，邻居同向越限即抑制，保住 σ≥2 噪声零误报。被过滤候选计入 `suppressed` 并在摘要与产物中如实标注；`temporal.timeline.motion_filter`（默认 `true`）关闭后回退原行为；
- 剧本化断言（P4-8）：`scripted_check` 动作把预期动态写进脚本并做双向断言——`block_change` 期望某网格块在第 `from`–`to` 帧出现给定方向的亮度变化（基线取窗口前至多 30 帧），窗口内该变化必须出现（否则 `script_missing`）、窗口外同幅度变化不得出现（否则 `script_unexpected`）；`probe` 期望在第 `at` 帧探针某点分路径数值等于 `equals±tolerance`（否则 `script_mismatch`）；步进复用 CDP 文档加载前接管 rAF 的虚拟帧机制，探针在精确帧号读取，异常最高只进需复核、不占风险预算；证据写入 `scenes/<scene>/scripted.json`（schema `eyguard.scripted/1`）；
- 引擎探针：页面内 `window.__EYEGUARD_PROBE__` 或 HTTP 端点按需采集游戏状态快照；`probe` 动作落盘快照，`type: probe` 检查项对快照做断言，`probe_series` 动作（P4-5）按点分路径做数值序列采样与抖动断言；
- 引擎探针桥：`engine.kind` 支持 `unity` / `unreal` / `godot` / `cocos` / `three` / `phaser` / `pixi`（含 `ue5`、`unity3d`、`three.js` 等别名）与 `custom`；随仓库提供各引擎的桥包、统一契约 `eyeguard.probe-bridge/1` 与 `custom` 兜底，快照标记 `eyeguard_bridge` 缺失只提示、契约或引擎归属不一致会阻断探针动作，`eyeguard engines [kind]` 与 MCP `list_adapters` 可查看接入方式与桥文件；
- 2D 网格游历：`traverse` 动作按随机或脚本路径驱动键盘走格子，检测卡死、走进墙里、走出地图与路径点不可达，证据截图与覆盖率自动落盘；
- 3D 探针断言：对相机、骨骼挂载、材质加载、节点可见与动画状态做确定性校验；
- 3D 导航网格游历：沿探针暴露的导航节点图用 WASD 逐节点行走，检测卡住、偏离网格、坠落、出界与路径节点不可达，支持随机游历与节点脚本路径，证据截图与节点覆盖率自动落盘；
- 3D VLM 目标驱动游历：带截图让模型在导航节点中选择下一个目标或结束探索，导航网格负责节点校验、最短路规划与逐步行走；无效节点与不连通目标只进需复核，卡住/偏离/坠落仍阻断；每次决策落盘截图、思考、路线、hop 数、token 与成本；
- 库适配器：执行测试命令并读取结构化 JSON 报告，自动检查退出码与报告可解析，陈旧报告会被判为旧产物；
- 性能适配器：HTTP 并发压测、WebSocket 往返压测（每条采样独立握手，可发送一条文本消息并等待首帧）、MQTT 3.1.1 发布（QoS 0/1，每条采样独立 CONNECT→PUBLISH→DISCONNECT）与 gRPC 一元/服务端流式调用（按本地 `.proto` 编解码，校验 `grpc-status`），输出 p50/p95/p99、吞吐、错误率、逐秒窗口与可选指标端点，未标记隔离时结论最高只到需复核；
- 性能基线治理：`perf.baseline.enabled=true` 时每次压测与人工批准的基线按 `tolerance_pct` / `min_delta_ms` 比较 p95/p99 与错误率；缺基线、回退或 `perf.isolated` 与基线记录不一致只降到需复核，不直接阻断；批准会归档旧基线并追加审批记录；
- 成本与缓存治理：`gate.risk_budget.max_cost_usd` 在成本可核对时超限直接阻断，配置上限但存在未计价调用时同样失败关闭；结果、报告与控制台按来源（视觉/界面评审/探索/混沌/因果/VLM）汇总；未设置上限时未计价只如实标记而不估算；`vision.cache.max_entries` 限制缓存目录条目数，超出按最久未修改清理；
- 嵌入式适配器：TCP 文本行帧仿真、串口/CAN 外部桥接与硬件在环（HIL）；串口/CAN 由用户提供的桥接进程把设备 I/O 转成 stdin/stdout 文本行（设备名与波特率经环境变量传入，EyeGuard 不直接打开设备）；HIL 通过外部夹具 HTTP 接口执行掉电恢复与固件烧录/回滚，恢复后发送验证帧并统计 RTT min/p50/p95/max/抖动；纯日志模式只作证据、最高只到需复核；
- 跨系统因果假设：从本次运行抽取确定性证据包，按页面↔网络、页面↔断言、接口↔契约、命令↔文件、压测↔指标、设备↔夹具、探针↔画面、桌面↔断言八类接缝交给模型提出因果假设；编造证据、只覆盖单一系统、缺少因果说明或重复的候选一律拒绝，有据假设与生成异常只进需复核、绝不直接阻断；
- 基线影响分析与治理：批准前预览将替换什么（旧审批人、旧图哈希、像素差异、历史版本、审批次数、漂移状态），运行时按 `meta.json` 的 sha256 校验基线是否被外部改动；最近连续多次差异接近阈值时提示漂移治理，连续次数达到 `baseline.drift_alert_runs` 的 `alert` 会把场景升级为需复核，`baseline` 审计全项目基线、缺失/损坏与孤儿目录；
- 跨运行趋势报告：聚合同一项目最近 N 次运行的三态分布、问题数、差异超阈值、性能 p95、新增 Bug、因果成本与场景热点，给出较上次的升降方向、连续阻断/重复阻断/性能回退/成本上涨等治理提示，并落盘 JSON / Markdown（schema `eyeguard.trend/1`）；趋势只读聚合，不改变任何单次运行的三态结论；
- 跨项目探索策略迁移：自主探索结束后按固定语义词表把动作目标与动作组合聚合为策略档案（只含计数与语义关键词，不保存 selector、URL、截图、输入值或原始控件文本）；启用后从同配置目录的其它项目档案中按适配器、类型、样本量与新鲜度筛选，生成有上限的迁移提示注入决策提示词，写入 `explore/strategy.json`；提示只作启发式参考，不改变三态结论，selector 仍必须来自当前快照；支持 `strategy` 命令导出/导入（严格校验并清洗未知字段）与 MCP 只读预览；
- 跨运行适配器差异：API 响应、CLI 执行与 TCP 协议帧按「场景 + 动作名 + 出现序号」对比上一次同项目、同类型运行，输出 `adapter-diffs.json`（schema `eyeguard.adapter-diff/1`）与 Markdown/HTML/控制台/CLI/MCP 摘要；JSON 递归比较、文本按行比较，敏感字段与令牌脱敏，已脱敏敏感值通过 SHA-256 变更指纹保留变化检测且不保存原值，差异有数量/深度/节点上限；只作人工复核信息，不建立基线、不改变三态结论；
- 多适配器联合场景：`joint.enabled=true` 时按 `joint.scenarios[].channels` 顺序执行 2~10 个通道（至少两种适配器），前序通道用 `extracts` 提取变量，后续场景与联合检查用 `{{name}}` 引用；联合检查在同一上下文读取 `channels` / `variables` / `scene()`，只支持 deterministic / protocol / metric 且必须带 `expr`；敏感提取在结果、报告、`joint.json` 与 MCP 中显示为 `<已脱敏>`，联合场景结论与通道结论共同进入整体三态；
- 项目安全审查：`standard` 默认保持辅助审查；`release` 发布预设强制启用安全、失败闭合、全部场景覆盖、零风险预算、容器/IaC 与 OSV/Trivy/Semgrep/Gitleaks 外置扫描；支持例外治理、SARIF/JSON/SBOM 产物、安全容器与证据脱敏，扫描通过不代表没有漏洞；
- MCP 工具：`run_check` / `run_explore` / `run_security_review` / `triage_review` / `get_report` / `approve_baseline` / `approve_perf_baseline` / `baseline_impact` / `list_baselines` / `list_projects` / `list_adapters` / `list_bug_history` / `list_causal_hypotheses` / `get_trend` / `get_strategy`。

`eyeguard adapters` 与 MCP `list_adapters` 会列出全部适配器的输入类型、能力、限制、能力成熟度、判定可靠性与人工介入点。九类适配器均已可用；桌面适配器支持 Windows UIA 与 Linux X11 AT-SPI（macOS 明确不支持；Windows 仍用 PrintWindow，未接入 WGC 60fps），支持窗口/控件晚出现的重试、控件枚举轮询与逐次尝试诊断，桌面自主探索与桌面录屏均已可用（基于 UIA/AT-SPI 与后台窗口帧采集，能力边界见适配器声明），嵌入式 HIL 已可用（需要外部夹具提供 `POST /power` 与 `POST /firmware`）。录屏需要 ffmpeg（PATH、Playwright 缓存或 `record.ffmpeg_path` 三选一），找不到时只降级为需复核，不会崩溃。

能力成熟度是「已声明」而非「已保证」，深度评分只对 stable 计分（`docs/depth-backlog.md` 第 2 节）：

| 成熟度 | 适配器 | 含义 |
| --- | --- | --- |
| `stable` | `web`、`api`、`cli`、`library` | 有真实环境验收与契约测试，结论可作为发布门禁依据 |
| `beta` | `desktop`（Windows UIA）、`perf`、`embedded`（TCP 仿真） | 主链路可用，环境差异/资源争抢可能影响稳定性，结论需人工复核 |
| `experimental` | `game2d`、`game3d`、桌面 Linux 分支、HIL、VLM/混沌、真实引擎桥 | 能力已交付但缺稳定环境或外部依赖，不计入深度分；报告中显式标注 |

---

## 1. 快速上手

本目录已带便携 Node（`.tools/node`），不需要另装 Node。

### 1.1 跑演示站点（P0 闭环）

```bat
.\eyeguard.cmd run demo-site --config examples\demo-site\eyeguard.yaml --scene home
```

首次运行结果固定是 **需复核**：截图已生成，但基线还没被人工批准。

按控制台提示批准基线（把 `<run_id>` 换成上一条输出里的运行 ID）：

```bat
.\eyeguard.cmd approve <run_id> home --config examples\demo-site\eyeguard.yaml
```

再跑一次：

```bat
.\eyeguard.cmd run demo-site --config examples\demo-site\eyeguard.yaml --scene home
```

结果应为 **可发布**，像素差异 0%。报告在 `examples\demo-site\.eyeguard\runs\<run_id>\report.html`。

### 1.2 验证“改颜色能报差异”

把 [styles.css:7](examples/demo-site/styles.css#L7) 的 `--accent: #2f6f5e;` 改成 `--accent: #b45309;`，再跑一次 `home`。结果会变成 **需复核**，差异约 0.6%（阈值 0.1%），报告里有并排的基线图、当前图、差异图。

### 1.3 验证四条阻断路径

```bat
.\eyeguard.cmd run demo-selftest --config examples\demo-site\eyeguard.selftest.yaml
```

四个场景分别验证：控制台报错、资源 404、无法编译的检查项、unknown 检查项（`allow_unknown: false`）。四个都应为 **阻断**，退出码 2。

### 1.4 接入真实视觉模型

在 `eyeguard.yaml` 里启用 `vision`，至少配两个 OpenAI 兼容的提供商（可以是同一家的两个模型，也可以两家）：

```yaml
vision:
  enabled: true
  only_on_diff: true
  require_agreement: true
  cache:
    enabled: true
    dir: .eyeguard/cache/vision
  providers:
    - name: provider-a
      kind: openai-compatible
      model: openai/gpt-4o-mini
      base_url: https://openrouter.ai/api/v1
      api_key_env: OPENROUTER_API_KEY
      timeout_ms: 60000
      max_tokens: 1200
      temperature: 0
      pricing:                    # 可选；不写则只统计 token，不算钱
        input_per_million: 0.15
        output_per_million: 0.6
    - name: provider-b
      kind: openai-compatible
      model: <第二个视觉模型>
      base_url: https://<兼容端点>/v1
      api_key_env: VISION_API_KEY_B
```

API Key 只从环境变量读取，不写进配置文件。然后把检查项写成 `type: vision`：

```yaml
checks:
  - type: vision
    text: "主按钮完整可见，没有重叠或溢出"
```

### 1.5 跑自主探索演示（P2-A / P2-H）

演示站点自带一个本地 mock 决策服务，**不需要真实模型 API Key、不产生费用**。桌面应用的自主探索演示见 1.12。

开两个终端，分别启动 mock 决策服务与探索：

```bat
node scripts\mock-explorer-server.mjs
.\eyeguard.cmd explore explorer-site --config examples\explorer-site\eyeguard.yaml
```

默认模式会走完“首页 → 商品列表 → 商品详情 → 加入购物车 → 购物车 → 结算页”，结果应为 **可发布**。报告在 `examples\explorer-site\.eyeguard\runs\<run_id>\report.html`，里面有状态图、每步前后截图、动作轨迹与 Bug 单。

切换 mock 场景可以看不同结论：

| mock 模式 | 触发方式 | 预期结论 |
| --- | --- | --- |
| `happy` | 默认 | 可发布 |
| `dead` | 点一次无反应的“分享小店”按钮 | 需复核（死按钮 Bug 单，可复现） |
| `console` | 结算页提交订单触发控制台错误 | 阻断 |
| `overflow` | 购物车页面出现横向溢出 | 阻断（不变式违反） |
| `visual` | 首页出现视觉缺陷 | 需复核（视觉类只做证据登记，不重放） |
| `chaos` | 探索立即结束，交给混沌策略 | 需复核（配合 1.6 的混沌配置） |

切换方式（两个命令要分开执行，`<mode>` 换成上表第一列）：

```bat
curl -X POST http://127.0.0.1:5201/control -H "content-type: application/json" -d "{\"mode\":\"dead\"}"
.\eyeguard.cmd explore explorer-site --config examples\explorer-site\eyeguard.yaml
```

> 真实项目把 `explorer.provider` 换成兼容 OpenAI 协议的模型即可；探索会产生真实的 token 费用，建议先设 `budget.max_tokens`。

### 1.6 跑混沌探索演示（P2-B）

演示站点首页有一个“领取优惠券”按钮：领券回调延迟 180ms，且没有进行中锁。快速双击会重复计数，违反“每人限领 1 张”的不变式。

先启动 mock 决策服务（若已启动则复用），把 mock 切到 `chaos` 模式，再用混沌配置运行：

```bat
curl -X POST http://127.0.0.1:5201/control -H "content-type: application/json" -d "{\"mode\":\"chaos\"}"
.\eyeguard.cmd explore explorer-site --config examples\explorer-site\eyeguard.chaos.yaml
```

预期结果 **需复核**（退出码 1），控制台与报告会给出：

- 5 个混沌实验：快速双击、开合切换、接缝探测、混沌模式、LLM 假设；
- 1 个混沌发现：`invariant_failed`，违反 `coupon-count <= 1`；
- 1 个可复现 Bug 单，最小步骤为 **双击 #btn-coupon**；
- 混沌状态 `ran`，默认预算 20 个动作、3 分钟、60000 tokens；
- 产物 `explore/chaos-traces.json` 与 `explore/chaos/*.png`。

混沌发现即使严重度为 high，也**只进入需复核，不会单独阻断**；真正阻断仍由确定性断言、控制台/网络错误、不变式与门禁负责。

### 1.7 跑 Critic 界面评审演示（P2-C）

演示站点带一个故意做坏的页面 `critic.html`：按钮重叠、元素横向溢出、文字对比度不足、相邻按钮间距过窄。用本地 mock 视觉服务即可跑通：

```bat
node scripts\mock-vision-server.mjs
.\eyeguard.cmd run demo-critic --config examples\demo-site\eyeguard.critic.yaml
```

预期结果 **需复核**（退出码 1），控制台与报告会给出：

- 规则层发现 4 类问题（overlap / overflow / contrast / spacing），其中溢出与低对比度为 high；
- 两个 mock 模型各打 4/4，但不会因此判可发布；
- `critic.json` 汇总本次评审，`scenes/critic/critic.json` 保存单场景明细；
- 报告新增「布局与美观评审」章节。

把同一配置的场景换成 `home`（或直接看 1.1）可以验证干净页面**没有规则误报**。Critic 的低分、评分冲突和问题最多只把结论升级为**需复核**，不会绕过确定性检查去阻断。

### 1.8 跑录屏与帧间检查演示（P2-D）

演示站点带一个 `temporal.html`：页面加载约半秒后整屏闪白 200ms，稳定截图看不出问题，只有连续帧能抓到。配置已开启录屏与 `frames` 动作：

```bat
.\eyeguard.cmd run demo-temporal --config examples\demo-site\eyeguard.temporal.yaml
```

预期结果 **需复核**（退出码 1）：

- 场景录屏保存为 `scenes/<scene>/video.webm`，并抽出 3 张关键帧；
- `frames` 动作连采 4 帧，检测到闪白与相邻帧突变，最高只进需复核；
- 产物 `scenes/<scene>/temporal.json`，报告新增「录屏与帧间检查」章节；
- 静态页面连采帧应得到 0 个异常，不会把正常页面误报成需复核。

ffmpeg 会自动从 PATH 或 Playwright 缓存查找；也可以设置 `record.ffmpeg_path`。缺失时录屏标记失败并升级为需复核，运行本身不会中断。

采样窗口很窄或机器较慢时，可用 `?flash_start=800&flash_ms=200&flash_repeat_ms=400` 让闪白周期重复，避免首帧耗时过长而错过一次性闪白。

### 1.9 跑引擎探针与 2D 游历演示（P2-E）

演示站点 `examples/game2d-site` 是一个 6×4 网格的 Canvas 小游戏，角色用方向键移动，并通过 `window.__EYEGUARD_PROBE__` 暴露角色坐标、步数与地图可行走格：

```bat
.\eyeguard.cmd run game2d-demo --config examples\game2d-site\eyeguard.yaml --scene random-walk
```

预期结果 **可发布**：

- `traverse` 随机走 30 步，游历产物 `scenes/random-walk/traverse.json`，含步数、访问格子与覆盖率；
- `probe` 落盘 `scenes/random-walk/probes/final.json`（schema `eyeguard.probe/1`）；
- `type: probe` 检查项对快照断言“角色在可行走格上”“坐标不越界”，与确定性检查一起计入结论；
- 报告新增「引擎探针与 2D 游历」章节。

脚本路径游历：

```bat
.\eyeguard.cmd run game2d-demo --config examples\game2d-site\eyeguard.yaml --scene path-route
```

用 URL 参数注入 bug 可以看三种阻断路径（把场景 actions 里的 `goto: /` 改成 `goto: /?bug=...`）：

| bug | 触发方式 | 预期发现 |
| --- | --- | --- |
| `stuck` | 方向键完全无响应 | `stuck`（角色原地不动），证据截图 `traverse/evidence-*.png` |
| `wall` | 可走进墙里 | `inside_wall`（角色坐标落在不可行走格） |
| `oob` | 第一次移动后瞬移出地图 | `out_of_map`（坐标超出 6×4 地图） |

三种都是高严重度，结论 **阻断**（退出码 2）。改完 `goto` 后重跑对应场景即可复现。

探针也支持 HTTP 端点：配置 `engine.probe_endpoint` 后改用请求采集（优先级高于页面表达式），适合非浏览器或跨进程引擎。本地演示可先启动 `node scripts\mock-probe-server.mjs`（端口 5203）再跑 `examples\game2d-site\eyeguard.endpoint.yaml`。引擎专属桥包与接入方式见 1.21；快照中的 `eyeguard_bridge` 标记会进入探针产物、报告与控制台桥摘要。

### 1.10 跑 API 接口验收演示（P0 适配器）

演示服务在 `examples/api-demo`，自带商品目录、下单、删除与参数校验接口，并支持通过 `bug=error` / `bug=shape` / `bug=slow` 注入故障：

```bat
.\eyeguard.cmd adapters
.\eyeguard.cmd run api-demo --config examples\api-demo\eyeguard.yaml
```

预期结果 **可发布**：

- 4 个场景（目录、下单、删除幂等、参数校验）共 8 次请求；
- 4 个 `protocol` 检查（状态码、响应头、Location、错误体）与 2 个 `metric` 检查（p95 延迟）；
- 请求证据落在 `scenes/<scene>/requests/NN-<name>.json`，**不保存请求头**，避免 API Key 之类的秘密进入产物；
- 报告显示适配器声明、判定可靠性与人工介入点。

故障与人工项演示（都应是 **阻断**，退出码 2）：

```bat
.\eyeguard.cmd run api-demo-bug --config examples\api-demo\eyeguard.bug.yaml
```

人工主观项演示（结论仍为 **可发布**，主观项单列，不参与自动结论）：

```bat
.\eyeguard.cmd run api-demo-review --config examples\api-demo\eyeguard.review.yaml
```

### 1.11 跑 CLI 命令验收演示（P0 适配器）

演示工具 `examples/cli-demo/tools/task-cli.mjs` 提供 reset/add/list/done 子命令，数据写入 `data/tasks.json`：

```bat
.\eyeguard.cmd run cli-demo --config examples\cli-demo\eyeguard.yaml
```

预期结果 **可发布**：

- `task-lifecycle` 场景验证退出码、文件变更、幂等（重复完成不再写文件）；
- `failure-contract` 场景验证未知命令退出码 2 与 stderr 契约；
- 执行证据落在 `scenes/<scene>/execs/NN-<name>.json`，只记录环境变量**键名**，不记录值；
- 报告显示 CLI 适配器的判定可靠性为「中」，并列出人工介入点。

假成功与人工项演示：

```bat
.\eyeguard.cmd run cli-demo-bug --config examples\cli-demo\eyeguard.bug.yaml
.\eyeguard.cmd run cli-demo-review --config examples\cli-demo\eyeguard.review.yaml
```

`eyeguard.bug.yaml` 里的工具会打印“创建成功”但不落盘，stdout 断言通过、文件变更断言失败，结论 **阻断**；`review.yaml` 则用于展示人工主观项单列。

### 1.12 跑桌面应用验收演示（P1 适配器 / P2-H 探索 / P2-I 录屏）

演示应用 `examples/desktop-demo/app.ps1` 是一个 WinForms 窗口（标题 `火眼桌面验收演示`），包含输入框 `nameBox`、保存按钮 `saveButton`、报错按钮 `errorButton` 与状态标签，保存时写入 `demo.log`。窗口默认完全透明且不抢焦点（`WS_EX_NOACTIVATE` + `Opacity=0`），截图走窗口句柄渲染，不会遮挡或打断正在使用电脑的人。**仅支持 Windows**，依赖系统自带的 Windows PowerShell 5.1 与 UI Automation，不需要安装额外依赖：

```bat
.\eyeguard.cmd run desktop-demo --config examples\desktop-demo\eyeguard.yaml
```

预期结果 **可发布**：

- `desktop` 适配器采集窗口截图、窗口尺寸、进程存活/响应、13 个控件的名称/类型/边界/启用状态与日志；截图优先按窗口句柄直接渲染窗口自身内容（被其他窗口遮挡也能拿到自身画面），失败时才回退屏幕抓取；
- `fill: { selector: nameBox }` 与 `click: saveButton` 按控件名操作，动作记录包含 `value` / `invoke` 方式；
- 确定性断言可使用 `window`、`process`、`control('nameBox')`、`controlExists()`、`controlsOfType()`、`windowSize()`、`alive()`、`noCrash()`、`logText()`、`logHasError()`；
- 证据落在 `scenes/保存流程/desktop.json`（schema `eyeguard.desktop/2`）、`desktop-*.json` 动作快照与 `initial/saved/final/current.png`；
- 报告新增「桌面窗口与控件树」章节，列出进程、窗口边界与控件表。

故障注入演示（两个场景都应 **阻断**，退出码 2）：

```bat
.\eyeguard.cmd run desktop-demo-bug --config examples\desktop-demo\eyeguard.bug.yaml
```

`错误日志` 场景点击 `errorButton` 后断言 `!logHasError()` 失败（日志写入“错误：保存失败（演示）”，`logHasError()` 同时识别中英文错误关键字）；`缺失控件` 场景断言不存在的 `missingButton` 被检出。桌面原生窗口存在光标闪烁等渲染噪声，示例把 `diff.pixel_threshold` 设为 0.5%；实际项目请按窗口动态区域配置基线阈值或忽略区域。

桌面链路稳定性演示（P3-F）使用 `late-app.ps1`，覆盖两种低内存/冷启动常见的晚就绪场景：

```bat
REM 窗口晚出现：进程先启动，4 秒后才创建窗口，首次窗口查找失败后自动重试
.\eyeguard.cmd run desktop-late-demo --config examples\desktop-demo\eyeguard.late.yaml

REM 控件晚加载：窗口立即可见，lateButton 在 1.6 秒后才加入控件树，按控件超时轮询
.\eyeguard.cmd run desktop-late-control-demo --config examples\desktop-demo\eyeguard.late-control.yaml
```

两个演示都应 **可发布**。产物除了常规截图与 `desktop.json`（schema `eyeguard.desktop/2`，含聚合 `attempts`）外，每次助手调用还会落盘 `desktop-*-attempts.json`（schema `eyeguard.desktop-attempts/1`），记录每次尝试的 `action` / `attempt` / `ok` / `durationMs` / `code` / `error`；报告与 HTML 会显示“重试：第 1 次 window_not_found…，后续尝试成功”。`desktop.retries` 只增加额外尝试次数（0~3）；点击、填写与按键仅在窗口或控件未找到时重试，助手超时后不会重复输入，避免副作用；只读的快照/截图允许在超时后重试。

桌面场景录屏演示（P2-I）：

```bat
.\eyeguard.cmd run desktop-record-demo --config examples\desktop-demo\eyeguard.record.yaml
```

预期结果 **可发布**，并额外生成 `scenes/保存流程录屏/video.webm` 与 3 张 `keyframes/key-*.jpg`。桌面录屏由后台 PowerShell 进程约每 250ms 抓取一次窗口，优先直接渲染窗口自身内容，失败才回退屏幕可见区域；场景结束后把 JPEG 帧交给 ffmpeg 合成 VP9 WebM；最长录制 600 帧（约 150 秒）。抓取结果写入 `record-meta.json` 的 `window_frames`（直接抓窗口的帧数），便于区分抓取方式；找不到 ffmpeg 或录屏启动失败只会把结论降为 **需复核**，不会中断场景执行。

桌面自主探索演示（P2-H）使用 `examples/desktop-demo/explore-app.ps1`：窗口标题 `火眼桌面探索演示`，包含输入框 `nameBox`、会写日志的 `saveButton`、**没有任何事件处理的 `deadButton`**、会写错误日志的 `errorButton` 与状态标签。窗口同样默认完全透明且不抢焦点。仍然只需要 Windows PowerShell 5.1 与 UI Automation。开两个终端，先启动 5208 端口的 mock 决策服务：

```bat
set MOCK_EXPLORER_PORT=5208
node scripts\mock-explorer-server.mjs
```

另一个终端运行：

```bat
.\eyeguard.cmd explore desktop-explore-demo --config examples\desktop-demo\eyeguard.explore.yaml
```

预期结果 **需复核**（退出码 1）：决策服务按“填写 `nameBox` → 点击 `saveButton` → 点击 `deadButton` → 结束”走 4 步；`saveButton` 成功后状态标签变化，`deadButton` 点击后窗口标题与控件树都不变，被记为 `dead_control`（中严重度、自主发现），同时 mock 返回一条 `visual_issue`（仅证据登记）。桌面探索不生成自动复现 Bug 单，因此结论最高只到需复核；确定性日志/进程异常才会阻断。示例已开启 `record_video: true`，探索结束后会多出 `explore/recording/video.webm` 与关键帧；缺少 ffmpeg 时探索仍会完成，结论因录屏失败降为需复核。

- 产物在 `examples\desktop-demo\.eyeguard\runs\<run_id>\explore\`：`state-graph.json`（schema `eyeguard.explore-graph/1`，`adapter: desktop`）、`action-traces.json`（`eyeguard.explore-traces/1`）、`findings.json`、`steps/step-NNN-before/after.png`、`recording/video.webm`、`recording/keyframes/` 与 `desktop-helper.ps1`；
- 报告用「窗口」代替 URL、用「控件树」代替 DOM，并在探索区标注「桌面应用（UI Automation）」；
- 日志错误演示：把 mock 切换到 `desktop-error` 模式后重跑（`curl -X POST http://127.0.0.1:5208/control -H "content-type: application/json" -d "{\"mode\":\"desktop-error\"}"`），`errorButton` 写入的 `ERROR` 会成为确定性高严重度发现，结论 **阻断**（退出码 2）；
- 找不到窗口的失败路径可用 `examples\desktop-demo\eyeguard.explore-bad.yaml`，会快速返回 **阻断** 并记录 `app_unreachable`，不会卡满超时。

桌面探索当前边界：不支持混沌探索、组合动作与不变式；这些字段在加载配置时直接拒绝。录屏已支持（场景与探索）。控件必须能被 UI Automation 发现且有非空名称；纯视觉反馈（颜色、对齐、动画）无法自动判定，只会作为模型发现登记。

### 1.12.1 Linux AT-SPI 桌面适配（OPT-L4-2 部分）

同一套 `type: desktop` 配置在 Linux 上走 AT-SPI 分支：`desktop.ts` 检测平台后写出 `desktop-helper.py`，用 `pyatspi` 枚举控件、`AtkEditableText` 填写、`xdotool` 点击/按键、`scrot` 截图；`window_title`、`process_name`、`control_name`、`desktop.retries` / `control_timeout_ms` 与 Windows 语义一致。它只覆盖 X11 + AT-SPI；Wayland 原生、macOS AXUIElement 与 Windows Graphics Capture 不在本分支。

在 WSL2 Alpine（`EyeGuard-Container`）中已做真实 AT-SPI 验收：

```bat
npm run setup:desktop-linux
npm run acceptance:desktop-linux
```

`acceptance:desktop-linux` 启动 Xvfb、session DBus、`org.a11y.Bus` 与一个 GTK3 演示窗口，直接调用 `ensureDesktopHelper` / `snapshot` / `fill` / `click` / `screenshot`，断言控件树、EditableText 填写、点击后标题变化与 PNG 截图，当前 **11/11**。它不替代 Windows UIA 验收，也不代表 Wayland/macOS 已支持。

边界：Windows 仍使用 PrintWindow（约 15fps），未接入 WGC 60fps；macOS 明确不支持；Linux 只验证 X11/AT-SPI，Wayland 原生无障碍树未验证。因此 OPT-L4-2 只完成了 Linux 适配部分，WGC 与 macOS 仍保持阻塞/明确不支持。

### 1.13 跑 2D/3D 游戏适配器演示（P1 适配器 / P2-G 游历）

`examples/game3d-site` 是一个纯 Canvas 伪 3D 场景，通过 `window.__EYEGUARD_PROBE__` 暴露相机、骨骼、材质、角色与渲染字段，契约与 Three.js / Babylon.js 项目一致：

```bat
.\eyeguard.cmd run game3d-demo --config examples\game3d-site\eyeguard.yaml
```

预期结果 **可发布**：4 个引擎探针检查（`camera.valid/visible`、`skeleton.mounted/missing`、`materials.status/missing`、`player.visible`）全部通过，探针快照落在 `scenes/smoke-3d/probes/final.json`，未配置游历时报告章节为「引擎探针」。

三个故障注入场景（都应 **阻断**，退出码 2）：

```bat
.\eyeguard.cmd run game3d-demo-bug --config examples\game3d-site\eyeguard.bug.yaml
```

| bug 参数 | 注入效果 | 预期失败断言 |
| --- | --- | --- |
| `?bug=bone` | 右臂缺失、骨骼未挂载 | `skeleton.mounted === true && skeleton.missing.length === 0` |
| `?bug=material` | 装饰材质缺失、项圈/护甲变洋红线框 | `materials.status === 'ready' && materials.missing.length === 0` |
| `?bug=camera` | 相机位置与 fov 非法、画面丢失 | `camera.valid === true && camera.visible === true` |

P2-G 导航网格游历成功演示（`examples/game3d-site/eyeguard.navmesh.yaml`）：

```bat
.\eyeguard.cmd run game3d-navmesh --config examples\game3d-site\eyeguard.navmesh.yaml
```

预期结果 **可发布**：5 个探针检查通过；`random-walk` 随机游历 12 步，`path-ring` 沿 `ring` 节点路径走 6 步，两场景覆盖 100% 导航节点；逐步截图落在 `scenes/<scene>/traverse/`，游历产物为 `scenes/<scene>/traverse-1.json`（schema `eyeguard.traverse/2`，含节点坐标、边、通道宽度、到达半径与地面高度），报告章节为「引擎探针与 3D 游历」。

导航网格故障演示（`.navmesh-bug.yaml`，三个场景都应 **阻断**，退出码 2）：

```bat
.\eyeguard.cmd run game3d-navmesh-bug --config examples\game3d-site\eyeguard.navmesh-bug.yaml
```

| bug 参数 | 注入效果 | 预期发现 |
| --- | --- | --- |
| `?bug=navmesh-wall` | `x > 1.5` 且 `z <= 0` 时 z 方向被墙挡住 | `stuck`：从 n2 无法推进到 n3 |
| `?bug=navmesh-hole` | n1 附近地面塌陷，角色 y 持续下降 | `fell_out`：低于地面超过 `fall_threshold` |
| `?bug=navmesh-off` | 出生点 (0.8, 0.8) 远离导航边 | `off_navmesh`：起始位置偏离超过通道半宽 |

`type: game2d` 与 `type: game3d` 行为一致地复用浏览器通道，但游历契约不同：2D 用 `tiles.walkable` + 整数 `player.col/row` 与 `script_paths[].waypoints`；3D 用 `navmesh.nodes/edges` + 浮点 `player.x/y/z` 与 `script_paths[].nodes`。混用字段会在加载配置时被明确拒绝，不会静默降级：

```bat
.\eyeguard.cmd run game2d-type-demo --config examples\game2d-site\eyeguard.game2d.yaml
```

该配置把 P2-E 的 2D 演示切换为 `type: game2d`，脚本路径 7 步走完，断言与 `type: web` 时一致。

### 1.14 跑库 / 性能 / 嵌入式适配器演示（P2-F）

三个演示都是自包含的本地项目，不需要外部服务。

**库适配器**（`examples/library-demo`）：`test-runner.mjs`运行单元、属性、模糊与差分测试并写出 `reports/library-report.json`；启用安全沙箱时改写 `EYEGUARD_LIBRARY_REPORT_PATH` 指向的 `/output/...`，不会修改只读源码目录：

```bat
.\eyeguard.cmd run library-demo --config examples\library-demo\eyeguard.yaml
```

预期结果 **可发布**：退出码为 0、JSON 报告可解析，`report.failed === 0`、属性/模糊/差分全部通过、基准吞吐高于 10000 ops/s；证据落在 `scenes/test-suite/library/01-suite.json`（schema `eyeguard.library-run/1`）。故障与旧报告演示：

```bat
.\eyeguard.cmd run library-demo-bug --config examples\library-demo\eyeguard.bug.yaml
.\eyeguard.cmd run library-demo-noreport --config examples\library-demo\eyeguard.noreport.yaml
```

`bug.yaml` 注入失败用例后退出码非 0，结论 **阻断**；`noreport.yaml` 的测试命令不写报告，若目录里残留上一次的报告，会被 mtime 检查识别为“报告文件早于本次运行，可能是旧产物”，同样 **阻断**，不会拿旧报告冒充新结果。

**性能适配器**（`examples/perf-demo`）：本地 HTTP 服务提供 `/`、`/slow`、`/ws` 与 `/metrics`，配置在隔离环境标记 `perf.isolated: true` 后跑两轮压测（快接口与慢接口）：

```bat
.\eyeguard.cmd run perf-demo --config examples\perf-demo\eyeguard.yaml
```

预期结果 **可发布**：报告 p50/p95/p99、吞吐、错误率与逐秒窗口，指标端点采集到请求计数；证据落在 `scenes/<scene>/perf/NN-<name>.json`（schema `eyeguard.perf-load/1`）。同一服务的 WebSocket 演示（`perf.transport: websocket`）为每条采样建立独立连接、发送 `{"ping":1}` 并等待回显：

```bat
.\eyeguard.cmd run perf-demo-ws --config examples\perf-demo\eyeguard.ws.yaml
```

预期同样 **可发布**：`transport: websocket`、`request.url` 为 `ws://.../ws`、`websocket.reply_bytes > 0`，指标端点记录 `wsConnections` / `wsMessages`；连接失败会进入阻断并在原因里给出首个 WebSocket 错误，不会静默通过。同一目录还提供 MQTT 与 gRPC 演示：

```bat
.\eyeguard.cmd run perf-demo-mqtt --config examples\perf-demo\eyeguard.mqtt.yaml
.\eyeguard.cmd run perf-demo-grpc --config examples\perf-demo\eyeguard.grpc.yaml
```

MQTT 演示由 `mqtt-server.mjs` 同时提供 HTTP `/metrics` 与本地 broker，每条采样独立连接并在 QoS 1 下等待 PUBACK；证据含 `mqtt.topic` / `qos` / `message_bytes` / `reply_bytes`，`request.url` 为 `mqtt://.../<topic>`。gRPC 演示由 `grpc-server.mjs` 提供 h2c 服务与 HTTP 指标端点，`hello.proto` 定义 `demo.Greeter`，请求体按 proto 编码、响应按 proto 解码并保留首条响应预览；证据含 `grpc.service` / `method` / `stream` / `request_bytes` / `reply_bytes`，`request.url` 为 `grpc://.../demo.Greeter/SayHello`。CONNACK 非 0、PUBACK 缺失或包标识不匹配、gRPC 连接失败、非 0 `grpc-status`、缺少 `grpc-status` 与响应解码失败都会进入样本错误并出现在门禁原因中，不会静默通过。

同一台 `grpc-server.mjs` 还提供**二进制 gRPC 契约**演示：`grpc_contract` 模板按本地 `hello.proto` 编码请求，走真实 h2c 调用，把二进制响应解码成 JSON 后按 proto3 JSON Schema 校验输出消息（一元 `SayHello` 与服务端流式 `StreamHello` 各一条）：

```bat
.\eyeguard.cmd run grpc-contract-demo --config examples\perf-demo\eyeguard.grpc-contract.yaml
```

预期 **可发布**：一元返回 1 条、流式返回 2 条，detail 写明「二进制解码后均符合 proto3 demo.HelloReply 契约」；`min_messages` 设得比实际多、`grpc-status` 非 0、响应无法解码或连接失败都会判失败并阻断，不会静默通过。

演示失败与安全边界：

```bat
.\eyeguard.cmd run perf-demo-bug --config examples\perf-demo\eyeguard.bug.yaml
.\eyeguard.cmd run perf-demo-notisolated --config examples\perf-demo\eyeguard.notisolated.yaml
.\eyeguard.cmd run perf-demo-prod --config examples\perf-demo\eyeguard.prod.yaml
```

`bug.yaml` 把 p95 阈值设成不可能值，结论 **阻断**；`notisolated.yaml` 虽然检查全过，但结论最高只到 **需复核**，并明确写出原因；`prod.yaml` 指向非本机地址且未开 `allow_on_production`，在加载配置阶段就被拒绝，不会发出任何压测流量。

**嵌入式适配器**（`examples/embedded-demo`）：`device-sim.mjs` 提供 TCP 文本行协议，支持 `ping`、`read`、`echo` 与故意慢 300ms 的 `slow`：

```bat
.\eyeguard.cmd run embedded-demo --config examples\embedded-demo\eyeguard.yaml
```

预期结果 **可发布**：3 帧的 JSON 结构与往返时限全部通过，协议检查还包含每帧自动生成的“符合协议与时限预期”；证据落在 `scenes/protocol-session/embedded/summary.json`（schema `eyeguard.embedded/1`）与逐帧文件。故障与模式边界：

```bat
.\eyeguard.cmd run embedded-demo-bug --config examples\embedded-demo\eyeguard.bug.yaml
.\eyeguard.cmd run embedded-demo-log --config examples\embedded-demo\eyeguard.log.yaml
.\eyeguard.cmd run embedded-demo-hil --config examples\embedded-demo\eyeguard.hil.yaml
```

`bug.yaml` 给 `slow` 帧设 100ms 时限，实际约 300ms，结论 **阻断**；`log.yaml` 不建立连接、只保留日志证据，检查全过也最高只到 **需复核**。

**串口/CAN 外部桥接**（`examples/embedded-demo/serial-bridge.mjs`）演示同一套帧协议如何接到物理总线：EyeGuard 用 `embedded.transport: serial` 启动用户提供的桥接命令，只与它的 stdin/stdout 交换文本行，`device` / `baud_rate` 通过 `EYEGUARD_SERIAL_DEVICE` / `EYEGUARD_SERIAL_BAUD` 传给桥接进程：

```bat
rem 桥接仿真设备：3 帧全部通过（预期可发布）
.\eyeguard.cmd run embedded-demo-serial --config examples\embedded-demo\eyeguard.serial.yaml

rem 桥接进程永不回帧：超时阻断（不会静默通过）
.\eyeguard.cmd run embedded-demo-serial-timeout --config examples\embedded-demo\eyeguard.serial.timeout.yaml
```

真实项目把 `bridge_command` / `bridge_args` 换成 `socat`、厂商串口 SDK 或 CAN 网关客户端即可；EyeGuard 不直接打开 COM 口，也不验证物理层时序，因此串口/CAN 的真实硬件通过仍需设备台架证据，不能只凭本演示宣称完成。

**HIL 演示**使用 `hil-fixture.mjs` 管理 `device-sim.mjs` 子进程：夹具监听 5212，暴露 `POST /power`（断电 300ms 后重启并等待就绪）与 `POST /firmware`（回滚到指定版本），设备仍走 5211 的 TCP 协议：

```bat
.\eyeguard.cmd run embedded-demo-hil --config examples\embedded-demo\eyeguard.hil.yaml
```

预期结果 **可发布**：4 帧（含故意慢 300ms 的 `slow`）全部通过，掉电与固件回滚两次 HIL 控制均成功，恢复后的验证帧确认版本从 1.0.0 回滚到 0.9.0；场景证据升级为 `embedded/summary.json`（schema `eyeguard.embedded/2`）与 `embedded/hil/*.json`，时序统计记录 RTT 分位数与抖动（本机演示约 p95 319ms、抖动 317ms）。控制接口不可达会按执行错误 **阻断**；`hil` 模式若未执行任何掉电/固件动作，即使帧全过也只会得到低可靠标记并降级，不会冒充高可靠 HIL。

### 1.15 一键验收

```bat
.\eyeguard.cmd --version
npm run acceptance
```

（`npm` 需要先执行 `set PATH=%CD%\.tools\node;%PATH%`。）也可以分开跑：`npm run acceptance:p0`、`npm run acceptance:p1`、`npm run acceptance:p2a`、`npm run acceptance:p2b`、`npm run acceptance:p2c`、`npm run acceptance:p2d`、`npm run acceptance:p2e`、`npm run acceptance:adapters`、`npm run acceptance:desktop-game3d`、`npm run acceptance:p2f`、`npm run acceptance:p2g`、`npm run acceptance:p2h`、`npm run acceptance:p2i`、`npm run acceptance:p3a`、`npm run acceptance:p3b`、`npm run acceptance:p3c`、`npm run acceptance:p3d`、`npm run acceptance:p3e`、`npm run acceptance:p3f`、`npm run acceptance:p3g`、`npm run acceptance:p3h`、`npm run acceptance:p3i`、`npm run acceptance:p3j`、`npm run acceptance:p3k`、`npm run acceptance:p3l`、`npm run acceptance:p3m`、`npm run acceptance:monitor`、`npm run acceptance:governance`、`npm run acceptance:formal`、`npm run acceptance:security`、`npm run acceptance:matrix`。

`acceptance:p1` 与 `acceptance:p2c` 使用本地 mock 视觉服务（`scripts/mock-vision-server.mjs`），`acceptance:p2a` / `acceptance:p2b` / `acceptance:p2d` / `acceptance:p2h` 使用本地 mock 决策服务（`scripts/mock-explorer-server.mjs`；P2-H 端口 5208，并驱动真实 WinForms 桌面窗口），`acceptance:p2e` 使用游戏演示站点与本地 mock 探针服务（`scripts/mock-probe-server.mjs`），`acceptance:adapters` 使用 API 演示服务（端口 5204）与临时 CLI 工作目录，`acceptance:desktop-game3d` 使用 Windows UI Automation 桌面演示、3D/2D 游戏站点（端口 5206 / 5184）与 `.tmp` 临时副本，`node scripts/acceptance-desktop-notepad.mjs` 启动真实 `notepad.exe` 验证 Windows UIA 最小链路（不依赖模型/网络），`acceptance:p2f` 把库 / 性能 / 嵌入式的演示复制到 `.tmp` 后串行运行（性能 5212、嵌入式 5213），`acceptance:p3a` 使用 HIL 夹具与设备模拟器（设备 5311、夹具 5312），`acceptance:p3b` 使用探索演示站点与本地 mock 决策服务（站点 5331、决策 5332）验证跨运行 Bug 历史，`acceptance:p3c` 复用 API/CLI/性能演示与本地 mock 因果服务（主端口 5333，另用 5342/5344/5345/5346 覆盖契约漂移、无失败证据与生成异常）验证跨系统因果假设，`acceptance:p2g` 使用 3D 导航网格演示站点（端口 5206）与 `.tmp` 临时副本，`acceptance:p2i` 使用真实 WinForms 桌面窗口与本地 mock 决策服务（端口 5209）验证桌面场景与探索录屏，`acceptance:p3d` 使用本地静态基线演示站点（端口 5380）在三种页面状态下验证影响分析、漂移、损坏与审计，`acceptance:p3e` 用临时目录中的合成运行记录验证趋势聚合、CLI/MCP 与产物（无端口、无模型调用），`acceptance:p3g` 使用探索演示站点（站点 5188）与本地 mock 决策服务（决策 5221）验证策略档案、跨项目迁移提示、导出/导入清洗与 MCP 只读视图，`acceptance:p3f` 使用 `.tmp` 中的 `late-app.ps1` 与四份临时配置验证桌面窗口晚出现/控件晚加载的重试与诊断，`acceptance:p3h` 使用 `examples/joint-demo` 的本地 API+UI 服务（端口 5219）验证联合场景、模板变量、脱敏、覆盖率与 MCP，`acceptance:p3i` 使用 3D 导航网格站点（端口 5206）与本地 mock VLM（端口 5207）验证目标选择、无效/不连通目标、解析重试、撞墙阻断、成本与 MCP，`acceptance:p3j` 使用性能演示（5214/5215）与本地 mock 视觉服务（5216）验证性能基线生命周期、阻断场景审批、成本预算熔断、未配置单价的诚实标记与缓存条目上限，`acceptance:p3k` 使用本地 mock 引擎服务（5217）验证 7 种引擎桥包、HTTP 端点、Three.js 浏览器页面探针、标记策略与 CLI/MCP，`acceptance:p3l` 使用本地 HTTP 5231 与 TCP 5232 夹具验证 API/CLI/协议帧跨运行差异、脱敏、截断、证据路径与结构、损坏历史、全部移除与门禁隔离，`acceptance:security` 使用临时目录中的 clean/vulnerable 夹具与本地 HTTP 服务验证安全扫描、授权边界、动态正反例、脱敏指纹、失败闭合和门禁，`acceptance:monitor` 使用本地临时站点（5391/5392）验证目标覆盖、重复运行、Webhook、告警抑制与回归种子，`acceptance:governance` 在 `.tmp` 临时项目中验证签署、证据链绑定/篡改/缺失、角色拒绝、到期、定期复核、台账变更与审计记录（不写仓库台账、占位签名不冒充真实责任人），`acceptance:formal` 使用 `.tmp` 临时状态机配置与内置 TLA+ 模型验证死锁、非确定性、活锁、不可达、外部模型与工具链缺失（首次运行前执行 `npm run formal:setup` 下载 .tools 工具链），都不需要真实 API Key、不产生费用；真实模型连通性需要自行用 1.4 / 1.5 的配置验证。`acceptance:desktop-linux` 单独在 WSL2 Alpine 中运行，需要先执行 `npm run setup:desktop-linux`，不进入 Windows 主链的分片计数。

单测快速反馈与上面的验收分开：`npm test` 先把 `src/` 与 `test/` 编译到 `.tmp/test-build`（`tsconfig.test.json`），再跑 `node --test`。当前 **1070 个测试**，覆盖 temporal（FFT / 帧间检测 / 时序闪烁、漂移、色度、子块、噪声自适应、抑制）、security（脱敏、指纹、SARIF、版本比较、CVSS、例外与门禁）、verdict 三态矩阵、适配器 schema 判定表（23 条规则逐条触发）、适配器表达式求值与 VM 沙箱边界（W-005 四批审计）、配置加载/校验/动作/联合/安全/模板边界（W-005 config 11 批 16 个顶层测试）、基线治理/性能基线与规格审批（W-005 baseline/spec 审计）、运行编排（场景失败/超时/部分成功、启动失败、安全/规格/例外/因果降级、探索与桌面分支）、检测器包络声明、监控告警分级、不可消除项签署/证据链绑定/定期复核状态、零静默覆盖与材料性升级、形式化模型分析/生成/解析、proto3 契约映射、嵌入式串口桥接（真实子进程，覆盖环境变量、超时、非零退出与 stderr）、二进制 gRPC 契约（真实 HTTP/2 服务端，一元/服务端流式、非 0 grpc-status、解码失败与连接失败）、属性测试（proto 编解码往返、p95 分位、脱敏幂等）、适配器差异（脱敏、JSON/文本 diff、证据校验、历史运行选择、摘要序列化，以及 W-005 逐条审计 9 批边界用例）、soak 分段续跑（`--segment`/`--resume`）与 library FAT/exFAT 同秒 mtime 边界，以及 WebSocket / MQTT / gRPC 压测客户端（分别对真实 `ws` 服务端、原始 MQTT broker 与 HTTP/2 gRPC 服务端做互操作，覆盖帧长度、提前关闭、握手校验、CONNACK/PUBACK、grpc-status 与 proto 编解码往返）。覆盖率自 2026-12-12 改为**全 `src` 口径**（173 个文件，未加载按 0% 计），用 `NODE_V8_COVERAGE` + c8 采集并做 ratchet（只升不降）：单测 **71.41% / 84.52% / 80.70%**（2026-12-29 合并刷新后实测，行/分支/函数；240 文件含 E-204 新增 3 文件，1070/1070 测试，合并基线单测列 71.41%/84.52%/80.70%；2026-12-21 为 65.35% / 79.95% / 74.51%，2026-12-20 为 65.31% / 79.63% / 74.51%，2026-12-19 为 65.29% / 79.38% / 74.51%，盲审复跑 65.27% / 79.35% / 74.51%，V8 计数抖动 ≤0.03pp；仍高于 ratchet 下限 50.29% / 68.85% / 60.71%），2026-12-29 已再次对全部 63 个非 security 验收套件全量刷新合并基线（日志 `.tmp/coverage-merged-63-20261229.log`，`suites=63`、`files=240`、`measuredAt=2026-12-29T05:11:22.102Z`）得 **84.59% / 86.73% / 92.61%**（验收单独行 76.39% / 72.38% / 86.12%）；按 2026-12-28 前次 63 套件基线 84.02% / 86.69% / 91.74%：行 +0.57pp、分支 +0.04pp、函数 +0.87pp；2026-12-28 基线日志 `.tmp/coverage-merged-63-20261228-c.log`（`measuredAt=2026-12-28T12:33:03.017Z`、237 文件、合并 84.02%/86.69%/91.74%）为 E-605 完成记录。全仓总体覆盖率与深度评分 D1 的「核心 8 模块（39 文件）」覆盖率不是同一分母，报告引用时必须同时写明口径。（详见 `docs/depth-backlog.md` 与 `docs/coverage-baseline*.json`）。旧「13 个模块 ≥80%、87.13%」门禁已退役——它只覆盖约 9.4% 代码；这些模块现在作为基线中的单文件约束继续不降。CI 的 `unit` job 在 ubuntu-latest 与 windows-latest 双平台独立执行 `npm test`（单文件覆盖率 ratchet 只在录制基线的 Windows 平台执行，其他平台只校验总体覆盖率），只做纯逻辑回归，不替代全量验收、真实容器/引擎/硬件专项，也不改变三态判定口径。

组合测试单独成账：`docs/coverage-ledger.md` 登记维度、生成行数、两两/三三覆盖数、组合 ID 与未覆盖原因。`test/combination.test.ts` 用 `src/coverage/matrix.ts` 生成 **58 行覆盖 434 个合法两两元组**、**94 行覆盖 477 个高风险三元组**（三三维度显式包含 `diff`），逐行调用真实结论引擎并与独立规则表比对；每行名称带 `C-P-VERDICT-*` / `C-T-VERDICT-*` 组合 ID。约束是双向的：`uncompiled` 类型/状态、`manual`/`subjective` 必须成对出现；场景失败才会产生的 `not_run` 不当作孤立可发生状态。`npm run acceptance:matrix` 执行适配器（api/cli/library）× 结果（pass/bug）× 入口（CLI/MCP）的 12 行全组合，并新增 api+web+cli 三通道与 api+library 双通道联合场景；每行带 `C-E-*` / `C-T-JOINT-*` / `C-P-JOINT-*` 组合 ID。生成器对非法组合使用显式约束，未覆盖项在台账中说明原因，不静默丢弃。

检测器包络的机器可读清单在 `docs/detector-envelopes.json`（schema `eyeguard.claims/1`），用 `npm run claims:check` 校验：已交付检测器不得缺包络、不覆盖清单不得为空、验收套件必须真实存在、README 必须能查到每个检测器，并拒绝「万无一失」「零缺陷」等绝对声明（否定上下文不算）。采样/平台条件不足时结论必须是 `unknown`；信号幅度/频率/噪声超出校准带时统一标为 `no_claim`（不作检出承诺），清单不会把未覆盖伪装成已覆盖。

真实外部专项与上面的 mock 主链分开执行，结果不混算：

| 专项 | 命令 | 本机结果 | 边界 |
| --- | --- | --- | --- |
| 免费视觉模型 | `npm run acceptance:free-vision-real` | 2026-11-28 历史：5/5 用例、19/19 断言通过（GLM-4.6V 429，改用 `glm-4.1v-thinking-flash` 与 `nvidia/nemotron-3.5-super-vl:free`）；2026-12-23 最新复跑：3/5 用例、9/11 断言（ZHIPU `glm-4.1v-thinking-flash` 本轮返回非合法 JSON、单次探针可 pass；`glm-4.6v-flash` 仍 429；OpenRouter 实时清单 8 个免费视觉候选全部因 429/503/403/400 不可用，仅 1 路可用，双 provider 门禁如实失败，证据 `.tmp/free-vision-real-acceptance-2Lv4tW/verification.json`；历史 2026-12-19 证据 `.tmp/free-vision-real-acceptance-545Ei2/verification.json`） | 官方清单没有 `GLM-4.3`，未伪造调用；API Key 仅从环境读取；D-302 不宣称完成 |
| Godot | `npm run acceptance:godot-real` | 6/6 用例、60/60 断言通过；官方 4.7.2 原生与 Web Release、真实探针和浏览器门禁通过（2026-12-23 本机复跑同结果，证据 `.tmp/godot-real-acceptance-caMAAj/verification.json`；历史证据 `.tmp/godot-real-acceptance-szvhfo/verification.json`） | 原生端点无截图，按需复核；Web 截图门禁为 pass |
| Cocos | `npm run acceptance:cocos-real` | 3/3 用例、58/58 断言通过；官方 Creator 3.8.8 Release、真实场景资源和浏览器门禁通过（2026-12-23 本机复跑同结果，证据 `.tmp/cocos-real-acceptance-SMwvrV/verification.json`；历史证据 `.tmp/cocos-real-acceptance-Bbnqfc/verification.json`） | 官方构建退出码为 36；只认可 Web 平台 |
| Unity | `npm run acceptance:unity-real` | 8/8 不重复用例、99/99 断言通过；官方 Unity 2022.3.62f3c1 Windows/WebGL Release、真实玩家探针与浏览器门禁通过（2026-12-23 本机复跑同结果，总状态 passed，证据 `.tmp/unity-real-acceptance-eNr7P8/verification.json`；历史证据 `.tmp/unity-real-acceptance-a8z3uB/verification.json`） | 原生端点无截图，结论为 `needs_review`；WebGL 截图门禁为 `pass` |
| Unreal | `npm run acceptance:unreal-real` | 工程结构检查通过；官方 UE 5.6 工程与 BuildCookRun 入口已就绪（2026-12-19 本机复跑 1/2 用例、12/12 断言） | 无 Epic Launcher、官方引擎、UnrealBuildTool 或授权缓存，标为 `blocked_missing_official_engine`（证据 `.tmp/unreal-real-acceptance-gpWUMs/verification.json`） |
| 串口 / CAN / HIL | `npm run acceptance:hardware-real` | 设备枚举完成；仅有逻辑 COM1，无真实 USB 串口、CAN、调试探针或 HIL 台架（2026-12-19 本机复跑 1/4 通过、3 阻塞） | 长稳未运行，标为 `blocked_missing_real_hardware`（证据 `.tmp/hardware-real-acceptance-RdJLz1/verification.json`）；mock/fixture/仿真器不计入真实硬件验证 |
| WSL2 隔离压测 | `npm run acceptance:isolated-wsl` | 6 个不重复用例、73 条断言通过 | 只在隔离 WSL 中执行，不代表未隔离宿主环境 |
| Linux 桌面 AT-SPI | `npm run acceptance:desktop-linux` | 11/11 断言通过；WSL2 Alpine + Xvfb + DBus + GTK3 演示窗口，控件树、EditableText 填写、点击后标题变化与 PNG 截图均通过（2026-12-19 修复 WSL 残留 X socket/lock 后复跑 11/11） | 只验证 X11 + AT-SPI；Wayland 原生、macOS 与 Windows WGC 60fps 不在本项结论内 |
| 安全容器 | `npm run acceptance:security:containers` | 在隔离 `EyeGuard-Container` WSL2 + Docker 29.10.1 中通过；OSV 4 项、Trivy 4 项、Semgrep 1 项、Gitleaks 1 项，合计 15 项预期发现、0 个扫描错误 | 使用四类固定 digest 镜像；结果不外推为没有未知漏洞 |
| 仓库 Git 历史 | `npm run acceptance:security:repository` | 真实仓库 Git 全历史 Gitleaks 扫描通过，0 项发现 | 只覆盖已提交历史与当前规则，不等于完整供应链审计 |

### 1.16 查看基线影响与治理

批准前先用 `--dry-run` 预览这次批准会替换什么（旧审批人/时间、旧图哈希、像素差异、历史版本、审批次数、漂移状态），不会写任何文件：

```bat
.\eyeguard.cmd approve <run_id> home --config examples\demo-site\eyeguard.yaml --dry-run
```

审计当前项目的全部基线（缺失、缺少 meta、图片缺失、哈希不一致、漂移告警与孤儿目录）：

```bat
.\eyeguard.cmd baseline --config examples\demo-site\eyeguard.yaml
.\eyeguard.cmd baseline home --config examples\demo-site\eyeguard.yaml
```

首次批准后，影响分析会落到该场景的 `baseline-impact.json`，最新一份同时写到基线目录的 `impact.json`；批准记录 `approvals.jsonl` 会带上影响摘要，必要时还有 `forced: true`。

### 1.17 查看跨运行趋势

聚合当前项目最近 10 次运行（可改上限或指定项目），输出三态分布、问题数、差异超阈值、性能 p95、新增 Bug、因果成本、较上次变化与场景热点，并写入 `.eyeguard/trends/<项目>.json` / `.md`：

```bat
.\eyeguard.cmd trend --config examples\demo-site\eyeguard.yaml
.\eyeguard.cmd trend --config examples\demo-site\eyeguard.yaml --limit 20
.\eyeguard.cmd trend other-project --config eyeguard.yaml --no-write
```

`--no-write` 只打印、不落盘。趋势不改变单次运行的三态结论；成本仅统计配置了单价的因果调用。MCP 对应只读工具 `get_trend { project?, limit? }`，不写产物。

趋势同时汇总**人工复核率指标**（L3-2）：每千次运行的复核单元数、`needs_review` 中真实缺陷占比、误报率与假通过率——这些比率来自 `triage` 命令录入的人工处置，未录入时不猜测、显示「未计算」。把本次运行的复核结论记下来（单元必须先处于需复核）：

```bat
.\eyeguard.cmd triage <run_id> <单元名> --outcome defect -n "按钮重叠导致误点" --config <配置>
.\eyeguard.cmd triage <run_id> --outcome audit_pass --config <配置>
```

单元级可选 `defect` / `false_positive` / `by_design` / `not_reproducible`（同单元再次录入会覆盖旧结论）；运行级 `audit_pass` / `audit_missed_defect` 只适用于可发布（pass）运行，用来统计假通过率。处置只记录人工判断，不改变本次运行的三态结论；记录写入 `runs/<run_id>/triage.json`，随后 `trend` 即可按项目与时间窗口复算指标。

### 1.18 跑多适配器联合场景演示（P3-H）

演示服务 `examples/joint-demo` 自带 API 与商品详情页，一份配置顺序跑两个联合场景：API 创建商品 → 提取商品 ID 与标题 → Web 打开对应详情页并断言标题；第二个场景用 API 创建 + CLI 审计命令验证 API/CLI 联动。端口 5219，由顶层 `start_command` 自动启动和回收：

```bat
.\eyeguard.cmd run joint-demo --config examples\joint-demo\eyeguard.yaml
```

预期结果 **可发布**：2 个联合场景、4 个通道、4 个场景、5 个提取变量、6 条联合检查；联合检查同时包含 deterministic / protocol / metric，`gate.coverage.required_check_types: [metric]` 由联合检查满足。产物包括 `joint.json`（schema `eyeguard.joint/1`）、`result.json` 中场景的 `jointScenario` / `jointChannel` 标签，以及 Markdown/HTML 报告的联合汇总、逐通道证据区与场景归属标签。`--scene api-ui-create` 只跑一个联合场景。

演示 API 响应包含演示用 secret；配置把 `body.secret` 标记为 `sensitive`，结果、报告、`joint.json` 与 MCP 会脱敏。API 请求/响应证据也会清洗敏感键与常见令牌，并用响应体哈希和敏感字段变更指纹保留跨运行变化检测，不保存秘密原值。真实项目仍不要把生产密钥放进响应；截图、控制台日志和网络日志无法通用脱敏，长期运行目录应限制访问权限。

### 1.19 跑 3D VLM 目标驱动游历演示（P3-I）

演示使用 3D 导航网格站点（端口 5206）与本地模拟决策模型（端口 5207）。模型只负责“下一个目标节点或结束”，寻路、贴边检查、卡住与坠落判定仍由引擎保底，不会让模型直接驱动按键。先在一个终端启动模拟模型：

```bat
node scripts\mock-vlm-server.mjs
```

再运行演示配置：

```bat
.\eyeguard.cmd run game3d-vlm --config examples\game3d-site\eyeguard.vlm.yaml
```

预期结果 **可发布**：模型依次选择 `n2` → `n4` → `n0` 后主动结束，共 4 次决策、4 次模型调用、5 步行走、访问 5 个节点（覆盖率 83.3%），累计 4800 输入 token / 160 输出 token、成本约 $0.0051；每次决策截图落在 `scenes/vlm-explore/traverse/vlm-goal-01.png`～`04.png`，`traverse-1.json` 的 `vlm` 字段记录目标、思考、路线、hop 数、token 与成本。模型返回不存在的节点只会得到需复核（不移动角色），导航网格会拒绝不连通的目标；只有真正的卡住、偏离或坠落才会阻断。

### 1.20 跑性能基线治理演示（P3-J）

`examples/perf-demo/eyeguard.baseline.yaml` 开启了 `perf.baseline.enabled`。首次运行没有已批准基线，压测本身通过但结论只到 **需复核**，并给出审批命令：

```bat
.\eyeguard.cmd run perf-demo-baseline --config examples\perf-demo\eyeguard.baseline.yaml
.\eyeguard.cmd approve-perf <run_id> fast-load --config examples\perf-demo\eyeguard.baseline.yaml
```

批准后基线写入 `.eyeguard/perf-baselines/perf-demo-baseline/fast-load/fast.json`，审批追加到 `.eyeguard/perf-baselines/approvals.jsonl`。再次运行会在 `tolerance_pct`（默认 20%）与 `min_delta_ms`（默认 10ms）内比较 p95/p99 与错误率：稳定通过为 **可发布**；明显变慢为 **需复核** 并写出具体回退项；把 `perf.isolated` 从 `true` 改成 `false` 会得到 `environment_mismatch`，提示环境不一致、不能直接比较。重复批准会归档旧基线到 `history/`。MCP 对应 `approve_perf_baseline { scene, load?, run_id?, force? }`。

成本侧可用 `gate.risk_budget.max_cost_usd` 设上限：已计价成本超限直接 **阻断**；配置了上限却存在未计价调用时同样按“无法核对”失败关闭并阻断，不再放行未计价部分（报告写明未计价调用次数与需配置模型单价）。未设置上限时未计价调用只如实标记、不估算。`vision.cache.max_entries` 默认 1000，写入后按最久未修改清理超出条目（缓存目录中的界面评审文件一并计数）。

### 1.21 查看与接入引擎探针桥（P3-K）

`eyeguard engines` 列出 7 种引擎适配包与统一桥契约（另含 `custom` 兜底），`eyeguard engines <kind>` 查看单个引擎的传输方式、能力、限制、接入步骤、配置示例与桥文件；`eyeguard adapters` 也会附带同一份引擎清单：

```bat
.\eyeguard.cmd engines
.\eyeguard.cmd engines ue5
.\eyeguard.cmd engines three.js
```

桥包位于 `bridges/`：

| 引擎 | 桥文件 | 传输 | 接入要点 |
| --- | --- | --- | --- |
| Unity | `bridges/unity/EyeGuardProbe.cs` + `.jslib` | 页面 / HTTP 端点 | 在场景对象挂 C# 组件；WebGL 把快照推给 `window.__EYEGUARD_PROBE__`，原生构建监听 `GET /probe` |
| Unreal | `bridges/unreal/EyeGuardProbeComponent.*` + `Build.cs` | 仅 HTTP 端点 | 启用 HTTPServer，挂载组件；`engine.kind: unreal` 必须配置 `probe_endpoint` |
| Godot | `bridges/godot/eyeguard_probe.gd` | 页面 / HTTP 端点 | 注册 Autoload；Web 用 JavaScriptBridge 写页面探针，原生用 TCPServer 提供 `/probe` |
| Cocos Creator | `bridges/cocos/eyeguard-probe.js` | 页面 | 初始化后传入 scene / player / tiles 并 `install()` |
| Three.js | `bridges/three/eyeguard-probe.js` | 页面 | `createThreeProbe({ scene, camera, renderer, player, navmesh })` 后 `install()` |
| Phaser | `bridges/phaser/eyeguard-probe.js` | 页面 | 传入 game / scene / player / tilemap，自动转换 2D 瓦片与行列 |
| PixiJS | `bridges/pixi/eyeguard-probe.js` | 页面 | 传入 app / player / tiles，tiles 由项目提供 |

所有桥快照都带：

```json
{
  "eyeguard_bridge": {
    "contract": "eyeguard.probe-bridge/1",
    "engine": "three",
    "version": "1.0.0"
  }
}
```

运行时会校验标记：缺失只给出桥提示、不改变三态结论；契约版本不受支持或 `engine` 与 `engine.kind` 不一致会让探针动作失败并阻断场景。桥包只统一标记与基础字段，业务字段和断言仍由 `game.probe_checks` 负责。完整契约见 `bridges/contract/eyeguard-probe.contract.json`，接入说明见各引擎目录的 README；契约验收用 `npm run acceptance:p3k`（HTTP mock 端口 5217，不依赖真实引擎）。真实工程专项：Godot 用 `npm run acceptance:godot-real`（官方 4.7.2 与同版导出模板），Cocos 用 `npm run acceptance:cocos-real`（官方 Creator 3.8.8），Unity 用 `npm run acceptance:unity-real`（官方 2022.3.62f3c1），Unreal 用 `npm run acceptance:unreal-real`（UE 5.6）。Godot、Cocos、Unity 均已完成真实浏览器探针与截图门禁（2026-12-19 本机复跑同结果：Godot 6/6、60/60，Cocos 3/3、58/58，Unity 8/8、99/99）；Unity 2026-11-29 用官方编辑器完成 Windows 与 WebGL Release 构建、原生端点与页面探针验证（专项 8/8、99/99，原生端点无截图为 `needs_review`、WebGL 为 `pass`）；Unreal 当前只完成工程与官方构建入口，真实编译受官方引擎缺失阻塞，详见 1.15 的外部专项表。

### 1.22 查看跨运行适配器差异（P3-L）

同一项目、同一 `type` 连续运行后，API 请求、CLI 命令与 TCP 协议帧会按匹配键 `kind|scene|name|occurrence` 对比上一次运行。首次运行没有参考；同名动作按出现序号区分，新增、移除与变更分别展示，证据缺失或损坏会明确标为读取失败，不会伪装成相同：

```bat
.\eyeguard.cmd run api-demo --config .\eyeguard.yaml
.\eyeguard.cmd run api-demo --config .\eyeguard.yaml
.\eyeguard.cmd diff <第二次 run_id> --config .\eyeguard.yaml
```

报告写入该次运行的 `adapter-diffs.json`，schema 为 `eyeguard.adapter-diff/1`；`result.json`、Markdown、HTML、控制台摘要和 MCP `get_report` 同时提供摘要。`diff` 命令支持 API / CLI / Embedded 三类适配器的差异详情与证据路径。API 比较状态码、内容类型、响应体与错误，JSON 按路径递归比较、文本按行比较；CLI 比较命令、退出码/信号、变更文件集合、stdout、stderr 与错误；协议帧比较发送帧、响应帧、期望、状态与错误。耗时与 RTT 不参与比较。

差异只用于人工复核：参考对象是上一次同项目、同类型运行，**不是批准基线**，没有批准/回退命令，也不改变 `可发布 / 需复核 / 阻断`。报告会脱敏 authorization、cookie、token、password、secret、api-key、access-key、private-key、session 等字段与 Bearer/Basic、JWT、命令参数、JSON 键值、跨行/多元素敏感数组及转义键名；当前 API 与 CLI 证据落盘前也会脱敏。API 证据保存 `body_hash` 与 `redacted_hashes`，两轮都有对应哈希时，即使占位符相同也能报告敏感字段变化；旧证据缺少这些字段时不会仅因升级产生误报，但无法恢复旧秘密值的变化检测。截图、控制台日志、网络日志及旧证据仍可能含敏感内容，应按敏感运行目录管理。为控制体积，JSON 最多 200 处变化、深度 12、5000 节点，文本最多 500 行与 200 处变化，报告最多 100 项、30 项详情、每项 20 处变化（CLI 每项 12 处），单值预览 320 字符；超过上限会标记截断。验收用 `npm run acceptance:p3l`（本地 HTTP 5231、TCP 5232 端口，不依赖外部服务或硬件）。

### 1.23 长时浸泡与趋势汇总（P3-M）

`soak` 按轮数或时长重复调用现有 `run` 链路，逐轮保留独立运行目录与原始三态结论，并在 `.eyeguard/soak/<soak_id>/` 汇总 JSON、Markdown 与 HTML 报告（schema 为 `eyeguard.soak/1`）。它不新增配置段，也不回写单次结论、建立或替换任何批准基线：

```bat
rem 最多跑 20 轮，每轮间隔 5 秒
.\eyeguard.cmd soak my-project --config .\eyeguard.yaml --runs 20 --interval 5s

rem 运行 2 小时，遇到需复核立即停止
.\eyeguard.cmd soak my-project --duration 2h --stop-on needs_review

rem 只浸泡指定场景，遇到阻断停止
.\eyeguard.cmd soak my-project --runs 10 --scene smoke --stop-on block

rem 回读某次浸泡摘要
.\eyeguard.cmd soak-report <soak_id>
```

`--runs` 与 `--duration` 至少提供一个，也可同时提供；轮数上限在开始新轮前检查，时长是**调度预算**，同样只阻止开始新轮。`--runs` 支持 1～100000，`--duration` 支持 1ms～30 天，`--interval` 支持 0～24 小时，时长单位可用 `ms/s/m/h/d`。`--stop-on` 可设为 `needs_review` 或 `block`。当前轮或单个动作可能越过时长预算：若预算在轮内耗尽，本轮会完整保留并标记为 `stopped / duration`、退出码 2，不会伪装成按时完成；若在轮间等待时到点，则正常结束。时长预算的测量与判定统一使用单调时钟（`performance.now()`），轮间等待以保证越过目标点的方式返回，避免系统墙钟偏差造成「等待后启动新轮、轮后又超预算」的矛盾状态。收到 `SIGINT` / `SIGTERM` 后不再开始新轮、轮间等待立即唤醒，当前轮尽量完成后保留检查点；已中止、提前停止或执行异常的浸泡退出码为 2。

生命周期必须按配置区分：配置 `start_command` 时每轮冷启动并回收目标进程（`per_run`）；省略 `start_command` 时连接外部常驻服务，本工具不启动、停止或重启该服务（`external`）。即使原配置设置 `baseline.require_approval: false`，soak 也固定采用 `candidate_only`，只保留候选截图，不自动建立或替换批准基线。汇总记录三态分布、执行异常、问题数、已计价成本与未计价调用、单轮耗时和编排进程 RSS 的 min/avg/p95/max、各轮性能 p95 的最高值、结论切换与恢复次数、最长连续非通过轮数。RSS 只统计编排进程，不代表目标服务、浏览器或设备子进程的总内存；未配置单价的调用只计数量，不用猜测成本补齐。

浸泡报告最多展示 200 轮，控制台摘要最多展示 20 轮，完整轮次始终保留在 `soak.json`。报告只聚合本次浸泡内的证据，上一轮运行仍只是普通历史参考，不是批准基线。专项验收用 `npm run acceptance:p3m`（本地 5234/5235 端口，不依赖外部服务、真实模型或硬件）。

**分段续跑与 GitHub Actions（D-501）**：`soak` 支持 `--segment <duration>` 与 `--resume <soak_id>`。带 `--segment` 时，本进程达到段时长后在当前轮结束处干净暂停（状态 `paused / segment`、退出码 0）；`--resume` 沿用原 soakId、原计划与已有轮次继续追加，累计活跃时长跨进程叠加，禁止修改原计划，终态（completed/stopped/failed）拒绝续跑。`scripts/soak-ci.mjs` 会自动发现可续跑 soak 并编排新段/续段/终态检查。新增可选手动工作流 `.github/workflows/soak.yml`：
- `hosted-smoke`：托管 runner 跑 `acceptance-p3m` 专项冒烟（分钟级）；
- `hosted-segmented`：GitHub 托管 runner 单 job 上限 **6 小时**，不能在单个托管 job 连续跑满 24h；该模式用 5 个串行托管 job（每个 `timeout-minutes: 350`）经 artifact 传递 `.eyeguard` 状态续跑同一个 soak，累计达到默认 24h 活跃时长（跨 job 排队/上传时间不计入活跃时长）；
- `self-hosted-24h`：需管理员注册 `self-hosted,eyeguard-soak` runner，单 job 连续 24h（`timeout-minutes: 1500`）。
因此 D-501 **可以放在 GitHub 上运行**：托管 runner 不能单 job 连续 24h，但可用分段串行 job 累计；若要求单 job 连续 24h 则需自托管 runner。2026-12-19 实测：run `50459778374` 首次短时触发暴露 `upload-artifact@v4` 默认忽略隐藏目录 `.eyeguard` 的缺陷（PR #4 已为 6 个上传步骤加 `include-hidden-files: true`，合并 `6159ab4`）；修复后同参数 run `50461501169` **5 段全部 success**（1.7/1.7/1.6/0.5/0.5min，证明 artifact 接力与续跑真实可用）。正式 24h run `50462185427`（5 段 × 330min）前 3 段 success（累计约 16.5h），但 `hosted-segment-4` 于 2026-12-20T00:26Z 在 `Download soak state 3` 下载 16,713 文件/27MB artifact 时 5 次重试失败，run 以 failure 结束、segment-5 跳过。已把分段状态传输改为只打包 `.eyeguard/soak` 为单文件 tar.gz（每轮 runs 产物不跨段传输）；修复后短时 5 段 run `50572864217` 全部 success（1.6/1.5/1.3/0.5/0.5min，证明单文件归档上传/下载/解压/续跑可用）。**2026-12-21 正式 24h run `50573675835` 完成**：5 段全部 success（2026-12-20T03:05:04Z–2026-12-21T03:08:34Z），下载 `soak-state-5`（artifact 17403342937）核验 `soak.json` status=completed、verdict=pass、stopReason=duration、durationMs=86400001.769、rounds=1432（全 pass/0 errors/0 issues）、编排进程 RSS avg 59.1/p95 63.3/max 122.1MB/首末 -55.6MB；生命周期 per_run 1432 轮连续启动并回收 start_command，固定端口 5204 无 EADDRINUSE；soak.json 未单独记录句柄数/临时目录曲线（限制已登记 `docs/waivers.md` W-004）。D-501/W-004 已于 2026-12-21 完成。

### 1.24 跑业务模板（契约 / 不变量 / 状态机 / 变形关系）演示（OPT-L2-1 / L2-2）

API 与 CLI 适配器的场景可以声明 `templates`，把常见「人工复核」业务判断转为确定性判定。目前支持五类模板（含 L2-2 变形关系），模板失败按确定性检查阻断，模板无法下结论时给 `unknown`（计入 `gate.allow_unknown`）：

```yaml
scenes:
  - name: cart-sum
    actions:
      - request:
          name: cart
          url: /api/carts/demo
    templates:
      - kind: contract            # OpenAPI 3.x / Swagger 2.0 / proto3（gRPC-gateway JSON）契约：逐请求比对状态码与响应结构
        spec: openapi.yaml
      - kind: grpc_contract       # 二进制 gRPC 契约：按本地 proto 编码请求、解码响应并校验输出消息
        proto: hello.proto
        service: demo.Greeter
        method: SayHello
        url: http://127.0.0.1:5218
        request: { name: eyeguard, count: 2 }
        # headers: { x-token: abc }   # 不得覆盖 content-type/te/grpc-timeout/user-agent 或伪头
      - kind: sum_conservation    # 金额守恒：items[].amount 之和 == total（或 expected）
        array_path: items
        field_path: amount
        total_path: total
        tolerance: 0.01
      - kind: idempotent          # 幂等：同方法同 URL 的重复请求状态与响应体一致
        method: PUT
        url: /api/orders/order-3/note
      - kind: state_machine       # 状态机：按顺序观测状态并校验合法转移（API 读响应体，CLI 读 --json stdout）
        state_path: status
        initial: created
        transitions: [[created, paid], [paid, shipped], [shipped, delivered]]
      - kind: metamorphic         # 变形关系（L2-2）：顺序无关 / 往返一致 / 缩放不变（仅 api）
        relations:
          - type: order_independence      # 重置后按正序与反序各执行一遍，终态必须一致
            reset: { method: POST, url: /api/reset }
            requests:
              - { method: POST, url: /api/metamorphic/cart/items, json: { sku: p-1 } }
              - { method: POST, url: /api/metamorphic/cart/items, json: { sku: p-2 } }
            state: { url: /api/metamorphic/cart }
            state_path: total
          - type: round_trip              # produce → consume（载荷取自 produce 响应）→ 二次 produce 一致
            produce: { url: /api/metamorphic/settings }
            consume: { method: PUT, url: /api/metamorphic/settings }
          - type: scale_invariance        # 同一计划重复 1 次与 3 次，终态一致
            requests:
              - { method: POST, url: /api/metamorphic/tags, json: { name: red } }
            scales: [1, 3]
            state: { url: /api/metamorphic/tags }
            state_path: tags
```

演示命令（用 `examples/api-demo` 与 `examples/cli-demo`）：

```bat
rem 四类模板全部通过：OpenAPI 契约 / 金额守恒 / 状态机 / 幂等
.\eyeguard.cmd run api-demo-templates --config examples\api-demo\eyeguard.templates.yaml

rem 注入 bug：未声明 500、总额不守恒、非法转移、重复请求漂移 → 阻断
.\eyeguard.cmd run api-demo-templates-bug --config examples\api-demo\eyeguard.templates.bug.yaml

rem 契约范围外：未声明接口与 oneOf 关键字 → unknown + 阻断（不会假装通过）
.\eyeguard.cmd run api-demo-templates-unknown --config examples\api-demo\eyeguard.templates.unknown.yaml

rem CLI 状态机：task-cli --json 输出 empty → open → complete
.\eyeguard.cmd run cli-demo-templates --config examples\cli-demo\eyeguard.templates.yaml

rem 变形关系：顺序无关 / 往返一致 / 缩放不变（预期可发布）
.\eyeguard.cmd run api-demo-metamorphic --config examples\api-demo\eyeguard.metamorphic.yaml

rem proto3 契约导入：按 hello.proto 的 demo.Greeter.SayHello 校验 gRPC-gateway 风格 JSON（预期可发布）
.\eyeguard.cmd run api-demo-proto --config examples\api-demo\eyeguard.proto.yaml

rem 注入字段类型错误：int32 count 返回字符串 → 阻断
.\eyeguard.cmd run api-demo-proto-bug --config examples\api-demo\eyeguard.proto.bug.yaml

rem 注入缺陷：顺序相关打折、导入篡改、打标不去重 → 阻断并输出最小反例
.\eyeguard.cmd run api-demo-metamorphic-bug --config examples\api-demo\eyeguard.metamorphic.bug.yaml

rem 终态不可读：state 端点 404 → unknown，allow_unknown=false 下阻断
.\eyeguard.cmd run api-demo-metamorphic-unknown --config examples\api-demo\eyeguard.metamorphic.unknown.yaml
```

边界：`contract` 支持 OpenAPI 3.x、Swagger 2.0 与 proto3（JSON/YAML/`.proto`，本地 `$ref`）；Swagger 2.0 会在加载时按内置规则转换为 OpenAPI 3.x 结构（`definitions`→`components.schemas`、根 `parameters`/`responses`→`components`、响应 `schema`→`content.<media>.schema`、`type:file`/`x-nullable` 等关键字），并在每条检查 detail 末尾标注「Swagger 2.0 已按内置规则转换为 OpenAPI 3.x」；转换只做结构映射，不改变阈值或判定口径。`spec` 指向 `.proto` 时按 proto3 声明的 service/message 生成 JSON Schema（路径 `/<package.Service>/<Method>`、方法 POST），用于 gRPC-gateway 风格的 JSON 响应校验，detail 标注「proto3 已按内置规则转换为 JSON Schema」；它不是二进制 gRPC 传输，不做反射、流式调用或帧校验，客户端流式 rpc 会跳过并警告，map 只校验为对象、递归 message 的循环处不展开、未内置的 well-known import 会明确报错而不是猜测。需要校验真实二进制 gRPC 时用 `kind: grpc_contract`：它按本地 proto 编码请求、走 h2c/HTTP2 调用、把二进制响应解码后再按同一套 proto3 JSON Schema 校验；支持一元与服务端流式（`min_messages` 可要求最少消息数），不实现 gRPC 反射、客户端流式、压缩、拦截器或跨消息业务语义，连接失败/非 0 `grpc-status`/解码失败一律 `fail`，proto 或 service 找不到才是 `unknown`。`oneOf/anyOf/allOf/not/additionalProperties` 等未实现关键字一律 `unknown` 并写明坐标；仅声明非 JSON 媒体时同样 `unknown`（不假装通过）；请求的操作未在契约中声明同样 `unknown`；`format` 只标注不强制（detail 中披露）。CLI 仅支持 `state_machine`（`source: stdout`，stdout 需为 JSON）。`sum_conservation` 与 `idempotent` 只做结构守恒/一致性，不推断业务正确性。`metamorphic`（L2-2）只在 api 适配器可用，要求场景能通过 `reset` 请求回到干净状态（或终态本身幂等）；`order_independence` 需要 2~20 个请求并按正向/反向两种顺序执行，`scale_invariance` 需要两个不同规模（1~1000），`round_trip` 的 `consume` 必须显式声明方法且载荷固定取自 `produce` 响应（不能自带 body）；重置/终态读取非 2xx、请求失败或载荷不可解析一律 `unknown`，不做猜测；最小反例只表明「该关系被破坏」，不定位缺陷根因。联合场景的 api/cli 通道同样支持 `templates`（见 `examples/joint-demo`，`acceptance-p3h` 有断言）。

### 1.25 运行时合成监控（OPT-G2）

`monitor` 把发布前门禁延伸为一条可落地的运行时兜底链路：对已部署目标重复运行同一份配置，按最新三态结论触发告警，并把非通过场景写入项目级回归种子（`--no-regression` 只关闭写入，本次报告仍保留这些场景）。它不替代 RASP/WAF，也不自动回滚或自动关闭缺陷。

```bat
rem 对生产目标跑 1 轮并输出报告（默认 --runs 1）
.\eyeguard.cmd monitor my-project --config .\eyeguard.yaml --target https://prod.example.com

rem 每 5 分钟跑一次，连续观察 12 次；阻断/需复核都会触发 Webhook
.\eyeguard.cmd monitor my-project --config .\eyeguard.yaml --target https://prod.example.com ^
  --runs 12 --interval 5m --webhook https://hooks.example.com/eyeguard

rem 只看性能和阻断，不发送通知；退出码仍按真实结论返回
.\eyeguard.cmd monitor my-project --config .\eyeguard.yaml --alert-on blocked ^
  --slo-p95 800 --no-regression
```

- **目标覆盖**：`--target` 只覆盖本次监控的 `base_url`，不改配置文件；报告记录目标与 `targetOverridden`。未提供时使用配置中的 `base_url`。
- **告警**：`--alert-on` 支持 `needs_review,blocked`（默认）或 `none`；`--webhook` 以 POST JSON 发送 `eyeguard.monitor.alert/1`，每条告警带项目、目标、轮次、结论、`run_id`、严重度与时间。送达失败只记录在报告中，不掩盖运行结论。
- **SLO**：`--slo-p95 <ms>` 在性能场景的 p95 超过阈值时追加 `slo` 告警（仅当本次运行采集到 `perfP95Ms`）。
- **退出码**：由监控结论决定，`pass=0`、`needs_review=1`、`blocked/执行异常/中断=2`；`--alert-on none` 只关闭通知，不会把阻断伪装成成功。
- **回灌**：非通过场景写入 `.eyguard/monitor/regression-seeds.json`（schema `eyeguard.monitor.regression/1`），按场景去重并累计出现次数、最近原因、最近 `run_id` 与来源监控；可直接作为回归场景补充输入，但不会自动修改基线或既有场景。
- **产物**：`.eyguard/monitor/<monitor_id>/monitor.json` 与 `monitor.md`，逐轮记录 `run_id`、三态、耗时、问题数、证据目录、告警与送达状态；单次运行的既有三态结论不变。

边界：运行时监控只能证明被采样时刻、目标环境与本次配置覆盖范围内没有出现已声明缺陷。**预发通过 ≠ 生产无问题**：采样间隔外的瞬时缺陷、生产数据/依赖差异、第三方故障、未知漏洞与零日仍需专门手段和人工判断；本功能不包含 RASP/WAF、不自动回滚、不自动关闭缺陷，也不把“运行中未再出现”当作已修复。

### 1.26 不可消除项人工签署与定期复核（OPT-G3 / E-405）

`governance-status` 读取 `docs/irreducible-items.json`（schema `eyguard.governance/1`），逐项检查 L5 五个不可消除项的签署人、责任角色、到期时间、签名有效性、台账条目哈希与关联证据链状态；`governance-sign` 为其中一项追加带 HMAC-SHA256 的签署记录，可选 `--run <run_id|latest>` 绑定经 E-401 verifier 复核的运行证据包；`governance-review` 汇总不可消除项签署、复核例外与安全例外的到期/待复核/篡改状态，用于到期与定期复核。它把「谁接受哪项残余风险、接受到何时」变成可审计记录，但**不把未知风险变成已覆盖，也不代表缺陷已修复**。

```bat
rem 查看五项签署、到期、失效与证据链状态（未全部有效时退出码 1）
.\eyeguard.cmd governance-status --config .\eyeguard.yaml

rem 由真实责任人逐项签署；--role 省略时使用台账中的责任角色，--run 可选绑定最新运行证据包
.\eyeguard.cmd governance-sign unknown-vulnerabilities --by 张三 --role 安全负责人 ^
  --expires 2027-12-31 --run latest --note "已评审残余风险与响应流程" --config .\eyeguard.yaml

rem 定期复核不可消除项签署、复核例外与安全例外（存在待处理项时退出码 1）
.\eyeguard.cmd governance-review --config .\eyeguard.yaml --window-days 30
```

- **台账**：`docs/irreducible-items.json` 固定五项——未知漏洞/零日、主观审美/品牌标准、未形式化业务语义、绝对无缺陷证明、真实生产容量；每项写明范围、缓解手段、残余风险与责任角色。缺项、重复 id 或字段为空直接校验失败。
- **签署**：HMAC-SHA256，密钥优先 `EYEGUARD_GOVERNANCE_KEY`（≥32 字节），否则首次签署生成 `.eyguard/governance/<project>.key`；记录追加到 `.eyguard/governance/<project>.signoffs.jsonl`，包含签署人、角色、签署时间、到期时间、备注、台账条目哈希、密钥来源与可选证据绑定 `evidence: { runId, evidenceSha256, verifiedAt }`。签署角色必须与台账责任角色一致，不一致在签署时直接拒绝，历史记录中角色不符也判为无效。
- **证据链绑定**：`--run <run_id|latest>` 先要求运行属于当前项目且 `evidence.json` 通过 E-401 verifier 复核，再把 `evidence.json` 的 SHA-256 写入签名载荷；`governance-status` 重新核对运行目录、证据哈希与 verifier 结论，证据缺失（`missing`）、哈希不一致（`tampered`）或复核失败（`invalid`）都会使该签署失效并在输出中显示。未带 `--run` 的历史签署保持原载荷口径，不强制绑定。
- **失效**：台账条目内容变化 → `changed`，既有签署失效；签署人、到期时间或绑定证据被改 → `invalid`；到期 → `expired`；这些状态都不会被算作完成。重新签署会在审计文件中追加新记录，旧记录保留。
- **定期复核**：`governance-review [--ledger <path>] [--window-days <days>] [--out <file>] [--json]` 汇总签署状态与窗口内到期签署，并巡检复核例外（`eyeguard.review-exceptions/1`）与安全例外文件的文件错误、过期、待复核、篡改与非法条目；存在任一待处理项时退出 1，全部健康时退出 0。只报告与门禁，不自动续期、不静默通过。
- **退出码**：`governance-status` 五项全部 `valid` 时为 0，否则为 1；`governance-review` 无待处理项为 0，否则为 1；`governance-sign` 在签署后仍按当前整体进度返回，未签完时保持 1，避免把「签了一项」误报成全部完成。校验/IO 错误退出 2。
- **审计**：损坏的签署行单独计数，台账中不存在的签署条目单独列出，不静默丢弃；`--json` 输出完整状态供 CI/审计系统读取。

边界：本机制只提供人工接受残余风险的记录与校验，不证明风险已消除；本地密钥文件只提供篡改证据，强认证应使用环境密钥；签署文件与本地密钥不应提交仓库。仓库自带的台账当前**没有真实签署**，首次使用需由真实责任人逐项执行 `governance-sign`；在完成前 `governance-status` 应保持退出 1，不能声称「每个不可消除项都有签署人与到期时间」。验收夹具中的占位签名只用于验证机制，明确标注为 `验收夹具占位人（非真实签署）` 且位于 `.tmp`，不构成目标项目的真实责任人签署。

### 1.27 形式化模型检查（OPT-L2-3）

`formal-check` 用 TLA+/TLC 对两类有限模型做穷举检查：内置的三态聚合模型，以及从配置里 `state_machine` 契约生成的状态机模型。它只证明**声明的有限模型**在该参数内没有反例，不证明 TypeScript 实现与模型逐行一致。

```bat
rem 首次准备本地工具链（下载 Java 17 JRE 与 tla2tools.jar 到 .tools/，已 gitignore）
node scripts\setup-tla.mjs

rem 内置三态聚合 + 配置内全部 state_machine
.\eyeguard.cmd formal-check api-demo-templates --config .\examples\api-demo\eyguard.templates.yaml

rem 只跑某个状态机，或只跑外部 TLA+（外部模型需要同名 .cfg）
.\eyeguard.cmd formal-check api-demo-templates --config .\eyeguard.yaml --no-builtin --only order-flow
.\eyeguard.cmd formal-check <project> --config .\eyeguard.yaml --no-builtin --no-state-machine --spec .\MySpec.tla
```

- **内置三态模型**：`formal/VerdictAggregation.tla` 把 `worst()`/`combineVerdicts()` 的 `pass < needs_review < blocked` 聚合写成有限模型，TLC 枚举全部 8 个输入子集与全部合并顺序，检查 `NoFalsePass`（存在 `blocked` 时结果必为 `blocked`）、`NoSilentNeedsReview`（无 `blocked` 但有 `needs_review` 时不得降为 `pass`）、`OnlyFromResults` 与 `TypeOK`。实测 27 个可达状态、43 个生成状态、深度 4，未找到反例。
- **状态机模型**：从 `state_machine` 的 `transitions` 生成 TLA+；`initial`/`terminal` 可选，未声明时分别按首条转移起点与无出边状态推断，并记为 `needs_review` 提示补声明。TLC 检查非终态死锁与状态域安全；附加分析报告不可达状态、同一状态多目标（非确定性）与无法到达终态的活锁。
- **外部模型**：`--spec` 读取 `.tla` 的 `---- MODULE <名>` 并复制为 `<名>.tla`，需要同名 `.cfg`；不提供 `.cfg` 直接阻塞。
- **工具链**：优先 `EYEGUARD_JAVA` / `EYEGUARD_TLA_JAR`，否则使用 `.tools/jre` 与 `.tools/tla2tools.jar`，再退回 PATH。`scripts/setup-tla.mjs` 会从清华 Adoptium 镜像与 GitHub 代理下载；仓库不提交二进制。
- **退出码**：全部 `pass=0`；存在 `needs_review=1`；死锁、不变量反例、工具链缺失、超时或解析错误 `blocked=2`。`--no-builtin` / `--no-state-machine` 且没有 `--spec` 时明确阻塞，不静默通过。
- **产物**：`.eyguard/formal/<id>/formal.json`、`formal.md`，以及本次生成的 `.tla/.cfg`，便于审计与复跑。

边界：TLC 的「无错误」只表示声明的有限模型在该参数内未找到反例，不证明实现代码；状态机模型只覆盖 `[from,to]` 转移关系，不含事件、守卫、时序与并发；非确定性只提示复核，不自动判缺陷；未做 angr/KLEE 类源码级符号执行。工具链下载依赖网络，CI 需缓存 `.tools/` 或设置环境变量。

---

## 2. 命令

| 命令 | 作用 |
| --- | --- |
| `eyeguard init [--dir <dir>] [--profile standard\|release] [--force]` | 生成 `eyeguard.yaml` 与 `.eyeguard/` 目录；`release` 写入强制发布预设 |
| `eyeguard run <project> [--config <path>] [--scene <name>]` | 跑预设场景、出三态结论与报告（按 `type` 路由到 web / api / cli / desktop / game2d / game3d / library / perf / embedded 适配器）；联合配置下按 `joint.scenarios` 顺序执行，`--scene` 过滤联合场景名 |
| `eyeguard security <project> [--config <path>] [--target <url>]` | 独立运行已启用的安全审查，输出发现、门禁影响与 JSON/SARIF/SBOM 路径；动态目标仍受授权、主机、同源、预算和限速约束 |
| `eyeguard adapters` | 列出全部适配器的能力、限制、能力成熟度、判定可靠性、人工介入点与可用状态 |
| `eyeguard engines [kind]` | 列出 Unity / Unreal / Godot / Cocos / Three.js / Phaser / PixiJS 引擎探针包、`custom` 兜底与桥契约；指定引擎或别名（如 `ue5`、`three.js`）查看接入步骤、配置示例与桥文件 |
| `eyeguard explore <project> [--budget 10m] [--max-steps 20] [--max-tokens 200000] [--chaos]` | AI 自主探索 Web 页面或 Windows 桌面应用；Web 可选 Composer / 混沌探索，输出状态图、Bug 单与报告 |
| `eyeguard soak <project> [--config <path>] [--runs <n>] [--duration <time>] [--interval <time>] [--stop-on needs_review\|block] [--scene <name>]` | 长时浸泡现有运行链路，汇总逐轮三态、成本、性能与 RSS，保留独立运行证据与检查点 |
| `eyeguard soak-report <soak_id>` | 回读并打印某次浸泡的汇总摘要与报告路径 |
| `eyeguard monitor <project> [--target <url>] [--runs <n>] [--interval <time>] [--alert-on needs_review,blocked\|none] [--slo-p95 <ms>] [--webhook <url>] [--no-regression] [--scene <name>]` | 对已部署环境做运行时合成监控：重复运行、告警、SLO 与回归种子回灌；退出码按真实结论返回 |
| `eyeguard governance-status [--ledger <path>] [--json]` | 查看 L5 五项不可消除项的签署人、角色、到期、签名有效性、台账变更与关联证据链状态；未全部有效时退出 1 |
| `eyeguard governance-sign <item> --by <name> [--role <role>] --expires <time> [-n <note>] [--run <run_id\|latest>]` | 为某个不可消除项追加 HMAC 签署记录（角色须与台账责任角色一致，可选绑定经 verifier 复核的运行证据包）；台账条目变化、证据失效或到期后需重新签署 |
| `eyeguard governance-review [--ledger <path>] [--window-days <days>] [--out <file>] [--json]` | 定期复核不可消除项签署、复核例外与安全例外的有效/待复核/过期/篡改/文件错误状态；存在待处理项时退出 1，不自动续期 |
| `eyeguard zero-silence [--config <path> --run <run_id>\|latest>] [--run-dir <dir>] [--out <file>] [--json]` | 零静默复核：列出运行结果中的降级/跳过/失败/部分丢弃/采样不足/未配置阈值/模型异常并按材料性分级；存在材料性条目时退出 1 |
| `eyeguard formal-check <project> [-c <path>] [--spec <path...>] [--no-builtin] [--no-state-machine] [--only <text>] [--timeout <ms>] [--java <path>] [--tla-jar <path>] [--json]` | 用 TLA+/TLC 检查三态聚合与 `state_machine` 有限模型；`pass=0`、`needs_review=1`、`blocked=2` |
| `eyeguard bugs [--config <path>]` | 查看当前配置的跨运行 Bug 历史索引：指纹、开放/未再出现、出现次数、首见/最近运行与证据链 |
| `eyeguard causal <run_id> [--config <path>]` | 查看某次运行的跨系统因果假设：证据清单、接缝覆盖、有据/待验证假设、被拒绝候选与用量 |
| `eyeguard approve <run_id> <scene> [-n\|--dry-run] [--force]` | 人工把某次运行的截图批准为新基线；`--dry-run` 只输出影响分析、不写文件，`--force` 可覆盖阻断场景 |
| `eyeguard approve-perf <run_id> <scene> [load] [--force]` | 人工批准某次运行的性能压测指标为新基线；归档旧基线并追加审批记录，场景阻断时默认拒绝 |
| `eyeguard baseline [scene] [--config <path>]` | 审计基线：逐场景批准状态、meta 哈希一致性、历史版本/审批次数、漂移提示与孤儿目录 |
| `eyeguard trend [project] [-n\|--limit <n>] [--no-write]` | 聚合最近 N 次运行的三态、问题、性能、Bug、成本与场景热点，给出较上次变化与治理提示；默认写 `.eyeguard/trends/` |
| `eyeguard strategy [--export <file> \| --import <file>] [--preview] [--json]` | 查看当前项目策略档案、其它项目档案与迁移提示；`--export` 导出、`--import` 严格校验并清洗未知字段、`--preview` 在未启用时也预览提示；不改变三态结论 |
| `eyeguard diff <run_id> [-c\|--config <path>]` | 查看某次运行相对上次同项目、同类型运行的 API 响应、CLI 输出与 TCP 协议帧差异；无参考或证据失败会如实显示，不改变三态结论 |
| `eyeguard impact --config <path> --base <ref> [--head <ref>] [--working-tree] [--files <file>] [--run <run_id\|latest>] [--no-follow-imports] [--json]` | E-003 变更影响：按 `review_coverage.requirements[].paths` glob 与相对 import 依赖闭包把 Git 变更映射到审查项/场景/检查类型/检查项；可核对指定或 `latest` 最近历史运行是否漏跑（`runVerification`）；未映射文件与未绑定需求按 `on_gap` 失败闭合（退出码 0/1/2） |
| `eyeguard completeness --config <path> --run <run_id\|latest> [--base <ref>] [--head <ref>] [--working-tree] [--files <file>] [--no-follow-imports] [--json]` | E-004 审查完备性统一门禁：读取指定或 `latest` 最近运行，重算 E-001 覆盖矩阵并核对 `result.json#reviewCoverage` / `review-coverage.json` 证据一致性；检查需求无检查项、检查未编译、证据缺失、适用性未说明，可选汇总 E-003 变更影响与历史运行漏跑（退出码 0/1/2） |
| `eyeguard diff-review --config <path> [--base <ref>\|--files <file>] [--head <ref>] [--working-tree] [--run <run_id\|latest>] [--no-follow-imports] [--json]` | E-203 Diff 级审查：只对变更路径与相对 import 依赖闭包触发 `review_coverage` 规则，输出规则命中/证据/未覆盖路径缺口，可联动 E-003 历史运行漏跑核对（退出码 0/1/2） |
| `eyeguard verify-evidence [--config <path> --run <run_id\|latest>\|--run-dir <dir>] [--json]` | E-401 离线证据复核：校验 `evidence.json` 文件哈希与 pass 检查绑定，删除/篡改/缺失或绑定不一致降级 `needs_review`（退出码 0/1/2） |
| `eyeguard verify-fix --config <path> --before <run_id\|latest> [--after <run_id\|latest>] [--bug <id\|fingerprint>] [--out <file>] [--json]` | E-303 修复验证闭环：对比修复前后运行，校验原复现步骤覆盖、问题消失、无新增回归与基线变化；证据不足/回归不判定修复，不修改历史不自动关闭（退出码 0=verified_fixed、1=其它、2=非法输入） |
| `eyeguard root-cause --config <path> --run <run_id\|latest> [--run-dir <dir>] [--before <run_id\|latest>] [--changed-files <file>] [--out <file>] [--json]` | E-304 根因与归因：从运行证据、变更文件、基线/历史/因果假设输出候选与证据强度，规则拒绝无关联变更与无依据因果假设（退出码 0=located、1=仅候选/无证据、2=非法输入） |
| `eyeguard auto-close --config <path> --before <run_id\|latest> [--after <run_id\|latest>] [--bug <id\|fingerprint>] [--apply] [--out <file>] [--json]` | E-305 自动归并与受控自动关闭：仅已知历史复发模式 + E-303 verified_fixed + 完整证据链可关闭；未知新模式升级人工，证据不足/预算耗尽/未完成/回归不关闭；`--apply` 写 `.eyeguard/bug-closures.json` 保留证据链与 30 天复核到期（退出码 0/1/2） |
| `eyeguard review-clusters --runs <dir> [--out <file>] [--json]` | E-403 待复核聚类：跨运行输出去重后的最小人工决策清单、最小证据/决策入口与人工复核率（可按项目/运行下钻） |
| `eyeguard metrics [--runs <dir>] [--benchmark <file>] [--pilot <file>] [--out <file>] [--json]` | E-404 审查效能指标：确定性复算人工复核率、误报率/漏报率、基准 recall/falsePass/falsePositive、每千次运行人工工单数与自动关闭准确率；真实试点与基准/示例严格分栏 |
| `eyeguard config-review --target <dir> [--out <file>] [--json]` | E-202 配置/IaC/部署/迁移审查：Kubernetes/Dockerfile/Terraform/SQL/通用配置确定性规则，密钥脱敏，材料性问题升级结论（退出码 0/1/2） |
| `eyeguard code-review --target <dir> [--baseline <dir>] [--complexity <n>] [--duplication <n>] [--tool name=command] [--out <file>] [--json]` | E-201 代码审查适配器：危险模式/注入污点/密钥/复杂度/重复/死代码/API 兼容/依赖可达性，外部工具失败/不可用显式阻断（退出码 0/1/2） |
| `node scripts/run-benchmark.mjs --manifest benchmarks/seeded-defects.yaml [--out <path>] [--keep]` | E-101 分域缺陷基准：按清单复制 11 类域基准工程（web/api/cli/desktop/game2d/game3d/library/perf/embedded/security/business），对配置注入与文件补丁自动生成 clean 对照/缺陷变体，真实执行 `eyeguard run` 并统计 recall / false pass / false positive / 定位准确率 / 证据完整率；任一核心缺陷类别 false pass、漏检、未验证或证据不完整均使门禁不通过（退出码 0/1/2） |
| `eyeguard report <run_id>` | 打印运行摘要与报告路径 |
| `eyeguard list` | 列出最近的运行记录 |
| `eyeguard mcp [--config <path>]` | 以 MCP Server（stdio）运行，供 Agent 调用 |

退出码：`0` 可发布，`1` 需复核，`2` 阻断或执行错误。`--config` 默认是当前目录的 `eyeguard.yaml`。

---

## 3. 配置（统一门禁）

`type` 决定适配器：`web` 使用浏览器采集，`api` 使用 HTTP 请求，`cli` 使用命令执行，`desktop` 在 Windows 使用 UI Automation、在 Linux 使用 AT-SPI（X11），`game2d` / `game3d` 在浏览器通道上启用引擎探针与 2D 网格 / 3D 导航网格游历，`library` 执行测试命令并读取 JSON 报告，`perf` 发 HTTP 并发压测，`embedded` 走 TCP 帧仿真或纯日志。不同适配器的可用动作、检查类型与产物不同；`eyeguard adapters` 会打印完整声明。P0/P1 的字段全部保留，P2-A 新增 `explorer`，P2-B 新增 `explorer.chaos`，P2-C 新增 `critic`，P2-D 新增 `record`、`temporal` 与 `frames` 动作，P2-E 新增 `engine`、`game`、`probe`/`traverse` 动作与 `type: probe` 检查项，P2-F 新增 `type: library | perf | embedded`、`library`/`perf`/`embedded` 配置块与 `library_run`/`load`/`frame` 动作，P2-G 把 3D 游历扩展为导航网格节点图并新增 `game.traversal.navmesh` 与 3D 脚本路径 `nodes`，P2-H 让 `explorer` 支持桌面适配器并新增桌面决策 prompt、控件树快照与死控件检测，P3-H 新增 `joint` 配置块与多适配器联合场景（通道顺序、提取变量、模板替换与联合检查），P0 适配器加入 `type: api | cli`、`protocol`/`metric` 检查项与 `api`/`cli` 配置块，P1 适配器加入 `type: desktop | game2d | game3d`、`desktop` 配置块与 3D 探针约定；`gate.risk_budget.max_autonomous_high_issues`、`max_chaos_high_issues` 与 `gate.coverage.required_states` 均已生效：

```yaml
project: my-project
profile: standard             # standard 辅助审查；release 强制发布门禁
type: web
base_url: http://127.0.0.1:5173
start_command: npm run dev
ready_wait_ms: 5000
browser: msedge
headless: true
viewport: { width: 1280, height: 720 }

baseline:
  dir: .eyeguard/baselines
  require_approval: true
  drift_alert_runs: 3          # 最近连续多少次差异接近阈值时告警；1~1000，默认 3

diff:
  pixel_threshold: 0.001
  pixelmatch_threshold: 0.1
  ignore_regions: []

capture:
  console_errors: true
  network_failures: true
  ignore_network_patterns: ["favicon\\.ico"]
  full_page: false
  stabilize: true
  timeout_ms: 15000

record:                        # P2-D / P2-I 录屏；默认关闭
  video: false                 # 浏览器录场景与探索主页面；桌面录场景窗口
  keyframes: 3                 # 0~12 张关键帧
  # ffmpeg_path: C:/ffmpeg/bin/ffmpeg.exe  # 省略时依次查 PATH、Playwright 缓存
  desktop:                     # P5-7 桌面录屏参数
    interval_ms: 66            # 16~2000ms（66≈15fps，实际受窗口大小/负载影响）
    max_frames: 1800           # 2~36000；超出保留视频并警告
    max_duration_ms: 120000    # 1000~1800000ms；超出保留视频并警告

temporal:                      # P2-D frames 动作默认值
  frame_count: 8               # 2~10 帧（P5-5 起默认 8）
  interval_ms: 150             # 50~5000ms（P5-5 起默认 150，默认覆盖约 1 秒）
  change_threshold: 0.45       # 0.01~1；相邻帧整屏变化像素占比超过此值记为突变；低于此值但 4×4 单区 ≥50% 记局部突变
  vlm_advisory: false          # 把时序异常拼图交给视觉模型做观察建议（仅参考，不改判定/投票/退出码）
  timeline:                    # P4-2/P4-3 timeline 动作默认值（块级微闪/抖动/卡顿检测）
    mode: raf                  # raf（跟随显示器帧率）| step（虚拟时间驱动，可到 240fps）| screencast（CDP 合成器帧）
    fps: 60                    # 24~240；step 模式按此帧率生成虚拟帧
    duration_ms: 3000          # 200~120000
    block_cols: 10             # 2~64；采样网格列数
    block_rows: 6              # 2~64；采样网格行数
    selector: canvas           # 被采样的画布元素
    region: { x: 0, y: 0, w: 1, h: 1 }  # 画布内 0~1 归一化区域
    channels: luma             # luma 只采亮度 | luma_chroma 追加 Cb/Cr 色度（检测等亮度色闪，P5-1）
    max_width: 960             # P5-4 screencast 截帧宽度上限（320~1920，按视口宽取小；越大解码成本越高）
    flicker_min_hz: 3          # 周期性闪烁频率下限
    flicker_max_hz: 50         # 周期性闪烁频率上限
    flicker_min_amplitude: 4   # 块亮度峰峰值下限（0~255）
    flicker_min_cycles: 2      # 至少几个明暗循环才算闪烁
    jitter_std: 4              # 非周期亮度抖动的标准差下限
    motion_filter: true        # P4-7 过滤全局块均值位移与运动传播候选；强候选（≥6×噪声底）需邻居短窗位移证据（false 回退原行为）
    adaptive_threshold: false  # P5-6 噪声自适应门限：有效幅度/抖动门限 = max(用户门限, 3×块残差噪声底)
    sub_block: false           # P5-3 亚块灵敏度：追加 2× 子网格块内 min/max（raf/step 页面采样与 screencast 解码同口径），补检块均值静默的局部微闪
    sub_block_min_amplitude: 8 # P5-3 子块极值时序峰峰值下限（0~255，独立于块门限）
    drift_min_delta: 10        # P5-2 1 秒窗内累计亮度变化下限（判定下限 10，声明检出线 ≥12/秒）
    drift_min_r2: 0.6          # 漂移线性拟合 R² 下限（单调性门槛）
    drift_scope: local         # local 只报局部漂移（全局慢变按场景过渡过滤）| all 全局也报

engine:                        # P2-E 引擎探针；P3-K 提供引擎桥包（游戏必须有探针，普通 Web 页面可不配）
  kind: custom                 # unity/unreal/godot/cocos/three/phaser/pixi/custom；可用 eyeguard engines 查看
  probe_expr: "window.__EYEGUARD_PROBE__"   # 页面内取快照（对象或返回对象的函数）
  # probe_endpoint: http://127.0.0.1:5203/probe  # 原生引擎 HTTP 探针；配置后端点优先；unreal 必须配置
  probe_timeout_ms: 2000       # 100~30000ms

game:                          # P2-E / P2-G 引擎探针与游历
  dimension: 2d                # 2d 网格游历；3d 导航网格游历（type: game3d 必须写 3d）
  probe_checks:                # 全局探针断言，每个场景都会跑
    - "tiles.walkable[player.row]?.[player.col] === true"
  traversal:
    step_timeout_ms: 1200      # 100~10000ms；3D 默认 4000
    keys:                      # 自定义移动键；3D 默认 WASD
      up: ArrowUp
      down: ArrowDown
      left: ArrowLeft
      right: ArrowRight
    # navmesh:                 # 仅 3D：通道宽度、到达半径、坠落阈值
    #   corridor_width: 1.5
    #   arrive_radius: 0.35
    #   fall_threshold: 2
    # vlm:                     # P3-I 仅 3D：模型选择导航节点目标
    #   enabled: true
    #   goal: "探索场景中的主要区域，优先覆盖尚未访问的导航节点"
    #   max_goals: 4           # 1~20
    #   provider:              # OpenAI 兼容；与 vision.providers 同结构
    #     name: mock-vlm
    #     kind: openai-compatible
    #     model: mock-vlm
    #     base_url: http://127.0.0.1:5207/v1
    script_paths:              # traverse 按名字引用；最多 100 个路径点/节点
      - name: main-route
        waypoints: [[0, 0], [0, 3], [4, 3], [4, 1]]
      # 3D 例：{ name: ring, nodes: [n0, n1, n2, n0] }

library:                       # P2-F 库适配器
  test_command: npm test       # library_run 未写 command 时的默认命令
  report_path: reports/report.json   # 结构化 JSON 报告；相对路径按 cwd 解析；安全容器下必须写 $EYEGUARD_LIBRARY_REPORT_PATH
  cwd: .                       # 省略 = 配置文件所在目录
  env: {}
  timeout_ms: 120000           # 100~600000ms

perf:                          # P2-F 性能适配器
  isolated: true               # 必须显式标记隔离环境，否则结论最高只到需复核
  allow_on_production: false   # 非本机 base_url 默认拒绝压测
  transport: http              # http（默认）| websocket | mqtt | grpc
  duration_ms: 5000            # 100~300000ms
  concurrency: 5               # 1~50
  warmup_ms: 500               # 0~60000ms
  timeout_ms: 3000             # 单请求/握手/发布/调用超时，100~60000ms
  method: GET                  # websocket=GET、mqtt=PUBLISH、grpc=POST
  path: /
  headers: {}                  # 自定义请求头；transport=grpc 时不得覆盖 content-type/te/grpc-timeout/user-agent 或伪头
  max_samples: 2000            # 证据里最多保留的样本数，0~20000
  # metrics_path: /metrics     # 可选指标端点（http(s)），响应必须是 JSON 对象
  websocket:                   # 仅 transport: websocket；其他传输下出现会被拒绝
    message: '{"ping":1}'      # 可选：握手后发送一条文本消息，≤65536 字节
    expect_reply: true         # 默认：有 message 时为 true，否则 false（只测握手）
    reply_timeout_ms: 3000     # 等待首帧，100~60000ms，默认同 timeout_ms
  # mqtt:                      # 仅 transport: mqtt；每条采样独立 CONNECT→PUBLISH→DISCONNECT
  #   topic: eyeguard/load
  #   message: ping
  #   qos: 0                   # 0（不等回执）| 1（等待 PUBACK）
  #   client_id_prefix: eyeguard
  #   # username / password / port / tls；password 必须与 username 同时配置
  # grpc:                      # 仅 transport: grpc；proto 相对配置文件目录
  #   proto: hello.proto
  #   service: demo.Greeter
  #   method: SayHello
  #   request: { name: eyeguard }
  #   # stream: false / port / tls / authority
  baseline:                    # P3-J 性能基线治理；默认关闭
    enabled: false             # true 时缺基线/回退/环境不一致会降到需复核
    tolerance_pct: 20          # p95/p99 允许上浮百分比，0~10000
    min_delta_ms: 10           # 最小增量；与超容差同时满足才判回退，0~60000

embedded:                      # P2-F 仿真 / 串口桥接 / P3-A HIL 嵌入式适配器
  mode: simulation             # simulation（TCP/串口桥接仿真）| hil（硬件在环）| log（纯日志，只进需复核）
  transport: tcp               # tcp | serial（serial 需 embedded.serial 桥接进程）
  host: 127.0.0.1
  port: 9000                   # tcp 的 simulation/hil 必填，1~65535
  # serial:                    # transport: serial 时必填；host/port 不再使用
  #   bridge_command: node
  #   bridge_args: [serial-bridge.mjs]
  #   device: COM3             # 仅通过 EYEGUARD_SERIAL_DEVICE 传给桥接进程
  #   baud_rate: 115200        # 仅通过 EYEGUARD_SERIAL_BAUD 传给桥接进程
  #   # 桥接进程按行输出；启动横幅也应带换行，避免半行被当作首帧响应
  timeout_ms: 1500             # 单帧超时，100~60000ms
  logs: []                     # log 模式必填；相对路径按配置目录解析
  max_log_bytes: 262144        # 单个日志最多读取量，1024~10485760
  # hil:                       # mode: hil 时必填；夹具需提供 POST /power 与 POST /firmware
  #   control_url: http://127.0.0.1:9001
  #   token: my-token          # 可选 Bearer Token
  #   timeout_ms: 15000        # 夹具请求超时，1000~120000ms

gate:
  allow_unknown: false          # 仅影响“无法评估”的 unknown（引擎未启用/无截图/全部模型失败）
  require_all_checks_compiled: true
  risk_budget:                  # 省略 = 不熔断；显式写 0 = 零容忍
    max_deterministic_failures: 0
    max_unknown: 0
    max_visual_conflicts: 0
    max_autonomous_high_issues: 0   # 探索器自主发现的高严重度问题
    max_chaos_high_issues: 0        # 混沌发现的高严重度问题；省略不熔断，显式写 0 = 零容忍
    max_cost_usd: 0.5               # P3-J 模型成本上限；超限或配置上限但存在未计价调用时直接阻断，省略不熔断
  coverage:
    required_scenes: [home]
    required_check_types: [deterministic, vision]
    required_states: []         # 需由 explorer 实际走过的状态标签满足；run 不探索时非空视为未覆盖

review_coverage:              # E-001 审查范围矩阵 + E-002 需求追溯 + E-004 审查完备性统一门禁；默认关闭，不改变既有判定
  enabled: false              # true 时每个审查项必须绑定执行证据或显式不适用；缺失检查项/未编译/证据缺失/适用性未说明均不得 pass
  template: true              # 默认叠加对应项目类型内置审查清单模板；false 只用 requirements
  on_gap: blocked             # blocked（默认）| needs_review
  require_spec_approval: false # E-002 独立强制开关：true 时未通过 spec-approve 的模板/导入/候选自动生成项不得生效（不依赖 spec.enabled）
  sources: []                 # 可选需求来源文件（format: gherkin / openapi / protobuf / state_machine / markdown / sql，路径相对配置目录）
  # candidates_path: candidates.yaml # 可选：模型候选断言/需求文件（配置目录内 JSON/YAML，确定性校验器复核）
  # candidates: []            # 可选：内联模型候选（id/description/scenes/check_types/checks/paths/not_applicable/assertion 等；通过项 origin=candidate，拒绝项记录理由且不生效）
  # sources:
  #   - format: gherkin
  #     path: features/login.feature
  #   - format: openapi       # swagger 视同 openapi
  #     path: openapi.yaml
  #   - format: protobuf      # proto 视同 protobuf
  #     path: proto/service.proto
  #   - format: state_machine
  #     path: state-machine.yaml
  #   - format: markdown      # prd / acceptance 视同 markdown
  #     path: docs/PRD.md
  #   - format: sql           # schema / database-schema 视同 sql
  #     path: schema.sql
  requirements: []
  # 内置模板项 id：TPL-WEB-* / TPL-API-* / TPL-CLI-* / TPL-DESKTOP-* / TPL-GAME2D-* / TPL-GAME3D-* / TPL-LIBRARY-* / TPL-PERF-* / TPL-EMBEDDED-*
  # requirements:
  #   - id: REQ-HOME
  #     description: 首页导航与主按钮可用
  #     category: functional
  #     source: docs/PRD.md#首页          # 可选：需求来源（PRD/OpenAPI/验收标准等）
  #     paths: ["src/pages/home/**"]       # 可选：E-003 变更影响 glob（相对配置目录）
  #     scenes: [home]
  #     check_types: [deterministic]
  #     checks: ["页面存在主标题"]
  #     not_applicable: false
  #     # not_applicable: true
  #     # not_applicable_reason: 纯审美判断不纳入自动化

vision:
  enabled: false               # true 时至少两个 provider，名称不可重复
  only_on_diff: true           # 像素差异未超阈值且有基线时跳过调用
  require_agreement: true      # 有 provider 调用失败时是否要求完整交叉验证
  cache:
    enabled: true
    max_entries: 1000          # 缓存目录最多保留条目数，超出按最久未修改清理
    dir: .eyeguard/cache/vision
  providers: []

critic:                        # P2-C 界面评审；默认关闭，最多只进需复核
  enabled: false
  providers: []                # 省略 = 使用 vision.providers 全部；至少两个
  require_agreement: true      # 可用模型不足两个时只算规则层
  design_rules:
    contrast_min: 4.5          # WCAG AA 对比度下限
    min_spacing_px: 8          # 相邻交互元素最小间距
    disallow_overlap: true
    disallow_overflow: true

explorer:                      # P2-A/P2-B/P2-H 自主探索（web / desktop）；用 eyeguard explore 运行
  enabled: false               # true 时必须配置 provider
  goal: 探索核心业务流程，发现死按钮、交互异常与界面缺陷
  strategy: state-machine      # 只支持 state-machine
  allow_combinations: true     # Composer 组合动作（仅 Web）；为 true 时即使 chaos.enabled=false 也会运行组合实验
  record_video: false          # P2-D/P2-I：探索录屏（Web 页面或桌面窗口）；需要 ffmpeg
  settle_ms: 300               # 每次操作后等待稳定与采集的时长
  max_elements: 40             # 每步喂给决策模型的可交互元素上限
  verify_repro: true           # 对问题做全新页面重放与最小化
  invariant_checks: [no_horizontal_overflow]
  strategy_migration:          # P3-G 跨项目策略迁移；默认关闭，档案总会自动记录
    enabled: false
    max_sources: 3             # 1~5；最多参考多少个其它项目的档案
    max_hints: 6               # 0~10；最多注入多少条迁移提示
  budget:
    max_steps: 20
    max_minutes: 10
    max_tokens: 200000
  provider:
    name: explorer-planner
    kind: openai-compatible
    model: openai/gpt-4o-mini
    base_url: https://openrouter.ai/api/v1
    api_key_env: OPENROUTER_API_KEY
    timeout_ms: 60000
    max_tokens: 800
    temperature: 0
    pricing:                   # 可选；用于统计探索成本
      input_per_million: 0.15
      output_per_million: 0.6
  chaos:                       # P2-B 混沌探索（仅 Web）；默认关闭
    enabled: false
    strategies: [mutation, chaos_mode, seam_probe, llm_hypothesis]
    max_hypotheses: 2          # 0~5；0 关闭 LLM 假设
    allow_on_production: false # 非本机 base_url 默认拒绝，必须显式允许
    budget:
      max_steps: 20
      max_minutes: 3
      max_tokens: 60000

causal:                        # P3-C 跨系统因果假设；默认关闭，有据假设只进需复核
  enabled: false               # true 时必须配置 provider
  max_hypotheses: 5            # 1~10；每次运行最多保留的假设数
  max_evidence: 60             # 10~200；喂给模型的证据条目上限
  # provider:                  # 因果假设模型（OpenAI 兼容；与 explorer.provider 独立）
  #   name: causal-hypothesis
  #   kind: openai-compatible
  #   model: openai/gpt-4o-mini
  #   base_url: https://openrouter.ai/api/v1
  #   api_key_env: OPENROUTER_API_KEY
  #   timeout_ms: 60000
  #   max_tokens: 1200
  #   pricing:                 # 可选；用于统计因果假设成本
  #     input_per_million: 0.15
  #     output_per_million: 0.6

joint:                         # P3-H 多适配器联合场景；默认关闭
  enabled: false               # true 时顶层 scenes 必须为空，改用 scenarios[].channels[].scenes
  scenarios:
    - name: api-ui-create      # run --scene 按联合场景名过滤
      channels:                # 2~10 个；至少两种适配器；桌面通道不支持
        - name: api            # 合法标识符；联合检查用 channels.api 访问
          type: api
          base_url: http://127.0.0.1:5219
          scenes:
            - name: joint-api-create
              actions:
                - request:
                    name: create
                    method: POST
                    url: /api/products
                    json: {title: 示例商品, price: 18}
          extracts:            # 只能从 api / cli / library / perf / embedded 提取
            - name: productId
              expr: body.id
            - name: apiSecret
              expr: body.secret
              sensitive: true   # 结果/报告/joint.json/MCP 脱敏；API/CLI 证据按通用规则脱敏
        - name: ui
          type: web
          scenes:
            - name: joint-ui-product
              actions:
                - goto: "/product/{{productId}}"   # 只能引用前面通道的 extracts
              checks:
                - type: deterministic
                  expr: "document.title.length > 0"
                  description: 页面可打开
      checks:                  # 只支持 deterministic / protocol / metric，必须带 expr
        - type: deterministic
          expr: "channels.api.verdict === 'pass' && channels.ui.verdict === 'pass'"
          description: API 与 Web 通道均通过
```

API 适配器配置（完整示例见 `examples/api-demo/eyeguard.yaml`）：

```yaml
project: api-demo
type: api
api:
  base_url: http://127.0.0.1:5204
  timeout_ms: 10000
  headers:                  # 公共请求头；产物不会保存请求头
    x-eyeguard-client: acceptance
start_command: node server.mjs   # 可选；运行前启动、结束后回收
ready_wait_ms: 15000
scenes:
  - name: catalog
    actions:
      - request: /health
      - request:
          name: list
          url: /api/products
          query: { page: 1 }
    checks:
      - type: protocol
        expr: "request('list').status === 200 && header('content-type').includes('json')"
        description: 商品列表返回 200 与 JSON
      - type: deterministic
        expr: "matchesSchema(body, { type: 'object', required: ['items'] })"
        description: 响应结构包含 items
      - type: metric
        expr: "latencyP95() < 1000"
        description: p95 延迟低于 1 秒
```

CLI 适配器配置（完整示例见 `examples/cli-demo/eyeguard.yaml`）：

```yaml
project: cli-demo
type: cli
cli:
  cwd: .                    # 相对配置文件目录
  timeout_ms: 15000
  watch_files:              # 用于计算 changedFiles 的文件，最多 20 项
    - data/tasks.json
scenes:
  - name: task-lifecycle
    actions:
      - exec:
          name: add
          command: node tools/task-cli.mjs add "写验收报告"
          expect_exit: 0     # 可选；非 0 记为动作失败
          env: { TZ: UTC }   # 产物只记录键名，不记录值
    checks:
      - type: deterministic
        expr: "exitCode === 0 && stdout.includes('created task')"
        description: 命令成功并输出创建结果
      - type: protocol
        expr: "lastExec.changedFiles.includes('data/tasks.json')"
        description: 任务文件被写入
      - type: metric
        expr: "durationMs < 5000"
        description: 命令在 5 秒内完成
```

API 检查上下文：`status`、`headers`、`body`、`text`、`latencyMs`、`requests`，以及 `header(name)`、`request(name)`、`get(value, path)`、`matchesSchema(value, schema)`、`p95(values)`、`latencyP95()`、`allRequestsOk()`。最新请求填充顶层字段，`request(name)` 用于回看之前的请求。

CLI 检查上下文：`exitCode`、`stdout`、`stderr`、`durationMs`、`executions`、`lastExec`，以及 `fileExists(path)`、`fileText(path)`、`fileHash(path)`、`execution(name)`、`unchanged()`、`p95`、`get`；路径相对配置文件目录解析。

库 / 性能 / 嵌入式动作与上下文（P2-F，完整示例见 `examples/library-demo`、`examples/perf-demo`、`examples/embedded-demo`）：

```yaml
# 库适配器
project: library-demo
type: library
library:
  test_command: node test-runner.mjs
  report_path: reports/library-report.json
scenes:
  - name: test-suite
    actions:
      - library_run:
          name: suite
          # command: node test-runner.mjs --changed  # 可选，覆盖默认命令
          # cwd: subpackage
          # report_path: reports/other.json
          # timeout_ms: 60000
    checks:
      - type: protocol
        expr: "report.failed === 0"
        description: 测试报告失败数为 0
      - type: deterministic
        expr: "exitCode === 0 && report.benchmark.ops_per_sec >= 10000"
        description: 退出码为 0 且基准吞吐达标
```

```yaml
# 性能适配器
project: perf-demo
type: perf
base_url: http://127.0.0.1:5210
start_command: node server.mjs
perf:
  isolated: true
  duration_ms: 1500
  concurrency: 4
  warmup_ms: 200
  metrics_path: /metrics
scenes:
  - name: fast-load
    actions:
      - load:
          name: fast
          path: /
          duration_ms: 1500
          concurrency: 4
    checks:
      - type: metric
        expr: "errorRate === 0 && p95Ms < 500"
        description: 无失败且 p95 低于 500ms
```

```yaml
# 性能适配器（WebSocket 往返；同一服务同时提供 /ws 与 /metrics）
project: perf-demo-ws
type: perf
base_url: http://127.0.0.1:5210
perf:
  isolated: true
  transport: websocket
  path: /ws
  metrics_path: /metrics
  websocket:
    message: '{"ping":1}'
    expect_reply: true
    reply_timeout_ms: 1500
scenes:
  - name: ws-echo
    actions:
      - load:
          name: echo
          path: /ws
    checks:
      - type: metric
        expr: "errorRate === 0 && replyBytes > 0 && p95Ms < 1000"
        description: WebSocket 往返成功且 p95 低于 1000ms
      - type: protocol
        expr: "metrics.wsConnections > 0 && metrics.wsMessages > 0"
        description: 指标端点记录到 WebSocket 连接与消息
```

```yaml
# 性能适配器（MQTT 发布；HTTP /metrics 与 broker 可分开端口）
project: perf-demo-mqtt
type: perf
base_url: http://127.0.0.1:5215
perf:
  isolated: true
  transport: mqtt
  metrics_path: /metrics
  mqtt:
    topic: eyeguard/load
    message: ping
    qos: 1
    port: 5217
scenes:
  - name: mqtt-publish
    actions:
      - load:
          name: publish
    checks:
      - type: metric
        expr: "errorRate === 0 && replyBytes > 0 && p95Ms < 1000"
        description: MQTT 发布成功且 p95 低于 1000ms
      - type: protocol
        expr: "metrics.mqttMessages > 0"
        description: 指标端点记录到 MQTT 消息
```

```yaml
# 性能适配器（gRPC 一元调用；按本地 .proto 编解码）
project: perf-demo-grpc
type: perf
base_url: http://127.0.0.1:5216
perf:
  isolated: true
  transport: grpc
  metrics_path: /metrics
  grpc:
    proto: hello.proto
    service: demo.Greeter
    method: SayHello
    port: 5218
    request:
      name: eyeguard
      count: 2
scenes:
  - name: grpc-call
    actions:
      - load:
          name: unary
    checks:
      - type: metric
        expr: "errorRate === 0 && replyBytes > 0 && p95Ms < 1000"
        description: gRPC 调用成功且 p95 低于 1000ms
      - type: protocol
        expr: "metrics.grpcCalls > 0"
        description: 指标端点记录到 gRPC 调用
```

```yaml
# 嵌入式适配器（TCP 仿真）
project: embedded-demo
type: embedded
start_command: node device-sim.mjs 5211
ready_wait_ms: 400
embedded:
  mode: simulation
  transport: tcp
  host: 127.0.0.1
  port: 5211
  timeout_ms: 1500
  logs: [device.log]
scenes:
  - name: protocol-session
    actions:
      - frame:
          name: ping
          send_json: { cmd: ping }       # 与 send 二选一；send 用于原始文本行
          expect_json: { ok: true, pong: true }   # 深度相等
          expect_within_ms: 500          # 可选 RTT 时限
          # expect_text: pong
          # timeout_ms: 1500
    checks:
      - type: protocol
        expr: "framesOk === 1 && framesFailed === 0 && maxRttMs < 500"
        description: 帧协议与时限通过
```

```yaml
# 嵌入式串口/CAN 外部桥接：EyeGuard 只与桥接进程的 stdin/stdout 交换文本行
project: embedded-serial
type: embedded
embedded:
  mode: simulation
  transport: serial
  serial:
    bridge_command: node             # 真实项目可换成 socat / 厂商 SDK / CAN 网关客户端
    bridge_args: [serial-bridge.mjs] # 相对路径按配置目录解析
    device: COM3                     # 通过 EYEGUARD_SERIAL_DEVICE 传入
    baud_rate: 115200                # 通过 EYEGUARD_SERIAL_BAUD 传入
  timeout_ms: 1500
scenes:
  - name: serial-session
    actions:
      - frame:
          name: ping
          send_json: { cmd: ping }
          expect_json: { ok: true, pong: true }
          expect_within_ms: 500
```

```yaml
# 嵌入式 HIL（夹具监听 5212，设备监听 5211；夹具接口见 examples/embedded-demo/hil-fixture.mjs）
project: embedded-hil
type: embedded
start_command: node hil-fixture.mjs 5212 5211
embedded:
  mode: hil
  transport: tcp
  host: 127.0.0.1
  port: 5211
  hil:
    control_url: http://127.0.0.1:5212
scenes:
  - name: hil-recovery
    actions:
      - hil_power:
          off_ms: 300
          wait_ready_ms: 5000
          frame:                             # 恢复后的验证帧
            send_json: { cmd: read }
            expect_json: { ok: true, temp: 23.5 }
      - hil_firmware:
          action: rollback                   # flash 或 rollback
          version: "0.9.0"
          frame:
            send_json: { cmd: version }
            expect_json: { ok: true, version: "0.9.0" }
    checks:
      - type: protocol
        expr: "hilOk === 2 && timing.p95RttMs < 1000 && jitterMs >= 0"
        description: HIL 控制与 RTT 抖动可统计
```

库检查上下文：`exitCode`、`stdout`、`stderr`、`durationMs`、`report`、`reportError`、`runs`、`lastRun`、`run(name)`、`get()`。每次 `library_run` 自动追加两项检查：退出码为 0、报告可解析；报告缺失、非法 JSON 或早于本次运行（旧产物）都会失败。报告文件上限 8MB，stdout/stderr 会截断后入证据。安全容器下 `library.report_path` 必须位于 `cwd` 内，宿主把它映射到独立输出目录，并注入容器路径 `EYEGUARD_LIBRARY_REPORT_PATH=/output/<相对路径>`；测试命令必须使用该环境变量写报告，`/workspace` 保持只读。宿主读取报告时会拒绝解析后越出输出目录的路径。

性能检查上下文：`total`、`success`、`failure`、`errorRate`、`rps`、`transport`、`replyBytes`、`p50Ms`、`p95Ms`、`p99Ms`、`minMs`、`maxMs`、`windows`、`metrics`、`metricError`、`loads`、`lastLoad`、`load(name)`、`windowFailureTotal()`、`get()`。每轮 `load` 自动追加“至少有一个成功请求”；`windows` 为逐秒窗口（count/failures/rps/p95Ms），`metrics` 来自 `metrics_path`（JSON 对象）。未设置 `perf.isolated: true` 时结论最高只能到需复核；非本机 `base_url` 默认在加载配置时拒绝。

嵌入式检查上下文：`framesOk`、`framesFailed`、`minRttMs`、`p50RttMs`、`p95RttMs`、`maxRttMs`、`jitterMs`、`timing`、`frames`、`hilActions`、`hilOk`、`hilFailed`、`hil(name)`、`frame(name)`、`logs`、`logText`、`logFiles`、`get()`。每帧自动追加“符合协议与时限预期”（无预期时为“收到响应”）；HIL 模式还会自动追加每次控制、至少一次掉电/固件动作、控制后有成功验证帧、RTT 可统计四项检查。`embedded.mode: log` 不建立连接，`frame` 动作在加载配置时被拒绝，结论最高只到需复核；HIL 控制接口不可达会作为执行错误阻断，未执行掉电/固件动作或缺少成功验证帧则只标记低可靠并降级。

桌面适配器配置（Windows 示例见 `examples/desktop-demo/eyeguard.yaml`；Linux 使用同一 `desktop` 配置，窗口标题/进程名/控件名语义一致，见 1.12.1）：

```yaml
project: desktop-demo
type: desktop
start_command: powershell -NoProfile -ExecutionPolicy Bypass -File app.ps1
ready_wait_ms: 2500
desktop:
  window_title: 火眼桌面验收演示        # 匹配窗口标题（正则或原生标题）
  process_name: powershell              # 可选；进一步限定进程
  logs: [demo.log]                      # 相对配置文件目录；日志进入 logText()/logHasError()
  timeout_ms: 10000                     # 每次桌面助手操作等待窗口的超时（Windows UIA / Linux AT-SPI）
  retries: 1                            # 额外尝试次数 0~3；只读动作总可重试，变更动作仅未找到窗口/控件时重试
  retry_backoff_ms: 400                 # 两次尝试间隔 0~5000ms
  control_timeout_ms: 2000              # 等待控件出现的轮询时长 200~15000ms
record:                                 # P2-I 桌面录屏；需要 ffmpeg
  video: true                           # 场景结束后合成 WebM
  keyframes: 3                          # 关键帧数量
  desktop:                              # P5-7 可选：默认 66ms≈15fps / 1800 帧 / 120s
    interval_ms: 66
    max_frames: 1800
    max_duration_ms: 120000
scenes:
  - name: 保存流程
    actions:
      - fill:
          selector: nameBox
          value: 火眼验收
      - click: saveButton
      - wait_ms: 400
      - screenshot: saved
    checks:
      - type: deterministic
        expr: "controlExists('saveButton') && control('saveButton').enabled"
        description: 保存按钮存在且启用
      - type: deterministic
        expr: "logText().includes('已保存') && !logHasError()"
        description: 保存日志写入且无错误
```

桌面检查上下文：`window`、`process`、`controls`、`logs`、`logText()`、`logHasError()`、`control(name)`、`controlExists(name)`、`controlCount()`、`controlsOfType(type)`、`windowSize()`、`alive()`、`noCrash()`、`fileExists()`、`fileText()`、`get()`。桌面只支持 `wait` / `screenshot` / `click` / `fill` / `press` 动作与 `deterministic` / `vision` / `subjective` 检查；`probe`、`protocol`、`metric` 会被拒绝。UI Automation 辅助脚本每次运行生成在运行目录的 `desktop-helper.ps1`。桌面基线按实际窗口尺寸记录 viewport，高 DPI 或不同显示器建议单独基线。

桌面录屏（P2-I）与浏览器录屏不同：后台 PowerShell 按 `record.keyframes` 之外的固定 250ms 间隔抓取窗口为 JPEG，优先用 `PrintWindow` 直接渲染窗口自身内容（被其他窗口遮挡不会截到别家画面），失败或整帧单色时才回退屏幕抓取；停止后由 ffmpeg 的 `image2pipe` 通道合成 VP9 WebM，再从原始帧复制关键帧；原始帧在成功后删除，`record-meta.json` 保留帧数、直接抓窗口的帧数（`window_frames`）、窗口尺寸与是否截断。录屏按固定初始窗口尺寸采集；回退屏幕抓取时，窗口移动、缩放、被遮挡或显示器休眠仍可能造成裁切/黑帧。最长 600 帧（约 150 秒），达到上限时结论保持成功并给出截断警告。`record.video` 与 `explorer.record_video` 对桌面均有效；找不到 ffmpeg、录屏启动失败或录制没有产生画面时，`recording.status` 为 `error`，结论最高只到需复核。

适配器边界：

- `api` 只支持 `request` 与 `wait` 动作；`cli` 只支持 `exec` 与 `wait` 动作；`library` 只支持 `library_run` 与 `wait`；`perf` 只支持 `load` 与 `wait`；`embedded` 仿真模式支持 `frame` 与 `wait`；`desktop` 只支持 `wait` / `screenshot` / `click` / `fill` / `press`；跨适配器的动作在加载配置时直接报错。
- `game2d` / `game3d` 复用浏览器通道；`game2d` 使用 `game.dimension: 2d`（可省略），游历基于 `tiles.walkable` 与整数 `player.col/row`；`game3d` 必须写 `game.dimension: 3d`，游历基于 `navmesh.nodes/edges` 与浮点 `player.x/y/z`；2D 脚本路径用 `waypoints`，3D 用 `nodes`，装错字段会在加载配置时直接报错。
- API/CLI/库/性能/嵌入式的 `vision`、`probe`、`traverse`、`frames`、控制台与网络采集均为 `not_applicable`，不会伪装成通过；桌面与游戏页面的适用性见各自声明。
- API/CLI 不使用截图基线，`baseline` 与 `diff` 标记为不适用；桌面使用原生窗口截图建立基线，并按窗口实际尺寸记录 viewport。
- API 的 `request` 可写 `body`（字符串）或 `json`（对象）二选一；相对 URL 必须配置 `api.base_url` 或顶层 `base_url`。
- CLI 的 `exec` 通过 shell 执行，**配置文件与代码同等可信，不要运行来路不明的配置**。

检查项类型：

- `deterministic`：`expr` 或内置短语（`无控制台 error`、`无资源 404` 等，仅 Web）；
- `protocol`：`expr` 对 API / CLI / 库 / 性能 / 嵌入式的协议契约求值，失败计为阻断；
- `metric`：`expr` 对延迟、时长、吞吐等指标求值，失败计为阻断；
- `vision`：`text` 描述要判断的内容，交给视觉模型（仅 Web）；
- `probe`：`expr` 对最近一次探针快照求值（P2-E，仅 Web）；
- `subjective`：只列入人工项，不参与自动结论；
- 无法识别的检查项编译为 `uncompiled`，按 `require_all_checks_compiled` 处理；
- 当前适配器不支持的检查项标为 `not_applicable`，不计入通过。

内置确定性短语：`无控制台 error` / `无控制台报错` / 无未捕获异常；`无资源 404` / 无网络失败。

`expr` 在页面上下文中求值，返回真值即通过。注意：它通过页面 `eval` 执行，**配置文件与代码同等可信，不要运行来路不明的配置**；开启 CSP 的站点可能拒绝求值，此时断言会明确失败而不是静默通过。

E-102 客观 UI 预言机（Web 页面 `deterministic.expr` 可直接调用注入的 `ui.*`，每个函数返回 `{ ok, count, issues, ... }`，常写作 `ui.overlap().ok`）：`ui.overflow()`（元素溢出/超出视口）、`ui.overlap()`（可见交互元素相互遮挡，忽略父子嵌套）、`ui.truncation()`（文本被 hidden/clip/ellipsis 截断）、`ui.hitTargets(min=24)`（交互控件点击热区小于阈值）、`ui.focusOrder()`（正 tabindex/负 tabindex 违反自然焦点顺序）、`ui.keyboardOperable(selector)`（目标不可见/禁用/不可聚焦或缺少 role）、`ui.contrast(min=4.5)`（按 WCAG AA 计算文本与有效背景对比度，大字号阈值按比例放宽到 3）、`ui.viewport()`（当前视口出现文档横向滚动）、`ui.audit()`（聚合上述检查）。响应式断点通过不同 `viewport` 配置（如 375px 与 1280px）分别运行验证；这些规则只覆盖可客观测量的 DOM/几何/可访问性属性，不做审美、品牌或主观喜好自动评分。

引擎探针与游历动作（P2-E）：

```yaml
actions:
  - goto: /
  - traverse: 30          # 随机游历 30 步
  - traverse: main-route  # 按 script_paths 名字走脚本路径
  - probe: final          # 采集快照写入 scenes/<scene>/probes/final.json
  - screenshot: final
```

`type: probe` 检查项用 `expr` 对**最近一次 `probe` 动作的快照**求值（Node 侧 `node:vm`，不受页面 CSP 影响）。2D 快照约定：

```json
{
  "player": { "col": 2, "row": 1 },
  "tiles": {
    "cols": 3,
    "rows": 2,
    "walkable": [[1, 0, 1], [1, 1, 1]]
  }
}
```

`walkable` 可以是布尔或 1/0，`player.col/row` 必须是整数，坐标索引为 `walkable[row][col]`。配置 `engine.probe_endpoint` 后改用 HTTP GET 采集（返回 JSON 快照），优先级高于页面表达式；页面内默认读取 `window.__EYEGUARD_PROBE__`。

3D 游戏（`type: game3d`）只要求探针快照是 JSON 对象，字段语义由 `game.probe_checks` 自行约定；随仓库交付的演示使用以下契约（完整示例见 `examples/game3d-site/eyeguard.yaml`）：

```json
{
  "player": { "visible": true, "x": 0, "y": 0, "z": 0 },
  "camera": { "x": 0, "y": 2.4, "z": 7.2, "fov": 55, "valid": true, "visible": true },
  "skeleton": { "root": "root", "mounted": true, "missing": [] },
  "materials": { "status": "ready", "loaded": ["armor", "trim", "visor"], "missing": [] }
}
```

```yaml
game:
  dimension: 3d
  probe_checks:
    - "camera.valid === true && camera.visible === true"
    - "skeleton.mounted === true && skeleton.missing.length === 0"
    - "materials.status === 'ready' && materials.missing.length === 0"
```

3D 的 `probe_checks` 会附加到每个场景，检查失败计入确定性失败与风险预算；桌面的 `explore` 已支持（P2-H，Windows UIA；Linux AT-SPI 探索通道未单独验收），混沌/组合动作与不变式在加载配置时直接拒绝并说明后续阶段，不会静默跳过。`vision` 与 `critic` 对游戏页面与桌面可用；录屏对浏览器与 Windows 桌面场景/探索都可用（桌面 P2-I）。

3D 导航网格游历（P2-G）需要探针同时暴露 `navmesh` 与 `player.x/y/z`：

```json
{
  "player": { "x": 0, "y": 0, "z": 0, "visible": true },
  "navmesh": {
    "floor_y": 0,
    "nodes": [{ "id": "n0", "x": 0, "z": 0 }, { "id": "n1", "x": 0, "z": -2 }],
    "edges": [["n0", "n1"]]
  }
}
```

- 节点 id 必须唯一且非空，`x`/`z` 必须是数字；边支持 `[from, to]` 或 `{ from, to }`，必须引用存在的节点、不能自环，重复边自动去重；
- `floor_y` 可选，默认 0；寻路只在 x/z 平面进行，y 用于坠落检测；`player.x/y/z` 必须是数字；
- 游历用最近的节点作为起点，沿导航边逐节点行走；3D 脚本路径用 `nodes` 指定节点 id，不是坐标。

```yaml
game:
  dimension: 3d
  traversal:
    step_timeout_ms: 8000   # 3D 默认 4000，范围 100~10000
    navmesh:
      corridor_width: 1.2   # 允许偏离导航边的最大距离（全宽）
      arrive_radius: 0.3    # 到达节点的判定半径，必须小于 corridor_width 的一半
      fall_threshold: 1.5   # 低于 floor_y 多少判为坠落
    script_paths:
      - name: ring
        nodes: [n0, n1, n2, n3, n4, n5, n0]
```

3D 游历的判定顺序：先 `fell_out`（y 低于地面超过阈值），再 `out_of_map`（超出节点包围盒 + 通道半宽），再 `off_navmesh`（到最近导航边的距离超过通道半宽）。单步内超过约 700ms 没有靠近目标即判 `stuck`；探针连续 3 次读取失败判 `probe_error`；脚本路径节点不存在、相邻节点之间没有导航边或当前节点无法连通首节点，都判 `waypoint_blocked`。配置校验会拒绝 `arrive_radius * 2 >= corridor_width`，避免到达判定与偏离检测互相冲突。

3D VLM 目标驱动游历（P3-I）让模型只负责“去哪”，底层仍由导航网格保底：

```yaml
game:
  dimension: 3d
  traversal:
    vlm:
      enabled: true
      goal: "探索场景中的主要区域，优先覆盖尚未访问的导航节点"   # 写进系统提示词
      max_goals: 4               # 1~20，最多让模型选几次目标
      provider:                  # 与视觉模型同结构（含 api_key_env / pricing）
        name: mock-vlm
        kind: openai-compatible
        model: mock-vlm
        base_url: http://127.0.0.1:5207/v1
        timeout_ms: 15000
        max_tokens: 400
        temperature: 0
scenes:
  - name: vlm-explore
    actions:
      - traverse: { mode: vlm, steps: 30, screenshots: true }
```

- 每次决策会带当前截图、当前节点/坐标、已访问集合、剩余步数、节点列表与边、最近 8 次决策；模型只能返回 `{"thought","target_node","done"}`，不能给坐标、按键或任意脚本；
- 目标节点必须存在且与当前节点连通：不存在会触发一次解析重试，仍失败记 `vlm_error`；不连通直接记 `goal_unreachable`。两类都只进**需复核**且不移动角色；真正的卡住/偏离/坠落仍按确定性发现**阻断**；
- 模型响应 JSON 解析失败只重试一次（自动追加纠正消息），传输错误或 HTTP 错误不重试；重试消耗的 token 与费用会累加；
- 每次决策截图写入 `scenes/<scene>/traverse/vlm-goal-NN.png`，思考、目标、路线、hop 数、尝试次数、token 与成本写入 `traverse-N.json` 的 `vlm` 字段；结束原因有 `done` / `max_goals` / `step_limit` / `error`；
- `game.traversal.vlm` 仅 `game3d` 支持，启用时必须配置 `provider`；`traverse.mode=vlm` 不接受 `path`，目标完全由模型选择。结果、Markdown/HTML 报告、控制台与 MCP 都会显示 VLM 决策数与模型调用成本。

游历发现与结论：

| 发现 | 维度 | 判定 | 严重度与结论 |
| --- | --- | --- | --- |
| `stuck` | 2D / 3D | 2D 按方向键后 `player.col/row` 在 `step_timeout_ms` 内没有变化；3D 在步进超时内持续没有靠近目标节点 | high → 阻断 |
| `inside_wall` | 2D | 角色坐标落在 `walkable[row][col] === false` 的格子 | high → 阻断 |
| `out_of_map` | 2D / 3D | 2D 超出 `tiles.cols × tiles.rows`；3D 超出节点包围盒外扩通道半宽 | high → 阻断 |
| `off_navmesh` | 3D | 角色到最近导航边的距离超过 `corridor_width / 2` | high → 阻断 |
| `fell_out` | 3D | `player.y` 低于 `navmesh.floor_y - fall_threshold` | high → 阻断 |
| `waypoint_blocked` | 2D / 3D | 2D 路径点不可走或无法在步数预算内到达；3D 节点不存在、相邻无边或不可连通 | high → 阻断 |
| `probe_error` | 2D / 3D | 探针未配置、超时、返回非对象或缺少坐标/地图/导航字段 | high → 阻断 |

- 2D 每步移动前采集快照，移动后轮询到坐标变化或超时；3D 每跳轮询前先松开按键再采快照，避免探针响应延迟导致冲过节点；证据截图写入 `scenes/<scene>/traverse/evidence-NN-<kind>.png`；
- 随机游历用固定种子（2D `<scene>:random`，3D `<scene>:navmesh`），同一场景每次走同一条路线，便于复现；
- 2D 覆盖率 = 已访问可走格子 / 可走格子总数；3D 覆盖率 = 已访问导航节点 / 节点总数；游历因步数上限结束但仍有未访问目标时，结论进**需复核**；
- 游历产物为 `scenes/<scene>/traverse-N.json`（schema `eyeguard.traverse/2`）；3D 额外落盘节点坐标、边、通道宽度、到达半径、坠落阈值与 `floor_y`；
- `probe` 动作只采集落盘，不改变结论；探针检查失败与确定性检查失败一样计入风险预算。

帧间采样动作（P2-D）：

```yaml
actions:
  - goto: /checkout
  - wait_ms: 300
  - frames: 6            # 或 frames: { count: 6, interval_ms: 150 }
  - screenshot: shot
```

`frames` 会按间隔连续截图并立即与上一帧比较，默认值来自顶层 `temporal`；动画页面建议显式写 `interval_ms`。

视觉时序动作（P4-2/P4-3）：

```yaml
actions:
  - goto: /?bug=flicker
  - wait_ms: 500
  - timeline: { duration_ms: 2000 }                  # 继承全局 mode，默认 raf 60fps
  - timeline: { duration_ms: 2000, fps: 120, mode: step }  # 虚拟时间 120fps 采样
  - timeline: { duration_ms: 2500, mode: screencast }      # CDP 合成器帧，Web 通用（含非游戏页面）
```

`timeline` 在场景运行器内按 10×6（可配）网格统计块亮度序列，检测 `flicker`（3~50Hz 周期性闪烁）、`jitter`（非周期亮度抖动，含单帧阴影）、`drift`（1 秒滑窗线性回归的缓慢漂移）与 `stutter`（仅 `raf` 模式，帧间隔卡顿）。`raf`/`step` 在页面内以 rAF 回调逐帧读取画布（兼容游戏 2D/3D canvas）；`screencast` 通过 CDP `Page.startScreencast` 抓取浏览器合成器输出（PNG，宽度上限 `max_width` 默认 960、可配 320~1920；P5-4 起帧回调只做确认回执与入队，PNG 解码与块均值在 worker 线程完成，解码不再拖低出帧率；本机实测约 59.5~60fps≈合成器上限，虚拟化 CI runner 不承诺同等帧率），适用于任意 Web 页面且不要求页面配合，但只有页面内容变化时才出帧（静态页可能仅 1 帧）。L1-1 起每次运行都做采样充分性守卫：帧数 ≥6、有效帧率 ≥2.5×`flicker_min_hz`、时长至少覆盖 `flicker_min_cycles` 个最低频周期，任一不满足即 `status: unknown`、场景升为需复核并在 reason 写明缺口（如「静态页仅 1 帧」「采样帧数不足（3/6）」）；噪声自适应把幅度门限抬到校准可靠线 6~8 以上同样判采样不足。采到但未覆盖完整声明频带的（如 60fps 只到 24Hz、声明上限 50Hz）不改变判定，只在摘要与产物 `coverage` / `runs[].sampling` 标注覆盖上限与完整覆盖所需帧率；`timeline.json` 追加 `coverage` 对象与每段 `sampling` 明细。周期性频率先由零交叉估计，再以 128 点 FFT（Hann 窗、抛物线插值）频谱峰值修正，丢帧导致的跨零低计会被频谱纠正；功率占比按补零系数 `FFT_SIZE/take` 归一化，低帧率（补零前样本数 <128）下周期判定不被样本数稀释。2026-12-05 起处理 screencast 成簇出帧的非均匀采样：帧间隔 p95 > 中位间隔×1.8+4ms 时，去趋势改用与均匀采样等跨度的**时间窗**（帧数窗在长停顿下会被压得短于半个闪烁周期，把信号自身当趋势扣掉），并在频谱占比被摊薄时用过零规则性兜底（峰占比 ≥0.15、过零变异系数 ≤0.35 且过零数 ≥2×`flicker_min_cycles` 仍判周期）——CI 14.5fps + 500ms 停顿下 1.2Hz 锚点由零检出恢复为稳定检出。P4-7 起 jitter 候选再做频率分离过滤（`motion_filter`，默认开启；2026-12-05 起双轨判据）：① 全局位移——候选帧前后 ±0.4s 窗口的块均值台阶在 ≥50% 块上幅度 ≥ `flicker_min_amplitude` 即判定为场景过渡/全局亮度渐变（方向不限，阶跃边沿拖出的反向残差峰一并抑制），不告警；② 运动传播——邻域（±2 块）内 ≥2 个块在 ±0.25s 内出现同向残差事件且帧号不同（物体在块间移动而非原地闪烁）时判定为运动，不告警。其中峰值 ≥6×块噪声底的强候选要求邻居在 0.1s 短窗均值上出现同向位移 ≥ `flicker_min_amplitude` 才抑制——单帧噪声尖峰对短窗均值贡献不足门限，σ2 下单帧 15/30 脉冲不再被邻块巧合压掉；噪声量级候选沿用邻居同向越限即抑制。被过滤数量计入 `visualTimeline.suppressed` 与产物 `runs[].suppressed`，摘要追加「已过滤 N 项低频/运动候选」。L1-2 起逐候选留证：每个被抑制候选记录块坐标、帧区间、幅度、原因（全局位移/运动传播/全局慢变/周期去重）写入 `timeline.json` 的 `suppression.candidates`，摘要按原因拆分计数；候选幅度 ≥ 同因候选中位 1.5×（同一原因至少 4 项）且越过绝对下限（慢变 `max(2×drift_min_delta, 20)`、抖动/闪烁 `4×flicker_min_amplitude`）时标 `escalate` 并把场景升为需复核；确有抑制且 `motion_filter` 开启时自动关闭过滤复跑一次，`suppression.audit` 记录额外候选数与分类计数（只展示、不改变判定）。P5-2 起再做缓慢漂移检测：每块做 1 秒滑窗（窗长按帧率取 1s、半窗步进）最小二乘线性回归，`|斜率|×窗跨度` ≥ `drift_min_delta`（默认 10，声明检出线 ≥12/秒）且 R² ≥ `drift_min_r2`（默认 0.6）判为 `drift`，被漂移命中的块不再重复报 jitter；2026-12-05 起非均匀采样（判定同去趋势）改按墙钟时间切 1 秒窗并跳过实际覆盖 <0.8s 的窗（证据不足不判漂移，且不退回帧数窗），同一块已有周期性闪烁候选时不再并报漂移（欠采样周期的一段单调沿会被线性拟合误判成漂移）；`drift_scope: local`（默认）时全局同向慢变（≥50% 块同窗同号累计越过一半阈值）判为场景过渡/全局曝光渐变计入 `suppressed`，`drift_scope: all` 解除该抑制，严重度按 2×`drift_min_delta` 分档，描述含窗口秒数、方向、累计幅度与帧区间。P5-1 起 `channels: luma_chroma` 在亮度之外追加每块 Cb/Cr 采样：对色度残差做协方差主轴投影（等亮度色闪在 Cb/Cr 平面上是过原点的振荡，投影得到有符号序列，取绝对值会使频率翻倍），再复用同一零交叉 + FFT 判定链路，仅周期性达标的候选报 `color_flicker`，等亮度红↔绿互换（亮度不变）也能检出；非周期色度变化不产出色度候选，产物 `thresholds` 增加 `channels`。P5-6 起新增可选噪声自适应门限：`adaptive_threshold: true` 时逐块残差 MAD 估 σ、跨块中位数得 noiseFloor，把幅度门限与 `jitter_std` 门限同时抬高为 `max(用户门限, 3×noiseFloor)`（只升不降，色度门限沿用亮度噪声底），产物 `thresholds` 记录 `adaptive_threshold`、`runs[].adaptive` 记录 `enabled/noiseFloor/effectiveMinAmplitude/effectiveJitterStd`；默认关闭时走原固定门限路径、数字逐项不变。P5-3 起可开亚块灵敏度：`sub_block: true` 时，`raf`/`step` 由采样器以 2× 中间画布、`screencast` 由解码线程以 2×2 子格面积平均（2026-12-05 起支持），额外读取每块 4 个子格的亮度 min/max，检测器对 max 与 min 时序分别复用同一套周期分析（取更强一侧），门限独立（`sub_block_min_amplitude` 默认 8）；块均值已告警的块与漂移块不重复报，候选同样经 `motion_filter` 频率分离与邻近去重，产物 `thresholds` 记录 `sub_block` / `sub_block_min_amplitude`。由于小块通常只覆盖块内 1/4 面积，块均值摆动约为子块极值的 1/4，块门限 4 与子块门限 8 之间的静默窗口约为子块幅度 8~15（确定性渲染）；采样噪声会贴近块门限并收窄窗口，超出窗口的闪烁由块均值通道照常兜底。结果写入 `SceneResult.visualTimeline` 与 `scenes/<scene>/timeline.json`（schema `eyeguard.timeline/1`），异常最高只进**需复核**；`step` 模式要求页面渲染由 `requestAnimationFrame` 驱动。演示站见 `examples/game-visual-site`（`?bug=flicker` 天花板 8Hz 微闪、`?bug=shadow` 第 90 帧单帧阴影、`?bug=chroma` 台灯区域等亮度红↔绿色闪（8Hz）、`?bug=drift_local` 台灯区域 40/秒缓慢变亮、`?bug=subflicker` 地板小块 3Hz 微闪（块均值约 3.2 静默、子块极值约 26，配 `sub_block: true` 验收）、`?bug=drift` 全局曝光分档过渡与 `?bug=mover` 高亮方块横扫——后两者为合法动态，应零告警且 `suppressed`>0）与 `examples/screencast-site`（通用网页 `?bug=flicker` 状态横幅高对比度闪烁 ±60 亮度，默认 12Hz，`&hz=` 可调频率，验收用 4Hz；`?bug=chroma` 等亮度红↔绿色闪横幅，验收用 4Hz；`?bug=subflicker` 12×12 小块 3Hz 微闪（块均值约 2.9 静默、子块极值约 11.5，配 `sub_block: true` 验收））。

视觉时序量化声明（P4-4 校准，P5-1/P5-2/P5-3/P5-6 扩展，P4-7 运动过滤 2026-12-05 双轨判据，2026-12-04 复测，执行 `node scripts/acceptance-calibration.mjs` 可复算；262 个固定种子合成标注样本，默认阈值 10×6 网格、幅度 4、3~50Hz、`jitter_std` 4、`drift_min_delta` 10、`drift_min_r2` 0.6、`drift_scope` local、色度通道 `luma_chroma`（色差峰峰口径同 4）、`adaptive_threshold` false、`sub_block` false）：

| 条款 | 标注口径 | 实测 |
| --- | --- | --- |
| 周期性亮度闪烁 | 正弦类、峰峰幅度 ≥6 灰度级、频率 3~50Hz、采样率 ≥2.5×频率、块内噪声 σ≤2 | 检出率 **100%（84/84）** |
| 同上，峰峰幅度 ≥8 | 同上 | 检出率 **100%（63/63）** |
| 周期性亮度闪烁（峰峰 4） | 峰峰 4 灰度级 | 检出率 66.7%（14/21），**不作承诺** |
| 单帧亮度突变 jitter | 单帧脉冲 ≥8 灰度级、σ≤1 | 检出率 **100%（6/6）** |
| 单帧亮度突变 jitter（高幅度） | 单帧脉冲 ≥15 灰度级、σ≤2 | 默认检出率 **100%（6/6）**；扩展 20 固定种子 × 幅度 15/30 共 40 例全部检出，σ2 正常噪声画面 20 例与 σ3 40 例误报保持 0；关闭 `motion_filter` 同为 6/6 |
| 帧间隔卡顿 stutter | `raf` 模式下 ≥8% 帧出现 ≥50ms 间隔（60fps） | 检出率 **100%（3/3）** |
| 局部缓慢漂移 drift | 单块线性变亮/变暗、速率 ≥12/秒（1 秒窗累计 ≥12）、窗内拟合线性 | 检出率 **100%（18/18）** |
| 漂移速率参考 | 8 / 12 / 20 / 40 灰度级/秒 | ≥12/秒 18/18（100%）；8/秒 0/2，**不作承诺** |
| 全局慢变抑制（默认 `local`） | ≥50% 块同号慢变（全局曝光渐变、场景过渡） | 抑制**100%（6/6）**，计入 `suppressed` |
| 全局漂移 `drift_scope: all` | 同全局慢变，解除抑制 | 检出率 **100%（6/6）** |
| 周期性色度闪烁 color_flicker | 等亮度红↔绿 / 蓝↔黄正弦、色差峰峰 ≥6、3~20Hz、Cb/Cr 噪声 σ≤2、亮度恒定 | 检出率 **100%（54/54）** |
| 色闪分幅度 | 色差峰峰 6 / 12 / 20 | 各 **18/18（100%）** |
| 色闪与亮度正交 | 上述 54 例（亮度恒定）的 luma 通道 | 亮度闪烁误报 **0%（0/54）** |
| 正常彩色画面误报（`luma_chroma`） | 线性色渐变±σ2 噪声 / 0.5Hz 云彩色变±噪声 / 暖色渐变 / 色噪声 σ2，2~3 秒 | 误报率 **0%（0/6）** |
| 正常画面误报 | 静态 / 线性渐变 / 0.5Hz 慢变 / 白噪声 σ≤2，2 秒 60fps | 误报率 **0%（0/11）** |
| 自适应阈值噪声零误报（`adaptive_threshold: true`） | 静态 / 线性渐变 / 0.5Hz 慢变 × σ2/σ3 × 2 固定种子 | 误报 **0/12**（固定门限同为 0/12） |
| 自适应阈值不损失既有检出 | 峰峰 6/8/12 周期闪烁于 σ2/σ3（单块/2×2/整行） | 固定门限检出的 4/4 全部保留 |
| 自适应阈值强噪声抖动抑制 | `motion_filter: false` + 静态噪声 σ4/5/6（固定种子） | 固定门限各 6 条抖动告警 → 自适应 **0/0/1 条**（σ6 残 1 条，不作清零承诺） |
| 峰峰 4 自适应开启参考 | 与峰峰 4 行同 21 例 | 14/21 不变（未达 90%，声明线维持**不作承诺**） |
| 小块局部闪烁亚块通道（`sub_block: true`） | 单块内 1/4 面积小块、子块极值峰峰 11~13、3~20Hz、确定性渲染（无采样噪声）、块均值 <4 | 检出率 **100%（15/15）**；同 15 例 `sub_block` 关闭零告警 |
| 亚块噪声零误报 | 静态 / 线性渐变 / 0.5Hz 慢变 × 子块噪声 σ2/σ3 | 误报 **0/6** |
| 亚块开关不改变既有告警 | 亚块噪声 6 例开关前后对比 + 块均值闪烁 3 例开启亚块 | 告警数逐项一致；均值闪烁照常命中、无子块重复告警 |
| 亚块与运动过滤共存 | 1D 复刻 W96 搬运方块覆盖序列 × 3 固定种子 | **0 告警**，`suppressed` 10/10/10 |
| 跨通道端到端亚块锚点 | game-visual `?bug=subflicker` 3Hz 小块微闪（块均值约 3.2）与 `?bug=mover` 合法运动（`sub_block: true`） | 子块极值命中 (col 8, row 4)、块均值通道零告警；mover 零误报且 `suppressed`≥1 |
| 跨通道端到端锚点 | screencast 通道 4Hz 高对比横幅（±60 亮度）与正常页 | 4Hz 命中、正常页零误报 |
| 跨通道端到端高频锚点（P3-3 / L4-6） | game-visual `?bug=flicker&hz=12`、`mode: step` 240fps 2s（虚拟时间，不依赖 runner 真实帧率）与同通道正常页 | 12Hz 命中 5 个块、频率 12Hz；正常页 `pass`、零异常、采样完整（`complete=true`） |
| 跨通道端到端 ROI 锚点（L4-1） | game-visual `?bug=flicker` + `region {x:0,y:0.3,w:1,h:0.7}`（ROI 排除顶部 8Hz 闪烁）与同 ROI 正常页 | ROI 两个场景 `pass`、零异常、`region` 与 `timeline.json` 一致、块网格仍 10×6；默认全区仍命中 8Hz |
| 跨通道端到端色闪锚点 | game-visual `?bug=chroma` 8Hz 等亮度红↔绿块 与 screencast `?bug=chroma&hz=4` 等亮度横幅 | 8Hz 幅度 186.7、4Hz 幅度 143.3 均命中，亮度通道零误报 |

该声明**只在这些条款内成立**，不覆盖：非周期色度变化（移动彩色物体、颜色渐变不报色闪）、低于色差峰峰 6 或超出 3~20Hz 校准口径的色闪、高于采样率一半（Nyquist）的频闪（screencast 通道 P5-4 后本机约 60fps、Nyquist≈30Hz；FFT 校准经验每周期 ≥4 样本才稳定，稳妥覆盖约 15Hz 以内；CI runner 帧率更低且不承诺）、亚像素或小于块中心间距的微瑕、低于 3Hz 或高于 50Hz 的周期变化、低于 `drift_min_delta`（默认 10，约 <12/秒）的缓慢变化、持续不足 1 秒窗的漂移与非线性渐变（drift 只在窗内最小二乘拟合 R²≥下限、相邻窗累计变化达阈值时判定）、审美与布局问题、显示器/PWM/GPU 层造成的闪烁。`region` 只改变采样窗口：源画布按原生像素裁剪后仍缩放到块网格，ROI 越小每块覆盖的源像素越少，但不等于逐像素全分辨率采样，也不承诺捕获小于块中心间距的缺陷；视频多帧复核是异常时刻接触表（最多 6 格），不是整段视频的逐帧模型推理。块内噪声 σ≥4 灰度级会经 `jitter_std` 通道触发抖动告警；P4-7 默认开启的 `motion_filter` 会过滤全局块均值台阶（≥50% 块同帧幅度越限，方向不限，如场景过渡及阶跃边沿的反向残差峰）与邻块同向错时事件（运动物体），被过滤数量在 `suppressed` 中如实计数——强候选（峰值 ≥6×噪声底）只在邻居出现 0.1s 短窗同向位移时才被抑制，σ2 下单帧 15/30 脉冲已不再被邻块巧合过滤（校准 6/6，扩展 40/40）；残余风险是真实缺陷若在同一帧波及过半块（幅度达门限）、或呈噪声量级（峰值 <6×噪声底）且恰有邻块同向事件，仍可能被过滤，需关闭 `motion_filter` 复核——L1-2 起每次抑制都留逐候选证据，幅度显著高于同因典型的自动升级为需复核，关闭过滤复跑的额外候选写入 `suppression.audit`；P5-2 的 `drift` 默认同样对全局同向慢变（≥50% 块同窗同号越过一半阈值）做抑制并计入 `suppressed`，真实特性若疑似被误抑制可用 `drift_scope: all` 复核，L1-2 的逐条证据与升级同样适用于漂移候选；以上数字在 P4-7 默认过滤开启、P5-1 色度通道启用、P5-2 漂移检测启用、P5-6 `adaptive_threshold` 默认关闭下于 2026-12-04 复测不变（luma 通道数字逐项未漂移）；2026-12-05 运动过滤改为双轨判据后仅「单帧高幅度 jitter」一行由 4/6 提升至 6/6，其余各行复测未漂移。P5-6 开启 `adaptive_threshold` 后门限只升不降：低于 `3×噪声底` 的弱信号（含峰峰 4 边界样本）会被主动忽略、峰峰 4 检出率不因此提升（14/21 不变，维持不作承诺）；σ6 极强噪声且关闭 `motion_filter` 时仍可能残留 1 条抖动告警，不承诺完全清零；真实引擎的颗粒、压缩、TAA 噪声形态与之不同，仍需人工复核。P5-3 的 `sub_block` 默认关闭；2026-12-05 起 `screencast` 也支持——解码线程按 2×2 子格面积平均取 min/max，与页面采样同口径；端到端锚点（12×12 小块、3Hz、960 宽/10×6 网格）实测子块极值 11.5、块均值静默（约 2.9）、静态页零误报。2×2 子网格下小节面积泄漏决定块均值摆动约为子块极值的 1/4，静默检出窗口在确定性渲染下约 11~13（无噪声），子块噪声 σ≈1 时窗口基本消失、由块均值通道兜底；`raf`/`step` 采样成本增量实测约 0.75ms/帧，`screencast` 解码增量约 +4.7ms/帧（960×540、+19%，worker 线程内消化）。修改 `temporal.timeline` 阈值或网格后原数字不再适用。端到端锚点自 2026-12-02 起按环境自适应：验收脚本改用 `?bug=flicker&hz=4`（虚拟化 CI runner 实测 20.3fps 时仍满足 ≥5 样本/周期，12Hz 在低于 24fps 的通道上会触碰 Nyquist），且周期判定中的 FFT 功率占比已按补零系数 `FFT_SIZE/take` 归一化，低帧率下不再随样本数稀释误判非周期（见「CI 修复」第二轮）；本机高帧率环境下 12Hz 锚点依旧通过。L1-1 起包络外不再静默：帧数不足、时长非正、有效帧率低于 `2.5×flicker_min_hz` 或噪声自适应把门限抬过可靠线时，`visualTimeline.status` 为 `unknown`、场景升为需复核并写明原因（静态 screencast 页只出 1 帧也属此类）；已采到但覆盖不完整（如 60fps 仅覆盖 3~24Hz）时判定不变，由 `coverage.note` 明示「声明上限 50Hz、完整覆盖需 ≥125fps」，该上限之外不承诺检出。

探针数值序列动作（P4-5）：

```yaml
actions:
  - goto: /
  - wait_ms: 300
  - probe_series:
      duration_ms: 2000            # 200~120000ms，采样窗口
      interval_ms: 100             # 20~5000ms，且不超过 duration_ms 的一半（至少 3 个采样点）
      watch:                       # 1~16 条点分字段路径
        - path: lighting.intensity
          max_delta: 0.05          # 正数；相邻采样变化超过它记为 param_jitter
        - path: shadows.opacity
          max_delta: 0.02
  - screenshot: final
```

`probe_series` 在窗口内按绝对时间调度采集探针快照（offset = 0, interval, …, ≤duration_ms，2000/100 实测 21 次采样），对每条 `watch` 路径取数值序列；相邻采样变化超过 `max_delta` 记为 `param_jitter` 异常，实测最大变化达到 2× 阈值时为高严重度、其余为中严重度，异常最高只进**需复核**、不占风险预算。字段缺失、路径中途不是对象或值不是有限数字时，该路径标记为不可用（`status: error`）并写明缺少的字段与采样序号，序列状态为 `error`，结论进需复核且不伪造数值；采样结束后的末次快照仍交给 `probe_checks` 评估。结果写入 `SceneResult.probeSeries` 与 `scenes/<scene>/probe-series.json`（schema `eyguard.probe-series/1`：每段运行的 `durationMs` / `intervalMs` / 采样数与来源、逐路径 `status` / `min` / `max` / `observedDelta` / `peakSample` / 数值序列与异常明细；单路径序列超过 256 个采样时只保留统计并标记 `valuesOmitted`）。桥契约 `bridges/contract/eyguard-probe.contract.json` 新增 `lighting_and_shadows` 段（`lighting.intensity` / `ambient` / `color`，`shadows.enabled` / `opacity` / `bias`），属可选扩展、不改变桥版本（仍为 `1.0.0`）；演示站见 `examples/probe-series-site`（`?bug=jitter` 为 9Hz 方波：光照强度 ±0.06 触发高严重度、阴影不透明度 ±0.012 触发中严重度）。

重放一致性动作（P4-6）：

```yaml
actions:
  - goto: /?bug=race
  - wait_ms: 500
  - replay_consistency:
      runs: 3                  # 2~4，重放遍数（第 1 遍为基准）
      frames: 120              # 2~600，每次重放采样的虚拟帧数
      fps: 60                  # 24~240，虚拟帧率（dt=1000/fps 驱动 rAF 回调）
      seed: 42                 # 0~2147483647，重放 URL 注入 ?eyeguard_seed=<seed>
      block_tolerance: 2       # 0~64，块亮度差超过它才算差异块
      mismatch_ratio: 0.02     # 0.001~1，差异块占比超过它记一帧不一致
  - screenshot: final
```

`replay_consistency` 用 CDP `Page.addScriptToEvaluateOnNewDocument` 在文档加载前接管 `requestAnimationFrame`：页面 rAF 回调先入队、零真实帧先渲染，随后每次重放按固定虚拟帧号（dt = 1000/fps）逐帧执行回调并做 10×6（复用 `temporal.timeline` 网格/selector/region）块亮度采样，帧号与画面在确定性页面中可精确复现。重放前把当前 URL 加上 `eyeguard_seed=<seed>` 再导航，页面可读取该参数播种 PRNG。第 1 遍为基准，逐帧逐块比较亮度：块差超过 `block_tolerance` 计为差异块，差异块占比超过 `mismatch_ratio` 记为一帧 `replay_mismatch`，占比达到 2× 阈值为高严重度、其余中严重度；异常上限 8 条、每次比对明细上限 32 帧。确定性渲染的重放零不一致（含单帧阴影等确定性缺陷），未播种随机数、渲染顺序竞争、资源竞争类非确定性会被直接暴露。结果写入 `SceneResult.replayConsistency` 与 `scenes/<scene>/replay.json`（schema `eyguard.replay/1`：seed / fps / frames / blocks / thresholds / status / summary / runs / comparisons），异常最高只进**需复核**、不占风险预算。演示站见 `examples/game-visual-site`（`?bug=race` 每帧未播种随机亮度 ±12，演示被检出；`?bug=shadow` 的第 90 帧单帧阴影为确定性缺陷，重放可复现、零不一致）。前提：页面渲染由 `requestAnimationFrame` 驱动，WebGL/Canvas 内容须能在逐帧步进下渲染。

剧本化断言动作（P4-8）：

```yaml
actions:
  - goto: /?bug=script
  - wait_ms: 500
  - scripted_check:
      frames: 180              # 2~600，虚拟帧总数（第 1~N 帧，1 起）
      fps: 60                  # 24~240，虚拟帧率（dt=1000/fps）
      expectations:            # 1~16 项
        - kind: block_change   # 某块在指定帧窗必须出现给定方向亮度变化
          col: 7               # 0 起、< block_cols
          row: 3               # 0 起、< block_rows
          from: 60             # 2~frames，窗口起始帧（基线取 max(1,from-30)..from-1 的块亮度均值）
          to: 120              # from~frames，窗口结束帧（含端点）
          delta: -15           # 非零、|delta|≤255；负=变暗、正=变亮
        - kind: probe          # 第 at 帧探针路径数值必须等于 equals±tolerance
          at: 90
          path: shadow.active  # 点分字段路径
          equals: 1
          tolerance: 0         # 非负，默认 0
  - screenshot: final
```

`scripted_check` 复用 P4-6 的步进机制：CDP 在文档加载前进驻、rAF 永久入队暂停，Node 侧按帧号推进到每个探针检查点（在该精确帧读取引擎探针）、随后推进到 `frames` 并快照全部 10×6（沿用 `temporal.timeline` 网格/selector/region）块亮度。`block_change` 是双向断言：窗口内出现同向偏差 ≥|delta| 才算「该出现时出现」，窗口外任意帧出现同向偏差 ≥|delta| 即 `script_unexpected`（基线取窗口前至多 30 帧均值，因此窗口应放在预期变化的起点、且其前 30 帧应处于安静基线）；窗口内未达到幅度记 `script_missing`。`probe` 在帧号处读取引擎探针点分路径，非有限数字或路径缺失标记该项无法判定（`status: error`，不伪造数值）；偏差超过容差记 `script_mismatch`。三类异常一律高严重度、最高只进**需复核**、不占风险预算。动作结束后页面 rAF 保持冻结、停留在末帧（截图与后续确定性检查针对冻结画面，可复现）；因此同一场景内不建议再混用 `timeline`（`raf`）、`probe_series` 等依赖真实时间的动作。结果写入 `SceneResult.scriptedCheck` 与 `scenes/<scene>/scripted.json`（schema `eyguard.scripted/1`：frames / fps / blocks / passed / failed / errored / expectations（含每条断言的基线、峰值帧与窗口外违约证据）/ anomalies / status / summary）。演示站见 `examples/game-visual-site`（`?bug=script`：第 60–120 帧在块 (7,3) 渲染阴影，探针 `window.__EYEGUARD_PROBE__` 暴露 `shadow.active`）。

---

## 4. 视觉投票规则

每个 `vision` 检查项由所有可用 provider 独立判断，再按下表合成：

| 情况 | 投票结果 | 对场景结论的影响 |
| --- | --- | --- |
| ≥2 个 provider 全部 `pass` | `pass` | 无 |
| ≥2 个 provider 全部 `fail`，无 high 严重度 | `fail` | 需复核 |
| ≥2 个 provider 全部 `fail`，存在 high 严重度 | `fail`（high） | 阻断 |
| 有的 `pass`、有的 `fail` | `unknown`（冲突） | 需复核 |
| 任一 provider 返回 `unknown` | `unknown` | 需复核 |
| 只有 1 个 provider 可用 | `unknown` | 需复核 |
| 所有 provider 调用失败 | `unknown`（未评估） | `allow_unknown=false` 阻断，`true` 需复核 |
| `vision.enabled=false` / 无截图 | `unknown`（未评估） | 同上 |
| `only_on_diff=true` 且基线差异未超阈值 | `not_run` | 不参与结论，也不计入覆盖率 |

补充规则：

- 模型返回的 JSON 必须符合结构；解析失败会**自动重试一次**，仍失败则记为 provider 调用失败；
- 模型冲突（`pass`+`fail`）始终是需复核，**不受 `allow_unknown` 影响**；
- `require_agreement: true` 时，只要有 provider 调用失败，即使其余全部通过也判 `unknown`；
- 视觉结论只针对截图可见的内容，模型被要求“不确定就返回 unknown”，不允许编造不可见证据；
- 失败项会记录 issue 类型、严重度与描述，进入报告的视觉对照表。
- **不做自动 provider 回退**：某个 provider 失败时不会拿另一个 provider 的结果顶成第二票（那会把同一意见伪装成独立交叉验证），该项只会是 `unknown`；全部失败时列出每个 provider 的错误，残余风险在 `vision.outputs` 与报告中可见。
- `base_url` 接受任意 OpenAI 兼容端点（含本地/自建服务），`api_key_env` 可省略以接入无鉴权的本地模型；离线镜像、网络代理与配额由部署方保证。HTTP 层已有 3 次尝试、429 `Retry-After` 退避、解析失败重试一次与每 provider 超时；未做跨场景熔断，持续故障会逐场景等待超时，这是为了避免静默跳过 provider 改变结论语义。

### 4.1 Critic 界面评审（P2-C）

Critic 是独立于 `vision` 检查项的界面评审层，只看当前场景的最终截图与可见 DOM，默认关闭。它分两层：

1. **规则层**：在页面里计算可量化的硬问题——交互元素重叠、元素横向溢出视口、文字对比度低于 `contrast_min`、相邻交互元素间距小于 `min_spacing_px`。问题总数有上限，规则分从 5 分开始按严重度扣分，最低 1 分。
2. **模型层**：把截图交给 `critic.providers` 指定的两个（或更多）视觉模型，各自给出 1–5 的布局分、美观分、置信度、问题清单与建议；分数取平均，任一维度最大分歧 ≥2 分记为冲突。

合成规则：

| 情况 | 场景结论 |
| --- | --- |
| 两个模型都成功、无冲突、无中高严重度问题、均分 ≥3 | 不改变原结论 |
| 存在 medium/high 问题（规则层或模型层） | 需复核 |
| 布局或美观均分 <3 | 需复核 |
| 两个模型分差 ≥2 | 需复核 |
| 只有一个模型成功且 `require_agreement=true` | 需复核（仅规则层） |
| 所有模型失败 / 无截图 / 内部错误 | 需复核 |
| `critic.enabled=false` | 不执行、不产生评审结果 |

边界：

- **Critic 永远不会单独阻断**；阻断仍只由确定性断言、控制台/网络错误、视觉 high 失败、门禁与预算负责。
- Critic 冲突不计入 `gate.risk_budget.max_visual_conflicts`，避免借风险预算间接阻断；但低分与冲突会进入结论原因。
- Critic 复用 `vision.providers` 的定义与 `vision.cache` 缓存目录，缓存文件以 `critic-` 前缀区分；`vision.enabled=false` 不影响 Critic。
- 启用 Critic 时至少要配置两个视觉 provider；只配一个会在加载配置时报错。
- 规则层的遮挡/对比度判断基于 DOM 与计算样式，Canvas、背景图片和跨 iframe 内容不在检查范围内。
- 每次评审落盘：`critic.json`（整次运行汇总）、`scenes/<scene>/critic.json`（单场景汇总）、`scenes/<scene>/critic-<provider>.json`（单模型原始结果）。

### 4.2 录屏与帧间检查（P2-D / P2-I）

浏览器录屏发生在浏览器上下文层：开启 `record.video=true` 后，每个场景页面与探索主页面各生成一段 WebM；页面关闭后自动抽 `record.keyframes` 张关键帧。

桌面录屏（P2-I）走另一条通道：开启 `record.video` 或 `explorer.record_video` 后，后台 PowerShell 按 `record.desktop.interval_ms`（默认 66ms≈15fps，16~2000ms 可调）抓取窗口的 JPEG 帧，优先用 `PrintWindow` 直接渲染窗口自身内容，被其他窗口遮挡时不会把别家画面录进去；渲染失败或整帧单色时回退屏幕抓取。录制结束把整段帧流通过 ffmpeg `image2pipe` 合成 VP9 WebM，再从原始帧复制关键帧（`.jpg`）。产物为 `scenes/<scene>/video.webm`、`scenes/<scene>/keyframes/`、`scenes/<scene>/record-meta.json`，探索录屏在 `explore/recording/`；原始帧目录与信号文件在成功后删除。桌面录屏默认目标约 15 fps，实际有效帧率受窗口大小与机器负载影响（`record-meta.json` 的 `duration_ms`/`frames` 记录实测值，视频按实测平均帧率合成，时长与录制一致）；默认上限 1800 帧 / 120 秒（`record.desktop.max_frames` / `max_duration_ms` 可调），按初始窗口尺寸采集；回退屏幕抓取时，窗口移动、缩放、被遮挡或最小化仍可能造成裁切/缺失；达到帧数或时长上限会保留视频并给出截断警告。录屏失败（找不到 ffmpeg、启动失败、未产生画面）只把结论降为需复核，场景检查继续执行。

帧间检查由 `frames` 动作触发，逐帧比较像素（2px 步长抽样，单像素任一分量差 >24 才计为变化像素；默认 8 帧 / 150ms，P5-5）：

| 异常 | 判定 | 严重度 |
| --- | --- | --- |
| `sudden_change` | 相邻帧整屏变化像素占比 ≥ `change_threshold` | 占比 ≥85% 为 high，否则 medium |
| `local_change` | 整屏未达阈值，但 4×4 分区中任一区变化像素 ≥50%（P5-5，报最强分区） | medium |
| `flash_white` | 当前帧白色像素 ≥85%，上一帧 <50% | high |
| `flash_black` | 当前帧黑色像素 ≥90%，上一帧 <50% | high |
| `solid_frame` | 当前帧单一颜色占比 ≥98%，上一帧 <90% | medium |

边界：

- 录屏失败（找不到 ffmpeg、保存失败）与帧间异常**最高只进需复核**，不会阻断，也不计入风险预算；确定性检查仍可独立阻断。
- ffmpeg 查找顺序：`record.ffmpeg_path` → 系统 PATH → Playwright 缓存；显式路径无效时不会偷偷回退，便于排查环境。
- 每段录屏的原始临时文件在录制结束后清理：浏览器只保留 `scenes/<scene>/video.webm`、`scenes/<scene>/keyframes/` 与 `explore/video.webm`；桌面只保留 `video.webm`、`keyframes/`、`record-meta.json`（探索在 `explore/recording/`）。
- 每次采样的帧与异常写入 `scenes/<scene>/temporal.json`（schema `eyeguard.temporal/1`）。
- 检测器按 2 像素步长抽样比较，追求低误报与可解释性，不用于精确动画帧率或颜色测量；周期/瞬态细粒度异常（微闪、抖动、漂移、卡顿）请用 `timeline` 时序动作（`raf`/`step`/`screencast` 通道）。`local_change` 只报整屏未达阈值时最强分区；整屏达阈值时只报 `sudden_change`，不重复报局部。

### 4.3 多检测器共识（OPT-L2-4）

视觉双模型投票解决的是「同一视觉问题两个模型是否一致」；`consensus` 解决的是「不同来源的检测器对同一属性是否都认为通过」。它默认关闭，开启后也不改变任何检测器自身的结论，只新增一层显式分组的联合门禁。

```yaml
consensus:
  enabled: true
  on_conflict: needs_review   # 检测器结论矛盾时：needs_review（默认）或 blocked
  groups:
    - id: checkout-total
      description: 购物车总额展示与计算
      detectors:              # 2~8 个检测器
        - scene: checkout
          check: c2           # 场景检查项 id：c1..cN = checks 顺序，a1.. = assert 动作，tpl-* = 模板
        - scene: checkout
          critic: true        # 该场景的界面评审结论
        - security: semantics.eval   # 安全发现的 ruleId 或 fingerprint（运行级证据）
```

判定语义：

| 分组状态 | 条件 | 对三态的影响 |
| --- | --- | --- |
| `pass` | 所有检测器都通过 | 无 |
| `fail` | 至少一个检测器失败，且没有检测器通过 | 涉及场景升为需复核（各检测器原有门禁语义仍独立生效，如确定性失败仍可阻断） |
| `conflict` | 同一分组内既有通过又有失败 | `on_conflict`：`needs_review`（默认）或 `blocked`，绝不按多数放行 |
| `unknown` | 无失败，但存在 `unknown` / `manual` / 缺失检查项 / 未启用 Critic / 未启用安全审查 / 扫描器错误 | `gate.allow_unknown: true` → 需复核；`false` → 阻断 |

边界：

- 只比对显式引用的检测器，不自动推断两个检测器是否在验证同一属性；分组需由配置者声明。
- 检查项 id 是位置性的（`checks` 第 1 项为 `c1`，`assert` 动作第 1 项为 `a1`，模板为 `tpl-*`），调整配置顺序后必须同步更新分组引用；找不到 id 会按「证据不完整」处理而不是忽略。
- 安全检测器按开放发现判定：匹配到开放发现 → 失败；匹配发现均已接受/误报 → 通过；未匹配且扫描器有错误 → 未知；未启用安全审查 → 缺失。
- 共识只影响本次运行、不落盘为长期规格；「一次审批 + 运行期自动比对」属于 OPT-L3-3。
- 联合场景暂不支持 `consensus`；启用 `joint` 时配置会直接报错。

### 4.4 验证规格一次性审批（OPT-L3-3）

`spec` 默认关闭。启用后，运行前比对「当前规则与已绑定基线」和「已批准版本」，均未变化则直接沿用审批，不再逐次确认阈值/检查项/基线是否被改动；规则或已绑定基线变化必须重新审批。

```yaml
spec:
  enabled: true
  dir: .eyeguard/specs        # 相对配置目录；存放审批快照、审批日志与本地密钥
  key_env: EYEGUARD_SPEC_KEY  # 至少 32 字节；未设置时自动生成本地密钥文件
```

```bash
eyeguard spec-approve --config eyeguard.yaml --by 张三 --expires 2027-01-31 --note "v1.2 验收规则"
eyeguard spec-status --config eyeguard.yaml
eyeguard run <project> --config eyeguard.yaml
```

规则快照包含 28 个 section：项目/类型/视口、场景（动作/检查项/模板）、联合场景、共识分组、门禁（覆盖率/风险预算）、基线策略（目录/审批开关/漂移次数）、差异、采集、录屏策略、时序、引擎、游戏游历、API/CLI/库/性能/嵌入式/桌面检查参数、视觉/ Critic /探索/因果配置、安全策略与外置扫描策略、签名例外开关、审查覆盖矩阵（模板/需求来源/需求项）、契约 spec 文件内容，以及 `screenshot_baselines` / `perf_baselines` 两个基线绑定 section（逐场景图片/meta/性能指标文件哈希与审批元数据）。审批文件同时保存基线明细并纳入 HMAC 签名；篡改明细即签名失效。**不覆盖** base_url、启动命令、密钥与环境变量、机器资源、外部服务可用性。

基线绑定的操作口径：

- `eyeguard approve` / `eyeguard approve-perf` 改变基线后，如 `spec.enabled=true`，命令会提示重新执行 `spec-approve`；未重新绑定前，后续运行因 `screenshot_baselines` / `perf_baselines` 变化进入**需复核**（归因 `spec-baseline-changed`）。
- `spec-approve` 默认拒绝为「图片与 meta 哈希不一致 / meta 缺失或非法 / 性能基线文件损坏或不可读」的条目签名；确需记录现状时必须显式 `--force`，并在审批文件与运行结果中可见。
- 基线的 `history/` 版本档案不参与绑定哈希；删除或新增历史版本不会触发重新审批。
- 已绑定基线只证明「审批时使用的是这一版基线」，不代表该基线内容本身正确；基线正确性仍由 `approve` 的影响分析与人工判断负责。

| 状态 | 含义 | 三态影响 |
| --- | --- | --- |
| `approved` | 签名有效、未过期、规则哈希一致 | 无 |
| `missing` | 未找到审批文件 | 需复核；复核单元「规格审批」 |
| `changed` | 规则哈希变化（列出变更 section） | 需复核；变更 section 写入原因 |
| `expired` | 审批超过 `--expires` | 需复核 |
| `invalid` | JSON/schema/项目/签名/密钥异常 | 需复核 |

签名：用 `EYEGUARD_SPEC_KEY`（推荐，至少 32 字节）或首次审批自动生成的本地密钥文件做 HMAC-SHA256；审批文件被改动即校验失败。本地密钥文件与审批文件都在 `spec.dir` 下，不应提交到仓库；换机或删除密钥后需重新审批。运行期结论写入 `spec.json`（`eyeguard.spec/1`），报告/控制台/MCP 同步展示；`spec-approve --dry-run` 只显示状态不写入。

### 4.5 签名例外与自动关闭（OPT-L3-4）

`review_exceptions` 默认关闭。启用后可以把**已知且接受**的复核模式签成带到期时间的例外；只有该复核单元的**全部** `needs_review` 原因都被有效例外覆盖时，才自动改为可发布。

```yaml
review_exceptions:
  enabled: true
  auto_close: true            # 覆盖全部原因时自动关闭；false = 只审计
  path: .eyeguard/review-exceptions.json
  key_env: EYEGUARD_REVIEW_EXCEPTION_KEY  # 未设置时自动生成同名 .key 本地密钥
```

```bash
eyeguard exception-add --unit checkout --code check-unknown \
  --match "商品名" --by 张三 --expires 2027-01-31 \
  --reason "第三方接口缺失字段，已知并接受（跟踪 TICKET-123）" --config eyeguard.yaml
eyeguard exception-list --config eyeguard.yaml
eyeguard exception-revoke exc-xxxxxxxxxxxxxxxx --config eyeguard.yaml
```

自动关闭条件（缺一不可）：

| 条件 | 说明 |
| --- | --- |
| 单元匹配 | `unit` 等于场景名 / `联合:<名称>` / `探索` |
| 类别匹配 | `code` 等于复核归因类别（如 `check-unknown`），可用 `match` 再收窄原因子串 |
| 签名有效 | HMAC-SHA256 校验通过（环境密钥或本地密钥文件） |
| 未过期 | `expiresAt` 晚于当前时间，且晚于 `approvedAt` |
| 全覆盖 | 该单元每一条 `needs_review` 原因都被某条例外覆盖，且都能归因；部分覆盖不关闭 |

不可关闭：阻断单元、未归因原因、`规格审批` 单元（必须走 `spec-approve`）、安全/共识/覆盖率/风险预算等运行级门禁。例外文件 JSON/schema/签名异常时本次**不关闭任何项**并升为需复核；过期条目只忽略并可见。`auto_close=false` 时例外只记录审计信息，不改变三态。关闭后复核率同步下降，`exceptions.json`、Markdown/HTML、控制台与 MCP 均列出已关闭单元、审批人、到期时间与忽略原因。

例外不是修复：到期必须复核，续期需重新签发；本地密钥文件与例外文件同目录且不应提交仓库，强认证请使用环境密钥。

---

## 5. 自主探索（P2-A）

`eyeguard explore` 以「看 → 想 → 做 → 评」循环操作真实页面：

1. **看**：采集 URL、标题、DOM 指纹与可交互元素清单（最多 `max_elements` 个），并截图；
2. **想**：把页面摘要、历史动作与已记录问题交给 `explorer.provider`，要求只返回严格 JSON；
3. **做**：执行 click / fill / press / scroll / wait / goto / finish；点击目标必须在快照清单内，goto 只允许同源；
4. **评**：对比操作前后的 URL、DOM、截图、请求与采集事件，更新状态图，检查不变式与死按钮。

状态图按「URL + 标题 + DOM 指纹 + 关键元素」区分节点，动作是边；重复访问同一状态会复用节点。产物为 `explore/state-graph.json`。

发现分两类：

| 来源 | 类型 | 对结论的影响 |
| --- | --- | --- |
| 确定性 | 控制台错误、页面异常、网络失败、不变式违反（当前支持 `no_horizontal_overflow`） | 可阻断；计入风险预算 |
| 自主 | 死按钮、动作执行失败、视觉缺陷 | 最高需复核，不会单独阻断 |

死按钮判定：点击后 URL、DOM、截图、交互请求与弹窗都没有变化，且元素不是 disabled。异步慢接口可能造成误判，可通过调大 `settle_ms` 降低。

Bug 单：同类问题自动聚类，在全新页面按原路径重放并做 3 次独立重放（首次 + 2 次稳定确认），仅在稳定复现后做贪心最小化（尽量删掉无关前置动作）；每次重放尝试、控制台/网络事件、截图与运行日志保存到 `bugs/<id>/`。验证状态：

| 状态 | 含义 |
| --- | --- |
| `reproduced` | 3 次重放一致复现，已最小化，通常带复现截图与完整证据目录 |
| `unstable` | 重放结果不一致（环境 flaky/动态数据），显式需复核，不冒充确定缺陷、不声称最小化 |
| `not_reproduced` | 连续重放均未复现（确定性发现降为需复核） |
| `visual_only` | 视觉类问题只登记证据，不做重放 |
| `disabled` | 配置关闭了 `verify_repro` |
| `no_trigger` | 没有可重放的动作路径 |
| `path_truncated` | 路径过长被截断 |
| `verification_capped` | 达到重放/最小化次数上限 |
| `budget_exhausted` | 预算耗尽，未完成验证 |

预算：`max_steps`、`max_minutes`、`max_tokens` 任一耗尽即停止，探索结论为需复核；决策模型返回非法 JSON 会自动重试一次，重试与 token 用量都会写进动作轨迹。

`explore` 只做自主探索，不跑 `scenes`；`run` 只跑预设场景，不探索。状态覆盖 `required_states` 按探索实际走过的状态标签统计。

### 5.1 Composer 与混沌探索（P2-B）

Composer 与混沌探索都建立在 P2-A 的探索会话之上：会从首页和探索结束状态分别开新页，必要时重放探索前缀，再单独执行破坏性实验。每个实验都有独立截图、动作记录与前后采集增量。

| 策略 | 做什么 | 上限（每次运行） |
| --- | --- | --- |
| `composer` | 对“领取/提交/加入/切换”等高危按钮快速双击；对非高危按钮做开合切换 | 2 个组合实验 |
| `seam_probe` | 间隔 120ms 连续点击接缝按钮，暴露重复提交与竞态 | 2 个目标 |
| `chaos_mode` | 对最后一个可交互元素连续快速点击 3 次 | 1 个目标 |
| `mutation` | 输入框写入超长电话、超长文本与 `<script>` 片段等边界值 | 2 个输入框 |
| `llm_hypothesis` | 让决策模型基于截图与元素快照提出至多 `max_hypotheses` 条破坏性假设 | 1 次调用 |

规则与边界：

- 混沌**默认关闭**；`explorer.chaos.enabled=true` 或 CLI `explore --chaos` 开启。Composer 由 `allow_combinations` 单独控制，不依赖 `chaos.enabled`。
- 混沌有**独立预算**（`chaos.budget`），与探索预算分开计算；`max_steps` 按实际执行动作计数，等待动作也计入。
- 非本机 `base_url` 默认拒绝混沌运行；确需在生产预发环境运行时显式设置 `allow_on_production: true`。
- 任何混沌发现的 `source` 都是 `chaos`，**最高只进入需复核**，不会单独把结论变成阻断；若配置了 `max_chaos_high_issues`，超限仍会触发风险熔断。
- 混沌动作禁止 goto、删除数据、支付、退出登录、上传文件与离开当前站点；LLM 假设的 selector 必须来自页面快照。
- 每个混沌发现都带完整动作序列；Bug 单用全新页面精确重放，再做贪心最小化，验证状态与 P2-A 相同。
- 轨迹写入 `explore/chaos-traces.json`，实验截图写入 `explore/chaos/`。

### 5.2 Bug 历史追踪（P3-B）

只要本次运行启用了自主探索，结束时会自动把探索产出的 Bug 单合并进跨运行历史索引；不需要额外开关。索引按「项目 + 适配器类型」分作用域，文件固定在配置文件目录下的 `.eyeguard/bug-history.json`（schema `eyeguard.bug-history/1`）。目前 Web 探索才会产出可复现 Bug 单；桌面探索不生成 Bug 单，因此不会向历史索引新增条目。

**稳定指纹**：`project + type + source + bug.type + 归一化描述` 的 SHA-256 前 16 位十六进制。同一问题在不同运行中只要这五项不变，就会命中同一条历史。指纹不包含标题与严重度：标题单独改写不会拆分条目，但描述文案变化会产生新指纹；描述相同、实际不同的问题会被合并。同一轮运行内重复指纹只计一次出现次数，它们会共享同一组历史标记。

**条目状态**：

| 状态 | 含义 |
| --- | --- |
| `open` | 在至少一次已完成探索中出现过；本轮再次出现时 `occurrences + 1`，`missedRuns` 归零 |
| `not_seen` | 本轮探索正常完成且未复现；`missedRuns + 1` 并记录 `lastMissed` |

- `not_seen` **只在探索状态为 `explored` 时**才会写入。预算耗尽（`budget_exhausted`）、探索失败或未完成都不会把历史 Bug 标成未再出现。
- EyeGuard **不会自动把任何条目标记为已修复**；「未再出现」只表示该次探索已完成且未复现，不等于已修复，也没有自动关闭命令。
- 每条历史保存首见/最近出现运行、连续未出现次数、最多 5 条证据（运行 ID、Bug ID、相对产物路径）；运行结果里的「未再出现」清单最多展示 10 条。
- 当前运行的 Bug 单会带 `historyStatus`（`new` / `recurring`）、`historyFirstSeenRun` 与 `historyOccurrences`；Markdown / HTML 报告会单列「Bug 历史追踪」章节。

查看方式：

```bat
.\eyeguard.cmd bugs --config examples\explorer-site\eyeguard.yaml
```

MCP 提供 `list_bug_history` 工具（可传 `project` 切换配置），`run_explore` / `get_report` 的返回也会带本轮历史摘要。

损坏恢复与写入边界：

- 历史文件无法解析时会先重命名为 `bug-history.json.corrupt-<时间戳>.json` 留证，再按空历史重建，并在结果、报告与控制台给出警告；本次运行不会被阻断，但旧条目不会自动合并回来。
- 历史索引**写入失败**会把整体结论置为阻断，因为跨运行证据链无法持久化。
- 索引更新是「临时文件 + 改名」的原子替换，但**没有跨进程锁**；同一配置目录下不要并发跑同一项目/类型的探索，否则后写入者会覆盖先写入者。不同项目或不同适配器类型互不影响。
- 预设场景的断言失败、API / CLI / 库 / 性能 / 嵌入式检查失败不会进入该索引；它只追踪自主探索产出的 Bug 单。

### 5.3 跨系统因果假设（P3-C）

`causal.enabled=true` 且配置 `causal.provider` 后，每次 `run` / `explore` 结束时会从本次运行的已有结果打包一份确定性证据清单，交给模型提出「某个系统的失败由另一个系统的状态或时序引起」的假设；它不重新执行场景，也不修改任何检查结果。

**证据包**：从场景检查、控制台/页面异常、网络请求、API 请求、CLI 执行、库测试、性能压测、录屏帧间、HIL 控制、探针快照、2D/3D 游历、探索发现与桌面控件中抽取，最多 `max_evidence` 条（10~200，默认 60）。失败证据优先入选，再补齐核心系统至少各一条；每条带稳定编号（`OBS-001` 起）、系统、场景、类型、摘要与相对产物路径。

**接缝**（模型只能使用下表内、且本次运行已有失败证据的接缝）：

| 接缝 | 含义 | 典型系统 |
| --- | --- | --- |
| `ui_network` | 页面 ↔ 网络层 | 页面/视觉、网络 |
| `ui_state` | 页面显示 ↔ 断言状态 | 页面/视觉、断言、桌面 |
| `api_contract` | 接口响应 ↔ 契约断言 | 接口、断言、网络 |
| `cli_filesystem` | 命令输出 ↔ 文件落盘 | 命令、文件、断言 |
| `perf_metric` | 压测指标 ↔ 性能断言 | 压测、断言、接口 |
| `embedded_timing` | 设备时序 ↔ 夹具/协议断言 | 设备、HIL 夹具、断言 |
| `probe_visual` | 引擎探针 ↔ 画面/游历 | 引擎探针、页面/视觉、断言 |
| `desktop_state` | 桌面控件 ↔ 断言状态 | 桌面、断言、页面/视觉 |

**严格校验**：模型返回的每条候选都要过确定性校验，不通过即列入「被拒绝的候选」并附原因：

- 至少引用 2 条证据，且证据编号必须真实存在于本次证据包；
- 接缝必须可用（在清单中且有失败证据），引用的证据必须属于该接缝允许的系统；
- 证据必须覆盖至少 2 个不同系统；
- 必须给出 `cause` 因果说明；与已采纳假设重复的候选拒绝；
- 最多采纳 `max_hypotheses` 条（1~10，默认 5）。

**状态与结论影响**：

| 状态 | 含义 |
| --- | --- |
| `supported` | 至少引用 1 条失败证据；只代表「有据可查」，仍需人工确认因果链 |
| `unverified` | 只引用了正常证据；登记但不改变结论 |
| `no_evidence` | 证据包为空，不调用模型、不产生费用 |
| `error` | 模型请求失败或输出无法解析 |

- **有据假设只把整体结论压到需复核，绝不直接阻断**；生成异常（`error`）同样只进需复核；`unverified` / `no_evidence` / `disabled` 不改变结论。
- 费用按 provider 返回的 usage 统计（调用数、错误数、tokens、可选单价），与探索预算相互独立。
- 结果、Markdown / HTML 报告、控制台、CLI `causal <run_id>` 与 MCP `list_causal_hypotheses` 都能看到同一份假设清单；数据落在 `runs/<run_id>/causal.json`（schema `eyeguard.causal/1`）。
- 接缝覆盖只表示「这类证据本次存在」，不等于因果成立；模型可能给出错误或遗漏的假设，必须人工核对证据与真实链路。

### 5.4 跨项目策略迁移（P3-G）

每次自主探索（Web / 桌面）结束且执行过至少一个动作后，都会自动把本次动作聚合进策略档案，**不受** `strategy_migration.enabled` 影响。档案固定在配置文件目录下的 `.eyeguard/strategies/<项目>.json`（schema `eyeguard.strategy-profile/1`），按项目名隔离；同一配置目录下的多个项目共享这个目录，可直接互相参考。

**档案内容**：只保存动作类型计数、固定语义目标计数、动作组合计数与运行/步数/成功/失败/死控件/新状态等汇总。语义目标来自内置固定词表（登录、注册、搜索、筛选、排序、购物车、加入购物车、结算、提交、确认、取消、关闭、返回、下一页、删除、支付、新增、编辑、导出、导入、上传、下载、分享、设置、菜单、标签页、重置、帮助、首页、商品列表、详情等）与角色兜底（按钮 / 链接 / 输入框 / 标签页 / 菜单项 / 复选 / 下拉 / 折叠）；**不保存 selector、URL、截图、输入值或原始控件文本**。档案最多保留最近 100 次运行 ID、60 个语义目标与 40 个动作组合。

**迁移提示**（默认关闭）：

```yaml
explorer:
  strategy_migration:
    enabled: true
    max_sources: 3
    max_hints: 6
```

- 只读取**其它项目**的档案；相关度综合适配器一致（Web ↔ Web、桌面 ↔ 桌面）、项目类型一致、累计步数与更新时间，按 `max_sources` 截取。
- 提示分五类：成功经验、死控件提醒、失败提醒、表单组合（填写 → 点击）、点击组合（点击 → 点击）；每条带来源项目、样本数与置信度，按 `max_hints` 截取。
- 提示会作为带「仅供参考、可能不适用」说明的文本段进入决策提示词，并明确要求 selector 仍必须来自当前页面快照；不会照搬历史 selector。
- 迁移状态：`applied`（已生成提示）、`no_sources`（没有其它项目档案）、`no_hints`（档案样本不足以形成提示）、`disabled`（未启用）。每次探索的迁移结果写入 `explore/strategy.json`（schema `eyeguard.strategy-migration/1`），`result.json` 的 `summary.strategySources` / `summary.strategyHints` 给出计数，Markdown / HTML 报告有「跨项目策略迁移」章节。
- 本项目的档案更新状态单独记录为 `written` / `skipped` / `error`；写入失败只给出警告，不改变三态结论。

**明确边界**：

- 迁移提示是**启发式参考，不改变可发布/需复核/阻断结论**，也不影响门禁、覆盖率或风险预算。
- 输入值不进入档案；填写动作只计入「填写」次数与角色兜底目标，不会记录填了什么。
- 跨适配器档案相关度更低，但仍可能被选中；跨适配器提示同样只是参考。
- 档案导入会严格校验 schema、项目和类型，只保留合法的动作、目标、组合与固定说明字段，未知字段与非法目标/组合直接丢弃；零步档案拒绝导入。导入的计数仍可能人为夸大，只应从可信项目导入。
- 档案写入是「临时文件 + 改名」的原子替换，但**没有跨进程锁**；同一配置目录下不要并发写同一项目的档案。

查看、导出与导入：

```bat
.\eyeguard.cmd strategy --config examples\explorer-site\eyeguard.yaml
.\eyeguard.cmd strategy --config examples\explorer-site\eyeguard.yaml --preview
.\eyeguard.cmd strategy --config examples\explorer-site\eyeguard.yaml --export .tmp\explorer-profile.json
.\eyeguard.cmd strategy --config examples\explorer-site\eyeguard.yaml --import .tmp\explorer-profile.json
```

`--preview` 在配置未启用时也会生成提示预览；`--json` 输出 schema `eyeguard.strategy-cli/1`。MCP 对应只读工具 `get_strategy { project? }`，返回本地档案摘要、其它项目列表、迁移来源与提示，schema `eyeguard.strategy-view/1`；即使配置未启用也返回预览（`preview: true`），且不写档案或产物。

### 5.5 多适配器联合场景（P3-H）

`joint.enabled=true` 时，`run` 不再跑顶层 `scenes`，而是按 `joint.scenarios` 的顺序逐通道执行。典型用法是 **API 造数 → 提取 ID/标题 → Web 打开对应页面断言 → 联合检查跨层状态**，也支持 API + CLI、API + 库、性能 + API 等组合，回答「接口成功但 UI 没更新」这类跨层回归问题。

**执行规则**：

- 通道严格按配置顺序执行，不并行；前序通道的 `extracts` 会进入本联合场景的变量表，后续通道的场景、检查表达式和模板 `{{name}}` 只能引用它。
- 所有浏览器通道（web / game2d / game3d）共用同一个浏览器上下文，Cookie、localStorage 与登录态可以延续；非浏览器通道按各自适配器独立执行。
- 每个通道内的场景仍按单适配器规则采集证据、截图、请求与日志；联合场景只是把这些结果串起来，不改变各适配器自身的判定。
- 通道结论、变量提取失败、联合检查失败会共同决定联合场景结论，再与其它场景一起进入整体三态。联合检查失败与提取失败按阻断处理；通道为需复核时联合场景最高只能到需复核。
- 联合检查会计入覆盖率与风险预算；联合通道内的场景也会进入基线审计，不会因为不在顶层 `scenes` 里被误判为孤儿基线。

**配置约束**（违反时在加载配置阶段直接拒绝）：

| 约束 | 说明 |
| --- | --- |
| 顶层 `scenes` 为空 | 联合配置下所有场景都写在 `channels[].scenes`，`--scene` 过滤的是联合场景名 |
| 每个场景 2~10 个通道 | 至少两种不同适配器类型；同类型多通道请直接合并场景 |
| 场景名全局唯一 | 所有联合场景、所有通道下的场景名不能重复 |
| 至少一个场景包含顶层 `type` | 顶层 `type` 决定主适配器与报告口径；例如 `type: web` 时至少有一个场景含 web 通道 |
| 浏览器通道不能提取变量 | `web` / `game2d` / `game3d` 通道的 `extracts` 会被拒绝；请从 API / CLI / 库 / 性能 / 嵌入式通道提取 |
| 不支持桌面通道 | 桌面窗口焦点与 UI Automation 会与其它通道互相干扰，请单独配置 `type: desktop` |
| 通道不能自带 `start_command` | 用顶层 `start_command` 统一启动服务；所有通道共享同一套服务生命周期 |
| 联合检查类型受限 | 只支持 `deterministic` / `protocol` / `metric`，且必须提供 `expr`；视觉、探针等主观或页面内检查放在通道场景里 |
| 不支持探索 / 视觉 / 评审 / 录屏 | 联合配置下 `explorer.enabled`、`vision.enabled`、`critic.enabled`、`record.video` 必须关闭 |

**可用上下文**：

```text
channels.<name>            # { name, type, verdict, reasons, scenes, extracted }
variables                  # 当前联合场景的全部提取变量
channel(name)              # 按通道名取通道结果
scene(channel, sceneName)  # 取某通道下某场景的完整结果
passed(name) / blocked(name)
get(path, fallback?)       # 安全读取嵌套字段
p95(values)
```

API 提取上下文还提供 `requests`、`lastRequest`、`request(name)` 与 `body` / `status` / `headers` / `text` / `ok`；CLI 提供 `executions`、`lastExec`、`execution(name)` 与 `stdout` / `stderr` / `exitCode`；库、性能、嵌入式通道也各自暴露最近一次记录与按名查找函数。完整可运行配置见 `examples/joint-demo/eyeguard.yaml`。

**敏感值脱敏范围**：

- 只有显式标记 `sensitive: true` 的提取变量会被替换为 `<已脱敏>`；同一联合运行内跨场景共享敏感值清单，场景结果、联合结果、`result.json`、`joint.json`、Markdown/HTML 报告、控制台与 MCP 返回都会清洗。
- **结构化证据按通用规则脱敏**：当前 API 请求/响应与 CLI 执行证据会清洗敏感键、常见令牌和敏感文本，不把生产秘密作为原始值落盘；API 另存响应体与敏感字段的 SHA-256 变更指纹。截图、控制台日志和网络日志无法做通用脱敏，仍可能含敏感内容。
- 脱敏不是百分之百识别保证；不要把生产密钥写进会被证据落盘的响应或输出，运行目录应按敏感数据管理，必要时限制访问或缩短保留周期。

**明确边界**：

- 联合场景是顺序编排，不做并行压测编排；需要并发压测请使用 `type: perf` 的独立配置。
- 联合检查只能读取本次运行已经产生的结构化结果与提取变量，不能回写、重试或修改任何通道的场景结论。
- 浏览器通道暂不支持变量提取；如果页面状态需要参与后续检查，请用 API/CLI 产物或页面内确定性断言表达。
- 桌面通道不支持联合；混合桌面与 Web 的跨层流程需要拆成两次运行，再通过人工或外部脚本对齐证据。

### 5.6 跨运行适配器差异（P3-L）

差异报告按 `kind|scene|name|occurrence` 匹配 API 请求、CLI 命令和 Embedded 帧；同名动作按第几次出现区分。比较范围只包括**同项目、同类型**，自动选择时间更早且创建时间最新的有效历史运行；空目录、损坏 `result.json`、畸形场景结构会跳过并继续寻找更早的有效运行，缺失/越界证据路径会明确报错。证据路径同时做词法检查与 `realpath` 规范化检查，运行目录内指向外部的符号链接/junction 也会拒绝。参考运行自身不会再生成递归比较。

**明确边界**：

- 差异状态为 `same / changed / added / removed / no_reference / error`；新增与移除按两次运行匹配键的并集统计。`verdictImpact` 固定为 `none`，不进入三态、覆盖率、风险预算或成本计算。
- 没有批准、锁定或回退差异的机制；上一次运行只是信息参考，不代表它是可接受基线。需要审批语义时应使用 Web 视觉基线或性能基线治理。
- API 比较响应状态码、内容类型、响应体与请求错误，不把请求超时/执行耗时当作响应内容变化；CLI 忽略耗时但保留命令、退出码、信号、变更文件、stdout、stderr 与错误；Embedded 忽略 RTT，但比较发送帧、响应帧、期望、状态与错误。
- 稳定 JSON 哈希忽略对象键顺序；文本按行 LCS 比较，可能因单行内容很长而截断，报告会给出 `truncated` 标记，不能据此宣称逐字节等价。
- 展示层会脱敏常见敏感字段与令牌，敏感父键下的数组/对象子值也会继承脱敏；文本覆盖 Bearer/Basic、JWT、`--token abc`、JSON/键值形式、跨行/多元素敏感数组与转义键名，读取错误只返回固定分类而不回显解析器中的原始片段。当前 API/CLI 证据在写入前也按通用规则清洗；API 的 `body_hash` / `redacted_hashes` 只保存 SHA-256，不保存秘密原值，且仅在两轮都有对应哈希时用于判断变化。截图、控制台/网络日志、旧版证据和规则未覆盖的编码仍可能敏感，不要把生产密钥写入会落盘的响应或输出，并按敏感运行目录管理访问权限。
- 证据会校验对应适配器的最小结构契约；错形 JSON 对象不会被归一化成空值后误判 `same`，而是标为读取失败。当前运行没有任何 API/CLI/协议帧证据时，只要存在有效上一次运行，仍会生成上一轮证据的 `removed` 项。
- 报告生成失败不会篡改当前运行的三态结论，`result.json` 也不会写入伪造的 diff；控制台会给出「报告生成失败；本次运行结论不变」提示。此时应查看本次运行目录与 CLI/MCP 返回，修复历史证据后重新运行。

---

## 6. 三态规则

| 结论 | 触发条件 |
| --- | --- |
| **可发布** | 确定性检查全过；协议与指标检查全过；API 请求全部成功；CLI 退出码与文件变更符合预期；探针检查全过；游历无高严重度发现且可走格子全部访问；视觉检查全部一致通过；无控制台/网络错误；基线已批准（Web）；差异未超阈值（Web）；无 unknown/uncompiled；界面评审已完成且无中高严重度问题、无低分、无评分冲突；覆盖率达标；未超风险预算；探索正常结束且无确定性发现；因果假设未启用、无证据或全部待验证且无生成异常 |
| **需复核** | 首次运行的候选基线（Web）；差异超阈值（Web）；基线不一致或缺失（Web）；未采集截图（Web）；视觉低/中严重度失败；视觉冲突或模型 unknown；`allow_unknown: true` 时无法评估的检查；界面评审低分、评分冲突、仅规则层、模型全部失败或无截图；探索有自主发现；探索预算耗尽或探索失败；混沌发现；混沌预算耗尽、被安全策略拒绝或执行异常；游历步数耗尽但仍有可走格子未访问；视觉时序异常（`flicker` / `jitter` / `stutter`，含高严重度）；视觉时序采样不足（包络外：帧数 <6、有效帧率低于 2.5×频带下限、时长不足 2 个周期、静态页单帧或噪声底抬高门限）；有据的跨系统因果假设或因果假设生成异常；多检测器共识冲突、全员失败，或 `allow_unknown: true` 时共识证据不完整；验证规格未审批、已变更、已过期或签名无效（`spec.enabled=true`）；联合场景中的通道为需复核 |
| **阻断** | 确定性断言失败；协议或指标断言失败；API 请求失败/超时/可达性错误；CLI 动作失败/超时/退出码不符；探针检查失败；游历发现 `stuck` / `inside_wall` / `out_of_map` / `waypoint_blocked` / `probe_error`；视觉高严重度失败；控制台错误/未捕获异常；网络失败/4xx/5xx；uncompiled 检查项；`allow_unknown: false` 时无法评估的检查；多检测器共识证据不完整且 `allow_unknown: false`，或 `on_conflict: blocked` 的共识冲突；覆盖率不达标；风险预算超限；场景执行失败；探索发现确定性异常或不变式违反；Bug 历史索引写入失败；联合场景中的通道阻断、变量提取失败或联合检查失败。界面评审本身永不进入此列 |

`subjective` 主观项永远列为「人工」，不参与自动通过，也不单独阻断。API/CLI 不支持视觉与探针，相关检查项标为 `not_applicable`，不进入上述任何结论。

签名例外（`review_exceptions.auto_close=true`）是唯一能把「需复核」自动降为「可发布」的机制：必须由未过期、签名有效且覆盖该单元全部 needs_review 原因的例外触发；阻断、未归因原因与运行级门禁不可被覆盖。`auto_close=false` 时例外只审计、不改变三态。

覆盖率与风险预算是**整体门禁**：即使所有场景都通过，只要门禁未满足，整体结论也是阻断。

自主探索的结论按「探索器发现 + 探索状态」合成：正常结束且无确定性发现为可发布；有自主发现、预算耗尽或探索内部失败为需复核；任何确定性发现或不变式违反为阻断。混沌发现单独归入需复核；只有确定性来源（`deterministic` / `invariant`）和预设场景的确定性失败会进入阻断路径。

Bug 历史追踪本身不改变三态结论：新增与复发只是给本轮 Bug 增加跨运行标记，未再出现也不会把需复核或阻断自动升级为可发布；唯一的例外是历史索引写入失败，此时无法保留跨运行证据链，整体结论阻断。

跨系统因果假设同样不直接阻断：有据假设与生成异常只把「可发布」压到「需复核」，`unverified` / `no_evidence` / 未启用都不改变结论。有据只代表假设引用了失败证据，因果链是否成立仍需人工确认。

跨项目策略迁移不改变三态结论：迁移提示只是决策提示词中的参考段，档案写入失败只给警告；无论提示多少、置信度高低，都不能替代当前页面的快照、确定性断言或人工复核。

---

## 7. 基线治理

- 首次运行只生成候选基线，必须人工 `approve`；
- `approve` 在场景为「阻断」时会拒绝，`--force` 才可覆盖；`--dry-run` 只做影响分析、不修改任何文件；
- 批准前先算影响：候选图哈希与视口、旧审批人/时间/来源运行、旧图记录的与实际哈希、像素差异、历史版本数、审批次数与漂移状态；首次基线、meta 缺失、哈希不一致、视口变化、尺寸变化、无视觉变化、大改动、阻断场景、漂移、超过 30 天未更新等都会列为影响警告，阻断场景在不加 `--force` 时直接列为阻断项；
- 影响分析写入本次运行的 `scenes/<scene>/baseline-impact.json`（schema `eyeguard.baseline-impact/1`），最新一份另存为基线目录的 `impact.json`；批准时 `approvals.jsonl` 同时记录影响摘要与是否 `forced`；
- 旧基线自动归档到 `history/`，每次批准写入 `approvals.jsonl`；
- `meta.json` 记录批准人、时间、来源运行、视口、sha256；运行时重新计算 `baseline.png` 的 sha256，与记录不一致时判为基线不一致并提示可能被外部修改；
- 视口变化会判为基线不一致（需复核），不会拿不同尺寸的图硬比；
- 漂移治理：最近连续的运行若差异都落在阈值一半到阈值之间，记为 `watch`；连续次数达到 `baseline.drift_alert_runs`（默认 3）记为 `alert`。`watch` 只提示治理，`alert` 会把场景升级为需复核并在原因中写明连续次数与比值，结果、报告、控制台与 MCP 都能看到；
- `eyeguard baseline [scene]` 审计批准状态、meta/图片完整性、哈希一致性、历史与审批次数、漂移告警和基线根目录下的孤儿目录（schema 为 `eyeguard.baseline-audit/1`，仅 CLI 输出，不落盘）；
- 基线按 `项目/场景/视口` 组织，`baseline.dir` 相对配置文件目录；
- 启用 `spec` 后，截图与性能基线的当前版本会随规格一起签名绑定（L3-3 阶段二）：未重新 `spec-approve` 的基线变化进入需复核，基线损坏时默认拒绝规格审批；绑定只记录「审批的是哪一版」，不替代 `approve` 的人工影响判断。

---

## 8. 采集、差异、缓存与成本

- 控制台 `error`、页面未捕获异常、HTTP 4xx/5xx、请求失败；
- 支持 `ignore_network_patterns` 正则忽略；
- 截图前注入样式禁用动画/过渡/光标，并等待字体与两帧渲染；
- 像素差异基于 pixelmatch；忽略区域不参与分母与差异计数；
- 每次比对都生成 `diff.png`（红色高亮差异像素）；
- 尺寸不一致不硬算，结论进「需复核」。

视觉缓存：

- 键 = provider 名称 + 模型 + 截图像素 sha256 + system/user prompt sha256；
- 命中缓存不发起请求，`attempts=0`、成本计 0，报告中标记为缓存调用；
- 缓存文件在 `vision.cache.dir` 下，可随时删除以强制重新判断；
- `vision.cache.max_entries` 默认 1000；每次写入后若目录内 `*.json` 条目超限，按文件 mtime 从旧到新清理（视觉与 Critic 共用目录，均计入上限）；清理尽力而为，失败不影响本次运行。

成本：

- provider 配置 `pricing.input_per_million` / `pricing.output_per_million` 后，按返回的 token 数计算美元成本；
- 未配置单价时只统计 token，`cost_usd` 为空，不做估算；`result.cost.unpricedCalls` 记录无法计价的调用数；
- 探索的决策模型同样统计 token 与成本（`explore.usage.tokens`、`plannerCostUsd`），并按 `budget.max_tokens` 截断；
- `result.cost` 按来源汇总视觉交叉投票、界面评审、自主探索、混沌探索、跨系统因果与 3D VLM 的成本、token、调用数与缓存命中数；只有至少一个来源给出已知成本时才计算 `totalUsd`；
- `gate.risk_budget.max_cost_usd` 设置后成本必须可核对：已计价成本超限或存在未计价调用（`unpricedCalls`）都会把结论置为 **阻断**；未设置上限时 `totalUsd` 只是已知来源之和，报告如实列出未计价调用，不会把它当成完整成本。控制台、Markdown、HTML 与 MCP `get_report` 都能看到同一份成本汇总；
- 性能基线不产生模型成本，但批准、比较与历史归档会写入 `.eyeguard/perf-baselines/`，不影响成本汇总。

---

## 9. MCP Server

启动（stdio，默认读取当前目录 `eyeguard.yaml`）：

```bat
.\eyeguard.cmd mcp --config examples\demo-site\eyeguard.yaml
```

客户端配置示例（路径替换成你的实际路径）：

```json
{
  "mcpServers": {
    "eyeguard": {
      "command": "C:/path/to/eyeguard/.tools/node/node.exe",
      "args": [
        "C:/path/to/eyeguard/dist/cli/index.js",
        "mcp",
        "--config",
        "C:/path/to/eyeguard/examples/demo-site/eyeguard.yaml"
      ]
    }
  }
}
```

暴露的工具：

| 工具 | 作用 |
| --- | --- |
| `run_check { project?, scene? }` | 按 `type` 路由适配器运行预设场景，返回三态结论、短摘要、问题 Top 10、覆盖率/风险、协议/指标计数、API 请求或 CLI 执行证据、报告路径；联合配置返回联合场景/通道/检查计数与逐通道明细 |
| `run_explore { project?, budget?, max_steps?, chaos? }` | 运行自主探索（Web 或 Windows 桌面），返回探索状态、步数/状态/迁移、发现、Bug 单、Bug 历史摘要、混沌实验与产物路径；`chaos=true` 可强制开启 Web 混沌（仍受生产安全策略与独立预算约束） |
| `run_security_review { project?, target? }` | 独立执行已启用的安全扫描与有授权 DAST，返回扫描状态、门禁影响、发现、能力边界及 JSON/SARIF/SBOM 绝对路径；扫描通过不保证没有漏洞 |
| `triage_review { run_id, outcome, unit?, note? }` | 录入人工复核处置：单元级 `defect/false_positive/by_design/not_reproducible`（仅需复核单元）或运行级 `audit_pass/audit_missed_defect`（仅 pass 运行），写入 `triage.json`；只记录人工判断，不改变本次运行的三态结论 |
| `get_report { run_id }` | 按运行 ID 返回同样的摘要结构（含适配器声明、联合场景明细、探索与探针/游历摘要、3D VLM 目标决策与成本、Bug 历史摘要、因果假设摘要、跨运行适配器差异与产物路径）；场景证据含联合场景/通道标签、基线状态与漂移计数；性能场景带逐压测基线与回退项；顶层 `cost` 返回各来源成本、合计、预算与是否超限；`adapter_diff` 使用 snake_case，无报告时为 `null` |
| `list_bug_history { project? }` | 读取跨运行 Bug 历史索引：作用域计数、指纹、开放/未再出现、出现次数、首见/最近/未出现运行、证据链与索引路径；明确标注未再出现不等于已修复 |
| `list_causal_hypotheses { run_id }` | 读取某次运行的跨系统因果假设：证据清单与绝对产物路径、接缝覆盖、有据/待验证假设、被拒绝候选、用量与结论影响；明确标注有据不等于因果成立 |
| `get_trend { project?, limit? }` | 只读聚合最近 N 次运行：三态分布、问题/差异/性能/Bug/成本汇总、较上次变化、场景热点与治理提示，并返回 `review_metrics`（复核率、每千次运行复核单元、真实缺陷占比、误报率、假通过率、跨运行热点）；不写趋势产物、不改变三态结论 |
| `get_strategy { project? }` | 只读返回当前项目策略档案、其它项目档案来源、相关度与迁移提示；schema `eyeguard.strategy-view/1`，配置未启用时也预览（`preview: true`），不写档案或产物，不改变三态结论 |
| `approve_baseline { scene, run_id?, project?, force?, dry_run? }` | 人工批准基线；省略 `run_id` 时取最近一次包含该场景的运行（仅 Web）；`dry_run=true` 只返回影响分析、不修改基线或审批记录 |
| `approve_perf_baseline { scene, load?, run_id?, project?, force? }` | 人工批准性能压测基线；省略 `run_id` 时取最近一次包含该场景的运行，场景只有一个压测时可省略 `load`；返回基线路径、审批记录、归档路径与指标；被阻断场景默认拒绝，`force=true` 才批准 |
| `baseline_impact { scene, run_id?, project?, force? }` | 只读预览批准影响：动作（新建/替换/无变化）、候选与旧基线哈希、像素差异、历史/审批计数、漂移、警告与阻断项；不写任何文件 |
| `list_baselines {}` | 审计当前项目的基线：逐场景批准状态、完整性、哈希、视口、漂移、历史/审批次数与孤儿目录；不落盘 |
| `list_projects {}` | 列出当前配置的项目、适配器声明、场景、视觉状态、探索配置、引擎探针与游历配置、因果假设开关与 provider 和运行数 |
| `list_adapters {}` | 列出全部适配器的可用状态、输入、能力、限制、能力成熟度、判定可靠性、可靠性说明与人工介入点 |

设计约束：

- 返回给 Agent 的是**短摘要**，不返回完整控制台日志；
- 同一进程内的运行会串行排队，避免并发抢占浏览器与端口；
- 进度日志只写 stderr，不污染 stdio 协议；
- MCP 进程启动时绑定一份默认配置；`project` 只能切换到启动配置所在目录或 `--mcp-config-root` 显式授权的额外目录，路径会做真实路径校验，拒绝目录外配置与符号链接/junction 越界；
- MCP 安全审查额外禁止宿主机执行、host 网络、root 用户和未固定 digest 的沙箱或外置扫描器镜像。

---

## 10. 产物结构

```
<配置目录>/.eyeguard/
  cache/vision/<key>.json        # 视觉缓存
  bug-history.json               # P3-B 跨运行 Bug 历史索引（schema eyeguard.bug-history/1）
  strategies/
    <项目>.json                  # P3-G 跨项目探索策略档案（schema eyeguard.strategy-profile/1）
  trends/
    <项目>.json                  # P3-E 趋势报告（schema eyeguard.trend/1）
    <项目>.md                    # P3-E 趋势 Markdown
  baselines/
    approvals.jsonl              # 审批记录（含强制批准与影响摘要）
    <项目>/<场景>/
      baseline.png
      meta.json                  # 审批人、时间、来源运行、视口与 sha256
      impact.json                # P3-D 最新一次批准影响分析（schema eyeguard.baseline-impact/1）
      history/<时间戳>.png        # 被替换的旧基线
  perf-baselines/
    approvals.jsonl              # P3-J 性能基线审批记录（含来源运行、指标、隔离标记与强制标记）
    <项目>/<场景>/
      <压测名>.json              # P3-J 性能基线（schema eyeguard.perf-baseline/1）
      history/<时间戳>.json      # 被替换的旧性能基线
  soak/<soak_id>/                # P3-M 长时浸泡汇总；逐轮证据仍在各自 runs/<run_id>/ 下
    soak.json                    # 完整轮次与聚合指标（schema eyeguard.soak/1）
    soak.md
    soak.html
  runs/<run_id>/
    config.snapshot.yaml
    result.json
    evidence.json                # E-401 证据携带结论包（运行目录文件哈希 + pass 检查规则/环境/工具/时间/复现命令绑定）
    coverage.json                # 覆盖率门禁
    review-coverage.json         # E-001/E-002 审查范围矩阵（review_coverage.enabled 时，含来源追溯、候选校验报告与规格审批状态）
    review-completeness.json     # E-004 审查完备性统一门禁（review_coverage.enabled 时，schema eyeguard.review-completeness/1）
    risk.json                    # 风险预算
    review.json                  # L3-1 人工复核归因统计（schema eyeguard.review/1）
    triage.json                  # L3-2 人工处置结论（schema eyguard.triage/1，triage 命令写入）
    consensus.json               # L2-4 多检测器共识分组结论（schema eyeguard.consensus/1，启用时）
    spec.json                    # L3-3 验证规格审批状态（schema eyeguard.spec/1，启用时）
    exceptions.json              # L3-4 签名例外应用/忽略明细（启用时）
    report.md
    report.html
    causal.json                  # P3-C 跨系统因果假设（schema eyeguard.causal/1）
    adapter-diffs.json           # P3-L 上次运行的 API/CLI/协议帧差异（schema eyeguard.adapter-diff/1）
    security.json                # 项目安全审查结果（启用时）
    security.sarif               # 标准 SARIF 2.1.0 安全发现（启用时）
    sbom.json                    # CycloneDX 1.5 SBOM（可用时）
    joint.json                   # P3-H 多适配器联合场景（schema eyeguard.joint/1，含逐通道提取与脱敏变量）
    logs/start-command.log
    critic.json                  # P2-C 整次运行的界面评审汇总
    scenes/<scene>/
      current.png
      baseline.png               # 有基线时
      diff.png                   # 有基线时
      baseline-impact.json       # P3-D 批准前影响分析（schema eyeguard.baseline-impact/1）
      requests/
        01-<name>.json           # API 请求与脱敏响应证据（schema eyeguard.request/1，不含请求头，含变更哈希）
      execs/
        01-<name>.json           # 脱敏 CLI 执行证据（schema eyeguard.exec/1，仅记录环境变量键名）
      library/
        01-<name>.json           # P2-F 库运行证据（schema eyeguard.library-run/1，含完整 JSON 报告）
      library-output/
        01-<name>/...            # 安全容器库测试报告；通过 /output 写入，源码 /workspace 只读
      perf/
        01-<name>.json           # P2-F 压测证据（schema eyeguard.perf-load/1，含分位数、窗口与截断样本）
      embedded/
        summary.json             # P2-F 仿真汇总（schema eyeguard.embedded/1）；P3-A HIL 为 /2
        frames/
          01-<name>.json         # 单帧请求、响应、状态与 RTT
        hil/
          01-<name>.json         # P3-A 掉电/固件控制请求、响应、HTTP 状态与验证帧
      vision.json                # 本场景投票汇总
      vision-<provider>.json     # 各 provider 原始返回
      critic.json                # P2-C 本场景评审汇总
      critic-<provider>.json     # P2-C 单模型评分与问题
      video.webm                 # P2-D / P2-I 场景录屏（开启 record.video 时）
      keyframes/
        key-01.png               # P2-D 关键帧（桌面为 .jpg）
      record-meta.json           # P2-I 桌面录屏帧数、窗口尺寸与截断信息
      temporal.json              # P2-D 帧间采样、异常与阈值
      probes/
        <name>.json              # P2-E 探针快照（schema eyeguard.probe/1；P3-K engine 字段含桥状态、契约与提示）
      traverse-1.json            # P2-E / P2-G / P3-I 第 1 次游历摘要（schema eyeguard.traverse/2；3D 含 navmesh 节点与边，VLM 含决策、token 与成本）
      traverse/
        evidence-01-stuck.png    # 2D / 3D 高严重度发现或 3D 逐步游历的截图
        vlm-goal-01.png          # P3-I VLM 每次目标决策前的截图
    explore/
      video.webm                 # P2-D Web 探索主页面录屏（record_video=true 时）
      keyframes/
      recording/
        video.webm               # P2-I 桌面探索录屏
        keyframes/
        record-meta.json
      state-graph.json           # 探索状态图
      action-traces.json         # 每步动作、决策与前后变化
      findings.json              # 探索发现（含混沌发现）
      strategy.json              # P3-G 本次迁移来源、提示与档案更新（schema eyeguard.strategy-migration/1）
      chaos-traces.json          # P2-B 混沌实验、预算、假设与发现序列
      chaos/
        ch-001-after.png         # 每个混沌实验的落地截图
      steps/
        step-XXX-before.png
        step-XXX-after.png
    bugs/
      BUG-001.json               # Bug 单（schema eyeguard.bug/2，含指纹、路径、最小步骤、验证状态、稳定性/replay_runs、证据路径）
      BUG-001/
        trace.json               # 每次重放尝试的动作、结果、耗时、控制台/网络/截图（eyeguard.bug-trace/1）
        console.json             # 重放控制台/页面错误（eyeguard.bug-console/1）
        network.json             # 重放请求与网络失败（eyeguard.bug-network/1）
        run.log                  # 复现验证/每次重放运行日志
        screenshots/replay-N.png # 首次与确认重放截图
```

`result.json` 的 schema 版本为 `eyeguard.p2-adapters/11`，包含运行信息、适配器声明（名称、能力、成熟度、可靠性、可靠性说明、人工介入点）、三态结论、逐场景检查、协议/指标计数、API 请求 / CLI 执行 / 库运行 / 性能压测 / 嵌入式帧 / HIL 控制与时序证据、联合场景与逐通道明细、视觉投票、界面评审、录屏与帧间结果、探针快照与 2D/3D 游历结果（探针带 `engine` 桥状态）、3D VLM 决策与成本、桌面控件树与逐次尝试诊断、跨运行 Bug 历史摘要、跨系统因果假设摘要与明细、跨项目策略迁移摘要与提示、基线漂移计数、性能基线比较（`perfLoads[].baseline`：状态、容差、当前/批准指标、回退项与环境标记）、按来源成本汇总（`cost.sources` / `totalUsd` / `limitUsd` / `unpricedCalls`）、覆盖率、风险预算、采集结果、差异统计、动作序列、探索与混沌摘要、证据路径与环境信息。HTML 报告提供适配器声明、统计卡片、覆盖率/风险门禁、联合场景汇总与逐通道证据、API 请求表 / CLI 执行表 / 库测试表 / 性能压测表 / 嵌入式帧表 / HIL 控制表、视觉对照表、布局与美观评审、录屏与帧间检查、引擎探针与 2D/3D 游历、三图并排、状态图、动作轨迹、混沌实验、Bug 历史追踪、跨系统因果假设、跨项目策略迁移、发现与 Bug 单明细；基线漂移提示会出现在差异区与控制台摘要。

---

## 11. 项目安全审查

安全审查默认关闭，必须在项目配置中显式设置 `security.enabled: true`。它可以独立运行，也会在 `run` / `explore` 场景结束后执行，并把安全门禁合并到最终三态结论。

**发布预设**：`profile: standard` 保持原有辅助审查默认；`profile: release` 会强制安全启用、`enforce`、`fail_closed`、证据脱敏、critical/high 阻断、未知许可证失败、Docker/Podman 沙箱、全部场景与 deterministic 检查覆盖、全部风险预算为 0，并自动加入 `container`、`iac`、`external` 及四类外置扫描器。联合配置会要求覆盖所有通道内的场景名。

```bat
.\eyeguard.cmd init --dir <project> --profile release
.\eyeguard.cmd security <project> --config <project>\eyeguard.yaml
npm run acceptance:security
npm run acceptance:security:containers
npm run acceptance:security:repository
```

release 要求外置扫描器的镜像、命令、格式、网络、显式 `env`、`timeout_ms` 与报告路径完全保持内置预设，不能禁用或改成非必需。所有预设镜像均固定具体版本及 `sha256` digest，禁止 `latest` 或仅用可变标签；升级时应在 `src/config/security.ts`（D-101 拆分后的扫描器预设与 digest 校验）同步版本与 digest，并重新执行容器 smoke 与真实仓库历史扫描。`report_path` 只接受 `/output` 下的规范绝对路径，读取前会校验真实路径、普通文件类型与 8MB 上限。

外置扫描器默认使用固定 digest 的 OSV、Trivy、Semgrep 与 Gitleaks 镜像。Trivy 默认从官方 `ghcr.io/aquasecurity/trivy-db` 与 `ghcr.io/aquasecurity/trivy-java-db` 获取数据库，`standard` 配置可用显式 `env` 覆盖为可达镜像；`release` 必须使用内置值。Semgrep 使用 `p/security-audit` 与 `r/javascript.browser.security.eval-detected` 规则并关闭 metrics；Gitleaks 通过 `GITLEAKS_CONFIG_TOML` 注入可信配置，忽略被扫描仓库自带的 `.gitleaks.toml`，避免目标仓库关闭密钥规则。容器模式的外置扫描报告与 Trivy 缓存先写入宿主临时目录，运行结束或失败时均清理；若输出目录位于工作区内，还会用 tmpfs 屏蔽该路径，避免扫描器读取自己的产物。OSV 解析兼容旧版 `vulns` 与 2.3.2 `packages[].vulnerabilities`，并支持 CVSS v2/v3/v4 基础向量评分。

最小静态审查配置：

```yaml
security:
  enabled: true
  mode: enforce
  fail_closed: true
  block_severities: [critical, high]
  review_severities: [medium]
  required_scanners: [secrets, sast, dependencies, sbom, licenses]
  redact_evidence: true
  exceptions_path: .eyeguard/security-exceptions.json
  sandbox:
    mode: docker
    image: node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5
    allow_host_execution: false
    network: none
    user: 65534:65534
```

| 扫描器 | 已实现能力 | 边界 |
| --- | --- | --- |
| `secrets` | 私钥、访问令牌、模型服务商令牌、数据库连接串密码、敏感赋值 | 模式匹配，不保证识别所有编码、拆分或动态生成的秘密 |
| `sast` | 动态执行、命令/SQL 拼接、危险 HTML、反序列化、TLS/debug/CORS/MD5 等基线 | 不是完整数据流分析或污点跟踪 |
| `dependencies` | 多生态依赖清单与内置已知漏洞基线；可切换 `security.dependency_database.mode: osv` 让内置扫描器直接查询 OSV 实时漏洞库 | 默认 `builtin` 离线匹配内置基线，不是实时完整漏洞库；release 仍另跑 OSV/Trivy 外置扫描；Python 范围版本、URL、可编辑安装、未固定版本和 dynamic dependencies 会进入清单错误并失败闭合 |
| `sbom` | CycloneDX 1.5、purl、生态/来源/直依赖属性与许可证 | npm 有直接依赖但缺锁文件、Python 清单不完整或无法固定版本时失败闭合，不生成虚假完整清单 |
| `licenses` | allowed / denied / review / unknown 策略 | 未知许可证是否阻断由 `fail_on_unknown` 明确控制 |
| `container` | privileged、root、latest、管道 shell、过宽权限等 | 只检查可读取的 Dockerfile/Containerfile |
| `iac` | 公网入口、public ACL、关闭加密、host network、高权限 capability、CI 过宽权限 | 只覆盖已实现的 Terraform/CI 规则 |
| `external` | SARIF、Semgrep、Trivy、OSV、Gitleaks、text 报告解析；release 自动运行固定 digest 的 OSV、Trivy、Semgrep、Gitleaks 镜像 | 需要 Docker/Podman 与相应网络访问；报告必须带完成元数据，扫描执行失败或格式错误不放行；真实容器 smoke 与真仓 Git 历史扫描已在本机通过，但扫描通过不代表没有漏洞 |
| `dast` | 安全头、CORS、Cookie、TRACE、匿名受保护路径、双身份 IDOR、SQL/XSS/命令/路径 canary、SSRF 回调、上传；默认在容器 worker 内执行（docker/podman），宿主执行需显式 `sandbox.allow_host_execution: true` | 有授权边界的有限测试，不是完整渗透测试；容器模式只能访问监听非回环地址的目标 |
| `fuzz` | 有界请求预算、超时、限速、500 与堆栈泄露检测 | 只覆盖配置的 seed 与 canary，不保证发现业务逻辑漏洞 |

依赖漏洞数据源（`security.dependency_database`）：

```yaml
security:
  dependency_database:
    mode: osv                 # builtin（默认，离线）| osv（实时）
    endpoint: https://api.osv.dev
    timeout_ms: 15000         # 1000~60000
    max_queries: 200          # 1~1000
```

`osv` 模式在内置基线之上追加实时结果：依赖按每批 50 个发 `POST /v1/querybatch`，命中的漏洞 ID 再逐个 `GET /v1/vulns/{id}` 取摘要、CVE 别名、严重度与修复版本；与内置基线同包同 CVE 的条目不重复计数（保留内置条目），版本无法解析的依赖保留内置基线结果。严重度取 `database_specific.severity`（缺失按 `medium`），修复版本取受影响区间中大于当前版本的最近 `fixed`。`endpoint` 允许 `https` 任意主机；`http` 只允许 `127.0.0.1` / `localhost` / `::1`，且不允许内嵌账号密码。全部查询失败时该扫描器记为 `error` 并保留内置基线（`fail_closed` 下阻断），部分失败在扫描器 `error` 中列出原因；所有依赖版本都不可查询时不再静默退回——清单非空则记为 `error` 并注明「已退回内置漏洞基线、实时库未覆盖本次依赖」，清单为空只说明未查询；扫描器 `toolVersion` 标记为 `osv-live (<endpoint>)`。验收与 CI 只用本地 mock OSV 服务，避免依赖公网数据与网络稳定性；2026-12-05 另做了一次真实公网验证：`https://api.osv.dev` 查询 lodash 4.17.20 返回 4 个 GHSA，内置扫描器输出内置基线 1 条 + 实时新增 3 条（同 CVE 的 GHSA-35jh-r3h4-6jhm 已按内置条目去重），无扫描错误，修复版本分别映射到 4.17.21 / 4.17.23 / 4.18.0。

动态测试必须同时满足：http/https、URL 无内嵌账号密码、`authorization.enabled: true`、填写 `reference`、主机在 `allowed_hosts` 中；非本机地址还要 `allow_production: true`。请求受全局数量、速率、超时、同源、拒绝重定向和 128 KiB 响应上限约束。DAST/fuzz 默认在容器 worker 内执行：`security.sandbox.mode` 为 docker/podman 时，runner 把 `dist/security` worker 与 `job.json`（目标、授权、身份头、预算起点）暂存到 `/output`，用固定 digest 的 `node:24-alpine` 在 `--network bridge` 执行，结束后删除暂存目录；宿主证据目录只保留脱敏后的 `security/dast/<kind>.json`（镜像、connect_target、请求数、退出码、耗时、stderr 摘要）。loopback 目标改写为 `host.docker.internal`（docker，追加 `host-gateway` 映射）或 `host.containers.internal`（podman），SSRF 回调同样改写，`allowed_hosts` 同时保留原主机与别名；因此容器只能访问宿主上监听非回环地址的服务，严格绑定 `127.0.0.1` 的端口在 Linux host-gateway 下不可达，Docker Desktop 则会代理 loopback。沙箱命令通道不传 stdin，凭据只经 `/output` job 文件受限传入。只有显式配置 `sandbox.mode: host` 且 `allow_host_execution: true` 时才回退宿主进程执行，否则失败闭合。有界模糊测试统计网络失败数：全部失败直接报错（未完成任何有效请求），失败数达到 `max(3, 20%)` 阈值时扫描器记为 `error` 并注明「结果不完整」，部分失败写入 reason（网络失败不计为漏洞），不再静默跳过。真实运行证据：CI ubuntu `security-smoke` 与 2026-12-05 本机 WSL2 Docker 29.10.1 复跑均通过，容器 DAST 产出 6 项发现、`connect_target` 为 `http://host.docker.internal:<port>/`，同时四类外置扫描器 10 项发现、0 扫描错误（本地需给 Trivy 换可达的漏洞库镜像源）。

外置报告先校验完成语义，再解析发现：SARIF 必须含非空 `runs`、每项 `results` 与 `invocations`，所有 `executionSuccessful` 为 true 且无 error 通知；Semgrep 必须含 `results` 和空 `errors`；Trivy 必须含 `Results`；OSV 必须含 `results`；Gitleaks 必须是发现数组或含 `findings` 数组。退出码 0 才无条件接受；退出码 1 仅在 SARIF/OSV/Gitleaks/Semgrep/text 有非空输出且确有发现时接受，Trivy 的退出码 1、空报告、零发现、其它非零退出码与 signal 均失败闭合。解析中途失败（如 ruleIndex 越界、kind 非法）时保留已完成的部分发现并在扫描器 `error` 中注明「已保留 N 项部分发现」，产物 `finding_count` 与发现明细一致；非必需且禁用的外置扫描器以 `skipped` 与原因保留在扫描器清单，不再消失。自有 `security.sarif` 同时补齐 `invocations` 执行元数据，可被上述校验器重新消费。

安全容器只读挂载 `/workspace`，`/tmp` 使用 512 MiB tmpfs，外置扫描器通过独立 `/output` 写报告。库报告必须由测试命令写入 `EYEGUARD_LIBRARY_REPORT_PATH`（`/output/...`），宿主输出目录与场景证据分开；外部扫描器的 `/output` 也与宿主证据文件分开，避免容器产物覆盖证据。POSIX 下输出目录允许非 root 容器用户创建子目录，报告读取会拒绝真实路径越界、符号链接与非普通文件。安全沙箱使用 `network: none` 启动 HTTP 服务时会明确失败，必须显式配置 `network: bridge` 后重试，不再静默放宽网络策略。release 与 MCP 安全审查还强制 digest 固定镜像、非 root 数字 UID、禁止 host 网络；release 禁止宿主执行，MCP 对任何来源配置都禁止宿主安全执行。运行产物目录逐级拒绝符号链接/junction，运行 ID 使用 128 位随机后缀并以排他 `mkdir` 分配，避免同秒并发覆盖。真实 Docker 容器 smoke 已在本机验证只读工作区、非 root 用户、四类外置扫描器、容器 DAST worker、报告完成语义与预期漏洞命中；参数契约与真实容器联调均已通过，但仍受容器运行时、内核、镜像与扫描器自身可信度约束。

```yaml
security:
  authorization:
    enabled: true
    reference: "变更单号或测试授权编号" # 不要填密钥
    allowed_hosts: [127.0.0.1]
    allow_production: false
    max_requests: 200
    rate_per_second: 5
  dast:
    enabled: true
    active: false
    protected_paths: []
    identities: []
    objects: []
    fuzz:
      enabled: false
      method: POST
      path: /
      max_requests: 40
```

`active` canary、模糊测试和上传测试只应在明确授权且可恢复的测试环境开启。SSRF 结果只表示回调探针已发送，必须人工核对目标服务日志；上传测试只使用无害 canary，不等于完整恶意文件检测。

发现使用不含行号的稳定指纹。0.24.0 修正了指纹对规则、路径、URL 与包名大小写及空白/分隔符的处理；旧版本生成的例外指纹不会自动迁移，也不会被静默信任。升级后如旧例外不再命中，应重新核对该发现并按当前报告的指纹重新审批，不能直接批量改写例外文件。例外文件必须包含审批人、审批时间、审批引用、理由和过期时间；过期或字段不完整的例外不会生效，重复指纹与无效条目会使治理扫描失败：

```json
{
  "exceptions": [
    {
      "fingerprint": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      "reason": "已确认测试环境误报",
      "approvedBy": "审批人",
      "approvedAt": "2026-01-01T00:00:00.000Z",
      "approvalReference": "SEC-1234",
      "expiresAt": "2099-01-01T00:00:00.000Z",
      "allowCritical": false,
      "signature": "<审批系统计算的 64 位 HMAC-SHA256>"
    }
  ]
}
```

`profile: release`、`security.mode: enforce`、`allowCritical: true` 或任何已提供签名的例外都必须通过 HMAC-SHA256 校验。审批系统从 `EYEGUARD_SECURITY_EXCEPTION_KEY` 读取至少 32 字节密钥，对 `version/fingerprint/reason/approvedBy/approvedAt/approvalReference/expiresAt/allowCritical` 的规范 JSON 载荷签名；密钥不得写入仓库或报告。critical 例外还必须显式 `allowCritical: true`。HMAC 只证明持密钥者未篡改内容，不能替代独立审批、职责分离和定期复核。

`audit` 模式下阻断级发现至少进入需复核；`enforce` 模式下阻断级发现直接阻断，`fail_closed: true` 时扫描器错误或必需扫描缺失也阻断。`fixed` 发现不参与开放阻断。证据在结果与报告中脱敏；`redact_evidence: false` 当前也不会恢复原始秘密。API 响应证据另存响应体 SHA-256 与被脱敏字段 SHA-256 变更指纹，用于跨运行检测秘密值变化，不保存秘密原值；旧证据没有对应哈希时不会仅因字段新增产生差异。安全产物为 `security.json`、标准 SARIF 2.1.0 `security.sarif` 与可用的 `sbom.json`。

**能力声明：扫描通过不代表项目没有漏洞，也不能保证发现未知漏洞。** SAST、有限 DAST、内置依赖基线和规则式容器/IaC 检查不能替代人工渗透测试、完整供应链审计和业务逻辑审查。

专项验收 `scripts/acceptance-security.mjs` 当前结果 **126/126 个不重复用例、753 条断言通过**，覆盖 release 预设与联合通道覆盖、digest/root/host 拒绝、MCP 可信配置根与宿主执行拒绝、扫描完成元数据与退出码、HMAC 例外、128 位运行 ID 与符号链接目录、Python/Cargo/Pipfile/Poetry 清单失败闭合、依赖声明与锁文件一致性、版本精度与 npm 预发行范围、OSV 严重度校验、内置依赖扫描器的 OSV 实时源（本地 mock 成功映射、与内置基线去重、源不可达时失败可见并保留基线、配置校验与默认离线）、指纹/门禁、脱敏与敏感值变更指纹、沙箱参数与输出目录重叠拒绝、库报告 `/output` 边界、clean/vulnerable 夹具、六种外部报告、外置报告文件与符号链接越界、CVSS v2/v3/v4、动态正反例、CLI/MCP 与三类报告。真实 Docker 容器 smoke 已在本机执行并通过：Trivy 4 项、OSV 4 项、Semgrep 1 项、Gitleaks 1 项，合计 15 项预期发现、0 个扫描错误；真实仓库 Git 全历史 Gitleaks 扫描通过且为 0 项发现。`.github/workflows/security.yml` 现在分五类 job：`unit`（ubuntu + windows 双平台，`npm test` 单测与覆盖率门禁、`mutation:check`、`claims:check` 与文件规模门禁）、`mutation`（ubuntu，PR/push 受影响模块、夜间/手动全量 10 模块，180 分钟超时）、`pr-acceptance`（windows，PR/非 master 分支只跑核心冒烟 + 受影响套件）、`acceptance-shard`（windows，master push/手动/夜间按 5 个分片串行覆盖全部 63 个非 security 验收套件）、`security-smoke`（ubuntu，安全专项 + 真实容器 + 真仓历史）；另有仅手动触发的 `.github/workflows/soak.yml`（D-501：托管分段续跑累计 24h / 自托管单 job 24h / 托管 p3m 冒烟）。已知桌面/浏览器抖动套件失败后自动重试一次，并在注解与 step summary 写明“首次失败 + 重试”；重试仍失败保持 FAIL，不掩盖真实失败。容器 smoke 必须实际命中预期漏洞/密钥，空报告或零发现不能通过，真仓历史扫描要求 Docker/Podman 可用且零发现。`examples/security-demo/vulnerable` 和验收脚本中的密钥都是故意构造的假夹具，不要把它们当生产代码，也不要直接扫描整个仓库后把夹具发现误报成产品漏洞。

## 12. 验收记录

历轮验收的完整记录（2026-11-22 起：各轮回归数字、失败分类与修复、CI 修复与外部实证）见 **`docs/acceptance-records.md`**。

深度提升的待办、评分卡（D1–D7）与量化验收口径见 **`docs/depth-backlog.md`**（2026-12-12 建立，2026-12-23 更新），模块边界决策见 **`docs/adr/`**。覆盖率自 2026-12-12 起改为全 `src` 口径（当前 240 个文件）并做 ratchet：单测实测 **71.41% / 84.52% / 80.70%**（2026-12-29 合并刷新后实测；行/分支/函数，240 文件；1070/1070 测试，合并基线单测列 71.41%/84.52%/80.70%；ratchet 下限 50.29%/68.85%/60.71%；2026-12-21 为 65.35% / 79.95% / 74.51%，2026-12-20 为 65.31% / 79.63% / 74.51%，2026-12-19 为 65.29% / 79.38% / 74.51%，盲审复跑 65.27% / 79.35% / 74.51%），2026-12-29 已对全部 63 个非 security 验收套件全量刷新合并基线（`suites=63`、`files=240`、`measuredAt=2026-12-29T05:11:22.102Z`，日志 `.tmp/coverage-merged-63-20261229.log`）得 **84.59% / 86.73% / 92.61%**（验收单独行 76.39% / 72.38% / 86.12%；较 2026-12-28 前次 63 套件基线 84.02%/86.69%/91.74% 行 +0.57pp、分支 +0.04pp、函数 +0.87pp，较 54 套件基线行 +1.35pp、分支 +0.62pp、函数 +1.29pp，E-605 完成且含 E-204 新增模块；安全专项另由 security-smoke 执行；见 `docs/coverage-baseline*.json`、`scripts/coverage-gate.mjs`、`scripts/coverage-merged.mjs`）；旧门禁 87.13% 仅统计 13 个文件（约 9.4% 代码），不再是全仓结论。未跑项、缺环境能力与门禁豁免统一登记在 **`docs/waivers.md`**，外部人工/环境项收口步骤与记录模板见 **`docs/external-closure-kit.md`**，审查能力极致化规划待办（2026-12-24 提出，E-001～E-004、E-101～E-106、E-201、E-202、E-203、E-205、E-301、E-302、E-303、E-304、E-305、E-501、E-503、E-604、E-401、E-402、E-403、E-404、E-405 已完成，E-602 部分完成，E-605 已完成，E-603 已完成）见 **`docs/review-excellence-backlog.md`**；规模基线（1,000 场景、10 万条安全发现）见 **`docs/scale-baseline.md`**，变异测试报告见 **`docs/mutation-report.md`**（D-403 核心 8 模块组 10 个已登记模块实测，2026-12-22 合计 19,053 变异体 / **98.10%**（covered 98.31%，18,626 杀死 + 65 超时）/ **362 条等价豁免、未豁免 0**（diff-compare 2、verdict-engine 13、run 18、evaluate 12、diff-adapter 102（1,906 变异体、1,756 杀死、48 超时、80 存活、22 无覆盖，94.65%，全部逐条审计完成）、config 85（6,083 变异体、5,998 杀死、0 超时、76 存活、9 无覆盖，98.60%，全部逐条审计完成）、baseline 35、spec 27（2026-12-22 注入式补测 96.51%，原 172/174 已杀死）、report 68（7,112 变异体、7,044 杀死、0 超时、66 存活、2 无覆盖，99.04%，全部逐条审计完成）；D-403 审计闭环）；D-404 CI 10 模块全量门禁已在 schedule/master push/PR 路径成功回填，PR #14 全量 mutation 约 34.0min、PR #16 PR/push 全量 mutation 36m10s/53m36s 并合并 `16a499f`、PR #18 PR run 全量 10 模块 mutation 61m15s 与 push run 仅选 `report` 21m31s 并合并 `b5dda75`）与存活体清点 **`docs/mutation-survivor-audit.md`**。

当前口径（2026-12-19 更新）：master push/手动触发/夜间全量由 `acceptance-shard` 的 5 个 windows 分片承担（每片内部串行；当前注册 **63 个非 security 验收套件**（2026-12-26 新增 `diff-review`、`proof-evidence`、`review-clusters`、`metrics`、`config-review`、`code-review`、`mutation-exemptions`、`flaky-governance`、`zero-silence`、`stateful-explore`、`repro-evidence`、`fix-verification`、`root-cause`、`auto-close`、`vision-routing`、`perf-capacity`；2026-12-25 新增 `benchmark`、`ui-oracles`、`oracles`、`domain-oracles`、`review-determinization`、`checker-self`；含 `review-coverage`、`desktop-notepad`）；`security` 由 `security-smoke` 单独执行），`pr-acceptance` 在 PR/非 master 分支只跑核心冒烟与受影响套件；`unit` job 在 ubuntu-latest + windows-latest 双平台运行 `npm test`、`claims:check` 与 `mutation:check`（单文件覆盖率 ratchet 以基线平台 Windows 为准，Ubuntu 只校验总体覆盖率）。真实 CI 证据（2026-12-19 通过 GitHub API/job 日志核对）：run **50434605725**（push master `649cb01`）conclusion=success——双平台 `unit`、`security-smoke`、5 个 `acceptance-shard`（8 / 16.9 / 10 / 11.8 / 7.3min）与 `mutation`（33.5min，命中 `security.yml` 全局触发按全量 10 模块）全部 success；run **50393023139**（schedule `bccd2de`）全量 10 模块 `mutation` success（51.6min）；run **50429371242**（PR `9335773`）`mutation`（33.3min）+ `pr-acceptance`（7min）success；PR #2 run **50442682693**（`5caad05`）双平台 `unit`、`mutation`（受影响 `verdict-engine` + `run`，5.4min）、`pr-acceptance`（20 个受影响套件，21.4min）全 success；合并后 master run **50444894163**（`420eed7`）conclusion=success：`mutation` 5.3min（`verdict-engine` + `run`）、5 个 `acceptance-shard`（6.5 / 15.9 / 10.4 / 11.4 / 6.7min，分片 2 含 `p2c` 119/119 与 `desktop-notepad` 8/8）、双平台 `unit`、`security-smoke` 全绿。`mutation` job 在 PR/push 按受影响模块、夜间/手动跑全量（当前 10 个已登记模块，核心 8 模块组全部 ≥70%，2026-12-19 重跑 `verdict-engine` 98.23%、存活体全部审计），与全量验收并行作为快速反馈，不替代检出能力验收。长稳浸泡可选工作流 `.github/workflows/soak.yml` 仅手动触发：托管 runner 单 job 上限 6h，不能单 job 连续跑 24h；可用 `hosted-segmented` 5 个串行托管 job 经 artifact 续跑累计，或用 `self-hosted-24h` 自托管 runner 单 job 跑满 24h（2026-12-19 修复 upload-artifact 隐藏目录后短时 5 段验证 run `50461501169` 全部 success；正式 24h run `50462185427` 前 3 段成功约 16.5h 后因第 4 段下载多文件 artifact 失败而终止；单文件 tar.gz 状态传输短时 run `50572864217` 5 段全 success；正式 24h run `50573675835` 5 段全 success（2026-12-20T03:05Z–2026-12-21T03:08Z），`soak-state-5` 核验 soak.json status=completed/1432 轮全 pass/0 errors/durationMs=86400001.769/RSS 稳定 avg59.1/最大122.1MB，D-501/W-004 已完成（句柄/临时目录未单独量化已登记））。

---

## 13. 已知限制（统一门禁）

- **适配器覆盖是分阶段的**：九类适配器均已可用，高级能力仍分阶段：桌面探索、桌面录屏与嵌入式 HIL 已支持；串口/CAN 通过用户提供的桥接进程接入（EyeGuard 不直接打开设备），HIL 仍只支持 TCP，`eyeguard adapters` 会明确标注当前边界，未实现的能力不会静默通过。
- **API 适配器只验证协议契约**：状态码、响应头、JSON 结构、请求序列与延迟不等于业务语义正确；鉴权失败是环境问题还是缺陷、写操作能否触碰真实数据、延迟阈值定多少，都需要人工判断。
- **API 产物不保存请求头**：这是刻意的秘密卫生设计；需要排查鉴权时请用配置中的非敏感请求头或本地日志，不要把真实 Token 写进配置。
- **API 请求体可能有敏感数据**：响应体会落盘用于证据；涉及个人信息的接口请使用测试数据，或只断言 `text` 长度/字段而不落盘完整响应。
- **CLI 适配器执行 shell 命令**：配置文件与代码同等可信；不要运行来路不明的配置。命令超时后会终止进程树，但外部遗留的副作用（远程部署、数据库写入）无法自动回滚。
- **CLI 文件变更只覆盖声明路径**：只有 `cli.watch_files` 里的文件参与哈希比较；未声明的文件系统副作用需要人工确认。
- **CLI 文本断言易受本地化影响**：stdout/stderr 的格式、语言、颜色控制符都可能变化，断言应尽量依赖退出码与结构化输出。
- **API/CLI/库/性能/嵌入式无视觉与探针**：`vision`、`probe`、`traverse`、`frames` 在这些适配器下标记为不适用，不会产生截图或基线。
- **适配器可靠性是声明不是保证**：`high` / `medium` / `low` 用来提示哪类结论更可信，不能替代人工终审。
- **能力成熟度决定深度分母**：`stable` 才计入深度评分；`beta` / `experimental` 必须显式标注，不能用「已交付」冒充「已稳定」（分级清单见第 0 节与 `docs/depth-backlog.md`）。
- **录屏依赖 ffmpeg**：优先用 `record.ffmpeg_path`，否则查 PATH 与 Playwright 缓存；都找不到时只降级为需复核，不会自动下载。
- **帧间检测是粗粒度筛查**：按 2 像素步长抽样，只判断相邻帧的整体变化、闪白/闪黑与纯色帧，不做逐像素动画差异、不测帧率、不分析音频。
- **视觉时序检测是块级灰度采样**：`timeline` 把画布缩放到 N×M 网格（默认 10×6）后逐帧读取块中心亮度，只测亮度时序（`channels: luma_chroma` 时追加 Cb/Cr 色度时序、只报周期性色闪），不测几何或文字；Chromium 的缩放采样近似“块中心点采样”而非严格面积平均，小于块中心间距的细小缺陷可能漏检，需要调大 `block_cols`/`block_rows`（最高 64×64）或缩小 `region`。单帧缺陷必须落在采样窗口内；`raf` 模式受显示器 60Hz 上限约束（实测帧率解锁无效），`step` 模式以虚拟时间驱动 rAF 回调，要求页面渲染必须挂在 `requestAnimationFrame` 上，直接 `setTimeout` 或异步渲染的页面会失真。判定阈值（幅度 4、频率 3~50Hz）是启发式默认值，强噪声或 TAA 画面需要自行调参并配合人工复核；P5-6 起可开 `adaptive_threshold` 按运行内噪声底自动抬高有效门限（只升不降，低于 `3×噪声底` 的弱信号会被主动忽略）；P5-3 起可开 `sub_block` 用 2× 子网格块内 min/max 补检块均值静默的小块微闪（`raf`/`step` 与 `screencast` 均支持：`screencast` 由解码线程按 2×2 子格面积平均计算，逐帧约 +4.7ms；静默窗口与噪声限制见量化声明）。
- **screencast 通道的能力边界**：`mode: screencast` 走 Chromium CDP 合成器帧（PNG，宽度上限 `max_width` 默认 960、可配 320~1920；P5-4 起确认回执立即发送、解码在 worker 线程，本机实测 59.5~60fps≈合成器上限，虚拟化 CI runner 不承诺，历史实测约 20~29fps）；页面无内容变化时不出帧，静态页可能只有 1 帧，此时不检测也不报错；采样受 Nyquist 限制（本机约 30Hz，且每周期 ≥4 样本才稳定、稳妥覆盖约 15Hz 以内；CI runner 更低），更高频闪烁需用 `raf`/`step` 通道；人为提高 `max_width` 或整机高负载会降低可达到的帧率；块亮度为 Node 侧面积平均（比画布缩放的块中心采样更接近真实亮度）；`stutter` 只在 `raf` 模式判定，screencast 出帧由内容驱动，帧间隔不代表卡顿；端到端验收锚点用 `?bug=flicker&hz=4`（`&hz=` 可调）适配低帧率环境，帧率档位断言 ≥16fps。出帧成簇夹长停顿属非均匀采样，2026-12-05 起去趋势与漂移窗改按时间切窗（见机制段），CI 实测 14.5fps + 500ms 级停顿下 1.2Hz 锚点稳定检出；14.5fps 下 2Hz 闪烁仍会因停顿重采样退化为抖动候选，视频证据套件因此把锚点定为 1.2Hz（`flicker_min_hz: 1`）。
- **视觉时序量化声明只覆盖合成标注口径**：P4-4 的检出率/误报率数字来自固定种子合成样本（正弦闪烁、单帧脉冲、帧间隔卡顿与四类正常画面），P5-1/P5-2/P5-3/P5-6 扩至 262 例（增加色度闪烁、正常彩色画面、局部/全局漂移及漂移速率参考，P5-6 增加自适应噪声/信号/抑制对照组，P5-3 增加亚块小块闪烁/噪声/运动/守卫对照组），条款与不覆盖清单见「视觉时序量化声明（P4-4）」；不是对任意真实画面的保证。块内噪声 σ≥4 灰度级会触发 jitter、非周期色度变化不在声明内，真实引擎画面请配合人工复核。P4-7 默认开启的 `motion_filter` 会用启发式规则过滤「全局块均值台阶」（≥50% 块同帧幅度越限，方向不限，含阶跃边沿的反向残差峰）与「邻块同向错时事件」（±2 块内 ≥2 个邻居、±0.25s、不同帧）——移动物体与场景过渡因此零误报；2026-12-05 起改为双轨判据：峰值 ≥6×噪声底的强候选需邻居 0.1s 短窗同向位移才被抑制（σ2 下单帧 15/30 脉冲校准 6/6、扩展 40/40，不再被邻块巧合过滤），噪声量级候选仍按邻居同向巧合抑制（σ≥2 噪声下与噪声无法区分的小脉冲仍不承诺）；真实缺陷若整体覆盖过半画面且幅度达门限，仍可能被当作场景过渡过滤。产物中的 `suppressed` 计数与摘要「已过滤 N 项」用于人工抽查；L1-2 起每个被抑制候选都带块坐标、帧区间、幅度与原因，幅度显著高于同因典型的自动升级为需复核，确有抑制时还会自动关闭 `motion_filter` 复跑并把额外候选记入 `suppression.audit`。P5-2 的 `drift` 默认只报局部漂移（≥12/秒声明线），全局同向慢变默认按场景过渡抑制并计入 `suppressed`，疑似误抑制时用 `drift_scope: all` 复核；持续不足一个 1 秒窗或低于 `drift_min_delta` 的变化不判漂移。P5-6 的 `adaptive_threshold` 默认关闭，开启后只升不降门限、弱于 `3×噪声底` 的信号被主动忽略，不承诺消除强噪声下的全部残余告警（σ6 关闭 `motion_filter` 实测残 1 条）。P5-3 的 `sub_block` 默认关闭，`raf`/`step` 与 `screencast` 均支持（`screencast` 子格为解码侧面积平均）；小块占块内 1/4 面积时块均值摆动约为子块极值的 1/4，子块噪声 σ≈1 即会挤掉静默窗口，此时由块均值通道兜底，不承诺「任意小块」都走亚块通道。
- **Web 录屏只覆盖主页面**：探索中的组合/重放实验使用临时页面，不单独保留视频；需要证据时仍有逐步截图与 Bug 单截图。
- **桌面录屏是可见窗口的帧采集**：250ms 一帧、最长 600 帧，只录窗口区域且不含音频；窗口移动、缩放、被遮挡、最小化或显示器休眠会造成裁切/黑帧，需要完整窗口证据时请保持窗口置顶可见；原始帧为 JPEG，关键帧因此是 `.jpg` 而不是浏览器录屏的 `.png`。
- **帧间采样时机由场景控制**：`frames` 只采动作执行期间；页面加载前或场景结束后的瞬时异常需要调整等待与采样窗口。
- **Critic 也只评最终截图**：不展开折叠菜单、不切换主题、不检查悬停/焦点态；截图之外的中间态需要靠场景动作或探索器覆盖。
- **规则层基于 DOM 与计算样式**：Canvas、WebGL、背景图片里的文字与图形不参与对比度/重叠判断；跨 iframe 内容也不在范围内。
- **规则层会受伪元素和复杂层叠影响**：当前只比较元素自身矩形与最近不透明背景，不能替代完整的人工可访问性审计。
- **Critic 不阻断**：它只把场景升级为需复核；要拦截发布，仍需确定性断言、视觉 high 失败、门禁或预算。
- **预设场景的视觉只看最终截图**：没有多帧、悬停/展开等中间态；探索器会给每步前后截图，但仍是离散帧，没有视频级连续性判断。
- **探索动作有限**：Web 为 click / dblclick / fill / press / scroll / wait / goto / finish；桌面为 click / fill / press / wait / finish，没有拖拽、上传、多标签页与 iframe 内操作，也不支持滚轮与右键菜单。
- **混沌是启发式且有上限**：Composer、接缝探测、混沌模式各有固定上限；LLM 假设只调用一次，selector 必须来自快照；预算耗尽会提前停止并把探索结论降为需复核。
- **混沌发现永不单独阻断**：`source=chaos` 最高只进入需复核，避免把探索噪声当成确定性失败；需要硬约束时配置 `gate.risk_budget.max_chaos_high_issues`。
- **混沌等待动作也计入预算**：`chaos.budget.max_steps` 统计所有执行动作（含 wait），预算偏小时可能来不及跑到 LLM 假设。
- **生产环境默认禁止混沌**：非本机 `base_url` 必须显式设置 `allow_on_production: true`；这不能替代备份、灰度与权限控制。
- **游历只驱动键盘移动**：2D 默认方向键、3D 默认 WASD，可改键位，但不支持鼠标点击寻路、摇杆/手柄或触屏滑动；斜向移动、连续移动类游戏需要自行适配或改用脚本路径。
- **游历依赖探针契约**：2D 角色坐标必须是整数 `col/row`，地图必须是 `tiles.walkable[row][col]` 的网格；3D 必须有 `navmesh.nodes/edges` 与浮点 `player.x/y/z`；分区加载、滚动地图、动态障碍或使用引擎内置 NavMesh 数据的项目需要先做一层快照适配。
- **导航网格契约由游戏方提供**：节点图、边与地面高度不会从引擎自动导出，必须由探针显式暴露；节点之间的可达性只按边判断，不验证真实碰撞体、斜坡、跳跃或传送机制。
- **随机游历不保证穷尽**：固定种子保证可复现，但步数耗尽时可能仍有未访问格子/节点，此时只会进**需复核**，不会误判为可发布，也不会伪装成通过。
- **步进判定按快照轮询**：移动动画慢于 `step_timeout_ms` 时可能把“正常慢”误判为 `stuck`，需要调大超时；反之超时过大会拖慢长游历。3D 每跳轮询前会松开按键，因此不适合必须持续按住才能移动的游戏。
- **探针快照是离散采样**：两次采样之间的瞬时异常（一帧穿墙、短暂出界或坠落）不会记录，需要缩小轮询间隔或在游戏内埋点。
- **探针检查在 `node:vm` 里对快照求值**：只能访问快照对象本身，1 秒超时；不能调用页面函数或读取引擎内部状态。
- **HTTP 探针端点不做鉴权**：默认按受信任的本机端点处理，不要把未鉴权的内网端点暴露到公网。
- **原生引擎桥的编译实证分引擎记录**：Godot 4.7.2 已通过 `examples/godot-real` 的真实 Windows/Web 导出、原生端点与页面探针联调；Cocos Creator 3.8.8 已通过 `examples/cocos-real` 的真实 Web Release、资源包与页面探针门禁；Unity 2022.3.62f3c1 已于 2026-11-29 通过真实 Windows 与 WebGL Release 构建、原生端点与页面探针验证（专项 8/8、99/99）。Unreal 工程与官方构建入口已建立，但真实编译受官方引擎缺失阻塞。工程结构检查与 mock 通路均不等于对应玩家运行通过。
- **桥包通道与 CLI 端点不同层**：随仓库的桥包中，Unreal 只提供 HTTP 端点，Cocos 只提供页面注入，Unity / Godot 两者都有；CLI 的 `engine.probe_endpoint` 只校验 URL 与 Unreal 必填，任何页面型快照都可由自建代理暴露为 HTTP JSON（P3-K 用统一端点夹具走通 7 种 kind），但这不代表仓库提供了该引擎的原生端点。原生 HTTP 服务与 JSON 序列化需自行实现，端点无鉴权、无 TLS，只适合本机或受信网络。
- **桥标记是兼容性护栏，不是真实性证明**：缺失标记只提示而不改变结论，契约版本或引擎类型不匹配才阻断；但任何服务都能伪造带正确标记的快照，仍需信任被测游戏本身。
- **浏览器桥依赖页面对象**：Three / Phaser / Pixi 桥在页面上下文读取 `scene` / `app` / `player` 等注入对象；严格 CSP、iframe 隔离、跨域画布或压缩混淆导致对象不可见时会采集失败，应改用 `engine.kind: custom` 的 HTTP 端点或自定义桥。
- **桥只统一标记与基础字段**：`eyeguard_bridge`、引擎/契约校验只证明快照来源，其余字段按各引擎桥的映射输出；未提供的字段会以默认值或缺失出现，FPS 与帧数也需游戏自行提供。
- **WebGL / Canvas 采样是离散快照**：桥不拦截渲染循环，瞬时碰撞、单帧穿模与快速动画可能落在两次采样之间，需要缩小轮询间隔或在游戏内埋点。
- **桥契约需与桥代码同步升级**：修改字段语义或标记时应同时升级 `eyeguard.probe-bridge/1` 契约与各语言桥，并重新跑 P3-K；旧桥仍可读取，但不保证新增字段。
- **桌面适配器按平台覆盖**：Windows 依赖 PowerShell 5.1 + UI Automation（截图仍用 PrintWindow，约 15fps，未接入 Windows Graphics Capture 60fps）；Linux 走 X11 + AT-SPI（pyatspi / xdotool / scrot），Wayland 原生无障碍树未验证；macOS 明确不支持，不会静默通过。自绘控件、缺少无障碍名称的控件可能无法发现或操作，系统对话框、文件选择器与权限弹窗需要人工介入；高 DPI 与多显示器会改变坐标和截图尺寸，需要分基线；截图按窗口屏幕区域采集，被测窗口被其他置顶窗口遮挡时会误判，运行前应让被测窗口可见。桌面自主探索已支持（P2-H），但只把控件树可发现且有名称的控件交给决策模型，纯视觉反馈与覆盖不保证；死控件按“点击后标题与控件树都不变”判定，异步慢响应可能误判，可调大 `settle_ms` 缓解；桌面探索不生成自动复现 Bug 单，结论最高只到需复核；混沌、组合动作与不变式在加载配置时拒绝；桌面录屏已支持（P2-I/P5-7），默认目标约 15 fps（`record.desktop.interval_ms` 可调，实际有效帧率受窗口大小与机器负载影响），按初始窗口区域采集，窗口被遮挡、最小化或移动时画面会缺失。
- **库适配器只认结构化报告**：只能读取 JSON 报告，测试框架需要自行输出该文件；报告可能包含敏感数据（环境变量、内部路径），落盘前请确认；旧报告按 mtime 判定，系统时间异常或命令立即读旧文件时可能误判。安全容器下源码 `/workspace` 只读，命令必须把报告写入 `EYEGUARD_LIBRARY_REPORT_PATH`，不能沿用宿主路径直接写报告。
- **性能适配器只覆盖 HTTP/WebSocket/MQTT/gRPC**：WebSocket 每条采样独立建连（可发一条文本消息并等首帧），不覆盖长连接持续消息吞吐、子协议、压缩与客户端认证；MQTT 只做 3.1.1 发布（QoS 0/1），不覆盖订阅、保留消息、共享订阅与集群 broker；gRPC 只解析 proto3 子集（无 extend、无客户端流式），不支持反射、压缩与拦截器；结果受本机负载、网络与并发调度影响，不能单独证明生产容量；`perf.isolated` 是人工承诺，工具无法验证环境是否真的隔离；非本机地址默认拒绝，但显式允许后仍可能对真实环境产生压力。
- **性能基线只比较 p95/p99 与错误率**：容差与最小增量需自行调校，机器负载、并发调度与短暂抖动都可能触发回退提示；`environment_mismatch` 只核对 `perf.isolated` 布尔值，不比较 CPU、内存、网络距离或部署版本。缺基线、回退与环境不一致都只降到需复核；批准是对“这个结果可接受”的人工判断，工具不能证明基线本身合理。
- **性能基线文件没有并发锁**：同一配置目录下并发批准同一场景/压测会互相覆盖，需自行串行；历史归档按文件复制，最早归档失败不会阻断新基线写入，但不保证每个旧版本都可恢复。
- **成本预算按 fail-closed 处理未计价调用**：`totalUsd` 是所有已计价来源之和；设置 `max_cost_usd` 时，只要存在未配置单价的调用就按“无法核对”阻断，不会把未计价部分估算进去或放行。未设置上限时未知调用只计入 `unpricedCalls`。单价与 token 均来自 provider 返回值与自填配置，工具无法验证账单真伪。
- **缓存上限按文件数而非字节数**：`vision.cache.max_entries` 不限制单条大小，也不感知磁盘配额；清理按 mtime，时间精度不足时可能保留最近写入而删除更旧条目，多进程并发写同一目录时清理结果以最后一次扫描为准。
- **嵌入式串口/CAN 依赖外部桥接进程**：EyeGuard 只与桥接进程交换文本行，不直接打开 COM 口、不验证物理层时序，也不证明桥接实现正确；`log` 模式不建立连接，检查全过也只能到需复核；仿真与桥接演示不能替代 HIL 和真实设备时序验证。
- **3D 游历不等于物理正确性**：它只验证“沿声明的导航边能走到、不到墙里、不掉出地面”，不验证跳台、斜坡、动态障碍、传送或真实碰撞体；无探针时 3D 只能做截图与视觉判断，确定性能力低，穿模、姿势自然度与美术风格仍需人工终审。
- **VLM 游历只选目标，不保证目标语义**：“去 n4”是模型对画面的主观判断，工具只验证该节点存在、可达且能走到，不验证“n4 是否真的值得探索”；目标覆盖不等于场景内容被正确理解。
- **VLM 看到的只是单帧**：每次决策只带当前截图与文本状态，模型看不到动画、声音或镜头外内容；截图加载失败会记 `vlm_error`，但不会重试该目标。
- **VLM 错误不阻断**：模型返回非法 JSON、无效节点、不连通目标或 HTTP 失败都只把结论压到需复核；只有引擎侧真实的卡住、偏离、坠落与出界才阻断。解析重试只针对 JSON 解析失败，传输错误不会自动重试。
- **VLM 游历有真实费用**：每次决策一次模型调用（解析失败会额外重试一次），截图会随请求发送；费用按 provider 返回的 usage 与自填单价统计，未配置单价时成本为空。建议先用小 `max_goals` 与 `steps` 验证提示词与目标命名。
- **VLM 不能驱动按键或坐标**：模型只能返回 `target_node` / `done`，无法指定按键、坐标或任意脚本；这避免了模型绕过导航网格直接控制角色，但也意味着复杂机关、跳跃与解谜无法交给模型完成。
- **只有 OpenAI 兼容协议**：决策模型与视觉模型都需要兼容网关。
- **视觉交叉投票必须两个 provider**：单模型结论一律 unknown，这是刻意的防误报设计。
- **成本取决于 provider 返回的 usage**：接口不返回 usage 时成本为空；单价需要自己填写。
- **Bug 最小化是贪心算法**：不保证全局最小；依赖路径可重放，动态数据可能 `not_reproduced`。
- **Bug 历史按描述文本匹配，不是语义去重**：指纹由项目、适配器类型、来源、Bug 类型与归一化描述计算，不含标题与严重度；描述文案改写会产生新条目，不同问题共用同一描述会被合并，同一轮内的重复指纹只计一次出现。
- **未再出现不是已修复**：只有探索状态为 `explored` 才累计未再出现；预算耗尽、探索失败或未完成都不会更新该状态。当前没有自动或人工关闭历史 Bug 的命令，必须人工核对证据。
- **历史只覆盖探索产出的 Bug 单**：预设场景断言、API / CLI / 库 / 性能 / 嵌入式检查失败不会进入索引；桌面探索不生成 Bug 单，因此不会产生历史条目。
- **历史索引没有跨进程锁**：同一配置目录下并发运行同一项目/类型的探索会互相覆盖，需自行串行；索引是本机文件，不跨机器同步。损坏重建会从空历史开始，旧条目不会自动合并，备份文件仅用于留证。
- **历史索引写入失败会阻断**：跨运行证据链无法持久化时，整体结论按阻断处理。
- **因果假设是模型的猜测，不是自动归因**：它只消费本次运行已有的结构化证据，不重新执行场景、不做对照实验；`supported` 仅表示引用了失败证据，因果链本身可能错误或遗漏，必须人工核对。
- **接缝覆盖受证据来源限制**：某次运行没有产生某类证据（未压测、未开 HIL、未探索、无桌面控件等）时，对应接缝不可用；证据包默认最多 60 条，证据过多时只保留优先级更高的部分。
- **有据假设只进需复核**：与混沌、Bug 历史一样，EyeGuard 不会因为因果假设直接阻断；要硬拦截仍需确定性断言、门禁或风险预算。模型请求失败或输出无法解析同样只进需复核。
- **因果假设有真实费用**：证据包可用时每次运行一次模型调用（`no_evidence` 时 0 次），与探索预算相互独立；`causal.provider` 与 `explorer.provider` 可指向不同模型，成本按各自返回的 usage 统计，单价需自行填写。
- **死按钮是启发式**：异步慢接口可能误判，可通过调大 `settle_ms` 缓解。
- **状态指纹不看像素**：同 URL、同 DOM 但内容由 Canvas 绘制的变化可能被合并为一个状态。
- **探索有真实费用**：每步一次决策调用，混沌假设还会额外调用一次；建议先设 `budget.max_tokens` 与 `chaos.budget.max_tokens`。
- **MCP 一次绑定一个默认配置**：多项目可传 `project` 参数，但没有跨项目聚合视图。
- **浏览器内游戏需要 Web 页面承载**：原生客户端游戏仍只能通过自身暴露的 HTTP 探针间接接入；桌面窗口截图与输入自动化覆盖 Windows UI Automation 与 Linux X11 AT-SPI；macOS、Wayland 原生与 Windows WGC 60fps 未覆盖，不做内存注入或引擎内部 API 读取。
- **`expr` 依赖页面 eval**：严格 CSP 的站点会失败（会报错，不会假通过）。
- **截图稳定性**依赖固定视口、禁用动画；强动态页面需要配置忽略区域。
- **基线只按视口区分**，尚未按平台/主题分基线。
- **本机依赖 Edge**。若要用 Chromium，需要 `npx playwright install chromium` 并把 `browser` 改为 `chromium`。
- **便携 Node 与依赖不随 git 走**：换机器需要安装 Node 20+ 并 `npm install`，或把 `.tools/` 与 `node_modules/` 一起拷走。
- **不承诺零人工**：可发布才自动放行；需复核必须看证据；主观项永远需要人。

---

## 14. 可信边界

每个检测器的幅度/频率/噪声/帧率/平台包络、不覆盖清单与验收套件都写在 [`docs/detector-envelopes.json`](docs/detector-envelopes.json)（schema `eyeguard.claims/1`），由 `npm run claims:check` 机器校验；本节的「能做到 / 不能做到」是同一份承诺的人类可读版本。**包络外不静默通过**：采样帧数、有效帧率、时长或平台不足以评估时沿用 L1-1 守卫输出 `unknown` 并升为需复核；信号幅度/频率/噪声超出校准带时清单标为 `no_claim`，明确「不作检出承诺」，不会把未覆盖写成通过或已覆盖。

P0 适配器能做到：用同一套三态门禁处理 Web 页面、HTTP 接口与 CLI 命令；每个适配器明确声明能力、限制、判定可靠性与人工介入点；API 请求序列、状态码、响应结构、延迟与 CLI 退出码、文件哈希变更、幂等性可做确定性断言并阻断发布；请求/执行证据可追溯且默认不落敏感头与环境变量值。

P1 适配器能做到：把同一套三态门禁扩展到 Windows 桌面窗口（UI Automation）与 Linux X11 桌面窗口（AT-SPI）的控件树、截图、进程/日志，以及 2D/3D 游戏页面（引擎探针断言、2D 网格游历）；桌面可断言控件存在/启用、窗口尺寸、进程存活与日志错误；3D 可断言相机、骨骼、材质与角色可见性，失败与确定性检查一样阻断；不支持的动作与检查在配置加载阶段明确拒绝，不会静默通过。

P2-H 能做到：把 AI 自主探索从 Web 页面扩展到 Windows 桌面应用（Linux AT-SPI 的探索通道尚未单独验收）——用 UI Automation 控件树作为决策输入，按控件名执行点击、填写与按键，逐步记录窗口标题、控件树指纹与前后截图；点击后标题与控件树都不变时登记死控件，日志错误、应用崩溃、无响应与窗口丢失可形成确定性发现，并产出带 `adapter: desktop` 的状态图与动作轨迹。桌面探索不生成自动复现 Bug 单，混沌、组合动作与不变式在配置加载阶段明确拒绝。

P2-I 能做到：把录屏从 Web 页面扩展到 Windows 桌面——桌面场景与桌面探索都会在后台按约 4 fps 抓取窗口可见区域，结束后合成可解码的 VP9 WebM、复制 3 张关键帧并记录帧数/尺寸元数据；原始帧与信号文件自动清理，报告、结果摘要与 MCP 都能看到录屏路径。找不到 ffmpeg、录屏启动失败或没有产生画面时只降级为需复核，预设场景的确定性检查照常执行。

P2-G 能做到：把 3D 游历从“只能看截图”推进到“沿导航节点图真的走”——按探针暴露的 `navmesh.nodes/edges` 用 Dijkstra 规划并按 WASD 逐节点行走，随机与脚本路径两种模式都能发现卡住、偏离导航网格、坠出地面、出界与路径节点不可达；发现与确定性检查一样阻断，证据截图、节点覆盖率与导航网格参数随 `traverse-N.json` 落盘，报告显式标注「3D 游历」。

P3-I 能做到：让模型结合当前画面与导航状态选择“下一个目标节点或结束”，目标必须存在于探针声明的导航网格并与之连通，路线与按键仍由引擎规划执行；每次决策保存截图、思考、目标、路线、hop 数、尝试次数、token 与成本，结束原因明确区分 `done` / `max_goals` / `step_limit` / `error`；无效节点、JSON 解析失败、模型 HTTP 错误与不连通目标只把结论压到需复核且不移动角色，真正的卡住、偏离、坠落与出界仍按确定性发现阻断；结果、Markdown/HTML、控制台与 MCP 都能看到同一份决策与成本，产物仍兼容 `eyeguard.traverse/2`。

P3-K 能做到：为 Unity / Unreal / Godot / Cocos / Three.js / Phaser / PixiJS 提供统一的桥契约与接入包，规范 `unity3d` / `ue5` / `godot4` / `cocos-creator` / `three.js` / `phaser3` / `pixi.js` 等别名并校验契约版本与引擎标记；Three.js、Phaser、PixiJS 与 Cocos 的浏览器桥可直接采集场景图、网格/瓦片、玩家、相机、材质、骨骼与基础渲染信息，Unity / Godot 支持页面或 HTTP 端点，Unreal 仅支持 HTTP 端点；当标记缺失时保留原结论并提示，当契约版本或引擎类型不匹配时阻断并在产物与报告中写明归属冲突；CLI `engines`、结果、Markdown/HTML 控制台摘要与 MCP 都暴露同一套桥状态。

P3-L 能做到：把 API 响应、CLI 执行与 TCP 协议帧放进同一种跨运行差异视图，按项目、类型与动作出现序号自动选择上一次有效运行，区分相同、变化、新增、移除、无参考与证据错误；JSON 路径差异、文本行差异、文件集合、状态/期望/错误变化、稳定哈希、展示截断和敏感值脱敏都可验收，结果、Markdown/HTML、控制台、CLI `diff` 与 MCP `get_report` 使用同一份 `adapter-diffs.json`。它只提供复核信息，不把上一次运行当批准基线，也绝不改变三态结论。

P3-M 能做到：按轮数或时长重复现有验收链路，区分配置了启动命令的逐轮冷启动与外部常驻服务两种生命周期；逐轮留下独立 `run_id`、三态、耗时、问题、成本、性能 p95、编排进程 RSS 和证据路径，汇总结论切换、恢复与最长连续非通过轮数。浸泡支持上限、轮间间隔、按结论提前停止与优雅中断，逐轮及最终 JSON/Markdown/HTML 报告使用原子检查点；CLI `soak` 执行、`soak-report` 回读，且不回写单次结论或批准基线。

OPT-G2 能做到：把同一套发布前门禁接到一条运行时合成监控链路——`monitor` 可覆盖已部署 `base_url`、重复运行、按三态或性能 p95 SLO 触发告警、向 Webhook 发送结构化告警，并把非通过场景写成项目级回归种子（`--no-regression` 只关闭回灌，不隐藏本次报告中的非通过场景）；监控退出码始终按真实结论返回，`--alert-on none` 只关闭通知。它不包含 RASP/WAF、不自动回滚、不自动关闭缺陷，也不把“运行中未再出现”当作已修复。

OPT-G3 能做到：为 L5 五个不可消除项提供机器可读台账与人工签署记录——`governance-sign` 用 HMAC-SHA256 绑定签署人、角色、到期时间与台账条目哈希，`governance-status` 区分未签署、有效、到期、台账变更与签名无效；签署记录追加保存且可审计，台账内容变化会使旧签署失效。它只记录「谁接受到何时」，不证明风险已消除，也不代表缺陷已修复；仓库自带台账尚未包含真实责任人签署，完成前状态保持退出 1。

OPT-L2-3 能做到：用 TLA+/TLC 对三态聚合与 `state_machine` 契约做有限模型穷举——内置模型证明「存在 `blocked` 时不可能聚合为 `pass`」，状态机模型检查非终态死锁、可达性、非确定性与活锁；工具链缺失、超时、解析错误或反例一律不视为通过。它只证明声明的有限模型，不证明 TypeScript 实现与模型逐行一致，也不做源码级符号执行。

当前不能做到：替代人工审美终审；在规格写错时给出正确结论；保证截图在任意动态页面上零误报；保证 API 断言覆盖业务语义；保证 CLI/库测试不受本地化、环境污染或测试本身质量影响；保证自主探索或混沌策略覆盖所有分支；保证所有 Bug 都能在动态环境中重放；保证 LLM 假设一定命中真实缺陷；保证 Critic 的规则层覆盖 Canvas、背景图或 iframe 内容；保证帧间检测捕获极短（小于采样间隔）的闪烁或局部小面积动画；保证桌面录屏覆盖被遮挡、最小化或移出屏幕的窗口；保证探针契约与真实游戏状态完全一致；保证原生引擎桥在真实工程中开箱即用或已被对应引擎编译；保证带标记的快照不可伪造；保证浏览器桥在严格 CSP、iframe、跨域或混淆对象下仍能采集；保证桥能捕获所有帧间瞬时状态；保证随机或脚本游历穷尽所有地图分支；保证 3D 导航节点图与真实碰撞体完全一致；保证 VLM 对目标节点的语义判断总是正确、保证单帧截图能代表完整场景状态；保证桌面控件在任意无障碍实现下都可发现、可操作；保证桌面探索覆盖所有窗口与对话框、保证纯视觉问题可自动判定；保证 3D 探针字段与引擎内部真实状态完全一致；保证压测结果代表生产容量；保证仿真设备与真实硬件时序一致；保证 Bug 指纹在描述文案变化后仍命中同一问题；保证「未再出现」等于已修复；保证跨机器或并发运行的 Bug 索引一致；保证因果假设正确或完整、保证接缝覆盖等于因果关系成立、保证模型能发现所有跨系统缺陷；保证趋势阈值（连续阻断、问题增加、性能回退 20%、成本上涨 50%）适配所有项目；保证趋势推断能区分代码回退与环境波动；保证模型对“美观”的判断与你的品牌标准一致；保证编排进程 RSS 等于整套被测系统总内存；保证短时浸泡证明长期稳定性。

P2-E 能做到：确定性回归高置信、控制台/网络/资源错误可阻断、基线差异可追踪、视觉缺陷可交叉验证、模型冲突不冒充通过、覆盖率与风险预算可硬约束、MCP 可被 Agent 直接调用、AI 可自主走通未知路径并给出状态图与可复现 Bug 单、组合动作与混沌策略能在预算内暴露重复提交/状态竞争、Critic 能用规则层抓可量化的布局问题并用多模型评分暴露低分与分歧、录屏与连续采帧能抓住稳定截图看不到的瞬时闪白/突变、引擎探针能对游戏内部状态做确定性断言、2D 网格游历能发现卡死/穿墙/出界并给出证据与覆盖率，且这些主观信号永远不会单独阻断发布。

P2-F 能做到：把同一套三态门禁扩展到代码库测试、HTTP/WebSocket/MQTT/gRPC 性能与嵌入式协议——库适配器执行测试命令并读取 JSON 报告，退出码非 0、报告缺失/非法或陈旧自动判失败；性能适配器给出 p50/p95/p99、吞吐、错误率、逐秒窗口与可选指标端点，WebSocket 传输按独立握手（可带一条消息往返）采样，MQTT 每条采样独立连接并按 QoS 0/1 发布，gRPC 按本地 `.proto` 编解码并校验 `grpc-status`，三种新传输都记录请求/响应字节，未隔离时强制最高只到需复核；嵌入式适配器逐帧校验 JSON/文本/RTT 时限并自动落盘请求响应证据，TCP 直连之外还可通过外部桥接进程接入串口/CAN（设备名与波特率经环境变量传入，桥接退出或无响应会阻断），纯日志模式只作证据。三种适配器的动作、自动检查、证据与报告章节均已打通，且不支持的能力在配置加载阶段明确拒绝。

P3-B 能做到：把自主探索发现的 Bug 用稳定指纹跨运行归类，区分首次出现与复发，累计出现次数与连续未出现次数，保留首见/最近运行和最多 5 条证据链；正常完成的探索若没有复现旧 Bug，会把条目标记为未再出现，但绝不自动声称已修复；结果、Markdown/HTML 报告、控制台、CLI `bugs` 与 MCP `list_bug_history` 都能看到同一份索引，损坏索引会先备份再重建且不阻断本次运行，索引写入失败则会阻断以免证据链静默丢失。

P3-C 能做到：把一次运行里分散在页面、网络、接口、断言、命令、文件、压测、设备、夹具、探针与桌面控件中的证据，整理成带稳定编号与产物路径的确定性证据包，按八类跨系统接缝让模型提出「A 系统导致 B 系统」的假设；编造证据、只覆盖单一系统、使用不可用接缝、缺少因果说明与重复的候选会被确定性规则拒绝并留痕，有据假设与生成异常只把「可发布」压到「需复核」、绝不直接阻断；结果、Markdown/HTML 报告、控制台、CLI `causal` 与 MCP `list_causal_hypotheses` 都能看到同一份证据、接缝、假设与拒绝清单，数据落在 `causal.json`（schema `eyeguard.causal/1`）。

P3-E 能做到：把同一项目最近的运行记录聚合成一份可读趋势——三态分布、连续阻断、问题总数、差异超阈值、性能 p95、新增 Bug、因果成本与场景热点，按最近两次运行给出升降方向，并提示连续阻断、重复阻断、问题/差异增加、性能回退、成本上涨、新 Bug 与基线漂移；CLI `trend` 落盘 JSON/Markdown（schema `eyeguard.trend/1`），MCP `get_trend` 只读返回同口径数据，明确不改变任何单次运行的三态结论。

使用原则：**「可发布」才允许自动放行；「需复核」必须人工看证据；「阻断」必须先修复。**

---

## 15. 开发

```
formal/
  VerdictAggregation.tla  内置三态聚合 TLA+ 有限模型
  VerdictAggregation.cfg  TLC 配置与不变量
src/
  cli/            命令入口（薄层）
  adapters/       适配器路由：Web / API / CLI / 桌面 / 2D / 3D 游戏 / 库 / 性能 / 嵌入式的能力声明、执行、UI Automation / AT-SPI 助手脚本与断言上下文
  config/         YAML 加载、校验、init 模板
  checks/         检查项编译器
  assertions/     确定性断言执行
  capture/        控制台、页面异常、网络采集
  runner/         场景动作、启动命令与回收
  security/       安全模型、门禁、沙箱授权、脱敏、静态/供应链/动态扫描、SARIF/SBOM
  diff/           pixelmatch、忽略区域与 P3-L API/CLI/协议帧跨运行差异
  baseline/       基线存储、批准、影响分析、完整性校验、漂移提示、项目审计、历史与审批日志
  trend/          跨运行趋势：窗口筛选、汇总编排、升降对比、场景热点、治理提示与报告
  soak/           长时浸泡：轮数/时长编排、生命周期、检查点、汇总指标与 JSON/Markdown/HTML 报告
  monitor/        运行时合成监控：目标覆盖、告警/Webhook、SLO、回归种子与监控报告
  governance/     不可消除项签署与治理复核：台账校验、HMAC 签署、证据链绑定、到期/变更失效、定期复核与可审计状态
  visibility/     零静默覆盖：从运行结果汇总降级/跳过/失败/部分丢弃/采样不足/未配置阈值/模型异常并按材料性升级
  formal/         TLA+/TLC 形式化检查：三态聚合模型、状态机模型生成、死锁/可达性/非确定性分析与报告
  vision/         Prompt、JSON 校验、provider、缓存、投票
  critic/         界面评审：设计规则、评分 prompt、JSON 校验、缓存、双模型合成
  record/         ffmpeg 探测、录屏保存、关键帧抽取
  temporal/       连续采帧与帧间异常检测（含 timeline/replay/scripted 共享的页内块采样器）
  probe/          引擎探针采集、快照断言与引擎桥注册表（7 引擎 + custom、别名与契约检查）
  game/           2D 网格 / 3D 导航网格游历：寻路、移动、发现与证据
  explore/        自主探索与混沌：Web / 桌面快照、状态化会话/多角色/流程/数据库、确定性爬取与模型引导、动作、状态图、覆盖与不可达原因、不变式、安全、重放与 Bug 单
  history/        跨运行 Bug 历史：稳定指纹、开放/未再出现、证据链与损坏重建
  causal/         跨系统因果假设：确定性证据包、接缝注册表、严格校验与模型调用
  coverage/       覆盖率门禁
  risk/           风险预算
  verdict/        三态结论引擎
  report/         Markdown / HTML / 控制台摘要
  report/partials 报告分片：html / markdown 各自的 common/scene/run/explore/document
  mcp/            MCP Server 与工具实现
  pipeline/       运行流水线：场景执行/收尾、桌面、汇总、产物清单与落盘
  deps/           依赖注入契约：真实 fs/clock/random/spawn/net 与内存假实现
  run.ts          编排与产物落盘
scripts/
  lib/            验收脚本共享基准：package-version.mjs（package.json 版本）、mcp-tools.mjs（MCP 工具清单）
  acceptance-adapters.mjs   API/CLI 适配器验收
  acceptance-desktop-game3d.mjs   桌面 / 3D / 2D 适配器验收
  acceptance-desktop-notepad.mjs  记事本 Windows UIA 最小链路验收（分片 2）
  acceptance-p0.mjs
  acceptance-p1.mjs
  acceptance-p2a.mjs
  acceptance-p2b.mjs
  acceptance-p2c.mjs
  acceptance-p2d.mjs
  acceptance-p2e.mjs
  acceptance-p2f.mjs   库 / 性能 / 嵌入式适配器验收
  acceptance-p2g.mjs   3D 导航网格游历验收
  acceptance-p2h.mjs   Windows 桌面自主探索验收
  acceptance-p2i.mjs   桌面场景与桌面探索录屏验收
  acceptance-p3a.mjs   嵌入式 HIL（掉电恢复、固件回滚、RTT 抖动）验收
  acceptance-p3b.mjs   跨运行 Bug 历史（指纹、复发、未再出现、损坏重建）验收
  acceptance-p3c.mjs   跨系统因果假设（证据、接缝、拒绝、降级）验收
  acceptance-p3d.mjs   基线影响分析、漂移提示、完整性、审计与 MCP 验收
  acceptance-p3e.mjs   跨运行趋势聚合、CLI/MCP 与产物验收
  acceptance-p3f.mjs   桌面窗口晚出现 / 控件晚加载重试与诊断验收
  acceptance-p3g.mjs   跨项目策略档案、迁移提示与导出/导入清洗验收
  acceptance-p3h.mjs   多适配器联合场景、模板变量、脱敏与跨层检查验收
  acceptance-p3i.mjs   3D VLM 目标选择、重试、阻断与成本验收
  acceptance-p3j.mjs   性能基线治理、成本预算熔断与视觉缓存上限验收
  acceptance-p3k.mjs   七引擎探针桥、配置校验、端点/页面通路与标记策略验收
  acceptance-p3l.mjs   API/CLI/协议帧跨运行差异、脱敏、截断、证据与门禁隔离验收
  acceptance-p3m.mjs   长时浸泡编排、生命周期、停止/中断、汇总、报告路径与进程回收验收
  soak-ci.mjs          CI 分段续跑入口：发现 paused/interrupted/running soak 自动 --resume 或新建
  acceptance-monitor.mjs  运行时合成监控：目标覆盖、Webhook、告警抑制、回归种子与退出码验收（含 --no-regression）
  acceptance-governance.mjs  不可消除项签署与治理复核：台账、HMAC、证据链绑定/篡改/缺失、角色拒绝、到期、定期复核、变更失效与审计记录验收
  acceptance-zero-silence.mjs  零静默覆盖：扫描器/提供方/模型异常、部分丢弃、采样不足、阈值/跳过场景、CLI 与真实运行落盘验收
  acceptance-stateful-explore.mjs  状态化自主探索：真实浏览器确定性爬取、Cookie/storageState/localStorage、SQLite、多角色、多步骤流程、状态转移覆盖/不可达原因、预算与无效模型目标验收
  acceptance-repro-evidence.mjs  自动复现与最小化：真实 Edge 多次重放、稳定/不稳定/未复现分类与降级需复核、最小复现步骤、trace/console/network/run.log/截图/录屏证据与报告验收
  acceptance-fix-verification.mjs  修复验证闭环：真实 Edge 修复前后运行对比、原复现步骤覆盖、新增回归与基线检查、证据不足不自动关闭与历史不变验收
  acceptance-root-cause.mjs  根因与归因：真实 Edge 证据 + 变更文件 token 关联候选/强度、无关联与无证据因果假设拒绝、基准根因准确率统计验收
  acceptance-auto-close.mjs  自动归并与受控自动关闭：真实 Edge 已知复发模式 + 修复验证自动关闭/证据链/复核到期/幂等、未覆盖步骤保持开放、未知新模式升级人工、历史不变验收
  acceptance-vision-routing.mjs  视觉模型路由与离线兜底：真实本地 HTTP 提供方健康检查/熔断/重试/版本锁定/缓存/fallback 与双路失败闭合、规格审批哈希验收
  acceptance-perf-capacity.mjs  性能与容量基线：真实资源采样曲线/SLO/环境指纹跳过、未采集边界、perf-gate 自检与主机噪声/真实回归区分验收
  acceptance-formal.mjs  TLA+/TLC：内置聚合模型、状态机死锁/活锁/不可达/非确定性、外部模型与工具链缺失验收
  setup-tla.mjs     下载 Java 17 JRE 与 tla2tools.jar 到 .tools/（不提交二进制）
  acceptance-security.mjs  安全配置、模型、沙箱、静态/供应链/动态、OSV 实时源、CLI/MCP 与报告专项验收
  acceptance-video-evidence.mjs  时序异常片段、多帧拼图与视觉证据映射验收
  acceptance-replay-evidence.mjs  多次重放每轮视频片段、拼图与报告映射验收
  acceptance-security-containers.mjs  Docker/Podman 真实容器内 OSV/Trivy/Semgrep/Gitleaks smoke
  acceptance-free-vision-real.mjs  免费视觉模型实时清单、429 复测与双 provider 门禁
  acceptance-godot-real.mjs       官方 Godot 真实工程导出与探针联调
  acceptance-cocos-real.mjs       官方 Cocos Creator 真实 Release 编译与浏览器门禁
  acceptance-unity-real.mjs       官方 Unity C# 条件编译、玩家构建尝试与许可证边界
  acceptance-unreal-real.mjs      官方 UE 5.6 工程、BuildCookRun 与引擎缺失边界
  acceptance-hardware-real.mjs    真实串口 / CAN / 调试探针 / HIL 设备盘点
  acceptance-isolated-wsl.mjs     一次性 WSL2 隔离环境真实 soak
  acceptance-desktop-linux.mjs    Linux X11/AT-SPI：控件树、EditableText 填写、点击、截图验收（在 Linux 运行）
  acceptance-desktop-linux-wsl.mjs 在 WSL2 中执行 Linux 桌面验收（Windows 包装器）
  setup-desktop-linux-wsl.sh      WSL2 Alpine 安装 AT-SPI/Xvfb/GTK/xdotool/scrot 依赖
  setup-desktop-linux-wsl.mjs     setup-desktop-linux-wsl.sh 的 Windows/WSL 包装器
  linux-desktop-demo.py           GTK3 演示窗口（note-entry / submit-button / result-label）
  mock-baseline-site.mjs     基线治理演示站点（三种页面状态与固定尺寸色块）
  mock-vision-server.mjs     视觉检查与 Critic 评分 mock
  mock-explorer-server.mjs   探索决策（Web / 桌面）与混沌假设 mock
  mock-probe-server.mjs      引擎 HTTP 探针 mock
  mock-causal-server.mjs     跨系统因果假设 mock（cli / api / perf / invalid / error 等模式）
  mock-vlm-server.mjs        3D VLM 目标选择 mock（success / invalid / unreachable / wall / done / malformed / retry-pass / error 等模式）
  mock-engine-server.mjs     引擎桥演示服务：7 引擎 fixture、缺失/不匹配/坏契约变体与 Three 页面
bridges/
  contract/                  桥契约 eyeguard.probe-contract/1、标记定义与 7 份引擎 fixture
  three/ phaser/ pixi/       浏览器侧 ESM 探针桥（可直接注入页面）
  unity/ unreal/ godot/      原生接入包模板（需复制到对应引擎工程编译）
  cocos/                     Cocos Creator 页面脚本接入包（加入工程后调用 install）
examples/api-demo/
  server.mjs      API 演示服务（商品、下单、删除、校验与 bug 注入）
  eyeguard.yaml   API 正常演示配置
  eyeguard.bug.yaml      接口故障演示配置
  eyeguard.review.yaml   人工主观项演示配置
  eyeguard.proto.yaml    proto3 契约导入演示配置（gRPC-gateway 风格 JSON）
  eyeguard.proto.bug.yaml  proto3 契约字段类型错误演示配置
examples/cli-demo/
  tools/task-cli.mjs     任务 CLI（reset/add/list/done）
  eyeguard.yaml          CLI 正常演示配置
  eyeguard.bug.yaml      假成功（打印成功但不落盘）演示配置
  eyeguard.review.yaml   人工主观项演示配置
examples/security-demo/
  clean/                 安全静态审查通过夹具
  vulnerable/            故意含假秘密、SAST、依赖、许可证、容器与 IaC 问题的阻断夹具
examples/demo-site/
  server.mjs      静态服务
  critic.html     Critic 规则问题演示页
  temporal.html   瞬时闪白演示页
  eyeguard.yaml   正常演示配置
  eyeguard.critic.yaml    Critic 演示配置（使用本地 mock 视觉服务）
  eyeguard.temporal.yaml  录屏与帧间检查演示配置
  eyeguard.selftest.yaml  阻断路径演示
examples/explorer-site/
  server.mjs      轻舟小店演示站点
  eyeguard.yaml   自主探索演示配置（混沌默认关闭）
  eyeguard.chaos.yaml  混沌探索演示配置（含优惠券接缝 bug）
examples/desktop-demo/
  app.ps1         WinForms 桌面演示程序（输入、保存、错误按钮）
  eyeguard.yaml   桌面窗口、控件树与截图基线的演示配置
  explore-app.ps1   桌面自主探索演示程序（死控件、日志错误、状态标签）
  eyeguard.explore.yaml      桌面自主探索演示配置（mock 端口 5208）
  eyeguard.explore-bad.yaml  找不到窗口的失败演示配置
  eyeguard.record.yaml       桌面场景录屏演示配置
  late-app.ps1   晚启动窗口 / 晚加载控件的稳定性演示程序
  eyeguard.late.yaml         窗口晚出现 4 秒、靠重试恢复的演示配置
  eyeguard.late-control.yaml 按钮晚 1.6 秒进入控件树、靠轮询等待的演示配置
examples/game2d-site/
  server.mjs      2D 网格游戏静态服务
  index.html      游戏页面
  game.js         网格移动、bug 注入与 window.__EYEGUARD_PROBE__
  styles.css      游戏样式
  eyeguard.yaml   探针与游历演示配置
  eyeguard.game2d.yaml   type: game2d 的探针与脚本路径演示配置
  eyeguard.endpoint.yaml  HTTP 端点探针演示配置（配 scripts/mock-probe-server.mjs）
examples/game3d-site/
  server.mjs      3D 演示静态服务
  index.html      3D 场景页面
  scene.js        相机/骨骼/材质/导航网格探针与 bug 注入
  styles.css      场景样式
  eyeguard.yaml   3D 探针正常演示配置
  eyeguard.bug.yaml      骨骼、材质、相机故障演示配置
  eyeguard.navmesh.yaml  3D 导航网格随机与脚本路径游历演示配置
  eyeguard.navmesh-bug.yaml  撞墙、坠落、起始偏离故障演示配置
  eyeguard.vlm.yaml      P3-I 3D VLM 目标驱动游历演示配置（配 scripts/mock-vlm-server.mjs）
examples/library-demo/
  lib.mjs         被测纯函数
  test-runner.mjs 极简测试运行器与 JSON 报告
  eyeguard.yaml   库测试通过演示配置
  eyeguard.bug.yaml      库测试失败演示配置
  eyeguard.noreport.yaml 不产出报告的演示配置
examples/perf-demo/
  server.mjs      性能演示服务（HTTP + /ws WebSocket 回显）
  mqtt-server.mjs 性能演示 MQTT broker + HTTP 指标端点
  grpc-server.mjs 性能演示 gRPC 服务（h2c）+ HTTP 指标端点
  hello.proto     gRPC 演示 proto（demo.Greeter）
  eyeguard.yaml   两轮压测演示配置
  eyeguard.ws.yaml       WebSocket 消息往返演示配置
  eyeguard.mqtt.yaml     MQTT QoS 1 发布演示配置
  eyeguard.grpc.yaml     gRPC 一元调用演示配置
  eyeguard.grpc-contract.yaml 二进制 gRPC 契约演示配置（一元 + 服务端流式）
  eyeguard.bug.yaml      不可能阈值演示配置
  eyeguard.notisolated.yaml 未隔离压测演示配置
  eyeguard.prod.yaml     生产地址拒绝演示配置
  eyeguard.baseline.yaml 性能基线治理演示配置（人工批准 + 容差比较）
examples/embedded-demo/
  device-sim.mjs  逐行协议设备模拟器（支持版本查询）
  serial-bridge.mjs 串口/CAN 外部桥接演示（stdin/stdout 文本行）
  serial-silent.mjs 永不回帧的桥接进程（超时阻断演示）
  hil-fixture.mjs HIL 控制夹具（掉电、固件烧录/回滚，托管设备进程）
  device.log      纯日志模式输入
  eyeguard.yaml   嵌入式帧通过演示配置
  eyeguard.bug.yaml      帧超时演示配置
  eyeguard.log.yaml      纯日志证据演示配置
  eyeguard.hil.yaml      HIL 掉电 / 回滚与 RTT 抖动演示配置
  eyeguard.serial.yaml   串口桥接通过演示配置
  eyeguard.serial.timeout.yaml 串口桥接无响应阻断演示配置
examples/godot-real/
  project.godot   官方 Godot 4.7.2 真实工程、Autoload 桥与 Windows/Web 导出预设
examples/cocos-real/
  project.json    官方 Cocos Creator 3.8.8 真实 3D 工程与 EyeGuard Web 插件
examples/unity-real/
  ProjectSettings/ProjectVersion.txt  官方 Unity 2022.3.62f3c1 工程
  Assets/                        原生 / WebGL 探针与编辑器构建脚本
examples/unreal-real/
  EyeGuardUnrealReal.uproject      UE 5.6 真实工程与 EyeGuardProbe 插件（需官方引擎编译）
examples/joint-demo/
  server.mjs      API 创建商品 + Web 商品详情页的本地联合演示服务（端口 5219）
  eyeguard.yaml   API→Web 与 API→CLI 两个联合场景的完整配置
```

构建：`.\build.cmd`（或把 `.tools/node` 加入 PATH 后 `npm run build`）。

P3-A ～ P3-M 已完成：统一门禁内核已能路由 Web / API / CLI / 桌面 / 2D 游戏 / 3D 游戏 / 库 / 性能 / 嵌入式九类适配器；嵌入式 HIL 可经外部夹具执行掉电恢复与固件回滚，用恢复后的验证帧、固件版本和 RTT 抖动证明结论；跨运行 Bug 历史会用稳定指纹区分首次出现与复发、累计出现/未出现次数并保留证据链，预算耗尽或探索失败不会把旧 Bug 误标为未再出现；跨系统因果假设会把多系统证据整理成确定性证据包，按八类接缝让模型提出假设，并用规则拒绝编造证据、单系统、不可用接缝、缺因果说明与重复候选，有据假设与生成异常只进需复核。基线治理现在覆盖批准前后全链路——批准前用 `approve --dry-run` 或 MCP `baseline_impact` 预览将替换的旧审批、旧图哈希、像素差异、历史版本、审批次数与漂移状态，正式批准把影响摘要与是否强制写进 `approvals.jsonl`，最新影响存为 `.eyeguard/baseline-impact/1` 产物；运行时按 `meta.json` 的 sha256 校验基线是否被外部篡改，最近连续接近阈值的差异会按 `baseline.drift_alert_runs` 提示 `watch` / `alert`，`alert` 会把场景升级为需复核；`eyeguard baseline [scene]` 与 MCP `list_baselines` 可审计全项目基线的批准状态、完整性、漂移与孤儿目录，损坏基线可在影响分析留痕后重新批准修复。桌面链路现在对窗口晚出现、控件晚加载、助手超时等不稳定因素有稳定错误码与逐次尝试诊断：只读动作可安全重试，点击/输入仅在窗口或控件未找到时重试，避免重复输入；控件枚举按 `control_timeout_ms` 轮询，失败会写明「已尝试 N 次」而不是一句超时。结果、报告、CLI（`bugs` / `causal` / `baseline` / `trend`）与 MCP（`list_bug_history` / `list_causal_hypotheses` / `baseline_impact` / `list_baselines` / `get_trend`）均可查询；趋势报告把最近运行的三态、问题、性能、Bug、成本与场景热点聚合成 JSON/Markdown，并给出较上次升降与治理提示，但只读聚合、不改变单次结论。多适配器联合场景把 API / CLI / 库 / 性能 / 嵌入式通道按顺序串起来，前序提取变量经模板传入后续 Web 场景，跨通道检查在同一上下文读取通道结论与提取值，联合检查计入覆盖率与风险预算，敏感提取在结果与报告中脱敏，API/CLI 结构化证据按通用规则清洗并保存变更指纹。3D VLM 目标驱动游历把“去哪”交给模型、把“怎么走”留给导航网格：模型只能从探针声明的节点中选择目标或结束，无效节点与不连通目标只进需复核、不移动角色，每次决策的截图、思考、路线、token 与成本都会进入结果与报告，底层仍兼容 `eyeguard.traverse/2`。性能基线治理把压测从“单次看阈值”推进到“与批准基线按容差比较”：`approve-perf` / MCP `approve_perf_baseline` 写入带来源运行、指标、隔离标记与容差的基线并归档旧版本，运行时分 p95/p99/错误率比较，缺基线、回退与环境不一致只降到需复核；`gate.risk_budget.max_cost_usd` 在成本可核对时超限阻断、配置上限但存在未计价调用时失败关闭，所有已计价来源进入同一份成本汇总，未配置单价不估算；`vision.cache.max_entries` 给缓存目录加上限。全程声明能力、可靠性、限制与人工介入点。P3-K 引擎探针桥把探针接入统一成一份可验证的契约：Three.js / Phaser / PixiJS / Cocos 提供浏览器桥，Unity / Godot 支持页面或 HTTP 端点，Unreal 仅支持端点；`engines` 命令与 MCP 能列出各引擎的传输方式、推荐字段与限制，运行时会校验标记、契约版本与引擎类型，缺失标记只提示而契约或引擎不匹配会阻断，桥状态同时进入产物、控制台与 Markdown/HTML 报告。P3-L 跨运行差异报告现把 API 响应、CLI 执行与协议帧按同项目、同类型的上一次有效运行进行比较，以相同、变化、新增、移除、无参考与证据错误呈现；它不把上次运行当作批准基线，也不改变三态结论。最终规划中的 P0～P3-M、P4-2～P4-8 视觉时序检测与项目安全审查阶段已交付；本机可完成的真实免费视觉、Godot、Cocos、Unity 与 WSL2 隔离压测已验证。剩余外部阻塞是 Unreal 官方引擎与授权缓存、真实串口/CAN/调试目标/HIL 台架及其安全长稳流程；真实 Docker 安全容器、四类外置扫描器与完整 Git 历史扫描已在本机完成验证。这些结果不能消除未知漏洞、扫描器漏报/误报、业务逻辑缺陷、运行时与内核可信度、密钥保管及凭据轮换等固有边界。
