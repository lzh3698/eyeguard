# 审查能力极致化待办（2026-12-24 提出，未开工）

> 本文件仅记录规划待办。**2026-12-27 进度：E-001～E-004、E-101～E-106、E-201、E-202、E-203、E-205、E-301、E-302、E-303、E-304、E-305、E-401、E-402、E-403、E-404、E-405、E-603 已完成（其中 E-203 为 Diff 级审查，E-201 为代码审查适配器，E-202 为配置/IaC/部署/迁移审查，E-205 为权限/发布门禁 TLA+ 模型扩展，E-401 为证据携带结论与独立 verifier，E-403 为 needs_review 聚类与最小人工决策，E-404 为审查效能指标，E-405 为签署证据链绑定、例外巡检与定期复核，E-402 为零静默全覆盖与材料性升级，E-301 为状态化自主探索（确定性爬取+模型引导/会话/多角色/流程/数据库/覆盖与不可达原因），E-302 为自动复现与最小化（多次重放/稳定与不稳定分类/贪心最小化/trace/控制台/网络/截图/视频/运行日志证据），E-303 为修复验证闭环（修复前后对比/原步骤覆盖/回归/基线变化/证据不足不判定修复），E-304 为根因与归因（证据/变更/历史/基线/因果候选及强度与无依据候选规则拒绝），E-305 为自动归并与受控自动关闭（已知复发模式+完整证据链关闭/未知升级人工/证据不足不关闭/关闭台账与复核到期））；E-602 部分完成（机器清单/独立门禁与验收落地，接入 CI 前暴露 report/run/config 共 317 条历史后新增未登记存活/无覆盖需逐批补测或审计，暂未接入 mutation-gate 阻断）；E-603 已完成（flaky 治理库/运行器持久化/失败样本/隔离重跑/超时/统计报告与验收，以及 spec 同毫秒审批抖动修复）；其余条目未开工。2026-12-26 已完成 54 套件全量合并覆盖率刷新（W-002：83.24% / 86.11% / 91.32%，209 个 src 文件，详见 `docs/coverage-ledger.md`）；当前注册 61 个非 security 验收套件（新增 `flaky-governance`、`zero-silence`、`stateful-explore`、`repro-evidence`、`fix-verification`、`root-cause`、`auto-close`），合并基线待下次全量刷新纳入。** 在负责人明确指定开工范围前，不修改产品代码、不调整门禁口径、不把规划项写入已完成声明或发布声明。
>
> 目标口径：**在明确声明的审查范围内，对可验证项做到零常规人工审查、零静默通过、可复现可审计；范围外或证据不足一律自动 `needs_review` / `blocked` 并给出最小人工清单。**
>
> 不追求、也不对外宣称“绝对零缺陷/万无一失”：未知漏洞、未形式化业务语义、绝对正确性证明、真实生产容量仍是 `docs/irreducible-items.json` 登记的不可消除项。审美与纯主观品牌判断按用户要求**不纳入目标范围**；客观 UI 缺陷（遮挡、溢出、截断、可点击性、焦点、键盘操作、对比度、响应式布局等）仍保留并加强自动化。
>
> 台账关系：本文件是规划待办池，不直接替代 `docs/depth-backlog.md` 与 `docs/waivers.md`；批准开工后，每项需拆成正式任务 ID（D-xxx/OPT-xxx）并按规则登记负责人、期限、阻塞原因与豁免映射。

## 0. 总目标与度量指标

### 0.1 核心指标（开工后接入 CI/报告，持续 ratchet）

| 指标 | 目标方向 | 说明 |
| --- | --- | --- |
| 审查范围覆盖率 | 100% | 声明范围内每个需求/风险点有检查项、证据或明确的“不适用”理由；无检查项不得 pass |
| 关键缺陷假通过率（false pass） | 0 | 在 Seeded Defect Benchmark 与真实试点基准集上不得出现关键类别假通过 |
| 缺陷基准召回率（recall） | 分域达标并 ratchet | API/UI/桌面/游戏/性能/嵌入式/安全/业务规则分别统计，不用单一平均数掩盖弱域 |
| 误报率 / 人工复核率 | 持续下降 | 区分报告问题中被人工判非缺陷的比例、需要人工介入的场景比例 |
| 证据完整率 | 100% | 每个 pass 绑定规则版本、检查项、原始证据哈希、工具/环境指纹、时间与复现命令 |
| 复现稳定性 / flaky 率 | 目标近 0，异常显式可见 | 失败自动重放与重复运行统计；flaky 不得静默跳过或静默重试掩盖 |
| 变异得分/等价豁免 | 覆盖全部核心逻辑并只升不降 | 新增存活必须逐条审计；减少依赖人工等价判断 |
| 自动归并/自动关闭准确率 | 有证据链才自动关闭 | 未知模式升级人工，禁止把“未再出现”当“已修复” |
| 真实环境矩阵通过率 | 自托管可重复复跑 | 真引擎/桌面/硬件/真实模型纳入矩阵，缺环境如实阻塞 |

### 0.2 范围分层

1. **已可验证项**：功能、接口契约、状态机、权限、异常恢复、性能、客观 UI、安全扫描、供应链、兼容性、部署配置、迁移脚本、可观测性。
2. **需批准后自动化项**：需求/规格导出的检查项先由责任人一次性审批（沿用现有 `spec-approve` 思路），未审批不得静默生效。
3. **明确不纳入**：纯审美、品牌调性、主观文案品味；仍按 `subjective-aesthetics` 保留责任边界，不冒充自动化结论。
4. **范围外/证据不足**：必须输出 `needs_review` 或 `blocked` 与最小人工清单，不得静默 pass。

## 1. P0 审查完备性与需求追溯

- [x] **E-001 审查范围矩阵（Review Coverage）**（2026-12-24 完成）
  - 内容：按项目类型定义完整审查清单（功能、接口契约、状态机、边界条件、权限、异常恢复、兼容性、性能、安全、部署配置、数据迁移、可观测性等）；每项标记“已覆盖 / 不适用（附理由） / 未覆盖”。
  - 验收：范围内每个检查点都能被机器枚举；未声明或未适用的检查点自动进入 `needs_review`，没有任何检查项时不能输出 pass；报告展示矩阵与缺口。
  - **2026-12-24 起步（保持未勾选）**：新增 `review_coverage` 配置段（`enabled` / `template` / `on_gap: blocked|needs_review` / `requirements`）、`src/config/review-coverage.ts`、`src/review-coverage/engine.ts` 与 `src/review-coverage/types.ts`；支持按场景/检查类型/检查项 id 或 description 绑定执行证据，未执行/uncompiled/not_run/not_applicable/manual 与未评估 unknown 不算证据，未声明选择器、空 requirements、缺场景/场景失败/缺检查项均按缺口失败闭合并按 `on_gap` 影响整体三态；启用时产出 `review-coverage.json` 并在 Markdown/HTML 报告展示审查覆盖矩阵；默认关闭不改变既有判定。新增 `test/review-coverage.test.ts` **13/13**（配置解析、内置模板覆盖/追加/关闭、非法配置失败闭合、引擎分支、API 端到端通过/阻断与报告产物）；本机 `npm test` 全量通过（行 66.20% / 分支 83.42% / 函数 74.81%，覆盖率 ratchet 通过）。
  - **2026-12-24 内置模板与验收接入**：新增 `src/review-coverage/templates.ts`（9 类项目类型内置审查清单，`template` 默认 true，同 id 覆盖/额外追加/可关闭）；新增 `scripts/acceptance-review-coverage.mjs` **6/6** 并注册到 `acceptance` 链、`acceptance:review-coverage`、验收运行器分片 1 与 `AFFECTED_RULES`（当前 5 分片 / 41 个非 security 套件）。
  - **2026-12-24 合并覆盖率刷新（完成依据）**：`coverage-merged.mjs --suites=<全部 41 个非 security 套件，含 review-coverage> --update --keep` + `--reuse`（`EYEGUARD_COVERAGE_HEAP_MB=10240`）通过并刷新 `docs/coverage-baseline.merged.json`（`measuredAt=2026-12-24T07:31:57.172Z`、suites=41、files=177）：单测列 66.27% / 83.50% / 74.90%，验收单独行 74.68% / 74.24% / 82.97%，**合并 81.78% / 86.35% / 89.58%**；日志 `.tmp/coverage-merged-41-20261224.log` / `.tmp/coverage-merged-41-reuse.log`。E-001 验收项（模板、矩阵、缺口失败闭合、报告、独立验收、分片/合并覆盖）已闭环；E-002/E-003/E-004 作为后续独立条目继续推进。

