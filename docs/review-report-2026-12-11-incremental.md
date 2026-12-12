# 增量审查报告（2026-12-11）

- 范围：仅审查本次工作区变更（59 个修改文件 + 5 个新增测试文件），不重审未改动功能。
- 依据：`REVIEW_SPEC.md` 阶段 0-8；组合台账 `docs/coverage-ledger.md`；功能宇宙
  `docs/review-report-2026-12-10.md` 的 F01-F30。
- 环境：Windows，Node v24.22.3，TypeScript 7.0.2；`npm` 不在默认 PATH，命令通过
  `.tools/node/npm.cmd` / `.tools/node/node.exe` 执行。
- 结论：本次变更**发现并修复 3 个真实回归**（非 HTTP 启动命令就绪窗口被缩短为
  250ms、安全发现指纹错误纳入行号、SBOM 许可证格式变更后重复坐标合并丢失许可证），
  其余为文档/验收期望同步与环境抖动。修复后 `npm test` 406/406、
  `claims:check` 通过、相关验收套件全部通过。未发现新的判定语义回归。

## 1. 变更文件与影响面（映射 F01-F30）

| 影响面 | 变更文件 | 功能宇宙 | 组合/回归 |
| --- | --- | --- | --- |
| 主流程/配置/类型（全局） | `src/run.ts`、`src/config/load.ts`、`src/types.ts`、`src/risk/engine.ts` | F02/F16/F17/F18 | p0、p1、matrix、C-I-01/C-I-02 |
| 启动/动作/截图 | `src/runner/start-command.ts`、`src/runner/actions.ts` | F02/F15 | **C-I-08（新发现回归）**、p0、p2f |
| 断言/结论 | `src/assertions/deterministic.ts`、`src/verdict/engine.ts`、`src/consensus/engine.ts` | F17 | C-I-01、p1、matrix |
| 基线/规格/治理 | `src/baseline/{store,run-store,governance}.ts`、`src/spec/engine.ts` | F09/F11/F26 | C-I-05/C-I-07、p3d、spec、exceptions |
| 报告/趋势/监控 | `src/report/{html,markdown,summary,metrics}.ts`、`src/trend/trend.ts`、`src/monitor/run.ts` | F06/F12/F25 | monitor、p3e、p3d、p3j |
| 安全 | `src/security/{common,dynamic-container,external,model,redact,runner,sandbox,sarif,static,supply-chain}.ts` | F22/F25 | security、claims；本次未改协议矩阵 |
| 适配器 | `src/adapters/{api 之外全部变更}`、`src/explore/snapshot.ts`、`src/checks/compiler.ts` | F15/F23/F24/F29 | p2f、p3b、p3l、matrix |
| CLI/MCP | `src/cli/index.ts`、`src/mcp/server.ts` | F01-F14 | p1、p3d、p3e、p3b、p3l |
| 覆盖矩阵 | `src/coverage/{engine,matrix,matrices}.ts` | F18/F21 | C-P-MATRIX/C-T-MATRIX、matrix |
| 文档/验收夹具 | `README.md`、`docs/*.md`、`scripts/acceptance-p3d.mjs`、`scripts/acceptance-p3j.mjs` | F19/F30 | 声明校验、p3d、p3j |
| 新增回归测试 | `test/incremental-combinations.test.ts` 等 5 个文件 | F17/F26/F06/F15 | C-I-01 ～ C-I-08 |

完整文件清单（67 项，含 5 个新增测试）：

```text
.gitignore
README.md
docs/acceptance-records.md
docs/coverage-ledger.md
docs/optimization-backlog.md
scripts/acceptance-p3d.mjs
scripts/acceptance-p3j.mjs
scripts/acceptance-security.mjs
src/adapters/{cli,desktop,desktop-record-script,desktop-script,embedded,evaluate,grpc-client,library,mqtt-client,perf,registry,ws-client}.ts
src/assertions/deterministic.ts
src/baseline/{governance,run-store,store}.ts
src/checks/compiler.ts
src/cli/index.ts
src/config/load.ts
src/consensus/engine.ts
src/coverage/{engine,matrices,matrix}.ts
src/explore/snapshot.ts
src/mcp/server.ts
src/monitor/run.ts
src/report/{html,markdown,metrics,summary}.ts
src/risk/engine.ts
src/run.ts
src/runner/{actions,start-command}.ts
src/security/{common,dynamic-container,external,model,redact,runner,sandbox,sarif,static,supply-chain}.ts
src/spec/engine.ts
src/templates/evaluate.ts
src/trend/trend.ts
src/types.ts
src/verdict/engine.ts
test/{baseline-store,checks-compiler,incremental-combinations,metamorphic-template,monitor,risk-budget,spec-engine,verdict-engine}.test.ts
```

