import type { GovernanceItemState, GovernanceStatus } from './ledger.js';

const STATE_LABEL: Record<GovernanceItemState, string> = {
  valid: '已签署',
  unsigned: '未签署',
  expired: '已到期',
  changed: '已变更',
  invalid: '签名无效',
};

export function renderGovernanceStatus(status: GovernanceStatus): string {
  const lines: string[] = [];
  lines.push(`不可消除项签署 · ${status.project}`);
  lines.push(`台账：${status.ledgerPath}`);
  lines.push(`签署记录：${status.signoffsPath}`);
  lines.push(`密钥：${status.keyPath}${status.hasKey ? '' : '（不存在：未签署项不需要密钥，已有签署无法验证）'}`);
  lines.push(`进度：${status.valid}/${status.items.length} 有效 · 未签署 ${status.unsigned} · 到期 ${status.expired} · 变更 ${status.changed} · 无效 ${status.invalid}`);
  if (status.evidenceLinked > 0 || status.evidenceVerified > 0) {
    lines.push(`证据链绑定：${status.evidenceLinked} 项签署关联运行证据 · 复核通过 ${status.evidenceVerified}`);
  }
  if (status.malformedSignoffs > 0) lines.push(`损坏的签署记录：${status.malformedSignoffs} 行（已跳过并计数）`);
  if (status.orphaned.length > 0) lines.push(`台账中不存在的签署条目：${status.orphaned.join('、')}`);
  lines.push('');
  for (const entry of status.items) {
    const detail = entry.signoff
      ? ` · ${entry.signoff.signer}（${entry.signoff.role}）· ${entry.signoff.expiresAt}`
      : '';
    lines.push(`[${STATE_LABEL[entry.status]}] ${entry.item.id} · ${entry.item.title}${detail}`);
    lines.push(`  责任角色：${entry.item.requiredRole} · ${entry.reason}`);
    if (entry.evidence) {
      lines.push(`  证据链：运行 ${entry.evidence.ref.runId} · SHA-256 ${entry.evidence.ref.evidenceSha256.slice(0, 12)}… · ${entry.evidence.status}`);
    }
  }
  lines.push('');
  lines.push('签署命令示例：');
  for (const entry of status.items.filter((item) => item.status !== 'valid')) {
    lines.push(`  eyeguard governance-sign ${entry.item.id} --by <真实责任人> --role ${entry.item.requiredRole} --expires <日期> [--run <run_id|latest>]`);
  }
  lines.push('');
  lines.push(`边界：${status.boundary}`);
  lines.push(`结论：${status.complete ? '全部不可消除项均在有效期内完成人工签署。' : '未完成：存在未签署、已到期、已变更或签名无效的条目，不能声称覆盖全部不可消除项。'}`);
  return lines.join('\n');
}