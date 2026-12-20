/** Filter the original scoped limits before any display collapse or wire bound.
 * Provider labels are never used to infer model applicability. */
export function selectModelQuotaReport<T extends { provider?: unknown; limits?: readonly { scope?: { modelId?: string; shared?: boolean } }[] }>(report: T, qualifiedModel: string): T {
  const slash = qualifiedModel.indexOf('/');
  const provider = qualifiedModel.slice(0, slash);
  const modelId = qualifiedModel.slice(slash + 1);
  if (slash < 1 || report.provider !== provider) return { ...report, limits: [] };
  const modelScopedProvider = provider === 'google';
  return {
    ...report,
    limits: (report.limits ?? []).filter(limit => limit.scope?.modelId === modelId
      || (!limit.scope?.modelId && (!modelScopedProvider || limit.scope?.shared === true))),
  };
}
