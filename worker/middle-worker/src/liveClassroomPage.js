// Self-contained, white-labeled Live Classroom HTML page rendered for browser
// navigations to /api/nc/v1/live/join?token=...
//
// Security notes:
// - All dynamic strings inserted into HTML are escaped via escapeHtml().
// - Boot configuration embedded inside <script> uses safeScriptJson() so "</script>"
//   or line separators can never break out of the script element.
// - Zero vendor names, infrastructure labels, env var names, or raw server secrets
//   appear in any visible UI text, title, or error message.

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeScriptJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

const ROOM_STYLE = `
  :root {
    color-scheme: dark;
    --bg: #070b14;
    --panel: #0f172a;
    --panel-2: #111c33;
    --border: rgba(148, 163, 184, 0.16);
    --text: #f1f5f9;
    --muted: #94a3b8;
    --accent: #0ea5e9;
    --accent-strong: #0284c7;
    --ok: #10b981;
    --danger: #e11d48;
    --warn: #f59e0b;
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body {
    margin: 0;
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    background: radial-gradient(circle at 18% 0%, #0e223d 0%, var(--bg) 52%, #05080f 100%);
    color: var(--text);
    display: flex;
    flex-direction: column;
    min-height: 100vh;
  }
  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 18px;
    background: rgba(15, 23, 42, 0.88);
    border-bottom: 1px solid var(--border);
    backdrop-filter: blur(10px);
    flex-wrap: wrap;
  }
  .brand-group { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .room-title {
    margin: 0;
    font-size: 1rem;
    font-weight: 700;
    color: #f8fafc;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 64vw;
  }
  .room-sub {
    font-size: 0.78rem;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 64vw;
  }
  .meta-group { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.75rem;
    font-weight: 600;
    padding: 5px 10px;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: rgba(15, 23, 42, 0.85);
    color: #e2e8f0;
  }
  .badge-role-host { border-color: rgba(14, 165, 233, 0.45); color: #7dd3fc; background: rgba(14, 165, 233, 0.12); }
  .badge-role-speaker { border-color: rgba(16, 185, 129, 0.45); color: #6ee7b7; background: rgba(16, 185, 129, 0.12); }
  .badge-role-listener { border-color: rgba(245, 158, 11, 0.45); color: #fcd34d; background: rgba(245, 158, 11, 0.12); }
  .live-dot { width: 8px; height: 8px; border-radius: 50%; background: #64748b; }
  .live-dot.connected { background: var(--ok); box-shadow: 0 0 0 4px rgba(16, 185, 129, 0.18); }
  .banner {
    margin: 12px 18px 0;
    padding: 10px 14px;
    border-radius: 10px;
    font-size: 0.85rem;
    line-height: 1.5;
    border: 1px solid var(--border);
    background: rgba(15, 23, 42, 0.9);
    color: #e2e8f0;
    display: none;
  }
  .banner.show { display: block; }
  .banner.info { border-color: rgba(14, 165, 233, 0.35); background: rgba(14, 165, 233, 0.1); color: #bae6fd; }
  .banner.warn { border-color: rgba(245, 158, 11, 0.4); background: rgba(245, 158, 11, 0.1); color: #fde68a; }
  .banner.error { border-color: rgba(225, 29, 72, 0.45); background: rgba(225, 29, 72, 0.12); color: #fecdd3; }
  .stage-wrap {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 16px 18px;
    min-height: 0;
  }
  .screen-stage {
    display: none;
    position: relative;
    width: 100%;
    max-height: 58vh;
    background: #020617;
    border: 1px solid rgba(14, 165, 233, 0.35);
    border-radius: 14px;
    overflow: hidden;
    aspect-ratio: 16 / 9;
    margin: 0 auto;
  }
  .screen-stage.active { display: flex; align-items: center; justify-content: center; }
  .screen-stage video { width: 100%; height: 100%; object-fit: contain; background: #000; }
  .screen-label {
    position: absolute;
    left: 12px;
    top: 12px;
    padding: 4px 10px;
    border-radius: 8px;
    font-size: 0.74rem;
    font-weight: 600;
    background: rgba(2, 6, 23, 0.8);
    color: #bae6fd;
    border: 1px solid rgba(14, 165, 233, 0.35);
  }
  .grid {
    flex: 1;
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
    gap: 12px;
    align-content: start;
  }
  .tile {
    position: relative;
    background: linear-gradient(160deg, var(--panel-2), #09101f);
    border: 1px solid var(--border);
    border-radius: 14px;
    overflow: hidden;
    aspect-ratio: 16 / 9;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .tile video {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    background: #020617;
  }
  .tile video.mirror { transform: scaleX(-1); }
  .avatar {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    color: #cbd5e1;
    background: linear-gradient(160deg, #13203a, #0a1120);
  }
  .avatar.hidden { display: none; }
  .avatar-circle {
    width: 62px;
    height: 62px;
    border-radius: 50%;
    background: rgba(14, 165, 233, 0.2);
    border: 1px solid rgba(14, 165, 233, 0.45);
    color: #bae6fd;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 1.35rem;
    font-weight: 700;
    text-transform: uppercase;
  }
  .tile-footer {
    position: absolute;
    left: 10px;
    right: 10px;
    bottom: 10px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    pointer-events: none;
  }
  .tile-name {
    padding: 4px 10px;
    border-radius: 8px;
    font-size: 0.76rem;
    font-weight: 600;
    background: rgba(2, 6, 23, 0.78);
    color: #f8fafc;
    max-width: 78%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tile-mic {
    padding: 3px 8px;
    border-radius: 8px;
    font-size: 0.7rem;
    font-weight: 600;
    background: rgba(2, 6, 23, 0.78);
    color: #6ee7b7;
  }
  .tile-mic.muted { color: #fda4af; }
  .lobby {
    margin: auto;
    width: 100%;
    max-width: 500px;
    background: rgba(15, 23, 42, 0.92);
    border: 1px solid var(--border);
    border-radius: 16px;
    padding: 26px 24px;
    text-align: center;
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.45);
  }
  .lobby h2 { margin: 0 0 8px; font-size: 1.25rem; color: #f8fafc; }
  .lobby p { margin: 0 0 18px; font-size: 0.88rem; color: var(--muted); line-height: 1.6; }
  .controls {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    padding: 14px 18px;
    background: rgba(15, 23, 42, 0.92);
    border-top: 1px solid var(--border);
    flex-wrap: wrap;
  }
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    border: 1px solid var(--border);
    background: #1e293b;
    color: #f8fafc;
    font-size: 0.86rem;
    font-weight: 600;
    padding: 10px 16px;
    border-radius: 10px;
    cursor: pointer;
    transition: background 0.15s ease, border-color 0.15s ease, opacity 0.15s ease;
    min-width: 108px;
  }
  .btn:hover:not(:disabled) { background: #29384f; }
  .btn:disabled { opacity: 0.45; cursor: not-allowed; }
  .btn.active { background: rgba(16, 185, 129, 0.18); border-color: rgba(16, 185, 129, 0.5); color: #a7f3d0; }
  .btn.off { background: rgba(225, 29, 72, 0.16); border-color: rgba(225, 29, 72, 0.45); color: #fecdd3; }
  .btn.primary { background: var(--accent-strong); border-color: rgba(125, 211, 252, 0.35); color: #fff; }
  .btn.primary:hover:not(:disabled) { background: var(--accent); }
  .btn.danger { background: var(--danger); border-color: rgba(251, 113, 133, 0.4); color: #fff; }
  .btn.danger:hover:not(:disabled) { background: #be123c; }
  .btn.hidden { display: none !important; }
  .audio-bin { position: fixed; width: 1px; height: 1px; overflow: hidden; opacity: 0; pointer-events: none; }
  .error-shell {
    margin: auto;
    width: 100%;
    max-width: 480px;
    padding: 28px 24px;
    background: rgba(15, 23, 42, 0.94);
    border: 1px solid rgba(225, 29, 72, 0.35);
    border-radius: 16px;
    text-align: center;
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.45);
  }
  .error-shell h1 { margin: 0 0 10px; font-size: 1.25rem; color: #f8fafc; }
  .error-shell p { margin: 0; font-size: 0.9rem; color: #cbd5e1; line-height: 1.6; }
  @media (max-width: 640px) {
    .topbar { padding: 10px 12px; }
    .stage-wrap { padding: 12px; }
    .grid { grid-template-columns: 1fr; }
    .controls { padding: 10px 12px; gap: 8px; }
    .btn { min-width: 0; flex: 1 1 auto; padding: 10px 12px; font-size: 0.82rem; }
  }
`;

