// 场景公共小工具（D-102 从 run.ts 拆出，避免 pipeline 模块回引 run.ts）。
import type { CaptureResult } from '../types.js';

export function emptyCapture(): CaptureResult {
  return { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] };
}
