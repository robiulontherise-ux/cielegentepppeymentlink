// email-routing-worker — Cloudflare Email Routing inbox + Super Admin read/reply API.
//
// Inbound (`email()`):
//   report@socialagent.site / info@socialagent.site / support@socialagent.site
//   (plus the historical billing@ address) are stored in the legacy EmailMailbox
//   exactly as before, and — for the three real folders — in the new EmailInboxObject
//   with the raw MIME, parsed body and attachments in the PRIVATE R2 bucket.
//
// Outbound (`fetch()` on `/api/email-inbox/*`):
//   folders + total/unread counts, message list, message body, private attachment
//   download and Reply through Cloudflare Email Sending with In-Reply-To / References.
//   Every admin route is gated by the authworker session JWT + accessmaintainworker
//   RBAC (401 without a session, 403 without an approved role). No secret is logged.

import { extractToken, verifyJwt } from '../../checkout-worker/src/jwt.js';
import { hmacSha256Hex, timingSafeEqualHex } from '../../shared/checkoutSignature.js';
import {
  FOLDER_ADDRESSES,
  FOLDER_KEYS,
  MAX_RAW_BYTES,
  folderForRecipient,
  headerValue,
  inboxKeys,
  isLegacyRecipient,
  normalizeFolder,
  normalizeMailbox,
  normalizeReply,
  parseMime,
  previewText,
  replyHeaders,
  replySubject,
  toUint8Array,
} from './inbox-core.js';

const VIEW_PERMISSIONS = ['invoices.view', 'invoices.audit', 'support_calls.manage'];
const REPLY_PERMISSION = 'support_calls.manage';
const MAX_REPLY_BODY_BYTES = 256 * 1024;

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...headers,
    },
  });
}

function jsonError(status, error, message, extra = {}) {
  return jsonResponse({ ok: false, error, message, ...extra }, status);
}

function text(value, max = 200) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
}

function corsHeaders(request, env) {
  const origin = request.headers.get('origin') || '';
  if (!origin) return {};
  const allowed = String(env?.ALLOWED_ORIGINS || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (!allowed.includes(origin)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'authorization,content-type,x-requested-with',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    vary: 'Origin',
  };
}

function withCors(response, request, env) {
  const headers = corsHeaders(request, env);
  if (!Object.keys(headers).length) return response;
  const merged = new Headers(response.headers);
  for (const [key, value] of Object.entries(headers)) merged.set(key, value);
  return new Response(response.body, { status: response.status, headers: merged });
}

async function readJsonBody(request) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > MAX_REPLY_BODY_BYTES) return { ok: false, error: 'payload_too_large' };
  let raw = '';
  try {
    raw = await request.text();
  } catch {
    return { ok: false, error: 'unreadable_body' };
  }
  if (raw.length > MAX_REPLY_BODY_BYTES) return { ok: false, error: 'payload_too_large' };
  if (!raw.trim()) return { ok: true, value: {} };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, error: 'invalid_json' };
    return { ok: true, value: parsed };
  } catch {
    return { ok: false, error: 'invalid_json' };
  }
}

// Cloudflare requires the FIRST Authentication-Results field to be trusted; later
// fields can be attacker-supplied. Only mx.cloudflare.net + dmarc=pass counts.
function classifyAuthentication(headers) {
  const result = headerValue(headers, 'authentication-results');
  const fromCloudflare = /^mx\.cloudflare\.net\s*;/i.test(result);
  const dmarcPass = /(?:^|[;\s])dmarc=pass(?:[;\s]|$)/i.test(result);
  return {
    status: fromCloudflare && dmarcPass ? 'authenticated' : 'quarantined',
    authserv_id: fromCloudflare ? 'mx.cloudflare.net' : 'unavailable',
    dmarc_pass: Boolean(fromCloudflare && dmarcPass),
  };
}

function headerMailbox(headers, name) {
  const value = headerValue(headers, name);
  if (!value) return '';
  const bracketed = value.match(/<([^<>]{1,254})>/);
  if (bracketed) return normalizeMailbox(bracketed[1]);
  return normalizeMailbox(value.split(/[\s,;]/)[0]);
}

function encodeQuery(metadata) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(metadata)) query.set(key, String(value ?? ''));
  return query.toString();
}

async function readRawBytes(message) {
  try {
    if (!message?.raw) return new Uint8Array(0);
    return toUint8Array(await new Response(message.raw).arrayBuffer());
  } catch {
    return new Uint8Array(0);
  }
}

function rejectMessage(message, reason) {
  try {
    message?.setReject?.(reason);
  } catch {
    // setReject is only available on a real Email Routing message.
  }
}

