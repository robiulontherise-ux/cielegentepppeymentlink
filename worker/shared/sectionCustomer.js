// Customer Portal routes (No-Code customers).
//
//   GET  /bootstrap   brand + customer identity -> site_type, enabled buttons, orders,
//                     course access and the `join_live_class` state
//   GET  /orders      the customer's own orders (CustomerStateObject)
//   GET  /access      the customer's own course/class access
//   POST /orders      create a pending order (Customer DO + InvoiceStoreObject + 15m alarm)
//   POST /orders/cancel  manual cancel (Customer DO + InvoiceStoreObject, stock released)
//
// Identity is `email` OR `telegram_chat_id` and MUST match the customer's own session —
// a customer can never read another customer's data. Zero Neon: KV + Durable Objects.

import { callCheckout, jsonError, readKvJson } from './sectionRuntime.js';
import {
  customerFeatureView,
  liveClassAccess,
  normalizeSiteModeConfig,
  normalizeSiteType,
  readCategoryFeatures,
  readSettings,
  sectionKey,
} from './sectionStore.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CHAT_ID_RE = /^-?\d{1,20}$/;

function text(value, max = 160) {
  return String(value === null || value === undefined ? '' : value).trim().slice(0, max);
}

// The brand may be addressed by its `brand_id` or its `brand_unique_code`. Only KV is
// consulted (BRAND_KV canonical record first, then the service KV registry).
export async function resolveBrand(env, value) {
  const wanted = text(value, 120);
  if (!wanted) return null;
  const brandKv = env?.BRAND_KV;
  const serviceKv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  for (const kv of [brandKv, serviceKv]) {
    const direct = await readKvJson(kv, `brand:${wanted}`, null);
    if (direct) return direct;
  }
  // `brand:{client_id}:{brand_id}` — the authworker brand record.
  for (const kv of [brandKv, serviceKv]) {
    if (!kv || typeof kv.list !== 'function') continue;
    try {
      const listed = await kv.list({ prefix: 'brand:', limit: 500 });
      const names = (listed?.keys || []).map((entry) => entry.name).filter(Boolean);
      for (const name of names) {
        const parts = name.split(':');
        if (parts.length !== 3 || parts[2] !== wanted) continue;
        const record = await readKvJson(kv, name, null);
        if (record) return record;
      }
    } catch {
      // a KV listing failure must not break the portal
    }
  }
  return null;
}

// The requested identity must equal the session identity.
export function resolveCustomerIdentity(auth, input = {}) {
  const tokenEmail = text(auth?.email, 200).toLowerCase();
  const tokenChat = text(auth?.payload?.telegram_chat_id, 32);
  const wantedEmail = text(input.email, 200).toLowerCase();
  const wantedChat = text(input.telegram_chat_id || input.chat_id, 32);

  if (wantedEmail && !EMAIL_RE.test(wantedEmail)) {
    return { ok: false, response: jsonError(400, 'invalid_email', 'The customer email is not valid.') };
  }
  if (wantedChat && !CHAT_ID_RE.test(wantedChat)) {
    return { ok: false, response: jsonError(400, 'invalid_telegram_chat_id', 'The Telegram chat id is not valid.') };
  }
  if (wantedEmail && wantedEmail !== tokenEmail) {
    return { ok: false, response: jsonError(403, 'cross_customer_denied', 'This customer record belongs to another account.') };
  }
  if (wantedChat && tokenChat && wantedChat !== tokenChat) {
    return { ok: false, response: jsonError(403, 'cross_customer_denied', 'This Telegram account belongs to another customer.') };
  }

  const chat = wantedChat || tokenChat;
  if (chat) return { ok: true, identity: `tg:${chat}`, email: tokenEmail, telegram_chat_id: chat };
  if (!EMAIL_RE.test(tokenEmail)) {
    return { ok: false, response: jsonError(400, 'missing_identity', 'An email or Telegram chat id is required.') };
  }
  return { ok: true, identity: `email:${tokenEmail}`, email: tokenEmail, telegram_chat_id: '' };
}

function brandIdentity(record, fallback) {
  return {
    brand_id: text(record?.id || record?.brand_id || fallback, 120),
    brand_unique_code: text(record?.brand_unique_code || record?.brand_uniqueCode || fallback, 80),
    client_id: text(record?.client_id, 120).toLowerCase(),
    name: text(record?.name || record?.brand_name, 160),
    currency: text(record?.currency || record?.default_currency || 'BDT', 8).toUpperCase(),
    logo_url: text(record?.logo_url, 400),
    site_type: normalizeSiteType(record?.site_type || (record?.courses_enabled ? 'digital' : 'ecommerce')),
  };
}

