// HTML rendering for checkoutworker (3-step refresh-safe checkout).
//
// Every dynamic value goes through escapeHtml() or serializeJsonForScript(); the
// machine-readable context is embedded as escaped JSON in
// `<script type="application/json" id="sa-checkout-data">`.
//
// The page never calls the API on "Continue": invoice + brand(badge_enabled) +
// active_gateways are embedded on the first load, and `history.replaceState` only
// flips `?step=gateways` so F5 on any step keeps the view.

import { escapeHtml, serializeJsonForScript } from './html.js';
import { GATEWAY_CATEGORY_LABELS } from '../../shared/brandStore.js';
import {
  DELIVERY_ZONE_LABELS,
  DELIVERY_ZONES,
  DEFAULT_DELIVERY_FEES,
  PRODUCT_CATEGORY_LABELS,
  PRODUCT_TYPE_LABELS,
  isDigitalOrder,
} from './product.js';
import { INVOICE_PDF_SCRIPT } from '../../shared/invoicePdfScript.js';
import { buildReportUrl, normalizeSuccessPage } from '../../shared/successPage.js';
import { getLocalGatewayMeta, getLocalGatewaySvgMarkup } from '../../shared/localGatewayMarks.js';

const SEAL_GREEN = '#10b981';

function sealPath(cx = 32, cy = 32, outer = 30, inner = 25.5, lobes = 12) {
  const points = [];
  const steps = lobes * 2;
  for (let index = 0; index < steps; index += 1) {
    const angle = (Math.PI * 2 * index) / steps - Math.PI / 2;
    const radius = index % 2 === 0 ? outer : inner;
    points.push([cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)]);
  }
  let path = `M${points[0][0].toFixed(2)} ${points[0][1].toFixed(2)}`;
  for (let index = 1; index <= points.length; index += 1) {
    const current = points[index % points.length];
    const next = points[(index + 1) % points.length];
    const midX = (current[0] + next[0]) / 2;
    const midY = (current[1] + next[1]) / 2;
    path += ` Q${current[0].toFixed(2)} ${current[1].toFixed(2)} ${midX.toFixed(2)} ${midY.toFixed(2)}`;
  }
  return `${path} Z`;
}

const SEAL_PATH = sealPath();

// Green scalloped (Facebook-verified style) seal with a white tick.
export function renderSeal(badgeEnabled) {
  if (!badgeEnabled) return '';
  return `<div class="sa-seal" role="img" aria-label="Secured by Social Agent">
        <svg viewBox="0 0 64 64" width="46" height="46" aria-hidden="true" focusable="false">
          <path d="${SEAL_PATH}" fill="${SEAL_GREEN}"></path>
          <path d="M19 33.5 L27.5 42 L45 23.5" fill="none" stroke="#ffffff" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"></path>
        </svg>
        <span class="sa-seal-label">Secured by Social Agent</span>
      </div>`;
}

const STYLES = `
      :root { color-scheme: light dark; --sa-bg:#0b1120; --sa-card:#111c33; --sa-text:#e2e8f0; --sa-muted:#94a3b8;
        --sa-accent:${SEAL_GREEN}; --sa-border:#1e293b; }
      * { box-sizing: border-box; }
      body { margin:0; min-height:100vh; padding:1.25rem; display:flex; align-items:center; justify-content:center;
        font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background:var(--sa-bg); color:var(--sa-text); }
      main { position:relative; width:100%; max-width:34rem; background:var(--sa-card); border:1px solid var(--sa-border);
        border-radius:1rem; padding:1.5rem; }
      h1 { font-size:1.2rem; margin:0 0 .35rem; padding-right:9rem; }
      h2 { font-size:1rem; margin:1.25rem 0 .5rem; }
      h3 { font-size:.85rem; margin:1rem 0 .5rem; color:var(--sa-muted); text-transform:uppercase; letter-spacing:.05em; }
      p { margin:0; color:var(--sa-muted); line-height:1.6; }
      .steps { display:flex; gap:.4rem; flex-wrap:wrap; font-size:.7rem; letter-spacing:.04em; text-transform:uppercase;
        color:var(--sa-muted); margin-bottom:1rem; }
      .steps span { border:1px solid var(--sa-border); border-radius:999px; padding:.15rem .55rem; }
      .steps span[data-active="1"] { color:#052e1b; background:var(--sa-accent); border-color:var(--sa-accent); font-weight:700; }
      .amount { margin:1rem 0; font-size:1.6rem; font-weight:800; letter-spacing:-.02em; }
      dl { display:grid; grid-template-columns:auto 1fr; gap:.4rem .9rem; margin:1rem 0 0; font-size:.9rem; }
      dt { color:var(--sa-muted); }
      dd { margin:0; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; word-break:break-all; }
      label { display:block; font-size:.8rem; color:var(--sa-muted); margin:.75rem 0 .25rem; }
      input, textarea, select { width:100%; background:#0a0f1c; color:var(--sa-text); border:1px solid var(--sa-border);
        border-radius:.6rem; padding:.6rem .7rem; font:inherit; }
      textarea { min-height:4.5rem; resize:vertical; }
      button { font:inherit; cursor:pointer; border-radius:.7rem; border:1px solid var(--sa-border); background:#16233d;
        color:var(--sa-text); padding:.7rem 1rem; font-weight:600; }
      button.primary { width:100%; margin-top:1rem; background:var(--sa-accent); color:#04140c; border-color:var(--sa-accent); }
      button:disabled { opacity:.5; cursor:not-allowed; }
      .actions { display:flex; gap:.6rem; margin-top:1.1rem; }
      .actions button { flex:1; }
      .sa-seal { position:absolute; top:.9rem; right:.9rem; display:flex; align-items:center; gap:.35rem; max-width:10.5rem; }
      .sa-seal-label { font-size:.62rem; line-height:1.15; font-weight:700; color:${SEAL_GREEN}; text-align:right; }
      .gw-group { margin-top:.75rem; }
      .gw-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(7.5rem,1fr)); gap:.5rem; }
      .gw-grid-local { grid-template-columns:repeat(auto-fill,minmax(12rem,1fr)); }
      .gw { display:flex; align-items:center; gap:.5rem; padding:.55rem .6rem; text-align:left; }
      .gw-local { flex-direction:column; align-items:stretch; gap:.5rem; padding:.7rem .75rem; text-align:center; background:#0f172a; }
      .gw-local:hover:not(:disabled) { border-color:var(--sa-accent); }
      .gw-logo-badge { display:inline-flex; align-items:center; justify-content:center; width:100%; height:44px; padding:5px 10px; border-radius:10px; background:#fff; box-shadow:0 1px 2px rgba(0,0,0,.18); }
      .gw-logo-badge .gw-svg { display:block; height:100%; width:auto; max-width:100%; }
      .gw-pay-label { font-size:.82rem; font-weight:700; color:var(--sa-text); }
      .gw img { width:26px; height:26px; object-fit:contain; border-radius:4px; background:#fff; }
      .gw-badge { display:inline-flex; align-items:center; justify-content:center; width:28px; height:26px; border-radius:5px; font-size:.62rem; font-weight:800; background:rgba(16,185,129,.16); color:var(--sa-accent); border:1px solid rgba(16,185,129,.32); flex-shrink:0; }
      .gw span { font-size:.78rem; font-weight:600; }
      .gw[data-offline="1"] { opacity:.45; }
      .pill { display:inline-block; font-size:.62rem; padding:.1rem .45rem; border-radius:999px; background:rgba(16,185,129,.15);
        color:var(--sa-accent); text-transform:uppercase; letter-spacing:.04em; }
      .pill.off { background:rgba(148,163,184,.15); color:var(--sa-muted); }
      .error { margin-top:.8rem; color:#fca5a5; font-size:.82rem; }
      .links { margin-top:1rem; font-size:.78rem; }
      .links a { color:var(--sa-accent); }
      .report-panel { margin-top:.8rem; padding:.75rem; border:1px dashed var(--sa-border); border-radius:.6rem; font-size:.8rem; }
      .report-form textarea { min-height:4rem; }
      .report-form input[type="file"] { padding:.45rem; font-size:.78rem; }
      .report-result { margin-top:.7rem; font-size:.8rem; line-height:1.6; }
      .report-result.ok { color:var(--sa-accent); }
      .report-result.err { color:#fca5a5; }
      .live-call-btn { display:block; margin-top:.7rem; text-align:center; text-decoration:none;
        background:#0e7490; color:#ecfeff; border:1px solid #0891b2; border-radius:.7rem; padding:.7rem 1rem; font-weight:700; }
      .guide-row { display:flex; gap:.4rem; flex-wrap:wrap; margin-top:.6rem; }
      .guide-row button { padding:.45rem .7rem; font-size:.76rem; }
      .guide-box { margin-top:.55rem; padding:.7rem .8rem; border:1px solid var(--sa-border); border-radius:.6rem;
        font-size:.8rem; line-height:1.65; color:var(--sa-text); background:rgba(8,145,178,.08); }
      .guide-box strong { display:block; margin-bottom:.25rem; color:var(--sa-accent); }
      .paid-badge { display:flex; align-items:center; gap:.6rem; margin:1rem 0; font-size:1.1rem; font-weight:800; color:var(--sa-accent); }
      .complete-badge { font-size:.68rem; letter-spacing:.06em; text-transform:uppercase; background:rgba(16,185,129,.16);
        border:1px solid var(--sa-accent); border-radius:999px; padding:.12rem .5rem; }
      .breakdown { margin:1rem 0; border:1px solid var(--sa-border); border-radius:.7rem; padding:.65rem .8rem; font-size:.88rem; }
      .breakdown-row { display:flex; justify-content:space-between; gap:1rem; padding:.18rem 0; color:var(--sa-muted); }
      .breakdown-row strong { color:var(--sa-text); }
      .breakdown-row.now strong { color:var(--sa-accent); }
      .breakdown-row.cod strong { color:#fbbf24; }
      .zone-box, .coupon-box { margin-top:.8rem; display:flex; gap:.5rem; align-items:flex-end; flex-wrap:wrap; }
      .zone-box select, .coupon-box input { flex:1; min-width:9rem; }
      .cancel-line { margin-top:.7rem; font-size:.78rem; color:var(--sa-muted); }
      .cancel-line button { padding:.45rem .8rem; font-size:.78rem; }
      .pdf-btn { display:inline-block; margin-top:.9rem; text-decoration:none; }
      .order-items { margin:1rem 0; border:1px solid var(--sa-border); border-radius:.75rem; padding:.55rem .7rem; background:rgba(15,23,42,.55); }
      .order-items-title { font-size:.75rem; font-weight:700; text-transform:uppercase; letter-spacing:.05em; color:var(--sa-muted); margin-bottom:.45rem; }
      .order-item-row { display:flex; gap:.65rem; align-items:center; padding:.45rem 0; border-top:1px solid rgba(148,163,184,.12); }
      .order-item-row:first-of-type { border-top:0; }
      .order-item-thumb { width:46px; height:46px; object-fit:cover; border-radius:.5rem; border:1px solid var(--sa-border); flex-shrink:0; background:#0a0f1c; }
      .order-item-meta { flex:1; min-width:0; }
      .order-item-name { font-size:.86rem; font-weight:700; color:var(--sa-text); }
      .order-item-sub { font-size:.75rem; color:var(--sa-muted); }
      .order-item-price { font-size:.84rem; font-weight:700; color:var(--sa-text); white-space:nowrap; }
      .courier-slip { margin-top:1.1rem; padding:.9rem; border:1px dashed var(--sa-border); border-radius:.75rem; background:rgba(15,23,42,.35); }
      .courier-slip h2 { margin:0 0 .5rem; font-size:.9rem; text-transform:uppercase; letter-spacing:.05em; }
      .slip-cod { margin-top:.55rem; padding:.45rem .65rem; border-radius:.5rem; font-weight:800; font-size:.92rem; background:rgba(251,191,36,.12); color:#fbbf24; }
      .slip-cod.prepaid { background:rgba(16,185,129,.12); color:#10b981; }
      .sp-card { --sp-accent:${SEAL_GREEN}; --sp-text:#e2e8f0; }
      .sp-brand { display:flex; align-items:center; gap:.55rem; margin-bottom:.65rem; font-size:.86rem; font-weight:700; color:var(--sp-text); }
      .sp-brand img { width:30px; height:30px; object-fit:cover; border-radius:.45rem; border:1px solid var(--sa-border); background:#fff; }
      .sp-heading { color:var(--sp-accent); }
      .sp-message { color:var(--sp-text); margin:.45rem 0 .9rem; font-size:.92rem; line-height:1.55; }
      .sp-bold { font-weight:700; }
      .sp-btn-primary { background:var(--sp-accent) !important; border-color:var(--sp-accent) !important; color:#04140c !important; }
      .btn-report { display:inline-flex; align-items:center; justify-content:center; flex:1; text-decoration:none;
        border-radius:.7rem; border:1px solid var(--sa-border); background:#16233d; color:var(--sa-text); padding:.7rem 1rem; font-weight:600; font-size:.9rem; }
      .btn-report:hover { border-color:var(--sa-accent); }
      .report-footer-link { color:var(--sa-accent); text-decoration:underline; margin-left:.4rem; }
      @keyframes sp-fade { from { opacity:0; } to { opacity:1; } }
      @keyframes sp-slide { from { opacity:0; transform:translateY(14px); } to { opacity:1; transform:translateY(0); } }
      @keyframes sp-celebrate { 0% { opacity:0; transform:scale(.94); } 65% { opacity:1; transform:scale(1.02); } 100% { opacity:1; transform:scale(1); } }
      .sp-anim-fade { animation:sp-fade .45s ease both; }
      .sp-anim-slide { animation:sp-slide .45s ease-out both; }
      .sp-anim-celebrate { animation:sp-celebrate .55s ease-out both; }
      @media (prefers-reduced-motion: reduce) {
        .sp-anim-fade, .sp-anim-slide, .sp-anim-celebrate { animation:none !important; }
      }
      @media print {
        body { background:#fff; color:#000; padding:0; display:block; }
        main { border:0; background:#fff; color:#000; max-width:none; padding:.5rem; }
        .steps, #sa-pdf, #sa-print-slip, .btn-report, footer, .links { display:none !important; }
        .courier-slip, .order-items, .breakdown { border-color:#cbd5e1; background:#fff; color:#000; }
        .order-item-name, .order-item-price, .breakdown-row strong { color:#000; }
        .order-item-sub, p, dt { color:#334155; }
      }
      .mfs-form { display:grid; gap:.55rem; margin-top:.65rem; }
      .mfs-form label { font-size:.76rem; color:var(--sa-muted); display:block; margin-bottom:.2rem; }
      .mfs-form input { width:100%; border:1px solid var(--sa-line); border-radius:10px; background:rgba(2,6,23,.65); color:var(--sa-text); padding:.62rem .75rem; font-size:.9rem; outline:none; }
      .mfs-form input:focus { border-color:var(--sa-accent); }
      .mfs-timer { display:inline-block; padding:.18rem .55rem; border-radius:999px; background:rgba(59,130,246,.16); border:1px solid rgba(59,130,246,.4); color:#93c5fd; font-size:.76rem; font-weight:700; font-variant-numeric:tabular-nums; }
      .mfs-timer.expired { background:rgba(244,63,94,.16); border-color:rgba(244,63,94,.4); color:#fda4af; }
      .mfs-msg { font-size:.82rem; margin:.4rem 0 0; padding:.5rem .65rem; border-radius:9px; border:1px solid var(--sa-line); background:rgba(15,23,42,.7); color:var(--sa-text); }
      .mfs-msg.err { border-color:rgba(244,63,94,.45); background:rgba(136,19,55,.22); color:#fecdd3; }
      .mfs-msg.ok { border-color:rgba(16,185,129,.45); background:rgba(6,78,59,.25); color:#a7f3d0; }
      .bqr-card { margin-top:.9rem; padding:.9rem; border:1px solid var(--sa-line); border-radius:12px; background:rgba(2,6,23,.48); }
      .bqr-card h3 { margin:0 0 .35rem; font-size:.92rem; color:var(--sa-text); display:flex; align-items:center; justify-content:space-between; gap:.5rem; flex-wrap:wrap; }
      .bqr-qr-wrap { margin-top:.7rem; text-align:center; padding:.75rem; border-radius:12px; background:#fff; max-width:260px; margin-left:auto; margin-right:auto; }
      .bqr-qr-wrap img { display:block; width:100%; max-width:230px; height:auto; margin:0 auto; border-radius:8px; }
      .bqr-actions { display:flex; flex-wrap:wrap; gap:.5rem; justify-content:center; margin-top:.65rem; }
      .bqr-hint { font-size:.8rem; color:var(--sa-muted); margin:.55rem 0 0; line-height:1.45; }
      .bqr-backup { margin-top:.75rem; padding-top:.7rem; border-top:1px dashed var(--sa-line); }
      footer { margin-top:1.1rem; font-size:.7rem; color:var(--sa-muted); }
      [hidden] { display:none !important; }
`;

