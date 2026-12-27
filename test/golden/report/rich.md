# 火眼验收报告：rich-sample

**结论：阻断**

- 运行 ID：`rich-sample-20261216-000000-000000000000000000000000000000`
- 开始时间：2026-12-13T01:43:51.025Z
- 结束时间：2026-12-13T01:43:53.275Z
- 适配器：Web 页面适配器（web）· 成熟度：稳定（stable）· 判定可靠性：中
  - 可靠性说明：DOM 确定性断言：高
  - 可靠性说明：像素基线与视觉模型：中（字体渲染、模型波动、截图时序）
  - 可靠性说明：自主/混沌探索：中（覆盖不保证，发现仍需复核）
  - 人工介入点：首次基线、候选基线与像素差异超阈值时人工确认
  - 人工介入点：视觉 unknown/冲突与主观审美项由人工终审
  - 人工介入点：自主探索发现的疑似缺陷需人工确认业务影响
- 配置快照：`config.snapshot.yaml`
- 环境：Node v24.22.3 · win32-x64 · msedge · 1280x720

## 汇总

- 场景：1（通过 0 / 需复核 0 / 阻断 1）
- 确定性失败：0
- 安全审查：checked · 开放发现 2 · 已接受 0 · 扫描错误 0 · 门禁 needs_review
- 多检测器共识：1 组（通过 0 / 失败 0 / 冲突 0 / 证据不完整 1）· 门禁 needs_review
- 验证规格：approved
- 签名例外：none · 自动关闭 0 个复核单元 · 忽略 0
- 适配器差异：0 项（有变化 0 / 新增 0 / 移除 0 / 无参考 0）
- 控制台错误：0
- 网络失败：0
- 未编译检查项：0
- unknown：1
- 差异超阈值场景：0
- 视觉检查：1（通过 0 / 失败 0 / 未知 0 / 冲突 0）
- 视觉提供方调用：0（错误 0 / 缓存命中 0）
- 视觉成本：未配置单价（tokens 0/0）
- 界面评审：0 个场景 / 0 个问题（高 0）/ 评分冲突 0（最高只进需复核）
- 录屏与帧间：0 个场景录屏 / 0 张关键帧 / 帧间异常 0 个（高 0，最高只进需复核） / 视觉时序异常 4 个（最高只进需复核）
- 探针序列：21 次采样 / 参数异常 2 个（高 1，最高只进需复核）
- 重放一致性：3 次重放 / 不一致 177 帧（高 8，最高只进需复核）
- 剧本断言：3 项期望 / 不符 3 项（高 4，最高只进需复核）
- 2D 游历：0 步 / 发现问题 0 个（高严重度直接阻断）
- 待人工主观项：0
- 自主探索：0 步 / 0 个状态 / 0 个 bug 单 / 自主发现 0 项
- 跨系统因果假设：已完成 / 证据 2 条 / 假设 1 条（有据 0，待验证 0）/ 拒绝 0 条 / 接缝 0 类（有据假设最高需复核）
- 多适配器联合场景：2 个 / 通道 5 个 / 提取变量 4 个（失败 0）/ 联合检查失败 0 个

## 结论原因

- [vision-unknown] 存在 1 个无法评估的视觉检查项且 gate.allow_unknown=false
- [vision-unknown] 首次运行，已生成候选基线；确认截图无误后执行：eyeguard approve acceptance-20261213-094351-36b4e88bf836068d8d7a83c558e8e3b3 vision-unknown

## 人工复核归因

- 复核率：0/13 个单元（0.000%）· 阻断 1 · 通过 0
- 边界：归因统计只基于本次运行内的原因文本与场景证据；不推断业务语义，也不替代人工判断。未归因原因必须保持可见，不得静默丢弃。

## 项目安全审查

- 状态：checked · 模式：enforce · 门禁影响：needs_review
- 目标：`http://127.0.0.1:4173`
- 沙箱：host · 可用
- 发现：开放 2 / 已接受 0 / 误报 0 · critical 0 / high 1 / medium 1 / low 0 / info 0
- 执行健康：扫描错误 0 · 必需扫描缺失 0
- 能力边界：扫描通过不代表项目没有漏洞，也不能保证发现未知漏洞；内置依赖基线不是实时完整漏洞库，SAST 与有限 DAST 不替代人工渗透测试；SSRF 回调必须人工核对服务端日志。
- 门禁原因：存在高危发现

| 扫描器 | 状态 | 必需 | 发现数 | 耗时 ms | 说明 |
| --- | --- | --- | ---: | ---: | --- |
| secrets | findings | 是 | 1 | 120 | 1.2.3 |
| sast | skipped | 否 | 0 | 0 | 未安装 semgrep |

| 严重度 | 状态 | 扫描器 / 规则 | 位置 | 发现 | 修复建议 |
| --- | --- | --- | --- | --- | --- |
| high | open | secrets / secret.token | src/app.ts:12 | 硬编码令牌：发现疑似访问令牌 | 改用环境变量 |
| medium | open | dast / dast.ssrf | POST http://127.0.0.1:4173/fetch | SSRF 回调：服务端发起外部请求 | - |

- JSON：`security.json`
- SARIF：`security.sarif`
- SBOM：`sbom.json`

## 多检测器共识

- 分组：1（通过 0 / 失败 0 / 冲突 0 / 证据不完整 1）· 门禁影响：needs_review
- 边界：共识分组只比对显式引用的检测器结论（检查项 / 界面评审 / 安全发现），不自动推断检测器是否针对同一属性，也不做多数表决：任一检测器失败即不通过，缺证据一律不通过。共识结论只影响本次运行的三态判定，不替代各检测器自身的包络声明。
- 原因：多检测器共识证据不完整「catalog-health（健康检查双检测器）」：check@catalog:catalog#c1=pass，check@catalog:catalog#c99=absent

| 分组 | 检测器结论 | 状态 | 门禁影响 |
| --- | --- | --- | --- |
| catalog-health（健康检查双检测器） | check@catalog:catalog#c1=pass<br>check@catalog:catalog#c99=absent | unknown | needs_review |

- JSON：`consensus.json`

## 验证规格审批（L3-3）

- 状态：approved（规则与已批准规格一致）
- 规则哈希：`e1db9ac0d2567dc769e2f4d488492d974b4557aff54fb3255a6900401ccaad41` · 已批准 `e1db9ac0d2567dc769e2f4d488492d974b4557aff54fb3255a6900401ccaad41`
- 审批：tester · 2026-12-12T03:57:28.674Z
- 基线绑定：截图 1 个（已验证 0）· 性能 0 个
  - 截图场景：catalog
