export function parseBudgetDuration(input: string): number {
  const match = /^(\d+(?:\.\d+)?)\s*(s|m|h)?$/i.exec(input.trim());
  if (!match) {
    throw new Error(`无效的时间预算：${input}（示例：10m、90s、0.5h）`);
  }
  const value = Number(match[1]);
  const unit = (match[2] ?? 'm').toLowerCase();
  const minutes = unit === 's' ? value / 60 : unit === 'h' ? value * 60 : value;
  const rounded = Math.ceil(minutes);
  if (!Number.isFinite(rounded) || rounded < 1 || rounded > 600) {
    throw new Error('时间预算必须在 1 秒到 600 分钟之间');
  }
  return rounded;
}
