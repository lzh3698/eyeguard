// E-001 审查范围矩阵类型（独立模块避免继续膨胀 src/types.ts）。
import type { CheckStatus, CheckType, ProjectType } from '../types.js';

export const REVIEW_COVERAGE_CHECK_TYPES = [
  'deterministic',
  'protocol',
  'metric',
  'vision',
  'subjective',
  'probe',
] as const;

export type ReviewCoverageRequirementOrigin = 'custom' | 'template' | 'import' | 'candidate';

export interface ReviewCoverageRequirementConfig {
  id: string;
  description: string;
  category: string;
  source?: string;
  paths?: string[];
  scenes: string[];
  checkTypes: CheckType[];
  checks: string[];
  notApplicable: boolean;
  notApplicableReason?: string;
  origin?: ReviewCoverageRequirementOrigin;
  assertion?: ReviewCoverageCandidateAssertionConfig;
}

export type ReviewCoverageSourceFormat = 'gherkin' | 'openapi' | 'protobuf' | 'state_machine' | 'markdown' | 'sql';

export interface ReviewCoverageSourceConfig {
  format: ReviewCoverageSourceFormat;
  path: string;
}

export interface ReviewCoverageConfig {
  enabled: boolean;
  onGap: 'needs_review' | 'blocked';
  template: boolean;
  templateType?: ProjectType;
  sources: ReviewCoverageSourceConfig[];
  requirements: ReviewCoverageRequirementConfig[];
  requireSpecApproval?: boolean;
  candidatesPath?: string;
  candidateReport?: ReviewCoverageCandidateReport;
}

export interface ReviewCoverageCandidateAssertionConfig {
  type: CheckType;
  expr?: string;
  text?: string;
  description?: string;
}

export interface ReviewCoverageCandidateConfig {
  id?: string;
  description: string;
  category?: string;
  source?: string;
  scenes?: string[];
  checkTypes?: CheckType[];
  checks?: string[];
  paths?: string[];
  notApplicable?: boolean;
  notApplicableReason?: string;
  assertion?: ReviewCoverageCandidateAssertionConfig;
  model?: string;
  rationale?: string;
}

export interface ReviewCoverageCandidateAccepted {
  index: number;
  input: string;
  id: string;
  requirementId: string;
  description: string;
  model?: string;
  rationale?: string;
  assertion?: ReviewCoverageCandidateAssertionConfig;
}

export interface ReviewCoverageCandidateRejected {
  index: number;
  input: string;
  id?: string;
  description?: string;
  model?: string;
  reasons: string[];
}

export interface ReviewCoverageCandidateReport {
  schema: 'eyeguard.review-candidates/1';
  total: number;
  acceptedCount: number;
  rejectedCount: number;
  accepted: ReviewCoverageCandidateAccepted[];
  rejected: ReviewCoverageCandidateRejected[];
  notes: string[];
  boundary: string;
}

export interface ReviewCoverageApprovalReport {
  required: boolean;
  passed: boolean;
  status?: string;
  reason?: string;
  changedSections: string[];
}

export type ReviewCoverageStatus = 'covered' | 'not_applicable' | 'uncovered';

export interface ReviewCoverageEvidenceItem {
  scene: string;
  id: string;
  type: CheckType;
  description: string;
  status: CheckStatus;
}

export interface ReviewCoverageItemResult {
  id: string;
  description: string;
  category: string;
  source?: string;
  origin?: ReviewCoverageRequirementOrigin;
  status: ReviewCoverageStatus;
  scenes: string[];
  checkTypes: CheckType[];
  checks: string[];
  matchedScenes: string[];
  matchedCheckIds: string[];
  evidence: ReviewCoverageEvidenceItem[];
  reason?: string;
}

export interface ReviewCoverageReport {
  schema: 'eyeguard.review-coverage/1';
  enabled: boolean;
  passed: boolean;
  onGap: 'needs_review' | 'blocked';
  verdictImpact: 'none' | 'needs_review' | 'blocked';
  total: number;
  covered: number;
  notApplicable: number;
  uncovered: number;
  coverageRate: number;
  missing: string[];
  items: ReviewCoverageItemResult[];
  approval?: ReviewCoverageApprovalReport;
  candidates?: ReviewCoverageCandidateReport;
  notes: string[];
  boundary: string;
}

export interface ChangeImpactItem {
  requirementId: string;
  description: string;
  category: string;
  source?: string;
  status: 'impacted' | 'human' | 'unbound';
  matchedFiles: string[];
  paths: string[];
  scenes: string[];
  checkTypes: CheckType[];
  checks: string[];
  viaDependencies?: string[];
  reason?: string;
}

export interface ChangeImpactReport {
  schema: 'eyeguard.change-impact/1';
  enabled: boolean;
  passed: boolean;
  verdictImpact: 'none' | 'needs_review' | 'blocked';
  onGap: 'needs_review' | 'blocked';
  changedFiles: string[];
  items: ChangeImpactItem[];
  uncoveredFiles: string[];
  requiredScenes: string[];
  requiredCheckTypes: CheckType[];
  requiredChecks: string[];
  requirementsWithoutPaths: string[];
  configChanged: boolean;
  contracts: Array<{ path: string; kind: 'contract' | 'grpc_contract'; scenes: string[] }>;
  baselines: Array<{ scene: string; files: string[] }>;
  notes: string[];
  boundary: string;
}

export interface ImpactRunVerification {
  schema: 'eyeguard.impact-run/1';
  runId: string;
  requiredScenes: Array<{ scene: string; present: boolean; completed: boolean }>;
  missingScenes: string[];
  missingCheckTypes: CheckType[];
  missingChecks: string[];
  passed: boolean;
  verdictImpact: 'none' | 'needs_review' | 'blocked';
  notes: string[];
  boundary: string;
}

export type ReviewCompletenessGapKind =
  | 'requirement_without_checks'
  | 'check_uncompiled'
  | 'evidence_missing'
  | 'applicability_unexplained'
  | 'change_impact_gap';

export interface ReviewCompletenessGap {
  kind: ReviewCompletenessGapKind;
  requirementId?: string;
  detail: string;
  refs: string[];
}

export interface ReviewCompletenessReport {
  schema: 'eyeguard.review-completeness/1';
  enabled: boolean;
  passed: boolean;
  onGap: 'needs_review' | 'blocked';
  verdictImpact: 'none' | 'needs_review' | 'blocked';
  totalRequirements: number;
  covered: number;
  notApplicable: number;
  gaps: ReviewCompletenessGap[];
  gapKinds: ReviewCompletenessGapKind[];
  missing: string[];
  changeImpact?: {
    evaluated: boolean;
    uncoveredFiles: string[];
    runVerificationPassed?: boolean;
  };
  notes: string[];
  boundary: string;
}

declare module '../types.js' {
  interface RunArtifacts {
    reviewCompletenessJson?: string;
  }
  interface RunResult {
    reviewCompleteness?: ReviewCompletenessReport;
  }
}