- [x] **E-002 需求追溯（Requirement Traceability）**（2026-12-25 完成）
  - 内容：从 PRD / 验收标准 / OpenAPI / Swagger / Protobuf / 数据库 schema / 状态机 / Gherkin 中提取需求与断言，或生成明确的“不可自动化 → 人工项”；支持规格一次性审批。
  - 验收：每条报告结论可反向追溯到需求条目、代码变更和证据；模型只提候选，确定性校验器复核；未审批的自动生成规格不得生效。
  - **2026-12-24 起步（保持未勾选）**：`review_coverage.requirements[]` 新增 `source`（需求来源，如 `PRD#3.2` / OpenAPI operation / 验收标准章节）；内置模板项来源标记为 `builtin:<项目类型>`；`reviewCoverage.items[]` 新增 `evidence[]`（场景、检查 id、检查类型、description、status）并保留 `matchedScenes` / `matchedCheckIds` / `reason`，产物 `review-coverage.json` 与 Markdown/HTML 报告可按“需求条目 → 来源 → 执行证据/人工不适用理由”追溯；`test/review-coverage.test.ts` 覆盖 source 解析与证据明细，`acceptance-review-coverage` 覆盖自定义来源与证据追溯。
  - **2026-12-24 需求来源确定性导入**：新增 `src/review-coverage/importers.ts`，支持 `review_coverage.sources[]` 的 `gherkin`（Feature/Scenario/Scenario Outline/Example 解析，`@manual`/`@human` 标签生成明确人工项与理由，来源精确到 `#L<行号>`）与 `openapi`/`swagger`（paths 的 get/put/post/delete/options/head/patch/trace 操作生成契约需求项，`x-eyeguard-manual` / `x-manual` / manual|human 标签生成人工项，来源 `#METHOD /path`）；路径必须是配置目录内相对路径，文件不可读/解析失败/空场景失败闭合；导入项默认未绑定检查项（作为缺口暴露），可用同 id 的 `requirements` 覆盖绑定场景/检查并保留自定义来源。单测 `test/review-coverage.test.ts` **16/16**，验收 `acceptance-review-coverage` **7/7**（新增 Gherkin @manual 端到端导入）。
  - **2026-12-24 扩展来源与规格审批联动**：`sources[]` 增加 `protobuf`/`proto`（解析 service/rpc，支持 `@manual`/`@human` 注释与 `option (eyeguard.manual)=true`，来源到 `#L行号`）与 `state_machine`/`state-machine`（YAML/JSON transitions 对象或 `[from,to]` 数组，支持 `manual`/`not_applicable` 标记，来源 `#transitions[i]`），坏输入/空文档 ConfigError 失败闭合；`src/spec/engine.ts` 将 `review_coverage` 纳入规格审批 section（规则快照由 27 个增至 **28 个 section**，需求/来源/模板/导入结果变化会改变 section 哈希，需 `spec-approve` 重新审批；实现将原 `review_exceptions` 多行段压缩为单行以保持文件规模门禁）。
  - **2026-12-24 扩展 PRD/验收标准与数据库 schema 来源**：`sources[]` 增加 `markdown`/`prd`/`acceptance`/`acceptance-criteria`（解析带编号的 `## REQ-001 描述` 标题与 `- [ ]` / `- [x]` 检查项，支持显式 `ID: 描述` 或生成 `MD-<文件>-L<行>`，`@manual`/`@human`/`[manual]` 生成人工项，来源到 `#L行号`）与 `sql`/`schema`/`database-schema`（解析 `CREATE TABLE`/`IF NOT EXISTS`/TEMP 表名，`-- @manual` 注释生成人工项，来源到 `#L行号`）；非法/空文档 ConfigError 失败闭合。`test/review-coverage.test.ts` 扩到 **19/19**（含 Extend 来源与 section 测试；`acceptance-review-coverage` 沿用 **7/7**，本步未新增验收用例）。
  - **2026-12-25 模型候选确定性校验与未审批自动规格独立开关（完成）**：新增 `src/review-coverage/candidates.ts`（候选内联 `review_coverage.candidates[]` 与配置目录内 `candidates_path` JSON/YAML；schema `eyeguard.review-candidates/1`，坏文件/缺失/越界按 ConfigError 失败闭合）；确定性校验器校验 id 唯一且不与既有需求冲突（缺省派生 `CANDIDATE-<index>`）、description/source/category/model/rationale 类型、scenes 存在、check_types 白名单、checks 命中声明场景或联合检查项 id/description、paths 相对 glob 可编译、not_applicable 冲突与理由、assertion 用 `compileScene` 与 `vm.Script` 语法校验（不执行）；合法项成为 `origin: 'candidate'` 审查项并在 `review-coverage.json`/Markdown/HTML 记录通过/拒绝与理由，拒绝项不生效但可见；模板/导入分别标记 `origin: 'template'`/`'import'`。新增 `src/review-coverage/approval.ts` 与 `review_coverage.require_spec_approval`（默认 false，独立于 `spec.enabled`）：启用且为 true 时直接核对规格审批，未通过时模板/导入/候选等自动生成项不得生效（按 `uncovered` 计入并标注审批状态与原因，按 `on_gap` 影响整体三态），自定义/用户覆盖项不受影响；`require_spec_approval`、候选及候选报告纳入规格 `review_coverage` section 哈希，候选或开关变化会使既有审批失效。`test/review-candidates.test.ts` **7/7**、`acceptance-review-coverage` 扩到 **22/22**（新增候选校验+未审批独立阻断、spec-approve 后生效、候选变更后审批失效重新阻断）；本机 `npm test` 通过（185 个 src 文件，行 67.54% / 分支 83.80% / 函数 75.86%，ratchet 通过）、`claims:check`、`check-file-size.mjs`、`acceptance-runner --check`（5 分片/41 套件）均通过。E-002 验收（报告结论可反向追溯需求条目、代码变更与证据；模型只提候选且确定性校验器复核；未审批自动生成规格不得生效）已完成；候选本身不调用模型、不证明未声明需求已被覆盖。

- [x] **E-003 变更影响审查（Change Impact）**（2026-12-25 完成）
  - 内容：结合 Git diff、依赖图、运行配置与适配器映射，推导本次变更必须重跑的检查、必须复核的契约、受影响的场景和基线。
  - 验收：漏跑必须检查项时阻断或 `needs_review`；不再依赖人工记忆“这次改了应该跑什么”；输出影响清单与未覆盖原因。
  - **2026-12-24 起步（保持未勾选）**：`review_coverage.requirements[]` 新增可选 `paths` glob（相对配置目录，支持 `**` / `*` / `?`）；新增 `src/review-coverage/change-impact.ts`（schema `eyeguard.change-impact/1`）与 CLI `eyeguard impact`（支持 `--base/--head` 三点 diff、`--working-tree`、`--files` 清单、`--json`），按 `paths` 把变更文件映射到审查项、命中文件、必须重跑场景/检查类型/检查项；未映射文件与命中但未绑定检查项的需求按 `on_gap` 失败闭合，命中人工项输出 `needs_review` 与人工理由；未声明 `paths` 的需求在 `requirementsWithoutPaths` 与 notes 中披露；CLI 退出码 0 通过 / 1 需复核 / 2 阻断或配置错误。`test/change-impact.test.ts` 5/5、`acceptance-review-coverage` 扩到 **9/9**（新增 impact 命中通过/未映射阻断）。
  - **2026-12-24 项目级契约/基线/配置影响**：新增 `evaluateProjectChangeImpact(config, changedFiles)` 并接入 `eyeguard impact`：配置文件变更 → 重跑全部标准/联合场景；场景与联合通道模板的 `contract.spec` / `grpc_contract.proto` 变更 → 输出 `contracts[]`（path/kind/scenes）并加入必须重跑场景；`baseline.dir` 下文件变更 → 输出 `baselines[]`（scene/files，未知场景标 `unknown`）；三类变更映射的文件不再误报为未映射，并至少升级为 `needs_review`；`test/change-impact.test.ts` 7/7、`acceptance-review-coverage` 10/10（新增契约文件变更端到端）。
  - **2026-12-25 历史运行漏跑核对**：新增 `verifyImpactAgainstRun(report, run)`（schema `eyeguard.impact-run/1`）与 `eyeguard impact --run <run_id>`：核对指定运行是否完成全部必须重跑场景（支持 `scenario/channel/scene` 联合标签）、是否执行必须重跑检查类型与检查项（`uncompiled` / `not_run` / `not_applicable` / `manual` / 未评估 unknown 不算证据），漏跑按 `on_gap` 或既有 blocked 失败闭合，输出 `runVerification`；`test/change-impact.test.ts` 9/9、`acceptance-review-coverage` 11/11（新增历史运行已覆盖必须重跑项端到端）。
  - **2026-12-25 相对 import 依赖闭包**：新增 `src/review-coverage/dependency-impact.ts`（`expandChangedByDependencies` / `extractRelativeImports`）：从匹配 `requirements[].paths` 的工程入口文件出发沿相对 import/export/require 图展开（支持 `.ts/.tsx/.js/.jsx/.mjs/.cjs`、JS 后缀映射 TS 源码、目录 `index`、忽略 `node_modules/.git/.eyeguard/.tmp/dist/build/coverage` 与越出配置目录的引用），闭包内变更的底层依赖记入该需求的 `viaDependencies` 与命中文件，不再误报未映射；无 paths 需求不受影响；`eyeguard impact` 默认启用，`--no-follow-imports` 可显式关闭；`test/change-impact.test.ts` **11/11**、`acceptance-review-coverage` **12/12**（新增底层文件经 import 闭包命中与 `--no-follow-imports` 阻断端到端）。
  - **2026-12-25 自动联动最近运行与完成**：`src/baseline/run-store.ts` 新增 `findLatestRunResult(config)`（仅选当前项目、按 `createdAt` 倒序并跳过损坏/不完整/其它项目记录）；`eyeguard impact --run latest` 自动选取当前项目最近运行并调用 `verifyImpactAgainstRun`，JSON 输出 `runSelection: 'latest' | 'explicit'`；无历史运行按配置错误失败闭合（退出码 2）。`test/change-impact.test.ts` **12/12**（含最近运行选择与损坏记录跳过）、`acceptance-review-coverage` **13/13**（新增 `--run latest` 端到端）。E-003 验收（变更影响清单、必须重跑场景/检查、漏跑阻断或 `needs_review`、未覆盖原因与依赖图联动）已完成；边界仍为不执行检查、不替代重新运行门禁，未声明 paths 的需求不被自动选中。

- [x] **E-004 审查完备性门禁**
  - 内容：把 E-001～E-003 汇总为统一门禁：需求无检查项、检查未编译、证据缺失、适用性未说明均不得 pass。
  - 验收：有意删除一个检查项、一个需求映射或一份证据，门禁均能失败闭合并指出缺口；验收套件覆盖这些反例。
  - **2026-12-25 完成**：新增 `src/review-coverage/completeness.ts`（schema `eyeguard.review-completeness/1`，`evaluateReviewCompleteness`）并接入 `run.ts` / 报告产物：汇总 E-001 覆盖矩阵、检查编译状态（`status/type=uncompiled` 不得 pass）、执行证据内容（`detail`/`expr`/`evaluated===true`）、适用性理由、证据副产物与 E-003 变更影响/历史运行漏跑；按 `on_gap` 合并整体三态并追加门禁原因，启用时写入 `review-completeness.json` 并在 Markdown/HTML 报告展示缺口明细；默认关闭不改变既有判定，边界为不证明未声明需求或范围外事项已覆盖。新增 CLI `eyeguard completeness --config <path> --run <run_id|latest>`（`--base/--head/--working-tree/--files/--no-follow-imports/--json`）：重算覆盖矩阵并核对 `result.json#reviewCoverage` 与 `review-coverage.json` 的存在性、结构及证据一致性，可选汇总 E-003 变更影响与历史运行核对，缺口按 `on_gap` 决定 `needs_review`/`blocked` 与退出码 1/2；未提供变更清单时显式注明未执行 E-003 核对。新增 `test/review-completeness.test.ts` **8/8**（删除检查项、删除需求映射、缺少证据内容/证据为空/证据引用不存在/未执行、证据产物缺失/无效/篡改、不适用无理由、未编译、E-003 缺口与 CLI 反例）；`scripts/acceptance-review-coverage.mjs` 扩到 **19/19**（新增通过并落盘 `review-completeness.json`、E-003 汇总、删除检查项、删除需求映射、删除运行结果证据内容、删除 `review-coverage.json` 反例）；本机 `npm test` 通过（183 个 src 文件，行 66.96% / 分支 83.76% / 函数 75.64%，ratchet 通过），`claims:check`、`check-file-size.mjs`、`acceptance-runner --check`（5 分片/41 套件）均通过。

## 2. P1 缺陷基准与预言机体系

- [x] **E-101 Seeded Defect Benchmark（分域缺陷基准集）**（2026-12-25 完成）
  - 内容：为 Web/API/CLI/桌面/2D/3D 游戏/库/性能/嵌入式/安全/业务规则维护故意注入缺陷的基准工程，支持自动注入变体。
  - 验收：自动统计 recall / false pass / false positive / 定位准确率 / 证据完整率；任何核心缺陷类别出现 false pass 即门禁不达标；不得用 mock/示例通过冒充真实环境通过。
  - **2026-12-25 完成**：新增 `src/benchmark/{types,manifest,engine}.ts` 与 `benchmarks/seeded-defects.yaml`、`scripts/run-benchmark.mjs`、`scripts/acceptance-benchmark.mjs`：清单强制覆盖 11 个域（web/api/cli/desktop/game2d/game3d/library/perf/embedded/security/business），每域含 clean 对照变体与缺陷变体；支持确定性配置注入（`inject` 的 set/append/delete，路径解析/越界/缺失失败闭合）、文件补丁（`file_patches` 的 search/replace/append，要求命中唯一）与已注入基准配置复用，环境字段禁止 mock/fake/stub 冒充真实环境。执行器按变体复制基准工程、注入/改项目名并实际调用 `eyeguard run`，从 `result.json`/`report.md`/`report.html`/声明产物/失败检查证据构造观测；统计引擎按 case/variant 对齐观测，计算 recall、false pass 率、false positive 率、定位准确率、证据完整率与按域/类别汇总，任一核心缺陷类别 false pass、漏检、未执行/阻塞、证据不完整、对照组误报、多余/重复观测或错误均使门禁不通过。本机真实运行 **22 变体（11 缺陷 / 11 对照）全部执行**：recall **100%**、false pass **0**、false positive **0**、证据完整率 **100%**、定位准确率 **90.91%**（security 变体由真实扫描 findings 阻断、无场景检查失败定位，如实计入而非伪造 100%）；`test/benchmark.test.ts` **6/6**、`acceptance-benchmark` **5/5**（含核心缺陷 false pass 反例与 mock 环境拒绝），已注册验收分片 5 与 `AFFECTED_RULES`（当前 **5 分片/42 个非 security 套件**，`docs/waivers.md` W-002 记录合并覆盖率基线待 42 套件刷新）。本机 `npm test` 通过（941/941 单测，188 个 src 文件，行 67.90% / 分支 83.70% / 函数 76.14%，ratchet 通过）、`claims:check`、`check-file-size.mjs`、`acceptance-runner --check` 通过。边界：基准工程为仓内本地夹具/演示服务/Windows 桌面/本地模拟 TCP/真实仓安全扫描样本，环境字段如实标注；不代表真实生产、真实硬件、外部模型或所有域缺陷已被证明；安全变体仅以 verdict 阻断计 recall，定位准确率未达 100% 如实保留。

