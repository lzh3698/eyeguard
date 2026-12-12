import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, mkdtemp, open, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Config, ExternalSecurityScannerConfig, SecurityFinding } from '../types.js';
import { ensureDir, safeSegment, truncate, writeJson } from '../util.js';
import { finding, severityFromText } from './common.js';
import { redactObject, redactText } from './redact.js';
import { runSandboxCommand } from './sandbox.js';

const MAX_EXTERNAL_FINDINGS = 5000;

export interface ExternalScanOutcome {
  scanner: ExternalSecurityScannerConfig;
  findings: SecurityFinding[];
  durationMs: number;
  error?: string;
  skipped?: string;
  reason?: string;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

// CVSS v4.0 宏向量分值来自 FIRST 参考实现（BSD-2-Clause）。
const CVSS4_MACROVECTOR_SCORES: Record<string, number> = {
  '100000': 9.8, '100001': 9.5, '100100': 9.4, '100101': 8.9, '100200': 8.7, '100201': 7.5,
  '101000': 9.4, '101001': 8.9, '101100': 8.6, '101101': 7.6, '101200': 7.2, '101201': 5.7,
  '102001': 8.3, '102101': 6.5, '102201': 5.3,
  '110000': 9.5, '110001': 9, '110100': 9, '110101': 7.7, '110200': 7.7, '110201': 6.6,
  '111000': 8.9, '111001': 7.8, '111100': 7.4, '111101': 5.9, '111200': 6.1, '111201': 5.2,
  '112001': 7.1, '112101': 5.8, '112201': 2.3,
  '200000': 9.3, '200001': 8.7, '200100': 8.6, '200101': 7.4, '200200': 7, '200201': 5.4,
  '201000': 8.5, '201001': 7.5, '201100': 7.2, '201101': 5.7, '201200': 5.3, '201201': 3.6,
  '202001': 6.4, '202101': 4.7, '202201': 2.4,
  '210000': 8.8, '210001': 7.5, '210100': 7.3, '210101': 5.5, '210200': 5.4, '210201': 4.3,
  '211000': 7.5, '211001': 5.5, '211100': 6.1, '211101': 5.1, '211200': 4.6, '211201': 1.8,
  '212001': 5.3, '212101': 2.4, '212201': 1,
  '000000': 10, '000001': 9.9, '000100': 10, '000101': 9.6, '000200': 9.3, '000201': 9,
  '001000': 9.8, '001001': 9.5, '001100': 9.3, '001101': 9.2, '001200': 8.8, '001201': 8,
  '002001': 9.2, '002101': 7.9, '002201': 6.9,
  '010000': 9.9, '010001': 9.7, '010100': 9.5, '010101': 9.1, '010200': 9.2, '010201': 8.1,
  '011000': 9.5, '011001': 9.3, '011100': 9.2, '011101': 8.2, '011200': 8.4, '011201': 7,
  '012001': 8.6, '012101': 7.1, '012201': 6.3,
};

const CVSS4_METRIC_LEVELS: Record<string, Record<string, number>> = {
  AV: { N: 0, A: 0.1, L: 0.2, P: 0.3 },
  PR: { N: 0, L: 0.1, H: 0.2 },
  UI: { N: 0, P: 0.1, A: 0.2 },
  AC: { L: 0, H: 0.1 },
  AT: { N: 0, P: 0.1 },
  VC: { H: 0, L: 0.1, N: 0.2 },
  VI: { H: 0, L: 0.1, N: 0.2 },
  VA: { H: 0, L: 0.1, N: 0.2 },
  SC: { H: 0.1, L: 0.2, N: 0.3 },
  SI: { H: 0.1, L: 0.2, N: 0.3 },
  SA: { H: 0.1, L: 0.2, N: 0.3 },
};

function cvss4VectorScore(value: string): number | undefined {
  const match = value.trim().match(/^CVSS:4\.0\/(.+)$/i);
  if (!match?.[1]) return undefined;
  const metrics = new Map<string, string>();
  for (const part of match[1].split('/')) {
    const fields = part.split(':');
    if (fields.length !== 2 || !fields[0] || !fields[1]) return undefined;
    const [rawKey, rawMetric] = fields as [string, string];
    const key = rawKey.toUpperCase();
    if (metrics.has(key)) return undefined;
    metrics.set(key, rawMetric.toUpperCase());
  }
  const allowed: Record<string, string[]> = {
    AV: ['N', 'A', 'L', 'P'], AC: ['L', 'H'], AT: ['N', 'P'], PR: ['N', 'L', 'H'], UI: ['N', 'P', 'A'],
    VC: ['N', 'L', 'H'], VI: ['N', 'L', 'H'], VA: ['N', 'L', 'H'],
    SC: ['N', 'L', 'H'], SI: ['N', 'L', 'H'], SA: ['N', 'L', 'H'],
  };
  for (const [key, values] of Object.entries(allowed)) {
    const metric = metrics.get(key);
    if (!metric || !values.includes(metric)) return undefined;
  }
  const get = (key: string): string => metrics.get(key)!;
  if (['VC', 'VI', 'VA', 'SC', 'SI', 'SA'].every((key) => get(key) === 'N')) return 0;

  const eq1 = get('AV') === 'N' && get('PR') === 'N' && get('UI') === 'N'
    ? 0
    : get('AV') !== 'P' && (get('AV') === 'N' || get('PR') === 'N' || get('UI') === 'N') ? 1 : 2;
  const eq2 = get('AC') === 'L' && get('AT') === 'N' ? 0 : 1;
  const eq3 = get('VC') === 'H' && get('VI') === 'H'
    ? 0
    : ['VC', 'VI', 'VA'].some((key) => get(key) === 'H') ? 1 : 2;
  const eq4 = ['SC', 'SI', 'SA'].some((key) => get(key) === 'H') ? 1 : 2;
  const eq6 = ['VC', 'VI', 'VA'].some((key) => get(key) === 'H') ? 0 : 1;
  const macroVector = `${eq1}${eq2}${eq3}${eq4}0${eq6}`;
  const macroScore = CVSS4_MACROVECTOR_SCORES[macroVector];
  if (macroScore === undefined) return undefined;

  const eq1Maxes: Array<[string, string, string]> = eq1 === 0 ? [['N', 'N', 'N']]
    : eq1 === 1 ? [['A', 'N', 'N'], ['N', 'L', 'N'], ['N', 'N', 'P']]
      : [['P', 'N', 'N'], ['A', 'L', 'P']];
  const eq2Maxes: Array<[string, string]> = eq2 === 0 ? [['L', 'N']] : [['H', 'N'], ['L', 'P']];
  const eq3Maxes: Array<[string, string, string]> = eq3 === 0 ? [['H', 'H', 'H']]
    : eq3 === 1 ? [['L', 'H', 'H'], ['H', 'L', 'H']]
      : [['L', 'L', 'L']];
  const eq4Maxes: [string, string, string] = eq4 === 1 ? ['H', 'H', 'H'] : ['L', 'L', 'L'];
  const level = (key: string, metric: string): number => CVSS4_METRIC_LEVELS[key]?.[metric] ?? Number.NaN;
  let distances: number[] | undefined;
  outer: for (const [av, pr, ui] of eq1Maxes) {
    for (const [ac, at] of eq2Maxes) {
      for (const [vc, vi, va] of eq3Maxes) {
        const candidate = [
          level('AV', get('AV')) - level('AV', av), level('PR', get('PR')) - level('PR', pr), level('UI', get('UI')) - level('UI', ui),
          level('AC', get('AC')) - level('AC', ac), level('AT', get('AT')) - level('AT', at),
          level('VC', get('VC')) - level('VC', vc), level('VI', get('VI')) - level('VI', vi), level('VA', get('VA')) - level('VA', va),
          level('SC', get('SC')) - level('SC', eq4Maxes[0]), level('SI', get('SI')) - level('SI', eq4Maxes[1]), level('SA', get('SA')) - level('SA', eq4Maxes[2]),
        ];
        if (candidate.every((item) => Number.isFinite(item) && item >= 0)) {
          distances = candidate;
          break outer;
        }
      }
    }
  }
  if (!distances) return undefined;

  const prefix = `${eq1}${eq2}${eq3}${eq4}0`;
  const eq1Lower = CVSS4_MACROVECTOR_SCORES[`${eq1 + 1}${eq2}${eq3}${eq4}0${eq6}`];
  const eq2Lower = CVSS4_MACROVECTOR_SCORES[`${eq1}${eq2 + 1}${eq3}${eq4}0${eq6}`];
  const eq4Lower = CVSS4_MACROVECTOR_SCORES[`${eq1}${eq2}${eq3}${eq4 + 1}0${eq6}`];
  let eq3Lower: number | undefined;
  if (eq3 === 0 && eq6 === 0) {
    const left = CVSS4_MACROVECTOR_SCORES[`${prefix}1`];
    const right = CVSS4_MACROVECTOR_SCORES[`${eq1}${eq2}${eq3 + 1}${eq4}0${eq6}`];
    const lower = [left, right].filter((item): item is number => item !== undefined);
    eq3Lower = lower.length > 0 ? Math.max(...lower) : undefined;
  } else if (eq3 === 1 && eq6 === 0) {
    eq3Lower = CVSS4_MACROVECTOR_SCORES[`${prefix}1`];
  } else if (eq3 === 0 && eq6 === 1) {
    eq3Lower = CVSS4_MACROVECTOR_SCORES[`${eq1}${eq2}${eq3 + 1}${eq4}0${eq6}`];
  }

  const dimensions = [
    { lower: eq1Lower, distance: distances[0]! + distances[1]! + distances[2]!, depth: [0.1, 0.4, 0.5][eq1]! },
    { lower: eq2Lower, distance: distances[3]! + distances[4]!, depth: [0.1, 0.2][eq2]! },
    { lower: eq3Lower, distance: distances[5]! + distances[6]! + distances[7]!, depth: eq3 === 0 ? 0.7 : eq3 === 1 ? 0.8 : 1 },
    { lower: eq4Lower, distance: distances[8]! + distances[9]! + distances[10]!, depth: [0.6, 0.5, 0.4][eq4]! },
  ];
  let adjustment = 0;
  let count = 1;
  for (const dimension of dimensions) {
    if (dimension.lower === undefined) continue;
    count += 1;
    adjustment += (macroScore - dimension.lower) * dimension.distance / dimension.depth;
  }
  return Math.round(Math.max(0, Math.min(10, macroScore - adjustment / count)) * 10) / 10;
}

function cvssVectorScore(value: string): number | undefined {
  const vector = value.trim();
  if (/^CVSS:4\.0\//i.test(vector)) return cvss4VectorScore(vector);
  const match = vector.match(/^CVSS:(2\.0|3\.0|3\.1)\/(.+)$/i);
  if (!match?.[1] || !match[2]) return undefined;
  const metrics = new Map<string, string>();
  for (const part of match[2].split('/')) {
    const fields = part.split(':');
    if (fields.length !== 2 || !fields[0] || !fields[1]) return undefined;
    const [rawKey, rawMetric] = fields as [string, string];
    const key = rawKey.toUpperCase();
    if (metrics.has(key)) return undefined;
    metrics.set(key, rawMetric.toUpperCase());
  }
  const pick = (key: string, values: Record<string, number>): number | undefined => values[metrics.get(key) ?? ''];
  const version = match[1];
  const impactMetrics = [pick('C', { H: 0.56, L: 0.22, N: 0 }), pick('I', { H: 0.56, L: 0.22, N: 0 }), pick('A', { H: 0.56, L: 0.22, N: 0 })];
  const exploitability = [pick('AV', { N: 0.85, A: 0.62, L: 0.55, P: 0.2 }), pick('AC', { L: 0.77, H: 0.44 }), pick('PR', { N: 0.85, L: 0.62, H: 0.27 }), pick('UI', { N: 0.85, R: 0.62 })];
  if (version === '2.0') {
    const v2Impact = [pick('C', { C: 0.66, P: 0.275, N: 0 }), pick('I', { C: 0.66, P: 0.275, N: 0 }), pick('A', { C: 0.66, P: 0.275, N: 0 })];
    const v2Exploit = [pick('AV', { L: 0.395, A: 0.646, N: 1 }), pick('AC', { H: 0.35, M: 0.61, L: 0.71 }), pick('AU', { M: 0.45, S: 0.56, N: 0.704 })];
    if (v2Impact.some((item) => item === undefined) || v2Exploit.some((item) => item === undefined)) return undefined;
    const impact = 10.41 * (1 - (1 - v2Impact[0]!) * (1 - v2Impact[1]!) * (1 - v2Impact[2]!));
    if (impact === 0) return 0;
    const exploit = 20 * v2Exploit[0]! * v2Exploit[1]! * v2Exploit[2]!;
    return Math.round((((0.6 * impact) + (0.4 * exploit) - 1.5) * 1.176) * 10) / 10;
  }
  if (impactMetrics.some((item) => item === undefined) || exploitability.some((item) => item === undefined)) return undefined;
  const scopeChanged = metrics.get('S') === 'C';
  if (metrics.get('S') !== 'U' && !scopeChanged) return undefined;
  if (scopeChanged) {
    const privileged = pick('PR', { L: 0.68, H: 0.27, N: 0.85 });
    if (privileged === undefined) return undefined;
    exploitability[2] = privileged;
  }
  const impactBase = 1 - (1 - impactMetrics[0]!) * (1 - impactMetrics[1]!) * (1 - impactMetrics[2]!);
  const impact = scopeChanged
    ? 7.52 * (impactBase - 0.029) - 3.25 * (impactBase - 0.02) ** 15
    : 6.42 * impactBase;
  if (impact <= 0) return 0;
  const base = impact + 8.22 * exploitability[0]! * exploitability[1]! * exploitability[2]! * exploitability[3]!;
  return Math.ceil(Math.min(scopeChanged ? 1.08 * base : base, 10) * 10) / 10;
}

export function parseCvssScore(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 && value <= 10 ? value : undefined;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (/^CVSS:/i.test(trimmed)) return cvssVectorScore(trimmed);
  const numeric = Number(trimmed);
  return trimmed !== '' && Number.isFinite(numeric) && numeric >= 0 && numeric <= 10 ? numeric : undefined;
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function assertObjectArray(value: unknown, label: string): asserts value is Record<string, unknown>[] {
  if (!Array.isArray(value) || value.some((item) => !object(item))) {
    throw new Error(`${label} 必须是对象数组`);
  }
}

function assertOptionalObjectArray(record: Record<string, unknown>, key: string, label: string): void {
  if (record[key] !== undefined) assertObjectArray(record[key], label);
}

function assertExternalFindingLimit(count: number): void {
  if (count > MAX_EXTERNAL_FINDINGS) {
    throw new Error(`外部扫描器报告包含 ${count} 条发现，超过 ${MAX_EXTERNAL_FINDINGS} 条上限；为避免漏报，按不完整报告拒绝`);
  }
}

function parseJson(content: string): unknown {
  return JSON.parse(content) as unknown;
}

function assertExternalReportComplete(format: ExternalSecurityScannerConfig['format'], value: unknown): void {
  if (format === 'text') return;
  if (format === 'gitleaks') {
    const entries = Array.isArray(value) ? value : object(value) && Array.isArray(value.findings) ? value.findings : undefined;
    if (!entries) throw new Error('Gitleaks 输出不是发现数组');
    assertObjectArray(entries, 'Gitleaks 发现');
    return;
  }
  if (!object(value)) throw new Error('外部扫描器 JSON 输出必须是对象');
  if (format === 'sarif') {
    if (!Array.isArray(value.runs) || value.runs.length === 0) throw new Error('SARIF 缺少非空 runs 数组');
    for (const run of value.runs) {
      if (!object(run) || !Array.isArray(run.results)) throw new Error('SARIF run 缺少 results 数组');
      assertObjectArray(run.results, 'SARIF results');
      if (run.tool !== undefined && (!object(run.tool) || (run.tool.driver !== undefined && !object(run.tool.driver)))) {
        throw new Error('SARIF tool.driver 必须是对象');
      }
      if (object(run.tool) && object(run.tool.driver)) {
        assertOptionalObjectArray(run.tool.driver, 'rules', 'SARIF tool.driver.rules');
      }
      const invocations = array(run.invocations);
      if (invocations.length === 0) throw new Error('SARIF 缺少 invocations 执行完成元数据');
      for (const invocation of invocations) {
        if (!object(invocation) || invocation.executionSuccessful !== true) {
          throw new Error('SARIF executionSuccessful 不是 true');
        }
        assertOptionalObjectArray(invocation, 'toolExecutionNotifications', 'SARIF toolExecutionNotifications');
        assertOptionalObjectArray(invocation, 'toolConfigurationNotifications', 'SARIF toolConfigurationNotifications');
        const notifications = [...array(invocation.toolExecutionNotifications), ...array(invocation.toolConfigurationNotifications)];
        if (notifications.some((item) => object(item) && String(item.level ?? '').toLowerCase() === 'error')) {
          throw new Error('SARIF 报告包含执行错误通知');
        }
      }
    }
    return;
  }
  if (format === 'semgrep') {
    if (!Array.isArray(value.results) || !Array.isArray(value.errors)) throw new Error('Semgrep JSON 缺少 results/errors 数组');
    assertObjectArray(value.results, 'Semgrep results');
    assertObjectArray(value.errors, 'Semgrep errors');
    if (value.errors.length > 0) throw new Error(`Semgrep 报告包含 ${value.errors.length} 项执行错误`);
    return;
  }
  if (format === 'trivy') {
    if (!Array.isArray(value.Results)) throw new Error('Trivy JSON 缺少 Results 数组');
    assertObjectArray(value.Results, 'Trivy Results');
    for (const entry of value.Results) {
      for (const kind of ['Vulnerabilities', 'Misconfigurations', 'Secrets']) {
        assertOptionalObjectArray(entry, kind, `Trivy ${kind}`);
      }
    }
    return;
  }
  if (format === 'osv') {
    if (!Array.isArray(value.results)) throw new Error('OSV JSON 缺少 results 数组');
    assertObjectArray(value.results, 'OSV results');
    for (const result of value.results) {
      if (result.packages !== undefined) {
        assertObjectArray(result.packages, 'OSV packages');
        for (const entry of result.packages) {
          if (!object(entry.package) || typeof entry.package.name !== 'string' || !entry.package.name.trim()) {
            throw new Error('OSV package 必须包含非空 name');
          }
          assertOptionalObjectArray(entry, 'vulnerabilities', 'OSV vulnerabilities');
          assertOptionalObjectArray(entry, 'groups', 'OSV groups');
        }
      } else {
        if (!object(result.package) || typeof result.package.name !== 'string' || !result.package.name.trim()) {
          throw new Error('OSV package 必须包含非空 name');
        }
        assertOptionalObjectArray(result, 'vulns', 'OSV vulns');
      }
    }
    return;
  }
}

function tags(...values: unknown[]): { cwe: string[]; cve: string[] } {
  const joined = values.filter((value): value is string => typeof value === 'string').join(' ');
  return {
    cwe: [...new Set(joined.match(/CWE-\d+/gi)?.map((item) => item.toUpperCase()) ?? [])],
    cve: [...new Set(joined.match(/CVE-\d{4}-\d+/gi)?.map((item) => item.toUpperCase()) ?? [])],
  };
}

function normalizedFile(value: unknown): string | undefined {
  const file = text(value);
  if (!file) return undefined;
  return file
    .replace(/^file:\/\/\/(?:workspace\/)?/i, '')
    .replace(/^\.\//, '')
    .replace(/^\/?workspace\//, '')
    .slice(0, 1000);
}

function stableRuleId(value: string): string {
  if (value.length <= 300 && !/:[a-f0-9]{28}$/.test(value)) return value;
  return `${value.slice(0, 271)}:${createHash('sha256').update(value).digest('hex').slice(0, 28)}`;
}

function sarifPartialError(findings: SecurityFinding[], message: string): Error {
  const error = new Error(message) as Error & { findings?: SecurityFinding[] };
  if (findings.length > 0) error.findings = findings;
  return error;
}

function parseSarif(value: unknown): SecurityFinding[] {
  if (!object(value) || !Array.isArray(value.runs)) throw new Error('SARIF 缺少 runs 数组');
  const findings: SecurityFinding[] = [];
  let resultCount = 0;
  for (const run of value.runs) {
    if (object(run) && Array.isArray(run.results)) resultCount += run.results.length;
  }
  assertExternalFindingLimit(resultCount);
  for (const run of value.runs) {
    if (!object(run) || !Array.isArray(run.results)) continue;
    const driver = object(run.tool) && object(run.tool.driver) ? run.tool.driver : {};
    const ruleList = array(driver.rules);
    const rules = new Map<string, Record<string, unknown>>();
    for (const rule of ruleList) {
      if (object(rule) && typeof rule.id === 'string') {
        if (rules.has(rule.id)) throw sarifPartialError(findings, `SARIF 规则 ID 重复：${rule.id}`);
        rules.set(rule.id, rule);
      }
    }
    for (const result of run.results) {
      if (!object(result)) continue;
      const kind = text(result.kind) ?? 'fail';
      if (!['notApplicable', 'pass', 'fail', 'review', 'open', 'informational'].includes(kind)) {
        throw sarifPartialError(findings, `SARIF result.kind 不受支持：${kind}`);
      }
      if (kind === 'notApplicable' || kind === 'pass') continue;
      const ruleReference = object(result.rule) ? result.rule : {};
      const resultRuleIndex = number(result.ruleIndex);
      const referenceRuleIndex = number(ruleReference.index);
      for (const index of [resultRuleIndex, referenceRuleIndex]) {
        if (index !== undefined && (!Number.isInteger(index) || index < 0 || index >= ruleList.length)) {
          throw sarifPartialError(findings, `SARIF ruleIndex 越界或非法：${index}`);
        }
      }
      if (resultRuleIndex !== undefined && referenceRuleIndex !== undefined && resultRuleIndex !== referenceRuleIndex) {
        throw sarifPartialError(findings, `SARIF ruleIndex 与 rule.index 不一致：${resultRuleIndex}/${referenceRuleIndex}`);
      }
      const ruleIndex = resultRuleIndex ?? referenceRuleIndex;
      const indexedRule = ruleIndex !== undefined && object(ruleList[ruleIndex]) ? ruleList[ruleIndex] : undefined;
      const resultRuleId = text(result.ruleId);
      const referenceRuleId = text(ruleReference.id);
      if (resultRuleId && referenceRuleId && resultRuleId !== referenceRuleId) {
        throw sarifPartialError(findings, `SARIF ruleId 与 rule.id 不一致：${resultRuleId}/${referenceRuleId}`);
      }
      const explicitRuleId = resultRuleId ?? referenceRuleId;
      const ruleId = explicitRuleId ?? text(indexedRule?.id) ?? 'external.sarif.rule';
      const rule = indexedRule ?? rules.get(ruleId) ?? {};
      if (ruleIndex !== undefined && explicitRuleId && text(indexedRule?.id) !== explicitRuleId) {
        throw sarifPartialError(findings, `SARIF ruleId 与 ruleIndex 指向规则不一致：${explicitRuleId}`);
      }
      const message = object(result.message) ? text(result.message.text) ?? text(result.message.markdown) : undefined;
      const location = array(result.locations)[0];
      const physical = object(location) && object(location.physicalLocation) ? location.physicalLocation : {};
      const artifact = object(physical.artifactLocation) ? physical.artifactLocation : {};
      const region = object(physical.region) ? physical.region : {};
      const taxonomy = object(rule.properties) ? array(rule.properties.tags) : [];
      const properties = object(rule.properties) ? rule.properties : {};
      const resultProperties = object(result.properties) ? result.properties : {};
      const packageIdentity = text(resultProperties.package);
      const identified = tags(...taxonomy, ...array(properties.cwe), ...array(properties.cve), ruleId);
      findings.push(finding({
        scanner: 'external', ruleId: stableRuleId(`sarif.${ruleId}`),
        title: truncate(message ?? `外部 SARIF 发现：${ruleId}`, 300),
        description: truncate(message ?? `扫描器 ${text(driver.name) ?? 'unknown'} 报告了 ${ruleId}。`, 2000),
        severity: severityFromText(
          text(result.level) ?? (object(rule.defaultConfiguration) ? text(rule.defaultConfiguration.level) : undefined),
          'medium',
        ),
        confidence: number(result.rank) !== undefined ? Math.min(1, number(result.rank)!) : 0.8,
        ...identified,
        ...(packageIdentity ? { package: packageIdentity } : {}),
        file: normalizedFile(artifact.uri), line: number(region.startLine),
        evidence: text(resultProperties.evidence),
        remediation: object(rule.properties) ? text(rule.properties.remediation) : undefined,
      }));
    }
  }
  return findings;
}

function parseSemgrep(value: unknown): SecurityFinding[] {
  if (!object(value) || !Array.isArray(value.results)) throw new Error('Semgrep JSON 缺少 results 数组');
  assertExternalFindingLimit(value.results.length);
  const findings: SecurityFinding[] = [];
  for (const result of value.results) {
    if (!object(result)) continue;
    const extra = object(result.extra) ? result.extra : {};
    const metadata = object(extra.metadata) ? extra.metadata : {};
    const start = object(result.start) ? result.start : {};
    const identified = tags(...array(metadata.cwe), ...array(metadata.cve), text(extra.metavars));
    findings.push(finding({
      scanner: 'external', ruleId: stableRuleId(`semgrep.${text(extra.check_id) ?? text(result.check_id) ?? 'rule'}`),
      title: truncate(text(extra.message) ?? 'Semgrep 安全发现', 300),
      description: truncate(text(extra.message) ?? 'Semgrep 报告了匹配代码模式。', 2000),
      severity: severityFromText(text(extra.severity), 'medium'), confidence: 0.8, ...identified,
      file: normalizedFile(result.path), line: number(start.line),
      evidence: text(extra.lines), remediation: text(metadata.remediation),
    }));
  }
  return findings;
}

function parseTrivy(value: unknown): SecurityFinding[] {
  if (!object(value) || !Array.isArray(value.Results)) throw new Error('Trivy JSON 缺少 Results 数组');
  const findingCount = value.Results.reduce((count, entry) => object(entry)
    ? count + ['Vulnerabilities', 'Misconfigurations', 'Secrets'].reduce((sum, kind) => sum + array(entry[kind]).length, 0)
    : count, 0);
  assertExternalFindingLimit(findingCount);
  const findings: SecurityFinding[] = [];
  for (const entry of value.Results) {
    if (!object(entry)) continue;
    const target = text(entry.Target);
    for (const kind of ['Vulnerabilities', 'Misconfigurations', 'Secrets']) {
      for (const item of array(entry[kind])) {
        if (!object(item)) continue;
        const id = text(item.VulnerabilityID) ?? text(item.ID) ?? text(item.RuleID) ?? `trivy.${kind.toLowerCase()}`;
        const fixed = text(item.FixedVersion);
        const primaryUrl = text(item.PrimaryURL) ?? text(item.References);
        const title = text(item.Title) ?? text(item.Description) ?? `Trivy ${kind} 发现`;
        const description = text(item.Description) ?? title;
        const location = object(item.CauseMetadata) && object(item.CauseMetadata.Resource) ? item.CauseMetadata.Resource : {};
        const start = object(location.start) ? location.start : {};
        const pkgPath = text(item.PkgPath) ?? target;
        const packageName = text(item.PkgName);
        const packageVersion = text(item.PkgVersion);
        const identifier = object(item.PkgIdentifier) ? item.PkgIdentifier : {};
        const purl = text(identifier.PURL);
        const purlMatch = purl?.match(/^pkg:([^/]+)\/([^@?#]+)(?:@[^?#]+)?(?:[?#]|$)/i);
        const packageEcosystem = purlMatch?.[1] ?? text(entry.Type) ?? text(entry.Class);
        let packageNamespace: string | undefined;
        if (purlMatch?.[2] && packageName) {
          try {
            const segments = decodeURIComponent(purlMatch[2]).split('/');
            if (segments.length > 1 && segments.at(-1) === packageName) {
              packageNamespace = segments.slice(0, -1).join(packageEcosystem?.toLowerCase() === 'maven' ? ':' : '/');
            }
          } catch {
            packageNamespace = undefined;
          }
        }
        const packageQualifier = packageNamespace ? `${packageNamespace}${packageEcosystem?.toLowerCase() === 'maven' ? ':' : '/'}` : '';
        const packageIdentity = packageName
          ? `${packageEcosystem ? `${packageEcosystem}:` : ''}${packageQualifier}${packageName}${packageVersion ? `@${packageVersion}` : ''}`
          : undefined;
        const identified = tags(...array(item.CweIDs), id);
        findings.push(finding({
          scanner: 'external', ruleId: stableRuleId(`trivy.${id}`), title: truncate(title, 300),
          description: truncate(description, 2000), severity: severityFromText(text(item.Severity), 'medium'),
          confidence: kind === 'Secrets' ? 0.95 : 0.85, ...identified,
          ...(packageIdentity ? { package: packageIdentity } : {}),
          file: normalizedFile(pkgPath), line: number(start.line) ?? number(item.StartLine),
          evidence: kind === 'Secrets' ? '<已脱敏：外部密钥扫描匹配>' : text(item.Match),
          remediation: fixed ? `升级到 ${fixed}。${text(item.Resolution) ?? ''}` : text(item.Resolution) ?? primaryUrl,
        }));
      }
    }
  }
  return findings;
}

function parseOsv(value: unknown): SecurityFinding[] {
  if (!object(value) || !Array.isArray(value.results)) throw new Error('OSV JSON 缺少 results 数组');
  const findings: SecurityFinding[] = [];
  const appendVulnerability = (vuln: unknown, pkg: Record<string, unknown>, groups: unknown[]): void => {
    if (!object(vuln)) return;
    if (findings.length >= MAX_EXTERNAL_FINDINGS) {
      throw new Error(`外部扫描器报告包含超过 ${MAX_EXTERNAL_FINDINGS} 条发现；为避免漏报，按不完整报告拒绝`);
    }
    const id = text(vuln.id) ?? 'osv.unknown';
    const database = object(vuln.database_specific) ? vuln.database_specific : {};
    const severityGroup = array(groups).find((item): item is Record<string, unknown> => object(item) && array(item.ids).includes(id));
    const severityValue = text(database.severity) ?? text(vuln.severity) ?? text(severityGroup?.max_severity);
    if (vuln.severity !== undefined && !Array.isArray(vuln.severity)) {
      throw new Error(`OSV ${id} 的 severity 必须是数组`);
    }
    const severityEntries = array(vuln.severity);
    if (severityEntries.some((item) => !object(item))) throw new Error(`OSV ${id} 的 severity 条目必须是对象`);
    const severityScores = severityEntries.map((item) => object(item) ? item.score : undefined);
    for (const score of severityScores) {
      if (score === undefined || parseCvssScore(score) === undefined) {
        throw new Error(`OSV ${id} 包含无法解析的 CVSS 严重度`);
      }
    }
    const parsedScores = severityScores.map((score) => parseCvssScore(score));
    const cvssScore = parsedScores.length > 0
      ? Math.max(...parsedScores.map((score) => score!))
      : parseCvssScore(severityValue);
    if (cvssScore === undefined && typeof severityValue === 'string' && /^CVSS:/i.test(severityValue.trim())) {
      throw new Error(`OSV ${id} 包含无法解析的 CVSS 向量`);
    }
    const severity = cvssScore !== undefined
      ? cvssScore >= 9 ? 'critical' : cvssScore >= 7 ? 'high' : cvssScore >= 4 ? 'medium' : cvssScore > 0 ? 'low' : 'info'
      : severityValue
        ? severityFromText(severityValue)
        : 'medium';
    const fixedVersions: string[] = [];
    for (const affected of array(vuln.affected)) {
      if (!object(affected)) continue;
      for (const range of array(affected.ranges)) {
        if (!object(range)) continue;
        for (const event of array(range.events)) {
          if (object(event) && typeof event.fixed === 'string') fixedVersions.push(event.fixed);
        }
      }
    }
    const aliases = array(vuln.aliases).filter((item): item is string => typeof item === 'string');
    const identified = tags(...aliases, id, ...array(database.cwe), ...array(database.cwe_ids));
    const packageName = text(pkg.name) ?? 'unknown';
    const packageVersion = text(pkg.version);
    const packageIdentity = `${text(pkg.ecosystem) ?? 'unknown'}:${packageName}${packageVersion ? `@${packageVersion}` : ''}`;
    findings.push(finding({
      scanner: 'external', ruleId: stableRuleId(`osv.${id}`),
      title: truncate(text(vuln.summary) ?? `OSV 漏洞 ${id}`, 300),
      description: truncate(text(vuln.details) ?? text(vuln.summary) ?? `${text(pkg.name) ?? '依赖'} 存在已知漏洞。`, 2000),
      severity, confidence: 0.9, ...identified, package: packageIdentity,
      evidence: `${text(pkg.ecosystem) ?? ''} ${packageName}${packageVersion ? `@${packageVersion}` : ''}`.trim(),
      remediation: fixedVersions.length > 0 ? `升级到 ${[...new Set(fixedVersions)].join(' / ')} 或更高版本。` : text(database.remediation),
    }));
  };
  for (const result of value.results) {
    if (!object(result)) continue;
    if (Array.isArray(result.packages)) {
      for (const entry of result.packages) {
        if (!object(entry)) continue;
        const pkg = object(entry.package) ? entry.package : {};
        for (const vuln of array(entry.vulnerabilities)) appendVulnerability(vuln, pkg, array(entry.groups));
      }
      continue;
    }
    const pkg = object(result.package) ? result.package : {};
    for (const vuln of array(result.vulns)) appendVulnerability(vuln, pkg, []);
  }
  return findings;
}

function parseGitleaks(value: unknown): SecurityFinding[] {
  const entries = Array.isArray(value) ? value : object(value) && Array.isArray(value.findings) ? value.findings : undefined;
  if (!entries) throw new Error('Gitleaks 输出不是发现数组');
  assertExternalFindingLimit(entries.length);
  return entries.flatMap((item) => {
    if (!object(item)) return [];
    const ruleId = text(item.RuleID) ?? text(item.RuleId) ?? 'gitleaks.rule';
    return [finding({
      scanner: 'external', ruleId: stableRuleId(`gitleaks.${ruleId}`),
      title: `Gitleaks 密钥发现：${text(item.Description) ?? ruleId}`,
      description: '外部密钥扫描器在项目文件中发现了疑似凭据。', severity: 'high', confidence: 0.95,
      cwe: ['CWE-798'], file: normalizedFile(item.File), line: number(item.StartLine),
      evidence: '<已脱敏：外部密钥扫描匹配>', remediation: '轮换凭据、移除源码并清理版本历史。',
    })];
  });
}

function parseText(content: string): SecurityFinding[] {
  const lines = content.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  assertExternalFindingLimit(lines.length);
  const findings: SecurityFinding[] = [];
  for (const [index, value] of lines.entries()) {
    const match = value.match(/^(.+?):(\d+)(?::\d+)?:\s*(?:(critical|high|medium|low|info)\s*[:\-]\s*)?(.+)$/i);
    if (!match?.[1] || !match[2] || !match[4]) {
      throw new Error(`外部文本报告第 ${index + 1} 行无法解析，按不完整报告拒绝`);
    }
    findings.push(finding({
      scanner: 'external', ruleId: stableRuleId(`text.${match[4]}`), title: truncate(match[4], 300),
      description: truncate(match[4], 2000), severity: severityFromText(match[3], 'medium'),
      confidence: 0.6, file: normalizedFile(match[1]), line: Number(match[2]), evidence: '<文本规则匹配>',
    }));
  }
  return findings;
}

export function parseExternalReport(format: ExternalSecurityScannerConfig['format'], content: string): SecurityFinding[] {
  const value: unknown = format === 'text' ? content : parseJson(content);
  assertExternalReportComplete(format, value);
  switch (format) {
    case 'sarif': return parseSarif(value);
    case 'semgrep': return parseSemgrep(value);
    case 'trivy': return parseTrivy(value);
    case 'osv': return parseOsv(value);
    case 'gitleaks': return parseGitleaks(value);
    case 'text': return parseText(content);
  }
}

export function isExternalExitAcceptable(
  code: number | null,
  stdout: string,
  format: ExternalSecurityScannerConfig['format'] = 'text',
  findingCount = 0,
): boolean {
  if (code === 0) return true;
  if (code !== 1 || stdout.trim().length === 0 || findingCount <= 0) return false;
  return format !== 'trivy';
}

const MAX_EXTERNAL_REPORT_BYTES = 8 * 1024 * 1024;

async function readExternalReportFile(reportPath: string, outputDir: string): Promise<string> {
  const [resolvedRoot, resolvedReport] = await Promise.all([realpath(outputDir), realpath(reportPath)]);
  const relativeReport = path.relative(resolvedRoot, resolvedReport);
  if (!relativeReport || relativeReport === '..' || relativeReport.startsWith(`..${path.sep}`) || path.isAbsolute(relativeReport)) {
    throw new Error('报告路径解析后越出沙箱输出目录');
  }
  // realpath 之后再 lstat/readFile 存在换链竞态；用 O_NOFOLLOW 打开一次，
  // 后续 fstat 与读取都基于同一个文件描述符。
  const handle = await open(reportPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error('报告路径不是普通文件');
    if (info.size > MAX_EXTERNAL_REPORT_BYTES) throw new Error('报告文件超过 8MB 上限');
    const buffer = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < info.size) {
      const { bytesRead } = await handle.read(buffer, offset, info.size - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    return buffer.subarray(0, offset).toString('utf8');
  } finally {
    await handle.close();
  }
}

async function scanExternalScanner(
  config: Config,
  scanner: ExternalSecurityScannerConfig,
  options: { runDir: string; runtimeAvailable: boolean; runtimeReason?: string },
  startedAt: number,
): Promise<ExternalScanOutcome | null> {
  if (!scanner.enabled) {
    if (!scanner.required) {
      return {
        scanner,
        findings: [],
        durationMs: 0,
        skipped: `外部扫描器 ${scanner.name} 已禁用（非必需），未执行扫描`,
      };
    }
    const artifactDir = path.join(options.runDir, 'security', 'external');
    await ensureDir(artifactDir);
    const error = `必需外部扫描器 ${scanner.name} 已禁用`;
    await writeJson(path.join(artifactDir, `${safeSegment(scanner.name)}.json`), redactObject({ scanner: scanner.name, error, duration_ms: 0 }));
    return { scanner, findings: [], durationMs: 0, error };
  }
  const artifactDir = path.join(options.runDir, 'security', 'external');
  await ensureDir(artifactDir);
  const scannerName = safeSegment(scanner.name);
  const artifact = path.join(artifactDir, `${scannerName}.json`);
  if (!options.runtimeAvailable) {
    const error = `外部扫描器 ${scanner.name} 无法在沙箱运行：${options.runtimeReason ?? '运行时不可用'}`;
    await writeJson(artifact, redactObject({ scanner: scanner.name, error, duration_ms: Date.now() - startedAt }));
    return { scanner, findings: [], durationMs: Date.now() - startedAt, error };
  }
  const stagingRoot = config.security.sandbox.mode === 'host'
    ? undefined
    : await mkdtemp(path.join(os.tmpdir(), 'eyeguard-external-'));
  if (stagingRoot) await chmod(stagingRoot, 0o755);
  try {
    const outputDir = stagingRoot
      ? path.join(stagingRoot, scannerName)
      : path.join(artifactDir, `${scannerName}-output`);
    await rm(outputDir, { recursive: true, force: true });
    await ensureDir(outputDir);
    const reportFile = scanner.reportPath
      ? path.join(outputDir, scanner.reportPath.slice('/output/'.length))
      : undefined;
    const execution = await runSandboxCommand(config, scanner.command, {
      cwd: config.configDir,
      outputDir,
      env: scanner.env,
      network: scanner.network,
      image: scanner.image,
      timeoutMs: scanner.timeoutMs,
      maxOutputBytes: 4 * 1024 * 1024,
    }).catch((error: Error) => ({
      code: null, signal: null, stdout: '', stderr: '', timedOut: false, outputTruncated: false, error: error.message,
    }));
    let findings: SecurityFinding[] = [];
    let error: string | undefined;
    let reason: string | undefined;
    if (execution.error) error = execution.error;
    else if (execution.timedOut) error = `外部扫描器 ${scanner.name} 超时`;
    else if (execution.outputTruncated) error = `外部扫描器 ${scanner.name} 输出超过上限并被截断，按不完整报告拒绝`;
    else {
      try {
        const content = reportFile
          ? await readExternalReportFile(reportFile, outputDir)
          : execution.stdout;
        findings = parseExternalReport(scanner.format, content);
        if (!isExternalExitAcceptable(execution.code, content, scanner.format, findings.length)) {
          error = `外部扫描器 ${scanner.name} 退出码 ${execution.code ?? 'null'}`;
        } else {
          reason = `${scanner.format} 报告已解析；发现 ${findings.length} 项。`;
        }
      } catch (parseError) {
        const partial = (parseError as Error & { findings?: SecurityFinding[] }).findings;
        if (partial && partial.length > 0) findings = partial;
        error = `外部扫描器 ${scanner.name} 输出无法解析：${(parseError as Error).message}${
          findings.length > 0 ? `（已保留 ${findings.length} 项部分发现）` : ''
        }`;
      }
    }
    await writeJson(artifact, redactObject({
      scanner: scanner.name,
      format: scanner.format,
      image: scanner.image,
      report_path: scanner.reportPath ?? null,
      exit_code: execution.code,
      signal: execution.signal,
      timed_out: execution.timedOut,
      output_truncated: execution.outputTruncated,
      duration_ms: Date.now() - startedAt,
      finding_count: findings.length,
      error: error ?? null,
      stdout: truncate(redactText(execution.stdout), 100 * 1024),
      stderr: truncate(redactText(execution.stderr), 20 * 1024),
      findings,
    }));
    return { scanner, findings, durationMs: Date.now() - startedAt, ...(error ? { error } : {}), ...(reason ? { reason } : {}) };
  } finally {
    if (stagingRoot) {
      // 容器内 root（如 trivy --cache-dir）写出的文件在 Linux 宿主机上可能无删除权限；
      // 清理失败只能留下临时目录，不得覆盖已完成的扫描结果
      await rm(stagingRoot, { recursive: true, force: true }).catch(() => {});
    }
  }
}

export async function runExternalScanners(
  config: Config,
  options: { runDir: string; runtimeAvailable: boolean; runtimeReason?: string },
): Promise<ExternalScanOutcome[]> {
  const outcomes: ExternalScanOutcome[] = [];
  for (const scanner of config.security.externalScanners) {
    const startedAt = Date.now();
    try {
      const outcome = await scanExternalScanner(config, scanner, options, startedAt);
      if (outcome) outcomes.push(outcome);
    } catch (caught) {
      // 单个扫描器的准备/落盘异常不得吞掉其余扫描器结果，按错误结果保留证据
      const error = `外部扫描器 ${scanner.name} 执行失败：${(caught as Error).message ?? String(caught)}`;
      try {
        const artifactDir = path.join(options.runDir, 'security', 'external');
        await ensureDir(artifactDir);
        await writeJson(path.join(artifactDir, `${safeSegment(scanner.name)}.json`), redactObject({ scanner: scanner.name, error, duration_ms: Date.now() - startedAt }));
      } catch {
        // 错误产物写入失败时放弃落盘，保留内存中的错误结果
      }
      outcomes.push({ scanner, findings: [], durationMs: Date.now() - startedAt, error });
    }
  }
  return outcomes;
}
