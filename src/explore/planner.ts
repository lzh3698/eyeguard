import type {
  ExplorerAction,
  ExplorerBudgetConfig,
  ExplorerElement,
  ExplorerFinding,
  IssueSeverity,
  PlannerCallInfo,
  VisionProviderConfig,
} from '../types.js';
import { costOfProvider, requestChat, type ChatMessage } from '../vision/chat.js';
import { truncate } from '../util.js';

export interface PlannerHistoryItem {
  step: number;
  state: string;
  action: string;
  outcome: string;
}

export interface PlannerInput {
  provider: VisionProviderConfig;
  mode?: 'web' | 'desktop';
  baseUrl: string;
  goal: string;
  stepIndex: number;
  budget: ExplorerBudgetConfig;
  usage: { steps: number; minutes: number; tokens: number };
  url: string;
  title: string;
  stateLabel: string;
  elements: ExplorerElement[];
  history: PlannerHistoryItem[];
  findings: ExplorerFinding[];
  strategyHints?: string[];
  screenshotDataUrl: string;
  desktop?: {
    processName: string;
    pid: number;
    responding: boolean;
  };
}

export interface PlannerFinding {
  type: string;
  severity: IssueSeverity;
  description: string;
  evidenceRegion?: string;
  suggestion?: string;
}

export interface PlannerDecision {
  thought: string;
  stateLabel: string;
  expectation?: string;
  action: ExplorerAction;
  findings: PlannerFinding[];
}

export interface PlannerOutcome {
  status: 'ok' | 'error';
  decision?: PlannerDecision;
  error?: string;
  call: PlannerCallInfo;
}

export class PlannerParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlannerParseError';
  }
}

const WEB_SYSTEM_PROMPT = `你是「火眼 EyeGuard」的 Web 自主探索决策器。你会看到真实浏览器当前页面的截图、URL、可见交互元素快照和历史动作。
你的目标是：{goal}

每一步只输出一个 JSON 对象，不要输出 JSON 以外的任何文字。格式：
{
  "thought": "本步推理，一句话",
  "state_label": "当前页面状态的中文短标签，同一状态保持一致，如：首页 / 登录弹窗 / 设置菜单",
  "expectation": "期待发生的变化",
  "action": {"type": "click", "selector": "<快照中的 selector>"},
  "findings": [
    {"type": "类别", "severity": "low|medium|high", "description": "缺陷描述", "evidence_region": "可选区域", "suggestion": "可选修复建议"}
  ]
}

可用动作（action.type）：
- click：{"type":"click","selector":"..."}
- fill：{"type":"fill","selector":"...","value":"..."}
- press：{"type":"press","key":"Enter"}
- scroll：{"type":"scroll","direction":"down","amount":600}
- wait：{"type":"wait","ms":500}
- goto：{"type":"goto","url":"相对或同源 URL"}
- finish：{"type":"finish"} 结束探索

规则：
1. 只能使用元素快照中列出的 selector，禁止编造。
2. 优先点击尚未操作过的元素；不要重复已经验证无效的动作。
3. 页面出现死按钮、元素遮挡、文字截断、图片破损、明显空白或错位时，写入 findings，然后继续探索。
4. 主要交互都探索过、或没有新的动作可做时，输出 finish。
5. 不要执行破坏性操作（删除数据、支付、退出登录），不要离开当前站点。
6. findings 没有内容时输出 []。`;

const DESKTOP_SYSTEM_PROMPT = `你是「火眼 EyeGuard」的 Windows 桌面应用自主探索决策器。你会看到当前窗口截图、窗口标题、UI Automation 控件快照和历史动作。
你的目标是：{goal}

每一步只输出一个 JSON 对象，不要输出 JSON 以外的任何文字。格式：
{
  "thought": "本步推理，一句话",
  "state_label": "当前窗口状态的中文短标签，同一状态保持一致，如：主界面 / 保存成功 / 错误提示",
  "expectation": "期待发生的变化",
  "action": {"type": "click", "selector": "<快照中的控件名>"},
  "findings": [
    {"type": "类别", "severity": "low|medium|high", "description": "缺陷描述", "evidence_region": "可选区域", "suggestion": "可选修复建议"}
  ]
}

可用动作（action.type）：
- click：{"type":"click","selector":"..."} 点击控件
- fill：{"type":"fill","selector":"...","value":"..."} 写入输入框
- press：{"type":"press","key":"Enter"} 按键（Enter / Tab / Escape / 方向键 / F1-F12 / Ctrl+S 等）
- wait：{"type":"wait","ms":500}
- finish：{"type":"finish"} 结束探索

规则：
1. 只能使用控件快照中列出的 selector，禁止编造；桌面探索没有 URL、滚动与页面跳转。
2. 优先操作尚未尝试过的控件；不要重复已经验证无效的动作。
3. 控件点击无反应、控件遮挡、文字截断、明显空白或错位时，写入 findings，然后继续探索。
4. 主要流程都探索过、或没有新的动作可做时，输出 finish。
5. 不要执行破坏性操作（删除数据、支付、退出登录、关闭窗口或应用）。
6. findings 没有内容时输出 []。`;