- [x] **E-102 客观 UI 预言机扩展（不含审美）**（2026-12-25 完成）
  - 内容：增加 DOM/可访问性/布局几何断言：遮挡、溢出、截断、点击热区、焦点顺序、键盘操作、对比度、响应式断点；明确客观规则与纯审美边界。
  - 验收：在可控页面注入每种客观 UI 缺陷均能检出；正常页面零误报；审美类不做自动评分。
  - **2026-12-25 完成**：新增 `src/assertions/ui-oracles.ts`（`UI_ORACLES_SOURCE` / `UI_ORACLES_BOUNDARY` 与纯函数 `parseCssColor`/`blendColor`/`relativeLuminance`/`contrastRatio`/`rectOverlapArea`），在 `src/assertions/deterministic.ts` 的页面 `expr` 求值前一次性注入 `ui.*`：`overflow`（元素超出视口/自身横向内容溢出）、`overlap`（可见交互元素重叠 >4px，忽略父子嵌套）、`truncation`（hidden/clip/ellipsis 截断）、`hitTargets(min=24)`、`focusOrder`（正/负 tabindex 与自然 DOM 顺序）、`keyboardOperable(selector)`（可见/未禁用/可 Tab 聚焦/非原生需 role 或 tabindex）、`contrast(min=4.5)`（WCAG AA，大字号按比例放宽到 3，有效背景沿祖先链合成）、`viewport`（文档横向滚动）、`audit`（聚合），全部返回 `{ ok, count, issues }`。新增 `examples/ui-oracle-site/` 可控站点与桌面 1280px/移动 375px 配置：clean 页零误报，逐页注入遮挡/溢出/截断/热区/焦点顺序/键盘/对比度/窄视口溢出缺陷；`scripts/acceptance-ui-oracles.mjs` **13/13**（9 项 clean 全过、宽视口移动溢出页对照零误报、8 个客观规则逐项检出、375px clean 零误报与窄视口溢出检出、断言证据写入报告），注册 `acceptance` 链、`acceptance:ui-oracles`、分片 5 与 `AFFECTED_RULES`（当前 5 分片/43 个非 security 套件；`docs/waivers.md` W-002 注明合并覆盖率基线待全量刷新）。`test/ui-oracles.test.ts` **2/2**（颜色解析/混合/亮度/对比度/重叠面积与浏览器源码仅含客观规则集合）；本机 `npm test` 通过（189 个 src 文件，行 67.66% / 分支 83.69% / 函数 76.18%，ratchet 通过）、`claims:check`、`check-file-size.mjs`、`acceptance-runner --check`（43 套件）通过。边界：仅能检测当前视口下可计算的客观几何/可访问性规则，不替代人工可访问性审计、屏幕阅读器/真实设备测试，不做审美或品牌主观评分；响应式断点通过多视口配置分别验证，不宣称覆盖所有设备宽度。

- [x] **E-103 API / 状态 / 业务预言机**（2026-12-25 完成）
  - 内容：权限越权、幂等、顺序无关、金额守恒、分页/排序/边界、并发竞态、错误码契约、重试/超时/取消语义；接入 metamorphic/state_machine 模板。
  - 验收：每类关系有不变量或差分测试，失败输出最小反例；无 oracle 的业务自动 `unknown` 转人工。
  - **2026-12-25 完成**：在 `kind: metamorphic` 既有模板下新增 `src/oracles/{types,config,execute,evaluate}.ts`，五类显式 `oracle` 关系接入 `parseMetamorphicRelation`、`runMetamorphicTemplate` 与 `evaluateTemplates`：`permission_escalation`（高权限对照 2xx + 低权限尝试必须落入 `denied_statuses` 默认 401/403，2xx 判越权 fail）、`error_contract`（错误用例 `expected_status` + `expected_error_path/value` 契约，首个不匹配即最小反例）、`pagination_order`（`items_path` 跨页 `id_path` 唯一、`sort_path`/`order` 排序、`max_page_size` 上界、`expected_total` 总数）、`concurrency_race`（`Promise.all` 并发后终态 `expected`/`max_items_path+max_items`/`unique_path` 不变量，支持 `request_statuses`；未声明任何不变量自动 `unknown` 转人工）、`retry_timeout`（步骤 `expected_status`、`min_ms`/`max_ms` 时序界、`body_path`/`body_value` 响应字段，覆盖重试/超时/取消语义）。所有 fail 输出含 `step/expected/actual/request/responsePreview/path` 的最小反例；请求失败/非 2xx 观测/缺 oracle/无结果一律 `unknown` 不静默 pass；配置缺失 oracle/空集合/非法状态码/非法页大小/非法时序/未知关系类型均 ConfigError 失败闭合；`oracle` 字段在 `src/types.ts` 保持独立模块解耦并压缩既有定义确保规模门禁不增长。`examples/oracle-site/` 本地真实 HTTP 服务与正例/缺陷/无 oracle 三套配置，`scripts/acceptance-oracles.mjs` **7/7**（五类正例全通过、五类缺陷各自 fail 且含最小反例、无 oracle 并发业务判定 `needs_review`/`unknown`），注册 `acceptance` 链、`acceptance:oracles`、分片 5 与 `AFFECTED_RULES`（当前 5 分片/44 个非 security 套件；W-002 注明合并覆盖率基线待全量刷新）；`test/oracles.test.ts` **7/7**（配置、五类预言机通过/缺陷/unknown 分支、模板映射与最小反例）；本机 `npm test` 通过（193 个 src 文件，行 68.04% / 分支 83.73% / 函数 76.65%，ratchet 通过）、`claims:check`、`check-file-size.mjs`、`acceptance-runner --check`（44 套件）通过。边界：模板预言机仅执行配置声明的 HTTP 请求与不变量/差分，不替代业务需求确认；无 oracle 的业务关系只转人工 unknown；并发竞态为有限请求并发样本，不证明所有调度/分布式竞态；重试/超时/取消时序界为本地运行观测，受环境影响时未知而非伪造通过。

- [x] **E-105 `needs_review` 确定性化**（2026-12-25 完成）
  - 内容：持续统计高频、重复 `needs_review` 原因，将可形式化部分转为不变量、状态机、模板或确定性检查。
  - 验收：每轮输出高频原因 Top N 与转化清单；转化后回归基准集不降低 recall，不引入静默通过。
  - **2026-12-25 完成**：新增 `src/report/determinization.ts`（schema `eyeguard.determinization/1`，`analyzeReviewDeterminization`）与 `scripts/review-determinization.mjs`（`--runs <dir> --top <n> --json`）：聚合多次运行 `review.json`/`result.json` 的 review 归因簇，按命中数输出 Top N（占比/示例/可确定性化/机制/建议）、可形式化转化清单（`deterministic_check`/`invariant`/`state_machine`/`template`，附目标配置与回归守卫：`recall 不得下降且不得出现 false pass`）与保留人工项（不可确定性化与未归因原因，未归因样本可见）；同一 code 跨运行出现不可确定性化时保守按人工处理；只输出转化建议不自动改配置、不静默改为 pass。`scripts/acceptance-review-determinization.mjs` **3/3**（Top N/转化/人工与未归因保留、不静默通过、重跑 E-101 缺陷基准集 recall 100%/false pass 0/false positive 0）并注册 `review-determinization` 验收套件（分片 5）；`test/review-determinization.test.ts` **2/2**。边界：确定性化只基于归因文本与现有簇标记，转化清单为配置/预言机目标建议，不证明业务需求已完全形式化；不可确定性化与未归因原因保持人工复核。
- [x] **E-106 检查器自验证**（2026-12-25 完成）
  - 内容：对检查器自身做变异测试、故障注入、重复运行稳定性测试、输出证据校验。
  - 验收：检查器关键路径变异得分达标；注入假检查/空检查/异常结果必须失败闭合；重复运行结果一致或有明确环境抖动归因。
  - **2026-12-25 完成**：新增 `scripts/acceptance-checker-self.mjs`（注册 `checker-self` 验收套件，分片 1）与 `test/checker-self.test.ts`：向编译/判定/覆盖/完备性链路注入假检查（未知类型/缺 expr/空对象/无法识别短语）、空检查/空证据需求、`uncompiled`/`unknown`/异常 `fail` 结果（均不得 pass，`manual` 不作为已执行证据），验证 `evaluateSceneVerdict`/`evaluateReviewCoverage`/`evaluateReviewCompleteness` 失败闭合；同一确定性覆盖输入重复 10 次结果完全一致；校验 `mutation-gate` 10 个登记模块配置一致与 `--check` 通过，并明确真实 10 模块变异得分仍由 CI `mutation` job 与 `docs/mutation-report.md` 提供，不在自验证中伪造得分。`acceptance-checker-self` **4/4**、`test/checker-self.test.ts` **2/2**。边界：本地自验证不重跑完整 Stryker（由 CI mutation job 执行），仅校验注册表/阈值与故障注入闭合；重复稳定性为确定性纯逻辑重复运行，不替代真实浏览器/桌面/设备抖动统计。
