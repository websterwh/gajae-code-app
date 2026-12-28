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

/** ADB access through the Shizuku app; absent in app versions without it. */
type ShellState = 'missing' | 'stopped' | 'denied' | 'ready';
type PhoneStatus = { active: boolean; available: boolean; shell?: ShellState };

/** What ShellPlugin.kt answers for an op its version does not have. */
const UNKNOWN_OP = 'Unknown request.';

export default function PhoneSettingsTab() {
  const { t } = useTranslation('settings');
  const [status, setStatus] = useState<PhoneStatus | null>(null);
  const [busy, setBusy] = useState(false);
  // Kept apart so a successful refresh cannot hide why an action was refused.
  const [statusError, setStatusError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const error = statusError ?? actionError;
  const outdated = error === UNKNOWN_OP;

  const refresh = useCallback(() => mobileRequest<PhoneStatus>('phone.status').then((next) => {
    setStatus(next);
    setStatusError(null);
  }, (reason: Error) => setStatusError(reason.message)), []);
  const request = (op: string) => {
    setActionError(null);
    return mobileRequest(op).catch((reason: Error) => setActionError(reason.message));
  };
  const change = async (op: string) => {
    setBusy(true);
    await request(op);
    // Android may refuse or defer the change, so the switch shows what it reports.
    await refresh();
    setBusy(false);
  };

  useEffect(() => {
    void refresh();
  }, [refresh]);
  useResumeSignal(() => { void refresh(); });

  return (
    <div className="space-y-8">
      {error !== null && (
        <p role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span className="min-w-0 break-words">{outdated ? t('phone.outdated') : t('phone.failed', { reason: error })}</span>
        </p>
      )}

      <SettingsSection title={t('mainTabs.phone')} description={t('phone.description')}>
        <SettingsCard>
          <SettingsRow label={t('phone.change')} description={t('phone.changeHint')} className="flex-col items-stretch">
            <Button type="button" variant="outline" disabled={outdated} onClick={() => { void request('server.change'); }}>
              {t('phone.changeAction')}
            </Button>
          </SettingsRow>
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
              onChange={(active) => { void change(active ? 'phone.start' : 'phone.stop'); }}
              ariaLabel={t('phone.toggle')}
              disabled={busy || outdated || !status || (!status.available && !status.active)}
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
