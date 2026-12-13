import { Bell, Blocks, Brain, Download, ExternalLink, GitBranch, Info, KeyRound, Mic, MonitorCog, Package, Palette, ShieldCheck, Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { DESKTOP_RELEASES_URL } from '../../../constants/branding';
import { cn } from '../../../utils/cn';
import { PillBar, Pill } from '../../../shared/view/ui';
import type { SettingsMainTab } from '../types/types';

type SettingsSidebarProps = { desktop?: boolean; local?: boolean; activeTab: SettingsMainTab; onChange: (tab: SettingsMainTab) => void };
type NavItem = readonly [SettingsMainTab, string, typeof Bell];

const NAV_ITEMS: NavItem[] = [
  ['appearance', 'mainTabs.appearance', Palette],
  ['permissions', 'mainTabs.permissions', ShieldCheck],
  ['git', 'mainTabs.git', GitBranch],
  ['voice', 'mainTabs.voice', Mic],
  ['notifications', 'mainTabs.notifications', Bell],
  ['automation', 'mainTabs.automation', MonitorCog],
  ['devices', 'mainTabs.devices', MonitorCog],
  ['memory', 'mainTabs.memory', Brain],
  ['mcp', 'mainTabs.mcp', Blocks],
  ['skills', 'mainTabs.skills', Sparkles],
  ['packages', 'mainTabs.packages', Package],
  ['acp', 'mainTabs.acp', Blocks],
  ['authentication', 'mainTabs.authentication', KeyRound],
  ['about', 'mainTabs.about', Info],
];

export default function SettingsSidebar({ activeTab, onChange, desktop = false, local = false }: SettingsSidebarProps) {
  const { t } = useTranslation('settings');
  const navigation = NAV_ITEMS.filter(([id]) => (id !== 'devices' || desktop && !local) && (id !== 'packages' || !local)).map(([id, labelKey, Icon]) => {
    const selected = id === activeTab;

    return { Icon, id, label: id === 'acp' ? 'ACP agents' : t(labelKey, { defaultValue: id === 'devices' ? 'Desktop devices' : labelKey }), selected };
  });
  const about = navigation[navigation.length - 1];
  const mainNavigation = navigation.slice(0, -1);
  const downloadLabel = t('downloadDesktopApp');
  const desktopNavRow = ({ Icon, id, label, selected }: typeof navigation[number]) => <button
    type="button"
    key={id}
    onClick={() => onChange(id)}
    className={cn(
      'flex w-full shrink-0 items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors duration-150',
      selected ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground active:bg-accent/50',
    )}
  ><Icon className="h-4 w-4 shrink-0" aria-hidden />{label}</button>;

  return <><aside className="hidden min-h-0 w-56 shrink-0 border-r border-border bg-muted/30 md:flex md:flex-col">
    <nav aria-label={t('title')} className="flex min-h-0 flex-1 flex-col">
      <div className="flex scrollbar-thin min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain p-3">
        {mainNavigation.map(desktopNavRow)}
      </div>
      <div className="flex shrink-0 flex-col gap-1 border-t border-border p-3">
        {desktopNavRow(about)}
        {!desktop && <a
          href={DESKTOP_RELEASES_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="flex shrink-0 items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-medium text-muted-foreground transition-colors duration-150 hover:bg-accent/50 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring active:bg-accent/50"
        >
          <Download className="h-4 w-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">{downloadLabel}</span>
          <ExternalLink className="h-3.5 w-3.5 shrink-0 opacity-60" aria-hidden />
        </a>}
      </div>
    </nav>
  </aside>
  <div className="shrink-0 border-b border-border px-3 py-2 md:hidden">
    <PillBar className="scrollbar-hide w-full overflow-x-auto">
      {navigation.map(({ Icon, id, label, selected }) => <Pill key={id} isActive={selected} onClick={() => onChange(id)} className="shrink-0"><Icon className="h-3.5 w-3.5" />{label}</Pill>)}
      {!desktop && <a
        href={DESKTOP_RELEASES_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="flex shrink-0 touch-manipulation items-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium text-muted-foreground transition-colors duration-150 hover:bg-background/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring active:bg-background/50"
      ><Download className="h-3.5 w-3.5" aria-hidden />{downloadLabel}<ExternalLink className="h-3 w-3 opacity-60" aria-hidden /></a>}
    </PillBar>
  </div></>;
}
