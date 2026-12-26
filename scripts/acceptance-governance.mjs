import { spawnSync } from 'node:child_process';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cli = path.join(root, 'dist', 'cli', 'index.js');
const tempDir = path.join(root, '.tmp', 'acceptance-governance');
const projectDir = path.join(tempDir, 'project');
const ledger = path.join(root, 'docs', 'irreducible-items.json');
const changedLedger = path.join(projectDir, 'changed-ledger.json');
const placeholderSigner = '验收夹具占位人（非真实签署）';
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
    env: { ...process.env, NO_COLOR: '1', EYEGUARD_GOVERNANCE_KEY: '' },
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

function parseJson(result) {
  try {
    return JSON.parse(result.stdout);
  } catch {
    return null;
  }
}

async function configYaml() {
  return `project: acceptance-governance
type: cli
cli:
  cwd: .
  timeout_ms: 15000
scenes:
  - name: smoke
    actions:
      - exec:
          name: node-version
          command: node --version
    checks:
      - type: deterministic
        expr: "execution('node-version').exitCode === 0"
        description: 本地 node 可执行
`;
}

async function writeConfig() {
  await mkdir(projectDir, { recursive: true });
  await writeFile(path.join(projectDir, 'eyeguard.yaml'), await configYaml(), 'utf8');
}

async function status(ledgerPath = ledger) {
  const result = runCli(['governance-status', '--ledger', ledgerPath, '--json']);
  return { result, parsed: parseJson(result) };
}

async function review(args = []) {
  const result = runCli(['governance-review', '--ledger', ledger, ...args]);
  return { result, parsed: parseJson(result) };
}

