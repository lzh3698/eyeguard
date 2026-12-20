# 变异测试存活体审计（2026-12-20）

- 范围：10 个已登记变异模块（`.tmp/mutation/*.json`，Windows `win32-x64`，Node v24.22.3，StrykerJS 10.1.1 tap runner；baseline/spec 于 2026-12-20 重跑）。
- 目的：按零静默口径逐模块/逐文件清点存活（`Survived`）与无覆盖（`NoCoverage`）变异，记录等价豁免数。
- **审计结论**：已逐条审计并登记等价豁免 **107 条**（`verdict-engine` 13 条（存活 13）、`diff-compare` 2 条（存活 2）、`run` 18 条（存活 16、无覆盖 2）、`evaluate` 12 条（存活 11、无覆盖 1）、`baseline` 35 条（存活 32、无覆盖 3）、`spec` 27 条（存活 26、无覆盖 1）；其中存活 100 条、无覆盖 7 条）；其余 **1,892 存活 + 1,224 无覆盖**仍保留为「待补测试证据」，未做等价性判定（其中 spec 的 id 172 存活 + id 174 无覆盖共 2 条不可读文件分支明确未豁免）。豁免不调整 mutation score、不跳过门禁。2026-12-19 重跑 `verdict-engine`（98.23%）、`evaluate` 四批审计（641 杀死 + 1 超时、11 存活、1 无覆盖，**98.17%**，12 条豁免完成）；2026-12-20 `baseline` 重跑 10m26s：933 变异体、898 杀死、32 存活、3 无覆盖、0 错误，86.50%→**96.25%**，35 条豁免完成；2026-12-20 `spec` 重跑 11m33s：774 变异体、745 杀死、27 存活、2 无覆盖、0 错误，83.85%→**96.25%**，27 条豁免，另 172/174 未豁免。
- 口径：mutation score = (Killed + Timeout) / total；covered = (Killed + Timeout) / (total − NoCoverage)。

## 1. 按模块汇总

| 模块 | 变异体 | 杀死 | 超时 | 存活 | 无覆盖 | 错误 | mutation score | covered | 等价豁免 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `verdict-engine` | 735 | 722 | 0 | 13 | 0 | 0 | 98.23% | 98.23% | 13 |
| `matrices` | 183 | 183 | 0 | 0 | 0 | 0 | 100.00% | 100.00% | 0 |
| `evaluate` | 654 | 641 | 1 | 11 | 1 | 0 | 98.17% | 98.32% | 12 |
| `diff-compare` | 80 | 74 | 4 | 2 | 0 | 0 | 97.50% | 97.50% | 2 |
| `diff-adapter` | 1906 | 1606 | 46 | 229 | 25 | 0 | 86.67% | 87.83% | 0 |
| `baseline` | 933 | 898 | 0 | 32 | 3 | 0 | 96.25% | 96.56% | 35 |
| `spec` | 774 | 745 | 0 | 27 | 2 | 0 | 96.25% | 96.50% | 27 |
| `report` | 7112 | 5022 | 0 | 939 | 1151 | 0 | 70.61% | 84.25% | 0 |
| `config` | 6083 | 5313 | 0 | 723 | 47 | 0 | 87.34% | 88.02% | 0 |
| `run` | 593 | 563 | 12 | 16 | 2 | 0 | 96.96% | 97.29% | 18 |
| **合计** | **19053** | **15767** | **63** | **1992** | **1231** | **0** | **83.08%** | **88.82%** | **107** |

## 2. 按文件清点

