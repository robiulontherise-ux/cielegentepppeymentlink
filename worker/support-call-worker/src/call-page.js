// Login-free support call page (`/api/support-call/page?invoice_id=...`).
//
// Flow: verify the invoice -> the server checks `ReportIndexObject` (a report must
// exist) -> "Live Audio Call" is only then enabled -> join shows `Connecting...`
// while the Worker retries the RealtimeKit room 3 times (2s apart) -> a real failure
// shows either the "no admin online" message or "সব লাইন ব্যস্ত, কিছুক্ষণ পর চেষ্টা করুন।"

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const PAGE_STYLE = `
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin:0; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    background: radial-gradient(circle at 20% 0%, #0f2740, #060b14 60%); color:#e2e8f0;
    min-height:100vh; display:flex; align-items:center; justify-content:center; padding:1.25rem; }
  main { width:100%; max-width:520px; background:#0b1220; border:1px solid #1e293b;
    border-radius:1rem; padding:1.5rem; box-shadow:0 24px 60px rgba(0,0,0,.5); }
  h1 { margin:0 0 .25rem; font-size:1.3rem; color:#f8fafc; }
  p.lead { margin:0 0 1.1rem; font-size:.85rem; color:#94a3b8; line-height:1.6; }
  label { display:block; font-size:.75rem; color:#94a3b8; margin-bottom:.3rem; }
  input { width:100%; padding:.7rem .8rem; border-radius:.6rem; border:1px solid #334155;
    background:#020617; color:#f8fafc; font-size:.9rem; }
  button { margin-top:.8rem; width:100%; padding:.8rem; border:0; border-radius:.6rem;
    font-size:.92rem; font-weight:700; cursor:pointer; background:#0891b2; color:#fff; }
  button:disabled { opacity:.5; cursor:not-allowed; }
  .note { margin-top:.8rem; font-size:.78rem; color:#7dd3fc; background:rgba(8,145,178,.1);
    border:1px solid rgba(8,145,178,.3); border-radius:.6rem; padding:.7rem; line-height:1.55; }
  .status { margin-top:1rem; font-size:.86rem; border-radius:.6rem; padding:.8rem; display:none; line-height:1.6; }
  .status.info { display:block; background:rgba(8,145,178,.12); border:1px solid rgba(8,145,178,.35); color:#a5f3fc; }
  .status.error { display:block; background:rgba(244,63,94,.12); border:1px solid rgba(244,63,94,.4); color:#fda4af; }
  .status.ok { display:block; background:rgba(16,185,129,.12); border:1px solid rgba(16,185,129,.4); color:#6ee7b7; }
  .hidden { display:none !important; }
  a.call { display:block; margin-top:.8rem; text-align:center; padding:.8rem; border-radius:.6rem;
    background:#059669; color:#fff; font-weight:700; text-decoration:none; }
  .muted { color:#64748b; font-size:.72rem; margin-top:1rem; }
`;

