import { appConfigDb } from '@/modules/database/index.js';

export function retryableCommand(value: unknown): string | null {
  return typeof value === 'string' && value.length <= 16_000 && /^\/(?:handoff|compact)(?:[ \t].*)?$/u.test(value.trim()) ? value.trim() : null;
}
const key = (sessionId: string) => `chat-retry-command:${sessionId}`;
export const readRetryCommand = (sessionId: string): string | null => retryableCommand(appConfigDb.get(key(sessionId)));
export function saveRetryCommand(sessionId: string, command: string | null): void {
  if (command) appConfigDb.set(key(sessionId), command);
  else appConfigDb.delete(key(sessionId));
}

// Only a worker-confirmed cancellation before prompt() may be replayed as a
// fresh send. Ordinary interrupted turns must retain native retry semantics.
export type UnsubmittedPrompt = { content: string; images: unknown[]; freshSession?: boolean };
const promptKey = (sessionId: string) => `chat-unsubmitted-prompt:${sessionId}`;
export function readUnsubmittedPrompt(sessionId: string): UnsubmittedPrompt | null {
  const stored = appConfigDb.get(promptKey(sessionId));
  if (!stored) return null;
  try {
    const value = JSON.parse(stored);
    return typeof value.content === 'string' && Array.isArray(value.images) ? value : null;
  } catch { return null; }
}
export function saveUnsubmittedPrompt(sessionId: string, prompt: UnsubmittedPrompt | null): void {
  if (prompt) appConfigDb.set(promptKey(sessionId), JSON.stringify(prompt));
  else appConfigDb.delete(promptKey(sessionId));
}
