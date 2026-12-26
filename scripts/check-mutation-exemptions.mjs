#!/usr/bin/env node
// E-602 变异等价豁免门禁：校验 docs/mutation-exemptions.json 与审计表一致，并核对 Stryker 报告无未登记存活/无覆盖变异。
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EXEMPTIONS_SCHEMA,
  compareManifestToAudit,
  parseMutationAuditMarkdown,
  validateExemptionManifest,
  verifyStrykerReport,
} from './lib/mutation-exemptions.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_MANIFEST = path.join(root, 'docs', 'mutation-exemptions.json');
const DEFAULT_AUDIT = path.join(root, 'docs', 'mutation-survivor-audit.md');

export function knownModulesFromConfig(configFile, rootDir = root) {
  const config = JSON.parse(readFileSync(path.join(rootDir, configFile), 'utf8'));
  return (config.mutate ?? []).map((entry) => path.basename(String(entry)).replace(/\.js$/i, ''));
}

function parseArgs(argv) {
  const args = {
    manifest: DEFAULT_MANIFEST,
    audit: DEFAULT_AUDIT,
    report: undefined,
    module: undefined,
    modules: undefined,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--manifest') args.manifest = path.resolve(argv[++i]);
    else if (arg === '--audit') args.audit = path.resolve(argv[++i]);
    else if (arg === '--report') args.report = path.resolve(argv[++i]);
    else if (arg === '--module') args.module = argv[++i];
    else if (arg === '--modules') args.modules = argv[++i].split(',').map((item) => item.trim()).filter(Boolean);
    else if (arg === '--json') args.json = true;
    else if (arg === '--help' || arg === '-h') {
      console.log('用法：node scripts/check-mutation-exemptions.mjs [--manifest <json>] [--audit <md>] [--report <stryker.json> --module <name>] [--modules a,b] [--json]');
      process.exit(0);
    } else throw new Error(`未知参数：${arg}`);
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(args.manifest, 'utf8'));
  } catch (error) {
    console.error(`[mutation-exemptions] 无法读取豁免清单 ${args.manifest}：${error.message}`);
    return 2;
  }
  const knownModules = args.modules ?? [
    'verdict-engine', 'matrices', 'evaluate', 'diff-compare', 'diff-adapter',
    'baseline', 'spec', 'report', 'config', 'run',
  ];
  const validation = validateExemptionManifest(manifest, knownModules);
  const rows = parseMutationAuditMarkdown(readFileSync(args.audit, 'utf8'));
  const comparison = compareManifestToAudit(manifest, rows);
  const result = {
    schema: 'eyeguard.mutation-exemptions-check/1',
    manifest: args.manifest,
    audit: args.audit,
    total: validation.total,
    modules: validation.modules,
    statuses: validation.statuses,
    validation,
    comparison,
    report: undefined,
    passed: validation.passed && comparison.passed,
  };
  if (args.report) {
    if (!args.module) throw new Error('--report 必须与 --module 一起使用');
    let report;
    try {
      report = JSON.parse(readFileSync(args.report, 'utf8'));
    } catch (error) {
      console.error(`[mutation-exemptions] 无法读取 Stryker 报告 ${args.report}：${error.message}`);
      return 2;
    }
    const verified = verifyStrykerReport(report, args.module, manifest);
    result.report = { module: args.module, file: args.report, ...verified };
    result.passed = result.passed && verified.passed;
  }
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`[mutation-exemptions] 豁免清单 ${result.total} 条（${Object.entries(result.modules).map(([m, c]) => `${m}:${c}`).join('、')}）`);
    if (!validation.passed) for (const error of validation.errors) console.error(`  - ${error}`);
    if (!comparison.passed) for (const error of comparison.errors) console.error(`  - ${error}`);
    if (result.report) {
      console.log(`[mutation-exemptions] ${args.module} 报告：存活/无覆盖 ${result.report.survivors}，已登记 ${result.report.registered}，未登记 ${result.report.unregistered.length}`);
      for (const error of result.report.errors) console.error(`  - ${error}`);
    }
    console.log(result.passed ? '[mutation-exemptions] PASS' : '[mutation-exemptions] FAIL');
  }
  return result.passed ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(`[mutation-exemptions] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
