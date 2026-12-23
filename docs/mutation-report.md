# 变异测试报告（D-401 / D-402 / D-403 / D-404 / D-405）

- 记录日期：2026-12-16 ～ 2026-12-22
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
| `diff-adapter` | `.tmp/test-build/src/diff/adapter.js` | `test/diff-adapter.test.js`、`test/diff-adapter-redaction.test.js`、`test/diff-adapter-json.test.js`、`test/diff-adapter-compare.test.js`、`test/diff-adapter-evidence.test.js`、`test/diff-adapter-history.test.js`、`test/diff-adapter-report.test.js`、`test/diff-adapter-audit.test.js` | `stryker.diff-adapter.json` |
| `baseline` | `.tmp/test-build/src/baseline/{approve,governance,perf,run-store,store}.js` | `test/baseline-store.test.js`、`test/state-machines.test.js`、`test/baseline-governance-targeted.test.js`、`test/baseline-audit.test.js` | `stryker.baseline.json` |
| `spec` | `.tmp/test-build/src/spec/{baselines,engine}.js` | `test/spec-engine.test.js`、`test/spec-approval-null.test.js`、`test/state-machines.test.js`、`test/spec-targeted.test.js`、`test/spec-audit.test.js` | `stryker.spec.json` |
| `report` | `.tmp/test-build/src/report/{html,markdown,metrics,review,summary,triage}.js` 与 `partials/{html,markdown}/{common,document,explore,run,scene}.js`（共 16 个） | `test/report-golden.test.js`、`test/report-escape.test.js`、`test/report-targeted.test.js`、`test/report-variants.test.js`、`test/report-result-variants.test.js`、`test/report-review-rules.test.js`、`test/report-audit.test.js` | `stryker.report.json` |
| `config` | `.tmp/test-build/src/config/{actions,adapters,joint,load,primitives,scenes,security,template,vision-provider,vision,web}.js`（共 11 个） | `test/config-actions.test.js`、`test/config-adapters.test.js`、`test/config-load-branches.test.js`、`test/config-load.test.js`、`test/config-security.test.js`、`test/config-submodules.test.js`、`test/config-template.test.js`、`test/config-audit.test.js` | `stryker.config.json` |
| `run` | `.tmp/test-build/src/run.js` | `test/run-project.test.js`、`test/run-concurrency.test.js`、`test/combination.test.js`、`test/run-targeted.test.js` | `stryker.run.json` |

本轮新增测试：
- `test/report-targeted.test.ts`（摘要/归因/指标/triage 定向用例）
- `test/report-variants.test.ts` + `test/fixtures/report/scene-variants.json`（48 个真实场景分支样例的哈希快照）
- `test/report-result-variants.test.ts` + `test/fixtures/report/result-variants.json`（231 个结果级分支补丁的哈希快照）
- `test/report-review-rules.test.ts` + `test/fixtures/report/review-rule-cases.json`（48 条复核规则的逐条命中与哈希快照）
- `test/config-template.test.ts`（release 配置模板替换）
- `test/run-targeted.test.ts`（16 → 45 个用例，新增 29 个）、`test/run-project.test.ts` 强化断言（35 个用例总数不变；新增 web 探索混沌、非浏览器录屏、联合检查失败阻断、joint 浏览器启动注入与桌面探索选项等分支覆盖）
- `test/diff-adapter-redaction.test.ts`（4 用例）、`test/diff-adapter-json.test.ts`（3）、`test/diff-adapter-compare.test.ts`（5）、`test/diff-adapter-evidence.test.ts`（2）、`test/diff-adapter-history.test.ts`（3）、`test/diff-adapter-report.test.ts`（3）及公共夹具 `test/diff-adapter-helpers.ts`（共 20 个新用例，覆盖脱敏/JSON 差异/文本差异/证据校验/历史运行选择/序列化与摘要）
- `test/diff-adapter-audit.test.ts`（W-005 diff-adapter 逐条审计补测，9 个顶层测试，分 9 批：敏感键矩阵与赋值/块/流/序列解析边界、动态敏感键路径/节点上限/标头/截断传播、历史运行选择与时间戳/文件混杂边界、块标量/续行/引号/脱敏/预览边界、预览脱敏/正文/截断/LCS 边界、历史运行场景结构校验边界、脱敏标量回退/越界路径/历史选择平局、含 U+2028 行分隔符目录名不得误入规范时间戳快速路径、场景证据列表必须逐项 `every` 校验而非 `some`）
- `test/evaluate`/`test/baseline`/`test/spec` 的 W-005 审计补测文件：`test/adapter-evaluate.test.ts` 与 `test/adapter-evaluate-branches.test.ts`（evaluate 四批共 5 个顶层测试）、`test/baseline-audit.test.ts`（3 个顶层测试）、`test/spec-audit.test.ts`（4 个顶层测试，第 4 批用 `syncBuiltinESMExports()` 注入 `createReadStream` 失败以覆盖 `unreadable` 分支）
- `test/config-audit.test.ts`（W-005 config 逐条审计补测，11 批共 16 个顶层测试：标量原语/平台目录键、场景与模板/适配器校验、视觉/评审/混沌/探索/因果、release 模板替换、loadConfig 分支、动作解析、Web/适配器配置段、安全与门禁、边界值与继承/required/载荷/路径收敛等）
- `test/report-audit.test.ts` + `test/fixtures/report/report-audit-hashes.json`（W-005 report 逐条审计补测，21 个顶层测试：metrics/triage/review/summary/common、HTML/Markdown 的 explore/run/scene/document、全量文档渲染、空集合、精确阈值、错误消息、多元素 join、共识门禁、异常录屏、3D 探针与排序逆序等；输出哈希快照用 `UPDATE_GOLDEN=1` 生成）
- `test/report-golden.test.ts` / `test/report-targeted.test.ts` 增加合成样例 `rich.json`（13 个真实场景 + 真实探索/因果/联合/共识/规格/例外/安全结果，规则见 `test/fixtures/report/README.md`）

