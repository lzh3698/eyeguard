# 火眼 EyeGuard · P2-A

火眼是一个独立的验收 QA 工具。P0 完成了**确定性基线闭环**，P1 加入**视觉交叉投票、覆盖率门禁、风险预算、成本统计与 MCP Server**，P2-A 再加入**AI 自主探索**：

- 页面确定性断言（表达式 + 内置短语）；
- 控制台错误 / 未捕获异常；
- 资源 404 / 网络请求失败；
- 基线像素差异；
- 检查项能否编译；
- 两个及以上视觉模型对截图交叉判断，冲突交给人工；
- 覆盖率不足、风险预算超限时强制阻断；
- AI 自主探索：看页面 → 决策 → 操作 → 评估，输出状态图、动作轨迹、缺陷与可复现 Bug 单；
- 探索发现：死按钮、控制台/页面异常、网络失败、布局溢出、视觉缺陷；
- MCP 工具：`run_check` / `run_explore` / `get_report` / `approve_baseline` / `list_projects`。

混沌探索（P2-B）、录屏与游戏/桌面探针（P2-C）尚未实现；在配置里开启会被明确拒绝。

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

把 [styles.css:7](file:///F:/李子涵文件/Qoder_projects/项目审查工具/examples/demo-site/styles.css#L7) 的 `--accent: #2f6f5e;` 改成 `--accent: #b45309;`，再跑一次 `home`。结果会变成 **需复核**，差异约 0.6%（阈值 0.1%），报告里有并排的基线图、当前图、差异图。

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

### 1.5 跑自主探索演示（P2-A）

演示站点自带一个本地 mock 决策服务，**不需要真实模型 API Key、不产生费用**。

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

切换方式（两个命令要分开执行，`<mode>` 换成上表第一列）：

```bat
curl -X POST http://127.0.0.1:5201/control -H "content-type: application/json" -d "{\"mode\":\"dead\"}"
.\eyeguard.cmd explore explorer-site --config examples\explorer-site\eyeguard.yaml
```

> 真实项目把 `explorer.provider` 换成兼容 OpenAI 协议的模型即可；探索会产生真实的 token 费用，建议先设 `budget.max_tokens`。

### 1.6 一键验收

```bat
.\eyeguard.cmd --version
npm run acceptance
```

（`npm` 需要先执行 `set PATH=%CD%\.tools\node;%PATH%`。）也可以分开跑：`npm run acceptance:p0`、`npm run acceptance:p1`、`npm run acceptance:p2a`。

`acceptance:p1` 使用本地 mock 视觉服务（`scripts/mock-vision-server.mjs`），`acceptance:p2a` 使用本地 mock 决策服务（`scripts/mock-explorer-server.mjs`），都不需要真实 API Key、不产生费用；真实模型连通性需要自行用 1.4 / 1.5 的配置验证。

---

## 2. 命令

| 命令 | 作用 |
| --- | --- |
| `eyeguard init [--dir <dir>] [--force]` | 生成 `eyeguard.yaml` 与 `.eyeguard/` 目录 |
| `eyeguard run <project> [--config <path>] [--scene <name>]` | 跑预设场景、出三态结论与报告 |
| `eyeguard explore <project> [--budget 10m] [--max-steps 20] [--max-tokens 200000]` | AI 自主探索页面，输出状态图、Bug 单与报告 |
| `eyeguard approve <run_id> <scene> [--force]` | 人工把某次运行的截图批准为新基线 |
| `eyeguard report <run_id>` | 打印运行摘要与报告路径 |
| `eyeguard list` | 列出最近的运行记录 |
| `eyeguard mcp [--config <path>]` | 以 MCP Server（stdio）运行，供 Agent 调用 |

退出码：`0` 可发布，`1` 需复核，`2` 阻断或执行错误。`--config` 默认是当前目录的 `eyeguard.yaml`。

---

## 3. 配置（P2-A）

P0/P1 的字段全部保留，P2-A 新增 `explorer`；`gate.risk_budget.max_autonomous_high_issues` 与 `gate.coverage.required_states` 从 P2-A 起真正生效：

```yaml
project: my-project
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

gate:
  allow_unknown: false          # 仅影响“无法评估”的 unknown（引擎未启用/无截图/全部模型失败）
  require_all_checks_compiled: true
  risk_budget:                  # 省略 = 不熔断；显式写 0 = 零容忍
    max_deterministic_failures: 0
    max_unknown: 0
    max_visual_conflicts: 0
    max_autonomous_high_issues: 0   # 探索器自主发现的高严重度问题
    max_chaos_high_issues: 0        # P2-B 预留，当前恒为 0
  coverage:
    required_scenes: [home]
    required_check_types: [deterministic, vision]
    required_states: []         # 需由 explorer 实际走过的状态标签满足；run 不探索时非空视为未覆盖

vision:
  enabled: false               # true 时至少两个 provider，名称不可重复
  only_on_diff: true           # 像素差异未超阈值且有基线时跳过调用
  require_agreement: true      # 有 provider 调用失败时是否要求完整交叉验证
  cache:
    enabled: true
    dir: .eyeguard/cache/vision
  providers: []

explorer:                      # P2-A 自主探索；用 eyeguard explore 运行
  enabled: false               # true 时必须配置 provider
  goal: 探索核心业务流程，发现死按钮、交互异常与界面缺陷
  strategy: state-machine      # P2-A 只支持 state-machine
  allow_combinations: false    # P2-B；为 true 会被拒绝
  record_video: false          # P2-C；为 true 会被拒绝
  settle_ms: 300               # 每次操作后等待稳定与采集的时长
  max_elements: 40             # 每步喂给决策模型的可交互元素上限
  verify_repro: true           # 对问题做全新页面重放与最小化
  invariant_checks: [no_horizontal_overflow]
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
```

检查项类型：

- `deterministic`：`expr` 或内置短语（`无控制台 error`、`无资源 404` 等）；
- `vision`：`text` 描述要判断的内容，交给视觉模型；
- `subjective`：只列入人工项，不参与自动结论；
- 无法识别的检查项编译为 `uncompiled`，按 `require_all_checks_compiled` 处理。

内置确定性短语：`无控制台 error` / `无控制台报错` / 无未捕获异常；`无资源 404` / 无网络失败。

`expr` 在页面上下文中求值，返回真值即通过。注意：它通过页面 `eval` 执行，**配置文件与代码同等可信，不要运行来路不明的配置**；开启 CSP 的站点可能拒绝求值，此时断言会明确失败而不是静默通过。

P2-A 仍不支持 `probe` 动作，出现时会编译失败并阻断。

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

Bug 单：同类问题自动聚类，在全新页面按原路径重放，并做贪心最小化（尽量删掉无关前置动作）。验证状态：

| 状态 | 含义 |
| --- | --- |
| `reproduced` | 重放成功，已最小化，通常带复现截图 |
| `not_reproduced` | 重放未复现（常见于动态数据） |
| `visual_only` | 视觉类问题只登记证据，不做重放 |
| `disabled` | 配置关闭了 `verify_repro` |
| `no_trigger` | 没有可重放的动作路径 |
| `path_truncated` | 路径过长被截断 |
| `verification_capped` | 达到重放/最小化次数上限 |
| `budget_exhausted` | 预算耗尽，未完成验证 |

预算：`max_steps`、`max_minutes`、`max_tokens` 任一耗尽即停止，探索结论为需复核；决策模型返回非法 JSON 会自动重试一次，重试与 token 用量都会写进动作轨迹。

`explore` 只做自主探索，不跑 `scenes`；`run` 只跑预设场景，不探索。状态覆盖 `required_states` 按探索实际走过的状态标签统计。

---

## 6. 三态规则

| 结论 | 触发条件 |
| --- | --- |
| **可发布** | 确定性检查全过；视觉检查全部一致通过；无控制台/网络错误；基线已批准；差异未超阈值；无 unknown/uncompiled；覆盖率达标；未超风险预算；探索正常结束且无确定性发现 |
| **需复核** | 首次运行的候选基线；差异超阈值；基线不一致或缺失；未采集截图；视觉低/中严重度失败；视觉冲突或模型 unknown；`allow_unknown: true` 时无法评估的检查；探索有自主发现；探索预算耗尽或探索失败 |
| **阻断** | 确定性断言失败；视觉高严重度失败；控制台错误/未捕获异常；网络失败/4xx/5xx；uncompiled 检查项；`allow_unknown: false` 时无法评估的检查；覆盖率不达标；风险预算超限；场景执行失败；探索发现确定性异常或不变式违反 |

`subjective` 主观项永远列为「人工」，不参与自动通过，也不单独阻断。

覆盖率与风险预算是**整体门禁**：即使所有场景都通过，只要门禁未满足，整体结论也是阻断。

自主探索的结论按「探索器发现 + 探索状态」合成：正常结束且无确定性发现为可发布；有自主发现、预算耗尽或探索内部失败为需复核；任何确定性发现或不变式违反为阻断。

---

## 7. 基线治理

- 首次运行只生成候选基线，必须人工 `approve`；
- `approve` 在场景为「阻断」时会拒绝，`--force` 才可覆盖；
- 旧基线自动归档到 `history/`，每次批准写入 `approvals.jsonl`；
- `meta.json` 记录批准人、时间、来源运行、视口、sha256；
- 视口变化会判为基线不一致（需复核），不会拿不同尺寸的图硬比；
- 基线按 `项目/场景/视口` 组织，`baseline.dir` 相对配置文件目录。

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
- 缓存文件在 `vision.cache.dir` 下，可随时删除以强制重新判断。

成本：

- provider 配置 `pricing.input_per_million` / `pricing.output_per_million` 后，按返回的 token 数计算美元成本；
- 未配置单价时只统计 token，`cost_usd` 为空，不做估算；
- 探索的决策模型同样统计 token 与成本（`explore.usage.tokens`、`plannerCostUsd`），并按 `budget.max_tokens` 截断。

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
      "command": "F:/李子涵文件/Qoder_projects/项目审查工具/.tools/node/node.exe",
      "args": [
        "F:/李子涵文件/Qoder_projects/项目审查工具/dist/cli/index.js",
        "mcp",
        "--config",
        "F:/李子涵文件/Qoder_projects/项目审查工具/examples/demo-site/eyeguard.yaml"
      ]
    }
  }
}
```

暴露的工具：

| 工具 | 作用 |
| --- | --- |
| `run_check { project?, scene? }` | 运行预设场景，返回三态结论、短摘要、问题 Top 10、覆盖率/风险、报告路径 |
| `run_explore { project?, budget?, max_steps? }` | 运行自主探索，返回探索状态、步数/状态/迁移、发现、Bug 单与产物路径；`chaos=true` 会被拒绝（P2-B） |
| `get_report { run_id }` | 按运行 ID 返回同样的摘要结构（含探索摘要） |
| `approve_baseline { scene, run_id?, project?, force? }` | 人工批准基线；省略 `run_id` 时取最近一次包含该场景的运行 |
| `list_projects {}` | 列出当前配置的项目、场景、视觉状态、探索配置与运行数 |

设计约束：

- 返回给 Agent 的是**短摘要**，不返回完整控制台日志；
- 同一进程内的运行会串行排队，避免并发抢占浏览器与端口；
- 进度日志只写 stderr，不污染 stdio 协议；
- MCP 进程启动时绑定一份默认配置，可用 `project` 参数切换到其他 `eyeguard.yaml`。

---

## 10. 产物结构

```
<配置目录>/.eyeguard/
  cache/vision/<key>.json        # 视觉缓存
  runs/<run_id>/
    config.snapshot.yaml
    result.json
    coverage.json                # 覆盖率门禁
    risk.json                    # 风险预算
    report.md
    report.html
    logs/start-command.log
    scenes/<scene>/
      current.png
      baseline.png               # 有基线时
      diff.png                   # 有基线时
      vision.json                # 本场景投票汇总
      vision-<provider>.json     # 各 provider 原始返回
    explore/
      state-graph.json           # 探索状态图
      action-traces.json         # 每步动作、决策与前后变化
      findings.json              # 探索发现
      steps/
        step-XXX-before.png
        step-XXX-after.png
    bugs/
      BUG-001.json               # 可复现 Bug 单（含路径、最小步骤、验证状态、截图）
