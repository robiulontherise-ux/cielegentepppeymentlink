// Prompt 6 — durable Cloudflare Workflow: AI Post & Page Designer.
//
// Exactly FOUR durable steps (each `step.do` is retried/resumed
// independently, so a restart never re-bills DeepSeek or re-charges credits):
//   1. context-intent       — brand metadata, catalog, tone, language, site type
//   2. structured-layout    — DeepSeek structured safe-block generation (20 RPM)
//   3. seo-metadata         — deterministic SEO/JSON-LD metadata; the credit
//                             charge (35 full / 12 single-block) runs inside
//                             this step before metadata is built, so a
//                             resumed instance never double-charges the DO.
//   4. validation-draft-save— validate/sanitize + save as DRAFT (never
//                             auto-publish without an explicit user click)

import { WorkflowEntrypoint } from 'cloudflare:workers';
import {
  buildDesignerSeo,
  chargeDesignerCredits,
  generateLayout,
  loadDesignerContext,
  regenerateSingleBlock,
  validateAndSaveDraft,
} from './designer-workflow-core.js';

export class DesignerWorkflow extends WorkflowEntrypoint {
  async run(event, step) {
    const params = event?.payload && typeof event.payload === 'object' ? event.payload : {};
    const mode = params.mode === 'single_block' ? 'single_block' : 'full';

    const context = await step.do('context-intent', async () => loadDesignerContext(this.env, params));

    const layout = await step.do('structured-layout', async () => {
      const result = mode === 'single_block'
        ? await regenerateSingleBlock(this.env, context, params)
        : await generateLayout(this.env, context, params);
      if (!result.ok) throw new Error(result.error || 'generation_failed');
      return result;
    });

    const seo = await step.do('seo-metadata', async () => {
      const result = await chargeDesignerCredits(this.env, context.brand_code, mode);
      if (!result.ok) throw new Error(result.error || 'insufficient_credits');
      return { charge: result, seo: buildDesignerSeo(context, layout) };
    });

    const saved = await step.do('validation-draft-save', async () => validateAndSaveDraft(this.env, context, layout, seo.seo));

    return {
      ok: true,
      model: layout.model || null,
      charged: seo.charge.charged,
      credits: seo.charge.view || null,
      published: false,
      draft: saved.draft,
      validation: saved.draft?.validation || null,
    };
  }
}

export default DesignerWorkflow;
