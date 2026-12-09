# 组合测试与覆盖台账

本台账对应 `REVIEW_SPEC.md` 阶段 2/3 的组合覆盖要求：小空间全组合、全维度两两、
高风险三三、组合 ID、未覆盖原因。台账中的数字由生成器实际运行得出，不是手写估计。

## 1. 生成器

- 实现：`src/coverage/matrix.ts`
- 维度与约束：`src/coverage/matrices.ts`
- 算法：枚举全部满足约束的完整组合 → 拆成 strength 元组 → 按“最稀缺元组优先 +
  单行新增覆盖最大”的贪心策略选行，直到每个合法元组至少出现一次
- 可复核：`verifyCoverage()` 独立枚举合法元组并与结果比对；缺失列表非空即失败
- 保护：组合空间超过 `maxAssignments`（默认 250000）直接报错，不静默降级
- 约束返回 `false` 的组合是“物理上不存在”，不计入覆盖，也不允许出现在结果中；
  未覆盖/豁免必须在本台账登记

## 2. 单元级：结论引擎组合

### 2.1 全维度两两组合（C-P-VERDICT）

维度与取值：

| 维度 | 取值 | 取值数 |
| --- | --- | --- |
| checkType | deterministic / protocol / metric / vision / subjective / probe / uncompiled | 7 |
| status | pass / fail / unknown_evaluated / unknown_unevaluated / manual / uncompiled / not_run | 7 |
| allowUnknown | false / true | 2 |
| baseline | not_applicable / approved / candidate / mismatch / missing | 5 |
| diff | not_applicable / compared_same / compared_over / no_screenshot / no_baseline / error | 6 |
| critic | off / evaluated_pass / evaluated_low / evaluated_conflict / evaluated_issues / rules_only / all_failed / no_screenshot | 8 |

- 全组合空间：23,520
- 约束：基线与差异必须同时为 `not_applicable`（非 Web 路径）；`checkType=uncompiled`
  只允许 `status=uncompiled`
- 合法两两元组：**484**
- 生成行数：**62**
- 覆盖：**484/484（0 缺失）**，非法行 0
- 测试：`test/combination.test.ts` 中逐行注册子用例，名称带 `C-P-VERDICT-001…062`
- 判定方式：每行调用真实 `evaluateSceneVerdict()`，再与测试内独立重写的规则表比对，
  不复用引擎实现

### 2.2 高风险三三组合（C-T-VERDICT）

维度与取值（代表性取值）：

| 维度 | 取值 | 取值数 |
| --- | --- | --- |
| checkType | deterministic / protocol / metric / vision / subjective / probe | 6 |
| status | pass / fail / unknown_evaluated / unknown_unevaluated / manual / uncompiled | 6 |
| allowUnknown | false / true | 2 |
| baseline | not_applicable / approved / candidate / missing | 4 |

- 全组合空间：288
- 合法三元组：**312**
- 生成行数：**144**
- 覆盖：**312/312（0 缺失）**，非法行 0
- 测试名称带 `C-T-VERDICT-001…144`
- 重点覆盖两两容易漏掉的交互：视觉 unknown × `allow_unknown` × 基线候选/缺失、
  未编译检查 × 严格门禁、主观项失败不误阻断等

### 2.3 其它单元组合

| 组合 | 位置 | 说明 |
| --- | --- | --- |
| 生成器自身（两两/三三、约束、稳定性、错误输入、缺行检出） | `C-P-MATRIX` / `C-T-MATRIX` | 6 个用例，全部通过 |
| proto 编解码随机组合 | `test/property.test.ts` | 300 轮随机字段值往返 |
| p95 / 脱敏随机组合 | `test/property.test.ts` | 各 200 轮 |
| 检测器投票 2~8 组合 | `scripts/acceptance-consensus.mjs` | pass/fail/absent/unknown/conflict/例外 |
| 视觉评审状态机 | `scripts/acceptance-p2c.mjs` | 10 种状态 × 80 条断言 |
| 基线状态机 | `scripts/acceptance-p3d.mjs` | 首次/未变/漂移/大改/篡改/视口/审计 |

## 3. 验收级：适配器 × 结果 × 入口（C-E）

`scripts/acceptance-matrix.mjs` 生成 3×2×2 的小空间全组合（12 行），全部真实执行：