已登记模块的配置与测试清单由 `scripts/mutation-gate.mjs --check` 校验为一致。

```powershell
# 1. 先编译测试构建
.\.tools\node\node.exe .\node_modules\typescript\bin\tsc -p tsconfig.test.json

# 2. 逐模块跑变异测试（输出 JSON 到 .tmp/mutation/）
.\.tools\node\node.exe .\node_modules\@stryker-mutator\core\bin\stryker.js run stryker.conf.json
.\.tools\node\node.exe .\node_modules\@stryker-mutator\core\bin\stryker.js run stryker.matrices.json
.\.tools\node\node.exe .\node_modules\@stryker-mutator\core\bin\stryker.js run stryker.evaluate.json
.\.tools\node\node.exe .\node_modules\@stryker-mutator\core\bin\stryker.js run stryker.diff.json
.\.tools\node\node.exe .\node_modules\@stryker-mutator\core\bin\stryker.js run stryker.diff-adapter.json
.\.tools\node\node.exe .\node_modules\@stryker-mutator\core\bin\stryker.js run stryker.baseline.json
.\.tools\node\node.exe .\node_modules\@stryker-mutator\core\bin\stryker.js run stryker.spec.json
.\.tools\node\node.exe .\node_modules\@stryker-mutator\core\bin\stryker.js run stryker.report.json
.\.tools\node\node.exe .\node_modules\@stryker-mutator\core\bin\stryker.js run stryker.config.json
.\.tools\node\node.exe .\node_modules\@stryker-mutator\core\bin\stryker.js run stryker.run.json
```

配置要点：
- `coverageAnalysis: "off"`：tap runner 不支持按测试用例覆盖分析；此时每个变异会运行配置中的全部测试文件。
- `inPlace: true`：Stryker 直接改写 `.tmp/test-build` 中的编译产物，结束后从 `.stryker-tmp/backup-*` 还原。变异对象是构建产物，随时可重建。
- `thresholds: { high: 80, low: 60, break: 60 }`：低于 60% 时返回非零退出码。
- `stryker.diff-adapter.json` 显式设置 `disableTypeChecks: false`（避免预处理扫描全项目约 10.6 万个文件导致 OOM）与 `timeoutMS: 120000`（`coverageAnalysis: "off"` 下 tap-runner 每次变异运行配置中全部 8 个 diff-adapter 测试文件，单跑合计约 18.5s；4 worker 并发下旧 20s 上限会把慢变异误记为 Timeout，rerun7 的 48 条 Timeout 为 120s 上限下的确认超时）。
- `stryker.report.json` 与 `stryker.spec.json` 同样显式设置 `disableTypeChecks: false`（否则预处理扫描 `.tools/unity` 等约 10.7 万文件触发 4GB 堆 OOM）与 `timeoutMS: 120000`（避免大测试集在 4 worker 并发下被旧 30s 上限误判为超时）。
- `stryker.config.json` 同样显式设置 `disableTypeChecks: false`（历史 rerun1 因预处理扫描 107,340 个文件在约 4GB 堆 OOM）与 `timeoutMS: 120000`（`coverageAnalysis: "off"` 下 8 个 config 测试文件并发运行，避免 30s 上限误判）。

> **为什么变异编译产物而不是 TS 源文件**：仓库使用 TypeScript **7.0.2**，与 Stryker 10 的
> `TSConfigPreprocessor` 调用 `ts.parseConfigFileTextToJson` 不兼容，直接变异 `src/**/*.ts` 会在启动阶段崩溃
> （`TypeError: ts.parseConfigFileTextToJson is not a function`）。
> `@stryker-mutator/typescript-checker` 已加入 `devDependencies`，但本机同样受 TS 7 兼容性限制，本轮未启用。
> 因此本报告的位置是**编译后 JS 的行列号**，不等同于 TS 源码位置；变异分数反映测试对真实执行逻辑的杀伤力。

## 2. 已登记模块结果（Windows 实测）

