# 优化待办（2026-12-06）

来源：2026-12-06 完成度审计的「建议优化」部分 + 同日「彻底消除」讨论。状态：**L1、L2-1、L2-2、L2-3、L2-4、L2-5、L3-1、L3-2、L3-3（规则规格 + 基线绑定）与 L3-4 已完成；OPT-P3-1 单测与覆盖率门槛、OPT-P3-2 CI 分片/夜间全量/抖动重试、OPT-P3-3 / OPT-L4-6 高频端到端锚点、OPT-L4-1 视觉采样到人眼极限、OPT-L4-5 模型与外部服务稳定性、OPT-G1 有界承诺、OPT-G2 运行时监控兜底、OPT-L4-4 运行时闭环（由 G2 承载）、OPT-L2-3 TLA+/TLC 有限模型检查已完成；OPT-G3 工程机制已完成但实际人工签署待责任人；OPT-L4-2 Linux AT-SPI 部分已完成，WGC/macOS 未完成；OPT-L2-6 proto3 JSON 契约导入与二进制 gRPC 一元/服务端流式校验已完成，反射/客户端流式未做；L4-3（WebSocket/gRPC/MQTT 与串口/CAN 桥接已完成，真实硬件未验证）、G4 未动工/暂缓**（2026-12-07：OPT-L2-3 三态聚合与状态机 TLA+ 模型检查、OPT-L2-4 多检测器共识、OPT-L2-5 Swagger 2.0 契约兼容、OPT-L3-3 验证规则一次性签名审批与截图/性能基线绑定、OPT-L3-4 签名例外与自动关闭、OPT-P3-1 纯逻辑单测与覆盖率门禁、OPT-P3-2 CI 工程治理、OPT-P3-3 高频端到端锚点、OPT-L4-1 ROI 全分辨率与视频多帧复核、OPT-L4-5 单 provider 故障 fail-closed、OPT-G1 检测器包络清单与机器校验、OPT-G2 运行时合成监控与告警回灌、OPT-G3 不可消除项签署台账与 HMAC 校验完成；2026-12-08：OPT-L4-3 性能适配器 gRPC/MQTT 传输、OPT-L2-6 proto3 JSON 契约导入完成）。执行顺序与按需触发项见「〇、执行顺序」。

总则：

- 不改变三态判定口径（pass / needs_review / blocked）与既有量化声明；任何门限类改动必须保证默认路径的校准数字逐项不变。
- **零静默**：所有降级、跳过、回退、抑制、未配置都必须在产物与报告中可见；材料性项自动升级为 needs_review。
- **有界承诺**：pass 只发给「已形式化验证」的属性；检测包络外必须 unknown/needs_review，不得写「未发现」。
- 每项完成后跑受影响套件，并在 [验收记录](acceptance-records.md) 追加记录；必要时同步 README 边界与量化声明。
- P1 为环境依赖项，代码侧已就绪；缺外部条件时保持明确的阻塞记录，不用 mock、仿真或夹具冒充真实通过。

编号说明：原 P2 六项属于 L1「零静默」的代码加固；原 P3-3 与 L4-6 合并执行；原 P1 环境项属于 L4 的平台/硬件验证。

## 〇、执行顺序（2026-12-06 决定）

按「先测量再优化」原则与投入产出比，后续按以下顺序推进（每项独立增量，完成一项交付一项）：

1. **OPT-L3-1 / OPT-L3-2（needs_review 归因统计 + 复核率指标）**——先测量人工复核都花在哪，再决定后续自动化优先级；为 L2-2/L2-4 的价值判断提供数据。（2026-12-06：OPT-L3-1 与 OPT-L3-2 均已完成——L3-2 实现 triage 处置录入与跨运行复核指标，指标可复算、可按项目/窗口趋势对比）
2. **OPT-L2-2（property-based / metamorphic 测试）**——顺序无关、往返一致、缩放不变等 ≥3 类关系落地；适合有状态后端与业务流程类项目。（2026-12-06：已完成——三类 metamorphic 关系（顺序无关 / 往返一致 / 缩放不变）作为 `kind: metamorphic` 模板进入验收，失败输出最小反例；property-based 纯函数单测依赖 OPT-P3-1 的单测基建，本项未覆盖）
3. **OPT-L2-4（多检测器共识与 fail-closed）**——视觉/安全/业务交叉投票。（2026-12-07：已完成——显式分组的检查项 / Critic / 安全发现全员通过才通过，冲突与缺证据一律不放行，不做多数表决；默认关闭，既有判定不变）
4. **OPT-L2-3（符号执行与形式化验证）**——2026-12-07 已完成 TLA+/TLC 有限模型检查：内置三态聚合模型 + 从 `state_machine` 契约生成模型；不做源码级符号执行（angr/KLEE 类），未形式化的实现一致性仍需单测与端到端验收。
5. **OPT-L2-5 / OPT-L2-6（Swagger 2.0 / Protobuf 契约）**——2026-12-07 已内置 Swagger 2.0 → OpenAPI 3.x 转换并纳入验收，L2-5 完成；2026-12-08 已支持 `spec: *.proto` 的 proto3 JSON 契约导入与 `kind: grpc_contract` 的二进制 gRPC 一元/服务端流式校验，L2-6 的反射/客户端流式部分仍按真实目标项目触发。
6. **P1 环境项**（Unreal 真编译、HIL 台架）等待外部条件；P2/P3 加固项穿插执行。

当前边界备忘：L2-1 模板只验证单场景内「已声明、可验证」的规则——顺序相关缺陷（换序后状态不同）要等 L2-2；跨场景/跨运行不变量（场景 A 建的数据在场景 B 的可见性、跨运行基线漂移）要等 L3-3 的规格审批机制。二者都不阻塞现在使用，未覆盖处输出 `unknown` 转人工。

## 一、工程待办（原建议优化）

### P1 真实边界（环境依赖，非代码缺陷）

#### OPT-P1-1 Unreal 真实编译验证

- 现状：`examples/unreal-real` 工程与官方 BuildCookRun 入口已备；本机无官方引擎、UnrealBuildTool 与授权缓存；`npm run acceptance:unreal-real` 会明确报「未找到真实 Unreal 引擎」，不模拟。
- 待办：在有官方引擎与授权的机器上执行 `npm run acceptance:unreal-real`，完成真实构建与探针联调。
- 完成标准：真实编译 + 原生端点/页面探针验证通过；记录不重复用例数、断言数与产物路径。未完成时维持阻塞状态。

#### OPT-P1-2 真实 HIL 硬件台架

- 现状：嵌入式适配器支持 TCP 文本行与串口/CAN 外部桥接进程（EyeGuard 只收发文本行，不直接打开设备）；本机只有逻辑 COM1，无串口/CAN/调试目标/HIL 台架，桥接实现与物理层时序未在真实台架验证；仿真结果不能替代 HIL。
- 待办：接入真实设备或网关后，用 `embedded.transport=serial` 的桥接命令接真实设备，并执行 `acceptance:p3a` 的真实 HIL 部分（掉电恢复、固件回滚、RTT 抖动）与 `acceptance:hardware-real`。
- 完成标准：真实时序证据落盘。桥接代码与仿真通过只证明帧协议、超时与错误上报链路，不计入真实硬件通过。

### P2 代码级加固

#### OPT-P2-1 fuzz 部分失败静默跳过

- 位置：`src/security/dynamic.ts:477-479`（`catch { continue }`）。
- 问题：单个 fuzz 请求异常被静默跳过；只有 `completed === 0` 才报错，39/40 超时仍可能 pass，失败数不进入 reason。
- 待办：统计失败请求数；按比例或绝对数阈值判 `error`/`needs_review`；reason 写明失败数。
- 验收：`acceptance-security` 增加全失败、部分失败、正常三组用例。
- 完成（2026-12-06）：`src/security/dynamic.ts` 新增 `failed` 计数；失败数达到 `max(3, ⌈limit×20%⌉)` 时返回 `error`（「有界模糊测试失败率过高……结果不完整」），全部失败时沿用抛错「未完成任何有效请求」；正常路径 reason 写明完成数，失败 >0 时追加「网络失败 N 个（未计为漏洞）」。
- 验收：`acceptance-security` 全失败失败闭合、部分网络失败（6 请求失败 2 → 完成 4 且 finding 保留并标注失败计数）、失败率达阈值（10 请求失败 3 → 结果不完整 + 3/10）、遵守剩余全局预算，共 4 组用例通过；安全套件 132/132（784 断言）。
- 边界：阈值为启发式——零散失败只标注不改判定；网络失败不计为漏洞发现。

#### OPT-P2-2 Critic 规则层异常伪装满分

- 位置：`src/critic/rules.ts:274-275`（异常返回 `{ issues: [], score: 5 }`）。
- 问题：规则层崩溃会表现为「零问题 + 5 分」，可能压掉本应进入需复核的低分/问题信号。
- 待办：异常时返回 error 状态并让场景进入 `needs_review`，不得静默给满分。
- 验收：注入规则异常，断言结论与报告标注规则层失败。
- 完成（2026-12-06）：`checkDesignRules` 异常改为返回 `{ issues: [], error }`（不再伪造 `score: 5`）；`judgeSceneCritic` 遇 `ruleError` 直接以 status `error` 失败闭合（reason「界面评审规则层异常：…」）；verdict 引擎将评审未完成映射为 `needs_review`（reason 含「界面评审未完成」）。
- 验收：`acceptance-p2c` 新增规则层崩溃场景 3 条断言——不再伪造评分（error 保留、score 为 undefined）、评审失败闭合（status=error、reason 含规则异常）、进入需复核（直接调用 verdict 引擎 → `needs_review`）；P2C 全套 112/112 通过。
- 边界：规则层异常时不再输出任何评分；该场景只能经人工复核通过，不提供自动降级评分。

#### OPT-P2-3 扫描器抛错丢弃已收集 findings

- 位置：`src/security/runner.ts:162-165`（catch 中 `outcome = { findings: [] }`）。
- 问题：扫描器先产出部分 findings 后抛错，已收集证据被丢弃；error 仍会记录（不会静默 pass），但报告不完整。
- 待办：保留已收集 findings 并附 `error`，或在报告中单列「部分结果已丢弃」。
- 验收：构造「部分发现 + 抛错」夹具，断言 findings 与 error 同时存在。
- 完成（2026-12-06）：`src/security/runner.ts` catch 改为从异常对象取回 `findings`（扫描器先产出后抛错时不再清空）；`src/security/external.ts` 输出解析中断时保留已完成条目，error 追加「已保留 N 项部分发现」（新增 `sarifPartialError` 辅助，6 处 SARIF 抛错点统一走它）。
- 验收：`acceptance-security` 新增「SARIF 解析中断时保留已完成的部分发现」（直接调用解析器，首条合法结果保留、ruleId `sarif.partial-first`）、「外部扫描器输出解析失败时保留部分发现并披露」（host 模式夹具：error 含「已保留 1 项部分发现」、findings 长度 1、artifact finding_count 1）通过。
- 边界：部分结果会同时带 `error`，扫描器状态按 error 处理（不会因保留证据而放宽门禁）；已丢弃条目数不可知，只能披露保留下来的数量。

#### OPT-P2-4 非必需 disabled 扫描器报告不可见

- 位置：`src/security/external.ts:657-658`（非必需且 disabled 时 `return null`）。
- 问题：该扫描器完全不出现在 `security.json` 与报告，读者可能误以为已扫描。
- 待办：在报告或扫描器清单中显式列出 `disabled` 状态，不改变判定。
- 验收：`acceptance-security` 增加 disabled 扫描器可见性断言。
- 完成（2026-12-06）：`src/security/external.ts` 对「非必需且 disabled」不再返回 null，而是返回带 `skipped` 说明的 outcome（「外部扫描器 X 已禁用（非必需），未执行扫描」）；`src/security/runner.ts` 将 `skipped` 透传到 scanning.json 的 scannerResult，状态判定顺序为 `error > skipped > findings > pass`，不改变门禁结论。
- 验收：`acceptance-security` disabled 扫描器用例扩展：清单中新增 `disabled-optional`，断言其 status 为 `skipped`、required=false、reason 含「已禁用」，且直接调用结果为 3 条 outcome（第 3 条带 `skipped`、无 error）通过。
- 边界：disabled 只影响可见性，不影响判定；必需扫描器 disabled 仍按既有错误路径失败闭合。

