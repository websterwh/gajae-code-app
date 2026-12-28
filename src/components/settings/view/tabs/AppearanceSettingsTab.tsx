import { useTranslation } from 'react-i18next';

import { useSessionTabsPreferences } from '../../../../stores/useSessionTabsPreferences';
import { useUiPreferences } from '../../../../hooks/useUiPreferences';
import { pushServerUiPreferences } from '../../../../hooks/useUiPreferencesSync';
import LanguageSelector from '../../../../shared/view/ui/LanguageSelector';
import ToolOutputDensityPicker from '../../../chat/view/ToolOutputDensityPicker';
import type { InterfaceFontSize, ProjectSortOrder } from '../../types/types';
import SettingsCard from '../SettingsCard';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';
import SettingsToggle from '../SettingsToggle';
import ThemePicker from '../ThemePicker';

type AppearanceSettingsTabProps = {
  projectSortOrder: ProjectSortOrder;
  onProjectSortOrderChange: (value: ProjectSortOrder) => void;
  interfaceFontSize: InterfaceFontSize;
  onInterfaceFontSizeChange: (value: InterfaceFontSize) => void;
};

const selectClass = 'w-full touch-manipulation rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary';

type PreferenceToggleProps = {
  checked: boolean;
  label: string;
  change: (value: boolean) => void;
};

function PreferenceToggle({ checked, label, change }: PreferenceToggleProps) {
  return <SettingsToggle checked={checked} onChange={change} ariaLabel={label} />;
}

export default function AppearanceSettingsTab(input: AppearanceSettingsTabProps) {
  const { t } = useTranslation('settings');
  const { preferences, setPreference } = useUiPreferences();
  const tabs = useSessionTabsPreferences();

  return (
    <div className="space-y-8">
      <SettingsSection title={t('mainTabs.appearance')}>
        <SettingsCard divided>
          <SettingsRow
            label={t('appearanceSettings.theme.label')}
            description={t('appearanceSettings.theme.description')}
            className="flex-col items-stretch gap-3 sm:flex-row sm:items-center"
          >
            <ThemePicker />
          </SettingsRow>
          <SettingsRow label={t('appearanceSettings.interfaceFontSize.label')} description={t('appearanceSettings.interfaceFontSize.description')}>
            <select
              value={input.interfaceFontSize}
              onChange={(event) => input.onInterfaceFontSizeChange(event.target.value as InterfaceFontSize)}
              className={`${selectClass} sm:w-28`}
            >
              <option value="small">{t('appearanceSettings.interfaceFontSize.small')}</option>
              <option value="medium">{t('appearanceSettings.interfaceFontSize.medium')}</option>
              <option value="large">{t('appearanceSettings.interfaceFontSize.large')}</option>
            </select>
          </SettingsRow>
          <SettingsRow label={t('appearanceSettings.imagePreviews.label')} description={t('appearanceSettings.imagePreviews.description')}>
            <PreferenceToggle
              checked={preferences.showImagePreviews}
              change={(value) => {
                setPreference('showImagePreviews', value);
                void pushServerUiPreferences({ showImagePreviews: value });
              }}
              label={t('appearanceSettings.imagePreviews.label')}
            />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Session tabs">
        <SettingsCard divided>
          <SettingsRow label="Enable session tabs" description="Open sessions in the top bar. Closing a tab never stops its agent.">
            <PreferenceToggle checked={tabs.enabled} change={tabs.setEnabled} label="Enable session tabs" />
          </SettingsRow>
          {tabs.enabled && (
            <SettingsRow label="Sync tabs across devices" description="Keep the same open tabs in your other browsers and the mobile app. This switch applies to this device only.">
              <PreferenceToggle checked={tabs.sync} change={tabs.setSync} label="Sync tabs across devices" />
            </SettingsRow>
          )}
          <SettingsRow label="Tab appearance" description="Choose a compact header or a separate browser-style tab bar.">
            <select aria-label="Tab appearance" className={`${selectClass} sm:w-40`} value={tabs.style} disabled={!tabs.enabled}
              onChange={(event) => tabs.setStyle(event.target.value === 'browser' ? 'browser' : 'compact')}>
              <option value="compact">Compact</option>
              <option value="browser">Browser style</option>
            </select>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('account.languageLabel')}>
        <SettingsCard><LanguageSelector /></SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('preferences.sections.toolDisplay')}>
        <SettingsCard>
          <SettingsRow
            label={t('preferences.toolOutputDensity.label')}
            description={t('preferences.toolOutputDensity.description')}
            className="flex-col items-stretch gap-3 sm:flex-row sm:items-center"
          >
            <ToolOutputDensityPicker
              value={preferences.toolOutputDensity}
              onChange={(value) => setPreference('toolOutputDensity', value)}
              ariaLabel={t('preferences.toolOutputDensity.label')}
            />
          </SettingsRow>
          <p className="px-4 pb-4 text-xs text-muted-foreground" aria-live="polite">
            {t(`preferences.toolOutputDensity.${preferences.toolOutputDensity}Description`)}
          </p>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('preferences.sections.inputSettings')}>
        <SettingsCard>
          <SettingsRow label={t('preferences.sendByCtrlEnter')} description={t('preferences.sendByCtrlEnterDescription')}>
            <PreferenceToggle checked={preferences.sendByCtrlEnter} change={(value) => setPreference('sendByCtrlEnter', value)} label={t('preferences.sendByCtrlEnter')} />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('appearanceSettings.projectSorting.label')}>
        <SettingsCard>
          <SettingsRow label={t('appearanceSettings.projectSorting.label')} description={t('appearanceSettings.projectSorting.description')}>
            <select
              value={input.projectSortOrder}
              onChange={(event) => input.onProjectSortOrderChange(event.target.value as ProjectSortOrder)}
              className={`${selectClass} sm:w-36`}
            >
              <option value="name">{t('appearanceSettings.projectSorting.alphabetical')}</option>
              <option value="date">{t('appearanceSettings.projectSorting.recentActivity')}</option>
            </select>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

    </div>
  );
}