export function pageShell({ title, body, data }) {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
    <meta name="referrer" content="strict-origin-when-cross-origin" />
    <title>${escapeHtml(title)}</title>
    <style>${STYLES}</style>
  </head>
  <body data-step="${escapeHtml(data?.initial_step || 'summary')}">
    ${body}
    <script type="application/json" id="sa-checkout-data">${serializeJsonForScript(data || {})}</script>
  </body>
</html>
`;
}

export function renderErrorPage(status, title, message) {
  const body = `<main>
      <h1 style="padding-right:0">${escapeHtml(title)}</h1>
      <p>${escapeHtml(message)}</p>
      <footer>Error ${escapeHtml(String(status))} — Social Agent checkout</footer>
    </main>`;
  return pageShell({ title, body, data: { error: title, status } });
}

function stepBar(active) {
  const steps = ['1 Info', '2 Summary', '3 Payment'];
  return `<div class="steps">${steps
    .map((label, index) => `<span data-active="${index + 1 === active ? '1' : '0'}">${escapeHtml(label)}</span>`)
    .join('')}</div>`;
}

function money(currency, amount) {
  const value = Number(amount);
  const text = Number.isFinite(value) ? value.toFixed(2).replace(/\.00$/, '') : '0';
  return `${escapeHtml(String(currency || ''))} ${escapeHtml(text)}`.trim();
}

// Clean, server-computed breakdown: product price / delivery fee (hidden for
// digital) / coupon discount / Payable Now / Due on Delivery.
function breakdownLines(publicData) {
  if (Array.isArray(publicData.breakdown_lines) && publicData.breakdown_lines.length) {
    return publicData.breakdown_lines;
  }
  const lines = [{ key: 'product_price', label: 'Product price', amount: Number(publicData.product_price) || 0 }];
  if (!publicData.delivery_hidden) {
    lines.push({ key: 'delivery_fee', label: 'Delivery fee', amount: Number(publicData.delivery_fee) || 0 });
  }
  if (Number(publicData.coupon_discount) > 0) {
    lines.push({ key: 'coupon_discount', label: `Coupon ${publicData.coupon_code || ''}`.trim(), amount: -Number(publicData.coupon_discount) });
  }
  lines.push({ key: 'payable_now', label: 'Payable now', amount: Number(publicData.payable_amount) || 0 });
  if (Number(publicData.cod_due) > 0) {
    lines.push({ key: 'due_on_delivery', label: 'Due on delivery (COD)', amount: Number(publicData.cod_due) });
  }
  return lines;
}

function renderBreakdown(publicData) {
  const rows = breakdownLines(publicData).map((line) => {
    const cls = line.key === 'payable_now' ? ' now' : (line.key === 'due_on_delivery' ? ' cod' : '');
    return `<div class="breakdown-row${cls}"><span>${escapeHtml(line.label)}</span><strong>${money(publicData.currency, line.amount)}</strong></div>`;
  }).join('');
  return `<div class="breakdown" id="sa-breakdown">${rows}</div>`;
}

function safeHttpsImg(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' ? parsed.toString() : '';
  } catch {
    return '';
  }
}

function renderOrderItems(items, currency) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return '';
  const rows = list.map((item) => {
    const img = safeHttpsImg(item?.image_url);
    const label = String(item?.variant_label || item?.label || item?.name || item?.variant_id || 'Item');
    const size = String(item?.size || '').trim();
    const qty = Math.max(1, Math.trunc(Number(item?.qty ?? 1) || 1));
    const unitPrice = Number(item?.unit_price ?? item?.price) || 0;
    const lineTotal = Number(item?.line_total ?? unitPrice * qty) || 0;
    return `<div class="order-item-row">
      ${img ? `<img class="order-item-thumb" src="${escapeHtml(img)}" alt="${escapeHtml(label)}" loading="lazy" />` : ''}
      <div class="order-item-meta">
        <div class="order-item-name">${escapeHtml(label)}${size ? ` · Size ${escapeHtml(size)}` : ''}</div>
        <div class="order-item-sub">Qty: ${qty} × ${money(currency, unitPrice)}</div>
      </div>
      <div class="order-item-price">${money(currency, lineTotal)}</div>
    </div>`;
  }).join('');
  return `<div class="order-items" id="sa-order-items"><div class="order-items-title">Selected items (${list.length})</div>${rows}</div>`;
}

function assetUrl(base, path) {
  const clean = String(path || '');
  if (!clean) return '';
  if (/^https?:\/\//i.test(clean)) return clean;
  return `${String(base || '').replace(/\/+$/, '')}${clean}`;
}



function renderField(field) {
  const name = escapeHtml(field.name);
  const label = escapeHtml(field.label);
  const required = field.required ? ' required' : '';
  const placeholder = field.placeholder ? ` placeholder="${escapeHtml(field.placeholder)}"` : '';
  let control = '';
  if (field.type === 'textarea') {
    control = `<textarea id="f_${name}" name="${name}"${placeholder}${required}></textarea>`;
  } else if (field.type === 'select') {
    const options = (field.options || [])
      .map((option) => `<option value="${escapeHtml(option)}">${escapeHtml(option)}</option>`)
      .join('');
    control = `<select id="f_${name}" name="${name}"${required}><option value="">Select…</option>${options}</select>`;
  } else {
    const type = ['email', 'tel', 'number'].includes(field.type) ? field.type : 'text';
    control = `<input id="f_${name}" type="${type}" name="${name}"${placeholder}${required} />`;
  }
  return `<label for="f_${name}">${label}${field.required ? ' *' : ''}</label>${control}`;
}

// Step 1 — /pay/:brand/:link_id (custom info form, optional ?ref= preserved).
export function renderStep1Page({ paylink, brand, signature, ref, login, customer, prefillItems = [], prefillZone = '', reportOrigin = 'https://socialagent.site' }) {
  const fields = Array.isArray(paylink.fields) ? paylink.fields : [];
  const items = Array.isArray(prefillItems) ? prefillItems : [];
  const effectiveAmount = items.length > 0
    ? items.reduce((sum, it) => sum + (Number(it.line_total ?? (Number(it.unit_price) || 0) * (Number(it.qty) || 1)) || 0), 0)
    : paylink.payable_amount;
  const deliveryFees = paylink.delivery_fees && typeof paylink.delivery_fees === 'object'
    ? paylink.delivery_fees
    : DEFAULT_DELIVERY_FEES;
  const customZonesList = Array.isArray(deliveryFees.custom_zones) ? deliveryFees.custom_zones : [];
  const customZoneOptions = customZonesList
    .filter((z) => z && z.key && z.label)
    .map((z) => `<option value="${escapeHtml(z.key)}"${prefillZone === z.key ? ' selected' : ''}>${escapeHtml(z.label)} (${money(paylink.currency, z.fee ?? 0)})</option>`)
    .join('');
  const showZonePicker = paylink.product_type !== 'digital' && (items.length > 0 || (Array.isArray(paylink.variants) && paylink.variants.length > 0) || customZonesList.length > 0);
  const zoneHtml = showZonePicker
    ? `<label for="sa-step1-zone">Delivery zone</label>
       <select id="sa-step1-zone" name="delivery_zone">
         <option value="inside_dhaka"${prefillZone === 'inside_dhaka' ? ' selected' : ''}>Inside Dhaka (${money(paylink.currency, deliveryFees.inside_dhaka ?? 70)})</option>
         <option value="sub_dhaka"${prefillZone === 'sub_dhaka' ? ' selected' : ''}>Sub-Dhaka (${money(paylink.currency, deliveryFees.sub_dhaka ?? 100)})</option>
         <option value="outside_dhaka"${prefillZone === 'outside_dhaka' ? ' selected' : ''}>Outside Dhaka (${money(paylink.currency, deliveryFees.outside_dhaka ?? 120)})</option>
         ${customZoneOptions}
       </select>`
    : '';
  const enabledModes = Array.isArray(paylink.payment_modes) && paylink.product_type !== 'digital'
    ? paylink.payment_modes.filter((m) => ['full_payment', 'advance_cod', 'full_cod'].includes(m))
    : [];
  const MODE_LABELS = {
    full_payment: 'Full Payment (100% Online)',
    advance_cod: 'Advance + Cash on Delivery',
    full_cod: 'Full Cash on Delivery (0% Online)',
  };
  const paymentModeHtml = enabledModes.length > 1
    ? `<fieldset class="payment-modes" style="border:1px solid rgba(255,255,255,.14);border-radius:.65rem;padding:.65rem .8rem;margin:.6rem 0">
         <legend style="font-size:.82rem;opacity:.85;padding:0 .3rem">Payment Mode</legend>
         ${enabledModes.map((mode, idx) => `<label style="display:flex;align-items:center;gap:.45rem;margin:.28rem 0;cursor:pointer;font-weight:500"><input type="radio" name="payment_mode" value="${escapeHtml(mode)}"${idx === 0 ? ' checked' : ''} style="width:auto;margin:0" /><span>${escapeHtml(MODE_LABELS[mode] || mode)}</span></label>`).join('')}
       </fieldset>`
    : '';
  const data = {
    step: 1,
    initial_step: 'info',
    brand: brand.public,
    paylink,
    signature,
    ref: ref || '',
    login,
    customer,
    prefill_items: items,
    prefill_zone: prefillZone || '',
    submit_url: '/api/invoices',
  };

  const image = items.length === 0 && paylink.image_url
    ? `<img src="${escapeHtml(paylink.image_url)}" alt="" style="width:100%;max-height:11rem;object-fit:cover;border-radius:.75rem;margin-bottom:.9rem" />`
    : '';

  const body = `<main>
      ${renderSeal(brand.public?.badge_enabled === true)}
      ${stepBar(1)}
      ${image}
      <h1>${escapeHtml(paylink.title)}</h1>
      ${paylink.description ? `<p>${escapeHtml(paylink.description)}</p>` : ''}
      ${renderOrderItems(items, paylink.currency)}
      <div class="amount">${money(paylink.currency, effectiveAmount)}</div>
      <form id="sa-form" novalidate>
        ${zoneHtml}
        ${paymentModeHtml}
        ${fields.map(renderField).join('')}
        <input type="hidden" name="ref" value="${escapeHtml(ref || '')}" />
        <button id="sa-submit" class="primary" type="submit">Checkout</button>
      </form>
      <p id="sa-error" class="error" hidden></p>
      <footer>Secured by Social Agent · ${escapeHtml(brand.public?.name || brand.brandUniqueCode || '')} · <a class="report-footer-link" href="${escapeHtml(buildReportUrl('', reportOrigin))}">Report an Issue</a></footer>
    </main>
    <script>
      (function () {
        var data = JSON.parse(document.getElementById('sa-checkout-data').textContent);
        var form = document.getElementById('sa-form');
        var error = document.getElementById('sa-error');
        var button = document.getElementById('sa-submit');
        var key = 'sa_ct_' + (data.brand && data.brand.brand_unique_code ? data.brand.brand_unique_code : '');
        var token = '';
        // The AI ?s=1 social link carries an encrypted sctx blob. It is forwarded
        // untouched (never parsed here) so checkoutworker can decrypt it server-side.
        var sctx = '';
        try { sctx = new URL(window.location.href).searchParams.get('sctx') || ''; } catch (e) {}
        if (location.hash && location.hash.indexOf('#ct=') === 0) {
          token = decodeURIComponent(location.hash.slice(4));
          try { sessionStorage.setItem(key, token); } catch (e) {}
          history.replaceState(null, '', location.pathname + location.search);
        }
        if (!token) { try { token = sessionStorage.getItem(key) || ''; } catch (e) {} }
        form.addEventListener('submit', function (event) {
          event.preventDefault();
          var values = {};
          new FormData(form).forEach(function (value, name) { values[name] = String(value); });
          button.disabled = true;
          error.hidden = true;
          var zoneEl = document.getElementById('sa-step1-zone');
          var modeEl = form.querySelector('input[name="payment_mode"]:checked');
          var payload = {
            brand_unique_code: data.brand.brand_unique_code,
            link_id: data.paylink.link_id,
            sig: data.signature.sig,
            ts: data.signature.ts,
            ref: data.ref,
            customer_token: token,
            sctx: sctx,
            delivery_zone: zoneEl ? zoneEl.value : (data.prefill_zone || ''),
            ...(modeEl ? { payment_mode: modeEl.value } : {}),
            fields: values
          };
          if (Array.isArray(data.prefill_items) && data.prefill_items.length) {
            payload.order_items = data.prefill_items.map(function (it) {
              return { variant_id: it.variant_id, size: it.size || '', qty: Number(it.qty) || 1 };
            });
          }
          fetch(data.submit_url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload)
          }).then(function (response) {
            return response.json().then(function (json) { return { ok: response.ok, json: json }; });
          }).then(function (result) {
            if (!result.ok || !result.json.ok) throw new Error(result.json.message || 'Unable to create the invoice.');
            window.location.href = result.json.web_url;
          }).catch(function (err) {
            button.disabled = false;
            error.textContent = err && err.message ? err.message : 'Something went wrong. Please try again.';
            error.hidden = false;
          });
        });
      })();
    </script>`;

  return pageShell({ title: `${paylink.title} — Social Agent`, body, data });
}

// Login gate — rendered when paylink.require_login === true and no customer session
// was found. The JS redirects to the No-Code login and the Client Worker brings the
// customer back to this exact pay URL with a `#ct=` session token.
export function renderLoginRequiredPage({ paylink, brand, loginUrl }) {
  const data = {
    step: 1,
    initial_step: 'login',
    brand: brand.public,
    login_url: loginUrl,
    require_login: true,
  };
  const body = `<main>
      ${renderSeal(brand.public?.badge_enabled === true)}
      ${stepBar(1)}
      <h1>Login required</h1>
      <p>This payment link belongs to a No-Code account. Please sign in to continue.</p>
      <a href="${escapeHtml(loginUrl)}"><button class="primary" type="button">Continue to login</button></a>
      <footer>Secured by Social Agent</footer>
    </main>
    <script>
      (function () {
        var data = JSON.parse(document.getElementById('sa-checkout-data').textContent);
        if (data.login_url) window.location.replace(data.login_url);
      })();
    </script>`;
  return pageShell({ title: 'Login required — Social Agent', body, data });
}

