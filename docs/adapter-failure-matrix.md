# 适配器失败矩阵（9 × 6）

- 生成日期：2026-12-14
- 执行环境：Windows 本机，Node v24.22.3（`.tools/node`）
- 证据来源：`test/adapter-contract.test.ts`、`test/contract/adapter-kit.ts`、
  `test/contract/browser-driver.ts`、`test/contract/desktop-driver.ts`
- 复现命令：

  ```powershell
  .\.tools\node\node.exe .\node_modules\typescript\bin\tsc -p tsconfig.test.json
  .\.tools\node\node.exe --test ".tmp/test-build/test/adapter-contract.test.js"
  ```

- 最近一次结果：**9/9 适配器 × 6 类 = 54/54 全部执行并通过，0 个 `not_applicable`**；
  契约文件耗时约 27.5s，其中 desktop 超时用例占约 15.9s（真实宽限计时器），
  cli 取消释放用例预留 2s 等子进程写出 PID。2026-12-15 修复了该用例在高负载下
  因 Node 启动慢于 300ms 而误报 `child.pid` ENOENT 的假失败；同日把 api 契约的
  默认 `timeout_ms` 从 200ms 提高到 1000ms，并在正常/畸形/重试分支显式断言
  `outcome.error`，避免高负载下本地 GET 被 200ms 超时截断后只报
  `undefined !== 200`、掩盖真实错误。
- 2026-12-15 CI 复验（GitHub run #49，`unit (ubuntu-latest)` 失败）：Linux 上暴露两处
  平台差异并已修复——desktop 假助手原来只认 PowerShell 的 `-Out/-Action`，现同时识别
  AT-SPI 的 `--out/--action`；library 取消用例的超时从 300ms 提到 2s，等子进程先写
  PID。修复后在 WSL Ubuntu 上全量 **697 个测试（3 个平台条件跳过）0 失败**，
  Windows 仍 **700/700**。
- 2026-12-16 覆盖率插桩复验：`npm test` 在 `NODE_V8_COVERAGE` 下子进程启动更慢，
  cli 取消用例仍可能在 2s 内来不及写 PID。cli/library 取消用例超时统一从 2s 提到
  5s，等待 PID 从 5s 提到 10s；之后覆盖率门禁通过，全量 **709/709**，行
  **60.83%** / 分支 **75.43%** / 函数 **71.15%**（171 文件，ratchet 通过）。

## 1. 契约矩阵（本地假驱动，不计真实环境）

| 适配器 | 正常 | 超时 | 畸形返回 | 部分失败 | 取消释放 | 重试幂等 |
| --- | --- | --- | --- | --- | --- | --- |
| `web` | PASS：goto/click/screenshot，基线差异 0 | PASS：click 30s 超时，检查项 `not_run` | PASS：`goto` 抛非 `Error` 转可读错误 | PASS：第 2 动作失败，后续截图不执行 | PASS：页面关闭后阻断，仍 `page.close()` | PASS：两次运行一致，差异 0 |
| `game2d` | PASS：同上（fake Page） | PASS：同上 | PASS：同上 | PASS：同上 | PASS：同上 | PASS：同上 |
| `game3d` | PASS：同上（fake Page） | PASS：同上 | PASS：同上 | PASS：同上 | PASS：同上 | PASS：同上 |
| `api` | PASS：GET 200、JSON 解析、证据落盘 | PASS：150ms 超时返回错误，不挂起 | PASS：非法 JSON 保留原文 | PASS：第 2 请求 reset 后停止，检查 `not_run` | PASS：取消后连接关闭，`active=0` | PASS：两次 GET 一致，证据分序号 |
| `cli` | PASS：退出码 0、stdout 采集、证据落盘 | PASS：子进程超时终止，`timed_out` 证据 | PASS：非 JSON 输出原样保留 | PASS：第 2 命令超时后停止 | PASS：超时后子进程退出，无残留 | PASS：重跑无文件变化，幂等可判定 |
| `library` | PASS：退出码 0、JSON 报告解析 | PASS：测试命令超时终止 | PASS：非法报告标 `reportError`，不伪造内容 | PASS：第 2 次缺报告由协议检查判失败 | PASS：超时后测试子进程退出 | PASS：两次运行报告一致，证据分序号 |
| `perf` | PASS：`success` 计数、错误率 0 | PASS：全失败时显式报错 | PASS：连接 reset 保留错误样本 | PASS：`success/failure/errorRate` 可判定 | PASS：到期连接全部释放 | PASS：两次压测独立，各自成证 |
| `embedded` | PASS：TCP 帧往返、状态与 RTT 记录 | PASS：设备不响应时帧 `timeout`、场景阻断 | PASS：非 JSON 响应记 `mismatch` | PASS：首帧成功、次帧超时，两帧证据均保留 | PASS：`session.close()` 后服务端连接关闭 | PASS：握手帧重发响应一致，无状态污染 |
| `desktop` | PASS：初始/click/动作/终态截图，快照与 attempts 落盘、差异 0 | PASS：助手悬挂超过 15s 宽限 → `helper_timeout`，`kill()` 后句柄关闭 | PASS：`--out` 非 JSON → `helper_no_result`，不崩溃且不重试 | PASS：第 2 次点击 `control_not_found`，后续动作不执行 | PASS：初始采集失败即中止，无场景动作、`spawn=settled`、attempts 落盘 | PASS：两次运行一致，第二次差异 0 |

