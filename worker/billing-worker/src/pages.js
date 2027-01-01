// Minimal invoice page for billingworker (pending invoice Cancel + Pay).
// Every dynamic value is escaped; the invoice PDF is generated client-side.

import { INVOICE_PDF_SCRIPT } from '../../shared/invoicePdfScript.js';

const GREEN = '#10b981';
const AMBER = '#f59e0b';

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
  return `${esc(currency || '')} ${esc(text)}`.trim();
}

const STYLES = `
  :root{color-scheme:dark;--bg:#0b1120;--card:#111c33;--text:#e2e8f0;--muted:#94a3b8;--line:#1e293b;--green:${GREEN};--amber:${AMBER}}
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;padding:1.25rem;display:flex;align-items:center;justify-content:center;
    font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--bg);color:var(--text)}
  main{width:100%;max-width:32rem;background:var(--card);border:1px solid var(--line);border-radius:1rem;padding:1.5rem}
  h1{font-size:1.15rem;margin:0 0 .35rem}
  p{color:var(--muted);line-height:1.6;margin:.35rem 0}
  .pill{display:inline-block;font-size:.65rem;letter-spacing:.05em;text-transform:uppercase;padding:.15rem .5rem;
    border-radius:999px;border:1px solid var(--line);color:var(--muted)}
  .pill.paid{color:var(--green);border-color:var(--green)}
  .pill.pending{color:var(--amber);border-color:var(--amber)}
  .rows{margin:1rem 0;border:1px solid var(--line);border-radius:.7rem;padding:.6rem .8rem;font-size:.9rem}
  .row{display:flex;justify-content:space-between;gap:1rem;padding:.2rem 0;color:var(--muted)}
  .row strong{color:var(--text)}
  .row.total strong{color:var(--green);font-size:1.05rem}
  button{font:inherit;cursor:pointer;border-radius:.7rem;border:1px solid var(--line);background:#16233d;color:var(--text);
    padding:.7rem 1rem;font-weight:600}
  button.primary{background:var(--green);color:#04140c;border-color:var(--green)}
  button.danger{color:#fca5a5}
  .actions{display:flex;gap:.6rem;flex-wrap:wrap;margin-top:1rem}
  .actions button{flex:1;min-width:9rem}
  .hint{font-size:.78rem;color:var(--muted);margin-top:.6rem}
  .paybox{margin:1rem 0;border:1px solid var(--line);border-radius:.8rem;padding:.8rem}
  .paybox h2{font-size:.9rem;margin:.2rem 0 .5rem}
  .paybox .field{display:flex;gap:.5rem;flex-wrap:wrap}
  .paybox input{flex:1;min-width:8rem;background:#0a0f1c;border:1px solid var(--line);border-radius:.6rem;color:var(--text);padding:.6rem .7rem;font:inherit}
  .paybox .row2{display:flex;gap:.5rem;flex-wrap:wrap;margin-top:.5rem}
  .paybox .row2 button{flex:1;min-width:7rem}
  .qr{display:block;width:200px;height:200px;margin:.6rem auto;background:#fff;border-radius:.6rem;padding:.4rem}
  .amount{font-size:1.4rem;font-weight:700;color:var(--green);text-align:center;margin:.3rem 0}
  .note{font-size:.78rem;color:var(--muted);line-height:1.5;margin:.3rem 0}
  .timer{font-size:.8rem;color:var(--amber);text-align:center}
  .paid{color:var(--green);font-weight:700;text-align:center}
  footer{margin-top:1rem;font-size:.7rem;color:var(--muted)}
  [hidden]{display:none!important}
`;

