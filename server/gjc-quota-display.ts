import type { UsageLimit, UsageReport } from '@gajae-code/ai/usage';

/** Use the SDK's own CLI display projection, not a second independent quota
 * classifier. The raw report and account selection cache remain untouched. */
export function prepareQuotaDisplayReport(
  report: UsageReport,
  collapse: (limits: readonly UsageLimit[]) => UsageLimit[],
): UsageReport {
  if (report.provider !== 'google-antigravity') return report;
  const limits = collapse(report.limits).map(limit => {
    const windowId = limit.window?.id || limit.scope.windowId;
    const period = windowId === '5h' ? '5-hour' : windowId === '7d' ? 'Weekly' : limit.window?.label;
    return {
      ...limit,
      label: period && period !== 'Default' && period !== limit.label ? `${limit.label} · ${period}` : limit.label,
    };
  });
  // Keep pools together and their short window before their long window.
  limits.sort((left, right) => {
    const pool = (label: string) => label.split(' · ')[0];
    const byPool = pool(left.label).localeCompare(pool(right.label));
    return byPool || (left.window?.durationMs ?? Infinity) - (right.window?.durationMs ?? Infinity);
  });
  return { ...report, limits };
}

/** Filter the original scoped limits before any display collapse or wire bound.
 * Provider labels are never used to infer model applicability. */
export function selectModelQuotaReport<T extends { provider?: unknown; limits?: readonly { scope?: { modelId?: string; shared?: boolean } }[] }>(report: T, qualifiedModel: string): T {
  const slash = qualifiedModel.indexOf('/');
  const provider = qualifiedModel.slice(0, slash);
  const modelId = qualifiedModel.slice(slash + 1);
  if (slash < 1 || report.provider !== provider) return { ...report, limits: [] };
  const modelScopedProvider = provider === 'google' || provider === 'google-antigravity';
  return {
    ...report,
    limits: (report.limits ?? []).filter(limit => limit.scope?.modelId === modelId
      || (!limit.scope?.modelId && (!modelScopedProvider || limit.scope?.shared === true))),
  };
}
