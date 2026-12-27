// InfluencerChatObject — ONE Durable Object for every influencer payout thread.
//
// Hibernatable WebSockets:
//   /ws?role=influencer -> only that influencer's own thread (id comes from the
//                          verified JWT, forwarded in the trusted header).
//   /ws?role=admin      -> every thread + live payout status (Super Admin panel).
//
// Small volume by design: the object only ever holds text messages and the payout
// history. There is no auto-payout form and no Neon table.

import { DurableObject } from 'cloudflare:workers';
import {
  appendMessage,
  listThreads,
  markPaymentDone,
  normalizeChatState,
  readThread,
} from './influencer-chat-core.js';

const STATE_KEY = 'influencer_chat_state';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export class InfluencerChatObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
  }

  async load() {
    return normalizeChatState(await this.ctx.storage.get(STATE_KEY));
  }

  async save(state) {
    const safe = normalizeChatState(state);
    await this.ctx.storage.put(STATE_KEY, safe);
    return safe;
  }

  broadcast(tag, payload) {
    const message = JSON.stringify(payload);
    for (const socket of this.ctx.getWebSockets(tag)) {
      try {
        socket.send(message);
      } catch {
        // dead sockets are dropped by the runtime
      }
    }
  }

  broadcastThread(influencerId, payload) {
    this.broadcast(`influencer:${influencerId}`, payload);
    this.broadcast('admin', payload);
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.headers.get('upgrade') !== 'websocket') {
      return json({ ok: false, error: 'websocket_required' }, 426);
    }
    const role = url.searchParams.get('role') === 'admin' ? 'admin' : 'influencer';
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    if (role === 'admin') {
      this.ctx.acceptWebSocket(server, ['admin']);
      const state = await this.load();
      server.send(JSON.stringify({ type: 'threads', threads: listThreads(state, { limit: 100 }) }));
      return new Response(null, { status: 101, webSocket: client });
    }

    const influencerId = String(request.headers.get('x-chat-influencer') || '').trim().toLowerCase();
    if (!influencerId) return json({ ok: false, error: 'missing_influencer' }, 403);
    this.ctx.acceptWebSocket(server, ['influencer', `influencer:${influencerId}`]);
    const state = await this.load();
    server.send(JSON.stringify({ type: 'thread', thread: readThread(state, influencerId) }));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    let payload = {};
    try {
      payload = JSON.parse(typeof message === 'string' ? message : '');
    } catch {
      payload = {};
    }
    if (payload?.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong' }));
      return;
    }
    const tags = this.ctx.getTags(ws);
    const influencerTag = tags.find((tag) => tag.startsWith('influencer:'));
    if (!influencerTag) return; // admins write through the REST routes
    const influencerId = influencerTag.slice('influencer:'.length);
    if (payload?.type !== 'message') return;
    const result = appendMessage(await this.load(), {
      influencerId,
      from: 'influencer',
      body: payload?.text,
    });
    if (!result.ok) {
      ws.send(JSON.stringify({ type: 'error', error: result.error }));
      return;
    }
    await this.save(result.state);
    this.broadcastThread(influencerId, { type: 'message', influencer_id: influencerId, message: result.message });
  }

  // ---------- RPC ----------

  async thread({ influencerId = '', limit = 100 } = {}) {
    const thread = readThread(await this.load(), influencerId, { limit });
    return thread ? { ok: true, thread } : { ok: false, error: 'invalid_influencer_id' };
  }

  async send({ influencerId = '', from = 'influencer', body = '', kind = 'message', summary = null, byEmail = '' } = {}) {
    const result = appendMessage(await this.load(), { influencerId, from, body, kind, summary, byEmail });
    if (!result.ok) return { ok: false, error: result.error };
    await this.save(result.state);
    this.broadcastThread(result.thread.influencer_id, {
      type: 'message',
      influencer_id: result.thread.influencer_id,
      message: result.message,
    });
    return { ok: true, thread: result.thread, message: result.message };
  }

  async paymentDone({ influencerId = '', amount = 0, currency = 'BDT', notes = '', byEmail = '' } = {}) {
    const result = markPaymentDone(await this.load(), { influencerId, amount, currency, notes, byEmail });
    if (!result.ok) return { ok: false, error: result.error };
    await this.save(result.state);
    this.broadcastThread(result.thread.influencer_id, {
      type: 'payment_done',
      influencer_id: result.thread.influencer_id,
      payout: result.payout,
      message: result.message,
      payout_history: result.thread.payout_history,
    });
    return { ok: true, thread: result.thread, payout: result.payout };
  }

  async threads({ limit = 100 } = {}) {
    return { ok: true, threads: listThreads(await this.load(), { limit }) };
  }
}

export default { InfluencerChatObject };
