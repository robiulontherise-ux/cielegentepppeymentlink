// Telegram Bot API helper (BYOK — the token belongs to the brand).
//
// Used by:
//   * apiworker  — `getMe` on save, automatic `setWebhook` / `deleteWebhook`
//   * ai-worker  — `sendMessage` reply delivery
//
// The token is only ever placed in the request URL to Telegram. It is never logged and
// never returned to a browser. A `429 retry_after` is honoured once (bounded), so a busy
// bot degrades gracefully instead of losing the reply.

export const TELEGRAM_API_BASE = 'https://api.telegram.org';
const MAX_RETRY_AFTER_SECONDS = 3;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

export function telegramBotUrl(token, method) {
  const clean = String(token || '').trim();
  const name = String(method || '').trim();
  if (!clean || !name) return '';
  return `${TELEGRAM_API_BASE}/bot${clean}/${name}`;
}

// Returns `{ ok, status, result, description, retry_after }`. Never throws.
export async function telegramApiCall(token, method, payload = {}, { retry = true } = {}) {
  const url = telegramBotUrl(token, method);
  if (!url) return { ok: false, status: 0, error: 'telegram_token_missing', result: null };
  let attempt = 0;
  for (;;) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload || {}),
      });
      const data = await response.json().catch(() => null);
      if (response.status === 429 && retry && attempt === 0) {
        const wait = Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(1, Number(data?.parameters?.retry_after) || 1));
        attempt += 1;
        await sleep(wait * 1000);
        continue;
      }
      return {
        ok: response.ok && data?.ok !== false,
        status: response.status,
        result: data?.result ?? null,
        description: String(data?.description || '').slice(0, 200),
        retry_after: Number(data?.parameters?.retry_after) || 0,
      };
    } catch (error) {
      return { ok: false, status: 0, error: String(error?.message || error).slice(0, 160), result: null };
    }
  }
}

// `getMe` -> { ok, username, id }
export async function telegramGetMe(token) {
  const response = await telegramApiCall(token, 'getMe', {});
  if (!response.ok) return { ok: false, status: response.status, error: response.description || response.error || 'telegram_getme_failed' };
  return {
    ok: true,
    id: String(response.result?.id || ''),
    username: String(response.result?.username || '').replace(/^@+/, '').trim(),
    first_name: String(response.result?.first_name || '').slice(0, 64),
  };
}

export async function telegramSetWebhook(token, { url, secretToken }) {
  const target = String(url || '').trim();
  const secret = String(secretToken || '').trim();
  if (!target) return { ok: false, error: 'webhook_url_missing' };
  const payload = {
    url: target,
    allowed_updates: ['message', 'edited_message'],
    drop_pending_updates: false,
  };
  if (secret) payload.secret_token = secret;
  const response = await telegramApiCall(token, 'setWebhook', payload);
  return { ok: response.ok, status: response.status, error: response.ok ? '' : (response.description || response.error || 'telegram_setwebhook_failed') };
}

export async function telegramDeleteWebhook(token) {
  const response = await telegramApiCall(token, 'deleteWebhook', { drop_pending_updates: false });
  return { ok: response.ok, status: response.status, error: response.ok ? '' : (response.description || response.error || 'telegram_deletewebhook_failed') };
}

// Voice note -> base64 (max 6 MB) for the existing Whisper pipeline. Never throws.
export async function telegramDownloadVoice(token, fileId, { maxBytes = 6 * 1024 * 1024 } = {}) {
  const id = String(fileId || '').trim();
  const clean = String(token || '').trim();
  if (!id || !clean) return { ok: false, error: 'telegram_file_missing' };
  const meta = await telegramApiCall(clean, 'getFile', { file_id: id });
  const filePath = String(meta?.result?.file_path || '');
  if (!meta.ok || !filePath) return { ok: false, error: meta.description || 'telegram_getfile_failed' };
  try {
    const response = await fetch(`${TELEGRAM_API_BASE}/file/bot${clean}/${filePath}`);
    if (!response.ok) return { ok: false, error: 'telegram_file_download_failed' };
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (!buffer.length || buffer.length > maxBytes) return { ok: false, error: 'telegram_file_too_large' };
    let binary = '';
    for (const byte of buffer) binary += String.fromCharCode(byte);
    return { ok: true, audio_base64: btoa(binary) };
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 120) };
  }
}


export async function telegramSendMessage(token, { chatId, text } = {}) {
  const chat = String(chatId === null || chatId === undefined ? '' : chatId).trim();
  const body = String(text === null || text === undefined ? '' : text).slice(0, 3800);
  if (!chat || !body) return { ok: false, error: 'not_deliverable' };
  const response = await telegramApiCall(token, 'sendMessage', {
    chat_id: chat,
    text: body,
    disable_web_page_preview: true,
  });
  return {
    ok: response.ok,
    status: response.status,
    error: response.ok ? '' : (response.description || response.error || 'telegram_send_failed'),
    retry_after: response.retry_after || 0,
  };
}

export default {
  TELEGRAM_API_BASE,
  telegramBotUrl,
  telegramApiCall,
  telegramGetMe,
  telegramSetWebhook,
  telegramDeleteWebhook,
  telegramDownloadVoice,
  telegramSendMessage,
};