```

`result.json` 的 schema 版本为 `eyeguard.p2a/1`，包含运行信息、三态结论、逐场景检查、视觉投票、成本、覆盖率、风险预算、采集结果、差异统计、动作序列、探索摘要、证据路径与环境信息。HTML 报告提供统计卡片、覆盖率/风险门禁、视觉对照表、三图并排、状态图、动作轨迹、发现与 Bug 单明细。

---

## 11. 验收记录（2026-11-14）

### P2-A

执行 `node scripts/acceptance-p2a.mjs`，结果 **93/93 通过**（本地 mock 决策服务，不产生模型费用，全程串行）：

| 分组 | 验收项数 | 覆盖内容 |
| --- | --- | --- |
| 正常购物流程 | 22 | 6 步 / 6 状态 / 5 次迁移、覆盖率达标、每步前后截图、状态图/轨迹/发现产物、报告探索区 |
| 死按钮 | 14 | 自主发现、可复现 Bug 单、最小步骤、报告 Bug 卡 |
| 控制台错误 | 10 | 确定性发现、10 次重放复现、风险与摘要统计、HTML 证据 |
| 布局溢出 | 8 | 不变式违反、可复现、摘要计数 |
| 视觉缺陷 | 8 | 自主发现、`visual_only`、不做重放 |
| 决策 JSON 重试 | 9 | 首次非法 JSON 自动重试、token 计数、后续单次调用 |
| 预算耗尽 | 5 | `budget_exhausted`、需复核、步数上限 |
| 配置校验 | 4 | 无 provider、`allow_combinations`、`record_video`、`strategy` 被拒绝 |
| CLI 参数与开关 | 3 | 非法步数、不产生运行、未启用 explorer 被拒绝 |
| MCP | 8 | 工具列表、chaos 拒绝、`run_explore`、产物绝对路径、`get_report`、`list_projects` |
| 进程与端口 | 2 | 站点与 mock 决策服务全部回收 |

### P1

执行 `node scripts/acceptance-p1.mjs`，结果 **20/20 通过**：

| # | 验收项 | 结果 |
| --- | --- | --- |
| 1 | 视觉场景首次运行生成候选基线 | 通过 |
| 2 | 候选基线可人工批准 | 通过 |
| 3 | 正常截图多模型一致通过（不瞎报） | 通过 |
| 4 | 视觉成本按 token 单价统计（$0.0028） | 通过 |
| 5 | 视觉缓存命中且不重复计费（2 次调用 → 0 成本） | 通过 |
| 6 | 多模型一致 fail 且高严重度能阻断 | 通过 |
| 7 | 模型结论冲突时需复核而非通过 | 通过 |
| 8 | 视觉提供方全部失败且 `allow_unknown=false` 时阻断 | 通过 |
| 9 | `allow_unknown=true` 时视觉失败降为需复核 | 通过 |
| 10 | JSON 校验失败自动重试一次 | 通过 |
| 11 | 风险预算超限强制阻断 | 通过 |
| 12 | 覆盖率不足时不得判可发布 | 通过 |
| 13 | 报告包含视觉对照、覆盖率与风险预算 | 通过 |
| 14 | `coverage.json` 与 `risk.json` 落盘 | 通过 |
| 15 | MCP 暴露预期工具 | 通过 |
| 16 | MCP `run_check` 返回短摘要与三态结论 | 通过 |
| 17 | MCP 返回不含完整运行日志 | 通过 |
| 18 | MCP 报告路径存在 | 通过 |
| 19 | MCP `get_report` 可按 run_id 读取 | 通过 |
| 20 | 运行结束回收服务、释放端口 | 通过 |

### P0 回归

执行 `node scripts/acceptance-p0.mjs`，结果 **17/17 通过**：`init` 三条、候选基线/批准/零误报/三图/报告齐全/改色报差异、控制台/404/uncompiled/unknown 四条阻断、`list`/`report`、忽略区域、端口回收。P1 与 P2-A 改动未破坏 P0 行为。

---

## 12. 已知限制（P2-A）

- **预设场景的视觉只看最终截图**：没有多帧、悬停/展开等中间态；探索器会给每步前后截图，但仍是离散帧，没有视频级连续性判断。
- **探索动作有限**：click / fill / press / scroll / wait / goto / finish；没有拖拽、上传、多标签页与 iframe 内操作。
- **混沌探索未实现**：`allow_combinations=true`、MCP `chaos=true` 会被拒绝（计划 P2-B）。
- **录屏与游戏/桌面探针未实现**：`record_video=true` 会被拒绝（计划 P2-C）。
- **只有 OpenAI 兼容协议**：决策模型与视觉模型都需要兼容网关。
- **视觉交叉投票必须两个 provider**：单模型结论一律 unknown，这是刻意的防误报设计。
- **成本取决于 provider 返回的 usage**：接口不返回 usage 时成本为空；单价需要自己填写。
- **Bug 最小化是贪心算法**：不保证全局最小；依赖路径可重放，动态数据可能 `not_reproduced`。
- **死按钮是启发式**：异步慢接口可能误判，可通过调大 `settle_ms` 缓解。
- **状态指纹不看像素**：同 URL、同 DOM 但内容由 Canvas 绘制的变化可能被合并为一个状态。
- **探索有真实费用**：每步一次决策调用，建议先设 `budget.max_tokens`。
- **MCP 一次绑定一个默认配置**：多项目可传 `project` 参数，但没有跨项目聚合视图。
- **只支持 Web**：桌面窗口、2D/3D 游戏、引擎探针尚未实现。
- **`expr` 依赖页面 eval**：严格 CSP 的站点会失败（会报错，不会假通过）。
- **截图稳定性**依赖固定视口、禁用动画；强动态页面需要配置忽略区域。
- **基线只按视口区分**，尚未按平台/主题分基线。
- **本机依赖 Edge**。若要用 Chromium，需要 `npx playwright install chromium` 并把 `browser` 改为 `chromium`。
- **便携 Node 与依赖不随 git 走**：换机器需要安装 Node 20+ 并 `npm install`，或把 `.tools/` 与 `node_modules/` 一起拷走。
- **不承诺零人工**：可发布才自动放行；需复核必须看证据；主观项永远需要人。

---

## 13. 可信边界

P2-A 能做到：确定性回归高置信、控制台/网络/资源错误可阻断、基线差异可追踪、视觉缺陷可交叉验证、模型冲突不冒充通过、覆盖率与风险预算可硬约束、MCP 可被 Agent 直接调用、AI 可自主走通未知路径并给出状态图与可复现 Bug 单。

P2-A 不能做到：替代人工审美终审；在规格写错时给出正确结论；保证截图在任意动态页面上零误报；保证自主探索覆盖所有分支（预算内尽量走新路径）；验证所有 Bug 都能在动态环境中重放。

使用原则：**「可发布」才允许自动放行；「需复核」必须人工看证据；「阻断」必须先修复。**

---

## 14. 开发

```
src/
  cli/            命令入口（薄层）
  config/         YAML 加载、校验、init 模板
  checks/         检查项编译器
  assertions/     确定性断言执行
  capture/        控制台、页面异常、网络采集
  runner/         场景动作、启动命令与回收
  diff/           pixelmatch 与忽略区域
  baseline/       基线存储、批准、历史与审批日志
  vision/         Prompt、JSON 校验、provider、缓存、投票
  explore/        自主探索：快照、决策、动作、状态图、不变式、重放与 Bug 单
  coverage/       覆盖率门禁
  risk/           风险预算
  verdict/        三态结论引擎
  report/         Markdown / HTML / 控制台摘要
  mcp/            MCP Server 与工具实现
  run.ts          编排与产物落盘
scripts/
  acceptance-p0.mjs
  acceptance-p1.mjs
  acceptance-p2a.mjs
  mock-vision-server.mjs
  mock-explorer-server.mjs   探索决策模型 mock
examples/demo-site/
  server.mjs      静态服务
  eyeguard.yaml   正常演示配置
  eyeguard.selftest.yaml  阻断路径演示
examples/explorer-site/
  server.mjs      轻舟小店演示站点
  eyeguard.yaml   自主探索演示配置
```

构建：`.\build.cmd`（或把 `.tools/node` 加入 PATH 后 `npm run build`）。

下一步 P2-B / P2-C：混沌探索与动作组合、录屏、游戏/桌面探针、多帧视觉与 Critic。