async function main() {
  await rm(tempDir, { recursive: true, force: true });
  await writeConfig();

  const unsigned = await status();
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
  record('未签署状态给出责任人签署命令与残余风险边界', unsignedText.status === 1
    && output(unsignedText).includes('governance-sign')
    && output(unsignedText).includes('--by <真实责任人>')
    && output(unsignedText).includes('不等于缺陷已修复'),
  tail(output(unsignedText)));

  const unsignedReview = await review(['--window-days', '30', '--json']);
  record('定期复核未签署状态退出 1 且五项进入 needsAction，并声明占位签名边界', unsignedReview.result.status === 1
    && unsignedReview.parsed?.schema === 'eyguard.governance-review/1'
    && unsignedReview.parsed?.signoffs?.unsigned === 5
    && unsignedReview.parsed?.needsAction?.length === 5
    && unsignedReview.parsed?.boundary?.includes('占位签名不构成目标项目的真实责任人签署'),
  `exit=${unsignedReview.result.status} needsAction=${unsignedReview.parsed?.needsAction?.length ?? null}`);

  const past = runCli([
    'governance-sign', 'unknown-vulnerabilities',
    '--by', placeholderSigner, '--role', '安全负责人', '--expires', '2020-01-01',
    '--ledger', ledger,
  ]);
  record('拒绝过去的到期时间', past.status === 2 && output(past).includes('晚于当前时间'),
    `exit=${past.status} output=${tail(output(past), 200)}`);

  const wrongRole = runCli([
    'governance-sign', 'unknown-vulnerabilities',
    '--by', placeholderSigner, '--role', '普通用户', '--expires', '2027-12-31',
    '--ledger', ledger,
  ]);
  const afterWrongRole = await status();
  record('拒绝非台账责任角色签署且不写入记录', wrongRole.status === 2
    && output(wrongRole).includes('只能由台账责任角色签署')
    && afterWrongRole.parsed?.unsigned === 5,
  `exit=${wrongRole.status} unsigned=${afterWrongRole.parsed?.unsigned ?? null}`);

  const run = runCli(['run', 'acceptance-governance', '--config', 'eyeguard.yaml'], 120000);
  const runsDir = path.join(projectDir, '.eyeguard', 'runs');
  const runEntries = await readdir(runsDir, { withFileTypes: true }).catch(() => []);
  const runDir = runEntries.filter((entry) => entry.isDirectory()).map((entry) => path.join(runsDir, entry.name))[0];
  const evidencePath = runDir ? path.join(runDir, 'evidence.json') : '';
  const evidenceRaw = runDir ? await readFile(evidencePath).catch(() => null) : null;
  record('生成可复核的运行证据包用于签署证据链绑定', run.status === 0 && Boolean(runDir)
    && evidenceRaw !== null && evidenceRaw.length > 0,
  `exit=${run.status} runDir=${runDir ? path.basename(runDir) : 'missing'} ${tail(output(run), 200)}`);

  for (const [index, item] of items.entries()) {
    const signed = runCli([
      'governance-sign', item.id,
      '--by', placeholderSigner, '--role', item.role, '--expires', '2027-12-31',
      '--note', `第 ${index + 1} 项验收夹具占位签署（非真实责任人签署）`,
      '--run', 'latest',
      '--ledger', ledger,
    ]);
    const last = index === items.length - 1;
    record(`夹具签署 ${item.id}${last ? '（机制验证完成，不代表目标项目真实签署）' : ''}`, last
      ? signed.status === 0 && output(signed).includes('5/5 有效') && output(signed).includes('关联证据链：运行 ')
      : signed.status === 1,
    `exit=${signed.status} ${tail(output(signed), 240)}`);
  }

  const complete = await status();
  record('夹具全部绑定证据链后状态退出 0 且 evidenceLinked/evidenceVerified 均为 5', complete.result.status === 0
    && complete.parsed?.valid === 5
    && complete.parsed?.signed === 5
    && complete.parsed?.complete === true
    && complete.parsed?.evidenceLinked === 5
    && complete.parsed?.evidenceVerified === 5,
  JSON.stringify(complete.parsed ? {
    valid: complete.parsed.valid,
    signed: complete.parsed.signed,
    evidenceLinked: complete.parsed.evidenceLinked,
    evidenceVerified: complete.parsed.evidenceVerified,
  } : null));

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
  record('签署记录可审计且签名载荷绑定台账哈希与证据链哈希', lines.length === 5
    && parsedLines.every((line) => line?.schema === 'eyguard.governance-signoff/1'
      && line?.signer === placeholderSigner
      && typeof line?.signedAt === 'string'
      && line?.expiresAt === '2027-12-31T23:59:59.999Z'
      && /^[a-f0-9]{64}$/i.test(line?.itemHash ?? '')
      && /^[a-f0-9]{64}$/i.test(line?.signature ?? '')
      && line?.keySource === 'local'
      && typeof line?.evidence?.runId === 'string'
      && /^[a-f0-9]{64}$/i.test(line?.evidence?.evidenceSha256 ?? '')),
  `lines=${lines.length} keys=${JSON.stringify(parsedLines[0] ? Object.keys(parsedLines[0]) : [])}`);

  const reviewOk = await review(['--window-days', '30', '--json']);
  record('定期复核全部有效且证据链通过时退出 0', reviewOk.result.status === 0
    && reviewOk.parsed?.exitCode === 0
    && reviewOk.parsed?.needsAction?.length === 0
    && reviewOk.parsed?.signoffs?.evidenceLinked === 5
    && reviewOk.parsed?.signoffs?.evidenceVerified === 5,
  `exit=${reviewOk.result.status} needsAction=${reviewOk.parsed?.needsAction?.length ?? null}`);
  const reviewExpiring = await review(['--window-days', '500', '--json']);
  record('定期复核窗口内到期签署可见并进入 needsAction', reviewExpiring.result.status === 1
    && reviewExpiring.parsed?.signoffs?.expiringSoon === 5
    && reviewExpiring.parsed?.needsAction?.length === 5
    && reviewExpiring.parsed.needsAction.every((line) => line.includes('定期复核')),
  `exit=${reviewExpiring.result.status} expiring=${reviewExpiring.parsed?.signoffs?.expiringSoon ?? null}`);
  const reviewText = runCli(['governance-review', '--ledger', ledger, '--window-days', '30']);
  record('定期复核文本输出保留占位签名边界与通过结论', reviewText.status === 0
    && output(reviewText).includes('复核结论：通过')
    && output(reviewText).includes('占位签名不构成目标项目的真实责任人签署'),
  tail(output(reviewText), 240));

  const reportPath = runDir ? path.join(runDir, 'report.md') : '';
  const originalReport = reportPath ? await readFile(reportPath) : Buffer.from('');
  await writeFile(reportPath, `${originalReport.toString('utf8')}\n篡改\n`, 'utf8');
  const tamperedRunFile = await status();
  record('篡改关联运行文件后证据链复核不通过且签署全部失效可见', tamperedRunFile.result.status === 1
    && tamperedRunFile.parsed?.invalid === 5
    && tamperedRunFile.parsed?.complete === false
    && tamperedRunFile.parsed?.evidenceVerified === 0
    && tamperedRunFile.parsed?.items?.[0]?.evidence?.status === 'invalid'
    && tamperedRunFile.parsed?.items?.[0]?.reason?.includes('关联证据包复核未通过'),
  JSON.stringify(tamperedRunFile.parsed ? {
    invalid: tamperedRunFile.parsed.invalid,
    evidenceStatus: tamperedRunFile.parsed.items?.[0]?.evidence?.status,
  } : null));
  await writeFile(reportPath, originalReport);

  await writeFile(evidencePath, Buffer.concat([evidenceRaw, Buffer.from('\n')]));
  const tamperedEvidence = await status();
  record('篡改 evidence.json 后哈希绑定不一致可见为 tampered', tamperedEvidence.result.status === 1
    && tamperedEvidence.parsed?.invalid === 5
    && tamperedEvidence.parsed?.evidenceVerified === 0
    && tamperedEvidence.parsed?.items?.[0]?.evidence?.status === 'tampered'
    && tamperedEvidence.parsed?.items?.[0]?.reason?.includes('哈希与签署记录绑定不一致'),
  JSON.stringify(tamperedEvidence.parsed ? {
    invalid: tamperedEvidence.parsed.invalid,
    evidenceStatus: tamperedEvidence.parsed.items?.[0]?.evidence?.status,
  } : null));
  await writeFile(evidencePath, evidenceRaw);

  await rm(evidencePath);
  const missingEvidence = await status();
  record('缺失 evidence.json 后证据链缺失可见为 missing', missingEvidence.result.status === 1
    && missingEvidence.parsed?.invalid === 5
    && missingEvidence.parsed?.items?.[0]?.evidence?.status === 'missing'
    && missingEvidence.parsed?.items?.[0]?.reason?.includes('缺少 evidence.json'),
  JSON.stringify(missingEvidence.parsed ? {
    invalid: missingEvidence.parsed.invalid,
    evidenceStatus: missingEvidence.parsed.items?.[0]?.evidence?.status,
  } : null));
  await writeFile(evidencePath, evidenceRaw);
  const restoredEvidence = await status();
  record('恢复证据包后签署重新有效且证据链复核恢复', restoredEvidence.result.status === 0
    && restoredEvidence.parsed?.valid === 5
    && restoredEvidence.parsed?.evidenceVerified === 5,
  `valid=${restoredEvidence.parsed?.valid ?? null} verified=${restoredEvidence.parsed?.evidenceVerified ?? null}`);

  const tampered = parsedLines.map((line, index) => index === 0 ? { ...line, signer: '李四' } : line);
  await writeFile(signoffsPath, `${tampered.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8');
  const invalid = await status();
  record('篡改签署人后签名无效且不冒充完成', invalid.result.status === 1
    && invalid.parsed?.invalid === 1
    && invalid.parsed?.valid === 4
    && invalid.parsed?.complete === false,
  JSON.stringify(invalid.parsed ? { invalid: invalid.parsed.invalid, complete: invalid.parsed.complete } : null));
  await writeFile(signoffsPath, `${parsedLines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8');

  const ledgerRaw = JSON.parse(await readFile(ledger, 'utf8'));
  ledgerRaw.items[0].mitigation = `${ledgerRaw.items[0].mitigation}（验收修改）`;
  await writeFile(changedLedger, `${JSON.stringify(ledgerRaw, null, 2)}\n`, 'utf8');
  const changed = await status(changedLedger);
  record('台账条目变化后既有签署失效', changed.result.status === 1
    && changed.parsed?.changed === 1
    && changed.parsed?.valid === 4,
  JSON.stringify(changed.parsed ? { changed: changed.parsed.changed, valid: changed.parsed.valid } : null));

  const resigned = runCli([
    'governance-sign', 'unknown-vulnerabilities',
    '--by', placeholderSigner, '--role', '安全负责人', '--expires', '2027-12-31',
    '--run', 'latest',
    '--ledger', changedLedger,
  ]);
  const afterResign = runCli(['governance-status', '--ledger', changedLedger, '--json']);
  const afterParsed = parseJson(afterResign);
  record('变更后重新签署并绑定证据链可恢复完成状态', resigned.status === 0
    && afterResign.status === 0
    && afterParsed?.valid === 5
    && afterParsed?.complete === true
    && afterParsed?.evidenceLinked === 5
    && afterParsed?.evidenceVerified === 5,
  `sign_exit=${resigned.status} status_exit=${afterResign.status} valid=${afterParsed?.valid ?? null}`);

  const afterText = runCli(['governance-status', '--ledger', changedLedger]);
  record('完成状态写明人工签署不等于缺陷已修复且占位签名不冒充真实签署', afterText.status === 0
    && output(afterText).includes('全部不可消除项均在有效期内完成人工签署')
    && output(afterText).includes('不等于缺陷已修复')
    && output(afterText).includes('占位签名不构成目标项目的真实责任人签署')
    && signoffsPath.startsWith(projectDir),
  tail(output(afterText), 320));

  console.log(`\n验收结果：${checks.length - failed}/${checks.length} 通过`);
  if (failed > 0) process.exitCode = 1;
}

await main();
