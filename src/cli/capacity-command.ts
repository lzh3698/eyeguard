// E-503 容量/泄漏/SLO 复核 CLI：采样资源曲线、环境指纹匹配与显式未采集边界；不把主机噪声当代码回归。
import type { Command } from 'commander';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  CAPACITY_SCHEMA,
  CAPACITY_BOUNDARY,
  collectResourceSeries,
  evaluateSlo,
  hostEnvironment,
  type SloTarget,
} from '../perf/capacity.js';
import { evaluateBaselineEnvironment, environmentFingerprint } from '../perf/gate.js';

interface CapacityOptions {
  baseline?: string;
  samples?: string;
  intervalMs?: string;
  slo?: string;
  metrics?: string;
  out?: string;
  json?: boolean;
}

export function registerCapacityCommand(program: Command): void {
  program
    .command('capacity')
    .description('E-503 容量与泄漏复核：采样资源曲线/泄漏趋势、平台硬件基线匹配与 SLO 回归；明示未采集边界')
    .option('--baseline <file>', '性能基线文件（默认 docs/perf-baseline.json）', 'docs/perf-baseline.json')
    .option('--samples <n>', '资源采样点数（2~50）', '4')
    .option('--interval-ms <n>', '采样间隔毫秒（0~10000）', '25')
    .option('--slo <file>', 'SLO 目标 JSON（数组 [{name,metric,comparator,target}]）')
    .option('--metrics <file>', 'SLO 指标 JSON 对象（如 {"p95Ms":123,"errorRate":0}）')
    .option('--out <file>', '输出 JSON 报告')
    .option('--json', '输出 JSON 报告')
    .action(async (options: CapacityOptions) => {
      const probeDir = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-capacity-'));
      try {
        const samples = Number(options.samples ?? '4');
        const intervalMs = Number(options.intervalMs ?? '25');
        if (!Number.isInteger(samples) || samples < 2 || samples > 50) throw new Error('--samples 必须是 2~50 的整数');
        if (!Number.isInteger(intervalMs) || intervalMs < 0 || intervalMs > 10000) throw new Error('--interval-ms 必须是 0~10000 的整数');
        const environment = hostEnvironment();
        const fingerprint = environmentFingerprint(environment);
        const baselinePath = path.resolve(options.baseline ?? 'docs/perf-baseline.json');
        let baselineReport: Record<string, unknown>;
        try {
          const baseline = JSON.parse(await readFile(baselinePath, 'utf8')) as Record<string, unknown>;
          const compat = evaluateBaselineEnvironment(baseline as never, environment);
          baselineReport = {
            path: options.baseline ?? 'docs/perf-baseline.json',
            present: true,
            compatible: compat.compatible,
            status: compat.status,
            baselineFingerprint: baseline.hardwareFingerprint ?? null,
            currentFingerprint: fingerprint,
            reasons: compat.reasons,
          };
        } catch (error) {
          baselineReport = {
            path: options.baseline ?? 'docs/perf-baseline.json',
            present: false,
            compatible: false,
            status: 'missing_baseline',
            reasons: [`读取基线失败：${(error as Error).message}`],
          };
        }
        await mkdir(probeDir, { recursive: true });
        const leaks = await collectResourceSeries({ samples, intervalMs, tempDir: probeDir });
        let slo: ReturnType<typeof evaluateSlo> | undefined;
        let sloTargets: SloTarget[] = [];
        if (options.slo) {
          const rawTargets = JSON.parse(await readFile(path.resolve(options.slo), 'utf8')) as unknown;
          if (!Array.isArray(rawTargets)) throw new Error('--slo 文件必须是 JSON 数组');
          sloTargets = rawTargets as SloTarget[];
          let metrics: Record<string, number | undefined> = {};
          if (options.metrics) {
            const rawMetrics = JSON.parse(await readFile(path.resolve(options.metrics), 'utf8')) as unknown;
            if (!rawMetrics || typeof rawMetrics !== 'object' || Array.isArray(rawMetrics)) throw new Error('--metrics 文件必须是 JSON 对象');
            metrics = rawMetrics as Record<string, number | undefined>;
          }
          slo = evaluateSlo(metrics, sloTargets);
        }
        const verdict = leaks.status === 'leak_suspected' || (slo && !slo.passed) ? 'needs_review' : 'ok';
        const report = {
          schema: CAPACITY_SCHEMA,
          generatedAt: new Date().toISOString(),
          environment,
          environmentFingerprint: fingerprint,
          baseline: baselineReport,
          leaks,
          ...(slo ? { slo: { targets: sloTargets.length, evaluation: slo } } : { slo: null }),
          verdict,
          verdictImpact: verdict === 'ok' ? 'none' : 'needs_review',
          boundary: CAPACITY_BOUNDARY,
        };
        if (options.out) await writeFile(path.resolve(options.out), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
        if (options.json) console.log(JSON.stringify(report, null, 2));
        else {
          console.log(`容量复核：${verdict}（环境 ${fingerprint} · 基线 ${String(baselineReport.status)}）`);
          console.log(`资源曲线：${leaks.status} · 采样 ${leaks.samples.length} 点 · RSS 斜率 ${leaks.slopes.rssBytesPerSec} B/s · heap 斜率 ${leaks.slopes.heapUsedBytesPerSec} B/s`);
          if (leaks.findings.length > 0) for (const finding of leaks.findings) console.log(`- ${finding}`);
          console.log(`已采集：${leaks.collected.join(', ')}`);
          console.log(`未采集边界：${leaks.notCollected.join(', ')}`);
          if (slo) console.log(`SLO：${slo.passed ? '通过' : '违反'}（${slo.items.map((item) => item.detail).join('；')}）`);
          console.log(`边界：${CAPACITY_BOUNDARY}`);
        }
        process.exitCode = verdict === 'ok' ? 0 : 1;
      } catch (error) {
        console.error(`错误：${(error as Error).message}`);
        process.exitCode = 2;
      } finally {
        await rm(probeDir, { recursive: true, force: true }).catch(() => undefined);
      }
    });
}