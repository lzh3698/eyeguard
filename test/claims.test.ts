import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  CLAIMS_SCHEMA,
  ClaimsError,
  REQUIRED_DETECTOR_IDS,
  findForbiddenClaims,
  missingDetectorIds,
  validateClaimsManifest,
} from '../src/claims/envelope.js';

function validManifest() {
  return {
    schema: CLAIMS_SCHEMA,
    updated: '2026-12-07',
    policy: {
      outsideEnvelope: 'unknown',
      forbiddenClaims: ['万无一失', '零缺陷'],
    },
    detectors: [
      {
        id: 'flicker',
        name: '周期性亮度闪烁',
        channel: 'timeline.luma',
        claim: '峰峰 ≥6 灰度级、3~50Hz 的周期性亮度变化',
        envelope: {
          amplitude: '峰峰 ≥6 灰度级',
          frequency: '3~50Hz',
          noise: 'σ≤2',
          frameRate: '≥2.5×频率',
          platform: 'Web Canvas',
        },
        outsideEnvelope: {
          sampling: 'unknown',
          signal: 'no_claim',
          note: '采样不足 → unknown；信号超出校准带不作承诺',
        },
        notCovered: ['低于 3Hz', '显示器/PWM 层'],
        acceptance: ['acceptance-calibration'],
        reference: 'README.md 视觉时序量化声明',
      },
    ],
  };
}

test('官方检测器包络清单通过校验并覆盖全部已知检测器', () => {
  const raw = JSON.parse(readFileSync(path.join(process.cwd(), 'docs', 'detector-envelopes.json'), 'utf8'));
  const manifest = validateClaimsManifest(raw);
  assert.equal(manifest.schema, CLAIMS_SCHEMA);
  assert.deepEqual(missingDetectorIds(manifest), []);
  const ids = manifest.detectors.map((item) => item.id);
  for (const required of REQUIRED_DETECTOR_IDS) assert.ok(ids.includes(required), required);
  for (const detector of manifest.detectors) {
    assert.ok(detector.notCovered.length > 0, detector.id);
    assert.ok(detector.acceptance.length > 0, detector.id);
    assert.equal(detector.outsideEnvelope.sampling, 'unknown');
    assert.equal(detector.outsideEnvelope.signal, 'no_claim');
  }
});

test('缺少包络字段被拒绝', () => {
  const raw = validManifest();
  delete (raw.detectors[0]!.envelope as Record<string, unknown>).frequency;
  assert.throws(() => validateClaimsManifest(raw), (error: unknown) => (
    error instanceof ClaimsError && error.issues.some((item) => item.includes('envelope.frequency'))
  ));
});

test('绝对声明被拒绝', () => {
  const raw = validManifest();
  raw.detectors[0]!.claim = '保证万无一失地检出所有闪烁';
  assert.throws(() => validateClaimsManifest(raw), (error: unknown) => (
    error instanceof ClaimsError && error.issues.some((item) => item.includes('绝对声明'))
  ));
});

test('不覆盖清单不能为空', () => {
  const raw = validManifest();
  raw.detectors[0]!.notCovered = [];
  assert.throws(() => validateClaimsManifest(raw), (error: unknown) => (
    error instanceof ClaimsError && error.issues.some((item) => item.includes('notCovered'))
  ));
});

test('重复检测器 id 被拒绝', () => {
  const raw = validManifest();
  raw.detectors.push(structuredClone(raw.detectors[0]!));
  assert.throws(() => validateClaimsManifest(raw), (error: unknown) => (
    error instanceof ClaimsError && error.issues.some((item) => item.includes('重复'))
  ));
});

test('包络外的采样与信号口径必须显式声明', () => {
  const raw = validManifest();
  raw.detectors[0]!.outsideEnvelope.sampling = 'pass' as 'unknown';
  raw.detectors[0]!.outsideEnvelope.signal = 'pass' as 'no_claim';
  assert.throws(() => validateClaimsManifest(raw), (error: unknown) => (
    error instanceof ClaimsError
    && error.issues.some((item) => item.includes('sampling'))
    && error.issues.some((item) => item.includes('signal'))
  ));
});

test('验收套件引用必须是 acceptance-* 名称', () => {
  const raw = validManifest();
  raw.detectors[0]!.acceptance = ['scripts/flicker'];
  assert.throws(() => validateClaimsManifest(raw), (error: unknown) => (
    error instanceof ClaimsError && error.issues.some((item) => item.includes('acceptance'))
  ));
});

test('绝对声明扫描忽略否定上下文', () => {
  const text = [
    '本工具不能保证万无一失。',
    '它不会声称零缺陷。',
    'README 声称零缺陷并通过全部场景。',
  ].join('\n');
  const hits = findForbiddenClaims(text, ['万无一失', '零缺陷']);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.phrase, '零缺陷');
  assert.equal(hits[0]!.line, 3);
});
