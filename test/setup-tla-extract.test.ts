import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

interface SetupModule {
  extractZip: (zip: string, destination: string) => void;
}

// CI shard 5 曾因 PowerShell 7 的 Expand-Archive 缺少三参数重载而失败；
// 这里直接验证工具链解压不再依赖该 cmdlet，且每次解压前会清理半成品目录。
test('C-CI-01 TLA+ 工具链解压不依赖 Expand-Archive 且清理半成品', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('Expand-Archive 缺陷仅在 Windows 复现');
    return;
  }

  // 测试从仓库根目录运行（npm test），直接用 cwd 定位脚本，避免编译产物层级影响。
  const scriptUrl = pathToFileURL(path.resolve('scripts', 'setup-tla.mjs')).href;
  const module = await import(scriptUrl) as SetupModule;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-tla-extract-'));
  try {
    const source = path.join(dir, 'src');
    const javaDir = path.join(source, 'jdk-17.0.21.1+2-jre', 'bin');
    await mkdir(javaDir, { recursive: true });
    await writeFile(path.join(javaDir, 'java.exe'), 'stub-java', 'utf8');

    const zip = path.join(dir, 'jre17.zip');
    const packed = spawnSync('tar.exe', ['-a', '-c', '-f', zip, '-C', source, '.'], { encoding: 'utf8' });
    assert.equal(packed.status, 0, packed.stderr);
    assert.ok(existsSync(zip));

    const destination = path.join(dir, 'jre');
    await mkdir(destination, { recursive: true });
    await writeFile(path.join(destination, 'stale-partial-file.txt'), 'left-over', 'utf8');

    module.extractZip(zip, destination);

    const extracted = path.join(destination, 'jdk-17.0.21.1+2-jre', 'bin', 'java.exe');
    assert.ok(existsSync(extracted), `解压后应存在 ${extracted}`);
    assert.equal(existsSync(path.join(destination, 'stale-partial-file.txt')), false, '解压前应清空半成品目录');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
