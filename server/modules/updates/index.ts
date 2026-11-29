export { createUpdatesRouter, default as updatesRoutes } from './updates.routes.js';
export {
  UpdatesService,
  isNewerVersion,
  updatesService,
  type UpdateCandidate,
  type UpdateCheck,
  type UpdateJob,
  type UpdateJobItem,
} from './updates.service.js';
