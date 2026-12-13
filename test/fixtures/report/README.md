# 报告 golden 样例

`test/report-golden.test.ts` 用这里的 3 个真实运行结果重放报告渲染，并与
`test/golden/report/` 中的 Markdown / HTML 逐字节比对。

| 样例 | 来源运行 | 覆盖重点 |
| --- | --- | --- |
| `web.json` | `.tmp/acceptance` 的 `acceptance-20261213-094351-…` | Web 场景、视觉投票、检查项 |
| `api.json` | `.tmp/acceptance-adapters` 的 `adapters-api-metamorphic-20261213-094416-…` | API 适配器证据、多场景、元数据 |
| `cli.json` | `.tmp/acceptance-adapters` 的 `adapters-cli-20261213-094425-…` | CLI 适配器、动作序列、双场景 |

约定：

- 样例是 `result.json` 的结构化副本，仅把本机工作区绝对路径替换为 `<workspace>`，
  其余字段保持真实运行原样。
- 输出必须逐字节稳定；确认改动符合预期后，用
  `UPDATE_GOLDEN=1 node --test .tmp/test-build/test/report-golden.test.js` 重生成 golden，
  并在提交说明中给出差异原因。
- 不在测试里静默跳过样例：缺文件或 golden 不一致都直接失败。
