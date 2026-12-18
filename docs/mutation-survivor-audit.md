# 变异测试存活体审计（2026-12-18）

- 范围：10 个已登记变异模块（`.tmp/mutation/*.json`，Windows `win32-x64`，Node v24.22.3，StrykerJS 10.1.1 tap runner）。
- 目的：按零静默口径逐模块/逐文件清点存活（`Survived`）与无覆盖（`NoCoverage`）变异，记录等价豁免数。
- **审计结论**：已逐条审计并登记等价豁免 **14 条**（`diff-compare` 2 条、`verdict-engine` 12 条）；其余 **2366 存活 + 1289 无覆盖**仍保留为「待补测试证据」，未做等价性判定。豁免不调整 mutation score、不跳过门禁。
- 口径：mutation score = (Killed + Timeout) / total；covered = (Killed + Timeout) / (total − NoCoverage)。

## 1. 按模块汇总

| 模块 | 变异体 | 杀死 | 超时 | 存活 | 无覆盖 | 错误 | mutation score | covered | 等价豁免 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `verdict-engine` | 735 | 721 | 0 | 14 | 0 | 0 | 98.10% | 98.10% | 12 |
| `matrices` | 183 | 183 | 0 | 0 | 0 | 0 | 100.00% | 100.00% | 0 |
| `evaluate` | 654 | 504 | 0 | 138 | 12 | 0 | 77.06% | 78.50% | 0 |
| `diff-compare` | 80 | 74 | 4 | 2 | 0 | 0 | 97.50% | 97.50% | 2 |
| `diff-adapter` | 1906 | 1606 | 46 | 229 | 25 | 0 | 86.67% | 87.83% | 0 |
| `baseline` | 933 | 807 | 0 | 115 | 11 | 0 | 86.50% | 87.53% | 0 |
| `spec` | 774 | 649 | 0 | 115 | 10 | 0 | 83.85% | 84.95% | 0 |
| `report` | 7112 | 5022 | 0 | 939 | 1151 | 0 | 70.61% | 84.25% | 0 |
| `config` | 6083 | 5313 | 0 | 723 | 47 | 0 | 87.34% | 88.02% | 0 |
| `run` | 593 | 441 | 14 | 105 | 33 | 0 | 76.73% | 81.25% | 0 |
| **合计** | **19053** | **15320** | **64** | **2380** | **1289** | **0** | **80.74%** | **86.60%** | **14** |

## 2. 按文件清点

| 模块 | 编译产物路径 | 变异体 | 存活 | 无覆盖 | 等价豁免 |
| --- | --- | ---: | ---: | ---: | ---: |
| `verdict-engine` | `src/verdict/engine.js` | 735 | 14 | 0 | 12 |
| `matrices` | `src/coverage/matrices.js` | 183 | 0 | 0 | 0 |
| `evaluate` | `src/adapters/evaluate.js` | 654 | 138 | 12 | 0 |
| `diff-compare` | `src/diff/compare.js` | 80 | 2 | 0 | 2 |
| `diff-adapter` | `src/diff/adapter.js` | 1906 | 229 | 25 | 0 |
| `baseline` | `src/baseline/governance.js` | 538 | 54 | 7 | 0 |
| `baseline` | `src/baseline/perf.js` | 214 | 32 | 3 | 0 |
| `baseline` | `src/baseline/store.js` | 98 | 20 | 1 | 0 |
| `baseline` | `src/baseline/approve.js` | 24 | 7 | 0 | 0 |
| `baseline` | `src/baseline/run-store.js` | 59 | 2 | 0 | 0 |
| `spec` | `src/spec/baselines.js` | 237 | 25 | 2 | 0 |
| `spec` | `src/spec/engine.js` | 537 | 90 | 8 | 0 |
| `report` | `src/report/metrics.js` | 226 | 95 | 10 | 0 |
| `report` | `src/report/partials/html/common.js` | 77 | 6 | 27 | 0 |
| `report` | `src/report/partials/html/document.js` | 669 | 65 | 30 | 0 |
| `report` | `src/report/partials/html/explore.js` | 522 | 60 | 117 | 0 |
| `report` | `src/report/partials/html/run.js` | 499 | 80 | 132 | 0 |
| `report` | `src/report/partials/html/scene.js` | 922 | 102 | 244 | 0 |
| `report` | `src/report/partials/markdown/common.js` | 106 | 15 | 42 | 0 |
| `report` | `src/report/partials/markdown/document.js` | 628 | 63 | 34 | 0 |
| `report` | `src/report/partials/markdown/explore.js` | 549 | 67 | 107 | 0 |
| `report` | `src/report/partials/markdown/run.js` | 434 | 55 | 98 | 0 |
| `report` | `src/report/partials/markdown/scene.js` | 838 | 87 | 232 | 0 |
| `report` | `src/report/review.js` | 660 | 86 | 15 | 0 |
| `report` | `src/report/summary.js` | 839 | 125 | 62 | 0 |
| `report` | `src/report/triage.js` | 143 | 33 | 1 | 0 |
| `config` | `src/config/actions.js` | 1270 | 144 | 3 | 0 |
| `config` | `src/config/adapters.js` | 913 | 74 | 2 | 0 |
| `config` | `src/config/joint.js` | 798 | 134 | 5 | 0 |
| `config` | `src/config/load.js` | 593 | 149 | 32 | 0 |
| `config` | `src/config/primitives.js` | 147 | 13 | 5 | 0 |
| `config` | `src/config/scenes.js` | 371 | 14 | 0 | 0 |
| `config` | `src/config/security.js` | 1057 | 119 | 0 | 0 |
| `config` | `src/config/template.js` | 25 | 7 | 0 | 0 |
| `config` | `src/config/vision-provider.js` | 72 | 7 | 0 | 0 |
| `config` | `src/config/vision.js` | 395 | 14 | 0 | 0 |
| `config` | `src/config/web.js` | 442 | 48 | 0 | 0 |
| `run` | `src/run.js` | 593 | 105 | 33 | 0 |

