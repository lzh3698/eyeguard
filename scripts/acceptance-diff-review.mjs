// E-203 验收：Diff 级审查只对变更路径与相对 import 依赖闭包触发规则，输出规则命中/证据/未覆盖路径，
// 未覆盖与人工/未绑定规则失败闭合，并与 E-003 历史运行核对联动。
import { spawnSync } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-diff-review');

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

function parseJson(proc) {
  try { return JSON.parse(proc.stdout); } catch { return {}; }
}

async function writeFiles(base, files) {
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(base, rel);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, 'utf8');
  }
}

const configYaml = `project: diff-review-fixture
type: api
api:
  base_url: http://127.0.0.1:1
baseline:
  dir: .eyeguard/baselines
review_coverage:
  enabled: true
  on_gap: blocked
  template: false
  requirements:
    - id: RULE-ENTRY
      description: 入口规则
      category: functional
      source: "PRD#entry"
      paths: ["src/entry.js"]
      scenes: [home]
      check_types: [deterministic]
      checks: ["entry ok"]
    - id: RULE-MANUAL
      description: 品牌文案人工确认
      category: brand
      paths: ["docs/spec.md"]
      not_applicable: true
      not_applicable_reason: 纯主观文案需人工复核
      scenes: []
      check_types: []
      checks: []
scenes:
  - name: home
    actions: []
    checks:
      - type: deterministic
        expr: "true"
        description: "entry ok"
`;

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
  await writeFiles(tempDir, {
    'eyeguard.yaml': configYaml,
    'src/entry.js': "import { value } from './lib/dep.js';\nexport const result = value + 1;\n",
    'src/lib/dep.js': 'export const value = 1;\n',
    'src/unmapped.js': 'export const extra = 2;\n',
    'docs/spec.md': '# 品牌文案\n',
  });
  const configPath = path.join(tempDir, 'eyeguard.yaml');
  const list = async (name, content) => {
    const file = path.join(tempDir, name);
    await writeFile(file, content, 'utf8');
    return file;
  };

  const direct = runCli(['diff-review', '--config', configPath, '--files', await list('direct.txt', 'src/entry.js\n'), '--json']);
  const directReport = parseJson(direct);
  record(
    'Diff 级审查：直接命中变更路径触发规则并输出证据与必须重跑项',
    direct.status === 0
      && directReport.schema === 'eyeguard.diff-review/1'
      && directReport.passed === true
      && directReport.rules?.length === 1
      && directReport.rules[0]?.ruleId === 'RULE-ENTRY'
      && directReport.rules[0]?.status === 'hit'
      && directReport.rules[0]?.evidence?.[0]?.kind === 'path_glob'
      && directReport.requiredScenes?.includes('home')
      && directReport.requiredCheckTypes?.includes('deterministic')
      && directReport.uncoveredPaths?.length === 0,
    `exit=${direct.status}, rules=${directReport.rules?.length}, gaps=${directReport.gaps?.length}`,
  );

  const depList = await list('dep.txt', 'src/lib/dep.js\n');
  const dep = runCli(['diff-review', '--config', configPath, '--files', depList, '--json']);
  const depReport = parseJson(dep);
  record(
    'Diff 级审查：仅依赖闭包内的底层变更命中规则并记录 dependency_closure 证据',
    dep.status === 0
      && depReport.passed === true
      && depReport.rules?.[0]?.directFiles?.length === 0
      && depReport.rules?.[0]?.dependencyFiles?.[0] === 'src/lib/dep.js'
      && depReport.rules?.[0]?.evidence?.[0]?.kind === 'dependency_closure',
    `exit=${dep.status}, evidence=${depReport.rules?.[0]?.evidence?.map((e) => e.kind).join(',')}`,
  );
  const noFollow = runCli(['diff-review', '--config', configPath, '--files', depList, '--no-follow-imports', '--json']);
  const noFollowReport = parseJson(noFollow);
  record(
    'Diff 级审查：关闭依赖闭包时底层变更未被适用规则覆盖，列为缺口阻断',
    noFollow.status === 2
      && noFollowReport.passed === false
      && noFollowReport.rules?.length === 0
      && noFollowReport.uncoveredPaths?.includes('src/lib/dep.js')
      && noFollowReport.gaps?.some((gap) => gap.kind === 'uncovered_path' && gap.file === 'src/lib/dep.js'),
    `exit=${noFollow.status}, uncovered=${noFollowReport.uncoveredPaths?.join(',')}`,
  );

  const unmapped = runCli(['diff-review', '--config', configPath, '--files', await list('unmapped.txt', 'src/unmapped.js\n'), '--json']);
  const unmappedReport = parseJson(unmapped);
  record(
    'Diff 级审查：新增未映射路径显式列为未覆盖路径并阻断',
    unmapped.status === 2
      && unmappedReport.passed === false
      && unmappedReport.verdictImpact === 'blocked'
      && unmappedReport.uncoveredPaths?.includes('src/unmapped.js')
      && unmappedReport.gaps?.some((gap) => gap.kind === 'uncovered_path'),
    `exit=${unmapped.status}, verdictImpact=${unmappedReport.verdictImpact}`,
  );

  const manual = runCli(['diff-review', '--config', configPath, '--files', await list('manual.txt', 'docs/spec.md\n'), '--json']);
  const manualReport = parseJson(manual);
  record(
    'Diff 级审查：人工规则命中输出 needs_review 与最小人工理由',
    manual.status === 1
      && manualReport.passed === false
      && manualReport.verdictImpact === 'needs_review'
      && manualReport.rules?.[0]?.status === 'manual'
      && manualReport.gaps?.some((gap) => gap.kind === 'manual_rule' && gap.ruleId === 'RULE-MANUAL'),
    `exit=${manual.status}, verdictImpact=${manualReport.verdictImpact}`,
  );

  await writeFiles(tempDir, {
    '.eyeguard/runs/run-old/result.json': JSON.stringify({
      schemaVersion: 'test',
      runId: 'run-old',
      project: 'diff-review-fixture',
      type: 'api',
      createdAt: '2026-12-25T00:00:00.000Z',
      summary: {},
      scenes: [{
        name: 'home',
        error: undefined,
        checks: [{
          id: 'check-home',
          source: 'check',
          type: 'deterministic',
          kind: 'expr',
          description: 'entry ok',
          status: 'pass',
          detail: 'ok',
        }],
      }],
    }),
  });
  const withOldRun = runCli(['diff-review', '--config', configPath, '--files', await list('entry.txt', 'src/entry.js\n'), '--run', 'latest', '--json']);
  const oldReport = parseJson(withOldRun);
  record(
    'Diff 级审查：--run latest 联动 E-003 历史运行核对，覆盖必须重跑项时通过',
    withOldRun.status === 0
      && oldReport.passed === true
      && oldReport.runSelection === 'latest'
      && oldReport.runVerification?.runId === 'run-old'
      && oldReport.runVerification?.passed === true,
    `exit=${withOldRun.status}, run=${oldReport.runVerification?.runId}`,
  );
  await writeFiles(tempDir, {
    '.eyeguard/runs/run-new/result.json': JSON.stringify({
      schemaVersion: 'test',
      runId: 'run-new',
      project: 'diff-review-fixture',
      type: 'api',
      createdAt: '2026-12-26T00:00:00.000Z',
      summary: {},
      scenes: [{ name: 'home', error: undefined, checks: [] }],
    }),
  });
  const withNewRun = runCli(['diff-review', '--config', configPath, '--files', path.join(tempDir, 'entry.txt'), '--run', 'latest', '--json']);
  const newReport = parseJson(withNewRun);
  record(
    'Diff 级审查：最近历史运行漏跑必须重跑项时失败闭合（不静默通过）',
    withNewRun.status !== 0
      && newReport.passed === false
      && newReport.runVerification?.runId === 'run-new'
      && newReport.runVerification?.passed === false
      && newReport.runVerification?.missingCheckTypes?.includes('deterministic'),
    `exit=${withNewRun.status}, missingTypes=${newReport.runVerification?.missingCheckTypes?.join(',')}`,
  );

  const missingInput = runCli(['diff-review', '--config', configPath, '--json']);
  record(
    'Diff 级审查：缺少 --base/--files 失败闭合返回配置错误码 2',
    missingInput.status === 2 && `${missingInput.stdout}\n${missingInput.stderr}`.includes('需要 --base'),
    `exit=${missingInput.status}`,
  );

  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`Diff 级审查验收脚本异常：${error.stack ?? error.message}`);
  process.exitCode = 1;
});
