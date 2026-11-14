# 火眼 EyeGuard · P0

火眼是一个独立的验收 QA 工具。当前只实现 **P0：确定性基线闭环**——能跑、能断言、能比基线、能阻断、能出报告。

视觉模型交叉投票、AI 自主探索、混沌探索、MCP Server、游戏探针尚未实现，按计划属于 P1/P2。P0 的所有结论只来自确定性检查：

- 页面确定性断言（表达式 + 内置短语）；
- 控制台错误 / 未捕获异常；
- 资源 404 / 网络请求失败；
- 基线像素差异；
- 检查项能否编译。

---

## 1. 快速上手

本目录已带便携 Node（`.tools/node`），不需要另装 Node。

### 1.1 跑演示站点

```bat
.\eyeguard.cmd run demo-site --config examples\demo-site\eyeguard.yaml --scene home
```

首次运行结果固定是 **需复核**：截图已生成，但基线还没被人工批准。

按控制台提示批准基线（把 `<run_id>` 换成上一条输出里的运行 ID）：

```bat
.\eyeguard.cmd approve <run_id> home --config examples\demo-site\eyeguard.yaml
```

再跑一次：

```bat
.\eyeguard.cmd run demo-site --config examples\demo-site\eyeguard.yaml --scene home
```

结果应为 **可发布**，像素差异 0%。报告在 `examples\demo-site\.eyeguard\runs\<run_id>\report.html`。

### 1.2 验证“改颜色能报差异”

