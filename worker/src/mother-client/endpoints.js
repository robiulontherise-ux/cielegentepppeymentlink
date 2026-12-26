// Public endpoints the dashboard / Android forwarder use together with the client's own
// `hmac_secret`. They are ordinary public URLs — never secrets, never account tokens.
//
//   ws_url       the signed MFS WebSocket (dashboard JWT + hmac_secret frames)
//   webhook_url  the signed SMS-forwarder backup endpoint (POST, x-sa-signature)
//
// Both can be overridden per deployment with CHECKOUT_WS_URL / SMS_WEBHOOK_URL.

export const DEFAULT_CHECKOUT_WS_URL = 'wss://checkout.socialagent.site/ws/mfs';
export const DEFAULT_SMS_WEBHOOK_URL = 'https://checkout.socialagent.site/api/sms-forwarder';

function pick(value, fallback) {
  const raw = typeof value === 'string' ? value.trim() : '';
  return raw || fallback;
}

export function clientEndpoints(env = {}) {
  return {
    ws_url: pick(env?.CHECKOUT_WS_URL, DEFAULT_CHECKOUT_WS_URL),
    webhook_url: pick(env?.SMS_WEBHOOK_URL, DEFAULT_SMS_WEBHOOK_URL),
  };
}
