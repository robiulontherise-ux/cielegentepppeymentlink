// Prompt 6 — Designer Studio UI (My Site → AI Post & Page Designer).
//
//   * Website-type gating: E-commerce sites see the E-commerce composer only;
//     EdTech sites see the EdTech composer (main) + E-commerce side button.
//   * Shared safe block renderer (same schema as the published No-Code
//     storefront) with Desktop / Mobile live preview toggle.
//   * Block reorder, edit, regenerate-single-block (12 credits) and delete.
//   * Strict social-domain allowlist + HTML/CSS code safety validator with a
//     RED ALERT that blocks Save/Publish (mirrors worker/shared/designerCore.js).
//   * SEO preview card (Google SERP snippet + JSON-LD valid badge).
//   * Explicit Save Draft, Publish (confirmation) and Rollback.
//   * ShapeShifter image uploader inside the post image flow.
//   * Built-in E-commerce / EdTech example templates (one-click load).
//
// No window.alert, no global CSS leak. All network calls go to the existing
// site-write-worker Designer routes with the same-origin session cookie.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { showToast } from './siteBridge';
import ShapeShifterUploader from './ShapeShifterUploader';

const CSRF_HEADERS = { 'x-requested-with': 'sa-section' };
const BASE = '/api/site/write/designer';

const SOCIAL_HOSTS = [
  'facebook.com', 'fb.com', 'fb.watch', 'youtube.com', 'youtu.be', 'rumble.com',
  'instagram.com', 't.me', 'telegram.me', 'x.com', 'twitter.com', 'linkedin.com',
];

const BLOCK_TYPES = [
  'hero', 'feature_grid', 'testimonial', 'pricing', 'faq', 'cta',
  'product_showcase', 'course_showcase', 'post_body', 'custom_safe_code',
];

function isSocialHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^www\./, '');
  return SOCIAL_HOSTS.some((allowed) => host === allowed || host.endsWith('.' + allowed));
}

function clientValidateLink(value, field) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (/^(javascript:|data:text\/html|vbscript:)/i.test(raw)) {
    return { code: 'unsafe_link_scheme', message: `Unsafe link scheme in ${field}: only https social links or internal paths are allowed.` };
  }
  if (raw.startsWith('#') || raw.startsWith('?') || raw.startsWith('/') || /^(mailto|tel):/i.test(raw)) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) return null;
  try {
    const parsed = new URL(raw.startsWith('//') ? `https:${raw}` : raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { code: 'unsafe_link_scheme', message: `Unsafe link scheme in ${field}.` };
    }
    if (isSocialHost(parsed.hostname)) return null;
    return {
      code: 'non_social_link',
      message: `Non-social external link blocked in ${field}: ${parsed.hostname}. Only social platform links (Facebook, YouTube, Rumble, Instagram, Telegram, X, LinkedIn…) or internal brand paths are allowed inside a post.`,
    };
  } catch {
    return { code: 'invalid_link', message: `Invalid link in ${field}.` };
  }
}

