# 变异测试存活体审计（2026-12-20）

- 范围：10 个已登记变异模块（`.tmp/mutation/*.json`，Windows `win32-x64`，Node v24.22.3，StrykerJS 10.1.1 tap runner；baseline/spec/diff-adapter 于 2026-12-20 重跑）。
- 目的：按零静默口径逐模块/逐文件清点存活（`Survived`）与无覆盖（`NoCoverage`）变异，记录等价豁免数。
- **审计结论**：已逐条审计并登记等价豁免 **209 条**（`verdict-engine` 13 条（存活 13）、`diff-compare` 2 条（存活 2）、`run` 18 条（存活 16、无覆盖 2）、`evaluate` 12 条（存活 11、无覆盖 1）、`diff-adapter` 102 条（存活 80、无覆盖 22）、`baseline` 35 条（存活 32、无覆盖 3）、`spec` 27 条（存活 26、无覆盖 1）；合计存活 180 条、无覆盖 29 条）；其余 **1,663 存活 + 1,199 无覆盖**仍保留为「待补测试证据」，未做等价性判定（其中 `spec` 的 id 172 存活 + id 174 无覆盖共 2 条不可读文件分支明确未豁免；`config` 723 存活 + 47 无覆盖、`report` 939 存活 + 1,151 无覆盖尚未审计；`diff-adapter` rerun7 的 80 存活 + 22 无覆盖已全部逐条登记等价，无未豁免存活）。豁免不调整 mutation score、不跳过门禁。2026-12-19 重跑 `verdict-engine`（98.23%）、`evaluate` 四批审计（641 杀死 + 1 超时、11 存活、1 无覆盖，**98.17%**，12 条豁免完成）；2026-12-20 `baseline` 重跑 10m26s：933 变异体、898 杀死、32 存活、3 无覆盖、0 错误，86.50%→**96.25%**，35 条豁免完成；2026-12-20 `spec` 重跑 11m33s：774 变异体、745 杀死、27 存活、2 无覆盖、0 错误，83.85%→**96.25%**，27 条豁免，另 172/174 未豁免；2026-12-20 `diff-adapter` 新增 `test/diff-adapter-audit.test.ts` 9 批顶层测试后重跑 21m32s：1,906 变异体、1,756 杀死、48 超时、80 存活、22 无覆盖、0 错误，86.67%→**94.65%**（covered 87.83%→**95.75%**），102 条等价豁免完成。
- 口径：mutation score = (Killed + Timeout) / total；covered = (Killed + Timeout) / (total − NoCoverage)。

## 1. 按模块汇总

| 模块 | 变异体 | 杀死 | 超时 | 存活 | 无覆盖 | 错误 | mutation score | covered | 等价豁免 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `verdict-engine` | 735 | 722 | 0 | 13 | 0 | 0 | 98.23% | 98.23% | 13 |
| `matrices` | 183 | 183 | 0 | 0 | 0 | 0 | 100.00% | 100.00% | 0 |
| `evaluate` | 654 | 641 | 1 | 11 | 1 | 0 | 98.17% | 98.32% | 12 |
| `diff-compare` | 80 | 74 | 4 | 2 | 0 | 0 | 97.50% | 97.50% | 2 |
| `diff-adapter` | 1906 | 1756 | 48 | 80 | 22 | 0 | 94.65% | 95.75% | 102 |
| `baseline` | 933 | 898 | 0 | 32 | 3 | 0 | 96.25% | 96.56% | 35 |
| `spec` | 774 | 745 | 0 | 27 | 2 | 0 | 96.25% | 96.50% | 27 |
| `report` | 7112 | 5022 | 0 | 939 | 1151 | 0 | 70.61% | 84.25% | 0 |
| `config` | 6083 | 5313 | 0 | 723 | 47 | 0 | 87.34% | 88.02% | 0 |
| `run` | 593 | 563 | 12 | 16 | 2 | 0 | 96.96% | 97.29% | 18 |
| **合计** | **19053** | **15917** | **65** | **1843** | **1228** | **0** | **83.88%** | **89.66%** | **209** |

## 2. 按文件清点