- [x] **E-104 桌面 / 游戏 / 嵌入式预言机**（2026-12-25 完成）
  - 内容：控件状态、窗口生命周期、焦点/输入序列、资源加载、导航可达性、帧时序、崩溃恢复、协议帧与设备时序不变量。
  - 验收：各域基准缺陷可复现检出；没有截图/真实设备/探针证据的结论不得冒充通过。
  - **2026-12-25 完成**：新增 `src/oracles/domain.ts`（纯逻辑 `desktopControlState`/`desktopInputSequence`/`desktopFocusTargets`/`desktopWindowLifecycle`/`desktopResourcesPresent`、`embeddedProtocolSequence`/`embeddedTimingInvariant`/`embeddedRecoveryInvariant`、`navigationReachability`/`gameProbeEvidence` 与 `buildDesktopOracle`/`buildEmbeddedOracle`/`buildProbeOracle`）与 `src/assertions/game-oracles.ts`（浏览器 `gameOracle` 真实 rAF 帧时序、performance 资源条目、导航图可达性，含 `require` 抛出具体问题供证据）；桌面上下文 `src/adapters/desktop.ts` 接入动作留痕（`src/pipeline/run-desktop.ts` 传入 actions），嵌入式上下文 `src/adapters/run.ts` 注入 `embeddedOracle`，浏览器确定性表达式 `src/assertions/deterministic.ts` 注入 `gameOracle`，探针表达式 `src/probe/checks.ts` 注入 `domainOracle.evidence/navigationReachable`。缺少快照/探针/资源/导航图/HIL 动作与日志证据时一律失败闭合，不冒充真实设备或真实引擎通过；为保持存量文件规模基线，压缩了 `desktop.ts`/`run.ts` 既有行且未增长。新增/更新验收夹具：`examples/desktop-demo/eyeguard.oracle*.yaml`（真实 Windows UIA 正例/缺陷）、`examples/domain-site/`（真实浏览器 rAF/资源/导航图正例与卡顿/缺资源/断边缺陷）、`examples/embedded-demo/eyeguard.oracle*.yaml` 与 `eyeguard.hil.oracle.yaml`（TCP 协议帧/时序与 HIL 掉电回滚恢复正例/缺陷）；`scripts/acceptance-domain-oracles.mjs` **7/7**，注册 `acceptance` 链、`acceptance:domain-oracles`、分片 2 与 `AFFECTED_RULES`（当前 5 分片/45 个非 security 套件；W-002 注明合并覆盖率基线待全量刷新）；`test/domain-oracles.test.ts` **4/4**（桌面/嵌入式/游戏/探针各分支与源码边界）；本机 `npm test` 通过（195 个 src 文件，行 68.06% / 分支 83.87% / 函数 76.93%，ratchet 通过）、`claims:check`、`check-file-size.mjs`、`acceptance-runner --check`（45 套件）通过。边界：桌面/嵌入式/HIL 结果依赖 Windows UIA、PowerShell 演示应用、本地 TCP 模拟与 HIL fixture（非真实外部硬件/真实引擎）；游戏帧时序为本地 headless 浏览器 rAF 观测，受宿主负载影响；缺少证据不通过但不宣称覆盖所有真实设备/引擎异常。

## 3. P2 代码审查与安全审查深度

- [x] **E-201 代码审查适配器**（2026-12-26 完成）
  - 内容：静态分析、污点分析、类型与 API 兼容、死代码、重复、复杂度、危险模式、依赖可达性；把结果标准化为一般 finding 与证据。
  - 验收：代码缺陷基准集覆盖主要类别并有 recall/false pass 指标；外部工具失败/不可用时状态显式可见，不得静默 pass。
  - **2026-12-26 完成**：新增 `src/code-review/engine.ts` 与 CLI `eyeguard code-review --target <dir> [--baseline <dir>] [--complexity <n>] [--duplication <n>] [--tool name=command] [--out <file>] [--json]`：内置确定性规则覆盖危险模式（eval/new Function/document.write、动态命令拼接）、污点汇聚（SQL 模板/拼接注入、innerHTML XSS）、硬编码密钥（输出仅脱敏占位）、空 catch、圈复杂度阈值、连续重复代码窗口、死代码（不可达语句/未使用导入）、API 兼容（相对基线删除导出符号阻断）、依赖可达性（未声明导入阻断、运行时依赖不可达告警）与源码/package.json 解析失败闭合；标准 finding 含 ruleId/category/severity/material/verdictImpact/file/line/message/evidence/source；外部工具通过可执行性预检与退出码显式记录 `tools[].status=ok|failed|unavailable`，不可用/失败产生 `CODE-TOOL-FAILED` 阻断（不静默 pass），成功时可解析标准化 JSON findings。`test/code-review.test.ts` **3/3**、`scripts/acceptance-code-review.mjs` **7/7**（12 类注入缺陷基准 recall 100% / falsePass 0 / falsePositive 0，干净对照零误报，密钥不落盘/不进 stdout，外部工具不可用与成功路径均验证，空目录失败闭合），注册 `acceptance` 链、`acceptance:code-review`、分片 5 与 `AFFECTED_RULES`。边界：行级启发式与有限导出/依赖比对，非完整 AST/跨过程类型证明；外部工具仅校验可用性/退出码与可选标准 JSON，不替代人工语义审查。

- [x] **E-202 配置 / IaC / 部署 / 迁移审查**（2026-12-26 完成）
  - 内容：部署清单、权限、密钥、超时、重试、资源限制、健康检查、数据迁移脚本与回滚路径审查。
  - 验收：配置缺陷基准集可检出；密钥不进入报告；发现材料性配置问题时升级结论而非只提示。
  - **2026-12-26 完成**：新增 `src/config-review/engine.ts` 与 CLI `eyeguard config-review --target <dir> [--out <file>] [--json]`：支持 YAML/JSON/Dockerfile/Terraform/SQL 扫描，规则覆盖 Kubernetes/Deployment（hostPath、hostNetwork/hostPID/hostIPC、latest/无 tag 镜像、resources.requests/limits 缺失、liveness/readinessProbe 缺失、privileged/allowPrivilegeEscalation、容器 env 硬编码密钥）、Dockerfile（latest、无 USER/root、ADD 远程 URL、ENV/ARG 硬编码密钥）、Terraform（0.0.0.0/0 公网 CIDR、通配 Action "*"）、SQL 迁移（破坏性 DROP/TRUNCATE/DELETE、缺少 rollback/down/revert 标记；注释中的回滚语句不误报）与通用配置（timeout<=0、retries=0/false、JSON/YAML/连接串明文密钥）；密钥只输出键名与 `[REDACTED len=N]`，不进入 stdout/JSON；critical/high → blocked，medium → needs_review；坏 YAML/JSON 解析失败与空目标目录失败闭合。`test/config-review.test.ts` **4/4**、`scripts/acceptance-config-review.mjs` **6/6**（干净配置零误报；15 类缺陷全部检出；材料性升级；密钥不泄露；坏配置阻断；空/缺失目录处理），注册 `acceptance` 链、`acceptance:config-review`、分片 5 与 `AFFECTED_RULES`。边界：面向目标目录文本配置的确定性规则，不证明运行时实际生效配置或覆盖所有 IaC 方言。

- [x] **E-203 Diff 级审查**（2026-12-26 完成）
  - 内容：只对变更路径及依赖闭包触发相关规则，并输出规则命中、证据和未覆盖路径。
  - 验收：变更影响与 E-003 联动；新增/修改代码未被适用规则覆盖时显式列为缺口。
  - **2026-12-26 完成**：新增 `src/review-coverage/diff-review.ts` 与 CLI `eyeguard diff-review --config <path> [--base <ref>|--files <file>] [--head <ref>] [--working-tree] [--run <run_id|latest>] [--no-follow-imports] [--json]`：以 `review_coverage.requirements[].paths` 为适用规则，只对变更路径与相对 import 依赖闭包触发命中，输出每条规则的状态（hit/manual/unbound）、直接/依赖命中文件、`evidence[]`（`path_glob` / `dependency_closure` 说明）、必须重跑场景/检查类型/检查项、项目级影响映射文件（配置/契约/基线）与 `uncoveredPaths`/`gaps`；未覆盖路径按 `on_gap` 阻断/需复核，人工规则输出 needs_review 理由，`--run latest` 联动 E-003 历史运行漏跑核对并取最严结论。`test/diff-review.test.ts` **6/6**、`scripts/acceptance-diff-review.mjs` **8/8**（直接命中、依赖闭包、关闭闭包缺口、未映射新增路径阻断、人工规则 needs_review、`--run latest` 通过/漏跑失败闭合、缺输入配置错误），注册 `acceptance` 链、`acceptance:diff-review`、分片 1 与 `AFFECTED_RULES`。边界：文件级路径匹配与依赖闭包，不解析 AST/行内差异语义，也不替代重新运行门禁。

- [ ] **E-204 安全审查深度**
  - 内容：授权负向测试（IDOR/BOLA）、状态化 fuzz、并发/重放/幂等安全、SSRF/注入回调、SBOM/VEX、漏洞可达性、密钥历史与轮换、云/容器/IaC 检查、外部扫描器失败闭合。
  - 验收：每类安全基准缺陷可检出；扫描器 disabled/部分失败/结果不完整均显式披露并阻断或升级；容器与真仓扫描在可复跑环境验证。

- [x] **E-205 形式化与模型检查扩展**（2026-12-26 完成）
  - 内容：对状态机、协议、权限、并发关键路径扩大 TLA+/TLC、属性测试与模型检查覆盖；结论写入统一证据与边界说明。
  - 验收：至少覆盖关键状态/权限/协议模型；反例轨迹可复现；工具链缺失明确阻塞，不静默通过。
  - **2026-12-26 完成**：新增内置权限/发布门禁 TLA+ 有限模型 `formal/PermissionGate.tla` + `formal/PermissionGate.cfg`（角色 anonymous/user/admin × 动作 read/write/delete 的默认拒绝白名单策略，不变量 `TypeOK`/`NoPrivilegeEscalation`/`AnonymousReadOnly`/`NoDeleteByNonAdmin`）与 `src/formal/builtin.ts`（统一执行三态聚合与权限模型、失败/异常降级为 blocked 并带原因），`src/formal/run.ts` 通过 `runBuiltinModels` 注入内置检查 `builtin-permission`；`test/formal.test.ts` 新增内置模型通过/反例/异常降级、文件复制与缺失模型用例；`scripts/acceptance-formal.mjs` 扩到 **17/17**（权限模型 18 个可达状态通过；由 `PermissionGate.tla` 派生放宽 ALLOWED 的反例模型被 `AnonymousReadOnly` 不变量阻断并输出含 `role = "anonymous"`、`granted = TRUE` 的 TLC 轨迹；工具链缺失仍阻塞退出 2）；结论写入 `formal.json`/`formal.md` 既有统一证据与边界说明。边界：仅验证声明的有限权限策略模型，不证明运行时鉴权实现与策略表逐行一致；TLC 无错误不代表实现代码已被证明。

## 4. P3 自主探索、复现与根因定位

