/**
 * Public surface of the OIDC module. Cross-module imports must come through
 * here, so the router and the gate are named in one place.
 */
export { createOidcRouter } from './oidc.routes.js';
export {
  OIDC_EXEMPT_PREFIXES,
  admitsWithoutSession,
  clientAddress,
  clientAddressAllowed,
  createOidcGate,
  isExemptPath,
  isTrustedProxy,
  localAccessAdmits,
  noAuthEnabled,
  type OidcGateOptions,
} from './oidc.middleware.js';
export {
  DEFAULT_LOCAL_RANGES,
  OIDC_REDIRECT_PATH,
  mergeOidcConfig,
  oidcEnforcing,
  readOidcConfig,
  publicOidcConfig,
  resolvedAllowedIps,
  writeOidcConfig,
  type OidcConfig,
} from './oidc.config.js';
export {
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  cookieAttributes,
  createSession,
  hasSessionCookie,
  readSession,
  revokeAllSessions,
  revokeDesktopSessions,
  seal,
  serializeCookie,
  wantsPersistentSession,
} from './oidc.sessions.js';
