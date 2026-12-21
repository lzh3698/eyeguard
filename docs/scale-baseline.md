# 规模与长稳基线（D-502 / D-503 / D-504 / D-505）

- 建立日期：2026-12-15
- 执行环境：Windows `win32-x64` 本机，Node **v24.22.3**（`.tools/node`）
- 脚本：`scripts/scale-bench.mjs`（每个阶段在独立子进程中执行）、
  `scripts/perf-gate.mjs`（D-505 性能回归门禁）
- 本文件只登记**本机实测**；CI 常态化仍按
  `docs/waivers.md` W-007 记账；24h soak（W-004/D-501）已于 2026-12-21 由 GitHub Actions 正式 run `50573675835` 完成（证据见 `docs/acceptance-records.md`）。

## 复现命令

```powershell
.\.tools\node\node.exe .\node_modules\typescript\bin\tsc -p tsconfig.json

# D-503：10 万条安全发现的 SARIF / Markdown / HTML
.\.tools\node\node.exe .\scripts\scale-bench.mjs --suite artifacts --findings 100000 --repeat 3

# D-502：1,000 场景的配置加载 + 校验 + 汇总
.\.tools\node\node.exe .\scripts\scale-bench.mjs --suite config --scenes 1000 --repeat 3

# D-505：核心路径 p95 回归门禁（20% 阈值）
.\.tools\node\node.exe .\scripts\perf-gate.mjs
```

产物与汇总（不提交，重新生成即可）：

- `.tmp/scale-bench/security-100000.sarif`
- `.tmp/scale-bench/report-100000.md`
- `.tmp/scale-bench/report-100000.html`
- `.tmp/scale-bench/config-1000.yaml`、`config-1000-summary.json`
- `.tmp/scale-bench/artifacts-summary.json`、`config-summary.json`

## 1. D-503 大产物：10 万条安全发现

数据集：10 万条确定性 `SecurityFinding`（5 类严重度、5 类扫描器、200 条规则循环，
文件/行号/CWE/CVE/证据/修复建议均填充），挂在 `test/fixtures/report/api.json`
的报告样例上，走真实 `renderMarkdown` / `renderHtml` / `securityFindingsToSarif`
与真实写盘。渲染耗时只统计「生成 + 写盘」，数据集构造另记（约 100ms）。

| 产物 | 3 次耗时（ms） | 中位 | 最小 | 最大 | 输出大小 | 数据集 RSS | 进程峰值 RSS |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| SARIF | 954.7 / 882.1 / 923.7 | **923.7ms** | 882.1ms | 954.7ms | **88.25 MiB**（92,539,784 B） | 119.0 MiB | **935.3 MiB** |
| Markdown | 626.7 / 577.6 / 584.0 | **584.0ms** | 577.6ms | 626.7ms | **32.92 MiB**（34,522,033 B） | 119.6 MiB | **447.3 MiB** |
| HTML | 963.1 / 850.5 / 872.6 | **872.6ms** | 850.5ms | 963.1ms | **56.40 MiB**（59,137,149 B） | 119.2 MiB | **655.8 MiB** |

写入后回读校验：

- SARIF `runs[0].results.length === 100000`；
- Markdown 含「项目安全审查」区块与开放发现汇总；
- HTML 同时含第 1 条与第 100000 条发现的标题（不是只看文件非空）。

观察：

- 10 万条发现**未 OOM**，三类产物单次生成均低于 1.0s（本机、热进程、重复 3 次）。
- **SARIF 是内存热点**：峰值约 0.94 GiB，主要来自完整结果数组 + 两空格缩进 JSON
  字符串的叠加；Markdown / HTML 峰值分别约 0.45 / 0.66 GiB。
- 峰值 RSS 在回读校验**之前**采集；SARIF 校验要 `JSON.parse` 88 MiB 文本，
  若把校验算进去会虚高约 170 MiB，因此不计入本表。
- 产物本身很大（33–88 MiB），这是「每条发现都进报告」的直接结果，不是重复写入。

## 2. D-502 大配置：1,000 场景