## 2. 发现并修复的真实回归

### BUG-I-01（高）：非 HTTP 启动命令只等 250ms，设备未监听即返回

- 位置：`src/runner/start-command.ts` 非 HTTP 分支。
- 复现（修复前，真实验收）：`node scripts/acceptance-p2f.mjs` → embedded
  protocol-session 帧全部 `connect ECONNREFUSED 127.0.0.1:5213`，场景 `blocked`。
- 期望：`start_command` 在 `ready_wait_ms` 窗口内等待设备模拟器开始监听；
  进程立即退出/spawn 失败时提前报错。
- 实际：旧实现固定只等 250ms，随后返回“已启动”句柄；TCP 连接发生在监听之前。
- 根因：把“没有 HTTP 探针”优化成固定 250ms，违背 `ready_wait_ms` 的配置语义。
- 修复：非 HTTP 分支循环等待到 `ready_wait_ms` 截止，期间每 250ms 检查
  spawn 错误/进程退出；保留快速失败。
- 回归：`C-I-08-late-listen`（400ms 后开始监听，要求等待 ≥900ms 且可连接）、
  `C-I-08-immediate-exit`（`exit 3` 在 1.5s 内报错）。修复后 p2f 176/176 通过。

### BUG-I-02（高）：安全发现指纹纳入行号，行号移动导致已签例外失效

- 位置：`src/security/model.ts` `fingerprintSecurityFinding()`。
- 复现（修复前，真实验收）：`node scripts/acceptance-security.mjs` →
  「发现指纹不受行号变化影响且固定发现不阻断」失败：
  `line movement must not invalidate exceptions`；「同指纹发现合并保留最高严重度与开放状态」
  也因 `line` 不同被拆成两条。
- 期望：指纹只由 scanner/rule/package/file/url/method/title 决定；同一问题移动行号后
  既有签名例外仍命中。
- 实际：location 加入 `input.line`，同一文件第 10 行与第 99 行指纹不同。
- 根因：把“更精确”误当成“更稳定”，违背例外稳定性的既有语义。
- 修复：从指纹输入和 location 移除 `line`；重复发现重新合并。
- 回归：`C-I-09-line-movement`、`C-I-09-merge-duplicate`、`C-I-09-package-identity`；
  security 套件恢复 132/132。

### BUG-I-03（中）：SBOM 许可证改为 CycloneDX 结构后重复坐标合并丢许可证

- 位置：`src/security/supply-chain.ts` `generateSbom()`。
- 复现（修复前，真实验收）：`acceptance-security` →
  「npm 同坐标重复锁条目合并许可证而非保留首条空值」与「SBOM 合并同 purl 的来源、
  直依赖标记和许可证冲突」失败；重复坐标合并把 `{ license: { name } }` 当旧格式读取，
  得到 `undefined`。
- 期望：CycloneDX 1.5 合法结构 `{ license: { name } }` / `{ expression }`，重复坐标
  合并保留全部许可证并写冲突属性。
- 实际：单条时格式正确，但合并分支仍按 `{ name }` 读取/写回，许可证丢失。
- 修复：新增 `licenseValueOf()` / `licenseEntry()`，兼容新旧格式与 SPDX 表达式；
  合并时统一读写并保留 license-conflict。
- 回归：`C-I-10-simple-license`、`C-I-10-expression`、`C-I-10-merge-duplicate`；
  security 132/132、784 断言通过。

### 非回归项（环境/期望问题，已如实处理）