#### OPT-P2-5 自有 SARIF 缺 invocations

- 位置：`src/security/sarif.ts:60-75`。
- 问题：`security.sarif` 只有 `tool.driver` + `results`，缺少 `invocations`；按 `src/security/external.ts:264-275` 的自家外置报告校验规则不可被再次消费，互操作不一致。
- 待办：补充 `invocations[0].executionSuccessful` 与工具执行元数据，或明确声明自有 SARIF 不走外部报告校验。
- 验收：用自家外置报告校验器读取 `security.sarif`，断言结构完整。
- 完成（2026-12-06）：`src/security/sarif.ts` 在 `runs[0]` 增加 `invocations: [{ executionSuccessful: true, toolExecutionNotifications: [] }]`，与外部 SARIF 报告校验规则（`external.ts` 的 invocations 检查）互操作一致。
- 验收：`acceptance-security` 新增「自有 SARIF 带执行元数据并可被外置报告校验器重新消费」——用外置报告解析/校验路径读取自有 `security.sarif` 成功且 finding 数一致。
- 边界：自有 SARIF 无条件声明 `executionSuccessful: true`（扫描流程本身完成才落盘）；单扫描器失败体现在 results 与扫描器状态，而非 invocation 级失败。

#### OPT-P2-6 死代码与文档滞后

- `src/assertions/deterministic.ts:29-31`：仍保留「P0 未接入视觉引擎，P1 执行」的 unknown 分支；视觉检查在 `src/run.ts:788` 被明确跳过并单独判定，该分支为死代码。
- `src/config/load.ts:2986`：init 模板注释仍写「P0 未接入视觉引擎……P1 启用」，与现状不符。
- `P5-录屏与视觉时序提升计划.md:3`：顶部状态原为「待办（未动工）」，实际 P5-1~P5-8 已全部交付（2026-12-06 已按用户确认更新并纳入跟踪）。
- `项目规划-最终版.txt:949`：「本机 Docker/Podman 不可用、真实容器未联调」等未完成条目已被 2026-12-05 DAST 容器化补齐，文档未同步。
- 待办：清理死分支、修正模板注释；经确认后更新两份规划文档状态。
- 验收：`npm run build` + 受影响套件通过；grep 不再命中过时文案。
- 完成（2026-12-06，代码侧）：删除 `src/assertions/deterministic.ts` 的 `check.type === 'vision'` 死分支；`src/config/load.ts` init 模板注释改为「需配置 vision.enabled 与 vision.providers；无提供方时按未知项处理」；`grep -rn "P0 未接入视觉引擎|P1 执行|P1 启用" src/` 无命中，`tsc` 构建通过。
- 完成（2026-12-06，用户确认后）：`P5-录屏与视觉时序提升计划.md` 顶部状态改为「已完成（P5-1~P5-8 全部交付，2026-12-05 收口）」并附交付摘要；`项目规划-最终版.txt` 更新第 20 节安全验收数字与容器/OSV 状态、第 21/22 节过时结论，并新增第 23 节「真实引擎与外部验证状态」（含 Unreal 阻塞证据与解锁条件）。两份文档按用户指示随本轮一起提交推送。
- 边界：文档状态同步不影响代码行为；只改状态行与过时结论，不改规划内容。

### P3 工程效率

#### OPT-P3-1 单测与覆盖率门槛

- 现状：仓库无 `*.test.ts`、无 `npm test`、无覆盖率门禁与 lint；验证依赖 33 套 mjs 验收（约 36 分钟串行）。
- 完成（2026-12-07）：新增 `test/` 下 5 个 `node:test` 套件（52 个用例），覆盖 `src/temporal/`（FFT / 帧间检测 / 时序闪烁、漂移、色度、子块、噪声自适应、抑制）、`src/security/`（版本比较、CVSS、SARIF 输出、脱敏、指纹、例外、门禁汇总）、`src/verdict/`（三态矩阵与主要归因分支）。
- 完成（2026-12-07）：新增 `npm test`（`tsc -p tsconfig.test.json` + `node --test --experimental-test-coverage`），对 `fft/detector/flicker/common/model/redact/sarif/engine` 设 **行覆盖 ≥80%**，当前 **86.65%**（52/52 通过）；CI 新增 `unit` 快速 job（ubuntu-latest，15 分钟超时）。
- 完成（2026-12-08，增量）：新增 `test/property.test.ts`（proto 编解码往返 300 轮、p95 分位 200 轮、脱敏幂等 200 轮）与 `test/config-load.test.ts`（串口桥接、`grpc_contract`、非法配置拒绝）；覆盖率门槛从 8 个模块扩到 10 个（新增 `adapters/proto` 与 `adapters/grpc-client`），当前 **128 个用例、行覆盖 83.04%**，仍高于 80% 门槛。
- 待办（后续增量）：`src/config/load.ts` 整文件、`supply-chain` 的 OSV/SARIF 解析、`external` 的 CVSS 全分支体量较大，尚未纳入全局 80% 覆盖率门槛（已有针对性配置测试，但整文件覆盖需要更大的用例矩阵）；`property-based` 可继续补更多纯函数。
- 注意：单测不替代验收，检出能力仍以 calibration / game-visual / security 为准；`npm test` 只做快速逻辑回归，不改变三态判定口径与量化声明。

#### OPT-P3-2 CI 分片、夜间全量与抖动治理

- 现状：`security.yml` 原只有 2 个 job；acceptance 在 windows-latest 单机串行约 36 分钟；历史记录多次因桌面 UIA / 浏览器冷启动 / 资源压力重跑。
- 完成（2026-12-07）：新增 `scripts/acceptance-runner.mjs`，把 35 个 Windows 验收套件固定为 5 个分片（每片内部严格串行，`security` 由 `security-smoke` 执行）；`--check` 校验无遗漏/重复。
- 完成（2026-12-07）：`security.yml` 拆为 `unit`（ubuntu，快速单测）、`pr-acceptance`（PR/非 master 分支：核心冒烟 `p0/p1/adapters` + 按变更路径选择的受影响套件；依赖/类型/运行器等全局文件变化回退全量）、`acceptance-shard`（master push/手动/夜间：5 分片并行全量）、`security-smoke`（ubuntu：`acceptance:security` + 真实容器 + 真仓历史）。
- 完成（2026-12-07）：新增夜间定时（UTC 18:00 / 北京时间次日 02:00）全量回归；已知桌面/浏览器抖动套件失败后自动重试一次，`::warning::` 注解和 step summary 记录“首次失败 + 重试”，重试仍失败时退出码保持非 0。
- 验收（2026-12-07）：`node scripts/acceptance-runner.mjs --check` 通过（5 分片覆盖 35 个套件，security 单独）；受影响选择本地抽查：docs → 核心 3 套、temporal/游戏页 → +6 视觉套件、security → +security/p2c、spec → +spec/exceptions/p3d、report → +p3b/p3c/p3d/p3e/p3l/p3m、package.json → 全量 36 套；workflow YAML 解析通过。完整 CI 运行需在 GitHub Actions 验证，本地不冒充。
- 完成标准：PR 反馈时间显著下降；夜间全量保持 0 FAIL；重试不掩盖真实失败（重试后仍失败必须 FAIL）。分片/选择/重试逻辑已落地，CI 实跑结果待首次 Actions 验证。

#### OPT-P3-3 高频端到端锚点

- 现状：CI 端到端锚点因虚拟化 runner 低帧率妥协到 1.2~4Hz（screencast）；校准集在进程内覆盖高频，但 CI 没有高频 e2e 守护。
- 完成（2026-12-07）：可控游戏页新增 `?hz=` 频率参数（默认 8Hz，既有 raf/screencast 断言不变）；`acceptance-game-visual` 增加 `flicker-step-240-12hz`（`mode: step`、240fps 虚拟时间、2s、12Hz）与同通道 `normal-step-240` 正常页，两者与 screencast 低频锚点分开断言。
- 验收（2026-12-07）：`acceptance-game-visual` **201/201**（+10）：12Hz 命中 5 个块、频率 12Hz、区域在顶部、480 帧、`coverage.complete=true`；正常页 `pass`、零异常、采样完整。`acceptance-screencast` **58/58** 保持不变（4Hz 锚点、正常页与子块门槛未降低）。
- 完成标准：CI 上高频锚点稳定检出且零误报；screencast 套件不因新增锚点降低现有门槛。满足（step 虚拟时间不受 runner 帧率影响）。
- 与 OPT-L4-6 合并执行。

## 二、彻底消除路线（L1–L5）

### L1 零静默（最高优先级，可 100% 做到）

#### OPT-L1-1 采样充分性守卫（已完成，2026-12-06）

- 位置：`src/temporal/flicker.ts`（`evaluateTimelineSampling`、`detectTimelineDetailed` 早退路径与 `adaptive_threshold` 分支）；`src/run.ts`（分段聚合、`coverage`、`stateText`、三态判定）；`src/verdict/engine.ts`（`unknown` → `needs_review`）。
- 实现：每次 `timeline` 运行评估包络——帧数 ≥6、有效帧率 ≥2.5×`flicker_min_hz`、时长覆盖至少 `flicker_min_cycles` 个最低频周期；静态页（screencast ≤1 帧）、时长非正、帧率不足或 `adaptive_threshold` 把幅度门限抬到校准可靠线 6~8 以上时 `sampling.sufficient=false`，`visualTimeline.status: unknown`、场景升 `needs_review`，reason 写明具体缺口。采到但未覆盖完整声明频带时 `sampling.complete=false`，判定不变，仅在摘要追加 `coverage.note`（覆盖上限、声明上限、完整覆盖所需帧率），并落盘 `timeline.json` 的 `coverage` 与 `runs[].sampling`。
- 验收：`acceptance-calibration` 新增 5 条守卫用例（3 帧、静态 1 帧 screencast、14.5fps + 12Hz 覆盖注记、默认 60fps/50Hz 覆盖注记、σ6 + `adaptive_threshold` 噪声底抬高）并更新端到端锚点（静态 screencast 正常页改为「零误报但采样不足需复核」）；`acceptance-screencast`（静态 normal 与亚块 normal 改判 `needs_review`/`unknown`，产物 `coverage.insufficientRuns=1`）、`acceptance-game-visual`（normal 覆盖注记可见）同步断言。默认路径校准数字 84/84、63/63、14/21、0/11、3/3 逐项不变。
- 边界：screencast 静态页、≤5 帧页面不再得到「可发布」；正常 60fps 页的 3~24Hz 以外频带不承诺检出，只显式标注。
- 遗留：`unknown` 目前统一走 `needs_review`，尚未区分「重采一次」（如自动重试/换通道）策略，归入 OPT-L1-2 之后评估。

#### OPT-L1-2 抑制升级与双跑对比（已完成，2026-12-06）