## 3. 等价豁免逐条登记

| 模块 | 变异 ID | 编译产物:行 | 变异算子 | 替换 | 判定 | 逐条理由 | 审计日期 |
| --- | ---: | --- | --- | --- | --- | --- | --- |
| `diff-compare` | 42 | `src/diff/compare.js:44` | EqualityOperator | `i <= mask.length` | 等价（输出不变） | `mask` 是 `Uint8Array`；多出的一次迭代 `mask[mask.length]` 返回 `undefined`，`undefined === 1` 为 false，`ignoredPixels` 不增加，循环内无其它副作用，统计结果不变。 | 2026-12-18 |
| `diff-compare` | 51 | `src/diff/compare.js:50` | EqualityOperator | `i <= mask.length` | 等价（输出不变） | `mask` 是 `Uint8Array`；多出的一次迭代 `mask[mask.length]` 返回 `undefined`，`undefined !== 1` 为 true，立即 `continue`，不会写越界像素，差异输出不变。 | 2026-12-18 |
| `verdict-engine` | 4 | `src/verdict/engine.js:4` | EqualityOperator | `rank[a] > rank[b]` | 等价（输出不变） | `worst(a,b)` 只在 rank 相等时改变返回对象；相等 rank 对应同一个 Verdict 字符串，返回 a 或 b 结果相同，最终 verdict 不变。 | 2026-12-18 |
| `verdict-engine` | 317 | `src/verdict/engine.js:107` | ConditionalExpression | `true` | 等价（输出不变） | 该条件只在 `layoutScore` 有定义且 <3 时成立；未定义时 `undefined < 3` 为 false，把 `!== undefined` 改为 true 仍为 false，低分分支不进入。 | 2026-12-18 |
| `verdict-engine` | 324 | `src/verdict/engine.js:108` | ConditionalExpression | `true` | 等价（输出不变） | 该条件只在 `aestheticScore` 有定义且 <3 时成立；未定义时 `undefined < 3` 为 false，把 `!== undefined` 改为 true 仍为 false，低分分支不进入。 | 2026-12-18 |
| `verdict-engine` | 453 | `src/verdict/engine.js:150` | OptionalChaining | `input.visualTimeline.suppression.candidates` | 等价（输出不变） | 进入该分支的前提是 `suppression?.escalated > 0`；suppression 为 undefined 时 escalated 为 0，分支不可达，因此可选链与直接访问行为一致。 | 2026-12-18 |
| `verdict-engine` | 454 | `src/verdict/engine.js:150` | ArrayDeclaration | `["Stryker was here"]` | 等价（输出不变） | fallback 只在 candidates 为 undefined 时使用；占位字符串随后被 `.filter(item => item.escalate)` 丢弃（字符串没有 escalate 属性），sample 仍为空。 | 2026-12-18 |
| `verdict-engine` | 614 | `src/verdict/engine.js:207` | ConditionalExpression | `true` | 等价（输出不变） | traversals 为 undefined 时 `input.traversals && true` 仍为 false；空数组进入分支但 findings/incomplete 均为 0，不产生 reason/verdict 变化；非空数组两条件都为 true。 | 2026-12-18 |
| `verdict-engine` | 615 | `src/verdict/engine.js:207` | EqualityOperator | `input.traversals.length >= 0` | 等价（输出不变） | 数组 length 恒 ≥0：非空时与 >0 等价；空数组进入分支后 findings/incomplete 均为 0，无输出；undefined 仍被前一项短路。 | 2026-12-18 |
| `verdict-engine` | 677 | `src/verdict/engine.js:222` | ConditionalExpression | `false` | 等价（输出不变） | baseline.status 为 not_applicable 时，后续 else-if 只匹配 candidate/mismatch/missing，均不命中；跳过第一条空分支不改变 reasons/verdict。 | 2026-12-18 |
| `verdict-engine` | 679 | `src/verdict/engine.js:222` | StringLiteral | `""` | 等价（输出不变） | status 为 not_applicable 时改成与空串比较为 false，后续 else-if 均不命中；空串状态同样不命中，输出不变。 | 2026-12-18 |
| `verdict-engine` | 719 | `src/verdict/engine.js:243` | ConditionalExpression | `false` | 等价（输出不变） | diff.status 为 not_applicable 时，后续 else-if 只匹配 no_screenshot/no_baseline/size_mismatch/error/compared，均不命中；跳过第一条空分支不改变输出。 | 2026-12-18 |
| `verdict-engine` | 721 | `src/verdict/engine.js:243` | StringLiteral | `""` | 等价（输出不变） | status 为 not_applicable 时改成与空串比较为 false，后续 else-if 均不命中；空串状态同样不命中，输出不变。 | 2026-12-18 |
| `verdict-engine` | 757 | `src/verdict/engine.js:260` | ConditionalExpression | `true` | 等价（输出不变） | 前置分支已捕获 not_applicable/no_screenshot/no_baseline/size_mismatch/error，只有 compared 会到达该 else-if；对有效状态集合设为 true 行为一致。 | 2026-12-18 |

