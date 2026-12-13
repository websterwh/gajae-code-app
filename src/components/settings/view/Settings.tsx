import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { isDesktopShell } from '../../../utils/externalLink';
import { isNativeWorkspace, isLocalNativeWorkspace, sendDesktopWorkspaceEvent } from '../../../utils/desktopWorkspaceBridge';
import { useWebPush } from '../../../hooks/useWebPush';
import { useSettingsController } from '../hooks/useSettingsController';
import { Button, Dialog, DialogContent } from '../../../shared/view/ui';
import type { SettingsProps } from '../types/types';

import SettingsSidebar from './SettingsSidebar';
import AboutTab from './tabs/AboutTab';
import AcpSettingsTab from './tabs/AcpSettingsTab';
import AppearanceSettingsTab from './tabs/AppearanceSettingsTab';
import AuthenticationSettingsTab from './tabs/AuthenticationSettingsTab';
import AutomationSettingsTab from './tabs/AutomationSettingsTab';
import GitSettingsTab from './tabs/git-settings/GitSettingsTab';
import McpSettingsTab from './tabs/McpSettingsTab';
import MemorySettingsTab from './tabs/MemorySettingsTab';
import PackagesSettingsTab from './tabs/PackagesSettingsTab';
import SkillsSettingsTab from './tabs/SkillsSettingsTab';
import NotificationsSettingsTab from './tabs/NotificationsSettingsTab';
import PermissionsSettingsTab from './tabs/PermissionsSettingsTab';
import VoiceSettingsTab from './tabs/VoiceSettingsTab';

type DesktopNotificationState = {
  enabled: boolean;
  supported: boolean;
  connectedCount?: number;
  targetCount?: number;
  lastError?: string | null;
};
type DesktopNotificationSnapshot = { desktopNotifications?: DesktopNotificationState };
type DesktopNotificationBridge = {
  getState: () => Promise<DesktopNotificationSnapshot | null | undefined>;
  onStateUpdated?: (handler: (state: DesktopNotificationSnapshot | null | undefined) => void) => (() => void) | undefined;
  update: (settings: Pick<DesktopNotificationState, 'enabled'>) => Promise<DesktopNotificationSnapshot | null | undefined>;
};
type DesktopNotificationWindow = Window & { gajaeAppDesktopNotifications?: DesktopNotificationBridge };

function findDesktopNotificationBridge(): DesktopNotificationBridge | null {
  if (typeof window === 'undefined') return null;
  return (window as DesktopNotificationWindow).gajaeAppDesktopNotifications ?? null;
}

