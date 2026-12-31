import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { postSummary } from '../middle-worker/src/index.js';

const adminPanelSrc = readFileSync(new URL('../../src/mysite/components/AdminPanel.tsx', import.meta.url), 'utf8');
const mediaHelperSrc = readFileSync(new URL('../../src/mysite/components/MediaHelper.tsx', import.meta.url), 'utf8');
const homeSrc = readFileSync(new URL('../../src/mysite/components/Home.tsx', import.meta.url), 'utf8');
const mediaUtilsSrc = readFileSync(new URL('../../src/mysite/lib/mediaUtils.ts', import.meta.url), 'utf8');
const clientTemplateSrc = readFileSync(new URL('../middle-worker/src/clientTemplate.js', import.meta.url), 'utf8');

test('Card Preview strictly uses Thumbnail slot only and never leaks Inside Images', () => {
  assert.match(adminPanelSrc, /const cardImg = safeHttpsUrl\(postThumbnail\);/);
  assert.doesNotMatch(adminPanelSrc, /const cardImg =\s*safeHttpsUrl\(postThumbnail\)\s*\|\|\s*safeHttpsUrl\(insideImages\[0\]\)/);
  assert.match(clientTemplateSrc, /const cardThumb = \(post && \(post\.thumb_url \|\| post\.thumb\)\) \|\| '';/);
  assert.match(homeSrc, /No cover image/);
});

test('postSummary preserves default shape and emits non-default card display controls', () => {
  const def = postSummary({ slug: 's', title: 'T', category: 'c', card_aspect: '4:3', card_fit: 'cover', show_card_title: true, card_action_mode: 'none' }, 1);
  assert.equal('card_aspect' in def, false);
  assert.equal('card_fit' in def, false);
  assert.equal('show_card_title' in def, false);
  assert.equal('card_action_mode' in def, false);

  const custom = postSummary({
    slug: 's', title: 'T', category: 'c',
    card_aspect: '4:5', card_fit: 'contain', show_card_title: false,
    card_action_mode: 'custom', card_action_label: 'Start Learning',
  }, 1);
  assert.equal(custom.card_aspect, '4:5');
  assert.equal(custom.card_fit, 'contain');
  assert.equal(custom.show_card_title, false);
  assert.equal(custom.card_action_mode, 'custom');
  assert.equal(custom.card_action_label, 'Start Learning');
});

test('Visual Editor includes alignment, Buy/Enroll button, Video button animations, and instant cropped PNG insert', () => {
  assert.match(adminPanelSrc, /justifyLeft/);
  assert.match(adminPanelSrc, /justifyCenter/);
  assert.match(adminPanelSrc, /justifyRight/);
  assert.match(adminPanelSrc, /\+ Buy \/ Enroll/);
  assert.match(adminPanelSrc, /onCroppedInsideImage/);
  assert.match(adminPanelSrc, /Image width percent/);
  assert.match(mediaUtilsSrc, /BUTTON_ANIMATION_OPTIONS/);
  assert.match(mediaUtilsSrc, /sa-btn-shimmer/);
  assert.match(mediaUtilsSrc, /buildBuyButtonBlockHtml/);
  assert.match(mediaHelperSrc, /Insert into Post/);
  assert.match(mediaHelperSrc, /Use Auto \/ Fit/);
  assert.match(clientTemplateSrc, /data-sa-buy-btn="1"/);
  assert.match(clientTemplateSrc, /sa-btn-bounce/);
});

test('contextual 1-line notes exist under Thumbnail, Inside Image, Top Title, and Categories', () => {
  assert.match(mediaHelperSrc, /Home card image only/);
  assert.match(mediaHelperSrc, /Shown inside the post body only/);
  assert.match(adminPanelSrc, /Used for URL\/slug, payment link, and optional card title\./);
  assert.match(adminPanelSrc, /Assign a category \(managed in the Categories tab\)/);
});

test('clientTemplate renderCards removes forced View Details button by default', () => {
  assert.doesNotMatch(clientTemplateSrc, /<span class="btn-primary" style="margin-top:auto">View Details<\/span>/);
  assert.match(clientTemplateSrc, /actionMode === 'buy_now'/);
  assert.match(clientTemplateSrc, /actionMode === 'enroll_now'/);
});
