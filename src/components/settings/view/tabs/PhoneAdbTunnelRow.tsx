import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useResumeSignal } from '../../../../hooks/useResumeSignal';
import { Button } from '../../../../shared/view/ui';
import { authenticatedFetch } from '../../../../utils/api';
import { copyTextToClipboard } from '../../../../utils/clipboard';
import SettingsRow from '../SettingsRow';
import SettingsToggle from '../SettingsToggle';

type Tunnel = { running: boolean; host: string; listenPort: number | null };

async function requestTunnel(method: 'GET' | 'POST' | 'DELETE'): Promise<Tunnel> {
  const response = await authenticatedFetch('/api/automation/phone/adb-tunnel', { method, ...(method === 'POST' ? { body: '{}' } : {}) });
  const answer = await response.json().catch(() => null) as (Tunnel & { error?: string }) | null;
  if (!response.ok || !answer) throw new Error(answer?.error ?? `HTTP ${response.status}`);
  return answer;
}

/** The port on the server through which `adb` there reaches this phone. */
export default function PhoneAdbTunnelRow() {
  const { t } = useTranslation('settings');
  const [tunnel, setTunnel] = useState<Tunnel | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const run = useCallback(async (method: 'GET' | 'POST' | 'DELETE') => {
    try {
      setTunnel(await requestTunnel(method));
      setError(null);
    } catch (reason) {
      setError((reason as Error).message);
    }
  }, []);
  useEffect(() => { void run('GET'); }, [run]);
  useResumeSignal(() => { void run('GET'); });

  const change = async (on: boolean) => {
    setBusy(true);
    setCopied(false);
    await run(on ? 'POST' : 'DELETE');
    setBusy(false);
  };
  const command = tunnel?.running ? `adb connect ${tunnel.host}:${tunnel.listenPort}` : null;

  return (
    <>
      <SettingsRow label={t('phone.tunnel.title')} description={t('phone.tunnel.hint')}>
        <SettingsToggle
          checked={tunnel?.running ?? false}
          onChange={(on) => { void change(on); }}
          ariaLabel={t('phone.tunnel.title')}
          disabled={busy || !tunnel}
        />
      </SettingsRow>
      {error !== null && (
        <p role="alert" className="px-4 py-3 text-sm break-words text-destructive">{t('phone.tunnel.failed', { reason: error })}</p>
      )}
      {command && (
        <SettingsRow label={t('phone.tunnel.command')} description={<code className="break-all">{command}</code>}>
          <Button type="button" variant="outline" onClick={() => { void copyTextToClipboard(command).then(setCopied); }}>
            {t(copied ? 'phone.tunnel.copied' : 'phone.tunnel.copy')}
          </Button>
        </SettingsRow>
      )}
    </>
  );
}
