// 内置配置模板（standard / release 两种 profile）。
import type {
  GateProfile,
} from '../types.js';
import { RELEASE_REQUIRED_SCANNERS, RELEASE_EXTERNAL_SCANNER_PRESETS } from './security.js';
import { stringify as stringifyYaml } from 'yaml';

export const CONFIG_TEMPLATE = `# 火眼 EyeGuard 配置（统一门禁内核 + Web/API/CLI/Desktop/游戏/库/性能/嵌入式适配器）
# 运行：eyeguard run <project> --config <本文件>
# 探索：eyeguard explore <project> --config <本文件> --budget 10m --max-steps 30
# 混沌：eyeguard explore <project> --config <本文件> --chaos
# 适配器：eyeguard adapters 查看能力、可靠性与人工介入点
project: my-project
profile: standard           # standard 保持辅助审查默认；release 强制安全、覆盖与零风险预算
type: web                # web | api | cli | desktop | game2d（game-2d）| game3d（game-3d）| library | perf | embedded
base_url: http://127.0.0.1:5173
# start_command: npm run dev
ready_wait_ms: 5000
browser: msedge          # msedge（复用本机 Edge，无需下载）或 chromium
headless: true
viewport:
  width: 1280
  height: 720

baseline:
  dir: .eyeguard/baselines
  require_approval: true
  drift_alert_runs: 3

diff:
  pixel_threshold: 0.001      # 差异像素占比超过此值 -> 需复核（0.001 = 0.1%）
  pixelmatch_threshold: 0.1   # 单像素颜色容忍度
  ignore_regions: []          # 例：{ x: 0, y: 0, width: 200, height: 40, name: 动态区 }

capture:
  console_errors: true
  network_failures: true
  ignore_network_patterns: [] # 例："favicon\\\\.ico"
  full_page: false
  stabilize: true             # 截图前禁用动画、等待字体
  timeout_ms: 15000

record:
  video: false                # 场景录屏（WebM）；需 ffmpeg（Playwright 自带或系统 PATH）
  keyframes: 3                # 每个场景从录屏均匀抽取的关键帧数量（0 = 不抽）
  # ffmpeg_path: C:\\ffmpeg\\bin\\ffmpeg.exe
  desktop:                    # 桌面录屏参数（P5-7）
    interval_ms: 66           # 采集间隔（16~2000ms；66≈15fps，实际受窗口大小/机器负载影响）
    max_frames: 1800          # 最大帧数（2~36000；超出保留视频并警告）
    max_duration_ms: 120000   # 最长录制时长（1000~1800000ms；超出保留视频并警告）

temporal:
  frame_count: 8              # frames 动作默认采样帧数（2~10；P5-5 起 4→8）
  interval_ms: 150            # frames 动作默认采样间隔（P5-5 起 250→150，默认覆盖约 1 秒）
  change_threshold: 0.45      # 相邻帧整屏变化像素占比超过此值记为突变；低于此值但 4x4 单区 >=50% 记局部突变
  vlm_advisory: false         # 时序异常拼图交给视觉模型做观察建议（默认关闭；仅参考，不改判定/投票/退出码）
  timeline:                   # timeline 动作的块级时序检测参数（微闪/抖动/卡顿）
    mode: raf                 # raf | step | screencast（screencast 走 CDP 合成器帧）
    fps: 60                   # 24~240
    duration_ms: 3000         # 200~120000
    block_cols: 10            # 采样网格列数（2~64）
    block_rows: 6             # 采样网格行数（2~64）
    selector: canvas          # 被采样的画布元素
    region: { x: 0, y: 0, w: 1, h: 1 }  # 画布内归一化区域
    channels: luma            # luma 只采亮度 | luma_chroma 追加 Cb/Cr 色度（检测等亮度色闪）
    max_width: 960            # screencast 截帧宽度上限（320~1920，按视口宽取小；越大解码成本越高）
    flicker_min_hz: 3         # 闪烁频率下限
    flicker_max_hz: 50        # 闪烁频率上限
    flicker_min_amplitude: 4  # 块亮度峰峰值下限（0~255）
    flicker_min_cycles: 2     # 至少几个明暗循环才算闪烁
    jitter_std: 4             # 非周期亮度抖动的标准差下限
    motion_filter: true       # 过滤全局同向变化与运动传播候选（false 回退原行为）
    adaptive_threshold: false # 噪声自适应门限：按运行内噪声底抬高有效幅度/抖动门限（k=3，只看升不看降）
    sub_block: false          # 亚块灵敏度：追加 2× 子网格块内 min/max，抓块均值稳定的局部闪烁（raf/step 页面采样 / screencast 解码同口径）
    sub_block_min_amplitude: 8 # 子块极值时序峰峰值下限（0~255，独立于块门限）
    drift_min_delta: 10       # 1 秒窗内累计亮度变化下限（≥此值判缓慢漂移，声明检出线 12/秒）
    drift_min_r2: 0.6         # 漂移线性拟合 R² 下限（单调性门槛）
    drift_scope: local        # local 只报局部漂移（全局慢变按场景过渡过滤）| all 全局也报

security:                     # 默认关闭；扫描通过不代表没有漏洞
  enabled: false
  mode: audit                 # audit 至少需复核；enforce 可对阻断级发现直接阻断
  fail_closed: true           # enforce 下扫描错误或必需扫描缺失即阻断
  block_severities: [critical, high]
  review_severities: [medium]
  required_scanners: [secrets, sast, dependencies, sbom, licenses]
  exceptions_path: .eyeguard/security-exceptions.json
  redact_evidence: true
  sandbox:
    mode: docker              # docker | podman | host；host 必须显式授权
    image: node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5
    allow_host_execution: false
    network: none
    memory_mb: 1024
    cpus: 1
    pids_limit: 128
    user: "65534:65534"
  authorization:             # DAST/模糊测试必须显式授权，仅允许列名主机
    enabled: false
    reference:               # 例：变更单号或测试授权编号，不要写密钥
    allowed_hosts: [127.0.0.1]
    allow_production: false
    max_requests: 200
    rate_per_second: 5
  dast:
    enabled: false
    active: false            # 主动 canary 测试；开启前确认目标可写操作安全
    protected_paths: []
    identities: []
    objects: []
    fuzz:
      enabled: false
      method: POST
      path: /
      max_requests: 40

engine:                       # 引擎探针：游戏必须有探针，Web 页面可不配
  kind: custom                # unity/unreal/godot/cocos/three/phaser/pixi/custom；可用 eyeguard engines 查看桥包
  # probe_expr: "window.__EYEGUARD_PROBE__"        # 页面内取快照（对象或返回对象的函数）
  # probe_endpoint: http://127.0.0.1:5203/probe    # 原生引擎 HTTP 探针（二选一，端点优先；unreal 仅支持端点）
  probe_timeout_ms: 2000

game:
  dimension: 2d               # game3d 固定为 3d；其余类型为 2d
  probe_checks: []            # 全局探针断言，如 "player.visible === true"
  traversal:                  # 2D 瓦片游历 / 3D 导航网格游历
    step_timeout_ms: 1200     # 每次移动后等待角色到达的时间（3D 默认 4000）
    keys: { up: ArrowUp, down: ArrowDown, left: ArrowLeft, right: ArrowRight }
                              # 3D 默认 KeyW/KeyS/KeyA/KeyD；up=-z、down=+z、left=-x、right=+x
    # navmesh:                # 仅 3D：探针需暴露 navmesh.nodes 与 navmesh.edges
    #   corridor_width: 1.5   # 导航网格通道宽度（偏离检测阈值）
    #   arrive_radius: 0.35   # 到达节点的距离容差
    #   fall_threshold: 2     # 低于地面多少判定掉出地图
    script_paths: []          # 2D 例：{ name: main-route, waypoints: [[1,1],[5,1],[5,4]] }
                              # 3D 例：{ name: main-route, nodes: [spawn, hall, far] }

# 桌面适配器（type: desktop）：
# desktop:
#   window_title: "记事本"      # 窗口标题正则；与 process_name 至少一项
#   process_name: notepad       # 进程名（不含 .exe），用于崩溃与响应检测
#   logs: [demo.log]            # 相对配置文件目录的日志文件，供 logText()/logHasError() 断言
#   timeout_ms: 8000            # 等待窗口出现的超时
#   retries: 1                  # 助手尝试次数（0-3）；只读动作总是可重试，点击/输入仅在窗口或控件未找到时重试
#   retry_backoff_ms: 400       # 两次尝试之间的等待（0-5000）
#   control_timeout_ms: 2000    # 等待控件出现的时间（200-15000），用于晚加载的控件

# 库适配器（type: library）：
# library:
#   test_command: npm test
#   report_path: report.json    # 相对 cwd 的 JSON 报告；缺失/非法 JSON 自动判失败
#   cwd: .
#   env: {}
#   timeout_ms: 120000
#   安全容器下 /workspace 只读：命令必须把报告写到 $EYEGUARD_LIBRARY_REPORT_PATH（/output/...）

# 性能适配器（type: perf）：
# perf:
#   isolated: true              # 必须显式标记隔离环境，否则结论最高只到需复核
#   transport: http             # http（默认）| websocket | mqtt | grpc
#   duration_ms: 5000
#   concurrency: 5
#   warmup_ms: 500
#   method: GET                 # websocket=GET、mqtt=PUBLISH、grpc=POST，其余走 HTTP 方法
#   path: /
#   headers: {}
#   metrics_path: /metrics      # 可选：压测后读取 JSON 指标端点（走 http(s)）
#   max_samples: 2000
#   allow_on_production: false  # 非本机 base_url 默认拒绝压测
#   websocket:                  # 仅 transport: websocket；配置在其他传输下会被拒绝
#     message: '{"ping":1}'     # 可选：握手后发送一条文本消息
#     expect_reply: true        # 默认：有 message 时为 true，否则 false（只测握手）
#     reply_timeout_ms: 3000    # 等待首条回复的超时，默认同 timeout_ms
#   mqtt:                       # 仅 transport: mqtt；每条采样独立 CONNECT→PUBLISH→DISCONNECT
#     topic: eyeguard/load
#     message: ping
#     qos: 0                    # 0（不等回执）| 1（等待 PUBACK）
#     client_id_prefix: eyeguard
#     # username / password / port / tls
#   grpc:                       # 仅 transport: grpc；需要本地 .proto，单连接一元调用
#     proto: hello.proto        # 相对配置文件目录
#     service: demo.Greeter     # 完整服务名
#     method: SayHello          # 方法名（不支持流式）
#     request: { name: eyeguard }
#     # port / tls / authority
#   baseline:                   # 可选：性能基线治理，默认关闭
#     enabled: false            # true 时缺基线/回退/环境不一致会降到需复核
#     tolerance_pct: 20         # p95/p99 允许上浮百分比
#     min_delta_ms: 10          # 允许的小幅波动（同时满足超容差才判回退）

# 嵌入式适配器（type: embedded）：
# embedded:
#   mode: simulation            # simulation（TCP/串口桥接仿真）| hil（硬件在环）| log（纯日志，只进需复核）
#   transport: tcp              # tcp | serial（serial 需 embedded.serial 桥接进程）
#   host: 127.0.0.1
#   port: 5300
#   # transport: serial 时改为：
#   # serial:
#   #   bridge_command: node
#   #   bridge_args: [serial-bridge.mjs]
#   #   device: COM3            # 仅作为环境变量传给桥接进程，EyeGuard 不直接打开串口
#   #   baud_rate: 115200
#   timeout_ms: 1500
#   logs: [device.log]          # 可选：设备日志，供 logText 断言
#   max_log_bytes: 262144
#   hil:                        # mode: hil 时必填；夹具提供 POST /power 与 POST /firmware
#     control_url: http://127.0.0.1:5212
#     token: my-token           # 可选：Bearer Token
#     timeout_ms: 15000

gate:
  allow_unknown: false        # 视觉引擎未执行等无法评估的 unknown：false 阻断，true 降为需复核
  require_all_checks_compiled: true
  # 风险预算省略 = 不熔断；显式写 0 表示零容忍
  # risk_budget:
  #   max_deterministic_failures: 0
  #   max_unknown: 0
  #   max_visual_conflicts: 0
  #   max_cost_usd: 0.5         # 模型成本上限；超限或存在未计价调用时直接阻断
  coverage: {}                # required_scenes / required_check_types / required_states

vision:
  enabled: false              # 设为 true 时必须配置至少两个 provider
  only_on_diff: true          # 仅当像素差异超阈值或多模型无基线时调用视觉模型
  require_agreement: true     # 多模型必须一致；失败/冲突进需复核
  cache:
    enabled: true
    max_entries: 1000         # 缓存目录最多保留的条目数，超出按最久未修改清理
    dir: .eyeguard/cache/vision
  providers: []
  # providers:
  #   - name: provider-a
  #     kind: openai-compatible
  #     model: openai/gpt-4o-mini
  #     base_url: https://openrouter.ai/api/v1
  #     api_key_env: OPENROUTER_API_KEY
  #     timeout_ms: 60000
  #     max_tokens: 1200
  #     temperature: 0
  #   - name: provider-b
  #     kind: openai-compatible
  #     model: your-second-vision-model
  #     base_url: https://your-endpoint/v1
  #     api_key_env: VISION_API_KEY_B

critic:
  enabled: false              # 界面评审；最多只把场景升级为需复核，不阻断
  providers: []               # 省略 = 使用 vision.providers 全部；至少两个
  require_agreement: true     # 可用模型不足两个时只算规则层
  design_rules:
    contrast_min: 4.5         # WCAG AA 对比度下限
    min_spacing_px: 8         # 相邻交互元素最小间距
    disallow_overlap: true
    disallow_overflow: true

consensus:
  enabled: false              # 多检测器共识（OPT-L2-4）；默认关闭，不改变既有判定
  on_conflict: needs_review   # 检测器结论冲突：needs_review（默认）或 blocked
  groups: []
  # groups:
  #   - id: checkout-total
  #     description: 购物车总额展示与计算
  #     detectors:            # 2~8 个检测器；跨检测器投票至少两个
  #       - scene: checkout
  #         check: c2         # 场景检查项 id（c1..cN = checks 顺序，a1.. = assert 动作，tpl-* = 模板）
  #       - scene: checkout
  #         critic: true      # 该场景的界面评审结论
  #       - security: semantics.eval   # 安全发现的 ruleId 或 fingerprint（运行级）
  # 语义：全部检测器通过才算通过；任一失败即失败；缺证据/未知不通过，绝不多数表决放行

spec:
  enabled: false              # L3-3 验证规则一次性审批；默认关闭，不改变既有判定
  dir: .eyeguard/specs        # 相对配置目录；存放审批快照、审批日志与本地签名密钥
  key_env: EYEGUARD_SPEC_KEY  # 环境变量名；未设置（或少于 32 字节）时自动生成本地密钥文件

review_exceptions:
  enabled: false              # L3-4 签名例外；默认关闭，不改变既有判定
  auto_close: true            # 覆盖某复核单元全部 needs_review 原因时自动改为可发布
  path: .eyeguard/review-exceptions.json
  key_env: EYEGUARD_REVIEW_EXCEPTION_KEY

review_coverage:
  enabled: false              # E-001 审查范围矩阵；默认关闭，不改变既有判定
  template: true              # 默认叠加对应项目类型的内置审查清单模板；false 仅用 requirements
  on_gap: blocked             # blocked（默认）或 needs_review
  require_spec_approval: false # E-002 独立强制开关：true 时未通过 spec-approve 的模板/导入/候选自动生成项不得生效（不依赖 spec.enabled）
  sources: []                 # 可选需求来源文件（format: gherkin / openapi / protobuf / state_machine / markdown / sql）
  # candidates_path: candidates.yaml # 可选：模型候选断言/需求文件（配置目录内 JSON/YAML，确定性校验器复核）
  # candidates: []            # 可选：内联模型候选（结构/场景/检查项/断言语法不合规项被拒绝且不生效）
  # sources:
  #   - format: gherkin
  #     path: features/login.feature
  #   - format: openapi           # swagger 视同 openapi
  #     path: openapi.yaml
  #   - format: protobuf          # proto 视同 protobuf
  #     path: proto/service.proto
  #   - format: state_machine
  #     path: state-machine.yaml
  #   - format: markdown          # prd / acceptance 视同 markdown；解析带编号标题与 - [ ] 检查项
  #     path: docs/PRD.md
  #   - format: sql               # schema / database-schema 视同 sql；解析 CREATE TABLE
  #     path: schema.sql
  # 内置模板项 id：TPL-WEB-* / TPL-API-* / TPL-CLI-* / TPL-DESKTOP-* / TPL-GAME2D-* / TPL-GAME3D-* / TPL-LIBRARY-* / TPL-PERF-* / TPL-EMBEDDED-*
  # 用户 requirements 同 id 覆盖模板项，额外 id 追加；模板项也可覆盖为 not_applicable 并写明理由
  requirements: []
  # requirements:             # 每个审查项必须绑定实际执行的检查证据，或显式标记不适用
  #   - id: REQ-HOME
  #     description: 首页导航与主按钮可用
  #     category: functional
  #     source: docs/PRD.md#首页          # 可选：需求来源（PRD/OpenAPI/验收标准等）
  #     paths: ["src/pages/home/**"]       # 可选：E-003 变更影响 glob（相对配置目录）
  #     scenes: [home]
  #     check_types: [deterministic]
  #     checks: ["页面存在主标题"]
  #     not_applicable: false
  #     # not_applicable: true
  #     # not_applicable_reason: 纯审美判断不纳入自动化

explorer:
  enabled: false              # 开启后可以不写 scenes，直接用 eyeguard explore
  goal: 探索页面主要交互，发现死按钮、交互异常与界面缺陷
  strategy: state-machine
  allow_combinations: true    # 启用 Composer 组合动作（快速重复、开合切换）；默认关闭
  record_video: false         # 探索过程录屏（WebM）；需 ffmpeg
  settle_ms: 600              # 每步动作后的稳定等待
  max_elements: 40            # 每次快照最多喂给决策模型的元素数
  verify_repro: true          # 发现异常后在新页面重放并贪心最小化步骤
  invariant_checks:
    - no_horizontal_overflow  # 页面不出现横向溢出
    # - "expr:document.querySelectorAll('img').length === [...document.images].filter(i => i.complete).length"
  budget:
    max_steps: 30
    max_minutes: 10
    max_tokens: 200000
  chaos:                      # 混沌探索，默认关闭；需 explorer.provider
    enabled: false
    strategies:               # mutation / chaos_mode / seam_probe / llm_hypothesis
      - mutation
      - chaos_mode
      - seam_probe
      - llm_hypothesis
    max_hypotheses: 2
    allow_on_production: false # 非本机 base_url 默认拒绝运行混沌探索
    budget:
      max_steps: 20
      max_minutes: 3
      max_tokens: 60000
  strategy_migration:         # 跨项目探索策略迁移（P3-G），默认关闭；档案总是自动记录
    enabled: false
    max_sources: 3            # 最多参考多少个其它项目的档案（1~5）
    max_hints: 6              # 最多注入多少条迁移提示（0~10）
  # provider:                 # 决策模型（OpenAI 兼容，需具备视觉能力）
  #   name: explorer-planner
  #   kind: openai-compatible
  #   model: openai/gpt-4o-mini
  #   base_url: https://openrouter.ai/api/v1
  #   api_key_env: OPENROUTER_API_KEY
  #   timeout_ms: 60000
  #   max_tokens: 1200
  #   temperature: 0

causal:                        # 跨系统因果假设（P3-C），默认关闭
  enabled: false
  max_hypotheses: 5            # 每次运行最多保留的假设数
  max_evidence: 60             # 喂给模型的证据条目上限
  # provider:                 # 因果假设模型（OpenAI 兼容；与 explorer.provider 独立）
  #   name: causal-hypothesis
  #   kind: openai-compatible
  #   model: openai/gpt-4o-mini
  #   base_url: https://openrouter.ai/api/v1
  #   api_key_env: OPENROUTER_API_KEY
  #   timeout_ms: 60000
  #   max_tokens: 1200
  #   temperature: 0

scenes:
  - name: home
    actions:
      - goto: /
      - wait_ms: 800
      - screenshot: home
      # - frames:             # 连续采样做帧间异常检测（配合 temporal 配置）
      #     count: 4
      #     interval_ms: 250
      # - timeline: { duration_ms: 3000, fps: 120, mode: step }  # 块级微闪/抖动/卡顿检测
      # - timeline: { duration_ms: 3000, mode: screencast }      # CDP 合成器帧采样（Web 通用）
      # - probe: player-state # 采集引擎探针快照（游戏场景）
      # - traverse:           # 2D 瓦片网格游历
      #     mode: path
      #     path: main-route
      # - library_run: npm test
      # - load: { path: /, duration_ms: 3000, concurrency: 4 }
      # - frame: { send_json: { cmd: ping }, expect_json: { ok: true }, expect_within_ms: 500 }
      # - hil_power: { off_ms: 300, wait_ready_ms: 5000, frame: { send: '{"cmd":"ping"}', expect_json: { ok: true } } }
      # - hil_firmware: { action: rollback, version: "0.9.0", frame: { send: '{"cmd":"version"}' } }
    checks:
      - type: deterministic
        expr: "document.querySelector('h1') !== null"
        description: "页面存在主标题"
      # - type: probe         # 对最近一次探针快照求值
      #   expr: "player.visible === true"
      #   description: "角色精灵可见"
      - type: deterministic
        text: "无控制台 error"
      - type: deterministic
        text: "无资源 404"
      - type: subjective
        text: "首页美观"
      # - type: vision        # 需配置 vision.enabled 与 vision.providers；无提供方时按未知项处理
      #   text: "主按钮完整可见，没有重叠或溢出"
`;