- 边界：规格审批覆盖验证规则本身：场景动作与检查项、模板、门禁/覆盖率/风险预算、差异与采集阈值、时序阈值、视觉/Critic/探索配置、安全策略与外置扫描策略、适配器检查参数，并绑定审批时刻的截图基线与性能基线版本（图片/元数据/指标文件哈希与审批元数据）。它不覆盖 base_url、启动命令、密钥与环境变量、机器资源或外部服务可用性。规则或已绑定基线变化后必须重新审批；运行期只比对规则与基线哈希，不重新执行历史证据。
- 审批命令：`eyeguard spec-approve &lt;project> --config &lt;配置> --by &lt;审批人>`
- JSON：`spec.json`

## 签名例外（L3-4）

- 状态：none · 自动关闭：开启 · 已关闭复核单元：0
- 例外文件：`&lt;workspace>\.tmp\acceptance-exceptions\.eyeguard\exc.json`
- 说明：未配置例外文件；本次没有自动关闭任何复核项
- 边界：签名例外只在 review_exceptions.enabled=true 时生效，且必须同时满足：项目匹配、未过期、HMAC 校验通过、单元与原因类别匹配；只有该复核单元的全部 needs_review 原因都被有效例外覆盖时才自动改为可发布。阻断单元、未归因原因、规格审批单元、共识与安全等运行级门禁不可被例外关闭。例外默认 auto_close=true；关闭后只审计不改变三态。例外不是缺陷修复，仍需到期复核。
- JSON：`exceptions.json`

## 覆盖率与风险预算

- 覆盖率门禁：未配置（仅记录）
  - 说明：覆盖率门禁未配置 required_scenes / required_check_types / required_states，本次不检查覆盖门槛
- 风险预算：未配置上限（仅统计）
  - 确定性失败 0 / unknown 1 / 视觉冲突 0

## 零静默覆盖

- 条目：信息 5 · 需复核 3 · 阻断 0 · 材料性影响：needs_review · 静默通过风险：否
  - [info] security.scanners[sast]（scanner_disabled）：未安装 semgrep
  - [info] scenes[s0-flicker].visualTimeline.sampling（sampling_insufficient）：采样覆盖 1~23.1Hz，声明上限 50Hz（完整覆盖需 ≥125fps）
  - [info] scenes[s6-保存流程].checks[c6]（manual_check）：主观项，仅列入人工复核，不参与自动结论
  - [needs_review] scenes[s12-home].critic（scene_skipped）：本场景没有截图，界面评审无法执行
  - [needs_review] summary.unknown（unknown_result）：汇总存在 1 个未知结果
  - [needs_review] consensus.status（gate_degraded）：多检测器共识证据不完整「catalog-health（健康检查双检测器）」：check@catalog:catalog#c1=pass，check@catalog:catalog#c99=absent
  - [info] coverage.requirements（threshold_missing）：未配置覆盖率门禁必需场景/检查类型/状态（仅记录，不检查覆盖门禁）
  - [info] risk.limits（threshold_missing）：未配置风险预算上限（仅统计，不执行熔断）
- 边界：零静默视图只汇总运行结果与产物中已记录或可推导的降级、跳过、失败、部分丢弃、采样不足、未配置阈值与模型输出异常；材料性降级（needs_review/blocked）会把原本的 pass 显式升级并写入原因，不静默通过；信息级条目仅说明可选能力未启用或显式配置跳过，不改变三态。未记录在运行结果中的异常无法被事后推导，本视图不证明不存在未观测故障。

## 自主探索

- 适配器：桌面应用（UI Automation）
- 目标：探索桌面应用主要功能，发现死控件、交互异常与界面缺陷
- 状态：已完成（决策模型主动结束探索）
- 预算用量：4 / 8 步 · 0.41 / 5 分钟 · 3680 / 60000 tokens
- 决策模型：4 次调用（失败 0）· 3680 tokens · 成本 未配置单价
- 状态图：3 个节点 / 2 条迁移 · 动作轨迹 4 步
- 发现：2 个（自主 2 / 确定性 0 / 不变式 0 / 混沌 0）· bug 单 0 个（可复现 0）
- 产物：`explore/state-graph.json` · `explore/action-traces.json` · `explore/findings.json` · `explore/strategy.json` · `bugs/`
- 策略迁移：未启用 · 来源 0 个项目 · 提示 0 条 · 档案已更新（1 次运行 / 3 步）（`.eyeguard/strategies/p2h-happy.json`）
- Bug 历史：追踪 0 个（开放 0）· 本次新增 0 / 复发 0 / 未再出现 0
- 探索结论原因：
  - 自主探索发现 2 个异常，需人工复核

### 状态图

| ID | 标签 | URL | 首次步 | 访问 | 元素 | 截图 |
| --- | --- | --- | --- | --- | --- | --- |
| S1 | 主界面 | 火眼桌面探索演示 | 1 | 1 | 7 | [截图](explore/steps/step-001-before.png) |
| S2 | 主界面 | 火眼桌面探索演示 | 2 | 1 | 7 | [截图](explore/steps/step-001-after.png) |
| S3 | 保存成功 | 火眼桌面探索演示 | 3 | 2 | 7 | [截图](explore/steps/step-002-after.png) |

- S1 → S2：填写 nameBox = &quot;火眼&quot;（第 1 步）
- S2 → S3：点击 saveButton（第 2 步）

### 动作轨迹

| 步 | 状态 | 动作 | 结果 | 变化 | 思考 |
| --- | --- | --- | --- | --- | --- |
| 1 | S1 主界面 | 填写 nameBox = &quot;火眼&quot; | 成功 | 控件树 / 视觉 | mock desktop：火眼桌面探索演示 |
| 2 | S2 主界面 | 点击 saveButton | 成功 | 控件树 / 视觉 | mock desktop：火眼桌面探索演示 |
| 3 | S3 保存成功 | 点击 deadButton | 成功 | 视觉 | mock desktop：火眼桌面探索演示 |
| 4 | S3 保存成功 | 结束探索 | 成功 | 无变化 | mock desktop：火眼桌面探索演示 |

截图证据：[第 1 步](explore/steps/step-001-after.png) · [第 2 步](explore/steps/step-002-after.png) · [第 3 步](explore/steps/step-003-after.png) · [第 4 步](explore/steps/step-003-after.png)

### 探索发现