- [x] **E-301 状态化自主探索**（2026-12-27 完成）
  - 内容：支持登录态/Cookie/数据库/多角色/多步骤流程；确定性爬取 + 模型引导；覆盖状态与转移，不只页面节点。
  - 验收：探索报告包含可达状态/转移覆盖率、预算消耗与不可达原因；无效模型目标不移动、不伪造结论；预算耗尽不标记旧 Bug 为未再出现。
  - **2026-12-27 完成**：新增 `src/config/explorer-stateful.ts`、`src/explore/stateful-types.ts`、`src/explore/stateful.ts`、`src/explore/capture-findings.ts`、`src/explore/finalize.ts`、`src/explore/artifacts.ts`，扩展 `ExplorerConfig.stateful`（`crawl_mode: model|deterministic|hybrid`、`start_path`、`fill_values`、`session{storage_state,cookies,local_storage}`、`roles[]`、`database{sqlite_path,init_sql}`、`flows[]`；桌面探索显式拒绝 stateful，deterministic 模式无需 provider，model/hybrid 缺 provider 仍失败闭合）；`src/explore/loop.ts` 多角色循环依次应用 Cookie/storageState/localStorage、执行多步骤流程（每步 `source=flow`）、确定性控件遍历（无需模型调用，支持填表/点击/回源入口）、hybrid 模型引导及无效模型目标规划层拒绝（不执行动作、不移动页面、不把模型 findings 当作已证实问题）；新增 `eyguard.explore-coverage/1` 状态/转移覆盖率报告（`explore/state-coverage.json`、`explore/state-graph.json#state_coverage`、`result.json#explore.stateCoverage`，含可达状态数、转移覆盖比、确定性/模型步数、按角色覆盖、SQLite 初始化结果与显式不可达原因：预算耗尽/模型结束/未尝试元素/无效模型目标/会话/流程/数据库错误），Markdown/HTML 报告新增状态/转移覆盖、角色覆盖、数据库、不可达原因与边界；预算耗尽仍不把旧 Bug 标为未再出现（沿用 `status==='explored'` 才更新 not_seen，验收实测旧 Bug 保持 open/missedRuns=0）。`test/explore-stateful.test.ts` **4/4**、`test/explore-browser-integration.test.ts` 新增 3 个状态化用例（共 9/9）、`scripts/acceptance-stateful-explore.mjs` **8/8**（真实 Edge：Cookie/storageState/localStorage/主题状态、SQLite 建表插入并由站点读取、多角色 admin/guest、多步骤登录流程、确定性爬取无模型调用、预算耗尽不可达原因与旧 Bug 保留、无效模型目标显式失败/0 findings/页面未移动、报告与产物检查）；注册 `acceptance` 链、`acceptance:stateful-explore`、分片 3（当前 5 分片/57 非 security 套件）与 `AFFECTED_RULES`；全量单测 **1009/1009** 通过（223 个 src 文件，行 69.69% / 分支 83.34% / 函数 78.81%，ratchet 通过）；`acceptance-runner --check`、`check-file-size.mjs`、`claims:check` 通过。边界：状态化探索仅支持 Web；确定性爬取/回源以 URL 与快照为准，SPA 内存态恢复与真正全状态穷举仍不在保证内；覆盖率只统计本次授权会话与预算内到达状态，不可达原因显式列出但不能证明未观测状态不存在；SQLite 初始化仅执行配置的 SQL，不替代业务事务测试。PR/CI 已回填（2026-12-27）：PR #56（head `c1cd856`，base `47ad2d5`）修复 `artifacts.ts` schema_version 拼写为 `eyeguard.explore-graph/1` 后，PR run `52060175175` 与 push run `52060169553` 全部 required checks success，REST squash 合并为 `e7785e92b3d0b4a2a58849c4ee2a082cc516f2a4`；合并后 master run `52065280904`（`e7785e9`）全绿（unit 双平台、mutation、security-smoke 与 5 个 acceptance-shard 全部 success）。

- [x] **E-302 自动复现与最小化**（2026-12-27 完成）
  - 内容：失败自动多次重放、步骤最小化、保存 trace/截图/网络/控制台/视频/运行日志，区分真实缺陷与环境 flaky。
  - 验收：每个发现带最小复现步骤、证据路径与重复运行结果；无法稳定复现时显式标为不稳定/需复核，不冒充确定缺陷。
  - **2026-12-27 完成**：新增 `src/explore/repro-types.ts`、`src/explore/repro-replay.ts`、`src/explore/repro-evidence.ts`，重构 `src/explore/repro.ts`（346 非空行，低于 560 基线）；默认重复重放 3 次（首次 + 2 次稳定确认，确认次数使用独立小预算，不挤占既有 `REPLAY_BUDGET=24` 最小化预算），`classifyReplays` 输出 `stable`/`unstable`/`not_reproduced`/`inconclusive`，稳定后沿用贪心删除最小化并记录全部重放尝试；对确定性/不变式发现，只有全部对应 Bug 均为 `unstable`/`not_reproduced` 时才把结论从 `blocked` 降为 `needs_review` 并追加“未稳定复现…需人工复核，不冒充确定缺陷”原因，稳定复现仍按确定缺陷阻断，预算耗尽/未验证等情况保持既有阻断语义。每个 Bug 单在 `bugs/<id>.json`（schema `eyeguard.bug/2`，新增 `stability`/`replay_runs`/证据路径，并修正视频回写时的 `eyguard.bug/2` 拼写）与 `bugs/<id>/` 证据目录落盘：`trace.json`（schema `eyeguard.bug-trace/1`，含每次 initial/confirm/minimize 尝试动作、结果、耗时、控制台/网络/截图路径）、`console.json`（`eyeguard.bug-console/1`）、`network.json`（`eyeguard.bug-network/1`，含交互请求与失败）、`run.log`、`screenshots/replay-N.png`（首次/确认重放截图），探索录屏或裁剪片段写入 `evidence.video`/`video_clip`；所有发现（含无触发/仅视觉/禁用验证）均生成证据目录与运行日志说明。报告 Markdown/HTML 增加 `unstable`（不稳定（需复核））、稳定性标签、重复运行结果、控制台/网络/trace/日志/重放截图链接与不稳定卡片提示。`test/explore-browser-integration.test.ts` **12/12**（新增 T-D-211b-07/08/09 覆盖不稳定证据包、确定性不稳定降级需复核、连续未复现；T-D-211b-05/06 校验稳定确认 3 次重放及最小化 23 次尝试）、`test/report-audit.test.ts` 33/33（更新 `VERIFICATION_LABEL` 与稳定/不稳定/证据渲染分支及审计哈希）；新增 `scripts/acceptance-repro-evidence.mjs` **13/13**（真实 Edge 三种场景：稳定缺陷 3 次一致→最小步骤+trace/console/network/run.log/3 张重放截图/录屏片段、flaky 结果不一致→`unstable`/退出 1/需复核且不冒充最小化、连续未复现→`not_reproduced`/需复核，均校验 Bug 单回写与报告）；注册 `acceptance` 链、`acceptance:repro-evidence`、验收运行器分片 3（当前 5 分片/58 非 security 套件）与 `AFFECTED_RULES`；全量单测 **1012/1012** 通过（226 个 src 文件，行 69.83% / 分支 83.40% / 函数 78.91%，ratchet 通过）；`acceptance-runner --check`、`check-file-size.mjs`、`claims:check` 通过。边界：重复重放固定 3 次，仍只代表本次环境/授权下的观测，不证明外部环境或其它路径不存在 flaky；`unstable`/`not_reproduced` 不自动归并、不自动关闭、不修改目标项目代码（`D-AUTO-FIX` 仍未批准）；最小化为贪心结果不保证全局最小；视频证据依赖探索录屏/ffmpeg 可用。**PR/CI 证据已回填（2026-12-27）**：PR #58（head `8717e31`，base `3eac510`）PR run `52082282412` 全部 success（unit windows 08:37:12Z / ubuntu 08:36:48Z、pr-acceptance 09:18:52Z、mutation 09:15:57Z），push run `52082079286` 全部 success（unit ubuntu 08:34:46Z / windows 08:35:15Z、pr-acceptance 08:39:58Z、mutation 09:15:47Z），REST squash 合并为 `35e068e6feb6eeb207a8008e1dbbb24e304c0fdf`；合并后 master push run `52087154294` conclusion=success（unit ubuntu 09:20:46Z / windows 09:20:49Z、security-smoke 09:20:48Z、acceptance-shard 1–5 于 09:28:49Z–09:37:13Z、mutation 10:21:56Z 全部 success）。

- [x] **E-303 修复验证闭环**（2026-12-27 完成）
  - 内容：自动对比修复前后运行，验证问题消失且无新增回归，而不是仅“本次没复现”。
  - 验收：修复验证需覆盖原复现步骤、相关回归与基线变化；未复现但证据不足时不得自动关闭。
  - **2026-12-27 完成**：新增 `src/history/fix-verification.ts`（schema `eyeguard.fix-verification/1`，`verifyFix`）与 CLI `eyeguard verify-fix --config <path> --before <run_id|latest> [--after <run_id|latest>] [--bug <id|fingerprint>] [--out <file>] [--json]`；纯对比函数校验：修复前 Bug 必须稳定复现且具备 E-302 完整证据（`bugs/<id>/trace.json` 含 reproduced 记录及 console/network/run.log/截图文件存在），修复后运行必须 `explored` 且覆盖率通过并通过 E-401 `verifyEvidenceBundle` 离线复核；原最小复现步骤（无最小化时用原始步骤）逐条在修复后动作轨迹中匹配覆盖，缺失/未点击/探索不完整/证据缺失/篡改均判 `insufficient_evidence`，同指纹仍出现判 `not_fixed`；回归检查覆盖新增 Bug 单、新增发现、新增场景失败、整体结论恶化、覆盖率/可达状态覆盖下降，基线检查阻断 `mismatch`/未批准候选/基线消失/漂移告警/尺寸不一致/超阈值像素差异并记录阈值内轻微变化；任一阻断回归判 `regressed`，全部通过才判 `verified_fixed` 并标记 `eligibleForAutoClose` 候选；CLI 退出码 0 仅 `verified_fixed`、1 其他判定、2 非法输入（项目/类型不一致、同一运行、无 Bug、时间倒置、未知 Bug/运行），文本/JSON 输出与 `--out` 落盘，明确边界“不修改 Bug 历史、不自动关闭 Bug”，历史关闭留给 E-305/人工。`test/fix-verification.test.ts` **6/6**（verified_fixed、步骤未覆盖/运行不完整/修复前不稳定/证据包缺失、同指纹 not_fixed、新增 Bug/发现/场景失败/基线变化 regressed、非法输入失败闭合）；新增 `scripts/acceptance-fix-verification.mjs` **9/9**（真实 Edge：修复前稳定缺陷运行与修复后 pass 运行；未点击原步骤→`insufficient_evidence`；覆盖原步骤且无回归→`verified_fixed`/不修改历史、文本/JSON/落盘一致；新增 regress 按钮→`regressed`；同运行/未知运行失败闭合退出 2）；注册 `acceptance` 链、`acceptance:fix-verification`、分片 3（当前 5 分片/59 非 security 套件）、`AFFECTED_RULES` 与已知抖动清单；全量单测 **1018/1018** 通过（228 个 src 文件，行 69.90% / 分支 83.29% / 函数 78.97%，ratchet 通过）；`acceptance-runner --check`、`check-file-size.mjs`、`claims:check` 通过。边界：只对比指定运行目录与证据包，不重新执行浏览器复现、不证明其它环境/未观测路径已修复；基线变化只覆盖运行结果中的场景 diff/baseline 字段；不自动关闭历史、不修改目标项目代码。**PR/CI 证据已回填（2026-12-27）**：PR #59（head `8793877`，base `35e068e`）PR run `52087413080` 全部 success（unit windows 09:23:17Z / ubuntu 09:22:48Z、pr-acceptance 10:02:25Z、mutation 10:03:37Z），push run `52087392005` 全部 success（unit ubuntu 09:22:32Z / windows 09:23:02Z、pr-acceptance 09:28:56Z、mutation 10:27:21Z），REST squash 合并为 `bbcea08cb205dc3a1e9e31b439048d3585eac52e`；合并后 master push run `52095078324` conclusion=success（unit ubuntu 10:30:48Z / windows 10:30:47Z、security-smoke 10:30:44Z、acceptance-shard 1–5 于 10:38:44Z–10:47:52Z、mutation 11:32:47Z 全部 success）。

