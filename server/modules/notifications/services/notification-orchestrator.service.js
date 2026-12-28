import { notificationPreferencesDb, sessionsDb } from '@/modules/database/index.js';
import { sendDesktopNotificationAndWait } from '@/modules/notifications/services/desktop-notification-clients.service.js';
import { enterNotificationActivity } from '@/modules/notifications/services/desktop-update-activity.service.js';
import { CHANNEL_WEB_PUSH, sendWebPushNotification } from '@/modules/notifications/services/web-push.service.js';

import { daemonOwnsTelegram } from '../telegram-ownership.js';
import { ensureSessionTelegramTopic } from '../telegram-session-topic.js';
import { readTelegramDelivery } from '../telegram-settings.js';
import { escapeTelegramHtml } from '../telegram-threads.js';
import { sendTelegramMessage } from '../telegram.service.js';

const eventPreferences = new Map([
  ['action_required', 'actionRequired'],
  ['stop', 'stop'],
  ['error', 'error'],
]);
const providerNames = { claude: 'Claude', cursor: 'Cursor', codex: 'Codex', gjc: 'GJC', system: 'System' };
const deliveredRecently = new Map();
const DEDUPE_WINDOW_MS = 20_000;
const MAX_FINAL_SESSIONS = 200;
/** Deduplicate within a turn, never across consecutive queued turns. */
const finals = new Map();
let runNumber = 0;
function beginNotificationRun(sessionId) {
  const entry = { number: ++runNumber, issued: false, pushed: false };
  finals.delete(sessionId);
  finals.set(sessionId, entry);
  if (finals.size > MAX_FINAL_SESSIONS) finals.delete(finals.keys().next().value);
  return entry;
}

function createNotificationEvent({
  provider, kind = 'info', code = 'generic.info', severity = 'info',
  sessionId = null, meta = {}, dedupeKey = null, requiresUserAction = false,
}) {
  return { provider, sessionId, kind, code, meta, severity, requiresUserAction, dedupeKey, createdAt: new Date().toISOString() };
}

function appSessionFor(sessionId, provider) {
  if (!sessionId) return null;
  const direct = sessionsDb.getSessionById(sessionId);
  if (direct && (!provider || direct.provider === provider)) return direct;
  const byProviderId = provider ? sessionsDb.getSessionByProviderSessionId(provider, sessionId) : null;
  return byProviderId && (!provider || byProviderId.provider === provider) ? byProviderId : null;
}

function canonicalSession(event) {
  if (!event?.sessionId || !event.provider || event.provider === 'system') return event;
  const record = appSessionFor(event.sessionId, event.provider);
  return !record || record.session_id === event.sessionId ? event : { ...event, sessionId: record.session_id };
}

function conciseSessionName(value) {
  if (typeof value !== 'string') return null;
  const name = value.replace(/\s+/g, ' ').trim();
  if (!name) return null;
  return name.length > 80 ? `${name.slice(0, 77)}...` : name;
}

function sessionNameFor(event) {
  const supplied = conciseSessionName(event.meta?.sessionName);
  if (supplied) return supplied;
  if (!event.sessionId || !event.provider) return null;
  return conciseSessionName(sessionsDb.getSessionName(event.sessionId, event.provider));
}

function textFor(event) {
  const meta = event.meta;
  switch (event.code) {
    case 'run.progress':
    case 'run.dismiss':
      return meta?.status || 'Working';
    case 'permission.required':
      if (meta?.toolName === 'ask') return 'The agent has a question for you';
      return meta?.toolName
        ? `Action Required: Tool "${meta.toolName}" needs approval`
        : 'Action Required: A tool needs your approval';
    case 'run.stopped':
      return meta?.stopReason || 'Run Stopped: The run has stopped';
    case 'run.failed':
      return meta?.error ? `Run Failed: ${meta.error}` : 'Run Failed: The run encountered an error';
    case 'agent.notification':
      return meta?.message ? String(meta.message) : 'You have a new notification';
    case 'push.enabled':
      return 'Push notifications are now enabled!';
    default:
      return 'You have a new notification';
  }
}

function buildNotificationPayload(event) {
  const current = canonicalSession(event);
  const sessionName = sessionNameFor(current);
  const provider = current.provider || 'assistant';
  const sessionId = current.sessionId || 'none';
  return {
    title: sessionName || 'Gajae Code App',
    body: current.kind === 'progress' ? textFor(current) : `${providerNames[current.provider] || 'Assistant'}: ${textFor(current)}`,
    data: {
      sessionId: current.sessionId || null,
      code: current.code,
      provider: current.provider || null,
      sessionName,
      tag: `${provider}:${sessionId}:${current.code}`,
      // Pushes can arrive out of order; the phone ignores what is already outdated.
      at: Date.now(),
    },
  };
}

