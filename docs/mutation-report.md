# 变异测试报告（D-401 / D-402 / D-404 / D-405 / D-403 进展）

- 记录日期：2026-12-16
- 工具：StrykerJS **10.1.1**（`@stryker-mutator/core` + `@stryker-mutator/tap-runner`）
- 测试框架：沿用仓库原有 `node:test`，由 tap runner 以 `node --test-reporter=tap <testFile>` 执行，不引入第二套测试框架。
- 环境：Windows `win32-x64`，Node **v24.22.3**（`.tools/node`），CPU i3-9100
- 目标（D-402）：首期 3 模块 mutation score **≥60%**；目标（D-403）：核心 8 模块 **≥70%**（核心 8 模块口径见 `docs/depth-backlog.md`）

## 1. 口径与复现

变异对象是 `tsc -p tsconfig.test.json` 产出的编译后 JS（`.tmp/test-build/src/...`），
测试文件为同目录编译产物（`.tmp/test-build/test/...`）。每个模块只跑下表中的测试文件：

| 模块 | 变异文件 | 测试文件 | 配置 |
| --- | --- | --- | --- |
| `verdict-engine` | `.tmp/test-build/src/verdict/engine.js` | `test/verdict-engine.test.js`、`test/verdict-engine-boundaries.test.js`、`test/verdict-engine-targeted.test.js` | `stryker.conf.json` |
| `matrices` | `.tmp/test-build/src/coverage/matrices.js` | `test/combination.test.js`、`test/matrices-contract.test.js` | `stryker.matrices.json` |
| `evaluate` | `.tmp/test-build/src/adapters/evaluate.js` | `test/adapter-evaluate.test.js`、`test/adapter-evaluate-branches.test.js` | `stryker.evaluate.json` |
| `diff-compare` | `.tmp/test-build/src/diff/compare.js` | `test/diff-compare.test.js` | `stryker.diff.json` |
| `baseline` | `.tmp/test-build/src/baseline/{approve,governance,perf,run-store,store}.js` | `test/baseline-store.test.js`、`test/state-machines.test.js`、`test/baseline-governance-targeted.test.js` | `stryker.baseline.json` |
| `spec` | `.tmp/test-build/src/spec/{baselines,engine}.js` | `test/spec-engine.test.js`、`test/spec-approval-null.test.js`、`test/state-machines.test.js`、`test/spec-targeted.test.js` | `stryker.spec.json` |

本轮新增定向测试：`test/verdict-engine-targeted.test.ts`（7 个用例）、
`test/matrices-contract.test.ts`（5 个）、`test/baseline-governance-targeted.test.ts`（8 个）、
`test/spec-targeted.test.ts`（7 个）。已登记模块的配置与测试清单由
`scripts/mutation-gate.mjs --check` 校验为一致。

```powershell
# 1. 先编译测试构建
.\.tools\node\node.exe .\node_modules\typescript\bin\tsc -p tsconfig.test.json

# 2. 逐模块跑变异测试（输出 JSON 到 .tmp/mutation/）
.\.tools\node\node.exe .\node_modules\@stryker-mutator\core\bin\stryker.js run stryker.conf.json
.\.tools\node\node.exe .\node_modules\@stryker-mutator\core\bin\stryker.js run stryker.matrices.json
.\.tools\node\node.exe .\node_modules\@stryker-mutator\core\bin\stryker.js run stryker.evaluate.json
.\.tools\node\node.exe .\node_modules\@stryker-mutator\core\bin\stryker.js run stryker.diff.json
.\.tools\node\node.exe .\node_modules\@stryker-mutator\core\bin\stryker.js run stryker.baseline.json
.\.tools\node\node.exe .\node_modules\@stryker-mutator\core\bin\stryker.js run stryker.spec.json

# 3. 未登记候选配置（仍可复现）
.\.tools\node\node.exe .\node_modules\@stryker-mutator\core\bin\stryker.js run stryker.diff-adapter.json
.\.tools\node\node.exe .\node_modules\@stryker-mutator\core\bin\stryker.js run stryker.run.json
```

配置要点：
- `coverageAnalysis: "off"`：tap runner 不支持按测试用例覆盖分析。
- `inPlace: true`：Stryker 直接改写 `.tmp/test-build` 中的编译产物，结束后从 `.stryker-tmp/backup-*` 还原。变异对象是构建产物，随时可重建。
- `thresholds: { high: 80, low: 60, break: 60 }`：低于 60% 时返回非零退出码。