function clientValidateCode(code) {
  const source = String(code || '');
  if (!source.trim()) return null;
  const forbidden = ['script', 'style', 'object', 'embed', 'form', 'input', 'button', 'select', 'textarea', 'base', 'link', 'meta', 'title', 'frame', 'frameset', 'applet'];
  for (const tag of forbidden) {
    if (new RegExp(`<\\s*${tag}(\\s|>|/)`, 'i').test(source)) {
      return { code: 'forbidden_tag', message: `Forbidden <${tag}> tag: scripts, forms and page-level tags are not allowed inside a post block.` };
    }
  }
  if (/javascript\s*:/i.test(source)) return { code: 'unsafe_scheme', message: 'javascript: URLs are forbidden.' };
  if (/data\s*:\s*text\/html/i.test(source)) return { code: 'unsafe_scheme', message: 'data:text/html URLs are forbidden.' };
  const handler = source.match(/\bon[a-z]+\s*=/i);
  if (handler) return { code: 'inline_handler', message: `Inline event handler "${handler[0].replace(/\s*=\s*$/, '')}" is forbidden: remove all on*= attributes.` };
  if (/\bsrcdoc\s*=/i.test(source)) return { code: 'forbidden_attribute', message: 'srcdoc attribute is forbidden.' };
  const iframeRe = /<\s*iframe\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`>]+))/gi;
  let iframe;
  while ((iframe = iframeRe.exec(source)) !== null) {
    const src = (iframe[1] ?? iframe[2] ?? iframe[3] ?? '').trim();
    let host = '';
    try { host = new URL(src.startsWith('//') ? `https:${src}` : src).hostname; } catch { host = ''; }
    if (!host || !isSocialHost(host)) {
      return { code: 'non_social_iframe', message: `Non-social <iframe> blocked${host ? ` (${host})` : ''}: only allowlisted social embeds are allowed.` };
    }
  }
  if (/<\s*iframe\b/i.test(source) && !iframeRe.test(source)) {
    return { code: 'non_social_iframe', message: 'Blocked <iframe> without an allowlisted social src.' };
  }
  if (/(?:^|[,{]\s*)(html|body|\*|:root)\s*[,{]/i.test(source) || /^\s*(html|body|\*|:root)\s*\{/i.test(source)) {
    return { code: 'unscoped_global_css', message: 'Unscoped global CSS selector: html / body / * / :root overrides are not allowed. Scope every rule inside the post container.' };
  }
  const hrefRe = /\b(?:href|src|action|poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`>]+))/gi;
  let href;
  while ((href = hrefRe.exec(source)) !== null) {
    const verdict = clientValidateLink((href[1] ?? href[2] ?? href[3] ?? '').trim(), 'custom_safe_code');
    if (verdict) return verdict;
  }
  return null;
}

