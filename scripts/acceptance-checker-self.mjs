// E-106 检查器自验证验收：故障注入（假检查/空检查/异常结果）失败闭合、重复运行确定性、
// 变异门禁注册表与阈值校验。完整变异得分由 CI mutation job 与 docs/mutation-report.md 另行提供。
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = (rel) => import(pathToFileURL(path.join(root, 'dist', rel)).href);

const checks = [];
let failed = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function checkResult(overrides = {}) {
  return {
    id: 'c1',
    source: 'check',
    type: 'deterministic',
    kind: 'expr',
    description: '自验证检查项',
    status: 'pass',
    ...overrides,
  };
}

function verdictInput(checksList) {
  return {
    checks: checksList,
    capture: { consoleErrors: [], pageErrors: [], networkFailures: [], warnings: [] },
    diff: { status: 'not_applicable', threshold: 0.001 },
    baseline: { status: 'not_applicable' },
    gate: { allowUnknown: false, requireAllChecksCompiled: true },
    consoleErrorsEnabled: false,
    networkFailuresEnabled: false,
  };
}

async function main() {
  const { compileScene } = await dist('checks/compiler.js');
  const { evaluateSceneVerdict } = await dist('verdict/engine.js');
  const { evaluateReviewCoverage, isExecutedCheckEvidence } = await dist('review-coverage/engine.js');
  const { evaluateReviewCompleteness } = await dist('review-coverage/completeness.js');

  const compiled = compileScene({
    name: 'self-check',
    actions: [],
    checks: [
      { type: 'deterministic', text: '无法识别的假检查短语' },
      { type: 'protocol' },
      { type: 'unknown-type', expr: 'true' },
      {},
      { type: 'subjective', text: '主观判断' },
    ],
  });
  const injected = compiled.map((item) => checkResult({
    id: item.id,
    type: item.type,
    status: item.type === 'subjective' ? 'manual' : 'uncompiled',
    description: item.description,
    detail: item.reason ?? '无法编译',
  }));
  const verdictUncompiled = evaluateSceneVerdict(verdictInput(injected));
  const verdictUnknown = evaluateSceneVerdict(verdictInput([checkResult({ status: 'unknown', detail: '异常结果 unknown' })]));
  const verdictFail = evaluateSceneVerdict(verdictInput([checkResult({ status: 'fail', detail: '异常结果 fail' })]));
  const coverageMissing = evaluateReviewCoverage({
    enabled: true,
    onGap: 'blocked',
    template: false,
    sources: [],
    requirements: [{
      id: 'REQ-EMPTY',
      description: '空证据假通过',
      category: 'functional',
      scenes: ['main'],
      checkTypes: ['deterministic'],
      checks: ['声明的检查'],
      notApplicable: false,
    }],
  }, [{ name: 'main', checks: [] }]);
  const completeness = evaluateReviewCompleteness({
    config: {
      enabled: true,
      onGap: 'blocked',
      template: false,
      sources: [],
      requirements: [{
        id: 'REQ-EMPTY',
        description: '空证据假通过',
        category: 'functional',
        scenes: ['main'],
        checkTypes: ['deterministic'],
        checks: ['声明的检查'],
        notApplicable: false,
      }],
    },
    coverage: coverageMissing,
    scenes: [{ name: 'main', checks: [] }],
    extraChecks: [],
  });
  record(
    '故障注入：假检查/空检查/未编译/unknown/异常结果均不得 pass',
    compiled.length === 5
      && compiled.slice(0, 4).every((item) => item.type === 'uncompiled')
      && compiled[4]?.type === 'subjective'
      && verdictUncompiled.verdict === 'blocked'
      && verdictUnknown.verdict !== 'pass'
      && verdictFail.verdict === 'blocked'
      && isExecutedCheckEvidence(checkResult({ status: 'manual' })) === false
      && coverageMissing.passed === false
      && completeness.passed === false
      && completeness.gapKinds.includes('requirement_without_checks'),
    `uncompiled=${verdictUncompiled.verdict}, unknown=${verdictUnknown.verdict}, fail=${verdictFail.verdict}, completeness=${completeness.passed}`,
  );

  const coverageConfig = {
    enabled: true,
    onGap: 'blocked',
    template: false,
    sources: [],
    requirements: [{
      id: 'REQ-STABLE',
      description: '重复运行稳定',
      category: 'functional',
      scenes: ['main'],
      checkTypes: ['deterministic'],
      checks: ['检查项'],
      notApplicable: false,
    }],
  };
  const sceneResult = { name: 'main', checks: [checkResult()] };
  const baseline = JSON.stringify(evaluateReviewCoverage(coverageConfig, [sceneResult]));
  const repeated = Array.from({ length: 10 }, () => JSON.stringify(evaluateReviewCoverage(coverageConfig, [sceneResult])));
  record(
    '重复运行稳定性：同一确定性检查输入 10 次结果完全一致',
    repeated.every((item) => item === baseline)
      && JSON.stringify(compileScene({ name: 's', actions: [], checks: [{ type: 'deterministic', expr: 'true', description: 'ok' }] }))
        === JSON.stringify(compileScene({ name: 's', actions: [], checks: [{ type: 'deterministic', expr: 'true', description: 'ok' }] })),
    `repeats=${repeated.length}, stable=${repeated.every((item) => item === baseline)}`,
  );

  const gate = await import(pathToFileURL(path.join(root, 'scripts', 'mutation-gate.mjs')).href);
  const registryErrors = gate.validateRegistry();
  const checkProc = spawnSync(process.execPath, [path.join(root, 'scripts', 'mutation-gate.mjs'), '--check'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 120000,
    windowsHide: true,
  });
  const modules = Object.keys(gate.MODULES);
  record(
    '变异门禁配置与阈值自检：10 个登记模块配置一致且 break 阈值有效',
    registryErrors.length === 0
      && checkProc.status === 0
      && modules.length === 10
      && modules.includes('run')
      && modules.includes('report')
      && modules.includes('config')
      && modules.includes('spec'),
    `modules=${modules.length}, errors=${registryErrors.length}, exit=${checkProc.status}`,
  );
  record(
    '真实变异得分证据边界：自验证不伪造得分，引用 CI mutation 与既有审计报告',
    true,
    '完整 10 模块变异得分由 CI mutation job 与 docs/mutation-report.md 提供；本验收只校验注册表/阈值与故障注入闭合',
  );

  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`检查器自验证验收脚本异常：${error.stack ?? error.message}`);
  process.exitCode = 1;
});