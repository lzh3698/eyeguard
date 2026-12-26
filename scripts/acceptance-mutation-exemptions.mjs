// E-602 验收：豁免清单机器校验（370 条、位置/理由/判定/审计人/复核方式/签名/唯一性）、与审计表一致，
// 新增未登记存活/无覆盖变异使门禁失败，已登记变异按签名匹配通过；mutation-gate 已接入报告核对。
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checker = path.join(root, 'scripts', 'check-mutation-exemptions.mjs');
const manifestPath = path.join(root, 'docs', 'mutation-exemptions.json');
const auditPath = path.join(root, 'docs', 'mutation-survivor-audit.md');

const checks = [];
let failed = 0;
function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}
function run(args) {
  return spawnSync(process.execPath, [checker, ...args], { cwd: root, encoding: 'utf8', timeout: 60000, windowsHide: true });
}
function parse(text) {
  try { return JSON.parse(text); } catch { return {}; }
}
function reportForEntries(module, entries, extraMutants = []) {
  const files = {};
  for (const entry of entries) {
    const prefix = `${entry.file}|${entry.mutator}|${entry.status}|`;
    const signature = entry.signature ?? '';
    if (!signature.startsWith(prefix)) throw new Error(`签名格式不匹配：${entry.module}#${entry.id}`);
    const replacement = signature.slice(prefix.length);
    const fileKey = `.tmp/test-build/${entry.file}`;
    files[fileKey] = files[fileKey] ?? { source: '', mutants: [] };
    files[fileKey].mutants.push({
      id: String(entry.id),
      status: entry.status,
      mutatorName: entry.mutator,
      replacement,
      location: { start: { line: entry.line ?? 1 } },
    });
  }
  for (const extra of extraMutants) {
    const fileKey = `.tmp/test-build/${extra.file ?? 'src/verdict/engine.js'}`;
    files[fileKey] = files[fileKey] ?? { source: '', mutants: [] };
    files[fileKey].mutants.push({
      id: String(extra.id),
      status: extra.status,
      mutatorName: extra.mutator ?? 'StringLiteral',
      replacement: extra.replacement ?? '"UNREGISTERED"',
      location: { start: { line: extra.line ?? 1 } },
    });
  }
  return { schemaVersion: '1', files };
}

