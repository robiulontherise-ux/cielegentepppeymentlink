// Prompt 6 — Cloudflare Workflow AI Post & Page Designer: pure step logic.
//
// The durable `DesignerWorkflow` class (designer-workflow.js) runs these four
// steps through `step.do(...)` so a crashed/restarted instance resumes without
// re-billing DeepSeek or re-charging credits:
//
//   1. Context & Intent        — brand metadata, products/courses, tone,
//                                language (BN/EN), site type, SEO constraints
//                                (KV/DO only, NO Neon).
//   2. Structured Layout       — safe design blocks ONLY (hero, feature_grid,
//                                testimonial, pricing, faq, cta,
//                                product_showcase, course_showcase, post_body,
//                                custom_safe_code). The model never emits raw
//                                HTML except inside a validated custom block.
//   3. SEO & Accessibility     — meta_title, meta_description, slug,
//                                og_title, og_description, image alt, JSON-LD.
//   4. Validation & Draft Save — validate/sanitize every block, compute the
//                                preview snapshot, save as DRAFT (never
//                                auto-publish without a user click).
//
// Coding model: `@cf/deepseek-ai/deepseek-v4.1-flash-1214` (Workers Paid),
// 20 RPM — separate from Gemma 4 (300 RPM), Llama Vision (720 RPM) and
// Whisper (720 RPM). Credits: 35 full generation / 12 single-block edit,
// deducted atomically through the existing AiCreditObject DO.
//
// This module has NO `cloudflare:workers` import, so `node --test` drives
// every step with a fake AI binding + fake KV.

import { normalizeBrandCode, readBrandRecord } from '../../shared/brandStore.js';
import { readKvJson, writeKvJson } from '../../shared/sectionRuntime.js';
import { sectionKey } from '../../shared/sectionStore.js';
import {
  DESIGNER_CREDIT_FULL_GENERATION,
  DESIGNER_CREDIT_SINGLE_BLOCK,
  DESIGNER_MODEL,
  assertPublishable,
  buildSeoMetadata,
  normalizeDesignBlocks,
  normalizeSiteKind,
  orderBlocks,
  storedSiteTypeToDesigner,
  validateDesignBlocks,
} from '../../shared/designerCore.js';
import { readBrandCatalog } from './catalog-store.js';
import { consumeDesignerCredits, readCredits } from './credits.js';

export const DESIGNER_WORKFLOW_NAME = 'post-page-designer';
export { DESIGNER_MODEL };

export function designerDraftKey(clientId, brandId) {
  return sectionKey('site', clientId, 'designer_draft', brandId);
}

function modelText(result) {
  if (typeof result === 'string') return result;
  if (!result || typeof result !== 'object') return '';
  return String(
    result.response
    || result.result?.response
    || result.text
    || result.choices?.[0]?.message?.content
    || '',
  );
}

