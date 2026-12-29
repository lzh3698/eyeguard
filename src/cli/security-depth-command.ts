// E-204 安全审查深度 CLI：VEX 应用、漏洞可达性与密钥历史/轮换检查。
import type { Command } from 'commander';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { SecurityFinding } from '../types.js';
import { inventoryProject } from '../security/common.js';
import {
  SECURITY_DEPTH_BOUNDARY,
  analyzeVulnerabilityReachability,
  applyVexToFindings,
  parseVexDocument,
  scanSecretHistoryAndRotation,
  type SecretHistoryInput,
} from '../security/depth.js';
import { DEPTH_DYNAMIC_BOUNDARY, runSecurityDepthDynamic } from '../security/depth-dynamic.js';

interface SecurityDepthOptions {
  target: string;
  findings?: string;
  vex?: string;
  history?: string;
  dynamic?: string;
  authorize?: string;
  allowProduction?: boolean;
  maxRotationDays?: string;
  out?: string;
  json?: boolean;
}

async function readJsonFile(file: string, label: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path.resolve(file), 'utf8')) as unknown;
  } catch (error) {
    throw new Error(`${label} 读取或解析失败：${(error as Error).message}`);
  }
}

export function registerSecurityDepthCommand(program: Command): void {
  program
    .command('security-depth')
    .description('E-204 安全审查深度：VEX 声明应用、依赖漏洞可达性静态分析与密钥历史/轮换检查（显式边界，不冒充完整渗透）')
    .requiredOption('--target <dir>', '待审查项目目录（静态源码清单范围）')
    .option('--findings <file>', '依赖安全 finding JSON 数组（应用 VEX 并分析可达性）')
    .option('--vex <file>', 'CycloneDX VEX 或 OpenVEX JSON 文档')
    .option('--history <file>', '密钥历史快照 JSON（{revisions,currentFiles?,maxRotationDays?,now?}）')
    .option('--dynamic <file>', '显式授权的动态深度 spec JSON（BOLA/状态化 fuzz/并发重放幂等/回调确认）')
    .option('--authorize <reference>', '动态深度测试授权依据（非空；未提供时拒绝执行 --dynamic）')
    .option('--allow-production', '允许动态深度目标为非本机地址（默认仅允许 localhost/127.0.0.1/::1）')
    .option('--max-rotation-days <n>', '密钥轮换期限天数（覆盖 history 文件中的设置）')
    .option('--out <file>', '输出 JSON 报告')
    .option('--json', '输出 JSON 报告')
    .action(async (options: SecurityDepthOptions) => {
      try {
        const target = path.resolve(options.target);
        const inventory = await inventoryProject(target);
        const inventoryReport = {
          files: inventory.files.length,
          errors: inventory.errors,
          truncated: inventory.truncated,
        };
        let findings: SecurityFinding[] = [];
        if (options.findings) {
          const raw = await readJsonFile(options.findings, '--findings');
          if (!Array.isArray(raw)) throw new Error('--findings 文件必须是 JSON 数组');
          findings = raw as SecurityFinding[];
        }
        let vex: ReturnType<typeof parseVexDocument> | undefined;
        let vexApplication: ReturnType<typeof applyVexToFindings> | undefined;
        if (options.vex) {
          if (!options.findings) throw new Error('--vex 需要同时提供 --findings 才能应用声明');
          vex = parseVexDocument(await readJsonFile(options.vex, '--vex'));
          vexApplication = applyVexToFindings(findings, vex.statements);
          findings = vexApplication.active;
        }
        const reachability = analyzeVulnerabilityReachability(findings, inventory.files, {
          truncated: inventory.truncated || inventory.errors.length > 0,
        });
        let secretHistory: ReturnType<typeof scanSecretHistoryAndRotation> | undefined;
        if (options.history) {
          const raw = await readJsonFile(options.history, '--history');
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('--history 文件必须是 JSON 对象');
          const input = raw as SecretHistoryInput;
          if (options.maxRotationDays !== undefined) {
            const days = Number(options.maxRotationDays);
            if (!Number.isFinite(days) || days <= 0) throw new Error('--max-rotation-days 必须是正数');
            input.maxRotationDays = days;
          }
          secretHistory = scanSecretHistoryAndRotation(input);
        }
        let dynamicReport: Awaited<ReturnType<typeof runSecurityDepthDynamic>> | undefined;
        if (options.dynamic) {
          if (!options.authorize || !options.authorize.trim()) throw new Error('--dynamic 必须同时提供非空 --authorize 授权依据');
          const rawDynamic = await readJsonFile(options.dynamic, '--dynamic');
          if (rawDynamic && typeof rawDynamic === 'object' && !Array.isArray(rawDynamic)) {
            const baseUrl = (rawDynamic as { baseUrl?: unknown }).baseUrl;
            if (typeof baseUrl === 'string') {
              let host = '';
              try { host = new URL(baseUrl).hostname.toLowerCase(); } catch { host = ''; }
              const local = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host);
              if (!local && !options.allowProduction) throw new Error('动态深度目标不是本机地址；需显式 --allow-production 才允许');
            }
          }
          dynamicReport = await runSecurityDepthDynamic(rawDynamic);
        }
        const depthFindings = secretHistory?.findings ?? [];
        const dynamicFindings = dynamicReport?.findings ?? [];
        const materialFindings = [
          ...findings.filter((item) => item.severity === 'critical' || item.severity === 'high'),
          ...depthFindings.filter((item) => item.severity === 'critical' || item.severity === 'high' || item.severity === 'medium'),
          ...dynamicFindings.filter((item) => item.severity === 'critical' || item.severity === 'high' || item.severity === 'medium'),
        ];
        const dynamicIncomplete = (dynamicReport?.incomplete.length ?? 0) > 0;
        const incomplete = inventory.errors.length > 0 || inventory.truncated || (vex?.ignored.length ?? 0) > 0 || dynamicIncomplete;
        const verdict = materialFindings.length > 0 ? 'needs_review' : incomplete ? 'incomplete' : 'ok';
        const report = {
          schema: 'eyguard.security-depth-report/1',
          generatedAt: new Date().toISOString(),
          target,
          inventory: inventoryReport,
          vex: vex ? { statements: vex.statements.length, ignored: vex.ignored, application: vexApplication } : null,
          reachability,
          secretHistory: secretHistory ?? null,
          dynamic: dynamicReport
            ? { ...dynamicReport, authorization: options.authorize, boundary: DEPTH_DYNAMIC_BOUNDARY }
            : null,
          summary: {
            activeFindings: findings.length,
            depthFindings: depthFindings.length,
            dynamicFindings: dynamicFindings.length,
            materialFindings: materialFindings.length,
            verdict,
          },
          boundary: SECURITY_DEPTH_BOUNDARY,
        };
        const text = JSON.stringify(report, null, 2);
        if (options.out) await writeFile(path.resolve(options.out), `${text}\n`, 'utf8');
        if (options.json) console.log(text);
        else {
          console.log(`安全审查深度：${verdict}（扫描文件 ${inventory.files.length} 个${inventory.truncated ? '，已截断' : ''}）`);
          if (vex) console.log(`VEX：声明 ${vex.statements.length} 条，忽略 ${vex.ignored.length} 条，抑制 ${vexApplication?.suppressed.length ?? 0} 个 finding`);
          if (reachability.length > 0) {
            for (const item of reachability) console.log(`- 可达性 ${item.reachability}：${item.package}（${item.cves.join(',') || '无 CVE'}）`);
          }
          if (secretHistory) {
            console.log(`密钥历史：未轮换 ${secretHistory.activeUnrotated}，已轮换/移除 ${secretHistory.rotated}，finding ${secretHistory.findings.length}`);
          }
          if (dynamicReport) {
            console.log(`动态深度：请求 ${dynamicReport.requests} 个，检查 ${dynamicReport.checks.length} 项，finding ${dynamicReport.findings.length}${dynamicReport.incomplete.length > 0 ? `，不完整 ${dynamicReport.incomplete.length} 项` : ''}`);
            for (const line of dynamicReport.incomplete.slice(0, 5)) console.log(`- 不完整：${line}`);
          }
          if (inventory.errors.length > 0) console.log(`扫描不完整：${inventory.errors.slice(0, 3).join('；')}`);
          if (inventory.truncated) console.log('扫描不完整：达到文件/字节预算上限');
          console.log(`边界：${SECURITY_DEPTH_BOUNDARY}`);
        }
        process.exitCode = verdict === 'ok' ? 0 : 1;
      } catch (error) {
        console.error(`错误：${(error as Error).message}`);
        process.exitCode = 2;
      }
    });
}