function exhaustedPersonalProviders(mfs) {
  const hidden = new Set();
  if (!mfs || typeof mfs !== 'object') return hidden;
  const personalDisabled = mfs?.personal_mfs?.permanently_disabled === true
    || mfs?.personal_mfs?.personal_disabled === true;
  if (personalDisabled) return hidden; // handled as full personal_mfs group below
  const providerRows = Array.isArray(mfs?.providers) ? mfs.providers : [];
  for (const row of providerRows) {
    const id = String(row?.provider || '').trim().toLowerCase();
    if (!id) continue;
    if (row.provider_enabled === false || row.limit_reached === true) {
      hidden.add(id);
    }
  }
  return hidden;
}

function renderGatewayGroups(gateways, { personalMfsOnline, assetsBase, mfs = null }) {
  // Bangladesh-only checkout: Personal MFS and local Bangladesh gateways only.
  const groups = ['personal_mfs', 'local_merchant'];
  const personalDisabled = mfs?.personal_mfs?.permanently_disabled === true
    || mfs?.personal_mfs?.personal_disabled === true;
  const hiddenPersonal = exhaustedPersonalProviders(mfs);
  return groups.map((category) => {
    let items = (gateways || []).filter((item) => item.category === category);
    if (category === 'personal_mfs') {
      if (personalDisabled) items = [];
      else if (hiddenPersonal.size > 0) {
        items = items.filter((item) => !hiddenPersonal.has(String(item?.id || '').trim().toLowerCase()));
      }
    }
    if (!items.length) return '';
    const offline = category === 'personal_mfs' && personalMfsOnline !== true;
    const pill = category === 'personal_mfs'
      ? `<span class="pill ${offline ? 'off' : ''}" data-mfs-pill>${offline ? 'Offline' : 'Online'}</span>`
      : '';
    const isLocalGroup = category === 'local_merchant';
    const buttons = items.map((item) => {
      const localMeta = isLocalGroup ? getLocalGatewayMeta(item.id) : null;
      if (localMeta) {
        const svgMarkup = getLocalGatewaySvgMarkup(localMeta.id, { className: 'gw-svg' });
        return `<button class="gw gw-local" type="button" data-gw="${escapeHtml(localMeta.id)}" data-category="${escapeHtml(category)}" data-offline="0"><span class="gw-logo-badge">${svgMarkup}</span><span class="gw-pay-label">${escapeHtml(localMeta.payLabel)}</span></button>`;
      }
      const logo = assetUrl(assetsBase, item.logo || item.logo_url);
      const img = logo
        ? `<img src="${escapeHtml(logo)}" alt="" loading="lazy" />`
        : `<span class="gw-badge" aria-hidden="true">${escapeHtml(String(item.name || '?').slice(0, 3).toUpperCase())}</span>`;
      return `<button class="gw" type="button" data-gw="${escapeHtml(item.id)}" data-category="${escapeHtml(category)}" data-offline="${offline ? '1' : '0'}"${offline ? ' disabled' : ''}>${img}<span>${escapeHtml(item.name)}</span></button>`;
    }).join('');
    return `<div class="gw-group" data-gw-group="${escapeHtml(category)}">
          <h3>${escapeHtml(GATEWAY_CATEGORY_LABELS[category] || category)} ${pill}</h3>
          <div class="gw-grid${isLocalGroup ? ' gw-grid-local' : ''}">${buttons}</div>
        </div>`;
  }).join('');
}

