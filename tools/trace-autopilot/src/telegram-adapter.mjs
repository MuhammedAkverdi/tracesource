import { createHash } from 'node:crypto';
import { AutopilotError } from './errors.mjs';
import { CONTROL_COMMAND_SCHEMA_VERSION } from './control-plane.mjs';
import { EventTypes, redactSensitiveData } from './event-journal.mjs';

const COMMANDS = Object.freeze({
  '/status': ['STATUS', false], '/health': ['HEALTH', false], '/pause': ['PAUSE', false],
  '/resume': ['RESUME', false], '/cancel': ['CANCEL', false], '/providers': ['PROVIDERS', false],
  '/failure': ['LAST_FAILURE', false], '/checkpoint': ['LAST_CHECKPOINT', false], '/run_to': ['RUN_TO', true]
});

export class TelegramBotTransport {
  constructor({ botSecret, fetchImpl = globalThis.fetch, timeoutMs = 20_000 } = {}) {
    if (typeof botSecret !== 'string' || botSecret.length < 16 || typeof fetchImpl !== 'function' || !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000) {
      throw new AutopilotError('ERR_AUTOPILOT_TELEGRAM_CONFIG', 'Telegram transport configuration is invalid.');
    }
    this.botSecret = botSecret; this.fetchImpl = fetchImpl; this.timeoutMs = timeoutMs; this.offset = 0;
  }
  async _call(method, body, signal) {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const response = await this.fetchImpl(`https://api.telegram.org/bot${this.botSecret}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: combined
    });
    if (!response.ok) throw Object.assign(new Error('Telegram transport unavailable.'), { code: response.status });
    const parsed = await response.json();
    if (!parsed?.ok || !Array.isArray(parsed.result) && method === 'getUpdates') throw new Error('Telegram response was invalid.');
    return parsed.result;
  }
  async getUpdates({ signal } = {}) {
    const updates = await this._call('getUpdates', { offset: this.offset, timeout: Math.floor(this.timeoutMs / 1000) - 1, allowed_updates: ['message'] }, signal);
    for (const update of updates) if (Number.isSafeInteger(update?.update_id)) this.offset = Math.max(this.offset, update.update_id + 1);
    return updates;
  }
  async sendMessage({ chatId, text, signal } = {}) { return this._call('sendMessage', { chat_id: chatId, text: String(text).slice(0, 2000) }, signal); }
}

export function parseTelegramCommand(text, updateId) {
  if (typeof text !== 'string' || !Number.isSafeInteger(updateId) || updateId < 0) throw new AutopilotError('ERR_AUTOPILOT_TELEGRAM_COMMAND', 'Telegram command is malformed.');
  const parts = text.trim().split(/\s+/u);
  const definition = COMMANDS[parts[0].toLowerCase()];
  if (!definition) throw new AutopilotError('ERR_AUTOPILOT_TELEGRAM_COMMAND', 'Telegram command is not supported.');
  const [type, takesTarget] = definition;
  if ((takesTarget && parts.length !== 2) || (!takesTarget && parts.length !== 1)) throw new AutopilotError('ERR_AUTOPILOT_TELEGRAM_COMMAND', 'Telegram command arguments are invalid.');
  return {
    schemaVersion: CONTROL_COMMAND_SCHEMA_VERSION,
    commandId: `telegram-update-${updateId}`,
    type,
    arguments: takesTarget ? { target: parts[1] } : {}
  };
}

function numericSet(values, name) {
  if (!Array.isArray(values) || values.some((value) => !Number.isSafeInteger(value) || value <= 0)) throw new AutopilotError('ERR_AUTOPILOT_TELEGRAM_CONFIG', `${name} must contain stable positive numeric IDs.`);
  return new Set(values);
}

export class TelegramAdapter {
  constructor({ enabled = false, controlPlane, credential = null, allowedChatIds = [], allowedUserIds = [], transport = null, eventJournal = null, maxPollAttempts = 3, backoffMs = 250, sleeper = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
    this.enabled = enabled === true;
    if (this.enabled && (!controlPlane || !transport || typeof credential !== 'string')) throw new AutopilotError('ERR_AUTOPILOT_TELEGRAM_CONFIG', 'Enabled Telegram transport requires a control plane, credential, and transport.');
    this.controlPlane = controlPlane; this.credential = credential; this.transport = transport; this.eventJournal = eventJournal;
    this.allowedChatIds = numericSet(allowedChatIds, 'allowedChatIds');
    this.allowedUserIds = numericSet(allowedUserIds, 'allowedUserIds');
    if (!Number.isInteger(maxPollAttempts) || maxPollAttempts < 1 || maxPollAttempts > 10 || !Number.isInteger(backoffMs) || backoffMs < 0 || backoffMs > 60_000) throw new AutopilotError('ERR_AUTOPILOT_TELEGRAM_CONFIG', 'Telegram retry bounds are invalid.');
    this.maxPollAttempts = maxPollAttempts; this.backoffMs = backoffMs; this.sleeper = sleeper; this.stopping = false; this.networkCalls = 0;
  }

  _authorized(update) {
    const chatId = update?.message?.chat?.id;
    const userId = update?.message?.from?.id;
    return Number.isSafeInteger(chatId) && Number.isSafeInteger(userId) && this.allowedChatIds.has(chatId) && this.allowedUserIds.has(userId);
  }

  _journal(eventType, update, reason = null) {
    if (!this.eventJournal) return;
    this.eventJournal.appendEvent({
      eventType, operationId: Number.isSafeInteger(update?.update_id) ? `telegram-update-${update.update_id}` : null,
      reason,
      details: { chatIdHash: Number.isSafeInteger(update?.message?.chat?.id) ? createHash('sha256').update(String(update.message.chat.id)).digest('hex').slice(0, 12) : null }
    });
  }

  async handleUpdate(update) {
    this._journal(EventTypes.REMOTE_COMMAND_RECEIVED, update);
    if (!this._authorized(update)) {
      this._journal(EventTypes.REMOTE_COMMAND_REJECTED, update, 'NUMERIC_ID_NOT_ALLOWLISTED');
      throw new AutopilotError('ERR_AUTOPILOT_TELEGRAM_FORBIDDEN', 'Telegram numeric identity is not allowlisted.');
    }
    let command;
    try { command = parseTelegramCommand(update.message?.text, update.update_id); }
    catch (error) { this._journal(EventTypes.REMOTE_COMMAND_REJECTED, update, error.code); throw error; }
    return this.controlPlane.submit(command, { credential: this.credential });
  }

  formatResponse(result) {
    const clean = redactSensitiveData(result?.run || result);
    const lines = [];
    for (const key of ['target', 'currentMilestone', 'currentStage', 'runState', 'selectedDeveloper', 'selectedReviewer', 'lastCheckpoint', 'nextAction']) {
      if (clean?.[key] !== undefined && clean[key] !== null) lines.push(`${key}: ${String(clean[key]).slice(0, 200)}`);
    }
    if (lines.length === 0) lines.push(`status: ${String(clean?.status || 'OK').slice(0, 200)}`);
    return lines.join('\n');
  }

  async pollOnce({ signal } = {}) {
    if (!this.enabled || this.stopping || signal?.aborted) return { enabled: this.enabled, networkCalls: 0, updates: 0 };
    let lastError = null;
    for (let attempt = 1; attempt <= this.maxPollAttempts && !this.stopping && !signal?.aborted; attempt++) {
      try {
        this.networkCalls += 1;
        const updates = await this.transport.getUpdates({ signal });
        let handled = 0;
        for (const update of Array.isArray(updates) ? updates : []) {
          try { const result = await this.handleUpdate(update); await this.transport.sendMessage({ chatId: update.message.chat.id, text: this.formatResponse(result), signal }); }
          catch { /* rejected remote input and response failures never affect RunToEngine */ }
          handled++;
        }
        return { enabled: true, networkCalls: 1, updates: handled };
      } catch (error) {
        lastError = error;
        if (attempt < this.maxPollAttempts) await this.sleeper(Math.min(this.backoffMs * (2 ** (attempt - 1)), 60_000));
      }
    }
    return { enabled: true, networkCalls: this.maxPollAttempts, updates: 0, unavailable: true, classification: lastError?.code === 429 ? 'RATE_LIMITED' : 'UNAVAILABLE' };
  }

  stop() { this.stopping = true; }
}