export function invoicePage({ invoice, payMethods = [], showCouponBox = false, applyCouponUrl = '', payUrl, cancelUrl, sig = '', ts = '' }) {
  const status = String(invoice.status || 'pending');
  const pending = status === 'pending';
  const items = Array.isArray(invoice.items) ? invoice.items : [];
  const methodMap = new Map((Array.isArray(payMethods) ? payMethods : []).map((entry) => [entry.method, entry]));
  const nagadConfig = methodMap.get('nagad') || methodMap.get('bangla_qr') || null;
  const coupon = invoice?.meta?.coupon && typeof invoice.meta.coupon === 'object' ? invoice.meta.coupon : null;
  const grossAmount = coupon ? Number(coupon.gross_amount || invoice.amount) : Number(invoice.amount);
  const couponDiscount = coupon ? Number(coupon.discount_amount || 0) : 0;
  const data = {
    invoice_no: invoice.invoice_no,
    status,
    client_id: invoice.client_id || '',
    kind: invoice.kind || 'services',
    currency: invoice.currency,
    amount: invoice.amount,
    sig,
    ts,
    product_name: invoice.kind === 'edtech_topup'
      ? `${invoice.meta?.kind === 'live' ? 'Live class' : 'Video'} top-up (${invoice.meta?.minutes || 0} minutes)`
      : items.map((item) => item.name || item.service_id).join(', '),
    product_price: grossAmount,
    delivery_fee: 0,
    coupon_discount: couponDiscount,
    payable_amount: invoice.amount,
    cod_due: 0,
    created_at: invoice.created_at,
    paid_at: invoice.paid_at || '',
    cancel_deadline: invoice.cancel_deadline || invoice.expires_at || '',
  };
  const itemRows = items.length
    ? items.map((item) => `<div class="row"><span>${esc(item.name || item.service_id)}</span><strong>${money(invoice.currency, item.price)}</strong></div>`).join('')
    : `<div class="row"><span>${esc(invoice.meta?.package_name || 'Top-up package')}</span><strong>${money(invoice.currency, invoice.amount)}</strong></div>`;
  const freeGrant = invoice?.meta?.free_grant?.active === true;
  const couponRow = coupon
    ? `<div class="row"><span>Coupon ${esc(coupon.code || '')} (${esc(coupon.discount_pct ?? 0)}% off)</span><strong>-${money(invoice.currency, couponDiscount)}</strong></div>`
    : '';
  const freeGrantRow = freeGrant
    ? `<div class="row"><span>Free Grant</span><strong>${esc(invoice.currency || 'BDT')} 0 / lifetime</strong></div>`
    : '';
  const rows = `${itemRows}${couponRow}${freeGrantRow}`;
  const isFree = !(Number(invoice.amount) > 0);
  const couponBoxHtml = pending && showCouponBox && !freeGrant && applyCouponUrl
    ? `<div class="paybox">
         <h2>Have a coupon code?</h2>
         <div class="field">
           <input id="couponCode" placeholder="Enter text coupon code" autocomplete="off" />
           <button id="couponApply" type="button">Apply</button>
         </div>
         <p id="couponMsg" class="hint" hidden></p>
       </div>`
    : '';
  const cancelHtml = pending
    ? `<div class="actions">
         <button id="pay" class="primary" type="button">${isFree ? 'Activate Free Service' : 'Pay now'}</button>
         <button id="cancel" class="danger" type="button">Cancel invoice</button>
       </div>
       <p class="hint">Cancel is available for 15 minutes. <span id="timer"></span></p>`
    : `<p class="hint">This invoice is ${esc(status)}.</p>`;
  const directPayHtml = pending && !isFree
    ? `<div class="paybox">
         <h2>Pay with Nagad (Bangla QR)</h2>
         <div class="field">
           <input id="nagadPhone" inputmode="numeric" placeholder="01XXXXXXXXX (your Nagad number)" />
           <button id="nagadStart" type="button">Lock 10 min &amp; Show QR</button>
         </div>
         <div id="nagadResult" hidden>
           <img id="nagadQr" class="qr" alt="Nagad QR" src="${esc(nagadConfig?.qr_image_url || '')}" ${nagadConfig?.qr_image_url ? '' : 'hidden'} />
           <div id="nagadAmount" class="amount"></div>
           <p id="nagadNote" class="note"></p>
           <div class="row2">
             <button id="nagadCopy" type="button">Copy amount</button>
             <button id="nagadDownload" type="button">Download QR</button>
           </div>
           <p id="nagadTimer" class="timer"></p>
         </div>
         <h2>Rizon / RedotPay (email verification)</h2>
         <div class="row2">
           <button id="rizonStart" type="button">Start Rizon</button>
           <button id="redotStart" type="button">Start RedotPay</button>
         </div>
         <div id="emailResult" hidden>
           <img id="emailQr" class="qr" alt="Payment QR" hidden />
           <div id="emailAmount" class="amount"></div>
           <p id="emailAddress" class="note" hidden></p>
           <p id="emailNote" class="note"></p>
           <div class="row2">
             <button id="emailCopyAddress" type="button" hidden>Copy address</button>
             <button id="emailCopy" type="button">Copy amount</button>
             <button id="emailDownload" type="button" hidden>Download QR</button>
           </div>
           <p id="emailTimer" class="timer"></p>
         </div>
         <p id="payError" class="hint" hidden></p>
       </div>`
    : '';
  const body = `<main>
      <h1>${esc(invoice.kind === 'edtech_topup' ? 'EdTech top-up invoice' : 'Service invoice')}</h1>
      <p>Invoice <strong>${esc(invoice.invoice_no)}</strong> <span class="pill ${esc(status)}">${esc(status)}</span></p>
      <div class="rows">${rows}<div class="row total"><span>Total</span><strong>${money(invoice.currency, invoice.amount)}</strong></div></div>
      ${couponBoxHtml}
      ${directPayHtml}
      <button id="pdf" type="button">Download Invoice PDF</button>
      ${cancelHtml}
      <p id="error" class="hint" hidden></p>
      <footer>Secured by Social Agent · this page never stores card data.</footer>
    </main>
    <script>${INVOICE_PDF_SCRIPT}</script>
    <script>
      (function () {
        var data = ${JSON.stringify(data).replace(/</g, '\\u003c')};
        var error = document.getElementById('error');
        function fail(text) { error.textContent = text; error.hidden = false; }
        function post(url) {
          return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
            .then(function (res) {
              return res.json().catch(function () { return {}; }).then(function (json) {
                return { ok: res.ok, data: json || {} };
              });
            });
        }
        document.getElementById('pdf').addEventListener('click', function () { window.saDownloadInvoicePdf(data); });
        var couponApply = document.getElementById('couponApply');
        if (couponApply) couponApply.addEventListener('click', function () {
          var input = document.getElementById('couponCode');
          var msg = document.getElementById('couponMsg');
          var code = (input && input.value ? input.value : '').trim();
          if (!code) { if (msg) { msg.textContent = 'Enter a coupon code.'; msg.hidden = false; } return; }
          couponApply.disabled = true;
          fetch(${JSON.stringify(applyCouponUrl)}, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ coupon_code: code })
          }).then(function (res) {
            return res.json().catch(function () { return {}; }).then(function (json) {
              return { ok: res.ok, data: json || {} };
            });
          }).then(function (result) {
            if (!result.ok || !result.data.invoice_url) throw new Error(result.data.message || result.data.error || 'Coupon could not be applied.');
            window.location.href = result.data.invoice_url;
          }).catch(function (err) {
            couponApply.disabled = false;
            if (msg) { msg.textContent = err && err.message ? err.message : 'Coupon failed.'; msg.hidden = false; }
          });
        });
        var pay = document.getElementById('pay');
        if (pay) pay.addEventListener('click', function () {
          pay.disabled = true;
          post(${JSON.stringify(payUrl)}).then(function (result) {
            if (!result.ok) throw new Error(result.data.message || 'Payment could not be confirmed.');
            window.location.reload();
          }).catch(function (err) { pay.disabled = false; fail(err && err.message ? err.message : 'Payment failed.'); });
        });
        var cancel = document.getElementById('cancel');
        if (cancel) cancel.addEventListener('click', function () {
          if (!window.confirm('Cancel this invoice?')) return;
          cancel.disabled = true;
          post(${JSON.stringify(cancelUrl)}).then(function (result) {
            if (!result.ok) throw new Error(result.data.message || 'Cancel failed.');
            window.location.reload();
          }).catch(function (err) { cancel.disabled = false; fail(err && err.message ? err.message : 'Cancel failed.'); });
        });
        var timer = document.getElementById('timer');
        if (timer && data.cancel_deadline) {
          var deadline = Date.parse(data.cancel_deadline);
          var tick = function () {
            var left = deadline - Date.now();
            if (!(left > 0)) {
              timer.textContent = 'The cancel window has closed.';
              var button = document.getElementById('cancel');
              if (button) button.hidden = true;
              return;
            }
            var mins = Math.floor(left / 60000);
            var secs = Math.floor((left % 60000) / 1000);
            timer.textContent = mins + 'm ' + (secs < 10 ? '0' : '') + secs + 's left.';
            setTimeout(tick, 1000);
          };
          tick();
        }
        // ---- direct payment sessions (Nagad QR / Rizon / RedotPay) ----
        var payError = document.getElementById('payError');
        function payFail(message) {
          if (!payError) return;
          payError.textContent = message;
          payError.hidden = false;
        }
        function copyAmount(text, button) {
          if (!text) return;
          var done = function () { if (button) { var old = button.textContent; button.textContent = 'Copied!'; setTimeout(function () { button.textContent = old; }, 1500); } };
          if (navigator.clipboard && window.isSecureContext) {
            navigator.clipboard.writeText(text).then(done, done);
          } else {
            var area = document.createElement('textarea');
            area.value = text;
            document.body.appendChild(area);
            area.select();
            try { document.execCommand('copy'); } catch (e) {}
            area.remove();
            done();
          }
        }
        function downloadQr(imgId, filename) {
          var img = document.getElementById(imgId);
          if (!img || !img.src) return;
          fetch(img.src).then(function (res) { return res.blob(); }).then(function (blob) {
            var url = URL.createObjectURL(blob);
            var link = document.createElement('a');
            link.href = url;
            link.download = filename || 'qr.png';
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
          }).catch(function () { window.open(img.src, '_blank'); });
        }
        function countdown(el, expiresAt) {
          if (!el || !expiresAt) return;
          var end = Date.parse(expiresAt);
          var tick = function () {
            var left = end - Date.now();
            if (!(left > 0)) { el.textContent = 'Session expired. Start again.'; return; }
            var mins = Math.floor(left / 60000);
            var secs = Math.floor((left % 60000) / 1000);
            el.textContent = 'Live for ' + mins + 'm ' + (secs < 10 ? '0' : '') + secs + 's.';
            setTimeout(tick, 1000);
          };
          tick();
        }
        function pollSession(id) {
          fetch('/api/pay/sessions/' + encodeURIComponent(id), { headers: { accept: 'application/json' } })
            .then(function (res) { return res.json().catch(function () { return {}; }); })
            .then(function (json) {
              var session = json && json.session;
              if (session && session.paid) { window.location.reload(); return; }
              if (session && session.status === 'expired') {
                payFail('The 10-minute session expired. Start again.');
                return;
              }
              setTimeout(function () { pollSession(id); }, 3000);
            })
            .catch(function () { setTimeout(function () { pollSession(id); }, 5000); });
        }
        function startSession(method, senderPhone) {
          if (payError) payError.hidden = true;
          var payload = { invoice_no: data.invoice_no, method: method, sig: data.sig, ts: data.ts };
          if (senderPhone) payload.sender_phone = senderPhone;
          return fetch('/api/pay/sessions', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          }).then(function (res) {
            return res.json().catch(function () { return {}; }).then(function (json) {
              if (!res.ok || !json.ok) throw new Error(json.message || json.error || 'Could not start the payment session.');
              return json;
            });
          });
        }
        var nagadStart = document.getElementById('nagadStart');
        if (nagadStart) nagadStart.addEventListener('click', function () {
          var phone = (document.getElementById('nagadPhone') || {}).value || '';
          if (!phone.trim()) { payFail('Enter the Nagad number that will send the payment.'); return; }
          nagadStart.disabled = true;
          startSession('nagad', phone.trim()).then(function (json) {
            var session = json.session;
            document.getElementById('nagadResult').hidden = false;
            var qr = document.getElementById('nagadQr');
            if (qr && json.qr_image_url) { qr.src = json.qr_image_url; qr.hidden = false; }
            document.getElementById('nagadAmount').textContent = session.currency + ' ' + Number(session.amount).toFixed(2);
            document.getElementById('nagadNote').textContent = session.note;
            document.getElementById('nagadCopy').onclick = function () { copyAmount(session.copy_amount, this); };
            document.getElementById('nagadDownload').onclick = function () { downloadQr('nagadQr', 'nagad-qr.png'); };
            countdown(document.getElementById('nagadTimer'), session.expires_at);
            pollSession(session.session_id);
          }).catch(function (err) { payFail(err.message || 'Could not start the Nagad session.'); })
            .finally(function () { nagadStart.disabled = false; });
        });
        function bindEmailButton(id, method) {
          var button = document.getElementById(id);
          if (!button) return;
          button.addEventListener('click', function () {
            button.disabled = true;
            startSession(method, '').then(function (json) {
              var session = json.session;
              document.getElementById('emailResult').hidden = false;
              var qr = document.getElementById('emailQr');
              if (qr && json.qr_image_url) { qr.src = json.qr_image_url; qr.hidden = false; }
              document.getElementById('emailAmount').textContent = session.currency + ' ' + Number(session.amount).toFixed(2);
              document.getElementById('emailNote').textContent = session.note;
              var addressLine = document.getElementById('emailAddress');
              var address = json.address || json.account_id || '';
              if (addressLine && address) {
                addressLine.textContent = (json.method_label || method) + ': ' + address;
                addressLine.hidden = false;
              }
              var copyAddress = document.getElementById('emailCopyAddress');
              if (copyAddress) {
                if (address && json.copy_address) {
                  copyAddress.hidden = false;
                  copyAddress.onclick = function () { copyAmount(address, this); };
                } else {
                  copyAddress.hidden = true;
                }
              }
              document.getElementById('emailCopy').onclick = function () { copyAmount(session.copy_amount, this); };
              var emailDownload = document.getElementById('emailDownload');
              if (emailDownload) {
                var allowDownload = method !== 'rizon' && json.download_qr !== false;
                emailDownload.hidden = !allowDownload;
                emailDownload.onclick = allowDownload
                  ? function () { downloadQr('emailQr', method + '-qr.png'); }
                  : null;
              }
              countdown(document.getElementById('emailTimer'), session.expires_at);
              pollSession(session.session_id);
            }).catch(function (err) { payFail(err.message || 'Could not start the email session.'); })
              .finally(function () { button.disabled = false; });
          });
        }
        bindEmailButton('rizonStart', 'rizon');
        bindEmailButton('redotStart', 'redotpay');
      })();
    </script>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
    <title>Invoice ${esc(invoice.invoice_no)} — Social Agent</title>
    <style>${STYLES}</style></head><body>${body}</body></html>`;
}

export function errorPage(title, message) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
    <title>${esc(title)} — Social Agent</title><style>${STYLES}</style></head>
    <body><main><h1>${esc(title)}</h1><p>${esc(message)}</p></main></body></html>`;
}

