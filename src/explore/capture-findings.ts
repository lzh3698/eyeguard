import type { Page } from 'playwright';
import type { ExplorerFinding, ExplorerStateNode } from '../types.js';
import { truncate } from '../util.js';
import type { ActivityMonitor } from './activity.js';
import { evaluateInvariants } from './invariants.js';
import type { FindingTrigger, InternalFinding } from './repro.js';

export type AddFinding = (
  finding: Omit<ExplorerFinding, 'id'>,
  trigger: FindingTrigger | undefined,
  dedupeKey: string,
  extra?: Pick<InternalFinding, 'sequence' | 'stateLabel' | 'screenshot'>,
) => void;

export async function recordInvariantFindings(
  page: Page,
  invariantChecks: string[],
  state: ExplorerStateNode,
  stepIndex: number,
  actionDepth: number,
  addFinding: AddFinding,
  invariantKeys: Set<string>,
): Promise<void> {
  const violations = await evaluateInvariants(page, invariantChecks);
  for (const violation of violations) {
    const key = `inv|${violation.check}|${state.id}`;
    if (invariantKeys.has(key)) continue;
    invariantKeys.add(key);
    addFinding(
      {
        source: violation.source,
        type: violation.type,
        severity: violation.severity,
        description: violation.description,
        suggestion: violation.suggestion,
        stepIndex,
        stateId: state.id,
      },
      violation.source === 'invariant'
        ? { signal: 'invariant', actionDepth, check: violation.check }
        : undefined,
      key,
    );
  }
}

export function recordCaptureDeltaFindings(
  delta: ReturnType<ActivityMonitor['since']>,
  stateId: string,
  stepIndex: number,
  addFinding: AddFinding,
): void {
  for (const item of delta.consoleErrors) {
    addFinding(
      {
        source: 'deterministic',
        type: 'console_error',
        severity: 'high',
        description: `控制台错误：${truncate(item.text, 400)}`,
        stepIndex,
        stateId,
      },
      { signal: 'console_error', actionDepth: stepIndex, matchText: item.text },
      `det|console|${item.text}`,
    );
  }
  for (const item of delta.pageErrors) {
    addFinding(
      {
        source: 'deterministic',
        type: 'page_error',
        severity: 'high',
        description: `页面异常：${truncate(item.text, 400)}`,
        stepIndex,
        stateId,
      },
      { signal: 'page_error', actionDepth: stepIndex, matchText: item.text },
      `det|pageerror|${item.text}`,
    );
  }
  for (const item of delta.networkFailures) {
    addFinding(
      {
        source: 'deterministic',
        type: 'network_failure',
        severity: 'high',
        description: `网络失败：${String(item.status ?? item.errorText ?? '失败')} ${item.url}`,
        stepIndex,
        stateId,
      },
      { signal: 'network_failure', actionDepth: stepIndex, matchText: item.url },
      `det|network|${item.url}|${item.status ?? item.errorText ?? ''}`,
    );
  }
  for (const item of delta.dialogs) {
    addFinding(
      {
        source: 'autonomous',
        type: 'unexpected_dialog',
        severity: 'medium',
        description: `交互触发意外弹窗（${item.type}）：${truncate(item.message, 300)}`,
        suggestion: '确认该弹窗是否为用户预期行为，避免打断流程',
        stepIndex,
        stateId,
      },
      { signal: 'dialog', actionDepth: stepIndex, matchText: item.message },
      `auto|dialog|${item.message}`,
    );
  }
}