| 模块 | 编译产物路径 | 变异体 | 存活 | 无覆盖 | 等价豁免 |
| --- | --- | ---: | ---: | ---: | ---: |
| `verdict-engine` | `src/verdict/engine.js` | 735 | 13 | 0 | 13 |
| `matrices` | `src/coverage/matrices.js` | 183 | 0 | 0 | 0 |
| `evaluate` | `src/adapters/evaluate.js` | 654 | 11 | 1 | 12 |
| `diff-compare` | `src/diff/compare.js` | 80 | 2 | 0 | 2 |
| `diff-adapter` | `src/diff/adapter.js` | 1906 | 80 | 22 | 102 |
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
| `diff-adapter` | 82 | Survived | `src/diff/adapter.js:62` | EqualityOperator | `index <= text.length` | 等价（越界读取） | 引号扫描 `index <= text.length` 多出一次越界迭代：`text[text.length]` 为 `undefined`，既不等于反斜杠也不等于引号，循环立即结束；返回值与 `index < text.length` 相同。 | 2026-12-20 |
| `diff-adapter` | 98 | Survived | `src/diff/adapter.js:70` | ConditionalExpression | `true` | 等价（前置约束） | 块标量条件 `first === '\|' \|\| first === '>'` 由下一行正则 `/^[\|>]/` 再次强制；首字符非 `\|`/`>` 时正则必失败，改成 `true` 只提前计算正则，结果不变。 | 2026-12-20 |
| `diff-adapter` | 127 | Survived | `src/diff/adapter.js:73` | EqualityOperator | `cursor <= text.length` | 等价（切片截断） | `cursor <= text.length` 仅在块标量头行到达 EOF 时把内部 `cursor` 推到 `length+1`；该值只作为 `end` 返回并用于 `slice(start,end)`，JS 自动截断到 `length`，脱敏区间不变。 | 2026-12-20 |
| `diff-adapter` | 134 | Survived | `src/diff/adapter.js:75` | ConditionalExpression | `false` | 等价（切片截断） | `cursor === text.length` 改为 `false` 时，块标量头在 EOF 不提前 return，而是 `cursor+1` 后跳过循环返回 `length+1`；只作为 `slice` 上界，结果与返回 `length` 相同。 | 2026-12-20 |
| `diff-adapter` | 144 | Survived | `src/diff/adapter.js:81` | EqualityOperator | `lineEnd <= text.length` | 等价（切片截断） | 块标量续行扫描 `lineEnd <= text.length` 仅在末行无换行时越界到 `length+1`，随后 `cursor` 取 `length+1` 并退出循环；返回的 `end` 仅用于 `slice`，截断后区间不变。 | 2026-12-20 |
| `diff-adapter` | 158 | Survived | `src/diff/adapter.js:85` | ConditionalExpression | `true` | 等价（切片截断） | 块标量空白行分支把条件改为 `true`：仅当 `lineEnd === text.length`（末尾空白行）时 `cursor` 由 `length` 变为 `length+1`；循环随即结束，返回的 `cursor` 仅用于 `slice`，区间不变。 | 2026-12-20 |
| `diff-adapter` | 160 | Survived | `src/diff/adapter.js:85` | EqualityOperator | `lineEnd <= text.length` | 等价（切片截断） | 块标量空白行分支 `lineEnd <= text.length` 与 `<` 仅在 `lineEnd === text.length` 时差异为 `cursor=length+1` vs `length`；仅作 `slice` 上界，输出不变。 | 2026-12-20 |
| `diff-adapter` | 164 | Survived | `src/diff/adapter.js:88` | OptionalChaining | `line.match(/^[ \t]*/)[0]` | 等价（match 恒非空） | `line.match(/^[ \t]*/)` 不带 `g`，匹配空串模式时恒返回数组（含空串匹配），`?.` 永不短路；去掉可选链后 `[0]` 结果相同。 | 2026-12-20 |
| `diff-adapter` | 165 | Survived | `src/diff/adapter.js:88` | Regex | `/[ \t]*/` | 等价（首位置匹配） | `/[ \t]*/` 去掉 `^` 后引擎从下标 0 尝试，`*` 允许空匹配且贪婪，返回的仍是行首连续空白长度，与锚定版本一致。 | 2026-12-20 |
| `diff-adapter` | 173 | Survived | `src/diff/adapter.js:92` | ConditionalExpression | `true` | 等价（切片截断） | 块标量非空行分支条件改 `true`：仅末行无换行（`lineEnd===length`）时 `cursor` 变为 `length+1`，下一轮循环退出，返回的 `end` 仅用于 `slice`，区间不变。 | 2026-12-20 |
| `diff-adapter` | 174 | Survived | `src/diff/adapter.js:92` | ConditionalExpression | `false` | 等价（额外空行迭代） | 非空行分支改 `false` 时，若行尾有换行，`cursor` 停在换行符上；下一轮把它当作零长度空白行，经空白行分支 `lineEnd+1` 前进到下一行。缩进/块缩进记录不受影响，最终 `cursor` 相同。 | 2026-12-20 |
| `diff-adapter` | 175 | Survived | `src/diff/adapter.js:92` | EqualityOperator | `lineEnd <= text.length` | 等价（切片截断） | 非空行分支 `lineEnd <= text.length` 与 `<` 只在末行无换行时 `cursor=length+1` vs `length`；随后退出循环，`end` 仅作 `slice` 上界，输出不变。 | 2026-12-20 |
| `diff-adapter` | 176 | Survived | `src/diff/adapter.js:92` | EqualityOperator | `lineEnd >= text.length` | 等价（额外空行/截断） | 非空行分支 `lineEnd >= text.length`：有换行时 `lineEnd<length` 走 `lineEnd`（下一轮作为空行前进一格，与 #174 同理）；无换行时 `lineEnd===length` 走 `lineEnd+1` 并退出循环；`end` 仅作 `slice` 上界，结果不变。 | 2026-12-20 |
| `diff-adapter` | 191 | Survived | `src/diff/adapter.js:99` | EqualityOperator | `index <= text.length` | 等价（越界读取） | 流式集合扫描 `index <= text.length` 多一次越界迭代：`char=undefined`，既非引号/方括号/花括号，循环立即结束，扫描结果不变。 | 2026-12-20 |
| `diff-adapter` | 268 | NoCoverage | `src/diff/adapter.js:122` | StringLiteral | `"Stryker was here!"` | 等价（不可达 fallback） | `text[start+1] ?? ''` 仅在键值 `-` 位于字符串末尾时取回退值：`/[ \t]/.test('Stryker was here!')` 与测试空串同为 false，`sequence` 均为 false。 | 2026-12-20 |
| `diff-adapter` | 275 | Survived | `src/diff/adapter.js:125` | EqualityOperator | `end <= text.length` | 等价（切片截断） | 序列值扫描 `end <= text.length` 仅在 `text[end]` 为换行前到 EOF 时越界到 `length+1`，循环退出；`end` 仅作为 `slice` 上界，截断后区间相同。 | 2026-12-20 |
| `diff-adapter` | 285 | Survived | `src/diff/adapter.js:129` | EqualityOperator | `end <= text.length` | 等价（切片截断） | 普通标量扫描 `end <= text.length` 在 EOF 时 `text[length]` 为 `undefined`，正则 `/[\s,;}\]]/` 测试字符串 `"undefined"` 为 false，`end` 变为 `length+1`；仅作 `slice` 上界，结果不变。 | 2026-12-20 |
| `diff-adapter` | 302 | Survived | `src/diff/adapter.js:136` | EqualityOperator | `lineEnd <= text.length` | 等价（切片截断） | keyIndent 续行扫描 `lineEnd <= text.length` 仅在末行无换行时越界到 `length+1`，`end=cursor` 返回 `length+1` 而非 `length`；仅作 `slice` 上界，区间不变。 | 2026-12-20 |
| `diff-adapter` | 316 | Survived | `src/diff/adapter.js:140` | ConditionalExpression | `true` | 等价（切片截断） | keyIndent 空白行分支条件改 `true`：仅末尾空白行（`lineEnd===length`）时 `cursor=length+1`、`end=cursor`；循环退出且只用于 `slice`，区间不变。 | 2026-12-20 |
| `diff-adapter` | 318 | Survived | `src/diff/adapter.js:140` | EqualityOperator | `lineEnd <= text.length` | 等价（切片截断） | 同 #316：空白行分支 `lineEnd <= text.length` 仅把末尾 EOF 的 `cursor/end` 推为 `length+1`；`slice` 截断后结果相同。 | 2026-12-20 |
| `diff-adapter` | 322 | Survived | `src/diff/adapter.js:144` | OptionalChaining | `line.match(/^[ \t]*/)[0]` | 等价（match 恒非空） | keyIndent 续行 `line.match(/^[ \t]*/)` 不带 `g` 恒返回数组，`?.` 冗余；去掉可选链后 `[0]` 相同。 | 2026-12-20 |
| `diff-adapter` | 323 | Survived | `src/diff/adapter.js:144` | Regex | `/[ \t]*/` | 等价（首位置匹配） | `/[ \t]*/` 去掉 `^` 仍从下标 0 贪婪匹配行首空白，得到的缩进长度与锚定正则相同。 | 2026-12-20 |
| `diff-adapter` | 343 | Survived | `src/diff/adapter.js:148` | ConditionalExpression | `true` | 等价（切片截断） | keyIndent 非空行分支条件改 `true`：仅末行无换行时 `cursor/end` 变为 `length+1` 并退出循环，仅作 `slice` 上界，区间不变。 | 2026-12-20 |
| `diff-adapter` | 344 | Survived | `src/diff/adapter.js:148` | ConditionalExpression | `false` | 等价（额外空行迭代） | keyIndent 非空行分支改 `false`：有换行时 `cursor` 停在换行处，下一轮当作零长度空白行经空白行分支前进一行并同步 `end`；最终 `end` 不变。 | 2026-12-20 |
| `diff-adapter` | 345 | Survived | `src/diff/adapter.js:148` | EqualityOperator | `lineEnd <= text.length` | 等价（切片截断） | keyIndent 非空行分支 `lineEnd <= text.length` 仅在末行无换行时把 `cursor/end` 推为 `length+1`；退出循环后仅作 `slice` 上界，输出不变。 | 2026-12-20 |
| `diff-adapter` | 346 | Survived | `src/diff/adapter.js:148` | EqualityOperator | `lineEnd >= text.length` | 等价（额外空行/截断） | keyIndent 非空行分支 `lineEnd >= text.length`：有换行时退化为下一轮空白行推进（同 #344）；无换行时 `length+1` 并退出；`end` 仅作 `slice` 上界，结果相同。 | 2026-12-20 |
| `diff-adapter` | 369 | NoCoverage | `src/diff/adapter.js:162` | StringLiteral | `"Stryker was here!"` | 等价（不可达 fallback） | 候选正则三组 `match[1] ?? match[2] ?? match[3] ?? ''`：正则三个分支必有一个命中，回退 `''` 不可达；即使占位串被使用也会因不含敏感词在 `SENSITIVE_KEY.test` 处跳过。 | 2026-12-20 |
| `diff-adapter` | 396 | Survived | `src/diff/adapter.js:178` | OptionalChaining | `value.slice(keyLineStart, keyEnd).match(/^[ \t]*/)[0]` | 等价（match 恒非空） | `value.slice(...).match(/^[ \t]*/)` 不带 `g` 恒返回数组，`?.` 冗余；去掉可选链后 `[0]` 相同。 | 2026-12-20 |
| `diff-adapter` | 398 | Survived | `src/diff/adapter.js:178` | Regex | `/[ \t]*/` | 等价（首位置匹配） | `/[ \t]*/` 去掉 `^` 仍从切片下标 0 贪婪匹配行首空白，缩进长度一致。 | 2026-12-20 |
| `diff-adapter` | 416 | Survived | `src/diff/adapter.js:184` | ConditionalExpression | `true` | 等价（越界读取） | 分隔后空白跳过循环条件改 `true`：当 `separator===value.length` 时 `value[separator]` 为 `undefined`，`/[ \t]/.test(undefined)` 为 false，循环立即结束，与 `< length` 等价。 | 2026-12-20 |
| `diff-adapter` | 417 | Survived | `src/diff/adapter.js:184` | EqualityOperator | `separator <= value.length` | 等价（越界读取） | 同 #416：`separator <= value.length` 多出一次 `undefined` 测试，正则不匹配任何空白字符，循环行为与结果不变。 | 2026-12-20 |
| `diff-adapter` | 434 | Survived | `src/diff/adapter.js:189` | ConditionalExpression | `true` | 等价（越界读取） | 赋值起点空白跳过循环条件改 `true`：`start===value.length` 时 `value[start]` 为 `undefined`，`/\s/.test(undefined)` 为 false，循环结束，与 `< length` 等价。 | 2026-12-20 |
| `diff-adapter` | 435 | Survived | `src/diff/adapter.js:189` | EqualityOperator | `start <= value.length` | 等价（越界读取） | 同 #434：`start <= value.length` 仅在越界时多测试一次 `undefined`，`/\s/` 为 false，结果不变。 | 2026-12-20 |
| `diff-adapter` | 452 | Survived | `src/diff/adapter.js:193` | EqualityOperator | `commentEnd <= 0` | 等价（边界不可达） | `commentEnd = value.indexOf('\n', start)` 中 `start>=1`（位于 `:` 之后且指向 `#`），因此 `commentEnd` 只可能为 `>=start` 或 `-1`，不可能为 0；`<= 0` 与 `< 0` 等价。 | 2026-12-20 |
| `diff-adapter` | 456 | Survived | `src/diff/adapter.js:196` | OptionalChaining | `value.slice(nextStart).match(/^[ \t]*/)[0]` | 等价（match 恒非空） | `value.slice(nextStart).match(/^[ \t]*/)` 不带 `g` 恒返回数组，`?.` 冗余；去掉后 `[0]` 相同。 | 2026-12-20 |
| `diff-adapter` | 458 | Survived | `src/diff/adapter.js:196` | Regex | `/[ \t]*/` | 等价（首位置匹配） | `/[ \t]*/` 去掉 `^` 仍从切片下标 0 贪婪匹配行首空白，结果一致。 | 2026-12-20 |
| `diff-adapter` | 474 | Survived | `src/diff/adapter.js:204` | ConditionalExpression | `false` | 等价（逻辑包含） | flag 判定 `slice(...)==='--' \|\| value[match.index-1]==='-'` 中前项被后项蕴含（前两字符为 `--` 时前一字符必为 `-`）；把前项替换为 `false` 不改变整个 `\|\|` 的真值。 | 2026-12-20 |
| `diff-adapter` | 476 | Survived | `src/diff/adapter.js:204` | MethodExpression | `value` | 等价（逻辑包含） | 同 #474：把前项切片表达式替换为 `value`（仅在整体值恰为 `--` 时为真，而包含当前键匹配时不可能），后项 `value[match.index-1]==='-'` 已覆盖前项为真的全部情形。 | 2026-12-20 |
| `diff-adapter` | 477 | Survived | `src/diff/adapter.js:204` | MethodExpression | `Math.min(0, match.index - 2)` | 等价（逻辑包含） | 同 #474：`Math.max(0, idx-2)` 改 `Math.min(0, idx-2)` 只会把切片变为空前缀/更早前缀；若结果可能为 `--` 则前字符必为 `-`，后项已为真；否则前项本为 false，OR 结果不变。 | 2026-12-20 |
| `diff-adapter` | 478 | Survived | `src/diff/adapter.js:204` | ArithmeticOperator | `match.index + 2` | 等价（逻辑包含） | 同 #474：`match.index - 2` 改 `+2` 使 `slice(idx+2, idx)` 恒为空串，前项恒 false；而前项为真的全部情形后项已为 true，OR 真值不变。 | 2026-12-20 |
| `diff-adapter` | 491 | Survived | `src/diff/adapter.js:208` | ConditionalExpression | `false` | 等价（后置检查兜底） | `start >= value.length` 仅在 `start===length` 时与 `false` 不同（`start>length` 不可达：分隔符最大到 `length-1`）；继续执行后 `assignmentValueEnd` 在 `start===length` 返回 `length`，紧随的 `end <= start` 仍 `continue`，不更新 `cursor/output`。 | 2026-12-20 |
| `diff-adapter` | 492 | Survived | `src/diff/adapter.js:208` | EqualityOperator | `start > value.length` | 等价（边界不可达） | `start > value.length` 恒 false：`start` 来自 `separator+1`（`separator<=length-1`）、`nextStart+nextIndent` 或 `separator`，均不超过 `length`；`===length` 时仍由 `end<=start` 兜底跳过，行为不变。 | 2026-12-20 |
| `diff-adapter` | 566 | Survived | `src/diff/adapter.js:255` | ConditionalExpression | `false` | 等价（输出相同） | `safeValue(undefined)` 改走后续：`redactJson(undefined)` 为 `undefined`，`JSON.stringify` 返回 `undefined`，`?? String(value)` 得 `"undefined"`，`preview` 返回 `{text:"undefined",truncated:false}`，与直接返回完全一致。 | 2026-12-20 |
| `diff-adapter` | 577 | NoCoverage | `src/diff/adapter.js:262` | BlockStatement | `{}` | 等价（不可达 catch） | `safeValue` catch 仅在 `JSON.stringify(redactJson(value))` 抛错时进入；公开路径 `value` 均来自 `JSON.parse` 的 JSON 数据（无 BigInt/循环引用），`safeTextPreview` 只传入字符串，序列化不会抛错，catch 不可达，块改 `{}` 无行为差异。 | 2026-12-20 |
| `diff-adapter` | 578 | NoCoverage | `src/diff/adapter.js:263` | ObjectLiteral | `{}` | 等价（不可达 catch） | 同 #577：catch 不可达，对象字面量改 `{}` 不影响任何公开路径输出。 | 2026-12-20 |
| `diff-adapter` | 579 | NoCoverage | `src/diff/adapter.js:263` | BooleanLiteral | `true` | 等价（不可达 catch） | 同 #577：catch 不可达，`truncated:false`→`true` 不影响任何公开路径输出。 | 2026-12-20 |
| `diff-adapter` | 580 | Survived | `src/diff/adapter.js:266` | BlockStatement | `{}` | 等价（敏感标记冗余） | `pathKey` 仅在 `addChange` 的 `sensitive ? 'token' : pathKey(path)` 与 `walkJson` 深度检测使用；`walkJson` 向下传递的 `sensitive` 已包含每个子键的 `SENSITIVE_KEY` 测试与祖先传播，数组路径无键；`safeValue` 仅用 key 做同一敏感测试，undefined 与非敏感串行为相同。`pathKey` 恒返回 undefined 不改变任何可达输入输出。 | 2026-12-20 |
| `diff-adapter` | 581 | Survived | `src/diff/adapter.js:267` | LogicalOperator | `pathName.match(/\.([^.[\]]+)$/)?.[1] && pathName.match(/\["([^"]+)"\]$/)?.[1]` | 等价（敏感标记冗余） | 同 #580：`??` 改 `&&` 只在第一正则命中时改返第二正则结果；标识符路径（`$.key`）第二正则不匹配返回 undefined，实际键与返回 undefined 均非敏感（若敏感则 `sensitive` 已为 true），安全值预览一致。 | 2026-12-20 |
| `diff-adapter` | 583 | Survived | `src/diff/adapter.js:267` | Regex | `/\.([^.[\]]+)/` | 等价（敏感标记冗余） | 同 #580：去掉 `$` 只会在含多个路径段时捕获更早段；祖先键若敏感则 `sensitive` 已传播为 true；祖先非敏感时更早段不含敏感词，与真实末键同属非敏感，`safeValue`/深度判定结果不变。 | 2026-12-20 |
| `diff-adapter` | 584 | Survived | `src/diff/adapter.js:267` | Regex | `/\.([^.[\]])$/` | 等价（敏感标记冗余） | 同 #580：去掉 `+` 使首正则只捕获末段单字符（常规路径因长度>1 不匹配返回 undefined）；单字符不可能匹配 `SENSITIVE_KEY`，与真实非敏感键对 `safeValue`/深度判定等价。 | 2026-12-20 |
| `diff-adapter` | 585 | Survived | `src/diff/adapter.js:267` | Regex | `/\.([.[\]]+)$/` | 等价（敏感标记冗余） | 同 #580：字符类改为 `[.[\]]` 只匹配点/方括号本身，常规键路径不匹配返回 undefined；与真实非敏感键在敏感测试上同样为 false，输出不变。 | 2026-12-20 |
| `diff-adapter` | 587 | Survived | `src/diff/adapter.js:268` | Regex | `/\["([^"]+)"\]/` | 等价（敏感标记冗余） | 同 #580：方括号正则去掉 `$` 只会在多层括号路径中捕获更早方括号键；祖先敏感时 `sensitive` 已为 true，祖先非敏感时更早键亦非敏感；`safeValue` key 敏感测试结果不变。 | 2026-12-20 |
| `diff-adapter` | 588 | Survived | `src/diff/adapter.js:268` | Regex | `/\["([^"])"\]$/` | 等价（敏感标记冗余） | 同 #580：`([^"]+)` 改 `([^"])` 只捕获方括号键首字符（或更短），单字符不可能匹配 `SENSITIVE_KEY`；与真实非敏感键对 `safeValue`/深度判定结果一致。 | 2026-12-20 |
| `diff-adapter` | 589 | Survived | `src/diff/adapter.js:268` | Regex | `/\["(["]+)"\]$/` | 等价（敏感标记冗余） | 同 #580：`([^"]+)` 改 `([" ]+)` 仅捕获引号序列，正常 `$["key"]` 路径不匹配返回 undefined；对非敏感键的敏感测试同为 false，输出不变。 | 2026-12-20 |
| `diff-adapter` | 664 | Survived | `src/diff/adapter.js:306` | ConditionalExpression | `false` | 等价（敏感标记冗余） | `walkJson` 中 `redacted = sensitive \|\| (key !== undefined && SENSITIVE_KEY.test(key))`：记录子节点在入参 `sensitive` 已并入 `SENSITIVE_KEY.test(childKey)`，数组元素继承父节点敏感状态且路径为 `[n]` 无键；`pathKey` 项在 `sensitive===false` 时恒应为 false，整体替换为 `false` 不改变 `redacted`。 | 2026-12-20 |
| `diff-adapter` | 666 | Survived | `src/diff/adapter.js:306` | ConditionalExpression | `true` | 等价（敏感标记冗余） | 同 #664：`key !== undefined` 改 `true` 后对 `undefined` 调用 `SENSITIVE_KEY.test` 测 `"undefined"` 为 false；对非敏感 key 也为 false，`redacted` 不变。 | 2026-12-20 |
| `diff-adapter` | 667 | Survived | `src/diff/adapter.js:306` | EqualityOperator | `key === undefined` | 等价（敏感标记冗余） | 同 #664：`key !== undefined` 改反向只会在 `key` 已定义时短路第二项；`sensitive===false` 时真实 key 非敏感，`SENSITIVE_KEY.test` 原本也为 false，结果相同。 | 2026-12-20 |
| `diff-adapter` | 1042 | Survived | `src/diff/adapter.js:428` | StringLiteral | `""` | 等价（前置已归一化） | `diffText` 内 `before.replace(/\r\n/g, '\n')` 把替换串改为空串（等于删除 CRLF 而非转成 LF）：diffText 不导出，只由 `compareApi`（body 经 `normalizeApi` 的 `replace(/\r\n/g,'\n')` 或 `normalizeJsonLineEndings` 递归替换）、`compareCli`（stdout/stderr 经 replace）、`compareEmbedded`（sent/response 经 replace）调用，进入 diffText 的字符串已不含 `\r\n`，正则永不匹配，替换串取值不影响结果。 | 2026-12-20 |
| `diff-adapter` | 1044 | Survived | `src/diff/adapter.js:429` | StringLiteral | `""` | 等价（前置已归一化） | 同 #1042：`diffText` 的 `after` 参数在所有公开调用链中也已由 `normalizeApi/normalizeCli/normalizeEmbedded` 完成 CRLF→LF 归一；替换串改为空串后正则不匹配任何输入，内部替换取值无影响。 | 2026-12-20 |
| `diff-adapter` | 1075 | Survived | `src/diff/adapter.js:445` | ArithmeticOperator | `right.length + 1` | 等价（类型化数组越界归零） | LCS 矩阵是 `Uint16Array(right.length + 1)`；`j` 起始改为 `right.length+1` 后越界写入被忽略，`j=right.length` 列计算 `Math.max(matrix[i+1][len], undefined)=NaN` 存入 `Uint16Array` 变 0，与该列原初始值 0 相同；其余列完全一致，矩阵不变。 | 2026-12-20 |
| `diff-adapter` | 1103 | Survived | `src/diff/adapter.js:455` | ConditionalExpression | `true` | 等价（短路越界） | LCS 前进条件 `(i<left.length && j<right.length) && left[i]===right[j]` 的前两项改 `true` 后只剩 `left[i]===right[j]`；`i===left.length` 时 `left[i]` 为 undefined，`j===right.length` 时 `right[j]` 为 undefined，均不可能与字符串严格相等，条件仍为 false。 | 2026-12-20 |
| `diff-adapter` | 1104 | Survived | `src/diff/adapter.js:455` | LogicalOperator | `i < left.length \|\| j < right.length` | 等价（AST 优先级保持） | Stryker 插桩后实际变异为 `(i < left.length \|\| j < right.length) && left[i] === right[j]`（报告 replacement 文本不带括号，但插桩保留 AST 优先级）；原式为 `i < left.length && j < right.length && left[i] === right[j]`。当 i 或 j 越界时，越界侧元素为 undefined、另一侧为字符串（左右数组来自字符串 `split`，元素恒为字符串），严格相等为 false；`while (i < left.length \|\| j < right.length)` 保证进入循环体时至少一侧未越界，不会出现两侧同为 undefined 的情况，因此判断结果与原式一致。 | 2026-12-20 |
| `diff-adapter` | 1105 | Survived | `src/diff/adapter.js:455` | ConditionalExpression | `true` | 等价（短路越界） | 单独把 `i < left.length` 改 `true`：`i===left.length` 时 `left[i]` 为 undefined，`undefined === right[j]`（右侧为 split 产出的字符串）恒 false；结果不变。 | 2026-12-20 |
| `diff-adapter` | 1106 | Survived | `src/diff/adapter.js:455` | EqualityOperator | `i <= left.length` | 等价（短路越界） | 单独把 `i < left.length` 改 `i <= left.length`：仅多允许 `i===left.length`，此时 `left[i]` 为 undefined 与字符串严格不等，条件仍 false。 | 2026-12-20 |
| `diff-adapter` | 1108 | Survived | `src/diff/adapter.js:455` | ConditionalExpression | `true` | 等价（短路越界） | 单独把 `j < right.length` 改 `true`：`j===right.length` 时 `right[j]` 为 undefined，`left[i] === undefined` 恒 false。 | 2026-12-20 |
| `diff-adapter` | 1109 | Survived | `src/diff/adapter.js:455` | EqualityOperator | `j <= right.length` | 等价（短路越界） | 单独把 `j < right.length` 改 `j <= right.length`：仅多允许 `j===right.length`，`right[j]` 为 undefined 与字符串严格不等，条件仍 false。 | 2026-12-20 |
| `diff-adapter` | 1117 | Survived | `src/diff/adapter.js:456` | ArithmeticOperator | `i - 1` | 等价（字段未读取） | `same` 操作对象的 `lineNumber: i+1` 改为 `i-1`：后续变更生成循环开头 `if (operation.kind === 'same') continue;` 直接跳过 `same`，其 `lineNumber` 从不被读取，输出不变。 | 2026-12-20 |
| `diff-adapter` | 1158 | Survived | `src/diff/adapter.js:475` | BooleanLiteral | `false` | 等价（截断状态已置位） | `pushChange` 超过上限时已设置 `truncated=true` 并返回 false，所有内层循环遇 false 立即 break；外层的 `limitReached` 仅用于提前结束外层循环，即便保持 false 继续尝试后续 `pushLineChange`，每次也因上限立即返回 false，不追加变更，`changes/truncated` 相同。 | 2026-12-20 |
| `diff-adapter` | 1168 | NoCoverage | `src/diff/adapter.js:482` | StringLiteral | `"Stryker was here!"` | 等价（未使用侧参数） | `pushLineChange` 的 `beforeLine ?? ''`：调用点按 kind 只会在需要 before 预览时传入字符串（changed/removed 使用 `safeLeft[...] ?? ''`），added 分支跳过 before 预览；回退值不可达。 | 2026-12-20 |
| `diff-adapter` | 1174 | NoCoverage | `src/diff/adapter.js:483` | StringLiteral | `"Stryker was here!"` | 等价（未使用侧参数） | `pushLineChange` 的 `afterLine ?? ''` 与 #1168 对称：removed 分支跳过 after 预览，added/changed 调用点已传字符串；回退不可达。 | 2026-12-20 |
| `diff-adapter` | 1210 | Survived | `src/diff/adapter.js:500` | ConditionalExpression | `true` | 等价（等价展开） | `if (operations[addedStart]?.kind === 'added')` 改 `true`：当后续不是 added 时进入配对块，`addedEnd=addedStart`、`paired=0`，随后 removed 循环按顺序对连续 removed 操作逐个调用与 L531 相同的 `pushLineChange(path:line, 'removed', safeLeft[...])`，变更序列与截断行为完全一致，并跳至 `addedStart` 继续。 | 2026-12-20 |
| `diff-adapter` | 1238 | NoCoverage | `src/diff/adapter.js:508` | StringLiteral | `"Stryker was here!"` | 等价（索引有效） | `safeLeft[removed.lineNumber - 1] ?? ''`：removed 操作的 `lineNumber` 来自 `left` 的 1..length，索引必落在 split 数组内且值为字符串，`??` 回退不可达。 | 2026-12-20 |
| `diff-adapter` | 1241 | NoCoverage | `src/diff/adapter.js:508` | StringLiteral | `"Stryker was here!"` | 等价（索引有效） | `safeRight[added.lineNumber - 1] ?? ''`：added 操作行号来自 `right` 的 1..length，索引必为字符串，`??` 回退不可达。 | 2026-12-20 |
| `diff-adapter` | 1243 | Survived | `src/diff/adapter.js:511` | ConditionalExpression | `false` | 等价（截断状态已置位） | 同 #1158：`limitReached` 改 `false` 只影响外层是否立即 break；`pushChange` 已达上限时后续 push 全部无副作用，`changes` 与 `truncated` 不变。 | 2026-12-20 |
| `diff-adapter` | 1257 | NoCoverage | `src/diff/adapter.js:515` | StringLiteral | `"Stryker was here!"` | 等价（索引有效） | 同 #1238：removed 分支的 `safeLeft[...] ?? ''` 索引有效，回退不可达。 | 2026-12-20 |
| `diff-adapter` | 1259 | Survived | `src/diff/adapter.js:518` | ConditionalExpression | `false` | 等价（截断状态已置位） | 同 #1158/#1243：`limitReached` 仅优化提前退出，不改变已达 200 上限后的变更集合与 truncated。 | 2026-12-20 |
| `diff-adapter` | 1273 | NoCoverage | `src/diff/adapter.js:522` | StringLiteral | `"Stryker was here!"` | 等价（索引有效） | 同 #1238/#1241：added 分支的 `safeRight[...] ?? ''` 索引有效，回退不可达。 | 2026-12-20 |
| `diff-adapter` | 1275 | Survived | `src/diff/adapter.js:525` | ConditionalExpression | `false` | 等价（截断状态已置位） | 同 #1158：`limitReached` 改 false 不改变 `changes/truncated` 输出。 | 2026-12-20 |
| `diff-adapter` | 1281 | Survived | `src/diff/adapter.js:531` | ConditionalExpression | `true` | 等价（未使用侧参数） | L531 三元 `operation.kind === 'removed'` 改 `true` 把 beforeLine 参数改为总是从 `safeLeft` 取值；对 removed 本来如此，对 added 而言 `pushLineChange` 的 added 分支跳过 before 预览，参数值不参与输出。 | 2026-12-20 |
| `diff-adapter` | 1287 | NoCoverage | `src/diff/adapter.js:531` | StringLiteral | `"Stryker was here!"` | 等价（索引有效） | L531 removed 分支的 `safeLeft[operation.lineNumber - 1] ?? ''` 索引有效（removed 行号来自 left），回退不可达。 | 2026-12-20 |
| `diff-adapter` | 1288 | Survived | `src/diff/adapter.js:531` | ConditionalExpression | `true` | 等价（未使用侧参数） | L531 `operation.kind === 'added'` 改 `true` 把 afterLine 改为总是从 `safeRight` 取值；对 removed 操作，`pushLineChange` 跳过 after 预览，参数不参与输出。 | 2026-12-20 |
| `diff-adapter` | 1294 | NoCoverage | `src/diff/adapter.js:531` | StringLiteral | `"Stryker was here!"` | 等价（索引有效） | L531 added 分支的 `safeRight[operation.lineNumber - 1] ?? ''` 索引有效（added 行号来自 right），回退不可达。 | 2026-12-20 |
| `diff-adapter` | 1310 | Survived | `src/diff/adapter.js:543` | ConditionalExpression | `false` | 等价（分支同实现） | `typeof artifact.response?.body === 'string'` 改 `false` 会把字符串 body 送入 `normalizeJsonLineEndings(body)`；该函数对字符串执行同样的 `.replace(/\r\n/g, '\n')`，归一化结果完全相同。 | 2026-12-20 |
| `diff-adapter` | 1313 | Survived | `src/diff/adapter.js:543` | StringLiteral | `""` | 等价（分支同实现） | 同 #1310：把比较串 `'string'` 改空串使条件恒 false，字符串 body 走 `normalizeJsonLineEndings` 的字符串分支，得到同一个 CRLF→LF 结果。 | 2026-12-20 |
| `diff-adapter` | 1407 | Survived | `src/diff/adapter.js:592` | BooleanLiteral | `false` | 等价（已脱敏常量） | `addChange(..., REDACTED, REDACTED, true)` 的 sensitive 改 false 后仅改变 pathKey 推导：值为字面量 `[REDACTED]`（长度 10），无论 key 是否敏感，`safeValue` 返回的文本均为 `[REDACTED]` 且 `truncated:false`；变更对象完全相同。 | 2026-12-20 |
| `diff-adapter` | 1423 | Survived | `src/diff/adapter.js:596` | BooleanLiteral | `false` | 等价（已脱敏常量） | 同 #1407：body_hash 分支 sensitive 改 false，传入的 before/after 均为字面量 `[REDACTED]`，`safeValue` 结果恒为 `[REDACTED]`、`truncated:false`。 | 2026-12-20 |
| `diff-adapter` | 1439 | NoCoverage | `src/diff/adapter.js:604` | StringLiteral | `"Stryker was here!"` | 等价（不可达 fallback） | `normalizeCli` 的 `artifact.command ?? ''` 回退不可达：`isCliArtifact` 要求 `typeof value.command === 'string'`，`loadEvidence` 校验通过后才会进入 `normalizeCli`，command 必为字符串。 | 2026-12-20 |
| `diff-adapter` | 1445 | NoCoverage | `src/diff/adapter.js:607` | ArrayDeclaration | `["Stryker was here"]` | 等价（不可达 fallback） | `artifact.changed_files ?? []` 回退不可达：`isCliArtifact` 要求 `isStringArray(value.changed_files)`，数组必存在且为字符串数组。 | 2026-12-20 |
| `diff-adapter` | 1447 | NoCoverage | `src/diff/adapter.js:608` | StringLiteral | `"Stryker was here!"` | 等价（不可达 fallback） | `artifact.stdout ?? ''` 回退不可达：`isCliArtifact` 要求 `typeof value.stdout === 'string'`，stdout 必为字符串。 | 2026-12-20 |
| `diff-adapter` | 1450 | NoCoverage | `src/diff/adapter.js:609` | StringLiteral | `"Stryker was here!"` | 等价（不可达 fallback） | `artifact.stderr ?? ''` 回退不可达：`isCliArtifact` 要求 `typeof value.stderr === 'string'`，stderr 必为字符串。 | 2026-12-20 |
| `diff-adapter` | 1493 | NoCoverage | `src/diff/adapter.js:632` | StringLiteral | `"Stryker was here!"` | 等价（不可达 fallback） | `compareCli` 中 `String(before[key] ?? '')`：`normalizeCli` 总是返回字符串 `stdout/stderr`，`??` 回退不可达；`String(string)` 为原字符串，改占位符不影响输出。 | 2026-12-20 |
| `diff-adapter` | 1495 | NoCoverage | `src/diff/adapter.js:632` | StringLiteral | `"Stryker was here!"` | 等价（不可达 fallback） | 同 #1493：`after[key] ?? ''` 对归一化后的字符串恒不触发。 | 2026-12-20 |
| `diff-adapter` | 1524 | NoCoverage | `src/diff/adapter.js:643` | StringLiteral | `"Stryker was here!"` | 等价（不可达 fallback） | `normalizeEmbedded` 的 `(frame.sent ?? '').replace(...)` 回退不可达：`isEmbeddedArtifact` 要求 `typeof value.sent === 'string'`，校验通过后 sent 必为字符串；回退占位串永不使用。 | 2026-12-20 |
| `diff-adapter` | 1536 | NoCoverage | `src/diff/adapter.js:655` | StringLiteral | `"Stryker was here!"` | 等价（不可达 fallback） | `compareEmbedded` 中 `String(before[key] ?? '')`：`normalizeEmbedded` 的 `sent/response` 已归一为字符串（`response` 空值在归一化时转空串），`??` 回退不可达。 | 2026-12-20 |
| `diff-adapter` | 1538 | NoCoverage | `src/diff/adapter.js:655` | StringLiteral | `"Stryker was here!"` | 等价（不可达 fallback） | 同 #1536：`after[key] ?? ''` 恒不触发，`String` 参数已是字符串。 | 2026-12-20 |
| `diff-adapter` | 1566 | Survived | `src/diff/adapter.js:677` | ConditionalExpression | `false` | 等价（空相对路径同为返回） | `assertInsideRunDir` 中 `relative === ''` 改 `false` 时，空字符串继续执行下一判断：`relative === '..'`、`startsWith('..'+sep)`、`isAbsolute('')` 均为 false，函数自然返回；与原提前 `return` 行为相同。 | 2026-12-20 |
| `diff-adapter` | 1568 | Survived | `src/diff/adapter.js:677` | StringLiteral | `"Stryker was here!"` | 等价（空相对路径同为返回） | 同 #1566：把空串比较改成占位串使 `relative===''` 不命中提前返回，仍会通过后续越界判断并正常返回，无差异。 | 2026-12-20 |
| `diff-adapter` | 1606 | Survived | `src/diff/adapter.js:703` | OptionalChaining | `error.code` | 等价（error 恒为对象） | `evidenceReadError` 仅在 `loadEvidence` 的 catch 中调用；可能的抛出源为 `resolveArtifact` 的 `Error`/Node `realpath` 错误、`readJson` 的 `SyntaxError`/fs 错误，均是非空 Error/SystemError 对象，`error?.code` 与 `error.code` 读取结果相同（缺失时为 undefined）。 | 2026-12-20 |
| `diff-adapter` | 1692 | Survived | `src/diff/adapter.js:777` | ConditionalExpression | `false` | 等价（输入契约） | `buildAdapterDiffReport` 的公开契约中 `current.project` 为字符串；若上一运行 `result.project` 缺失或非字符串，后续 `result.project !== current.project` 严格不等必为 true，同样在 L783 被拒绝，因此前置 `typeof result.project !== 'string'` 检查冗余。 | 2026-12-20 |
| `diff-adapter` | 1695 | Survived | `src/diff/adapter.js:778` | ConditionalExpression | `false` | 等价（输入契约） | 同 #1692：`current.type` 按契约是字符串，上一运行 `result.type` 缺失/非字符串会在 `result.type !== current.type` 被拒绝，前置 typeof 检查冗余。 | 2026-12-20 |
| `diff-adapter` | 1719 | Survived | `src/diff/adapter.js:789` | BlockStatement | `{}` | 等价（隐式 undefined） | `loadCandidate` 的 catch 块 `{ return undefined; }` 改 `{}`：catch 后即函数末尾，async 函数自然完成时返回值同样是 undefined，与显式 return 相同。 | 2026-12-20 |
| `diff-adapter` | 1741 | Survived | `src/diff/adapter.js:798` | EqualityOperator | `index <= ordered.length` | 等价（越界被 catch） | 快速路径循环 `index <= ordered.length` 多出一次 `index===length`：`entry` 为 undefined，`loadCandidate` 内访问 `entry.name` 抛 TypeError 被其自身 try/catch 捕获并返回 undefined；外层 `if(!candidate) continue` 后循环结束，结果不变。 | 2026-12-20 |

