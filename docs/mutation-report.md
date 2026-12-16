# 变异测试报告（D-401 / D-402 / D-404 / D-405）

- 记录日期：2026-12-15
- 工具：StrykerJS **10.1.1**（`@stryker-mutator/core` + `@stryker-mutator/tap-runner`）
- 测试框架：沿用仓库原生 `node:test`，由 tap runner 以
  `node --test-reporter=tap <testFile>` 执行，不引入第二套测试框架
- 环境：Windows `win32-x64`，Node **v24.22.3**（`.tools/node`），CPU i3-9100
- 目标（D-402）：首期 3 模块 mutation score **≥60%**

## 1. 口径与复现

变异对象是 `tsc -p tsconfig.test.json` 产出的编译后 JS（`.tmp/test-build/src/...`），
测试文件同目录编译产物（`.tmp/test-build/test/...`）。每个模块只跑它的专项测试：

| 模块 | 变异文件 | 测试文件 | 配置 |
| --- | --- | --- | --- |
| `verdict/engine` | `.tmp/test-build/src/verdict/engine.js` | `test/verdict-engine.test.js` | `stryker.conf.json` |
| `coverage/matrices` | `.tmp/test-build/src/coverage/matrices.js` | `test/combination.test.js` | `stryker.matrices.json` |
| `adapters/evaluate` | `.tmp/test-build/src/adapters/evaluate.js` | `test/adapter-evaluate.test.js`、`test/adapter-evaluate-branches.test.js` | `stryker.evaluate.json` |
| `diff/compare` | `.tmp/test-build/src/diff/compare.js` | `test/diff-compare.test.js` | `stryker.diff.json` |

```powershell
# 1. 先编译测试构建
.\.tools\node\node.exe .\node_modules\typescript\bin\tsc -p tsconfig.test.json

# 2. 逐模块跑变异测试（输出 JSON 到 .tmp/mutation/）
.\.tools\node\node.exe .\node_modules\@stryker-mutator\core\bin\stryker.js run stryker.conf.json
.\.tools\node\node.exe .\node_modules\@stryker-mutator\core\bin\stryker.js run stryker.matrices.json
.\.tools\node\node.exe .\node_modules\@stryker-mutator\core\bin\stryker.js run stryker.evaluate.json
.\.tools\node\node.exe .\node_modules\@stryker-mutator\core\bin\stryker.js run stryker.diff.json
```

配置要点：

- `coverageAnalysis: "off"`：tap runner 不支持按测试用例覆盖分析；
- `inPlace: true`：Stryker 直接改写 `.tmp/test-build` 中的编译产物，结束后从
  `.stryker-tmp/backup-*` 还原。变异对象是构建产物，随时可由 `tsc` 重建；
- `thresholds: { high: 80, low: 60, break: 60 }`：低于 60% 时返回非零退出码。

> **为什么变异编译产物而不是 TS 源文件**：仓库使用 TypeScript **7.0.2**，
> Stryker 10 的 `TSConfigPreprocessor` 调用 `ts.parseConfigFileTextToJson`，
> 该 API 在 TS 7 中不存在，直接变异 `src/**/*.ts` 会在启动阶段崩溃
> （`TypeError: ts.parseConfigFileTextToJson is not a function`）。
> 若绕过预处理，用 `buildCommand` 每变异一次就全量 `tsc`，735 个变异体将耗时数小时，
> 不可接受。`@stryker-mutator/typescript-checker` 已加入 `devDependencies`，但本机
> 同样受 TS 7 兼容性限制，本轮未启用。因此本报告的位置是**编译后 JS 的行列号**，
> 不等同于 TS 源码位置；变异分数反映测试对真实执行逻辑的杀伤力。

## 2. 结果

