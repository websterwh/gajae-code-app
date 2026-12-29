import { create } from 'zustand';

import { safeLocalStorage } from '../components/chat/utils/chatStorage';
import type { Project } from '../types/app';

/**
 * The disposable chat started from "Quick chat".
 *
 * One at a time, retained across navigation until explicitly discarded.
 * Keep the disposable workspace identity even when the project list omits it.
 */
export const QUICK_CHAT_STORAGE_KEY = 'quick-chat-v1';

export type QuickChat = {
  projectId: string;
  /** The conversation this quick chat became, once its first turn created one. */
  sessionId: string | null;
  /** The disposable project that owns the session once it has one. */
  sessionProjectId: string | null;
  owner?: Project;
  /** The conversation open when it started; its id must never be adopted. */
  previousSessionId: string | null;
};

type QuickChatState = {
  quickChat: QuickChat | null;
  start: (projectId: string, previousSessionId?: string | null) => void;
  attachSession: (projectId: string, sessionId: string, owner?: Project | string | null) => void;
  clear: () => void;
};

const text = (value: unknown): string | null => (
  typeof value === 'string' && value.trim() ? value : null
);

// Do not persist session lists or other project payloads alongside the chip.
function workspace(project?: Project): Project | undefined {
  if (!project || !text(project.projectId) || !text(project.fullPath)) return undefined;
  return {
    projectId: project.projectId,
    displayName: text(project.displayName) ?? 'Quick chat',
    fullPath: project.fullPath,
    path: text(project.path) ?? project.fullPath,
    origin: 'auto',
  };
}

function readPersisted(): QuickChat | null {
  const raw = safeLocalStorage.getItem(QUICK_CHAT_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<QuickChat>;
    const projectId = text(parsed.projectId);
    if (!projectId) return null;
    return {
      projectId,
      sessionId: text(parsed.sessionId),
      sessionProjectId: text(parsed.sessionProjectId),
      owner: workspace(parsed.owner),
      previousSessionId: text(parsed.previousSessionId),
    };
  } catch {
    return null;
  }
}

function persist(value: QuickChat | null): QuickChat | null {
  if (value) safeLocalStorage.setItem(QUICK_CHAT_STORAGE_KEY, JSON.stringify(value));
  else safeLocalStorage.removeItem(QUICK_CHAT_STORAGE_KEY);
  return value;
}

export const useQuickChatStore = create<QuickChatState>()((set) => ({
  quickChat: readPersisted(),

  start: (projectId, previousSessionId = null) => set({
    quickChat: persist({ projectId, sessionId: null, sessionProjectId: null, previousSessionId: previousSessionId ?? null }),
  }),

  attachSession: (projectId, sessionId, owner = null) => set((state) => {
    const current = state.quickChat;
    if (!current || current.sessionId || current.projectId !== projectId) return state;
    if (!sessionId || sessionId === current.previousSessionId) return state;
    const sessionProjectId = typeof owner === 'string' ? owner : owner?.projectId ?? null;
    return { quickChat: persist({ ...current, sessionId, sessionProjectId, owner: typeof owner === 'object' && owner ? workspace(owner) : undefined }) };
  }),

  clear: () => set({ quickChat: persist(null) }),
}));
