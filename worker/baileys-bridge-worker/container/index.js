// Real WhatsApp Baileys Node.js container runtime (runs inside Cloudflare Containers).
// - Uses @whiskeysockets/baileys makeWASocket with syncFullHistory: false.
// - Never writes unencrypted auth creds to disk: auth_state lives in memory and syncs
//   back to the owning BaileysShardObject (AES-GCM encrypted inside DO storage).
// - Streams real QR data URLs via `qrcode`.
// - Skips fromMe, groups (@g.us), newsletters, and status broadcasts.
// - Enforces 2 MiB decoded voice limit BEFORE base64 encoding.

import http from 'node:http';
import crypto from 'node:crypto';
import pino from 'pino';
import QRCode from 'qrcode';
import makeWASocket, {
  BufferJSON,
  DisconnectReason,
  downloadMediaMessage,
  initAuthCreds,
  proto,
} from '@whiskeysockets/baileys';

const PORT = Number(process.env.PORT || 8787);
const MAX_VOICE_BYTES = 2 * 1024 * 1024;
const BRIDGE_TOKEN = String(process.env.BRIDGE_TOKEN || '').trim().toLowerCase();
const logger = pino({ level: 'silent' });

// brand -> { sock, status, qr, phone, callbackUrl, authStore, saveTimer, closing }
const sessions = new Map();

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  if (!x.length || x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
}

function authorized(req) {
  if (!BRIDGE_TOKEN) return true;
  const supplied = String(req.headers['x-bridge-token'] || '').trim().toLowerCase();
  return safeEqual(supplied, BRIDGE_TOKEN);
}

function normalizeJid(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.includes('@')) return raw;
  const digits = raw.replace(/[^\d]/g, '');
  return digits ? `${digits}@s.whatsapp.net` : '';
}

function serializeAuthStore(store) {
  return JSON.parse(JSON.stringify({ creds: store.creds, keys: store.keys }, BufferJSON.replacer));
}

function hydrateAuthStore(raw) {
  if (!raw || typeof raw !== 'object') return { creds: initAuthCreds(), keys: {} };
  try {
    const parsed = JSON.parse(JSON.stringify(raw), BufferJSON.reviver);
    return {
      creds: parsed?.creds || initAuthCreds(),
      keys: parsed?.keys && typeof parsed.keys === 'object' ? parsed.keys : {},
    };
  } catch {
    return { creds: initAuthCreds(), keys: {} };
  }
}

function makeMemoryAuthState(store, onSave) {
  return {
    state: {
      creds: store.creds,
      keys: {
        get: async (type, ids) => {
          const out = {};
          const bucket = store.keys[type] || {};
          for (const id of ids) {
            let value = bucket[id];
            if (type === 'app-state-sync-key' && value) {
              value = proto.Message.AppStateSyncKeyData.fromObject(value);
            }
            out[id] = value ?? null;
          }
          return out;
        },
        set: async (data) => {
          for (const [category, entries] of Object.entries(data || {})) {
            store.keys[category] = store.keys[category] || {};
            for (const [id, value] of Object.entries(entries || {})) {
              if (value) store.keys[category][id] = value;
              else delete store.keys[category][id];
            }
          }
          onSave();
        },
      },
    },
    saveCreds: async () => onSave(),
  };
}