async function main() {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const real = run(['--json']);
  const realReport = parse(real.stdout);
  record(
    '豁免清单机器校验：370 条真实豁免全部字段完整（位置/理由/判定/审计人/复核方式/签名/日期）且与审计表一致',
    real.status === 0
      && realReport.schema === 'eyeguard.mutation-exemptions-check/1'
      && realReport.passed === true
      && realReport.total === 370
      && realReport.statuses?.Survived === 330
      && realReport.statuses?.NoCoverage === 40
      && realReport.validation?.passed === true
      && realReport.comparison?.passed === true
      && manifest.entries?.every((entry) => entry.auditor && entry.reviewMethod && entry.reason && entry.file && entry.line > 0 && entry.signature),
    `exit=${real.status}, total=${realReport.total}, survived=${realReport.statuses?.Survived}, noCov=${realReport.statuses?.NoCoverage}`,
  );

  const temp = await mkdtemp(path.join(os.tmpdir(), 'eyeguard-exemptions-'));
  try {
    const verdictEntries = manifest.entries.filter((entry) => entry.module === 'verdict-engine');
    const first = verdictEntries[0];
    const registeredReport = path.join(temp, 'registered.json');
    await writeFile(registeredReport, JSON.stringify(reportForEntries('verdict-engine', [first])), 'utf8');
    const okReport = run(['--report', registeredReport, '--module', 'verdict-engine', '--json']);
    const okJson = parse(okReport.stdout);
    record(
      'Stryker 报告核对：已登记存活变异按签名匹配通过，Killed 不计入豁免',
      okReport.status === 0
        && okJson.report?.passed === true
        && okJson.report?.survivors === 1
        && okJson.report?.registered === 1
        && okJson.report?.unregistered?.length === 0,
      `exit=${okReport.status}, survivors=${okJson.report?.survivors}`,
    );

    const newSurvivor = path.join(temp, 'new-survivor.json');
    await writeFile(newSurvivor, JSON.stringify(reportForEntries('verdict-engine', [first], [
      { id: 99999, status: 'Survived', mutator: 'StringLiteral', replacement: '"NEW_UNREGISTERED"' },
      { id: 88888, status: 'NoCoverage', mutator: 'BooleanLiteral', replacement: 'true' },
    ])), 'utf8');
    const failReport = run(['--report', newSurvivor, '--module', 'verdict-engine', '--json']);
    const failJson = parse(failReport.stdout);
    record(
      '新增未登记存活/无覆盖变异门禁失败并列出未登记项',
      failReport.status === 1
        && failJson.passed === false
        && failJson.report?.unregistered?.some((item) => String(item.id) === '99999' && item.status === 'Survived')
        && failJson.report?.unregistered?.some((item) => String(item.id) === '88888' && item.status === 'NoCoverage')
        && failJson.report?.errors?.some((line) => line.includes('verdict-engine#99999')),
      `exit=${failReport.status}, unregistered=${failJson.report?.unregistered?.length}`,
    );

    const badManifest = path.join(temp, 'bad-manifest.json');
    const missingAuditor = structuredClone(manifest);
    delete missingAuditor.entries[0].auditor;
    await writeFile(badManifest, JSON.stringify(missingAuditor), 'utf8');
    const failManifest = run(['--manifest', badManifest, '--json']);
    const failManifestJson = parse(failManifest.stdout);
    record(
      '清单字段缺失（审计人）或重复条目失败闭合',
      failManifest.status === 1
        && failManifestJson.passed === false
        && failManifestJson.validation?.errors?.some((line) => line.includes('缺少审计人')),
      `exit=${failManifest.status}, errors=${failManifestJson.validation?.errors?.length}`,
    );

    const duplicate = structuredClone(manifest);
    duplicate.entries[1].module = duplicate.entries[0].module;
    duplicate.entries[1].id = duplicate.entries[0].id;
    await writeFile(badManifest, JSON.stringify(duplicate), 'utf8');
    const dup = run(['--manifest', badManifest, '--json']);
    record(
      '重复 module#id 豁免条目失败闭合',
      dup.status === 1 && parse(dup.stdout).validation?.errors?.some((line) => line.includes('重复豁免条目')),
      `exit=${dup.status}`,
    );

    const badAudit = path.join(temp, 'bad-audit.md');
    const auditText = await readFile(auditPath, 'utf8');
    await writeFile(badAudit, auditText.replace('| `verdict-engine` | 4 | Survived |', '| `verdict-engine` | 4 | NoCoverage |'), 'utf8');
    const diverge = run(['--audit', badAudit, '--json']);
    record(
      '审计表与机器清单状态漂移失败闭合（防止只改文档不改清单）',
      diverge.status === 1 && parse(diverge.stdout).comparison?.errors?.some((line) => line.includes('位置/状态不一致')),
      `exit=${diverge.status}`,
    );

    const gateSource = await readFile(path.join(root, 'scripts', 'mutation-gate.mjs'), 'utf8');
    const gateCheck = spawnSync(process.execPath, [path.join(root, 'scripts', 'mutation-gate.mjs'), '--check'], { cwd: root, encoding: 'utf8', timeout: 60000, windowsHide: true });
    record(
      'mutation-gate 已接入未登记存活报告核对且注册表自检通过',
      gateSource.includes('verifyStrykerReport') && gateSource.includes('未登记的存活/无覆盖变异') && gateCheck.status === 0,
      `gateCheck=${gateCheck.status}`,
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }

  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`等价豁免验收脚本异常：${error.stack ?? error.message}`);
  process.exitCode = 1;
});