配置由脚本确定性生成（1,000 个场景、每场景 1 条 `deterministic` 检查，
`base_url` 指向本机回环），先写 YAML，再走真实 `loadConfig`（YAML 解析 + zod
校验 + 默认值合并），最后统计场景/检查数。

| 3 次耗时（ms） | 中位 | 最小 | 最大 | 输出大小 | 数据集 RSS | 进程峰值 RSS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 241.8 / 170.1 / 165.6 | **170.1ms** | 165.6ms | 241.8ms | 39 B（汇总 JSON） | 47.2 MiB | **123.7 MiB** |

校验：加载结果 `scenes.length === 1000`，汇总中 `checks === 1000`；任一不符即非 0 退出。

边界：这里只测**配置层**（生成、解析、校验、汇总），不启动浏览器、不执行场景；
真实执行链路由 D-302 / D-305 的验收归口。

## 3. D-504 并发写：8 个 run 同时写 `.eyeguard`

单进程并发（`test/run-concurrency.test.ts`，3 个用例）：

- 8 个 `runProject` 并发：8 个唯一 `runId` / 运行目录，`result.json`、`report.md`、
  `report.html`、`config.snapshot.yaml` 全部非空且与返回值一致；
- 8 个视觉缓存键并发写入：全部可读、无交叉污染，清理后文件仍可解析；
- 8 次 `buildTrend` 并发：每次都能看到全部 8 次运行；8 次 `saveTrendReport`
  并发后最终 JSON/Markdown 仍可解析，窗口内运行数为 8。

跨进程并发（`scripts/check-concurrency.mjs --runs 8`，需先 `tsc -p tsconfig.json`）：

```powershell
.\.tools\node\node.exe .\scripts\check-concurrency.mjs --runs 8
```

实测：8 个独立 CLI 进程同时运行同一项目，**8/8 退出码 0、8 个唯一运行目录、
8 份有效 `result.json`**，耗时约 2.3s。

本轮发现并修复的真实缺陷：

- 首次创建 `.eyeguard` 时，多个进程/协程同时 `lstat` 到 ENOENT 再 `mkdir`，
  后到者会收到 `EEXIST` 并让整次运行失败。`src/util.ts` 的 `ensureSafeDir`
  现在容忍 `EEXIST`，随后仍用 `lstat` 校验目标是目录而非符号链接（安全检查未放宽）。
  修复前单进程 8 并发即稳定复现，修复后单进程与跨进程均通过。

边界：

- 并发对象是同一项目、同一配置目录；不同项目并发不在本用例内。
- CLI 通道不分配端口，`.eyeguard` 也不保存端口状态；真实 web 启动的端口冲突
  归 D-302 / W-006，本用例不冒充覆盖。
- 趋势文件采用「最后写入者胜出」，并发保存同一份报告不丢运行记录，但不提供
  多写入者合并语义。
- web 基线的并发批准（图片 + meta + 审批日志）未覆盖，需真实浏览器链路。

## 4. 性能回归门禁（D-505，已强制）

`scripts/perf-gate.mjs` 对 5 条核心纯逻辑/报告路径采样 p95，与
`docs/perf-baseline.json` 比较，**超过基线 20% 即失败**：

| 操作 | 每个样本的工作负载 | 基线 p95（本机） |
| --- | --- | ---: |
| `verdict` | 50 × [500 × `evaluateSceneVerdict`（50 条检查）] | 31.21ms |
| `sarif-1k` | 20 × [1,000 条发现 → SARIF + 2 空格 JSON] | 113.03ms |
| `markdown-1k` | 20 × [1,000 条发现 → `renderMarkdown`] | 106.62ms |
| `html-1k` | 20 × [1,000 条发现 → `renderHtml`] | 101.67ms |
| `config-100` | 8 × [100 场景 → `loadConfig`（YAML + zod）] | 95.51ms |

