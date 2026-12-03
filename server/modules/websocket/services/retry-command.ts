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
