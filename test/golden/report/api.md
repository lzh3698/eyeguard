# 火眼验收报告：adapters-api-metamorphic

**结论：可发布**

- 运行 ID：`adapters-api-metamorphic-20261213-094416-630cbf398b5f48976a4379f15affd648`
- 开始时间：2026-12-13T01:44:16.743Z
- 结束时间：2026-12-13T01:44:17.260Z
- 适配器：API 接口适配器（api）· 成熟度：稳定（stable）· 判定可靠性：高
  - 可靠性说明：HTTP 状态码、响应结构、请求序列：高
  - 可靠性说明：延迟指标：中（受本机与网络环境影响）
  - 可靠性说明：业务语义正确性：低（只能验证协议契约，需人工）
  - 人工介入点：401/403 与鉴权失败需人工判断是环境问题还是缺陷
  - 人工介入点：写操作（POST/PUT/PATCH/DELETE）触碰真实数据前需人工确认测试环境
  - 人工介入点：状态码与业务语义的映射、延迟阈值需人工设定
- 配置快照：`config.snapshot.yaml`
- 环境：Node v24.22.3 · win32-x64 · none · 1280x720

## 汇总

- 场景：1（通过 1 / 需复核 0 / 阻断 0）
- 确定性失败：0
- API 请求：23 次（失败 0）
- 适配器差异：23 项（有变化 0 / 新增 0 / 移除 0 / 无参考 23）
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

- 复核率：0/1 个单元（0.000%）· 阻断 0 · 通过 1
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
- 汇总：23 项 · 相同 0 · 有变化 0 · 新增 0 · 移除 0 · 无参考 23 · 读取失败 0
- 结论影响：无；差异报告只用于人工复核，不改变三态门禁。
- 数据：`adapter-diffs.json`

| 类型 | 场景 | 名称 | 状态 | 变化数 | 当前证据 |
| --- | --- | --- | --- | --- | --- |
| API | metamorphic-relations | health | 无参考 | 0 | `scenes/metamorphic-relations/requests/01-health.json` |
| API | metamorphic-relations | metamorphic-2 | 无参考 | 0 | `scenes/metamorphic-relations/requests/02-metamorphic-2.json` |
| API | metamorphic-relations | metamorphic-3 | 无参考 | 0 | `scenes/metamorphic-relations/requests/03-metamorphic-3.json` |
| API | metamorphic-relations | metamorphic-4 | 无参考 | 0 | `scenes/metamorphic-relations/requests/04-metamorphic-4.json` |
| API | metamorphic-relations | metamorphic-5 | 无参考 | 0 | `scenes/metamorphic-relations/requests/05-metamorphic-5.json` |
| API | metamorphic-relations | metamorphic-6 | 无参考 | 0 | `scenes/metamorphic-relations/requests/06-metamorphic-6.json` |
| API | metamorphic-relations | metamorphic-7 | 无参考 | 0 | `scenes/metamorphic-relations/requests/07-metamorphic-7.json` |
| API | metamorphic-relations | metamorphic-8 | 无参考 | 0 | `scenes/metamorphic-relations/requests/08-metamorphic-8.json` |
| API | metamorphic-relations | metamorphic-9 | 无参考 | 0 | `scenes/metamorphic-relations/requests/09-metamorphic-9.json` |
| API | metamorphic-relations | metamorphic-10 | 无参考 | 0 | `scenes/metamorphic-relations/requests/10-metamorphic-10.json` |
| API | metamorphic-relations | metamorphic-11 | 无参考 | 0 | `scenes/metamorphic-relations/requests/11-metamorphic-11.json` |
| API | metamorphic-relations | metamorphic-12 | 无参考 | 0 | `scenes/metamorphic-relations/requests/12-metamorphic-12.json` |
| API | metamorphic-relations | metamorphic-13 | 无参考 | 0 | `scenes/metamorphic-relations/requests/13-metamorphic-13.json` |
| API | metamorphic-relations | metamorphic-14 | 无参考 | 0 | `scenes/metamorphic-relations/requests/14-metamorphic-14.json` |
| API | metamorphic-relations | metamorphic-15 | 无参考 | 0 | `scenes/metamorphic-relations/requests/15-metamorphic-15.json` |
| API | metamorphic-relations | metamorphic-16 | 无参考 | 0 | `scenes/metamorphic-relations/requests/16-metamorphic-16.json` |
| API | metamorphic-relations | metamorphic-17 | 无参考 | 0 | `scenes/metamorphic-relations/requests/17-metamorphic-17.json` |
| API | metamorphic-relations | metamorphic-18 | 无参考 | 0 | `scenes/metamorphic-relations/requests/18-metamorphic-18.json` |
| API | metamorphic-relations | metamorphic-19 | 无参考 | 0 | `scenes/metamorphic-relations/requests/19-metamorphic-19.json` |
| API | metamorphic-relations | metamorphic-20 | 无参考 | 0 | `scenes/metamorphic-relations/requests/20-metamorphic-20.json` |
| API | metamorphic-relations | metamorphic-21 | 无参考 | 0 | `scenes/metamorphic-relations/requests/21-metamorphic-21.json` |
| API | metamorphic-relations | metamorphic-22 | 无参考 | 0 | `scenes/metamorphic-relations/requests/22-metamorphic-22.json` |
| API | metamorphic-relations | metamorphic-23 | 无参考 | 0 | `scenes/metamorphic-relations/requests/23-metamorphic-23.json` |

