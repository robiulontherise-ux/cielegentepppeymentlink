// Self-contained, white-labeled Live Classroom HTML page rendered for browser
// navigations to /api/nc/v1/live/join?token=...
//
// Security notes:
// - All dynamic strings inserted into HTML are escaped via escapeHtml() or textContent.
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

function safeHttpsUrl(value) {
  const raw = String(value || '').trim();
  if (!raw || raw.length > 500) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return '';
    if (parsed.username || parsed.password) return '';
    return parsed.toString().slice(0, 500);
  } catch {
    return '';
  }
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
    overflow-x: hidden;
  }
  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 16px;
    background: rgba(15, 23, 42, 0.92);
    border-bottom: 1px solid var(--border);
    backdrop-filter: blur(10px);
    flex-wrap: wrap;
    z-index: 20;
  }
  .brand-group { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .room-title {
    margin: 0;
    font-size: 0.98rem;
    font-weight: 700;
    color: #f8fafc;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 52vw;
  }
  .room-sub {
    font-size: 0.76rem;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 52vw;
  }
  .meta-group { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.74rem;
    font-weight: 600;
    padding: 4px 10px;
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
    margin: 10px 16px 0;
    padding: 9px 14px;
    border-radius: 10px;
    font-size: 0.84rem;
    line-height: 1.5;
    border: 1px solid var(--border);
    background: rgba(15, 23, 42, 0.9);
    color: #e2e8f0;
    display: none;
  }
  .banner.show { display: block; }
  .banner.info { border-color: rgba(14, 165, 233, 0.35); background: rgba(14, 165, 233, 0.1); color: #bae6fd; }
  .banner.warn { border-color: rgba(245, 158, 11, 0.45); background: rgba(245, 158, 11, 0.12); color: #fde68a; }
  .banner.error { border-color: rgba(225, 29, 72, 0.45); background: rgba(225, 29, 72, 0.12); color: #fecdd3; }

  .host-toolbar {
    display: none;
    align-items: center;
    gap: 10px;
    padding: 8px 16px;
    background: rgba(10, 18, 34, 0.94);
    border-bottom: 1px solid var(--border);
    flex-wrap: wrap;
    font-size: 0.76rem;
  }
  .host-toolbar.show { display: flex; }
  .toolbar-group {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding-right: 10px;
    border-right: 1px solid var(--border);
    flex-wrap: wrap;
  }
  .toolbar-group:last-child { border-right: 0; padding-right: 0; }
  .toolbar-label { color: var(--muted); font-weight: 600; margin-right: 2px; }
  .chip-btn {
    border: 1px solid var(--border);
    background: #162238;
    color: #cbd5e1;
    font-size: 0.72rem;
    font-weight: 600;
    padding: 4px 9px;
    border-radius: 7px;
    cursor: pointer;
    transition: all 0.12s ease;
  }
  .chip-btn:hover { background: #223352; color: #fff; }
  .chip-btn.on { background: rgba(16, 185, 129, 0.18); border-color: rgba(16, 185, 129, 0.55); color: #a7f3d0; }
  .chip-btn.off { background: rgba(225, 29, 72, 0.14); border-color: rgba(225, 29, 72, 0.45); color: #fecdd3; }
  .chip-btn.sel { background: rgba(14, 165, 233, 0.2); border-color: rgba(14, 165, 233, 0.6); color: #bae6fd; }
  .toolbar-select {
    background: #162238;
    color: #e2e8f0;
    border: 1px solid var(--border);
    border-radius: 7px;
    padding: 3px 6px;
    font-size: 0.72rem;
    font-weight: 600;
  }

  .workspace {
    flex: 1;
    display: flex;
    min-height: 0;
    overflow: hidden;
  }
  .workspace.panel-left { flex-direction: row-reverse; }
  .workspace.panel-bottom { flex-direction: column; }
  .workspace.panel-hidden .side-panel { display: none !important; }

  .stage-wrap {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 14px 16px;
    min-height: 0;
    min-width: 0;
    overflow-y: auto;
    position: relative;
  }

  /* Teacher Solo / Screen Share Stage */
  .screen-stage {
    display: none;
    position: relative;
    width: 100%;
    flex: 1;
    min-height: 300px;
    max-height: 70vh;
    background: #020617;
    border: 1px solid rgba(14, 165, 233, 0.35);
    border-radius: 14px;
    overflow: hidden;
    margin: 0 auto;
  }
  .screen-stage.active { display: flex; align-items: center; justify-content: center; }
  .screen-stage > video { width: 100%; height: 100%; object-fit: contain; background: #000; }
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
    z-index: 4;
  }

  /* Floating Teacher Face Overlay during Screen / Window / Tab Share */
  .pip-overlay {
    display: none;
    position: absolute;
    z-index: 6;
    overflow: hidden;
    border: 2px solid rgba(14, 165, 233, 0.9);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.65);
    background: #09101f;
    align-items: center;
    justify-content: center;
    transform: translate(-50%, -50%);
    min-width: 28px;
    max-width: 44%;
    touch-action: none;
    user-select: none;
  }
  .pip-overlay.active { display: flex; }
  .pip-overlay.is-draggable { cursor: grab; }
  .pip-overlay.is-dragging { cursor: grabbing; box-shadow: 0 16px 40px rgba(14, 165, 233, 0.35); }
  .pip-overlay video { width: 100%; height: 100%; object-fit: cover; display: block; pointer-events: none; }
  .pip-overlay.mirror video { transform: scaleX(-1); }
  .pip-shape-circle { border-radius: 50%; aspect-ratio: 1 / 1; }
  .pip-shape-square { border-radius: 14px; aspect-ratio: 1 / 1; }
  .pip-resize-handle {
    display: none;
    position: absolute;
    right: 6px;
    bottom: 6px;
    width: 18px;
    height: 18px;
    border-radius: 6px;
    border: 1px solid rgba(255, 255, 255, 0.75);
    background: rgba(2, 6, 23, 0.8);
    cursor: nwse-resize;
    z-index: 8;
    touch-action: none;
  }
  .pip-resize-handle::after {
    content: "";
    position: absolute;
    right: 4px;
    bottom: 4px;
    width: 7px;
    height: 7px;
    border-right: 2px solid #e2e8f0;
    border-bottom: 2px solid #e2e8f0;
  }
  .pip-overlay.is-draggable .pip-resize-handle { display: block; }
  .pip-shape-circle .pip-resize-handle { right: 10%; bottom: 10%; }
  .toolbar-range { width: 88px; accent-color: var(--accent); cursor: pointer; vertical-align: middle; }
  .toolbar-val { font-size: 0.72rem; color: #cbd5e1; min-width: 30px; font-variant-numeric: tabular-nums; }

  /* Video Grid + Teacher Solo Layouts */
  .grid {
    flex: 1;
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 12px;
    align-content: start;
  }
  .grid.solo-layout {
    display: flex;
    align-items: center;
    justify-content: center;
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
    transition: all 0.2s ease;
  }
  .tile.is-host { border-color: rgba(14, 165, 233, 0.5); }
  .layout-solo-circle .tile.is-host {
    border-radius: 50%;
    aspect-ratio: 1 / 1;
    width: min(360px, 70vw);
    max-width: 100%;
    margin: 0 auto;
    border-width: 3px;
  }
  .layout-solo-rounded .tile.is-host {
    border-radius: 18px;
    width: min(760px, 100%);
    margin: 0 auto;
  }
  .layout-solo-fullscreen .tile.is-host {
    border-radius: 10px;
    width: 100%;
    height: 100%;
    min-height: 62vh;
    aspect-ratio: auto;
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
    gap: 8px;
    color: #cbd5e1;
    background: linear-gradient(160deg, #13203a, #0a1120);
  }
  .avatar.hidden { display: none; }
  .avatar-circle {
    width: 58px;
    height: 58px;
    border-radius: 50%;
    background: rgba(14, 165, 233, 0.2);
    border: 1px solid rgba(14, 165, 233, 0.45);
    color: #bae6fd;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 1.25rem;
    font-weight: 700;
    text-transform: uppercase;
  }
  .tile-footer {
    position: absolute;
    left: 8px;
    right: 8px;
    bottom: 8px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    pointer-events: none;
  }
  .tile-name {
    padding: 3px 9px;
    border-radius: 8px;
    font-size: 0.74rem;
    font-weight: 600;
    background: rgba(2, 6, 23, 0.78);
    color: #f8fafc;
    max-width: 72%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tile-mic {
    padding: 3px 7px;
    border-radius: 7px;
    font-size: 0.68rem;
    font-weight: 600;
    background: rgba(2, 6, 23, 0.78);
    color: #6ee7b7;
  }
  .tile-mic.muted { color: #fda4af; }

  /* Side Panel (Participants / Hand Queue / Chat) */
  .side-panel {
    width: 310px;
    min-width: 260px;
    max-width: 100%;
    background: rgba(12, 20, 38, 0.96);
    border-left: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .workspace.panel-left .side-panel { border-left: 0; border-right: 1px solid var(--border); }
  .workspace.panel-bottom .side-panel {
    width: 100%;
    min-width: 0;
    max-height: 240px;
    border-left: 0;
    border-top: 1px solid var(--border);
  }
  .side-panel.closed { display: none; }
  .panel-tabs {
    display: flex;
    border-bottom: 1px solid var(--border);
    background: rgba(8, 13, 26, 0.8);
  }
  .panel-tab {
    flex: 1;
    border: 0;
    background: transparent;
    color: var(--muted);
    font-size: 0.76rem;
    font-weight: 700;
    padding: 10px 6px;
    cursor: pointer;
    border-bottom: 2px solid transparent;
  }
  .panel-tab.active { color: #e0f2fe; border-bottom-color: var(--accent); background: rgba(14, 165, 233, 0.08); }
  .panel-body { flex: 1; overflow-y: auto; padding: 10px 12px; min-height: 0; display: flex; flex-direction: column; gap: 8px; }
  .panel-section.hidden { display: none; }
  .person-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 10px;
    border-radius: 10px;
    border: 1px solid var(--border);
    background: rgba(15, 23, 42, 0.72);
    font-size: 0.78rem;
  }
  .person-info { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .person-name { font-weight: 600; color: #f1f5f9; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .person-meta { font-size: 0.68rem; color: var(--muted); }
  .person-actions { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; justify-content: flex-end; }
  .mini-btn {
    border: 1px solid var(--border);
    background: #1e293b;
    color: #e2e8f0;
    font-size: 0.67rem;
    font-weight: 600;
    padding: 3px 7px;
    border-radius: 6px;
    cursor: pointer;
  }
  .mini-btn.allow { background: rgba(16, 185, 129, 0.2); border-color: rgba(16, 185, 129, 0.5); color: #a7f3d0; }
  .mini-btn.warn { background: rgba(245, 158, 11, 0.16); border-color: rgba(245, 158, 11, 0.45); color: #fde68a; }
  .mini-btn.del { background: rgba(225, 29, 72, 0.16); border-color: rgba(225, 29, 72, 0.45); color: #fecdd3; }
  .empty-note { color: var(--muted); font-size: 0.78rem; text-align: center; padding: 14px 6px; }

  .chat-list { flex: 1; display: flex; flex-direction: column; gap: 7px; overflow-y: auto; min-height: 120px; }
  .chat-item {
    padding: 7px 10px;
    border-radius: 10px;
    background: rgba(15, 23, 42, 0.8);
    border: 1px solid var(--border);
    font-size: 0.78rem;
    line-height: 1.45;
  }
  .chat-item.notice { border-color: rgba(14, 165, 233, 0.5); background: rgba(14, 165, 233, 0.12); }
  .chat-head { display: flex; justify-content: space-between; gap: 8px; font-size: 0.68rem; color: var(--muted); margin-bottom: 2px; }
  .chat-author { font-weight: 700; color: #bae6fd; }
  .chat-text { color: #f1f5f9; word-break: break-word; }
  .chat-form {
    display: flex;
    gap: 6px;
    padding: 9px 10px;
    border-top: 1px solid var(--border);
    background: rgba(8, 13, 26, 0.9);
  }
  .chat-input {
    flex: 1;
    min-width: 0;
    background: #0f172a;
    border: 1px solid var(--border);
    border-radius: 8px;
    color: #f8fafc;
    font-size: 0.78rem;
    padding: 7px 10px;
    outline: none;
  }
  .chat-input:focus { border-color: var(--accent); }
  .chat-input:disabled { opacity: 0.5; }
  .chat-closed-note { font-size: 0.72rem; color: #fde68a; padding: 6px 10px; text-align: center; background: rgba(245, 158, 11, 0.1); border-top: 1px solid rgba(245, 158, 11, 0.25); }

  .lobby {
    margin: auto;
    width: 100%;
    max-width: 500px;
    background: rgba(15, 23, 42, 0.94);
    border: 1px solid var(--border);
    border-radius: 16px;
    padding: 26px 24px;
    text-align: center;
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.45);
  }
  .lobby h2 { margin: 0 0 8px; font-size: 1.25rem; color: #f8fafc; }
  .lobby p { margin: 0 0 18px; font-size: 0.86rem; color: var(--muted); line-height: 1.6; }
  .prejoin-field { text-align: left; margin: 0 auto 14px; max-width: 340px; }
  .prejoin-label { display: block; font-size: 0.78rem; font-weight: 700; color: #cbd5e1; margin-bottom: 6px; }
  .prejoin-input {
    width: 100%;
    padding: 10px 12px;
    border-radius: 10px;
    border: 1px solid var(--border);
    background: #09101f;
    color: #f8fafc;
    font-size: 0.9rem;
    outline: none;
  }
  .prejoin-input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.2); }
  .prejoin-hint { font-size: 0.71rem; color: var(--muted); margin-top: 5px; }
  .prejoin-err { font-size: 0.74rem; color: #fda4af; margin-top: 5px; min-height: 16px; }
  .controls {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 11px 14px;
    background: rgba(15, 23, 42, 0.95);
    border-top: 1px solid var(--border);
    flex-wrap: wrap;
    z-index: 20;
  }
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    border: 1px solid var(--border);
    background: #1e293b;
    color: #f8fafc;
    font-size: 0.82rem;
    font-weight: 600;
    padding: 9px 13px;
    border-radius: 10px;
    cursor: pointer;
    transition: background 0.15s ease, border-color 0.15s ease, opacity 0.15s ease;
    white-space: nowrap;
  }
  .btn:hover:not(:disabled) { background: #29384f; }
  .btn:disabled { opacity: 0.45; cursor: not-allowed; }
  .btn.active { background: rgba(16, 185, 129, 0.18); border-color: rgba(16, 185, 129, 0.5); color: #a7f3d0; }
  .btn.off { background: rgba(225, 29, 72, 0.16); border-color: rgba(225, 29, 72, 0.45); color: #fecdd3; }
  .btn.primary { background: var(--accent-strong); border-color: rgba(125, 211, 252, 0.35); color: #fff; }
  .btn.primary:hover:not(:disabled) { background: var(--accent); }
  .btn.warn { background: rgba(245, 158, 11, 0.18); border-color: rgba(245, 158, 11, 0.5); color: #fde68a; }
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
  @media (max-width: 780px) {
    .workspace { flex-direction: column; }
    .side-panel { width: 100%; min-width: 0; max-height: 40vh; border-left: 0; border-top: 1px solid var(--border); }
    .room-title, .room-sub { max-width: 90vw; }
    .btn { padding: 8px 10px; font-size: 0.78rem; }
  }
`;

const ROOM_SCRIPT = `
(function () {
  var cfgEl = document.getElementById('classroom-config');
  var cfg = {};
  try { cfg = JSON.parse(cfgEl ? cfgEl.textContent : '{}'); } catch (e) { cfg = {}; }

  var workspaceEl = document.getElementById('workspace');
  var statusDot = document.getElementById('status-dot');
  var statusText = document.getElementById('status-text');
  var countEl = document.getElementById('participant-count');
  var speakerBadgeEl = document.getElementById('speaker-count');
  var roleBadgeEl = document.getElementById('role-badge');
  var bannerEl = document.getElementById('banner');
  var lobbyEl = document.getElementById('lobby');
  var gridEl = document.getElementById('video-grid');
  var screenStage = document.getElementById('screen-stage');
  var screenVideo = document.getElementById('screen-video');
  var screenLabel = document.getElementById('screen-label');
  var pipOverlay = document.getElementById('pip-overlay');
  var pipVideo = document.getElementById('pip-video');
  var pipResizeHandle = document.getElementById('pip-resize-handle');
  var audioBin = document.getElementById('audio-bin');

  var hostToolbar = document.getElementById('host-toolbar');
  var toggleSelfUnmute = document.getElementById('toggle-self-unmute');
  var toggleHandRaise = document.getElementById('toggle-hand-raise');
  var toggleChatBtn = document.getElementById('toggle-chat');
  var soloLayoutBtns = document.querySelectorAll('[data-solo]');
  var pipShapeBtns = document.querySelectorAll('[data-pip-shape]');
  var pipSizeBtns = document.querySelectorAll('[data-pip-size]');
  var pipSizeSlider = document.getElementById('pip-size-slider');
  var pipSizeLabel = document.getElementById('pip-size-label');
  var pipCornerSelect = document.getElementById('pip-corner-select');
  var panelPosSelect = document.getElementById('panel-pos-select');

  var sidePanel = document.getElementById('side-panel');
  var tabParticipants = document.getElementById('tab-participants');
  var tabChat = document.getElementById('tab-chat');
  var secParticipants = document.getElementById('sec-participants');
  var secChat = document.getElementById('sec-chat');
  var handQueueEl = document.getElementById('hand-queue-list');
  var peopleListEl = document.getElementById('people-list');
  var chatListEl = document.getElementById('chat-list');
  var chatForm = document.getElementById('chat-form');
  var chatInput = document.getElementById('chat-input');
  var chatClosedNote = document.getElementById('chat-closed-note');

  var joinBtn = document.getElementById('btn-join');
  var lobbyJoinBtn = document.getElementById('btn-lobby-join');
  var prejoinNameInput = document.getElementById('prejoin-display-name');
  var prejoinNameErr = document.getElementById('prejoin-name-error');
  var leaveBtn = document.getElementById('btn-leave');
  var micBtn = document.getElementById('btn-mic');
  var camBtn = document.getElementById('btn-cam');
  var shareBtn = document.getElementById('btn-share');
  var handBtn = document.getElementById('btn-hand');
  var panelToggleBtn = document.getElementById('btn-panel');

  var currentRole = cfg.role || 'listener';
  var isHost = currentRole === 'host';
  var canPublish = currentRole === 'host' || currentRole === 'speaker';
  var currentAuthToken = cfg.authToken || '';
  var currentDisplayName = '';
  var permissions = Object.assign({ allow_self_unmute: false, allow_hand_raise: true, allow_chat: true }, cfg.permissions || {});
  var layout = Object.assign({
    solo_mode: 'rounded',
    pip_shape: 'circle',
    pip_size: 'medium',
    pip_corner: 'bottom-right',
    pip_x: 86,
    pip_y: 80,
    pip_width_pct: 16,
    panel_position: 'right'
  }, cfg.layout || {});
  var hostParticipantId = String(cfg.hostParticipantId || '');
  var pipDragging = false;
  var chatMessages = Array.isArray(cfg.chat) ? cfg.chat.slice() : [];
  var handRaised = Boolean(cfg.handRaised);
  var sideOpen = true;
  var activePanelTab = 'people';
  var meeting = null;
  var joined = false;
  var joining = false;
  var pingTimer = null;
  var leftSent = false;
  var pingIntervalMs = 5000;
  var speakerCap = Number(cfg.speakerMax) || 20;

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

  function updateRoleBadge() {
    var label = currentRole === 'host' ? 'Host' : (currentRole === 'speaker' ? 'Speaker' : 'Listener');
    if (roleBadgeEl) {
      roleBadgeEl.textContent = label;
      roleBadgeEl.className = 'badge badge-role-' + currentRole;
    }
  }

  function clampNum(v, min, max, fallback) {
    var n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.round(Math.min(max, Math.max(min, n)) * 10) / 10;
  }

  function validateDisplayName(raw) {
    var str = String(raw || '');
    if (/[\\x00-\\x1F\\x7F]/.test(str)) {
      return { ok: false, message: 'Display name cannot contain control characters.' };
    }
    var cleaned = str.replace(/[<>]/g, '').replace(/\\s+/g, ' ').trim();
    if (!cleaned) {
      return { ok: false, message: 'Please enter your display name to join.' };
    }
    if (cleaned.length > 40) {
      return { ok: false, message: 'Display name must be 40 characters or fewer.' };
    }
    if (cleaned.indexOf('@') >= 0 || /[^\\s@]+@[^\\s@]+\\.[^\\s@]+/.test(cleaned)) {
      return { ok: false, message: 'Email addresses are not allowed as display names.' };
    }
    if (/^(?:tg[:_-]?)?-?\\d{5,}$/i.test(cleaned)) {
      return { ok: false, message: 'Numeric IDs are not allowed as display names.' };
    }
    return { ok: true, value: cleaned };
  }

  function resolveValidatedDisplayName(focusIfInvalid) {
    var raw = prejoinNameInput ? prejoinNameInput.value : currentDisplayName;
    var check = validateDisplayName(raw);
    if (!check.ok) {
      if (prejoinNameErr) prejoinNameErr.textContent = check.message;
      if (focusIfInvalid && prejoinNameInput) {
        try { prejoinNameInput.focus(); } catch (e) {}
      }
      return '';
    }
    if (prejoinNameErr) prejoinNameErr.textContent = '';
    currentDisplayName = check.value;
    if (prejoinNameInput && prejoinNameInput.value !== check.value) prejoinNameInput.value = check.value;
    return check.value;
  }

  function resolveTeacherOverlayParticipant() {
    if (!meeting) return null;
    if (isHost && meeting.self) {
      return { id: '__self__', participant: meeting.self, isSelf: true };
    }
    var joinedObj = meeting.participants && meeting.participants.joined;
    var list = joinedObj && typeof joinedObj.toArray === 'function' ? joinedObj.toArray() : [];
    for (var i = 0; i < list.length; i += 1) {
      var p = list[i];
      if (!p) continue;
      var pid = String(p.id || p.customParticipantId || '');
      var customId = String(p.customParticipantId || '');
      var preset = String(p.presetName || '').toLowerCase();
      if ((hostParticipantId && (pid === hostParticipantId || customId === hostParticipantId)) || preset.indexOf('host') >= 0) {
        return { id: pid || 'remote', participant: p, isSelf: false };
      }
    }
    if (screenOwnerId && screenOwnerId !== '__self__') {
      for (var j = 0; j < list.length; j += 1) {
        var sp = list[j];
        var spId = String((sp && (sp.id || sp.customParticipantId)) || '');
        if (spId && spId === screenOwnerId) {
          return { id: spId, participant: sp, isSelf: false };
        }
      }
    }
    return null;
  }

  function applyLayoutClasses() {
    gridEl.classList.remove('layout-solo-circle', 'layout-solo-rounded', 'layout-solo-fullscreen');
    gridEl.classList.add('layout-solo-' + (layout.solo_mode || 'rounded'));

    var pipX = clampNum(layout.pip_x, 0, 100, 86);
    var pipY = clampNum(layout.pip_y, 0, 100, 80);
    var pipW = clampNum(layout.pip_width_pct, 5, 40, 16);

    if (pipOverlay) {
      pipOverlay.className = 'pip-overlay pip-shape-' + (layout.pip_shape || 'circle')
        + (isHost ? ' is-draggable' : '')
        + (pipDragging ? ' is-dragging' : '');
      pipOverlay.style.left = pipX + '%';
      pipOverlay.style.top = pipY + '%';
      pipOverlay.style.width = pipW + '%';
      pipOverlay.style.right = 'auto';
      pipOverlay.style.bottom = 'auto';

      var teacher = screenOwnerId ? resolveTeacherOverlayParticipant() : null;
      var teacherTrack = teacher && teacher.participant && teacher.participant.videoEnabled && teacher.participant.videoTrack
        ? teacher.participant.videoTrack
        : null;
      var hasHostCam = Boolean(screenOwnerId && teacherTrack);
      var currentTrack = pipVideo && pipVideo.srcObject && typeof pipVideo.srcObject.getVideoTracks === 'function'
        ? pipVideo.srcObject.getVideoTracks()[0]
        : null;

      if (hasHostCam) {
        if (currentTrack !== teacherTrack) {
          pipVideo.srcObject = new MediaStream([teacherTrack]);
          pipVideo.play().catch(function () {});
        }
        pipOverlay.classList.add('active');
        pipOverlay.classList.toggle('mirror', Boolean(teacher && teacher.isSelf));
      } else {
        if (pipVideo.srcObject) pipVideo.srcObject = null;
        pipOverlay.classList.remove('active', 'mirror');
      }

      tiles.forEach(function (entry, tileId) {
        if (teacher && tileId === teacher.id && hasHostCam) {
          entry.el.style.display = 'none';
        } else if (entry.el.style.display === 'none') {
          entry.el.style.display = '';
        }
      });
    }

    if (pipSizeSlider && !pipDragging) {
      pipSizeSlider.value = String(Math.round(pipW));
    }
    if (pipSizeLabel) {
      pipSizeLabel.textContent = Math.round(pipW) + '%';
    }

    if (workspaceEl) {
      workspaceEl.classList.remove('panel-left', 'panel-bottom', 'panel-hidden');
      if (layout.panel_position === 'left') workspaceEl.classList.add('panel-left');
      else if (layout.panel_position === 'bottom') workspaceEl.classList.add('panel-bottom');
      else if (layout.panel_position === 'hidden') workspaceEl.classList.add('panel-hidden');
    }

    soloLayoutBtns.forEach(function (b) { b.classList.toggle('sel', b.getAttribute('data-solo') === layout.solo_mode); });
    pipShapeBtns.forEach(function (b) { b.classList.toggle('sel', b.getAttribute('data-pip-shape') === layout.pip_shape); });
    pipSizeBtns.forEach(function (b) { b.classList.toggle('sel', b.getAttribute('data-pip-size') === layout.pip_size); });
    if (pipCornerSelect) pipCornerSelect.value = layout.pip_corner || 'bottom-right';
    if (panelPosSelect) panelPosSelect.value = layout.panel_position || 'right';
  }

  function applyPermissionUI() {
    if (hostToolbar) hostToolbar.classList.toggle('show', isHost);
    if (toggleSelfUnmute) {
      toggleSelfUnmute.textContent = 'Open Mic: ' + (permissions.allow_self_unmute ? 'ON' : 'OFF');
      toggleSelfUnmute.className = 'chip-btn ' + (permissions.allow_self_unmute ? 'on' : 'off');
    }
    if (toggleHandRaise) {
      toggleHandRaise.textContent = 'Hand Raise: ' + (permissions.allow_hand_raise ? 'ON' : 'OFF');
      toggleHandRaise.className = 'chip-btn ' + (permissions.allow_hand_raise ? 'on' : 'off');
    }
    if (toggleChatBtn) {
      toggleChatBtn.textContent = 'Chat: ' + (permissions.allow_chat ? 'ON' : 'OFF');
      toggleChatBtn.className = 'chip-btn ' + (permissions.allow_chat ? 'on' : 'off');
    }

    var canChatNow = isHost || permissions.allow_chat;
    if (chatInput) {
      chatInput.disabled = !canChatNow;
      chatInput.placeholder = isHost && !permissions.allow_chat
        ? 'Post a teacher notice (students muted)...'
        : (canChatNow ? 'Type a message...' : 'Chat is turned off by teacher');
    }
    if (chatClosedNote) {
      chatClosedNote.style.display = permissions.allow_chat ? 'none' : 'block';
    }
    syncControlButtons();
  }

  function updateCount(presence) {
    if (presence) {
      if (typeof presence.active === 'number') countEl.textContent = String(presence.active);
      if (speakerBadgeEl && typeof presence.speakers === 'number') {
        speakerBadgeEl.textContent = String(presence.speakers) + '/' + String(presence.speaker_max || speakerCap);
      }
      return;
    }
    if (meeting && meeting.participants && meeting.participants.joined) {
      var remoteCount = typeof meeting.participants.joined.count === 'number'
        ? meeting.participants.joined.count
        : (typeof meeting.participants.joined.toArray === 'function' ? meeting.participants.joined.toArray().length : 0);
      countEl.textContent = String(remoteCount + (joined ? 1 : 0));
    }
  }

  function renderParticipants(presence) {
    if (!peopleListEl || !handQueueEl) return;
    var list = (presence && Array.isArray(presence.participants)) ? presence.participants : [];
    var handQueue = (presence && Array.isArray(presence.hand_queue)) ? presence.hand_queue : [];

    handQueueEl.textContent = '';
    if (handQueue.length === 0) {
      var hEmpty = document.createElement('div');
      hEmpty.className = 'empty-note';
      hEmpty.textContent = 'No raised hands right now.';
      handQueueEl.appendChild(hEmpty);
    } else {
      handQueue.forEach(function (item) {
        var row = document.createElement('div');
        row.className = 'person-row';
        var info = document.createElement('div');
        info.className = 'person-info';
        var nm = document.createElement('div');
        nm.className = 'person-name';
        nm.textContent = '#' + item.position + ' ' + (item.display_name || item.name || 'Student');
        var meta = document.createElement('div');
        meta.className = 'person-meta';
        meta.textContent = 'Raised hand · ' + item.role;
        info.appendChild(nm);
        info.appendChild(meta);
        row.appendChild(info);

        if (isHost) {
          var actions = document.createElement('div');
          actions.className = 'person-actions';
          var allowBtn = document.createElement('button');
          allowBtn.type = 'button';
          allowBtn.className = 'mini-btn allow';
          allowBtn.textContent = 'Allow to Speak';
          allowBtn.addEventListener('click', function () {
            sendAction({ action: 'allow_speaker', target_participant_id: item.participant_id });
          });
          actions.appendChild(allowBtn);
          row.appendChild(actions);
        }
        handQueueEl.appendChild(row);
      });
    }

    peopleListEl.textContent = '';
    if (list.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'empty-note';
      empty.textContent = 'No active participants yet.';
      peopleListEl.appendChild(empty);
      return;
    }
    list.forEach(function (p) {
      var row = document.createElement('div');
      row.className = 'person-row';
      var info = document.createElement('div');
      info.className = 'person-info';
      var nm = document.createElement('div');
      nm.className = 'person-name';
      nm.textContent = (p.display_name || p.name || 'Participant') + (p.participant_id === cfg.participantId ? ' (You)' : '');
      var meta = document.createElement('div');
      meta.className = 'person-meta';
      var tags = [p.role];
      if (p.queue_position > 0) tags.push('queue #' + p.queue_position);
      if (p.hand_raised) tags.push('hand raised');
      if (p.muted_by_host) tags.push('muted');
      meta.textContent = tags.join(' · ');
      info.appendChild(nm);
      info.appendChild(meta);
      row.appendChild(info);

      if (isHost && p.role !== 'host') {
        var actions = document.createElement('div');
        actions.className = 'person-actions';
        if (p.role === 'listener') {
          var upBtn = document.createElement('button');
          upBtn.type = 'button';
          upBtn.className = 'mini-btn allow';
          upBtn.textContent = 'Speak';
          upBtn.addEventListener('click', function () {
            sendAction({ action: 'allow_speaker', target_participant_id: p.participant_id });
          });
          actions.appendChild(upBtn);
        } else {
          var downBtn = document.createElement('button');
          downBtn.type = 'button';
          downBtn.className = 'mini-btn warn';
          downBtn.textContent = 'Listen';
          downBtn.addEventListener('click', function () {
            sendAction({ action: 'move_to_listener', target_participant_id: p.participant_id });
          });
          actions.appendChild(downBtn);
        }
        var muteBtn = document.createElement('button');
        muteBtn.type = 'button';
        muteBtn.className = 'mini-btn';
        muteBtn.textContent = 'Mute';
        muteBtn.addEventListener('click', function () {
          sendAction({ action: 'mute_participant', target_participant_id: p.participant_id });
        });
        var remBtn = document.createElement('button');
        remBtn.type = 'button';
        remBtn.className = 'mini-btn del';
        remBtn.textContent = 'Remove';
        remBtn.addEventListener('click', function () {
          sendAction({ action: 'remove_participant', target_participant_id: p.participant_id });
        });
        actions.appendChild(muteBtn);
        actions.appendChild(remBtn);
        row.appendChild(actions);
      }
      peopleListEl.appendChild(row);
    });
  }

  function renderChat(list) {
    if (!chatListEl) return;
    if (Array.isArray(list)) chatMessages = list;
    chatListEl.textContent = '';
    if (chatMessages.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'empty-note';
      empty.textContent = 'No messages yet.';
      chatListEl.appendChild(empty);
      return;
    }
    chatMessages.forEach(function (m) {
      var card = document.createElement('div');
      card.className = 'chat-item' + (m.is_notice || m.role === 'host' ? ' notice' : '');
      var head = document.createElement('div');
      head.className = 'chat-head';
      var author = document.createElement('span');
      author.className = 'chat-author';
      author.textContent = (m.display_name || m.name || 'Member') + (m.is_notice ? ' (Notice)' : (m.role === 'host' ? ' (Teacher)' : ''));
      var time = document.createElement('span');
      try {
        var dt = new Date(m.created_at);
        time.textContent = Number.isFinite(dt.getTime()) ? dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
      } catch (e) { time.textContent = ''; }
      head.appendChild(author);
      head.appendChild(time);
      var body = document.createElement('div');
      body.className = 'chat-text';
      body.textContent = m.text || '';
      card.appendChild(head);
      card.appendChild(body);
      chatListEl.appendChild(card);
    });
    chatListEl.scrollTop = chatListEl.scrollHeight;
  }

  function initials(name) {
    var s = String(name || 'P').trim();
    var parts = s.split(/\\s+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return s.slice(0, 2).toUpperCase();
  }

  function getOrCreateTile(id, name, isSelf, isTileHost) {
    if (tiles.has(id)) {
      var existing = tiles.get(id);
      if (name) existing.nameEl.textContent = isSelf ? (name + ' (You)') : name;
      if (isTileHost) existing.el.classList.add('is-host');
      return existing;
    }
    var el = document.createElement('div');
    el.className = 'tile' + (isTileHost ? ' is-host' : '');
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
    applyLayoutClasses();
  }

  function clearScreenShare() {
    screenOwnerId = '';
    try { screenVideo.srcObject = null; } catch (e) {}
    screenStage.classList.remove('active');
    applyLayoutClasses();
  }

  function syncParticipant(p, isSelf) {
    if (!p) return;
    var id = isSelf ? '__self__' : String(p.id || p.customParticipantId || 'remote');
    var preset = String(p.presetName || '').toLowerCase();
    var looksHost = isSelf ? isHost : preset.indexOf('host') >= 0;
    var entry = getOrCreateTile(id, isSelf ? (currentDisplayName || 'You') : (p.name || 'Participant'), isSelf, looksHost);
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
    applyLayoutClasses();
  }

  function syncControlButtons() {
    joinBtn.classList.toggle('hidden', joined);
    leaveBtn.classList.toggle('hidden', !joined);
    if (handBtn) {
      handBtn.classList.toggle('hidden', isHost || !joined);
      handBtn.disabled = !joined || (!handRaised && !permissions.allow_hand_raise);
      handBtn.textContent = handRaised ? 'Lower Hand' : 'Raise Hand';
      handBtn.className = 'btn ' + (handRaised ? 'warn' : '') + (isHost || !joined ? ' hidden' : '');
    }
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
    var micLocked = !isHost && !permissions.allow_self_unmute && !micOn;
    micBtn.disabled = !joined || micLocked;
    micBtn.title = micLocked ? 'Teacher has turned off self-unmute' : '';
    camBtn.disabled = !joined;
    shareBtn.disabled = !joined;
    micBtn.textContent = micOn ? 'Mic On' : (micLocked ? 'Mic Locked' : 'Mic Off');
    micBtn.className = 'btn ' + (micOn ? 'active' : 'off');
    camBtn.textContent = camOn ? 'Camera On' : 'Camera Off';
    camBtn.className = 'btn ' + (camOn ? 'active' : 'off');
    shareBtn.textContent = shareOn ? 'Stop Share' : 'Share Screen';
    shareBtn.className = 'btn ' + (shareOn ? 'active' : '');
  }

  async function applyServerSync(data) {
    if (!data || typeof data !== 'object') return;
    if (data.permissions) permissions = Object.assign({}, permissions, data.permissions);
    if (data.layout && !pipDragging) layout = Object.assign({}, layout, data.layout);
    if (Array.isArray(data.chat)) renderChat(data.chat);
    if (data.presence) {
      var pList = Array.isArray(data.presence.participants) ? data.presence.participants : [];
      for (var hi = 0; hi < pList.length; hi += 1) {
        if (pList[hi] && pList[hi].role === 'host' && pList[hi].participant_id) {
          hostParticipantId = String(pList[hi].participant_id);
          break;
        }
      }
      updateCount(data.presence);
      renderParticipants(data.presence);
    }
    if (data.your_state) {
      if (data.your_state.removed_by_host && joined) {
        showBanner('error', 'You were removed from this live class by the teacher.');
        await leaveRoom();
        return;
      }
      if (typeof data.your_state.hand_raised === 'boolean') {
        handRaised = data.your_state.hand_raised;
      }
      if (data.your_state.role && data.your_state.role !== currentRole) {
        currentRole = data.your_state.role;
        isHost = currentRole === 'host';
        canPublish = isHost || currentRole === 'speaker';
        updateRoleBadge();
        if (currentRole === 'speaker') {
          showBanner('info', 'The teacher allowed you to speak! You can now turn on your Mic / Camera.');
          if (data.fresh_auth_token && data.fresh_auth_token !== currentAuthToken) {
            currentAuthToken = data.fresh_auth_token;
            // Re-init silently with elevated speaker media token so real publish works
            await switchMediaToken(data.fresh_auth_token);
          }
        } else if (currentRole === 'listener') {
          if (meeting && meeting.self) {
            try { await meeting.self.disableAudio(); } catch (e) {}
            try { await meeting.self.disableVideo(); } catch (e) {}
            try { await meeting.self.disableScreenShare(); } catch (e) {}
          }
          showBanner('warn', data.your_state.queue_position > 0
            ? ('Moved to listener mode (queue #' + data.your_state.queue_position + ').')
            : 'Moved to listener mode by the teacher.');
        }
      }
      if (data.your_state.muted_by_host && !isHost && meeting && meeting.self && meeting.self.audioEnabled) {
        try { await meeting.self.disableAudio(); } catch (e) {}
        showBanner('warn', 'Your microphone was muted by the teacher.');
      }
    }
    applyPermissionUI();
    applyLayoutClasses();
  }

  async function switchMediaToken(nextToken) {
    if (!nextToken || typeof window.RealtimeKitClient === 'undefined') return;
    try {
      if (meeting && typeof meeting.leave === 'function') {
        try { await meeting.leave(); } catch (e) {}
      }
      clearScreenShare();
      Array.from(tiles.keys()).forEach(function (id) { removeTile(id); });
      meeting = await window.RealtimeKitClient.init({
        authToken: nextToken,
        defaults: { audio: false, video: false },
      });
      bindMeetingEvents(meeting);
      await meeting.join();
      syncParticipant(meeting.self, true);
      var existing = meeting.participants && meeting.participants.joined && typeof meeting.participants.joined.toArray === 'function'
        ? meeting.participants.joined.toArray()
        : [];
      existing.forEach(function (p) { syncParticipant(p, false); });
      syncControlButtons();
    } catch (e) {
      showBanner('warn', 'Speaker permission granted — please click Leave and rejoin to activate mic/camera.');
    }
  }

  function sendPing(eventName, useBeacon) {
    if (!cfg.pingUrl) return;
    var payloadObj = { event: eventName };
    if (currentDisplayName) payloadObj.display_name = currentDisplayName;
    var payload = JSON.stringify(payloadObj);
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
        if (data && data.ok) void applyServerSync(data);
      }).catch(function () {});
    } catch (e) {}
  }

  function sendAction(payload) {
    var targetUrl = cfg.actionUrl || cfg.pingUrl;
    if (!targetUrl) return Promise.resolve(null);
    return fetch(targetUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      credentials: 'omit',
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          if (data && data.message) showBanner('warn', data.message);
          return data;
        }
        if (data && data.message) showBanner(data.queued ? 'warn' : 'info', data.message);
        void applyServerSync(data);
        return data;
      });
    }).catch(function () {
      showBanner('warn', 'Action could not reach the classroom server.');
      return null;
    });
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
    var validName = resolveValidatedDisplayName(true);
    if (!validName) {
      showBanner('warn', 'Please enter a valid display name (max 40 chars, no email or numeric ID) before joining.');
      return;
    }
    if (!cfg.roomReady || !currentAuthToken) {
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
    showBanner('info', 'Joining the live classroom (camera & mic off by default)...');
    try {
      // ALWAYS default join with camera OFF and mic MUTED for both teacher and students.
      meeting = await window.RealtimeKitClient.init({
        authToken: currentAuthToken,
        defaults: {
          audio: false,
          video: false,
        },
      });
      bindMeetingEvents(meeting);
      await meeting.join();
      // Safety guarantee: enforce muted & camera off right after join
      if (meeting.self) {
        try { if (meeting.self.audioEnabled) await meeting.self.disableAudio(); } catch (e) {}
        try { if (meeting.self.videoEnabled) await meeting.self.disableVideo(); } catch (e) {}
      }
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
      if (cfg.queueMessage) {
        showBanner('warn', cfg.queueMessage);
      } else if (!canPublish) {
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
    if (!meeting.self.audioEnabled && !isHost && !permissions.allow_self_unmute) {
      showBanner('warn', 'Open mic is turned off. Raise your hand to ask the teacher to speak.');
      return;
    }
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

  function switchPanelTab(tab) {
    activePanelTab = tab === 'chat' ? 'chat' : 'people';
    tabParticipants.classList.toggle('active', activePanelTab === 'people');
    tabChat.classList.toggle('active', activePanelTab === 'chat');
    secParticipants.classList.toggle('hidden', activePanelTab !== 'people');
    secChat.classList.toggle('hidden', activePanelTab !== 'chat');
  }

  joinBtn.addEventListener('click', joinRoom);
  if (lobbyJoinBtn) lobbyJoinBtn.addEventListener('click', joinRoom);
  leaveBtn.addEventListener('click', leaveRoom);
  micBtn.addEventListener('click', toggleMic);
  camBtn.addEventListener('click', toggleCam);
  shareBtn.addEventListener('click', toggleShare);
  if (handBtn) {
    handBtn.addEventListener('click', function () {
      if (!handRaised && !permissions.allow_hand_raise) {
        showBanner('warn', 'Hand raise is currently turned off by the teacher.');
        return;
      }
      var nextRaised = !handRaised;
      handRaised = nextRaised;
      syncControlButtons();
      sendAction({ action: nextRaised ? 'request_speaker' : 'lower_hand' });
    });
  }
  if (panelToggleBtn && sidePanel) {
    panelToggleBtn.addEventListener('click', function () {
      sideOpen = !sideOpen;
      sidePanel.classList.toggle('closed', !sideOpen);
    });
  }
  if (tabParticipants) tabParticipants.addEventListener('click', function () { switchPanelTab('people'); });
  if (tabChat) tabChat.addEventListener('click', function () { switchPanelTab('chat'); });

  if (chatForm) {
    chatForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var validName = currentDisplayName || resolveValidatedDisplayName(true);
      if (!validName) {
        showBanner('warn', 'Please set your display name before sending chat messages.');
        return;
      }
      var txt = (chatInput.value || '').trim();
      if (!txt) return;
      if (!isHost && !permissions.allow_chat) {
        showBanner('warn', 'Live chat is currently turned off by the teacher.');
        return;
      }
      chatInput.value = '';
      sendAction({ action: 'send_chat', text: txt, display_name: validName });
    });
  }

  if (toggleSelfUnmute) {
    toggleSelfUnmute.addEventListener('click', function () {
      sendAction({ action: 'toggle_permissions', allow_self_unmute: !permissions.allow_self_unmute });
    });
  }
  if (toggleHandRaise) {
    toggleHandRaise.addEventListener('click', function () {
      sendAction({ action: 'toggle_permissions', allow_hand_raise: !permissions.allow_hand_raise });
    });
  }
  if (toggleChatBtn) {
    toggleChatBtn.addEventListener('click', function () {
      sendAction({ action: 'toggle_permissions', allow_chat: !permissions.allow_chat });
    });
  }
  soloLayoutBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      sendAction({ action: 'update_layout', solo_mode: btn.getAttribute('data-solo') });
    });
  });
  pipShapeBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      sendAction({ action: 'update_layout', pip_shape: btn.getAttribute('data-pip-shape') });
    });
  });
  pipSizeBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      sendAction({ action: 'update_layout', pip_size: btn.getAttribute('data-pip-size') });
    });
  });
  if (pipCornerSelect) {
    pipCornerSelect.addEventListener('change', function () {
      sendAction({ action: 'update_layout', pip_corner: pipCornerSelect.value });
    });
  }
  if (pipSizeSlider) {
    pipSizeSlider.addEventListener('input', function () {
      if (!isHost) return;
      layout.pip_width_pct = clampNum(pipSizeSlider.value, 5, 40, 16);
      applyLayoutClasses();
    });
    pipSizeSlider.addEventListener('change', function () {
      if (!isHost) return;
      var w = clampNum(pipSizeSlider.value, 5, 40, 16);
      layout.pip_width_pct = w;
      sendAction({ action: 'update_layout', pip_width_pct: w });
    });
  }
  if (panelPosSelect) {
    panelPosSelect.addEventListener('change', function () {
      sendAction({ action: 'update_layout', panel_position: panelPosSelect.value });
    });
  }

  // Host-only drag-to-move and corner drag-to-resize for the floating Face Overlay.
  if (pipOverlay && screenStage) {
    var dragMode = '';
    var startX = 0;
    var startY = 0;
    var startPipX = 86;
    var startPipY = 80;
    var startPipW = 20;

    function finishPipGesture(e) {
      if (!dragMode) return;
      var mode = dragMode;
      dragMode = '';
      pipDragging = false;
      try { if (e && e.pointerId !== undefined) pipOverlay.releasePointerCapture(e.pointerId); } catch (err) {}
      applyLayoutClasses();
      if (mode === 'resize') {
        sendAction({ action: 'update_layout', pip_width_pct: clampNum(layout.pip_width_pct, 5, 40, 16) });
      } else {
        sendAction({
          action: 'update_layout',
          pip_x: clampNum(layout.pip_x, 0, 100, 86),
          pip_y: clampNum(layout.pip_y, 0, 100, 80),
        });
      }
    }

    pipOverlay.addEventListener('pointerdown', function (e) {
      if (!isHost || (e.button !== undefined && e.button !== 0)) return;
      dragMode = (pipResizeHandle && (e.target === pipResizeHandle || pipResizeHandle.contains(e.target))) ? 'resize' : 'move';
      pipDragging = true;
      startX = e.clientX;
      startY = e.clientY;
      startPipX = clampNum(layout.pip_x, 0, 100, 86);
      startPipY = clampNum(layout.pip_y, 0, 100, 80);
      startPipW = clampNum(layout.pip_width_pct, 5, 40, 16);
      try { pipOverlay.setPointerCapture(e.pointerId); } catch (err) {}
      e.preventDefault();
      e.stopPropagation();
      applyLayoutClasses();
    });

    pipOverlay.addEventListener('pointermove', function (e) {
      if (!dragMode || !isHost) return;
      var rect = screenStage.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      var dx = e.clientX - startX;
      var dy = e.clientY - startY;
      if (dragMode === 'resize') {
        var deltaPct = (dx / rect.width) * 100;
        layout.pip_width_pct = clampNum(startPipW + deltaPct, 5, 40, 16);
      } else {
        layout.pip_x = clampNum(startPipX + (dx / rect.width) * 100, 0, 100, 86);
        layout.pip_y = clampNum(startPipY + (dy / rect.height) * 100, 0, 100, 80);
      }
      applyLayoutClasses();
    });

    pipOverlay.addEventListener('pointerup', finishPipGesture);
    pipOverlay.addEventListener('pointercancel', finishPipGesture);
  }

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
  } else if (cfg.queueMessage) {
    showBanner('warn', cfg.queueMessage);
  } else if (cfg.downgraded) {
    showBanner('warn', 'Speaker slots are currently full. You joined as a listener.');
  }

  if (prejoinNameInput) {
    var seedCheck = validateDisplayName(cfg.participantName || '');
    if (seedCheck.ok) {
      prejoinNameInput.value = seedCheck.value;
      currentDisplayName = seedCheck.value;
    } else {
      prejoinNameInput.value = '';
      currentDisplayName = '';
    }
    prejoinNameInput.addEventListener('input', function () {
      var chk = validateDisplayName(prejoinNameInput.value);
      if (prejoinNameErr) prejoinNameErr.textContent = prejoinNameInput.value.trim() && !chk.ok ? chk.message : '';
    });
    prejoinNameInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        joinRoom();
      }
    });
  }

  updateRoleBadge();
  applyPermissionUI();
  applyLayoutClasses();
  renderChat(chatMessages);
  renderParticipants(cfg.initialPresence || null);
  updateCount(cfg.initialPresence || { active: cfg.initialCount, speakers: 0, speaker_max: speakerCap });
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
      'permissions-policy': 'camera=(self), microphone=(self), display-capture=(self)',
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
  brandName = '',
  brandFaviconUrl = '',
  participantName = 'Participant',
  role = 'listener',
  downgraded = false,
  queuePosition = 0,
  queueMessage = '',
  presence = null,
  permissions = null,
  layout = null,
  chat = null,
  authToken = '',
  participantId = '',
  hostParticipantId = '',
  pingUrl = '',
  actionUrl = '',
  mediaError = '',
  roomReady = false,
} = {}) {
  const safeRole = role === 'host' || role === 'speaker' ? role : 'listener';
  const roleLabel = safeRole === 'host' ? 'Host' : (safeRole === 'speaker' ? 'Speaker' : 'Listener');
  const pingWindowSeconds = Math.max(30, Number(presence?.ping_window_seconds) || 60);
  const initialCount = Math.max(0, Number(presence?.active) || 0);
  const speakerMax = Math.max(1, Number(presence?.speaker_max) || 20);
  const safeBrandName = String(brandName || '').trim().slice(0, 120);
  const safeFavicon = safeHttpsUrl(brandFaviconUrl);
  const pageTitle = safeBrandName ? `${safeBrandName} — ${title}` : `${title} · Live Classroom`;
  const normalizedInitLayout = {
    solo_mode: 'rounded',
    pip_shape: 'circle',
    pip_size: 'medium',
    pip_corner: 'bottom-right',
    pip_x: 86,
    pip_y: 80,
    pip_width_pct: 16,
    panel_position: 'right',
    ...(layout && typeof layout === 'object' ? layout : {}),
  };
  const rawInitName = String(participantName || '').replace(/[\x00-\x1F\x7F<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const safeInitName = (rawInitName && !rawInitName.includes('@') && !/^(?:tg[:_-]?)?-?\d{5,}$/i.test(rawInitName))
    ? rawInitName
    : '';
  const config = {
    role: safeRole,
    downgraded: Boolean(downgraded),
    queuePosition: Math.max(0, Number(queuePosition) || 0),
    queueMessage: String(queueMessage || '').slice(0, 300),
    participantName: safeInitName,
    participantId: String(participantId || '').slice(0, 80),
    hostParticipantId: String(hostParticipantId || '').slice(0, 80),
    authToken: roomReady ? String(authToken || '') : '',
    pingUrl: String(pingUrl || ''),
    actionUrl: String(actionUrl || pingUrl || ''),
    pingWindowSeconds,
    initialCount,
    speakerMax,
    initialPresence: presence || { active: initialCount, speakers: 0, speaker_max: speakerMax, participants: [], hand_queue: [] },
    permissions: permissions || { allow_self_unmute: false, allow_hand_raise: true, allow_chat: true },
    layout: normalizedInitLayout,
    chat: Array.isArray(chat) ? chat : [],
    roomReady: Boolean(roomReady && authToken),
    mediaError: String(mediaError || '').slice(0, 240),
  };

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta name="robots" content="noindex,nofollow" />
<title>${escapeHtml(pageTitle)}</title>
${safeFavicon ? `<link rel="icon" href="${escapeHtml(safeFavicon)}" />\n<link rel="apple-touch-icon" href="${escapeHtml(safeFavicon)}" />` : ''}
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
      <span id="role-badge" class="badge badge-role-${safeRole}">${escapeHtml(roleLabel)}</span>
      <span class="badge">Speakers: <span id="speaker-count">0/${speakerMax}</span></span>
      <span class="badge"><span id="participant-count">${initialCount}</span>&nbsp;in class</span>
    </div>
  </header>

  <section id="host-toolbar" class="host-toolbar${safeRole === 'host' ? ' show' : ''}" aria-label="Teacher Controls">
    <div class="toolbar-group">
      <span class="toolbar-label">Permissions:</span>
      <button id="toggle-self-unmute" type="button" class="chip-btn off">Open Mic: OFF</button>
      <button id="toggle-hand-raise" type="button" class="chip-btn on">Hand Raise: ON</button>
      <button id="toggle-chat" type="button" class="chip-btn on">Chat: ON</button>
    </div>
    <div class="toolbar-group">
      <span class="toolbar-label">Camera Layout:</span>
      <button type="button" class="chip-btn" data-solo="circle">Circle</button>
      <button type="button" class="chip-btn sel" data-solo="rounded">Rounded</button>
      <button type="button" class="chip-btn" data-solo="fullscreen">Full Screen</button>
    </div>
    <div class="toolbar-group">
      <span class="toolbar-label">Face Overlay (on Screen Share):</span>
      <button type="button" class="chip-btn sel" data-pip-shape="circle">Circle</button>
      <button type="button" class="chip-btn" data-pip-shape="square">Square</button>
      <button type="button" class="chip-btn" data-pip-size="xsmall">XS (6%)</button>
      <button type="button" class="chip-btn" data-pip-size="small">S (10%)</button>
      <button type="button" class="chip-btn sel" data-pip-size="medium">M (16%)</button>
      <button type="button" class="chip-btn" data-pip-size="large">L (24%)</button>
      <input id="pip-size-slider" class="toolbar-range" type="range" min="5" max="40" step="1" value="${Math.round(Number(normalizedInitLayout.pip_width_pct) || 16)}" aria-label="Face overlay size percentage" />
      <span id="pip-size-label" class="toolbar-val">${Math.round(Number(normalizedInitLayout.pip_width_pct) || 16)}%</span>
      <select id="pip-corner-select" class="toolbar-select" aria-label="Face overlay preset position">
        <option value="bottom-right">Bottom-Right</option>
        <option value="bottom-left">Bottom-Left</option>
        <option value="top-right">Top-Right</option>
        <option value="top-left">Top-Left</option>
        <option value="center">Center</option>
      </select>
    </div>
    <div class="toolbar-group">
      <span class="toolbar-label">Students:</span>
      <select id="panel-pos-select" class="toolbar-select" aria-label="Student panel position">
        <option value="right">Right</option>
        <option value="left">Left</option>
        <option value="bottom">Bottom</option>
        <option value="hidden">Hidden</option>
      </select>
    </div>
  </section>

  <div id="banner" class="banner" role="status" aria-live="polite"></div>

  <div id="workspace" class="workspace">
    <main class="stage-wrap">
      <section id="lobby" class="lobby">
        <h2>${escapeHtml(title)}</h2>
        <p>${safeRole === 'listener'
          ? 'You will join with microphone and camera off. Watch, listen, chat, or raise your hand to request to speak.'
          : 'You will join with microphone and camera off by default. Turn them on whenever you are ready.'}</p>
        <div class="prejoin-field">
          <label for="prejoin-display-name" class="prejoin-label">Display Name</label>
          <input id="prejoin-display-name" class="prejoin-input" type="text" maxlength="40" autocomplete="nickname" placeholder="Enter your name (e.g. Rahim)" value="${escapeHtml(safeInitName)}" required />
          <div class="prejoin-hint">Shown to everyone in the class. Do not enter your email or numeric ID.</div>
          <div id="prejoin-name-error" class="prejoin-err" role="alert"></div>
        </div>
        <button id="btn-lobby-join" type="button" class="btn primary">Join Live Class</button>
      </section>

      <section id="screen-stage" class="screen-stage" aria-label="Shared screen">
        <div id="screen-label" class="screen-label">Screen share</div>
        <video id="screen-video" autoplay playsinline></video>
        <div id="pip-overlay" class="pip-overlay pip-shape-${escapeHtml(normalizedInitLayout.pip_shape || 'circle')}${safeRole === 'host' ? ' is-draggable' : ''}" style="left:${Number(normalizedInitLayout.pip_x ?? 86)}%;top:${Number(normalizedInitLayout.pip_y ?? 80)}%;width:${Number(normalizedInitLayout.pip_width_pct ?? 20)}%;" aria-label="Teacher face overlay">
          <video id="pip-video" autoplay playsinline muted></video>
          <div id="pip-resize-handle" class="pip-resize-handle" title="Drag to resize"></div>
        </div>
      </section>

      <section id="video-grid" class="grid layout-solo-rounded" aria-label="Participants"></section>
    </main>

    <aside id="side-panel" class="side-panel" aria-label="Classroom panel">
      <div class="panel-tabs">
        <button id="tab-participants" type="button" class="panel-tab active">People</button>
        <button id="tab-chat" type="button" class="panel-tab">Chat</button>
      </div>
      <div class="panel-body">
        <section id="sec-participants" class="panel-section">
          <div style="font-size:0.7rem;font-weight:700;color:#94a3b8;text-transform:uppercase;margin:2px 0 6px;">Hand Raise Queue</div>
          <div id="hand-queue-list"></div>
          <div style="font-size:0.7rem;font-weight:700;color:#94a3b8;text-transform:uppercase;margin:12px 0 6px;">Participants</div>
          <div id="people-list"></div>
        </section>
        <section id="sec-chat" class="panel-section hidden" style="display:flex;flex-direction:column;flex:1;min-height:0;">
          <div id="chat-list" class="chat-list"></div>
        </section>
      </div>
      <div id="chat-closed-note" class="chat-closed-note" style="display:none;">Chat is muted for students. Teacher notices stay visible.</div>
      <form id="chat-form" class="chat-form">
        <input id="chat-input" class="chat-input" type="text" maxlength="500" placeholder="Type a message..." />
        <button type="submit" class="btn primary" style="padding:7px 11px;font-size:0.76rem;">Send</button>
      </form>
    </aside>
  </div>

  <footer class="controls">
    <button id="btn-join" type="button" class="btn primary">Join Class</button>
    <button id="btn-mic" type="button" class="btn off hidden">Mic Off</button>
    <button id="btn-cam" type="button" class="btn off hidden">Camera Off</button>
    <button id="btn-share" type="button" class="btn hidden">Share Screen</button>
    <button id="btn-hand" type="button" class="btn hidden">Raise Hand</button>
    <button id="btn-panel" type="button" class="btn">Panel</button>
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