| ID | 来源 | 类型 | 严重度 | 描述 | 建议 |
| --- | --- | --- | --- | --- | --- |
| F-001 | 自主发现 | visual_issue | low | 保存按钮与导出按钮间距偏小，主次操作视觉区分不足 | 拉开按钮间距并强化主按钮样式 |
| F-002 | 自主发现 | dead_control | medium | 死控件：「deadButton」点击后窗口标题与控件树均无变化 | 检查控件的事件绑定、是否被遮挡或事件是否被阻止；纯视觉反馈无法自动判定 |

### Bug 单

（桌面探索暂不生成自动复现 bug 单，发现见上表）

### Bug 历史追踪

- 索引文件：`.eyeguard/bug-history.json`
- 追踪：0 个 · 开放 0 个 · 本次新增 0 / 复发 0 / 未再出现 0
- 口径：未再出现只表示本次探索已完成且未复现，不等同于已修复；状态保留至再次观察或人工复核

### 跨项目策略迁移

- 状态：未启用（未启用 explorer.strategy_migration；本地档案仍会自动记录）
- 本地档案：已写入（1 次运行 / 3 步） · `.eyeguard/strategies/p2h-happy.json`

（没有生成迁移提示）

- 隐私：档案只含聚合计数与固定语义关键词，不保存 selector、URL、截图、输入值或原始控件文本
- 口径：迁移提示只是启发式参考，selector 仍必须来自当前页面快照；不改变可发布/需复核/阻断结论


## 跨系统因果假设

- 状态：已完成
- 模型：causal-mock / mock-causal
- 证据：2 条 · 候选接缝 1 类
- 假设：采纳 1 条（有据 1 / 待验证 0）· 拒绝 0 条 · 覆盖接缝 0 类
- 用量：1 次调用（错误 0）· 800 tokens · 成本 未配置单价
- 结论下限：有据假设与生成异常只把结论压到「需复核」，不会直接阻断；待验证假设只作线索

### 证据清单

| ID | 系统 | 场景 | 类型 | 状态 | 摘要 | 产物 |
| --- | --- | --- | --- | --- | --- | --- |
| OBS-001 | 断言 | drifted-contract | protocol_check | 正常 | [pass] 接口按错误路径返回 500（本场景接受该状态）：通过，返回值：true | - |
| OBS-002 | 接口 | drifted-contract | api_request | 失败 | GET http://127.0.0.1:5342/api/products?bug=error → 500（5ms）：{&quot;error&quot;:&quot;internal_error&quot;,&quot;message&quot;:&quot;simulated failure&quot;} | `scenes/drifted-contract/requests/01-failing-list.json` |

### 接缝覆盖

| 接缝 | 名称 | 涉及系统 | 证据 | 假设 |
| --- | --- | --- | --- | --- |
| api_contract | 接口响应 ↔ 契约断言 | 接口、断言 | 2 | 1 |

### 假设

| ID | 标题 | 接缝 | 状态 | 置信度 | 严重度 | 系统 | 证据 | 因果链 | 预测 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| CAU-001 | mock api：api_contract 跨系统传递 | 接口响应 ↔ 契约断言 | 有据（失败证据 1） | medium | high | 接口、断言 | OBS-002 / OBS-001 | mock 因果链：api 的「OBS-002」与 check 的「OBS-001」在此接缝上先后出现，前者可能改变了后者的输入或时序。 | 修复上游系统后，下游失败证据应同步消失。 |

## 适配器差异（对比上次运行）

- 参考运行：acceptance-20261213-094347-3a07d14bbc524538b5fb6bdb1048eb90
- 汇总：0 项 · 相同 0 · 有变化 0 · 新增 0 · 移除 0 · 无参考 0 · 读取失败 0
- 结论影响：无；差异报告只用于人工复核，不改变三态门禁。
- 数据：`adapter-diffs.json`

（没有可比较的 API、CLI 或协议帧证据）

## 多适配器联合场景

- 场景数：2
- 提取变量：4 个（失败 0）

### 联合场景：api-web-cli — 可发布

- 耗时：1088ms

| 通道 | 适配器 | 判定 | 场景 | 提取变量 |
| --- | --- | --- | --- | --- |
| api | API 接口适配器（api） | 可发布 | m-api-create | productId=jp-1<br>productTitle=三通道商品 |
| web | Web 页面适配器（web） | 可发布 | m-web-product | - |
| cli | CLI 命令适配器（cli） | 可发布 | m-cli-audit | auditOutput=audit-ok |

| 变量 | 值 |
| --- | --- |
| productId | jp-1 |
| productTitle | 三通道商品 |
| auditOutput | audit-ok |

| ID | 类型 | 状态 | 检查项 | 详情 |
| --- | --- | --- | --- | --- |
| joint-api-web-cli-1 | deterministic | 通过 | API/Web/CLI 三通道均通过 | 通过，返回值：true |
| joint-api-web-cli-2 | deterministic | 通过 | 三通道提取变量贯通 | 通过，返回值：true |

### 联合场景：api-library — 可发布

- 耗时：129ms

| 通道 | 适配器 | 判定 | 场景 | 提取变量 |
| --- | --- | --- | --- | --- |
| api | API 接口适配器（api） | 可发布 | m-api-create-lib | productId=jp-2 |
| library | 库适配器（library） | 可发布 | m-library-suite | - |

| 变量 | 值 |
| --- | --- |
| productId | jp-2 |

| ID | 类型 | 状态 | 检查项 | 详情 |
| --- | --- | --- | --- | --- |
| joint-api-library-1 | deterministic | 通过 | API 与库通道均通过 | 通过，返回值：true |
| joint-api-library-2 | deterministic | 通过 | API 变量可被联合检查读取 | 通过，返回值：true |

## 场景详情

## 场景：s0-flicker — 需复核

- 耗时：5953ms
- 场景原因：
  - 视觉时序异常 4 项（高严重度 4 项）：区域 (1,1) 检测到周期性闪烁：约 1.2Hz，亮度幅度 47.9（第 28 帧最强）；区域 (3,1) 检测到周期性闪烁：约 1.2Hz，亮度幅度 47.9（第 28 帧最强）；区域 (6,1) 检测到周期性闪烁：约 1.2Hz，亮度幅度 47.9（第 28 帧最强）

### 检查项

| ID | 来源 | 类型 | 状态 | 检查项 | 详情 |
| --- | --- | --- | --- | --- | --- |
| c1 | check | deterministic | 通过 | 通用网页已渲染 | 通过，返回值：true |
| c2 | check | deterministic | 通过 | 无控制台 error | 未捕获控制台错误或未捕获异常 |
| c3 | check | vision | 通过 | 主按钮完整可见，没有重叠或缺块 | 视觉模型一致通过（provider-a=pass，provider-b=pass） |

### 视觉交叉投票

#### 多模型对照

