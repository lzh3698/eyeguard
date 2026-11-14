# 火眼 EyeGuard · P1

火眼是一个独立的验收 QA 工具。P0 完成了**确定性基线闭环**，P1 在此基础上加入**视觉交叉投票、覆盖率门禁、风险预算、成本统计与 MCP Server**：

- 页面确定性断言（表达式 + 内置短语）；
- 控制台错误 / 未捕获异常；
- 资源 404 / 网络请求失败；
- 基线像素差异；
- 检查项能否编译；
- 两个及以上视觉模型对截图交叉判断，冲突交给人工；
- 覆盖率不足、风险预算超限时强制阻断；
- MCP 工具：`run_check` / `get_report` / `approve_baseline` / `list_projects`。

AI 自主探索、混沌探索、游戏探针属于 P2，尚未实现。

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

### 1.5 一键验收

```bat
.\eyeguard.cmd --version
npm run acceptance
```

（`npm` 需要先执行 `set PATH=%CD%\.tools\node;%PATH%`。）也可以分开跑：`npm run acceptance:p0`、`npm run acceptance:p1`。

`acceptance:p1` 使用本地 mock 视觉服务（`scripts/mock-vision-server.mjs`），不需要真实 API Key、不产生费用；真实模型连通性需要自行用 1.4 的配置验证。

---

## 2. 命令

| 命令 | 作用 |
| --- | --- |
| `eyeguard init [--dir <dir>] [--force]` | 生成 `eyeguard.yaml` 与 `.eyeguard/` 目录 |
| `eyeguard run <project> [--config <path>] [--scene <name>]` | 跑场景、出三态结论与报告 |
| `eyeguard approve <run_id> <scene> [--force]` | 人工把某次运行的截图批准为新基线 |
| `eyeguard report <run_id>` | 打印运行摘要与报告路径 |
| `eyeguard list` | 列出最近的运行记录 |
| `eyeguard mcp [--config <path>]` | 以 MCP Server（stdio）运行，供 Agent 调用 |

退出码：`0` 可发布，`1` 需复核，`2` 阻断或执行错误。`--config` 默认是当前目录的 `eyeguard.yaml`。

---

## 3. 配置（P1）

P0 的字段全部保留，新增 `gate.risk_budget`、`gate.coverage`、`vision`：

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
    max_autonomous_high_issues: 0   # P2 预留，P1 恒为 0
    max_chaos_high_issues: 0        # P2 预留，P1 恒为 0
  coverage:
    required_scenes: [home]
    required_check_types: [deterministic, vision]
    required_states: []         # P1 尚未实现状态追踪，非空会视为未覆盖

vision:
  enabled: false               # true 时至少两个 provider，名称不可重复
  only_on_diff: true           # 像素差异未超阈值且有基线时跳过调用
  require_agreement: true      # 有 provider 调用失败时是否要求完整交叉验证
  cache:
    enabled: true
    dir: .eyeguard/cache/vision
  providers: []
```

检查项类型：

- `deterministic`：`expr` 或内置短语（`无控制台 error`、`无资源 404` 等）；
- `vision`：`text` 描述要判断的内容，交给视觉模型；
- `subjective`：只列入人工项，不参与自动结论；
- 无法识别的检查项编译为 `uncompiled`，按 `require_all_checks_compiled` 处理。

内置确定性短语：`无控制台 error` / `无控制台报错` / 无未捕获异常；`无资源 404` / 无网络失败。

`expr` 在页面上下文中求值，返回真值即通过。注意：它通过页面 `eval` 执行，**配置文件与代码同等可信，不要运行来路不明的配置**；开启 CSP 的站点可能拒绝求值，此时断言会明确失败而不是静默通过。

P1 仍不支持 `probe` 动作，出现时会编译失败并阻断。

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

## 5. 三态规则

| 结论 | 触发条件 |
| --- | --- |
| **可发布** | 确定性检查全过；视觉检查全部一致通过；无控制台/网络错误；基线已批准；差异未超阈值；无 unknown/uncompiled；覆盖率达标；未超风险预算 |
| **需复核** | 首次运行的候选基线；差异超阈值；基线不一致或缺失；未采集截图；视觉低/中严重度失败；视觉冲突或模型 unknown；`allow_unknown: true` 时无法评估的检查 |
| **阻断** | 确定性断言失败；视觉高严重度失败；控制台错误/未捕获异常；网络失败/4xx/5xx；uncompiled 检查项；`allow_unknown: false` 时无法评估的检查；覆盖率不达标；风险预算超限；场景执行失败 |

`subjective` 主观项永远列为「人工」，不参与自动通过，也不单独阻断。

覆盖率与风险预算是**整体门禁**：即使所有场景都通过，只要门禁未满足，整体结论也是阻断。

---

## 6. 基线治理

- 首次运行只生成候选基线，必须人工 `approve`；
- `approve` 在场景为「阻断」时会拒绝，`--force` 才可覆盖；
- 旧基线自动归档到 `history/`，每次批准写入 `approvals.jsonl`；
- `meta.json` 记录批准人、时间、来源运行、视口、sha256；
- 视口变化会判为基线不一致（需复核），不会拿不同尺寸的图硬比；
- 基线按 `项目/场景/视口` 组织，`baseline.dir` 相对配置文件目录。

---

## 7. 采集、差异、缓存与成本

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
- 未配置单价时只统计 token，`cost_usd` 为空，不做估算。

---

## 8. MCP Server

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
| `get_report { run_id }` | 按运行 ID 返回同样的摘要结构 |
| `approve_baseline { scene, run_id?, project?, force? }` | 人工批准基线；省略 `run_id` 时取最近一次包含该场景的运行 |
| `list_projects {}` | 列出当前配置的项目、场景、视觉状态与运行数 |

设计约束：

- 返回给 Agent 的是**短摘要**，不返回完整控制台日志；
- 同一进程内的运行会串行排队，避免并发抢占浏览器与端口；
- 进度日志只写 stderr，不污染 stdio 协议；
- MCP 进程启动时绑定一份默认配置，可用 `project` 参数切换到其他 `eyeguard.yaml`。

---

## 9. 产物结构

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
```

