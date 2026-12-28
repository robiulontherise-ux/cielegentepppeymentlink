// TimeTrackerInjector + the browser tracker served to Custom Website visitors.
//
// The injected tag is an EXTERNAL same-origin script (`/api/capi/tracker.js`) with a
// data-site attribute. No inline JavaScript is injected, so a customer CSP that allows
// `'self'` keeps working, and every value is HTML-escaped before it reaches markup.

import { escapeHtml } from '../../shared/html.js';

export const TRACKER_PATH = '/api/capi/ping';
export const TRACKER_SCRIPT_PATH = '/api/capi/tracker.js';

export function buildTrackerTag(hostname) {
  return `<script src="${TRACKER_SCRIPT_PATH}" data-sa-tracker="1" data-site="${escapeHtml(hostname)}" defer></script>`;
}

export class TimeTrackerInjector {
  constructor(hostname) {
    this.hostname = hostname;
    this.injected = false;
  }

  element(element) {
    if (this.injected) return;
    this.injected = true;
    const tag = buildTrackerTag(this.hostname);
    element.onEndTag((endTag) => {
      endTag.before(tag, { html: true });
    });
  }
}

// Only HTML documents are rewritten; everything else is returned untouched.
export function injectTimeTracker(response, hostname) {
  const type = (response.headers.get('content-type') || '').toLowerCase();
  if (!type.includes('text/html')) return response;
  if (typeof HTMLRewriter === 'undefined') return response;
  return new HTMLRewriter().on('body', new TimeTrackerInjector(hostname)).transform(response);
}

export function trackerScriptResponse() {
  return new Response(TRACKER_SCRIPT, {
    status: 200,
    headers: {
      'content-type': 'application/javascript; charset=utf-8',
      'cache-control': 'public, max-age=300',
      'x-content-type-options': 'nosniff',
    },
  });
}

// ES5-safe, dependency free. Sends one PageView, one ViewContent (50% scroll) and one
// PageLeave (pagehide) per page view. Failures are always silent.
export const TRACKER_SCRIPT = `(function () {
  'use strict';
  var script = document.currentScript || document.querySelector('script[data-sa-tracker]');
  var site = (script && script.getAttribute('data-site')) || window.location.hostname;
  var endpoint = '${TRACKER_PATH}';
  var sent = {};

  function randomId() {
    try {
      if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
      if (window.crypto && window.crypto.getRandomValues) {
        var bytes = new Uint8Array(16);
        window.crypto.getRandomValues(bytes);
        var out = '';
        for (var i = 0; i < bytes.length; i += 1) out += ('0' + bytes[i].toString(16)).slice(-2);
        return out;
      }
    } catch (error) {}
    return 'sa-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function clickIds() {
    var ids = {};
    try {
      var params = new URLSearchParams(window.location.search);
      var keys = ['fbclid', 'gclid', 'ttclid', 'twclid', 'li_fat_id', 'epik'];
      for (var i = 0; i < keys.length; i += 1) {
        var value = params.get(keys[i]);
        if (value) ids[keys[i]] = value.slice(0, 512);
      }
    } catch (error) {}
    return ids;
  }

  function firstPartyCookies() {
    var out = {};
    try {
      var parts = String(document.cookie || '').split(';');
      for (var i = 0; i < parts.length; i += 1) {
        var piece = parts[i];
        var eq = piece.indexOf('=');
        if (eq < 0) continue;
        var name = piece.slice(0, eq).trim();
        if (name !== '_fbp' && name !== '_fbc') continue;
        var value = piece.slice(eq + 1).trim();
        if (value) out[name] = decodeURIComponent(value).slice(0, 512);
      }
    } catch (error) {}
    return out;
  }

  function send(eventName, extra) {
    if (!eventName || sent[eventName]) return;
    sent[eventName] = true;
    var payload = {
      event_name: eventName,
      event_id: randomId(),
      hostname: site,
      url: window.location.href,
      referrer: document.referrer || '',
      title: document.title || '',
      ts: Date.now()
    };
    var ids = clickIds();
    for (var key in ids) {
      if (Object.prototype.hasOwnProperty.call(ids, key)) payload[key] = ids[key];
    }
    // First-party Meta cookies: a server-side Purchase stays attributable when the
    // browser pixel is blocked. Read defensively — a cookie failure is silent.
    var cookies = firstPartyCookies();
    for (var ckey in cookies) {
      if (Object.prototype.hasOwnProperty.call(cookies, ckey)) payload[ckey] = cookies[ckey];
    }
    if (extra) {
      for (var k in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, k)) payload[k] = extra[k];
      }
    }
    var body = JSON.stringify(payload);
    try {
      if (navigator.sendBeacon) {
        var blob = new Blob([body], { type: 'application/json' });
        if (navigator.sendBeacon(endpoint, blob)) return;
      }
    } catch (error) {}
    try {
      fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: body,
        keepalive: true,
        credentials: 'omit'
      }).catch(function () {});
    } catch (error) {}
  }

  function init() {
    send('PageView');
    var fired = false;
    function onScroll() {
      if (fired) return;
      var doc = document.documentElement;
      var height = Math.max(doc.scrollHeight - window.innerHeight, 1);
      var top = window.scrollY || doc.scrollTop || 0;
      if (top / height >= 0.5) {
        fired = true;
        window.removeEventListener('scroll', onScroll);
        send('ViewContent');
      }
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', function () { send('PageLeave'); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();`;
