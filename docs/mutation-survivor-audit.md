# 变异测试存活体审计（2026-12-19）

- 范围：10 个已登记变异模块（`.tmp/mutation/*.json`，Windows `win32-x64`，Node v24.22.3，StrykerJS 10.1.1 tap runner）。
- 目的：按零静默口径逐模块/逐文件清点存活（`Survived`）与无覆盖（`NoCoverage`）变异，记录等价豁免数。
- **审计结论**：已逐条审计并登记等价豁免 **33 条**（`verdict-engine` 13 条（存活 13）、`diff-compare` 2 条（存活 2）、`run` 18 条（存活 16、无覆盖 2）；其中存活 31 条、无覆盖 2 条）；其余 **2154 存活 + 1245 无覆盖**仍保留为「待补测试证据」，未做等价性判定。豁免不调整 mutation score、不跳过门禁。2026-12-19 重跑 `verdict-engine`：新增 `<` 游历状态边界断言杀死变异 660（722 杀死、13 存活、0 无覆盖、0 错误，98.23%），剩余 13 个存活体全部已逐条审计（12 条原有 + 450 语法等价）。2026-12-19 `evaluate` 三批审计共补测 4 个顶层测试（description/type 数组/边界；getPath/规则 skip/uniqueItems BigInt/沙箱属性与超时；length/20 元素 p95/单关键字/enum 对象深比较），613 杀死 + 1 超时、39 存活、1 无覆盖、0 错误，77.06%→**93.88%**，剩余 39 存活 + 1 无覆盖待继续逐条审计。
- 口径：mutation score = (Killed + Timeout) / total；covered = (Killed + Timeout) / (total − NoCoverage)。

## 1. 按模块汇总

| 模块 | 变异体 | 杀死 | 超时 | 存活 | 无覆盖 | 错误 | mutation score | covered | 等价豁免 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `verdict-engine` | 735 | 722 | 0 | 13 | 0 | 0 | 98.23% | 98.23% | 13 |
| `matrices` | 183 | 183 | 0 | 0 | 0 | 0 | 100.00% | 100.00% | 0 |
| `evaluate` | 654 | 613 | 1 | 39 | 1 | 0 | 93.88% | 94.03% | 0 |
| `diff-compare` | 80 | 74 | 4 | 2 | 0 | 0 | 97.50% | 97.50% | 2 |
| `diff-adapter` | 1906 | 1606 | 46 | 229 | 25 | 0 | 86.67% | 87.83% | 0 |
| `baseline` | 933 | 807 | 0 | 115 | 11 | 0 | 86.50% | 87.53% | 0 |
| `spec` | 774 | 649 | 0 | 115 | 10 | 0 | 83.85% | 84.95% | 0 |
| `report` | 7112 | 5022 | 0 | 939 | 1151 | 0 | 70.61% | 84.25% | 0 |
| `config` | 6083 | 5313 | 0 | 723 | 47 | 0 | 87.34% | 88.02% | 0 |
| `run` | 593 | 563 | 12 | 16 | 2 | 0 | 96.96% | 97.29% | 18 |
| **合计** | **19053** | **15552** | **63** | **2185** | **1247** | **0** | **81.96%** | **87.70%** | **33** |

## 2. 按文件清点

| 模块 | 编译产物路径 | 变异体 | 存活 | 无覆盖 | 等价豁免 |
| --- | --- | ---: | ---: | ---: | ---: |
| `verdict-engine` | `src/verdict/engine.js` | 735 | 13 | 0 | 13 |
| `matrices` | `src/coverage/matrices.js` | 183 | 0 | 0 | 0 |
| `evaluate` | `src/adapters/evaluate.js` | 654 | 39 | 1 | 0 |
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
| `run` | `src/run.js` | 593 | 16 | 2 | 18 |

## 3. 等价豁免逐条登记