> **为什么变异编译产物而不是 TS 源文件**：仓库使用 TypeScript **7.0.2**，与 Stryker 10 的
> `TSConfigPreprocessor` 调用 `ts.parseConfigFileTextToJson` 不兼容，直接变异 `src/**/*.ts` 会在启动阶段崩溃
> （`TypeError: ts.parseConfigFileTextToJson is not a function`）。
> `@stryker-mutator/typescript-checker` 已加入 `devDependencies`，但本机同样受 TS 7 兼容性限制，本轮未启用。
> 因此本报告的位置是**编译后 JS 的行列号**，不等同于 TS 源码位置；变异分数反映测试对真实执行逻辑的杀伤力。

## 2. 已登记模块结果（2026-12-16，Windows 实测）

| 模块 | 变异体 | 杀死 | 超时 | 存活 | 无覆盖 | 错误 | mutation score（total） | covered |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `verdict-engine` | 735 | 667 | 0 | 68 | 0 | 0 | **90.75%** | 90.75% |
| `matrices` | 183 | 183 | 0 | 0 | 0 | 0 | **100.00%** | 100.00% |
| `evaluate` | 654 | 504 | 0 | 138 | 12 | 0 | **77.06%** | 78.50% |
| `diff-compare` | 80 | 68 | 4 | 8 | 0 | 0 | **90.00%** | 90.00% |
| `baseline` | 933 | 807 | 0 | 115 | 11 | 0 | **86.50%** | 87.53% |
| `spec` | 774 | 649 | 0 | 115 | 10 | 0 | **83.85%** | 84.95% |
| **合计** | **3,359** | **2,878** | **4** | **444** | **33** | **0** | **85.80%** | **86.65%** |

- 6 个已登记模块全部 ≥70%；`covered` 只统计被测试执行到的变异，`total` 把无覆盖变异计入分母；
  Stryker 的 `# timeout` 计入杀死，因此合计 killing = 2,878 杀死 + 4 超时。
- `baseline` 分文件：`approve.js` 70.83%、`governance.js` 88.66%、`perf.js` 83.64%、
  `run-store.js` 96.61%、`store.js` 78.57%。
- `spec` 分文件：`baselines.js` 88.61%、`engine.js` 81.75%。
- JSON 明细位于 `.tmp/mutation/{verdict-engine,matrices,evaluate,diff-compare,baseline,spec}.json`。

### 未登记候选（已实测，不满足登记条件或未达 D-403 目标）

| 候选 | 变异文件 | 变异体 | 杀死 | 超时 | 存活 | 无覆盖 | 错误 | score | covered | 结论 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `diff-adapter` | `.tmp/test-build/src/diff/adapter.js` | 1,906 | 492 | 22 | 902 | 490 | 0 | **26.97%** | 36.30% | 低于 `break: 60`，未登记；`stryker.diff-adapter.json`，仅跑 `test/diff-adapter.test.js`（6 用例） |
| `run` | `.tmp/test-build/src/run.js` | 593 | 367 | 10 | 178 | 38 | 0 | **63.58%** | 67.93% | 过 `break: 60` 但低于 D-403 目标 70%；本机全量 11 分 18 秒，暂未加入 CI 全量清单；`stryker.run.json` |

- `diff/adapter.ts` 的 490 个无覆盖变异表明现有 6 个用例远未覆盖 41 KB 适配器主体；不得把低分解释为「等价变异」。
- `run.ts` 已实测但尚有 178 存活 + 38 无覆盖；仍低于 D-403 的 70% 目标。
- `config/*`、`report/*` 尚未跑出模块级 mutation score，本轮不声称任何分数。

## 3. 存活变异与豁免

- 已登记 6 模块合计 **444 存活 + 33 无覆盖**（另有 4 超时已计入杀伤）；候选 `diff-adapter` 与 `run` 另有
  902 + 178 存活和 490 + 38 无覆盖。
- 本轮**没有登记等价变异豁免**：D-403 尚未逐条审计这些存活变异，不能把未审计的存活体当作「等价」放行。
  逐条审计前，存活体保留为待补测试的证据。
- 每个变异的 `mutatorName`、状态和编译后行列号见 `.tmp/mutation/*.json`；后续补齐测试或登记豁免时需逐条引用。

## 4. 未完成项（零静默）

