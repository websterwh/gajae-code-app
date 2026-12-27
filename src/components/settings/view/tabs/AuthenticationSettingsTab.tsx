import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, KeyRound, Loader2, LogOut, RefreshCw, ShieldAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { authenticatedFetch } from '../../../../utils/api';
import { signInHref } from '../../../../utils/remoteDesktopBrowser';
import SettingsCard from '../SettingsCard';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';
import SettingsToggle from '../SettingsToggle';

type OidcConfig = {
  enabled: boolean;
  issuer: string;
  clientId: string;
  hasClientSecret: boolean;
  scopes: string;
  redirectUri: string;
  allowedGroups: string[];
  allowLocal: boolean;
  allowedIps: string[];
  /** What an empty allowedIps list actually grants; the API resolves it. */
  resolvedAllowedIps: string[];
};

type Discovery = {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
};

type Session = { email: string; name: string; expiresAt: number };

type LocalPasswordStatus = { hasPassword: boolean; username: string; envPassword: boolean };

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

const inputClass = 'w-full touch-manipulation rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary';

/** Accept a pasted discovery document URL; the issuer is its base. */
const normalizeIssuerInput = (value: string): string => value
  .trim()
  .replace(/\/+$/u, '')
  .replace(/\/\.well-known\/openid-configuration$/u, '');

const parseList = (value: string): string[] => value
  .split(',')
  .map((entry) => entry.trim())
  .filter(Boolean);

const emptyConfig: OidcConfig = {
  enabled: false,
  issuer: '',
  clientId: '',
  hasClientSecret: false,
  scopes: 'openid profile email groups',
  redirectUri: '',
  allowedGroups: [],
  allowLocal: false,
  allowedIps: [],
  resolvedAllowedIps: [],
};

