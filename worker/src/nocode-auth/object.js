import { DurableObject } from 'cloudflare:workers';

// Dedicated SQLite Durable Object for No-Code (white-label) site accounts.
//
// One instance per `${brand_unique_code}:email:<email>` (or `${brand_unique_code}:tg:<chat_id>`,
// see `resolveNoCodeAccountDo(...)` in `routes.js`), so the exact same email address can hold
// independent accounts on different No-Code brands while the mother site keeps using
// `AuthVerifyObject` untouched. Accounts created before the prefixed format keep their legacy
// `${brand_unique_code}:<email>` object.
//
// Storage layout (SQLite-backed KV API):
//   user          -> { email, emailVerifiedAt, passwordHash, passwordSalt, passwordSaltEncoding, passwordIterations }
//   otp           -> { codeHash, intent, attempts, lastSentAt, expiresAt }
//   setup         -> { tokenHash, purpose, expiresAt }
//   loginState    -> { attempts, lockedUntil }
//   session:<jti> -> { expiresAt }
export class NoCodeAuthObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
  }

  async getUser() { return (await this.ctx.storage.get('user')) || null; }

  async markEmailVerified(email) {
    const user = (await this.getUser()) || { email };
    user.email = email;
    user.emailVerifiedAt = Date.now();
    await this.ctx.storage.put('user', user);
  }

  async savePassword(password) {
    const user = (await this.getUser()) || {};
    await this.ctx.storage.put('user', { ...user, ...password, updatedAt: Date.now() });
  }

  async getOtp() { return (await this.ctx.storage.get('otp')) || null; }
  async saveOtp(otp) { await this.ctx.storage.put('otp', otp); }
  async clearOtp() { await this.ctx.storage.delete('otp'); }

  async getSetupToken() { return (await this.ctx.storage.get('setup')) || null; }
  async saveSetupToken(setup) { await this.ctx.storage.put('setup', setup); }
  async clearSetupToken() { await this.ctx.storage.delete('setup'); }

  async getLoginState() { return (await this.ctx.storage.get('loginState')) || null; }
  async saveLoginState(loginState) { await this.ctx.storage.put('loginState', loginState); }
  async clearLoginState() { await this.ctx.storage.delete('loginState'); }

  async storeSession(jtiHash, expiresAt) {
    await this.ctx.storage.put(`session:${jtiHash}`, { expiresAt });
  }

  async getSession(jtiHash) {
    return (await this.ctx.storage.get(`session:${jtiHash}`)) || null;
  }

  async deleteSession(jtiHash) {
    await this.ctx.storage.delete(`session:${jtiHash}`);
  }

  async clearAllSessions() {
    const entries = await this.ctx.storage.list({ prefix: 'session:' });
    const keys = [...entries.keys()];
    if (keys.length > 0) await this.ctx.storage.delete(keys);
    return keys.length;
  }

  // ---------- Customer orders & course access (EdTech hidden access pages) ----------
  // orders_list -> [{ invoice_id, item_id, item_type, amount, status, course_id, created_at }]
  // access_list -> [{ course_id, item_type, status, expires_at, invoice_id, tg_used }]
  // The Middle Worker never reads these directly: it forwards the customer JWT to the
  // /api/auth/nc/access routes below, so no new shared secret is introduced.

  async getOrdersList() {
    const list = await this.ctx.storage.get('orders_list');
    return Array.isArray(list) ? list : [];
  }

  async upsertOrder(order) {
    const invoiceId = String(order && order.invoice_id ? order.invoice_id : '');
    if (!invoiceId) return this.getOrdersList();
    const list = await this.getOrdersList();
    const next = list.filter((item) => item.invoice_id !== invoiceId);
    next.push({ ...order, invoice_id: invoiceId, updatedAt: Date.now() });
    const trimmed = next.slice(-200);
    await this.ctx.storage.put('orders_list', trimmed);
    return trimmed;
  }

  async getAccessList() {
    const list = await this.ctx.storage.get('access_list');
    return Array.isArray(list) ? list : [];
  }

  async getAccess(courseId) {
    const id = String(courseId || '');
    if (!id) return null;
    const list = await this.getAccessList();
    return list.find((item) => item && item.course_id === id) || null;
  }

  async setAccess(entry) {
    const id = String(entry && entry.course_id ? entry.course_id : '');
    if (!id) return null;
    const list = await this.getAccessList();
    const next = list.filter((item) => item && item.course_id !== id);
    const record = {
      course_id: id,
      item_type: String((entry && entry.item_type) || 'course'),
      status: (entry && entry.status) === 'active' ? 'active' : String((entry && entry.status) || 'inactive'),
      expires_at: (entry && entry.expires_at) || null,
      invoice_id: (entry && entry.invoice_id) || '',
      tg_used: Boolean(entry && entry.tg_used === true),
      updatedAt: Date.now(),
    };
    next.push(record);
    await this.ctx.storage.put('access_list', next.slice(-200));
    return record;
  }

  // member_limit: 1 -> the invite link can be revealed exactly once per course.
  async markTelegramUsed(courseId) {
    const id = String(courseId || '');
    if (!id) return null;
    const list = await this.getAccessList();
    let updated = null;
    const next = list.map((item) => {
      if (!item || item.course_id !== id) return item;
      updated = { ...item, tg_used: true, tgUsedAt: Date.now() };
      return updated;
    });
    if (updated) await this.ctx.storage.put('access_list', next);
    return updated;
  }

  async removeAccess(courseId) {
    const id = String(courseId || '');
    if (!id) return false;
    const list = await this.getAccessList();
    const next = list.filter((item) => item && item.course_id !== id);
    await this.ctx.storage.put('access_list', next);
    return next.length !== list.length;
  }

  // ---------- Logged-in Web AI chat history ----------
  // web_chat_history -> last 50 messages ({ role, content, created_at }), each capped
  // at 2,000 chars. This DO is strictly one customer (brand + email/telegram), so
  // history stored here can only ever be read back by that same customer.
  async getWebChatHistory(limit = 50) {
    const list = await this.ctx.storage.get('web_chat_history');
    const rows = Array.isArray(list) ? list : [];
    const max = Math.min(Math.max(Math.trunc(Number(limit)) || 50, 1), 50);
    return rows.slice(-max);
  }

  async appendWebChatTurn({ userText = '', assistantText = '', transcript = '' } = {}) {
    const clean = (value) => String(value ?? '').trim().slice(0, 2000);
    const now = Date.now();
    const entries = [];
    const userContent = clean(transcript || userText);
    if (userContent) entries.push({ role: 'user', content: userContent, created_at: now });
    const reply = clean(assistantText);
    if (reply) entries.push({ role: 'assistant', content: reply, created_at: now });
    if (!entries.length) return this.getWebChatHistory();
    const list = await this.ctx.storage.get('web_chat_history');
    const rows = Array.isArray(list) ? list : [];
    const next = [...rows, ...entries].slice(-50);
    await this.ctx.storage.put('web_chat_history', next);
    return next;
  }

  async clearWebChatHistory() {
    await this.ctx.storage.delete('web_chat_history');
    return [];
  }
}

export default NoCodeAuthObject;