| 模块 | 变异体 | 杀死 | 超时 | 存活 | 无覆盖 | 错误 | mutation score（total） | covered | 实测耗时 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `verdict-engine` | 735 | 722 | 0 | 13 | 0 | 0 | **98.23%** | 98.23% | 2026-12-19（重跑 1m20s） |
| `matrices` | 183 | 183 | 0 | 0 | 0 | 0 | **100.00%** | 100.00% | 2026-12-16 |
| `evaluate` | 654 | 641 | 1 | 11 | 1 | 0 | **98.17%** | 98.32% | 2026-12-19（四批补测重跑 6m01s；11 存活 + 1 无覆盖已逐条登记等价豁免） |
| `diff-compare` | 80 | 74 | 4 | 2 | 0 | 0 | **97.50%** | 97.50% | 2026-12-18 |
| `diff-adapter` | 1,906 | 1,756 | 48 | 80 | 22 | 0 | **94.65%** | 95.75% | 2026-12-20（rerun7 重跑 21m32s；80 存活 + 22 无覆盖已逐条登记等价豁免） |
| `baseline` | 933 | 898 | 0 | 32 | 3 | 0 | **96.25%** | 96.56% | 2026-12-20（重跑 10m26s；32 存活 + 3 无覆盖已逐条登记等价豁免） |
| `spec` | 774 | 747 | 0 | 26 | 1 | 0 | **96.51%** | 96.64% | 2026-12-22（注入式补测重跑 5m18s；26 存活 + 1 无覆盖已逐条登记等价豁免，原 172/174 已杀死） |
| `report` | 7,112 | 7,044 | 0 | 66 | 2 | 0 | **99.04%** | 99.07% | 2026-12-22（审计补测 rerun9 重跑 36m51s；66 存活 + 2 无覆盖已逐条登记等价豁免） |
| `config` | 6,083 | 5,998 | 0 | 76 | 9 | 0 | **98.60%** | 98.75% | 2026-12-21（11 批补测 rerun10 重跑 32m28s；76 存活 + 9 无覆盖已逐条登记等价豁免） |
| `run` | 593 | 563 | 12 | 16 | 2 | 0 | **96.96%** | 97.29% | 17m24s（2026-12-19） |
| **合计** | **19,053** | **18,626** | **65** | **322** | **40** | **0** | **98.10%** | **98.31%** | — |

- 10 个已登记模块全部 ≥70%；核心 8 模块组（`run.ts`、`verdict/engine.ts`、`config/*`、`report/*`、`adapters/evaluate.ts`、`baseline/*`、`spec/*`、`diff/*`）全部 ≥70%，其中 `diff/*` 由 `diff-compare` 97.50% 与 `diff-adapter` **94.65%** 组成；`report/*` 经 2026-12-22 逐条审计补测由 70.61% 提升到 **99.04%**。
- `covered` 只统计被测试执行到的变异，`total` 把无覆盖变异计入分母；
  Stryker 的 `# timeout` 计入杀死，因此合计 killing = 18,626 杀死 + 65 超时 = 18,691，18,691 / 19,053 = 98.10%。