async function loadPortalContext({ env, auth, query, body }) {
  const input = { ...(query || {}), ...(body || {}) };
  const brandRef = text(input.brand_id || input.brand_unique_code || input.brand, 120);
  if (!brandRef) {
    return { ok: false, response: jsonError(400, 'missing_brand', 'A brand id or brand_unique_code is required.') };
  }
  const identity = resolveCustomerIdentity(auth, input);
  if (!identity.ok) return identity;
  const record = await resolveBrand(env, brandRef);
  if (!record) {
    return { ok: false, response: jsonError(404, 'brand_not_found', 'This brand does not exist.') };
  }
  const brand = brandIdentity(record, brandRef);
  const clientId = brand.client_id;
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;

  const [features, modeStored, courseDoc] = await Promise.all([
    readCategoryFeatures(kv),
    clientId ? readSettings(kv, sectionKey('site', clientId, 'mode', brand.brand_id), {}) : Promise.resolve({}),
    clientId
      ? readKvJson(kv, sectionKey('site', clientId, 'courses', brand.brand_id), { rows: [] })
      : Promise.resolve({ rows: [] }),
  ]);
  const mode = normalizeSiteModeConfig({
    ...modeStored,
    brand_id: brand.brand_id,
    site_type: modeStored.site_type || brand.site_type,
  });
  const courses = Array.isArray(courseDoc?.rows) ? courseDoc.rows : [];

  return {
    ok: true,
    brand: { ...brand, site_type: mode.site_type, mode: mode.mode },
    identity: identity.identity,
    email: identity.email,
    telegram_chat_id: identity.telegram_chat_id,
    features,
    courses,
  };
}

function liveClassFor(rows, courseId) {
  const sessions = rows
    .filter((row) => row.row_type === 'live_class' && String(row.course_id || '') === String(courseId || ''))
    .sort((a, b) => String(b.starts_at || '').localeCompare(String(a.starts_at || '')));
  return sessions[0] || null;
}


async function readCustomerState(context, portal) {
  return callCheckout(context.env, '/internal/section/customer/orders', {
    body: {
      brand_id: portal.brand.brand_id,
      brand_unique_code: portal.brand.brand_unique_code,
      identity: portal.identity,
      email: portal.email,
      telegram_chat_id: portal.telegram_chat_id,
      client_id: portal.brand.client_id,
    },
    request: context.request,
  });
}

export const CUSTOMER_READ_ROUTES = [
  {
    method: 'GET',
    path: '/bootstrap',
    handler: async (context) => {
      const portal = await loadPortalContext(context);
      if (!portal.ok) return portal.response;

      const state = await readCustomerState(context, portal);
      if (!state.ok) {
        return jsonError(state.status || 502, state.error || 'customer_read_failed', 'The customer record could not be read.');
      }

      const orders = Array.isArray(state.data?.orders) ? state.data.orders : [];
      const access = Array.isArray(state.data?.access) ? state.data.access : [];
      const view = customerFeatureView({ siteType: portal.brand.site_type, features: portal.features });
      const ownedCourseIds = new Set(access.map((entry) => String(entry.course_id || '')).filter(Boolean));

      const courseCards = portal.courses
        .filter((row) => row.row_type === 'course')
        .map((course) => ({
          id: String(course.id || ''),
          title: String(course.title || ''),
          cover_url: String(course.cover_url || ''),
          price: Number(course.price) || 0,
          owned: ownedCourseIds.has(String(course.id || '')),
        }));

      const joinLiveClass = {};
      if (view.enabled.includes('join_live_class')) {
        for (const course of courseCards) {
          if (!course.owned) continue;
          joinLiveClass[course.id] = liveClassAccess({
            ownsCourse: true,
            liveClass: liveClassFor(portal.courses, course.id),
          });
        }
      }

      return {
        ok: true,
        brand: portal.brand,
        customer: { identity: portal.identity, email: portal.email, telegram_chat_id: portal.telegram_chat_id },
        site_type: view.site_type,
        buttons: view.buttons,
        hidden_features: view.hidden,
        orders,
        access,
        courses: courseCards,
        join_live_class: joinLiveClass,
        order_moderator: view.enabled.includes('order_moderator'),
        cancel_enabled: view.enabled.includes('cancel_order'),
      };
    },
  },
  {
    method: 'GET',
    path: '/orders',
    handler: async (context) => {
      const portal = await loadPortalContext(context);
      if (!portal.ok) return portal.response;
      const state = await readCustomerState(context, portal);
      if (!state.ok) return jsonError(state.status || 502, state.error || 'customer_read_failed', 'Orders could not be read.');
      return {
        ok: true,
        orders: Array.isArray(state.data?.orders) ? state.data.orders : [],
        access: Array.isArray(state.data?.access) ? state.data.access : [],
      };
    },
  },
  {
    method: 'GET',
    path: '/access',
    handler: async (context) => {
      const portal = await loadPortalContext(context);
      if (!portal.ok) return portal.response;
      const state = await readCustomerState(context, portal);
      if (!state.ok) return jsonError(state.status || 502, state.error || 'customer_read_failed', 'Access could not be read.');
      const access = Array.isArray(state.data?.access) ? state.data.access : [];
      const joinLiveClass = {};
      for (const entry of access) {
        joinLiveClass[String(entry.course_id || '')] = liveClassAccess({
          ownsCourse: true,
          liveClass: liveClassFor(portal.courses, entry.course_id),
        });
      }
      return { ok: true, access, join_live_class: joinLiveClass };
    },
  },
  {
    method: 'GET',
    path: '/features',
    handler: async (context) => {
      const portal = await loadPortalContext(context);
      if (!portal.ok) return portal.response;
      return { ok: true, ...customerFeatureView({ siteType: portal.brand.site_type, features: portal.features }) };
    },
  },
];


