import { authenticatedFetch } from '../../utils/api';

export type Agent = { id: string; name: string; version?: string; source?: string };
type Permission = { id: string; request: { title?: string; description?: string; toolCall?: { title?: string }; options: { optionId: string; name: string }[] } };
type ConfigOption = { category?: string; id?: string; configId?: string; name: string; type: string; currentValue: string; options?: { value?: string; name: string; options?: { value: string; name: string }[] }[] };
export type Session = { id: string; title?: string; hidden?: boolean; touched?: number; agentId: string; agentName?: string; cwd: string; busy: boolean; archived?: boolean; remoteId: string | null; info?: { authMethods?: { id: string; name: string; description?: string; type?: string; args?: string[]; envNames?: string[] }[] }; login?: { output: string; done: boolean } | null; permissions: Permission[]; usage?: { used?: number; size?: number; cost?: { amount?: number; currency?: string } }; configuration?: { configOptions?: ConfigOption[]; availableCommands?: { name: string; description?: string }[]; models?: { currentModelId: string; availableModels: { modelId: string; name: string }[] } } };
export type AcpEvent = { seq: number; timestamp?: string; kind: string; payload: { text?: string; message?: string; stopReason?: string; update?: { [key: string]: unknown; sessionUpdate?: string; title?: string; status?: string; messageId?: string; content?: { type?: string; text?: string } | { type?: string; text?: string }[] } } };
export type SessionView = Session & { events: AcpEvent[]; firstSeq: number };

export async function acpRequest<T>(suffix: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await authenticatedFetch('/api/acp' + suffix, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'ACP request failed');
  return data as T;
}