## 场景详情

## 场景：metamorphic-relations — 可发布

- 耗时：82ms

### 检查项

| ID | 来源 | 类型 | 状态 | 检查项 | 详情 |
| --- | --- | --- | --- | --- | --- |
| tpl-1-metamorphic-1-order_independence | template | deterministic | 通过 | 购物车总额与加购顺序无关 | 顺序 A 与 顺序 B 终态一致（total） |
| tpl-1-metamorphic-2-round_trip | template | deterministic | 通过 | 设置导出再导入后保持一致 | 往返前后结果一致 |
| tpl-1-metamorphic-3-scale_invariance | template | deterministic | 通过 | 重复打标去重后与写入次数无关 | 规模 1 与 规模 3 终态一致（tags） |

### 采集

（该适配器不采集浏览器控制台与网络，协议/指标结果见场景检查项与适配器证据）

### 基线与差异

- 截图基线与像素差异：不适用（api 适配器不采集截图）

### 请求/执行证据

#### API 请求序列

| # | 名称 | 方法 | URL | 状态 | 耗时 | 数据 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | health | GET | http://127.0.0.1:5204/health | 200 | 4ms | `scenes/metamorphic-relations/requests/01-health.json` |
| 2 | metamorphic-2 | POST | http://127.0.0.1:5204/api/reset | 200 | 1ms | `scenes/metamorphic-relations/requests/02-metamorphic-2.json` |
| 3 | metamorphic-3 | POST | http://127.0.0.1:5204/api/metamorphic/cart/items | 201 | 6ms | `scenes/metamorphic-relations/requests/03-metamorphic-3.json` |
| 4 | metamorphic-4 | POST | http://127.0.0.1:5204/api/metamorphic/cart/items | 201 | 2ms | `scenes/metamorphic-relations/requests/04-metamorphic-4.json` |
| 5 | metamorphic-5 | POST | http://127.0.0.1:5204/api/metamorphic/cart/items | 201 | 2ms | `scenes/metamorphic-relations/requests/05-metamorphic-5.json` |
| 6 | metamorphic-6 | GET | http://127.0.0.1:5204/api/metamorphic/cart | 200 | 1ms | `scenes/metamorphic-relations/requests/06-metamorphic-6.json` |
| 7 | metamorphic-7 | POST | http://127.0.0.1:5204/api/reset | 200 | 1ms | `scenes/metamorphic-relations/requests/07-metamorphic-7.json` |
| 8 | metamorphic-8 | POST | http://127.0.0.1:5204/api/metamorphic/cart/items | 201 | 2ms | `scenes/metamorphic-relations/requests/08-metamorphic-8.json` |
| 9 | metamorphic-9 | POST | http://127.0.0.1:5204/api/metamorphic/cart/items | 201 | 2ms | `scenes/metamorphic-relations/requests/09-metamorphic-9.json` |
| 10 | metamorphic-10 | POST | http://127.0.0.1:5204/api/metamorphic/cart/items | 201 | 1ms | `scenes/metamorphic-relations/requests/10-metamorphic-10.json` |
| 11 | metamorphic-11 | GET | http://127.0.0.1:5204/api/metamorphic/cart | 200 | 1ms | `scenes/metamorphic-relations/requests/11-metamorphic-11.json` |
| 12 | metamorphic-12 | POST | http://127.0.0.1:5204/api/reset | 200 | 1ms | `scenes/metamorphic-relations/requests/12-metamorphic-12.json` |
| 13 | metamorphic-13 | GET | http://127.0.0.1:5204/api/metamorphic/settings | 200 | 1ms | `scenes/metamorphic-relations/requests/13-metamorphic-13.json` |
| 14 | metamorphic-14 | PUT | http://127.0.0.1:5204/api/metamorphic/settings | 200 | 2ms | `scenes/metamorphic-relations/requests/14-metamorphic-14.json` |
| 15 | metamorphic-15 | GET | http://127.0.0.1:5204/api/metamorphic/settings | 200 | 1ms | `scenes/metamorphic-relations/requests/15-metamorphic-15.json` |
| 16 | metamorphic-16 | POST | http://127.0.0.1:5204/api/reset | 200 | 1ms | `scenes/metamorphic-relations/requests/16-metamorphic-16.json` |
| 17 | metamorphic-17 | POST | http://127.0.0.1:5204/api/metamorphic/tags | 201 | 1ms | `scenes/metamorphic-relations/requests/17-metamorphic-17.json` |
| 18 | metamorphic-18 | GET | http://127.0.0.1:5204/api/metamorphic/tags | 200 | 1ms | `scenes/metamorphic-relations/requests/18-metamorphic-18.json` |
| 19 | metamorphic-19 | POST | http://127.0.0.1:5204/api/reset | 200 | 1ms | `scenes/metamorphic-relations/requests/19-metamorphic-19.json` |
| 20 | metamorphic-20 | POST | http://127.0.0.1:5204/api/metamorphic/tags | 201 | 1ms | `scenes/metamorphic-relations/requests/20-metamorphic-20.json` |
| 21 | metamorphic-21 | POST | http://127.0.0.1:5204/api/metamorphic/tags | 201 | 2ms | `scenes/metamorphic-relations/requests/21-metamorphic-21.json` |
| 22 | metamorphic-22 | POST | http://127.0.0.1:5204/api/metamorphic/tags | 201 | 1ms | `scenes/metamorphic-relations/requests/22-metamorphic-22.json` |
| 23 | metamorphic-23 | GET | http://127.0.0.1:5204/api/metamorphic/tags | 200 | 1ms | `scenes/metamorphic-relations/requests/23-metamorphic-23.json` |