const ROOM_SCRIPT = `
(function () {
  var cfgEl = document.getElementById('classroom-config');
  var cfg = {};
  try { cfg = JSON.parse(cfgEl ? cfgEl.textContent : '{}'); } catch (e) { cfg = {}; }

  var statusDot = document.getElementById('status-dot');
  var statusText = document.getElementById('status-text');
  var countEl = document.getElementById('participant-count');
  var bannerEl = document.getElementById('banner');
  var lobbyEl = document.getElementById('lobby');
  var gridEl = document.getElementById('video-grid');
  var screenStage = document.getElementById('screen-stage');
  var screenVideo = document.getElementById('screen-video');
  var screenLabel = document.getElementById('screen-label');
  var audioBin = document.getElementById('audio-bin');

  var joinBtn = document.getElementById('btn-join');
  var lobbyJoinBtn = document.getElementById('btn-lobby-join');
  var leaveBtn = document.getElementById('btn-leave');
  var micBtn = document.getElementById('btn-mic');
  var camBtn = document.getElementById('btn-cam');
  var shareBtn = document.getElementById('btn-share');

  var canPublish = cfg.role === 'host' || cfg.role === 'speaker';
  var meeting = null;
  var joined = false;
  var joining = false;
  var pingTimer = null;
  var leftSent = false;
  var pingIntervalMs = Math.max(15000, Math.min(30000, Math.round((Number(cfg.pingWindowSeconds) || 60) * 500)));

  var tiles = new Map();
  var audioEls = new Map();
  var screenOwnerId = '';

  function showBanner(kind, message) {
    if (!message) {
      bannerEl.className = 'banner';
      bannerEl.textContent = '';
      return;
    }
    bannerEl.className = 'banner show ' + (kind || 'info');
    bannerEl.textContent = message;
  }

  function setStatus(label, connected) {
    statusText.textContent = label;
    statusDot.className = connected ? 'live-dot connected' : 'live-dot';
  }

  function updateCount(fallback) {
    if (meeting && meeting.participants && meeting.participants.joined) {
      var remoteCount = typeof meeting.participants.joined.count === 'number'
        ? meeting.participants.joined.count
        : (typeof meeting.participants.joined.toArray === 'function' ? meeting.participants.joined.toArray().length : 0);
      countEl.textContent = String(remoteCount + (joined ? 1 : 0));
      return;
    }
    var n = Number(fallback);
    countEl.textContent = String(Number.isFinite(n) && n >= 0 ? n : 0);
  }

  function initials(name) {
    var s = String(name || 'P').trim();
    var parts = s.split(/\\s+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return s.slice(0, 2).toUpperCase();
  }

  function getOrCreateTile(id, name, isSelf) {
    if (tiles.has(id)) {
      var existing = tiles.get(id);
      if (name) existing.nameEl.textContent = isSelf ? (name + ' (You)') : name;
      return existing;
    }
    var el = document.createElement('div');
    el.className = 'tile';
    el.setAttribute('data-participant', id);

    var video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    if (isSelf) {
      video.muted = true;
      video.className = 'mirror';
    }

    var avatar = document.createElement('div');
    avatar.className = 'avatar';
    var circle = document.createElement('div');
    circle.className = 'avatar-circle';
    circle.textContent = initials(name);
    avatar.appendChild(circle);

    var footer = document.createElement('div');
    footer.className = 'tile-footer';
    var nameEl = document.createElement('div');
    nameEl.className = 'tile-name';
    nameEl.textContent = isSelf ? ((name || 'You') + ' (You)') : (name || 'Participant');
    var micEl = document.createElement('div');
    micEl.className = 'tile-mic muted';
    micEl.textContent = 'Mic off';
    footer.appendChild(nameEl);
    footer.appendChild(micEl);

    el.appendChild(video);
    el.appendChild(avatar);
    el.appendChild(footer);
    gridEl.appendChild(el);

    var entry = { el: el, video: video, avatar: avatar, nameEl: nameEl, micEl: micEl, isSelf: isSelf };
    tiles.set(id, entry);
    return entry;
  }

  function removeTile(id) {
    var entry = tiles.get(id);
    if (entry) {
      try { entry.video.srcObject = null; } catch (e) {}
      if (entry.el.parentNode) entry.el.parentNode.removeChild(entry.el);
      tiles.delete(id);
    }
    var audio = audioEls.get(id);
    if (audio) {
      try { audio.srcObject = null; } catch (e) {}
      if (audio.parentNode) audio.parentNode.removeChild(audio);
      audioEls.delete(id);
    }
    if (screenOwnerId === id) {
      clearScreenShare();
    }
  }

  function attachVideo(entry, track, enabled) {
    if (enabled && track) {
      entry.video.srcObject = new MediaStream([track]);
      entry.video.play().catch(function () {});
      entry.avatar.classList.add('hidden');
    } else {
      entry.video.srcObject = null;
      entry.avatar.classList.remove('hidden');
    }
  }

  function attachAudio(id, track, enabled) {
    var audio = audioEls.get(id);
    if (enabled && track) {
      if (!audio) {
        audio = document.createElement('audio');
        audio.autoplay = true;
        audio.playsInline = true;
        audioBin.appendChild(audio);
        audioEls.set(id, audio);
      }
      audio.srcObject = new MediaStream([track]);
      audio.play().catch(function () {});
    } else if (audio) {
      audio.srcObject = null;
    }
  }

  function showScreenShare(id, name, track) {
    if (!track) return;
    screenOwnerId = id;
    screenLabel.textContent = (name || 'Participant') + ' is sharing screen';
    screenVideo.srcObject = new MediaStream([track]);
    screenVideo.play().catch(function () {});
    screenStage.classList.add('active');
  }

  function clearScreenShare() {
    screenOwnerId = '';
    try { screenVideo.srcObject = null; } catch (e) {}
    screenStage.classList.remove('active');
  }

  function syncParticipant(p, isSelf) {
    if (!p) return;
    var id = isSelf ? '__self__' : String(p.id || p.customParticipantId || 'remote');
    var entry = getOrCreateTile(id, p.name || cfg.participantName || 'Participant', isSelf);
    attachVideo(entry, p.videoTrack || null, Boolean(p.videoEnabled && p.videoTrack));
    entry.micEl.textContent = p.audioEnabled ? 'Mic on' : 'Mic off';
    entry.micEl.className = p.audioEnabled ? 'tile-mic' : 'tile-mic muted';
    if (!isSelf) {
      attachAudio(id, p.audioTrack || null, Boolean(p.audioEnabled && p.audioTrack));
    }
    var shareTrack = p.screenShareTracks && p.screenShareTracks.video ? p.screenShareTracks.video : null;
    if (p.screenShareEnabled && shareTrack) {
      showScreenShare(id, isSelf ? 'You' : (p.name || 'Participant'), shareTrack);
    } else if (screenOwnerId === id) {
      clearScreenShare();
    }
  }

  function syncControlButtons() {
    joinBtn.classList.toggle('hidden', joined);
    leaveBtn.classList.toggle('hidden', !joined);
    if (!canPublish) {
      micBtn.classList.add('hidden');
      camBtn.classList.add('hidden');
      shareBtn.classList.add('hidden');
      return;
    }
    micBtn.classList.remove('hidden');
    camBtn.classList.remove('hidden');
    shareBtn.classList.remove('hidden');
    var self = meeting && meeting.self ? meeting.self : null;
    var micOn = Boolean(self && self.audioEnabled);
    var camOn = Boolean(self && self.videoEnabled);
    var shareOn = Boolean(self && self.screenShareEnabled);
    micBtn.disabled = !joined;
    camBtn.disabled = !joined;
    shareBtn.disabled = !joined;
    micBtn.textContent = micOn ? 'Mic On' : 'Mic Off';
    micBtn.className = 'btn ' + (micOn ? 'active' : 'off');
    camBtn.textContent = camOn ? 'Camera On' : 'Camera Off';
    camBtn.className = 'btn ' + (camOn ? 'active' : 'off');
    shareBtn.textContent = shareOn ? 'Stop Share' : 'Share Screen';
    shareBtn.className = 'btn ' + (shareOn ? 'active' : '');
  }

  function sendPing(eventName, useBeacon) {
    if (!cfg.pingUrl) return;
    var payload = JSON.stringify({ event: eventName });
    if (useBeacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      try {
        var blob = new Blob([payload], { type: 'application/json' });
        if (navigator.sendBeacon(cfg.pingUrl, blob)) return;
      } catch (e) {}
    }
    try {
      fetch(cfg.pingUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: payload,
        keepalive: Boolean(useBeacon),
        credentials: 'omit',
      }).then(function (res) {
        return res.json().catch(function () { return null; });
      }).then(function (data) {
        if (data && data.presence && !meeting) {
          updateCount(data.presence.active);
        }
      }).catch(function () {});
    } catch (e) {}
  }

  function startHeartbeat() {
    stopHeartbeat();
    leftSent = false;
    sendPing('joined', false);
    pingTimer = setInterval(function () {
      if (joined) sendPing('ping', false);
    }, pingIntervalMs);
  }

  function stopHeartbeat(sendLeft) {
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    if (sendLeft && !leftSent) {
      leftSent = true;
      sendPing('left', true);
    }
  }

  function cleanupMedia() {
    clearScreenShare();
    Array.from(tiles.keys()).forEach(function (id) { removeTile(id); });
    meeting = null;
    joined = false;
    joining = false;
    lobbyEl.style.display = '';
    syncControlButtons();
  }

  function bindMeetingEvents(m) {
    var remote = m.participants && m.participants.joined;
    if (remote && typeof remote.on === 'function') {
      remote.on('participantJoined', function (p) { syncParticipant(p, false); updateCount(); });
      remote.on('participantLeft', function (p) {
        var id = String((p && (p.id || p.customParticipantId)) || '');
        if (id) removeTile(id);
        updateCount();
      });
      remote.on('videoUpdate', function (p) { syncParticipant(p, false); });
      remote.on('audioUpdate', function (p) { syncParticipant(p, false); });
      remote.on('screenShareUpdate', function (p) { syncParticipant(p, false); });
    }
    if (m.self && typeof m.self.on === 'function') {
      m.self.on('videoUpdate', function () { syncParticipant(m.self, true); syncControlButtons(); });
      m.self.on('audioUpdate', function () { syncParticipant(m.self, true); syncControlButtons(); });
      m.self.on('screenShareUpdate', function () { syncParticipant(m.self, true); syncControlButtons(); });
      m.self.on('roomLeft', function () {
        stopHeartbeat(true);
        cleanupMedia();
        setStatus('Left class', false);
        showBanner('info', 'You have left the live classroom.');
      });
    }
  }

  async function joinRoom() {
    if (joined || joining) return;
    if (!cfg.roomReady || !cfg.authToken) {
      showBanner('error', cfg.mediaError || 'This live classroom is not ready right now. Please try again shortly.');
      return;
    }
    if (typeof window.RealtimeKitClient === 'undefined' || typeof window.RealtimeKitClient.init !== 'function') {
      showBanner('error', 'The classroom player could not load. Please check your internet connection and reload.');
      return;
    }
    joining = true;
    joinBtn.disabled = true;
    if (lobbyJoinBtn) lobbyJoinBtn.disabled = true;
    setStatus('Connecting...', false);
    showBanner('info', 'Joining the live classroom...');
    try {
      meeting = await window.RealtimeKitClient.init({
        authToken: cfg.authToken,
        defaults: {
          audio: canPublish,
          video: canPublish,
        },
      });
      bindMeetingEvents(meeting);
      await meeting.join();
      joined = true;
      joining = false;
      lobbyEl.style.display = 'none';
      showBanner('', '');
      setStatus('Live', true);
      syncParticipant(meeting.self, true);
      var existing = meeting.participants && meeting.participants.joined && typeof meeting.participants.joined.toArray === 'function'
        ? meeting.participants.joined.toArray()
        : [];
      existing.forEach(function (p) { syncParticipant(p, false); });
      updateCount();
      syncControlButtons();
      startHeartbeat();
      if (!canPublish) {
        showBanner('info', cfg.queuePosition > 0
          ? ('You are listening in queue position #' + cfg.queuePosition + '.')
          : 'You joined in listen-only mode.');
      }
    } catch (err) {
      joining = false;
      joinBtn.disabled = false;
      if (lobbyJoinBtn) lobbyJoinBtn.disabled = false;
      setStatus('Not connected', false);
      showBanner('error', 'Could not join the live classroom. Please allow microphone/camera access and try again.');
      cleanupMedia();
    }
  }

  async function leaveRoom() {
    stopHeartbeat(true);
    if (meeting && typeof meeting.leave === 'function') {
      try { await meeting.leave(); } catch (e) {}
    }
    cleanupMedia();
    joinBtn.disabled = false;
    if (lobbyJoinBtn) lobbyJoinBtn.disabled = false;
    setStatus('Left class', false);
    showBanner('info', 'You left the live classroom. Click Join Class to re-enter.');
  }

  async function toggleMic() {
    if (!joined || !meeting || !meeting.self || !canPublish) return;
    try {
      if (meeting.self.audioEnabled) await meeting.self.disableAudio();
      else await meeting.self.enableAudio();
      syncParticipant(meeting.self, true);
      syncControlButtons();
    } catch (e) {
      showBanner('warn', 'Could not change microphone state. Check browser permissions.');
    }
  }

  async function toggleCam() {
    if (!joined || !meeting || !meeting.self || !canPublish) return;
    try {
      if (meeting.self.videoEnabled) await meeting.self.disableVideo();
      else await meeting.self.enableVideo();
      syncParticipant(meeting.self, true);
      syncControlButtons();
    } catch (e) {
      showBanner('warn', 'Could not change camera state. Check browser permissions.');
    }
  }

  async function toggleShare() {
    if (!joined || !meeting || !meeting.self || !canPublish) return;
    try {
      if (meeting.self.screenShareEnabled) await meeting.self.disableScreenShare();
      else await meeting.self.enableScreenShare();
      syncParticipant(meeting.self, true);
      syncControlButtons();
    } catch (e) {
      showBanner('warn', 'Screen sharing was cancelled or is not supported on this device.');
    }
  }

  joinBtn.addEventListener('click', joinRoom);
  if (lobbyJoinBtn) lobbyJoinBtn.addEventListener('click', joinRoom);
  leaveBtn.addEventListener('click', leaveRoom);
  micBtn.addEventListener('click', toggleMic);
  camBtn.addEventListener('click', toggleCam);
  shareBtn.addEventListener('click', toggleShare);

  window.addEventListener('pagehide', function () {
    if (joined) stopHeartbeat(true);
  });
  window.addEventListener('beforeunload', function () {
    if (joined) stopHeartbeat(true);
  });

  if (cfg.mediaError) {
    showBanner('error', cfg.mediaError);
    if (lobbyJoinBtn) lobbyJoinBtn.disabled = true;
    joinBtn.disabled = true;
  } else if (cfg.downgraded) {
    showBanner('warn', 'Speaker slots are currently full. You joined as a listener.');
  }
  syncControlButtons();
  updateCount(cfg.initialCount);
})();
`;