export const CUSTOMER_WRITE_ROUTES = [
  {
    method: 'POST',
    path: '/orders',
    handler: async (context) => {
      const portal = await loadPortalContext(context);
      if (!portal.ok) return portal.response;
      const body = context.body || {};
      const items = Array.isArray(body.items) ? body.items.slice(0, 50) : [];
      const result = await callCheckout(context.env, '/internal/section/customer/order', {
        body: {
          brand_id: portal.brand.brand_id,
          brand_unique_code: portal.brand.brand_unique_code,
          client_id: portal.brand.client_id,
          identity: portal.identity,
          email: portal.email,
          telegram_chat_id: portal.telegram_chat_id,
          order: {
            order_id: body.order_id || '',
            invoice_no: body.invoice_no || body.order_id || '',
            product_name: body.product_name || '',
            product_type: body.product_type || '',
            course_id: body.course_id || '',
            amount: body.amount,
            currency: body.currency || portal.brand.currency,
            customer_name: body.customer_name || '',
            customer_phone: body.customer_phone || '',
            customer_address: body.customer_address || '',
            items,
            channel: body.channel || 'portal',
          },
        },
        request: context.request,
      });
      if (!result.ok) {
        return jsonError(result.status || 502, result.error || 'order_create_failed', 'The order could not be created.');
      }
      return {
        ok: true,
        order: result.data?.order || null,
        auto_cancel_at: result.data?.auto_cancel_at || '',
        invoice_synced: result.data?.invoice_synced === true,
      };
    },
  },
  {
    method: 'POST',
    path: '/orders/cancel',
    handler: async (context) => {
      const portal = await loadPortalContext(context);
      if (!portal.ok) return portal.response;
      const orderId = text(context.body?.order_id || context.body?.id, 128);
      if (!orderId) return jsonError(400, 'missing_order_id', 'An order id is required.');
      const result = await callCheckout(context.env, '/internal/section/customer/cancel', {
        body: {
          brand_id: portal.brand.brand_id,
          brand_unique_code: portal.brand.brand_unique_code,
          client_id: portal.brand.client_id,
          identity: portal.identity,
          email: portal.email,
          telegram_chat_id: portal.telegram_chat_id,
          order_id: orderId,
          reason: 'customer_cancelled',
        },
        request: context.request,
      });
      if (!result.ok) {
        return jsonError(result.status || 502, result.error || 'order_cancel_failed', result.data?.message || 'The order could not be cancelled.');
      }
      return {
        ok: true,
        order: result.data?.order || null,
        invoice_synced: result.data?.invoice_synced === true,
        stock_released: result.data?.stock_released === true,
      };
    },
  },
  {
    method: 'POST',
    path: '/access/claim',
    handler: async (context) => {
      const portal = await loadPortalContext(context);
      if (!portal.ok) return portal.response;
      const courseId = text(context.body?.course_id, 120);
      if (!courseId) return jsonError(400, 'missing_course_id', 'A course id is required.');
      const result = await callCheckout(context.env, '/internal/section/customer/claim', {
        body: {
          brand_id: portal.brand.brand_id,
          brand_unique_code: portal.brand.brand_unique_code,
          client_id: portal.brand.client_id,
          identity: portal.identity,
          email: portal.email,
          telegram_chat_id: portal.telegram_chat_id,
          course_id: courseId,
        },
        request: context.request,
      });
      if (!result.ok) {
        return jsonError(result.status || 502, result.error || 'access_claim_failed', 'The course access could not be granted.');
      }
      return { ok: true, access: result.data?.access || null };
    },
  },
];

export default {
  CUSTOMER_READ_ROUTES,
  CUSTOMER_WRITE_ROUTES,
  resolveBrand,
  resolveCustomerIdentity,
};