- 以上豁免均逐条对照编译后 JS、替换算子与运行时语义：`diff-compare` 为 `Uint8Array` 越界读取；`verdict-engine` 为短路/同一 verdict/不可达分支/箭头函数参数括号语法等价；`run` 为联合/非联合未用占位、编码默认值、已由前置致命原因拦截的分支、被外层 catch 吞掉的清理异常、以及非批准状态必带 `reason` 时的不可达回退文案；`evaluate` 为条件右操作数死分支、`Math.min` 上界冗余、仅布尔返回路径参数、对象标签兜底、VM 上下文名不影响 message、双重 `codeGeneration` 单层剥离被另一层阻止、`functions` 占位下标与不可达 `JSON.stringify` catch；`baseline` 为缺失入口/catch/空行解析同结果、不可达 fallback、内部构造 diff 字段域冗余、匿名 isMetrics 外部等价、默认 utf8 编码；`spec` 为匿名辅助函数外部等价、输入已排序/最终排序归一、JSON 省略 undefined、默认 utf8 编码、64 位 hex 签名长度与不可达 fs error fallback；`diff-adapter` 为越界多一次迭代/切片截断、无锚点正则与无 `g` 匹配恒非空、不可达 `??` fallback 与 catch、敏感路径冗余、LCS 短路越界与 `Uint16Array` 越界归零、截断标志幂等、分支同实现、已脱敏常量、空相对路径/输入契约冗余、AST 优先级保持的 `&&`→`||`（#1104）。独立人工复核如否定结论应立即撤回豁免并补测。
- 未豁免的存活/无覆盖仍按模块保留：`verdict-engine` 0 存活 / 0 无覆盖（13 条存活全部已登记豁免，2026-12-19 重跑 98.23%）、`diff-compare` 0 存活 / 0 无覆盖（2 条存活已登记豁免，2026-12-18 97.50%）、`run` 0 存活 / 0 无覆盖（16 存活 + 2 无覆盖已登记豁免，2026-12-19 96.96%）、`evaluate` 0 存活 / 0 无覆盖（2026-12-19 四批补测 98.17%，11 存活 + 1 无覆盖已全部登记豁免）、`diff-adapter` **0 存活 / 0 无覆盖未豁免**（80 存活 + 22 无覆盖全部登记等价豁免，2026-12-20 rerun7 94.65%）、`baseline` 0 存活 / 0 无覆盖（2026-12-20 重跑 96.25%，32 存活 + 3 无覆盖已全部登记豁免）、`spec` **1 存活 / 1 无覆盖未豁免**（`perfBindings` 不可读文件分支 id 172 存活 / id 174 无覆盖，其余 26 存活 + 1 无覆盖已登记豁免，2026-12-20 重跑 96.25%）、`report` 939 存活 / 1151 无覆盖、`config` 723 存活 / 47 无覆盖；`verdict-engine` id 660 已由新增游历状态边界用例杀死（不再存活）。未审计的 `report`/`config` 与 spec 未豁免 2 条继续保留为待补测试/工具复核，不计入豁免。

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
- 当前已完成逐条等价审计的模块：`verdict-engine` **13/13**（存活 13，0 存活未审计）、`diff-compare` 2/2（存活 2）、`run` 18 条（存活 16、无覆盖 2）、`evaluate` 12 条（存活 11、无覆盖 1）、`diff-adapter` **102/102**（存活 80、无覆盖 22，全部存活/无覆盖体均已登记）、`baseline` 35 条（存活 32、无覆盖 3，全部处理）、`spec` 27 条（存活 26、无覆盖 1；剩余 id 172 存活 / 174 无覆盖未豁免）；`matrices` 100% 无剩余。`config`/`report` 的存活/无覆盖变异未审计，不得据此主张 D-403 完成。后续如主张某个存活体或不可达分支为等价，必须先在本节逐条登记理由与审计人，不能整批豁免。
- 2026-12-20 `baseline` 补测 `test/baseline-audit.test.ts` 3 个顶层测试后重跑 10m26s：898 杀死、32 存活、3 无覆盖、0 错误，**96.25%**；35 条剩余逐条登记等价/不可达豁免（见上表），baseline 审计完成。
- 2026-12-20 `spec` 补测 `test/spec-audit.test.ts` 3 个顶层测试后重跑 11m33s：745 杀死、27 存活、2 无覆盖、0 错误，**96.25%**；26 存活 + 1 无覆盖逐条登记等价豁免 27 条；id 172/174 不可读文件分支当前平台无法可复现触发，明确保留未豁免。
- 2026-12-20 `diff-adapter` 补测 `test/diff-adapter-audit.test.ts`（9 个顶层测试，分 9 批：敏感键矩阵与赋值/块/流/序列解析边界、动态敏感键路径/节点上限/标头/截断、历史选择与时间戳/文件混杂、块标量/续行/引号/脱敏/预览、预览脱敏/正文/截断/LCS、历史场景结构校验、脱敏标量回退/越界路径/历史平局、U+2028 行分隔符目录名不得误入规范时间戳快速路径、场景证据列表逐项 every 校验）后，运行 `node node_modules/@stryker-mutator/core/bin/stryker.js run stryker.diff-adapter.json`（`coverageAnalysis: "off"`、`disableTypeChecks: false`、`timeoutMS: 120000`、`concurrency: 4`、`inPlace: true`）耗时 21m32s：1,906 变异体、1,756 杀死、48 超时、80 存活、22 无覆盖、0 错误，total **94.65%**、covered **95.75%**（原 86.67%/87.83%）；102 条存活/无覆盖逐条登记等价豁免（80 存活 + 22 无覆盖），无未豁免存活。`timeoutMS` 说明：`coverageAnalysis: "off"` 时 tap-runner 对每个变异运行配置中全部 8 个测试文件（单跑合计约 18.5s，redaction 单文件约 13.2s），4 worker 并发下 20s 上限会把慢变异误记为 Timeout；放宽到 120s 后本次 48 条 Timeout 为确认的超时。`disableTypeChecks: false` 用于避免预处理扫描全项目（本次 106,808 个文件）导致 OOM。`#1104` 以 Stryker 实际插桩 AST（`(i < left.length || j < right.length) && left[i] === right[j]`）判定为等价，而非以报告 replacement 文本裸替换判定。
- 后续批次待办：下一步进入 `config`（723 存活 + 47 无覆盖），随后 `report`（939 存活 + 1,151 无覆盖），并处理 `spec` 未豁免 2 条；未审计前不批量豁免，D-403 不勾选。
- WSL Ubuntu 本轮未重跑变异测试，分数仅 Windows 实测；CI 已回填：schedule run `50393023139`（`bccd2de`）全量 10 模块 mutation job success（51.6min），push master run `50434605725`（`649cb01`，命中 `security.yml` 全局触发）全量 10 模块 mutation job success（33.5min），PR run `50429371242`（`9335773`）mutation success（33.3min）+ `pr-acceptance` success（7min）。
- 维护约定（2026-12-20）：每次补测/豁免后必须同步本文件 §1–§3 与 `docs/mutation-report.md`；未逐条登记的存活/无覆盖体不得计入豁免；D-403 在所有登记模块处理完前保持未勾选。
