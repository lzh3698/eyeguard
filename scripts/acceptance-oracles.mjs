// E-103 API/状态/业务预言机验收：真实运行本地 HTTP 服务，覆盖权限越权/错误码契约/分页排序/
// 并发竞态/重试超时取消五类关系的正例通过、缺陷最小反例与无 oracle 自动 unknown 转人工。
import { spawnSync } from 'node:child_process';
import { cp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-oracles');
const siteDir = path.join(tempDir, 'site');

const checks = [];
let failed = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function exists(target) {
  try {
    const { access } = await import('node:fs/promises');
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function runConfig(configName, project) {
  const configPath = path.join(siteDir, configName);
  const proc = spawnSync(process.execPath, [cli, 'run', project, '--config', configPath], {
    cwd: root,
    encoding: 'utf8',
    timeout: 180000,
    windowsHide: true,
  });
  const rd = path.join(siteDir, '.eyeguard', 'runs');
  let runDir;
  if (await exists(rd)) {
    const entries = await readdir(rd, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith(`${project}-`)) continue;
      const dir = path.join(rd, entry.name);
      if (await exists(path.join(dir, 'result.json'))) runDir = dir;
    }
  }
  if (!runDir) throw new Error(`${project} 未生成运行结果：${(proc.stdout ?? '').slice(-300)} ${(proc.stderr ?? '').slice(-300)}`);
  return {
    proc,
    runDir,
    result: JSON.parse(await readFile(path.join(runDir, 'result.json'), 'utf8')),
  };
}

function oracleChecks(result) {
  const scene = result.scenes.find((item) => item.templates !== undefined || item.checks.some((check) => String(check.id).includes('-oracle-')));
  const sceneChecks = result.scenes.flatMap((item) => item.checks ?? []).filter((check) => String(check.id).includes('-oracle-'));
  return { scene, checks: sceneChecks };
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(siteDir, { recursive: true });
  await cp(path.join(root, 'examples', 'oracle-site'), siteDir, {
    recursive: true,
    filter: (source) => !path.relative(path.join(root, 'examples', 'oracle-site'), source).replace(/\\/g, '/').startsWith('.eyeguard'),
  });

  const pass = await runConfig('eyeguard.pass.yaml', 'oracle-site-pass');
  const passChecks = oracleChecks(pass.result).checks;
  const passKinds = passChecks.map((check) => check.id.split('-oracle-')[1]);
  record(
    'API/状态/业务预言机：五类关系正例全部通过',
    pass.proc.status === 0
      && pass.result.verdict === 'pass'
      && passChecks.length === 5
      && passChecks.every((check) => check.status === 'pass')
      && ['permission_escalation', 'error_contract', 'pagination_order', 'concurrency_race', 'retry_timeout'].every((type) => passKinds.some((id) => id?.endsWith(type))),
    `exit=${pass.proc.status}, verdict=${pass.result.verdict}, checks=${passChecks.map((c) => `${c.id}:${c.status}`).join(',')}`,
  );

  const fail = await runConfig('eyeguard.fail.yaml', 'oracle-site-fail');
  const failChecks = oracleChecks(fail.result).checks;
  const byType = (suffix) => failChecks.find((check) => String(check.id).endsWith(suffix));
  record(
    '权限越权预言机：低权限被放行 fail 并输出最小反例',
    fail.proc.status === 2
      && fail.result.verdict === 'blocked'
      && byType('permission_escalation')?.status === 'fail'
      && String(byType('permission_escalation')?.detail).includes('越权')
      && String(byType('permission_escalation')?.detail).includes('最小反例'),
    String(byType('permission_escalation')?.detail).slice(0, 140),
  );
  record(
    '错误码契约预言机：错误字段不匹配 fail 并输出最小反例',
    byType('error_contract')?.status === 'fail'
      && String(byType('error_contract')?.detail).includes('错误字段 error 不匹配')
      && String(byType('error_contract')?.detail).includes('最小反例'),
    String(byType('error_contract')?.detail).slice(0, 140),
  );
  record(
    '分页/排序/边界预言机：跨页重复条目 fail 并输出最小反例',
    byType('pagination_order')?.status === 'fail'
      && String(byType('pagination_order')?.detail).includes('分页出现重复条目')
      && String(byType('pagination_order')?.detail).includes('最小反例'),
    String(byType('pagination_order')?.detail).slice(0, 140),
  );
  record(
    '并发竞态预言机：并发重复条目 fail 并输出最小反例',
    byType('concurrency_race')?.status === 'fail'
      && String(byType('concurrency_race')?.detail).includes('出现重复项')
      && String(byType('concurrency_race')?.detail).includes('最小反例'),
    String(byType('concurrency_race')?.detail).slice(0, 140),
  );
  record(
    '重试/超时/取消预言机：重试未恢复 fail 并输出最小反例',
    byType('retry_timeout')?.status === 'fail'
      && String(byType('retry_timeout')?.detail).includes('状态码不符合重试/取消语义')
      && String(byType('retry_timeout')?.detail).includes('最小反例'),
    String(byType('retry_timeout')?.detail).slice(0, 140),
  );

  const unknown = await runConfig('eyeguard.unknown.yaml', 'oracle-site-unknown');
  const unknownChecks = oracleChecks(unknown.result).checks;
  record(
    '无 oracle 的业务规则自动 unknown 转人工，不静默 pass',
    unknown.proc.status === 1
      && unknown.result.verdict === 'needs_review'
      && unknownChecks.length === 1
      && unknownChecks[0]?.status === 'unknown'
      && String(unknownChecks[0]?.detail).includes('未声明任何不变量')
      && unknown.result.reasons.some((reason) => String(reason).includes('oracle') || String(reason).includes('复核') || String(reason).includes('未声明')),
    `exit=${unknown.proc.status}, verdict=${unknown.result.verdict}, detail=${String(unknownChecks[0]?.detail).slice(0, 120)}`,
  );

  console.log('');
  console.log(`验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) {
    console.log(`失败项：${checks.filter((item) => !item.ok).map((item) => item.name).join('；')}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`预言机验收脚本异常：${error.stack ?? error.message}`);
  process.exitCode = 1;
});