# 火眼验收报告：adapters-cli

**结论：可发布**

- 运行 ID：`adapters-cli-20261213-094425-f502be9b2ebdfa57267185f1074c4867`
- 开始时间：2026-12-13T01:44:25.779Z
- 结束时间：2026-12-13T01:44:26.509Z
- 适配器：CLI 命令适配器（cli）· 成熟度：稳定（stable）· 判定可靠性：中
  - 可靠性说明：退出码与文件哈希：高
  - 可靠性说明：stdout/stderr 文本断言：中（格式与本地化易变）
  - 可靠性说明：环境相关行为（PATH、时区、权限）：中低
  - 人工介入点：包含删除/覆盖/部署等副作用的命令需人工确认执行环境
  - 人工介入点：stdout/stderr 文本变化需人工判断是兼容性缺陷还是预期调整
  - 人工介入点：未声明路径的文件系统副作用需人工确认
- 配置快照：`config.snapshot.yaml`
- 环境：Node v24.22.3 · win32-x64 · none · 1280x720

## 汇总

- 场景：2（通过 2 / 需复核 0 / 阻断 0）
- 确定性失败：0
- 协议/指标检查：协议 3（失败 0）/ 指标 2（失败 0）
- CLI 执行：6 次（失败 0）
- 适配器差异：6 项（有变化 0 / 新增 0 / 移除 0 / 无参考 6）
- 控制台错误：0
- 网络失败：0
- 未编译检查项：0
- unknown：0
- 差异超阈值场景：0
- 视觉检查：0（通过 0 / 失败 0 / 未知 0 / 冲突 0）
- 视觉提供方调用：0（错误 0 / 缓存命中 0）
- 视觉成本：未配置单价（tokens 0/0）
- 待人工主观项：0

## 人工复核归因

- 复核率：0/2 个单元（0.000%）· 阻断 0 · 通过 2
- 边界：归因统计只基于本次运行内的原因文本与场景证据；不推断业务语义，也不替代人工判断。未归因原因必须保持可见，不得静默丢弃。

## 覆盖率与风险预算

- 覆盖率门禁：未配置（仅记录）
  - 说明：覆盖率门禁未配置 required_scenes / required_check_types / required_states，本次不检查覆盖门槛
- 风险预算：未配置上限（仅统计）
  - 确定性失败 0 / unknown 0 / 视觉冲突 0

## 零静默覆盖

- 条目：信息 2 · 需复核 0 · 阻断 0 · 材料性影响：none · 静默通过风险：否
  - [info] coverage.requirements（threshold_missing）：未配置覆盖率门禁必需场景/检查类型/状态（仅记录，不检查覆盖门禁）
  - [info] risk.limits（threshold_missing）：未配置风险预算上限（仅统计，不执行熔断）
- 边界：零静默视图只汇总运行结果与产物中已记录或可推导的降级、跳过、失败、部分丢弃、采样不足、未配置阈值与模型输出异常；材料性降级（needs_review/blocked）会把原本的 pass 显式升级并写入原因，不静默通过；信息级条目仅说明可选能力未启用或显式配置跳过，不改变三态。未记录在运行结果中的异常无法被事后推导，本视图不证明不存在未观测故障。

## 适配器差异（对比上次运行）

- 参考运行：无（首次运行或没有同项目同类型记录）
- 汇总：6 项 · 相同 0 · 有变化 0 · 新增 0 · 移除 0 · 无参考 6 · 读取失败 0
- 结论影响：无；差异报告只用于人工复核，不改变三态门禁。
- 数据：`adapter-diffs.json`

| 类型 | 场景 | 名称 | 状态 | 变化数 | 当前证据 |
| --- | --- | --- | --- | --- | --- |
| CLI | task-lifecycle | reset | 无参考 | 0 | `scenes/task-lifecycle/execs/01-reset.json` |
| CLI | task-lifecycle | add | 无参考 | 0 | `scenes/task-lifecycle/execs/02-add.json` |
| CLI | task-lifecycle | list | 无参考 | 0 | `scenes/task-lifecycle/execs/03-list.json` |
| CLI | task-lifecycle | done | 无参考 | 0 | `scenes/task-lifecycle/execs/04-done.json` |
| CLI | task-lifecycle | done-again | 无参考 | 0 | `scenes/task-lifecycle/execs/05-done-again.json` |
| CLI | failure-contract | unknown | 无参考 | 0 | `scenes/failure-contract/execs/01-unknown.json` |

## 场景详情

## 场景：task-lifecycle — 可发布

- 耗时：598ms

### 检查项

| ID | 来源 | 类型 | 状态 | 检查项 | 详情 |
| --- | --- | --- | --- | --- | --- |
| c1 | check | deterministic | 通过 | reset/add/done 全部退出码 0 | 通过，返回值：true |
| c2 | check | protocol | 通过 | add 与 done 都写入任务文件 | 通过，返回值：true |
| c3 | check | protocol | 通过 | 重复完成任务不产生文件变更 | 通过，返回值：true |
| c4 | check | deterministic | 通过 | 列表在完成前显示 1 个待办 | 通过，返回值：true |
| c5 | check | deterministic | 通过 | 任务文件记录标题与完成状态 | 通过，返回值：true |
| c6 | check | metric | 通过 | 单次命令耗时低于 10 秒 | 通过，返回值：true |