- 位置：`src/temporal/flicker.ts`（逐候选抑制明细与同因中位升级判据）；`src/types.ts`（`TimelineSuppressedCandidate` / `TimelineSuppressionSummary`）；`src/run.ts`（抑制聚合、摘要分原因计数、`suppression` 落盘、双跑审计）；`src/verdict/engine.ts`（升级 → `needs_review`）。
- 实现：每个被抑制候选记录 `kind`、块坐标、帧区间、幅度、原因（`global_shift` / `motion_propagation` / `global_drift` / `periodic_dedup`）与中文说明，写入 `timeline.json` 的 `suppression.candidates`，摘要按原因拆分。升级判据：同一原因至少 4 项、候选幅度 ≥ 同因候选中位 1.5× 且严格高于中位，并越过绝对下限（漂移 `max(2×drift_min_delta, 20)`，抖动/闪烁 `4×flicker_min_amplitude`），命中标 `escalate` 并在 detail 追加中位与倍数；`periodic_dedup` 不参与升级。确有抑制且 `motion_filter` 开启时自动以 `motionFilter:false` 复跑一次，记录关闭过滤后的 flicker/colorFlicker/jitter/drift 计数与额外候选数（`extraCandidates = max(0, 关-开)`），只展示、不改变判定。判定侧任一 `escalate` 即把场景升为 `needs_review`，reason 含坐标与倍数样本。
- 验收：`acceptance-calibration` 42→49 项：mover 种子 11/12/13 明细 10/10 且全为 `motion_propagation`、升级 0；全局漂移 12/20/40 每秒 × σ0/2 明细 60~120 项（`global_drift`，40/秒含 `global_shift`）、升级 0；构造种子 21 运动旁单帧脉冲——+80 在 (4,2) 升级 1 项（峰值 77.5 为中位 42.7 的 1.8 倍，detail 含倍数），+40 不升级；直接调用 verdict 引擎断言升级输入 → `needs_review`、无升级输入 → `pass`。`acceptance-game-visual` 180→191 项：mf-drift 抑制 120（全局慢变 60/全局位移 60）、升级 0、双跑审计关过滤额外 6 项；mf-mover 抑制 20（运动传播 20）、升级 0、额外 5 项；sb-mover 抑制 20、升级 0、额外 5 项；场景 JSON 与 `timeline.json` 的 `suppression` 计数、明细、审计一致。`acceptance-screencast` 58/58、`acceptance-video-evidence` 55/55、`acceptance-replay-evidence` 16/16 数字不变（正常路径无抑制时行为不变）。
- 边界：升级是启发式——弱于同因典型（如 +40 脉冲）仍按抑制处理，只能靠 `suppression` 逐条证据与双跑审计人工兜底，不承诺识别全部被误抑制缺陷；同因候选不足 4 项时不升级；`periodic_dedup` 永不升级。
- 遗留：双跑审计目前只计数，不逐条给出关闭过滤后的候选坐标；如需“一眼对照”可在后续套件中扩展为候选级 diff。

#### OPT-L1-3 未启用/未配置/回退路径可见（已完成，2026-12-06）

- 覆盖范围（与 P2 联动）：
  - 非必需 disabled 扫描器（OPT-P2-4）；
  - OSV 全版本不可查询时回退内置基线（`src/security/supply-chain.ts:1536-1541`）；
  - 覆盖率 `required_*` 三列表为空（`src/config/load.ts:786-800`、`src/coverage/engine.ts:41`）；
  - 风险预算未配置（`src/risk/engine.ts:51-53`）；
  - fuzz 部分失败（OPT-P2-1）、Critic 异常（OPT-P2-2）、扫描器抛错丢发现（OPT-P2-3）。
- 待办：报告显式标注「未启用 / 未配置 / 已回退 / 部分失败」；材料性项升级 `needs_review`；不改变正常路径判定。
- 验收：`acceptance-security` 与报告套件增加可见性断言；构造「全部降级路径」清单，逐项至少一条断言。
- 实现（2026-12-06）：
  - OSV：依赖清单非空但版本全部不可查询时（原只给 reason），升级为 `error`——「均无法用于 OSV 实时查询……已退回内置漏洞基线；本次依赖未经过实时漏洞库覆盖」，reason 写明跳过数与回退；清单为空保持「未查询 OSV」说明、不报错。
  - 覆盖率未配置：`src/coverage/engine.ts` notes 追加「覆盖率门禁未配置 required_scenes / required_check_types / required_states，本次不检查覆盖门槛」；摘要/Markdown/HTML 统一显示「未配置（仅记录）」（HTML chip 用 note 样式）。
  - 风险预算未配置：摘要/Markdown/HTML 显示「未配置上限（仅统计）」。
  - disabled 扫描器、fuzz 部分失败、Critic 异常、扫描器抛错丢发现沿用 P2-1~P2-4 的可见性实现。
  - 额外发现并修复一处启动侧静默：`src/runner/start-command.ts` 非 HTTP（CLI）等待窗口原先不监听 `spawn` 异步失败（如内存压力下 `EAGAIN/ENOMEM` 时不会触发 exit 事件），会静默返回「可用」句柄；现在竞速到失败立即抛「启动命令无法执行」。
- 验收：安全套件 132/132（784 断言，含 OSV 全不可查询回退、disabled 可见、部分发现保留、自有 SARIF 再消费）；`acceptance-p1` 22/22（新增「覆盖率与风险预算未配置时显式标注」：coverage.notes 含未配置说明、report.md 含「覆盖率门禁：未配置（仅记录）」与「风险预算：未配置上限（仅统计）」）；`acceptance-p2c` 112/112（规则层异常 3 条）。
- 边界：可见性改动不改变通过/未通过判定；覆盖率与风险预算未配置仍不阻断（只记录），材料性失败（fuzz 阈值、OSV 实时覆盖缺失、扫描器 error）按既有门禁语义处理。

#### OPT-L1-4 零静默专项验收（已完成，2026-12-06）

- 待办：新增「零静默」专项验收（或扩展现有套件），逐一构造：扫描器 disabled、OSV 回退、fuzz 部分失败、critic 异常、findings 丢弃、覆盖率未配置、风险预算未配置、采样不足、抑制超阈值。
- 完成标准：每条路径都在产物/报告中可见；材料性项均进入 `needs_review`；无任何「静默 pass」。
- 实现选择：不新建 34th 套件，按归属扩展现有套件（时序类归 calibration/screencast/game-visual，安全类归 security，评审类归 p2c，报告可见性归 p1），避免重复运行成本。
- 路径 → 断言映射（均实跑通过）：
  - 采样不足（L1-1）：calibration 5 条守卫 + screencast 静态页 `unknown`/`needs_review`、`coverage.insufficientRuns=1`；game-visual normal 覆盖注记。
  - 抑制超阈值（L1-2）：calibration 种子 21 升级 1 项 + verdict `needs_review`；game-visual 抑制明细与双跑审计一致。
  - 扫描器 disabled：security disabled 用例（status `skipped`、required、reason）。
  - OSV 回退：security「依赖版本全部不可查询时明确回退而非静默」（error + 「未经过实时漏洞库覆盖」；空清单不报错）。
  - fuzz 部分失败：security 部分失败（完成 4/失败 2 且保留 finding）+ 失败率阈值（3/10 → 结果不完整）。
  - Critic 异常：p2c 规则层崩溃 3 条（不伪造评分、失败闭合、`needs_review`）。
  - findings 丢弃：security SARIF 解析中断保留 1 项 + 外置报告解析失败保留并披露。
  - 覆盖率未配置：p1（notes + report.md）。
  - 风险预算未配置：p1（report.md）。
  - 启动命令异步失败：security 启动服务用例（修复后通过）。
- 汇总：security 132/132（784 断言）、p1 22/22、p2c 112/112；时序侧数字见 L1-1/L1-2（calibration 49/49、game-visual 191/191、screencast 58/58、video-evidence 55/55、replay-evidence 16/16）。
- 边界：「零静默」只覆盖当前已枚举的降级路径；新增降级/回退分支时必须同步补一条可见性断言，否则视为未完成。

### L2 范围内零假通过（可做到，需形式化输入）

#### OPT-L2-1 契约 / 不变量 / 状态机模板（已完成，2026-12-06）

- 待办：提供 OpenAPI / Protobuf 契约导入、业务不变量模板（金额守恒、幂等、顺序无关）、状态机模型（合法/非法转移、恢复路径）；把常见 `needs_review` 业务判断转成确定性断言。
- 完成标准：模板接入 API/joint/CLI 适配器；示例项目把至少 3 类业务判断从人工复核转为自动判定。
- 实现（2026-12-06）：
  - 场景级 `templates[]` 判别联合（`src/types.ts`、`src/config/load.ts`）：`contract`（spec 路径）、`sum_conservation`（array_path/field_path/total_path|expected/tolerance）、`idempotent`（method/url/request 过滤）、`state_machine`（state_path/transitions/initial/source）。仅 api / cli 适配器可用：web 等类型声明模板直接配置错误；cli 仅允许 `state_machine` 且 `source` 只能是 stdout（api 反之只能 body）；联合场景通道复用同一校验与 `runAdapterScene` 执行路径。
  - 模板评估器 `src/templates/evaluate.ts`：contract 逐请求匹配 OpenAPI 3.x / Swagger 2.0（JSON/YAML，本地 `$ref` 指针解析、循环检测；Swagger 2.0 加载时结构转换为 OpenAPI 3.x）——未声明操作/无可判定 schema/未支持关键字（oneOf/anyOf/allOf/not/additionalProperties 等 18 项）→ `unknown`；未声明状态码/schema 不符 → `fail`；`format` 只标注不强制并在 detail 披露。sum_conservation 逐响应校验明细之和与总额（相对容差）。idempotent 按「方法 + 完整 URL」分组，重复组内比较状态码与响应体（要求至少 2 次，否则 unknown）。state_machine 按动作顺序观测状态，起始状态不符或出现非法转移 → fail；非字符串/未声明状态/无法解析 → unknown。
  - 零静默接线（`src/adapters/run.ts`）：场景执行失败时模板输出 `not_run` 可见检查；正常路径评估异常兜底为 `unknown`（id `tpl-error`）；模板检查带 `source: 'template'` 进入三态引擎、覆盖率与报告（Markdown 检查表 source 列为 `template`），协议型模板失败走既有 `blocked` 路径。
  - 共享 schema 校验扩展（`src/adapters/evaluate.ts`）：`schemaError` 导出并支持 `nullable`、`pattern`（非法正则报错）、`minItems`/`maxItems`/`uniqueItems`，表达式 `matchesSchema` 与契约模板同口径。
  - 示例与夹具：`examples/api-demo/server.mjs` 新增购物车汇总（`?bug=sum`）、订单状态流转（`?bug=transition` 放行非法转移）、备注 PUT（`?bug=note` 重复提交漂移）；新增 `openapi.yaml`、`openapi.unsupported.yaml` 与三份配置（通过 / 注入 bug / 契约范围外）；CLI `task-cli.mjs` 新增 `--json` 模式（reset/add/done 输出 `{"state": ...}`，`BUG=state-lie` 让 add 谎报 complete），新增两份 CLI 状态机配置；joint-demo 增 `openapi.yaml` 并给联合 API 通道场景挂 contract 模板。
- 验收：`acceptance-adapters` **180/180**（新增 5 个模板场景与 5 条配置拒绝用例：API 四类模板全过、四类注入 bug 全阻断、未声明接口与 oneOf 关键字 → `unknown` + `gate.allow_unknown=false` 阻断；CLI 状态机通过/谎报阻断；web 声明模板、cli 声明 contract、未知 kind、sum 双源冲突、api state_machine source=stdout 均配置错误）。`acceptance-p3h` **48/48**（联合 API 通道 `tpl-1-create` contract 通过，联合场景/通道/提取计数不变）。`acceptance-p0` 17/17、`acceptance-p1` 22/22、`tsc` 构建通过。
- 边界：contract 支持 OpenAPI 3.x 与 Swagger 2.0（L2-5 已内置结构转换）；未支持 schema 关键字一律 `unknown` 并给出坐标，不猜测语义；仅声明非 JSON 媒体同样 `unknown`；请求操作未声明同样 `unknown`；`sum_conservation` 只验结构守恒、`idempotent` 只验一致性，不推断业务正确性；顺序无关 / 往返一致等变形关系留给 OPT-L2-2；模板只消费场景内证据，跨场景/跨运行不变量需要 L3 规格审批配合（见 OPT-L3-3「承接」）。

#### OPT-L2-2 property-based 与 metamorphic 测试（已完成，2026-12-06）

