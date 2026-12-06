import type { UsageLimit, UsageReport } from '@gajae-code/ai/usage';

// SDK 0.22.4 removed the legacy Google Antigravity API and its display
// classifier. Preserve the previous presentation of cached legacy reports
// without assigning those quotas to the native credentialless agy provider.
function legacyPool(modelId: string): string | undefined {
  const id = modelId.trim().toLowerCase();
  if (!id || /^(tab_|chat_)/u.test(id)) return undefined;
  if (id.startsWith('claude') || id.startsWith('gpt-')) return 'Claude / GPT-OSS';
  if (id.startsWith('gemini')) return id.includes('argon') ? 'Gemini Argon' : 'Gemini';
  return modelId;
}

function legacyWindow(limit: UsageLimit): UsageLimit {
  const window = limit.window;
  if (!window) return limit;
  const raw = (window.id || limit.scope.windowId || '').toLowerCase();
  const short = 5 * 3_600_000;
  const weekly = 7 * 86_400_000;
  const inferred = (!raw || raw === 'default') && typeof window.resetsAt === 'number' && Number.isFinite(window.resetsAt)
    ? (window.resetsAt - Date.now() <= short + 300_000 ? '5h' : '7d') : raw;
  const id = inferred === 'weekly' ? '7d' : inferred;
  if (id !== '5h' && id !== '7d') return limit;
  return { ...limit, scope: { ...limit.scope, windowId: id }, window: {
    ...window, id, label: id === '5h' ? '5 Hour' : '7 Day',
    durationMs: window.durationMs ?? (id === '5h' ? short : weekly),
  } };
}

function legacyUsedFraction(limit: UsageLimit): number | undefined {
  const { amount } = limit;
  if (typeof amount.usedFraction === 'number' && Number.isFinite(amount.usedFraction)) return amount.usedFraction;
  if (typeof amount.remainingFraction === 'number' && Number.isFinite(amount.remainingFraction)) return 1 - amount.remainingFraction;
  if (typeof amount.used === 'number' && typeof amount.limit === 'number' && amount.limit > 0) return amount.used / amount.limit;
  return undefined;
}

function legacySignature(limit: UsageLimit): string | undefined {
  const fraction = legacyUsedFraction(limit);
  const reset = limit.window?.resetsAt;
  if (fraction === undefined || typeof reset !== 'number' || !Number.isFinite(reset)) return undefined;
  return JSON.stringify([limit.scope.tier ?? '', limit.window?.id ?? limit.scope.windowId ?? 'default', reset, Math.round(fraction * 10_000)]);
}

function normalizeLegacyAntigravity(limits: readonly UsageLimit[]): UsageLimit[] {
  const normalized = limits.flatMap(raw => {
    if (String(raw.scope.provider) !== 'google-antigravity' || !raw.scope.modelId) return [raw];
    const label = legacyPool(raw.scope.modelId);
    if (label === undefined) return [];
    const limit = legacyWindow(raw);
    // Missing percent with a reset was the legacy fetcher's exhausted encoding.
    const missing = legacyUsedFraction(limit) === undefined && typeof limit.window?.resetsAt === 'number'
      && Number.isFinite(limit.window.resetsAt);
    return [{ ...limit, label, ...(missing ? {
      amount: { unit: 'percent' as const, remainingFraction: 0, usedFraction: 1, remaining: 0, used: 100, limit: 100 },
      status: 'exhausted' as const,
    } : {}) }];
  });
  const geminiSignatures = new Set(normalized.filter(limit => String(limit.scope.provider) === 'google-antigravity' && limit.label === 'Gemini')
    .map(legacySignature).filter((signature): signature is string => signature !== undefined));
  return normalized.map(limit => {
    const signature = legacySignature(limit);
    return String(limit.scope.provider) === 'google-antigravity' && limit.label === 'Gemini Argon' && signature !== undefined && geminiSignatures.has(signature)
      ? { ...limit, label: 'Gemini' } : limit;
  });
}

/** Keep legacy reports read-only, while using the SDK's generic deduplication
 * for equal pool/window labels. Never project an old quota onto an agy model. */
export function prepareQuotaDisplayReport(
  report: UsageReport,
  collapse: (limits: readonly UsageLimit[]) => UsageLimit[],
): UsageReport {
  if (report.provider !== 'google-antigravity') return report;
  const limits = collapse(normalizeLegacyAntigravity(report.limits)).map(limit => {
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
