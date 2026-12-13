# ADR-0004：适配器契约、成熟度与 schema 判定表

- 状态：已接受
- 日期：2026-12-13（D-008 / D-105 落地）
- 相关：`src/adapters/registry.ts`、`src/adapters/maturity.ts`、`src/adapters/run.ts`、
  `src/adapters/evaluate.ts`、`test/adapter-evaluate.test.ts`、`test/adapter-maturity.test.ts`

## 背景

项目支持 9 个适配器，能力与稳定性差异很大。此前：适配器元数据、成熟度、执行入口和
断言/schema 校验分散在多个文件；schema 判定是一段长条件链，测试只能挑几个代表分支。
结果是「哪些适配器算深度的稳定能力」「哪些分支真的被测过」都缺少可枚举的答案。

## 决策

### 1. 声明契约

每个适配器必须在 `adapters/registry.ts` 声明：

`id` / `name` / `status`（available|planned）/ `input` / `summary` /
`capabilities` / `limitations` / `maturity` / `reliability` / `reliabilityNotes` /
`humanInLoop`。

禁止只加执行代码不写声明；CLI、MCP 与报告中的能力列表以声明为准。

### 2. 成熟度与计分

`adapters/maturity.ts` 是运行时唯一来源：

| 成熟度 | 适配器 | 计分 |
| --- | --- | --- |
| `stable` | web / api / cli / library | 计入深度分 |
| `beta` | desktop / perf / embedded | 不计入，必须标注「测试版」 |
| `experimental` | game2d / game3d | 不计入，必须标注「实验性」 |

深度评分分母只包含 `stable`；beta/experimental 不得通过改名或默认值混入。
`test/adapter-maturity.test.ts` 固定 stable 集合为 `api/cli/library/web`、
experimental 集合为 `game2d/game3d`，并要求每个声明都有合法成熟度。

### 3. 执行契约

- Web / 桌面走 `runScene`（浏览器或桌面生命周期）；
- 其余适配器统一走 `adapters/run.ts` 的
  `runAdapterScene(config, scene, runDir): Promise<SceneResult>`。
- 适配器只负责：执行动作、采集证据、生成 `checks` 与原始错误；三态结论统一交给
  `verdict/engine.ts` 的 `evaluateSceneVerdict`，适配器不得私自返回最终判定。
- 证据只写入本次运行目录（`runDir/scenes/<scene>`），不得写运行级产物；
  运行级汇总由 `pipeline/aggregate.ts` / `artifacts.ts` / `persist.ts` 负责。
- 可恢复错误写入 `actions` / `sceneError` 并继续产出结果；不得用进程退出码代替
  场景证据。

### 4. schema 判定表

`adapters/evaluate.ts` 的 schema 校验改为显式 `SCHEMA_RULES`：

- 23 条规则，每条有稳定 `id`、说明与 `evaluate(context)`；
- `applySchemaRules()` 按表顺序执行，返回 `{ error, ruleId }`；
- 表已冻结；末尾没有 `default` 兜底错误——全部规则 skip 时返回 `{error:null,
  ruleId:null}`；
- `test/adapter-evaluate.test.ts` 固定 23 个 ID，要求每个 ID 有且仅有一个可触发样例，
  并断言错误文案与命中规则；未知关键字不会触发「黑洞」错误。

表达式求值（`evaluateAdapterValue` / `evaluateAdapterExpr`）继续使用 `node:vm`
沙箱：1 秒超时、禁用字符串代码生成与 wasm，返回错误统一截断到 240 字符。

## 后果

- 新增适配器的最低门槛：声明元数据 + 成熟度 + 执行入口 + 至少一个契约测试；
  否则 CLI/报告会出现「有实现、无声明」的不一致。
- 适配器判定变化会直接体现在 23 条规则表中，评审可逐条对照；schema 误判不再
  依赖运气命中条件链。
- `adapters/evaluate.ts` 单测行覆盖 44.72% → 78.92%，合并 76.40% → 95.58%。

## 证据

- 成熟度：`test/adapter-maturity.test.ts`；D-008 台账（stable 4 / beta 3 /
  experimental 2）。
- 判定表：提交 `3a35fd8`；`npm test` 497/497。
- 覆盖率明细：`docs/coverage-ledger.md` 第 7 节。

## 未决 / 例外

- beta/experimental 适配器的真实环境验收仍受外部依赖限制，不能因为「已有契约测试」
  就升级成熟度；升级需要新增运行证据。
- 判定表只覆盖 schema 校验，不覆盖各适配器的业务语义；后者仍由对应适配器测试与
  验收套件负责。