| 模块 | 变异 ID | 实际状态 | 编译产物:行 | 变异算子 | 替换 | 判定 | 逐条理由 | 审计日期 |
| --- | ---: | --- | --- | --- | --- | --- | --- | --- |
| `verdict-engine` | 4 | Survived | `src/verdict/engine.js:4` | EqualityOperator | `rank[a] > rank[b]` | 等价（输出不变） | `worst(a,b)` 只在 rank 相等时改变返回对象；相等 rank 对应同一个 Verdict 字符串，返回 a 或 b 结果相同，最终 verdict 不变。 | 2026-12-18 |
| `verdict-engine` | 317 | Survived | `src/verdict/engine.js:107` | ConditionalExpression | `true` | 等价（输出不变） | 该条件只在 `layoutScore` 有定义且 <3 时成立；未定义时 `undefined < 3` 为 false，把 `!== undefined` 改为 true 仍为 false，低分分支不进入。 | 2026-12-18 |
| `verdict-engine` | 324 | Survived | `src/verdict/engine.js:108` | ConditionalExpression | `true` | 等价（输出不变） | 该条件只在 `aestheticScore` 有定义且 <3 时成立；未定义时 `undefined < 3` 为 false，把 `!== undefined` 改为 true 仍为 false，低分分支不进入。 | 2026-12-18 |
| `verdict-engine` | 450 | Survived | `src/verdict/engine.js:150` | MethodExpression | `.filter((item) => item.escalate)` → `.filter(item => item.escalate)` | 等价（语法等价） | 单参数箭头函数去掉参数括号只改变语法书写，函数体与 `.filter` 运行语义完全相同，输出不变。 | 2026-12-19 |
| `verdict-engine` | 453 | Survived | `src/verdict/engine.js:150` | OptionalChaining | `input.visualTimeline.suppression.candidates` | 等价（输出不变） | 进入该分支的前提是 `suppression?.escalated > 0`；suppression 为 undefined 时 escalated 为 0，分支不可达，因此可选链与直接访问行为一致。 | 2026-12-18 |
| `verdict-engine` | 454 | Survived | `src/verdict/engine.js:150` | ArrayDeclaration | `["Stryker was here"]` | 等价（输出不变） | fallback 只在 candidates 为 undefined 时使用；占位字符串随后被 `.filter(item => item.escalate)` 丢弃（字符串没有 escalate 属性），sample 仍为空。 | 2026-12-18 |
| `verdict-engine` | 614 | Survived | `src/verdict/engine.js:207` | ConditionalExpression | `true` | 等价（输出不变） | traversals 为 undefined 时 `input.traversals && true` 仍为 false；空数组进入分支但 findings/incomplete 均为 0，不产生 reason/verdict 变化；非空数组两条件都为 true。 | 2026-12-18 |
| `verdict-engine` | 615 | Survived | `src/verdict/engine.js:207` | EqualityOperator | `input.traversals.length >= 0` | 等价（输出不变） | 数组 length 恒 ≥0：非空时与 >0 等价；空数组进入分支后 findings/incomplete 均为 0，无输出；undefined 仍被前一项短路。 | 2026-12-18 |
| `verdict-engine` | 677 | Survived | `src/verdict/engine.js:222` | ConditionalExpression | `false` | 等价（输出不变） | baseline.status 为 not_applicable 时，后续 else-if 只匹配 candidate/mismatch/missing，均不命中；跳过第一条空分支不改变 reasons/verdict。 | 2026-12-18 |
| `verdict-engine` | 679 | Survived | `src/verdict/engine.js:222` | StringLiteral | `""` | 等价（输出不变） | status 为 not_applicable 时改成与空串比较为 false，后续 else-if 均不命中；空串状态同样不命中，输出不变。 | 2026-12-18 |
| `verdict-engine` | 719 | Survived | `src/verdict/engine.js:243` | ConditionalExpression | `false` | 等价（输出不变） | diff.status 为 not_applicable 时，后续 else-if 只匹配 no_screenshot/no_baseline/size_mismatch/error/compared，均不命中；跳过第一条空分支不改变输出。 | 2026-12-18 |
| `verdict-engine` | 721 | Survived | `src/verdict/engine.js:243` | StringLiteral | `""` | 等价（输出不变） | status 为 not_applicable 时改成与空串比较为 false，后续 else-if 均不命中；空串状态同样不命中，输出不变。 | 2026-12-18 |
| `verdict-engine` | 757 | Survived | `src/verdict/engine.js:260` | ConditionalExpression | `true` | 等价（输出不变） | 前置分支已捕获 not_applicable/no_screenshot/no_baseline/size_mismatch/error，只有 compared 会到达该 else-if；对有效状态集合设为 true 行为一致。 | 2026-12-18 |
| `diff-compare` | 42 | Survived | `src/diff/compare.js:44` | EqualityOperator | `i <= mask.length` | 等价（输出不变） | `mask` 是 `Uint8Array`；多出的一次迭代 `mask[mask.length]` 返回 `undefined`，`undefined === 1` 为 false，`ignoredPixels` 不增加，循环内无其它副作用，统计结果不变。 | 2026-12-18 |
| `diff-compare` | 51 | Survived | `src/diff/compare.js:50` | EqualityOperator | `i <= mask.length` | 等价（输出不变） | `mask` 是 `Uint8Array`；多出的一次迭代 `mask[mask.length]` 返回 `undefined`，`undefined !== 1` 为 true，立即 `continue`，不会写越界像素，差异输出不变。 | 2026-12-18 |
| `run` | 6 | Survived | `src/run.js:36` | StringLiteral | `""` | 等价（输出不变） | `writeFile` 编码参数 `'utf8'` 改为空串时按 Node 默认编码处理，实测写入内容一致，配置快照输出不变。 | 2026-12-19 |
| `run` | 8 | Survived | `src/run.js:41` | ArrayDeclaration | `["Stryker was here"]` | 等价（输出不变） | `sceneConfigs` 在 `jointMode` 时取 `[]` 占位；联合分支不读取该值（仅非联合分支用于校验/执行场景），把占位换成字符串数组不改变任何输出。 | 2026-12-19 |
| `run` | 20 | Survived | `src/run.js:50` | ArrayDeclaration | `["Stryker was here"]` | 等价（输出不变） | `scenarioConfigs` 在非联合分支取 `[]` 占位；仅 `jointMode` 分支读取校验/筛选联合场景，占位数组替换不影响非联合输出。 | 2026-12-19 |
| `run` | 163 | Survived | `src/run.js:115` | ConditionalExpression | `true` | 等价（输出不变） | `else if (runScenes.length > 0 \|\| shouldExplore)` 整体改为 `true`；原条件为 false（无场景且不探索）时，前置校验已向 `fatalReasons` 写入「没有可运行的场景」，外层 `fatalReasons.length > 0` 分支提前拦截，不进入此分支。 | 2026-12-19 |
| `run` | 167 | Survived | `src/run.js:115` | EqualityOperator | `runScenes.length >= 0` | 等价（输出不变） | `runScenes.length > 0` 改为 `>= 0` 后条件恒真；同 #163，仅原条件为 false 时存在差异，而该情况已被前置致命原因拦截，不会执行此分支。 | 2026-12-19 |
| `run` | 264 | Survived | `src/run.js:196` | BooleanLiteral | `false` | 等价（输出不变） | `rm(..., { recursive: true, force: true })` 的 `force` 改 false，仅在目录不存在时由静默变成 ENOENT 抛错，随即被外层 `.catch(() => undefined)` 吞掉；目录存在时删除行为一致。 | 2026-12-19 |
| `run` | 342 | Survived | `src/run.js:268` | OptionalChaining | `browser.close` | 等价（输出不变） | `browser?.close()` 去掉可选链；`browser` 为 null 时抛出的 TypeError 被紧邻 `try/catch` 捕获并忽略，非空时调用等价。 | 2026-12-19 |
| `run` | 344 | Survived | `src/run.js:274` | OptionalChaining | `server.stop` | 等价（输出不变） | `server?.stop()` 去掉可选链；`server` 为空时抛错被紧邻 `try/catch` 捕获并忽略，非空时调用等价。 | 2026-12-19 |
| `run` | 376 | Survived | `src/run.js:294` | ConditionalExpression | `false` | 等价（输出不变） | `if (!scene) continue` 条件改为 false；共识 `sceneImpacts` 只包含 `sceneResults` 中实际场景名（缺失场景的 detector 结果无 scene 字段），`find` 必命中，不会跳过。 | 2026-12-19 |
| `run` | 386 | Survived | `src/run.js:302` | ArrayDeclaration | `["Stryker was here"]` | 等价（输出不变） | `joint?.scenarios.flatMap(...) ?? []` 的 fallback 换为占位字符串数组；仅 joint 缺失时生效，`evaluateCoverage` 的 `addCheck` 对无 status/type 的字符串直接忽略，不改变覆盖输出。 | 2026-12-19 |
| `run` | 389 | Survived | `src/run.js:307` | ConditionalExpression | `true` | 等价（输出不变） | `if (config.spec.enabled)` 改为 true；禁用时 `evaluateSpec` 立即返回 undefined，随后 `if (spec)` 为 false，不产生进度或规格结论；启用时行为一致。 | 2026-12-19 |
| `run` | 400 | Survived | `src/run.js:320` | ConditionalExpression | `true` | 等价（输出不变） | `if (spec)` 改为 true；该行位于 `config.spec.enabled` 块内，`evaluateSpec` 启用时总是返回对象（异常也由 catch 赋对象），条件恒真。 | 2026-12-19 |
| `run` | 412 | Survived | `src/run.js:325` | ConditionalExpression | `true` | 等价（输出不变） | `if (config.reviewExceptions.enabled)` 改为 true；禁用时 `applyReviewExceptions` 立即返回 undefined，随后 `if (reviewExceptions)` 为 false；启用时行为一致。 | 2026-12-19 |
| `run` | 425 | Survived | `src/run.js:340` | ConditionalExpression | `true` | 等价（输出不变） | `if (reviewExceptions)` 改为 true；位于 enabled 块内，`applyReviewExceptions` 启用时返回对象（catch 也赋对象），条件恒真。 | 2026-12-19 |
| `run` | 454 | Survived | `src/run.js:355` | ConditionalExpression | `true` | 等价（输出不变） | `consensus.verdictImpact !== 'none'` 改为 true；impact 为 none 时所有共识组均 pass、`reasons` 为空，`mergeSecurityVerdict(..., 'none')` 无操作且不追加非空原因，输出不变。 | 2026-12-19 |
| `run` | 456 | Survived | `src/run.js:355` | StringLiteral | `""` | 等价（输出不变） | `'none'` 改为空串使 `!== 'none'` 对 none 也成立（其他影响值不变）；同 #454，none 时 merge 无操作且 `reasons` 为空，输出不变。 | 2026-12-19 |
| `run` | 472 | NoCoverage | `src/run.js:361` | StringLiteral | ```` | 等价（不可达分支输出不变） | 回退模板 `规格审批状态：${spec.status}` 不可达；仅当 `spec.status !== 'approved'` 进入，而 `compareSpecApproval` 的所有非 approved 返回、异常 catch 均提供非空 `reason`，`spec.reason ?? ...` 不会取右侧回退值。 | 2026-12-19 |
| `run` | 483 | NoCoverage | `src/run.js:365` | StringLiteral | `""` | 等价（不可达分支输出不变） | 回退文案 `签名例外文件无效` 不可达；`reviewExceptions.status === 'invalid'` 时，`applyReviewExceptions` 的 invalid 返回或异常 catch 均提供非空 `reason`，`reviewExceptions.reason ?? ...` 不会取右侧回退值。 | 2026-12-19 |

