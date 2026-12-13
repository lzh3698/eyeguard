# ADR-0001：运行编排与 `pipeline/` 的边界

- 状态：已接受
- 日期：2026-12-12（D-102 落地）
- 相关：`src/run.ts`、`src/pipeline/*`、`docs/depth-backlog.md` D-102

## 背景

`src/run.ts` 曾达到 2,988 行，同时承担：运行入口、场景动作执行、录屏/时域/视觉收尾、
桌面采集、汇总统计、产物清单、结果落盘。任何一处改动都要在同一个文件里穿行，
单测无法按段切入，文件规模门禁也只能把它记为存量债务。

## 决策

把 `run.ts` 收敛为**编排层**，具体阶段拆到 `src/pipeline/`：

| 模块 | 只负责 |
| --- | --- |
| `run.ts` | 对外入口、配置/运行目录准备、场景调度、最终 `RunResult` 组装 |
| `pipeline/run-scene.ts` | 单个场景的执行编排与动作循环，产出场景原始结果 |
| `pipeline/scene-finalize.ts` | 场景收尾：录屏、时域、视觉、探针等后处理 |
| `pipeline/scene-state.ts` | 场景收尾所需的显式状态结构 |
| `pipeline/run-desktop.ts` | 桌面快照采集与桌面专属动作 |
| `pipeline/evaluate.ts` | 场景检查、断言与三态输入的计算 |
| `pipeline/aggregate.ts` | 跨场景汇总、计数与运行级指标 |
| `pipeline/artifacts.ts` | 产物路径清单与引用关系 |
| `pipeline/persist.ts` | `result.json` / 报告等最终落盘 |

关键约束：

1. **依赖方向单向**：`run.ts` 可以 import `pipeline/*`；`pipeline/*` 不得反向 import
   `run.ts`，阶段之间通过参数与返回值传递数据。
2. **后处理状态显式化**：收尾需要的场景字段集中在 `SceneFinalizeState`，随参数传入，
   不依赖模块级可变变量。
3. **动作循环只留在一处**：场景动作的顺序执行仍在 `runScene` 内，拆出的模块不得
   再实现第二套动作循环。
4. **落盘与计算分离**：`aggregate` / `artifacts` 只计算结构，`persist` 只写文件。
5. **行为不变**：拆分只搬代码，不改变判定、阈值、产物命名或报告内容。

## 后果

- `run.ts` 从 2,988 行降到 723 行；最大 `pipeline` 模块 623 行，均低于核心 800 行上限。
- 合并覆盖可按阶段观察：`aggregate.ts` 91.92%、`artifacts.ts` 70.41%、
  `scene-finalize.ts` 25.54%（拆分初期），后续补测有明确落点。
- 新增阶段时先判断属于执行、收尾、计算还是落盘，再落到对应模块；不得把新逻辑
  塞回 `run.ts` 充当「临时编排」。
- 单文件变大时由 `scripts/check-file-size.mjs` 拦截（核心 >800 行失败）。

## 证据

- 提交 `e21528f`；`npm test` 483/483；`npm run build` 通过；`eyeguard run cli-demo` exit 0。
- 合并覆盖率基线 `docs/coverage-baseline.merged.json`，当前数字见 `docs/coverage-ledger.md`。

## 未决 / 例外

- `run.ts` 仍是入口薄壳与调度中心，不追求继续拆到 100 行以下；除非出现新的独立阶段。
- 桌面执行保留独立模块，因为其快照/窗口/日志语义与 Web/API 差异过大，强行合并会
  制造条件分支黑洞。

## 修订

- 2026-12-13（D-201）：为编排层增加 `RunProjectRuntime` 测试注入点（`pipeline/run-runtime.ts`），
  允许在无浏览器/桌面的环境中替换启动、场景执行、探索、安全审查等外部入口；默认值
  仍是真实实现。场景/探索的 fail-closed 降级产物移到 `pipeline/fallbacks.ts`，避免
  `run.ts` 继续膨胀。两者均不改变运行语义，生产调用不需要设置 `runtime`。
