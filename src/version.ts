import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// 源码、测试编译（.tmp/test-build/src）与 dist 的相对层级不同：从最近处向上找 package.json。
const candidates = [
  new URL('../package.json', import.meta.url),
  new URL('../../package.json', import.meta.url),
  new URL('../../../package.json', import.meta.url),
];
const manifestUrl = candidates.find((candidate) => existsSync(fileURLToPath(candidate)));
if (!manifestUrl) throw new Error('找不到 package.json，无法读取版本号');
const manifest = JSON.parse(readFileSync(manifestUrl, 'utf8')) as { version?: string };

if (!manifest.version) throw new Error('package.json 缺少 version 字段');

export const VERSION: string = manifest.version;