function buildUserPrompt(input: PlannerInput): string {
  const elements = input.elements
    .map((element) => {
      const parts = [
        `#${element.index}`,
        element.tag,
        element.role ? `role=${element.role}` : '',
        `name=${JSON.stringify(element.name || '(无文本)')}`,
        `selector=${element.selector}`,
        element.disabled ? 'disabled' : '',
        element.value ? `value=${JSON.stringify(truncate(element.value, 40))}` : '',
      ].filter(Boolean);
      return `- ${parts.join(' ')}`;
    })
    .join('\n');

  const history = input.history.length === 0
    ? '（这是第一步）'
    : input.history
      .slice(-10)
      .map((item) => `- 第 ${item.step} 步 [${item.state}] ${item.action} → ${item.outcome}`)
      .join('\n');

  const findings = input.findings.length === 0
    ? '（暂无）'
    : input.findings
      .slice(-8)
      .map((finding) => `- [${finding.severity}] ${finding.type}：${truncate(finding.description, 160)}`)
      .join('\n');

  const remainingSteps = input.budget.maxSteps - input.usage.steps;
  const remainingMinutes = Math.max(0, input.budget.maxMinutes - input.usage.minutes);
  const remainingTokens = Math.max(0, input.budget.maxTokens - input.usage.tokens);

  const context = input.mode === 'desktop'
    ? `当前窗口：${input.title || '(未知窗口)'}
进程：${input.desktop?.processName || '(未知)'}（pid ${input.desktop?.pid ?? 0}）· ${input.desktop?.responding === false ? '无响应' : '响应正常'}
当前状态标签：${input.stateLabel || '(未知)'}`
    : `当前 URL：${input.url}
页面标题：${input.title || '(空)'}
当前状态标签：${input.stateLabel || '(未知)'}`;

  const strategy = input.strategyHints && input.strategyHints.length > 0
    ? `跨项目探索经验（来自其它项目的历史探索，仅供参考，可能不适用；selector 仍必须来自当前快照，不要照搬）：
${input.strategyHints.slice(0, 10).map((hint) => `- ${hint}`).join('\n')}

`
    : '';

  return `当前是第 ${input.stepIndex} 步。
预算剩余：约 ${remainingSteps} 步 / ${remainingMinutes.toFixed(1)} 分钟 / ${remainingTokens} tokens。
${context}

${input.mode === 'desktop' ? '可交互控件' : '可见交互元素'}（最多 ${input.elements.length} 个）：
${elements || '（没有可交互元素）'}

${strategy}历史动作：
${history}

已记录缺陷：
${findings}

请决定下一步动作。`;
}