说明：

- 三类浏览器通道（`web` / `game2d` / `game3d`）共用 fake `Page`/`BrowserContext`，
  但配置、适配器入口与场景编译分别走各自通道，不是同一份代码路径。
- `desktop` 走 `Deps.spawn` 注入的假 PowerShell 助手；解析、重试、错误码映射与
  子进程释放仍是生产代码。
- 上表证明的是「错误闭合与资源释放」，不等价于真实浏览器/窗口/设备验收。

## 2. 真实环境执行状态（与上表分开记账）

| 适配器 | 本地真实链路 | CI 常态化 | 结论 |
| --- | --- | --- | --- |
| `web` | 本机 Edge/Chromium 验收与示例站点已跑（见 `docs/acceptance-records.md`） | 未接入 | D-302 未完成 |
| `api` | 本地真实 HTTP 服务与故障注入已跑 | 未接入 | D-303 未完成 |
| `cli` | 本地真实子进程与文件监听已跑 | 未接入 | D-303 未完成 |
| `library` | 本地真实测试命令与报告解析已跑 | 未接入 | D-303 未完成 |
| `perf` | 本地 TCP/HTTP 压测与连接释放已跑 | 未接入 | D-306 未完成 |
| `embedded` | TCP 仿真已跑；串口/CAN/HIL 未跑 | 未接入 | D-306 未完成（beta 计分） |
| `game2d` | 本机 2D 演示站点已跑 | 未接入 | D-305 未完成 |
| `game3d` | 本机 3D 演示站点已跑 | 未接入 | D-305 未完成 |
| `desktop` | 本机 WinForms + Windows UIA 验收 88/88（历史记录，见 `docs/acceptance-records.md` P1 适配器；`scripts/acceptance-desktop-game3d.mjs` 可复跑） | 未接入 | D-304 未完成 |

## 3. 未跑项与原因（零静默）

| 范围 | 状态 | 原因 |
| --- | --- | --- |
| 9 个适配器的 CI 重跑 | 未跑 | 仓库只有 `security.yml`；D-005 分支保护仍待人工配置，D-302–D-306 需 CI runner |
| `game2d`/`game3d` 真实引擎桥（Godot/Unity/Unreal/Cocos） | 未跑 | 无授权引擎构建与工程样例，D-305 保持阻塞 |
| `embedded` 串口/CAN/HIL | 未跑 | 无真实设备；TCP 仿真结果已在契约矩阵内 |
| `desktop` Linux AT-SPI | 未跑 | 本机为 Windows，无法执行 Linux 分支；macOS 明确 unsupported |
| 真实视觉模型 / 真实 VLM 时序评审 | 未跑 | 需要凭据与费用预算，现有验收使用 mock provider |
| `perf` 真实高并发/跨网络压测 | 未跑 | 需要独立压测环境，当前仅本机回环 |

本矩阵只登记「跑过什么、在哪跑、没跑什么、为什么」，不放宽任何门禁；
真实环境结论仍以对应验收套件的通过记录为准。
