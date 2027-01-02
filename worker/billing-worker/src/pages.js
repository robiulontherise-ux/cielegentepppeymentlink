// Platform Billing Payment Page (billing-worker)
//
// Clean, responsive (360px-1440px), white-labeled checkout page for clients paying
// Social Agent via:
//   1. Rizon (10-min unique cent session, scannable QR + editable address + Copy Address)
//   2. RedotPay (10-min unique cent session, scannable QR + safe blob Download QR)
//   3. Bangla QR / Nagad Business (Step 1 sender phone -> 10-min session + Download QR +
//      Nagad instructions + phone auto-verify; Step 3 backup TrxID ONLY after expiry/mismatch)
//
// Security:
//   - Never renders "PAID" or "Download Invoice" while invoice is unpaid/pending.
//   - Never renders a direct "Pay now" bypass button for non-zero invoices.
//   - Text-only coupon input (no QR codes on coupons).
//   - Escapes all dynamic text; never hardcodes Rizon/RedotPay destination addresses.

import { INVOICE_PDF_SCRIPT } from '../../shared/invoicePdfScript.js';
import { resolveInvoiceAmounts } from './pricing-core.js';

function esc(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function money(currency, amount) {
  const value = Number(amount);
  const text = Number.isFinite(value) ? value.toFixed(2).replace(/\.00$/, '') : '0';
  return `${esc(currency || 'BDT')} ${esc(text)}`.trim();
}

function formatDualMoney({ amount_bdt, amount_usd }) {
  const bdt = Number.isFinite(Number(amount_bdt)) ? Number(amount_bdt) : 0;
  const usd = Number.isFinite(Number(amount_usd)) ? Number(amount_usd) : 0;
  const bdtText = '৳' + bdt.toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
  const usdText = '$' + usd.toFixed(2);
  return `${bdtText} / ${usdText}`;
}

function isInvoiceConfirmedPaid(invoice) {
  const status = String(invoice?.status || '').trim().toLowerCase();
  return status === 'paid' || status === 'verified' || status === 'free_grant';
}

function initialStatusMeta(invoice) {
  const status = String(invoice?.status || 'pending').trim().toLowerCase();
  if (isInvoiceConfirmedPaid(invoice)) {
    return { key: 'paid', label: 'PAID' };
  }
  if (status === 'expired' || status === 'cancelled') {
    return { key: 'expired', label: status === 'cancelled' ? 'CANCELLED' : 'EXPIRED' };
  }
  const deadline = Date.parse(invoice?.expires_at || '');
  if (Number.isFinite(deadline) && deadline <= Date.now()) {
    return { key: 'expired', label: 'EXPIRED' };
  }
  if (status === 'verifying' || status === 'awaiting_verification') {
    return { key: 'verifying', label: 'VERIFYING' };
  }
  return { key: 'unpaid', label: 'UNPAID' };
}

const STYLES = `
  :root{
    color-scheme:dark;
    --bg:#060b16;
    --bg-accent:#0c1428;
    --card:#0f172a;
    --card-2:#131f3a;
    --line:#1f2d47;
    --line-strong:#2f4369;
    --text:#f1f5f9;
    --muted:#94a3b8;
    --green:#10b981;
    --green-soft:rgba(16,185,129,.14);
    --amber:#f59e0b;
    --amber-soft:rgba(245,158,11,.14);
    --blue:#38bdf8;
    --blue-soft:rgba(56,189,248,.14);
    --red:#f87171;
    --red-soft:rgba(248,113,113,.14);
  }
  *{box-sizing:border-box}
  html,body{margin:0;padding:0;min-height:100%}
  body{
    min-height:100vh;
    padding:1rem;
    display:flex;
    align-items:flex-start;
    justify-content:center;
    font-family:Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
    background:radial-gradient(circle at top,#111d3a 0%,var(--bg) 52%);
    color:var(--text);
    -webkit-font-smoothing:antialiased;
  }
  main{
    width:100%;
    max-width:44rem;
    margin:1rem auto 2rem;
    background:var(--card);
    border:1px solid var(--line);
    border-radius:1.25rem;
    padding:1.25rem;
    box-shadow:0 24px 60px rgba(0,0,0,.45);
  }
  @media (min-width:640px){
    body{padding:2rem 1.5rem}
    main{padding:2rem}
  }
  .top{display:flex;align-items:flex-start;justify-content:space-between;gap:.75rem;flex-wrap:wrap;margin-bottom:1.1rem}
  .brand{font-size:.75rem;letter-spacing:.08em;text-transform:uppercase;color:var(--blue);font-weight:700;margin-bottom:.25rem}
  h1{font-size:1.35rem;line-height:1.25;margin:0;font-weight:800;letter-spacing:-.01em}
  h2{font-size:1rem;margin:0 0 .35rem;font-weight:700}
  p{color:var(--muted);line-height:1.55;margin:.35rem 0;font-size:.9rem}
  .inv-no{font-size:.82rem;color:var(--muted);margin-top:.25rem;word-break:break-all}
  .inv-no strong{color:var(--text);font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
  .pill{
    display:inline-flex;align-items:center;gap:.38rem;
    font-size:.72rem;font-weight:800;letter-spacing:.06em;text-transform:uppercase;
    padding:.35rem .75rem;border-radius:999px;border:1px solid transparent;white-space:nowrap;
  }
  .pill::before{content:"";width:.45rem;height:.45rem;border-radius:999px;background:currentColor}
  .pill.unpaid,.pill.pending{color:var(--amber);background:var(--amber-soft);border-color:rgba(245,158,11,.35)}
  .pill.verifying{color:var(--blue);background:var(--blue-soft);border-color:rgba(56,189,248,.35)}
  .pill.paid{color:var(--green);background:var(--green-soft);border-color:rgba(16,185,129,.4)}
  .pill.expired{color:var(--red);background:var(--red-soft);border-color:rgba(248,113,113,.35)}

  .amount-card{
    background:linear-gradient(135deg,#13213e 0%,#0d172c 100%);
    border:1px solid var(--line-strong);
    border-radius:1rem;
    padding:1rem 1.1rem;
    display:flex;align-items:center;justify-content:space-between;gap:1rem;flex-wrap:wrap;
    margin-bottom:1rem;
  }
  .amount-label{font-size:.76rem;text-transform:uppercase;letter-spacing:.07em;color:var(--muted);font-weight:700}
  .amount-value{font-size:1.85rem;font-weight:800;color:#fff;letter-spacing:-.02em;line-height:1.1;margin-top:.15rem}
  .summary{
    border:1px solid var(--line);border-radius:.9rem;background:#0a1222;padding:.75rem .95rem;margin-bottom:1rem;
  }
  .summary-row{display:flex;justify-content:space-between;gap:1rem;padding:.28rem 0;font-size:.88rem;color:var(--muted)}
  .summary-row strong{color:var(--text);font-weight:600;text-align:right}
  .summary-row.discount strong{color:var(--green)}
  .summary-row.total{border-top:1px solid var(--line);margin-top:.35rem;padding-top:.55rem;color:var(--text);font-weight:700}
  .summary-row.total strong{color:var(--green);font-size:1rem}

  .card{
    border:1px solid var(--line);border-radius:1rem;background:#0b1326;padding:1rem;margin-bottom:1rem;
  }
  .coupon-row{display:flex;gap:.5rem;flex-wrap:wrap;margin-top:.45rem}
  .coupon-row input{
    flex:1;min-width:10rem;background:#060c19;border:1px solid var(--line-strong);border-radius:.7rem;
    color:var(--text);padding:.68rem .8rem;font:inherit;font-size:.92rem;text-transform:uppercase;
  }
  .coupon-row input:focus, .field input:focus{outline:none;border-color:var(--blue);box-shadow:0 0 0 2px rgba(56,189,248,.18)}

  .methods-title{font-size:.82rem;text-transform:uppercase;letter-spacing:.07em;color:var(--muted);font-weight:700;margin:1.1rem 0 .6rem}
  .method-grid{display:grid;grid-template-columns:1fr;gap:.65rem;margin-bottom:.9rem}
  @media (min-width:560px){.method-grid{grid-template-columns:repeat(3,1fr)}}
  .method-card{
    display:flex;flex-direction:column;align-items:flex-start;gap:.35rem;text-align:left;
    padding:.9rem;border-radius:.95rem;border:1px solid var(--line);background:var(--card-2);
    color:var(--text);cursor:pointer;transition:border-color .15s,background .15s,transform .1s;width:100%;
  }
  .method-card:hover{border-color:var(--line-strong);background:#172545}
  .method-card[aria-pressed="true"]{border-color:var(--blue);background:#112642;box-shadow:0 0 0 1px var(--blue)}
  .method-name{font-size:.98rem;font-weight:800;color:#fff}
  .method-sub{font-size:.76rem;color:var(--muted);line-height:1.35}
  .method-tag{
    margin-top:.15rem;font-size:.66rem;font-weight:700;text-transform:uppercase;letter-spacing:.05em;
    padding:.18rem .48rem;border-radius:.45rem;background:rgba(56,189,248,.12);color:var(--blue);
  }
  .method-card[data-method="nagad"] .method-tag{background:rgba(245,158,11,.14);color:var(--amber)}

  .panel{
    border:1px solid var(--line-strong);border-radius:1rem;background:#0a1222;padding:1.1rem;margin-top:.5rem;
  }
  .field{display:flex;flex-direction:column;gap:.45rem;margin-top:.65rem}
  @media (min-width:520px){.field.inline{flex-direction:row;align-items:stretch}}
  .field label{font-size:.82rem;font-weight:600;color:#cbd5e1}
  .field input{
    flex:1;min-width:0;background:#060c19;border:1px solid var(--line-strong);border-radius:.75rem;
    color:var(--text);padding:.75rem .85rem;font:inherit;font-size:.98rem;
  }

  button{
    font:inherit;font-size:.9rem;font-weight:700;cursor:pointer;
    border-radius:.75rem;border:1px solid var(--line-strong);background:#162440;color:var(--text);
    padding:.72rem 1rem;transition:background .15s,border-color .15s,opacity .15s;
  }
  button:hover:not(:disabled){background:#1e3156}
  button:disabled{opacity:.55;cursor:not-allowed}
  button.primary{background:var(--green);color:#03150c;border-color:var(--green)}
  button.primary:hover:not(:disabled){background:#34d399}
  button.accent{background:var(--blue);color:#031522;border-color:var(--blue)}
  button.accent:hover:not(:disabled){background:#7dd3fc}
  button.danger{background:transparent;color:var(--red);border-color:rgba(248,113,113,.35)}
  button.danger:hover:not(:disabled){background:var(--red-soft)}
  button.block{width:100%}

  .session-box{margin-top:.85rem;padding-top:.85rem;border-top:1px solid var(--line)}
  .qr-wrap{
    display:flex;flex-direction:column;align-items:center;gap:.65rem;
    margin:.65rem auto;padding:1rem;border-radius:.95rem;background:#0f1930;border:1px solid var(--line);
    max-width:22rem;text-align:center;
  }
  .qr{
    display:block;width:210px;height:210px;max-width:100%;object-fit:contain;
    background:#fff;border-radius:.75rem;padding:.5rem;box-shadow:0 6px 20px rgba(0,0,0,.35);
  }
  .address-box{
    width:100%;background:#060c19;border:1px solid var(--line-strong);border-radius:.75rem;
    padding:.65rem .8rem;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;
    font-size:.86rem;color:#fff;word-break:break-all;
  }
  .live-amount{
    font-size:1.55rem;font-weight:800;color:var(--green);text-align:center;
    letter-spacing:-.01em;margin:.2rem 0;
  }
  .timer-bar{
    display:flex;align-items:center;justify-content:center;gap:.45rem;
    margin:.6rem 0;padding:.5rem .75rem;border-radius:.7rem;
    background:var(--amber-soft);border:1px solid rgba(245,158,11,.35);
    color:var(--amber);font-weight:700;font-size:.88rem;
  }
  .timer-bar.expired{background:var(--red-soft);border-color:rgba(248,113,113,.35);color:var(--red)}
  .instructions{
    font-size:.84rem;color:#cbd5e1;background:rgba(56,189,248,.07);border:1px solid rgba(56,189,248,.22);
    border-radius:.75rem;padding:.7rem .85rem;line-height:1.5;margin:.55rem 0;
  }
  .btn-row{display:flex;gap:.55rem;flex-wrap:wrap;margin-top:.55rem;width:100%}
  .btn-row button{flex:1;min-width:8rem}

  .backup-box{
    margin-top:.85rem;padding:.85rem;border-radius:.85rem;
    border:1px solid rgba(245,158,11,.4);background:rgba(245,158,11,.06);
  }
  .backup-box h3{margin:0 0 .25rem;font-size:.9rem;color:var(--amber)}

  .paid-card{
    border:1px solid rgba(16,185,129,.45);
    background:linear-gradient(135deg,rgba(16,185,129,.12),rgba(15,23,42,.95));
    border-radius:1rem;padding:1.35rem;text-align:center;margin:1rem 0;
  }
  .paid-icon{
    width:3rem;height:3rem;border-radius:999px;margin:0 auto .65rem;
    display:flex;align-items:center;justify-content:center;
    background:var(--green);color:#03150c;font-size:1.5rem;font-weight:900;
  }
  .paid-card h2{color:#fff;font-size:1.2rem;margin-bottom:.25rem}
  .paid-meta{font-size:.84rem;color:#cbd5e1;margin:.35rem 0 1rem;word-break:break-all}

  .actions{display:flex;gap:.6rem;flex-wrap:wrap;margin-top:1rem}
  .actions button{flex:1;min-width:10rem}
  .msg{
    margin-top:.65rem;padding:.6rem .75rem;border-radius:.65rem;font-size:.84rem;line-height:1.45;
  }
  .msg.error{background:var(--red-soft);border:1px solid rgba(248,113,113,.35);color:#fecaca}
  .msg.ok{background:var(--green-soft);border:1px solid rgba(16,185,129,.35);color:#a7f3d0}
  .msg.info{background:var(--blue-soft);border:1px solid rgba(56,189,248,.35);color:#bae6fd}
  .hint{font-size:.78rem;color:var(--muted);margin-top:.55rem}
  footer{margin-top:1.25rem;padding-top:.85rem;border-top:1px solid var(--line);font-size:.72rem;color:var(--muted);text-align:center}
  [hidden]{display:none!important}
`;

export function invoicePage({
  invoice,
  payMethods = [],
  showCouponBox = false,
  applyCouponUrl = '',
  payUrl = '',
  cancelUrl = '',
  receiptUrl = '',
  sig = '',
  ts = '',
}) {
  const statusMeta = initialStatusMeta(invoice);
  const confirmedPaid = isInvoiceConfirmedPaid(invoice);
  const rawStatus = String(invoice?.status || 'pending').trim().toLowerCase();
  const pending = rawStatus === 'pending' && statusMeta.key !== 'expired';
  const items = Array.isArray(invoice?.items) ? invoice.items : [];
  const methodsList = Array.isArray(payMethods) ? payMethods : [];
  const methodMap = new Map(methodsList.map((entry) => [entry.method, entry]));

  const rizonCfg = methodMap.get('rizon') || null;
  const redotCfg = methodMap.get('redotpay') || null;
  const nagadCfg = methodMap.get('nagad') || methodMap.get('bangla_qr') || null;

  const hasConfiguredList = methodsList.length > 0;
  const showRizon = !hasConfiguredList || Boolean(rizonCfg);
  const showRedot = !hasConfiguredList || Boolean(redotCfg);
  const showNagad = !hasConfiguredList || Boolean(nagadCfg);

  const rizonAddress = String(rizonCfg?.address || rizonCfg?.account_id || '').trim();
  const rizonQr = String(rizonCfg?.qr_image_url || '').trim();
  const redotQr = String(redotCfg?.qr_image_url || '').trim();
  const nagadQr = String(nagadCfg?.qr_image_url || '').trim();

  const coupon = invoice?.meta?.coupon && typeof invoice.meta.coupon === 'object' ? invoice.meta.coupon : null;
  const grossAmount = coupon ? Number(coupon.gross_amount || invoice.amount) : Number(invoice.amount);
  const couponDiscount = coupon ? Number(coupon.discount_amount || 0) : 0;
  const freeGrant = invoice?.meta?.free_grant?.active === true;
  const isFree = !(Number(invoice?.amount) > 0);
  const dual = resolveInvoiceAmounts(invoice);
  const bdtPayableText = `৳${dual.amount_bdt.toFixed(2).replace(/\.00$/, '')}`;
  const usdPayableText = `$${dual.amount_usd.toFixed(2)}`;

  const data = {
    invoice_no: invoice.invoice_no,
    status: confirmedPaid ? String(invoice.status || 'paid').toLowerCase() : rawStatus,
    client_id: invoice.client_id || '',
    kind: invoice.kind || 'services',
    currency: invoice.currency || 'BDT',
    amount: invoice.amount,
    amount_bdt: dual.amount_bdt,
    amount_usd: dual.amount_usd,
    sig,
    ts,
    product_name: invoice.kind === 'edtech_topup'
      ? `${invoice.meta?.kind === 'live' ? 'Live class' : 'Video'} top-up (${invoice.meta?.minutes || 0} minutes)`
      : items.map((item) => item.name || item.service_id).join(', '),
    product_price: grossAmount,
    delivery_fee: 0,
    coupon_code: coupon?.code || '',
    coupon_discount: couponDiscount,
    payable_amount: invoice.amount,
    cod_due: 0,
    free_grant: freeGrant,
    trx_id: confirmedPaid ? (invoice.trx_id || '') : '',
    created_at: invoice.created_at || '',
    paid_at: confirmedPaid ? (invoice.paid_at || '') : '',
    cancel_deadline: invoice.cancel_deadline || invoice.expires_at || '',
    receipt_url: receiptUrl || '',
    methods: {
      rizon: { qr_image_url: rizonQr, address: rizonAddress, label: rizonCfg?.label || 'Rizon' },
      redotpay: { qr_image_url: redotQr, label: redotCfg?.label || 'RedotPay' },
      nagad: { qr_image_url: nagadQr, label: nagadCfg?.label || 'Bangla QR (Nagad Business)' },
    },
  };

  const itemRows = items.length
    ? items.map((item) => `<div class="summary-row"><span>${esc(item.name || item.service_id)}</span><strong>${money(invoice.currency, item.price)}</strong></div>`).join('')
    : `<div class="summary-row"><span>${esc(invoice.meta?.package_name || 'Service order')}</span><strong>${money(invoice.currency, invoice.amount)}</strong></div>`;
  const couponRow = coupon
    ? `<div class="summary-row discount"><span>Coupon ${esc(coupon.code || '')} (${esc(coupon.discount_pct ?? 0)}% off)</span><strong>-${money(invoice.currency, couponDiscount)}</strong></div>`
    : '';
  const freeGrantRow = freeGrant
    ? `<div class="summary-row discount"><span>Free Grant</span><strong>${esc(invoice.currency || 'BDT')} 0</strong></div>`
    : '';

  const couponBoxHtml = pending && showCouponBox && !freeGrant && applyCouponUrl
    ? `<section class="card" aria-label="Coupon code">
         <div class="amount-label">Have a coupon code?</div>
         <div class="coupon-row">
           <input id="couponCode" type="text" inputmode="text" placeholder="Enter text coupon code" autocomplete="off" maxlength="40" />
           <button id="couponApply" type="button">Apply</button>
         </div>
         <p id="couponMsg" class="msg error" hidden></p>
       </section>`
    : '';

  const paidViewHtml = confirmedPaid
    ? `<section class="paid-card" id="paidView" aria-live="polite">
         <div class="paid-icon" aria-hidden="true">&#10003;</div>
         <h2>Payment Confirmed</h2>
         <p class="paid-meta">
           Invoice <strong>${esc(invoice.invoice_no)}</strong> is verified and marked <strong>PAID</strong>.
           ${invoice.trx_id ? `<br />Reference: <strong>${esc(invoice.trx_id)}</strong>` : ''}
         </p>
         <button id="pdf" class="primary" type="button">Download Invoice</button>
       </section>`
    : '';

  const freeActivateHtml = pending && isFree
    ? `<section class="card">
         <h2>No payment required</h2>
         <p>Your invoice total is ${money(invoice.currency, 0)}. Click below to activate your service.</p>
         <div class="actions">
           <button id="payFree" class="primary" type="button">Activate Free Service</button>
           <button id="cancel" class="danger" type="button">Cancel invoice</button>
         </div>
         <p class="hint">Cancel is available for 15 minutes. <span id="timer"></span></p>
       </section>`
    : '';

  const methodCards = [
    showRizon ? `<button type="button" class="method-card" data-method="rizon" aria-pressed="false">
      <span class="method-name">Rizon</span>
      <span class="method-sub">Pay in USD · ${esc(usdPayableText)} (+ unique .0001–.0099)</span>
      <span class="method-tag">USD · 10-min auto verify</span>
    </button>` : '',
    showRedot ? `<button type="button" class="method-card" data-method="redotpay" aria-pressed="false">
      <span class="method-name">RedotPay</span>
      <span class="method-sub">Pay in USD · ${esc(usdPayableText)} (+ unique .0001–.0099)</span>
      <span class="method-tag">USD · 10-min auto verify</span>
    </button>` : '',
    showNagad ? `<button type="button" class="method-card" data-method="nagad" aria-pressed="false">
      <span class="method-name">Bangla QR (Nagad Business)</span>
      <span class="method-sub">Pay in BDT · ${esc(bdtPayableText)}</span>
      <span class="method-tag">BDT · 10-min live session</span>
    </button>` : '',
  ].filter(Boolean).join('');

  const directPayHtml = pending && !isFree
    ? `<section aria-label="Payment methods">
         <div class="methods-title">Select a payment method</div>
         <div class="method-grid">${methodCards}</div>

         <div id="panelRizon" class="panel" hidden>
           <h2>Pay with Rizon (USD)</h2>
           <p>Pay in <strong>USD (${esc(usdPayableText)})</strong>. Start a 10-minute live session to receive your exact unique micro-decimal amount (.0001–.0099) for instant auto-verification.</p>
           <div class="actions" style="margin-top:.7rem">
             <button id="rizonStart" class="accent" type="button">Start 10-Minute Live Session</button>
           </div>
           <div id="rizonSession" class="session-box" hidden>
             <div id="rizonAmount" class="live-amount"></div>
             <div class="btn-row"><button id="rizonCopyAmount" type="button">Copy Amount</button></div>
             <div id="rizonTimer" class="timer-bar">Live for 10m 00s</div>
             <div class="qr-wrap">
               <img id="rizonQr" class="qr" alt="Rizon QR" src="${esc(rizonQr)}" ${rizonQr ? '' : 'hidden'} />
               <div id="rizonAddressWrap" style="width:100%" ${rizonAddress ? '' : 'hidden'}>
                 <div class="amount-label" style="margin-bottom:.3rem">Rizon Address / Wallet / Pay ID</div>
                 <div id="rizonAddress" class="address-box">${esc(rizonAddress)}</div>
                 <div class="btn-row"><button id="rizonCopyAddress" class="accent" type="button">Copy Address</button></div>
               </div>
             </div>
             <p id="rizonNote" class="instructions"></p>
           </div>
         </div>

         <div id="panelRedot" class="panel" hidden>
           <h2>Pay with RedotPay (USD)</h2>
           <p>Pay in <strong>USD (${esc(usdPayableText)})</strong>. Start a 10-minute live session to receive your exact unique micro-decimal amount (.0001–.0099) for instant auto-verification.</p>
           <div class="actions" style="margin-top:.7rem">
             <button id="redotStart" class="accent" type="button">Start 10-Minute Live Session</button>
           </div>
           <div id="redotSession" class="session-box" hidden>
             <div id="redotAmount" class="live-amount"></div>
             <div class="btn-row"><button id="redotCopyAmount" type="button">Copy Amount</button></div>
             <div id="redotTimer" class="timer-bar">Live for 10m 00s</div>
             <div class="qr-wrap">
               <img id="redotQr" class="qr" alt="RedotPay QR" src="${esc(redotQr)}" ${redotQr ? '' : 'hidden'} />
               <div class="btn-row"><button id="redotDownload" class="accent" type="button">Download QR</button></div>
             </div>
             <p id="redotNote" class="instructions"></p>
           </div>
         </div>

         <div id="panelNagad" class="panel" hidden>
           <h2>Pay with Bangla QR (Nagad Business · BDT)</h2>
           <div id="nagadStep1">
             <p>Pay in <strong>BDT (${esc(bdtPayableText)})</strong>. Step 1: Enter the mobile number you will send money from to lock your 10-minute live session.</p>
             <div class="field inline">
               <input id="nagadPhone" type="tel" inputmode="numeric" placeholder="01XXXXXXXXX" maxlength="14" autocomplete="tel" />
               <button id="nagadStart" class="primary" type="button">Start 10-Minute Live Session</button>
             </div>
           </div>
           <div id="nagadSession" class="session-box" hidden>
             <div id="nagadAmount" class="live-amount"></div>
             <div id="nagadTimer" class="timer-bar">Live for 10m 00s</div>
             <div class="qr-wrap">
               <img id="nagadQr" class="qr" alt="Bangla QR (Nagad Business)" src="${esc(nagadQr)}" ${nagadQr ? '' : 'hidden'} />
               <div class="btn-row">
                 <button id="nagadDownload" class="accent" type="button">Download QR</button>
                 <button id="nagadCopyAmount" type="button">Copy Amount</button>
               </div>
             </div>
             <p class="instructions">
               Scan with Nagad App within 10 minutes, OR click <strong>Download QR</strong> and upload the QR image in Nagad App to pay.
               Payment auto-verifies by matching your sender number &mdash; no TrxID needed during the live session.
             </p>
             <div id="nagadBackupBox" class="backup-box" hidden>
               <h3>Session Expired &mdash; Backup TrxID Verification</h3>
               <p>If you already completed the transfer after the 10-minute window or from a different number, enter your Nagad Transaction ID below.</p>
               <div class="field inline">
                 <input id="nagadTrxInput" type="text" placeholder="Enter Nagad TrxID" maxlength="40" autocomplete="off" />
                 <button id="nagadTrxSubmit" class="accent" type="button">Verify TrxID</button>
               </div>
               <p id="nagadTrxMsg" class="msg error" hidden></p>
             </div>
           </div>
         </div>

         <p id="payError" class="msg error" hidden></p>
         <div class="actions">
           <button id="cancel" class="danger" type="button">Cancel invoice</button>
         </div>
         <p class="hint">Cancel is available for 15 minutes. <span id="timer"></span></p>
       </section>`
    : '';

  const closedHtml = !pending && !confirmedPaid
    ? `<section class="card">
         <h2>Invoice ${esc(statusMeta.label)}</h2>
         <p>This invoice is ${esc(statusMeta.label.toLowerCase())}. No payment has been verified.</p>
       </section>`
    : '';

  const body = `<main>
      <div class="top">
        <div>
          <div class="brand">Social Agent Billing</div>
          <h1>${esc(invoice.kind === 'edtech_topup' ? 'EdTech top-up invoice' : 'Platform service invoice')}</h1>
          <div class="inv-no">Invoice <strong>${esc(invoice.invoice_no)}</strong></div>
        </div>
        <span id="statusPill" class="pill ${esc(statusMeta.key)}">${esc(statusMeta.label)}</span>
      </div>

      <div class="amount-card">
        <div>
          <div class="amount-label">${confirmedPaid ? 'Amount Paid' : 'Amount Due'}</div>
          <div class="amount-value">${esc(formatDualMoney(dual))}</div>
          <div class="hint" style="margin-top:.2rem">BDT for Bangla QR (Nagad) &middot; USD for Rizon &amp; RedotPay (1 USD = ৳125)</div>
        </div>
        <div style="text-align:right">
          <div class="amount-label">Verification</div>
          <div style="font-size:.86rem;font-weight:700;color:${confirmedPaid ? 'var(--green)' : 'var(--muted)'};margin-top:.2rem">
            ${confirmedPaid ? 'Server Verified' : 'Awaiting Payment'}
          </div>
        </div>
      </div>

      <div class="summary">
        ${itemRows}${couponRow}${freeGrantRow}
        <div class="summary-row total"><span>Total ${confirmedPaid ? 'Paid' : 'Due'}</span><strong>${esc(formatDualMoney(dual))}</strong></div>
      </div>

      ${paidViewHtml}
      ${couponBoxHtml}
      ${freeActivateHtml}
      ${directPayHtml}
      ${closedHtml}

      <p id="error" class="msg error" hidden></p>
      <footer>Secured by Social Agent &middot; Invoices are confirmed only after real payment verification.</footer>
    </main>
    ${confirmedPaid ? `<script>${INVOICE_PDF_SCRIPT}</script>` : ''}
    <script>
      (function () {
        var data = ${JSON.stringify(data).replace(/</g, '\\u003c')};
        var errorEl = document.getElementById('error');
        var payErrorEl = document.getElementById('payError');
        var statusPill = document.getElementById('statusPill');
        var activeTimers = {};
        var activePoll = null;
        var currentNagadSessionId = '';

        function setStatusPill(key, label) {
          if (!statusPill) return;
          statusPill.className = 'pill ' + key;
          statusPill.textContent = label;
        }
        function showMsg(el, text, cls) {
          if (!el) return;
          el.className = 'msg ' + (cls || 'error');
          el.textContent = text;
          el.hidden = !text;
        }
        function fail(text) { showMsg(errorEl, text, 'error'); }
        function payFail(text) { showMsg(payErrorEl, text, 'error'); }
        function post(url, payload) {
          return fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload || {}),
          }).then(function (res) {
            return res.json().catch(function () { return {}; }).then(function (json) {
              return { ok: res.ok, status: res.status, data: json || {} };
            });
          });
        }

        ${confirmedPaid ? `// Only present inside the confirmed PAID view
        var pdfBtn = document.getElementById('pdf');
        if (pdfBtn) {
          pdfBtn.addEventListener('click', function () {
            if (typeof window.saDownloadInvoicePdf === 'function') {
              var ok = window.saDownloadInvoicePdf(data);
              if (ok === false) fail('Invoice receipt is locked until payment is verified.');
            }
          });
        }` : ''}

        // Text-only coupon box (no QR codes)
        var couponApply = document.getElementById('couponApply');
        if (couponApply) {
          couponApply.addEventListener('click', function () {
            var input = document.getElementById('couponCode');
            var msg = document.getElementById('couponMsg');
            var code = (input && input.value ? input.value : '').trim();
            if (!code) { showMsg(msg, 'Enter a text coupon code.', 'error'); return; }
            couponApply.disabled = true;
            post(${JSON.stringify(applyCouponUrl)}, { coupon_code: code }).then(function (result) {
              if (!result.ok || !result.data.invoice_url) {
                throw new Error(result.data.message || result.data.error || 'Coupon could not be applied.');
              }
              window.location.href = result.data.invoice_url;
            }).catch(function (err) {
              couponApply.disabled = false;
              showMsg(msg, err && err.message ? err.message : 'Coupon failed.', 'error');
            });
          });
        }

        // Free Grant / 100% coupon activation (ONLY rendered when amount <= 0)
        var payFree = document.getElementById('payFree');
        if (payFree) {
          payFree.addEventListener('click', function () {
            payFree.disabled = true;
            post(${JSON.stringify(payUrl)}, {}).then(function (result) {
              if (!result.ok) throw new Error(result.data.message || 'Activation failed.');
              window.location.reload();
            }).catch(function (err) {
              payFree.disabled = false;
              fail(err && err.message ? err.message : 'Activation failed.');
            });
          });
        }

        // 15-minute cancel invoice
        var cancelBtn = document.getElementById('cancel');
        if (cancelBtn) {
          cancelBtn.addEventListener('click', function () {
            if (!window.confirm('Cancel this invoice?')) return;
            cancelBtn.disabled = true;
            post(${JSON.stringify(cancelUrl)}, {}).then(function (result) {
              if (!result.ok) throw new Error(result.data.message || 'Cancel failed.');
              window.location.reload();
            }).catch(function (err) {
              cancelBtn.disabled = false;
              fail(err && err.message ? err.message : 'Cancel failed.');
            });
          });
        }
        var cancelTimer = document.getElementById('timer');
        if (cancelTimer && data.cancel_deadline) {
          var deadline = Date.parse(data.cancel_deadline);
          var tickCancel = function () {
            var left = deadline - Date.now();
            if (!(left > 0)) {
              cancelTimer.textContent = 'The cancel window has closed.';
              if (cancelBtn) cancelBtn.hidden = true;
              return;
            }
            var m = Math.floor(left / 60000);
            var s = Math.floor((left % 60000) / 1000);
            cancelTimer.textContent = m + 'm ' + (s < 10 ? '0' : '') + s + 's left.';
            setTimeout(tickCancel, 1000);
          };
          tickCancel();
        }

        function copyText(text, button) {
          if (!text) return;
          var flash = function () {
            if (!button) return;
            var old = button.getAttribute('data-label') || button.textContent;
            button.setAttribute('data-label', old);
            button.textContent = 'Copied!';
            setTimeout(function () { button.textContent = old; }, 1600);
          };
          if (navigator.clipboard && window.isSecureContext) {
            navigator.clipboard.writeText(text).then(flash, function () { fallbackCopy(text, flash); });
          } else {
            fallbackCopy(text, flash);
          }
        }
        function fallbackCopy(text, done) {
          var area = document.createElement('textarea');
          area.value = text;
          area.setAttribute('readonly', '');
          area.style.position = 'fixed';
          area.style.opacity = '0';
          document.body.appendChild(area);
          area.select();
          try { document.execCommand('copy'); } catch (e) {}
          area.remove();
          done();
        }
        function downloadQrBlob(imgId, filename) {
          var img = document.getElementById(imgId);
          if (!img || !img.src) return;
          fetch(img.src, { mode: 'cors' })
            .then(function (res) { if (!res.ok) throw new Error('fetch'); return res.blob(); })
            .then(function (blob) {
              var url = URL.createObjectURL(blob);
              var link = document.createElement('a');
              link.href = url;
              link.download = filename || 'qr-code.png';
              document.body.appendChild(link);
              link.click();
              link.remove();
              setTimeout(function () { URL.revokeObjectURL(url); }, 2500);
            })
            .catch(function () {
              var link = document.createElement('a');
              link.href = img.src;
              link.download = filename || 'qr-code.png';
              link.target = '_blank';
              link.rel = 'noopener';
              document.body.appendChild(link);
              link.click();
              link.remove();
            });
        }

        function startCountdown(key, el, expiresAt, onExpire) {
          if (activeTimers[key]) { clearTimeout(activeTimers[key]); delete activeTimers[key]; }
          if (!el || !expiresAt) return;
          var end = Date.parse(expiresAt);
          el.classList.remove('expired');
          var tick = function () {
            var left = end - Date.now();
            if (!(left > 0)) {
              el.classList.add('expired');
              el.textContent = 'Session expired';
              setStatusPill('expired', 'EXPIRED');
              if (typeof onExpire === 'function') onExpire();
              return;
            }
            var mins = Math.floor(left / 60000);
            var secs = Math.floor((left % 60000) / 1000);
            el.textContent = 'Live for ' + mins + 'm ' + (secs < 10 ? '0' : '') + secs + 's';
            activeTimers[key] = setTimeout(tick, 1000);
          };
          tick();
        }

        function revealNagadBackup() {
          var box = document.getElementById('nagadBackupBox');
          if (box) box.hidden = false;
        }

        function stopPolling() {
          if (activePoll) { clearTimeout(activePoll); activePoll = null; }
        }
        function pollSession(id, method) {
          stopPolling();
          fetch('/api/pay/sessions/' + encodeURIComponent(id), { headers: { accept: 'application/json' } })
            .then(function (res) { return res.json().catch(function () { return {}; }); })
            .then(function (json) {
              var session = json && json.session;
              if (session && session.paid) {
                setStatusPill('paid', 'PAID');
                window.location.reload();
                return;
              }
              if (session && session.status === 'expired') {
                setStatusPill('expired', 'EXPIRED');
                if (method === 'nagad') revealNagadBackup();
                else payFail('The 10-minute session expired. Please start a new session.');
                return;
              }
              activePoll = setTimeout(function () { pollSession(id, method); }, 3000);
            })
            .catch(function () {
              activePoll = setTimeout(function () { pollSession(id, method); }, 5000);
            });
        }

        function startSession(method, senderPhone) {
          if (payErrorEl) payErrorEl.hidden = true;
          var payload = { invoice_no: data.invoice_no, method: method, sig: data.sig, ts: data.ts };
          if (senderPhone) payload.sender_phone = senderPhone;
          return post('/api/pay/sessions', payload).then(function (res) {
            if (!res.ok || !res.data.ok) {
              throw new Error(res.data.message || res.data.error || 'Could not start the 10-minute live session.');
            }
            return res.data;
          });
        }

        // Method card selector
        var panels = {
          rizon: document.getElementById('panelRizon'),
          redotpay: document.getElementById('panelRedot'),
          nagad: document.getElementById('panelNagad'),
        };
        var cards = document.querySelectorAll('.method-card[data-method]');
        function selectMethod(method) {
          for (var i = 0; i < cards.length; i += 1) {
            cards[i].setAttribute('aria-pressed', cards[i].getAttribute('data-method') === method ? 'true' : 'false');
          }
          Object.keys(panels).forEach(function (k) {
            if (panels[k]) panels[k].hidden = k !== method;
          });
          if (payErrorEl) payErrorEl.hidden = true;
        }
        for (var i = 0; i < cards.length; i += 1) {
          cards[i].addEventListener('click', function () {
            selectMethod(this.getAttribute('data-method'));
          });
        }
        if (cards.length) {
          selectMethod(cards[0].getAttribute('data-method'));
        }

        // Rizon session
        var rizonCopyInitial = document.getElementById('rizonCopyAddress');
        var rizonAddrInitial = document.getElementById('rizonAddress');
        if (rizonCopyInitial && rizonAddrInitial && rizonAddrInitial.textContent.trim()) {
          rizonCopyInitial.onclick = function () { copyText(rizonAddrInitial.textContent.trim(), this); };
        }
        var rizonStart = document.getElementById('rizonStart');
        if (rizonStart) {
          rizonStart.addEventListener('click', function () {
            rizonStart.disabled = true;
            startSession('rizon', '').then(function (json) {
              var s = json.session;
              setStatusPill('verifying', 'VERIFYING');
              document.getElementById('rizonSession').hidden = false;
              var rizonExact = s.display_amount || s.amount_str || s.copy_amount || String(s.amount);
              document.getElementById('rizonAmount').textContent = (s.currency || 'USD') + ' ' + rizonExact;
              document.getElementById('rizonNote').textContent = s.note || '';
              var qr = document.getElementById('rizonQr');
              if (qr && json.qr_image_url) { qr.src = json.qr_image_url; qr.hidden = false; }
              var address = json.address || json.account_id || (data.methods && data.methods.rizon && data.methods.rizon.address) || '';
              var addrWrap = document.getElementById('rizonAddressWrap');
              var addrBox = document.getElementById('rizonAddress');
              var copyAddrBtn = document.getElementById('rizonCopyAddress');
              if (addrWrap && addrBox) {
                if (address) {
                  addrBox.textContent = address;
                  addrWrap.hidden = false;
                  if (copyAddrBtn) copyAddrBtn.onclick = function () { copyText(address, this); };
                } else {
                  addrBox.textContent = '';
                  addrWrap.hidden = true;
                }
              }
              document.getElementById('rizonCopyAmount').onclick = function () { copyText(s.copy_amount, this); };
              startCountdown('rizon', document.getElementById('rizonTimer'), s.expires_at, function () {
                stopPolling();
                payFail('Your Rizon 10-minute session expired. Start a new session to get a fresh amount.');
              });
              pollSession(s.session_id, 'rizon');
            }).catch(function (err) {
              payFail(err && err.message ? err.message : 'Could not start Rizon session.');
            }).finally(function () { rizonStart.disabled = false; });
          });
        }

        // RedotPay session
        var redotStart = document.getElementById('redotStart');
        if (redotStart) {
          redotStart.addEventListener('click', function () {
            redotStart.disabled = true;
            startSession('redotpay', '').then(function (json) {
              var s = json.session;
              setStatusPill('verifying', 'VERIFYING');
              document.getElementById('redotSession').hidden = false;
              var redotExact = s.display_amount || s.amount_str || s.copy_amount || String(s.amount);
              document.getElementById('redotAmount').textContent = (s.currency || 'USD') + ' ' + redotExact;
              document.getElementById('redotNote').textContent = s.note || '';
              var qr = document.getElementById('redotQr');
              if (qr && json.qr_image_url) { qr.src = json.qr_image_url; qr.hidden = false; }
              document.getElementById('redotCopyAmount').onclick = function () { copyText(s.copy_amount, this); };
              document.getElementById('redotDownload').onclick = function () { downloadQrBlob('redotQr', 'redotpay-qr.png'); };
              startCountdown('redotpay', document.getElementById('redotTimer'), s.expires_at, function () {
                stopPolling();
                payFail('Your RedotPay 10-minute session expired. Start a new session to get a fresh amount.');
              });
              pollSession(s.session_id, 'redotpay');
            }).catch(function (err) {
              payFail(err && err.message ? err.message : 'Could not start RedotPay session.');
            }).finally(function () { redotStart.disabled = false; });
          });
        }

        // Bangla QR (Nagad Business) — Step 1 sender phone -> Step 2 QR + countdown -> Step 3 backup TrxID after expiry
        var nagadStart = document.getElementById('nagadStart');
        if (nagadStart) {
          nagadStart.addEventListener('click', function () {
            var input = document.getElementById('nagadPhone');
            var phone = (input && input.value ? input.value : '').replace(/[^0-9]/g, '');
            if (!/^01[3-9][0-9]{8}$/.test(phone) && !/^8801[3-9][0-9]{8}$/.test(phone)) {
              payFail('Enter a valid 11-digit Nagad sender mobile number (01XXXXXXXXX).');
              return;
            }
            nagadStart.disabled = true;
            startSession('nagad', phone).then(function (json) {
              var s = json.session;
              currentNagadSessionId = s.session_id;
              setStatusPill('verifying', 'VERIFYING');
              document.getElementById('nagadSession').hidden = false;
              var backup = document.getElementById('nagadBackupBox');
              if (backup) backup.hidden = true;
              var qr = document.getElementById('nagadQr');
              if (qr && json.qr_image_url) { qr.src = json.qr_image_url; qr.hidden = false; }
              var nagadExact = s.display_amount || s.amount_str || Number(s.amount).toFixed(2);
              document.getElementById('nagadAmount').textContent = 'BDT ' + nagadExact;
              document.getElementById('nagadCopyAmount').onclick = function () { copyText(s.copy_amount, this); };
              document.getElementById('nagadDownload').onclick = function () { downloadQrBlob('nagadQr', 'bangla-qr-nagad.png'); };
              startCountdown('nagad', document.getElementById('nagadTimer'), s.expires_at, function () {
                stopPolling();
                revealNagadBackup();
              });
              pollSession(s.session_id, 'nagad');
            }).catch(function (err) {
              payFail(err && err.message ? err.message : 'Could not start the Bangla QR live session.');
            }).finally(function () { nagadStart.disabled = false; });
          });
        }

        // Backup TrxID verification (fail-closed server-side; ONLY revealed after expiry/mismatch)
        var nagadTrxSubmit = document.getElementById('nagadTrxSubmit');
        if (nagadTrxSubmit) {
          nagadTrxSubmit.addEventListener('click', function () {
            var input = document.getElementById('nagadTrxInput');
            var msg = document.getElementById('nagadTrxMsg');
            var trx = (input && input.value ? input.value : '').trim();
            if (!trx || trx.length < 6) {
              showMsg(msg, 'Enter a valid Transaction ID (at least 6 characters).', 'error');
              return;
            }
            if (!currentNagadSessionId) {
              showMsg(msg, 'Start a Bangla QR session first.', 'error');
              return;
            }
            nagadTrxSubmit.disabled = true;
            showMsg(msg, '', 'info');
            post('/api/pay/sessions/' + encodeURIComponent(currentNagadSessionId) + '/verify-trx', {
              trx_id: trx,
              sig: data.sig,
              ts: data.ts,
            }).then(function (result) {
              if (!result.ok || !result.data.paid) {
                throw new Error(result.data.message || 'Transaction ID could not be verified.');
              }
              setStatusPill('paid', 'PAID');
              window.location.reload();
            }).catch(function (err) {
              nagadTrxSubmit.disabled = false;
              showMsg(msg, err && err.message ? err.message : 'Transaction ID could not be verified.', 'error');
            });
          });
        }
      })();
    </script>`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
    <title>Invoice ${esc(invoice.invoice_no)} &mdash; Social Agent</title>
    <style>${STYLES}</style></head><body>${body}</body></html>`;
}

export function errorPage(title, message) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
    <title>${esc(title)} &mdash; Social Agent</title><style>${STYLES}</style></head>
    <body><main><h1>${esc(title)}</h1><p>${esc(message)}</p></main></body></html>`;
}
