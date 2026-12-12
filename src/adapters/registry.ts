import type {
  AdapterDeclaration,
  AdapterId,
  AdapterMaturity,
  AdapterReliabilityLevel,
} from '../types.js';
import { ADAPTER_MATURITY, adapterMaturityLabel } from './maturity.js';

export { ADAPTER_MATURITY, adapterMaturityLabel };

export interface AdapterDescriptor {
  id: string;
  name: string;
  status: 'available' | 'planned';
  input: string;
  summary: string;
  capabilities: string[];
  limitations: string[];
  /** 能力成熟度：只有 stable 计入深度分（见 docs/depth-backlog.md 第 2 节）。 */
  maturity: AdapterMaturity;
  reliability: AdapterReliabilityLevel;
  reliabilityNotes: string[];
  humanInLoop: string[];
}

const ADAPTERS: Array<Omit<AdapterDescriptor, 'maturity'>> = [
  {
    id: 'web',
    name: 'Web 页面适配器',
    status: 'available',
    input: '浏览器可打开的 Web 应用',
    summary: 'Playwright 驱动 Edge/Chromium，执行页面动作、截图基线与像素比对，支持视觉投票、界面评审、自主/混沌探索、录屏与帧间检测、引擎探针与 2D 游历。',
    capabilities: [
      'goto/click/fill/press/scroll/wait/screenshot 页面动作',
      'console 错误、未捕获异常、网络失败采集',
      '截图基线、像素差异与人工批准',
      '多模型视觉交叉投票、Interface Critic 规则层',
      '自主探索、组合动作与四层混沌探索',
      '场景录屏、关键帧与帧间异常检测',
      '页面表达式/HTTP 端点引擎探针、2D 瓦片游历',
    ],
    limitations: [
      '依赖本机 Edge/Chromium 与页面可访问性',
      '视觉结论受字体渲染、动画与截图时序影响',
      '自主探索无法证明覆盖完整',
    ],
    reliability: 'medium',
    reliabilityNotes: [
      'DOM 确定性断言：高',
      '像素基线与视觉模型：中（字体渲染、模型波动、截图时序）',
      '自主/混沌探索：中（覆盖不保证，发现仍需复核）',
    ],
    humanInLoop: [
      '首次基线、候选基线与像素差异超阈值时人工确认',
      '视觉 unknown/冲突与主观审美项由人工终审',
      '自主探索发现的疑似缺陷需人工确认业务影响',
    ],
  },
  {
    id: 'api',
    name: 'API 接口适配器',
    status: 'available',
    input: 'HTTP(S) 接口服务',
    summary: '不启动浏览器，按场景顺序发送 HTTP 请求，把状态码、响应头、响应体、延迟与请求序列交给断言表达式求值，并保存每次请求的证据文件。',
    capabilities: [
      'request 动作（GET/POST/PUT/PATCH/DELETE/HEAD/OPTIONS，支持 JSON 与原始 body）',
      'protocol/deterministic/metric 表达式断言（状态码、响应结构、请求序列）',
      '响应体 JSON 结构校验、请求延迟与 p95 指标',
      '每次请求的状态码、耗时与响应体证据文件',
      '跨运行比较状态码、content-type、响应 JSON/文本与请求错误（不改判）',
    ],
    limitations: [
      '跨运行差异只对上一次同项目、同类型运行提供信息，不是批准基线',
      '不覆盖页面渲染与交互',
      '鉴权、限流、幂等与业务语义只能按声明断言验证',
      '写操作会真实改变目标环境数据',
    ],
    reliability: 'high',
    reliabilityNotes: [
      'HTTP 状态码、响应结构、请求序列：高',
      '延迟指标：中（受本机与网络环境影响）',
      '业务语义正确性：低（只能验证协议契约，需人工）',
    ],
    humanInLoop: [
      '401/403 与鉴权失败需人工判断是环境问题还是缺陷',
      '写操作（POST/PUT/PATCH/DELETE）触碰真实数据前需人工确认测试环境',
      '状态码与业务语义的映射、延迟阈值需人工设定',
    ],
  },
  {
    id: 'cli',
    name: 'CLI 命令适配器',
    status: 'available',
    input: '可在终端运行的命令行程序',
    summary: '不启动浏览器，按场景顺序执行命令，把退出码、stdout/stderr、耗时、文件变化交给断言表达式求值，并保存每次执行的证据文件。',
    capabilities: [
      'exec 动作（命令、cwd、环境变量、超时）',
      'deterministic/protocol/metric 表达式断言（退出码、stdout/stderr、耗时）',
      'fileExists/fileText/fileHash 文件产物检查',
      'watch_files 文件变化追踪，支持幂等性断言',
      '每次执行的输出与文件变化证据文件',
      '跨运行比较命令、退出码、信号、stdout/stderr 与变更文件集合（不改判）',
    ],
    limitations: [
      '跨运行差异不比较耗时，且只对上一次同项目、同类型运行生效',
      '不覆盖图形界面与交互',
      'stdout/stderr 文本断言对格式与本地化敏感',
      '只监听声明路径，未声明的副作用无法发现',
    ],
    reliability: 'medium',
    reliabilityNotes: [
      '退出码与文件哈希：高',
      'stdout/stderr 文本断言：中（格式与本地化易变）',
      '环境相关行为（PATH、时区、权限）：中低',
    ],
    humanInLoop: [
      '包含删除/覆盖/部署等副作用的命令需人工确认执行环境',
      'stdout/stderr 文本变化需人工判断是兼容性缺陷还是预期调整',
      '未声明路径的文件系统副作用需人工确认',
    ],
  },
  {
    id: 'game2d',
    name: '2D 游戏适配器',
    status: 'available',
    input: '2D 游戏页面（Unity WebGL、Godot、Cocos、Phaser、PixiJS、LÖVE Web 构建）',
    summary: '在 Web 适配器基础上启用 game.dimension=2d：引擎探针断言、2D 瓦片网格游历、多帧视觉、录屏与混沌探索。',
    capabilities: [
      '页面动作与截图基线，同 Web 适配器',
      '引擎探针（页面表达式或 HTTP 端点）与 probe_checks',
      'Phaser / PixiJS / Cocos 页面桥包，Unity / Godot 双通道桥',
      '2D 瓦片网格随机游历与脚本路径游历',
      '帧间异常检测、录屏、混沌探索、视觉投票',
    ],
    limitations: [
      '依赖项目暴露探针契约（无探针时 2D 断言退化为页面 DOM）',
      '仅支持网格角色移动，连续物理与平台跳跃无法稳定游历',
      '探针字段语义需要人工确认，桥包只保证统一标记与基础字段',
    ],
    reliability: 'high',
    reliabilityNotes: [
      '探针断言与瓦片游历：高（依赖探针契约）',
      '多帧视觉与 VLM 场景合理性：中高',
    ],
    humanInLoop: ['碰撞与地图语义需人工确认', '关卡设计乐趣、美术风格与动画手感需人工终审'],
  },
  {
    id: 'desktop',
    name: '桌面应用适配器',
    status: 'available',
    input: 'Windows 桌面窗口（UI Automation）或 Linux X11 桌面窗口（AT-SPI）',
    summary: 'Windows 用 PowerShell + UI Automation，Linux 用 Python + AT-SPI 采集窗口截图、控件树、日志与进程状态；支持按控件名 click/fill、快捷键、像素基线与多视觉投票，并可按状态机自主探索窗口控件。',
    capabilities: [
      '窗口截图、窗口尺寸与位置采集',
      'UI Automation / AT-SPI 控件树（名称、类型、AutomationId、边界、启用、可见、值、模式）',
      '按控件名 click / fill，按键 press，wait 与 screenshot 动作',
      '进程存活/响应与日志采集，logText()/logHasError() 断言',
      '截图基线、像素差异、视觉投票与界面评审',
      '桌面自主探索：控件快照、状态图、动作轨迹、死控件与日志错误发现',
      '桌面场景与桌面探索录屏：后台窗口帧采集，结束后合成 WebM、抽取关键帧',
      '窗口查找与控件枚举轮询重试、助手超时恢复与逐次尝试诊断（desktop.retries / control_timeout_ms）',
      'Linux AT-SPI：pyatspi 枚举控件、EditableText 填写、xdotool 点击/按键、scrot 截图',
    ],
    limitations: [
      'Windows 使用 UI Automation；Linux 仅覆盖 X11 + AT-SPI；macOS 明确不支持，不会静默通过',
      'Windows 仍使用 PrintWindow（约 15fps），未接入 Windows Graphics Capture 60fps',
      'Linux Wayland 原生无障碍树未验证，需在 X11 会话或 Xvfb 下运行',
      '控件可发现性取决于应用的无障碍实现；自绘控件可能缺少名称',
      '高 DPI 与多显示器下坐标/截图需要分基线',
      '桌面探索暂不支持混沌/组合探索与自动复现 bug 单',
      '桌面录屏默认 66ms 间隔（目标约 15 fps，本机实测约 12~14 fps；record.desktop.interval_ms 可调）采集窗口可见区域；窗口被遮挡、最小化或移到屏幕外时画面会缺失',
      '点击/输入在助手超时后不会自动重试，避免重复输入；仅在窗口或控件未找到时安全重试',
    ],
    reliability: 'medium-high',
    reliabilityNotes: [
      '窗口存在、进程未崩溃、控件存在/启用：高',
      '控件操作与截图基线：中高（受无障碍实现、DPI、动画影响）',
      '桌面自主探索：中（控件树与日志可靠，纯视觉反馈与覆盖不保证）',
      '视觉判断与审美：中（需人工终审）',
    ],
    humanInLoop: [
      '原生控件兼容性与系统集成需人工确认',
      '依赖系统对话框、文件选择器或权限弹窗的流程需人工操作',
      '桌面探索发现的死控件与界面缺陷需人工确认业务影响',
      '审美与文案需人工终审',
    ],
  },
  {
    id: 'game3d',
    name: '3D 游戏适配器',
    status: 'available',
    input: '3D 游戏页面（Three.js、Babylon.js、Unity WebGL、Godot 3D Web 构建）',
    summary: '复用 Web 浏览器通道与引擎探针，校验场景图、骨骼、材质、相机与动画状态；支持截图、录屏、帧间检测、视觉投票与 3D 导航网格游历。',
    capabilities: [
      '页面动作、截图基线、录屏与帧间异常检测',
      '引擎探针（页面表达式或 HTTP 端点）与 probe_checks',
      'Three.js 页面桥与 Unity / Godot / Unreal 原生桥包',
      '骨骼挂载、材质加载、节点可见、相机与动画状态断言',
      '3D 导航网格随机游历与节点脚本路径（WASD 移动，检测卡住/偏离网格/坠落/出界）',
      '多模型视觉投票与界面评审',
    ],
    limitations: [
      '导航网格游历依赖探针暴露 navmesh.nodes/edges 与 player.x/y/z，节点图语义需人工确认',
      '无探针时只能做视觉判断，确定性断言能力低',
      '引擎桥包只提供统一标记与基础字段，骨骼/材质/导航细节可能需要项目扩展',
      '穿模、姿势自然度等细微问题仍需人工复核',
    ],
    reliability: 'medium',
    reliabilityNotes: [
      '有探针：中高（依赖探针契约）',
      '导航网格游历：中高（依赖节点图、移动键与角色碰撞契约）',
      '无探针：低（仅截图与视觉）',
      '多帧视觉与 VLM 场景合理性：中',
    ],
    humanInLoop: ['轻微穿模、姿势自然度、关卡设计与美术风格需人工终审'],
  },
  {
    id: 'library',
    name: '库适配器',
    status: 'available',
    input: '带测试命令与结构化 JSON 报告的语言库/包',
    summary: '按场景执行库测试命令（单元/属性/模糊/差分/基准），读取结构化 JSON 报告，用表达式断言报告字段，并自动校验退出码与报告契约。',
    capabilities: [
      'library_run 动作（命令覆盖、cwd、环境变量、超时）',
      'library.test_command / library.report_path 默认契约',
      '安全容器通过 EYEGUARD_LIBRARY_REPORT_PATH 写入独立 /output，源码目录保持只读',
      'deterministic/protocol/metric 表达式断言（report / runs / get()）',
      '退出码非 0 与报告缺失/非法 JSON 自动判失败',
      '每次运行的 stdout/stderr 与完整报告证据文件',
    ],
    limitations: [
      '只能读取 JSON 报告，未提供结构化报告的测试框架需要自行适配',
      '安全容器下测试命令必须使用 EYEGUARD_LIBRARY_REPORT_PATH，不能直接写 /workspace',
      '测试是否覆盖属性/模糊/差分语义取决于库自身的测试套件',
      '环境相关失败（网络、时钟、随机种子）需人工判断',
    ],
    reliability: 'high',
    reliabilityNotes: [
      '退出码与报告 JSON 结构：高',
      '报告字段业务语义：中（需按库契约声明断言）',
      '模糊/属性测试的覆盖充分性：低（只能验证已声明用例）',
    ],
    humanInLoop: [
      '公共 API 兼容性与语义变更需人工确认',
      '属性/模糊测试的生成器与种子策略需人工设计',
      '报告字段的业务含义需人工映射到断言',
    ],
  },
  {
    id: 'embedded',
    name: '嵌入式适配器',
    status: 'available',
    input: 'TCP 或外部串口/CAN 桥接进程的 JSON/文本帧、HIL 夹具控制接口或设备日志',
    summary: '仿真模式通过 TCP 或外部桥接进程逐帧校验响应与时限；HIL 模式通过外部夹具 HTTP 控制掉电与固件回滚，并在恢复后发送验证帧、统计 RTT 抖动；日志模式只采日志并强制降为需复核。',
    capabilities: [
      'frame 动作（send/send_json、expect_json、expect_text、expect_within_ms、超时）',
      'embedded.transport=serial：由外部桥接进程把串口/CAN 设备 I/O 转成 stdin/stdout 文本行，设备名与波特率经环境变量传入',
      'hil_power 掉电恢复与 hil_firmware 烧录/回滚（需 embedded.hil.control_url）',
      '逐帧协议断言、HIL 控制断言与 RTT min/p50/p95/max/抖动统计',
      '设备日志采集（embedded.logs）与 logText 断言',
      '每帧请求响应、每次 HIL 操作与场景级证据文件',
      '跨运行比较发送帧、响应帧、期望与执行错误（不改判）',
    ],
    limitations: [
      '跨运行差异不比较 RTT，且只对上一次同项目、同类型运行生效',
      '串口/CAN 需要外部桥接进程（socat、厂商 SDK 或网关客户端）；EyeGuard 只收发文本行，不直接打开设备，也不验证物理层时序',
      '串口桥接进程启动失败、非零退出或无响应都会按执行错误/超时阻断，不会静默重连或降级',
      'HIL 需要外部夹具提供 /power 与 /firmware HTTP 接口，且只支持 TCP 传输；无夹具时只能用仿真或纯日志',
      'embedded.mode=log 不建立连接，结论最高只能到需复核',
      'HIL 控制接口失败按执行错误阻断，不会降级为“高可靠”',
    ],
    reliability: 'medium-high',
    reliabilityNotes: [
      'HIL 掉电/回滚 + 恢复验证帧：高（仅在 embedded.mode=hil 且控制成功时成立）',
      'TCP 帧响应结构、文本与超时：高',
      'RTT 时限与抖动：中（受本机调度、夹具与网络影响）',
      '纯日志结论：低（只能作为证据，不足以判定可发布）',
    ],
    humanInLoop: [
      '硬件接线、烧录、掉电与 HIL 安全操作必须人工执行',
      '物理层时序与设备真实行为需人工复核',
      '日志中的业务异常需人工确认影响',
    ],
  },
  {
    id: 'perf',
    name: '性能适配器',
    status: 'available',
    input: 'HTTP(S)、WebSocket、MQTT 或 gRPC 性能基准服务',
    summary: '独立性能通道：预热后按并发发送 HTTP 负载、建立 WebSocket 连接、发布 MQTT 消息或调用 gRPC，统计 p50/p95/p99、吞吐、错误率与逐秒窗口，可读取指标端点；未标记隔离环境时门禁最高只能到需复核。可选性能基线治理按容差比较历史批准指标。',
    capabilities: [
      'load 动作（并发、时长、方法、路径）与预热',
      'perf.transport=websocket：每条采样独立握手，可发送一条文本消息并等待首帧',
      'perf.transport=mqtt：每条采样独立 CONNECT→PUBLISH→DISCONNECT，QoS 0/1（QoS 1 等待 PUBACK）',
      'perf.transport=grpc：按本地 .proto 编解码，走 h2c/HTTP2 一元调用或服务端流式，校验 grpc-status',
      'p50/p95/p99、吞吐、错误率、逐秒窗口与趋势断言',
      '可选 metrics_path 指标端点采集',
      '每次压测的样本、窗口与统计证据文件',
      '性能基线：人工批准、容差比较、历史归档与审批记录',
    ],
    limitations: [
      '只发 HTTP/WebSocket/MQTT/gRPC 请求，不模拟浏览器资源加载与用户行为',
      'WebSocket 不支持子协议、压缩与客户端认证',
      'MQTT 仅支持 3.1.1 发布（QoS 0/1），不覆盖订阅、保留消息与共享订阅',
      'gRPC 只支持 proto3 子集（无 extend、无客户端流式），不覆盖反射、压缩与拦截器',
      '结果受本机负载与网络影响，不能单独证明生产容量',
      '未设置 perf.isolated=true 时不能作为可发布结论',
    ],
    reliability: 'medium',
    reliabilityNotes: [
      '错误率与成功请求数：高',
      '延迟分位数与吞吐：中（受本机与网络波动影响）',
      '生产容量结论：低（需要独立隔离环境与更长压测）',
    ],
    humanInLoop: [
      '压测阈值、并发规模与隔离环境需人工确认',
      '本机资源争抢导致的抖动需人工排除',
      '生产环境压测必须显式开启 allow_on_production 并人工值守',
    ],
  },
];

