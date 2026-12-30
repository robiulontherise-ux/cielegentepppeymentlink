// CSP-safe, zero-dependency HTML page renderer for the public invoice-ID-gated
// `/report` page (shared by checkoutworker and support-report-worker).
//
// Security notes:
// - Never embeds PII or private tokens in the HTML.
// - All dynamic values are strictly HTML-escaped.
// - Unlocks report submission & Live Call / Priority Support strictly after the
//   server verifies `status === 'paid' || 'completed'` for the entered Invoice ID.

import { safeInvoiceParam, sanitizeReportOrigin } from './successPage.js';

function esc(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function isPaidInvoiceStatus(status) {
  const normalized = String(status || '').trim().toLowerCase();
  return normalized === 'paid' || normalized === 'completed';
}

export function renderReportPage({
  prefillInvoice = '',
  supportBaseUrl = 'https://socialagent.site',
  lookupUrl = '',
  reportUrl = '',
} = {}) {
  const base = sanitizeReportOrigin(supportBaseUrl);
  const safePrefill = safeInvoiceParam(prefillInvoice);
  const apiLookup = lookupUrl || `${base}/api/support/lookup`;
  const apiReport = reportUrl || `${base}/api/support/report`;

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
    <meta name="referrer" content="strict-origin-when-cross-origin" />
    <title>Report an Issue — Support</title>
    <style>
      :root { color-scheme: light dark; --bg:#0b1120; --card:#111c33; --text:#e2e8f0; --muted:#94a3b8;
        --accent:#10b981; --border:#1e293b; --danger:#fca5a5; --cyan:#0891b2; }
      * { box-sizing: border-box; }
      body { margin:0; min-height:100vh; padding:1.25rem; display:flex; align-items:center; justify-content:center;
        font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background:var(--bg); color:var(--text); }
      main { width:100%; max-width:34rem; background:var(--card); border:1px solid var(--border);
        border-radius:1rem; padding:1.5rem; }
      h1 { font-size:1.25rem; margin:0 0 .35rem; }
      p { margin:0; color:var(--muted); line-height:1.6; font-size:.9rem; }
      label { display:block; font-size:.8rem; color:var(--muted); margin:.9rem 0 .3rem; font-weight:600; }
      input, textarea { width:100%; background:#0a0f1c; color:var(--text); border:1px solid var(--border);
        border-radius:.65rem; padding:.65rem .75rem; font:inherit; }
      textarea { min-height:5rem; resize:vertical; }
      button { font:inherit; cursor:pointer; border-radius:.7rem; border:1px solid var(--border); background:#16233d;
        color:var(--text); padding:.72rem 1rem; font-weight:700; width:100%; margin-top:.85rem; }
      button.primary { background:var(--accent); color:#04140c; border-color:var(--accent); }
      button:disabled { opacity:.55; cursor:not-allowed; }
      .panel { margin-top:1.1rem; padding:1rem; border-radius:.75rem; border:1px solid var(--border); background:rgba(15,23,42,.5); }
      .panel.locked { border-color:rgba(248,113,113,.35); background:rgba(127,29,29,.18); }
      .panel.unlocked { border-color:rgba(16,185,129,.45); background:rgba(6,78,59,.18); }
      .status-tag { display:inline-block; font-size:.72rem; font-weight:800; letter-spacing:.04em; text-transform:uppercase;
        padding:.18rem .55rem; border-radius:999px; margin-bottom:.5rem; }
      .status-tag.lock { background:rgba(248,113,113,.2); color:#fecaca; border:1px solid rgba(248,113,113,.4); }
      .status-tag.ok { background:rgba(16,185,129,.2); color:#a7f3d0; border:1px solid rgba(16,185,129,.4); }
      .support-actions { display:flex; flex-direction:column; gap:.55rem; margin-top:.85rem; }
      .action-btn { display:block; text-align:center; text-decoration:none; border-radius:.7rem; padding:.72rem 1rem; font-weight:700; font-size:.9rem; }
      .action-btn.call { background:#0e7490; color:#ecfeff; border:1px solid var(--cyan); }
      .action-btn.wa { background:#15803d; color:#f0fdf4; border:1px solid #22c55e; }
      .action-btn.tel { background:#1e293b; color:#f8fafc; border:1px solid #334155; }
      .msg { margin-top:.7rem; font-size:.84rem; line-height:1.5; }
      .msg.err { color:var(--danger); }
      .msg.ok { color:#6ee7b7; }
      footer { margin-top:1.25rem; font-size:.72rem; color:var(--muted); text-align:center; }
      [hidden] { display:none !important; }
    </style>
  </head>
  <body>
    <main>
      <h1>Report an Issue / Live Support</h1>
      <p>Enter your Invoice ID to check eligibility. Issue reporting and priority live support unlock only for verified paid orders.</p>

      <form id="sa-lookup-form" data-lookup-url="${esc(apiLookup)}" data-report-url="${esc(apiReport)}" novalidate>
        <label for="sa-invoice-id">Invoice ID</label>
        <input id="sa-invoice-id" name="invoice_id" type="text" autocomplete="off" maxlength="128"
               placeholder="e.g. PL-20261230-AB12CD34" value="${esc(safePrefill)}" required />
        <button id="sa-lookup-btn" type="submit" class="primary">Verify Invoice ID</button>
      </form>

      <div id="sa-locked-panel" class="panel locked" hidden>
        <span class="status-tag lock">Live Call Locked</span>
        <p id="sa-locked-msg">Report submission and priority live support are available only for verified paid invoices.</p>
      </div>

      <div id="sa-unlocked-panel" class="panel unlocked" hidden>
        <span class="status-tag ok">Paid Invoice Verified</span>
        <p>Your invoice is eligible for issue reporting and priority live support.</p>

        <div id="sa-support-links" class="support-actions" hidden></div>

        <form id="sa-issue-form" novalidate style="margin-top:.85rem">
          <label for="sa-issue-desc">Describe the issue (at least 10 characters)</label>
          <textarea id="sa-issue-desc" maxlength="2000" required placeholder="Tell us what went wrong with your order or payment..."></textarea>
          <label for="sa-issue-proof">Proof screenshot or PDF (optional, max 5 MB)</label>
          <input id="sa-issue-proof" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" />
          <button id="sa-issue-submit" type="submit" class="primary">Submit Issue Report</button>
          <div id="sa-issue-msg" class="msg" hidden></div>
        </form>
      </div>

      <footer>Secured verification — we never display personal details on this page.</footer>
    </main>
    <script>
      (function () {
        var lookupForm = document.getElementById('sa-lookup-form');
        var invoiceInput = document.getElementById('sa-invoice-id');
        var lookupBtn = document.getElementById('sa-lookup-btn');
        var lockedPanel = document.getElementById('sa-locked-panel');
        var lockedMsg = document.getElementById('sa-locked-msg');
        var unlockedPanel = document.getElementById('sa-unlocked-panel');
        var supportLinks = document.getElementById('sa-support-links');
        var issueForm = document.getElementById('sa-issue-form');
        var issueDesc = document.getElementById('sa-issue-desc');
        var issueProof = document.getElementById('sa-issue-proof');
        var issueSubmit = document.getElementById('sa-issue-submit');
        var issueMsg = document.getElementById('sa-issue-msg');
        var verifiedInvoice = '';

        function safeHref(url, allowTel) {
          var raw = String(url || '').trim();
          if (!raw) return '';
          if (allowTel && /^tel:\\+?\\d{6,18}$/.test(raw)) return raw;
          try {
            var parsed = new URL(raw);
            return parsed.protocol === 'https:' ? parsed.toString() : '';
          } catch (e) {
            return '';
          }
        }

        function renderSupportLinks(data) {
          while (supportLinks.firstChild) supportLinks.removeChild(supportLinks.firstChild);
          var added = 0;
          var callUrl = safeHref(data.live_call && data.live_call.eligible ? data.live_call.url : '', false);
          if (callUrl) {
            var aCall = document.createElement('a');
            aCall.className = 'action-btn call';
            aCall.href = callUrl;
            aCall.textContent = 'Start Live Audio Call';
            supportLinks.appendChild(aCall);
            added += 1;
          }
          var contact = data.support_contact || {};
          var waUrl = safeHref(contact.whatsapp, false);
          if (waUrl) {
            var aWa = document.createElement('a');
            aWa.className = 'action-btn wa';
            aWa.href = waUrl;
            aWa.rel = 'noopener noreferrer';
            aWa.textContent = 'Priority WhatsApp Support';
            supportLinks.appendChild(aWa);
            added += 1;
          }
          var telUrl = contact.phone ? safeHref('tel:' + contact.phone, true) : '';
          if (telUrl) {
            var aTel = document.createElement('a');
            aTel.className = 'action-btn tel';
            aTel.href = telUrl;
            aTel.textContent = 'Call Merchant Support (' + contact.phone + ')';
            supportLinks.appendChild(aTel);
            added += 1;
          }
          var customLive = safeHref(contact.live_call_url, false);
          if (customLive && customLive !== callUrl) {
            var aCustom = document.createElement('a');
            aCustom.className = 'action-btn call';
            aCustom.href = customLive;
            aCustom.rel = 'noopener noreferrer';
            aCustom.textContent = 'Open Priority Support';
            supportLinks.appendChild(aCustom);
            added += 1;
          }
          supportLinks.hidden = added === 0;
        }

        function runLookup(rawId) {
          var id = String(rawId || '').trim();
          lockedPanel.hidden = true;
          unlockedPanel.hidden = true;
          issueMsg.hidden = true;
          verifiedInvoice = '';
          if (!id) {
            lockedMsg.textContent = 'Please enter a valid Invoice ID.';
            lockedPanel.hidden = false;
            return;
          }
          lookupBtn.disabled = true;
          var baseLookup = lookupForm.getAttribute('data-lookup-url') || '';
          var url = baseLookup + (baseLookup.indexOf('?') === -1 ? '?' : '&') + 'invoice_id=' + encodeURIComponent(id);
          fetch(url, { method: 'GET', credentials: 'omit' })
            .then(function (res) {
              return res.json().catch(function () { return {}; }).then(function (json) {
                return { ok: res.ok, status: res.status, data: json || {} };
              });
            })
            .then(function (out) {
              lookupBtn.disabled = false;
              if (out.status === 429) {
                lockedMsg.textContent = out.data.message || 'Too many checks. Please wait a minute and try again.';
                lockedPanel.hidden = false;
                return;
              }
              if (!out.ok || !out.data.ok || out.data.eligible !== true) {
                lockedMsg.textContent = out.data.message || 'Report submission and priority live support are available only for verified paid invoices.';
                lockedPanel.hidden = false;
                return;
              }
              verifiedInvoice = String(out.data.invoice_id || id);
              renderSupportLinks(out.data);
              unlockedPanel.hidden = false;
              if (out.data.already_reported) {
                issueMsg.className = 'msg ok';
                issueMsg.textContent = 'A report is already on file for this invoice. You may start priority live support above.';
                issueMsg.hidden = false;
                issueSubmit.disabled = true;
              } else {
                issueSubmit.disabled = false;
              }
            })
            .catch(function () {
              lookupBtn.disabled = false;
              lockedMsg.textContent = 'Network error while verifying this Invoice ID. Please try again.';
              lockedPanel.hidden = false;
            });
        }

        lookupForm.addEventListener('submit', function (event) {
          event.preventDefault();
          runLookup(invoiceInput.value);
        });

        issueForm.addEventListener('submit', function (event) {
          event.preventDefault();
          if (!verifiedInvoice) return;
          var desc = String(issueDesc.value || '').trim();
          if (desc.length < 10) {
            issueMsg.className = 'msg err';
            issueMsg.textContent = 'Please describe the issue in at least 10 characters.';
            issueMsg.hidden = false;
            return;
          }
          var file = issueProof.files && issueProof.files[0] ? issueProof.files[0] : null;
          if (file && file.size > 5 * 1024 * 1024) {
            issueMsg.className = 'msg err';
            issueMsg.textContent = 'Proof file must be 5 MB or smaller.';
            issueMsg.hidden = false;
            return;
          }
          function send(proofData) {
            issueSubmit.disabled = true;
            issueMsg.className = 'msg';
            issueMsg.textContent = 'Submitting report...';
            issueMsg.hidden = false;
            fetch(lookupForm.getAttribute('data-report-url') || '', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              credentials: 'omit',
              body: JSON.stringify({
                invoice_id: verifiedInvoice,
                description: desc,
                proof: proofData || '',
                proof_name: file ? file.name : ''
              })
            }).then(function (res) {
              return res.json().catch(function () { return {}; }).then(function (json) {
                return { ok: res.ok, data: json || {} };
              });
            }).then(function (out) {
              if (!out.ok || !out.data.ok) {
                issueSubmit.disabled = false;
                issueMsg.className = 'msg err';
                issueMsg.textContent = out.data.message || 'Could not submit the report.';
                return;
              }
              issueMsg.className = 'msg ok';
              issueMsg.textContent = out.data.duplicate
                ? 'A report is already on file for this invoice. Priority live support is unlocked above.'
                : 'Report submitted successfully. Priority live support is unlocked above.';
              renderSupportLinks(out.data);
            }).catch(function () {
              issueSubmit.disabled = false;
              issueMsg.className = 'msg err';
              issueMsg.textContent = 'Network error while submitting report. Please try again.';
            });
          }
          if (!file) { send(''); return; }
          var reader = new FileReader();
          reader.onload = function () { send(String(reader.result || '')); };
          reader.onerror = function () {
            issueMsg.className = 'msg err';
            issueMsg.textContent = 'Could not read the proof file.';
            issueMsg.hidden = false;
          };
          reader.readAsDataURL(file);
        });

        if (invoiceInput.value && invoiceInput.value.trim().length >= 3) {
          runLookup(invoiceInput.value.trim());
        }
      })();
    </script>
  </body>
</html>`;
}

export default {
  isPaidInvoiceStatus,
  renderReportPage,
};