export default function AuthenticationSettingsTab() {
  const { t } = useTranslation('settings');
  const [config, setConfig] = useState<OidcConfig>(emptyConfig);
  const [secret, setSecret] = useState('');
  /** Text as typed, so a trailing comma survives until the next entry lands. */
  const [groupsText, setGroupsText] = useState('');
  const [ipsText, setIpsText] = useState('');
  const [discovery, setDiscovery] = useState<Discovery | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [localStatus, setLocalStatus] = useState<LocalPasswordStatus | null>(null);
  const [localPassword, setLocalPassword] = useState('');
  const [localState, setLocalState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [localError, setLocalError] = useState('');

  const loadSession = useCallback(async () => {
    const response = await authenticatedFetch('/api/auth/oidc/session');
    if (!response.ok) { setSession(null); return; }
    const body = await response.json() as { data?: Session };
    setSession(body.data ?? null);
  }, []);

  const loadLocalPassword = useCallback(async () => {
    const response = await authenticatedFetch('/api/auth/local/status');
    if (!response.ok) return;
    const body = await response.json() as { data?: LocalPasswordStatus };
    setLocalStatus(body.data ?? null);
  }, []);

  useEffect(() => { void loadLocalPassword(); }, [loadLocalPassword]);

  const saveLocalPassword = async () => {
    setLocalState('saving');
    setLocalError('');
    const response = await authenticatedFetch('/api/auth/local/password', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: localPassword }),
    });
    const body = await response.json().catch(() => ({})) as { success?: boolean; error?: { message?: string } };
    if (!response.ok || body.success === false) {
      setLocalState('error');
      setLocalError(body.error?.message ?? t('authentication.localPasswordFailed'));
      return;
    }
    setLocalPassword('');
    setLocalState('saved');
    await loadLocalPassword();
  };

  const clearLocalPassword = async () => {
    setLocalState('saving');
    setLocalError('');
    const response = await authenticatedFetch('/api/auth/local/password', { method: 'DELETE' });
    if (!response.ok) {
      setLocalState('error');
      setLocalError(t('authentication.localPasswordFailed'));
      return;
    }
    setLocalState('saved');
    await loadLocalPassword();
  };

  useEffect(() => {
    void (async () => {
      const response = await authenticatedFetch('/api/auth/oidc/config');
      if (response.ok) {
        const body = await response.json() as { data?: OidcConfig };
        if (body.data) {
          setConfig(body.data);
          setGroupsText(body.data.allowedGroups.join(', '));
          setIpsText(body.data.allowedIps.join(', '));
        }
        setLoadFailed(false);
      } else {
        // Rendering empty defaults after a refused read is worse than showing
        // nothing: it looks exactly like a deployment with sign-in switched off.
        setLoadFailed(true);
      }
      await loadSession();
    })();
  }, [loadSession]);

  const patch = (changes: Partial<OidcConfig>) => setConfig((current) => ({ ...current, ...changes }));

  const save = async (changes: Partial<OidcConfig> = {}) => {
    setSaveState('saving');
    setError('');
    const response = await authenticatedFetch('/api/auth/oidc/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: config.enabled,
        issuer: normalizeIssuerInput(config.issuer),
        clientId: config.clientId,
        scopes: config.scopes,
        redirectUri: config.redirectUri,
        allowedGroups: parseList(groupsText),
        allowLocal: config.allowLocal,
        allowedIps: parseList(ipsText),
        ...(secret ? { clientSecret: secret } : {}),
        ...changes,
      }),
    });
    const body = await response.json() as { success?: boolean; data?: OidcConfig; error?: { message?: string } };
    if (!response.ok || !body.success) {
      setSaveState('error');
      setError(body.error?.message ?? t('authentication.saveFailed'));
      // The toggle flipped optimistically; a refused save must put it back so
      // the switch never shows a state the server did not accept.
      if (changes.enabled !== undefined) patch({ enabled: !changes.enabled });
      if (changes.allowLocal !== undefined) patch({ allowLocal: !changes.allowLocal });
      return;
    }
    if (body.data) {
      setConfig(body.data);
      setGroupsText(body.data.allowedGroups.join(', '));
      setIpsText(body.data.allowedIps.join(', '));
    }
    setSecret('');
    setSaveState('saved');
  };

  const discover = async () => {
    setBusy(true);
    setError('');
    try {
      const response = await authenticatedFetch('/api/auth/oidc/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ issuer: normalizeIssuerInput(config.issuer) }),
      });
      const body = await response.json() as { success?: boolean; data?: Discovery; error?: { message?: string } };
      if (!response.ok || !body.success) {
        setDiscovery(null);
        setError(body.error?.message ?? t('authentication.discoveryFailed'));
        return;
      }
      setDiscovery(body.data ?? null);
    } finally {
      setBusy(false);
    }
  };

  const signOut = () => {
    // The sign-out is the OIDC logout callback: the server clears its cookie
    // and redirects to the provider's end-session endpoint, so the provider's
    // own SSO session ends too and the browser lands back on the sign-in page.
    window.location.assign('/api/auth/oidc/logout');
  };

  if (loadFailed) {
    return (
      <SettingsSection title={t('authentication.title')}>
        <SettingsCard>
          <p className="px-4 py-3 text-sm text-muted-foreground">{t('authentication.loadFailed')}</p>
          <div className="border-t border-border px-4 py-3">
            <a href="/login" className="inline-flex items-center gap-2 rounded-lg border border-input px-3 py-2 text-sm font-medium">
              <KeyRound className="h-4 w-4" aria-hidden />{t('authentication.signIn')}
            </a>
          </div>
        </SettingsCard>
      </SettingsSection>
    );
  }

  return (
    <>
      <SettingsSection title={t('authentication.title')}>
        <SettingsCard>
          <p className="px-4 py-3 text-sm text-muted-foreground">{t('authentication.intro')}</p>
          <SettingsRow label={t('authentication.enabled')} description={t('authentication.enabledHint')}>
            <SettingsToggle
              checked={config.enabled}
              onChange={(enabled) => { patch({ enabled }); void save({ enabled }); }}
              ariaLabel={t('authentication.enabled')}
            />
          </SettingsRow>
          <SettingsRow label={t('authentication.issuer')} description={t('authentication.issuerHint')} className="flex-col items-stretch gap-2">
            <input className={inputClass} value={config.issuer} placeholder="https://auth.example.com"
              onChange={(event) => patch({ issuer: event.target.value })} />
          </SettingsRow>
          <SettingsRow label={t('authentication.clientId')} className="flex-col items-stretch gap-2">
            <input className={inputClass} value={config.clientId} onChange={(event) => patch({ clientId: event.target.value })} />
          </SettingsRow>
          <SettingsRow
            label={t('authentication.clientSecret')}
            description={config.hasClientSecret ? t('authentication.secretKept') : undefined}
            className="flex-col items-stretch gap-2"
          >
            <input className={inputClass} type="password" autoComplete="off" value={secret}
              placeholder={config.hasClientSecret ? '••••••••' : ''}
              onChange={(event) => setSecret(event.target.value)} />
          </SettingsRow>
          <SettingsRow label={t('authentication.scopes')} description={t('authentication.scopesHint')} className="flex-col items-stretch gap-2">
            <input className={inputClass} value={config.scopes} onChange={(event) => patch({ scopes: event.target.value })} />
          </SettingsRow>
          <SettingsRow label={t('authentication.redirectUri')} description={t('authentication.redirectUriHint')} className="flex-col items-stretch gap-2">
            <input className={inputClass} value={config.redirectUri} placeholder="https://app.example.com/api/auth/oidc/callback"
              onChange={(event) => patch({ redirectUri: event.target.value })} />
          </SettingsRow>
          <SettingsRow label={t('authentication.allowedGroups')} description={t('authentication.allowedGroupsHint')} className="flex-col items-stretch gap-2">
            <input className={inputClass} value={groupsText} placeholder="default"
              onChange={(event) => setGroupsText(event.target.value)} />
          </SettingsRow>
          <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-3">
            <button type="button" onClick={() => void discover()} disabled={busy || !config.issuer}
              className="inline-flex items-center gap-2 rounded-lg border border-input px-3 py-2 text-sm font-medium text-foreground disabled:opacity-50">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <RefreshCw className="h-4 w-4" aria-hidden />}
              {t('authentication.discover')}
            </button>
            <button type="button" onClick={() => void save()} disabled={saveState === 'saving'}
              className="inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
              {saveState === 'saving' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <KeyRound className="h-4 w-4" aria-hidden />}
              {t('authentication.save')}
            </button>
            {saveState === 'saved' && (
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />{t('authentication.saved')}
              </span>
            )}
            {error && (
              <span className="inline-flex items-center gap-1 text-xs text-destructive">
                <ShieldAlert className="h-3.5 w-3.5" aria-hidden />{error}
              </span>
            )}
          </div>
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title={t('authentication.localTitle')}>
        <SettingsCard>
          <p className="px-4 py-3 text-sm text-muted-foreground">{t('authentication.localIntro')}</p>
          <SettingsRow label={t('authentication.localAccess')} description={t('authentication.localAccessHint')}>
            <SettingsToggle
              checked={config.allowLocal}
              onChange={(allowLocal) => { patch({ allowLocal }); void save({ allowLocal }); }}
              ariaLabel={t('authentication.localAccess')}
            />
          </SettingsRow>
          <SettingsRow label={t('authentication.allowedIps')} description={t('authentication.allowedIpsHint')} className="flex-col items-stretch gap-2">
            <input className={inputClass} value={ipsText} placeholder="192.168.1.0/24, 10.0.0.5"
              onChange={(event) => setIpsText(event.target.value)} />
          </SettingsRow>
          {config.allowLocal && (
            <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground">
              {t('authentication.localAccessEffect', {
                ranges: (config.resolvedAllowedIps.length ? config.resolvedAllowedIps : config.allowedIps).join(', '),
              })}
            </p>
          )}
        </SettingsCard>
      </SettingsSection>

      {discovery && (
        <SettingsSection title={t('authentication.endpoints')}>
          <SettingsCard>
            {(['issuer', 'authorization_endpoint', 'token_endpoint', 'jwks_uri', 'userinfo_endpoint'] as const).map((field) => (
              <SettingsRow key={field} label={field} className="flex-col items-stretch gap-2">
                <code className="block rounded-lg bg-muted/40 px-3 py-2 text-xs break-all text-muted-foreground">
                  {discovery[field] ?? '—'}
                </code>
              </SettingsRow>
            ))}
          </SettingsCard>
        </SettingsSection>
      )}

      <SettingsSection title={t('authentication.localPasswordTitle')} description={t('authentication.localPasswordHint')}>
        <SettingsCard>
          <SettingsRow
            label={t('authentication.localPassword')}
            description={localStatus?.hasPassword
              ? t('authentication.localPasswordSet', { username: localStatus.username })
              : localStatus?.envPassword
                ? t('authentication.localPasswordEnv')
                : t('authentication.localPasswordUnset')}
            className="flex-col items-stretch gap-2"
          >
            <input
              type="password"
              autoComplete="new-password"
              className={inputClass}
              value={localPassword}
              placeholder={t('authentication.localPasswordPlaceholder')}
              onChange={(event) => { setLocalPassword(event.target.value); setLocalState('idle'); }}
            />
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => void saveLocalPassword()}
                disabled={localPassword.length < 8 || localState === 'saving'}
                className="inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
                {localState === 'saving' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <KeyRound className="h-4 w-4" aria-hidden />}
                {t('authentication.save')}
              </button>
              {localStatus?.hasPassword && (
                <button type="button" onClick={() => void clearLocalPassword()} disabled={localState === 'saving'}
                  className="inline-flex items-center gap-2 rounded-lg border border-input px-3 py-2 text-sm font-medium text-foreground disabled:opacity-50">
                  {t('authentication.localPasswordClear')}
                </button>
              )}
              {localState === 'saved' && (
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />{t('authentication.saved')}
                </span>
              )}
              {localError && (
                <span className="inline-flex items-center gap-1 text-xs text-destructive">
                  <ShieldAlert className="h-3.5 w-3.5" aria-hidden />{localError}
                </span>
              )}
            </div>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('authentication.session')}>
        <SettingsCard>
          <SettingsRow
            label={session ? t('authentication.signedInAs', { name: session.name || session.email }) : t('authentication.signedOut')}
            description={session
              ? `${session.name ? `${session.email} · ` : ''}${new Date(session.expiresAt).toLocaleString()}`
              : t('authentication.sessionHint')}
          >
            {session
              ? <button type="button" onClick={() => void signOut()}
                className="inline-flex items-center gap-2 rounded-lg border border-input px-3 py-2 text-sm font-medium">
                <LogOut className="h-4 w-4" aria-hidden />{t('authentication.signOut')}
              </button>
              : <a href={signInHref()} className="inline-flex items-center gap-2 rounded-lg border border-input px-3 py-2 text-sm font-medium">
                <KeyRound className="h-4 w-4" aria-hidden />{t('authentication.signIn')}
              </a>}
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
    </>
  );
}
