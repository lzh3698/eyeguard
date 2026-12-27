// E-101 分域缺陷基准：清单、注入与统计报告类型（独立模块）。
import type { Verdict } from '../types.js';

export const BENCHMARK_DOMAINS = [
  'web',
  'api',
  'cli',
  'desktop',
  'game2d',
  'game3d',
  'library',
  'perf',
  'embedded',
  'security',
  'business',
] as const;

export type BenchmarkDomain = (typeof BENCHMARK_DOMAINS)[number];

export type BenchmarkKind = 'defect' | 'control';

export type BenchmarkInjection =
  | { op: 'set'; path: string; value: unknown }
  | { op: 'append'; path: string; value: unknown }
  | { op: 'delete'; path: string };

export interface BenchmarkFilePatch {
  path: string;
  search?: string;
  replace?: string;
  append?: string;
}

export interface BenchmarkVariant {
  id: string;
  kind: BenchmarkKind;
  defectCategory?: string;
  core?: boolean;
  expectedVerdict: Verdict;
  expectedScene?: string;
  expectedCheck?: string;
  expectedRootCause?: string;
  source?: string;
  inject?: BenchmarkInjection[];
  filePatches?: BenchmarkFilePatch[];
  env?: Record<string, string>;
  notes?: string;
}

export interface BenchmarkCase {
  id: string;
  domain: BenchmarkDomain;
  environment: string;
  source: string;
  description?: string;
  variants: BenchmarkVariant[];
}

export interface BenchmarkManifest {
  schema: 'eyeguard.benchmark-manifest/1';
  name: string;
  cases: BenchmarkCase[];
}

export interface BenchmarkEvidenceObservation {
  resultJson: boolean;
  reportMarkdown: boolean;
  reportHtml: boolean;
  artifacts: string[];
  missingRefs?: string[];
}

export interface BenchmarkObservedCheck {
  id: string;
  description: string;
  status: string;
}

export interface BenchmarkObservedScene {
  name: string;
  verdict?: string;
  error?: string;
  checks: BenchmarkObservedCheck[];
}

export interface BenchmarkObservation {
  caseId: string;
  variantId: string;
  status: 'executed' | 'blocked' | 'error';
  runId?: string;
  verdict?: Verdict;
  reason?: string;
  scenes?: BenchmarkObservedScene[];
  evidence?: BenchmarkEvidenceObservation;
  rootCauseCandidates?: string[];
}

export interface BenchmarkVariantResult {
  caseId: string;
  variantId: string;
  domain: BenchmarkDomain;
  environment: string;
  kind: BenchmarkKind;
  defectCategory?: string;
  core: boolean;
  status: 'detected' | 'missed' | 'false_pass' | 'clean' | 'false_positive' | 'blocked' | 'error';
  executed: boolean;
  runId?: string;
  detected: boolean;
  falsePass: boolean;
  falsePositive: boolean;
  localized: boolean;
  rootCauseLocalized?: boolean;
  evidenceComplete: boolean;
  expectedVerdict: Verdict;
  expectedRootCause?: string;
  actualVerdict?: Verdict;
  matchedScene?: string;
  matchedCheck?: string;
  reasons: string[];
}

export interface BenchmarkCategoryMetrics {
  defectCategory: string;
  core: boolean;
  total: number;
  detected: number;
  falsePass: number;
  missed: number;
  blocked: number;
}

export interface BenchmarkMetrics {
  totalVariants: number;
  executed: number;
  blocked: number;
  errors: number;
  defects: number;
  controls: number;
  detected: number;
  missed: number;
  falsePass: number;
  falsePositive: number;
  recall: number;
  falsePassRate: number;
  falsePositiveRate: number;
  localizationAccuracy: number;
  rootCauseExpected: number;
  rootCauseAccuracy: number;
  evidenceCompleteness: number;
}

export interface BenchmarkReport {
  schema: 'eyeguard.benchmark/1';
  name: string;
  gate: {
    passed: boolean;
    reasons: string[];
    coreFalsePassCategories: string[];
  };
  metrics: BenchmarkMetrics;
  categories: BenchmarkCategoryMetrics[];
  domains: Record<string, { total: number; detected: number; falsePass: number; falsePositive: number; blocked: number }>;
  variants: BenchmarkVariantResult[];
  notes: string[];
  boundary: string;
}