export function configTemplateForProfile(profile: GateProfile): string {
  if (profile !== 'release') return CONFIG_TEMPLATE;
  const externalBlock = stringifyYaml({ external_scanners: RELEASE_EXTERNAL_SCANNER_PRESETS })
    .trimEnd()
    .split('\n')
    .map((line) => `  ${line}`)
    .join('\n');
  return CONFIG_TEMPLATE
    .replace('profile: standard           # standard 保持辅助审查默认；release 强制安全、覆盖与零风险预算',
      'profile: release             # 强制 enforce、fail-closed、全部场景覆盖、零风险预算与容器外置扫描')
    .replace('security:                     # 默认关闭；扫描通过不代表没有漏洞\n  enabled: false\n  mode: audit                 # audit 至少需复核；enforce 可对阻断级发现直接阻断',
      'security:                     # 发布预设：扫描通过不代表没有漏洞\n  enabled: true\n  mode: enforce               # 阻断级发现、扫描错误和必需扫描缺失直接阻断')
    .replace('  required_scanners: [secrets, sast, dependencies, sbom, licenses]',
      `  required_scanners: [${RELEASE_REQUIRED_SCANNERS.join(', ')}]`)
    .replace('  exceptions_path: .eyeguard/security-exceptions.json',
      `${externalBlock}\n  exceptions_path: .eyeguard/security-exceptions.json`)
    .replace('    memory_mb: 1024\n    cpus: 1\n    pids_limit: 128',
      '    memory_mb: 2048\n    cpus: 2\n    pids_limit: 256')
    .replace('  # 风险预算省略 = 不熔断；显式写 0 表示零容忍\n  # risk_budget:\n  #   max_deterministic_failures: 0\n  #   max_unknown: 0\n  #   max_visual_conflicts: 0\n  #   max_cost_usd: 0.5         # 模型成本上限；超限或存在未计价调用时直接阻断\n  coverage: {}                # required_scenes / required_check_types / required_states',
      '  risk_budget:              # release 强制零容忍\n    max_deterministic_failures: 0\n    max_unknown: 0\n    max_visual_conflicts: 0\n    max_autonomous_high_issues: 0\n    max_chaos_high_issues: 0\n    max_cost_usd: 0\n  coverage: {}                # release 自动要求全部 scenes 与 deterministic 检查');
}