| 模块 | 编译产物路径 | 变异体 | 存活 | 无覆盖 | 等价豁免 |
| --- | --- | ---: | ---: | ---: | ---: |
| `verdict-engine` | `src/verdict/engine.js` | 735 | 13 | 0 | 13 |
| `matrices` | `src/coverage/matrices.js` | 183 | 0 | 0 | 0 |
| `evaluate` | `src/adapters/evaluate.js` | 654 | 11 | 1 | 12 |
| `diff-compare` | `src/diff/compare.js` | 80 | 2 | 0 | 2 |
| `diff-adapter` | `src/diff/adapter.js` | 1906 | 229 | 25 | 0 |
| `baseline` | `src/baseline/governance.js` | 538 | 14 | 2 | 16 |
| `baseline` | `src/baseline/perf.js` | 214 | 9 | 1 | 10 |
| `baseline` | `src/baseline/store.js` | 98 | 7 | 0 | 7 |
| `baseline` | `src/baseline/approve.js` | 24 | 1 | 0 | 1 |
| `baseline` | `src/baseline/run-store.js` | 59 | 1 | 0 | 1 |
| `spec` | `src/spec/baselines.js` | 237 | 14 | 1 | 13 |
| `spec` | `src/spec/engine.js` | 537 | 13 | 1 | 14 |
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
| `evaluate` | 653 | NoCoverage | `src/adapters/evaluate.js:463` | BlockStatement | `{}` | 等价（不可达） | `evaluateAdapterExpr` 的 `preview = JSON.stringify(value)` catch 不可达：`value` 来自 `JSON.parse(JSON.stringify(...))`，只能是 JSON 可序列化值，`JSON.stringify(value)` 不会抛错（BigInt/循环对象在编码阶段已失败闭合）；catch 块改写为 `{}` 无行为差异。 | 2026-12-19 |
| `evaluate` | 17 | Survived | `src/adapters/evaluate.js:10` | ConditionalExpression | `current === undefined` → `false` | 等价（输出不变） | 条件改为 `current === null` 后，`current === undefined` 会落入后续分支：`Array.isArray(undefined)` 为 false、`typeof undefined === 'object'` 为 false，最终同样 `return undefined`。 | 2026-12-19 |
| `evaluate` | 24 | Survived | `src/adapters/evaluate.js:14` | ConditionalExpression | `if (!Number.isInteger(index))` → `if (false)` | 等价（输出不变） | 数组路径段非整数时 `Number(part)` 为 NaN/小数，`current[index]` 只会得到 undefined；若还有后续段，下一次 `current === undefined` 同样返回 undefined；没有可观测差异（`getPath` 不读取数组的非索引属性）。 | 2026-12-19 |
| `evaluate` | 41 | Survived | `src/adapters/evaluate.js:31` | ArithmeticOperator | `sorted.length - 1` → `sorted.length + 1` | 等价（输出不变） | `Math.min(sorted.length - 1, max(0, ceil(0.95n)-1))` 中后者对 n≥1 恒 ≤ n-1（空数组已提前 return 0），把上界 n-1 换成 n+1 后 `Math.min` 仍取同一个 `ceil(0.95n)-1`。 | 2026-12-19 |
| `evaluate` | 546 | Survived | `src/adapters/evaluate.js:369` | StringLiteral | `'$'` → `''` | 等价（输出不变） | `matchesSchema` 只返回 `schemaError(value, schema, path) === null` 的布尔值；`path` 只出现在错误文案前缀，错误是否为空不受影响，布尔结果不变。 | 2026-12-19 |
| `evaluate` | 602 | Survived | `src/adapters/evaluate.js:394` | StringLiteral | `'object'` → `''` | 等价（输出不变） | 解码器只对 `'undefined'/'value'/'number'/'function'/'array'` 特判，其余标签（含空串）一律走对象分支；把对象标签改成空串解码结果不变。 | 2026-12-19 |
| `evaluate` | 609 | Survived | `src/adapters/evaluate.js:401` | StringLiteral | `'EyeGuardAdapterExpression'` → `''` | 等价（可观察输出不变） | `vm.createContext(..., { name })` 的 name 只供 V8 调试/堆栈内部使用；`evaluateAdapterValue` 只捕获 `error.message`（实测语法错误为 `Unexpected token ')'`，不含上下文名），返回值与错误 message 均不变。 | 2026-12-19 |
| `evaluate` | 612 | Survived | `src/adapters/evaluate.js:402` | BooleanLiteral | `wasm: false` → `true` | 等价（双重防护被另一层阻断） | `sandbox` 与 `runOptions` 两层都设置 `codeGeneration.wasm=false`；单层改为 true 时另一层仍禁止 wasm 编译（实测 `WebAssembly.Module()` 抛 “Wasm code generation disallowed by embedder”），可观察行为不变。 | 2026-12-19 |
| `evaluate` | 614 | Survived | `src/adapters/evaluate.js:404` | ObjectLiteral | `codeGeneration` 对象 → `{}` | 等价（双重防护被另一层阻断） | 仅移除 `runOptions.codeGeneration`，`vm.createContext` 侧的 `codeGeneration.strings/wasm=false` 仍然阻断 eval/Function/WebAssembly，行为不变。 | 2026-12-19 |
| `evaluate` | 615 | Survived | `src/adapters/evaluate.js:404` | BooleanLiteral | `strings: false` → `true` | 等价（双重防护被另一层阻断） | `runOptions.strings` 放开后，`vm.createContext` 侧 `strings:false` 仍阻断 eval/Function 字符串代码生成（现有 `eval("1+1")` 用例与实测均失败闭合），行为不变。 | 2026-12-19 |
| `evaluate` | 616 | Survived | `src/adapters/evaluate.js:404` | BooleanLiteral | `wasm: false` → `true` | 等价（双重防护被另一层阻断） | `runOptions.wasm` 放开后，`vm.createContext` 侧 `wasm:false` 仍阻断 WebAssembly 编译，行为不变。 | 2026-12-19 |
| `evaluate` | 617 | Survived | `src/adapters/evaluate.js:405` | ArrayDeclaration | `[]` → `["Stryker was here"]` | 等价（输出不变） | `functions` 仅作为宿主函数表，函数 id 由 `functions.length` 生成并在编码值里引用；初始多一个占位字符串只会让首个真实函数 id 从 1 开始，`decode` 仍按 id 取到同一个函数对象，行为不变。 | 2026-12-19 |
| `baseline` | 337 | NoCoverage | `src/baseline/governance.js:229` | StringLiteral | '基线截图与候选截图尺寸不一致' → '' | 等价（不可达 fallback） | `analyzeBaselineImpact` 只在 `ImageSizeMismatchError` 分支构造 `diff.message`，其值为非空 `Error.message` 字符串；`??` 右侧回退不会取值，改空串无输出差异。 | 2026-12-20 |
| `baseline` | 347 | NoCoverage | `src/baseline/governance.js:232` | StringLiteral | '基线比对失败' → '' | 等价（不可达 fallback） | `diff.status === 'error'` 时 `diff.message = truncate(error.message, 500)` 恒为字符串；`??` 右侧回退不可达，改空串无输出差异。 | 2026-12-20 |
| `baseline` | 39 | Survived | `src/baseline/governance.js:17` | ConditionalExpression | `!(await fileExists(logPath))` → `false` | 等价（输出不变） | 日志不存在时原分支直接返回 `[]`；去掉该判断后 `readFile` 抛 ENOENT 被紧随的 catch 捕获并返回 `[]`，外部结果相同。 | 2026-12-20 |
| `baseline` | 50 | Survived | `src/baseline/governance.js:28` | ConditionalExpression | `!line.trim()` → `false` | 等价（输出不变） | 跳过空行改为进入 `JSON.parse(line)`：空白行解析抛错，被单行 try/catch 静默跳过，最终 entries 相同。 | 2026-12-20 |
| `baseline` | 51 | Survived | `src/baseline/governance.js:28` | MethodExpression | `line.trim()` → `line` | 等价（输出不变） | 仅影响空白行判断；含空白的行未通过 `!line` 时会进入 `JSON.parse` 并因非法 JSON 被 catch 跳过，其余正常行两端无空白时行为相同。 | 2026-12-20 |
| `baseline` | 68 | Survived | `src/baseline/governance.js:45` | ConditionalExpression | `!(await fileExists(historyDir))` → `false` | 等价（输出不变） | history 目录不存在时继续执行 `readdir` 会抛 ENOENT，被紧随的 catch 捕获并返回 0，与原提前返回 0 相同。 | 2026-12-20 |
| `baseline` | 105 | Survived | `src/baseline/governance.js:75` | ConditionalExpression | `!(await fileExists(runsDir))` → `false` | 等价（输出不变） | runs 目录不存在时继续 `readdir` 抛 ENOENT，被 catch 捕获并返回同一 drift 初始对象，与原提前返回相同。 | 2026-12-20 |
| `baseline` | 124 | Survived | `src/baseline/governance.js:92` | BlockStatement | catch `{ continue; }` → `{}` | 等价（输出不变） | catch 后 `parsed` 仍为 `undefined`，紧接着 `typeof parsed !== 'object'` 为真触发 `continue`；与原 catch 内 continue 等价。 | 2026-12-20 |
| `baseline` | 132 | Survived | `src/baseline/governance.js:96` | ConditionalExpression | `typeof parsed !== 'object'` → `false` | 等价（输出不变） | `null` 由前项 `parsed === null` 拦截，数组由 `Array.isArray` 拦截；JSON 标量访问 `.project` 安全返回 `undefined` 不匹配项目名而 continue，结果相同。 | 2026-12-20 |
| `baseline` | 152 | Survived | `src/baseline/governance.js:105` | ConditionalExpression | `typeof ratio !== 'number'` → `false` | 等价（输出不变） | `ratio` 非 number 时下一行 `ratio >= ... && ratio <= ...` 为 false 仍会 `break`，是否显式提前 break 对结果与扫描停止位置无影响。 | 2026-12-20 |
| `baseline` | 265 | Survived | `src/baseline/governance.js:200` | ConditionalExpression | `diff.status === 'compared'` → `true` | 等价（内部构造域） | `analyzeBaselineImpact` 内部构造的 diff 只有 `compared` 带 `diffPixels` 字段，其余状态 `diff.diffPixels` 为 undefined（`=== 0` 为 false），去掉 status 判断不改变 action。 | 2026-12-20 |
| `baseline` | 351 | Survived | `src/baseline/governance.js:234` | ConditionalExpression | `diff.status === 'compared' && typeof diff.ratio === 'number'` → `true` | 等价（内部构造域） | 内部构造的 diff 仅在 `compared` 时带数值 `ratio`，其余状态 `ratio` 为 undefined，`undefined > threshold` 为 false；前两条件冗余。 | 2026-12-20 |
| `baseline` | 352 | Survived | `src/baseline/governance.js:234` | LogicalOperator | `&&` → `||` | 等价（内部构造域） | 其余 diff 状态无 `ratio`（`typeof` 不为 number），`status === compared` 与 `typeof ratio === number` 在内部构造域等价，`||` 不扩大命中范围。 | 2026-12-20 |
| `baseline` | 353 | Survived | `src/baseline/governance.js:234` | ConditionalExpression | `diff.status === 'compared'` → `true` | 等价（内部构造域） | `typeof diff.ratio === 'number'` 仅对 compared diff 成立；其他状态无 ratio 数字，后面的 `ratio > threshold` 为 false。 | 2026-12-20 |
| `baseline` | 356 | Survived | `src/baseline/governance.js:234` | ConditionalExpression | `typeof diff.ratio === 'number'` → `true` | 等价（内部构造域） | status 为 compared 时 ratio 必为数字；其他状态 ratio 为 undefined，`undefined > threshold` 仍为 false，告警集合不变。 | 2026-12-20 |
| `baseline` | 542 | Survived | `src/baseline/governance.js:405` | ConditionalExpression | `await fileExists(projectDir)` → `true` | 等价（输出不变） | 项目基线目录不存在时 `readdir` 抛 ENOENT 被内层 catch 吞掉，orphans 保持 `[]`，与跳过分支结果相同。 | 2026-12-20 |
| `baseline` | 658 | NoCoverage | `src/baseline/perf.js:71` | BlockStatement | catch `{ archivedTo = undefined; }` → `{}` | 等价（不可达/无操作） | `archivedTo` 在进入 try 前已声明且值为 undefined；`copyFile` 抛错时尚未赋值，catch 中重新赋 undefined 是 no-op，改 `{}` 无差异。 | 2026-12-20 |
| `baseline` | 601 | Survived | `src/baseline/perf.js:23` | ConditionalExpression | isMetrics 对象守卫整体 → `false` | 等价（外部行为） | `isMetrics` 未导出，唯一调用方 `readPerfBaseline` 在 try/catch 内：非对象输入要么遍历属性返回 false，要么抛 TypeError 被捕获，两种路径对外均返回 `null`。 | 2026-12-20 |
| `baseline` | 602 | Survived | `src/baseline/perf.js:23` | LogicalOperator | 守卫组合 `||` → `&&` | 等价（外部行为） | 同 #601：对 null/数组/标量绕过守卫后要么字段检查返回 false，要么访问 null 抛错被 `readPerfBaseline` 捕获，对外均返回 `null`。 | 2026-12-20 |
| `baseline` | 603 | Survived | `src/baseline/perf.js:23` | ConditionalExpression | `value === null || typeof value !== 'object'` → `false` | 等价（外部行为） | 同 #601：null 进入属性遍历会抛 TypeError 并被捕获；标量属性读取返回 undefined 使 `every` 为 false；对外均 `null`。 | 2026-12-20 |
| `baseline` | 604 | Survived | `src/baseline/perf.js:23` | LogicalOperator | `value === null || typeof value !== 'object'` → `value === null && typeof value !== 'object'` | 等价（外部行为） | 数组仍被 `Array.isArray` 拒绝；null/标量或在遍历时抛错被捕获，或返回 false，对外均 `null`。 | 2026-12-20 |
| `baseline` | 605 | Survived | `src/baseline/perf.js:23` | ConditionalExpression | `value === null` → `false` | 等价（外部行为） | null 随后被 `typeof null === 'object'` 放行，遍历属性抛 TypeError 被 `readPerfBaseline` catch 返回 null，与原返回 false→null 相同。 | 2026-12-20 |
| `baseline` | 607 | Survived | `src/baseline/perf.js:23` | ConditionalExpression | `typeof value !== 'object'` → `false` | 等价（外部行为） | 标量值绕过守卫后读取 `obj[key]` 返回 undefined，`every` 为 false，结果仍为 null；数组仍由 `Array.isArray` 拒绝。 | 2026-12-20 |
| `baseline` | 622 | Survived | `src/baseline/perf.js:28` | ConditionalExpression | `typeof metric === 'number'` → `true` | 等价（输出不变） | `Number.isFinite(x)` 仅对 number 返回 true，因此 `true && Number.isFinite(x)` 与原 `typeof x === 'number' && Number.isFinite(x)` 等价。 | 2026-12-20 |
| `baseline` | 630 | Survived | `src/baseline/perf.js:42` | ConditionalExpression | `!(await fileExists(filePath))` → `false` | 等价（输出不变） | 文件不存在时继续 `readJson` 抛 ENOENT，被同函数 catch 捕获并返回 null，与原提前返回 null 相同。 | 2026-12-20 |
| `baseline` | 672 | Survived | `src/baseline/perf.js:95` | StringLiteral | encoding `'utf8'` → `''` | 等价（输出不变） | `appendFile` 写字符串时默认编码即 utf8；传空串走默认编码，追加内容与换行不变。 | 2026-12-20 |
| `baseline` | 11 | Survived | `src/baseline/approve.js:14` | StringLiteral | `join('；')` → `join('')` | 等价（内部构造域） | `analyzeBaselineImpact` 的 blocking 仅可能在 blocked&&!force 时 push 一项，最多 1 个元素；单元素 join 使用任何分隔符结果相同。 | 2026-12-20 |
| `baseline` | 855 | Survived | `src/baseline/run-store.js:18` | ConditionalExpression | `typeof result !== 'object'` → `false` | 等价（输出不变） | null/falsy 由 `!result` 拦截；数组和 JSON 标量继续检查后续字段缺失并抛同一「结构不完整」错误（JSON 标量无附加属性），对外报错一致。 | 2026-12-20 |
| `baseline` | 885 | Survived | `src/baseline/store.js:25` | ConditionalExpression | meta 对象守卫整体 → `false` | 等价（外部行为） | `readBaselineMeta` 后续逐字段校验，且外层 try/catch：null 访问属性抛错被捕获返回 null；数组/标量因缺少合法字段同样返回 null，最终均为 null。 | 2026-12-20 |
| `baseline` | 886 | Survived | `src/baseline/store.js:25` | LogicalOperator | `(!meta || typeof meta !== 'object') && Array.isArray(meta)` | 等价（外部行为） | 同 #885：null 遍历抛错被 catch；标量/数组字段检查失败；合法对象仍通过，最终输出不变。 | 2026-12-20 |
| `baseline` | 887 | Survived | `src/baseline/store.js:25` | ConditionalExpression | `!meta || typeof meta !== 'object'` → `false` | 等价（外部行为） | null 进入字段读取抛错被外层 catch 返回 null；标量字段读取得到 undefined 不满足字符串校验返回 null；对外均 null。 | 2026-12-20 |
| `baseline` | 888 | Survived | `src/baseline/store.js:25` | LogicalOperator | `!meta || typeof meta !== 'object'` → `!meta && typeof meta !== 'object'` | 等价（外部行为） | null（typeof object）进入读取抛错被捕获；标量/数组字段校验失败；合法对象不受影响，结果不变。 | 2026-12-20 |
| `baseline` | 890 | Survived | `src/baseline/store.js:25` | ConditionalExpression | `typeof meta !== 'object'` → `false` | 等价（外部行为） | null 仍由 `!meta` 拦截；标量绕过类型检查后字段校验全部失败返回 null；数组同样字段缺失；结果不变。 | 2026-12-20 |
| `baseline` | 905 | Survived | `src/baseline/store.js:30` | ConditionalExpression | `typeof value === 'number'` → `true` | 等价（输出不变） | `Number.isFinite(value)` 仅对 number 返回 true，故 `true && Number.isFinite(x)` 与原表达式等价。 | 2026-12-20 |
| `baseline` | 950 | Survived | `src/baseline/store.js:50` | StringLiteral | encoding `'utf8'` → `''` | 等价（输出不变） | `appendFile` 写字符串默认编码为 utf8；空串走默认编码，审批日志内容不变。 | 2026-12-20 |
| `spec` | 26 | Survived | `src/spec/baselines.js:23` | ConditionalExpression | `typeof value !== 'object'` → `false` | 等价（外部行为） | `isMetrics` 未导出，调用方只有 `perfBindings`：标量绕过守卫后读取属性得到 undefined，`every` 返回 false，状态仍 invalid；null 仍由 `value === null` 拦截，数组仍由 `Array.isArray` 拒绝。 | 2026-12-20 |
| `spec` | 41 | Survived | `src/spec/baselines.js:28` | ConditionalExpression | `typeof metric === 'number'` → `true` | 等价（输出不变） | `Number.isFinite(x)` 仅对 number 返回 true，`true && Number.isFinite(x)` 与原条件等价。 | 2026-12-20 |
| `spec` | 49 | Survived | `src/spec/baselines.js:42` | ConditionalExpression | `value && typeof value === 'object'` → `true` | 等价（外部转译） | `readMeta` 未导出，只在 `screenshotBinding` 内使用；返回 null 或 JSON 标量/数组都会在后续 `meta.project`/字段校验处判 invalid_meta，透传字段均为 `?? null`，对外结果相同。 | 2026-12-20 |
| `spec` | 51 | Survived | `src/spec/baselines.js:42` | LogicalOperator | `value && typeof value === 'object'` → `value || typeof value === 'object'` | 等价（外部转译） | 标量/数组返回后仍被后续字段校验判 invalid_meta；null 仍返回 null；合法对象行为不变。 | 2026-12-20 |
| `spec` | 52 | Survived | `src/spec/baselines.js:42` | ConditionalExpression | `typeof value === 'object'` → `true` | 等价（外部转译） | 标量/数组透传到 `screenshotBinding` 后字段校验失败判 invalid_meta；null/false/0 仍返回 null；合法对象不变。 | 2026-12-20 |
| `spec` | 55 | Survived | `src/spec/baselines.js:44` | BlockStatement | catch `{ return null; }` → `{}` | 等价（外部转译） | JSON 解析失败时 catch 去掉 return 后函数返回 undefined；`screenshotBinding` 对 null/undefined 都走 `!meta` 判 invalid_meta，透传字段均为 `?? null`，输出相同。 | 2026-12-20 |
| `spec` | 128 | Survived | `src/spec/baselines.js:95` | MethodExpression | `.sort((a, b) => a.localeCompare(b))` 移除 | 等价（输出被后续排序归一） | `perfBindings` 产出的条目随后在 `collectBaselineBindings` 末尾按 `scene.localeCompare` 再按 `load.localeCompare` 全量排序；各绑定独立读取无顺序副作用，移除局部 sort 不改变对外 perf 顺序。 | 2026-12-20 |
| `spec` | 137 | Survived | `src/spec/baselines.js:98` | ArrowFunction | sort 比较器 → `() => undefined` | 等价（输出被后续排序归一） | 同 #128：局部 sort 的比较器只影响中间顺序，最终 `perf.sort((a,b)=> scene||load)` 会归一为按场景+压测名排序，对外输出一致。 | 2026-12-20 |
| `spec` | 146 | Survived | `src/spec/baselines.js:112` | BlockStatement | catch `{ entry = null; }` → `{}` | 等价（输出不变） | `entry` 在 try 前已初始化为 null；`readJson` 抛错时赋值未发生，catch 中再次赋 null 是 no-op，改 `{}` 无差异。 | 2026-12-20 |
| `spec` | 196 | Survived | `src/spec/baselines.js:145` | MethodExpression | 移除 `perf.sort(...)` 整句 | 等价（输入构造已排序） | `collectBaselineBindings` 先遍历 `configuredScenes`（已按 localeCompare 排序），每个场景的 `perfBindings` 已按 load localeCompare 排序；输入已按同一键有序，末尾 sort 为幂等操作。 | 2026-12-20 |
| `spec` | 197 | Survived | `src/spec/baselines.js:145` | ArrowFunction | sort 比较器 → `() => undefined` | 等价（输入构造已排序） | 同 #196：输入数组已按场景+load 排好序；`sort(undefined)` 将对象转成相同字符串并稳定保持原顺序，输出不变。 | 2026-12-20 |
| `spec` | 198 | Survived | `src/spec/baselines.js:145` | ConditionalExpression | 比较器表达式 → `true` | 等价（输入构造已排序） | 输入已升序；V8 稳定排序中比较器恒正对已升序输入不需要交换元素，测试/排序结果保持原顺序。 | 2026-12-20 |
| `spec` | 199 | Survived | `src/spec/baselines.js:145` | ConditionalExpression | 比较器表达式 → `false` | 等价（输入构造已排序） | 比较器恒 0 时 Array#sort 稳定保持输入顺序；输入构造时已按场景+load 排序，输出不变。 | 2026-12-20 |
| `spec` | 255 | Survived | `src/spec/engine.js:11` | MethodExpression | `Object.entries(value).filter(...)` → `Object.entries(value)` | 等价（JSON 输出不变） | `canonical` 只用于 `JSON.stringify`：`JSON.stringify` 本身会忽略对象中值为 undefined 的属性；保留或过滤 undefined 属性得到同一 JSON 文本（数组无此过滤）。 | 2026-12-20 |
| `spec` | 257 | Survived | `src/spec/engine.js:12` | ConditionalExpression | `item !== undefined` → `true` | 等价（JSON 输出不变） | 同 #255：`canonical` 结果随后交给 `JSON.stringify`，值为 undefined 的对象键均被省略，哈希与签名载荷不变。 | 2026-12-20 |
| `spec` | 265 | Survived | `src/spec/engine.js:19` | StringLiteral | encoding `'utf8'` → `''` | 等价（输出不变） | Hash.update 对字符串默认编码为 utf8；空串走默认编码，摘要值不变。 | 2026-12-20 |
| `spec` | 280 | Survived | `src/spec/engine.js:76` | ArrayDeclaration | `scene.templates ?? []` → 占位 `[]` 替换为 `["Stryker was here"]` | 等价（输出不变） | templates 缺失时改为遍历占位字符串；字符串的 `kind` 为 undefined，后续两个 ternary 均落到 null 并 `continue`，不产生契约条目。 | 2026-12-20 |
| `spec` | 423 | Survived | `src/spec/engine.js:228` | StringLiteral | encoding `'utf8'` → `''` | 等价（输出不变） | `writeFile` 写字符串默认编码 utf8，密钥文件内容不变。 | 2026-12-20 |
| `spec` | 439 | Survived | `src/spec/engine.js:254` | ConditionalExpression | `approval.baselines !== undefined` → `true` | 等价（JSON 输出不变） | 旧审批无 baselines 时把 `payload.baselines = undefined`；`canonical` 过滤 undefined 且 `JSON.stringify` 忽略 undefined 键，签名载荷与原省略该字段完全一致。 | 2026-12-20 |
| `spec` | 444 | Survived | `src/spec/engine.js:259` | StringLiteral | encoding `'utf8'` → `''` | 等价（输出不变） | HMAC update 对字符串默认编码 utf8，签名不变。 | 2026-12-20 |
| `spec` | 460 | Survived | `src/spec/engine.js:266` | ConditionalExpression | `expected.length === supplied.length` → `true` | 等价（前置校验保证同长） | `verifySignature` 先校验签名为 64 位十六进制，`Buffer.from(...,'hex')` 长度恒为 32，与 HMAC-SHA256 hex 的 expected 长度相同；长度检查恒真。 | 2026-12-20 |
| `spec` | 464 | Survived | `src/spec/engine.js:272` | StringLiteral | encoding `'utf8'` → `''` | 等价（输出不变） | `readFile` 读文本默认编码 utf8，解析到的审批内容不变。 | 2026-12-20 |
| `spec` | 522 | Survived | `src/spec/engine.js:316` | ConditionalExpression | `typeof section === 'object'` → `true` | 等价（输出不变） | `section === null` 由前项拦截；JSON 标量/数组的 `.name` 与 `.hash` 不是字符串，随后字段检查仍判定结构不完整，结论与原因不变。 | 2026-12-20 |
| `spec` | 732 | Survived | `src/spec/engine.js:422` | LogicalOperator | `!signing.key || !signing.source` → `!signing.key && !signing.source` | 等价（输出不变） | `signingKey()` 只返回 `{}` 或同时带 `key` 与 `source` 的对象，不存在只缺其一的返回；两种写法对 `{}` 都抛错、对完整对象都放行。 | 2026-12-20 |
| `spec` | 763 | Survived | `src/spec/engine.js:449` | StringLiteral | encoding `'utf8'` → `''` | 等价（输出不变） | `writeFile` 写字符串默认编码 utf8，审批文件内容不变。 | 2026-12-20 |
| `spec` | 767 | Survived | `src/spec/engine.js:453` | StringLiteral | encoding `'utf8'` → `''` | 等价（输出不变） | `appendFile` 写字符串默认编码 utf8，审批日志内容不变。 | 2026-12-20 |
| `spec` | 299 | NoCoverage | `src/spec/engine.js:88` | StringLiteral | `error.code ?? 'error'` 的 `'error'` → `''` | 等价（不可达 fallback） | fallback 只在 `readFile` 抛出的错误没有 `code` 时使用；Node fs/readFile 对合法字符串路径抛出的 ENOENT/EISDIR/EACCES/ENAMETOOLONG/ERR_INVALID_ARG_TYPE 等错误均带 `code`，该分支在公开 API 路径不可达。 | 2026-12-20 |