| 组合 ID | adapter | variant | entry |
| --- | --- | --- | --- |
| C-E-001 | api | pass | cli |
| C-E-002 | api | pass | mcp |
| C-E-003 | api | bug | cli |
| C-E-004 | api | bug | mcp |
| C-E-005 | cli | pass | cli |
| C-E-006 | cli | pass | mcp |
| C-E-007 | cli | bug | cli |
| C-E-008 | cli | bug | mcp |
| C-E-009 | library | pass | cli |
| C-E-010 | library | pass | mcp |
| C-E-011 | library | bug | cli |
| C-E-012 | library | bug | mcp |

每行断言：退出码、三态结论、适配器声明、运行目录/运行 ID；pass 行额外断言
`deterministic + protocol + metric` 三类检查同时存在且零失败；bug 行断言失败被识别、
结论为 `blocked`。MCP 入口通过 stdio 启动 `eyeguard mcp` 并调用 `run_check`。

## 4. 验收级：联合通道（C-T-JOINT-001 / C-P-JOINT-001）

现有演示只有 2 通道链路（api+web、api+cli）。本组合新增两条链路：

- **C-T-JOINT-001（三通道）**：api + web + cli，按顺序执行并验证：
  - API 创建商品 → 提取 `productId` / `productTitle`
  - Web 打开 `/product/{{productId}}`，断言标题来自 API
  - CLI 执行审计命令 → 提取 `auditOutput`
  - 联合检查读取三通道结论与变量
  - 断言：3 通道全部 `pass`、4 项提取且 0 失败、2 条联合检查通过、场景带联合标签
- **C-P-JOINT-001（双通道）**：api + library，验证 API 造数 + 库测试命令的跨适配器组合：
  - API 创建商品并提取 `productId`
  - library 通道执行 `node test-runner.mjs`，断言 `report.failed === 0`
  - 联合检查读取 API 变量与库通道结论
  - 断言：2 通道全部 `pass`、变量贯通、2 条联合检查通过

## 5. 未覆盖与豁免

| 项目 | 状态 | 原因 |
| --- | --- | --- |
| 适配器 × 全部 7 种检查类型 | 部分覆盖 | `vision` / `subjective` 需要真实模型或人工；`uncompiled` 由 p2a/p0 覆盖；E2E 只组合 deterministic/protocol/metric |
| 9 个适配器两两联合（C(9,2)=36） | 未覆盖 | 真实引擎（game2d/game3d/desktop）、硬件（embedded）、性能（perf）无法在同一 CI runner 稳定组合；当前覆盖 api+web、api+cli、api+library、api+web+cli |
| 真实引擎 / 硬件 / Linux 桌面 / 外部视觉模型 | 未覆盖 | 需要 Godot/Unity/Unreal/Cocos、物理串口/CAN、WSL/X11、真实模型服务；由对应手动专项覆盖，结果不混入 CI |
| 配置校验的维度组合 | 已由既有套件覆盖，未重复 | `acceptance-p2a`（66 条断言）、`p3h`（非法联合配置）、`p3f/p2f`（超时/畸形/部分失败） |
| 权限矩阵（角色×资源×操作） | 不适用 | 本工具无角色/租户模型；等价维度是“命令白名单/可信配置根 × 执行入口”，由 security 套件覆盖 |
| 变异测试 | 未覆盖 | 会显著拉长 CI；当前用独立规则表 + 属性测试补充 |
| 并发/竞态组合 | 部分覆盖 | soak / monitor / 多分片并行；未做进程级并发交错注入 |

豁免项必须在发布说明中保留，不能把“CI 全绿”表述为“全量组合已验证”。

## 6. 复现

```bat
rem 单元级两两/三三
node node_modules\typescript\bin\tsc -p tsconfig.test.json
node --test .tmp\test-build\test\combination.test.js

rem 验收级 12 行 + 三通道联合（需要先 build）
node node_modules\typescript\bin\tsc -p tsconfig.json
node scripts\acceptance-matrix.mjs
```

最近一次本地结果：单元 370/370 通过，`matrix.js` 行覆盖 94.03%；组合验收 66/66
断言通过（12 行 + 三通道联合 + api+library 双通道）。CI 由分片 1 的 `matrix` 套件执行。
