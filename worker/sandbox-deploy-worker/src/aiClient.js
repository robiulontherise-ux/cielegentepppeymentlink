// Workers AI helper for `@cf/deepseek-ai/deepseek-v4.1-flash-1214` with automatic
// retry/backoff on HTTP 429 / rate-limit responses and strict JSON edit extraction.
import { DEFAULT_AI_MODEL, assertSafeEdits, redactSecrets } from './guards.js';

function isRateLimitError(err) {
  if (!err) return false;
  const status = Number(err.status || err.statusCode || err.code);
  if (status === 429) return true;
  const msg = String(err.message || err).toLowerCase();
  return msg.includes('429') || msg.includes('rate limit') || msg.includes('too many requests');
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runAiWithBackoff(ai, model, input, { maxRetries = 4, baseDelayMs = 800, sleep = defaultSleep } = {}) {
  let attempt = 0;
  while (true) {
    try {
      return await ai.run(model || DEFAULT_AI_MODEL, input);
    } catch (err) {
      if (!isRateLimitError(err) || attempt >= maxRetries) {
        throw err;
      }
      const delay = baseDelayMs * (2 ** attempt) + Math.floor(Math.random() * 250);
      attempt += 1;
      await sleep(delay);
    }
  }
}

export function parseAiEditPlan(rawOutput) {
  const text = typeof rawOutput === 'string'
    ? rawOutput
    : String(rawOutput?.response || rawOutput?.choices?.[0]?.message?.content || '');
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, error: 'empty_ai_response', message: 'Workers AI returned an empty response.' };

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) {
    return { ok: false, error: 'invalid_ai_json', message: 'Workers AI did not return a JSON edit plan.' };
  }

  let parsed;
  try {
    parsed = JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return { ok: false, error: 'invalid_ai_json', message: 'Workers AI JSON could not be parsed.' };
  }

  const summary = String(parsed.summary || '').trim().slice(0, 240);
  const checked = assertSafeEdits(parsed.edits);
  if (!checked.ok) return checked;
  return { ok: true, summary, edits: checked.edits };
}

export async function generateScopedEdits({
  ai,
  model = DEFAULT_AI_MODEL,
  prompt,
  fileTree = [],
  files = [],
  errorLog = '',
  attempt = 1,
  secretsToRedact = [],
  sleep,
}) {
  const safeError = redactSecrets(errorLog, secretsToRedact).slice(-4000);
  const fileContext = files
    .map((f) => `--- FILE: ${f.path} ---\n${String(f.content || '').slice(0, 14000)}`)
    .join('\n\n');

  const system = [
    'You are a senior full-stack engineer editing a React/Vite + Cloudflare Workers repository.',
    'Return ONLY a single valid JSON object with shape: {"summary":"short summary","edits":[{"path":"relative/path","content":"full updated file content"}]}.',
    'Never modify protected paths: src/components/my-section/AppsTab.jsx, worker/rizon-email-worker/, worker/email-routing-worker/, worker/baileys-bridge-worker/, worker/sandbox-deploy-worker/, worker/migrations/, mecopay-brand-logos/, worker/middle-worker/src/clientTemplate.js, worker/nocode-client-worker/src/index.js, .github/workflows/, .env*.',
    'Never include API keys, tokens, or secrets in any file or wrangler.toml.',
    'Keep edits minimal and scoped strictly to the task.',
  ].join(' ');

  const user = [
    `Attempt: ${attempt}`,
    `Task:\n${redactSecrets(prompt, secretsToRedact)}`,
    `Repository files (subset):\n${fileTree.slice(0, 120).join('\n')}`,
    fileContext ? `Current file contents:\n${fileContext}` : '',
    safeError ? `Previous attempt failed with this sanitized error log. Fix the root cause:\n${safeError}` : '',
  ].filter(Boolean).join('\n\n');

  const output = await runAiWithBackoff(
    ai,
    model,
    {
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature: attempt > 1 ? 0.1 : 0.2,
      max_tokens: 4096,
    },
    { sleep },
  );

  return parseAiEditPlan(output);
}
