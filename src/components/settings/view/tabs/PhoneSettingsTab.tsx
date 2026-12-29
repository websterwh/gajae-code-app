import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useResumeSignal } from '../../../../hooks/useResumeSignal';
import { Button } from '../../../../shared/view/ui';
import { mobileRequest } from '../../../../utils/mobileShell';
import SettingsCard from '../SettingsCard';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';
import SettingsToggle from '../SettingsToggle';

import PhoneAdbTunnelRow from './PhoneAdbTunnelRow';

/** ADB access through the Shizuku app; absent in app versions without it. */
type ShellState = 'missing' | 'stopped' | 'denied' | 'ready';
type PhoneStatus = { active: boolean; available: boolean; shell?: ShellState };
type UpdateState = 'idle' | 'checking' | 'upToDate' | 'available' | 'downloading' | 'verifying' | 'installing' | 'needsPermission' | 'error';
type UpdateStatus = {
  version: string;
  state: UpdateState;
  progress: number;
  error: string | null;
  shizukuReady: boolean;
  method: 'shizuku' | 'system';
  latest: { version: string; tag: string; name: string; notes: string; publishedAt: string; apkName: string; apkSize: number } | null;
};

/** What ShellPlugin.kt answers for an op its version does not have. */
const UNKNOWN_OP = 'Unknown request.';

export default function PhoneSettingsTab() {
  const { t } = useTranslation('settings');
  const [status, setStatus] = useState<PhoneStatus | null>(null);
  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  const [busy, setBusy] = useState(false);
  // Kept apart so a successful refresh cannot hide why an action was refused.
  const [statusError, setStatusError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const error = statusError ?? actionError;
  const outdated = error === UNKNOWN_OP;

  const refreshUpdate = useCallback(() => mobileRequest<UpdateStatus>('update.status').then(
    (next) => setUpdate(next),
    (reason: Error) => { if (reason.message === UNKNOWN_OP) setUpdate(null); },
  ), []);
  const refresh = useCallback(() => mobileRequest<PhoneStatus>('phone.status').then((next) => {
    setStatus(next);
    setStatusError(null);
  }, (reason: Error) => setStatusError(reason.message)), []);
  const request = (op: string) => {
    setActionError(null);
    return mobileRequest(op).then(
      () => true,
      (reason: Error) => { setActionError(reason.message); return false; },
    );
  };
  const change = async (...ops: string[]) => {
    setBusy(true);
    for (const op of ops) {
      if (!await request(op)) break;
    }
    // Android may refuse or defer the change, so the switch shows what it reports.
    await refresh();
    await refreshUpdate();
    setBusy(false);
  };
  const runUpdateOp = async (op: 'update.check' | 'update.install') => {
    setActionError(null);
    try {
      setUpdate(await mobileRequest<UpdateStatus>(op));
    } catch (reason) {
      setActionError((reason as Error).message);
    }
  };

  useEffect(() => {
    void refresh();
    void refreshUpdate();
  }, [refresh, refreshUpdate]);
  useResumeSignal(() => {
    void refresh();
    void refreshUpdate();
  });
  const updateState = update?.state;
  useEffect(() => {
    if (updateState !== 'downloading' && updateState !== 'verifying') return;
    const timer = window.setInterval(() => { void refreshUpdate(); }, 300);
    return () => window.clearInterval(timer);
  }, [updateState, refreshUpdate]);

  const updateBusy = update?.state === 'checking' || update?.state === 'downloading'
    || update?.state === 'verifying' || update?.state === 'installing';
  const updateDescription = update
    ? update.latest
      ? `${t('phone.update.available', { version: update.latest.version })} ${t(update.shizukuReady ? 'phone.update.shizukuHint' : 'phone.update.systemHint')}`
      : update.state === 'checking'
        ? t('phone.update.checking')
        : update.state === 'upToDate'
          ? t('phone.update.upToDate')
          : t('phone.update.version', { version: update.version })
    : '';
  const updateButtonLabel = update?.state === 'downloading'
    ? t('phone.update.downloading', { progress: update.progress })
    : update?.state === 'verifying'
      ? t('phone.update.verifying')
      : update?.state === 'installing'
        ? t('phone.update.installing')
        : t(update?.shizukuReady ? 'phone.update.installShizuku' : 'phone.update.installSystem');

  return (
    <div className="space-y-8">
      {error !== null && (
        <p role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span className="min-w-0 break-words">{outdated ? t('phone.outdated') : t('phone.failed', { reason: error })}</span>
        </p>
      )}

      <SettingsSection title={t('mainTabs.phone')} description={t('phone.description')}>
        <SettingsCard divided>
          <SettingsRow label={t('phone.change')} description={t('phone.changeHint')} className="flex-col items-stretch">
            <Button type="button" variant="outline" disabled={outdated} onClick={() => { void request('server.change'); }}>
              {t('phone.changeAction')}
            </Button>
          </SettingsRow>
          {update && (
            <SettingsRow label={t('phone.update.title')} description={updateDescription} className="flex-col items-stretch">
              {update.error && (
                <p role="alert" className="text-sm break-words text-destructive">{update.error}</p>
              )}
              {update.latest && (
                <Button type="button" disabled={updateBusy} onClick={() => { void runUpdateOp('update.install'); }}>
                  {updateButtonLabel}
                </Button>
              )}
              <Button type="button" variant="outline" disabled={updateBusy} onClick={() => { void runUpdateOp('update.check'); }}>
                {update.state === 'checking' ? t('phone.update.checking') : t('phone.update.check')}
              </Button>
            </SettingsRow>
          )}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('phone.control')}>
        {window.location.protocol === 'http:' && (
          <p role="note" className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span className="min-w-0 break-words">{t('phone.http')}</span>
          </p>
        )}
        <SettingsCard divided>
          <SettingsRow label={t('phone.toggle')} description={t('phone.toggleHint')}>
            <SettingsToggle
              checked={status?.active ?? false}
              onChange={(active) => {
                if (active && status && !status.available) {
                  if (status.shell === 'ready') {
                    void change('phone.enable', 'phone.start');
                  } else {
                    void request('phone.accessibility');
                  }
                  return;
                }
                void change(active ? 'phone.start' : 'phone.stop');
              }}
              ariaLabel={t('phone.toggle')}
              disabled={busy || outdated || !status}
            />
          </SettingsRow>
          {status && !status.available && (
            <SettingsRow label={t('phone.accessibility')} description={t('phone.accessibilityHint')} className="flex-col items-stretch">
              {status.shell === 'ready' && (
                <Button type="button" disabled={busy} onClick={() => { void change('phone.enable'); }}>
                  {t('phone.accessibilityShell')}
                </Button>
              )}
              <Button type="button" variant="outline" onClick={() => { void request('phone.accessibility'); }}>
                {t('phone.accessibilityAction')}
              </Button>
            </SettingsRow>
          )}
          {status?.shell && (
            <SettingsRow label={t('phone.adb')} description={t(`phone.adbState.${status.shell}`)} className="flex-col items-stretch">
              {status.shell !== 'ready' && (
                <Button type="button" variant="outline" disabled={busy} onClick={() => { void change('phone.shell'); }}>
                  {t(`phone.adbAction.${status.shell}`)}
                </Button>
              )}
            </SettingsRow>
          )}
          <PhoneAdbTunnelRow />
          <ul className="list-disc space-y-1 py-4 pr-4 pl-8 text-sm text-muted-foreground">
            <li>{t('phone.sessions')}</li>
            <li>{t('phone.privacy')}</li>
            <li>{t('phone.approval')}</li>
            <li>{t('phone.stop')}</li>
          </ul>
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
