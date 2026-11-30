import { create } from 'zustand';

export type SessionTabStyle = 'compact' | 'browser';
type Preferences = { enabled: boolean; style: SessionTabStyle };
const key = 'session-tabs-appearance-v1';
function read(): Preferences {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '{}');
    return { enabled: value?.enabled === true, style: value?.style === 'browser' ? 'browser' : 'compact' };
  } catch { return { enabled: false, style: 'compact' }; }
}
function save(value: Preferences): Preferences {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* optional persistence */ }
  return value;
}
export const useSessionTabsPreferences = create<Preferences & {
  setEnabled: (enabled: boolean) => void;
  setStyle: (style: SessionTabStyle) => void;
}>()((set) => ({
  ...read(),
  setEnabled: (enabled) => set((state) => save({ enabled, style: state.style })),
  setStyle: (style) => set((state) => save({ enabled: state.enabled, style })),
}));
