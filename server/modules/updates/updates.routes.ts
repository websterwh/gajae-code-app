import { Router, type Response } from 'express';

import { asyncHandler } from '@/shared/utils.js';

import { updatesService, type UpdatesService } from './updates.service.js';

function fail(response: Response, error: unknown): Response {
  const message = error instanceof Error ? error.message : 'The update request failed.';
  const status = /already running|still running|nothing to update|cannot restart|no updates could be confirmed/iu.test(message) ? 409 : 500;
  return response.status(status).json({ success: false, error: { message } });
}

export function createUpdatesRouter(service: UpdatesService = updatesService): Router {
  const router = Router();

  // `check()` answers from a short-lived cache, so a poll does not become a
  // registry request per tab. There is no UI poller for this anymore; the
  // server applies updates on its own automatic schedule.
  router.get('/', asyncHandler(async (_request, response) => {
    try {
      response.json({
        success: true,
        data: {
          check: await service.check(),
          job: service.jobView(),
          restartAvailable: service.restartAvailable(),
          automaticEnabled: service.automaticEnabled(),
        },
      });
    } catch (error) {
      fail(response, error);
    }
  }));

  // Cheap progress read while the dialog is open: no registry or GitHub calls.
  router.get('/job', asyncHandler(async (_request, response) => {
    response.json({
      success: true,
      data: { job: service.jobView(), restartAvailable: service.restartAvailable() },
    });
  }));

  router.post('/check', asyncHandler(async (_request, response) => {
    try {
      response.json({ success: true, data: await service.check(true) });
    } catch (error) {
      fail(response, error);
    }
  }));

  // 202: the run continues after the request answers, and the dialog polls
  // `/job` for progress. Dismissing the dialog must not cancel it.
  router.post('/apply', asyncHandler(async (_request, response) => {
    try {
      response.status(202).json({ success: true, data: await service.apply() });
    } catch (error) {
      fail(response, error);
    }
  }));

  // The container's entrypoint supervises the server and starts it again after
  // it exits, so this answers first and terminates second.
  router.post('/restart', asyncHandler(async (_request, response) => {
    try {
      service.restart();
      response.status(202).json({ success: true, data: { restarting: true } });
    } catch (error) {
      fail(response, error);
    }
  }));

  return router;
}

export default createUpdatesRouter();