// Step 2 — /web/:brand/:invoice_no and /social/:brand/:order_id (no login required).
// Everything needed by Step 3 is embedded on the first load: invoice, brand badge,
// active gateways and the Personal MFS status. "Continue" performs ZERO API/KV calls
// and only flips ?step=gateways. The single `GET /api/mfs/status` call happens the
// first time the customer selects a Personal MFS gateway.
export function renderStep2Page({ invoice, brand, mfs, banglaQr = null, webUrl, socialUrl, initialStep, assetsBase, action = {}, guides = {}, support = {} }) {
  const publicData = invoice.public;
  const gateways = brand.public?.active_gateways || [];
  const personalMfsOnline = mfs?.online === true;
  const initial = initialStep === 'gateways' ? 'gateways' : 'summary';
  const deliveryFees = invoice.delivery_fees && typeof invoice.delivery_fees === 'object'
    ? invoice.delivery_fees
    : DEFAULT_DELIVERY_FEES;
  const actionChannel = action.channel === 'social' ? 'social' : 'web';
  const quoteUrl = publicData.brand_unique_code && publicData.invoice_no
    ? `/api/invoices/${encodeURIComponent(publicData.brand_unique_code)}/${encodeURIComponent(publicData.invoice_no)}/quote`
    : '';
  const cancelUrl = publicData.brand_unique_code && publicData.invoice_no
    ? `/api/invoices/${encodeURIComponent(publicData.brand_unique_code)}/${encodeURIComponent(publicData.invoice_no)}/cancel`
    : '';
  const startPhoneUrl = publicData.brand_unique_code && publicData.invoice_no
    ? `/api/invoices/${encodeURIComponent(publicData.brand_unique_code)}/${encodeURIComponent(publicData.invoice_no)}/start-phone-session`
    : '';
  const verifyTrxUrl = publicData.brand_unique_code && publicData.invoice_no
    ? `/api/invoices/${encodeURIComponent(publicData.brand_unique_code)}/${encodeURIComponent(publicData.invoice_no)}/verify-trx`
    : '';
  const businessQrRaw = banglaQr?.business_bangla_qr && banglaQr.business_bangla_qr.enabled && banglaQr.business_bangla_qr.qr_image_url
    ? banglaQr.business_bangla_qr
    : null;
  const businessQrUrl = businessQrRaw ? safeHttpsImg(businessQrRaw.qr_image_url) : '';
  const businessQr = businessQrUrl ? { enabled: true, qr_image_url: businessQrUrl } : null;
  const zoneOptions = DELIVERY_ZONES.map((zone) => ({
    id: zone,
    label: `${DELIVERY_ZONE_LABELS[zone]} (${Number(deliveryFees[zone] ?? DEFAULT_DELIVERY_FEES[zone])})`,
    fee: Number(deliveryFees[zone] ?? DEFAULT_DELIVERY_FEES[zone]),
  }));

  const clientId = String(mfs?.client_id || brand.clientId || '').trim();
  const brandId = String(publicData.brand_unique_code || '').trim();
  const mfsNumbers = (Array.isArray(mfs?.devices) ? mfs.devices : [])
    .flatMap((device) => (Array.isArray(device?.numbers) ? device.numbers : []))
    .filter((number) => number && number.number && number.provider_enabled !== false)
    .map((number) => ({
      number: String(number.number || ''),
      provider: String(number.provider || ''),
      slot: Number(number.slot) || 1,
      active: number.active === true,
      limit_reached: number.limit_reached === true,
      limit_reason: String(number.limit_reason || ''),
    }))
    // The active number (1st, or the 2nd after a limit) always comes first.
    .sort((a, b) => (a.active === b.active ? a.slot - b.slot : (a.active ? -1 : 1)))
    .slice(0, 4);
  const statusUrl = clientId && brandId
    ? `/api/mfs/status?client_id=${encodeURIComponent(clientId)}&brand_id=${encodeURIComponent(brandId)}`
    : '';
  const checkoutWsUrl = brandId
    ? `/ws/checkout/${encodeURIComponent(publicData.invoice_no)}?brand_id=${encodeURIComponent(brandId)}${clientId ? `&client_id=${encodeURIComponent(clientId)}` : ''}`
    : '';

  const data = {
    step: 2,
    initial_step: initial,
    brand: brand.public,
    invoice: publicData,
    delivery: {
      hidden: publicData.delivery_hidden === true,
      zone: publicData.delivery_zone || '',
      zones: zoneOptions,
      fee: publicData.delivery_fee || 0,
    },
    coupon: {
      enabled: invoice.coupon_enabled !== false,
      code: publicData.coupon_code || '',
      discount: publicData.coupon_discount || 0,
    },
    actions: {
      quote_url: quoteUrl,
      cancel_url: cancelUrl,
      start_phone_url: startPhoneUrl,
      verify_trx_url: verifyTrxUrl,
      channel: actionChannel,
      sig: action.sig || '',
      ts: action.ts || '',
    },
    business_bangla_qr: businessQr,
    active_gateways: gateways,
    personal_mfs: {
      online: personalMfsOnline,
      last_heartbeat_at: mfs?.last_heartbeat_at || 0,
      client_id: clientId,
      brand_id: brandId,
      numbers: mfsNumbers,
      providers: Array.isArray(mfs?.providers) ? mfs.providers : [],
      limit_reached: mfs?.limit_reached === true,
      permanently_disabled: mfs?.personal_mfs?.permanently_disabled === true || mfs?.personal_mfs?.personal_disabled === true,
      status_url: statusUrl,
      verify_phone: typeof invoice.verify_phone === 'boolean' ? invoice.verify_phone : brand.verifyPhone === true,
      verify_trx_id: typeof invoice.verify_trx_id === 'boolean' ? invoice.verify_trx_id : brand.verifyTrxId === true,
    },
    checkout_ws_url: checkoutWsUrl,
    web_url: webUrl || '',
    social_url: socialUrl || '',
    zero_extra_call: true,
  };

  const zoneSelectHtml = publicData.delivery_hidden
    ? ''
    : `<div class="zone-box"><label for="sa-zone" style="margin:0;flex:1 0 100%">Delivery zone</label><select id="sa-zone">${zoneOptions
      .map((option) => `<option value="${escapeHtml(option.id)}"${publicData.delivery_zone === option.id ? ' selected' : ''}>${escapeHtml(option.label)}</option>`)
      .join('')}</select></div>`;
  const couponHtml = invoice.coupon_enabled === false
    ? ''
    : `<div class="coupon-box"><input id="sa-coupon" placeholder="Coupon code" value="${escapeHtml(publicData.coupon_code || '')}" /><button id="sa-apply-coupon" type="button">Apply</button></div>`;
  const cancelDeadlineMs = Date.parse(String(publicData.cancel_deadline || ''));
  const cancelHtml = publicData.status === 'pending' && Number.isFinite(cancelDeadlineMs) && cancelDeadlineMs > Date.now()
    ? `<div class="cancel-line" id="sa-cancel-box">You can cancel this invoice within 15 minutes. <span id="sa-cancel-timer"></span> <button id="sa-cancel" type="button">Cancel invoice</button></div>`
    : '';

  // Guide buttons: `bangla_qr` text is Super-Admin editable (`platform:pay-methods`
  // -> `bangla_qr_guide_text`), `rizon` / `redotpay` are hardcoded Bangla lines.
  const guideEntries = ['bangla_qr', 'rizon', 'redotpay']
    .map((method) => guides?.[method])
    .filter((entry) => entry && Array.isArray(entry.lines) && entry.lines.length);
  const guideHtml = guideEntries.length
    ? `<div class="report-panel"><p><strong>Guide</strong> — কীভাবে পেমেন্ট করবেন দেখে নিন।</p>
        <div class="guide-row">${guideEntries.map((entry) => `<button type="button" data-guide="${escapeHtml(entry.method)}">${escapeHtml(entry.label)}</button>`).join('')}</div>
        ${guideEntries.map((entry) => `<div class="guide-box" id="sa-guide-${escapeHtml(entry.method)}" hidden><strong>${escapeHtml(entry.label)}</strong>${entry.lines.map((line) => `<div>${escapeHtml(line)}</div>`).join('')}</div>`).join('')}
      </div>`
    : '';

  const reportUrl = String(support?.report_url || 'https://socialagent.site/api/support/report');
  const callPageUrl = String(support?.call_page_url || '');
  const reportFormHtml = `<div id="sa-report-panel" class="report-panel" hidden>
        <p>পেমেন্টে সমস্যা হচ্ছে? ইনভয়েস <strong>${escapeHtml(publicData.invoice_no)}</strong> রিপোর্ট করুন। প্রুফ স্ক্রিনশট (JPG/PNG/WebP/PDF, সর্বোচ্চ ৫ MB) যোগ করতে পারেন।</p>
        <form id="sa-report-form" class="report-form" data-report-url="${escapeHtml(reportUrl)}" data-call-page-url="${escapeHtml(callPageUrl)}" data-invoice="${escapeHtml(publicData.invoice_no)}" data-brand="${escapeHtml(publicData.brand_unique_code)}">
          <label for="sa-report-description">সমস্যার বর্ণনা (কমপক্ষে ১০ অক্ষর)</label>
          <textarea id="sa-report-description" maxlength="2000" required placeholder="যেমন: টাকা কেটেছে কিন্তু অর্ডার কনফার্ম হয়নি"></textarea>
          <label for="sa-report-proof">প্রুফ স্ক্রিনশট (ঐচ্ছিক)</label>
          <input id="sa-report-proof" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" />
          <div class="actions"><button id="sa-report-submit" class="primary" type="submit" style="margin-top:.6rem">Submit report</button></div>
          <div id="sa-report-result" class="report-result"></div>
          <a id="sa-live-call" class="live-call-btn" href="${escapeHtml(callPageUrl || '#')}" hidden>Live Audio Call</a>
        </form>
      </div>`;

  const body = `<main>
      ${renderSeal(brand.public?.badge_enabled === true)}
      ${stepBar(initial === 'gateways' ? 3 : 2)}
      <h1>${escapeHtml(publicData.product_name || 'Secure checkout')}</h1>
      ${publicData.description ? `<p>${escapeHtml(publicData.description)}</p>` : ''}
      <div class="amount" id="sa-payable">${money(publicData.currency, publicData.payable_amount)}</div>
      <p>${escapeHtml(PRODUCT_CATEGORY_LABELS[publicData.product_category] || '')} · ${escapeHtml(PRODUCT_TYPE_LABELS[publicData.product_type] || publicData.product_type || '')}</p>
      ${renderOrderItems(publicData.order_items, publicData.currency)}
      ${renderBreakdown(publicData)}
      <dl>
        <dt>Invoice</dt><dd>${escapeHtml(publicData.invoice_no)}</dd>
        <dt>Brand</dt><dd>${escapeHtml(publicData.brand_unique_code)}</dd>
        <dt>Status</dt><dd>${escapeHtml(publicData.status || 'pending')}</dd>
        ${publicData.customer_name ? `<dt>Customer</dt><dd>${escapeHtml(publicData.customer_name)}</dd>` : ''}
        ${publicData.customer_email ? `<dt>Email</dt><dd>${escapeHtml(publicData.customer_email)}</dd>` : ''}
        ${publicData.customer_phone ? `<dt>Phone</dt><dd>${escapeHtml(publicData.customer_phone)}</dd>` : ''}
        ${publicData.customer_address ? `<dt>Address</dt><dd>${escapeHtml(publicData.customer_address)}</dd>` : ''}
      </dl>
      ${zoneSelectHtml}
      ${couponHtml}
      <p id="sa-quote-error" class="error" hidden></p>
      ${cancelHtml}
      ${guideHtml}
      <div class="actions">
        <button id="sa-report" type="button">Report</button>
        <button id="sa-continue" class="primary" type="button" style="margin-top:0">Continue</button>
      </div>
      ${reportFormHtml}
      <section id="sa-gateways"${initial === 'gateways' ? '' : ' hidden'}>
        <h2>Choose a payment method</h2>
        ${renderGatewayGroups(gateways, { personalMfsOnline, assetsBase, mfs })}
        <div id="sa-mfs-warning" class="report-panel" hidden></div>
        <div id="sa-mfs-modes" class="report-panel" hidden>
          <p><strong>How should this payment be verified?</strong></p>
          <div class="actions" style="margin-top:.6rem">
            <button type="button" class="primary" data-mfs-mode="verify_phone" style="margin-top:0">Phone Number (10 minutes)</button>
            <button type="button" data-mfs-mode="verify_trx_id" style="margin-top:0">TrxID (24 hours)</button>
          </div>
        </div>
        <div id="sa-mfs-panel" class="report-panel" hidden></div>
        ${businessQr ? `<div class="bqr-card" id="sa-bqr-card">
          <h3><span>Business Bangla QR (Nagad Business)</span><span class="mfs-timer" id="sa-bqr-timer" hidden>10:00</span></h3>
          <p class="bqr-hint">Scan with Nagad App within 10 minutes, OR click Download QR and upload the QR image in Nagad App to pay.</p>
          <div class="bqr-qr-wrap">
            <img id="sa-bqr-img" src="${escapeHtml(businessQr.qr_image_url)}" alt="Business Bangla QR" loading="lazy" />
          </div>
          <div class="bqr-actions">
            <button type="button" id="sa-bqr-download">Download QR</button>
          </div>
          <div id="sa-bqr-step1" class="mfs-form">
            <div>
              <label for="sa-bqr-phone">Sender mobile number (01XXXXXXXXX)</label>
              <input id="sa-bqr-phone" type="tel" inputmode="numeric" maxlength="14" placeholder="017XXXXXXXX" />
            </div>
            <button type="button" class="primary" id="sa-bqr-start" style="margin-top:0">Start 10-Minute Live Session</button>
          </div>
          <div id="sa-bqr-live" class="mfs-msg" hidden></div>
          <div id="sa-bqr-backup" class="bqr-backup" hidden>
            <p class="bqr-hint" style="margin-top:0">10-minute session expired or payment did not match automatically. Enter your Nagad TrxID below for backup verification:</p>
            <div class="mfs-form">
              <input id="sa-bqr-trx" type="text" maxlength="40" placeholder="Enter TrxID" autocomplete="off" />
              <button type="button" id="sa-bqr-verify-trx">Verify TrxID</button>
            </div>
          </div>
          <div id="sa-bqr-msg" class="mfs-msg" hidden></div>
        </div>` : ''}
      </section>
      <p class="links">
        <a href="${escapeHtml(webUrl || '#')}">Web checkout</a> ·
        <a href="${escapeHtml(socialUrl || '#')}">Social checkout</a>
      </p>
      <footer>Secured by Social Agent · this page never stores card data. · <a class="report-footer-link" href="${escapeHtml(buildReportUrl(publicData.invoice_no, support?.report_origin || 'https://socialagent.site'))}">Report an Issue</a></footer>
    </main>
    <script>
      (function () {
        var data = JSON.parse(document.getElementById('sa-checkout-data').textContent);
        var gateways = document.getElementById('sa-gateways');
        var report = document.getElementById('sa-report-panel');
        var warning = document.getElementById('sa-mfs-warning');
        var modesBox = document.getElementById('sa-mfs-modes');
        var mfsPanel = document.getElementById('sa-mfs-panel');
        var mfs = { fetched: false, online: data.personal_mfs.online === true };

        function warn(text) {
          warning.textContent = text;
          warning.hidden = false;
        }
        function clearWarn() {
          warning.hidden = true;
          warning.textContent = '';
        }
        function markOffline(text) {
          mfs.online = false;
          warn(text);
          var buttons = document.querySelectorAll('[data-gw][data-category="personal_mfs"]');
          for (var i = 0; i < buttons.length; i += 1) {
            buttons[i].setAttribute('data-offline', '1');
            buttons[i].disabled = true;
          }
          var pill = document.querySelector('[data-mfs-pill]');
          if (pill) { pill.textContent = 'Offline'; pill.className = 'pill off'; }
        }
        function numbersFor(provider) {
          var list = data.personal_mfs.numbers || [];
          var out = [];
          for (var i = 0; i < list.length; i += 1) {
            if (!provider || list[i].provider === provider) out.push(list[i]);
          }
          return out;
        }
        // The Durable Object already applied the auto-failover: the active number is the
        // 1st number, or the 2nd one once any daily/monthly amount/count limit is full.
        function numberFor(provider) {
          var list = numbersFor(provider);
          for (var i = 0; i < list.length; i += 1) {
            if (list[i].active === true && list[i].limit_reached !== true) return list[i].number;
          }
          for (var j = 0; j < list.length; j += 1) {
            if (list[j].limit_reached !== true) return list[j].number;
          }
          return '';
        }
        function showGateways(remember) {
          gateways.hidden = false;
          document.body.setAttribute('data-step', 'gateways');
          if (remember) {
            var url = new URL(window.location.href);
            url.searchParams.set('step', 'gateways');
            history.replaceState(null, '', url.toString());
          }
        }
        function openCheckoutSocket() {
          if (!data.checkout_ws_url || !window.WebSocket) return;
          var scheme = location.protocol === 'https:' ? 'wss://' : 'ws://';
          try {
            var socket = new WebSocket(scheme + location.host + data.checkout_ws_url);
            socket.onmessage = function (event) {
              var message = null;
              try { message = JSON.parse(event.data); } catch (error) { return; }
              if (message && (message.type === 'paid' || message.message === 'Paid!')) window.location.reload();
            };
          } catch (error) {
            // realtime is optional: refreshing the page still shows the paid state
          }
        }
        var mfsTimerHandle = null;
        var bqrTimerHandle = null;
        function formatCountdown(msLeft) {
          var total = Math.max(0, Math.ceil(msLeft / 1000));
          var m = Math.floor(total / 60);
          var s = total % 60;
          return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
        }
        function normalizeBdPhone(raw) {
          var digits = String(raw || '').replace(/[^0-9]/g, '');
          if (digits.length === 11 && digits.indexOf('01') === 0) return digits;
          if (digits.length === 13 && digits.indexOf('8801') === 0) return digits.slice(2);
          return '';
        }
        function downloadQrBlob(url, filename, msgEl) {
          if (!url) return;
          fetch(url).then(function (r) {
            if (!r.ok) throw new Error('download_failed');
            return r.blob();
          }).then(function (blob) {
            var blobUrl = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = blobUrl;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(function () { URL.revokeObjectURL(blobUrl); }, 2000);
          }).catch(function () {
            var a = document.createElement('a');
            a.href = url;
            a.download = filename;
            a.target = '_blank';
            a.rel = 'noopener';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            if (msgEl) {
              msgEl.hidden = false;
              msgEl.className = 'mfs-msg';
              msgEl.textContent = 'QR image opened — save it to your gallery to upload in Nagad App.';
            }
          });
        }
        function showBoxMsg(el, text, cls) {
          if (!el) return;
          el.textContent = text;
          el.className = 'mfs-msg' + (cls ? ' ' + cls : '');
          el.hidden = false;
        }
        function clearEl(el) {
          while (el.firstChild) el.removeChild(el.firstChild);
        }
        function selectMode(mode, provider) {
          modesBox.hidden = true;
          if (mfsTimerHandle) { clearInterval(mfsTimerHandle); mfsTimerHandle = null; }
          clearEl(mfsPanel);
          var amount = data.invoice.payable_amount + ' ' + (data.invoice.currency || '');
          var number = numberFor(provider);
          var target = number ? (' to ' + number) : '';
          var intro = document.createElement('p');
          intro.style.margin = '0 0 .5rem';
          intro.textContent = mode === 'verify_phone'
            ? 'Phone Number verification (10-minute live session): send exactly ' + amount + target + ' from your sender number.'
            : 'TrxID verification (24-hour Send Money): send exactly ' + amount + target + ' and enter your Transaction ID below.';
          mfsPanel.appendChild(intro);

          var form = document.createElement('div');
          form.className = 'mfs-form';
          var msg = document.createElement('div');
          msg.className = 'mfs-msg';
          msg.hidden = true;

          if (mode === 'verify_phone') {
            var label = document.createElement('label');
            label.setAttribute('for', 'sa-mfs-sender');
            label.textContent = 'Your sender mobile number (01XXXXXXXXX)';
            var input = document.createElement('input');
            input.id = 'sa-mfs-sender';
            input.type = 'tel';
            input.inputMode = 'numeric';
            input.maxLength = 14;
            input.placeholder = '017XXXXXXXX';
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'primary';
            btn.style.marginTop = '0';
            btn.textContent = 'Start 10-Minute Live Session';
            var timer = document.createElement('span');
            timer.className = 'mfs-timer';
            timer.hidden = true;
            btn.addEventListener('click', function () {
              var phone = normalizeBdPhone(input.value);
              if (!phone) { showBoxMsg(msg, 'Enter a valid 11-digit number starting with 01.', 'err'); return; }
              btn.disabled = true;
              postJson(data.actions.start_phone_url, {
                channel: data.actions.channel,
                sig: data.actions.sig,
                ts: data.actions.ts,
                provider: provider || 'bkash',
                sender_phone: phone,
                method_group: 'personal'
              }).then(function (result) {
                if (!result.ok || !result.data.ok) {
                  btn.disabled = false;
                  showBoxMsg(msg, (result.data && result.data.message) || 'Could not start live session.', 'err');
                  return;
                }
                if (result.data.verified === true) {
                  window.location.reload();
                  return;
                }
                input.disabled = true;
                timer.hidden = false;
                var expiresAt = Number(result.data.expires_at) || (Date.now() + 600000);
                var tick = function () {
                  var left = expiresAt - Date.now();
                  if (left <= 0) {
                    clearInterval(mfsTimerHandle);
                    mfsTimerHandle = null;
                    timer.textContent = '00:00';
                    timer.className = 'mfs-timer expired';
                    btn.disabled = false;
                    input.disabled = false;
                    showBoxMsg(msg, '10-minute live session expired. You can start a new session or use TrxID verification if enabled.', 'err');
                    return;
                  }
                  timer.textContent = formatCountdown(left);
                };
                tick();
                mfsTimerHandle = setInterval(tick, 1000);
                showBoxMsg(msg, 'Live session started for ' + phone + '. Keep this page open — payment verifies automatically when received.', 'ok');
                openCheckoutSocket();
              }).catch(function () {
                btn.disabled = false;
                showBoxMsg(msg, 'Network error. Please try again.', 'err');
              });
            });
            form.appendChild(label);
            form.appendChild(input);
            form.appendChild(btn);
            form.appendChild(timer);
          } else {
            var trxLabel = document.createElement('label');
            trxLabel.setAttribute('for', 'sa-mfs-trx');
            trxLabel.textContent = 'Transaction ID (TrxID)';
            var trxInput = document.createElement('input');
            trxInput.id = 'sa-mfs-trx';
            trxInput.type = 'text';
            trxInput.maxLength = 40;
            trxInput.autocomplete = 'off';
            trxInput.placeholder = 'Enter your TrxID';
            var trxBtn = document.createElement('button');
            trxBtn.type = 'button';
            trxBtn.className = 'primary';
            trxBtn.style.marginTop = '0';
            trxBtn.textContent = 'Verify TrxID';
            trxBtn.addEventListener('click', function () {
              var trx = String(trxInput.value || '').trim();
              if (trx.length < 6) { showBoxMsg(msg, 'Enter a valid Transaction ID (6–40 characters).', 'err'); return; }
              trxBtn.disabled = true;
              postJson(data.actions.verify_trx_url, {
                channel: data.actions.channel,
                sig: data.actions.sig,
                ts: data.actions.ts,
                trx_id: trx,
                method_group: 'personal'
              }).then(function (result) {
                trxBtn.disabled = false;
                if (result.ok && result.data && result.data.verified === true) {
                  showBoxMsg(msg, 'Payment verified! Loading receipt...', 'ok');
                  window.location.reload();
                  return;
                }
                showBoxMsg(msg, (result.data && result.data.message) || 'Transaction ID not verified yet. Status remains unpaid.', 'err');
              }).catch(function () {
                trxBtn.disabled = false;
                showBoxMsg(msg, 'Network error. Status remains unpaid.', 'err');
              });
            });
            form.appendChild(trxLabel);
            form.appendChild(trxInput);
            form.appendChild(trxBtn);
          }

          mfsPanel.appendChild(form);
          mfsPanel.appendChild(msg);
          mfsPanel.hidden = false;
          openCheckoutSocket();
        }
        // Business Bangla QR flow: Step 1 sender phone -> 10-min live session -> auto-verify;
        // backup TrxID input is revealed ONLY after 10 minutes expire or mismatch.
        var bqrDl = document.getElementById('sa-bqr-download');
        if (bqrDl && data.business_bangla_qr && data.business_bangla_qr.qr_image_url) {
          bqrDl.addEventListener('click', function () {
            downloadQrBlob(
              data.business_bangla_qr.qr_image_url,
              'bangla-qr-' + (data.invoice.brand_unique_code || 'payment') + '.png',
              document.getElementById('sa-bqr-msg')
            );
          });
        }
        var bqrStart = document.getElementById('sa-bqr-start');
        if (bqrStart) {
          bqrStart.addEventListener('click', function () {
            var phoneInput = document.getElementById('sa-bqr-phone');
            var msgEl = document.getElementById('sa-bqr-msg');
            var liveEl = document.getElementById('sa-bqr-live');
            var timerEl = document.getElementById('sa-bqr-timer');
            var backupEl = document.getElementById('sa-bqr-backup');
            var phone = normalizeBdPhone(phoneInput ? phoneInput.value : '');
            if (!phone) { showBoxMsg(msgEl, 'Enter a valid 11-digit mobile number starting with 01.', 'err'); return; }
            bqrStart.disabled = true;
            if (msgEl) msgEl.hidden = true;
            postJson('/api/bangla-qr/lock', {
              brand_unique_code: data.invoice.brand_unique_code,
              qr_type: 'business_bangla_qr',
              sender_number: phone,
              amount: data.invoice.payable_amount
            }).then(function (lockRes) {
              if (!lockRes.ok && lockRes.data && lockRes.data.error === 'number_locked') {
                throw new Error(lockRes.data.message || 'This number already has an active 10-minute QR session.');
              }
              return postJson(data.actions.start_phone_url, {
                channel: data.actions.channel,
                sig: data.actions.sig,
                ts: data.actions.ts,
                provider: 'nagad',
                sender_phone: phone,
                method_group: 'business_qr'
              });
            }).then(function (res) {
              if (!res.ok || !res.data || !res.data.ok) {
                throw new Error((res.data && res.data.message) || 'Could not start 10-minute live session.');
              }
              if (res.data.verified === true) {
                window.location.reload();
                return;
              }
              if (phoneInput) phoneInput.disabled = true;
              if (backupEl) backupEl.hidden = true;
              if (timerEl) { timerEl.hidden = false; timerEl.className = 'mfs-timer'; }
              showBoxMsg(liveEl, '10-minute live session active for ' + phone + '. Scan with Nagad App or download the QR and upload it in Nagad App. No TrxID needed during the live session.', 'ok');
              openCheckoutSocket();
              var expiresAt = Number(res.data.expires_at) || (Date.now() + 600000);
              if (bqrTimerHandle) clearInterval(bqrTimerHandle);
              var tickBqr = function () {
                var left = expiresAt - Date.now();
                if (left <= 0) {
                  clearInterval(bqrTimerHandle);
                  bqrTimerHandle = null;
                  if (timerEl) { timerEl.textContent = '00:00'; timerEl.className = 'mfs-timer expired'; }
                  if (backupEl) backupEl.hidden = false;
                  showBoxMsg(liveEl, '10-minute session expired without a match. You can now use backup TrxID verification below.', 'err');
                  return;
                }
                if (timerEl) timerEl.textContent = formatCountdown(left);
              };
              tickBqr();
              bqrTimerHandle = setInterval(tickBqr, 1000);
            }).catch(function (err) {
              bqrStart.disabled = false;
              showBoxMsg(msgEl, (err && err.message) || 'Could not start session.', 'err');
            });
          });
        }
        var bqrVerifyTrx = document.getElementById('sa-bqr-verify-trx');
        if (bqrVerifyTrx) {
          bqrVerifyTrx.addEventListener('click', function () {
            var trxInput = document.getElementById('sa-bqr-trx');
            var msgEl = document.getElementById('sa-bqr-msg');
            var trx = String(trxInput ? trxInput.value : '').trim();
            if (trx.length < 6) { showBoxMsg(msgEl, 'Enter a valid Transaction ID (6–40 characters).', 'err'); return; }
            bqrVerifyTrx.disabled = true;
            postJson(data.actions.verify_trx_url, {
              channel: data.actions.channel,
              sig: data.actions.sig,
              ts: data.actions.ts,
              trx_id: trx,
              method_group: 'business_qr'
            }).then(function (result) {
              bqrVerifyTrx.disabled = false;
              if (result.ok && result.data && result.data.verified === true) {
                showBoxMsg(msgEl, 'Payment verified! Loading receipt...', 'ok');
                window.location.reload();
                return;
              }
              showBoxMsg(msgEl, (result.data && result.data.message) || 'Transaction ID could not be verified. Order remains unpaid.', 'err');
            }).catch(function () {
              bqrVerifyTrx.disabled = false;
              showBoxMsg(msgEl, 'Network error. Order remains unpaid.', 'err');
            });
          });
        }
        function chooseMode(provider) {
          var modes = [];
          if (data.personal_mfs.verify_phone) modes.push('verify_phone');
          if (data.personal_mfs.verify_trx_id) modes.push('verify_trx_id');
          if (!modes.length) {
            warn('Personal MFS is not configured for this invoice. Choose another payment method.');
            return;
          }
          if (modes.length === 1) {
            selectMode(modes[0], provider);
            return;
          }
          mfsPanel.hidden = true;
          modesBox.setAttribute('data-provider', provider || '');
          modesBox.hidden = false;
        }
        function syncProviderVisibility(status) {
          var personalDisabled = !!(status && status.personal_mfs && (status.personal_mfs.permanently_disabled === true || status.personal_mfs.personal_disabled === true));
          var hidden = {};
          if (status && Array.isArray(status.providers)) {
            for (var p = 0; p < status.providers.length; p += 1) {
              var entry = status.providers[p];
              var pid = String(entry && entry.provider || '').toLowerCase();
              if (!pid) continue;
              if (entry.provider_enabled === false || entry.limit_reached === true) hidden[pid] = true;
            }
          }
          var buttons = document.querySelectorAll('[data-gw][data-category="personal_mfs"]');
          var visibleCount = 0;
          for (var i = 0; i < buttons.length; i += 1) {
            var id = String(buttons[i].getAttribute('data-gw') || '').toLowerCase();
            var shouldHide = personalDisabled || hidden[id] === true;
            buttons[i].hidden = shouldHide;
            if (!shouldHide) visibleCount += 1;
          }
          var group = document.querySelector('[data-gw-group="personal_mfs"]');
          if (group && buttons.length) group.hidden = visibleCount === 0;
        }
        function refreshStatus() {
          if (mfs.fetched || !data.personal_mfs.status_url) return Promise.resolve();
          mfs.fetched = true;
          return fetch(data.personal_mfs.status_url, { headers: { accept: 'application/json' } })
            .then(function (response) { return response.json(); })
            .then(function (status) {
              mfs.online = status && status.online === true;
              if (status && Array.isArray(status.providers)) data.personal_mfs.providers = status.providers;
              if (status && status.personal_mfs) {
                data.personal_mfs.permanently_disabled = status.personal_mfs.permanently_disabled === true || status.personal_mfs.personal_disabled === true;
              }
              if (status && Array.isArray(status.devices)) {
                var numbers = [];
                for (var i = 0; i < status.devices.length; i += 1) {
                  var deviceNumbers = status.devices[i].numbers || [];
                  for (var j = 0; j < deviceNumbers.length; j += 1) {
                    if (deviceNumbers[j].provider_enabled === false) continue;
                    numbers.push({
                      number: deviceNumbers[j].number,
                      provider: deviceNumbers[j].provider,
                      slot: deviceNumbers[j].slot || 1,
                      active: deviceNumbers[j].active === true,
                      limit_reached: deviceNumbers[j].limit_reached === true
                    });
                  }
                }
                // 2nd number failover: the active number is listed first.
                numbers.sort(function (a, b) {
                  if (a.active === b.active) return (a.slot || 1) - (b.slot || 1);
                  return a.active ? -1 : 1;
                });
                if (numbers.length) data.personal_mfs.numbers = numbers.slice(0, 4);
              }
              syncProviderVisibility(status);
            })
            .catch(function () { /* keep the embedded status */ });
        }
        function onGateway(button) {
          clearWarn();
          var cat = button.getAttribute('data-category');
          var provider = button.getAttribute('data-gw') || '';
          if (cat === 'local_merchant' && (provider === 'sslcommerz' || provider === 'shurjopay' || provider === 'aamarpay')) {
            var gwNames = { sslcommerz: 'SSLCommerz', shurjopay: 'shurjoPay', aamarpay: 'aamarPay' };
            button.disabled = true;
            warn('Connecting to ' + (gwNames[provider] || provider.toUpperCase()) + '...');
            postJson('/api/gateway/' + encodeURIComponent(provider) + '/init', {
              brand_unique_code: data.invoice.brand_unique_code,
              invoice_no: data.invoice.invoice_no,
              channel: data.actions.channel,
              sig: data.actions.sig,
              ts: data.actions.ts
            }).then(function (result) {
              if (!result.ok || !result.data.ok || !result.data.redirect_url) {
                throw new Error(result.data.message || 'Could not start payment gateway.');
              }
              if (String(result.data.redirect_url).indexOf('https://') !== 0) {
                throw new Error('Unexpected payment redirect URL.');
              }
              window.location.href = result.data.redirect_url;
            }).catch(function (err) {
              button.disabled = false;
              warn(err && err.message ? err.message : 'Unable to connect to the payment gateway.');
            });
            return;
          }
          if (cat !== 'personal_mfs') return;
          var proceed = function () {
            if (!mfs.online) {
              markOffline('Personal MFS is offline right now. Choose another payment method.');
              return;
            }
            if (data.personal_mfs.permanently_disabled) {
              warn('Personal MFS has reached its yearly limit. Please choose another payment method.');
              return;
            }
            // All numbers of this provider are full -> hide ONLY this provider.
            if (numbersFor(provider).length && !numberFor(provider)) {
              button.hidden = true;
              warn('This wallet has reached its daily/monthly limit. Please choose another payment method.');
              return;
            }
            chooseMode(provider);
          };
          if (!mfs.fetched) refreshStatus().then(proceed);
          else proceed();
        }

        var quoteError = document.getElementById('sa-quote-error');
        function showQuoteError(text) {
          if (!quoteError) return;
          quoteError.textContent = text;
          quoteError.hidden = false;
        }
        function postJson(url, payload) {
          return fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload || {})
          }).then(function (response) {
            return response.json().catch(function () { return {}; }).then(function (json) {
              return { ok: response.ok, data: json || {} };
            });
          });
        }
        // Zone / coupon changes are re-priced on the SERVER and the page moves to the
        // freshly signed URL (the old signature is bound to the old payable amount).
        function applyQuote() {
          if (!data.actions || !data.actions.quote_url) return;
          if (quoteError) quoteError.hidden = true;
          var zoneEl = document.getElementById('sa-zone');
          var couponEl = document.getElementById('sa-coupon');
          postJson(data.actions.quote_url, {
            channel: data.actions.channel,
            sig: data.actions.sig,
            ts: data.actions.ts,
            delivery_zone: zoneEl ? zoneEl.value : '',
            coupon_code: couponEl ? couponEl.value : ''
          }).then(function (result) {
            if (!result.ok || !result.data.ok) throw new Error(result.data.message || 'Unable to update the invoice.');
            var target = result.data.web_url;
            if (data.initial_step === 'gateways') {
              target += (target.indexOf('?') === -1 ? '?' : '&') + 'step=gateways';
            }
            window.location.replace(target);
          }).catch(function (error) {
            showQuoteError(error && error.message ? error.message : 'Unable to update the invoice.');
          });
        }
        var zoneSelect = document.getElementById('sa-zone');
        if (zoneSelect) zoneSelect.addEventListener('change', applyQuote);
        var couponButton = document.getElementById('sa-apply-coupon');
        if (couponButton) couponButton.addEventListener('click', applyQuote);
        var cancelButton = document.getElementById('sa-cancel');
        if (cancelButton) cancelButton.addEventListener('click', function () {
          if (!data.actions || !data.actions.cancel_url) return;
          if (!window.confirm('Cancel this invoice?')) return;
          postJson(data.actions.cancel_url, {
            channel: data.actions.channel,
            sig: data.actions.sig,
            ts: data.actions.ts
          }).then(function (result) {
            if (!result.ok) throw new Error(result.data.message || 'Unable to cancel this invoice.');
            window.location.reload();
          }).catch(function (error) {
            showQuoteError(error && error.message ? error.message : 'Unable to cancel this invoice.');
          });
        });
        var cancelTimer = document.getElementById('sa-cancel-timer');
        if (cancelTimer && data.invoice && data.invoice.cancel_deadline) {
          var cancelDeadline = Date.parse(data.invoice.cancel_deadline);
          var tickCancel = function () {
            var left = cancelDeadline - Date.now();
            if (!(left > 0)) {
              var box = document.getElementById('sa-cancel-box');
              if (box) box.hidden = true;
              return;
            }
            var mins = Math.floor(left / 60000);
            var secs = Math.floor((left % 60000) / 1000);
            cancelTimer.textContent = '(' + mins + 'm ' + (secs < 10 ? '0' : '') + secs + 's left)';
            setTimeout(tickCancel, 1000);
          };
          tickCancel();
        }

        document.getElementById('sa-continue').addEventListener('click', function () { showGateways(true); });
        document.getElementById('sa-report').addEventListener('click', function () { report.hidden = !report.hidden; });

        // Guide buttons: Bangla QR (Super-Admin editable text) / Rizon / RedotPay.
        var guideButtons = document.querySelectorAll('[data-guide]');
        for (var gi = 0; gi < guideButtons.length; gi += 1) {
          guideButtons[gi].addEventListener('click', function (event) {
            var method = event.currentTarget.getAttribute('data-guide');
            var boxes = document.querySelectorAll('.guide-box');
            for (var bi = 0; bi < boxes.length; bi += 1) boxes[bi].hidden = true;
            var target = document.getElementById('sa-guide-' + method);
            if (target) target.hidden = false;
          });
        }

        // Public report form: invoice + description + optional proof (<=5MB) goes to
        // support-report-worker. A successful submit unlocks the Live Audio Call button.
        var reportForm = document.getElementById('sa-report-form');
        if (reportForm) {
          reportForm.addEventListener('submit', function (event) {
            event.preventDefault();
            var resultBox = document.getElementById('sa-report-result');
            var submitBtn = document.getElementById('sa-report-submit');
            var fileInput = document.getElementById('sa-report-proof');
            var description = String(document.getElementById('sa-report-description').value || '').trim();
            var invoiceNo = reportForm.getAttribute('data-invoice') || '';
            var brandCode = reportForm.getAttribute('data-brand') || '';
            var endpoint = reportForm.getAttribute('data-report-url') || '';
            if (description.length < 10) {
              resultBox.className = 'report-result err';
              resultBox.textContent = 'কমপক্ষে ১০ অক্ষরে সমস্যাটি লিখুন।';
              return;
            }
            var file = fileInput && fileInput.files && fileInput.files[0] ? fileInput.files[0] : null;
            if (file && file.size > 5 * 1024 * 1024) {
              resultBox.className = 'report-result err';
              resultBox.textContent = 'প্রুফ ফাইল ৫ MB-এর মধ্যে হতে হবে।';
              return;
            }
            function send(proofDataUrl) {
              submitBtn.disabled = true;
              resultBox.className = 'report-result';
              resultBox.textContent = 'Submitting...';
              fetch(endpoint, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                credentials: 'omit',
                body: JSON.stringify({
                  invoice_id: invoiceNo,
                  brand_unique_code: brandCode,
                  description: description,
                  proof: proofDataUrl || '',
                  proof_name: file ? file.name : '',
                }),
              }).then(function (response) {
                return response.json().catch(function () { return {}; }).then(function (payload) {
                  return { ok: response.ok, data: payload || {} };
                });
              }).then(function (outcome) {
                submitBtn.disabled = false;
                if (!outcome.ok || !outcome.data.ok) {
                  resultBox.className = 'report-result err';
                  resultBox.textContent = outcome.data.message || 'রিপোর্ট জমা দেওয়া যায়নি।';
                  return;
                }
                resultBox.className = 'report-result ok';
                resultBox.textContent = outcome.data.duplicate
                  ? 'এই ইনভয়েস আগেই রিপোর্ট করা হয়েছে। সাপোর্ট টিম এটি দেখছে।'
                  : 'রিপোর্ট জমা হয়েছে। এখন Live Audio Call করতে পারেন।';
                var liveBtn = document.getElementById('sa-live-call');
                var callUrl = (outcome.data.live_call && outcome.data.live_call.url) || reportForm.getAttribute('data-call-page-url') || '';
                if (liveBtn && callUrl) {
                  liveBtn.href = callUrl;
                  liveBtn.hidden = false;
                }
              }).catch(function () {
                submitBtn.disabled = false;
                resultBox.className = 'report-result err';
                resultBox.textContent = 'নেটওয়ার্ক সমস্যা। আবার চেষ্টা করুন।';
              });
            }
            if (!file) { send(''); return; }
            var reader = new FileReader();
            reader.onload = function () { send(String(reader.result || '')); };
            reader.onerror = function () {
              resultBox.className = 'report-result err';
              resultBox.textContent = 'প্রুফ ফাইল পড়া যায়নি।';
            };
            reader.readAsDataURL(file);
          });
        }

        var gatewayButtons = document.querySelectorAll('[data-gw]');
        for (var g = 0; g < gatewayButtons.length; g += 1) {
          gatewayButtons[g].addEventListener('click', function (event) { onGateway(event.currentTarget); });
        }
        var modeButtons = document.querySelectorAll('[data-mfs-mode]');
        for (var m = 0; m < modeButtons.length; m += 1) {
          modeButtons[m].addEventListener('click', function (event) {
            selectMode(event.currentTarget.getAttribute('data-mfs-mode'), modesBox.getAttribute('data-provider') || '');
          });
        }

        var reqParams = new URL(window.location.href).searchParams;
        var requested = reqParams.get('step');
        var gwErr = reqParams.get('gw_error');
        if (data.initial_step === 'gateways' || requested === 'gateways' || gwErr) showGateways(false);
        if (gwErr) {
          var gwMessages = {
            payment_cancelled: 'Payment was cancelled. You can choose a payment method to try again.',
            payment_failed: 'Payment failed. Please try again or choose another payment method.',
            amount_mismatch: 'Payment amount could not be matched. Please contact support.',
            currency_mismatch: 'Payment currency mismatch. Only BDT is accepted.',
            verification_failed: 'Payment could not be verified yet. Please contact support if money was deducted.'
          };
          warn(gwMessages[gwErr] || 'Payment could not be confirmed. Please try again.');
        }
      })();
    </script>`;
  return pageShell({ title: `Checkout ${publicData.invoice_no} — Social Agent`, body, data });
}