| 检查项 | provider-a | provider-b | 合成结论 |
| --- | --- | --- | --- |
| c3 主按钮完整可见，没有重叠或缺块 | 通过（0.88） | 通过（0.88） | 通过 |

#### 合成说明

- c3：视觉模型一致通过（provider-a=pass，provider-b=pass）

#### 提供方调用

| 提供方 | 模型 | 状态 | 缓存 | 尝试 | 耗时 | tokens | 成本 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| provider-a | mock-a | ok | 否 | 1 | 4ms | 1000/200 | $0.001400 |
| provider-b | mock-b | ok | 否 | 1 | 4ms | 1000/200 | $0.001400 |

### 录屏与帧间检查

- 录屏：`scenes/flicker/video.webm`
- 关键帧：`scenes/flicker/keyframes/key-01.png`、`scenes/flicker/keyframes/key-02.png`
- 视觉时序：1 段时序采样共 230 帧（screencast 57.7fps）；发现 4 个时序异常（flicker 4），其中高严重度 4 个；采样覆盖 1~23.1Hz，声明上限 50Hz（完整覆盖需 ≥125fps）
  - [high] 区域 (1,1) 检测到周期性闪烁：约 1.2Hz，亮度幅度 47.9（第 28 帧最强）
  - [high] 区域 (3,1) 检测到周期性闪烁：约 1.2Hz，亮度幅度 47.9（第 28 帧最强）
  - [high] 区域 (6,1) 检测到周期性闪烁：约 1.2Hz，亮度幅度 47.9（第 28 帧最强）
  - [high] 区域 (8,1) 检测到周期性闪烁：约 1.2Hz，亮度幅度 47.9（第 28 帧最强）
- 时序数据：`scenes/flicker/timeline.json`
- 视频证据：1 个片段
  - clip-01：`scenes/flicker/evidence/clip-01.webm`（时序段 1 第 28 帧，视频 0.0s 起，时长 3.0s）对齐异常：flicker/high 第 28 帧（1.03s）
  - 多帧拼图：`scenes/flicker/evidence/contact-sheet.png`（第 1 格=时序段 1 第 28 帧 @1.03s）
- 视频证据数据：`scenes/flicker/evidence/clips.json`
- 时序模型观察：evaluated；仅作人工复核参考，不参与通过/失败判定、投票或退出码
  - provider-a/mock-a：拼图显示横幅区域存在周期性明暗变化（仅观察）
    - [medium] 拼图第 2~4 格横幅区域出现周期性明暗变化（banner）
  - provider-b/mock-b：拼图显示横幅区域存在周期性明暗变化（仅观察）
    - [medium] 拼图第 2~4 格横幅区域出现周期性明暗变化（banner）
- 时序观察数据：`scenes/flicker/temporal-vlm-advisory.json`

### 采集

- 控制台错误：0 条
- 未捕获异常：0 条
- 网络失败/异常响应：0 条

### 基线与差异

- 基线状态：approved（批准于 2026-12-07T08:41:38.879Z）
- 基线说明：已按配置自动批准基线（require_approval=false）
- 像素差异：0.000%（阈值 0.100%）
- 差异像素：0 / 921600，忽略像素：0

### 证据

- [基线截图](scenes/flicker/baseline.png)
- [当前截图](scenes/flicker/current.png)
- [差异图](scenes/flicker/diff.png)
- [截图](scenes/flicker/final.png)

### 动作序列

1. 打开 /?bug=flicker&hz=1.2 — 成功（58ms）
2. 等待 500ms — 成功（501ms）
3. 时序采样 4000ms（默认模式 默认fps） — 成功（4081ms）
4. 截图 final — 成功（259ms）

## 场景：s1-home — 可发布

- 耗时：858ms

### 检查项

| ID | 来源 | 类型 | 状态 | 检查项 | 详情 |
| --- | --- | --- | --- | --- | --- |
| c1 | check | deterministic | 通过 | 游戏页面已渲染 | 通过，返回值：true |
| c2 | check | probe | 通过 | 角色精灵可见 | 通过，返回值：true |
| c3 | check | deterministic | 通过 | 无控制台 error | 未捕获控制台错误或未捕获异常 |
| c4 | check | deterministic | 通过 | 无资源 404 | 未捕获网络失败或 4xx/5xx 响应 |
| g1 | check | probe | 通过 | 引擎探针：tiles.walkable[player.row]?.[player.col] === true | 通过，返回值：true |
| g2 | check | probe | 通过 | 引擎探针：player.col &lt; tiles.cols && player.row &lt; tiles.rows | 通过，返回值：true |

### 视觉交叉投票

（本场景没有视觉检查项）

### 引擎探针与 2D 游历

- 探针 `final`：页面探针，3 个字段：player、tiles、scene · 数据：`scenes/home/probes/final.json`
  - 预览：`{"player":{"col":2,"row":2,"moves":30,"visible":true},"tiles":{"cols":6,"rows":4,"walkable":[[true,false,true,true,true,true],[true,true,true,true,true,true],[true,true,true,false,true,true],[true,true,true,true,true,true]]},"scene":{"bug":"none"}}`
- 随机游历：完成 · 随机游历 30 步：访问 20 个可走瓦片（覆盖 90.9%）
  - 数据：`scenes/home/traverse-1.json`

### 采集

- 控制台错误：0 条
- 未捕获异常：0 条
- 网络失败/异常响应：0 条

### 基线与差异

- 基线状态：approved（批准于 2026-12-10T13:36:55.735Z）
- 基线说明：已按配置自动批准基线（require_approval=false）
- 像素差异：0.000%（阈值 0.100%）
- 差异像素：0 / 921600，忽略像素：0

### 证据

- [基线截图](scenes/home/baseline.png)
- [当前截图](scenes/home/current.png)
- [差异图](scenes/home/diff.png)
- [截图](scenes/home/final.png)

### 动作序列

1. 打开 / — 成功（44ms）
2. 等待 200ms — 成功（208ms）
3. 2D 网格随机游历 30 步 — 成功（168ms）
4. 采集引擎探针 final — 成功（3ms）
5. 截图 final — 成功（241ms）

## 场景：s2-jitter — 需复核

- 耗时：2709ms
- 场景原因：
  - 探针序列异常 2 项（高严重度 1 项）：探针字段 lighting.intensity 相邻采样最大变化 0.12 超过阈值 0.05（第 3 次采样最剧，共 21 次采样）；探针字段 shadows.opacity 相邻采样最大变化 0.024 超过阈值 0.02（第 3 次采样最剧，共 21 次采样）

### 检查项

