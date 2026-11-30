/**
 * The sign-in page for a browser with no session.
 *
 * It is server-rendered on purpose: it is the one page a signed-out browser
 * can reach, so it must not depend on the app bundle, the router, or any API
 * that would itself ask for a session. The page offers the provider's sign-in
 * as the primary action and, when a local credential is configured, a plain
 * username-and-password form.
 */

const escapeHtml = (value: string): string => value.replace(/[&<>"']/gu, (character) => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}[character] as string));

export { safeReturnTo } from '@/shared/safe-return-to.js';

export type LoginPageOptions = {
  returnTo: string;
  /** The provider's sign-in is available (`/api/auth/oidc/start` works). */
  sso: boolean;
  /** A local password or deployment key is configured. */
  local: boolean;
  /** The username the stored or env password belongs to, as a starting value. */
  localUsername?: string;
  /** Shown above the form, e.g. a refused attempt from a previous sign-in. */
  error?: string | null;
};

export function renderLoginPage({ returnTo, sso, local, localUsername, error }: LoginPageOptions): string {
  // The same value is interpolated into a script: `<` must not be able to close
  // the element, because a path is allowed to contain it.
  const scriptDestination = JSON.stringify(returnTo).replace(/</gu, '\\u003c');
  const startUrl = `/api/auth/oidc/start?returnTo=${encodeURIComponent(returnTo)}`;
  const ssoBlock = sso
    ? `<a class="sso" href="${escapeHtml(startUrl)}"><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10 17l5-5-5-5M15 12H3M15 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4"/></svg><span>Continue with single sign-on</span></a>`
    : '';
  const divider = sso && local ? '<p class="divider"><span>or sign in with a password</span></p>' : '';
  const localBlock = local
    ? `<form id="local-form">
        <label for="username">Username</label>
        <input id="username" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" value="${escapeHtml(localUsername ?? '')}" required>
        <label for="password">Password</label>
        <input id="password" name="password" type="password" autocomplete="current-password" required>
        <button type="submit" class="password-button">Sign in <span aria-hidden="true">→</span></button>
        <p id="form-error" class="error" role="alert" hidden></p>
      </form>`
    : '';
  const errorBlock = error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<title>Sign in · Gajae Code</title>
<link rel="icon" href="/brand/mark.svg" type="image/svg+xml">
<style>
  :root { color-scheme: dark; --bg: #101014; --card: #19191e; --border: #34343d; --fg: #f7f5f3; --muted: #b7b4be; --primary: #dc613f; --primary-fg: #160c08; --input: #111115; --error: #ff9e99; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; min-height: 100dvh; display: grid; place-items: center; padding: 1.5rem; background: radial-gradient(ellipse at 50% 0%, #38211d 0, transparent 55%), var(--bg); color: var(--fg); font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  .shell { width: 100%; max-width: 26rem; }
  .brand { display: flex; align-items: center; justify-content: center; gap: 0.7rem; font-weight: 700; letter-spacing: -0.025em; font-size: 1.1rem; margin: 0 0 1.5rem; }
  .brand img { width: 2.6rem; height: 2.6rem; object-fit: contain; }
  main { border: 1px solid var(--border); border-radius: 1.25rem; background: var(--card); padding: clamp(1.4rem, 5vw, 2rem); box-shadow: 0 24px 70px rgb(0 0 0 / 30%); }
  h1 { margin: 0 0 0.45rem; font-size: 1.65rem; line-height: 1.2; letter-spacing: -0.045em; font-weight: 650; }
  p.sub { margin: 0 0 1.65rem; color: var(--muted); font-size: 0.9rem; }
  a.sso, button { display: flex; align-items: center; justify-content: center; gap: 0.6rem; width: 100%; min-height: 2.85rem; padding: 0.65rem 0.8rem; border-radius: 0.65rem; border: 1px solid transparent; font: inherit; font-weight: 650; text-decoration: none; cursor: pointer; }
  a.sso { background: var(--primary); color: var(--primary-fg); }
  a.sso:hover { filter: brightness(1.10); }
  .divider { display: flex; align-items: center; gap: 0.75rem; margin: 1.5rem 0; color: var(--muted); font-size: 0.75rem; }
  .divider::before, .divider::after { content: ""; flex: 1; height: 1px; background: var(--border); }
  form { display: grid; gap: 0.45rem; }
  label { color: var(--fg); font-size: 0.8rem; font-weight: 550; }
  input { width: 100%; min-height: 2.85rem; margin-bottom: 0.6rem; border-radius: 0.65rem; border: 1px solid var(--border); background: var(--input); color: var(--fg); padding: 0.65rem 0.8rem; font: inherit; font-size: 16px; }
  :is(a, button, input):focus-visible { outline: 2px solid var(--primary); outline-offset: 3px; }
  input:focus { border-color: var(--primary); }
  button { margin-top: 0.35rem; background: var(--input); color: var(--fg); border-color: var(--border); }
  button:hover { background: #292930; }
  button[disabled] { opacity: 0.6; cursor: progress; }
  .error { margin: 0 0 1rem; padding: 0.7rem 0.8rem; border: 1px solid #743f3d; border-radius: 0.55rem; color: var(--error); background: #321f21; font-size: 0.85rem; overflow-wrap: anywhere; }
  .footer { text-align: center; margin: 1.25rem 0 0; font-size: 0.75rem; color: var(--muted); }
  [hidden] { display: none !important; }
</style>
</head>
<body>
<div class="shell">
  <header class="brand"><img src="/brand/mark.svg" width="42" height="42" alt=""><span>Gajae Code</span></header>
  <main>
    <h1>Welcome back</h1>
    <p class="sub">Sign in to access your coding workspace.</p>
    ${errorBlock}
    ${ssoBlock}
    ${divider}
    ${localBlock}
  </main>
  <p class="footer">Your self-hosted coding workspace</p>
</div>
<script>
(() => {
  const destination = ${scriptDestination};
  const form = document.getElementById('local-form');
  if (!form) return;
  const failure = document.getElementById('form-error');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const username = document.getElementById('username').value.trim();
    const password = document.getElementById('password').value;
    if (!password) return;
    const button = form.querySelector('button');
    button.disabled = true;
    button.textContent = 'Signing in…';
    failure.hidden = true;
    try {
      const response = await fetch('/api/auth/local/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-api-key': password },
        body: JSON.stringify({ username, password }),
      });
      if (response.ok) {
        window.location.assign(destination);
        return;
      }
      const body = await response.json().catch(() => null);
      failure.textContent = (body && body.error && body.error.message) || 'That did not sign in.';
      failure.hidden = false;
    } catch {
      failure.textContent = 'The server could not be reached.';
      failure.hidden = false;
    } finally {
      button.disabled = false;
      button.textContent = 'Sign in';
    }
  });
})();
</script>
</body>
</html>`;
}