- 以上豁免均逐条对照编译后 JS、替换算子与运行时语义：`diff-compare` 为 `Uint8Array` 越界读取；`verdict-engine` 为短路/同一 verdict/不可达分支/箭头函数参数括号语法等价；`run` 为联合/非联合未用占位、编码默认值、已由前置致命原因拦截的分支、被外层 catch 吞掉的清理异常、以及非批准状态必带 `reason` 时的不可达回退文案；`evaluate` 为条件右操作数死分支、`Math.min` 上界冗余、仅布尔返回路径参数、对象标签兜底、VM 上下文名不影响 message、双重 `codeGeneration` 单层剥离被另一层阻止、`functions` 占位下标与不可达 `JSON.stringify` catch；`baseline` 为缺失入口/catch/空行解析同结果、不可达 fallback、内部构造 diff 字段域冗余、匿名 isMetrics 外部等价、默认 utf8 编码；`spec` 为匿名辅助函数外部等价、输入已排序/最终排序归一、JSON 省略 undefined、默认 utf8 编码、64 位 hex 签名长度与不可达 fs error fallback。独立人工复核如否定结论应立即撤回豁免并补测。
- 未豁免的存活/无覆盖仍按模块保留：`verdict-engine` 0 存活 / 0 无覆盖（13 条存活全部已登记豁免，2026-12-19 重跑 98.23%）、`evaluate` 0 存活 / 0 无覆盖（2026-12-19 四批补测 98.17%，11 存活 + 1 无覆盖已全部登记豁免）、`baseline` 0 存活 / 0 无覆盖（2026-12-20 重跑 96.25%，32 存活 + 3 无覆盖已全部登记豁免）、`spec` **1 存活 / 1 无覆盖未豁免**（`perfBindings` 不可读文件分支 id 172 存活 / id 174 无覆盖，其余 26 存活 + 1 无覆盖已登记豁免，2026-12-20 重跑 96.25%）、`diff-adapter` 229 存活 / 25 无覆盖、`report` 939 存活 / 1151 无覆盖、`config` 723 存活 / 47 无覆盖；`verdict-engine` id 660 已由新增游历状态边界用例杀死（不再存活）。其余存活体继续保留为待补测试/工具复核，不计入豁免。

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
- 当前已完成逐条等价审计的模块：`verdict-engine` **13/13**（存活 13，0 存活未审计）、`diff-compare` 2/2（存活 2）、`run` 18 条（存活 16、无覆盖 2）、`evaluate` 12 条（存活 11、无覆盖 1）、`baseline` 35 条（存活 32、无覆盖 3，全部处理）、`spec` 27 条（存活 26、无覆盖 1；剩余 id 172 存活 / 174 无覆盖未豁免）；其余存活/无覆盖变异未审计，不得据此主张 D-403 完成。后续如主张某个存活体或不可达分支为等价，必须先在本节逐条登记理由与审计人，不能整批豁免。
- 2026-12-20 `baseline` 补测 `test/baseline-audit.test.ts` 3 个顶层测试后重跑 10m26s：898 杀死、32 存活、3 无覆盖、0 错误，**96.25%**；35 条剩余逐条登记等价/不可达豁免（见上表），baseline 审计完成。
- 2026-12-20 `spec` 补测 `test/spec-audit.test.ts` 3 个顶层测试后重跑 11m33s：745 杀死、27 存活、2 无覆盖、0 错误，**96.25%**；26 存活 + 1 无覆盖逐条登记等价豁免 27 条；id 172/174 不可读文件分支当前平台无法可复现触发，明确保留未豁免。
- 后续批次待办：下一步进入 `diff-adapter`（229 存活 + 25 无覆盖），随后 `config`（723+47）、`report`（939+1151），并处理 spec 未豁免 2 条；未审计前不批量豁免，D-403 不勾选。
- WSL Ubuntu 本轮未重跑变异测试，分数仅 Windows 实测；CI 已回填：schedule run `50393023139`（`bccd2de`）全量 10 模块 mutation job success（51.6min），push master run `50434605725`（`649cb01`，命中 `security.yml` 全局触发）全量 10 模块 mutation job success（33.5min），PR run `50429371242`（`9335773`）mutation success（33.3min）+ `pr-acceptance` success（7min）。
- 维护约定（2026-12-20）：每次补测/豁免后必须同步本文件 §1–§3 与 `docs/mutation-report.md`；未逐条登记的存活/无覆盖体不得计入豁免；D-403 在所有登记模块处理完前保持未勾选。