| 现象 | 证据 | 判定 | 处理 |
| --- | --- | --- | --- |
| p1 首次失败：覆盖场景 `page.screenshot timeout 15000ms`，场景 blocked | `.tmp/p1-rerun.txt` 前次输出；同 run 的 `result.json` 中 `error` 为截图超时 | 浏览器冷启动/负载抖动，非判定逻辑 | 单独重跑 p1 **25/25 通过** |
| p2f 第二次失败：串口首帧 RTT 1166ms > 500ms | `frames[0].rttMs=1166`，后两帧 0ms | 串口桥进程冷启动，时间敏感 | 再次单独重跑 p2f **176/176 通过** |
| p3j 文案断言失败 | 实际报告为「未配置单价（2 次调用未计价），预算 … 无法核对」 | 本轮成本披露文案变更后验收期望过期 | 更新 `scripts/acceptance-p3j.mjs` 后 **56/56 通过** |

## 3. 回归执行证据（真实输出）

| 命令 | 结果 | 关键证据 |
| --- | --- | --- |
| `npm test` | **406/406，fail 0** | 行覆盖 87.13%，`matrix.js` 94.44%，`verdict/engine.js` 100.00% |
| `npm run claims:check` | 通过 | 10 个检测器、0 条绝对声明 |
| `acceptance-runner --check` | 通过 | 5 个分片覆盖 39 个套件 |
| `acceptance-runner --affected .tmp/changed-files.txt` | 选中全部 40 套件（`types/run/config` 属全局文件） | 实际执行 p0 **17/17**；p1 首次因截图超时失败，单独重跑 **25/25** |
| `acceptance-p3d.mjs` | **78/78** | 漂移 watch/alert、审批、审计、MCP 口径 |
| `acceptance-p3e.mjs` | **71/71** | 趋势/报告/CLI/MCP |
| `acceptance-monitor.mjs` | **15/15** | 回归种子合并、Webhook、抑制 |
| `acceptance-p3j.mjs` | **56/56** | 成本 fail-closed、未计价文案、缓存 |
| `acceptance-p2f.mjs` | **176/176** | library / perf / embedded；修复后 protocol-session 通过 |
| `acceptance-security.mjs` | **132/132，784 断言** | 指纹行号稳定、SBOM 许可证、门禁、DAST、MCP |
| `acceptance-p3b.mjs` | **64/64** | Bug 历史/探索/报告 |
| `acceptance-p3l.mjs` | **48/48** | 适配器差异/脱敏/证据 |
| `acceptance-matrix.mjs` | **72/72** | C-E 12 行 + 联合链路 |

组合测试：`test/incremental-combinations.test.ts` 共 10 个顶层、68 个子用例，全部通过：

- C-I-01（9）基线状态 × 漂移状态 → 三态
- C-I-02（12）成本上限 × 未计价 × 已计价成本 → 预算
- C-I-03（5）state_path × 终态取值 → pass/fail/unknown
- C-I-04（4）种子首次/复发 × 出现次数 → 累计
- C-I-05（6）基线 meta 字段 × 合法/畸形
- C-I-06（6）桌面日志大小/边界/文件状态
- C-I-07（8）runId/result 结构 → 路径与结构拒绝
- C-I-08（2）非 HTTP 启动命令就绪/立即退出
- C-I-09（3）指纹行号不变性 × 重复合并 × 包版本身份
- C-I-10（3）SBOM 单许可证 / SPDX 表达式 / 重复坐标合并

## 4. 状态转移与配置/故障注入覆盖

