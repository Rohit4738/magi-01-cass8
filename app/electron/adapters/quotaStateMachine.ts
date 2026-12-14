import type { QuotaState } from '../types';

export interface OpenCodeMeter {
  percent: number;
  limited: boolean;
  resetsAt?: number;
}

export interface OpenCodeBudget {
  id: string;
  limit: number;
  spent: number;
  scope?: 'each' | 'combined';
  coverage?: 'all' | 'models';
  models?: Array<{ providerID: string; modelID: string }>;
  vendors?: string[];
  resetsAt?: number;
}

export interface OpenCodeUsageLimits {
  go?: {
    rolling?: OpenCodeMeter;
    weekly?: OpenCodeMeter;
    monthly?: OpenCodeMeter;
  };
  budgets?: OpenCodeBudget[];
}

export interface QuotaSignalInput {
  limitsData: OpenCodeUsageLimits | null;
  endpointStatus: number | null; // 200, 401, 404, 503, or null
  recentRetry429: boolean;
  consecutive429Count: number;
  saw402: boolean;
  previousState: QuotaState;
  activeProviderId?: string;
  activeModelId?: string;
}

export interface QuotaEvaluation {
  state: QuotaState;
  detail: string;
  maxPercentUsed: number | null;
}

function isBudgetApplicable(budget: OpenCodeBudget, providerId?: string, modelId?: string): boolean {
  if (budget.coverage === 'all' || !budget.coverage) return true;
  if (providerId && budget.vendors?.includes(providerId)) return true;
  if (providerId && modelId && budget.models?.some((m) => m.providerID === providerId && m.modelID === modelId)) {
    return true;
  }
  return false;
}

/**
 * Evaluates OpenCode v2.5.1 quota/rate-limit signals per ADR-002.
 * Precedence: AUTH > DEPLETED > QUOTA_WARNING > STALE > NORMAL > N/A
 */
export function evaluateOpenCodeQuota(input: QuotaSignalInput): QuotaEvaluation {
  if (input.endpointStatus === 401 || input.endpointStatus === 403) {
    return { state: 'AUTH', detail: `OpenCode auth error (${input.endpointStatus})`, maxPercentUsed: null };
  }

  if (input.saw402) {
    return { state: 'DEPLETED', detail: 'Provider returned 402 Payment Required', maxPercentUsed: 100 };
  }

  const meters: OpenCodeMeter[] = [];
  if (input.limitsData?.go) {
    const { rolling, weekly, monthly } = input.limitsData.go;
    if (rolling) meters.push(rolling);
    if (weekly) meters.push(weekly);
    if (monthly) meters.push(monthly);
  }

  const applicableBudgets = (input.limitsData?.budgets ?? []).filter((b) =>
    isBudgetApplicable(b, input.activeProviderId, input.activeModelId)
  );

  // Compute max authoritative percentage used (0..100)
  const ratios: number[] = meters.map((m) => m.percent);
  for (const b of applicableBudgets) {
    if (b.limit <= 0) {
      ratios.push(100);
    } else {
      ratios.push(Math.min(100, (b.spent / b.limit) * 100));
    }
  }
  const maxPct = ratios.length > 0 ? Math.round(Math.max(...ratios) * 10) / 10 : null;

  // Check authoritative depletion
  if (meters.some((m) => m.limited)) {
    return { state: 'DEPLETED', detail: 'Go meter limited=true', maxPercentUsed: maxPct };
  }
  if (applicableBudgets.some((b) => b.limit <= 0 || b.spent >= b.limit)) {
    return { state: 'DEPLETED', detail: 'Console policy budget exhausted', maxPercentUsed: maxPct };
  }

  // Check warning thresholds (80% trigger, 75% hysteresis to clear)
  const warnThreshold = input.previousState === 'QUOTA_WARNING' ? 75 : 80;
  if (maxPct !== null && maxPct >= warnThreshold) {
    return {
      state: 'QUOTA_WARNING',
      detail: `Usage at ${maxPct}% (threshold ${warnThreshold}%)`,
      maxPercentUsed: maxPct
    };
  }

  if (input.consecutive429Count >= 3) {
    return {
      state: 'QUOTA_WARNING',
      detail: `RATE LIMITED (inferred: ${input.consecutive429Count}x 429)`,
      maxPercentUsed: maxPct
    };
  }

  if (input.recentRetry429) {
    return {
      state: 'QUOTA_WARNING',
      detail: 'Transient 429 / retry pressure active',
      maxPercentUsed: maxPct
    };
  }

  if (input.endpointStatus === 503) {
    return { state: 'STALE', detail: 'Usage endpoint returned 503 (stale)', maxPercentUsed: maxPct };
  }

  if (input.endpointStatus === 404 || input.limitsData === null) {
    return { state: 'N/A', detail: 'N/A (Unmetered / no Console sign-in)', maxPercentUsed: null };
  }

  return {
    state: 'NORMAL',
    detail: maxPct !== null ? `${maxPct}% used` : 'Normal',
    maxPercentUsed: maxPct
  };
}