// ---------- inbound ----------

async function storeInbox(env, { messageKey, folder, recipient, sender, headerFrom, parsed, auth, raw, receivedAt }) {
  const bucket = env?.EMAIL_INBOX_BUCKET;
  const keys = inboxKeys({ folder, id: messageKey, receivedAt });
  let rawKey = '';
  let bodyKey = '';
  let bodyStorage = 'do';
  let bodyText = parsed.text;
  let bodyHtml = parsed.html;
  let attachments = parsed.attachments.map((attachment, index) => ({
    idx: index,
    filename: attachment.filename,
    content_type: attachment.content_type,
    size: attachment.bytes.byteLength,
    r2_key: '',
    content_id: attachment.content_id,
  }));

  if (bucket && typeof bucket.put === 'function') {
    await bucket.put(keys.raw, raw, {
      httpMetadata: { contentType: 'message/rfc822' },
      customMetadata: { folder, message_key: messageKey },
    });
    rawKey = keys.raw;
    const bodyJson = JSON.stringify({ text: parsed.text, html: parsed.html, truncated: parsed.truncated === true });
    await bucket.put(keys.body, bodyJson, {
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
      customMetadata: { folder, message_key: messageKey },
    });
    bodyKey = keys.body;
    bodyStorage = 'r2';
    bodyText = '';
    bodyHtml = '';
    for (let index = 0; index < parsed.attachments.length; index += 1) {
      const attachment = parsed.attachments[index];
      const key = keys.attachment(index, attachment.filename);
      await bucket.put(key, attachment.bytes, {
        httpMetadata: { contentType: attachment.content_type },
        customMetadata: { folder, message_key: messageKey, filename: attachment.filename },
      });
      attachments[index] = { ...attachments[index], r2_key: key };
    }
  }

  const stub = env.EMAIL_INBOX.get(env.EMAIL_INBOX.idFromName('email-inbox'));
  const stored = await stub.store({
    message: {
      message_key: messageKey,
      folder,
      recipient_email: recipient,
      sender_email: sender,
      header_from: headerFrom,
      subject: parsed.subject,
      message_id: parsed.message_id,
      in_reply_to: parsed.in_reply_to,
      references_header: parsed.references,
      received_at: receivedAt,
      security_status: auth.status,
      authserv_id: auth.authserv_id,
      dmarc_pass: auth.dmarc_pass ? 1 : 0,
      raw_size: raw.byteLength,
      raw_key: rawKey,
      body_key: bodyKey,
      body_text: bodyText,
      body_html: bodyHtml,
      body_storage: bodyStorage,
      preview: previewText(parsed),
      attachment_count: parsed.attachments.length,
      unread: 1,
    },
    attachments,
  });
  return { stored: stored?.ok === true };
}