| ID | 来源 | 类型 | 状态 | 检查项 | 详情 |
| --- | --- | --- | --- | --- | --- |
| c1 | check | deterministic | 通过 | 光照演示页已渲染 | 通过，返回值：true |
| c2 | check | deterministic | 通过 | 无控制台 error | 未捕获控制台错误或未捕获异常 |
| c3 | check | deterministic | 通过 | 无资源 404 | 未捕获网络失败或 4xx/5xx 响应 |
| g1 | check | probe | 通过 | 引擎探针：lighting.intensity > 0.5 | 通过，返回值：true |

### 视觉交叉投票

（本场景没有视觉检查项）

### 录屏与帧间检查

- 探针序列：1 段探针序列共 21 次采样（2 条路径）；发现 2 个参数异常（param_jitter 2），其中高严重度 1 个
  - [high] 探针字段 lighting.intensity 相邻采样最大变化 0.12 超过阈值 0.05（第 3 次采样最剧，共 21 次采样）
  - [medium] 探针字段 shadows.opacity 相邻采样最大变化 0.024 超过阈值 0.02（第 3 次采样最剧，共 21 次采样）
- 序列数据：`scenes/jitter/probe-series.json`

### 采集

- 控制台错误：0 条
- 未捕获异常：0 条
- 网络失败/异常响应：0 条

### 基线与差异

- 基线状态：approved（批准于 2026-12-07T08:41:07.070Z）
- 基线说明：已按配置自动批准基线（require_approval=false）
- 像素差异：0.000%（阈值 0.100%）
- 差异像素：0 / 921600，忽略像素：0

### 证据

- [基线截图](scenes/jitter/baseline.png)
- [当前截图](scenes/jitter/current.png)
- [差异图](scenes/jitter/diff.png)
- [截图](scenes/jitter/final.png)

### 动作序列

1. 打开 /?bug=jitter — 成功（39ms）
2. 等待 300ms — 成功（307ms）
3. 探针数值序列 2000ms / 间隔 100ms（2 条路径） — 成功（2010ms）
4. 截图 final — 成功（201ms）

## 场景：s3-home — 可发布

- 耗时：1789ms

### 检查项

| ID | 来源 | 类型 | 状态 | 检查项 | 详情 |
| --- | --- | --- | --- | --- | --- |
| c1 | check | deterministic | 通过 | 页面已渲染 | 通过，返回值：true |
| c2 | check | deterministic | 通过 | 无控制台 error | 未捕获控制台错误或未捕获异常 |
| c3 | check | deterministic | 通过 | 无资源 404 | 未捕获网络失败或 4xx/5xx 响应 |

### 视觉交叉投票

（本场景没有视觉检查项）

### 录屏与帧间检查

- 帧间：1 组采样共 4 帧；未发现帧间异常
  - 帧 1：`scenes/home/temporal/sample-1/frame-01.png`（+175ms）
  - 帧 2：`scenes/home/temporal/sample-1/frame-02.png`（+309ms）
  - 帧 3：`scenes/home/temporal/sample-1/frame-03.png`（+434ms）
  - 帧 4：`scenes/home/temporal/sample-1/frame-04.png`（+598ms）
- 帧间数据：`scenes/home/temporal.json`

### 采集

- 控制台错误：0 条
- 未捕获异常：0 条
- 网络失败/异常响应：0 条

### 基线与差异

- 基线状态：approved（批准于 2026-12-10T13:35:45.161Z）
- 基线说明：已按配置自动批准基线（require_approval=false）
- 像素差异：0.000%（阈值 0.100%）
- 差异像素：0 / 921600，忽略像素：0

### 证据

- [基线截图](scenes/home/baseline.png)
- [当前截图](scenes/home/current.png)
- [差异图](scenes/home/diff.png)
- [截图](scenes/home/shot.png)

### 动作序列

1. 打开 / — 成功（100ms）
2. 等待 400ms — 成功（401ms）
3. 采样 4 帧（间隔 150ms） — 成功（740ms）
4. 等待 100ms — 成功（116ms）
5. 截图 shot — 成功（212ms）

## 场景：s4-replay-race — 需复核

- 耗时：1848ms
- 场景原因：
  - 重放一致性异常 8 项（高严重度 8 项）：第 1 帧与第 1 次重放不一致：10/60 个块亮度差超过 2（占 16.7%，最大块差 10）；第 3 帧与第 1 次重放不一致：10/60 个块亮度差超过 2（占 16.7%，最大块差 7）；第 5 帧与第 1 次重放不一致：10/60 个块亮度差超过 2（占 16.7%，最大块差 5）

### 检查项

| ID | 来源 | 类型 | 状态 | 检查项 | 详情 |
| --- | --- | --- | --- | --- | --- |
| c1 | check | deterministic | 通过 | 视觉演示页已渲染 | 通过，返回值：true |
| c2 | check | deterministic | 通过 | 无控制台 error | 未捕获控制台错误或未捕获异常 |

### 视觉交叉投票

（本场景没有视觉检查项）

### 录屏与帧间检查

- 重放一致性：3 次重放各 120 帧（60fps，种子 42）；发现 177 帧重放不一致（最大差异占比 16.7%），其中高严重度 8 帧
  - [high] 第 1 帧与第 1 次重放不一致：10/60 个块亮度差超过 2（占 16.7%，最大块差 10）
  - [high] 第 3 帧与第 1 次重放不一致：10/60 个块亮度差超过 2（占 16.7%，最大块差 7）
  - [high] 第 5 帧与第 1 次重放不一致：10/60 个块亮度差超过 2（占 16.7%，最大块差 5）
  - [high] 第 6 帧与第 1 次重放不一致：10/60 个块亮度差超过 2（占 16.7%，最大块差 5）
  - [high] 第 7 帧与第 1 次重放不一致：10/60 个块亮度差超过 2（占 16.7%，最大块差 3）
  - [high] 第 9 帧与第 1 次重放不一致：10/60 个块亮度差超过 2（占 16.7%，最大块差 13）
  - [high] 第 10 帧与第 1 次重放不一致：10/60 个块亮度差超过 2（占 16.7%，最大块差 10）
  - [high] 第 13 帧与第 1 次重放不一致：10/60 个块亮度差超过 2（占 16.7%，最大块差 12）
- 重放数据：`scenes/replay-race/replay.json`

### 采集

- 控制台错误：0 条
- 未捕获异常：0 条
- 网络失败/异常响应：0 条

### 基线与差异

- 基线状态：approved（批准于 2026-12-07T11:52:33.708Z）
- 基线说明：已按配置自动批准基线（require_approval=false）
- 像素差异：0.000%（阈值 0.100%）
- 差异像素：0 / 921600，忽略像素：0