const PAGE_SCRIPT = `
(function () {
  var invoiceInput = document.getElementById('invoice');
  var verifyBtn = document.getElementById('verify');
  var callBox = document.getElementById('callBox');
  var callBtn = document.getElementById('call');
  var joinLink = document.getElementById('joinLink');
  var statusBox = document.getElementById('status');
  var ws = null;

  function say(kind, message) {
    statusBox.className = 'status ' + kind;
    statusBox.textContent = message || '';
  }
  function hide() { statusBox.className = 'status'; statusBox.textContent = ''; }
  function invoice() { return String(invoiceInput.value || '').trim(); }

  function api(path, body) {
    return fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        return { ok: response.ok, status: response.status, data: data || {} };
      });
    });
  }

  function formatWaiting(pos, availabilityStatus) {
    if (pos > 0) {
      if (availabilityStatus === 'busy') {
        return 'সব সাপোর্ট অ্যাডমিন এখন ব্যস্ত। আপনার সিরিয়াল: ' + pos + ' নম্বরে — একটু অপেক্ষা করুন।';
      }
      return 'আপনার সিরিয়াল: ' + pos + ' নম্বরে — একটু অপেক্ষা করুন।';
    }
    if (availabilityStatus === 'busy') {
      return 'সব সাপোর্ট অ্যাডমিন এখন অন্য কলে ব্যস্ত। অনুগ্রহ করে একটু অপেক্ষা করুন।';
    }
    return 'কল কিউ-তে যোগ হয়েছে (Waiting)। অ্যাডমিন ধরলে এখানে জানানো হবে।';
  }

  function watch(callId) {
    try {
      var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(proto + '//' + location.host + '/api/support-call/ws?call_id=' + encodeURIComponent(callId));
      ws.onmessage = function (event) {
        var payload = {};
        try { payload = JSON.parse(event.data); } catch (e) { payload = {}; }
        if (payload.type === 'call') {
          if (payload.status === 'waiting') {
            say('ok', formatWaiting(Number(payload.queue_position) || 0, payload.availability_status || ''));
          }
          if (payload.status === 'connected') say('ok', 'সাপোর্ট অ্যাডমিন কলটি ধরেছেন। এখন কথা বলতে পারেন।');
          if (payload.status === 'ended') say('info', 'কলটি শেষ হয়েছে।');
        }
      };
    } catch (e) { /* the call still works without the live badge */ }
  }

  verifyBtn.addEventListener('click', function () {
    if (!invoice()) { say('error', 'Invoice ID লিখুন।'); return; }
    verifyBtn.disabled = true;
    hide();
    api('/api/support-call/verify', { invoice_id: invoice() }).then(function (result) {
      verifyBtn.disabled = false;
      if (!result.ok) { say('error', result.data.message || 'Verify করা যায়নি।'); return; }
      if (!result.data.eligible) {
        callBox.className = 'hidden';
        say('error', result.data.message || 'এই ইনভয়েসের জন্য কোনো রিপোর্ট পাওয়া যায়নি।');
        return;
      }
      callBox.className = '';
      var avail = result.data.availability_status || '';
      if (avail === 'offline') {
        say('error', 'রিপোর্ট পাওয়া গেছে, কিন্তু এই মুহূর্তে কোনো সাপোর্ট অ্যাডমিন অনলাইনে নেই। কিছুক্ষণ পর আবার চেষ্টা করুন।');
      } else if (avail === 'busy') {
        say('info', 'রিপোর্ট পাওয়া গেছে। সব সাপোর্ট অ্যাডমিন এখন ব্যস্ত — কল বাটন চাপলে আপনি কিউ-তে যোগ হবেন।');
      } else {
        say('info', 'রিপোর্ট পাওয়া গেছে। এখন Live Audio Call বাটনে ক্লিক করুন।');
      }
    }).catch(function () {
      verifyBtn.disabled = false;
      say('error', 'নেটওয়ার্ক সমস্যা। আবার চেষ্টা করুন।');
    });
  });

  callBtn.addEventListener('click', function () {
    if (!invoice()) { say('error', 'Invoice ID লিখুন।'); return; }
    callBtn.disabled = true;
    joinLink.className = 'call hidden';
    say('info', 'Connecting...');
    api('/api/support-call/join', { invoice_id: invoice() }).then(function (result) {
      callBtn.disabled = false;
      if (!result.ok) {
        var data = result.data || {};
        if (data.error === 'report_required') callBox.className = 'hidden';
        say('error', data.message || 'কল শুরু করা যায়নি।');
        return;
      }
      say('ok', formatWaiting(Number(result.data.queue_position) || 0, result.data.availability_status || ''));
      if (result.data.join_url) {
        joinLink.href = result.data.join_url;
        joinLink.className = 'call';
      }
      if (result.data.call_id) watch(result.data.call_id);
    }).catch(function () {
      callBtn.disabled = false;
      say('error', 'নেটওয়ার্ক সমস্যা। আবার চেষ্টা করুন।');
    });
  });

  if (invoice()) verifyBtn.click();
})();
`;

export function renderCallPage({ invoiceId = '' } = {}) {
  const initialInvoice = escapeHtml(String(invoiceId || '').trim().slice(0, 128));
  return `<!doctype html>
<html lang="bn">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta name="robots" content="noindex,nofollow" />
<title>Live Audio Call · Social Agent Support</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<main>
  <h1>Live Audio Call</h1>
  <p class="lead">রিপোর্ট করা ইনভয়েস দিয়ে সাপোর্ট অ্যাডমিনের সাথে অডিও কলে কথা বলুন। ভিডিও ও স্ক্রিন শেয়ার বন্ধ — শুধু অডিও।</p>

  <label for="invoice">Invoice ID</label>
  <input id="invoice" value="${initialInvoice}" placeholder="PL-20261227-AB12CD34" autocomplete="off" />
  <button id="verify" type="button">Verify invoice</button>

  <div id="status" class="status"></div>

  <div id="callBox" class="hidden">
    <button id="call" type="button">Live Audio Call</button>
    <a id="joinLink" class="call hidden" href="#" target="_blank" rel="noopener noreferrer">Open audio room</a>
  </div>

  <div class="note">রিপোর্ট জমা না থাকলে কল আনলক হবে না। কোনো অ্যাডমিন অনলাইনে না থাকলে কল রুম খোলা হবে না।</div>
  <p class="muted">Social Agent · secured support channel</p>
</main>
<script>${PAGE_SCRIPT}</script>
</body>
</html>`;
}

export default { renderCallPage };

