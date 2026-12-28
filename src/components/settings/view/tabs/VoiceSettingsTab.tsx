import type { InputHTMLAttributes } from 'react';
import { useTranslation } from 'react-i18next';

import { useUiPreferences } from '../../../../hooks/useUiPreferences';
import { pushServerUiPreferences } from '../../../../hooks/useUiPreferencesSync';
import { useVoiceConfig } from '../../../../hooks/useVoiceConfig';
import SettingsSection from '../SettingsSection';
import SettingsToggle from '../SettingsToggle';

type VoiceInputProps = InputHTMLAttributes<HTMLInputElement> & { label: string };

function VoiceInput({ label, ...input }: VoiceInputProps) {
  return (
    <label className="block space-y-1">
      <span className="text-sm font-medium text-foreground">{label}</span>
      <input
        className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:ring-2 focus:ring-ring focus:outline-hidden"
        {...input}
      />
    </label>
  );
}

export default function VoiceSettingsTab() {
  const { t } = useTranslation('settings');
  const { preferences: ui, setPreference: setUiPreference } = useUiPreferences();
  const { config: voice, update: updateVoice } = useVoiceConfig();

  const backend = (
    <SettingsSection title={t('voiceSettings.backendTitle')} description={t('voiceSettings.backendDescription')}>
      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
          <div className="space-y-4">
            <VoiceInput label={t('voiceSettings.sttBaseUrl')} placeholder="https://my-phonon-host/v1" value={voice.sttBaseUrl} onChange={(event) => updateVoice({ sttBaseUrl: event.target.value })} />
            <VoiceInput label={t('voiceSettings.sttApiKey')} type="password" autoComplete="off" placeholder="STT API key" value={voice.sttApiKey} onChange={(event) => updateVoice({ sttApiKey: event.target.value })} />
            <VoiceInput label={t('voiceSettings.sttModel')} placeholder="phonon-2.5-en" value={voice.sttModel} onChange={(event) => updateVoice({ sttModel: event.target.value })} />
            <label className="block space-y-1">
              <span className="text-sm font-medium text-foreground">{t('voiceSettings.streamProtocol')}</span>
              <select
                className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus:ring-2 focus:ring-ring focus:outline-hidden"
                value={voice.sttStreamProtocol || 'auto'}
                onChange={(event) => updateVoice({ sttStreamProtocol: event.target.value })}
              >
                <option value="auto">{t('voiceSettings.streamProtocolAuto')}</option>
                <option value="phonon">Phonon</option>
                <option value="transcribe-server">transcribe-server (GGUF)</option>
                <option value="openai">OpenAI Realtime</option>
                <option value="deepgram">Deepgram</option>
              </select>
            </label>
          </div>
          <div className="space-y-4">
            <VoiceInput label={t('voiceSettings.ttsBaseUrl')} placeholder="https://my-kokoro-host/v1" value={voice.ttsBaseUrl} onChange={(event) => updateVoice({ ttsBaseUrl: event.target.value })} />
            <VoiceInput label={t('voiceSettings.ttsApiKey')} type="password" autoComplete="off" placeholder="TTS API key" value={voice.ttsApiKey} onChange={(event) => updateVoice({ ttsApiKey: event.target.value })} />
            <div className="grid grid-cols-2 gap-4">
              <VoiceInput label={t('voiceSettings.voice')} placeholder="af_heart" value={voice.ttsVoice} onChange={(event) => updateVoice({ ttsVoice: event.target.value })} />
              <VoiceInput label={t('voiceSettings.format')} placeholder="mp3" value={voice.ttsFormat} onChange={(event) => updateVoice({ ttsFormat: event.target.value })} />
            </div>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">{t('voiceSettings.streamProtocolDescription')}</p>
        <p className="text-xs text-muted-foreground">{t('voiceSettings.note')}</p>
      </div>
    </SettingsSection>
  );

  return (
    <div className="space-y-8">
      <SettingsSection title={t('voiceSettings.title')} description={t('voiceSettings.description')}>
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">Speech shortcut: Ctrl+D (also ⌘D on macOS), or Alt+Shift+V. If Firefox opens bookmarks, use Alt+Shift+V or clear its bookmark shortcut in <span className="font-mono">about:keyboard</span>. A website cannot change Firefox’s reserved shortcuts.</p>
          <div className="flex items-center justify-between rounded-lg border border-border p-3">
            <div className="pr-3">
              <div className="text-sm font-medium text-foreground">{t('voiceSettings.enable')}</div>
              <div className="text-xs text-muted-foreground">{t('voiceSettings.enableDescription')}</div>
            </div>
            <SettingsToggle
              checked={ui.voiceEnabled}
              onChange={(enabled) => {
                setUiPreference('voiceEnabled', enabled);
                void pushServerUiPreferences({ voiceEnabled: enabled });
              }}
              ariaLabel={t('voiceSettings.enable')}
            />
          </div>
          <div className="flex items-center justify-between rounded-lg border border-border p-3">
            <div className="pr-3">
              <div className="text-sm font-medium text-foreground">{t('voiceSettings.streaming')}</div>
              <div className="text-xs text-muted-foreground">{t('voiceSettings.streamingDescription')}</div>
            </div>
            <SettingsToggle
              checked={ui.voiceStreaming}
              onChange={(enabled) => {
                setUiPreference('voiceStreaming', enabled);
                void pushServerUiPreferences({ voiceStreaming: enabled });
              }}
              ariaLabel={t('voiceSettings.streaming')}
            />
          </div>
        </div>
      </SettingsSection>
      {backend}
    </div>
  );
}
