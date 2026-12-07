import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const manifestPath = path.join(root, 'docs', 'detector-envelopes.json');
const readmePath = path.join(root, 'README.md');

const failures = [];

function record(name, ok, detail = '') {
  if (!ok) failures.push({ name, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function fileExists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  let claims;
  try {
    claims = await import('../dist/claims/envelope.js');
  } catch (error) {
    console.error(`无法加载声明校验模块，请先执行 npm run build：${error.message}`);
    process.exit(1);
  }

  const raw = JSON.parse(await readFile(manifestPath, 'utf8'));
  let manifest;
  try {
    manifest = claims.validateClaimsManifest(raw);
    record('检测器包络清单结构合法', true, `${manifest.detectors.length} 个检测器`);
  } catch (error) {
    record('检测器包络清单结构合法', false, error.message);
    return;
  }

  const missing = claims.missingDetectorIds(manifest);
  record('已交付检测器全部有包络声明', missing.length === 0, missing.length ? `缺少 ${missing.join(', ')}` : '');

  const suiteFailures = [];
  for (const detector of manifest.detectors) {
    for (const suite of detector.acceptance) {
      const file = path.join(root, 'scripts', `${suite}.mjs`);
      if (!(await fileExists(file))) suiteFailures.push(`${detector.id} → ${suite}`);
    }
  }
  record('包络引用的验收套件都存在', suiteFailures.length === 0, suiteFailures.join('；'));

  const readme = await readFile(readmePath, 'utf8');
  record('README 链接了机器可读包络清单', readme.includes('docs/detector-envelopes.json'), '');
  const missingInReadme = manifest.detectors
    .map((detector) => detector.id)
    .filter((id) => !readme.includes(id));
  record('README 能查到每个检测器', missingInReadme.length === 0, missingInReadme.join(', '));

  const forbidden = manifest.policy.forbiddenClaims;
  const readmeHits = claims.findForbiddenClaims(readme, forbidden);
  record('README 没有绝对声明', readmeHits.length === 0, readmeHits.map((hit) => `L${hit.line} ${hit.phrase}`).join('；'));

  const manifestHits = manifest.detectors.flatMap((detector) => (
    claims.findForbiddenClaims(`${detector.name}\n${detector.claim}`, forbidden)
      .map((hit) => `${detector.id}: ${hit.phrase}`)
  ));
  record('包络承诺没有绝对声明', manifestHits.length === 0, manifestHits.join('；'));

  const samplingUnknown = manifest.detectors.every((detector) => detector.outsideEnvelope.sampling === 'unknown');
  const signalNoClaim = manifest.detectors.every((detector) => detector.outsideEnvelope.signal === 'no_claim');
  record('采样包络外统一 unknown', samplingUnknown, '');
  record('信号包络外统一 no_claim', signalNoClaim, '');

  if (failures.length > 0) {
    console.error(`\n声明校验失败：${failures.length} 项`);
    process.exitCode = 1;
    return;
  }
  console.log(`\n声明校验通过：${manifest.detectors.length} 个检测器、${manifest.policy.forbiddenClaims.length} 条禁用绝对声明`);
}

await main();
