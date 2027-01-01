// Professional HTML email + Telegram text builders (pure module, no Cloudflare import).
//
// Used by:
//   - authworker            -> OTP login / sign-up / reset code (mother site + No-Code)
//   - billingworker         -> platform billing activation HTML receipt
//   - checkoutworker        -> customer order notification (physical courier tracking /
//                              digital access link / Report an Issue + Live Audio Call)
//
// Every builder is table-based with inline styles only (Gmail strips <style>/<script>),
// the OTP code lives in a `user-select: all` box, and NO marketing / service list is ever
// included in an OTP email (keeps it out of Spam / Promotions).

const FONT_STACK = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO_STACK = "'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace";

export const COURIER_LABELS = Object.freeze({
  steadfast: 'Steadfast',
  pathao: 'Pathao',
  redx: 'RedX',
  paperfly: 'Paperfly',
  ecourier: 'eCourier',
});

export function escHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function text(value, max = 400) {
  return String(value === null || value === undefined ? '' : value).trim().slice(0, max);
}

function ttlValue(value, fallback = 10) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : fallback;
}

export function courierLabel(provider) {
  const key = String(provider || '').trim().toLowerCase();
  return COURIER_LABELS[key] || text(provider, 40) || 'Courier';
}

// Small reusable card wrapper so every email shares one safe, responsive frame.
function wrapCard({ preheader = '', accent = '#10b981', eyebrow = '', title = '', bodyHtml = '', footerHtml = '' }) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><meta name="color-scheme" content="light" /><title>${escHtml(title)}</title></head>
<body style="margin:0;padding:0;background:#f2f4f7;-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;color:transparent;">${escHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f2f4f7;">
<tr><td align="center" style="padding:28px 14px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:460px;background:#ffffff;border:1px solid #e4e7ec;border-radius:16px;">
<tr><td style="padding:22px 24px 0 24px;font-family:${FONT_STACK};">
<div style="font-size:11px;line-height:16px;letter-spacing:1.4px;text-transform:uppercase;font-weight:700;color:${accent};">${escHtml(eyebrow)}</div>
<div style="padding-top:8px;font-size:19px;line-height:26px;font-weight:700;color:#101828;">${escHtml(title)}</div>
</td></tr>
<tr><td style="padding:14px 24px 0 24px;font-family:${FONT_STACK};">${bodyHtml}</td></tr>
<tr><td style="padding:16px 24px 22px 24px;font-family:${FONT_STACK};font-size:11px;line-height:16px;color:#98a2b3;border-top:1px solid #f2f4f7;">${footerHtml}</td></tr>
</table>
</td></tr>
</table>
</body></html>`;
}

// ---------- 1) OTP login / sign-up / reset code ----------

const OTP_COPY = {
  signup: {
    subject: (brand, host) => `${brand} (${host}) sign-up code`,
    title: (brand, host) => `Confirm your email for ${brand} (${host})`,
    lead: (brand, host, ttl) => `Use the code below to finish creating your ${host} account${brand && brand !== host ? ` for ${brand}` : ''}. It expires in ${ttl} minutes.`,
    eyebrow: 'Sign Up',
  },
  reset: {
    subject: (brand, host) => `${brand} (${host}) password reset code`,
    title: (brand, host) => `Reset your ${brand} (${host}) password`,
    lead: (brand, host, ttl) => `Use the code below to choose a new password. It expires in ${ttl} minutes.`,
    eyebrow: 'Password Reset',
  },
  signin: {
    subject: (brand, host) => `${brand} (${host}) login code`,
    title: (brand, host) => `Login code for ${brand} (${host})`,
    lead: (brand, host, ttl) => `Use the code below to sign in. It expires in ${ttl} minutes.`,
    eyebrow: 'Login',
  },
};

// `motherSite: true` -> brand "Social Agent", host "socialagent.site".
// No-Code -> pass the client's Brand Name + Hostname.
export function buildOtpLoginEmail({
  code,
  hostname = 'socialagent.site',
  brandName = '',
  brandCode = '',
  ttlMinutes = 10,
  intent = 'signin',
  motherSite = false,
} = {}) {
  const host = text(hostname, 253) || 'socialagent.site';
  const brand = text(brandName, 80) || (motherSite ? 'Social Agent' : host);
  const ttl = ttlValue(ttlMinutes, 10);
  const digits = text(code, 12);
  const copy = OTP_COPY[intent] || OTP_COPY.signin;
  const brandCodeText = text(brandCode, 40);

  const subject = copy.subject(brand, host);
  const preheader = `Your ${brand} verification code is ${digits}. It expires in ${ttl} minutes.`;

  const bodyHtml = `
<div style="font-size:13px;line-height:20px;color:#475467;">${escHtml(copy.lead(brand, host, ttl))}</div>
<div style="padding-top:16px;background:#f9fafb;border:1px solid #d0d5dd;border-radius:12px;padding:18px 10px;text-align:center;">
<div style="font-family:${MONO_STACK};font-size:32px;line-height:38px;font-weight:700;letter-spacing:6px;color:#101828;-webkit-user-select:all;user-select:all;">${escHtml(digits)}</div>
</div>
<div style="padding-top:10px;font-size:12px;line-height:18px;color:#667085;text-align:center;">Tap and hold the code above, then choose <strong style="color:#344054;">Copy</strong>.</div>
<div style="padding-top:16px;font-size:12px;line-height:18px;color:#667085;">
If you did not request this code, you can safely ignore this email.<br />Never share this code with anyone — we will never ask you for it.
</div>`;

  const footerHtml = `Sent by ${escHtml(brand)} for ${escHtml(host)}${brandCodeText ? ` · Brand ${escHtml(brandCodeText)}` : ''}. This code is valid for ${ttl} minutes and can be used once.`;

  const html = wrapCard({ preheader, eyebrow: copy.eyebrow, title: copy.title(brand, host), bodyHtml, footerHtml });

  const plain = [
    copy.title(brand, host),
    '',
    `Your 6-digit verification code is: ${digits}`,
    '',
    copy.lead(brand, host, ttl),
    'Tap and hold the code to copy it (email apps block one-tap copy buttons).',
    '',
    'If you did not request this code, you can safely ignore this email.',
    'Never share this code with anyone — we will never ask you for it.',
  ].join('\n');

  return { subject, html, text: plain };
}


// ---------- 2) Platform billing activation receipt ----------

function money(value, currency = 'BDT') {
  const amount = Number(value);
  const shown = Number.isFinite(amount) ? (Math.round(amount * 100) / 100).toLocaleString('en-US') : '0';
  return `${shown} ${text(currency, 8) || 'BDT'}`;
}

function serviceList(services) {
  const list = Array.isArray(services) ? services : [];
  return list
    .map((entry) => {
      if (typeof entry === 'string') return { name: entry, expires_at: '', period_days: 0 };
      return {
        name: text(entry?.name || entry?.service_id || entry?.id, 120),
        expires_at: text(entry?.expires_at, 40),
        period_days: Number(entry?.period_days) || 0,
      };
    })
    .filter((entry) => entry.name);
}

export function buildBillingActivationEmail({
  brandName = 'Social Agent',
  hostname = 'socialagent.site',
  services = [],
  invoiceId = '',
  amount = 0,
  currency = 'BDT',
  periodDays = 30,
  dashboardUrl = 'https://socialagent.site/dashboard',
} = {}) {
  const brand = text(brandName, 80) || 'Social Agent';
  const host = text(hostname, 253) || 'socialagent.site';
  const invoice = text(invoiceId, 80);
  const list = serviceList(services);
  const days = Number(periodDays) || 30;
  const subject = `Payment received — ${list.length ? list.map((s) => s.name).join(', ') : 'your service'} is now active`;

  const rows = list.length
    ? list.map((entry) => `<tr><td style="padding:6px 0;font-size:13px;color:#344054;">${escHtml(entry.name)}</td><td style="padding:6px 0;font-size:13px;color:#667085;text-align:right;">${entry.expires_at ? `until ${escHtml(entry.expires_at.slice(0, 10))}` : `${entry.period_days || days} days`}</td></tr>`).join('')
    : `<tr><td style="padding:6px 0;font-size:13px;color:#344054;">Service active</td><td style="padding:6px 0;font-size:13px;color:#667085;text-align:right;">${days} days</td></tr>`;

  const bodyHtml = `
<div style="font-size:13px;line-height:20px;color:#475467;">Thank you! Your payment is verified and the service below is now active.</div>
<div style="margin-top:14px;border:1px solid #e4e7ec;border-radius:12px;padding:14px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr><td style="padding:0 0 8px 0;font-size:11px;letter-spacing:1px;text-transform:uppercase;color:#98a2b3;">Invoice ${escHtml(invoice || '—')}</td><td style="padding:0 0 8px 0;font-size:13px;font-weight:700;color:#101828;text-align:right;">${escHtml(money(amount, currency))}</td></tr>
${rows}
</table>
</div>
<div style="padding-top:18px;text-align:center;">
<a href="${escHtml(dashboardUrl)}" style="display:inline-block;background:#10b981;color:#ffffff;font-weight:700;font-size:14px;text-decoration:none;padding:12px 22px;border-radius:10px;">Open dashboard</a>
</div>
<div style="padding-top:16px;font-size:12px;line-height:18px;color:#667085;">Thank you for choosing ${escHtml(brand)}. You can activate your other services anytime from the dashboard — each one is billed separately.</div>`;

  const footerHtml = `Receipt from ${escHtml(brand)} · ${escHtml(host)} · Invoice ${escHtml(invoice || '—')}`;
  const html = wrapCard({ preheader: `Invoice ${invoice} paid — service active`, eyebrow: 'Payment Receipt', title: `${brand} service activated`, bodyHtml, footerHtml });

  const plain = [
    `${brand} — payment received, service active`,
    `Invoice: ${invoice || '—'}`,
    `Amount: ${money(amount, currency)}`,
    `Services: ${list.length ? list.map((s) => s.name).join(', ') : 'Service active'}`,
    `Period: ${days} days`,
    `Dashboard: ${dashboardUrl}`,
    '',
    `Thank you for choosing ${brand}. You can activate other services from the dashboard.`,
  ].join('\n');

  return { subject, html, text: plain };
}

export function buildBillingActivationTelegram({
  brandName = 'Social Agent',
  services = [],
  invoiceId = '',
  amount = 0,
  currency = 'BDT',
  periodDays = 30,
  dashboardUrl = 'https://socialagent.site/dashboard',
} = {}) {
  const list = serviceList(services);
  return [
    `${brandName} — payment received ✅`,
    `Invoice: ${text(invoiceId, 80) || '—'}`,
    `Amount: ${money(amount, currency)}`,
    `Service: ${list.length ? list.map((s) => s.name).join(', ') : 'Active'}`,
    `Period: ${Number(periodDays) || 30} days`,
    `Dashboard: ${text(dashboardUrl, 200)}`,
  ].join('\n');
}


// ---------- 3) Customer order notification ----------

export const PHYSICAL_PRODUCT_TYPES = Object.freeze(['physical', 'full_cod', 'partial_cod', 'prepaid', 'physical_cod', 'physical_advance', 'physical_full_payment', 'just_form']);
export const DIGITAL_PRODUCT_TYPES = Object.freeze(['digital', 'digital_product', 'course', 'edtech', 'membership', 'download']);

export function isPhysicalProduct(productType) {
  return PHYSICAL_PRODUCT_TYPES.includes(String(productType || '').trim().toLowerCase());
}

export function isDigitalProduct(productType) {
  return DIGITAL_PRODUCT_TYPES.includes(String(productType || '').trim().toLowerCase());
}

export function buildOrderNotificationEmail({
  brandName = '',
  hostname = '',
  invoiceId = '',
  orderSummary = '',
  productType = '',
  courier = null,
  digitalAccessUrl = '',
  reportUrl = '',
  callUrl = '',
  totalAmount = 0,
  currency = 'BDT',
} = {}) {
  const brand = text(brandName, 80) || text(hostname, 253) || 'Our store';
  const host = text(hostname, 253);
  const invoice = text(invoiceId, 80);
  const subject = `Your order ${invoice || ''} at ${brand} — thank you!`.replace(/\s+—/, ' —');

  const summary = text(orderSummary, 600);
  const summaryHtml = summary
    ? `<div style="padding-top:10px;font-size:13px;line-height:20px;color:#475467;white-space:pre-line;">${escHtml(summary)}</div>`
    : '';

  let fulfilmentHtml = '';
  if (isPhysicalProduct(productType) && courier && (courier.tracking_code || courier.consignment_id)) {
    const provider = courierLabel(courier.provider);
    const tracking = text(courier.tracking_code || courier.consignment_id, 120);
    const trackingLink = courier.tracking_url
      ? `<a href="${escHtml(courier.tracking_url)}" style="color:#10b981;font-weight:700;text-decoration:none;">Track parcel</a>`
      : '';
    fulfilmentHtml = `
<div style="margin-top:14px;border:1px solid #e4e7ec;border-radius:12px;padding:14px 16px;">
<div style="font-size:11px;letter-spacing:1px;text-transform:uppercase;color:#98a2b3;">Courier</div>
<div style="padding-top:6px;font-size:14px;color:#101828;font-weight:700;">${escHtml(provider)}</div>
<div style="padding-top:4px;font-size:13px;color:#475467;">Tracking / Consignment ID: <strong style="color:#101828;">${escHtml(tracking)}</strong> ${trackingLink}</div>
</div>`;
  } else if (isDigitalProduct(productType) && digitalAccessUrl) {
    fulfilmentHtml = `
<div style="margin-top:14px;border:1px solid #e4e7ec;border-radius:12px;padding:14px 16px;text-align:center;">
<div style="font-size:11px;letter-spacing:1px;text-transform:uppercase;color:#98a2b3;">Digital access</div>
<a href="${escHtml(digitalAccessUrl)}" style="display:inline-block;margin-top:8px;background:#101828;color:#ffffff;font-weight:700;font-size:13px;text-decoration:none;padding:10px 18px;border-radius:9px;">Open your product</a>
</div>`;
  }

  const actionButtons = [];
  if (reportUrl) actionButtons.push(`<a href="${escHtml(reportUrl)}" style="display:inline-block;background:#f04438;color:#ffffff;font-weight:700;font-size:13px;text-decoration:none;padding:11px 18px;border-radius:9px;">Report an Issue</a>`);
  if (callUrl) actionButtons.push(`<a href="${escHtml(callUrl)}" style="display:inline-block;background:#1570ef;color:#ffffff;font-weight:700;font-size:13px;text-decoration:none;padding:11px 18px;border-radius:9px;margin-left:8px;">Live Audio Call</a>`);

  const bodyHtml = `
<div style="font-size:13px;line-height:20px;color:#475467;">Thank you for your order${host ? ` at ${escHtml(brand)} (${escHtml(host)})` : ''}. Your Invoice ID is <strong style="color:#101828;">${escHtml(invoice || '—')}</strong>${Number(totalAmount) > 0 ? ` · ${escHtml(money(totalAmount, currency))}` : ''}.</div>
${summaryHtml}
${fulfilmentHtml}
${actionButtons.length ? `<div style="padding-top:18px;text-align:center;">${actionButtons.join('')}</div>` : ''}
<div style="padding-top:16px;font-size:12px;line-height:18px;color:#667085;">Had a problem with this order? Tap <strong>Report an Issue</strong>. Once your report is verified, the same page unlocks a <strong>Live Audio Call</strong> with our support team.</div>`;

  const footerHtml = `Sent by ${escHtml(brand)}${host ? ` · ${escHtml(host)}` : ''} · Invoice ${escHtml(invoice || '—')}`;
  const html = wrapCard({ preheader: `Order ${invoice} confirmed at ${brand}`, accent: '#1570ef', eyebrow: 'Order confirmed', title: `Thanks for your order, ${brand}!`, bodyHtml, footerHtml });

  const plain = [
    `Thank you for your order at ${brand}${host ? ` (${host})` : ''}.`,
    `Invoice ID: ${invoice || '—'}`,
    summary ? `Order summary: ${summary}` : '',
    isPhysicalProduct(productType) && courier && (courier.tracking_code || courier.consignment_id)
      ? `Courier: ${courierLabel(courier.provider)} · Tracking/Consignment: ${courier.tracking_code || courier.consignment_id}${courier.tracking_url ? ` (${courier.tracking_url})` : ''}`
      : '',
    isDigitalProduct(productType) && digitalAccessUrl ? `Digital access: ${digitalAccessUrl}` : '',
    reportUrl ? `Report an issue: ${reportUrl}` : '',
    callUrl ? `Live audio call (after a verified report): ${callUrl}` : '',
  ].filter(Boolean).join('\n');

  return { subject, html, text: plain };
}


export function buildOrderNotificationTelegram({
  brandName = '',
  hostname = '',
  invoiceId = '',
  orderSummary = '',
  productType = '',
  courier = null,
  digitalAccessUrl = '',
  reportUrl = '',
  callUrl = '',
} = {}) {
  const brand = text(brandName, 80) || text(hostname, 253) || 'Store';
  const lines = [
    `🛒 New order at ${brand}${hostname ? ` (${text(hostname, 253)})` : ''}`,
    `Invoice: ${text(invoiceId, 80) || '—'}`,
  ];
  if (text(orderSummary, 400)) lines.push(`Summary: ${text(orderSummary, 400)}`);
  if (isPhysicalProduct(productType) && courier && (courier.tracking_code || courier.consignment_id)) {
    lines.push(`Courier: ${courierLabel(courier.provider)}`);
    lines.push(`Tracking/Consignment: ${text(courier.tracking_code || courier.consignment_id, 120)}`);
    if (courier.tracking_url) lines.push(`Track: ${text(courier.tracking_url, 200)}`);
  }
  if (isDigitalProduct(productType) && digitalAccessUrl) lines.push(`Digital access: ${text(digitalAccessUrl, 200)}`);
  if (reportUrl) lines.push(`Report an issue: ${text(reportUrl, 200)}`);
  if (callUrl) lines.push(`Live audio call: ${text(callUrl, 200)}`);
  return lines.join('\n');
}

export default {
  escHtml,
  courierLabel,
  COURIER_LABELS,
  buildOtpLoginEmail,
  buildBillingActivationEmail,
  buildBillingActivationTelegram,
  buildOrderNotificationEmail,
  buildOrderNotificationTelegram,
  isPhysicalProduct,
  isDigitalProduct,
  PHYSICAL_PRODUCT_TYPES,
  DIGITAL_PRODUCT_TYPES,
};

