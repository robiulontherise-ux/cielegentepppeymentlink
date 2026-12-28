// The 1-line embed. `widget.js?key=<public_id>` returns this script, which renders a
// floating AI button (Text + Voice record + product cards) and talks ONLY to the
// same-origin `/api/web-agent/*` routes. No secret is ever embedded: `public_id` is the
// safe half of the brand's `sa_web_...` key and the browser Origin is the real gate.

export function widgetScript({ publicId = '', apiBase = '/api/web-agent', name = 'AI Assistant', color = '#10b981', position = 'right' } = {}) {
  const config = JSON.stringify({
    key: publicId,
    api: apiBase,
    name: String(name || 'AI Assistant').slice(0, 40),
    color: String(color || '#10b981').slice(0, 32),
    position: position === 'left' ? 'left' : 'right',
  });
  return `(function () {
  if (window.__saWebAgentLoaded) return;
  window.__saWebAgentLoaded = true;
  var C = ${config};
  var side = C.position + ':22px';
  var css = ''
    + '#sa-ai-btn{position:fixed;bottom:22px;' + side + ';z-index:2147483000;width:58px;height:58px;border-radius:50%;border:0;cursor:pointer;background:' + C.color + ';color:#04120c;font-size:24px;box-shadow:0 12px 28px rgba(0,0,0,.28)}'
    + '#sa-ai-panel{position:fixed;bottom:92px;' + side + ';z-index:2147483000;width:min(360px,92vw);max-height:70vh;display:none;flex-direction:column;background:#0b1220;color:#e5e7eb;border:1px solid rgba(255,255,255,.12);border-radius:16px;overflow:hidden;font-family:system-ui,sans-serif;box-shadow:0 20px 50px rgba(0,0,0,.4)}'
    + '#sa-ai-panel.open{display:flex}'
    + '#sa-ai-head{padding:12px 14px;background:' + C.color + ';color:#04120c;font-weight:700;display:flex;justify-content:space-between}'
    + '#sa-ai-log{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:8px;font-size:13px;line-height:1.45}'
    + '.sa-m{padding:8px 10px;border-radius:12px;max-width:88%;white-space:pre-wrap}'
    + '.sa-bot{background:#131c2e;border:1px solid rgba(255,255,255,.08);align-self:flex-start}'
    + '.sa-user{background:#1d4ed8;color:#fff;align-self:flex-end}'
    + '.sa-card{border:1px solid rgba(255,255,255,.12);border-radius:12px;padding:8px;margin-top:6px;background:#0f172a}'
    + '.sa-card img{width:100%;max-height:120px;object-fit:cover;border-radius:8px}'
    + '.sa-card a{display:inline-block;margin-top:6px;padding:6px 10px;border-radius:9px;background:' + C.color + ';color:#04120c;font-weight:700;text-decoration:none}'
    + '#sa-ai-form{display:flex;gap:6px;padding:10px;border-top:1px solid rgba(255,255,255,.1)}'
    + '#sa-ai-form input{flex:1;background:#0f172a;color:#e5e7eb;border:1px solid rgba(255,255,255,.16);border-radius:10px;padding:8px 10px;font:inherit}'
    + '#sa-ai-form button{border:0;border-radius:10px;padding:8px 10px;background:' + C.color + ';color:#04120c;font-weight:700;cursor:pointer}'
    + '#sa-ai-mic.rec{background:#ef4444;color:#fff}';
  var style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);

  var btn = document.createElement('button');
  btn.id = 'sa-ai-btn';
  btn.type = 'button';
  btn.textContent = '💬';
  var panel = document.createElement('div');
  panel.id = 'sa-ai-panel';
  panel.innerHTML = '<div id="sa-ai-head"><span></span><span id="sa-ai-close" style="cursor:pointer">✕</span></div>'
    + '<div id="sa-ai-log"></div>'
    + '<form id="sa-ai-form"><input id="sa-ai-input" placeholder="Type your message…" autocomplete="off" />'
    + '<button type="button" id="sa-ai-mic" title="Record a voice note">🎙️</button>'
    + '<button type="submit">➤</button></form>';
  document.body.appendChild(btn);
  document.body.appendChild(panel);
  panel.querySelector('#sa-ai-head span').textContent = C.name;

  var log = panel.querySelector('#sa-ai-log');
  var history = [];
  var guestSessionId = '';
  try {
    guestSessionId = localStorage.getItem('sa_guest_session') || '';
    if (!guestSessionId) {
      guestSessionId = 'g-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
      localStorage.setItem('sa_guest_session', guestSessionId);
    }
  } catch (e) { guestSessionId = 'g-' + Math.random().toString(36).slice(2); }
  function bubble(text, who) {
    var el = document.createElement('div');
    el.className = 'sa-m ' + (who === 'user' ? 'sa-user' : 'sa-bot');
    el.textContent = text;
    log.appendChild(el);
    log.scrollTop = log.scrollHeight;
    return el;
  }
  function cards(products) {
    if (!products || !products.length) return;
    var host = document.createElement('div');
    host.className = 'sa-m sa-bot';
    products.forEach(function (p) {
      var card = document.createElement('div');
      card.className = 'sa-card';
      if (p.image) { var img = document.createElement('img'); img.src = p.image; img.alt = p.name; card.appendChild(img); }
      var title = document.createElement('div');
      title.textContent = p.name + (p.price > 0 ? ' — ' + p.price + ' ' + (p.currency || 'BDT') : '');
      card.appendChild(title);
      if (p.authenticity) { var badge = document.createElement('small'); badge.textContent = p.authenticity; card.appendChild(badge); }
      if (p.link) {
        var a = document.createElement('a');
        a.href = p.link;
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = 'Order / Pay';
        card.appendChild(a);
      }
      host.appendChild(card);
    });
    log.appendChild(host);
    log.scrollTop = log.scrollHeight;
  }
  function send(payload) {
    fetch(C.api + '/message', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(Object.assign({ key: C.key, history: history.slice(-6), guest_session_id: guestSessionId }, payload))
    }).then(function (res) { return res.json(); }).then(function (data) {
      var reply = (data && data.reply) || 'Sorry, please try again.';
      bubble(reply, 'bot');
      history.push({ role: 'user', content: payload.text || '' });
      history.push({ role: 'assistant', content: reply });
      if (data && data.products) cards(data.products);
    }).catch(function () { bubble('Network error. Please try again.', 'bot'); });
  }
  btn.addEventListener('click', function () {
    panel.classList.toggle('open');
    if (panel.classList.contains('open') && !log.childElementCount) bubble('Hi! How can I help you today?', 'bot');
  });
  panel.querySelector('#sa-ai-close').addEventListener('click', function () { panel.classList.remove('open'); });
  panel.querySelector('#sa-ai-form').addEventListener('submit', function (event) {
    event.preventDefault();
    var input = panel.querySelector('#sa-ai-input');
    var text = (input.value || '').trim();
    if (!text) return;
    bubble(text, 'user');
    input.value = '';
    send({ text: text });
  });

  var recorder = null;
  var chunks = [];
  var mic = panel.querySelector('#sa-ai-mic');
  mic.addEventListener('click', function () {
    if (recorder && recorder.state === 'recording') { recorder.stop(); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { bubble('Voice is not supported on this browser.', 'bot'); return; }
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      recorder = new MediaRecorder(stream);
      chunks = [];
      recorder.ondataavailable = function (event) { if (event.data && event.data.size) chunks.push(event.data); };
      recorder.onstop = function () {
        mic.classList.remove('rec');
        stream.getTracks().forEach(function (track) { track.stop(); });
        var blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        var reader = new FileReader();
        reader.onloadend = function () {
          bubble('🎙️ Voice note sent…', 'user');
          fetch(C.api + '/voice', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ key: C.key, audio_base64: String(reader.result || ''), mime_type: blob.type, guest_session_id: guestSessionId })
          }).then(function (res) { return res.json(); }).then(function (data) {
            if (data && data.transcript) bubble('“' + data.transcript + '”', 'user');
            bubble((data && data.reply) || 'Sorry, please try again.', 'bot');
            if (data && data.products) cards(data.products);
          }).catch(function () { bubble('Network error. Please try again.', 'bot'); });
        };
        reader.readAsDataURL(blob);
      };
      recorder.start();
      mic.classList.add('rec');
    }).catch(function () { bubble('Microphone permission denied.', 'bot'); });
  });
})();`;
}

export default { widgetScript };
