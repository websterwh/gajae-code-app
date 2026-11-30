import { useEffect, useState } from 'react';

import { authenticatedFetch } from '../../../utils/api';

export function useSessionContextPreview(sessionId: string | null, running: boolean): number | undefined {
  const [result, setResult] = useState<{ sessionId: string; tokens?: number } | null>(null);
  useEffect(() => {
    if (!sessionId || running) {
      setResult(null);
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const response = await authenticatedFetch(`/api/providers/gjc/sessions/${encodeURIComponent(sessionId)}/context-preview`);
        if (!response.ok) return;
        const body = await response.json() as { data?: { tokens?: number } | null };
        const tokens = body.data?.tokens;
        if (!cancelled) setResult({ sessionId, tokens: typeof tokens === 'number' && Number.isFinite(tokens) && tokens >= 0 ? tokens : undefined });
      } catch { /* An unavailable preview is not zero tokens. */ }
    };
    void load();
    return () => { cancelled = true; };
  }, [sessionId, running]);
  return sessionId && result?.sessionId === sessionId ? result.tokens : undefined;
}