- 待办：对纯函数、序列化、API 增加 property-based 测试；对没有 oracle 的业务使用 metamorphic relations（顺序无关、幂等、往返一致、缩放不变）。
- 起步建议：从 L2-1 的 idempotent / state_machine 夹具扩展——同一组请求按多种顺序重跑比对最终状态（顺序无关）、导出再导入还原（往返一致）、数据量放大后结论不变（缩放不变）。
- 完成标准：至少 3 类 metamorphic 关系落地并进入验收；失败时输出最小反例。
- 实现（2026-12-06）：
  - 新模板 `kind: metamorphic`（仅 api 适配器，`src/types.ts`、`src/config/load.ts`）：`relations` 支持三类关系——`order_independence`（reset 后按正向与反向两种顺序各执行一遍请求集合，终态读取必须一致）、`round_trip`（produce → consume（载荷固定取自 produce 响应，consume 必须显式声明写法且不能自带 body/json）→ 二次 produce，状态码与响应一致）、`scale_invariance`（同一请求计划重复两个不同规模（各 1~1000 次）后终态一致）。参数校验：relations 1~10、顺序无关请求 2~20、缩放规模恰好两个不同正整数；cli 适配器的既有「仅 state_machine」规则自动拒绝。
  - 执行器 `src/adapters/metamorphic.ts`：场景动作完成后主动重放关系请求（每个分支先 reset 再执行计划、最后读取终态），证据按场景请求编号继续落盘 `scenes/<scene>/requests/NN-<name>.json` 并写入动作留痕（`变形 tpl-N：…`）；请求失败、重置/终态/载荷读取非 2xx 或不可解析一律产出 `unknown`（写明哪一步失败），不猜测通过。
  - 评估器 `src/templates/evaluate.ts`：三类关系各自成为确定性检查（`source: template`、`kind: metamorphic`、id `tpl-N-metamorphic-M-<type>`），进入三态引擎、覆盖率与报告；失败输出最小反例——两个分支/往返前后的终态预览 + 首个差异路径（`$.total`、`$.theme`、`$.tags[1]`，缺失值显示「(缺失)」）与双方取值，附「最小反例」标记；某分支缺失时给 `unknown`（结果不完整）。
  - 示例与夹具：`examples/api-demo/server.mjs` 新增 `/api/reset` 与 `/api/metamorphic/{cart/items,cart,settings,tags}` 端点，以及 `?bug=order`（首件打折：总额依赖顺序）、`?bug=rt`（导入篡改主题：往返不一致）、`?bug=scale`（打标不去重并追加序号：终态随次数变化）三种注入；新增三份配置——`eyeguard.metamorphic.yaml`（三类关系全过）、`eyeguard.metamorphic.bug.yaml`（三条全失败）、`eyeguard.metamorphic.unknown.yaml`（终态端点 404）。
- 验收：`acceptance-adapters` **224/224**（新增 metamorphic 场景 19 项断言：3 条关系全过且 id/kind/detail 正确、23 条重放证据与动作留痕落盘、摘要计数与 apiRequests=23；注入缺陷 3 条全阻断且 detail 分别包含 `顺序 A/B`+`首个差异 $.total`、`往返前/后`+`$.theme`、`规模 1/3`+`$.tags[1]` 与「最小反例」；unknown 场景 `终态读取返回 404` 可见并在 `allow_unknown=false` 下阻断；8 条配置拒绝：web/cli 声明 metamorphic、relations 空、未知 type、顺序无关仅 1 个请求、缩放规模相同、round_trip.consume 自带 json；3 份演示配置可加载）。回归：`acceptance-p0` 17/17、`acceptance-p1` 22/22、`acceptance-p2b` 62/62、`acceptance-p3h` 48/48；`tsc` 构建通过。
- 边界：`metamorphic` 只支持 api 适配器（cli 仍仅 state_machine），且要求目标服务能通过 `reset` 回到干净状态或终态本身幂等；最小反例只证明「该变形关系被破坏」，不定位根因与具体代码位置；`scale_invariance` 的规模语义是「同一计划重复执行次数」，不是任意参数化数据放大；`round_trip` 的载荷固定取自 produce 响应，不支持自定义字段映射；重置/终态读取非 2xx 或载荷不可解析一律 `unknown`（fail-closed，不计为通过）；本项只覆盖 metamorphic 关系，property-based 对纯函数的单测部分依赖 OPT-P3-1 的单测基建，未纳入本项。

#### OPT-L2-3 符号执行与关键协议形式化验证（已完成，2026-12-07）

- 待办：对解析器、鉴权、状态机等关键路径引入符号执行（如 angr/KLEE 类）或 TLA+/Alloy 模型；范围限定为声明模块，不做全仓形式化。
- 完成标准：至少 1 个关键模块的形式化模型与「不存在某类缺陷」的证明/反例；结论写入报告边界。
- 实现（2026-12-07）：
  - 内置 TLA+ 模型 `formal/VerdictAggregation.tla`：把 `src/verdict/engine.ts` 的 `worst()`/`combineVerdicts()` 三态聚合（`pass < needs_review < blocked`）写成有限模型，枚举 `Verdicts` 的全部 8 个子集与全部合并顺序；不变量 `NoFalsePass`（存在 `blocked` 时聚合结果必为 `blocked`）、`NoSilentNeedsReview`（无 `blocked` 但有 `needs_review` 时不得静默降为 `pass`）、`OnlyFromResults` 与 `TypeOK` 由 TLC 穷举检查。实测 **27 个可达状态、43 个生成状态、深度 4**，未找到反例。
  - 新增 `src/formal/`：`graph.ts` 做可达性、死锁、非确定性、活锁与未声明 initial/terminal 分析；`tla.ts` 从 `state_machine` 契约生成 TLA+（终态通过 `state \in Terminal /\ UNCHANGED state` 显式允许停驻）；`tlc.ts` 发现 Java/tla2tools、运行 TLC 并解析成功/死锁/不变量反例/错误；`run.ts` 编排、落盘 `.eyguard/formal/<id>/formal.json|formal.md` 与生成的 `.tla/.cfg`，退出码 `pass=0`、`needs_review=1`、`blocked=2`。
  - CLI `eyeguard formal-check <project>`：默认运行内置三态模型 + 配置中全部 `state_machine` 模板；支持 `--spec` 外部 TLA+（自动按 `---- MODULE` 名复制为 `<Module>.tla`，需要同名 `.cfg`）、`--no-builtin`、`--no-state-machine`、`--only <text>`、`--timeout`、`--java`、`--tla-jar`、`--json`。`StateMachineTemplateConfig` 新增可选 `terminal`，配置加载期校验终态必须已声明；未声明时由无出边状态推断并记 `needs_review`。
  - 工具链：新增 `scripts/setup-tla.mjs`（下载 Java 17 JRE 与 `tla2tools.jar` 到 gitignored 的 `.tools/`；优先清华 Adoptium 镜像与 GitHub 代理），也支持 `EYEGUARD_JAVA` / `EYEGUARD_TLA_JAR`。工具链缺失、TLC 超时、解析/semantic 错误一律 `blocked`，不视为通过。
- 验收（2026-12-07）：新增 `acceptance-formal` **15/15**（内置模型通过并报告 TLC 2.19；健康状态机可达数=声明数；死锁反例轨迹；非确定性/活锁/不可达需复核；外部安全模型通过；外部不变量反例阻塞；工具链缺失退出 2；关闭全部模型与 `--only` 无匹配不静默通过；非法 `terminal` 配置拒绝；产物与 JSON schema）。`node --test` **83/83**（新增 12 个形式化用例，后续 L4-2 再新增 3 个桌面用例），覆盖率保持 **86.65%**（门槛 80%），`claims:check` **10/10**，`tsc` 通过；`acceptance-runner --check` 通过（5 分片覆盖 38 套件，formal 加入分片 5）。
- 边界：TLC 的「无错误」只证明声明的有限模型在该参数内没有反例，不证明 TypeScript 实现与模型逐行一致，也不覆盖模型外行为；内置模型镜像的是聚合语义而非读取实际代码。`state_machine` 生成模型只覆盖 `[from,to]` 转移关系，不含事件/守卫/时序与并发；非确定性只提示人工确认，不自动判缺陷。未做 angr/KLEE 类源码级符号执行（TS/JS 动态特性与工具链成本不适合本项）；需要更强证明时应单独引入源码级工具并重新定义验收。工具链下载依赖网络，CI 需缓存 `.tools/` 或设置环境变量；仓库不提交二进制。

#### OPT-L2-4 多检测器共识与 fail-closed（已完成，2026-12-07）

- 待办：视觉、安全、业务检查引入多检测器交叉投票；不一致或无法验证时 `needs_review`/`blocked`，不得少数服从多数放行。
- 完成标准：注入缺陷靶场内，声明范围内假通过为 0；范围外必须 `unknown`。
- 实现（2026-12-07）：
  - 配置 `consensus`（默认关闭，`src/types.ts`、`src/config/load.ts`）：`groups[]` 每组声明 2~8 个检测器，检测器三选一——`{ scene, check }`（场景检查项 id：`c1..cN` / `a1..aN` / `tpl-*`）、`{ scene, critic: true }`（该场景界面评审）、`{ security }`（运行级安全发现的 `ruleId` 或 `fingerprint`）。校验：分组 id 唯一且安全、场景必须存在、检测器选择器互斥、`critic` 只能为 true、`security` 不接受 scene、`on_conflict` 仅 `needs_review`/`blocked`、联合场景直接拒绝。
  - 评估器 `src/consensus/engine.ts`：检查项按 `pass/fail/unknown/manual/absent` 归一（`uncompiled`/`not_run`/`not_applicable` 视为缺失）；Critic 按完成度与中高严重度/低分/评分冲突判定；安全按匹配发现的开放/已接受/误报与扫描器错误判定。分组状态——全通过 `pass`；有失败且有通过 `conflict`；全员失败 `fail`；存在缺失/未知 `unknown`。门禁语义：`conflict` → `on_conflict`（默认需复核，可阻断）；`fail` → 需复核；`unknown` → `allow_unknown ? needs_review : blocked`；**任何情况下都不按多数票通过**。
  - 接线 `src/run.ts`：在安全审查之后、汇总之前评估；受影响的场景按分组结论升级并追加共识原因（进入复核归因），整体结论按共识影响合并；产物 `consensus.json`（schema `eyeguard.consensus/1`，含每组检测器状态与边界声明）；Markdown/HTML 报告新增「多检测器共识」段，控制台摘要新增「共识：N 组…」，复核归因新增 `consensus-conflict` / `consensus-incomplete` / `consensus-fail` 规则。
- 验收：新增 `acceptance-consensus` **36/36**（引擎级 12 条：禁用、全通过、2 通过 1 失败判冲突、缺检查项证据不完整、`allow_unknown:false` 阻断、全员失败、unknown/manual、Critic 未完成、安全开放/误报/未启用；配置拒绝 9 组：空 groups、单检测器、重复 id、未知场景、多选择器、security 带 scene、critic=false、启用/禁用状态下非法 on_conflict；端到端 API 演示 3 组 15 条：证据不完整 → 需复核（退出码 1）且 `consensus.json`/Markdown/HTML/归因/控制台一致；`allow_unknown:false` → 阻断（退出码 2）；3 检测器 2 通过 1 失败 → 冲突且整体阻断，另有一组全员失败、摘要计数同步）。回归（2026-12-07 最终构建，34 套串行）：33 个断言套件 **2402/2402**、安全专项 **132/132 用例（784 断言）**，0 失败；明细见 [验收记录](acceptance-records.md)。
- 边界：共识分组是显式声明，不自动推断检测器是否针对同一属性；检查项 id 为位置性引用，调整顺序需同步更新；`fail` 只升到需复核，不覆盖各检测器原有的阻断语义（确定性失败仍阻断）；共识只影响本次运行，不形成长期规格（规格审批见 OPT-L3-3）；联合场景暂不支持。

#### OPT-L2-5 Swagger 2.0 契约兼容（已完成，2026-12-07）