async function postBridge(callbackUrl, path, payload, tokenOverride = '') {
  const base = String(callbackUrl || process.env.BRIDGE_CALLBACK_URL || '').replace(/\/+$/, '');
  if (!base) return false;
  const headers = { 'content-type': 'application/json' };
  const token = String(tokenOverride || BRIDGE_TOKEN || '').trim().toLowerCase();
  if (token) headers['x-bridge-token'] = token;
  try {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function scheduleAuthSave(brand, session) {
  if (session.saveTimer) clearTimeout(session.saveTimer);
  session.saveTimer = setTimeout(() => {
    void postBridge(
      session.callbackUrl,
      '/auth-state',
      { brand_code: brand, mode: 'save', auth_state: serializeAuthStore(session.authStore) },
      session.bridgeToken,
    );
  }, 500);
}

function extractText(msg) {
  const content = msg?.message;
  if (!content) return '';
  return String(
    content.conversation
    || content.extendedTextMessage?.text
    || content.imageMessage?.caption
    || content.videoMessage?.caption
    || content.buttonsResponseMessage?.selectedDisplayText
    || content.listResponseMessage?.title
    || '',
  ).trim().slice(0, 4000);
}

async function extractVoiceBase64(msg) {
  const audio = msg?.message?.audioMessage;
  if (!audio) return '';
  const declaredBytes = Number(audio.fileLength || 0);
  if (declaredBytes > MAX_VOICE_BYTES) return null;
  try {
    const buffer = await downloadMediaMessage(msg, 'buffer', {}, { logger });
    if (!buffer || buffer.length === 0) return '';
    if (buffer.length > MAX_VOICE_BYTES) return null;
    return buffer.toString('base64');
  } catch {
    return '';
  }
}

async function startSession({ brand, authState, callbackUrl, bridgeToken }) {
  const existing = sessions.get(brand);
  if (existing?.sock && existing.status === 'connected') return existing;
  if (existing?.sock) {
    existing.closing = true;
    try { existing.sock.end(undefined); } catch { /* noop */ }
  }

  const session = {
    sock: null,
    status: 'connecting',
    qr: '',
    phone: '',
    callbackUrl: callbackUrl || existing?.callbackUrl || '',
    bridgeToken: bridgeToken || existing?.bridgeToken || BRIDGE_TOKEN,
    authStore: hydrateAuthStore(authState),
    saveTimer: null,
    closing: false,
  };
  sessions.set(brand, session);

  const auth = makeMemoryAuthState(session.authStore, () => scheduleAuthSave(brand, session));
  const sock = makeWASocket({
    auth: auth.state,
    logger,
    printQRInTerminal: false,
    syncFullHistory: false,
    markOnlineOnConnect: false,
    generateHighQualityLinkPreview: false,
  });
  session.sock = sock;

  sock.ev.on('creds.update', () => {
    void auth.saveCreds();
  });

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      session.status = 'qr_pending';
      session.qr = await QRCode.toDataURL(qr, { width: 320, margin: 1 }).catch(() => '');
      void postBridge(session.callbackUrl, '/status', {
        brand_code: brand,
        status: 'qr_pending',
        qr: session.qr,
      }, session.bridgeToken);
    }

    if (connection === 'open') {
      session.status = 'connected';
      session.qr = '';
      session.phone = String(sock.user?.id || '').split(':')[0] || '';
      void postBridge(session.callbackUrl, '/status', {
        brand_code: brand,
        status: 'connected',
        qr: '',
        phone: session.phone,
      }, session.bridgeToken);
    }

    if (connection === 'close') {
      if (session.closing) return;
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = statusCode === DisconnectReason.loggedOut;
      if (loggedOut) {
        session.status = 'logged_out';
        session.qr = '';
        sessions.delete(brand);
        void postBridge(session.callbackUrl, '/status', {
          brand_code: brand,
          status: 'logged_out',
          qr: '',
        }, session.bridgeToken);
      } else {
        session.status = 'reconnecting';
        void postBridge(session.callbackUrl, '/status', {
          brand_code: brand,
          status: 'reconnecting',
          last_error: String(lastDisconnect?.error?.message || '').slice(0, 160),
        }, session.bridgeToken);
        setTimeout(() => {
          if (sessions.get(brand) === session && !session.closing) {
            void startSession({
              brand,
              authState: serializeAuthStore(session.authStore),
              callbackUrl: session.callbackUrl,
              bridgeToken: session.bridgeToken,
            });
          }
        }, 3000);
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify' || !Array.isArray(messages)) return;
    for (const msg of messages) {
      const remoteJid = String(msg?.key?.remoteJid || '');
      if (!remoteJid) continue;
      if (msg.key?.fromMe) continue;
      if (remoteJid.endsWith('@g.us') || remoteJid.endsWith('@newsletter') || remoteJid === 'status@broadcast') continue;

      const text = extractText(msg);
      const audioBase64 = msg?.message?.audioMessage ? await extractVoiceBase64(msg) : '';
      if (audioBase64 === null) continue; // > 2 MiB voice rejected cleanly before base64
      if (!text && !audioBase64) continue;

      await postBridge(session.callbackUrl, '/incoming', {
        brand_code: brand,
        sender_id: remoteJid,
        conversation_id: remoteJid,
        message_id: String(msg.key?.id || ''),
        text,
        audio_base64: audioBase64 || '',
      }, session.bridgeToken);
    }
  });

  return session;
}

const server = http.createServer(async (req, res) => {
  res.setHeader('content-type', 'application/json');
  const url = String(req.url || '/').split('?')[0];

  if (url === '/health') {
    return res.end(JSON.stringify({ ok: true, service: 'baileys-container', clients: sessions.size }));
  }

  if (!authorized(req)) {
    res.statusCode = 401;
    return res.end(JSON.stringify({ ok: false, error: 'unauthorized' }));
  }

  let raw = '';
  for await (const chunk of req) raw += chunk;
  let body = {};
  try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; }

  if (url === '/status' && req.method === 'GET') {
    const out = {};
    for (const [brand, s] of sessions.entries()) {
      out[brand] = { status: s.status, phone: s.phone, has_qr: Boolean(s.qr) };
    }
    return res.end(JSON.stringify({ ok: true, clients: out }));
  }

  if (url === '/connect' && req.method === 'POST') {
    const brand = String(body.brand || body.brand_code || '').trim();
    if (!brand) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ ok: false, error: 'brand_required' }));
    }
    const bridgeToken = String(req.headers['x-bridge-token'] || BRIDGE_TOKEN || '').trim().toLowerCase();
    const session = await startSession({
      brand,
      authState: body.auth_state || null,
      callbackUrl: String(body.callback_url || ''),
      bridgeToken,
    });
    return res.end(JSON.stringify({
      ok: true,
      brand,
      status: session.status,
      qr: session.qr || '',
      phone: session.phone || '',
    }));
  }

  if (url === '/disconnect' && req.method === 'POST') {
    const brand = String(body.brand || body.brand_code || '').trim();
    const session = sessions.get(brand);
    if (session) {
      session.closing = true;
      if (session.saveTimer) clearTimeout(session.saveTimer);
      try { await session.sock?.logout?.(); } catch { /* noop */ }
      try { session.sock?.end?.(undefined); } catch { /* noop */ }
      sessions.delete(brand);
    }
    return res.end(JSON.stringify({ ok: true, disconnected: true }));
  }

  if (url === '/send' && req.method === 'POST') {
    const brand = String(body.brand || body.brand_code || '').trim();
    const jid = normalizeJid(body.to);
    const message = String(body.message || '').trim().slice(0, 4000);
    if (!brand || !jid || !message) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ ok: false, error: 'brand_to_message_required' }));
    }
    const session = sessions.get(brand);
    if (!session?.sock || session.status !== 'connected') {
      res.statusCode = 503;
      return res.end(JSON.stringify({ ok: false, error: 'session_not_connected' }));
    }
    try {
      await session.sock.sendMessage(jid, { text: message });
      return res.end(JSON.stringify({ ok: true, sent: true }));
    } catch (err) {
      res.statusCode = 502;
      return res.end(JSON.stringify({ ok: false, error: String(err?.message || 'send_failed').slice(0, 120) }));
    }
  }

  res.statusCode = 404;
  return res.end(JSON.stringify({ ok: false, error: 'not_found' }));
});

function shutdown() {
  for (const [, session] of sessions.entries()) {
    session.closing = true;
    if (session.saveTimer) clearTimeout(session.saveTimer);
    try { session.sock?.end?.(undefined); } catch { /* noop */ }
  }
  server.close(() => process.exit(0));
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(PORT, '0.0.0.0');
