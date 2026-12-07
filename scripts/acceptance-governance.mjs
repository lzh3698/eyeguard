import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-governance');
const projectDir = path.join(tempDir, 'project');
const ledger = path.join(root, 'docs', 'irreducible-items.json');
const changedLedger = path.join(projectDir, 'changed-ledger.json');
const items = [
  { id: 'unknown-vulnerabilities', role: '安全负责人' },
  { id: 'subjective-aesthetics', role: '产品/品牌负责人' },
  { id: 'unformalized-business-semantics', role: '业务负责人' },
  { id: 'absolute-proof', role: '质量负责人' },
  { id: 'production-capacity', role: '运维/容量负责人' },
];

const checks = [];
let failed = 0;

function record(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function runCli(args, timeout = 60000) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: projectDir,
    encoding: 'utf8',
    timeout,
    env: { ...process.env, NO_COLOR: '1', EYGUARD_GOVERNANCE_KEY: '' },
  });
  return result;
}

function output(result) {
  return `${result.stdout ?? ''}${result.stderr ?? ''}`;
}

function tail(text, limit = 500) {
  const value = (text ?? '').trim();
  return value.length <= limit ? value : value.slice(-limit);
}

async function configYaml() {
  return `project: acceptance-governance
type: web
base_url: http://127.0.0.1:9/
scenes:
  - name: home
    path: /
`;
}

async function writeConfig() {
  await mkdir(projectDir, { recursive: true });
  await writeFile(path.join(projectDir, 'eyeguard.yaml'), await configYaml(), 'utf8');
}

async function statusJson(ledgerPath = ledger) {
  const result = runCli(['governance-status', '--ledger', ledgerPath, '--json']);
  let parsed = null;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    parsed = null;
  }
  return { result, parsed };
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await writeConfig();

  const unsigned = await statusJson();
  record('未签署时状态退出 1 且五项全部可见', unsigned.result.status === 1
    && unsigned.parsed?.items?.length === 5
    && unsigned.parsed?.unsigned === 5
    && unsigned.parsed?.complete === false,
  `exit=${unsigned.result.status} summary=${JSON.stringify(unsigned.parsed ? {
    signed: unsigned.parsed.signed,
    valid: unsigned.parsed.valid,
    unsigned: unsigned.parsed.unsigned,
    complete: unsigned.parsed.complete,
  } : null)}`);
  const unsignedText = runCli(['governance-status', '--ledger', ledger]);
  record('未签署状态给出签署命令与残余风险边界', unsignedText.status === 1
    && output(unsignedText).includes('governance-sign')
    && output(unsignedText).includes('不等于缺陷已修复'),
  tail(output(unsignedText)));

  const past = runCli([
    'governance-sign', 'unknown-vulnerabilities',
    '--by', '张三', '--role', '安全负责人', '--expires', '2020-01-01',
    '--ledger', ledger,
  ]);
  record('拒绝过去的到期时间', past.status === 2 && output(past).includes('晚于当前时间'),
    `exit=${past.status} output=${tail(output(past), 200)}`);

  for (const [index, item] of items.entries()) {
    const signed = runCli([
      'governance-sign', item.id,
      '--by', '张三', '--role', item.role, '--expires', '2027-12-31',
      '--note', `第 ${index + 1} 项人工签署`,
      '--ledger', ledger,
    ]);
    const last = index === items.length - 1;
    record(`签署 ${item.id}${last ? '（全部完成）' : ''}`, last
      ? signed.status === 0 && output(signed).includes('5/5 有效')
      : signed.status === 1,
    `exit=${signed.status} ${tail(output(signed), 220)}`);
  }

  const complete = await statusJson();
  record('全部签署后状态退出 0 且 complete=true', complete.result.status === 0
    && complete.parsed?.valid === 5
    && complete.parsed?.signed === 5
    && complete.parsed?.complete === true,
  JSON.stringify(complete.parsed ? { valid: complete.parsed.valid, signed: complete.parsed.signed } : null));

  const signoffsPath = path.join(projectDir, '.eyguard', 'governance', 'acceptance-governance.signoffs.jsonl');
  const signoffsText = await readFile(signoffsPath, 'utf8').catch(() => '');
  const lines = signoffsText.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const parsedLines = lines.map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  });
  record('签署记录可审计且包含签名与台账哈希', lines.length === 5
    && parsedLines.every((line) => line?.schema === 'eyguard.governance-signoff/1'
      && line?.signer === '张三'
      && typeof line?.signedAt === 'string'
      && line?.expiresAt === '2027-12-31T23:59:59.999Z'
      && /^[a-f0-9]{64}$/i.test(line?.itemHash ?? '')
      && /^[a-f0-9]{64}$/i.test(line?.signature ?? '')
      && line?.keySource === 'local'),
  `lines=${lines.length} keys=${JSON.stringify(parsedLines[0] ? Object.keys(parsedLines[0]) : [])}`);

  const tampered = parsedLines.map((line, index) => index === 0 ? { ...line, signer: '李四' } : line);
  await writeFile(signoffsPath, `${tampered.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8');
  const invalid = await statusJson();
  record('篡改签署人后签名无效且不冒充完成', invalid.result.status === 1
    && invalid.parsed?.invalid === 1
    && invalid.parsed?.complete === false,
  JSON.stringify(invalid.parsed ? { invalid: invalid.parsed.invalid, complete: invalid.parsed.complete } : null));
  await writeFile(signoffsPath, `${parsedLines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8');

  const ledgerRaw = JSON.parse(await readFile(ledger, 'utf8'));
  ledgerRaw.items[0].mitigation = `${ledgerRaw.items[0].mitigation}（验收修改）`;
  await writeFile(changedLedger, `${JSON.stringify(ledgerRaw, null, 2)}\n`, 'utf8');
  const changed = await statusJson(changedLedger);
  record('台账条目变化后既有签署失效', changed.result.status === 1
    && changed.parsed?.changed === 1
    && changed.parsed?.valid === 4,
  JSON.stringify(changed.parsed ? { changed: changed.parsed.changed, valid: changed.parsed.valid } : null));

  const resigned = runCli([
    'governance-sign', 'unknown-vulnerabilities',
    '--by', '张三', '--role', '安全负责人', '--expires', '2027-12-31',
    '--ledger', changedLedger,
  ]);
  const afterResign = runCli(['governance-status', '--ledger', changedLedger, '--json']);
  let afterParsed = null;
  try {
    afterParsed = JSON.parse(afterResign.stdout);
  } catch {
    afterParsed = null;
  }
  record('变更后重新签署可恢复完成状态', resigned.status === 0
    && afterResign.status === 0
    && afterParsed?.valid === 5
    && afterParsed?.complete === true,
  `sign_exit=${resigned.status} status_exit=${afterResign.status} valid=${afterParsed?.valid ?? null}`);

  const afterText = runCli(['governance-status', '--ledger', changedLedger]);
  record('完成状态写明人工签署不等于缺陷已修复', afterText.status === 0
    && output(afterText).includes('全部不可消除项均在有效期内完成人工签署')
    && output(afterText).includes('不等于缺陷已修复'),
  tail(output(afterText), 300));

  console.log(`\n验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) process.exitCode = 1;
}

await main();