- 现状：契约模板原生接受 Swagger 2.0；加载时按内置规则转换为 OpenAPI 3.x 结构，判定结果与直写 OpenAPI 3.x 一致，不再要求用户先跑 `swagger2openapi`。
- 实现（`src/templates/evaluate.ts`、`examples/api-demo/swagger.yaml`）：
  - 识别 `swagger: '2.x'` 后转换：`definitions` → `components.schemas`、根 `parameters` / `responses` / `securityDefinitions` → `components.*`，`$ref` 前缀同步改写；路径与 operation 级 `parameters` 拆分 body 参数为 `requestBody`（非 body 参数 `type/format/...` 收敛到 `schema`）；响应 `schema` → `content.<produces>.schema`，响应 `headers` 同步收敛；schema 关键字映射 `type:file` → `string/binary`、`x-nullable` → `nullable`、布尔 `exclusiveMinimum/Maximum`（false 丢弃、true 保留为不支持关键字以防误判）。
  - 媒体类型取 operation → path → 根 `produces`；默认 `application/json`。若响应只声明非 JSON 媒体且带 schema，检查给 `unknown` 而不是「状态码在契约内」的假通过。
  - 响应条目支持 `$ref`（根 responses）解析；每条 contract 检查 detail 末尾标注「Swagger 2.0 已按内置规则转换为 OpenAPI 3.x」，转换来源可见。
  - 仅支持本地文件与 JSON/YAML；远程 Swagger/OpenAPI URL 仍未支持（与 L2-1 边界一致）。
- 验收：`acceptance-adapters` **235/235**（新增 10 项：同一夹具 `swagger.yaml` 与 `openapi.yaml` 的三个契约请求判定完全一致且均 pass；转换标注可见；额外 404 场景验证根 `responses` + `$ref` 映射；bug 配置换用 Swagger 2.0 后未声明 500 同样 `fail`/阻断）。

#### OPT-L2-6 Protobuf / gRPC 契约导入（proto3 JSON 与二进制 gRPC 一元/服务端流式完成；反射/客户端流式未做，2026-12-08）

- 现状：`contract` 模板已支持 `spec` 指向 `.proto`：解析 proto3 声明的 service/message，按 `/<package.Service>/<Method>`（POST）生成 JSON Schema，复用现有 contract 模板校验 gRPC-gateway 风格的 JSON 响应；OpenAPI 3.x / Swagger 2.0 路径不变。
- 完成（2026-12-08，proto3 JSON 子项）：
  - `src/adapters/proto.ts` 新增 `buildProtoContractDocument`：标量、enum、repeated、map、嵌套 message、well-known 包装类型映射为 JSON Schema；递归 message 的循环处不展开并给出警告；客户端流式 rpc 跳过并警告；未声明类型/没有可导入 rpc 明确报错。
  - `src/templates/evaluate.ts`：`spec` 以 `.proto` 结尾时走 proto3 分支，detail 标注「proto3 已按内置规则转换为 JSON Schema，仅校验声明的 message 字段」；范围外请求仍 `unknown`，字段类型不符 `fail`，加载/解析失败 `unknown`，不冒充通过。
  - 演示：`examples/api-demo/eyeguard.proto.yaml`（通过）与 `eyeguard.proto.bug.yaml`（int32 返回字符串 → 阻断），服务端新增 gRPC-gateway 风格 `POST /demo.Greeter/SayHello`，复用 `examples/perf-demo/hello.proto`。
- 验收（2026-12-08，proto3 JSON）：`acceptance-adapters` 新增 proto3 契约通过/阻断 2 个场景与 2 份演示配置加载；`test/proto-contract.test.ts` 6 个用例覆盖 schema 映射、pass、fail 字段路径、缺失 message、无 rpc、范围外请求；`npm test` 全绿。
- 完成（2026-12-08，二进制 gRPC 子项）：
  - `src/types.ts` 新增 `GrpcContractTemplateConfig`（`proto` / `service` / `method` / `url` / `request` / `min_messages` / `timeout_ms` / `headers`）；`src/config/load.ts` 解析并校验 URL、request 必须是 JSON 对象、消息数与超时范围，非法配置在加载期拒绝。
  - `src/adapters/proto.ts` 新增 `buildProtoMessageSchema`，复用同一套字段映射把单个输出 message 转成 JSON Schema。
  - `src/templates/evaluate.ts` 新增 `evaluateGrpcContract`：按本地 proto 编码请求，走真实 h2c/HTTP2 调用（一元与服务端流式），把二进制响应解码成 JSON 后逐条按 proto3 JSON Schema 校验；`min_messages` 不满足、非 0 `grpc-status`、连接失败、帧解码失败判 `fail`；proto 文件或 service/method 找不到判 `unknown`，不冒充通过。
  - 演示：`examples/perf-demo/eyeguard.grpc-contract.yaml` 复用 `grpc-server.mjs` 与 `hello.proto`，一元 `SayHello` 返回 1 条、服务端流式 `StreamHello` 返回 2 条。
- 验收（2026-12-08，二进制 gRPC）：`acceptance:p2f` **176/176** 新增通过场景（2 条 `grpc_contract` 检查全 pass、detail 含「二进制解码后均符合 proto3 demo.HelloReply 契约」）与 `min_messages` 不足阻断场景；`test/grpc-contract.test.ts` 6 个用例覆盖一元、服务端流式、`grpc-status` 非 0、解码失败、proto/service 缺失与连接失败；完整 `node --test` **128/128**，行覆盖 **83.04%**（门槛扩到 10 个模块），`tsc` 通过。
- 未完成：gRPC 反射、客户端流式/双向流式、压缩、拦截器与跨消息业务语义未做；`map` 只校验为对象，不逐项校验键值；递归 message 的循环处不展开；仅内置 `google/protobuf/empty.proto`，其他 well-known import 会明确报错。反射与客户端流式按真实目标项目触发。
- 边界：`grpc_contract` 校验的是解码后的消息结构，不证明业务正确性；一元要求正好 1 条消息，服务端流式按 `min_messages` 至少 N 条；字段名同时接受 camelCase 与 proto 原名；不把「未声明字段」当成错误（proto3 允许未知字段）。

### L3 人工转移（把逐次复核变成一次审批 + 异常治理）

#### OPT-L3-1 needs_review 归因统计与聚类（已完成，2026-12-06）

- 待办：采集每轮 `needs_review` 的原因、来源、证据类型；按项目/适配器/检查类聚类；识别高频、重复、可确定性化的条目。
- 定位：执行顺序第 1 位——先用真实数据回答「复核都花在哪」，再决定 L2-2/L2-4 与后续自动化的优先级。
- 完成标准：输出「人工复核率」基线报告；Top 原因可下钻到证据。
- 实现（2026-12-06）：
  - 归因模块 `src/report/review.ts`：约 45 条原因模板规则（code/label/category/是否可自动化/建议），按「场景 / 联合场景 / 探索」三类单元统计 pass/needs_review/blocked，只对 needs_review 单元的原因聚类；同一 code 聚合命中数、涉及单元（>1 记 `repeated`）与证据（场景截图/图像/请求与执行产物/录屏视频，联合场景用 `@scene:name` 锚点，探索用 `@explore`）；未匹配原因计入 `unmatchedHits` 并保留样本，不静默丢弃。
  - 产物与类型（`src/types.ts`、`src/run.ts`）：`RunResult.review`（可选字段，schemaVersion 不变）与 `review.json`（`eyeguard.review/1`：复核率、单元计数、聚类、Top code、未归因统计、边界声明）。
  - 报告接线：Markdown「人工复核归因」段（复核率、Top 原因、聚类表、可自动化建议、未归因警告、边界）；HTML 同名段与统计卡片「人工复核率」；控制台摘要行「人工复核：N/M 个单元（复核率 X%）· Top：…」；MCP `run_check`/`get_report` 返回 `review` 摘要（含 Top 5 code、未归因数、review.json 路径）。
- 验收：`acceptance-adapters` **191/191**（新增 `scenarioApiReviewAttribution`：unknown 模板配置在 `gate.allow_unknown=true` 下产出 needs_review，断言复核率 2/2=100%、Top code `check-unknown` 涉及两场景且 `repeated=true`、证据可下钻到 `scenes/<scene>/requests/*.json`、`unmatchedHits=0`、`review.json` 与结果一致、Markdown/HTML/控制台均有归因输出；原 `allow_unknown=false` 阻断用例保持通过）。`acceptance-p0` 17/17、`acceptance-p1` 22/22、`acceptance-p2b` 62/62、`acceptance-p3h` 48/48、`tsc` 构建通过。
- 边界：归因基于原因模板文本匹配与场景上下文（基线/差异状态），不推断业务语义；`deterministicizable` 是建议性标记（如 `check-unknown` 指向 L2-1 模板固化），不代表已自动修复；blocked 单元只计数不聚类（阻断原因已由 gate 显式解释）；多轮趋势对比、误报率/假通过率等指标留给 OPT-L3-2。

#### OPT-L3-2 人工复核率指标（已完成，2026-12-06）

- 待办：定义并实现指标：每千次运行的人工复核工单数、`needs_review` 中真实缺陷占比、误报率、假通过率；接入 `trend` 与报告。
- 完成标准：指标可复算、可按项目/时间趋势对比。
- 实现（2026-12-06）：
  - 处置存储 `src/report/triage.ts`：单元级结论 `defect`（真实缺陷）/ `false_positive`（误报）/ `by_design`（预期行为）/ `not_reproducible`（无法复现），运行级结论 `audit_pass`（抽检通过）/ `audit_missed_defect`（抽检发现漏检）；写入 `runs/<run_id>/triage.json`（schema `eyguard.triage/1`）。单元名必须命中 `reviewUnitRefs`（场景名 / `联合:<名称>` / `探索`）且 verdict 为 `needs_review`；运行级只适用 `pass` 运行且不允许带单元名；同单元再次录入覆盖旧结论、运行级 `audit_*` 互斥覆盖；note 截断 500 字。
  - 指标聚合 `src/report/metrics.ts`（`buildReviewMetrics`）：扫描 `.eyguard/runs` 按项目取最近 N 次运行（1~100，默认 10），有 `review.json` 用其单元计数，旧运行无归因数据用场景级 summary 近似并计 `fallbackRuns`、显式 note；聚合 `reviewRate`（needsReview/total）、`reviewsPerThousandRuns`、处置计数、`defectShare`（真实缺陷/已处置单元）、`falsePositiveRate`、`auditedPassRuns`/`missedDefectRuns`/`falsePassRate`（抽检漏检的 pass 运行占比）；跨运行聚类 `clusters`（涉及运行数 → 命中数 → code 排序）；未录入/未抽检时对应比率为 `undefined` 并给 `notes`，不猜测；schema `eyguard.review-metrics/1`。
  - 趋势接线 `src/trend/trend.ts`：`TrendReport.review` 携带指标块，控制台追加「复核指标 / 处置录入 / 假通过抽检」摘要行，Markdown 新增「## 复核指标」段（系列表、Top 原因、复核口径与边界）。
  - 入口：CLI `triage <runId> [unit] --outcome <结论> [-n 备注] [-c 配置]`（输出处置记录路径与口径声明，6 类错误路径全部显式报错）；MCP 新增 `triage_review { run_id, outcome, unit?, note? }` 工具，`get_trend` 返回 `review_metrics` 块；`scripts/lib/mcp-tools.mjs` 期望清单同步。
