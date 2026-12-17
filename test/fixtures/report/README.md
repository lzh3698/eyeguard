# 报告 golden 样例

`test/report-golden.test.ts` 用这里的 4 个运行结果重放报告渲染，并与
`test/golden/report/` 中的 Markdown / HTML 逐字节比对；`test/report-targeted.test.ts`
另外比对控制台摘要与复核归因 JSON。

| 样例 | 来源运行 | 覆盖重点 |
| --- | --- | --- |
| `web.json` | `.tmp/acceptance` 的 `acceptance-20261213-094351-…` | Web 场景、视觉投票、检查项 |
| `api.json` | `.tmp/acceptance-adapters` 的 `adapters-api-metamorphic-20261213-094416-…` | API 适配器证据、多场景、元数据 |
| `cli.json` | `.tmp/acceptance-adapters` 的 `adapters-cli-20261213-094425-…` | CLI 适配器、动作序列、双场景 |
| `rich.json` | 由下表 13 个真实场景拼装 + 真实探索/因果/联合/共识/规格/例外/安全结果 | 报告全部场景区块与顶层区块 |

`rich.json` 是刻意的**合成样例**：场景数组来自下列真实运行，各字段保持真实值，
只把场景 `name` 加上 `sN-` 前缀并在末尾挂载真实的上层结果；路径替换为 `<workspace>`。

| 序号 | 来源 | 覆盖重点 |
| --- | --- | --- |
| s0 | `.tmp/acceptance-video-evidence` 的 `flicker` | 录屏、视觉时间线、视频证据 |
| s1 | `.tmp/acceptance-p2e` 的 `p2e-pass-…` | 探针与游历 |
| s2 | `.tmp/acceptance-probe-series` 的 `jitter` | 探针序列 |
| s3 | `.tmp/acceptance-p2d` 的 `p2d-static-…` | 时序断言 |
| s4 | `.tmp/acceptance-game-visual` 的 `replay-race` | 重放一致性 |
| s5 | `.tmp/acceptance-game-visual` 的 `scripted-wrong-window` | 剧本检查 |
| s6 | `.tmp/acceptance-desktop-game3d` 的 `保存流程` | 桌面动作 |
| s7 | `.tmp/acceptance-p3a` 的 `hil-recovery` | 嵌入式 HIL |
| s8 | `.tmp/acceptance-matrix` 的 `buggy-suite` | 库运行 |
| s9 | `.tmp/acceptance-p3j` 的 `fast-load` | 性能负载 |
| s10 | `.tmp/acceptance-p3m` 的 `page` | 截图与基线 |
| s11 | `.tmp/acceptance` 的 `console-error` | 控制台/网络错误采集 |
| s12 | `.tmp/acceptance-p2c` 的 `home` | 评审/批评器输出 |

分支样例（用于报告模块变异测试，全部由真实运行结果派生或对 `rich.json` 的字段补丁）：

- `scene-variants.json`：59 个候选场景（按 `checks/actions/capture/baseline/…` 等键从 `.tmp` 真实运行中挑选非空样本，另加 9 个空数组变体），生成时过滤掉渲染会抛错的旧 schema 场景并去重，保留 48 个。
- `scene-variant-hashes.json`：上述 48 个场景的 Markdown / HTML sha256 快照。
- `result-variants.json`：231 个结果级补丁（顶层区块删除、summary 数值、状态枚举、产物数组、成本、探索/混沌/Bug 历史/基线漂移等分支），对 `rich.json` 应用后渲染。
- `result-variant-hashes.json`：上述 231 个变体的 Markdown / HTML / 控制台摘要 / 复核归因 JSON sha256 快照。
- `review-rule-cases.json` / `review-rule-hashes.json`：48 条复核规则触发原因与归因输出哈希。

这些样例只做**存在性/分支渲染与快照稳定性**断言；哈希不一致时用
`UPDATE_GOLDEN=1 node --test .tmp/test-build/test/report-variants.test.js`（或对应的
`report-result-variants` / `report-review-rules` 测试）重生成，并在提交说明中给出差异原因。

约定：

- 单运行样例是 `result.json` 的结构化副本，仅把本机工作区绝对路径替换为 `<workspace>`，
  其余字段保持真实运行原样；`rich.json` 的合成规则见上表。
- 输出必须逐字节稳定；确认改动符合预期后，用
  `UPDATE_GOLDEN=1 node --test .tmp/test-build/test/report-golden.test.js` 重生成 golden，
  并在提交说明中给出差异原因。
- 不在测试里静默跳过样例：缺文件或 golden 不一致都直接失败。