- `diff-compare` 2026-12-18 新增 3 个用例（仅宽度/仅高度尺寸不一致、差异图像素颜色、抗锯齿 `includeAA=false`）后实测：80 变异体、74 杀死、4 超时、2 存活、0 无覆盖、0 错误，total **97.50%**；剩余 2 个存活体为循环边界 `i <= mask.length`，已逐条审计并登记等价豁免（见 `docs/mutation-survivor-audit.md`）。
- `diff-adapter` 2026-12-17 新增 6 个测试文件/20 个用例后从 26.97% 提升到 86.67%（1,906 变异体：1,606 杀死、46 超时、229 存活、25 无覆盖、0 错误，covered 87.83%，约 14m06s）。2026-12-20 W-005 逐条审计新增 `test/diff-adapter-audit.test.ts` 9 个顶层测试后运行 `node node_modules/@stryker-mutator/core/bin/stryker.js run stryker.diff-adapter.json`（rerun7，21m32s）：1,906 变异体、1,756 杀死、48 超时、80 存活、22 无覆盖、0 错误，total **94.65%**、covered **95.75%**；80 存活 + 22 无覆盖共 102 条逐条审计并登记等价豁免（见 `docs/mutation-survivor-audit.md`）。
- `verdict-engine` 2026-12-19 在 2026-12-18 基础上新增“已完成游历无发现不得判未完成”断言（杀死变异 660）后重跑：735 变异体、722 杀死、0 超时、13 存活、0 无覆盖、0 错误，total **98.23%**（1m20s）；13 个存活体逐条审计为等价并登记（含新增 id 450 箭头函数参数括号语法等价），该模块无未审计存活体。
- `run` 2026-12-19 新增 29 个定向用例并补 joint 浏览器启动注入（`RunJointOptions.launchBrowser`）后实测：593 变异体、563 杀死、12 超时、16 存活、2 无覆盖、0 错误，total **96.96%**、covered **97.29%**，耗时 17m24s；16 个存活体与 2 个无覆盖体逐条审计为等价并登记（见 `docs/mutation-survivor-audit.md`）。
- `evaluate` 2026-12-19 四批审计：共新增 5 个顶层测试（第 1 批 2 个：23 条 description 锁定、type 数组/非法项与数值/长度/元素数边界；第 2 批 1 个：getPath 多位索引、schema-shape null/标量、nullable=false、规则 skip、enum 多值、uniqueItems BigInt/Symbol、required 非字符串项、properties null/数组、evaluateAdapterValue undefined/共享引用/沙箱属性/eval 禁止/超时、evaluateAdapterExpr JSON 预览；第 3 批 1 个：getPath `a.length`/字符串 length、p95 降序与 20 元素边界、properties/array-keywords 单关键字、enum 对象深比较；第 4 批 1 个：浮点/阈值类型/pattern 守卫与规则级防御分支）。第 4 批重跑 6m01s：654 变异体、641 杀死、1 超时、11 存活、1 无覆盖、0 错误，total **98.17%**、covered **98.32%**（原 77.06%，杀死 +137、超时 +1、存活 138→11、无覆盖 12→1）；剩余 11 存活 + 1 无覆盖逐条审计为等价并登记 12 条豁免，evaluate 审计完成。
- `baseline` 2026-12-20 审计：新增 `test/baseline-audit.test.ts` 3 个顶层测试（`test/baseline-store.test.js`/`state-machines`/`baseline-governance-targeted` 之外新增 store/run-store 逐字段校验与时间戳、性能基线校验/归档/审批/比较边界、审批日志/历史版本/漂移扫描/影响分析边界）。重跑 10m26s：933 变异体、898 杀死、0 超时、32 存活、3 无覆盖、0 错误，total **96.25%**、covered **96.56%**（原 86.50%，杀死 +91、存活 115→32、无覆盖 11→3）；剩余 32 存活 + 3 无覆盖逐条审计为等价/不可达并登记 35 条豁免，baseline 审计完成。
- `spec` 2026-12-20 审计：新增 `test/spec-audit.test.ts` 3 个顶层测试（第 4 批于 2026-12-22 追加；基线绑定 viewport/哈希/指标/排序校验、快照全配置段字段与契约模板/缺失文件/联合场景哈希、密钥长度边界/签名锚点/changed-sections/baselineOnly/审批过期与幂等）。重跑 11m33s：774 变异体、745 杀死、0 超时、27 存活、2 无覆盖、0 错误，total **96.25%**、covered **96.50%**（原 83.85%，杀死 +96、存活 115→27、无覆盖 10→2）；剩余 26 存活 + 1 无覆盖逐条登记等价豁免 27 条；`perfBindings` 不可读文件分支（id 172 存活 / 174 无覆盖）当前 Windows 平台无法在 readdir 与哈希之间可复现触发，未登记豁免，保留待后续注入式测试。2026-12-22 注入式补测（`syncBuiltinESMExports()` 让 `createReadStream` 失败但保留 `readFile` 成功）杀死 id 172/174 两条后重跑 5m18s：774 变异体、747 杀死、0 超时、26 存活、1 无覆盖、0 错误，total **96.51%**、covered **96.64%**；剩余 26 存活 + 1 无覆盖与既有 27 条等价豁免一一对应，未豁免归零。
- `config` 2026-12-21 审计：新增 `test/config-audit.test.ts` 11 批 16 个顶层测试；`stryker.config.json` 启用 `disableTypeChecks: false`、`timeoutMS: 120000` 与审计测试文件注册后 rerun10 耗时 32m28s：6,083 变异体、5,998 杀死、0 超时、76 存活、9 无覆盖、0 错误，total **98.60%**、covered **98.75%**（原 87.34%/88.02%，杀死 +685、存活 723→76、无覆盖 47→9）；76 存活 + 9 无覆盖逐条审计并登记等价豁免 85 条，config 审计完成、无未豁免存活。历史 rerun2 无审计测试时 13m29s 为 87.34%，逐批补测后收敛；`disableTypeChecks: false` 避免扫描 107,340 个文件 OOM。
- `report` 2026-12-22 审计：新增 `test/report-audit.test.ts` 21 个顶层测试与 `test/fixtures/report/report-audit-hashes.json` 输出哈希快照（metrics/triage/review/summary/common、HTML/Markdown explore/run/scene/document、全量文档渲染、空集合、精确阈值、错误消息、多元素 join、共识门禁、异常录屏、3D 探针与排序逆序），并在 `stryker.report.json` 注册该测试文件。rerun8（42m40s）已到 7,112 变异体、7,037 杀死、0 超时、73 存活、2 无覆盖、0 错误，total **98.95%**、covered **98.97%**；按逐条审计结论补齐最后 7 条可测边界后 rerun9（36m51s）：7,112 变异体、7,044 杀死、0 超时、66 存活、2 无覆盖、0 错误，total **99.04%**、covered **99.07%**（原 70.61%/84.25%）；66 存活 + 2 无覆盖共 68 条逐条登记等价豁免，report 审计完成、无未豁免存活。
- `report` 分文件（2026-12-22 rerun9）：`metrics.js` 96.90%、`review.js` 98.18%、`summary.js` 97.97%、`triage.js` 95.80%；
  partials：html `common.js` 100.00% / `document.js` 99.85% / `explore.js` 98.85% / `run.js` 100.00% / `scene.js` 99.67%；
  markdown `common.js` 100.00% / `document.js` 98.57% / `explore.js` 100.00% / `run.js` 100.00% / `scene.js` 99.16%。
- `config` 分文件（2026-12-21）：`actions.js` 99.06%、`adapters.js` 98.80%、`joint.js` 98.62%、`load.js` 95.95%、
  `primitives.js` 98.64%、`scenes.js` 99.73%、`security.js` 98.01%、`template.js` 100.00%、
  `vision-provider.js` 98.61%、`vision.js` 99.75%、`web.js` 99.77%。
- JSON 明细位于 `.tmp/mutation/{verdict-engine,matrices,evaluate,diff-compare,diff-adapter,baseline,spec,report,config,run}.json`。

### 候选转登记记录

