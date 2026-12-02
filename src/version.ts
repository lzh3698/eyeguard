import { readFileSync } from 'node:fs';

const manifest = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version?: string };

if (!manifest.version) throw new Error('package.json 缺少 version 字段');

export const VERSION: string = manifest.version;