### 采集

（该适配器不采集浏览器控制台与网络，协议/指标结果见场景检查项与适配器证据）

### 基线与差异

- 截图基线与像素差异：不适用（cli 适配器不采集截图）

### 请求/执行证据

#### CLI 执行序列

| # | 名称 | 命令 | 退出码 | 耗时 | 变更文件 | 数据 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | reset | node tools/task-cli.mjs reset | 0 | 122ms | - | `scenes/task-lifecycle/execs/01-reset.json` |
| 2 | add | node tools/task-cli.mjs add write-acceptance-report | 0 | 125ms | data/tasks.json | `scenes/task-lifecycle/execs/02-add.json` |
| 3 | list | node tools/task-cli.mjs list | 0 | 110ms | - | `scenes/task-lifecycle/execs/03-list.json` |
| 4 | done | node tools/task-cli.mjs done 1 | 0 | 109ms | data/tasks.json | `scenes/task-lifecycle/execs/04-done.json` |
| 5 | done-again | node tools/task-cli.mjs done 1 | 0 | 104ms | - | `scenes/task-lifecycle/execs/05-done-again.json` |


### 动作序列

1. exec node tools/task-cli.mjs reset — 成功（126ms）
2. exec node tools/task-cli.mjs add write-acceptance-report — 成功（128ms）
3. exec node tools/task-cli.mjs list — 成功（111ms）
4. exec node tools/task-cli.mjs done 1 — 成功（111ms）
5. exec node tools/task-cli.mjs done 1 — 成功（105ms）

## 场景：failure-contract — 可发布

- 耗时：114ms

### 检查项

| ID | 来源 | 类型 | 状态 | 检查项 | 详情 |
| --- | --- | --- | --- | --- | --- |
| c1 | check | deterministic | 通过 | 未知命令退出码 2 且错误信息明确 | 通过，返回值：true |
| c2 | check | protocol | 通过 | 失败命令不产生文件变更 | 通过，返回值：true |
| c3 | check | metric | 通过 | 失败路径快速返回 | 通过，返回值：true |

### 采集

（该适配器不采集浏览器控制台与网络，协议/指标结果见场景检查项与适配器证据）

### 基线与差异

- 截图基线与像素差异：不适用（cli 适配器不采集截图）

### 请求/执行证据

#### CLI 执行序列

| # | 名称 | 命令 | 退出码 | 耗时 | 变更文件 | 数据 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | unknown | node tools/task-cli.mjs fail | 2 | 103ms | - | `scenes/failure-contract/execs/01-unknown.json` |


### 动作序列

1. exec node tools/task-cli.mjs fail — 成功（106ms）

---

适配器范围：统一门禁内核 + Web / API / CLI / 2D 游戏 / 3D 游戏 / 桌面 / 库 / 性能 / 嵌入式适配器。Web 与游戏走浏览器与视觉链路；API / CLI / 库 / 性能 / 嵌入式不启动浏览器，以协议、指标、请求与执行产物取证；桌面走 Windows UI Automation。视觉、控制台、截图类检查在不适用时标记为不适用。

可发布 = 确定性/协议/指标检查全过 + Web 无控制台/网络错误 + 基线已批准且差异未超阈值 + 视觉一致通过 + 界面评审无中高严重度问题且评分不冲突 + 录屏成功且无帧间异常 + 覆盖率达标 + 风险预算内 + 探索无确定性异常、无自主发现 + 因果假设无有据项；需复核 = 基线候选、差异超阈值、视觉冲突/unknown、界面评审低分或评分冲突、录屏失败、帧间异常、比对异常、自主发现异常、混沌发现、混沌预算耗尽或执行异常、探索预算耗尽或未完成、跨系统因果假设有据或生成异常；阻断 = 断言失败、协议/指标失败、请求/执行动作失败、Web 控制台/网络错误、未编译检查项、视觉一致高严重度失败、探索确定性异常/不变式失败、Bug 历史索引写入失败、覆盖率不达标、风险预算熔断、运行失败。
Bug 历史中的「未再出现」只表示该次探索已完成且未复现，不等于已修复；EyeGuard 不会自动把历史 Bug 标记为已修复。
跨项目策略迁移只注入聚合后的语义提示，不包含 selector、URL、截图、输入值或原始控件文本；提示不改变三态结论，selector 仍必须来自当前页面快照。
跨系统因果假设由模型生成、经证据编号与接缝系统校验；「有据」只代表引用了失败证据，仍需人工确认因果链，EyeGuard 不自动归因。
基线漂移提示只说明最近连续运行接近阈值：watch 级仅提示治理，连续次数达到 baseline.drift_alert_runs 的 alert 级会把场景升级为需复核；批准前可用 approve --dry-run 查看基线影响分析。