function Settings({ isOpen, onClose, initialTab = 'appearance' }: SettingsProps) {
  const { t } = useTranslation('settings');
  const titleId = useId();
  const handleOpenChange = useCallback((open: boolean) => { if (!open) onClose(); }, [onClose]);
  const bridge = useMemo(findDesktopNotificationBridge, []);
  const [nativeSettingsError, setNativeSettingsError] = useState(false);
  const [desktopState, setDesktopState] = useState<DesktopNotificationState | null>(null);
  const nativeWorkspace = isNativeWorkspace();
  const local = isLocalNativeWorkspace() || (isDesktopShell() && !nativeWorkspace);
  const desktop = nativeWorkspace || local;
  const controller = useSettingsController({ isOpen, initialTab });
  const {
    activeTab: requestedTab,
    setActiveTab,
    saveStatus,
    projectSortOrder,
    setProjectSortOrder,
    interfaceFontSize,
    setInterfaceFontSize,
    notificationPreferences,
    setNotificationPreferences,
  } = controller;

  const activeTab = (requestedTab === 'packages' && local || requestedTab === 'devices' && (!desktop || local)) ? 'appearance' : requestedTab;

  useEffect(() => {
    if (!isOpen) return;
    const opener = document.activeElement;
    // The sidebar unmounts Settings on close; restore focus on that path too.
    return () => { if (opener instanceof HTMLElement && opener.isConnected) opener.focus(); };
  }, [isOpen]);

  useEffect(() => {
    if (!bridge) return undefined;
    let listening = true;
    const receiveState = (snapshot: DesktopNotificationSnapshot | null | undefined) => {
      if (listening) setDesktopState(snapshot?.desktopNotifications ?? null);
    };
    bridge.getState().then(receiveState).catch(() => {
      // The native bridge can be unavailable during startup.
    });
    const unsubscribe = bridge.onStateUpdated?.(receiveState);
    return () => {
      listening = false;
      unsubscribe?.();
    };
  }, [bridge]);

  const webPush = useWebPush((enabled) => {
    setNotificationPreferences({
      ...notificationPreferences,
      channels: { ...notificationPreferences.channels, webPush: enabled },
    });
  });

  const setDesktopNotificationsEnabled = async (enabled: boolean) => {
    if (!bridge) return;
    const snapshot = await bridge.update({ enabled });
    setDesktopState(snapshot?.desktopNotifications ?? null);
    setNotificationPreferences({
      ...notificationPreferences,
      channels: { ...notificationPreferences.channels, desktop: enabled },
    });
  };

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <DialogContent
        aria-labelledby={titleId}
        wrapperClassName="z-9999"
        className="flex h-full w-full max-w-none flex-col overflow-hidden rounded-none border-border bg-background text-foreground shadow-2xl md:h-[90vh] md:w-[calc(100%_-_2rem)] md:max-w-4xl md:rounded-xl"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-border px-4 py-3 md:px-5">
          <h2 id={titleId} className="text-base font-semibold text-foreground">{t('title')}</h2>
          <div className="flex items-center gap-2">
            {saveStatus === 'success' && (
              <span className="animate-in fade-in text-xs text-muted-foreground">{t('saveStatus.success')}</span>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={onClose}
              aria-label={t('close')}
              className="h-10 w-10 touch-manipulation p-0 text-muted-foreground hover:text-foreground active:bg-accent/50"
            >
              <X className="h-5 w-5" aria-hidden />
            </Button>
          </div>
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col md:flex-row">
          <SettingsSidebar activeTab={activeTab} onChange={setActiveTab} desktop={desktop} local={local} />
          <main className="scrollbar-thin min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
            <div key={activeTab} className="min-w-0 settings-content-enter space-y-6 p-4 pb-safe-area-inset-bottom md:space-y-8 md:p-6">
              {activeTab === 'appearance' && (
                <AppearanceSettingsTab
                  projectSortOrder={projectSortOrder}
                  onProjectSortOrderChange={setProjectSortOrder}
                  interfaceFontSize={interfaceFontSize}
                  onInterfaceFontSizeChange={setInterfaceFontSize}
                />
              )}
              {activeTab === 'permissions' && <PermissionsSettingsTab />}
              {activeTab === 'git' && <GitSettingsTab />}
              {activeTab === 'notifications' && (
                <NotificationsSettingsTab
                  notificationPreferences={notificationPreferences}
                  onNotificationPreferencesChange={setNotificationPreferences}
                  isDesktop={Boolean(bridge)}
                  desktopNotifications={desktopState}
                  onEnableDesktopNotifications={() => setDesktopNotificationsEnabled(true)}
                  onDisableDesktopNotifications={() => setDesktopNotificationsEnabled(false)}
                  webPush={webPush}
                  onSubscribeWebPush={() => { void webPush.subscribe(); }}
                  onUnsubscribeWebPush={() => { void webPush.unsubscribe(); }}
                  onTestWebPush={() => { void webPush.sendTest(); }}
                />
              )}
              {activeTab === 'voice' && <VoiceSettingsTab />}
              {activeTab === 'automation' && <AutomationSettingsTab hideRemoteDevices={desktop} />}
              {activeTab === 'devices' && <><div className="space-y-2"><h3 className="text-sm font-semibold">Desktop devices</h3><p className="text-sm text-muted-foreground">Signing in to your workspace does not grant remote control of this computer. Remote control is optional and requires separate permission.</p><Button onClick={() => { if (!sendDesktopWorkspaceEvent({ action: 'open-settings', section: 'devices' })) setNativeSettingsError(true); }}>Manage this computer</Button>{nativeSettingsError && <p role="alert" className="text-sm text-destructive">Could not open desktop settings.</p>}</div><AutomationSettingsTab devicesOnly /></>}
              {activeTab === 'memory' && <MemorySettingsTab />}
              {activeTab === 'mcp' && <McpSettingsTab />}
              {activeTab === 'skills' && <SkillsSettingsTab />}
              {activeTab === 'packages' && <PackagesSettingsTab />}
              {activeTab === 'acp' && <AcpSettingsTab />}
              {activeTab === 'authentication' && <AuthenticationSettingsTab />}
              {activeTab === 'about' && <AboutTab />}
            </div>
          </main>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default Settings;