// Paid / Complete view: green Complete badge, clean breakdown, invoice ID + a
// client-side PDF download, then the right post-payment destination:
//   - No-Code EdTech -> /account/course/:course_id on the brand hostname
//   - external       -> the client's success/drive URL or the 1-time Telegram invite
export function renderPaidPage({ invoice, brand, reportOrigin = 'https://socialagent.site' }) {
  const publicData = invoice.public;
  const isPaidDigital = publicData.status === 'paid' && isDigitalOrder(publicData);
  const delivery = isPaidDigital && invoice.delivery && typeof invoice.delivery === 'object' ? invoice.delivery : {};
  const invite = isPaidDigital ? String(delivery.telegram_invite_link || '').trim() : '';
  const drive = isPaidDigital ? String(delivery.drive_url || publicData.links?.google_drive_link || '').trim() : '';
  const courseUrl = isPaidDigital ? String(invoice.course_url || '').trim() : '';
  const rawRedirectUrl = String(invoice.redirect_url || '').trim();
  const successUrl = String(publicData.success_url || '').trim();
  // Physical orders may only auto-redirect to the merchant's own configured success_url,
  // never to a Telegram invite, Drive link, or course route.
  const redirectUrl = isPaidDigital
    ? (rawRedirectUrl || courseUrl)
    : (rawRedirectUrl && rawRedirectUrl === successUrl ? successUrl : '');
  const reportUrl = buildReportUrl(publicData.invoice_no, reportOrigin);
  const sp = normalizeSuccessPage(publicData.success_page || brand.public?.success_page);
  const brandLogoUrl = safeHttpsImg(brand.public?.logo_url);
  const brandName = String(brand.public?.name || brand.brandUniqueCode || '').trim();
  const pdfPayload = { ...publicData, report_url: reportUrl };
  const animClass = sp.animation && sp.animation !== 'none' ? ` sp-anim-${sp.animation}` : '';
  const data = {
    step: 3,
    initial_step: 'paid',
    brand: brand.public,
    invoice: pdfPayload,
    success_page: sp,
    report_url: reportUrl,
    delivery: { telegram_invite_link: invite, drive_url: drive },
    course_url: courseUrl,
    redirect_url: redirectUrl,
    zero_extra_call: true,
  };
  const deliveryHtml = [
    invite ? `<p>Telegram one-time invite: <a href="${escapeHtml(invite)}">Join now</a></p>` : '',
    drive ? `<p>Digital delivery: <a href="${escapeHtml(drive)}">Open your files</a></p>` : '',
    courseUrl ? `<p><a class="btn-primary" style="display:inline-block;margin-top:.6rem;padding:.6rem 1rem;border-radius:.6rem;background:${sp.accent_color};color:#04140c;text-decoration:none;font-weight:700" href="${escapeHtml(courseUrl)}">Open your course</a></p>` : '',
    successUrl ? `<p><a href="${escapeHtml(successUrl)}">Return to the merchant site</a></p>` : '',
  ].filter(Boolean).join('');

  // EdTech / course delivery goes straight to the gated page. An external merchant
  // link is auto-opened only when there is nothing else to show on this page.
  const autoRedirect = redirectUrl
    ? `<script>setTimeout(function () { window.location.replace(${serializeJsonForScript(redirectUrl)}); }, 1600);</script>`
    : (successUrl && !invite && !drive
      ? `<script>setTimeout(function () { window.location.replace(${serializeJsonForScript(successUrl)}); }, 1800);</script>`
      : '');

  const codDueNum = Number(publicData.cod_due ?? 0);
  const hasOrderItems = Array.isArray(publicData.order_items) && publicData.order_items.length > 0;
  const courierSlipHtml = (hasOrderItems || publicData.customer_address || codDueNum >= 0) && publicData.product_type !== 'digital'
    ? `<section class="courier-slip" data-courier-slip="1">
        <h2>Courier Slip / Shipping Label</h2>
        <dl>
          <dt>Order / Invoice</dt><dd>${escapeHtml(publicData.invoice_no)}</dd>
          <dt>Recipient</dt><dd>${escapeHtml(publicData.customer_name || '-')}</dd>
          <dt>Phone</dt><dd>${escapeHtml(publicData.customer_phone || '-')}</dd>
          <dt>Address</dt><dd>${escapeHtml(publicData.customer_address || '-')}</dd>
          ${publicData.delivery_zone ? `<dt>Zone</dt><dd>${escapeHtml(DELIVERY_ZONE_LABELS[publicData.delivery_zone] || publicData.delivery_zone)}</dd>` : ''}
        </dl>
        ${renderOrderItems(publicData.order_items, publicData.currency)}
        <div class="slip-cod${codDueNum === 0 ? ' prepaid' : ''}">${codDueNum === 0 ? 'PREPAID — COD DUE: ' + money(publicData.currency, 0) : 'COLLECT ON DELIVERY (COD): ' + money(publicData.currency, codDueNum)}</div>
      </section>`
    : '';

  const brandHeaderHtml = sp.show_brand_info && (brandLogoUrl || brandName)
    ? `<div class="sp-brand" data-brand-info="1">${brandLogoUrl ? `<img src="${escapeHtml(brandLogoUrl)}" alt="${escapeHtml(brandName || 'Brand')}" />` : ''}${brandName ? `<span>${escapeHtml(brandName)}</span>` : ''}</div>`
    : '';

  const body = `<main class="sp-card${animClass}" style="--sp-accent:${sp.accent_color};--sp-text:${sp.text_color}">
      ${renderSeal(brand.public?.badge_enabled === true)}
      ${stepBar(3)}
      ${brandHeaderHtml}
      <h1 class="sp-heading">${escapeHtml(sp.heading || publicData.product_name || 'Payment complete')}</h1>
      <p class="sp-message${sp.bold ? ' sp-bold' : ''}">${escapeHtml(sp.message)}</p>
      <div class="paid-badge" style="color:${sp.accent_color}"><span aria-hidden="true">✓</span> Paid! <span class="complete-badge" style="border-color:${sp.accent_color}">Complete</span></div>
      ${renderOrderItems(publicData.order_items, publicData.currency)}
      ${renderBreakdown(publicData)}
      <dl>
        <dt>Product</dt><dd>${escapeHtml(publicData.product_name || '')}</dd>
        <dt>Invoice ID</dt><dd>${escapeHtml(publicData.invoice_no)}</dd>
        <dt>Amount paid</dt><dd>${money(publicData.currency, publicData.payable_amount)}</dd>
        <dt>Remaining COD due</dt><dd>${money(publicData.currency, codDueNum)}${codDueNum === 0 ? ' (Prepaid)' : ''}</dd>
        <dt>Paid at</dt><dd>${escapeHtml(publicData.paid_at || '')}</dd>
      </dl>
      <div class="actions">
        <button id="sa-pdf" type="button" class="primary sp-btn-primary" style="margin-top:0">Download Invoice (PDF)</button>
        <a id="sa-report-link" class="btn-report" href="${escapeHtml(reportUrl)}">Report an Issue</a>
      </div>
      ${courierSlipHtml ? `<div class="actions" style="margin-top:.6rem"><button id="sa-print-slip" type="button">Print Courier Slip</button></div>` : ''}
      ${courierSlipHtml}
      ${deliveryHtml}
      <footer>Thank you — Secured by Social Agent. · <a class="report-footer-link" href="${escapeHtml(reportUrl)}">Report an Issue</a></footer>
    </main>
    <script>${INVOICE_PDF_SCRIPT}</script>
    <script>
      (function () {
        var button = document.getElementById('sa-pdf');
        if (button) {
          button.addEventListener('click', function () {
            window.saDownloadInvoicePdf(${serializeJsonForScript(pdfPayload)});
          });
        }
        var printBtn = document.getElementById('sa-print-slip');
        if (printBtn) {
          printBtn.addEventListener('click', function () { window.print(); });
        }
      })();
    </script>${autoRedirect}`;
  return pageShell({ title: `Paid ${publicData.invoice_no} — Social Agent`, body, data });
}