`result.json` 的 schema 版本为 `eyeguard.p1/1`，包含运行信息、三态结论、逐场景检查、视觉投票、成本、覆盖率、风险预算、采集结果、差异统计、动作序列、证据路径与环境信息。HTML 报告提供统计卡片、覆盖率/风险门禁、视觉对照表、三图并排与检查明细。

---

## 10. 验收记录（2026-11-14）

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

执行 `node scripts/acceptance-p0.mjs`，结果 **17/17 通过**：`init` 三条、候选基线/批准/零误报/三图/报告齐全/改色报差异、控制台/404/uncompiled/unknown 四条阻断、`list`/`report`、忽略区域、端口回收。P1 改动未破坏 P0 行为。

---

## 11. 已知限制（P1）

- **视觉只看最终截图**：没有多帧、悬停/展开等中间态，也看不到滚动区域外的内容；复杂交互需要拆成多个场景。
- **只有 OpenAI 兼容协议**：其他厂商需要自建兼容网关。
- **必须两个 provider**：单模型结论一律 unknown，这是刻意的防误报设计。
- **成本取决于 provider 返回的 usage**：接口不返回 usage 时成本为空；单价需要自己填写。
- **`required_states` 未实现**：非空会被视为未覆盖（P2 Explorer 才具备状态追踪）。
- **MCP 一次绑定一个默认配置**：多项目可传 `project` 参数，但没有跨项目聚合视图。
- **只支持 Web**：桌面窗口、2D/3D 游戏、ffmpeg 录屏、引擎探针尚未实现。
- **`expr` 依赖页面 eval**：严格 CSP 的站点会失败（会报错，不会假通过）。
- **截图稳定性**依赖固定视口、禁用动画；强动态页面需要配置忽略区域。
- **基线只按视口区分**，尚未按平台/主题分基线。
- **本机依赖 Edge**。若要用 Chromium，需要 `npx playwright install chromium` 并把 `browser` 改为 `chromium`。
- **便携 Node 与依赖不随 git 走**：换机器需要安装 Node 20+ 并 `npm install`，或把 `.tools/` 与 `node_modules/` 一起拷走。
- **不承诺零人工**：可发布才自动放行；需复核必须看证据；主观项永远需要人。

---

## 12. 可信边界

P1 能做到：确定性回归高置信、控制台/网络/资源错误可阻断、基线差异可追踪、视觉缺陷可交叉验证、模型冲突不冒充通过、覆盖率与风险预算可硬约束、MCP 可被 Agent 直接调用。

P1 不能做到：替代人工审美终审；发现最终截图之外的交互缺陷；在规格写错时给出正确结论；保证截图在任意动态页面上零误报；自主探索未知路径（P2）。

使用原则：**「可发布」才允许自动放行；「需复核」必须人工看证据；「阻断」必须先修复。**

---

## 13. 开发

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
  coverage/       覆盖率门禁
  risk/           风险预算
  verdict/        三态结论引擎
  report/         Markdown / HTML / 控制台摘要
  mcp/            MCP Server 与工具实现
  run.ts          编排与产物落盘
scripts/
  acceptance-p0.mjs
  acceptance-p1.mjs
  mock-vision-server.mjs
examples/demo-site/
  server.mjs      静态服务
  eyeguard.yaml   正常演示配置
  eyeguard.selftest.yaml  阻断路径演示
```

构建：`.\build.cmd`（或把 `.tools/node` 加入 PATH 后 `npm run build`）。

下一步 P2：AI 自主探索（Explorer）、混沌探索、状态覆盖追踪、游戏/桌面探针、多帧视觉与 Critic。
