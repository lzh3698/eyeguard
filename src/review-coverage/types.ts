// E-001 审查范围矩阵类型（独立模块避免继续膨胀 src/types.ts）。
import type { CheckType, ProjectType } from '../types.js';

export interface ReviewCoverageRequirementConfig {
  id: string;
  description: string;
  category: string;
  scenes: string[];
  checkTypes: CheckType[];
  checks: string[];
  notApplicable: boolean;
  notApplicableReason?: string;
}

export interface ReviewCoverageConfig {
  enabled: boolean;
  onGap: 'needs_review' | 'blocked';
  template: boolean;
  templateType?: ProjectType;
  requirements: ReviewCoverageRequirementConfig[];
}

export type ReviewCoverageStatus = 'covered' | 'not_applicable' | 'uncovered';

export interface ReviewCoverageItemResult {
  id: string;
  description: string;
  category: string;
  status: ReviewCoverageStatus;
  scenes: string[];
  checkTypes: CheckType[];
  checks: string[];
  matchedScenes: string[];
  matchedCheckIds: string[];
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
  notes: string[];
  boundary: string;
}
