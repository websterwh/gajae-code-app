import { Router } from 'express';

import { sessionsDb } from '@/modules/database/index.js';
import { asyncHandler } from '@/shared/utils.js';

import { collectSessionUsage, collectUsageOverview, type UsageOverview } from './stats.service.js';

export type StatsService = {
  overview: (options?: { refresh?: boolean }) => Promise<UsageOverview>;
};

export function createStatsRouter(service: StatsService = { overview: collectUsageOverview }): Router {
  const router = Router();

  // `refresh=1` is the page's retry button: it bypasses the in-memory cache.
  router.get('/overview', asyncHandler(async (request, response) => {
    const refresh = request.query.refresh === '1' || request.query.refresh === 'true';
    response.json({ success: true, data: await service.overview({ refresh }) });
  }));

  router.get('/sessions/:sessionId', asyncHandler(async (request, response) => {
    const sessionId = request.params.sessionId;
    const session = typeof sessionId === 'string' ? sessionsDb.getSessionById(sessionId) : null;
    if (!session || session.provider !== 'gjc' || !session.jsonl_path) {
      response.json({ success: true, data: null });
      return;
    }
    const usage = await collectSessionUsage(session.jsonl_path).catch(() => null);
    response.json({ success: true, data: usage });
  }));

  return router;
}

export const statsRoutes = createStatsRouter();