| 候选 | 补测前实测 | 补测后实测 | 结论 |
| --- | --- | --- | --- |
| `diff-adapter` | 26.97%（仅 6 用例：492 杀死、22 超时、902 存活、490 无覆盖） | 根因是 41 KB 适配器主体几乎未被测试执行；2026-12-17 新增 20 个用例后 **1,906 变异体、1,606 杀死、46 超时、229 存活、25 无覆盖、0 错误，total 86.67%、covered 87.83%**；2026-12-20 W-005 逐条审计再增 `test/diff-adapter-audit.test.ts` 9 个顶层测试后 rerun7：**1,906 变异体、1,756 杀死、48 超时、80 存活、22 无覆盖、0 错误，total 94.65%、covered 95.75%** | 满足 `break: 60` 与 D-403 ≥70% 目标，已登记为第 10 个模块（`stryker.diff-adapter.json`）；2026-12-20 审计后 102 条存活/无覆盖全部登记等价豁免 |
| `config` | 87.34%（6,083 变异体、5,313 杀死、723 存活、47 无覆盖、0 错误，covered 88.02%） | 2026-12-17 已登记在册；2026-12-21 按 W-005 逐条审计补测 `test/config-audit.test.ts` 11 批 16 个顶层测试并重跑 rerun10（32m28s）：**6,083 变异体、5,998 杀死、0 超时、76 存活、9 无覆盖、0 错误，total 98.60%、covered 98.75%** | 满足 `break: 60` 与 D-403 ≥70% 目标；85 条存活/无覆盖全部逐条登记等价豁免，审计完成 |

- 补测前 490 个无覆盖变异没有被解释为「等价变异」；2026-12-17 补测后剩余 229 存活 + 25 无覆盖全部按存活体清点；2026-12-18～22 完成 `diff-compare`、`verdict-engine`、`run`、`evaluate`、`baseline`、`diff-adapter`、`config`、`report` 的逐条等价审计（见下），其中 diff-adapter 2026-12-20 rerun7 后 80 存活 + 22 无覆盖、config 2026-12-21 rerun10 后 76 存活 + 9 无覆盖、report 2026-12-22 rerun9 后 66 存活 + 2 无覆盖均已逐条登记等价；`spec` 2026-12-22 注入式补测后 26 存活 + 1 无覆盖与既有 27 条豁免一一对应，未豁免归零。

## 3. 存活变异与豁免

- 已登记 10 模块合计 **322 存活 + 40 无覆盖**（另有 65 超时已计入杀伤），逐模块/逐文件清点见
  `docs/mutation-survivor-audit.md`。
- 已完成 **362 条等价豁免**（`diff-compare` 2 条循环边界 + `verdict-engine` 13 条短路/同值/不可达分支/语法等价 + `run` 18 条（存活 16、无覆盖 2）+ `evaluate` 12 条（存活 11、无覆盖 1）+ `diff-adapter` 102 条（存活 80、无覆盖 22）+ `config` 85 条（存活 76、无覆盖 9：不可达死代码/重复校验、默认 utf8 编码、String 幂等、trim/归一冗余、短路守卫、适配器白名单下非命中循环、被后续补齐/返回覆盖的默认值、release 路径冗余检查等）+ `baseline` 35 条（存活 32、无覆盖 3：条件冗余/短路等价、不可达 fallback、默认编码、畸形元数据守卫等价、内部构造域冗余等）+ `spec` 27 条（存活 26、无覆盖 1：匿名辅助函数外部等价、排序被最终归一、JSON 省略 undefined、编码默认值、签名/过期/原因边界冗余、不可达 fs code fallback 等；原 172/174 已由 2026-12-22 注入式测试杀死）+ `report` 68 条（存活 66、无覆盖 2：过滤后不可达回退、下游去重/空值合并、异常兜底、分支同值、属性不存在被过滤、非空保证下的可选链等）），均经过单条代码审查并登记理由；**未豁免 0 存活 / 0 无覆盖**，
  未把未审计存活体当作「等价」放行。后续如主张新的等价变异，必须先逐条登记理由与审计人。
- 每个变异的 `mutatorName`、状态、替换文本和编译后行列号见 `.tmp/mutation/*.json`；后续补齐测试或登记豁免时需逐条引用。

## 4. 未完成项（零静默）

