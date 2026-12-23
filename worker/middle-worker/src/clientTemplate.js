// Generates the self-contained JavaScript source for a No-Code Client Worker.
// Pure HTML + CSS + browser JS — zero React/TS build step required on deploy.

export const DEFAULT_DESIGN = Object.freeze({
  siteName: 'My Store',
  tagline: 'Fast digital products & services',
  logoUrl: '',
  primaryColor: '#10b981',
  bgColor: '#050505',
  cardBgColor: '#111113',
  textColor: '#f4f4f5',
  btnTextColor: '#050505',
  btnRadius: '10px',
  footerNote: 'Powered by your brand',
  footerButtons: [
    { label: 'Support', url: '#support' },
  ],
});

const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const RADIUS_RE = /^\d{1,2}px$/;

export function sanitizeDesign(input = {}, fallback = DEFAULT_DESIGN) {
  const safeHex = (val, fb) => (typeof val === 'string' && HEX_COLOR_RE.test(val.trim()) ? val.trim() : fb);
  const safeRadius = (val, fb) => (typeof val === 'string' && RADIUS_RE.test(val.trim()) ? val.trim() : fb);
  const safeText = (val, fb, max = 120) => {
    if (typeof val !== 'string') return fb;
    const trimmed = val.trim();
    return trimmed ? trimmed.slice(0, max) : fb;
  };
  const safeHref = (val) => {
    if (typeof val !== 'string') return '';
    const trimmed = val.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('/') || trimmed.startsWith('#')) return trimmed.slice(0, 500);
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.toString().slice(0, 500);
    } catch {
      return '';
    }
    return '';
  };

  const rawButtons = Array.isArray(input.footerButtons) ? input.footerButtons : fallback.footerButtons;
  const footerButtons = rawButtons
    .slice(0, 8)
    .map((btn) => ({
      label: safeText(btn?.label, '', 40),
      url: safeHref(btn?.url),
    }))
    .filter((btn) => btn.label && btn.url);

  return {
    siteName: safeText(input.siteName, fallback.siteName, 80),
    tagline: safeText(input.tagline, fallback.tagline, 160),
    logoUrl: safeHref(input.logoUrl ?? fallback.logoUrl),
    primaryColor: safeHex(input.primaryColor, fallback.primaryColor),
    bgColor: safeHex(input.bgColor, fallback.bgColor),
    cardBgColor: safeHex(input.cardBgColor, fallback.cardBgColor),
    textColor: safeHex(input.textColor, fallback.textColor),
    btnTextColor: safeHex(input.btnTextColor, fallback.btnTextColor),
    btnRadius: safeRadius(input.btnRadius, fallback.btnRadius),
    footerNote: safeText(input.footerNote, fallback.footerNote, 120),
    footerButtons,
  };
}