### 动作序列

1. request GET /health — 成功（9ms）
2. 变形 tpl-1：reset POST http://127.0.0.1:5204/api/reset — 成功（1ms）
3. 变形 tpl-1：顺序 A 第 1 步 POST http://127.0.0.1:5204/api/metamorphic/cart/items — 成功（6ms）
4. 变形 tpl-1：顺序 A 第 2 步 POST http://127.0.0.1:5204/api/metamorphic/cart/items — 成功（2ms）
5. 变形 tpl-1：顺序 A 第 3 步 POST http://127.0.0.1:5204/api/metamorphic/cart/items — 成功（2ms）
6. 变形 tpl-1：终态读取（顺序 A） GET http://127.0.0.1:5204/api/metamorphic/cart — 成功（1ms）
7. 变形 tpl-1：reset POST http://127.0.0.1:5204/api/reset — 成功（1ms）
8. 变形 tpl-1：顺序 B 第 1 步 POST http://127.0.0.1:5204/api/metamorphic/cart/items — 成功（2ms）
9. 变形 tpl-1：顺序 B 第 2 步 POST http://127.0.0.1:5204/api/metamorphic/cart/items — 成功（2ms）
10. 变形 tpl-1：顺序 B 第 3 步 POST http://127.0.0.1:5204/api/metamorphic/cart/items — 成功（1ms）
11. 变形 tpl-1：终态读取（顺序 B） GET http://127.0.0.1:5204/api/metamorphic/cart — 成功（1ms）
12. 变形 tpl-1：reset POST http://127.0.0.1:5204/api/reset — 成功（1ms）
13. 变形 tpl-1：往返前（produce） GET http://127.0.0.1:5204/api/metamorphic/settings — 成功（1ms）
14. 变形 tpl-1：导入（consume） PUT http://127.0.0.1:5204/api/metamorphic/settings — 成功（2ms）
15. 变形 tpl-1：往返后（produce） GET http://127.0.0.1:5204/api/metamorphic/settings — 成功（1ms）
16. 变形 tpl-1：reset POST http://127.0.0.1:5204/api/reset — 成功（1ms）
17. 变形 tpl-1：规模 1 第 1 遍 第 1 步 POST http://127.0.0.1:5204/api/metamorphic/tags — 成功（1ms）
18. 变形 tpl-1：终态读取（规模 1） GET http://127.0.0.1:5204/api/metamorphic/tags — 成功（1ms）
19. 变形 tpl-1：reset POST http://127.0.0.1:5204/api/reset — 成功（1ms）
20. 变形 tpl-1：规模 3 第 1 遍 第 1 步 POST http://127.0.0.1:5204/api/metamorphic/tags — 成功（1ms）
21. 变形 tpl-1：规模 3 第 2 遍 第 1 步 POST http://127.0.0.1:5204/api/metamorphic/tags — 成功（2ms）
22. 变形 tpl-1：规模 3 第 3 遍 第 1 步 POST http://127.0.0.1:5204/api/metamorphic/tags — 成功（1ms）
23. 变形 tpl-1：终态读取（规模 3） GET http://127.0.0.1:5204/api/metamorphic/tags — 成功（1ms）