| 项 | 状态 | 原因 / 下一步 |
| --- | --- | --- |
| D-403 扩展到核心 8 模块 ≥70% | **已完成（2026-12-22）** | 核心 8 模块组全部 ≥70% 并登记为 10 个模块：`run.ts` 96.96%、`verdict/engine.ts` 98.23%、`config/*` **98.60%**、`report/*` **99.04%**、`adapters/evaluate.ts` **98.17%**、`baseline/*` **96.25%**、`spec/*` **96.51%**、`diff/*`（`diff-compare` 97.50% + `diff-adapter` **94.65%**）；合计 19,053 变异体 / **98.10%**、0 错误。10 个模块的 322 存活 + 40 无覆盖共 362 条已逐条登记等价豁免，未豁免 0；明细见 `docs/mutation-survivor-audit.md`。
| D-404 CI 增量门禁 | 已接入且 10 模块全量 CI 成功（2026-12-19 回填） | `scripts/mutation-gate.mjs` + `security.yml`；模块注册表 10 个；`mutation` job 超时 180 分钟。真实 CI：schedule run `50393023139`（`bccd2de`）按 `--all` 全量 10 模块 mutation success（51.6min）；push master run `50434605725`（`649cb01`，命中 `security.yml` 全局触发）全量 10 模块 mutation success（33.5min，10 个模块逐个 PASS）；PR run `50429371242`（`9335773`）mutation success（33.3min）且 `pr-acceptance` success（7min） |
| TS 源文件级变异 | 未做 | 需 Stryker 支持 TypeScript 7，或引入与 TS 7 并存的兼容工具链 |
| 等价变异豁免清单 | 362 条 / 未豁免 0 | `diff-compare` 2 条、`verdict-engine` 13 条、`run` 18 条、`evaluate` 12 条、`diff-adapter` 102 条（80 存活 + 22 无覆盖）、`config` 85 条（76 存活 + 9 无覆盖）、`baseline` 35 条（32 存活 + 3 无覆盖）、`spec` 27 条（26 存活 + 1 无覆盖；原 172/174 已杀死）、`report` 68 条（66 存活 + 2 无覆盖）均已逐条登记，结论写入 `docs/mutation-survivor-audit.md` |
| 跨平台复跑 | CI Ubuntu 全量已完成（2026-12-22/23） | Windows 本机 10 模块分数为主口径；PR #18（`3a09aec`）GitHub Ubuntu CI run `51087421520` 已完整重跑 10 模块并全部 PASS：verdict-engine 98.23%、matrices 100%、evaluate 98.17%、diff-compare 97.50%、diff-adapter 94.65%、baseline **96.14%**（897 杀死/33 存活/3 无覆盖）、spec 96.51%、report 99.04%、config **98.54%**（5,994 杀死/78 存活/11 无覆盖）、run 96.96%（571 杀死/4 超时/16 存活/2 无覆盖），Linux 合计 19,053 变异体 / 18,629 杀死 / 57 超时 / 325 存活 / 42 无覆盖 / 0 错误 / 98.07%（covered 98.29%）。差异根因（2026-12-23 核对）：① `baseline` 仅 `src/baseline/governance.js:80` 去掉 `.sort()` 的变异在 Linux 存活——测试依赖 `readdir` 枚举顺序（`a`/`C`），Linux 挂载文件系统顺序恰好与 `.reverse()` 后一致而 Windows NTFS 不一致，属测试顺序脆弱而非代码语义差异；② `config` 仅 `src/config/joint.js:435-438` 联合场景目录冲突守卫在 Linux 出现 2 无覆盖 + 2 存活——`test/scene-collision.test.ts` 只在 `win32`/`darwin` 断言折叠冲突，Linux 下 `sceneDirectoryKey` 不折叠大小写/尾点导致该守卫未被 Linux 测试触发；③ `run` 存活与无覆盖相同，但 Windows 12 超时 vs Linux 4 超时（8 个变异在 Linux 直接杀死、Windows 因慢测试超时）。其余 7 模块与 Windows 完全一致。2026-12-23 后续补跨平台确定性测试（受控 `readdir` 注入 + `a:b`/`a?b` 目录折叠冲突用例）后，PR 首轮 run `51316652371`（`f01bc63`）Linux CI 仅选 `baseline`、`config`：`baseline` **96.25%**（898 杀死/32 存活/3 无覆盖，269.1s）、`config` **98.60%**（5,998 杀死/76 存活/9 无覆盖，382.4s），与 Windows 完全一致，两处平台差异已消除。WSL Ubuntu 2026-12-19 曾复用同一编译产物重跑全量单测 823 项（820 通过、3 项平台条件跳过、0 失败） |
| 存活变异逐条审计 | 全部完成（10 个模块；matrices 100% 无剩余） | `diff-compare` 2 个、`verdict-engine` 13 个（id 660 已被新测试杀死）、`run` 18 个（16 存活 + 2 无覆盖）、`evaluate` 12 个（11 存活 + 1 无覆盖）、`diff-adapter` 102 个（80 存活 + 22 无覆盖）、`config` 85 个（76 存活 + 9 无覆盖）、`baseline` 35 个（32 存活 + 3 无覆盖）、`spec` 27 个（26 存活 + 1 无覆盖）、`report` 68 个（66 存活 + 2 无覆盖）逐条审计并登记；config 2026-12-21 rerun10 补测 5,313→5,998 杀死，diff-adapter 2026-12-20 rerun7 补测 1,606→1,756 杀死，baseline 2026-12-20 补测 898 杀死，spec 2026-12-22 补测 745→747 杀死（原 172/174 已杀死），report 2026-12-22 rerun9 补测 5,022→7,044 杀死；未豁免 0 |

## 5. 与覆盖率的关系

变异分数不能替代覆盖率，也不能被覆盖率替代：
- 覆盖率说明「代码被执行过」，变异分数说明「断言能否识别行为变化」；
- 例：`verdict-engine` 已达 98.23% 但仍有 13 个存活变异（全部已逐条审计为等价），说明仍存在「执行到但没断言」或不可达/同值分支；
- `report/*` 2026-12-17 曾有 1,151 个无覆盖变异，集中在 html/markdown partials 与 explore/run 分支；2026-12-22 审计补测后只剩 2 个无覆盖与 66 个存活（均已逐条审计为等价）；`config/*` 2026-12-21 补测后仍有 9 个无覆盖与 76 个存活（均已逐条审计为等价）；`diff/adapter.ts` 2026-12-20 补测后仍有 22 个无覆盖变异与 80 个存活变异（均已逐条审计为等价），说明执行覆盖与断言强度都不能由高分替代；
- 引用时须同时给出模块、命令、日期与 total/covered 口径。

## 6. D-404 CI 增量门禁（2026-12-16 接入，2026-12-17 扩到 10 模块）

唯一入口是 `scripts/mutation-gate.mjs`，CI 与本机共用，模块注册表在脚本顶部（当前 10 个模块：
`verdict-engine`、`matrices`、`evaluate`、`diff-compare`、`diff-adapter`、`baseline`、`spec`、`report`、`config`、`run`）。

