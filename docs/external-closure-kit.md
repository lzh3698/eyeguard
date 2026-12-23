# 外部收口套件（D-302 / D-305 / D-601 / D-603 / OPT-G3）

本文件只提供**可执行的收口步骤与记录模板**，不替代真实环境、真人或责任人签字。
任何一项未取得真实证据前，不得在 `docs/depth-backlog.md` 勾选、不得修改
`docs/waivers.md` 为非阻塞结论。所有命令在本仓库根目录执行；Windows 下如 `npm`
不在 PATH，先执行 `set PATH=%CD%\.tools\node;%PATH%`（PowerShell 用
`$env:Path = "$PWD\.tools\node;$env:Path"`）。

## 1. D-302 Web 真环境（缺正式签字 / 双 provider 可用性）

当前状态：mock 视觉与 p2c 已在 Windows CI 实跑；真实免费视觉 2026-12-23 复跑
仍为 3/5、9/11（详见 `docs/acceptance-records.md`），仅单路 provider 可用。

收口步骤：

1. 在具备可用双路免费视觉 provider 的机器上设置 `ZHIPU_API_KEY`、
   `OPENROUTER_API_KEY`（API Key 只从环境读取，不写入配置、报告或提交）。
2. 执行：
   ```bash
   node scripts/acceptance-free-vision-real.mjs
   ```
   要求退出码 0、不重复用例 5/5、断言 19/19，并记录新生成的
   `.tmp/free-vision-real-acceptance-*/verification.json`。
3. 由项目负责人/验收责任人对以下内容做正式签字（记录签字人、角色、日期、证据路径）：
   - 真实模型供应商、模型名、测试时间与可用性；
   - 双 provider 交叉门禁结果与失败边界（上游 429/503、超时、非法 JSON 如何如实失败）；
   - 是否接受真实模型不进 GPU/托管 CI 的现状。
4. 把签字记录追加到 `docs/acceptance-records.md`，再勾选
   `docs/depth-backlog.md` 的 D-302，并在 `docs/waivers.md` 的 W-003/W-006 同步说明。

禁止：用单 provider 结果冒充双 provider 通过；把 `.tmp` 历史 5/5 当作当前复跑；
用 mock 视觉结果替代真实模型签字。

## 2. D-305 游戏适配器（仅 Unreal 与托管 CI 未闭环）

当前状态：Godot 4.7.2、Cocos Creator 3.8.8、Unity 2022.3.62f3c1 本机真实引擎专项
均通过（见 `docs/acceptance-records.md` 2026-12-23 复跑）；Unreal 因缺官方引擎阻塞。

收口步骤：

1. 在有官方 Unreal Engine 5.6 与 UnrealBuildTool 的机器上设置
   `UNREAL_ENGINE_ROOT`（或使用默认安装路径），执行：
   ```bash
   node scripts/acceptance-unreal-real.mjs
   ```
   要求真实编译与原生端点/页面探针通过（不能只通过工程结构用例），记录
   `.tmp/unreal-real-acceptance-*/verification.json`。
2. 复跑 Godot / Cocos / Unity 并保存新证据；若需托管 CI 覆盖，需自托管 runner
   并具备对应引擎、Unity 授权与授权缓存，不能把本机结果写成托管 CI 结果。
3. 在 `docs/acceptance-records.md` 记录三个通过项与 Unreal 结果、证据路径、命令；
   只有 Unreal 真实通过且范围声明清晰后才勾选 D-305。

## 3. D-601 新人 30 分钟复现（需要 2 名未看过代码的真人）

当前状态：未开始，AI 不能冒充新人（既有 D-602 是无上下文 AI 盲审，仅作参考）。

准备与执行：

1. 给每位参与者只提供 `README.md` + 仓库访问方式，不额外讲解实现。
2. 请参与者在 30 分钟内按 README 快速上手（至少跑通 1.1 演示站点与 1.2/1.3 验证），
   不代操作，只观察并记录卡点。
3. 每位参与者提交至少 1 个问题（理解、文档、易用性或缺陷均可）。
4. 记录模板（复制到 `docs/acceptance-records.md` 或独立记录文件，不要编造）：

   | 字段 | 参与者 A | 参与者 B |
   | --- | --- | --- |
   | 日期 | | |
   | 匿名标识（不使用真实姓名也可） | | |
   | 此前是否看过该仓库（必须为否） | | |
   | 是否 30 分钟内跑通 demo | | |
   | 耗时（分钟） | | |
   | 卡点（步骤/报错/文档位置） | | |
   | 提出的至少 1 个问题 | | |
   | 证据（终端日志/截图路径，不含密钥） | | |

5. 两名参与者均完成且有记录后，在 `docs/depth-backlog.md` 勾选 D-601，
   更新 `docs/waivers.md` W-008 状态与 `docs/acceptance-records.md`。

## 4. D-603 真实用户真实项目试用（至少 1 个非示例项目）

当前状态：未开始，需要真实用户/真实项目，不能由示例项目或 AI 自查替代。

准备与执行：

1. 选择至少 1 个**非 `examples/` 示例**的真实项目，确认授权后可运行 EyeGuard。
2. 在目标项目生成配置并执行一次真实门禁检查（按项目类型选择 web/api/cli/desktop/
   game 等适配器；真实模型或外部系统按需配置）。示例命令：
   ```bash
   eyeguard init <项目目录>
   eyeguard run <场景名> --config <项目目录>/eyeguard.yaml
   ```
   真实执行时记录运行目录 `.eyguard/runs/<runId>/result.json`、`report.md`/
   `report.html` 与 `triage.json` 路径。
