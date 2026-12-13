# ADR-0003：报告模板分片与 golden 快照

- 状态：已接受
- 日期：2026-12-13（D-104 落地）
- 相关：`src/report/html.ts`、`src/report/markdown.ts`、`src/report/partials/*`、
  `test/report-golden.test.ts`、`test/fixtures/report/*`、`test/golden/report/*`

## 背景

`report/html.ts`（1,815 非空行）与 `report/markdown.ts`（1,514 非空行）各自是一个
巨型模板函数集合：标签、格式化、场景区块、运行区块、探索/因果区块混在一起。
改动任一区块都要在整文件中定位；报告输出又缺少逐字节回归，模板重构无法证明
「只搬不改」。

## 决策

入口文件收敛为薄壳，模板按**归属层级**拆到 `partials/`：

```text
report/
  html.ts       → export { renderHtml } from './partials/html/document.js'
  markdown.ts   → export { renderMarkdown } from './partials/markdown/document.js'
  partials/
    html/{common,scene,run,explore,document}.ts
    markdown/{common,scene,run,explore,document}.ts
```

| 分片 | 归属 |
| --- | --- |
| `common` | 状态/严重度标签、`formatCost`、`describePerfBaseline` 等纯格式化工具 |
| `scene` | 单个场景内的采集、检查、视觉、录屏、时域、探针区块 |
| `run` | 运行级区块：安全、共识、规格、门禁、适配器差异、联合场景 |
| `explore` | 探索/混沌/因果区块 |
| `document` | 整份文档骨架与上述区块的编排 |

约束：

1. **单向分层**：`common` 不 import 其他分片；`scene` / `run` / `explore` 只 import
   `common`；`document` 可以 import 全部。禁止 `scene` 与 `run` 互相 import。
2. **入口无逻辑**：`html.ts` / `markdown.ts` 只做再导出，不新增条件、循环或模板拼接。
3. **输出逐字节稳定**：任何模板改动都必须让 3 个 golden 样例继续通过，或在明确
   确认后重生成 golden，并说明差异原因。
4. **转义是硬约束**：用户可控文本进入 HTML 前必须经过 `escapeHtml`；分片化不得
   以「这个字段应该安全」为理由绕过。
5. **新增区块**：先判断属于 scene / run / explore，再在 `document` 接线；同时补
   fixture 覆盖与 golden，不能让新分支只存在于某个未测运行里。

## golden 机制

- 样例：`test/fixtures/report/{web,api,cli}.json`，来自真实运行，仅把本机工作区绝对
  路径替换为 `<workspace>`。
- golden：`test/golden/report/<sample>.{html,md}`。
- 测试：`test/report-golden.test.ts` 渲染后逐字节比较；缺少 fixture/golden 直接失败，
  不静默跳过。
- 更新：`UPDATE_GOLDEN=1 node --test .tmp/test-build/test/report-golden.test.js`，
  必须人工确认差异后提交。

## 后果

- 最大分片 567 非空行，10 个分片全部低于 700 行；入口各 1 行。
- 报告语义未变：拆分前后 6 份输出字节相同。
- 单测分支基线 62.50% → 59.13% 是 c8 首次为两个超大文件映射分支造成的**口径修正**
  （新增 504 个分支分母、覆盖 166），不是覆盖回退；行/函数覆盖同时上升。
- 测试现在能锁定整份报告输出，后续做 XSS/旧 schema 补测（D-202）时有稳定基线。

## 证据

- 提交 `9dfd6c7`；`npm test` 492/492；`test/report-golden.test.ts` 2 个用例
  （3 样例 × 2 格式 + 分片结构断言）。
- 覆盖率与口径说明见 `docs/coverage-ledger.md` 第 7 节与 `docs/depth-backlog.md` D-104。

## 未决 / 例外

- golden 只覆盖 3 个真实运行，未覆盖的极端字段组合仍由 D-202 的定向用例补齐。
- 分片继续增长时按同一分层再拆；不允许为了「保持单文件」把区块塞回 `document`。