```powershell
# 比较（默认 20% 阈值）；缺基线/基线非法一律失败闭合
.\.tools\node\node.exe .\scripts\perf-gate.mjs
# 重建基线（只在录制平台生效）
.\.tools\node\node.exe .\scripts\perf-gate.mjs --update
# 自检：注入 25% 退化，必须被拦截
.\.tools\node\node.exe .\scripts\perf-gate.mjs --self-test
```

口径与边界：

- 每个操作在**独立子进程**中热身 2 次后采样 25 次，避免 JIT/GC 互相污染；
  每个样本重复若干轮（见上表），把单样本耗时放大到约 30–110ms，避免 1ms 级
  噪声左右 p95。报告 p95 与中位数，比较只看 p95。
- 比较逻辑在 `src/perf/gate.ts`（有单测）：缺基线、基线 `p95 <= 0`、
  恰好等于阈值都不算通过条件外的放行——缺基线直接失败。
- 基线记录平台（`win32-x64`）、CPU 型号与 Node 版本；平台或 CPU 不一致时
  **明确打印跳过**，不伪造成通过，也不跨机器比较。其它 runner 需用 `--update`
  重建自己的基线。
- 实测稳定性：基线重建后连续 6 轮 compare 全部通过，最大比例 **1.13x**（阈值 1.20x）；
  `--self-test` 用基线 ×1.25 做确定性注入，**5/5** 项被拦截。
- **2026-12-19 盲审复现性说明**：盲审期间并发 Stryker/浏览器使 4 核 CPU 达到 100% 负载，`perf-gate` 连续 3 次失败
  （5/5、5/5、1/5 项超限）；负载回落后空闲复跑 exit 0，5 项比例 1.07 / 0.97 / 0.90 / 1.07 / 1.06（最大 1.07x）。
  结论：门禁逻辑可复现，但 p95 对主机负载敏感，发布前应在空闲/受控 runner 上运行；高负载失败不应被误读为代码退化，
  低负载通过也不外推到其他机器。D-502 同样受负载影响：盲审并行负载下 1,000 场景中位 302.9–551.8ms（历史记录 170.1ms，
  RSS 121.7–123.7 MiB 基本一致），耗时需注明负载条件。
- 本门禁只覆盖上述纯逻辑路径；10 万条发现的大产物（§1）仍用 `scale:artifacts`
  人工跑，尚未纳入 20% 硬门禁（见 §5）。

## 5. 未测项与原因（零静默）

| 范围 | 状态 | 原因 |
| --- | --- | --- |
| 完整 `runProject` + 10 万条发现 | 未跑 | 需要真实扫描器、项目与适配器；本基准只测报告/配置层 |
| 浏览器打开 56 MiB HTML 的渲染耗时 | 未跑 | 需要真实浏览器与版式测量，属于 D-302 真实环境范围 |
| 24h soak、句柄/端口/子进程泄漏（D-501） | 已完成（2026-12-21） | 正式 run `50573675835` 5 段全 success；`soak-state-5`（artifact 17403342937）核验 soak.json status=completed、1432 轮全 pass/0 errors、durationMs=86400001.769、RSS avg 59.1/max 122.1/首末 -55.6MB；api-demo 固定端口 5204 每轮冷启 1432 轮无 EADDRINUSE、每轮回收 start_command 与 job 末尾清理 orphan processes；句柄/子进程/临时目录独立计数未单独采集（限制登记于 `docs/waivers.md` W-004） |
| 8 个 run 并发写 `.eyeguard`（D-504） | 单进程 + 跨进程 CLI 已跑 | 见 `test/run-concurrency.test.ts` 与 `scripts/check-concurrency.mjs`；web 基线并发批准与真实端口未跑 |
| p95 回归门禁（D-505） | 已强制 | `scripts/perf-gate.mjs` 覆盖 5 条核心路径，超基线 20% 失败；10 万条大产物与真实浏览器渲染仍未纳入硬门禁 |
| Linux / macOS / CI runner 上的同规模数据 | 未跑 | 本机为 Windows；跨平台数字需在对应 runner 复跑 |
| 覆盖 `scanner` 真实输出到 SARIF 的全链路 | 未跑 | 基准直接使用 `SecurityFinding`，不经过外部扫描器进程 |