3. 由真实用户/项目维护者人工复核结果，记录模板：

   | 字段 | 内容 |
   | --- | --- |
   | 项目名称/版本/仓库地址（可脱敏） | |
   | 用户/维护者角色（真实参与，不代填） | |
   | 日期与 EyeGuard 版本/提交 | |
   | 适配器与场景范围 | |
   | 运行命令、runId 与产物路径 | |
   | 报告问题总数 / pass / needs_review / blocked | |
   | 人工确认真实缺陷数 | |
   | 误报数（报告有问题但人工判非缺陷） | |
   | 漏报数（人工发现但报告未指出）与如何发现 | |
   | 人工复核率（人工复核场景/问题数 ÷ 总数） | |
   | 主要卡点与改进项 | |

4. 至少 1 个非示例项目、真实用户参与、误报/漏报/人工复核率有记录后，才在
   `docs/depth-backlog.md` 勾选 D-603，并同步 W-008 与 `docs/acceptance-records.md`。

## 5. OPT-G3 不可消除项人工签署（需要真实责任人）

当前状态：工程机制已完成；仓库自带台账 `docs/irreducible-items.json` 无真实签署，
`governance-status` 在真实项目上应退出 1。验收里的“张三”只发生在 `.tmp` 临时项目。

真实责任人按目标项目逐项签署（签署人、角色、到期时间必须是真实信息；不要提交
本地密钥文件 `.eyguard/governance/**` 或签署记录）：

| 台账 ID | 残余风险 | 责任角色 | 建议签署命令（在目标项目执行） |
| --- | --- | --- | --- |
| `unknown-vulnerabilities` | 未知漏洞 / 零日 | 安全负责人 | `eyeguard governance-sign unknown-vulnerabilities --by <真实签署人> --role 安全负责人 --expires <真实到期日期>` |
| `subjective-aesthetics` | 主观审美 / 品牌标准 | 产品/品牌负责人 | `eyeguard governance-sign subjective-aesthetics --by <真实签署人> --role 产品/品牌负责人 --expires <真实到期日期>` |
| `unformalized-business-semantics` | 未形式化业务语义 | 业务负责人 | `eyeguard governance-sign unformalized-business-semantics --by <真实签署人> --role 业务负责人 --expires <真实到期日期>` |
| `absolute-proof` | 零缺陷 / 万无一失的证明 | 质量负责人 | `eyeguard governance-sign absolute-proof --by <真实签署人> --role 质量负责人 --expires <真实到期日期>` |
| `production-capacity` | 真实生产容量 | 运维/容量负责人 | `eyeguard governance-sign production-capacity --by <真实签署人> --role 运维/容量负责人 --expires <真实到期日期>` |

收口验证：

```bash
eyeguard governance-status --config <目标项目 eyeguard.yaml>
```

五项均为 `valid` 且退出码 0 后，记录执行日期、目标项目、命令与输出摘要到
`docs/acceptance-records.md`，并在 `docs/optimization-backlog.md` OPT-G3 备注真实签署
已完成；**不要把签署记录或本地密钥提交到仓库，也不要用占位签名冒充完成**。

## 6. 其它已登记的外部阻塞项（解锁条件）

| 项目 | 命令 / 验证 | 解锁条件 | 当前证据 |
| --- | --- | --- | --- |
| 真实串口 / CAN / HIL 硬件 | `node scripts/acceptance-hardware-real.mjs`、`npm run acceptance:p3a` 真实 HIL 部分 | 接入真实 USB 串口/CAN 设备/调试探针/HIL 台架并落盘真实时序证据 | `.tmp/hardware-real-acceptance-UpqqBv/verification.json`（2026-12-23，1/4 通过、3 阻塞） |
| Unreal 官方引擎 | `node scripts/acceptance-unreal-real.mjs` | 安装官方 UE 5.6 + UnrealBuildTool 并真实编译联调 | `.tmp/unreal-real-acceptance-Z2eF1i/verification.json`（2026-12-23，阻塞） |
| Windows WGC 60fps | 见 `docs/optimization-backlog.md` OPT-L4-2 | 安装 .NET SDK / Windows SDK / MSVC 并实现 WGC 采集 | 当前机无 `dotnet`/MSBuild/`cl`，仍用 PrintWindow 约 15fps |
| macOS AXUIElement | `docs/optimization-backlog.md` OPT-L4-2 | macOS 真机与辅助功能权限 | 明确 unsupported |
| Linux Wayland 原生无障碍树 | `docs/optimization-backlog.md` OPT-L4-2 | Wayland 会话真实环境验证 | 仅验证 X11 + AT-SPI（WSL `EyeGuard-Container`，2026-12-23 11/11） |
| 真实视觉双 provider | `node scripts/acceptance-free-vision-real.mjs` | 两路免费视觉同时可用（或按 D-302 签字的等效验收） | 2026-12-23 最新 3/5、9/11 |

台账规则仍以 `docs/waivers.md` 为准：豁免不等于通过，未取得真实证据前不勾选、
不对外宣称完成。
