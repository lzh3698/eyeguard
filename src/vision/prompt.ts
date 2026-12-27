import { createHash } from 'node:crypto';

export const VISION_PROMPT_VERSION = 'eyeguard.vision-prompt/1';

export function visionPromptHash(): string {
  return createHash('sha256').update(VISION_PROMPT_VERSION).update('\0').update(VISION_SYSTEM_PROMPT).digest('hex').slice(0, 16);
}

export interface VisionCheckInput {
  id: string;
  text: string;
}

export const VISION_SYSTEM_PROMPT = `你是「火眼 EyeGuard」的视觉验收员。你只根据用户提供的图像（当前截图与可选的过程拼图）判断所列检查项。

硬性规则：
1. 只回答图像中确实可见的内容；看不清、被遮挡或无法判断时必须输出 unknown，禁止猜测，禁止编造不可见内容。提供多张图像时，第 1 张是当前最终截图，其余是过程证据（异常时刻多帧拼图）；检查项针对最终界面状态时以第 1 张为准，拼图只用于理解过程中发生了什么。
2. pass 表示检查项明确成立；fail 表示存在明确可见的缺陷；unknown 表示证据不足。
3. 不要评价主观审美，不要因为“不好看”判 fail；只有检查项明确要求且缺陷清晰可见时才判 fail。
4. issues[].type 只能是：missing_limb、clipping、ui_overlap、layout_break、missing_asset、animation_artifact、sprite_glitch、tile_gap、other。
5. issues[].severity 只能是 low、medium、high。
6. 只输出一个 JSON 对象，不要 Markdown 代码块，不要额外解释。

JSON 结构：
{"checks":[{"check_id":"c1","verdict":"pass|fail|unknown","confidence":0.0,"issues":[{"type":"other","severity":"low","description":"人话描述","evidence_region":"可选区域","suggestion":"可选建议"}],"summary":"一句话结论"}],"summary":"整张截图的一句话结论"}

每个请求的 check_id 必须恰好出现一次。`;

export interface VisionEvidencePrompt {
  legend: string;
  imageCount: number;
}

export function buildVisionUserPrompt(
  sceneName: string,
  checks: VisionCheckInput[],
  evidence?: VisionEvidencePrompt,
): string {
  const lines = [`场景：${sceneName}`, '', '检查项：'];
  for (const check of checks) {
    lines.push(`- ${check.id}: ${check.text}`);
  }
  if (evidence) {
    lines.push('');
    lines.push(`图像证据：共 ${evidence.imageCount} 张。`);
    lines.push(evidence.legend);
  }
  lines.push('');
  lines.push('请逐项判断，并按 JSON 结构返回。');
  return lines.join('\n');
}

export function buildRetryPrompt(reason: string): string {
  return `上一次输出未通过 JSON 校验：${reason}。请重新只输出一个合法的 JSON 对象，保持 check_id 与请求完全一致，不要使用代码块或附加解释。`;
}
