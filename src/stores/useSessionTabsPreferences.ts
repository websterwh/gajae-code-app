import { create } from 'zustand';

export type SessionTabStyle = 'compact' | 'browser';
type Preferences = { enabled: boolean; style: SessionTabStyle; /** Share open tabs with this account's other browsers. */ sync: boolean };
const key = 'session-tabs-appearance-v1';
function read(): Preferences {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '{}');
    return { enabled: value?.enabled === true, style: value?.style === 'browser' ? 'browser' : 'compact', sync: value?.sync !== false };
  } catch { return { enabled: false, style: 'compact', sync: true }; }
}
function save(value: Preferences): Preferences {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* optional persistence */ }
  return value;
}
export const useSessionTabsPreferences = create<Preferences & {
  setEnabled: (enabled: boolean) => void;
  setStyle: (style: SessionTabStyle) => void;
  setSync: (sync: boolean) => void;
}>()((set) => ({
  ...read(),
  setEnabled: (enabled) => set((state) => save({ enabled, style: state.style, sync: state.sync })),
  setStyle: (style) => set((state) => save({ enabled: state.enabled, style, sync: state.sync })),
  setSync: (sync) => set((state) => save({ enabled: state.enabled, style: state.style, sync })),
}));