function eventIsAllowed(preferences, event) {
  const preference = eventPreferences.get(event.kind);
  return preference === undefined || Boolean(preferences?.events?.[preference]);
}

function wasDelivered(event) {
  const now = Date.now();
  for (const [key, recordedAt] of deliveredRecently) {
    if (now - recordedAt > DEDUPE_WINDOW_MS) deliveredRecently.delete(key);
  }
  const key = event.dedupeKey || `${event.provider}:${event.kind || 'info'}:${event.code || 'generic'}:${event.sessionId || 'none'}`;
  if (deliveredRecently.has(key)) return true;
  deliveredRecently.set(key, now);
  return false;
}

function telegramText(payload) {
  return payload.title && payload.title !== 'Gajae Code App'
    ? `${payload.body}\n${payload.title}`
    : payload.body;
}

/**
 * Telegram delivery for app sessions. The CLI has its own supervisor, but an
 * app session is not an eligible CLI host, so the settings the Notifications
 * card writes into config.yml reach nothing unless the app sends the message
 * itself. A forum chat gets one topic per session, like the CLI; anything else
 * keeps the flat message. A missing or disabled block is simply no channel.
 */
async function deliverTelegram(current, payload) {
  const credentials = readTelegramDelivery();
  if (!credentials) return;

  const topic = current.sessionId
    ? await ensureSessionTelegramTopic({
      sessionId: current.sessionId,
      provider: current.provider,
      fallback: payload.title,
      suppliedName: sessionNameFor(current),
    })
    : null;
  // The topic's live transcript already carries the question.
  if (topic && current.kind === 'action_required') return;

  const result = await sendTelegramMessage({
    botToken: credentials.botToken,
    chatId: credentials.chatId,
    text: topic ? escapeTelegramHtml(payload.body) : telegramText(payload),
    ...(topic ? { messageThreadId: topic.threadId, parseMode: 'HTML' } : {}),
  });
  if (!result.ok) throw new Error(result.description);
}

function reportChannelFailure(channel) {
  return (error) => console.error(`Notification channel "${channel}" send error:`, error);
}

function notifyUserIfEnabled({ userId, event }) {
  if (!userId || !event) return;
  const release = enterNotificationActivity();
  let pending;
  try {
    const current = { ...canonicalSession(event) };
    const result = current.kind === 'stop' || current.kind === 'error' ? finals.get(current.sessionId) : null;
    if (result) {
      result.issued = true;
      if (current.dedupeKey) current.dedupeKey += `:${result.number}`;
    }
    const preferences = notificationPreferencesDb.getPreferences(userId);
    if (!eventIsAllowed(preferences, current) || wasDelivered(current)) return;
    const channels = preferences?.channels || {};
    const telegram = daemonOwnsTelegram() ? null : readTelegramDelivery();
    if (!channels.desktop && !channels[CHANNEL_WEB_PUSH] && !telegram) return;

    const payload = buildNotificationPayload(current);
    const deliveries = [];
    if (channels.desktop) {
      deliveries.push(Promise.resolve(sendDesktopNotificationAndWait(userId, payload)).catch(reportChannelFailure('desktop')));
    }
    if (channels[CHANNEL_WEB_PUSH]) {
      if (result) result.pushed = true;
      deliveries.push(sendWebPushNotification(userId, payload).catch(reportChannelFailure(CHANNEL_WEB_PUSH)));
    }
    if (telegram) {
      deliveries.push(deliverTelegram(current, payload).catch(reportChannelFailure('telegram')));
    }
    pending = Promise.all(deliveries).finally(release);
    return pending;
  } finally {
    if (!pending) release();
  }
}

function errorText(error) {
  if (typeof error === 'string') return error;
  if (error && typeof error.message === 'string') return error.message;
  return error == null ? 'Unknown error' : String(error);
}

function notifyRunStopped({ userId, provider, sessionId = null, stopReason = 'completed', sessionName = null }) {
  return notifyUserIfEnabled({
    userId,
    event: createNotificationEvent({
      provider, sessionId, kind: 'stop', code: 'run.stopped', meta: { stopReason, sessionName }, severity: 'info',
      dedupeKey: `${provider}:run:stop:${sessionId || 'none'}:${stopReason}`,
    }),
  });
}

function notifyRunFailed({ userId, provider, sessionId = null, error, sessionName = null }) {
  const message = errorText(error);
  return notifyUserIfEnabled({
    userId,
    event: createNotificationEvent({
      provider, sessionId, kind: 'error', code: 'run.failed', meta: { error: message, sessionName }, severity: 'error',
      dedupeKey: `${provider}:run:error:${sessionId || 'none'}:${message}`,
    }),
  });
}

export { beginNotificationRun, buildNotificationPayload, createNotificationEvent, notifyUserIfEnabled, notifyRunStopped, notifyRunFailed };