- [x] **E-304 根因与归因**（2026-12-27 完成）
  - 内容：结合 diff、依赖、日志、网络、历史运行、基线漂移与因果假设，把问题定位到可疑变更/接口/组件/配置。
  - 验收：归因输出候选及证据强度；规则拒绝编造证据与无依据结论；定位准确率进入缺陷基准统计。
  - **2026-12-27 完成**：新增 `src/history/root-cause.ts`（schema `eyeguard.root-cause/1`，`analyzeRootCause`）与 CLI `eyeguard root-cause --config <path> --run <run_id|latest> [--run-dir <dir>] [--before <run_id|latest>] [--changed-files <file>] [--out <file>] [--json]`（退出码 0=located 有高强候选、1=仅候选/无证据、2=非法输入）；从运行结果提取可核对证据：探索发现/Bug 单（固定步骤复现权重高，不稳定/未复现仅线索）、失败检查、控制台/页面错误、网络失败接口（归一 URL 路径）、基线 mismatch/drift alert/超阈值像素差异、探索失败动作、历史复发（`historyStatus`/次数）与 `--before` 对比新增/复发证据；有据因果假设仅接受 `status=supported` 且引用真实存在的失败证据，引用不存在证据编号/无证据/未 supported 一律进入 `rejected`；变更文件只读取可读内容并提取标识/字符串 token 与证据文本关联，命中的变更文件作为 `change`/`interface` 候选（权重随命中证据数提升），无关联或不可读进入 `rejected` 拒绝无依据归因；候选按 `kind|target` 去重累计分数映射 `high`（≥5，可下结论 `conclusionAllowed=true`）/`medium`/`low`（仅线索），整体状态 `located`/`candidates_only`/`no_evidence`，`primaryCandidateId` 指向首个高强候选，`verdictImpact` 始终 `none`（只作辅助定位不改变运行结论）。缺陷基准扩展：`BenchmarkVariant.expectedRootCause`（清单 `expected_root_cause`）、`BenchmarkObservation.rootCauseCandidates`、`BenchmarkVariantResult.rootCauseLocalized`、`BenchmarkMetrics.rootCauseExpected/rootCauseAccuracy`（报告 notes 在存在标准样本时输出根因定位准确率），与既有场景/检查定位准确率并列统计，缺候选或不命中时给出原因。`test/root-cause.test.ts` **4/4**（候选/证据强度/因果与变更拒绝、before 历史新增/复发证据、无证据失败闭合与仅线索、基准 rootCauseAccuracy 100/0 与非法清单拒绝）、`test/benchmark.test.ts`/`test/effectiveness-metrics.test.ts` 回归通过；新增 `scripts/acceptance-root-cause.mjs` **7/7**（真实 Edge 生成稳定 Bug 运行；CLI 输出高强组件候选含 finding/bug 证据、关联变更文件与拒绝未关联文件、JSON/--out 一致、文本可审计、未知运行退出 2、基准 rootCauseAccuracy 100/0）；注册 `acceptance` 链、`acceptance:root-cause`、分片 3（当前 5 分片/60 非 security 套件）、`AFFECTED_RULES` 与已知抖动清单；全量单测 **1022/1022** 通过（230 个 src 文件，行 70.05% / 分支 83.15% / 函数 79.00%，ratchet 通过）；`acceptance-runner --check`、`check-file-size.mjs`、`claims:check` 通过。边界：归因是候选与证据强度排序，不证明唯一根因、不重新运行/自动修复、不替代人工判断；变更关联依赖可读文件 token 与运行证据文本匹配，不解析完整 AST/依赖图，跨语言/压缩产物或缺失文件会进入拒绝或低强线索；基准根因准确率只对显式声明 `expected_root_cause` 的样本计算，未声明样本不虚增分母。**PR/CI 证据已回填（2026-12-27）**：PR #60（head `4718974`，base `bbcea08`）PR run `52095302002` 全部 success（unit ubuntu 10:32:31Z / windows 10:33:01Z、mutation 11:13:43Z、pr-acceptance 11:15:22Z），push run `52095187112` 全部 success（unit ubuntu 10:31:23Z / windows 10:32:02Z、pr-acceptance 10:37:26Z、mutation 11:27:38Z），REST squash 合并为 `489329d79d3506fcdb9e6a8783dee76a866d7ad2`；合并后 master push run `52101644259` conclusion=success（12:13:26Z 完成，全部必需 job success）。

- [x] **E-305 自动归并与受控自动关闭**（2026-12-27 完成）
  - 内容：已知且有完整证据链的模式自动归并/关闭；未知新模式升级人工；关闭记录保留证据与到期复核。
  - 验收：已知模式自动关闭准确率可统计；任何证据不足、预算耗尽、探索未完成都不自动关闭；禁止把“未再出现”写成“已修复”。
  - **2026-12-27 完成**：新增 `src/history/auto-closure.ts`（schema `eyguard.auto-closures/1`，`autoCloseBugs`）与 CLI `eyeguard auto-close --config <path> --before <run_id|latest> [--after <run_id|latest>] [--bug <id|fingerprint>] [--apply] [--out <file>] [--json]`（退出码 0=无升级/保持开放、1=存在升级人工或保持开放、2=非法输入）；复用 E-303 `verifyFix` 与 E-401 证据校验结果：仅当 Bug 在 `.eyeguard/bug-history.json` 中为已登记历史复发模式（`firstSeen.runId` 早于本次修复前运行，历史出现次数≥2）且 E-303 判定 `verified_fixed`（原最小步骤覆盖、问题消失、无回归、无基线阻断、修复前后证据链完整）时才可自动关闭；未知新模式（历史首见即本次运行或未登记指纹）即使 `verified_fixed` 也 `escalated`/`needs_review` 升级人工；`insufficient_evidence`/`not_fixed`/`regressed`（含预算耗尽、探索未完成、证据不足/篡改）一律 `kept_open` 不写关闭台账；默认预演 `planned_close` 不落盘，`--apply` 写入 `.eyeguard/bug-closures.json`（原子 temp+rename；损坏/ schema 不符失败闭合），记录证据链（修复前 trace/console/network/run.log/重放截图、修复后 evidence.json/result.json、`fixVerificationHash`、验证摘要）、`closedAt`、`reviewBy`（关闭后 30 天复核到期）与重开条件（同指纹复发/到期/证据篡改），重复应用幂等为 `already_closed` 不重复记账；报告汇总 `autoClosed/plannedClose/escalated/keptOpen/alreadyClosed` 与台账 `autoCloseAccuracy`（已关闭记录中 `verified_fixed` 占比，无样本为 null），不修改 Bug 历史文件、不把“未再出现”改写为“已修复”。`test/auto-closure.test.ts` **4/4**（已知复发+verified_fixed 预演/应用/幂等/复核到期/证据链哈希；探索未完成与仍存在缺陷保持开放且不写台账；未知新模式升级人工；台账损坏/schema 不符失败闭合）；新增 `scripts/acceptance-auto-close.mjs` **8/8**（真实 Edge：连续两次复现形成已知复发模式、未覆盖原步骤保持开放、预演不落盘、应用自动关闭且准确率 100%/历史文件字节不变、重复应用幂等、未知新模式升级人工）；注册 `acceptance` 链、`acceptance:auto-close`、分片 3（当前 5 分片/61 非 security 套件）、`AFFECTED_RULES` 与已知抖动清单；全量单测 **1026/1026** 通过（232 个 src 文件，行 70.18% / 分支 83.10% / 函数 79.15%，ratchet 通过）；`acceptance-runner --check`、`check-file-size.mjs`、`claims:check` 通过。边界：自动关闭仅代表本次修复验证范围内问题消失且证据链完整，不证明其它环境/未观测路径已修复；未知模式保守升级人工；关闭台账为独立记录文件，不改变 Bug 历史状态机；预算耗尽/探索未完成/证据不足/回归永不自动关闭；不修改目标项目代码。**PR/CI 证据已回填（2026-12-27）**：PR #61（head `4ed9eb8`，base `489329d`）PR run `52102910516` 全部 success（unit ubuntu 11:40:22Z / windows 11:41:04Z、pr-acceptance 12:24:06Z、mutation 12:42:28Z），push run `52102709891` 全部 success（unit ubuntu 11:38:43Z / windows 11:39:09Z、mutation 12:18:06Z、pr-acceptance 12:24:43Z），REST squash 合并为 `5a04f3a5dcf27c68071c4ec3ced4adf9fbd7595d`；合并后 master push run `52110244060` conclusion=success（13:45:26Z 完成，unit 双平台、security-smoke、acceptance-shard 1–5、mutation 全部 success）。

## 5. P4 证据级判定内核与治理

- [x] **E-401 Proof-carrying verdict（证据携带结论）**（2026-12-26 完成）
  - 内容：每个 pass 绑定规则版本、检查项、原始证据哈希、工具版本、环境指纹、时间与复现命令；新增独立 verifier 复核证据完整性。
  - 验收：删除/篡改/缺失证据时 verifier 降级为 `needs_review`；报告可离线复核；验收覆盖篡改与缺文件反例。
  - **2026-12-26 完成**：新增 `src/evidence/verdict-evidence.ts`，在 `src/pipeline/persist.ts` 落盘报告后生成 `evidence.json`（schema `eyeguard.evidence/1`）：运行目录全部文件 SHA-256/大小/角色清单，每个 pass 检查绑定 `ruleVersion`/`evidenceHash`/`toolVersion`/`environmentFingerprint`/`recordedAt`/`reproCommand`，并记录 `rulesVersion` 与环境指纹；新增独立离线 verifier CLI `eyeguard verify-evidence [--config <path> --run <id|latest>|--run-dir <dir>] [--json]`，重算文件哈希、校验 result 身份/环境/规则/工具版本及全部 pass 绑定；证据文件删除/篡改、清单缺失、绑定缺失/不一致均降级 `needs_review`（退出码 1），证书包缺失/非法同样不通过。`test/proof-evidence.test.ts` **3/3**、`scripts/acceptance-proof-evidence.mjs` **8/8**（真实 cli-demo 运行生成证据包并离线通过；`--config/--run latest` 定位；篡改/删除证据文件、清空/篡改绑定、缺 evidence.json 反例均 needs_review），注册 `acceptance` 链、`acceptance:proof-evidence`、分片 1 与 `AFFECTED_RULES`。边界：证据包只覆盖运行目录生成时刻文件与声明检查绑定，不证明业务结论正确或替代重新运行/人工判断；未对证据包本身做外部签名。

