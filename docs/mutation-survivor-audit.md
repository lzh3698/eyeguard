# 变异测试存活体审计（2026-12-18）

- 范围：10 个已登记变异模块（`.tmp/mutation/*.json`，Windows `win32-x64`，Node v24.22.3，StrykerJS 10.1.1 tap runner）。
- 目的：按零静默口径逐模块/逐文件清点存活（`Survived`）与无覆盖（`NoCoverage`）变异，记录等价豁免数。
- **审计结论**：已逐条审计并登记等价豁免 **2 条**（均为 `diff-compare` 的循环边界变异）；其余 **2432 存活 + 1289 无覆盖**仍保留为「待补测试证据」，未做等价性判定。豁免不调整 mutation score、不跳过门禁。
- 口径：mutation score = (Killed + Timeout) / total；covered = (Killed + Timeout) / (total − NoCoverage)。

## 1. 按模块汇总

| 模块 | 变异体 | 杀死 | 超时 | 存活 | 无覆盖 | 错误 | mutation score | covered | 等价豁免 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `verdict-engine` | 735 | 667 | 0 | 68 | 0 | 0 | 90.75% | 90.75% | 0 |
| `matrices` | 183 | 183 | 0 | 0 | 0 | 0 | 100.00% | 100.00% | 0 |
| `evaluate` | 654 | 504 | 0 | 138 | 12 | 0 | 77.06% | 78.50% | 0 |
| `diff-compare` | 80 | 74 | 4 | 2 | 0 | 0 | 97.50% | 97.50% | 2 |
| `diff-adapter` | 1906 | 1606 | 46 | 229 | 25 | 0 | 86.67% | 87.83% | 0 |
| `baseline` | 933 | 807 | 0 | 115 | 11 | 0 | 86.50% | 87.53% | 0 |
| `spec` | 774 | 649 | 0 | 115 | 10 | 0 | 83.85% | 84.95% | 0 |
| `report` | 7112 | 5022 | 0 | 939 | 1151 | 0 | 70.61% | 84.25% | 0 |
| `config` | 6083 | 5313 | 0 | 723 | 47 | 0 | 87.34% | 88.02% | 0 |
| `run` | 593 | 441 | 14 | 105 | 33 | 0 | 76.73% | 81.25% | 0 |
| **合计** | **19053** | **15266** | **64** | **2434** | **1289** | **0** | **80.46%** | **86.30%** | **2** |

## 2. 按文件清点

| 模块 | 编译产物路径 | 变异体 | 存活 | 无覆盖 | 等价豁免 |
| --- | --- | ---: | ---: | ---: | ---: |
| `verdict-engine` | `src/verdict/engine.js` | 735 | 68 | 0 | 0 |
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

- 两条豁免均为 `i < mask.length` 改为 `i <= mask.length`：`mask` 为定长 `Uint8Array`，越界读取返回 `undefined`，两个循环分别执行 `=== 1` / `!== 1` 判断，均不会改变计数或像素写入。已逐条对照编译后 JS 与 typed array 语义；独立人工复核如否定结论应立即撤回豁免并补测。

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
- 当前只完成 `diff-compare` 单个模块 2 条等价豁免的逐条审计；其余存活/无覆盖变异未审计，不得据此主张 D-403 完成。后续如主张某个存活体为等价变异，必须先在本节逐条登记理由与审计人，不能整批豁免。
- WSL Ubuntu 本轮未重跑变异测试，分数仅 Windows 实测；当前 CI 的 10 模块全量结果尚未回填（未主动轮询 GitHub）。
