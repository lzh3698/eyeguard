// E-201 验收：代码缺陷基准集（危险模式/注入/密钥/复杂度/重复/死代码/API 兼容/依赖可达性）统计 recall/false pass；
// 干净对照零误报；密钥脱敏；外部工具失败/不可用/成功标准化 JSON findings 状态显式可见。
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-code-review');

const checks = [];
let failed = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function runCli(args) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
  });
}

function parseJson(text) {
  try { return JSON.parse(text); } catch { return {}; }
}

async function writeFiles(base, files) {
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(base, rel);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, 'utf8');
  }
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  const cleanDir = path.join(tempDir, 'clean');
  await writeFiles(cleanDir, {
    'package.json': JSON.stringify({ name: 'clean-fixture', dependencies: { 'used-pkg': '1.0.0' } }),
    'src/index.ts': "import { helper } from './helper.js';\nimport { run } from 'used-pkg';\nexport function main(value: number): number {\n  return helper(value) + run();\n}\n",
    'src/helper.ts': 'export function helper(value: number): number {\n  return value + 1;\n}\n',
  });
  const clean = runCli(['code-review', '--target', cleanDir, '--json']);
  const cleanReport = parseJson(clean.stdout);
  record(
    '干净代码对照零误报：通过且 findings 为空',
    clean.status === 0
      && cleanReport.schema === 'eyeguard.code-review/1'
      && cleanReport.passed === true
      && cleanReport.verdictImpact === 'none'
      && cleanReport.findings?.length === 0
      && cleanReport.scannedFiles === 2,
    `exit=${clean.status}, findings=${cleanReport.findings?.length}`,
  );

  const defectDir = path.join(tempDir, 'defects');
  const baselineDir = path.join(tempDir, 'baseline');
  const complex = Array.from({ length: 12 }, (_, index) => `  if (x === ${index}) return ${index};`).join('\n');
  const duplicated = `export function a() {
  const one = 1;
  const two = 2;
  const three = 3;
  const four = 4;
  const five = 5;
  return one + two + three + four + five;
}
export function b() {
  const one = 1;
  const two = 2;
  const three = 3;
  const four = 4;
  const five = 5;
  return one + two + three + four + five;
}
`;
  const secret = 'super-secret-code-value-201';
  await writeFiles(defectDir, {
    'package.json': JSON.stringify({ name: 'defect-fixture', dependencies: { 'unused-dep': '1.0.0' } }),
    'src/dangerous.ts': `export function run(db: any, input: string, id: string) {
  eval(input);
  db.query(\`SELECT * FROM users WHERE id = \${id}\`);
  return input;
}
export function render(el: any, name: string) {
  el.innerHTML = \`<b>\${name}</b>\`;
}
`,
    'src/secret.ts': `export const API_TOKEN = '${secret}';\n`,
    'src/catch.ts': 'export function parse(x: string) { try { return JSON.parse(x); } catch {} }\n',
    'src/complex.ts': `export function complex(x: number) {\n${complex}\n  return -1;\n}\n`,
    'src/duplicate.ts': duplicated,
    'src/dead.ts': "export function stop() {\n  return 1;\n  console.log('never');\n}\n",
    'src/unused.ts': "import { something } from './other.js';\nexport const value = 1;\n",
    'src/deps.ts': "import { x } from 'missing-pkg';\nexport const y = x;\n",
    'src/api.ts': 'export const kept = 1;\n',
    'emit-findings.mjs': "console.log(JSON.stringify([{ ruleId: 'X1', message: '外部规则命中', file: 'src/dangerous.ts', line: 2, severity: 'high' }]));\n",
  });
  await writeFiles(baselineDir, {
    'src/api.ts': 'export const kept = 1;\nexport function removedFn() {}\n',
  });

  const defectOut = path.join(tempDir, 'code-report.json');
  const defect = runCli([
    'code-review', '--target', defectDir, '--baseline', baselineDir,
    '--tool', 'missing-ext=definitely-missing-tool-xyz --check',
    '--out', defectOut, '--json',
  ]);
  const defectReport = parseJson(defect.stdout);
  const savedText = await readFile(defectOut, 'utf8');
  const expectedSeeded = [
    'CODE-DANGEROUS-EVAL',
    'CODE-SQL-INJECTION',
    'CODE-XSS-SINK',
    'CODE-HARDCODED-SECRET',
    'CODE-EMPTY-CATCH',
    'CODE-COMPLEXITY',
    'CODE-DUPLICATION',
    'CODE-DEAD-CODE',
    'CODE-API-REMOVED',
    'CODE-DEP-MISSING',
    'CODE-DEP-UNUSED',
    'CODE-TOOL-FAILED',
  ];
  const summary = defectReport.summary ?? {};
  const detected = expectedSeeded.filter((rule) => (summary[rule] ?? 0) > 0);
  const falsePass = expectedSeeded.length - detected.length;
  const falsePositive = cleanReport.findings?.length ?? -1;
  const recall = Number(((detected.length / expectedSeeded.length) * 100).toFixed(2));
  record(
    '代码缺陷基准集：分域注入缺陷全部检出，recall=100% / falsePass=0 / falsePositive=0',
    defect.status === 2
      && defectReport.passed === false
      && recall === 100
      && falsePass === 0
      && falsePositive === 0
      && defectReport.findings?.some((finding) => finding.ruleId === 'EXT:missing-ext:X1' || finding.ruleId === 'CODE-TOOL-FAILED'),
    `recall=${recall}, falsePass=${falsePass}, falsePositive=${falsePositive}, detected=${detected.length}/${expectedSeeded.length}`,
  );
  record(
    '标准 finding 与证据：每类带 ruleId/category/severity/verdictImpact/文件行号，材料性升级',
    (defectReport.findings ?? []).every((finding) => finding.ruleId && finding.category && finding.severity
      && ['none', 'needs_review', 'blocked'].includes(finding.verdictImpact) && finding.file && finding.message && finding.evidence)
      && (defectReport.findings ?? []).filter((f) => f.severity === 'critical' || f.severity === 'high').every((f) => f.verdictImpact === 'blocked')
      && (defectReport.findings ?? []).filter((f) => f.severity === 'medium').every((f) => f.verdictImpact === 'needs_review'),
    `findings=${defectReport.findings?.length}, counts=${JSON.stringify(defectReport.counts)}`,
  );
  record(
    '密钥脱敏：明文密钥不进入 stdout 与 JSON 落盘',
    !defect.stdout.includes(secret)
      && !savedText.includes(secret)
      && (defectReport.findings ?? []).filter((f) => f.ruleId === 'CODE-HARDCODED-SECRET').every((f) => f.evidence.includes('[REDACTED')),
    `leak=${defect.stdout.includes(secret) || savedText.includes(secret)}`,
  );
  record(
    '外部工具不可用显式可见：tools 状态 unavailable 且产生阻断 finding（不静默 pass）',
    defectReport.tools?.length === 1
      && defectReport.tools[0]?.name === 'missing-ext'
      && defectReport.tools[0]?.status === 'unavailable'
      && defectReport.findings?.some((finding) => finding.ruleId === 'CODE-TOOL-FAILED' && finding.source === 'external'),
    `tool=${defectReport.tools?.[0]?.status}`,
  );

  const toolDir = path.join(tempDir, 'tool-ok');
  await writeFiles(toolDir, {
    'src/app.ts': 'export const value = 1;\n',
    'emit-findings.mjs': "console.log(JSON.stringify({ findings: [{ ruleId: 'X1', message: '外部规则命中', file: 'src/app.ts', line: 1, severity: 'high' }] }));\n",
  });
  const toolOk = runCli(['code-review', '--target', toolDir, '--tool', 'ext=node emit-findings.mjs', '--json']);
  const toolOkReport = parseJson(toolOk.stdout);
  record(
    '外部工具成功：tools 状态 ok 并解析标准化 JSON finding 进入报告',
    toolOk.status === 2
      && toolOkReport.tools?.[0]?.status === 'ok'
      && toolOkReport.findings?.some((finding) => finding.ruleId === 'EXT:ext:X1' && finding.source === 'external' && finding.verdictImpact === 'blocked'),
    `exit=${toolOk.status}, rules=${toolOkReport.findings?.map((f) => f.ruleId).join(',')}`,
  );

  const emptyDir = path.join(tempDir, 'empty');
  await mkdir(emptyDir, { recursive: true });
  const empty = runCli(['code-review', '--target', emptyDir, '--json']);
  const emptyReport = parseJson(empty.stdout);
  const badTool = runCli(['code-review', '--target', cleanDir, '--tool', 'badformat', '--json']);
  record(
    '空目录失败闭合 needs_review 且非法 --tool 参数返回配置错误码 2',
    empty.status === 1
      && emptyReport.findings?.some((finding) => finding.ruleId === 'CODE-NO-FILES')
      && badTool.status === 2,
    `emptyExit=${empty.status}, badToolExit=${badTool.status}`,
  );

  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`代码审查验收脚本异常：${error.stack ?? error.message}`);
  process.exitCode = 1;
});