- 验收：`acceptance-p3e` **71/71**（新增「复核指标」场景：4 个合成运行混合 review/summary 口径，依次断言未录入时的「未计算」文案 → CLI 录入 4 条处置（2 单元级 + 2 运行级抽检）→ 6 条错误路径（非需复核单元、未知单元、非 pass 抽检、未知 outcome、缺 outcome、非法 runId）→ 控制台复核率 3/8=37.500%、每千次 750、真实缺陷占比 50%、误报率 50%、假通过率 50% → JSON 全字段 → clusters Top1 `check-unknown`（2 次运行 / 3 条）→ series 4 条 → Markdown 段 → 旧数据回退为场景级 summary 且逐项注记；MCP 场景断言 `triage_review` 清单与录入、`get_trend` 的 `review_metrics` 全字段）。回归：`acceptance-p0` 17/17、`acceptance-p1` 22/22、`acceptance-adapters` 191/191、`acceptance-p2b` 62/62、`acceptance-p2c` 112/112、`acceptance-p2d` 140/140、`acceptance-p2e` 127/127、`acceptance-p3k` 59/59、`acceptance-p3l` 48/48、`acceptance-security` 132/132（784 assertions）；`tsc` 构建通过。
- 边界：所有比率均由人工处置录入驱动——未录入、未抽检时保持「未计算」而非估算；`defectShare`/`falsePositiveRate` 是「已处置单元中」的比例，不推断未处置单元；假通过率只统计抽检过的 pass 运行；窗口口径是「按项目最近 N 次运行」而非时间区间，时间维度通过 `firstAt`/`lastAt` 展示；处置只记录人工判断，不改变本次运行的三态结论；旧运行以 summary 近似时逐项标 `reviewSource: summary_fallback` 并在 notes 说明，不与精确口径混同。

#### OPT-L3-3 一次性规格 / 基线 / 品牌规则审批（已完成，2026-12-07）

- 待办：截图基线、性能基线、视觉品牌规则（间距、对比度、字体、布局栅格）、业务不变量一次人工批准；运行期自动比对；变更才重新审批。
- 承接：L2-1 模板的跨场景/跨运行不变量（如场景 A 创建的数据在场景 B 的可见性、跨运行基线漂移）在此挂靠——规则随规格一起审批、运行期自动比对。
- 完成标准：常规运行不再需要逐次看基线证据；审批记录与例外签名可追溯。
- 实现（2026-12-07，阶段一：规则规格）：
  - 配置 `spec`（默认关闭，`src/types.ts`、`src/config/load.ts`）：`dir` 默认 `.eyeguard/specs`，`key_env` 默认 `EYEGUARD_SPEC_KEY`。
  - 规则快照 `src/spec/engine.ts`：24 个 section 归一化哈希——项目/类型/视口、场景（动作/检查项/模板）、联合场景、共识分组、门禁（覆盖率/风险预算）、基线策略（审批开关/漂移次数）、差异、采集、录屏策略、时序、引擎、游戏游历、API/CLI/库/性能/嵌入式/桌面检查参数、视觉/Critic/探索/因果配置、安全策略与外置扫描策略、契约 spec 文件内容（读取文件算 sha256）。`canonical` 对对象键排序、数组保序，等价配置重排不产生漂移。
  - 审批与签名：`eyeguard spec-approve --by <人> [--expires] [--note] [--reference] [--force] [--dry-run]`；HMAC-SHA256，优先 `EYEGUARD_SPEC_KEY`（≥32 字节），否则首次审批自动生成本地密钥文件；审批文件与 `approvals.jsonl` 追加日志；`eyeguard spec-status` 审计。篡改审批人/哈希即签名失败。
  - 运行期：`spec.enabled=true` 时比对规则哈希——`approved` 无影响；`missing` / `changed`（列出变更 section）/ `expired` / `invalid` 一律升为**需复核**（不阻断），原因写入 gate reasons 与「规格审批」复核单元；结果落 `spec.json`（`eyeguard.spec/1`），Markdown/HTML/控制台/MCP 同步。
- 验收（阶段一）：新增 `acceptance-spec` **36/36**（禁用无产物；未审批 missing→需复核/退出码 1/报告/归因；审批签名与日志、重复审批幂等、显式改过期时间重新签名并保留备注；等价配置与审批 JSON 重排哈希/签名稳定；门禁变更定位 `gate` 且运行需复核；篡改审批人 invalid；过期 expired；环境密钥审批与无密钥 invalid；契约文件内容变化只影响 `contracts` section）。回归（2026-12-07 最终构建，35 套串行）：34 个断言套件 **2438/2438**、安全专项 **132/132 用例（784 断言）**，0 失败。
- 实现（2026-12-07，阶段二：基线绑定）：
  - 新模块 `src/spec/baselines.ts`：按配置场景（含联合场景）收集截图基线 `baseline.png`/`meta.json` 的 sha256、批准人/时间/来源运行/视口与完整性状态（`approved` / `missing` / `missing_image` / `missing_meta` / `invalid_meta` / `sha_mismatch` / `unreadable`）；`type: perf` 时扫描 `.eyeguard/perf-baselines/<项目>/<场景>/*.json`，记录文件哈希、批准元数据与 p95 等指标。`history/` 档案不参与绑定。
  - 规格快照新增 `screenshot_baselines` / `perf_baselines` 两个 section（总数 27），`baseline` section 补 `dir`；审批文件新增 `baselines` 明细并纳入 HMAC 签名（旧审批缺少该字段时按旧载荷校验，保持兼容）。运行期只比对 section 哈希：`changed` 时若变更仅由基线 section 引起，原因写「已绑定基线已变更」，复核归因新增 `spec-baseline-changed`。
  - 安全阀：`spec-approve` 默认拒绝为损坏/未完成审批的基线签名（`missing_image`/`missing_meta`/`invalid_meta`/`sha_mismatch`/`unreadable` 或性能基线 `invalid`/`unreadable`），必须 `--force` 明确接受；`approve` / `approve-perf` 在 `spec.enabled=true` 时提示重新绑定。
  - 报告接线：`spec.json` 与 Markdown/HTML/控制台显示基线绑定计数、场景与变更 section；`spec-status` 输出绑定计数与明细。
- 验收（阶段二）：`acceptance-spec` **57/57**（新增 21 项：新增截图基线→changed 且只定位 `screenshot_baselines`；重新审批记录图片/meta 哈希与审批人、签名有效；历史版本不参与哈希；外部改图→需复核并在端到端运行中归因 `spec-baseline-changed`、报告可见；恢复后 approved；篡改审批中的基线明细→签名 invalid；缺 meta 时默认拒绝审批、`--force` 记录 `missing_meta`；性能基线新增/指标变化/损坏同样定位 `perf_baselines`、记录 p95 与审批人、历史版本不参与、损坏默认拒绝且 `--force` 记录 `invalid`、恢复后 approved）。回归：`tsc` 构建通过。
- 边界：绑定只证明「审批时使用的是这一版基线」，不证明基线内容正确（仍由 `approve` 影响分析与人工判断负责）；基线每次刷新（含仅刷新审批时间）都会改变 meta 哈希并要求重新 `spec-approve`，这是有意的显式成本；绑定不覆盖 `base_url`、启动命令、密钥/环境变量、机器与外部服务；本地密钥文件、审批文件与例外文件不应提交仓库；HMAC 本地密钥只提供篡改证据，强认证应使用 `EYEGUARD_SPEC_KEY`；例外签名、到期复核与已知模式自动关闭属 L3-4。

#### OPT-L3-4 已知模式自动关闭与例外治理（已完成，2026-12-07）

- 待办：已知/重复 `needs_review` 自动归并、自动关闭；只有新模式升级给人；例外需 HMAC 签名、到期与定期复核（已有例外机制上扩展）。
- 完成标准：人工工作从「逐次审查」转为「规格审批 + 例外治理」；复核率可度量并下降。
- 实现（2026-12-07）：
  - 配置 `review_exceptions`（默认关闭）：`auto_close` 默认 true，`path` 默认 `.eyeguard/review-exceptions.json`，`key_env` 默认 `EYEGUARD_REVIEW_EXCEPTION_KEY`；启用开关与 auto_close 纳入 L3-3 规格哈希，改动同样需要重新审批。
  - 例外文件 `src/review-exceptions/engine.ts`：schema `eyeguard.review-exceptions/1`，每条包含 unit（场景 / `联合:<名称>` / 探索）、code（复核归因类别）、可选 match 子串、reason、approvedBy、approvedAt、expiresAt、可选 note 与 HMAC-SHA256 signature。CLI `exception-add` / `exception-list` / `exception-revoke`；环境密钥（≥32 字节）优先，否则首次签发自动生成本地 `.key`。
  - 运行期：先校验文件 schema/项目/时间/签名；只有**未过期、签名有效、单元与类别（及可选子串）匹配**的例外才参与。逐个 needs_review 单元检查每条原因：必须能归因且被某条例外覆盖，全部覆盖才自动关闭为可发布；部分覆盖、未归因、阻断单元、`规格审批` 单元、安全/共识/覆盖率/风险预算等运行级门禁均不可关闭。`auto_close=false` 只审计不关闭。文件/条目无效（签名失败、schema、字段、未来时间等）时本次不关闭任何项并升为需复核（零静默）；过期条目忽略但可见。
  - 报告：`exceptions.json`、Markdown/HTML「签名例外」段、控制台摘要、MCP `get_report` 的 `review_exceptions`；关闭后复核归因与复核率同步下降。
- 验收：新增 `acceptance-exceptions` **27/27**：无例外需复核；签名签发/签名文件/list/revoke；全部原因覆盖 → 自动 pass、复核率归零、关闭原因与审批信息可见、exceptions.json 与控制台/报告一致；撤销恢复需复核；`auto_close=false` 不改变三态且忽略说明可见；过期例外忽略且不关闭；篡改签名 → invalid、不关闭、原因进入结论；单元不匹配不关闭；阻断单元不可关闭；部分原因覆盖不关闭（合成单元）；拒绝为 `规格审批`/`consensus-*` 设置例外；拒绝空 match。
- 边界：例外只对**已归因的复核原因**生效，不覆盖未归因原因与运行级门禁；自动关闭是可发布捷径，必须依赖签名、到期与人工复核流程；本地密钥文件与例外文件不应提交仓库；例外不代表缺陷已修复；未来可扩展“重复模式自动归并”的统计视图，但不改变上述覆盖条件。

### L4 覆盖到人眼/平台极限（可接近，不可穷尽）

#### OPT-L4-1 视觉采样到人眼极限（已完成，2026-12-07）

- 待办：`step` 虚拟时间 240fps、`sub_block`、ROI 全分辨率、视频多帧/全片模型复核；不可注入页面用 CDP tracing/screencast + 亚块尽量逼近；明确「人眼可见频带内」的检测包络。
- 完成标准：可控页面上 8~12Hz 高频锚点稳定检出；包络外自动 `unknown`（依赖 OPT-L1-1）。
- 完成（2026-12-07）：
  - `step` 240fps 虚拟时间 12Hz 锚点与 `sub_block` 亚块通道已在 OPT-P3-3 / OPT-L4-6 验收；`raf` 8Hz、screencast 4Hz 低频锚点保持独立断言。
  - ROI 采样：`temporal.timeline.region` 从源画布按归一化区域裁剪后送入 10×6 块网格，裁剪发生在原生像素上（不是把整帧缩小后再裁）；`TimelineResult.region` 与 `timeline.json` 的 `region` 字段现在如实记录生效区域，避免「配置了但没生效」静默。
  - 视频多帧模型复核：异常时刻的接触表（多帧拼图）作为第 2 张图交给视觉模型（`acceptance-video-evidence` 已断言「视觉收到 2 张图」「提示词含拼图帧号映射」）；不把整段视频直接喂给模型，拼图是当前通道的实际上限。
  - 包络外 `unknown`：采样帧数/有效帧率/周期数不足、噪声自适应把门限抬过可靠线时由 L1-1 守卫判 `unknown` 并升需复核；已采到但未覆盖声明频带的只在 `coverage` 标注，不改变判定。
- 验收（2026-12-07）：`acceptance-game-visual` **212/212**（新增 ROI 运行 11 项）：下半区 ROI（`y=0.3,h=0.7`）排除顶部 8Hz 闪烁后两个场景均 `pass`、零异常、`region` 与产物记录一致、块网格仍 10×6；默认全区仍检出 8Hz/12Hz。既有 8Hz、12Hz、亚块、重放、运动过滤、剧本与配置拒绝项全部保持通过。
- 边界：ROI 裁剪后仍会缩放到块网格，块内是浏览器缩放采样而非逐像素面积平均；极小 ROI 可提高有效分辨率，但不承诺捕获小于块中心间距的缺陷。视频复核是异常时刻接触表，不是全片逐帧模型推理；人眼极高频（显示器/PWM/GPU 层）与任意低帧率通道仍不在包络内。