- 以上豁免均逐条对照编译后 JS、替换算子与运行时语义：`diff-compare` 为 `Uint8Array` 越界读取；`verdict-engine` 为短路/同一 verdict/不可达分支。独立人工复核如否定结论应立即撤回豁免并补测。
- `verdict-engine` 仍有 2 个存活体（id 306 的 `seriousIssues` 链、id 660 的 traversal 过滤谓词）未判定为等价，保留为待补测试/工具复核；不计入豁免。

## 4. 复现与限制

```powershell
..tools
ode
ode.exe .
ode_modules	ypescriptin	sc -p tsconfig.test.json
..tools
ode
ode.exe .
ode_modules@stryker-mutatorcoreinstryker.js run stryker.conf.json
..tools
ode
ode.exe .
ode_modules@stryker-mutatorcoreinstryker.js run stryker.matrices.json
..tools
ode
ode.exe .
ode_modules@stryker-mutatorcoreinstryker.js run stryker.evaluate.json
..tools
ode
ode.exe .
ode_modules@stryker-mutatorcoreinstryker.js run stryker.diff.json
..tools
ode
ode.exe .
ode_modules@stryker-mutatorcoreinstryker.js run stryker.diff-adapter.json
..tools
ode
ode.exe .
ode_modules@stryker-mutatorcoreinstryker.js run stryker.baseline.json
..tools
ode
ode.exe .
ode_modules@stryker-mutatorcoreinstryker.js run stryker.spec.json
..tools
ode
ode.exe .
ode_modules@stryker-mutatorcoreinstryker.js run stryker.report.json
..tools
ode
ode.exe .
ode_modules@stryker-mutatorcoreinstryker.js run stryker.config.json
..tools
ode
ode.exe .
ode_modules@stryker-mutatorcoreinstryker.js run stryker.run.json
```

- 每个变异的 `mutatorName`、状态、替换文本与编译后 JS 行列号在 `.tmp/mutation/<module>.json`。
- 当前完成 `diff-compare`（2 条）与 `verdict-engine`（12 条）的逐条等价审计；其余存活/无覆盖变异未审计，不得据此主张 D-403 完成。后续如主张某个存活体为等价变异，必须先在本节逐条登记理由与审计人，不能整批豁免。
- WSL Ubuntu 本轮未重跑变异测试，分数仅 Windows 实测；当前 CI 的 10 模块全量结果尚未回填（未主动轮询 GitHub）。