function cloneAdapter(adapter: Omit<AdapterDescriptor, 'maturity'>): AdapterDescriptor {
  return {
    ...adapter,
    maturity: ADAPTER_MATURITY[adapter.id as AdapterId],
    capabilities: [...adapter.capabilities],
    limitations: [...adapter.limitations],
    reliabilityNotes: [...adapter.reliabilityNotes],
    humanInLoop: [...adapter.humanInLoop],
  };
}

export function listAdapters(): AdapterDescriptor[] {
  return ADAPTERS.map(cloneAdapter);
}

export function getAdapter(id: AdapterId): AdapterDescriptor {
  const adapter = ADAPTERS.find((item) => item.id === id);
  if (!adapter || adapter.status !== 'available') {
    throw new Error(`适配器不可用：${id}`);
  }
  // 返回副本：调用方修改能力清单不能污染全局注册表。
  return cloneAdapter(adapter);
}

export function adapterDeclaration(id: AdapterId): AdapterDeclaration {
  const adapter = getAdapter(id);
  return {
    id,
    name: adapter.name,
    maturity: adapter.maturity,
    reliability: adapter.reliability,
    reliability_notes: [...adapter.reliabilityNotes],
    human_in_loop: [...adapter.humanInLoop],
  };
}

export function renderAdapterTable(): string {
  const lines: string[] = [];
  lines.push('适配器清单：');
  lines.push('');
  for (const adapter of listAdapters()) {
    lines.push(`${adapter.status === 'available' ? '●' : '○'} ${adapter.id} · ${adapter.name}（${adapter.status === 'available' ? '可用' : '计划中'}）· 成熟度 ${adapterMaturityLabel(adapter.maturity)}（${adapter.maturity}）· 可靠性 ${adapter.reliability}`);
    lines.push(`  输入：${adapter.input}`);
    lines.push(`  能力：${adapter.capabilities.join('；')}`);
    lines.push(`  限制：${adapter.limitations.join('；')}`);
    lines.push(`  人工介入：${adapter.humanInLoop.join('；')}`);
    lines.push('');
  }
  return lines.join('\n');
}