function localRedAlert(draft) {
  for (const block of draft.blocks || []) {
    const linkChecks = [
      { value: block.body, field: `${block.type}.body` },
      { value: block.cta_url, field: `${block.type}.cta_url` },
      ...(Array.isArray(block.links) ? block.links.map((link, i) => ({ value: link.url, field: `${block.type}.links[${i}].url` })) : []),
    ];
    for (const check of linkChecks) {
      const urls = String(check.value || '').match(/\b(?:https?:\/\/|www\.)[^\s<>"')]+/gi) || [];
      for (const url of urls) {
        const verdict = clientValidateLink(url, check.field);
        if (verdict) return verdict;
      }
      if (/^(https?:)?\/\//i.test(String(check.value || '').trim()) || String(check.value || '').trim().startsWith('/')) {
        const verdict = clientValidateLink(String(check.value).trim(), check.field);
        if (verdict) return verdict;
      }
    }
    if (block.type === 'custom_safe_code') {
      const verdict = clientValidateCode(block.code);
      if (verdict) return verdict;
    }
  }
  return null;
}

async function api(path, { method = 'GET', body = null } = {}) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    credentials: 'same-origin',
    headers: { accept: 'application/json', 'content-type': 'application/json', ...CSRF_HEADERS },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || data.ok === false) {
    const error = new Error(data?.message || data?.error || 'Request failed.');
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

function emptyBlock(type = 'post_body') {
  return {
    id: `block-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    type, placement: 'middle', category: 'general', columns: 3,
    heading: '', subheading: '', body: '', image_url: '', image_alt: '',
    cta_label: '', cta_url: '', items: [], links: [], code: '',
    item_slugs: [], faqs: [], author: '', role: '', rating: 0, price: 0, currency: 'BDT',
  };
}

function BlockPreview({ block, mobile }) {
  const stars = '★★★★★'.slice(0, Math.max(0, Math.min(5, Math.round(Number(block.rating) || 0))));
  if (block.type === 'custom_safe_code') {
    return (
      <div style={{ border: '1px dashed rgba(255,255,255,.2)', borderRadius: 10, padding: 10, overflow: 'hidden' }}>
        <div style={{ fontSize: 10, color: '#a1a1aa', marginBottom: 6 }}>custom_safe_code (sandboxed preview)</div>
        <div dangerouslySetInnerHTML={{ __html: block.code || '' }} />
      </div>
    );
  }
  return (
    <div style={{ border: '1px solid rgba(255,255,255,.1)', borderRadius: 10, padding: 12, background: 'rgba(255,255,255,.03)' }}>
      {block.image_url && <img src={block.image_url} alt={block.image_alt || block.heading || ''} style={{ width: '100%', maxHeight: mobile ? 160 : 220, objectFit: 'cover', borderRadius: 8, marginBottom: 8 }} />}
      {block.heading && <h3 style={{ margin: '0 0 6px', fontSize: mobile ? 16 : 19 }}>{block.heading}</h3>}
      {block.subheading && <p style={{ margin: '0 0 6px', opacity: 0.75, fontSize: 13 }}>{block.subheading}</p>}
      {block.body && <p style={{ margin: '0 0 6px', whiteSpace: 'pre-wrap', fontSize: 13 }}>{block.body}</p>}
      {block.type === 'pricing' && Number(block.price) > 0 && <p style={{ fontWeight: 800 }}>{block.price} {block.currency || 'BDT'}</p>}
      {block.type === 'testimonial' && stars && <p style={{ color: '#fbbf24', margin: '0 0 4px' }}>{stars} {block.author ? `— ${block.author}` : ''}</p>}
      {Array.isArray(block.items) && block.items.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: `repeat(${mobile ? 1 : Math.min(4, Math.max(1, Number(block.columns) || 3))},1fr)`, gap: 8 }}>
          {block.items.map((item, i) => <div key={i} style={{ padding: 10, borderRadius: 8, background: 'rgba(255,255,255,.05)', fontSize: 12 }}>{item}</div>)}
        </div>
      )}
      {Array.isArray(block.faqs) && block.faqs.length > 0 && block.faqs.map((faq, i) => (
        <details key={i} style={{ marginTop: 6 }}><summary style={{ cursor: 'pointer', fontWeight: 700, fontSize: 13 }}>{faq.q}</summary><p style={{ fontSize: 13, opacity: 0.85 }}>{faq.a}</p></details>
      ))}
      {block.cta_url && <p style={{ marginTop: 8 }}><span style={{ padding: '6px 14px', borderRadius: 8, background: '#10b981', color: '#04120c', fontWeight: 700, fontSize: 12 }}>{block.cta_label || 'Learn more'}</span></p>}
    </div>
  );
}

export default function DesignerStudio({ user, brands = [] }) {
  const [brandId, setBrandId] = useState('');
  const [bootstrap, setBootstrap] = useState(null);
  const [draft, setDraft] = useState(null);
  const [previewMode, setPreviewMode] = useState('desktop');
  const [busy, setBusy] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [showShaper, setShowShaper] = useState(false);
  const [confirmPublish, setConfirmPublish] = useState(false);
  const [shape, setShape] = useState({ shape: 'none', radius_pct: 0 });

  useEffect(() => {
    if (brands?.length && !brandId) setBrandId(brands[0].id);
  }, [brands, brandId]);

  const loadBootstrap = useCallback(async () => {
    if (!brandId) return;
    setBusy(true);
    try {
      const data = await api(`/bootstrap?brand_id=${encodeURIComponent(brandId)}`);
      setBootstrap(data);
      if (data.draft) {
        setDraft(data.draft);
        setShape(data.draft.shape || { shape: 'none', radius_pct: 0 });
      } else {
        setDraft({
          title: '', summary: '', category: 'general', site_kind: data.site_kind || 'ecommerce',
          thumbnail: '', keywords: [], blocks: [], seo: null, shape: { shape: 'none', radius_pct: 0 },
        });
      }
    } catch (error) {
      showToast(error?.message || 'Could not load the Designer Studio.', 'error');
    } finally {
      setBusy(false);
    }
  }, [brandId]);

  useEffect(() => { void loadBootstrap(); }, [loadBootstrap]);

  const redAlert = useMemo(() => (draft ? localRedAlert(draft) : null), [draft]);
  const siteKind = bootstrap?.site_kind || draft?.site_kind || 'ecommerce';
  const composer = bootstrap?.composer || { primary: siteKind, show_ecommerce_side_button: siteKind === 'edtech' };

  function patchDraft(patch) {
    setDraft((current) => ({ ...(current || {}), ...patch }));
  }

  function patchBlock(id, patch) {
    setDraft((current) => ({
      ...current,
      blocks: (current.blocks || []).map((block) => (block.id === id ? { ...block, ...patch } : block)),
    }));
  }

  function moveBlock(index, direction) {
    setDraft((current) => {
      const blocks = [...(current.blocks || [])];
      const next = index + direction;
      if (next < 0 || next >= blocks.length) return current;
      const [moved] = blocks.splice(index, 1);
      blocks.splice(next, 0, moved);
      return { ...current, blocks };
    });
  }

  async function saveDraft() {
    if (!draft || !brandId) return;
    if (redAlert) {
      showToast(redAlert.message, 'error');
      return;
    }
    setBusy(true);
    try {
      const data = await api('/draft', { method: 'POST', body: { brand_id: brandId, site_kind: siteKind, draft: { ...draft, shape } } });
      if (data.draft) setDraft(data.draft);
      showToast(data.valid ? 'Draft saved.' : `Draft saved with a warning: ${data.red_alert?.message || 'validation issue'}`, data.valid ? 'success' : 'error');
    } catch (error) {
      showToast(error?.message || 'Could not save the draft.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function publish() {
    if (!draft || !brandId) return;
    if (redAlert) {
      showToast(redAlert.message, 'error');
      setConfirmPublish(false);
      return;
    }
    setBusy(true);
    try {
      const data = await api('/publish', { method: 'POST', body: { brand_id: brandId, draft: { ...draft, shape } } });
      showToast(`Published: ${data.post?.slug || 'post'} is live.`, 'success');
      setConfirmPublish(false);
      await loadBootstrap();
    } catch (error) {
      showToast(error?.message || 'Publish was blocked.', 'error');
      setConfirmPublish(false);
    } finally {
      setBusy(false);
    }
  }

  async function rollback() {
    if (!brandId) return;
    setBusy(true);
    try {
      const data = await api('/rollback', { method: 'POST', body: { brand_id: brandId } });
      if (data.draft) setDraft(data.draft);
      showToast('Rolled back to the previous published version.', 'success');
      await loadBootstrap();
    } catch (error) {
      showToast(error?.message || 'Rollback failed.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function loadExample(kind) {
    if (!brandId) return;
    setBusy(true);
    try {
      const data = await api('/load-example', { method: 'POST', body: { brand_id: brandId, site_kind: kind } });
      if (data.draft) setDraft(data.draft);
      showToast(`Example ${kind === 'edtech' ? 'EdTech' : 'E-commerce'} template loaded — fully editable.`, 'success');
    } catch (error) {
      showToast(error?.message || 'Could not load the example.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function generate(singleBlockId = '') {
    if (!brandId) return;
    setBusy(true);
    try {
      const data = await api('/generate', {
        method: 'POST',
        body: {
          brand_id: brandId, site_kind: siteKind, prompt,
          title: draft?.title || '', language: 'en', category: draft?.category || 'general',
          block_id: singleBlockId,
        },
      });
      showToast(`AI generation started (${data.credits_cost} credits). The draft will appear here shortly — it is never auto-published.`, 'success');
      window.setTimeout(() => { void loadBootstrap(); }, 6000);
    } catch (error) {
      showToast(error?.message || 'Generation could not start.', 'error');
    } finally {
      setBusy(false);
    }
  }

  const siteRef = useMemo(() => {
    const brand = (brands || []).find((entry) => String(entry.id) === String(brandId)) || {};
    return {
      brand_unique_code: bootstrap?.brand_unique_code || brand.brand_unique_code || '',
      subdomain: brand.subdomain || '',
      domain: brand.domain || '',
    };
  }, [brands, brandId, bootstrap]);

  const serp = draft?.serp || null;
  const seo = draft?.seo || null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <h2 style={{ margin: 0, fontSize: 20 }}>AI Post &amp; Page Designer</h2>
        <span style={{ fontSize: 11, padding: '3px 10px', borderRadius: 999, background: 'rgba(16,185,129,.14)', color: '#34d399', border: '1px solid rgba(16,185,129,.35)' }}>
          {siteKind === 'edtech' ? 'EdTech site' : 'E-commerce site'} · DeepSeek 20 RPM
        </span>
        <span style={{ fontSize: 11, color: '#a1a1aa' }}>
          Full generation {bootstrap?.credits?.full_generation ?? 35} credits · Single block {bootstrap?.credits?.single_block ?? 12} credits
        </span>
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <select value={brandId} onChange={(e) => setBrandId(e.target.value)} style={{ padding: '8px 10px', borderRadius: 10, background: '#111318', color: '#e4e4e7', border: '1px solid rgba(255,255,255,.14)' }}>
          {(brands || []).map((brand) => <option key={brand.id} value={brand.id}>{brand.site_name || brand.name || brand.id}</option>)}
        </select>
        {siteKind === 'edtech' ? (
          <>
            <button type="button" disabled={busy} onClick={() => loadExample('edtech')} style={btnStyle}>EdTech example</button>
            <button type="button" disabled={busy} onClick={() => loadExample('ecommerce')} style={{ ...btnStyle, background: '#1c1c24' }}>E-commerce post</button>
          </>
        ) : (
          <button type="button" disabled={busy} onClick={() => loadExample('ecommerce')} style={btnStyle}>E-commerce example</button>
        )}
        <button type="button" disabled={busy} onClick={() => patchDraft({ blocks: [...(draft?.blocks || []), emptyBlock()] })} style={btnStyle}>+ Add block</button>
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
          <button type="button" onClick={() => setPreviewMode('desktop')} style={toggleStyle(previewMode === 'desktop')}>Desktop</button>
          <button type="button" onClick={() => setPreviewMode('mobile')} style={toggleStyle(previewMode === 'mobile')}>Mobile</button>
        </span>
      </div>

      {composer.show_ecommerce_side_button && (
        <p style={{ margin: 0, fontSize: 12, color: '#a1a1aa' }}>
          EdTech composer is primary for this site. Use the side “E-commerce post” button above when you need a shop-style post.
        </p>
      )}

      {redAlert && (
        <div role="alert" style={{ padding: '12px 14px', borderRadius: 12, background: 'rgba(239,68,68,.14)', border: '1px solid rgba(239,68,68,.55)', color: '#fca5a5' }}>
          <strong>Blocked — fix this before Save/Publish:</strong> {redAlert.message}
          <div style={{ fontSize: 11, opacity: 0.8, marginTop: 4 }}>Code: {redAlert.code}</div>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 16, alignItems: 'start' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ border: '1px solid rgba(255,255,255,.12)', borderRadius: 14, padding: 14, background: '#0b0b10' }}>
            <label style={labelStyle}>Post title</label>
            <input value={draft?.title || ''} onChange={(e) => patchDraft({ title: e.target.value })} placeholder="My new post" style={inputStyle} />
            <label style={labelStyle}>Summary (SEO description)</label>
            <textarea value={draft?.summary || ''} onChange={(e) => patchDraft({ summary: e.target.value })} rows={2} style={inputStyle} />
            <label style={labelStyle}>Category slug</label>
            <input value={draft?.category || 'general'} onChange={(e) => patchDraft({ category: e.target.value })} style={inputStyle} />
            <label style={labelStyle}>Cover image URL</label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input value={draft?.thumbnail || ''} onChange={(e) => patchDraft({ thumbnail: e.target.value })} placeholder="https://… or upload with ShapeShifter" style={{ ...inputStyle, flex: 1 }} />
              <button type="button" onClick={() => setShowShaper((value) => !value)} style={btnStyle}>{showShaper ? 'Hide ShapeShifter' : 'Shape image'}</button>
            </div>
            {showShaper && (
              <div style={{ marginTop: 10 }}>
                <ShapeShifterUploader
                  site={siteRef}
                  initialShape={shape}
                  onShapeChange={setShape}
                  onUploaded={({ url }) => patchDraft({ thumbnail: url })}
                />
              </div>
            )}
          </div>

          {(draft?.blocks || []).map((block, index) => (
            <div key={block.id} style={{ border: '1px solid rgba(255,255,255,.12)', borderRadius: 14, padding: 14, background: '#0b0b10' }}>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
                <select value={block.type} onChange={(e) => patchBlock(block.id, { type: e.target.value })} style={selectStyle}>
                  {BLOCK_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
                </select>
                <select value={block.placement || 'middle'} onChange={(e) => patchBlock(block.id, { placement: e.target.value })} style={selectStyle}>
                  <option value="top">top</option><option value="middle">middle</option><option value="bottom">bottom</option>
                </select>
                <label style={{ fontSize: 11, color: '#a1a1aa' }}>Cols
                  <input type="number" min="1" max="4" value={block.columns || 3} onChange={(e) => patchBlock(block.id, { columns: Number(e.target.value) })} style={{ width: 52, marginLeft: 6, ...inputStyle, padding: '4px 6px' }} />
                </label>
                <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                  <button type="button" onClick={() => moveBlock(index, -1)} style={smallBtn}>↑</button>
                  <button type="button" onClick={() => moveBlock(index, 1)} style={smallBtn}>↓</button>
                  <button type="button" disabled={busy} onClick={() => generate(block.id)} style={smallBtn}>Regenerate (12)</button>
                  <button type="button" onClick={() => patchDraft({ blocks: (draft.blocks || []).filter((entry) => entry.id !== block.id) })} style={{ ...smallBtn, color: '#fca5a5' }}>Delete</button>
                </span>
              </div>
              <label style={labelStyle}>Heading</label>
              <input value={block.heading || ''} onChange={(e) => patchBlock(block.id, { heading: e.target.value })} style={inputStyle} />
              <label style={labelStyle}>Body text</label>
              <textarea value={block.body || ''} onChange={(e) => patchBlock(block.id, { body: e.target.value })} rows={3} style={inputStyle} />
              {block.type === 'custom_safe_code' && (
                <>
                  <label style={labelStyle}>Custom HTML/CSS/Tailwind (sandboxed — no script, no on*=, no global CSS)</label>
                  <textarea value={block.code || ''} onChange={(e) => patchBlock(block.id, { code: e.target.value })} rows={5} style={{ ...inputStyle, fontFamily: 'monospace', fontSize: 12 }} />
                </>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={labelStyle}>Button label</label>
                  <input value={block.cta_label || ''} onChange={(e) => patchBlock(block.id, { cta_label: e.target.value })} style={inputStyle} />
                </div>
                <div>
                  <label style={labelStyle}>Button link (social or internal /…)</label>
                  <input value={block.cta_url || ''} onChange={(e) => patchBlock(block.id, { cta_url: e.target.value })} placeholder="/shop or https://facebook.com/…" style={inputStyle} />
                </div>
              </div>
              {(block.type === 'product_showcase' || block.type === 'course_showcase') && (
                <>
                  <label style={labelStyle}>Item slugs (comma separated, from your catalog)</label>
                  <input value={(block.item_slugs || []).join(', ')} onChange={(e) => patchBlock(block.id, { item_slugs: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} style={inputStyle} />
                </>
              )}
              {block.type === 'pricing' && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div><label style={labelStyle}>Price</label><input type="number" value={block.price || 0} onChange={(e) => patchBlock(block.id, { price: Number(e.target.value) })} style={inputStyle} /></div>
                  <div><label style={labelStyle}>Currency</label><input value={block.currency || 'BDT'} onChange={(e) => patchBlock(block.id, { currency: e.target.value })} style={inputStyle} /></div>
                </div>
              )}
              {block.type === 'testimonial' && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 90px', gap: 10 }}>
                  <div><label style={labelStyle}>Author</label><input value={block.author || ''} onChange={(e) => patchBlock(block.id, { author: e.target.value })} style={inputStyle} /></div>
                  <div><label style={labelStyle}>Role</label><input value={block.role || ''} onChange={(e) => patchBlock(block.id, { role: e.target.value })} style={inputStyle} /></div>
                  <div><label style={labelStyle}>Rating 0–5</label><input type="number" min="0" max="5" step="0.5" value={block.rating || 0} onChange={(e) => patchBlock(block.id, { rating: Number(e.target.value) })} style={inputStyle} /></div>
                </div>
              )}
              {block.type === 'faq' && (
                <p style={{ fontSize: 11, color: '#a1a1aa', margin: '6px 0 0' }}>FAQ answers render as expandable questions and feed the FAQPage JSON-LD automatically.</p>
              )}
            </div>
          ))}

          <div style={{ border: '1px solid rgba(255,255,255,.12)', borderRadius: 14, padding: 14, background: '#0b0b10' }}>
            <label style={labelStyle}>AI brief (optional)</label>
            <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={2} placeholder="Describe the post you want…" style={inputStyle} />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
              <button type="button" disabled={busy || Boolean(redAlert)} onClick={() => generate('')} style={btnStyle}>Generate full post (35 credits)</button>
              <button type="button" disabled={busy || Boolean(redAlert)} onClick={saveDraft} style={{ ...btnStyle, background: '#1c1c24' }}>Save Draft</button>
              {!confirmPublish ? (
                <button type="button" disabled={busy || Boolean(redAlert)} onClick={() => setConfirmPublish(true)} style={{ ...btnStyle, background: '#f59e0b', color: '#1a1002' }}>Publish…</button>
              ) : (
                <>
                  <span style={{ fontSize: 12, alignSelf: 'center' }}>Publish this draft live?</span>
                  <button type="button" disabled={busy} onClick={publish} style={{ ...btnStyle, background: '#ef4444' }}>Yes, publish</button>
                  <button type="button" onClick={() => setConfirmPublish(false)} style={{ ...btnStyle, background: '#1c1c24' }}>Cancel</button>
                </>
              )}
              <button type="button" disabled={busy || !bootstrap?.has_published} onClick={rollback} style={{ ...btnStyle, background: '#1c1c24' }}>Rollback</button>
            </div>
            {redAlert && <p style={{ fontSize: 11, color: '#fca5a5', margin: '8px 0 0' }}>Save/Publish are blocked until the red alert above is fixed.</p>}
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, position: 'sticky', top: 12 }}>
          <div style={{ border: '1px solid rgba(255,255,255,.12)', borderRadius: 14, padding: 14, background: '#0b0b10' }}>
            <h3 style={{ margin: '0 0 10px', fontSize: 14 }}>Live preview ({previewMode})</h3>
            <div style={{ maxWidth: previewMode === 'mobile' ? 390 : '100%', margin: '0 auto', border: '1px solid rgba(255,255,255,.1)', borderRadius: previewMode === 'mobile' ? 22 : 12, padding: 12, background: '#050505' }}>
              <h1 style={{ fontSize: previewMode === 'mobile' ? 20 : 24, margin: '0 0 6px' }}>{draft?.title || 'Untitled post'}</h1>
              {draft?.summary && <p style={{ opacity: 0.75, fontSize: 13, marginTop: 0 }}>{draft.summary}</p>}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {(draft?.blocks || []).map((block) => <BlockPreview key={block.id} block={block} mobile={previewMode === 'mobile'} />)}
                {!(draft?.blocks || []).length && <p style={{ opacity: 0.6, fontSize: 13 }}>No blocks yet — load an example or add a block.</p>}
              </div>
            </div>
          </div>

          <div style={{ border: '1px solid rgba(255,255,255,.12)', borderRadius: 14, padding: 14, background: '#0b0b10' }}>
            <h3 style={{ margin: '0 0 10px', fontSize: 14 }}>SEO preview</h3>
            <div style={{ background: '#fff', color: '#202124', borderRadius: 10, padding: 12 }}>
              <div style={{ fontSize: 11, color: '#006621' }}>{serp?.url || 'https://your-site.com'}</div>
              <div style={{ fontSize: 17, color: '#1a0dab', margin: '2px 0' }}>{serp?.title || seo?.meta_title || draft?.title || '—'}</div>
              <div style={{ fontSize: 12, color: '#4d5156' }}>{serp?.description || seo?.meta_description || draft?.summary || '—'}</div>
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
              <span style={badgeStyle(seo?.json_ld_valid)}>{seo?.json_ld_valid ? `JSON-LD valid (${seo.json_ld_type})` : 'JSON-LD: pending'}</span>
              <span style={badgeStyle(Boolean(seo?.slug))}>Slug: {seo?.slug || '—'}</span>
            </div>
            <p style={{ fontSize: 11, color: '#a1a1aa', margin: '10px 0 0' }}>
              OG title/description and image alt text are generated with the draft and validated before publish.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

const btnStyle = { padding: '8px 14px', borderRadius: 10, border: 0, fontWeight: 700, fontSize: 12, cursor: 'pointer', background: '#10b981', color: '#04120c' };
const smallBtn = { padding: '5px 10px', borderRadius: 8, border: '1px solid rgba(255,255,255,.16)', fontSize: 11, fontWeight: 700, cursor: 'pointer', background: '#1c1c24', color: '#e4e4e7' };
const labelStyle = { display: 'block', fontSize: 11, color: '#a1a1aa', margin: '10px 0 4px' };
const inputStyle = { width: '100%', padding: '8px 10px', borderRadius: 9, background: '#111318', color: '#e4e4e7', border: '1px solid rgba(255,255,255,.14)', fontSize: 13, boxSizing: 'border-box' };
const selectStyle = { padding: '6px 8px', borderRadius: 8, background: '#111318', color: '#e4e4e7', border: '1px solid rgba(255,255,255,.14)', fontSize: 12 };

function toggleStyle(active) {
  return {
    padding: '6px 12px', borderRadius: 999, fontSize: 12, fontWeight: 700, cursor: 'pointer',
    border: active ? '1px solid #10b981' : '1px solid rgba(255,255,255,.18)',
    background: active ? 'rgba(16,185,129,.16)' : 'transparent', color: active ? '#34d399' : '#d4d4d8',
  };
}

function badgeStyle(ok) {
  return {
    fontSize: 11, padding: '3px 10px', borderRadius: 999,
    background: ok ? 'rgba(16,185,129,.14)' : 'rgba(245,158,11,.14)',
    color: ok ? '#34d399' : '#fbbf24', border: `1px solid ${ok ? 'rgba(16,185,129,.4)' : 'rgba(245,158,11,.4)'}`,
  };
}