### 证据

- [基线截图](scenes/replay-race/baseline.png)
- [当前截图](scenes/replay-race/current.png)
- [差异图](scenes/replay-race/diff.png)
- [截图](scenes/replay-race/final.png)

### 动作序列

1. 打开 /?bug=race — 成功（61ms）
2. 等待 500ms — 成功（516ms）
3. 重放一致性检验 3 次 × 120 帧（60fps，种子 42） — 成功（861ms）
4. 截图 final — 成功（212ms）

## 场景：s5-scripted-wrong-window — 需复核

- 耗时：2139ms
- 场景原因：
  - 剧本断言异常 4 项（高严重度 4 项）：剧本期望未出现：块 (7,3) 第 140–170 帧应变暗 ≥15，窗口内最大偏差 0（第 140 帧）；剧本窗口外出现变化：块 (7,3) 第 60 帧偏差 23.42（应只出现在第 140–170 帧）；剧本期望未出现：块 (1,1) 第 60–120 帧应变暗 ≥15，窗口内最大偏差 0（第 60 帧）

### 检查项

| ID | 来源 | 类型 | 状态 | 检查项 | 详情 |
| --- | --- | --- | --- | --- | --- |
| c1 | check | deterministic | 通过 | 视觉演示页已渲染 | 通过，返回值：true |
| c2 | check | deterministic | 通过 | 无控制台 error | 未捕获控制台错误或未捕获异常 |

### 视觉交叉投票

（本场景没有视觉检查项）

### 录屏与帧间检查

- 剧本断言：1 段剧本各 180 帧（60fps）断言 3 项：不符 3 项（高 4 项）
  - [fail] 块 (7,3) 第 140–170 帧应变暗 ≥15：窗口内最大偏差 0（第 140 帧）；未达到 15；窗口外第 60 帧偏差 23.42 超过 15
  - [fail] 块 (1,1) 第 60–120 帧应变暗 ≥15：窗口内最大偏差 0（第 60 帧）；未达到 15
  - [fail] 第 90 帧探针 shadow.active 应等于 0±0：实测 1（偏差 1）
  - [high] 剧本期望未出现：块 (7,3) 第 140–170 帧应变暗 ≥15，窗口内最大偏差 0（第 140 帧）
  - [high] 剧本窗口外出现变化：块 (7,3) 第 60 帧偏差 23.42（应只出现在第 140–170 帧）
  - [high] 剧本期望未出现：块 (1,1) 第 60–120 帧应变暗 ≥15，窗口内最大偏差 0（第 60 帧）
  - [high] 剧本探针不符：第 90 帧 shadow.active 期望 0±0，实测 1
- 剧本数据：`scenes/scripted-wrong-window/scripted.json`

### 采集

- 控制台错误：0 条
- 未捕获异常：0 条
- 网络失败/异常响应：0 条

### 基线与差异

- 基线状态：approved（批准于 2026-12-07T11:53:14.694Z）
- 基线说明：已按配置自动批准基线（require_approval=false）
- 像素差异：0.000%（阈值 0.100%）
- 差异像素：0 / 921600，忽略像素：0

### 证据

- [基线截图](scenes/scripted-wrong-window/baseline.png)
- [当前截图](scenes/scripted-wrong-window/current.png)
- [差异图](scenes/scripted-wrong-window/diff.png)
- [截图](scenes/scripted-wrong-window/final.png)

### 动作序列

1. 打开 /?bug=script — 成功（74ms）
2. 等待 500ms — 成功（507ms）
3. 剧本断言 3 项（180 帧 60fps） — 成功（404ms）
4. 截图 final — 成功（964ms）

## 场景：s6-保存流程 — 可发布

- 耗时：10834ms

### 检查项

| ID | 来源 | 类型 | 状态 | 检查项 | 详情 |
| --- | --- | --- | --- | --- | --- |
| c1 | check | deterministic | 通过 | 保存按钮存在且启用 | 通过，返回值：true |
| c2 | check | deterministic | 通过 | 按钮控件不少于两个 | 通过，返回值：true |
| c3 | check | deterministic | 通过 | 窗口尺寸符合预期 | 通过，返回值：true |
| c4 | check | deterministic | 通过 | 进程存活且响应 | 通过，返回值：true |
| c5 | check | deterministic | 通过 | 保存日志写入且无错误 | 通过，返回值：true |
| c6 | check | subjective | 人工 | 表单排版与文案符合产品审美 | 主观项，仅列入人工复核，不参与自动结论 |

### 视觉交叉投票

（本场景没有视觉检查项）

### 桌面窗口与控件树

- 窗口：火眼桌面验收演示 · 类名 WindowsForms10.Window.8.app.0.ff8f3d_r10_ad1 · 位置 40,40 · 尺寸 640x430
- 进程：powershell（PID 15792）· 响应：是 · 存活：是
- 快照文件：`scenes/保存流程/desktop.json`

| # | 控件名称 | 类型 | 启用 | 可见 | 边界 | 模式 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 火眼桌面验收演示 | Text | 是 | 是 | 80,95 560x34 | - |
| 2 | 项目名称 | Text | 是 | 是 | 80,155 100x26 | - |
| 3 | nameBox | Edit | 是 | 是 | 188,153 330x24 | ValuePatternIdentifiers.Pattern、TextPatternIdentifiers.Pattern |
| 4 | saveButton | Button | 是 | 是 | 188,201 120x36 | InvokePatternIdentifiers.Pattern |
| 5 | errorButton | Button | 是 | 是 | 322,201 120x36 | InvokePatternIdentifiers.Pattern |
| 6 | statusLabel | Text | 是 | 是 | 80,259 520x28 | - |
| 7 | 日志文件：&lt;workspace&gt;\.tmp\acceptance-desktop-game3d\desktop\demo.log | Text | 是 | 是 | 80,371 560x24 | - |
| 8 | 火眼桌面验收演示 | TitleBar | 是 | 是 | 48,48 624x23 | - |
| 9 | 系统菜单栏 | MenuBar | 是 | 是 | 48,48 22x22 | - |
| 10 | 系统 | MenuItem | 是 | 是 | 48,48 22x22 | ExpandCollapsePatternIdentifiers.Pattern |
| 11 | 最小化 | Button | 是 | 是 | 533,41 47x30 | InvokePatternIdentifiers.Pattern |
| 12 | 最大化 | Button | 否 | 是 | 580,41 46x30 | InvokePatternIdentifiers.Pattern |
| 13 | 关闭 | Button | 是 | 是 | 626,41 47x30 | InvokePatternIdentifiers.Pattern |