| 模块 | 变异体 | 杀死 | 超时 | 存活 | 无覆盖 | 错误 | mutation score（total） | covered |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `verdict/engine` | 735 | 482 | 0 | 225 | 28 | 0 | **65.58%** | 68.18% |
| `coverage/matrices` | 183 | 113 | 0 | 68 | 2 | 0 | **61.75%** | 62.43% |
| `adapters/evaluate` | 654 | 504 | 0 | 138 | 12 | 0 | **77.06%** | 78.50% |
| `diff/compare`（D-403 新增） | 80 | 68 | 4 | 8 | 0 | 0 | **90.00%** | 90.00% |
| **合计** | **1,652** | **1,167** | **4** | **439** | **42** | **0** | **70.88%** | 72.73% |

- 首期 3 个模块均达到 D-402 的 **≥60%** 目标；2026-12-16 新增的 `diff/compare`
  达到 **90.00%**，是 D-403 的单模块进展，但 D-403 整体仍未完成。
- `total` 把无覆盖变异计入分母；`covered` 只统计被测试执行到的变异；Stryker 的
  `# timeout` 计入杀死，因此合计 killing = 1,167 杀死 + 4 超时。
- 运行耗时：verdict 约 1 分 15 秒、matrices 约 3 分 27 秒、evaluate 约 2 分 18 秒、
  diff/compare 约 2 分 5 秒（concurrency 4，timeout 20s）。

## 3. 存活变异分布（前几类）

| 模块 | 主要存活类型 | 说明 |
| --- | --- | --- |
| `verdict/engine` | StringLiteral 62、ConditionalExpression 57、EqualityOperator 30、LogicalOperator 30、MethodExpression 25、ArrowFunction 19 | 大量 `reason` 文案字符串未被断言；部分 `diff.status` 分支组合没有专门用例 |
| `coverage/matrices` | StringLiteral 56、ConditionalExpression 9、BooleanLiteral 3 | 维度/取值字符串未逐字断言；部分约束边界只测了合法组合 |
| `adapters/evaluate` | ConditionalExpression 56、StringLiteral 41、LogicalOperator 10、EqualityOperator 8、BooleanLiteral 7 | 适配器状态判定分支多，负向组合覆盖不均匀 |
| `diff/compare` | ConditionalExpression 2、EqualityOperator 2、LogicalOperator 1、ObjectLiteral 1、BooleanLiteral 1、ArrayDeclaration 1 | 忽略区域的边界组合、差异图颜色与 pixelmatch 选项仍有 8 个存活体 |

本轮**没有登记等价变异豁免**：D-403 尚未逐条审计 439 个存活变异，不能把未审计的
存活体直接当作「等价」放行。当前结论是「首期 3 模块达到 60%、diff/compare 达到 90%」，
不是「变异测试已收敛」。

## 4. 未完成项（零静默）

| 项 | 状态 | 原因 / 下一步 |
| --- | --- | --- |
| D-403 扩展到核心 8 模块 ≥70% | 部分完成（2026-12-16） | 已新增 `diff/compare` **90.00%**（80 变异体）并纳入 CI 门禁；仍需把 `verdict/engine` 65.58%、`coverage/matrices` 61.75% 提到 ≥70%，并为 `run.ts`、`config/*`、`report/*`、`baseline/*`、`spec/*`、`diff/adapter.ts` 补专项测试与逐条审计等价变异 |
| D-404 CI 增量门禁 | 已完成（2026-12-16） | `scripts/mutation-gate.mjs` + `security.yml` 的 `mutation` job；PR/push 跑受影响模块，夜间/手动触发跑全量，见 §6 |
| TS 源文件级变异 | 未做 | 需等 Stryker 支持 TypeScript 7，或引入与 TS 7 并存的兼容工具链 |
| 等价变异豁免清单 | 未做 | 依赖 D-403 的逐条审计；未审计即不豁免 |
| 跨平台复跑 | 部分完成 | 2026-12-16 在 WSL Ubuntu 复跑 `verdict-engine` 得到 **65.58%**，与 Windows 同分；其余模块与 GitHub CI runner 的分数仍需回填 |

## 5. 与覆盖率的关系

变异分数不能替代覆盖率，也不能被覆盖率替代：

