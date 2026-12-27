// SupportCallHubObject — one Durable Object for the whole live support queue.
//
// Hibernatable WebSockets:
//   /ws?role=admin   -> every approved Admin / Super Admin sees Online / Busy /
//                       Offline presence, Waiting / Connected counts and exactly which
//                       `invoice_id` an admin is talking on (live broadcast).
//   /ws?role=customer&call_id=... -> the customer sees their own call status.
//
// The admin identity is NEVER taken from the client: the Worker verifies the JWT +
// `support_calls.manage` and forwards it in the trusted `x-support-admin` header.
//
// Nothing is stored in Neon: presence + the call queue live only in this object.

import { DurableObject } from 'cloudflare:workers';
import {
  answerCall,
  createCall,
  endCall,
  normalizeHubState,
  queueView,
  setAdminPresence,
} from './call-core.js';

const STATE_KEY = 'hub_state';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export class SupportCallHubObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
  }

  async load() {
    return normalizeHubState(await this.ctx.storage.get(STATE_KEY));
  }

  async save(state) {
    const safe = normalizeHubState(state);
    await this.ctx.storage.put(STATE_KEY, safe);
    return safe;
  }

  broadcast(tag, payload) {
    const message = JSON.stringify(payload);
    for (const socket of this.ctx.getWebSockets(tag)) {
      try {
        socket.send(message);
      } catch {
        // a dead socket is dropped by the runtime
      }
    }
  }

  broadcastQueue(state) {
    const view = queueView(state);
    this.broadcast('admin', { type: 'queue', ...view });
    return view;
  }

  broadcastCall(callId, state) {
    const call = state.calls[callId];
    if (!call) return;
    this.broadcast(`call:${callId}`, { type: 'call', call, status: call.status });
  }

  // ---------- WebSocket entry ----------

  async fetch(request) {
    const url = new URL(request.url);
    if (request.headers.get('upgrade') !== 'websocket') {
      return json({ ok: false, error: 'websocket_required' }, 426);
    }
    const role = url.searchParams.get('role') === 'admin' ? 'admin' : 'customer';
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const state = await this.load();

    if (role === 'admin') {
      const email = String(request.headers.get('x-support-admin') || '').trim().toLowerCase();
      if (!email) return json({ ok: false, error: 'missing_admin' }, 403);
      this.ctx.acceptWebSocket(server, ['admin', `admin:${email}`]);
      const presence = setAdminPresence(state, { email, status: 'online' });
      if (presence.ok) await this.save(presence.state);
      server.send(JSON.stringify({ type: 'queue', ...queueView(presence.ok ? presence.state : state) }));
      return new Response(null, { status: 101, webSocket: client });
    }

    const callId = String(url.searchParams.get('call_id') || '').trim().slice(0, 80);
    this.ctx.acceptWebSocket(server, ['customer', `call:${callId}`]);
    const call = state.calls[callId];
    if (call) server.send(JSON.stringify({ type: 'call', call, status: call.status }));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    let payload = {};
    try {
      payload = JSON.parse(typeof message === 'string' ? message : '');
    } catch {
      payload = {};
    }
    const tags = this.ctx.getTags(ws);
    const adminTag = tags.find((tag) => tag.startsWith('admin:'));
    if (!adminTag) {
      // Customer sockets only ever send a keep-alive ping.
      if (payload?.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
      return;
    }
    const email = adminTag.slice('admin:'.length);
    if (payload?.type === 'presence' || payload?.type === 'ping') {
      const state = await this.load();
      const presence = setAdminPresence(state, { email, status: payload?.status || 'online' });
      if (!presence.ok) return;
      await this.save(presence.state);
      this.broadcastQueue(presence.state);
    }
  }

  async webSocketClose(ws) {
    const tags = this.ctx.getTags(ws);
    const adminTag = tags.find((tag) => tag.startsWith('admin:'));
    if (!adminTag) return;
    const email = adminTag.slice('admin:'.length);
    const state = await this.load();
    const presence = setAdminPresence(state, { email, status: 'offline' });
    if (presence.ok) {
      await this.save(presence.state);
      this.broadcastQueue(presence.state);
    }
  }

  // ---------- RPC ----------

  async snapshot() {
    return { ok: true, ...queueView(await this.load()) };
  }

  async adminAvailable() {
    const state = await this.load();
    const view = queueView(state);
    return {
      ok: true,
      available: view.counts.admins_online + view.counts.admins_busy > 0,
      counts: view.counts,
    };
  }

  async presence({ email = '', status = 'online' } = {}) {
    const result = setAdminPresence(await this.load(), { email, status });
    if (!result.ok) return result;
    await this.save(result.state);
    this.broadcastQueue(result.state);
    return { ok: true, admin: result.admin, counts: result.counts };
  }

  async registerCall({ invoiceId = '', brandUniqueCode = '', customerName = '', meetingId = '', joinUrl = '' } = {}) {
    const result = createCall(await this.load(), { invoiceId, brandUniqueCode, customerName, meetingId, joinUrl });
    if (!result.ok) return result;
    if (!result.already) await this.save(result.state);
    this.broadcastQueue(result.state);
    this.broadcastCall(result.call.call_id, result.state);
    return { ok: true, already: result.already, call: result.call };
  }

  async answer({ callId = '', adminEmail = '' } = {}) {
    const result = answerCall(await this.load(), { callId, adminEmail });
    if (!result.ok) return result;
    await this.save(result.state);
    this.broadcastQueue(result.state);
    this.broadcastCall(result.call.call_id, result.state);
    return { ok: true, call: result.call };
  }

  async end({ callId = '', reason = 'ended' } = {}) {
    const result = endCall(await this.load(), { callId, reason });
    if (!result.ok) return result;
    if (!result.already) await this.save(result.state);
    this.broadcastQueue(result.state);
    this.broadcastCall(result.call.call_id, result.state);
    return { ok: true, call: result.call };
  }

  async callStatus({ callId = '' } = {}) {
    const state = await this.load();
    const call = state.calls[String(callId || '').trim().slice(0, 80)];
    return call ? { ok: true, call } : { ok: false, error: 'call_not_found' };
  }
}

export default { SupportCallHubObject };
