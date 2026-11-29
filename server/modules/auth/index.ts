/**
 * Public surface of the local sign-in module. The page and its form live here
 * so the OIDC module keeps owning the session cookie and nothing else does.
 */
export { createLocalAuthRouter, localLoginEnabled, localLoginUsername } from './local-auth.routes.js';
export { renderLoginPage, safeReturnTo } from './login-page.js';