| 模式 | 行为 |
| --- | --- |
| `--check` | 校验每个模块的源码/测试存在，且 `mutate`、`tap.testFiles`、`thresholds.break ≥ 60` 与注册表一致 |
| `--affected <changed.txt>` | 只跑依赖闭包命中变更文件的模块；`--dry-run` 只打印选择结果 |
| `--all` | 跑全部已登记模块 |

选择规则（fail-closed）：
- 依赖闭包由静态扫描相对 `import` 递归计算，既包含源码依赖也包含测试文件的 import。
- 共享依赖变更会命中所有引用它的模块；例如 `src/util.ts` 命中 `verdict-engine`、`matrices`、`evaluate`、`diff-adapter`、`baseline`、`spec`、`report`、`config`、`run`；
  `src/diff/adapter.ts` 变更命中 `diff-adapter`、`report`、`run`；`src/report/*` 变更命中 `report`，且因 `run.ts` 导入报告渲染而保守带出 `run`；
  `src/config/load.ts` 变更命中 `baseline`、`spec`、`config`、`run`。
- `package.json` / `package-lock.json`、`tsconfig*.json`、`stryker*.json`、`scripts/mutation-gate.mjs`、
  `.github/workflows/security.yml` 变更按全量执行；
- 变更清单缺失或为空按全量执行，不把「没拿到变更」当成「没有受影响模块」；
- 仅 `docs/`、`README*`、`CHANGELOG*` 变更时显式打印跳过原因并退出 0；
- 门禁的「增量」是**模块级选择**，不使用 Stryker `incremental` 缓存；测试文件变更会重新执行对应模块，避免跨测试版本的缓存复用。

CI 接线（`.github/workflows/security.yml`）：
- `unit` job（ubuntu/windows 双平台）在单测前执行 `npm run mutation:check`，配置漂移直接失败；
- `mutation` job（ubuntu-latest，180 分钟）：PR / push 用变更清单跑 `--affected`；`schedule` / `workflow_dispatch` 跑 `--all`；
- 本机耗时实测：`report` 36m51s（2026-12-22 rerun9）、`config` 32m28s（2026-12-21 审计重跑）、`run` 17m24s、`diff-adapter` 21m32s（2026-12-20 重跑）、其余 6 模块累计约 25m，10 模块串行约 124 分钟；180 分钟超时预留约 56 分钟余量（Linux runner 通常慢于本机），若 CI 夜间全量仍超时，下一步应改为按模块矩阵并行；
- 任一模块低于 `break: 60` 时 Stryker 返回非零，job 失败并终止后续模块。

本机实测（2026-12-17，Windows，Node v24.22.3）：
- `--check`：10 个模块源码/测试/配置一致，退出码 0；
- `--all --dry-run`：`verdict-engine, matrices, evaluate, diff-compare, diff-adapter, baseline, spec, report, config, run`；
- `test/mutation-gate.test.ts` **4/4** 通过（选择规则、共享依赖、全局文件、空清单回退、docs 跳过、注册表 10 模块）；
- 同一提交全量单测（2026-12-23 更新）：Windows **889/889**（0 跳过、0 失败；`node --test --test-reporter=spec ".tmp/test-build/test/*.test.js"` 实测）；WSL Ubuntu 历史 **823 项（820 通过、3 项平台条件跳过、0 失败，2026-12-18 版本）**；本机 10 模块全量最新实测为 2026-12-22：19,053 变异体 / 18,626 杀死 / 65 超时 / 322 存活 / 40 无覆盖 / 0 错误 / 98.10% / covered 98.31%，其中 `verdict-engine` 重跑 98.23%、`evaluate` 四批审计 98.17%、`baseline` 重跑 96.25%、`spec` 2026-12-22 注入式补测重跑 96.51%（原 172/174 已杀死）、`diff-adapter` rerun7 重跑 94.65%（1,756 杀死/48 超时/80 存活/22 无覆盖，102 条登记等价）、`config` rerun10 重跑 98.60%（5,998 杀死/0 超时/76 存活/9 无覆盖，85 条登记等价）、`report` rerun9 重跑 99.04%（7,044 杀死/0 超时/66 存活/2 无覆盖，68 条登记等价）；
- 覆盖率（全 `src` 口径，173 个文件，ratchet 通过）：行 **66.03%** / 分支 **83.35%** / 函数 **74.71%**（2026-12-23 实测更新；合并全部 40 个非 security 验收套件后 81.69% / 86.25% / 89.54%，`measuredAt=2026-12-23T11:00:24.840Z`，见 `docs/coverage-ledger.md` §7 与 `docs/coverage-baseline.merged.json`）。