// Cancelled / expired invoice view (the 15-minute cancel button or the DO alarm).
export function renderClosedPage({ invoice, brand, reportOrigin = 'https://socialagent.site' }) {
  const publicData = invoice.public;
  const cancelled = publicData.status === 'cancelled';
  const reportUrl = buildReportUrl(publicData.invoice_no, reportOrigin);
  const data = {
    step: 2,
    initial_step: 'closed',
    brand: brand.public,
    invoice: publicData,
    zero_extra_call: true,
  };
  const body = `<main>
      ${renderSeal(brand.public?.badge_enabled === true)}
      <h1>${cancelled ? 'Invoice cancelled' : 'Invoice expired'}</h1>
      <p>${cancelled
        ? 'This invoice was cancelled. No payment was taken.'
        : 'This invoice expired before the payment was completed. No payment was taken.'}</p>
      <dl>
        <dt>Invoice</dt><dd>${escapeHtml(publicData.invoice_no)}</dd>
        <dt>Amount</dt><dd>${money(publicData.currency, publicData.payable_amount)}</dd>
        <dt>Status</dt><dd>${escapeHtml(publicData.status)}</dd>
      </dl>
      <p>You can close this page or ask the merchant for a new payment link.</p>
      <footer>Secured by Social Agent. · <a class="report-footer-link" href="${escapeHtml(reportUrl)}">Report an Issue</a></footer>
    </main>`;
  return pageShell({ title: `${cancelled ? 'Cancelled' : 'Expired'} ${publicData.invoice_no} — Social Agent`, body, data });
}