#### 日志
- demo.log：10 字符

### 采集

- 窗口：火眼桌面验收演示（640x430，可用）
- 进程：powershell（PID 15792）· 存活且响应
- 控件：13 个
- 日志：1 个文件
- 快照：`scenes/保存流程/desktop.json`

### 基线与差异

- 基线状态：approved（批准于 2026-12-14T10:46:06.314Z）
- 像素差异：0.477%（阈值 0.500%）
- 差异像素：1313 / 275200，忽略像素：0

### 证据

- [基线截图](scenes/保存流程/baseline.png)
- [当前截图](scenes/保存流程/current.png)
- [差异图](scenes/保存流程/diff.png)
- [截图](scenes/保存流程/initial.png)
- [截图](scenes/保存流程/saved.png)
- [截图](scenes/保存流程/final.png)

### 动作序列

1. fill 控件 nameBox（value） — 成功（2464ms）
2. click 控件 saveButton（invoke） — 成功（2316ms）
3. wait 400ms — 成功（409ms）
4. screenshot saved — 成功（1853ms）

## 场景：s7-hil-recovery — 阻断

- 耗时：911ms
- 场景原因：
  - 协议/指标/确定性检查失败 4 项：掉电与回滚前后四帧全部通过（失败，返回值：false）；掉电与固件回滚两次 HIL 控制全部成功（失败，返回值：false）；帧 #4「after-rollback」符合协议与时限预期（响应 JSON 与预期不一致：预期 {"ok":true,"version":"9.9.9"}，实际 {"ok":true,"version":"0.9.0"}）

### 检查项

| ID | 来源 | 类型 | 状态 | 检查项 | 详情 |
| --- | --- | --- | --- | --- | --- |
| c1 | check | protocol | 失败 | 掉电与回滚前后四帧全部通过 | 失败，返回值：false |
| c2 | check | protocol | 失败 | 掉电与固件回滚两次 HIL 控制全部成功 | 失败，返回值：false |
| c3 | check | protocol | 通过 | RTT 时序统计覆盖四帧并捕捉慢帧抖动 | 通过，返回值：true |
| c4 | check | deterministic | 通过 | 设备日志记录回滚后的固件版本 | 通过，返回值：true |
| auto-embedded-1-frame | action | protocol | 通过 | 帧 #1「before」符合协议与时限预期 | status=ok，rtt=2ms |
| auto-embedded-2-frame | action | protocol | 通过 | 帧 #2「slow-probe」符合协议与时限预期 | status=ok，rtt=307ms |
| auto-embedded-3-frame | action | protocol | 通过 | 帧 #3「after-power」符合协议与时限预期 | status=ok，rtt=2ms |
| auto-embedded-4-frame | action | protocol | 失败 | 帧 #4「after-rollback」符合协议与时限预期 | 响应 JSON 与预期不一致：预期 {"ok":true,"version":"9.9.9"}，实际 {"ok":true,"version":"0.9.0"} |
| auto-embedded-hil-3-power-cycle | action | protocol | 通过 | HIL 掉电「power-cycle」执行成功 | status=ok，http=200，455ms |
| auto-embedded-hil-4-rollback | action | protocol | 失败 | HIL 固件「rollback」执行成功 | 响应 JSON 与预期不一致：预期 {"ok":true,"version":"9.9.9"}，实际 {"ok":true,"version":"0.9.0"} |
| auto-embedded-hil-actions | action | protocol | 通过 | HIL 场景至少执行一次掉电或固件控制 | hil_actions=2 |
| auto-embedded-hil-evidence | action | protocol | 通过 | HIL 控制后至少有一个成功的设备验证帧 | verified_frames=1 |
| auto-embedded-timing | action | protocol | 通过 | HIL 帧往返时序可统计 | count=4，min=2ms，p50=2ms，p95=307ms，max=307ms，jitter=305ms |

### 视觉交叉投票

（本场景没有视觉检查项）

### 采集

（该适配器不采集浏览器控制台与网络，协议/指标结果见场景检查项与适配器证据）

### 基线与差异

- 截图基线与像素差异：不适用（embedded 适配器不采集截图）

### 证据

（无截图证据）

### 动作序列

1. frame {"cmd":"version"} — 成功（6ms）
2. frame {"cmd":"slow"} — 成功（311ms）
3. HIL 掉电 300ms — 成功（459ms）
4. HIL 固件 rollback 0.9.0 — 失败（119ms） — 响应 JSON 与预期不一致：预期 {"ok":true,"version":"9.9.9"}，实际 {"ok":true,"version":"0.9.0"}

## 场景：s8-buggy-suite — 阻断

- 耗时：114ms
- 场景原因：
  - 协议/指标/确定性检查失败 2 项：测试报告失败数为 0（失败，返回值：false）；库运行「buggy」退出码为 0（exitCode=1，耗时 104ms）

### 检查项

| ID | 来源 | 类型 | 状态 | 检查项 | 详情 |
| --- | --- | --- | --- | --- | --- |
| c1 | check | protocol | 失败 | 测试报告失败数为 0 | 失败，返回值：false |
| c2 | check | metric | 通过 | 基准吞吐不低于 10000 ops/s | 通过，返回值：true |
| auto-library-1-exit | action | deterministic | 失败 | 库运行「buggy」退出码为 0 | exitCode=1，耗时 104ms |
| auto-library-1-report | action | protocol | 通过 | 库运行「buggy」测试报告可解析 | 已读取并解析 JSON 报告 |

### 视觉交叉投票

（本场景没有视觉检查项）

### 采集

（该适配器不采集浏览器控制台与网络，协议/指标结果见场景检查项与适配器证据）

### 基线与差异

- 截图基线与像素差异：不适用（library 适配器不采集截图）

### 证据

（无截图证据）

### 动作序列

1. library_run （默认测试命令） — 成功（108ms）

## 场景：s9-fast-load — 需复核

- 耗时：769ms
- 场景原因：
  - 压测「fast」性能回退：p95 1ms → 33ms（+3200%，容差 20%）；p99 1ms → 34ms（+3300%，容差 20%）（容差 20%，最小增量 10ms）

### 检查项

| ID | 来源 | 类型 | 状态 | 检查项 | 详情 |
| --- | --- | --- | --- | --- | --- |
| c1 | check | metric | 通过 | 错误率为 0 | 通过，返回值：true |
| c2 | check | metric | 通过 | p95 低于 500ms | 通过，返回值：true |
| auto-perf-1-alive | action | metric | 通过 | 压测「fast」至少有一个成功请求 | total=60，success=60，failure=0 |

### 视觉交叉投票

