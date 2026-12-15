# 规模与长稳基线（D-502 / D-503）

- 建立日期：2026-12-15
- 执行环境：Windows `win32-x64` 本机，Node **v24.22.3**（`.tools/node`）
- 脚本：`scripts/scale-bench.mjs`（每个阶段在独立子进程中执行）
- 本文件只登记**本机实测**；CI 常态化、24h 长稳与并发写仍按
  `docs/waivers.md` W-004 / W-007 记账。

## 复现命令

```powershell
.\.tools\node\node.exe .\node_modules\typescript\bin\tsc -p tsconfig.json

# D-503：10 万条安全发现的 SARIF / Markdown / HTML
.\.tools\node\node.exe .\scripts\scale-bench.mjs --suite artifacts --findings 100000 --repeat 3

# D-502：1,000 场景的配置加载 + 校验 + 汇总
.\.tools\node\node.exe .\scripts\scale-bench.mjs --suite config --scenes 1000 --repeat 3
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

## 3. 阈值候选（尚未强制）

以下是本机基线推导出的**候选预算**，只用于 D-505 设计，当前没有门禁强制，
也不代表其他机器/CI 能通过：

| 范围 | 候选耗时上限 | 候选 RSS 上限 |
| --- | ---: | ---: |
| 10 万条发现 SARIF | p95 ≤ 1,500ms | ≤ 1.2 GiB |
| 10 万条发现 Markdown | p95 ≤ 1,200ms | ≤ 1.0 GiB |
| 10 万条发现 HTML | p95 ≤ 1,500ms | ≤ 1.2 GiB |
| 1,000 场景配置加载 | p95 ≤ 500ms | ≤ 256 MiB |

D-505 落地时应先把上述值写进基线文件，再按「超过基线 20% 失败」实现门禁；
在门禁实现前，任何发布声明不得引用本节数字作为回归保证。

## 4. 未测项与原因（零静默）

| 范围 | 状态 | 原因 |
| --- | --- | --- |
| 完整 `runProject` + 10 万条发现 | 未跑 | 需要真实扫描器、项目与适配器；本基准只测报告/配置层 |
| 浏览器打开 56 MiB HTML 的渲染耗时 | 未跑 | 需要真实浏览器与版式测量，属于 D-302 真实环境范围 |
| 24h soak、句柄/端口/子进程泄漏（D-501） | 未跑 | 需要长时间独占机器；`soak` 能力已有，未按 24h 执行 |
| 8 个 run 并发写 `.eyguard`（D-504） | 未跑 | 需要并发编排与冲突检测，另行实现 |
| p95 回归门禁（D-505） | 未实现 | 当前只有单次基线，尚未固定核心路径与采样窗口 |
| Linux / macOS / CI runner 上的同规模数据 | 未跑 | 本机为 Windows；跨平台数字需在对应 runner 复跑 |
| 覆盖 `scanner` 真实输出到 SARIF 的全链路 | 未跑 | 基准直接使用 `SecurityFinding`，不经过外部扫描器进程 |