---

适配器范围：统一门禁内核 + Web / API / CLI / 2D 游戏 / 3D 游戏 / 桌面 / 库 / 性能 / 嵌入式适配器。Web 与游戏走浏览器与视觉链路；API / CLI / 库 / 性能 / 嵌入式不启动浏览器，以协议、指标、请求与执行产物取证；桌面走 Windows UI Automation。视觉、控制台、截图类检查在不适用时标记为不适用。

可发布 = 确定性/协议/指标检查全过 + Web 无控制台/网络错误 + 基线已批准且差异未超阈值 + 视觉一致通过 + 界面评审无中高严重度问题且评分不冲突 + 录屏成功且无帧间异常 + 覆盖率达标 + 风险预算内 + 探索无确定性异常、无自主发现 + 因果假设无有据项；需复核 = 基线候选、差异超阈值、视觉冲突/unknown、界面评审低分或评分冲突、录屏失败、帧间异常、比对异常、自主发现异常、混沌发现、混沌预算耗尽或执行异常、探索预算耗尽或未完成、跨系统因果假设有据或生成异常；阻断 = 断言失败、协议/指标失败、请求/执行动作失败、Web 控制台/网络错误、未编译检查项、视觉一致高严重度失败、探索确定性异常/不变式失败、Bug 历史索引写入失败、覆盖率不达标、风险预算熔断、运行失败。
Bug 历史中的「未再出现」只表示该次探索已完成且未复现，不等于已修复；EyeGuard 不会自动把历史 Bug 标记为已修复。
跨项目策略迁移只注入聚合后的语义提示，不包含 selector、URL、截图、输入值或原始控件文本；提示不改变三态结论，selector 仍必须来自当前页面快照。
跨系统因果假设由模型生成、经证据编号与接缝系统校验；「有据」只代表引用了失败证据，仍需人工确认因果链，EyeGuard 不自动归因。
基线漂移提示只说明最近连续运行接近阈值：watch 级仅提示治理，连续次数达到 baseline.drift_alert_runs 的 alert 级会把场景升级为需复核；批准前可用 approve --dry-run 查看基线影响分析。