- 以上豁免均逐条对照编译后 JS、替换算子与运行时语义：`diff-compare` 为 `Uint8Array` 越界读取；`verdict-engine` 为短路/同一 verdict/不可达分支/箭头函数参数括号语法等价；`run` 为联合/非联合未用占位、编码默认值、已由前置致命原因拦截的分支、被外层 catch 吞掉的清理异常、以及非批准状态必带 `reason` 时的不可达回退文案。独立人工复核如否定结论应立即撤回豁免并补测。
- 未豁免的存活/无覆盖仍按模块保留：`verdict-engine` 0 存活 / 0 无覆盖（13 条存活全部已登记豁免，2026-12-19 重跑 98.23%）、`evaluate` 39 存活 / 1 无覆盖（2026-12-19 三批补测杀死 109+1 超时，剩余待续）、`diff-adapter` 229 存活 / 25 无覆盖、`baseline` 115 存活 / 11 无覆盖、`spec` 115 存活 / 10 无覆盖、`report` 939 存活 / 1151 无覆盖、`config` 723 存活 / 47 无覆盖；`verdict-engine` id 660 已由新增游历状态边界用例杀死（不再存活）。其余存活体继续保留为待补测试/工具复核，不计入豁免。

## 4. 复现与限制

```powershell
.\\.tools\\node\\node.exe .\\node_modules\\typescript\\bin\\tsc -p tsconfig.test.json
.\\.tools\\node\\node.exe .\\node_modules\\@stryker-mutator\\core\\bin\\stryker.js run stryker.conf.json
.\\.tools\\node\\node.exe .\\node_modules\\@stryker-mutator\\core\\bin\\stryker.js run stryker.matrices.json
.\\.tools\\node\\node.exe .\\node_modules\\@stryker-mutator\\core\\bin\\stryker.js run stryker.evaluate.json
.\\.tools\\node\\node.exe .\\node_modules\\@stryker-mutator\\core\\bin\\stryker.js run stryker.diff.json
.\\.tools\\node\\node.exe .\\node_modules\\@stryker-mutator\\core\\bin\\stryker.js run stryker.diff-adapter.json
.\\.tools\\node\\node.exe .\\node_modules\\@stryker-mutator\\core\\bin\\stryker.js run stryker.baseline.json
.\\.tools\\node\\node.exe .\\node_modules\\@stryker-mutator\\core\\bin\\stryker.js run stryker.spec.json
.\\.tools\\node\\node.exe .\\node_modules\\@stryker-mutator\\core\\bin\\stryker.js run stryker.report.json
.\\.tools\\node\\node.exe .\\node_modules\\@stryker-mutator\\core\\bin\\stryker.js run stryker.config.json
.\\.tools\\node\\node.exe .\\node_modules\\@stryker-mutator\\core\\bin\\stryker.js run stryker.run.json
```