| 状态机/配置 | 已覆盖转移/取值 | 未覆盖 |
| --- | --- | --- |
| 基线漂移 | `ok → watch → alert`；approved+candidate+missing 组合 | 真实跨运行漂移只由 p3d 覆盖，未做长时间 soak |
| 成本预算 | 未配置/上限 × 已计价 under/equal/over × unpriced 0/2 | 多来源成本聚合的极端浮点只由既有单测覆盖 |
| 监控种子 | 首次/复发 × 1/3 次；monitorIds 合并 | 进程级并发写种子未新增注入（既有例外锁测试） |
| 启动命令 | 晚监听、立即退出、HTTP 5xx/超时（既有） | 容器网络模式下的非 HTTP 启动未在本机重跑 |
| 安全指纹/例外 | 行号 10→99 不变、重复合并、SF 包版本区分、fixed 不阻断 | 跨机器哈希与真实扫描器规则库未新增 |
| SBOM 许可证 | 单许可证、SPDX 表达式、同 purl 合并冲突 | 多生态许可证归一化未新增 |
| 基线/运行产物 | meta 各字段畸形、result null/缺字段/缺目录 | 旧版本 schema 迁移未新增 |
| 权限矩阵 | 不适用（无角色/租户）；等价维度为可信根 × 执行入口，沿用 security 套件 | 未新增角色模型 |

## 5. 未覆盖项、剩余风险与签字

| 项 | 原因 | 风险 | 签字 |
| --- | --- | --- | --- |
| 全量 40 个验收套件未一次跑完 | `--affected` 因全局文件选中全部；桌面 UIA、Godot/Unity/Cocos、真实硬件、Docker security 依赖环境，单次全量远超本机窗口 | 中：跨模块交互仍可能漏检 | 未签字 |
| 真实 external 依赖 | 无真实 API key / 设备 / 容器运行时 | 中：仅由历史记录与 mock 覆盖 | 未签字 |
| 串口首帧 500ms 时限 | 本机冷启动实测 1166ms；属夹具时间敏感 | 低：产品会把超时标为 mismatch，不静默通过 | 未签字 |
| p1 MCP 30s 超时 | 负载下首次失败，重跑通过 | 低：CI 已配置重试/独立分片 | 未签字 |
| `acceptance-runner --affected` 全量执行 | 本轮只执行了上表套件 | 中：未运行套件需 CI 分片补齐 | 未签字 |

## 6. 本次变更是否引入新风险

- **引入并已修复的风险**：非 HTTP 启动命令等待时间被缩短为 250ms，导致 embedded
  protocol-session 在设备监听前连接（`ECONNREFUSED`）；安全发现指纹纳入行号使
  行号移动后既有签名例外失效；SBOM 许可证格式改为 CycloneDX 后重复坐标合并丢失
  许可证。三者均已修复并用 C-I-08/C-I-09/C-I-10 + p2f 176/176 + security 132/132
  回归。非 HTTP 启动修复的代价是最多等待 `ready_wait_ms`（默认 5s，可配置），
  属于恢复既有契约，不是新增等待。
- **有意变更的语义**：基线漂移 `alert` 升级 `needs_review`；成本上限 + 未计价
  失败关闭；报告对未计价/预算的文案更明确。三者均有单测（C-I-01/C-I-02）与
  p3d/p3j 验收证据，未改变 pass/needs_review/blocked 之外的输出结构。
- **低风险兼容性**：报告/CLI/MCP 文案变化可能影响外部按精确字符串解析的脚本；
  已在 `README.md`、`docs/acceptance-records.md`、验收脚本同步，未发现仓库内
  其他消费者。
- **未引入**：未新增外部依赖、未改变数据库/持久化 schema、未放宽安全门禁、
  未删除既有测试断言。

## 7. 复现命令

```powershell
$env:PATH = (Resolve-Path .\.tools\node).Path + ';' + $env:PATH
.\.tools\node\npm.cmd run build
.\.tools\node\npm.cmd test
.\.tools\node\npm.cmd run claims:check
.\.tools\node\node.exe scripts\acceptance-runner.mjs --check
.\.tools\node\node.exe scripts\acceptance-p3d.mjs
.\.tools\node\node.exe scripts\acceptance-p3e.mjs
.\.tools\node\node.exe scripts\acceptance-monitor.mjs
.\.tools\node\node.exe scripts\acceptance-p3j.mjs
.\.tools\node\node.exe scripts\acceptance-p2f.mjs
.\.tools\node\node.exe scripts\acceptance-security.mjs
.\.tools\node\node.exe scripts\acceptance-p3b.mjs
.\.tools\node\node.exe scripts\acceptance-p3l.mjs
.\.tools\node\node.exe scripts\acceptance-matrix.mjs
```
