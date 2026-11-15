import type { AdapterDeclaration, AdapterId, AdapterReliabilityLevel } from '../types.js';

export interface AdapterDescriptor {
  id: string;
  name: string;
  status: 'available' | 'planned';
  input: string;
  summary: string;
  capabilities: string[];
  limitations: string[];
  reliability: AdapterReliabilityLevel;
  reliabilityNotes: string[];
  humanInLoop: string[];
}

const ADAPTERS: AdapterDescriptor[] = [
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
    ],
    limitations: [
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
    ],
    limitations: [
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
    status: 'planned',
    input: '2D 游戏运行时',
    summary: '在 Web 适配器基础上提供引擎探针与瓦片游历（已以 web 的 game 配置形式提供），独立适配器待 P1。',
    capabilities: ['引擎探针', '2D 瓦片网格游历'],
    limitations: ['依赖项目暴露探针契约', '仅支持网格角色移动'],
    reliability: 'medium',
    reliabilityNotes: ['探针契约与游历结论依赖项目实现'],
    humanInLoop: ['碰撞与地图语义需人工确认'],
  },
  {
    id: 'desktop',
    name: '桌面应用适配器',
    status: 'planned',
    input: 'Windows 桌面窗口',
    summary: '窗口探针、截图与 UI 自动化，计划在 P1 提供。',
    capabilities: ['窗口截图', '窗口探针'],
    limitations: ['尚未实现'],
    reliability: 'low',
    reliabilityNotes: ['尚未实现'],
    humanInLoop: ['需人工操作依赖系统对话框的流程'],
  },
  {
    id: 'game3d',
    name: '3D 游戏适配器',
    status: 'planned',
    input: '3D 游戏运行时',
    summary: '场景图/骨骼/材质探针与 3D 游历，计划在 P1/P2 提供。',
    capabilities: ['3D 探针', '3D 游历'],
    limitations: ['尚未实现'],
    reliability: 'low',
    reliabilityNotes: ['尚未实现'],
    humanInLoop: ['3D 视觉判断需人工复核'],
  },
  {
    id: 'library',
    name: '库适配器',
    status: 'planned',
    input: '语言库/包',
    summary: '调用库 API 的契约与行为验证，计划在 P2 提供。',
    capabilities: ['库 API 断言'],
    limitations: ['尚未实现'],
    reliability: 'low',
    reliabilityNotes: ['尚未实现'],
    humanInLoop: ['公共 API 兼容性判断需人工确认'],
  },
  {
    id: 'embedded',
    name: '嵌入式适配器',
    status: 'planned',
    input: '嵌入式固件/仿真',
    summary: '仿真、日志与硬件在环（HIL）模式，计划在 P2/P3 提供。',
    capabilities: ['仿真断言', '日志断言'],
    limitations: ['尚未实现'],
    reliability: 'low',
    reliabilityNotes: ['尚未实现'],
    humanInLoop: ['HIL 硬件接线与安全操作必须人工执行'],
  },
  {
    id: 'perf',
    name: '性能适配器',
    status: 'planned',
    input: '性能基准/压测',
    summary: '独立性能通道与隔离压测，计划在 P2/P3 提供。',
    capabilities: ['性能指标断言'],
    limitations: ['尚未实现'],
    reliability: 'low',
    reliabilityNotes: ['尚未实现'],
    humanInLoop: ['性能阈值与压测规模需人工设定'],
  },
];

export function listAdapters(): AdapterDescriptor[] {
  return ADAPTERS.map((adapter) => ({ ...adapter }));
}

export function getAdapter(id: AdapterId): AdapterDescriptor {
  const adapter = ADAPTERS.find((item) => item.id === id);
  if (!adapter || adapter.status !== 'available') {
    throw new Error(`适配器不可用：${id}`);
  }
  return adapter;
}

export function adapterDeclaration(id: AdapterId): AdapterDeclaration {
  const adapter = getAdapter(id);
  return {
    id,
    name: adapter.name,
    reliability: adapter.reliability,
    reliability_notes: [...adapter.reliabilityNotes],
    human_in_loop: [...adapter.humanInLoop],
  };
}

export function renderAdapterTable(): string {
  const lines: string[] = [];
  lines.push('适配器清单：');
  lines.push('');
  for (const adapter of ADAPTERS) {
    lines.push(`${adapter.status === 'available' ? '●' : '○'} ${adapter.id} · ${adapter.name}（${adapter.status === 'available' ? '可用' : '计划中'}）· 可靠性 ${adapter.reliability}`);
    lines.push(`  输入：${adapter.input}`);
    lines.push(`  能力：${adapter.capabilities.join('；')}`);
    lines.push(`  限制：${adapter.limitations.join('；')}`);
    lines.push(`  人工介入：${adapter.humanInLoop.join('；')}`);
    lines.push('');
  }
  return lines.join('\n');
}