- 每个变异的 `mutatorName`、状态、替换文本与编译后 JS 行列号在 `.tmp/mutation/<module>.json`。
- 当前已完成逐条等价审计的模块：`verdict-engine` **13/13**（存活 13，0 存活未审计）、`diff-compare` 2/2（存活 2）、`run` 18 条（存活 16、无覆盖 2）；其余存活/无覆盖变异未审计，不得据此主张 D-403 完成。后续如主张某个存活体或不可达分支为等价，必须先在本节逐条登记理由与审计人，不能整批豁免。
- 第 3 批（2026-12-19）新增 1 个测试后，evaluate 剩余 39 存活 + 1 无覆盖；多数为前置规则遮蔽的防御分支或沙箱选项候选，下一步按行号/算子逐条判定等价或继续补测，D-403 仍未勾选。
- 后续批次待办：先完成 `evaluate` 剩余 39 存活 + 1 无覆盖的逐条判定（等价才登记、能补测继续补测），再进入 `baseline` 等模块；未审计前不批量豁免。
- 下一步（2026-12-19）：`evaluate` 剩余 39 存活 + 1 无覆盖继续按行号/算子逐条复核（多数为前置规则遮蔽的防御分支或沙箱不可观测选项候选，能补测的补测、能证明等价的才登记）；随后依次推进 `baseline`（115+11）、`spec`（115+10）、`diff-adapter`（229+25）、`config`（723+47）、`report`（939+1151）。
- WSL Ubuntu 本轮未重跑变异测试，分数仅 Windows 实测；CI 已回填：schedule run `50393023139`（`bccd2de`）全量 10 模块 mutation job success（51.6min），push master run `50434605725`（`649cb01`，命中 `security.yml` 全局触发）全量 10 模块 mutation job success（33.5min），PR run `50429371242`（`9335773`）mutation success（33.3min）+ `pr-acceptance` success（7min）。
