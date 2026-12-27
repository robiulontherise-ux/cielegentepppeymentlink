import test from 'node:test';
import assert from 'node:assert/strict';
import {
  folderForRecipient,
  inboxKeys,
  isLegacyRecipient,
  normalizeReply,
  parseMime,
  previewText,
  replyHeaders,
  replySubject,
  threadReferences,
} from '../email-routing-worker/src/inbox-core.js';
import { handleIncomingEmail, handleRequest } from '../email-routing-worker/src/index.js';

const ADMIN = 'admin@socialagent.site';

function authEnv(overrides = {}) {
  const sent = [];
  const calls = [];
  const stub = {
    counts: async () => ({
      ok: true,
      folders: {
        report: { folder: 'report', address: 'report@socialagent.site', total: 2, unread: 1 },
        info: { folder: 'info', address: 'info@socialagent.site', total: 0, unread: 0 },
        support: { folder: 'support', address: 'support@socialagent.site', total: 0, unread: 0 },
      },
      total: 2,
      unread: 1,
    }),
    list: async ({ folder }) => ({
      ok: true,
      folder,
      limit: 50,
      messages: [{ message_key: 'm1', folder, subject: 'Help', sender_email: 'user@example.com', unread: true }],
    }),
    get: async ({ messageKey }) => ({
      ok: true,
      message: {
        message_key: messageKey,
        folder: 'report',
        recipient_email: 'report@socialagent.site',
        sender_email: 'user@example.com',
        subject: 'Help',
        message_id: '<abc@example.com>',
        references_header: '<root@example.com>',
        received_at: '2026-12-27T00:00:00.000Z',
        security_status: 'authenticated',
        dmarc_pass: true,
        raw_size: 100,
        preview: 'hello',
        attachment_count: 0,
        unread: false,
        replied_at: '',
        body_storage: 'do',
        body_key: '',
        body_text: 'Hello',
        body_html: '<p>Hello</p>',
      },
      attachments: [],
    }),
    setUnread: async () => ({ ok: true, message_key: 'm1', unread: true }),
    markReplied: async ({ messageKey, replyMessageId }) => {
      calls.push({ type: 'replied', messageKey, replyMessageId });
      return { ok: true };
    },
    attachment: async () => ({
      ok: true,
      attachment: { idx: 0, filename: 'a.txt', content_type: 'text/plain', size: 5, r2_key: 'inbox/report/x.txt' },
    }),
    stats: async () => ({ ok: true, total: 2, unread: 1, folders: {}, latest_received_at: '' }),
  };
  const env = {
    ACCESS_WORKER: {
      fetch: async (url, init) => {
        const body = JSON.parse(init.body);
        calls.push({ type: 'auth', body });
        if (overrides.invalidToken) {
          return new Response(JSON.stringify({ ok: false, error: 'unauthorized' }), { status: 401 });
        }
        if (overrides.deny) {
          return new Response(JSON.stringify({ ok: true, allowed: false }), { status: 200 });
        }
        return new Response(JSON.stringify({
          ok: true,
          allowed: true,
          email: ADMIN,
          role: 'super_admin',
          permission: body.permission,
        }), { status: 200 });
      },
    },
    EMAIL_INBOX: { idFromName: () => 'inbox-id', get: () => stub },
    EMAIL: {
      send: async (payload) => {
        sent.push(payload);
        return { messageId: '<reply@socialagent.site>' };
      },
    },
    EMAIL_INBOX_BUCKET: {
      get: async () => ({ body: new Blob(['hello']).stream(), size: 5 }),
      put: async () => ({ ok: true }),
    },
  };
  return { env, sent, calls };
}