- 覆盖率说明「代码被执行过」，变异分数说明「断言能否识别行为变化」；
- 本轮 `verdict/engine` 行覆盖较高但仍有 225 个存活变异，说明存在「执行到但没断言」；
- 反过来，`matrices` 的 2 个无覆盖变异说明仍有未执行分支；
- 引用时须同时给出模块、命令、日期与 total/covered 口径。

## 6. D-404 CI 增量门禁（2026-12-16）

唯一入口是 `scripts/mutation-gate.mjs`，CI 与本机共用，模块注册表在脚本顶部：

| 模式 | 行为 |
| --- | --- |
| `--check` | 校验每个模块的源码/测试存在，且 `mutate`、`tap.testFiles`、`thresholds.break ≥ 60` 与注册表一致 |
| `--affected <changed.txt>` | 只跑依赖闭包命中变更文件的模块；`--dry-run` 只打印选择结果 |
| `--all` | 跑全部已登记模块 |

选择规则（fail-closed）：

- 依赖闭包由静态扫描相对 `import` 递归计算，既包含源码依赖也包含测试文件的 import；
  例如 `src/verdict/engine.ts` 变更会同时命中 `verdict-engine` 与 `matrices`，因为
  `test/combination.test.ts` 也导入了 engine；
- 共享依赖变更会命中所有引用它的模块；例如 `src/util.ts` 命中 `verdict-engine`、
  `matrices`、`evaluate`，不命中不引用 util 的 `diff-compare`；
- `package.json` / `package-lock.json`、`tsconfig*.json`、`stryker*.json`、
  `scripts/mutation-gate.mjs`、`.github/workflows/security.yml` 变更按全量执行；
- 变更清单缺失或为空按全量执行，不把「没拿到变更」当成「没有受影响模块」；
- 仅 `docs/`、`README*`、`CHANGELOG*` 变更时显式打印跳过原因并退出 0；
- 门禁的「增量」是**模块级选择**，不使用 Stryker `incremental` 缓存；测试文件变更
  会重新执行对应模块，避免跨测试版本的缓存复用。

CI 接线（`.github/workflows/security.yml`）：

- `unit` job（ubuntu/windows 双平台）在单测前执行 `npm run mutation:check`，配置漂移直接失败；
- 新增 `mutation` job（ubuntu-latest，45 分钟）：PR / push 用
  `git diff base...head` 生成变更清单后跑 `--affected`；`schedule` /
  `workflow_dispatch` 跑 `--all`；
- 任一模块低于 `break: 60` 时 Stryker 返回非零，job 失败并终止后续模块。

实测（2026-12-16，Windows 本机与 WSL Ubuntu，Node v24.22.3）：

| 场景 | 选择结果 | 分数 | 退出码 |
| --- | --- | --- | --- |
| `--check` | 4 个模块配置一致 | — | 0 |
| 变更 `src/adapters/evaluate.ts` | 仅 `evaluate` | 77.06% | 0 |
| 变更 `src/coverage/matrix.ts` | 仅 `matrices` | 61.75% | 0 |
| 变更 `src/diff/compare.ts` | 仅 `diff-compare` | 90.00% | 0 |
| WSL 变更 `test/verdict-engine.test.ts` | 仅 `verdict-engine` | 65.58% | 0 |
| `--all --dry-run` | `verdict-engine, matrices, evaluate, diff-compare` | — | 0 |

- `test/mutation-gate.test.ts` 覆盖选择规则、共享依赖、全局文件、空清单回退、
  docs 跳过、反斜杠归一化与配置一致性，**4/4** 通过；
- 同一提交全量单测：Windows **709/709**，WSL Ubuntu **706 个测试（703 通过、3 个平台条件跳过）0 失败**；
- 真实 CI 回填：GitHub Actions run **49795911838**（push master，`aae3766`）中
  `mutation` job **completed/success**，同批 `unit (ubuntu-latest)` 与
  `unit (windows-latest)` 也 success；PR 事件路径尚未触发，等下一次 PR 回填。
- 本轮只验证了脚本、工作流语法与 Linux/Windows 本机执行；4 模块版本的 CI 运行
  需等后续提交回填。
