import { useEffect, useState } from 'react';

import { authenticatedFetch } from '../../../utils/api';

type SessionUsage = { tokens: number; turns: number; cost: number | null };

export function useSessionUsage(sessionId: string | undefined, running: boolean): SessionUsage | null {
  const [value, setValue] = useState<{ id: string; usage: SessionUsage | null } | null>(null);
  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    const load = async () => {
      try {
        const response = await authenticatedFetch(`/api/stats/sessions/${encodeURIComponent(sessionId)}`);
        if (!response.ok) return;
        const body = await response.json() as { data?: SessionUsage | null };
        if (!cancelled) setValue({ id: sessionId, usage: body.data ?? null });
      } catch { /* Keep the last reported measurement. */ }
    };
    void load();
    const timer = running ? setInterval(() => void load(), 30_000) : undefined;
    return () => { cancelled = true; clearInterval(timer); };
  }, [sessionId, running]);
  return value?.id === sessionId ? value?.usage ?? null : null;
}