function adminRequest(path, options = {}) {
  return new Request(`https://socialagent.site${path}`, {
    method: options.method || 'GET',
    headers: {
      authorization: 'Bearer test-session-token',
      'content-type': 'application/json',
      ...(options.headers || {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

test('only report@ / info@ / support@ create folders; billing@ stays legacy', () => {
  assert.equal(folderForRecipient('report@socialagent.site'), 'report');
  assert.equal(folderForRecipient('INFO@socialagent.site'), 'info');
  assert.equal(folderForRecipient('support+invoice@socialagent.site'), 'support');
  assert.equal(folderForRecipient('billing@socialagent.site'), '');
  assert.equal(isLegacyRecipient('billing@socialagent.site'), true);
  assert.equal(folderForRecipient('report@evil.example'), '');
  assert.equal(folderForRecipient('someone@gmail.com'), '');
});

test('parseMime decodes a Bangla subject, quoted-printable text and a base64 attachment', () => {
  const bangla = 'আপনার রিপোর্ট';
  const raw = [
    'From: "Customer" <user@example.com>',
    'To: report@socialagent.site',
    `Subject: =?UTF-8?B?${Buffer.from(bangla).toString('base64')}?=`,
    'Message-ID: <abc@example.com>',
    'In-Reply-To: <root@example.com>',
    'References: <root@example.com>',
    'Authentication-Results: mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="BOUND"',
    '',
    '--BOUND',
    'Content-Type: text/plain; charset="utf-8"',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    'Hello =E0=A6=86=E0=A6=AA=E0=A6=A8=E0=A6=BF',
    '--BOUND',
    'Content-Type: application/pdf; name="invoice.pdf"',
    'Content-Disposition: attachment; filename="invoice.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    'JVBERi0xLjQK',
    '--BOUND--',
    '',
  ].join('\r\n');

  const parsed = parseMime(raw);
  assert.equal(parsed.subject, bangla);
  assert.equal(parsed.message_id, '<abc@example.com>');
  assert.equal(parsed.in_reply_to, '<root@example.com>');
  assert.match(parsed.text, /আপন/);
  assert.equal(parsed.attachments.length, 1);
  assert.equal(parsed.attachments[0].filename, 'invoice.pdf');
  assert.equal(parsed.attachments[0].content_type, 'application/pdf');
  assert.equal(String.fromCharCode(...parsed.attachments[0].bytes.slice(0, 4)), '%PDF');
  assert.ok(previewText(parsed).length > 0);
});

test('reply helpers keep RFC 5322 threading headers', () => {
  assert.equal(replySubject('Help'), 'Re: Help');
  assert.equal(replySubject('Re: Help'), 'Re: Help');
  assert.equal(replySubject(''), 'Re: your message');
  const headers = replyHeaders({ messageId: '<abc@example.com>', references: '<root@example.com>' });
  assert.equal(headers['In-Reply-To'], '<abc@example.com>');
  assert.equal(headers.References, '<root@example.com> <abc@example.com>');
  assert.equal(threadReferences('<root@example.com> <root@example.com>', '<abc@example.com>'), '<root@example.com> <abc@example.com>');
  assert.equal(normalizeReply({ text: '   ' }).ok, false);
  assert.match(normalizeReply({ text: 'Hi\nthere' }).html, /<div>Hi<br>there<\/div>/);
  const keys = inboxKeys({ folder: 'report', id: 'abc', receivedAt: '2026-12-27T10:00:00.000Z' });
  assert.equal(keys.raw, 'inbox/report/2026/12/abc.eml');
  assert.equal(keys.body, 'inbox/report/2026/12/abc.json');
  assert.match(keys.attachment(0, 'invoice.pdf'), /^inbox\/report\/2026\/12\/abc\/att-0-invoice\.pdf$/);
});

function fakeEmail({ to, from, raw }) {
  const rejected = [];
  return {
    to,
    from,
    raw,
    rawSize: raw.length,
    headers: { get: () => '' },
    setReject: (reason) => rejected.push(reason),
    rejected,
  };
}

test('inbound mail is stored in the legacy mailbox AND the new private-R2 inbox', async () => {
  const legacy = [];
  const stored = [];
  const puts = [];
  const env = {
    EMAIL_MAILBOX: {
      idFromName: (name) => name,
      get: (id) => ({
        fetch: async (request) => {
          legacy.push({ id, url: request.url, bytes: (await request.arrayBuffer()).byteLength });
          return new Response(JSON.stringify({ stored: true }), { status: 200 });
        },
      }),
    },
    EMAIL_INBOX: {
      idFromName: () => 'inbox-id',
      get: () => ({
        store: async (payload) => {
          stored.push(payload);
          return { ok: true };
        },
      }),
    },
    EMAIL_INBOX_BUCKET: {
      put: async (key, value, options) => {
        puts.push({ key, size: value?.byteLength || 0, contentType: options?.httpMetadata?.contentType || '' });
        return {};
      },
    },
  };
  const raw = 'From: user@example.com\r\nTo: report@socialagent.site\r\nSubject: Help\r\nMessage-ID: <abc@example.com>\r\n\r\nHello support';
  const result = await handleIncomingEmail(fakeEmail({ to: 'report@socialagent.site', from: 'user@example.com', raw }), env);

  assert.equal(result.ok, true);
  assert.equal(result.folder, 'report');
  assert.equal(result.inbox_stored, true);
  assert.equal(legacy.length, 1);
  assert.equal(legacy[0].id, 'user@example.com');
  assert.equal(stored.length, 1);
  assert.equal(stored[0].message.folder, 'report');
  assert.equal(stored[0].message.body_storage, 'r2');
  assert.equal(stored[0].message.preview, 'Hello support');
  assert.match(stored[0].message.raw_key, /^inbox\/report\/\d{4}\/\d{2}\/.+\.eml$/);
  assert.match(stored[0].message.body_key, /\.json$/);
  assert.equal(puts.some((entry) => entry.contentType === 'message/rfc822'), true);
});

test('an unconfigured recipient is rejected and never stored', async () => {
  let called = false;
  const message = fakeEmail({ to: 'random@socialagent.site', from: 'user@example.com', raw: 'hello' });
  const result = await handleIncomingEmail(message, {
    EMAIL_MAILBOX: { idFromName: () => 'x', get: () => ({ fetch: async () => { called = true; return new Response('{}'); } }) },
  });
  assert.equal(result.rejected, true);
  assert.equal(result.reason, 'recipient_not_configured');
  assert.equal(message.rejected.length, 1);
  assert.equal(called, false);
});

test('admin inbox API: 401 without a session, 403 without an approved role', async () => {
  const noToken = await handleRequest(
    new Request('https://socialagent.site/api/email-inbox/admin/folders'),
    authEnv().env,
  );
  assert.equal(noToken.status, 401);

  const denied = await handleRequest(
    adminRequest('/api/email-inbox/admin/folders'),
    authEnv({ deny: true }).env,
  );
  assert.equal(denied.status, 403);
  const deniedBody = await denied.json();
  assert.equal(deniedBody.error, 'permission_denied');

  const expired = await handleRequest(
    adminRequest('/api/email-inbox/admin/folders'),
    authEnv({ invalidToken: true }).env,
  );
  assert.equal(expired.status, 401);
});

test('admin inbox API: folders carry total + unread for the three addresses', async () => {
  const { env } = authEnv();
  const response = await handleRequest(adminRequest('/api/email-inbox/admin/folders'), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.folders.report.total, 2);
  assert.equal(body.folders.report.unread, 1);
  assert.equal(body.folders.info.total, 0);
  assert.equal(body.addresses.support, 'support@socialagent.site');
});

test('admin inbox API: message list is folder-scoped', async () => {
  const { env } = authEnv();
  const response = await handleRequest(adminRequest('/api/email-inbox/admin/messages?folder=info'), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.folder, 'info');
  assert.equal(body.messages.length, 1);

  const invalid = await handleRequest(adminRequest('/api/email-inbox/admin/messages?folder=inbox'), env);
  assert.equal(invalid.status, 400);
});

test('admin inbox API: reply uses Cloudflare Email Sending with In-Reply-To + References', async () => {
  const { env, sent, calls } = authEnv();
  const response = await handleRequest(
    adminRequest('/api/email-inbox/admin/messages/m1/reply', { method: 'POST', body: { text: 'Thanks, we are on it.' } }),
    env,
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.from, 'report@socialagent.site');
  assert.equal(body.to, 'user@example.com');
  assert.equal(body.subject, 'Re: Help');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].headers['In-Reply-To'], '<abc@example.com>');
  assert.match(sent[0].headers.References, /<root@example\.com> <abc@example\.com>/);
  assert.equal(sent[0].from.email, 'report@socialagent.site');
  assert.equal(calls.some((entry) => entry.type === 'replied'), true);
});

test('admin inbox API: attachment download is auth-gated and streams from private R2', async () => {
  const { env } = authEnv();
  const response = await handleRequest(adminRequest('/api/email-inbox/admin/messages/m1/attachments/0'), env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'hello');
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
});

test('admin inbox API: unknown routes answer 404, health is public', async () => {
  const { env } = authEnv();
  const missing = await handleRequest(adminRequest('/api/email-inbox/admin/nope'), env);
  assert.equal(missing.status, 404);

  const health = await handleRequest(new Request('https://socialagent.site/api/email-inbox/health'), env);
  assert.equal(health.status, 200);
  const body = await health.json();
  assert.equal(body.ok, true);
  assert.equal(body.folders.report, 'report@socialagent.site');
});