#### OPT-L4-2 桌面 WGC 60fps 与 macOS/Linux 适配（Linux 部分完成；WGC/macOS 未完成，2026-12-07）

- 待办：Windows Graphics Capture 替代约 15fps 的 PrintWindow 采集；macOS AXUIElement、Linux AT-SPI 适配器；每个平台单独基线。
- 完成标准：声明平台矩阵内控件采集/截图/输入可用；矩阵外明确不支持，不静默通过。
- 完成（2026-12-07，Linux 部分）：`src/adapters/desktop.ts` 按平台选择助手；Linux 写出 `desktop-helper.py`，用 `pyatspi` 枚举 AT-SPI 控件、`AtkEditableText` 填写、`xdotool` 点击/按键、`scrot` 截图；`window_title` / `process_name` / `control_name` / 重试与超时语义与 Windows 一致；macOS 明确报「不支持」，不静默通过。
- 验收（2026-12-07）：`acceptance:desktop-linux` **11/11**（WSL2 Alpine + Xvfb + DBus + `org.a11y.Bus` + GTK3 演示窗口）：控件树 5 个、EditableText 填写、点击后窗口标题 `clicked:hello`、PNG 截图 6872 字节；`npm run setup:desktop-linux` 可复现安装依赖。
- 回归（2026-12-07）：`node --test` **83/83**（新增 3 个 Linux 助手/适配器声明用例），`tsc -p tsconfig.json` 通过；Windows 桌面既有套件未改判定逻辑。
- 未完成/阻塞：Windows 仍用 PrintWindow（约 15fps），未接入 WGC 60fps；macOS AXUIElement 无真机/CI，明确不支持；Linux Wayland 原生无障碍树未验证（只在 X11/Xvfb）。因此本项不能标「全部完成」。本机实测无 .NET SDK、Windows SDK 与 MSVC，PowerShell 5.1 自带 csc 无法引用 WinRT 投影；Playwright 自带 ffmpeg 不含 `ddagrab`/`gdigrab`，`.tools/ffmpeg` 压缩包不完整，WGC 60fps 在当前环境无法编译与实测，未用模拟或低帧率截图冒充。
- 边界：Linux 适配只覆盖 X11 + AT-SPI，不覆盖 Wayland 原生、系统对话框与自绘控件；WGC/macOS 需要对应平台与图形栈实测，不能用 WSL 或模拟替代。

#### OPT-L4-3 嵌入式串口/CAN 与性能协议扩展（WebSocket/gRPC/MQTT 完成；串口/CAN 桥接完成、真实硬件未验证，2026-12-08）

- 待办：新增串口/CAN 传输适配器（需真实硬件验证）；性能适配器已扩展 WebSocket/gRPC/MQTT；仍不承诺生产容量。
- 完成标准：真实设备/网关证据；仿真通过不计入真实通过。
- 完成（2026-12-08，仅 WebSocket 子项）：性能适配器新增 `perf.transport: websocket`，每条采样独立执行 RFC 6455 握手；`perf.websocket.message` 可发送一条文本消息，`expect_reply` 等待首帧（`reply_timeout_ms` 独立超时），`load` 动作可逐条覆盖 `message` / `expect_reply`。握手复用 `perf.headers`，`base_url` 仍要求 http(s)，按 `ws://` / `wss://` 派生，以便复用就绪探测与 `metrics_path`。握手非 101、`Sec-WebSocket-Accept` 校验失败、超时、服务端提前 close 均计为失败，并把首个错误写入自动检查原因，不静默通过。证据新增 `transport` 与 `websocket.{message_bytes,reply_bytes}`，检查上下文新增 `transport` / `replyBytes`。
- 完成（2026-12-08，gRPC/MQTT 子项）：
  - MQTT：`src/adapters/mqtt-client.ts` 实现 MQTT 3.1.1 CONNECT/CONNACK、PUBLISH、QoS 0/1（QoS 1 等待 PUBACK 并校验包标识）、DISCONNECT、剩余长度分包与超时；每条采样独立连接，支持 `client_id_prefix`、username/password、显式端口与 TLS。CONNACK 非 0、PUBACK 缺失或包标识不匹配、服务端提前关闭、连接/回执超时都写入样本错误，并进入自动检查原因。
  - gRPC：`src/adapters/proto.ts` 解析 proto3 子集（message / enum / service / oneof / map / repeated / import；拒绝 `extend`、`required` 与客户端流式），提供 protobuf 编解码；`src/adapters/grpc-client.ts` 用 `node:http2` 发送 gRPC 帧，校验 HTTP 200、`grpc-status`、响应消息数与长度上限，支持一元与服务端流式；非 0 status、缺少 status、帧截断、解码失败都进入样本错误。
  - 配置：`src/config/load.ts` 新增 `perf.mqtt.{topic,message,qos,client_id_prefix,username,password,port,tls}` 与 `perf.grpc.{proto,service,method,request,stream,port,tls,authority}`；非对应 transport 下出现 `mqtt` / `grpc` 块、缺少必填项、mqtt 非 `PUBLISH`、grpc 非 `POST` 均在加载期拒绝，`method` 默认按传输推导。`load` 动作的 `message` 允许 websocket/mqtt，`expect_reply` 仅 websocket。
  - 证据与上下文：`eyeguard.perf-load/1` 新增 `mqtt.{topic,qos,message_bytes,reply_bytes}` 与 `grpc.{service,method,stream,request,request_bytes,reply_bytes,response,warnings}`；`request.url` 分别为 `mqtt://host:port/topic` 与 `grpc://host:port/service/method`；自动检查继续附首个样本错误。
  - 演示与夹具：`examples/perf-demo/mqtt-server.mjs`（HTTP `/metrics` + MQTT broker）、`grpc-server.mjs`（h2c + HTTP `/metrics`）、`hello.proto`、`eyeguard.mqtt.yaml`、`eyeguard.grpc.yaml`。
- 完成（2026-12-08，串口/CAN 桥接子项）：
  - `embedded.transport: serial`：EyeGuard 启动用户提供的桥接命令，只与它的 stdin/stdout 交换文本行；`device` / `baud_rate` 通过 `EYEGUARD_SERIAL_DEVICE` / `EYEGUARD_SERIAL_BAUD` 传入，EyeGuard 不直接打开 COM 口，也不假设桥接实现语言。真实项目可接 `socat`、厂商串口 SDK 或 CAN 网关客户端。
  - `src/adapters/embedded.ts` 新增 `EmbeddedSerialSession` 与 `createEmbeddedSession`：与 TCP 会话共用同一帧协议；桥接进程启动失败、非零退出、stderr、stdin 写入失败与无响应超时都会作为样本错误或超时上报，超时后杀掉桥接进程，不静默重连或假装通过。`serial` 与 `hil` 组合在加载期拒绝（HIL 仍只走 TCP）。
  - `src/config/load.ts` 新增 `embedded.serial.{bridge_command,bridge_args,device,baud_rate}`；`transport=serial` 时禁止同时配置 `host/port`，缺少 `embedded.serial` 或 `bridge_command` 为空在加载期拒绝；`src/types.ts`、`src/adapters/registry.ts`、帧/场景证据同步记录 `transport`、桥接命令、设备与波特率（`host`/`port` 为 null）。
  - 演示：`examples/embedded-demo/serial-bridge.mjs`（桥接仿真设备）与 `serial-silent.mjs`（永不回帧），配置 `eyeguard.serial.yaml`（3 帧通过）与 `eyeguard.serial.timeout.yaml`（300ms 超时阻断）。
- 验收（2026-12-08）：`acceptance:p2f` **176/176**——MQTT QoS 1 发布通过、MQTT 关闭端口失败不静默、gRPC 一元调用通过、gRPC 关闭端口失败不静默、串口桥接 3 帧通过（证据含 `transport=serial`、`host/port=null`、桥接命令/设备/波特率）、串口桥接无响应超时阻断（原因含 `等待响应超时（300ms）`）、二进制 gRPC 契约通过（一元 1 条 + 流式 2 条）与 `min_messages` 不足阻断，以及 http 下 mqtt 块、mqtt 缺少 topic、mqtt 非 PUBLISH、mqtt 下 grpc 块、grpc 缺少 proto、未知 transport、串口缺桥接进程、串口同时配置 host/port、串口 HIL 组合九项配置加载拒绝；单测新增 19 个用例（MQTT 7 + gRPC/proto 8 + 串口桥接 4），串口用例对真实子进程桥接验证环境变量传递、超时、非零退出与 stderr 上报；完整 `node --test` **128/128**，行覆盖 **83.04%**（门槛扩到 10 个模块），`tsc -p tsconfig.json` 通过。
- 未完成/阻塞：真实串口/CAN 硬件仍未验证。本机只有逻辑 COM1，无 com0com 等虚拟串口驱动、无 CAN 设备或网关，桥接实现与物理层时序只能由用户在真实台架上验证；因此 OPT-L4-3 不能标「全部完成」，仿真与桥接演示不计入真实硬件通过。WebSocket 只覆盖独立短连接的消息往返，不覆盖长连接持续吞吐、子协议、压缩与客户端认证；MQTT 只覆盖 3.1.1 发布（QoS 0/1），不覆盖订阅、保留消息、共享订阅与集群 broker；gRPC 只覆盖 proto3 子集、一元与服务端流式，不覆盖反射、压缩、拦截器与客户端流式；三者都不能据此声明生产容量。
- 边界：性能结论仍受本机负载、网络与并发调度影响；`perf.isolated` 是人工承诺，工具无法验证环境是否真的隔离；`base_url` 仍要求 http(s)，MQTT/gRPC 端口从 `base_url` 派生并允许显式覆盖，因此服务端需同时提供可探活的 HTTP 端点与可选 `metrics_path`（否则就绪等待或指标证据会失败并进入复核/阻断，不会假通过）。串口/CAN 的真实硬件通过属于外部条件阻塞，桥接代码与仿真只证明帧协议、超时与错误上报链路，不证明物理层或桥接实现正确。

#### OPT-L4-4 运行时闭环（已完成，2026-12-07，由 OPT-G2 承载）

- 待办：canary、影子流量、可观测性、自动回滚；把「发布前证明」扩展为「运行中持续验证」；运行时发现回灌到检测器与回归集。
- 完成标准：至少 1 条运行时监控链路与回灌流程；需产品边界决策（EyeGuard 当前是发布前门禁）。
- 完成（2026-12-07）：由 OPT-G2 提供唯一一条已落地的运行时链路——`monitor` 对已部署目标重复运行、按三态与 p95 SLO 告警、Webhook 送达、非通过场景写入项目级回归种子；目标覆盖、退出码、告警抑制与 `--no-regression` 均有验收。
- 产品边界（明确不做）：EyeGuard 仍是**发布前门禁 + 可选部署后采样**，不是 canary 控制器、影子流量平台或自动回滚系统；不自动修改基线、不自动关闭缺陷、不把「运行中未再出现」当作已修复。canary、影子流量、全量可观测性与自动回滚需要独立的产品/基础设施决策，未纳入本项。
- 边界：回灌只生成回归输入，不自动改写检测器或场景；采样间隔外的瞬时缺陷、生产数据/依赖差异与第三方故障仍需专门手段。

#### OPT-L4-5 模型与外部服务稳定性（已完成，2026-12-07）