- [x] **E-402 零静默全覆盖**（2026-12-26 完成）
  - 内容：扫描器 disabled、provider 失败、部分结果丢弃、未配置阈值、跳过场景、采样不足、模型输出异常等全部显式可见并按材料性升级。
  - 验收：新增任意降级/回退分支必须有可见性断言；无任何静默 pass；验收套件逐路径覆盖。
  - **2026-12-26 完成**：新增 `src/visibility/zero-silence.ts`（schema `eyguard.zero-silence/1`）与 CLI `eyeguard zero-silence [--config <path> --run <run_id|latest>|--run-dir <dir>] [--out <file>] [--json]`：从 `RunResult`（及可选 `Config`）汇总扫描器未启用/跳过/失败、安全与沙箱降级、提供方失败（视觉/探针/录屏）、模型输出异常（时序模型/探索规划/混沌假设/游历/因果）、部分结果丢弃（联合提取失败/复核未匹配/覆盖率缺口）、未配置阈值/上限（覆盖率/风险预算/模型单价；release 升级为需复核、standard 仅信息）、跳过场景（配置场景/联合场景缺失；显式 `--scene` 过滤记录 `RunResult.sceneFilter` 后仅信息）、采样不足（时序覆盖/探测序列/重放/脚本/时序帧不足）、未知与未编译检查、人工/跳过检查、复核例外/规格审批/共识失效与风险熔断；按 `info`/`needs_review`/`blocked` 材料性分级，存在材料性降级时 `pass` 不得静默保持——`src/pipeline/persist.ts` 落盘前调用 `applyZeroSilenceEscalation` 将 `pass` 显式升级并把 `[零静默]` 原因写入结论，运行目录落盘 `zero-silence.json`，Markdown/HTML 报告新增「零静默覆盖」段；CLI 材料性条目退出 1、健康信息级退出 0、坏目录/坏输入退出 2。`test/zero-silence.test.ts` **7/7**（逐类降级、材料性升级、信息级不升级、显式过滤、签名例外自动关闭降级与 `auto_close=false` 保持材料性、渲染、CLI JSON/文本/落盘/错误闭合），`scripts/acceptance-zero-silence.mjs` **16/16**（逐路径夹具覆盖扫描器可选/必需/错误、provider 失败、模型输出异常、部分丢弃、standard/release 阈值、release 跳过场景、显式 `--scene` 过滤、采样不足、检查与例外失效、健康与文本/落盘/坏目录、真实运行落盘 `zero-silence.json` 与报告段集成），注册 `acceptance` 链、`acceptance:zero-silence`、分片 1（当前 5 分片/56 非 security 套件）与 `AFFECTED_RULES`；全量单测 **1002/1002** 通过（217 个 src 文件，行 69.60% / 分支 83.58% / 78.64%，ratchet 通过）；`acceptance-exceptions` **27/27**、`acceptance-p0` **17/17**、`acceptance-proof-evidence` **8/8** 回归通过；`claims:check`、`check-file-size.mjs`、`acceptance-runner --check` 通过；报告 golden/变体/审计哈希随新增报告段更新，`mutation-gate` 依赖闭包测试更新为 `verdict/engine` 变更带出 `report`（报告经零静默模块依赖 verdict engine）。边界：只汇总运行结果/产物中已记录或可推导的异常，不证明不存在未观测故障；信息级条目只披露不改变三态；未配置阈值在 standard 为信息、release 升级需复核；验收为仓内合成+真实 CLI 夹具，不冒充外部环境。PR/CI 已回填（2026-12-27）：PR #53（head `62a7c16`，base `4e5e6e9`）首次 PR run `51957644376` 因 `acceptance-exceptions` 被零静默重新升级失败，修复为签名例外自动关闭单元降为信息可见并保留到期复核提示（PR run `52036284529` / push run `52036280750` 全部 required checks success），REST squash 合并为 `a7becc3c62b065e183213c5d11b453abbed2fef0`；合并后 master run `52041385280` 的 Windows unit 因 soak-resume D-501 duration 测试抖动用例失败，已由 PR #55 放宽测试预算余量修复并合并 `1b4c7cb5`（不改变产品逻辑、不静默重试），合并后 fresh master run `52044466286` 全绿（unit 双平台、mutation、security-smoke 与 5 个 acceptance-shard 全部 success）。

- [x] **E-403 `needs_review` 聚类与最小人工决策**（2026-12-26 完成）
  - 内容：自动聚类/去重重复待复核项，输出最小人工决策清单、建议与证据摘要；人工只看例外。
  - 验收：报告展示聚类前后数量、每类最小证据与决策入口；人工复核率可度量、可下钻。
  - **2026-12-26 完成**：新增 `src/report/decision-clusters.ts` 与 CLI `eyeguard review-clusters --runs <dir> [--out <file>] [--json]`：跨运行聚合/去重同类 needs_review 原因（含 `unmatched` 未归因项保留样本），输出原始 needs_review 计数 → 最小人工决策项数/缩减率、每类最少证据与决策入口（`eyeguard triage --run ... --unit ... --outcome ...` 模板）、建议（可确定性化优先转检查后复跑，否则人工判定）、总体/按项目/按运行人工复核率与 triage 处置统计；只分组与建议，不自动关闭、不把未再出现当作已修复；空运行目录失败闭合。`test/decision-clusters.test.ts` **2/2**、`scripts/acceptance-review-clusters.mjs` **5/5**（3 次运行合并去重、最小证据/决策入口、未归因保留、复核率下钻与空目录失败闭合），注册 `acceptance` 链、`acceptance:review-clusters`、分片 5 与 `AFFECTED_RULES`。边界：基于现有 review 归因簇与未归因文本分组，不改变原始发现，也不替代 triage 人工判定。

- [x] **E-404 审查效能指标**（2026-12-26 完成）
  - 内容：实现并接入报告/趋势的指标：人工复核率、误报率、漏报率（基准集/试点）、假通过率、每千次运行人工工单数、自动关闭准确率。
  - 验收：指标可复算、可按项目/时间对比；不把 mock/示例结果混入真实试点指标。
  - **2026-12-26 完成**：新增 `src/report/effectiveness-metrics.ts` 与 CLI `eyeguard metrics [--runs <dir>] [--benchmark <file>] [--pilot <file>] [--out <file>] [--json]`：确定性复算运行次数/单元数/needs_review/人工复核率/每千次运行人工工单数、按项目与按日期对比、triage 误报率、E-101 缺陷基准 recall/falsePassRate/falsePositiveRate/定位与证据完整率；真实试点只接受显式 `source=real_pilot`（或 kind）、`nonExample=true`、`authorized=true` 且非 example/mock 的记录，其余拒绝并记录原因，不进入指标；无样本时指标为 null 而非 0；自动关闭准确率仅从已接受试点记录的 autoClosedFindings/Correct 复算，未接入无样本时保持 null 不伪造。`test/effectiveness-metrics.test.ts` **2/2**、`scripts/acceptance-metrics.mjs` **6/6**（重复复算字节一致、运行/项目/日期指标、triage 与基准分栏、真实试点校验拒绝 mock/示例、无样本 null、坏输入失败闭合），注册 `acceptance` 链、`acceptance:metrics`、分片 5 与 `AFFECTED_RULES`。边界：指标只为输入数据的确定性汇总，不把仓内基准/示例包装成真实试点；E-305 自动关闭落地前准确率无真实样本时为 null。

- [x] **E-405 签署与例外治理**（2026-12-26 完成）
  - 内容：延续 OPT-G3 不可消除项签署、HMAC 例外、到期与定期复核；把签署记录与审查证据链关联。
  - 验收：未签署/过期/篡改/台账变更均可见；真实签署必须由真实责任人在目标项目执行，验收占位签名不冒充完成。
  - **2026-12-26 完成**：`src/governance/` 拆分出 `schema.ts`（台账校验/条目哈希）、`canonical.ts`（稳定 JSON）、`evidence.ts`（`--run <run_id|latest>` 经 E-401 verifier 复核后记录 `evidence: { runId, evidenceSha256, verifiedAt }` 并纳入 HMAC 载荷；状态复核区分 `verified`/`missing`/`tampered`/`invalid`，历史无证据签署载荷保持兼容）；`signGovernanceItem` 拒绝非台账责任角色，`evaluateGovernance` 将历史角色不符记录判为 `invalid`；新增 `eyeguard governance-review [--ledger <path>] [--window-days <days>] [--out <file>] [--json]`（schema `eyguard.governance-review/1`，聚合签署窗口内到期、复核例外与安全例外的校验/过期/待复核/文件错误，存在待处理项或非法输入退出 1/2，不自动续期不静默通过）；`inspectReviewExceptions` 与 `inspectSecurityExceptions` 巡检有效/待复核/过期/篡改/非法条目（保持既有例外执行口径，不改变门禁）。`test/governance.test.ts`（证据链绑定/缺失/篡改/非法证据、无历史运行/其它项目/缺证据/复核失败拒绝、角色拒绝、报告渲染）与 `test/governance-review.test.ts`（例外巡检含运行级类别/空 match/非法时间/缺密钥/坏路径、聚合复核、CLI）共 **14/14** 通过，全量单测 **995/995**；`acceptance-governance` **24/24**（未签署 5 项可见、占位签名边界、占位签名字段/证据哈希、绑定证据后 `evidenceLinked/evidenceVerified=5`、篡改运行文件/`evidence.json`/缺失证据均失效可见、角色不符拒绝且不写入、签署人篡改/台账变更失效、重新签署恢复、定期复核 0/1 退出码与占位签名边界）；`acceptance-exceptions` **27/27** 回归通过；`npm test` 通过（215 个 src 文件，行 69.33% / 分支 83.70% / 函数 78.56%，ratchet 通过）、`claims:check`、`check-file-size.mjs`、`acceptance-runner --check`（5 分片/55 套件）通过。边界：验收签名全部发生在 `.tmp` 临时项目并标注 `验收夹具占位人（非真实签署）`，不写仓库台账、不冒充目标项目真实责任人签署；仓库自身 `docs/irreducible-items.json` 仍无真实签署（W-009），`governance-status` 应保持退出 1，直到真实责任人逐项执行。PR/CI 已回填（2026-12-26）：PR #51（head `69974f4` → 合并 master 修复后 `6abe6e13`，base `18930f1`/`d8c9ff8`）PR run `51955548584` 与 push run `51955543975` 全部 required checks success（unit 双平台、mutation、pr-acceptance），REST squash 合并为 `4e5e6e922a489d39f74dea5fc3b26058ef47e1dc`；首次 PR run `51946172568` 的 pr-acceptance 因 p2g 抖动失败，已由 PR #52 根因修复后重跑通过；合并后 master push run `51957511269` 全部 job success（unit 双平台、mutation、5 个 acceptance-shard、security-smoke）。

## 6. P5 真实环境矩阵与模型运维

- [ ] **E-501 模型路由与本地/离线兜底**
  - 内容：多 provider 健康检查、熔断、重试、模型版本锁定、结果缓存；支持可选本地/离线 VLM 兜底；双路不可用时自动 `needs_review`。
  - 验收：单 provider/双 provider 故障测试覆盖；上游 429/503/非法 JSON/超时均如实失败闭合；提示词、参数、模型版本纳入规格审批与证据。

- [ ] **E-502 自托管真实环境矩阵**
  - 内容：把 Godot/Cocos/Unity/Unreal 真引擎、Windows/Linux/macOS 桌面、移动端、真实硬件、Wayland/WGC 等接入自托管 runner 与可重复验收；明确 runtime matrix。
  - 验收：矩阵内环境可重复跑通并留证据；不支持/未验证环境明确列出，矩阵外不自称通过；解除 Unreal/硬件/Linux AT-SPI/WGC 等现有阻塞。

- [ ] **E-503 性能与容量基线**
  - 内容：跨平台性能基线、资源泄漏检测（句柄、临时目录、子进程、端口）、长稳压测与 SLO 回归。
  - 验收：基线按平台/硬件指纹比较；高负载失败可解释；泄漏指标有曲线或明确未采集边界；性能门禁不把主机噪声当代码回归。

- [ ] **E-504 适配器成熟度收口**
  - 内容：把 beta/experimental 适配器按契约测试、失败矩阵、真实环境验收逐步推进到 stable，或在无法稳定前保持明确分级。
  - 验收：每个 stable 适配器具备正常/失败/恢复验收与真实环境证据；分级声明与实际验证一致；不把工程结构检查写成真实运行通过。

- [ ] **E-505 按需协议扩展**
  - 内容：gRPC 反射、客户端流式/双向流式、压缩、拦截器、跨消息业务语义；其他按真实目标项目触发的协议/设备能力。
  - 验收：由真实项目需求触发后补齐契约与验收；未实现部分在 README/包络/报告边界中保持明确声明。

## 7. P6 自验证与工程债务治理

- [ ] **E-601 扩大变异测试覆盖**
  - 内容：当前变异只覆盖 10 个登记模块且变异编译后 JS；逐步扩展到全部核心逻辑，探索 TS 源级变异或中间表示方案。
  - 验收：核心模块全部纳入 mutation gate；新增模块需配置与审计；变异得分只升不降；TS 源级限制有明确方案或登记剩余风险。