export async function handleIncomingEmail(message, env = {}) {
  const recipient = normalizeMailbox(message?.to || '');
  const folder = folderForRecipient(recipient);
  const legacy = isLegacyRecipient(recipient);
  if (!folder && !legacy) {
    rejectMessage(message, 'Recipient is not configured for this inbox.');
    return { ok: false, rejected: true, reason: 'recipient_not_configured', recipient };
  }
  if (Number(message?.rawSize) > MAX_RAW_BYTES) {
    rejectMessage(message, 'Message exceeds the configured 25 MiB inbox limit.');
    return { ok: false, rejected: true, reason: 'message_too_large', recipient };
  }
  const raw = await readRawBytes(message);
  if (raw.byteLength > MAX_RAW_BYTES) {
    rejectMessage(message, 'Message exceeds the configured 25 MiB inbox limit.');
    return { ok: false, rejected: true, reason: 'message_too_large', recipient };
  }
  const parsed = parseMime(raw);
  const sender = normalizeMailbox(message?.from || '');
  if (!sender) {
    rejectMessage(message, 'Message must contain one valid SMTP envelope sender.');
    return { ok: false, rejected: true, reason: 'invalid_sender', recipient };
  }
  const headerFrom = headerMailbox(parsed.headers, 'from');
  const auth = classifyAuthentication(parsed.headers);
  const receivedAt = new Date().toISOString();
  const messageKey = crypto.randomUUID();

  // 1) Legacy per-sender mailbox — identical behaviour to the previous Worker.
  if (env?.EMAIL_MAILBOX) {
    const metadata = {
      key: messageKey,
      sender_email: sender,
      header_from: headerFrom,
      envelope_from: String(message?.from || '').slice(0, 254),
      recipient_email: recipient,
      received_at: receivedAt,
      message_id: parsed.message_id,
      subject: parsed.subject,
      security_status: auth.status,
      authserv_id: auth.authserv_id,
      dmarc_pass: auth.dmarc_pass,
      raw_size: raw.byteLength,
    };
    const mailbox = env.EMAIL_MAILBOX.get(env.EMAIL_MAILBOX.idFromName(sender));
    const response = await mailbox.fetch(new Request(`https://email-mailbox.internal/store?${encodeQuery(metadata)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: raw,
    }));
    if (!response.ok) throw new Error(`Email persistence failed (${response.status})`);
  }

  // 2) New dashboard inbox (report@ / info@ / support@). A failure here must never
  // lose the mail that the legacy store already accepted, so it is logged only.
  let inbox = { stored: false };
  if (folder && env?.EMAIL_INBOX) {
    try {
      inbox = await storeInbox(env, { messageKey, folder, recipient, sender, headerFrom, parsed, auth, raw, receivedAt });
    } catch (error) {
      console.warn('email inbox store failed', String(error?.message || error));
      inbox = { stored: false, error: 'store_failed' };
    }
  }

  return { ok: true, folder, recipient, message_key: messageKey, inbox_stored: inbox.stored === true };
}

// ---------- admin authorization (JWT + accessmaintainworker RBAC) ----------

async function authorizeAdmin(request, env, permissions) {
  const token = extractToken(request);
  if (!token) return { error: jsonError(401, 'unauthorized', 'Sign in first.') };
  if (!env?.ACCESS_WORKER || typeof env.ACCESS_WORKER.fetch !== 'function') {
    return { error: jsonError(503, 'access_worker_unavailable', 'The access Worker binding is not configured.') };
  }
  const wanted = Array.isArray(permissions) ? permissions.filter(Boolean) : [permissions].filter(Boolean);
  const secret = String(env?.HMAC_SECRET || '');
  const ts = String(Math.floor(Date.now() / 1000));
  let email = '';
  if (env?.JWT_Secret) {
    const payload = await verifyJwt(token, env.JWT_Secret);
    if (!payload) return { error: jsonError(401, 'unauthorized', 'Your session is not valid.') };
    email = text(payload.sub, 200).toLowerCase();
  }
  for (const permission of wanted) {
    // The raw session token is forwarded over the service binding; accessmaintainworker
    // verifies it itself, so this Worker needs no JWT_Secret. When HMAC_SECRET is also
    // configured the hop is additionally signed.
    const signature = secret && email
      ? await hmacSha256Hex(secret, `support-authorize|${email}|${permission}|${ts}`)
      : '';
    let data = {};
    try {
      const response = await env.ACCESS_WORKER.fetch('https://accessmaintainworker/internal/support-authorize', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, permission, ts, signature, token }),
      });
      data = await response.json().catch(() => ({}));
      if (response.ok && data?.allowed === true) {
        return { email: data.email || email, role: data.role || null, permission };
      }
      if (response.status === 401) {
        return { error: jsonError(401, 'unauthorized', 'Your session is not valid.') };
      }
    } catch {
      return { error: jsonError(503, 'access_worker_unavailable', 'The access Worker is unreachable.') };
    }
  }
  return { error: jsonError(403, 'permission_denied', 'Your role does not include this permission.', { permission: wanted }) };
}

function inboxStub(env) {
  return env.EMAIL_INBOX.get(env.EMAIL_INBOX.idFromName('email-inbox'));
}

function publicMessage(message) {
  return {
    message_key: message.message_key,
    folder: message.folder,
    recipient_email: message.recipient_email,
    sender_email: message.sender_email,
    header_from: message.header_from,
    subject: message.subject,
    message_id: message.message_id,
    received_at: message.received_at,
    security_status: message.security_status,
    dmarc_pass: message.dmarc_pass,
    raw_size: message.raw_size,
    preview: message.preview,
    attachment_count: message.attachment_count,
    unread: message.unread,
    replied_at: message.replied_at,
  };
}

async function handleFolders(request, env) {
  const auth = await authorizeAdmin(request, env, VIEW_PERMISSIONS);
  if (auth.error) return auth.error;
  if (!env?.EMAIL_INBOX) return jsonError(503, 'inbox_not_configured', 'The inbox is not configured.');
  const counts = await inboxStub(env).counts();
  return jsonResponse({
    ok: true,
    folders: counts.folders,
    total: counts.total,
    unread: counts.unread,
    order: FOLDER_KEYS,
    addresses: FOLDER_ADDRESSES,
    viewer: { email: auth.email, permission: auth.permission },
  });
}

async function handleMessages(request, env, url) {
  const auth = await authorizeAdmin(request, env, VIEW_PERMISSIONS);
  if (auth.error) return auth.error;
  if (!env?.EMAIL_INBOX) return jsonError(503, 'inbox_not_configured', 'The inbox is not configured.');
  const folder = normalizeFolder(url.searchParams.get('folder') || '');
  if (!folder) return jsonError(400, 'invalid_folder', 'Choose report, info or support.');
  const listed = await inboxStub(env).list({
    folder,
    limit: Number(url.searchParams.get('limit')) || 50,
    unreadOnly: url.searchParams.get('unread') === '1',
    before: url.searchParams.get('before') || '',
  });
  if (!listed?.ok) return jsonError(503, listed?.error || 'list_failed', 'The inbox list could not be loaded.');
  return jsonResponse({ ok: true, folder, messages: listed.messages, limit: listed.limit });
}

async function handleMessage(request, env, messageKey, url) {
  const auth = await authorizeAdmin(request, env, VIEW_PERMISSIONS);
  if (auth.error) return auth.error;
  if (!env?.EMAIL_INBOX) return jsonError(503, 'inbox_not_configured', 'The inbox is not configured.');
  const markRead = url.searchParams.get('mark_read') !== '0';
  const found = await inboxStub(env).get({ messageKey: decodeURIComponent(messageKey), markRead });
  if (!found?.ok) {
    return jsonError(404, 'message_not_found', 'This email does not exist.');
  }
  let body = { text: found.message.body_text || '', html: found.message.body_html || '' };
  if (found.message.body_storage === 'r2' && found.message.body_key && env?.EMAIL_INBOX_BUCKET) {
    const object = await env.EMAIL_INBOX_BUCKET.get(found.message.body_key);
    if (object) {
      try {
        const parsed = JSON.parse(await object.text());
        body = { text: String(parsed.text || ''), html: String(parsed.html || '') };
      } catch {
        // keep the empty body; the raw .eml is still downloadable internally
      }
    }
  }
  return jsonResponse({
    ok: true,
    message: { ...publicMessage(found.message), body },
    attachments: Array.isArray(found.attachments) ? found.attachments : [],
    viewer: { email: auth.email, permission: auth.permission },
  });
}

async function handleRead(request, env, messageKey) {
  const auth = await authorizeAdmin(request, env, VIEW_PERMISSIONS);
  if (auth.error) return auth.error;
  if (!env?.EMAIL_INBOX) return jsonError(503, 'inbox_not_configured', 'The inbox is not configured.');
  const body = await readJsonBody(request);
  if (!body.ok) return jsonError(400, body.error, 'Send a valid JSON body.');
  const unread = body.value.unread !== false;
  const result = await inboxStub(env).setUnread({ messageKey: decodeURIComponent(messageKey), unread });
  if (!result?.ok) return jsonError(404, 'message_not_found', 'This email does not exist.');
  return jsonResponse({ ok: true, message_key: result.message_key, unread: result.unread });
}

async function handleAttachment(request, env, messageKey, idx) {
  const auth = await authorizeAdmin(request, env, VIEW_PERMISSIONS);
  if (auth.error) return auth.error;
  if (!env?.EMAIL_INBOX) return jsonError(503, 'inbox_not_configured', 'The inbox is not configured.');
  const found = await inboxStub(env).attachment({ messageKey: decodeURIComponent(messageKey), idx: Number(idx) });
  if (!found?.ok) return jsonError(404, 'attachment_not_found', 'This attachment does not exist.');
  const key = found.attachment.r2_key;
  if (!key) return jsonError(404, 'attachment_not_available', 'This attachment is not stored.');
  const bucket = env?.EMAIL_INBOX_BUCKET;
  if (!bucket || typeof bucket.get !== 'function') {
    return jsonError(503, 'r2_not_configured', 'The private inbox bucket is not configured.');
  }
  const object = await bucket.get(key);
  if (!object) return jsonError(404, 'attachment_not_found', 'This attachment is no longer available.');
  const filename = String(found.attachment.filename || 'attachment').replace(/[\u0000-\u001f\u007f"<>]/g, ' ').slice(0, 160);
  return new Response(object.body, {
    status: 200,
    headers: {
      'content-type': String(found.attachment.content_type || 'application/octet-stream'),
      'content-length': String(object.size || found.attachment.size || ''),
      'cache-control': 'private, no-store',
      'content-disposition': `attachment; filename="${filename}"`,
      'x-content-type-options': 'nosniff',
      'x-robots-tag': 'noindex, nofollow',
    },
  });
}

async function handleReply(request, env, messageKey) {
  const auth = await authorizeAdmin(request, env, REPLY_PERMISSION);
  if (auth.error) return auth.error;
  if (!env?.EMAIL_INBOX) return jsonError(503, 'inbox_not_configured', 'The inbox is not configured.');
  if (!env?.EMAIL || typeof env.EMAIL.send !== 'function') {
    return jsonError(503, 'email_sending_unavailable', 'Cloudflare Email Sending is not configured.');
  }
  const payload = await readJsonBody(request);
  if (!payload.ok) return jsonError(400, payload.error, 'Send a valid JSON body.');
  const reply = normalizeReply(payload.value);
  if (!reply.ok) return jsonError(400, reply.error, 'Type a reply first.');
  const found = await inboxStub(env).get({ messageKey: decodeURIComponent(messageKey), markRead: true });
  if (!found?.ok) return jsonError(404, 'message_not_found', 'This email does not exist.');
  const message = found.message;
  const from = normalizeMailbox(message.recipient_email);
  const to = normalizeMailbox(message.sender_email);
  if (!from || !to) return jsonError(400, 'invalid_address', 'This email has no replyable address.');
  const subject = replySubject(message.subject);
  const headers = replyHeaders({ messageId: message.message_id, references: message.references_header });
  let sent;
  try {
    sent = await env.EMAIL.send({
      from: { email: from, name: 'Social Agent Support' },
      to,
      subject,
      text: reply.text,
      html: reply.html,
      headers,
    });
  } catch (error) {
    return jsonError(502, 'email_send_failed', 'Cloudflare Email Sending rejected the reply.', {
      detail: String(error?.message || error).slice(0, 200),
    });
  }
  const replyMessageId = String(sent?.messageId || sent?.message_id || '').slice(0, 300);
  await inboxStub(env).markReplied({ messageKey: message.message_key, replyMessageId, at: new Date().toISOString() });
  return jsonResponse({
    ok: true,
    message_key: message.message_key,
    from,
    to,
    subject,
    reply_message_id: replyMessageId,
    threading: { 'In-Reply-To': headers['In-Reply-To'] || '', References: headers.References || '' },
  });
}

async function handleStats(request, env) {
  const auth = await authorizeAdmin(request, env, REPLY_PERMISSION);
  if (auth.error) return auth.error;
  if (!env?.EMAIL_INBOX) return jsonError(503, 'inbox_not_configured', 'The inbox is not configured.');
  const stats = await inboxStub(env).stats();
  return jsonResponse({ ok: true, ...(stats || {}) });
}

// ---------- router ----------

export async function handleRequest(request, env = {}) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request, env) });
  }

  const base = '/api/email-inbox';
  let response;
  if (method === 'GET' && (path === '/health' || path === `${base}/health`)) {
    response = jsonResponse({
      ok: true,
      service: 'email-routing-worker',
      inbox: Boolean(env.EMAIL_INBOX),
      legacy_mailbox: Boolean(env.EMAIL_MAILBOX),
      r2: Boolean(env.EMAIL_INBOX_BUCKET),
      email_sending: Boolean(env.EMAIL),
      access_worker: Boolean(env.ACCESS_WORKER),
      folders: FOLDER_ADDRESSES,
    });
  } else if (method === 'GET' && path === `${base}/admin/folders`) {
    response = await handleFolders(request, env);
  } else if (method === 'GET' && path === `${base}/admin/messages`) {
    response = await handleMessages(request, env, url);
  } else if (method === 'GET' && path === `${base}/admin/stats`) {
    response = await handleStats(request, env);
  } else {
    const attachment = path.match(/^\/api\/email-inbox\/admin\/messages\/([^/]+)\/attachments\/(\d+)$/);
    const reply = path.match(/^\/api\/email-inbox\/admin\/messages\/([^/]+)\/reply$/);
    const read = path.match(/^\/api\/email-inbox\/admin\/messages\/([^/]+)\/read$/);
    const message = path.match(/^\/api\/email-inbox\/admin\/messages\/([^/]+)$/);
    if (method === 'GET' && attachment) {
      response = await handleAttachment(request, env, attachment[1], attachment[2]);
    } else if (method === 'POST' && reply) {
      response = await handleReply(request, env, reply[1]);
    } else if (method === 'POST' && read) {
      response = await handleRead(request, env, read[1]);
    } else if (method === 'GET' && message) {
      response = await handleMessage(request, env, message[1], url);
    } else {
      response = jsonError(404, 'not_found', 'This endpoint does not exist.');
    }
  }
  return withCors(response, request, env);
}

export default {
  async email(message, env) {
    return handleIncomingEmail(message, env);
  },
  fetch(request, env) {
    return handleRequest(request, env);
  },
};