| 项 | 状态 | 原因 / 下一步 |
| --- | --- | --- |
| D-403 扩展到核心 8 模块 ≥70% | 部分完成（2026-12-16） | 6 个已登记模块均 ≥70%（`verdict-engine` 90.75%、`matrices` 100%、`evaluate` 77.06%、`diff-compare` 90.00%、`baseline` 86.50%、`spec` 83.85%）；但 `diff/*` 中的 `diff/adapter.ts` 仅 26.97%，`run.ts` 63.58%，`config/*`、`report/*` 未测，D-403 仍未完成 |
| D-404 CI 增量门禁 | 已完成（2026-12-16，配置已扩到 6 模块） | `scripts/mutation-gate.mjs` + `security.yml`；模块注册表 6 个；新模块 CI 结果待后续 push 运行回填，未自主轮询 GitHub |
| TS 源文件级变异 | 未做 | 需 Stryker 支持 TypeScript 7，或引入与 TS 7 并存的兼容工具链 |
| 等价变异豁免清单 | 未做 | 依赖 D-403 逐条审计；未审计即不豁免 |
| 跨平台复跑 | 部分完成 | Windows 完成 6 模块；WSL Ubuntu 复用同一编译产物重跑全量单测 **736/736 通过**，但 6 模块变异分数仅 Windows 实测，WSL 分数未重测 |

## 5. 与覆盖率的关系

变异分数不能替代覆盖率，也不能被覆盖率替代：
- 覆盖率说明「代码被执行过」，变异分数说明「断言能否识别行为变化」；
- 例如 `verdict-engine` 已达 90.75% 但仍有 68 个存活变异，说明仍存在「执行到但没断言」；
- `evaluate` 的 12 个无覆盖变异说明仍有未执行分支；`diff/adapter.ts` 的 490 个无覆盖变异说明需要先补执行覆盖，再谈断言强度；
- 引用时须同时给出模块、命令、日期与 total/covered 口径。

## 6. D-404 CI 增量门禁（2026-12-16）

唯一入口是 `scripts/mutation-gate.mjs`，CI 与本机共用，模块注册表在脚本顶部（当前 6 个模块：

`verdict-engine`、`matrices`、`evaluate`、`diff-compare`、`baseline`、`spec`）。

| 模式 | 行为 |
| --- | --- |
| `--check` | 校验每个模块的源码/测试存在，且 `mutate`、`tap.testFiles`、`thresholds.break ≥ 60` 与注册表一致 |
| `--affected <changed.txt>` | 只跑依赖闭包命中变更文件的模块；`--dry-run` 只打印选择结果 |
| `--all` | 跑全部已登记模块 |

选择规则（fail-closed）：
- 依赖闭包由静态扫描相对 `import` 递归计算，既包含源码依赖也包含测试文件的 import。
- 共享依赖变更会命中所有引用它的模块；例如 `src/util.ts` 命中 `verdict-engine`、`matrices`、`evaluate`、`baseline`、`spec`；
  `src/types.ts` 命中 `verdict-engine`、`matrices`、`diff-compare`、`baseline`、`spec`。
- `package.json` / `package-lock.json`、`tsconfig*.json`、`stryker*.json`、`scripts/mutation-gate.mjs`、
  `.github/workflows/security.yml` 变更按全量执行；
- 变更清单缺失或为空按全量执行，不把「没拿到变更」当成「没有受影响模块」；
- 仅 `docs/`、`README*`、`CHANGELOG*` 变更时显式打印跳过原因并退出 0；
- 门禁的「增量」是**模块级选择**，不使用 Stryker `incremental` 缓存；测试文件变更会重新执行对应模块，避免跨测试版本的缓存复用。

CI 接线（`.github/workflows/security.yml`）：
- `unit` job（ubuntu/windows 双平台）在单测前执行 `npm run mutation:check`，配置漂移直接失败；
- 新增 `mutation` job（ubuntu-latest，45 分钟）：PR / push 用变更清单跑 `--affected`；`schedule` / `workflow_dispatch` 跑 `--all`；
- 任一模块低于 `break: 60` 时 Stryker 返回非零，job 失败并终止后续模块。

本机实测（2026-12-16，Windows，Node v24.22.3）：
- `--check`：6 个模块源码/测试/配置一致，退出码 0；
- `--all --dry-run`：`verdict-engine, matrices, evaluate, diff-compare, baseline, spec`；
- `test/mutation-gate.test.ts` **4/4** 通过（选择规则、共享依赖、全局文件、空清单回退、docs 跳过、注册表 6 模块）；
- 同一提交全量单测：Windows **736/736**，WSL Ubuntu **736/736**（0 跳过、0 失败）；
- 覆盖率（全 `src` 口径，171 个文件，ratchet 通过）：行 **61.27%** / 分支 **76.76%** / 函数 **71.56%**。

真实 CI 回填（不主动轮询）：最近已核对成功的推送运行 GitHub Actions run **49795911838**（`aae3766`）对应
4 模块版本的 `mutation` job 与双平台 `unit` job 均 success；当前 6 模块注册表的新 CI 运行尚未回填，
PR 事件路径也尚未实际触发。