把 [styles.css:7](file:///F:/李子涵文件/Qoder_projects/项目审查工具/examples/demo-site/styles.css#L7) 的 `--accent: #2f6f5e;` 改成 `--accent: #b45309;`，再跑一次 `home`。结果会变成 **需复核**，差异约 0.6%（阈值 0.1%），报告里有并排的基线图、当前图、差异图。

### 1.3 验证四条阻断路径

```bat
.\eyeguard.cmd run demo-selftest --config examples\demo-site\eyeguard.selftest.yaml
```

四个场景分别验证：控制台报错、资源 404、无法编译的检查项、unknown 检查项（`allow_unknown: false`）。四个都应为 **阻断**，退出码 2。

### 1.4 一键验收

```bat
.\eyeguard.cmd --version
npm run acceptance
```

（`npm` 需要先执行 `set PATH=%CD%\.tools\node;%PATH%`，或者直接用 `build.cmd` 同款方式手动跑 `node scripts/acceptance-p0.mjs`。）

---

## 2. 命令

| 命令 | 作用 |
| --- | --- |
| `eyeguard init [--dir <dir>] [--force]` | 生成 `eyeguard.yaml` 与 `.eyeguard/` 目录 |
| `eyeguard run <project> [--config <path>] [--scene <name>]` | 跑场景、出三态结论与报告 |
| `eyeguard approve <run_id> <scene> [--force]` | 人工把某次运行的截图批准为新基线 |
| `eyeguard report <run_id>` | 打印运行摘要与报告路径 |
| `eyeguard list` | 列出最近的运行记录 |

退出码：`0` 可发布，`1` 需复核，`2` 阻断或执行错误。`--config` 默认是当前目录的 `eyeguard.yaml`。

---

## 3. 配置（P0 子集）

```yaml
project: my-project          # 项目名
type: web                    # P0 只支持 web
base_url: http://127.0.0.1:5173
start_command: npm run dev   # 可选；运行结束后会自动结束进程树
ready_wait_ms: 5000          # 等待 base_url 可访问
browser: msedge              # msedge（复用本机 Edge）或 chromium
headless: true
viewport: { width: 1280, height: 720 }

baseline:
  dir: .eyeguard/baselines   # 相对配置文件所在目录
  require_approval: true

diff:
  pixel_threshold: 0.001     # 差异像素占比阈值（0.001 = 0.1%）
  pixelmatch_threshold: 0.1  # 单像素颜色容忍度
  ignore_regions:
    - { name: clock, x: 10, y: 10, width: 200, height: 40 }

capture:
  console_errors: true
  network_failures: true
  ignore_network_patterns: ["favicon\\.ico"]
  full_page: false
  stabilize: true            # 截图前禁用动画、等待字体
  timeout_ms: 15000

gate:
  allow_unknown: false       # false：unknown 阻断；true：unknown 降为需复核
  require_all_checks_compiled: true

scenes:
  - name: home
    actions:
      - goto: /
      - wait_ms: 500
      - screenshot: home
      - click: "#cta"        # 支持 click / fill / press / scroll / assert
    checks:
      - type: deterministic
        expr: "document.querySelector('#cta') !== null"
      - type: deterministic
        text: "无控制台 error"   # 内置短语
      - type: deterministic
        text: "无资源 404"       # 内置短语
      - type: subjective
        text: "首页美观"          # 只列入人工项，不参与自动结论
      # - type: vision          # P0 编译为 unknown；allow_unknown=false 时会阻断
      #   text: "主按钮完整可见"
```

内置确定性短语：

- `无控制台 error` / `无控制台报错` / 无未捕获异常；
- `无资源 404` / 无网络失败。

`expr` 在页面上下文中求值，返回真值即通过。注意：它通过页面 `eval` 执行，**配置文件与代码同等可信，不要运行来路不明的配置**；开启 CSP 的站点可能拒绝求值，此时断言会明确失败而不是静默通过。

P0 不支持 `probe` 动作，出现时会编译失败并阻断。

---

## 4. 三态规则

| 结论 | 触发条件 |
| --- | --- |
| **可发布** | 确定性检查全过；无控制台/网络错误；基线已批准；差异未超阈值；无 unknown/uncompiled；运行未出错 |
| **需复核** | 首次运行的候选基线；差异超阈值；基线分辨率不一致或缺少 meta；未采集截图；`allow_unknown: true` 时的 unknown |
| **阻断** | 确定性断言失败；控制台错误/未捕获异常；网络失败/4xx/5xx；存在 uncompiled 检查项；`allow_unknown: false` 时的 unknown；场景执行失败 |

`subjective` 主观项永远列为「人工」，不参与自动通过，也不单独阻断。

---

## 5. 基线治理

- 首次运行只生成候选基线，必须人工 `approve`；
- `approve` 在场景为「阻断」时会拒绝，`--force` 才可覆盖；
- 旧基线自动归档到 `history/`，每次批准写入 `approvals.jsonl`；
- `meta.json` 记录批准人、时间、来源运行、视口、sha256；
- 视口变化会判为基线不一致（需复核），不会拿不同尺寸的图硬比；
- 基线按 `项目/场景/视口` 组织，`baseline.dir` 相对配置文件目录。

---

## 6. 采集与差异

- 控制台 `error`、页面未捕获异常、HTTP 4xx/5xx、请求失败；
- 支持 `ignore_network_patterns` 正则忽略；
- 截图前注入样式禁用动画/过渡/光标，并等待字体与两帧渲染；
- 像素差异基于 pixelmatch；忽略区域不参与分母与差异计数；
- 每次比对都生成 `diff.png`（红色高亮差异像素）；
- 尺寸不一致不硬算，结论进「需复核」。

---

## 7. 产物结构

```
<配置目录>/.eyeguard/
  runs/<run_id>/
    config.snapshot.yaml
    result.json
    report.md
    report.html
    logs/start-command.log
    scenes/<scene>/
      current.png
      baseline.png      # 有基线时
      diff.png          # 有基线时
```

`result.json` 包含：运行 ID、项目、三态结论、逐场景结论、检查项结果、采集结果、差异统计、基线状态、动作序列、证据路径、环境信息。HTML 报告提供三图并排与检查明细。

---

## 8. P0 验收记录（2026-11-14）

执行 `node scripts/acceptance-p0.mjs`，结果 **17/17 通过**：

| # | 验收项 | 结果 |
| --- | --- | --- |
| 1 | `init` 生成配置 | 通过 |
| 2 | `init` 不覆盖已有配置 | 通过 |
| 3 | `init --force` 覆盖 | 通过 |
| 4 | 首次运行生成候选基线（需复核） | 通过 |
| 5 | `approve` 人工批准基线 | 通过 |
| 6 | 页面无变化不误报（差异 0，可发布） | 通过 |
| 7 | 结果包含基线/当前/差异三图 | 通过 |
| 8 | HTML/Markdown/result.json 齐全 | 通过 |
| 9 | 修改颜色后差异超阈值（需复核，0.596%） | 通过 |
| 10 | 控制台报错能阻断 | 通过 |
| 11 | 资源 404 能阻断 | 通过 |
| 12 | uncompiled 检查项能阻断 | 通过 |
| 13 | `allow_unknown=false` 时 unknown 阻断 | 通过 |
| 14 | `list` 列出运行记录 | 通过 |
| 15 | `report` 查看摘要与路径 | 通过 |
| 16 | 忽略区域生效（0.04 → 0） | 通过 |
| 17 | 运行结束回收服务、释放端口 | 通过 |

补充验证：对「阻断」场景执行 `approve` 会被拒绝（退出码 2）。

---

## 9. 已知限制（P0）

- **没有视觉判断**：`type: vision` 不执行；`allow_unknown: false` 时直接阻断。审美、布局、缺肢、穿模要到 P1/P2。
- **只支持 Web**：桌面窗口、2D/3D 游戏、ffmpeg 录屏、引擎探针尚未实现。
- **没有 MCP / 自主探索 / 混沌探索 / 风险预算 / 覆盖率门禁**，这些是 P1/P2。
- **`expr` 依赖页面 eval**：严格 CSP 的站点会失败（会报错，不会假通过）。
- **截图稳定性**依赖固定视口、禁用动画；强动态页面需要配置忽略区域。
- **基线只按视口区分**，尚未按平台/主题分基线。
- **本机依赖 Edge**。若要用 Chromium，需要 `npx playwright install chromium` 并把 `browser` 改为 `chromium`。
- **便携 Node 与依赖不随 git 走**：换机器需要安装 Node 20+ 并 `npm install`，或把 `.tools/` 与 `node_modules/` 一起拷走。
- **不承诺零人工**：可发布才自动放行；需复核必须看证据；主观项永远需要人。

## 10. 可信边界

P0 能做到：确定性回归高置信、控制台/网络/资源错误可阻断、基线差异可追踪、报告可定位证据。

P0 不能做到：替代人工审美终审；判断视觉缺陷；自主探索界面；验证游戏场景；在规格写错时给出正确结论；保证截图在任意动态页面上零误报。

使用原则：**「可发布」才允许自动放行；「需复核」必须人工看证据；「阻断」必须先修复。**

---

## 11. 开发

```
src/
  cli/            命令入口（薄层）
  config/         YAML 加载、校验、init 模板
  checks/         检查项编译器（deterministic / vision / subjective / uncompiled）
  assertions/     确定性断言执行
  capture/        控制台、页面异常、网络采集
  runner/         场景动作、启动命令与回收
  diff/           pixelmatch 与忽略区域
  baseline/       基线存储、批准、历史与审批日志
  verdict/        三态结论引擎
  report/         Markdown / HTML / 控制台摘要
  run.ts          编排与产物落盘
scripts/
  acceptance-p0.mjs
examples/demo-site/
  server.mjs      静态服务
  eyeguard.yaml   正常演示配置
  eyeguard.selftest.yaml  阻断路径演示
```

构建：`.\build.cmd`（或把 `.tools/node` 加入 PATH 后 `npm run build`）。

下一步 P1：视觉提供商适配器、vision 检查执行与多模型投票、风险预算、覆盖率门禁、result.json 扩展、MCP Server、调用缓存与成本统计。