export function classroomHtmlResponse(html, status = 200) {
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-robots-tag': 'noindex, nofollow',
      'content-security-policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline' https://cdn.jsdelivr.net; connect-src 'self' wss: https:; img-src 'self' data: https: blob:; media-src 'self' blob: mediastream:; frame-ancestors *",
    },
  });
}

export function renderLiveClassroomErrorPage({
  title = 'Live Classroom Unavailable',
  message = 'This live class link is not valid or has expired.',
} = {}) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta name="robots" content="noindex,nofollow" />
<title>${escapeHtml(title)}</title>
<style>${ROOM_STYLE}</style>
</head>
<body>
  <main class="error-shell">
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
  </main>
</body>
</html>`;
}

export function renderLiveClassroomPage({
  title = 'Live Classroom',
  courseTitle = '',
  participantName = 'Participant',
  role = 'listener',
  downgraded = false,
  queuePosition = 0,
  presence = null,
  authToken = '',
  participantId = '',
  pingUrl = '',
  mediaError = '',
  roomReady = false,
} = {}) {
  const safeRole = role === 'host' || role === 'speaker' ? role : 'listener';
  const roleLabel = safeRole === 'host' ? 'Host' : (safeRole === 'speaker' ? 'Speaker' : 'Listener');
  const pingWindowSeconds = Math.max(30, Number(presence?.ping_window_seconds) || 60);
  const initialCount = Math.max(0, Number(presence?.active) || 0);
  const config = {
    role: safeRole,
    downgraded: Boolean(downgraded),
    queuePosition: Math.max(0, Number(queuePosition) || 0),
    participantName: String(participantName || 'Participant').slice(0, 120),
    participantId: String(participantId || '').slice(0, 80),
    authToken: roomReady ? String(authToken || '') : '',
    pingUrl: String(pingUrl || ''),
    pingWindowSeconds,
    initialCount,
    roomReady: Boolean(roomReady && authToken),
    mediaError: String(mediaError || '').slice(0, 240),
  };

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta name="robots" content="noindex,nofollow" />
<title>${escapeHtml(title)} · Live Classroom</title>
<style>${ROOM_STYLE}</style>
</head>
<body>
  <header class="topbar">
    <div class="brand-group">
      <h1 class="room-title">${escapeHtml(title)}</h1>
      ${courseTitle ? `<div class="room-sub">${escapeHtml(courseTitle)}</div>` : ''}
    </div>
    <div class="meta-group">
      <span class="badge"><span id="status-dot" class="live-dot"></span><span id="status-text">Ready</span></span>
      <span class="badge badge-role-${safeRole}">${escapeHtml(roleLabel)}</span>
      <span class="badge"><span id="participant-count">${initialCount}</span>&nbsp;in class</span>
    </div>
  </header>

  <div id="banner" class="banner" role="status" aria-live="polite"></div>

  <main class="stage-wrap">
    <section id="lobby" class="lobby">
      <h2>${escapeHtml(title)}</h2>
      <p>${safeRole === 'listener'
        ? 'Join to watch and listen to this live class. Your attendance is tracked automatically while connected.'
        : 'Click below to enter the classroom with live audio, camera, and screen sharing controls.'}</p>
      <button id="btn-lobby-join" type="button" class="btn primary">Join Live Class</button>
    </section>

    <section id="screen-stage" class="screen-stage" aria-label="Shared screen">
      <div id="screen-label" class="screen-label">Screen share</div>
      <video id="screen-video" autoplay playsinline></video>
    </section>

    <section id="video-grid" class="grid" aria-label="Participants"></section>
  </main>

  <footer class="controls">
    <button id="btn-join" type="button" class="btn primary">Join Class</button>
    <button id="btn-mic" type="button" class="btn active hidden">Mic On</button>
    <button id="btn-cam" type="button" class="btn active hidden">Camera On</button>
    <button id="btn-share" type="button" class="btn hidden">Share Screen</button>
    <button id="btn-leave" type="button" class="btn danger hidden">Leave</button>
  </footer>

  <div id="audio-bin" class="audio-bin" aria-hidden="true"></div>
  <script id="classroom-config" type="application/json">${safeScriptJson(config)}</script>
  <script src="https://cdn.jsdelivr.net/npm/@cloudflare/realtimekit@latest/dist/browser.js" crossorigin="anonymous"></script>
  <script>${ROOM_SCRIPT}</script>
</body>
</html>`;
}

export default {
  classroomHtmlResponse,
  renderLiveClassroomErrorPage,
  renderLiveClassroomPage,
};