function parseJsonObject(content: string): Record<string, unknown> {
  const fenced = content.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const text = (fenced?.[1] ?? content).trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new PlannerParseError('响应中没有 JSON 对象');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch (error) {
    throw new PlannerParseError(`JSON 解析失败：${truncate((error as Error).message, 200)}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new PlannerParseError('JSON 根节点必须是对象');
  }
  return parsed as Record<string, unknown>;
}

function readString(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new PlannerParseError(`${label} 必须是非空字符串`);
  }
  return truncate(value.trim(), max);
}

function optionalReadString(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  return truncate(value.trim(), max);
}

function parseSeverity(value: unknown): IssueSeverity {
  return value === 'low' || value === 'high' ? value : 'medium';
}

function parseAction(
  raw: unknown,
  selectors: Set<string>,
  baseUrl: string,
  mode: 'web' | 'desktop',
): ExplorerAction {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new PlannerParseError('action 必须是对象');
  }
  const obj = raw as Record<string, unknown>;
  const kind = obj.type ?? obj.kind;
  switch (kind) {
    case 'click': {
      const selector = readString(obj.selector, 'action.selector', 300);
      if (!selectors.has(selector)) {
        throw new PlannerParseError(`selector 不在当前元素快照中：${selector}`);
      }
      return { kind: 'click', selector };
    }
    case 'dblclick': {
      if (mode === 'desktop') {
        throw new PlannerParseError('桌面探索不支持 dblclick 动作');
      }
      const selector = readString(obj.selector, 'action.selector', 300);
      if (!selectors.has(selector)) {
        throw new PlannerParseError(`selector 不在当前元素快照中：${selector}`);
      }
      return { kind: 'dblclick', selector };
    }
    case 'fill': {
      const selector = readString(obj.selector, 'action.selector', 300);
      if (!selectors.has(selector)) {
        throw new PlannerParseError(`selector 不在当前元素快照中：${selector}`);
      }
      const value = typeof obj.value === 'string' ? truncate(obj.value, 200) : '';
      return { kind: 'fill', selector, value };
    }
    case 'press': {
      return { kind: 'press', key: readString(obj.key, 'action.key', 40) };
    }
    case 'scroll': {
      if (mode === 'desktop') {
        throw new PlannerParseError('桌面探索不支持 scroll 动作');
      }
      const direction = obj.direction === 'up' ? 'up' : 'down';
      const amountRaw = typeof obj.amount === 'number' ? obj.amount : 600;
      const amount = Math.min(5000, Math.max(50, Math.round(amountRaw)));
      return { kind: 'scroll', direction, amount };
    }
    case 'wait': {
      const msRaw = typeof obj.ms === 'number' ? obj.ms : 500;
      const ms = Math.min(5000, Math.max(0, Math.round(msRaw)));
      return { kind: 'wait', ms };
    }
    case 'goto': {
      if (mode === 'desktop') {
        throw new PlannerParseError('桌面探索不支持 goto 动作');
      }
      const url = readString(obj.url, 'action.url', 500);
      let resolved: URL;
      try {
        resolved = new URL(url, baseUrl);
      } catch {
        throw new PlannerParseError(`action.url 不是合法 URL：${url}`);
      }
      const origin = new URL(baseUrl).origin;
      if (resolved.origin !== origin) {
        throw new PlannerParseError('action.url 必须与 base_url 同源');
      }
      return { kind: 'goto', url: resolved.toString() };
    }
    case 'finish':
      return { kind: 'finish' };
    default:
      throw new PlannerParseError(`不支持的动作类型：${String(kind)}`);
  }
}

function parseFindings(raw: unknown): PlannerFinding[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new PlannerParseError('findings 必须是数组');
  return raw.slice(0, 6).map((item, index) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new PlannerParseError(`findings[${index}] 必须是对象`);
    }
    const obj = item as Record<string, unknown>;
    return {
      type: truncate(optionalReadString(obj.type, 40) ?? 'visual_issue', 40),
      severity: parseSeverity(obj.severity),
      description: readString(obj.description, `findings[${index}].description`, 500),
      evidenceRegion: optionalReadString(obj.evidence_region ?? obj.evidenceRegion, 120),
      suggestion: optionalReadString(obj.suggestion, 300),
    };
  });
}

function parseDecision(content: string, input: PlannerInput): PlannerDecision {
  const obj = parseJsonObject(content);
  const selectors = new Set(input.elements.map((element) => element.selector));
  return {
    thought: optionalReadString(obj.thought, 500) ?? '(模型未给出推理)',
    stateLabel: optionalReadString(obj.state_label ?? obj.stateLabel, 30) ?? input.stateLabel,
    expectation: optionalReadString(obj.expectation, 300),
    action: parseAction(obj.action, selectors, input.baseUrl, input.mode ?? 'web'),
    findings: parseFindings(obj.findings),
  };
}

export async function planNextStep(input: PlannerInput): Promise<PlannerOutcome> {
  const provider = input.provider;
  const started = Date.now();
  const messages: ChatMessage[] = [
    {
      role: 'system',
      content: (input.mode === 'desktop' ? DESKTOP_SYSTEM_PROMPT : WEB_SYSTEM_PROMPT)
        .replace('{goal}', input.goal),
    },
    {
      role: 'user',
      content: [
        { type: 'text', text: buildUserPrompt(input) },
        { type: 'image_url', image_url: { url: input.screenshotDataUrl } },
      ],
    },
  ];

  let attempts = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let costUsd: number | undefined;
  let lastError = '';

  while (attempts < 2) {
    attempts += 1;
    try {
      const raw = await requestChat(provider, messages, provider.timeoutMs, '决策模型');
      if (raw.usage) {
        inputTokens += raw.usage.inputTokens;
        outputTokens += raw.usage.outputTokens;
      }
      const cost = costOfProvider(provider, raw.usage);
      if (cost !== undefined) costUsd = (costUsd ?? 0) + cost;
      const decision = parseDecision(raw.content, input);
      return {
        status: 'ok',
        decision,
        call: {
          model: provider.model,
          durationMs: Date.now() - started,
          attempts,
          usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
          costUsd,
        },
      };
    } catch (error) {
      lastError = truncate((error as Error).message, 500);
      if (error instanceof PlannerParseError && attempts === 1) {
        messages.push({ role: 'assistant', content: truncate((error as PlannerParseError).message, 200) });
        messages.push({
          role: 'user',
          content: `上一步输出不符合要求：${lastError}。请严格输出约定的 JSON 对象，只能使用快照中的 selector。`,
        });
        continue;
      }
      break;
    }
  }

  return {
    status: 'error',
    error: lastError,
    call: {
      model: provider.model,
      durationMs: Date.now() - started,
      attempts,
      usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
      costUsd,
    },
  };
}