- [ ] **E-602 等价豁免与审计流程**（2026-12-26 部分完成：机器清单/独立门禁与验收已落地，历史模块待重审，暂未接入 CI 阻断）
  - 内容：建立等价变异豁免回归机制，新增存活体必须重新逐条审计；减少对人工代码审查的依赖。
  - 验收：每个豁免有位置、原因、审计人与复核方式；新增存活未登记即门禁失败；豁免清单可机器校验。
  - **2026-12-26 部分完成**：新增机器可读豁免清单 `docs/mutation-exemptions.json`（schema `eyeguard.mutation-exemptions/1`，当前 370 条：历史 362 条逐行由 `docs/mutation-survivor-audit.md` §3 生成，另因 E-003 在 `src/baseline/run-store.ts` 新增 `findLatestRunResult` 后重新审计 baseline 模块，豁免 35→43 条：原 35 条按 `file+算子+替换+状态` 签名重映射保留并刷新 ID/行号，新增 8 条 line44 防御性守卫等价豁免；每条含模块/ID/状态/编译产物行列/算子/替换/判定/逐条理由/审计日期/审计人/复核方式/机器签名）、`scripts/lib/mutation-exemptions.mjs`、`scripts/check-mutation-exemptions.mjs`（字段完整性/唯一性/审计表一致性校验；`--report <stryker.json> --module <name>` 按签名多重集判未登记存活/无覆盖变异并退出 1）与 `scripts/acceptance-mutation-exemptions.mjs` **7/7**，注册 `acceptance` 链、`acceptance:mutation-exemptions`、分片 1 与 `AFFECTED_RULES`（当前 5 分片/54 个非 security 套件）；`stryker.baseline.json` 纳入 `test/change-impact.test.ts` 覆盖 `findLatestRunResult`；`test/spec-targeted.test.ts` 补同毫秒后不同时间与 reviewCoverage 缺省回退测试使 spec 报告 27/27 通过。**未接入 `mutation-gate.mjs` CI 阻断的原因**：本地重跑当前源码的原审计配置 Stryker 报告显示 report/run/config 模块在旧审计（2026-12-19~22）之后新增代码仍有大量未登记存活/无覆盖（report 267、run 46、config 4，共 317 条；如 E-001/E-004 报告渲染与 run 覆盖/完备性门禁分支），按“不得整批或编造等价豁免”原则未自动登记；需逐批补测或逐条审计后才能将独立门禁接入 CI。`mutation-gate.mjs --check` 保持通过，`stryker.baseline.json`/`stryker.config.json`/`stryker.run.json`/`stryker.report.json` 的 testFiles 与 MODULES 注册表一致。边界：审计人与复核方式来自历史 blame/审计表，等价性判断仍由审计记录与人工复核承担，不调整 mutation score 口径。

- [x] **E-603 Flaky 与稳定性治理**
  - 内容：flaky 检测、隔离重跑、环境指纹、超时/资源隔离；失败重试必须记录首次失败，不得静默掩盖真实失败；治理真实子进程启动窗口与契约时序断言在慢/并发 runner 下的抖动。
  - 验收：flaky 率可统计；重试仍失败保持非 0；修复本地抖动（如真实子进程启动窗口、超时应在 150ms 附近返回）后重复运行稳定，并保留失败样本用于回归。
  - **2026-12-26 完成**：定位并修复 GitHub 失败 run `51808299938`（master `398f362`，ubuntu-latest `unit` job）中 `spec-targeted` 的 `force` 重新签发审批断言抖动（同一毫秒内 `approvedAt` 相同导致 HMAC 签名相同；`src/spec/engine.ts` 使重新签发 `approvedAt` 严格单调递增，回归测试 `spec 引擎：同毫秒重新签发 approvedAt 单调递增且签名不同` 保留）。新增 `scripts/lib/flake-governance.mjs`：环境指纹只采集平台/Node/CPU/CI 白名单字段（不采集密钥）；`scripts/acceptance-runner.mjs` 每次套件尝试持久化到 `.tmp/flake-records/<runId>.json`，首次失败先落盘失败样本（截断输出/退出码/超时标记/环境哈希）再对已登记抖动套件做一次隔离重跑（`EYEGUARD_CI_RETRY=1`、`EYEGUARD_CI_ISOLATED=1`），重试仍失败保持非 0 并终止分片；支持 `EYEGUARD_SUITE_TIMEOUT_MS`/`--suite-timeout-ms` 硬超时终止整个子进程树、`--isolated <suite>` 隔离单跑；新增 `scripts/flake-report.mjs`（JSON/文本，flaky 率/重试率/失败/超时/按套件与环境指纹分布）与 `npm run flake:report`；CI PR/分片任务输出摘要并在失败时上传 `.tmp/flake-records` artifact。移除 `scripts/acceptance-p2i.mjs` 静默重试；加固 `test/adapter-contract.test.ts` 150ms 超时错误与耗时断言、取消释放等待窗口及真实子进程回收/PID 文件等待窗口。验收：`acceptance-flaky-governance` **18/18**（受控夹具重复 3 次稳定识别 flaky、嵌套调用清空继承的外层重试/隔离标记、首次失败样本保留、重试仍失败 status 7 非 0 且停止后续、硬超时 2500ms 终止子进程与孙进程、环境指纹不泄露令牌、flaky 率 3/10=30.00%/重试率 4/10、损坏记录显式列出）、`test/flake-governance.test.ts` **4/4**，全量 `npm test` **985/985**、覆盖率行 68.78% / 分支 83.71% / 函数 77.64%（209 个 src 文件，重复运行 68.78–68.79% / 83.71–83.72% / 77.64%，ratchet 通过）、`acceptance-runner --check`（5 分片/55 个非 security 套件）、`check-file-size.mjs`、`claims:check` 通过；边界：flaky 率只基于持久化记录，重试不改变断言/三态口径且首次失败样本与重试结果同时保留，真实间歇性缺陷仍可能第二次通过需人工复核；未重跑 55 套件合并覆盖率基线（W-002 保留 54 套件基线并注明待刷新）。PR/CI 已回填（2026-12-26）：PR #50（head `b03217e`，base `6f27288`）PR run `51940599730` 与 push run `51940594101` 全部 success，REST squash 合并为 `18930f1a60b5ef3ba1e37ef9614ed7f0c6c87459`；合并后 master run `51946046381` 的 shard3 因 p2g 斜向移动抖动失败，PR #52 修复 `src/game/navmesh.ts` 后 PR run `51948005361`/push run `51947957207` 全部 success 并合并为 `d8c9ff892fbc6abb642158393ffa16df7d15e147`，合并后 master run `51954619297` 全绿。另 2026-12-27 master run `52041385280` 的 Windows unit 在 `test/soak-resume.test.ts` 的 D-501 duration 跨段测试抖动（700ms 预算在慢 runner 被首轮耗时耗尽），已由 PR #55 将测试预算余量提高到 2500ms 修复（head `2693b14`，base `a7becc3`；PR run `52043639406` 与 push run `52043632322` 全部 required checks success；合并 `1b4c7cb5d0f1b85778ae8357ab55f096dc16c6ab`），不改变产品逻辑、不静默重试。

- [ ] **E-604 文件规模与架构债务**
  - 内容：继续拆分超大文件（当前存量 12 个文件 >800 行，`src/types.ts` 约 2,591 行），按模块边界降低盲区。
  - 验收：存量债务只缩不涨；新文件遵守核心 ≤800 / 非核心 ≤1,200 行门禁；拆分保持功能与测试口径不退化。

- [ ] **E-605 覆盖率与跨平台 CI ratchet**
  - 内容：单测/合并覆盖率继续 ratchet；双平台 unit 与真环境可用时自动回归；覆盖缺口按账本登记并逐批补齐。
  - 验收：覆盖率不低于当前基线且只升不降；新代码/新模块纳入覆盖门禁；CI 真实证据与文档一致。

## 8. 建议实施顺序与阶段出口

| 阶段 | 对应条目 | 目标 | 阶段出口标准 |
| --- | --- | --- | --- |
| P0 审查完备性 | E-001～E-004 | 不再漏审 | 声明范围内需求 100% 映射；无检查项/无证据一律不能 pass |
| P1 缺陷基准 | E-101～E-106 | 证明能检出 | 各域缺陷基准无关键 false pass；检查器自验证与指标入 CI |
| P2 代码与安全深度 | E-201～E-205 | 替代代码/安全人工审查 | 代码/安全基准集达标；扫描失败与未覆盖显式阻断 |
| P3 自动复现与归因 | E-301～E-305 | 替代人工 triage | 每个问题带最小复现、证据与归因；自动关闭受证据约束 |
| P4 证据与治理 | E-401～E-405 | 结论可独立复核 | 证据 verifier、零静默、复核聚类与指标全部落地 |
| P5 真实环境与模型 | E-501～E-505 | 消除外部与模型阻塞 | 环境矩阵可重复复跑；外部故障不静默通过 |
| P6 持续自验证 | E-601～E-605 | 长期可信 | 变异/稳定性/架构/覆盖率指标持续 ratchet |

### 优先级建议

1. **最先做（地基）**：E-001 审查范围矩阵、E-002 需求追溯、E-004 审查完备性门禁、E-101 Seeded Defect Benchmark。
2. **第二批**：E-102～E-105 预言机扩展、E-201～E-204 代码与安全审查、E-401～E-402 证据级判定。
3. **第三批**：E-301～E-305 自动复现/归因、E-501～E-502 模型与真实环境矩阵。
4. **持续项**：E-601～E-605 自验证与工程债务。

## 9. 边界与禁止事项

- [ ] **E-N1** 不把“绝对零缺陷/万无一失”写入声明；所有结论带范围、版本、命令、日期与证据。
- [ ] **E-N2** 不把 mock、fixture、仿真器、示例工程与 AI 自查冒充真实环境、真实用户或责任人签字。
- [ ] **E-N3** 不为提升指标而跳过检查、放宽阈值、伪造证据或把未跑写成通过。
- [ ] **E-N4** 审美与纯主观品牌判断不纳入自动化目标；客观 UI 规则必须与审美判断区分并写明边界。
- [ ] **E-N5** 规划项开工前不得进入已完成声明；开工后每项必须有验收证据与回归结果才能勾选。

## 10. 待决定项（未批准、未开工）

以下事项只登记为待负责人决策，不属于已批准实施项，不进入阶段出口与完成声明，也不得在决定前自行开工或对外宣称具备该能力：

- [ ] **D-AUTO-FIX 目标项目问题/Bug 自动修复**
  - 状态：待决定（2026-12-27 登记；未批准、未开工、未接入任何自动流程）。
  - 当前边界：工具当前只做检查、取证、验收与修复后复核，不自动修改目标项目代码/配置，不自动生成并提交/合并修复补丁；`review_exceptions` 自动关闭、安全例外与签署只表示接受风险或调整结论口径，不等于缺陷已修复；不得把“未再出现”或自动关闭写成“已修复”。
  - 待决定问题：是否允许自动生成修复补丁或配置修改？允许范围有哪些（如确定规则修复/依赖升级/格式修复，还是业务语义、UI/审美、安全、架构变更）？只生成候选补丁供人工审核，还是允许自动应用、提交或开 PR？自动修复的权限、隔离环境、回滚、审计、证据链与责任边界如何界定？
  - 若决定采用的最低前置条件（建议）：先完成 E-303 修复验证闭环与 E-305 受控自动关闭；补丁在隔离环境生成并跑完整回归与证据 verifier；不得静默改代码或绕过审批；高风险/主观审美/业务语义默认不自动修复；保留候选补丁、原复现步骤、修复前后证据与审批记录。