（本场景没有视觉检查项）

### 采集

（该适配器不采集浏览器控制台与网络，协议/指标结果见场景检查项与适配器证据）

### 基线与差异

- 截图基线与像素差异：不适用（perf 适配器不采集截图）

### 证据

（无截图证据）

### 动作序列

1. load 默认方法 /slow — 成功（754ms）

## 场景：s10-page — 需复核

- 耗时：371ms
- 场景原因：
  - 首次运行，已生成候选基线；确认截图无误后执行：eyeguard approve p3m-baseline-20261207-163848-05c031931cc8db15904e6068f6a44430 page

### 检查项

| ID | 来源 | 类型 | 状态 | 检查项 | 详情 |
| --- | --- | --- | --- | --- | --- |
| c1 | check | deterministic | 通过 | 页面标题正确 | 通过，返回值：true |

### 视觉交叉投票

（本场景没有视觉检查项）

### 采集

- 控制台错误：0 条
- 未捕获异常：0 条
- 网络失败/异常响应：0 条

### 基线与差异

- 基线状态：candidate
- 基线说明：首次运行，已生成候选基线；确认截图无误后执行：eyeguard approve p3m-baseline-20261207-163848-05c031931cc8db15904e6068f6a44430 page
- 差异比对：no_baseline

### 证据

- [当前截图](scenes/page/current.png)
- [截图](scenes/page/page.png)

### 动作序列

1. 打开 / — 成功（53ms）
2. 等待 100ms — 成功（103ms）
3. 截图 page — 成功（202ms）

## 场景：s11-console-error — 阻断

- 耗时：1267ms
- 场景原因：
  - 确定性检查失败 1 项：无控制台 error（1 条控制台错误/未捕获异常：[demo] 这是一条故意触发的控制台错误）
  - 控制台错误/未捕获异常 1 条
  - 首次运行，已生成候选基线；确认截图无误后执行：eyeguard approve acceptance-20261213-102027-eda4f8c41300048f975d8ab6df4edbea console-error

### 检查项

| ID | 来源 | 类型 | 状态 | 检查项 | 详情 |
| --- | --- | --- | --- | --- | --- |
| c1 | check | deterministic | 失败 | 无控制台 error | 1 条控制台错误/未捕获异常：[demo] 这是一条故意触发的控制台错误 |

### 视觉交叉投票

（本场景没有视觉检查项）

### 采集

- 控制台错误：1 条
- 未捕获异常：0 条
- 网络失败/异常响应：0 条
  - 控制台：[demo] 这是一条故意触发的控制台错误

### 基线与差异

- 基线状态：candidate
- 基线说明：首次运行，已生成候选基线；确认截图无误后执行：eyeguard approve acceptance-20261213-102027-eda4f8c41300048f975d8ab6df4edbea console-error
- 差异比对：no_baseline

### 证据

- [当前截图](scenes/console-error/current.png)
- [截图](scenes/console-error/console-error.png)

### 动作序列

1. 打开 /?console=1 — 成功（175ms）
2. 等待 800ms — 成功（802ms）
3. 截图 console-error — 成功（275ms）

## 场景：s12-home — 需复核

- 耗时：661ms
- 场景原因：
  - 界面评审没有截图证据：本场景没有截图，界面评审无法执行
  - 未采集截图，无法建立或比对基线
  - 本场景没有截图，无法进行基线比对

### 检查项

| ID | 来源 | 类型 | 状态 | 检查项 | 详情 |
| --- | --- | --- | --- | --- | --- |
| c1 | check | deterministic | 通过 | 页面已渲染 | 通过，返回值：true |
| c2 | check | deterministic | 通过 | 无控制台 error | 未捕获控制台错误或未捕获异常 |
| c3 | check | deterministic | 通过 | 无资源 404 | 未捕获网络失败或 4xx/5xx 响应 |

### 视觉交叉投票

（本场景没有视觉检查项）

### 布局与美观评审

- 状态：无截图（本场景没有截图，界面评审无法执行）
- 规则层评分：5 / 5 · 规则问题 0 项
- 结论上限：界面评审低分与模型分歧只进入需复核，不直接阻断发布

### 采集

- 控制台错误：0 条
- 未捕获异常：0 条
- 网络失败/异常响应：0 条

### 基线与差异

- 基线状态：missing
- 基线说明：未采集截图，无法建立或比对基线
- 差异比对：no_screenshot（未采集截图）

### 证据

（无截图证据）

### 动作序列

1. 打开 / — 成功（98ms）
2. 等待 500ms — 成功（519ms）

---

适配器范围：统一门禁内核 + Web / API / CLI / 2D 游戏 / 3D 游戏 / 桌面 / 库 / 性能 / 嵌入式适配器。Web 与游戏走浏览器与视觉链路；API / CLI / 库 / 性能 / 嵌入式不启动浏览器，以协议、指标、请求与执行产物取证；桌面走 Windows UI Automation。视觉、控制台、截图类检查在不适用时标记为不适用。

可发布 = 确定性/协议/指标检查全过 + Web 无控制台/网络错误 + 基线已批准且差异未超阈值 + 视觉一致通过 + 界面评审无中高严重度问题且评分不冲突 + 录屏成功且无帧间异常 + 覆盖率达标 + 风险预算内 + 探索无确定性异常、无自主发现 + 因果假设无有据项；需复核 = 基线候选、差异超阈值、视觉冲突/unknown、界面评审低分或评分冲突、录屏失败、帧间异常、比对异常、自主发现异常、混沌发现、混沌预算耗尽或执行异常、探索预算耗尽或未完成、跨系统因果假设有据或生成异常；阻断 = 断言失败、协议/指标失败、请求/执行动作失败、Web 控制台/网络错误、未编译检查项、视觉一致高严重度失败、探索确定性异常/不变式失败、Bug 历史索引写入失败、覆盖率不达标、风险预算熔断、运行失败。
Bug 历史中的「未再出现」只表示该次探索已完成且未复现，不等于已修复；EyeGuard 不会自动把历史 Bug 标记为已修复。
跨项目策略迁移只注入聚合后的语义提示，不包含 selector、URL、截图、输入值或原始控件文本；提示不改变三态结论，selector 仍必须来自当前页面快照。
跨系统因果假设由模型生成、经证据编号与接缝系统校验；「有据」只代表引用了失败证据，仍需人工确认因果链，EyeGuard 不自动归因。
基线漂移提示只说明最近连续运行接近阈值：watch 级仅提示治理，连续次数达到 baseline.drift_alert_runs 的 alert 级会把场景升级为需复核；批准前可用 approve --dry-run 查看基线影响分析。
