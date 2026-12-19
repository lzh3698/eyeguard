import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { readLibraryReport, snapshotLibraryReport } from '../src/adapters/library.js';

test('D-303：FAT/exFAT 同秒 mtime 边界不误判新报告，也不放行未变旧产物', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-library-mtime-'));
  const report = path.join(dir, 'report.json');
  try {
    const startedAt = Date.now();
    const truncated = new Date(startedAt - 1000);

    // 1) 运行前不存在：本次新建的报告即使 mtime 被粗粒度文件系统截断到 startedAt 之前，也接受
    const absent = await snapshotLibraryReport(report);
    assert.equal(absent.existed, false);
    await writeFile(report, '{"v":1}', 'utf8');
    await utimes(report, truncated, truncated);
    assert.deepEqual(
      await readLibraryReport(report, startedAt, undefined, absent),
      { report: { v: 1 } },
    );

    // 2) 运行前已存在且内容/大小/mtime 未变：即使落在 2s 容差内也判旧产物
    const unchanged = await snapshotLibraryReport(report);
    assert.equal(unchanged.existed, true);
    assert.equal(typeof unchanged.sha256, 'string');
    const stale = await readLibraryReport(report, startedAt, undefined, unchanged);
    assert.equal(stale.report, undefined);
    assert.match(stale.reportError ?? '', /早于本次运行，可能是旧产物/);

    // 3) 运行前已存在、本次重写为同长度不同内容且 mtime 被截断为同一秒：内容指纹识别为已更新
    const beforeRewrite = await snapshotLibraryReport(report);
    await writeFile(report, '{"v":2}', 'utf8');
    await utimes(report, truncated, truncated);
    const rewritten = await readLibraryReport(report, startedAt, undefined, beforeRewrite);
    assert.equal(rewritten.reportError, undefined);
    assert.deepEqual(rewritten.report, { v: 2 });

    // 4) 超出 2s 容差：即便快照显示有变化也拒绝，避免放行真正陈旧的产物
    const startedLater = startedAt + 5000;
    const tooOld = await readLibraryReport(report, startedLater, undefined, beforeRewrite);
    assert.equal(tooOld.report, undefined);
    assert.match(tooOld.reportError ?? '', /早于本次运行，可能是旧产物/);

    // 5) 未提供运行前快照时保持严格旧语义
    const strict = await readLibraryReport(report, startedAt);
    assert.equal(strict.report, undefined);
    assert.match(strict.reportError ?? '', /早于本次运行，可能是旧产物/);

    // 6) 新报告即使 mtime 截断，非法 JSON 仍按解析错误闭合
    const invalidPath = path.join(dir, 'invalid.json');
    const invalidAbsent = await snapshotLibraryReport(invalidPath);
    await writeFile(invalidPath, 'not-json', 'utf8');
    await utimes(invalidPath, truncated, truncated);
    const invalid = await readLibraryReport(invalidPath, startedAt, undefined, invalidAbsent);
    assert.equal(invalid.report, undefined);
    assert.match(invalid.reportError ?? '', /不是合法 JSON/);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