function parseModelJson(raw) {
  const source = String(raw || '').trim();
  if (!source) return null;
  const candidates = [source];
  const fenced = source.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) candidates.push(fenced[1].trim());
  const first = source.indexOf('{');
  const last = source.lastIndexOf('}');
  if (first !== -1 && last > first) candidates.push(source.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Step 1 — Context & Intent
// ---------------------------------------------------------------------------

export async function loadDesignerContext(env, params = {}) {
  const brandCode = normalizeBrandCode(params.brand_code || params.brandCode || '');
  const clientId = String(params.client_id || params.clientId || '').trim();
  const brandId = String(params.brand_id || params.brandId || '').trim();
  const brand = brandCode ? await readBrandRecord(env, brandCode).catch(() => null) : null;
  const raw = brand?.raw && typeof brand.raw === 'object' ? brand.raw : {};
  const settings = clientId
    ? await readKvJson(
      env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV,
      sectionKey('site', clientId, 'settings', brandId),
      null,
    ).catch(() => null)
    : null;
  const siteKind = normalizeSiteKind(
    params.site_kind || params.siteKind || settings?.site_type || raw.site_type || brand?.site_type,
  );
  const storedKind = storedSiteTypeToDesigner(settings?.site_type || raw.site_type || '');
  const catalog = brandCode
    ? await readBrandCatalog(env, { brandCode, clientId, brandId }).catch(() => [])
    : [];
  const tone = String(params.tone || settings?.tone || raw.tone || '').trim().slice(0, 120);
  const language = params.language === 'bn' ? 'bn' : 'en';
  return {
    brand_code: brandCode,
    client_id: clientId,
    brand_id: brandId,
    brand_name: String(brand?.name || raw.brand_name || raw.site_name || settings?.site_name || '').trim(),
    hostname: String(brand?.hostname || settings?.domain || settings?.subdomain || '').trim().toLowerCase(),
    site_kind: siteKind === 'edtech' || storedKind === 'edtech' ? 'edtech' : siteKind,
    tone: tone || (language === 'bn' ? 'বন্ধুসুলভ ও পেশাদার' : 'friendly and professional'),
    language,
    category: String(params.category || 'general').trim().toLowerCase() || 'general',
    catalog: (Array.isArray(catalog) ? catalog : []).slice(0, 60).map((item) => ({
      id: item.id,
      slug: item.slug,
      title: item.title,
      category: item.category,
      type: item.type,
      price: item.price,
      currency: item.currency,
    })),
    seo_constraints: {
      max_title_chars: 70,
      max_description_chars: 180,
      language,
    },
  };
}

// ---------------------------------------------------------------------------
// Step 2 — Structured Layout Generation (DeepSeek)
// ---------------------------------------------------------------------------

export function buildLayoutPrompt(context, params = {}) {
  const kind = context.site_kind;
  const languageRule = context.language === 'bn'
    ? 'Write ALL human-readable text in Bengali script.'
    : 'Write ALL human-readable text in English.';
  const catalogText = context.catalog.length
    ? context.catalog.map((item) => `${item.slug || item.id} | ${item.title} | ${item.category} | ${item.price} ${item.currency}`).join('\n')
    : '(no catalog items yet)';
  const blockTypes = kind === 'edtech'
    ? 'hero, course_showcase, feature_grid, pricing, faq, testimonial, cta, post_body, custom_safe_code'
    : 'hero, product_showcase, feature_grid, pricing, faq, testimonial, cta, post_body, custom_safe_code';
  return [
    `You design a ${kind === 'edtech' ? 'course/EdTech' : 'e-commerce product'} post page for the brand "${context.brand_name || context.brand_code}".`,
    `Tone: ${context.tone}. ${languageRule}`,
    `Use ONLY these block types: ${blockTypes}.`,
    'Every block: {"type","placement":"top|middle|bottom","category","columns":1-4,"heading","subheading","body","cta_label","cta_url","items":[],"item_slugs":[],"faqs":[],"author","rating","price","currency","code"}.',
    'For product_showcase/course_showcase, item_slugs MUST be exact slugs from the CATALOG below. Never invent a price, discount, URL or rating.',
    'cta_url and any link MUST be an internal path (starting with /) or a social platform URL (facebook.com, youtube.com, rumble.com, instagram.com, t.me, x.com, linkedin.com). Never invent external links.',
    'custom_safe_code.code may contain clean HTML/Tailwind ONLY: no <script>, no on*= handlers, no javascript: URLs, no unscoped html/body/* CSS, no non-social <iframe>.',
    'Reply with STRICT JSON only: {"title":"...","summary":"...","blocks":[...]}',
    params.prompt ? `User brief: ${String(params.prompt).slice(0, 2000)}` : '',
    params.title ? `Working title: ${String(params.title).slice(0, 160)}` : '',
    '',
    'CATALOG (slug | title | category | price):',
    catalogText,
  ].filter(Boolean).join('\n');
}

export async function generateLayout(env, context, params = {}) {
  const model = env?.DESIGNER_MODEL || DESIGNER_MODEL;
  const ai = env?.AI;
  if (!ai || typeof ai.run !== 'function') {
    return { ok: false, error: 'ai_binding_missing', model };
  }
  const messages = [
    { role: 'system', content: 'You are a precise page-layout generator. Output STRICT JSON only, no prose.' },
    { role: 'user', content: buildLayoutPrompt(context, params) },
  ];
  try {
    const result = await ai.run(model, { messages, max_tokens: 2400, temperature: 0.5 });
    const text = modelText(result).trim();
    const parsed = parseModelJson(text);
    if (!parsed) return { ok: false, error: 'invalid_model_output', model };
    return {
      ok: true,
      model,
      title: String(parsed.title || params.title || '').trim().slice(0, 160),
      summary: String(parsed.summary || '').trim().slice(0, 400),
      blocks: normalizeDesignBlocks(parsed.blocks || []),
    };
  } catch {
    return { ok: false, error: 'ai_busy', model };
  }
}

// Regenerates exactly ONE block of an existing draft (12 credits).
export async function regenerateSingleBlock(env, context, params = {}) {
  const layout = await generateLayout(env, context, params);
  if (!layout.ok) return layout;
  const wanted = String(params.block_id || '').trim();
  const existing = Array.isArray(params.existing_blocks) ? params.existing_blocks : [];
  const target = existing.find((block) => String(block?.id || '') === wanted) || null;
  const replacement = layout.blocks.find((block) => String(block.type) === String(target?.type || '')) || layout.blocks[0] || null;
  if (!replacement) return { ok: false, error: 'no_block_generated', model: layout.model };
  const blocks = existing.map((block) => (String(block?.id || '') === wanted
    ? { ...normalizeDesignBlocks([replacement])[0], id: wanted, placement: block.placement || replacement.placement, category: block.category || replacement.category }
    : block));
  return { ok: true, model: layout.model, title: layout.title, summary: layout.summary, blocks: normalizeDesignBlocks(blocks) };
}

// ---------------------------------------------------------------------------
// Step 3 — SEO & Accessibility Metadata (deterministic, never hallucinated)
// ---------------------------------------------------------------------------

export function buildDesignerSeo(context, layout) {
  return buildSeoMetadata({
    title: layout.title || context.brand_name || 'Post',
    summary: layout.summary || '',
    siteKind: context.site_kind,
    blocks: layout.blocks || [],
    brandHost: context.hostname || '',
    category: context.category || 'general',
    imageUrl: '',
  });
}

// ---------------------------------------------------------------------------
// Step 4 — Validation & Draft Save (NEVER auto-publish)
// ---------------------------------------------------------------------------

export async function validateAndSaveDraft(env, context, layout, seo) {
  const draft = {
    title: String(layout.title || '').slice(0, 160),
    summary: String(layout.summary || '').slice(0, 400),
    category: context.category || 'general',
    site_kind: context.site_kind,
    thumbnail: '',
    keywords: [],
    blocks: orderBlocks(normalizeDesignBlocks(layout.blocks || [])),
    seo,
    shape: { shape: 'none', radius_pct: 0 },
    brand_host: context.hostname || '',
    updated_at: new Date().toISOString(),
    source: 'workflow',
    workflow_model: DESIGNER_MODEL,
  };
  const verdict = validateDesignBlocks(draft.blocks, { brandHost: context.hostname || '' });
  const publishable = assertPublishable({ ...draft, brand_host: context.hostname || '' });
  draft.validation = {
    valid: verdict.ok === true && publishable.ok === true,
    red_alert: verdict.ok ? (publishable.ok ? null : { code: publishable.code, message: publishable.message }) : { code: verdict.code, message: verdict.message, field: verdict.field || null },
  };
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  let saved = false;
  if (kv && context.client_id && context.brand_id) {
    saved = await writeKvJson(kv, designerDraftKey(context.client_id, context.brand_id), draft).catch(() => false);
  }
  return { ok: true, saved: saved === true, published: false, draft };
}

// ---------------------------------------------------------------------------
// Credit charge (35 full / 12 single-block) through the existing credit DO.
// Charged AFTER a successful layout generation, never for a failed run.
// ---------------------------------------------------------------------------

export async function chargeDesignerCredits(env, brandCode, mode) {
  const amount = mode === 'single_block' ? DESIGNER_CREDIT_SINGLE_BLOCK : DESIGNER_CREDIT_FULL_GENERATION;
  const wallet = await readCredits(env, brandCode).catch(() => null);
  if (!wallet) return { ok: false, error: 'credits_unavailable', charged: 0, amount };
  if (wallet.view.credits < amount) {
    return { ok: false, error: 'insufficient_credits', charged: 0, amount, view: wallet.view };
  }
  const charged = await consumeDesignerCredits(env, brandCode, amount).catch(() => null);
  if (!charged?.ok) {
    return { ok: false, error: charged?.error || 'insufficient_credits', charged: 0, amount, view: charged?.view || wallet.view };
  }
  return { ok: true, charged: charged.charged, amount, view: charged.view };
}

// ---------------------------------------------------------------------------
// Full pipeline (used by the Workflow class step-by-step AND directly by
// tests). Returns the draft; publishing always needs an explicit user click.
// ---------------------------------------------------------------------------

export async function runDesignerPipeline(env, params = {}) {
  const context = await loadDesignerContext(env, params);
  const mode = params.mode === 'single_block' ? 'single_block' : 'full';
  const layout = mode === 'single_block'
    ? await regenerateSingleBlock(env, context, params)
    : await generateLayout(env, context, params);
  if (!layout.ok) return { ok: false, error: layout.error || 'generation_failed', model: layout.model || DESIGNER_MODEL, context };
  const charge = await chargeDesignerCredits(env, context.brand_code, mode);
  if (!charge.ok) {
    return { ok: false, error: charge.error || 'insufficient_credits', charged: 0, model: layout.model, context };
  }
  const seo = buildDesignerSeo(context, layout);
  const saved = await validateAndSaveDraft(env, context, layout, seo);
  return {
    ok: true,
    model: layout.model,
    charged: charge.charged,
    credits: charge.view || null,
    published: false,
    draft: saved.draft,
    validation: saved.draft.validation,
  };
}

export default {
  DESIGNER_WORKFLOW_NAME,
  DESIGNER_MODEL,
  designerDraftKey,
  loadDesignerContext,
  buildLayoutPrompt,
  generateLayout,
  regenerateSingleBlock,
  buildDesignerSeo,
  validateAndSaveDraft,
  chargeDesignerCredits,
  runDesignerPipeline,
};
