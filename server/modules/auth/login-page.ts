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

/**
 * Only a same-app path is accepted. The value arrives in the URL and is echoed
 * back into a `location.assign`, so an absolute or protocol-relative URL here
 * would make the login page an open redirect.
 */
export function safeReturnTo(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/login')) return '/';
  return raw.slice(0, 2048);
}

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
    ? `<a class="sso" href="${escapeHtml(startUrl)}">Continue with single sign-on</a>`
    : '';
  const divider = sso && local ? '<p class="divider">or</p>' : '';
  const localBlock = local
    ? `<form id="local-form" novalidate>
        <label for="username">Username</label>
        <input id="username" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" value="${escapeHtml(localUsername ?? '')}" required>
        <label for="password">Password</label>
        <input id="password" name="password" type="password" autocomplete="current-password" required>
        <button type="submit">Sign in</button>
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
<style>
  :root { color-scheme: dark; --bg: #0b0b0d; --card: #141417; --border: #2a2a30; --fg: #f4f4f5; --muted: #a1a1aa; --primary: hsl(14 89% 41%); --primary-fg: #fff8f3; }
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body { margin: 0; display: grid; place-items: center; padding: 1.5rem; background: var(--bg); color: var(--fg); font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { width: 100%; max-width: 22rem; border: 1px solid var(--border); border-radius: 0.9rem; background: var(--card); padding: 1.75rem; box-shadow: 0 1.5rem 4rem rgb(0 0 0 / 45%); }
  .mark { display: grid; place-items: center; width: 2.25rem; height: 2.25rem; margin-bottom: 1rem; border-radius: 0.6rem; background: var(--primary); color: var(--primary-fg); font-weight: 700; }
  h1 { margin: 0 0 0.25rem; font-size: 1.15rem; font-weight: 600; }
  p.sub { margin: 0 0 1.25rem; color: var(--muted); font-size: 0.85rem; }
  a.sso, button { display: flex; align-items: center; justify-content: center; width: 100%; min-height: 2.5rem; border-radius: 0.6rem; border: 1px solid transparent; font: inherit; font-weight: 500; text-decoration: none; cursor: pointer; }
  a.sso { background: var(--primary); color: var(--primary-fg); }
  a.sso:hover { filter: brightness(1.08); }
  .divider { margin: 1rem 0; text-align: center; color: var(--muted); font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.08em; }
  form { display: grid; gap: 0.35rem; }
  label { color: var(--muted); font-size: 0.75rem; font-weight: 500; }
  input { width: 100%; min-height: 2.5rem; margin-bottom: 0.5rem; border-radius: 0.55rem; border: 1px solid var(--border); background: #0f0f12; color: var(--fg); padding: 0 0.7rem; font: inherit; }
  input:focus { outline: 2px solid color-mix(in srgb, var(--primary) 55%, transparent); outline-offset: 1px; border-color: var(--primary); }
  button { margin-top: 0.35rem; background: #000; color: var(--fg); border-color: var(--border); }
  button:hover { background: #17171b; }
  button[disabled] { opacity: 0.6; cursor: progress; }
  .error { margin: 0.75rem 0 0; color: #f87171; font-size: 0.8rem; }
</style>
</head>
<body>
<main>
  <div class="mark" aria-hidden="true">G</div>
  <h1>Sign in</h1>
  <p class="sub">Gajae Code needs a session to open this app.</p>
  ${errorBlock}
  ${ssoBlock}
  ${divider}
  ${localBlock}
</main>
<script>
(() => {
  const destination = ${scriptDestination};
  const form = document.getElementById('local-form');
  if (!form) return;
  const failure = document.getElementById('form-error');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const username = form.username.value.trim();
    const password = form.password.value;
    if (!password) return;
    const button = form.querySelector('button');
    button.disabled = true;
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
    }
  });
})();
</script>
</body>
</html>`;
}