export function buildClientWorkerSource(embeddedConfig = {}) {
  const design = sanitizeDesign(embeddedConfig.design || {});
  const configJson = JSON.stringify({ design });

  return `// Auto-generated No-Code Client Worker (self-contained HTML/CSS/JS)
const EMBEDDED_SITE = ${configJson};
const CACHE_TTL_SECONDS = 300;
const SESSION_COOKIE = 'nc_session';

function escHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '#';
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
  if (raw.startsWith('#')) return raw;
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
  } catch {}
  return '#';
}

function timingSafeEqualText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i += 1) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

function htmlResponse(html, status = 200, extraHeaders = {}) {
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      ...extraHeaders,
    },
  });
}

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders,
    },
  });
}

function readCookie(request, name) {
  const cookieHeader = request.headers.get('cookie') || '';
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(name + '=')) return trimmed.slice(name.length + 1).trim();
  }
  return '';
}

function getMiddleBase(env) {
  return String(env.MIDDLE_WORKER_URL || '').replace(/\\/+$/, '');
}

function getLoginLink(env, requestUrl) {
  const base = String(env.AUTH_LOGIN_URL || '').trim();
  if (!base) return '/login';
  try {
    const target = new URL(base);
    target.searchParams.set('brand', env.BRAND_UNIQUE_CODE || '');
    target.searchParams.set('return_to', requestUrl.origin + '/auth/callback');
    return target.toString();
  } catch {
    return '/login';
  }
}

function getExchangeUrl(env) {
  if (typeof env.AUTH_EXCHANGE_URL === 'string' && env.AUTH_EXCHANGE_URL.trim()) {
    return env.AUTH_EXCHANGE_URL.trim();
  }
  const base = String(env.AUTH_LOGIN_URL || '').trim();
  if (!base) return '';
  try {
    return new URL(base).origin + '/api/auth/nc/exchange';
  } catch {
    return '';
  }
}

async function fetchMiddleData(env, path, ctx) {
  const base = getMiddleBase(env);
  if (!base || !env.BRAND_UNIQUE_CODE || !env.WORKER_API_KEY) {
    return null;
  }
  const cacheUrl = new URL('/__cache' + path, 'https://cache.internal');
  const cache = caches.default;
  const cached = await cache.match(cacheUrl);
  if (cached) {
    try { return await cached.json(); } catch {}
  }

  const upstream = await fetch(base + path, {
    headers: {
      'x-brand-code': env.BRAND_UNIQUE_CODE,
      'x-worker-key': env.WORKER_API_KEY,
      accept: 'application/json',
    },
  });
  if (!upstream.ok) return null;
  const payload = await upstream.json();
  const toCache = new Response(JSON.stringify(payload), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=' + CACHE_TTL_SECONDS,
    },
  });
  if (ctx?.waitUntil) ctx.waitUntil(cache.put(cacheUrl, toCache));
  else await cache.put(cacheUrl, toCache);
  return payload;
}

async function purgeCaches(paths = ['/api/nc/v1/posts', '/api/nc/v1/categories', '/api/nc/v1/brand']) {
  const cache = caches.default;
  for (const p of paths) {
    await cache.delete(new URL('/__cache' + p, 'https://cache.internal'));
  }
}

function getThemeDesign(env) {
  const d = EMBEDDED_SITE.design || {};
  return {
    siteName: env.SITE_NAME || d.siteName || 'My Store',
    tagline: env.SITE_TAGLINE || d.tagline || '',
    logoUrl: env.LOGO_URL || d.logoUrl || '',
    primaryColor: d.primaryColor || '#10b981',
    bgColor: d.bgColor || '#050505',
    cardBgColor: d.cardBgColor || '#111113',
    textColor: d.textColor || '#f4f4f5',
    btnTextColor: d.btnTextColor || '#050505',
    btnRadius: d.btnRadius || '10px',
    footerNote: d.footerNote || '',
    footerButtons: Array.isArray(d.footerButtons) ? d.footerButtons : [],
  };
}

function renderLayout({ title, body, design, loginHref, activeUser }) {
  const logoHtml = design.logoUrl
    ? '<img src="' + escHtml(safeUrl(design.logoUrl)) + '" alt="' + escHtml(design.siteName) + '" class="brand-logo" />'
    : '<span class="brand-dot"></span>';

  const footerBtnsHtml = design.footerButtons
    .map((b) => '<a class="btn-ghost" href="' + escHtml(safeUrl(b.url)) + '" target="_blank" rel="noopener noreferrer">' + escHtml(b.label) + '</a>')
    .join('');

  const authFooterAction = activeUser
    ? '<a class="btn-primary" href="/admin">Admin Panel</a><a class="btn-ghost" href="/logout">Logout</a>'
    : '<a class="btn-primary" href="' + escHtml(safeUrl(loginHref)) + '">Login</a>';

  return '<!doctype html><html lang="en"><head><meta charset="utf-8" />'
    + '<meta name="viewport" content="width=device-width,initial-scale=1" />'
    + '<title>' + escHtml(title) + '</title>'
    + '<style>'
    + ':root{--primary:' + escHtml(design.primaryColor) + ';--bg:' + escHtml(design.bgColor) + ';--card:' + escHtml(design.cardBgColor) + ';--text:' + escHtml(design.textColor) + ';--btn-text:' + escHtml(design.btnTextColor) + ';--btn-radius:' + escHtml(design.btnRadius) + ';}'
    + '*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font-family:system-ui,-apple-system,sans-serif;line-height:1.55;min-height:100vh;display:flex;flex-direction:column}'
    + 'a{color:inherit;text-decoration:none}.wrap{width:100%;max-width:1120px;margin:0 auto;padding:0 20px}'
    + 'header{border-bottom:1px solid rgba(255,255,255,.08);padding:16px 0}'
    + '.nav{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}'
    + '.brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:1.1rem}'
    + '.brand-logo{width:34px;height:34px;border-radius:8px;object-fit:cover}'
    + '.brand-dot{width:14px;height:14px;border-radius:50%;background:var(--primary);display:inline-block}'
    + 'main{flex:1;padding:32px 0}'
    + '.hero{margin-bottom:28px}.hero h1{margin:0 0 8px;font-size:clamp(1.6rem,3vw,2.4rem)}.hero p{margin:0;opacity:.75}'
    + '.cats{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:24px}'
    + '.cat{padding:7px 14px;border-radius:var(--btn-radius);border:1px solid rgba(255,255,255,.12);font-size:.9rem;opacity:.85}'
    + '.cat.active,.cat:hover{border-color:var(--primary);color:var(--primary);opacity:1}'
    + '.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:18px}'
    + '.card{background:var(--card);border:1px solid rgba(255,255,255,.08);border-radius:14px;overflow:hidden;display:flex;flex-direction:column}'
    + '.card img{width:100%;height:170px;object-fit:cover;display:block;background:#1a1a1f}'
    + '.card-body{padding:16px;display:flex;flex-direction:column;gap:8px;flex:1}'
    + '.card h3{margin:0;font-size:1.05rem}.price{color:var(--primary);font-weight:700}'
    + '.btn-primary{display:inline-flex;align-items:center;justify-content:center;background:var(--primary);color:var(--btn-text);border:0;border-radius:var(--btn-radius);padding:9px 16px;font-weight:600;cursor:pointer;font-size:.92rem}'
    + '.btn-ghost{display:inline-flex;align-items:center;justify-content:center;border:1px solid rgba(255,255,255,.16);color:var(--text);border-radius:var(--btn-radius);padding:8px 14px;font-size:.9rem;background:transparent;cursor:pointer}'
    + 'footer{border-top:1px solid rgba(255,255,255,.08);padding:22px 0;margin-top:40px}'
    + '.foot{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}'
    + '.foot-links{display:flex;gap:10px;flex-wrap:wrap;align-items:center}'
    + '.post-box{background:var(--card);border:1px solid rgba(255,255,255,.08);border-radius:14px;padding:24px;max-width:780px}'
    + '.post-cover{width:100%;max-height:380px;object-fit:cover;border-radius:10px;margin-bottom:18px}'
    + '.muted{opacity:.7;font-size:.9rem}'
    + '.empty{padding:40px 20px;border:1px dashed rgba(255,255,255,.16);border-radius:12px;text-align:center;opacity:.75}'
    + 'input,textarea,select{width:100%;background:#0a0a0c;color:var(--text);border:1px solid rgba(255,255,255,.15);border-radius:8px;padding:9px 12px;font:inherit}'
    + 'label{display:block;font-size:.86rem;opacity:.8;margin-bottom:6px}'
    + '.field{margin-bottom:14px}.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}'
    + '</style></head><body>'
    + '<header><div class="wrap nav"><a class="brand" href="/">' + logoHtml + '<span>' + escHtml(design.siteName) + '</span></a>'
    + '<nav class="row"><a class="btn-ghost" href="/">Home</a></nav></div></header>'
    + '<main><div class="wrap">' + body + '</div></main>'
    + '<footer><div class="wrap foot"><span class="muted">' + escHtml(design.footerNote || design.siteName) + '</span>'
    + '<div class="foot-links">' + footerBtnsHtml + authFooterAction + '</div></div></footer>'
    + '</body></html>';
}

function renderAdminHtml(design, posts, categories, loginHref) {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8" />'
    + '<meta name="viewport" content="width=device-width,initial-scale=1" />'
    + '<title>Admin — ' + escHtml(design.siteName) + '</title>'
    + '<style>body{margin:0;background:#050505;color:#f4f4f5;font-family:system-ui,sans-serif;padding:24px}.wrap{max-width:920px;margin:0 auto}'
    + '.panel{background:#111113;border:1px solid rgba(255,255,255,.1);border-radius:14px;padding:20px;margin-bottom:20px}'
    + 'h1,h2{margin:0 0 12px}.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}'
    + 'label{display:block;font-size:.84rem;opacity:.75;margin-bottom:6px}input,textarea,select{width:100%;box-sizing:border-box;background:#0a0a0c;color:#f4f4f5;border:1px solid rgba(255,255,255,.16);border-radius:8px;padding:9px 12px;font:inherit}'
    + '.color-row{display:flex;gap:8px;align-items:center}.color-row input[type=color]{width:48px;height:40px;padding:2px;cursor:pointer}'
    + '.btn{background:' + escHtml(design.primaryColor) + ';color:' + escHtml(design.btnTextColor) + ';border:0;border-radius:' + escHtml(design.btnRadius) + ';padding:9px 16px;font-weight:600;cursor:pointer}'
    + '.btn-ghost{background:transparent;color:#f4f4f5;border:1px solid rgba(255,255,255,.18);border-radius:8px;padding:6px 12px;cursor:pointer;text-decoration:none;font-size:.86rem}'
    + '.post-item{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px 0;border-bottom:1px solid rgba(255,255,255,.08)}'
    + '.msg{margin-top:10px;font-size:.9rem;color:#34d399}</style></head><body><div class="wrap">'
    + '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px"><h1>Admin Panel</h1><div style="display:flex;gap:8px"><a class="btn-ghost" href="/">View Site</a><a class="btn-ghost" href="' + escHtml(safeUrl(loginHref)) + '">Re-login</a></div></div>'
    + '<div class="panel"><h2>Design &amp; Theme</h2><form id="designForm"><div class="grid2">'
    + '<div><label>Site Name</label><input name="siteName" value="' + escHtml(design.siteName) + '" required /></div>'
    + '<div><label>Tagline</label><input name="tagline" value="' + escHtml(design.tagline) + '" /></div>'
    + '<div><label>Logo URL</label><input name="logoUrl" value="' + escHtml(design.logoUrl) + '" placeholder="https://..." /></div>'
    + '<div><label>Button Radius</label><input name="btnRadius" value="' + escHtml(design.btnRadius) + '" placeholder="10px" /></div>'
    + '<div><label>Primary Color</label><div class="color-row"><input type="color" id="pcPick" value="' + escHtml(design.primaryColor) + '" /><input name="primaryColor" id="pcHex" value="' + escHtml(design.primaryColor) + '" /></div></div>'
    + '<div><label>Background Color</label><div class="color-row"><input type="color" id="bgPick" value="' + escHtml(design.bgColor) + '" /><input name="bgColor" id="bgHex" value="' + escHtml(design.bgColor) + '" /></div></div>'
    + '</div><div style="margin-top:14px"><button class="btn" type="submit">Update Site Design</button><div class="msg" id="designMsg"></div></div></form></div>'
    + '<div class="panel"><h2>Add Post</h2><form id="postForm"><div class="grid2">'
    + '<div><label>Title</label><input name="title" required /></div>'
    + '<div><label>Slug</label><input name="slug" placeholder="my-product" required /></div>'
    + '<div><label>Price</label><input name="price" type="number" step="0.01" value="0" /></div>'
    + '<div><label>Category</label><select name="category">' + categories.map((c) => '<option value="' + escHtml(c.id) + '">' + escHtml(c.name) + '</option>').join('') + '<option value="general">General</option></select></div>'
    + '</div><div style="margin-top:10px"><label>Content</label><textarea name="body" rows="4" required></textarea></div>'
    + '<div style="margin-top:12px"><button class="btn" type="submit">Save Post</button><div class="msg" id="postMsg"></div></div></form></div>'
    + '<div class="panel"><h2>Posts Serial Order (' + posts.length + ')</h2><div id="postsList">'
    + posts.map((p, idx) => '<div class="post-item" data-slug="' + escHtml(p.slug) + '"><span>#' + (idx + 1) + ' — ' + escHtml(p.title) + '</span><span><button class="btn-ghost" type="button" onclick="movePost(' + idx + ',-1)">Up</button> <button class="btn-ghost" type="button" onclick="movePost(' + idx + ',1)">Down</button></span></div>').join('')
    + '</div></div>'
    + '<script>'
    + 'const bind=(p,h)=>{const a=document.getElementById(p),b=document.getElementById(h);a.oninput=()=>b.value=a.value;b.oninput=()=>{if(/^#[0-9a-fA-F]{6}$/.test(b.value))a.value=b.value;}};'
    + 'bind("pcPick","pcHex");bind("bgPick","bgHex");'
    + 'const orderSlugs=' + JSON.stringify(posts.map((p) => p.slug)) + ';'
    + 'document.getElementById("designForm").onsubmit=async(e)=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.target));const r=await fetch("/admin/api/design",{method:"POST",headers:{"content-type":"application/json","x-requested-with":"nc-admin"},body:JSON.stringify(f)});const d=await r.json();document.getElementById("designMsg").textContent=r.ok?"Updated! Refreshing...":(d.message||"Failed");if(r.ok)setTimeout(()=>location.reload(),900);};'
    + 'document.getElementById("postForm").onsubmit=async(e)=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.target));const r=await fetch("/admin/api/posts",{method:"POST",headers:{"content-type":"application/json","x-requested-with":"nc-admin"},body:JSON.stringify(f)});const d=await r.json();document.getElementById("postMsg").textContent=r.ok?"Saved!":(d.message||"Failed");if(r.ok)location.reload();};'
    + 'async function movePost(i,dir){const j=i+dir;if(j<0||j>=orderSlugs.length)return;[orderSlugs[i],orderSlugs[j]]=[orderSlugs[j],orderSlugs[i]];const r=await fetch("/admin/api/posts/reorder",{method:"PATCH",headers:{"content-type":"application/json","x-requested-with":"nc-admin"},body:JSON.stringify({slugs:orderSlugs})});if(r.ok)location.reload();}'
    + '</script></div></body></html>';
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const design = getThemeDesign(env);
    const loginHref = getLoginLink(env, url);
    const sessionToken = readCookie(request, SESSION_COOKIE);

    if (request.method === 'POST' && url.pathname === '/__purge') {
      const providedKey = request.headers.get('x-worker-key') || '';
      const providedPurge = request.headers.get('x-worker-purge') || '';
      const keyOk = env.WORKER_API_KEY && timingSafeEqualText(providedKey, env.WORKER_API_KEY);
      const purgeOk = env.WORKER_PURGE_SECRET && timingSafeEqualText(providedPurge, env.WORKER_PURGE_SECRET);
      if (!keyOk && !purgeOk) {
        return jsonResponse({ message: 'Unauthorized' }, 401);
      }
      await purgeCaches();
      return jsonResponse({ ok: true });
    }

    if (url.pathname === '/login') {
      if (env.AUTH_LOGIN_URL) return Response.redirect(loginHref, 302);
      return htmlResponse(renderLayout({
        title: 'Login — ' + design.siteName,
        design,
        loginHref,
        activeUser: Boolean(sessionToken),
        body: '<div class="post-box"><h1>Login</h1><p class="muted">Auth worker URL is not connected yet. Set AUTH_LOGIN_URL in Worker variables.</p></div>',
      }));
    }

    if (url.pathname === '/auth/callback') {
      const code = url.searchParams.get('code') || '';
      const exchangeUrl = getExchangeUrl(env);
      if (!code || !exchangeUrl || !env.BRAND_UNIQUE_CODE) return Response.redirect(loginHref, 302);
      const res = await fetch(exchangeUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          code,
          brand_unique_code: env.BRAND_UNIQUE_CODE,
          return_to: url.origin + '/auth/callback',
        }),
      });
      if (!res.ok) return Response.redirect(loginHref, 302);
      const data = await res.json().catch(() => ({}));
      if (!data?.token) return Response.redirect(loginHref, 302);
      const cookie = SESSION_COOKIE + '=' + encodeURIComponent(data.token) + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000';
      return new Response(null, {
        status: 302,
        headers: { location: '/admin', 'set-cookie': cookie },
      });
    }

    if (url.pathname === '/logout') {
      const cookie = SESSION_COOKIE + '=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0';
      return new Response(null, {
        status: 302,
        headers: { location: '/', 'set-cookie': cookie },
      });
    }

    // Server-side proxy for Admin mutations so WORKER_API_KEY never touches the browser.
    if (url.pathname.startsWith('/admin/api/')) {
      if (!sessionToken) return jsonResponse({ message: 'Please sign in first.' }, 401);
      const origin = request.headers.get('origin');
      if (origin && origin !== url.origin) return jsonResponse({ message: 'Origin mismatch.' }, 403);
      if (!request.headers.get('x-requested-with')) return jsonResponse({ message: 'Missing header.' }, 403);
      const subPath = url.pathname.replace('/admin/api/', '/api/nc/v1/admin/');
      const upstream = await fetch(getMiddleBase(env) + subPath, {
        method: request.method,
        headers: {
          'content-type': request.headers.get('content-type') || 'application/json',
          authorization: 'Bearer ' + decodeURIComponent(sessionToken),
          'x-brand-code': env.BRAND_UNIQUE_CODE || '',
          'x-worker-key': env.WORKER_API_KEY || '',
        },
        body: request.method === 'GET' ? undefined : await request.text(),
      });
      const text = await upstream.text();
      return new Response(text, {
        status: upstream.status,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      });
    }

    if (url.pathname === '/admin') {
      if (!sessionToken) return Response.redirect(loginHref, 302);
      const [postsRes, catsRes] = await Promise.all([
        fetchMiddleData(env, '/api/nc/v1/posts', ctx),
        fetchMiddleData(env, '/api/nc/v1/categories', ctx),
      ]);
      return htmlResponse(renderAdminHtml(design, postsRes?.posts || [], catsRes?.categories || [], loginHref), 200, { 'cache-control': 'no-store' });
    }

    // Home page & category filter
    if (url.pathname === '/' || url.pathname.startsWith('/category/')) {
      const selectedCat = url.pathname.startsWith('/category/')
        ? decodeURIComponent(url.pathname.slice('/category/'.length)).trim()
        : '';
      const [postsRes, catsRes] = await Promise.all([
        fetchMiddleData(env, '/api/nc/v1/posts', ctx),
        fetchMiddleData(env, '/api/nc/v1/categories', ctx),
      ]);
      const categories = (catsRes?.categories || []).sort((a, b) => (a.order || 0) - (b.order || 0));
      const allPosts = (postsRes?.posts || []).sort((a, b) => (a.order || 0) - (b.order || 0));
      const posts = selectedCat ? allPosts.filter((p) => p.category === selectedCat) : allPosts;

      const catsHtml = categories.length
        ? '<div class="cats"><a class="cat ' + (!selectedCat ? 'active' : '') + '" href="/">All</a>'
          + categories.map((c) => '<a class="cat ' + (selectedCat === c.id ? 'active' : '') + '" href="/category/' + encodeURIComponent(c.id) + '">' + escHtml(c.name) + '</a>').join('')
          + '</div>'
        : '';

      const cardsHtml = posts.length
        ? '<div class="grid">' + posts.map((p) => '<a class="card" href="/post/' + encodeURIComponent(p.slug) + '">'
          + (p.thumb ? '<img src="' + escHtml(safeUrl(p.thumb)) + '" alt="' + escHtml(p.title) + '" />' : '')
          + '<div class="card-body"><h3>' + escHtml(p.title) + '</h3>'
          + (Number(p.price) > 0 ? '<div class="price">' + escHtml(p.price) + '</div>' : '<div class="muted">Free</div>')
          + '<span class="btn-primary" style="margin-top:auto">View Details</span></div></a>').join('') + '</div>'
        : '<div class="empty">No posts published yet.</div>';

      return htmlResponse(renderLayout({
        title: design.siteName,
        design,
        loginHref,
        activeUser: Boolean(sessionToken),
        body: '<section class="hero"><h1>' + escHtml(design.siteName) + '</h1><p>' + escHtml(design.tagline) + '</p></section>' + catsHtml + cardsHtml,
      }));
    }

    // Single post page
    if (url.pathname.startsWith('/post/')) {
      const slug = decodeURIComponent(url.pathname.slice('/post/'.length)).trim();
      const postRes = await fetchMiddleData(env, '/api/nc/v1/posts/' + encodeURIComponent(slug), ctx);
      const post = postRes?.post;
      if (!post) {
        return htmlResponse(renderLayout({
          title: 'Not found — ' + design.siteName,
          design,
          loginHref,
          activeUser: Boolean(sessionToken),
          body: '<div class="empty">Post not found.</div>',
        }), 404);
      }
      const buttonsHtml = Array.isArray(post.buttons)
        ? '<div class="row" style="margin-top:20px">' + post.buttons.map((b) => '<a class="btn-primary" href="' + escHtml(safeUrl(b.url)) + '" target="_blank" rel="noopener noreferrer">' + escHtml(b.label) + '</a>').join('') + '</div>'
        : '';
      return htmlResponse(renderLayout({
        title: post.title + ' — ' + design.siteName,
        design,
        loginHref,
        activeUser: Boolean(sessionToken),
        body: '<article class="post-box">'
          + (post.thumb ? '<img class="post-cover" src="' + escHtml(safeUrl(post.thumb)) + '" alt="' + escHtml(post.title) + '" />' : '')
          + '<h1>' + escHtml(post.title) + '</h1>'
          + (Number(post.price) > 0 ? '<p class="price">' + escHtml(post.price) + '</p>' : '')
          + '<div style="white-space:pre-wrap">' + escHtml(post.body || '') + '</div>'
          + buttonsHtml
          + '</article>',
      }));
    }

    return new Response('Not found', { status: 404 });
  },
};
`;
}
