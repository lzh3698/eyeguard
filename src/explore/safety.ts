import type { Config } from '../types.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]']);

export function isLocalUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'file:') return true;
    return LOCAL_HOSTS.has(parsed.hostname) || parsed.hostname.endsWith('.localhost');
  } catch {
    return false;
  }
}

export function chaosSafetyError(config: Config, enabled: boolean): string | undefined {
  if (!enabled) return undefined;
  if (config.explorer.chaos.allowOnProduction) return undefined;
  if (isLocalUrl(config.baseUrl)) return undefined;
  return `base_url「${config.baseUrl}」不是本机地址；混沌探索默认禁止在非本地环境运行，确需运行时设置 explorer.chaos.allow_on_production: true`;
}