真实 CI 回填（2026-12-19 通过 GitHub API 核对）：
- run **50393023139**（schedule，`bccd2de`，2026-12-18T21:34Z 启动）：`mutation` job success，52min 级全量 10 模块逐个 PASS（verdict-engine 34.3s、matrices 31.2s、evaluate 26.4s、diff-compare 5.7s、diff-adapter 295.2s、baseline 298.9s、spec 153.6s、report 1387.3s、config 518.3s、run 329.6s）；5 个 `acceptance-shard`、`unit` 双平台、`security-smoke` 均 success；
- run **50434605725**（push master，`649cb01`，2026-12-19T02:56Z 启动）：由于命中全局触发文件 `.github/workflows/security.yml` 按全量执行，`mutation` job success（33.5min，10 模块逐个 PASS：verdict-engine 21.4s、matrices 18.9s、evaluate 16.0s、diff-compare 3.4s、diff-adapter 161.6s、baseline 263.4s、spec 115.0s、report 852.6s、config 316.5s、run 219.5s）；`unit (ubuntu-latest)` / `unit (windows-latest)`、`security-smoke`、`acceptance-shard (1..5)`（8 / 16.9 / 10 / 11.8 / 7.3min）全部 success；整体 run conclusion=success；
- run **50429371242**（pull_request，`9335773`）：`mutation` success（33.3min）、`pr-acceptance` success（7min）、双平台 `unit` success；
- run **50442682693**（pull_request，`5caad05`，PR #2）：`mutation` 按受影响模块选择 `verdict-engine`（27.1s）+ `run`（285.6s）success（5.4min），`pr-acceptance` 20 个受影响套件 success（21.4min），双平台 `unit` success（修复 Windows 临时目录 realpath 口径后）；
- run **50444894163**（push master，`420eed7`，2026-12-19T04:44Z）：`mutation` 受影响选择 `verdict-engine`（26.0s）+ `run`（278.4s）success（5.3min），双平台 `unit`、`security-smoke`、5 个 `acceptance-shard`（6.5 / 15.9 / 10.4 / 11.4 / 6.7min，分片 2 含 p2c 119/119 与 desktop-notepad 8/8）全绿，run conclusion=success；
- run **50615224816**（pull_request，PR #14，`b862201`，2026-12-20T10:47Z 启动）：`mutation` 全局触发热跑全量 10 模块 success（10:47:18Z–11:21:21Z，约 34.0min），`pr-acceptance` success（10:47:09Z–10:54:07Z，约 7.0min），`unit (ubuntu-latest)` / `unit (windows-latest)` success（约 1min）；push run **50615013029** 初次取消导致分支保护将 2 项检查记为 cancelled（合并 API 405），经 `rerun-failed-jobs` 以 attempt 2 重跑 `mutation` 与 `pr-acceptance` success 后，PR #14 于 2026-12-20 合并为 `808cfbe`（`merged:true`）；
- PR #16（`f6a8911`，2026-12-21）：PR run **50796771056**（attempt 2）`mutation` 全量 success（12:06:09Z–12:42:19Z，36m10s）、`pr-acceptance` 重跑 success（13:07:02Z–13:14:09Z，7m07s）、双平台 `unit` success；push run **50796761403**（attempt 2）`mutation` success（12:05:54Z–12:59:30Z，53m36s）、`pr-acceptance` success（13:17:39Z–13:24:42Z，7m03s）、双平台 `unit` success。说明：rebase 后强制推送使 push 事件 `before` 指向旧提交 `f010120`，该提交从分支不可达导致原 push `pr-acceptance` 的 `git diff f010120...f6a8911` 失败（非代码/测试失败）；临时恢复旧提交可达后 `rerun-failed-jobs` 重跑成功，临时 tag 已删除。required checks 全绿后 PR #16 于 2026-12-21T13:25:02Z 合并为 `16a499f650c8f6f0d79ccdca1bc5d05fb31aaa7d`（`merged:true`；本段由 PR #17 文档回填）；
- PR #18（`3a09aec`，2026-12-22/23）：PR run **51087421520** 全量 10 模块 `mutation` success（14:50:54Z–15:52:09Z，61m15s：verdict-engine 35.1s、matrices 31.3s、evaluate 67.8s、diff-compare 6.1s、diff-adapter 380.3s、baseline 313.4s、spec 169.7s、report 1676.5s、config 614.6s、run 363.1s）、`pr-acceptance` success（14:50:49Z–14:57:15Z，6m26s）、`unit (windows-latest)` 1m21s、`unit (ubuntu-latest)` 48s success；push run **51087408209** 按变更闭包只选中 `report`（`[mutation-gate] 选择结果（增量）：report`）`mutation` success（14:50:49Z–15:12:20Z，21m31s；report PASS 1279.4s、99.04%）、`pr-acceptance` success（6m21s）、双平台 `unit` success。首轮 PR run `51087421520` 的旧提交 `755fc8a` 暴露 Linux 失败：`report-audit` 摘要快照含 `path.join` 路径分隔符（Windows `\` / Linux `/`）导致 11 个摘要哈希不一致，已由 `3a09aec` 在 `snap()` 统一 `\`→`/` 后重生成哈希修复并重跑全绿。Linux 全量 CI 分数与 Windows 本机口径的差异（零静默）：`baseline` CI **96.14%**（897 杀死/33 存活/3 无覆盖）vs Windows 96.25%（898/32/3），`config` CI **98.54%**（5,994 杀死/78 存活/11 无覆盖）vs Windows 98.60%（5,998/76/9），`run` CI **96.96%**（571 杀死/4 超时/16 存活/2 无覆盖）vs Windows 96.96%（563/12/16/2）；其余 7 模块与 Windows 完全一致（verdict-engine 98.23%、matrices 100%、evaluate 98.17%、diff-compare 97.50%、diff-adapter 94.65%、spec 96.51%、report 99.04%），10 模块均 PASS ≥ break 60。文档主表仍以 Windows 本机实测为准。required checks 全绿后 PR #18 于 2026-12-23T00:04:30Z squash 合并为 `b5dda756c653fa31d43251fa2a634fc92f8385ab`（本段由回填 PR 写入）。
- run **49795911838**（push，`aae3766`，当时 4 模块注册表）：`mutation` 与双平台 `unit` success。
以上证明 D-404 的 PR/push/schedule 三条 CI 路径与 10 模块注册表均真实跑通；不改变本机实测分数只来自 Windows 的口径。