- 待办：多 provider 回退、自建/本地模型、离线镜像、digest 锁定、健康检查与熔断。
- 完成标准：单 provider 故障不改变结论口径；第三方全挂仍有明确残余风险记录。
- 完成（2026-12-07，审计 + 验收加固）：
  - 多 provider：视觉/评审启用时强制至少 2 个 provider；投票要求可用 provider ≥2，单个故障时该检查为 `unknown`（进入需复核/阻断），**不做多数票放行**；全部失败时 `all_failed` 并列出每个 provider 的错误。**不实现自动“换一个 provider 顶上”的回退**，因为那会把同一提供方的意见伪装成独立第二票，破坏交叉投票语义。
  - 自建/本地模型：`vision.providers[].base_url` 接受任意 http(s) 的 OpenAI 兼容端点，`api_key_env` 可省略（本地无鉴权服务可直接接入）；默认 endpoint 只是 OpenRouter，不构成锁定。
  - 离线镜像：属部署侧（内网镜像/代理），代码不承诺；文档标注为部署注意项。
  - digest 锁定：内置容器扫描器与沙箱镜像全部要求 `@sha256:` 固定 digest，可变标签在加载配置时直接拒绝（已有实现）。
  - 健康检查/熔断：HTTP 层 3 次尝试、429 遵守 `Retry-After` 退避、解析失败重试一次、每 provider 超时；不做跨场景熔断，避免持久故障时静默跳过 provider 而改变语义。提供方错误、次数、耗时与残余风险进入 `vision.outputs`、`result.json`、Markdown/HTML 与摘要。
- 验收（2026-12-07）：`acceptance-p1` **25/25**（新增 3 项）：provider A 返回 HTTP 500、provider B 正常时，投票 `availableProviders=1` / `unknown`，整体 `needs_review`（`allow_unknown=false` 的全失败路径仍为 `blocked`），`providerErrors=1`，报告写明「可用视觉模型不足 2 个（1）」与 provider-a 错误；既有全部失败、冲突、429、JSON 重试、缓存与成本用例保持通过。
- 边界：不做自动回退与跨运行熔断是有意选择；持续故障时每个场景仍会等待超时。第三方全部不可用时只能给出 `blocked`/`needs_review` 与错误明细，不能替代人工判断；离线镜像、网络代理与配额需要部署方自行保证。

#### OPT-L4-6 高频端到端锚点（已完成，2026-12-07）

- 与 OPT-P3-3 合并执行；完成标准相同。2026-12-07 已完成：`step` 240fps 虚拟时间下 12Hz 锚点稳定检出，`raf` 8Hz 与 screencast 4Hz 低频锚点保持独立断言，正常页零误报。

### L5 不可消除项与治理

以下项**不能通过工程彻底消除**，只能通过治理手段处理：

- 未知漏洞 / 零日；
- 主观审美 / 品牌标准；
- 未形式化的业务语义；
- 「零缺陷 / 万无一失」的证明；
- 真实生产容量。

#### OPT-G1 有界承诺（已完成，2026-12-07）

- 待办：README、报告、配置中声明每个检测器的包络（幅度/频率/噪声/帧率/平台）；包络外一律 `unknown`；禁止写入「万无一失」等绝对声明。
- 完成标准：所有能力声明都带范围与不覆盖清单；验收引用对应条款。
- 完成（2026-12-07）：
  - 新增机器可读清单 `docs/detector-envelopes.json`（schema `eyeguard.claims/1`），覆盖 10 个已交付检测器：`sudden_change` / `local_change` / `flash_white` / `flash_black` / `solid_frame` / `flicker` / `color_flicker` / `jitter` / `drift` / `stutter`。每项声明幅度、频率、噪声、帧率、平台、不覆盖清单、验收套件与 README 引用。
  - 新增纯逻辑校验 `src/claims/envelope.ts` 与 `scripts/check-claims.mjs`（`npm run claims:check`）：校验结构、检测器覆盖完整性、验收套件真实存在、README 可检索性，并扫描清单与 README 中的绝对声明（否定上下文如「不能做到万无一失」不算违规）。CI `unit` job 在单测后执行该检查。
  - 包络外口径显式分两类，避免把「没检到」伪装成「已覆盖」：采样帧数/有效帧率/时长/平台不足 → `unknown`（沿用 L1-1 守卫）；信号幅度/频率/噪声超出校准带 → `no_claim`（明确“不作检出承诺”）。这里的 `no_claim` 不等于 `unknown`：检测器无法区分「没有该信号」与「信号低于可检门限」，伪造 `unknown` 反而是错误声明。
  - README 第 14 节与 1.15 节引用清单与 `/claims:check`，并把「能做到 / 不能做到」作为同一份承诺的人类可读版本。
- 验收（2026-12-07）：`claims:check` **9/9**（10 个检测器、8 条禁用绝对声明），`node --test` **60/60**（新增 8 个声明校验用例），行覆盖保持 **86.65%**，`tsc -p tsconfig.json` 通过。
- 边界：清单锁定的是当前已交付检测器；新增检测器必须同步扩展 `REQUIRED_DETECTOR_IDS` 与清单，否则 `claims:check` 失败。`no_claim` 是诚实边界而非通过结论；README 的检测率数字仍是受控校准结果，不外推为生产环境或任意页面。

#### OPT-G2 运行时监控兜底（已完成，2026-12-07）

- 待办：安全 RASP/WAF、视觉 synthetic monitoring、生产 SLO 与告警；运行时发现回灌检测器。
- 完成标准：至少 1 条运行时兜底链路；明确「预发通过 ≠ 生产无问题」。
- 完成（2026-12-07）：
  - 新增 `eyeguard monitor <project>`（`src/monitor/`）：复用现有 `runProject` 对已部署 `base_url` 重复运行，`--target` 只覆盖本次监控目标，不改配置文件；每轮记录 `run_id`、三态、耗时、问题数、性能 p95 与证据目录。
  - 告警：`--alert-on needs_review,blocked|none` 控制告警事件；`--webhook <url>` 以 POST JSON 发送 `eyeguard.monitor.alert/1`（项目、目标、轮次、结论、run_id、严重度、时间）。送达失败只记录，不改变运行结论。
  - SLO：`--slo-p95 <ms>` 在采集到 `perfP95Ms` 且超过阈值时追加 `slo` 告警。
  - 退出码：`pass=0`、`needs_review=1`、`blocked/执行异常/中断=2`；`--alert-on none` 只关闭通知，不把阻断伪装成成功。
  - 回灌：非通过场景写入 `.eyguard/monitor/regression-seeds.json`（schema `eyeguard.monitor.regression/1`），按场景去重并累计次数、最近原因、最近 `run_id` 与来源监控；不自动修改基线、不自动关闭缺陷。
  - 产物：`.eyguard/monitor/<monitor_id>/monitor.json` 与 `monitor.md`；README 1.25 与第 14 节声明「预发通过 ≠ 生产无问题」。
- 验收（2026-12-07）：`acceptance-monitor` **15/15**：健康目标两轮 `pass`、无告警、无回归种子；目标覆盖与产物字段可见；失败场景 1 轮 `blocked`、退出码 2、Webhook 收到结构化告警、回归种子落盘；`--alert-on none` 关闭通知后仍返回阻断退出码 2 且不伪造通过；`--no-regression` 只关闭回灌、不隐藏本次监控中的非通过场景；重复场景种子累计次数。`node --test` **64/64**（新增 4 个监控用例），覆盖率保持 **86.65%**。
- 边界：本项只提供合成监控这一条运行时链路，不含 RASP/WAF、自动回滚或缺陷自动关闭；采样间隔外的瞬时缺陷、生产数据/依赖差异、第三方故障与零日仍需专门手段和人工判断。监控报告不能替代生产 SLO 平台，也不把“运行中未再出现”当作已修复。

#### OPT-G3 人工签署与例外治理（工程机制已完成，实际签署待责任人，2026-12-07）

- 待办：不可消除项需人工签署；例外使用 HMAC 签名、到期与定期复核；签署记录可审计。
- 完成标准：每个不可消除项都有签署人与到期时间。
- 机制（2026-12-07）：
  - 新增机器可读台账 `docs/irreducible-items.json`（schema `eyguard.governance/1`），锁定 L5 五项：未知漏洞/零日、主观审美/品牌标准、未形式化业务语义、零缺陷/万无一失证明、真实生产容量；每项包含范围、缓解手段、残余风险与责任角色，`REQUIRED_IRREDUCIBLE_IDS` 缺项即校验失败。
  - 新增 `src/governance/ledger.ts`：条目内容哈希 + HMAC-SHA256 签署；密钥优先 `EYEGUARD_GOVERNANCE_KEY`（≥32 字节），否则首次签署生成 `.eyguard/governance/<project>.key`；签署记录追加到 `.eyguard/governance/<project>.signoffs.jsonl`，保留签署人、角色、时间、到期、备注、条目哈希与密钥来源。
  - 状态区分 `valid` / `unsigned` / `expired` / `changed` / `invalid`；台账条目内容变化使既有签署失效，篡改签署人或到期时间会使签名无效；损坏行与台账外条目单独计数/列出，不静默丢弃。CLI `governance-sign` 追加签署，`governance-status` 在五项未全部有效时退出 1。
  - 例外治理沿用 OPT-L3-4：复核例外已使用 HMAC 签名、到期与撤销，签发/列表/撤销与自动关闭均有验收；规格审批沿用 OPT-L3-3 的签名与审计日志。G3 补齐的是 L5 不可消除项的人工接受记录。
- 验收（2026-12-07）：新增 `acceptance-governance` **14/14**：未签署时退出 1、五项可见、给出签署命令与边界；拒绝过去到期时间；逐项签署并追加审计记录；全部签署后 `complete=true`、退出 0；篡改签署人 → `invalid`、不冒充完成；台账条目变化 → `changed`、既有签署失效；按变更后台账重新签署可恢复完成；完成文案明确「不等于缺陷已修复」。`node --test` **68/68**（新增 4 个治理用例），`claims:check` **9/9**，`tsc` 通过。
- 未完成（需人工）：仓库内台账目前**没有任何真实签署**，因此 `governance-status` 在真实项目上应退出 1；验收中的「张三」签名只发生在 `.tmp` 临时项目，用于证明机制，不冒充产品责任人。实际收口需责任人在目标项目执行五次 `governance-sign`（签署人、角色、到期时间均为真实信息），在此之前不能声称「每个不可消除项都有签署人与到期时间」。
- 边界：签署是人工接受残余风险，不是缺陷已修复，也不把未知风险变成已覆盖；本地密钥只提供篡改证据，强认证应使用环境密钥；签署文件与本地密钥不应提交仓库；到期后必须重新签署，台账条目变化也必须重新签署。

#### OPT-G4 REVIEW_SPEC 覆盖台账（2026-12-09 恢复并完成首版）

- 现状：用户 2026-12-05 曾明确「这个 review spec 先不做」；2026-12-09 恢复并落地首版。
- 已完成：`src/coverage/matrix.ts` 生成两两/三三覆盖阵列；`test/combination.test.ts` 两两 57 行覆盖 442/442 合法元组、高风险三三 88 行覆盖 434/434（含 `diff` 维度）；`scripts/acceptance-matrix.mjs` 执行适配器×结果×入口 12 行全组合与 api+web+cli 三通道联合；`docs/coverage-ledger.md` 登记维度、组合 ID、豁免与未覆盖原因。
- 剩余：真实引擎/硬件/Linux 桌面/外部视觉模型维度仍未自动化；适配器×全部 7 类检查只组合 deterministic/protocol/metric；未覆盖项仍需责任人签字。
- 完成标准：台账覆盖已形式化属性与未覆盖原因；未覆盖项有签字。

## 三、完成定义

- **L1**：所有降级/跳过/回退/抑制/未配置路径均有断言覆盖；测试夹具中不存在包络外静默 pass。
- **L2**：声明范围内注入缺陷假通过为 0；范围外必须 `unknown`；规格与证据可审计。
- **L3**：人工复核率可度量并呈下降趋势；已知模式自动关闭；人工只处理规格审批与新模式。
- **L4**：声明平台矩阵内验证通过；矩阵外明确 `unknown`/不支持。
- **L5**：每个不可消除项都有有界承诺、运行时兜底或人工签署，三者至少其一。
- 每项完成后：受影响套件全绿 + [验收记录](acceptance-records.md) 追加记录 + 必要时同步 README 边界与量化声明。
- P1 无外部条件时保持「阻塞」状态，不写「已通过」。
