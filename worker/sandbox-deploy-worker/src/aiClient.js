// Workers AI helper for chunked step-by-step editing:
// - Primary model: `@cf/deepseek-ai/deepseek-v4.1-flash-1214` (`max_tokens: 4096`)
// - Fallback model: `@cf/google/gemma-4-26b-a4b-it` when output is empty/unparseable
// - Automatic retry/backoff on HTTP 429 / rate-limit responses
// - Strips `<think>...</think>` blocks and markdown fences before JSON parsing
// - Strongly prefers compact single-file `patch` replacements over full `write`
import {
  DEFAULT_AI_MODEL,
  assertSafeEdits,
  hasWranglerSecretValue,
  isProtectedPath,
  normalizeRepoPath,
  redactSecrets,
} from './guards.js';

export const FALLBACK_AI_MODEL = '@cf/google/gemma-4-26b-a4b-it';
export const MAX_PLAN_STEPS = 8;
export const AI_MAX_TOKENS = 4096;
export const MAX_PATCH_REPLACEMENTS = 25;

const PROTECTED_PATHS_NOTE = [
  'src/components/my-section/AppsTab.jsx',
  'worker/rizon-email-worker/',
  'worker/email-routing-worker/',
  'worker/baileys-bridge-worker/',
  'worker/sandbox-deploy-worker/',
  'worker/migrations/',
  'mecopay-brand-logos/',
  'worker/middle-worker/src/clientTemplate.js',
  'worker/nocode-client-worker/src/index.js',
  '.github/workflows/',
  '.env*',
].join(', ');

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

export function extractAiText(rawOutput) {
  if (typeof rawOutput === 'string') return rawOutput;
  if (!rawOutput || typeof rawOutput !== 'object') return '';
  if (typeof rawOutput.response === 'string') return rawOutput.response;
  if (typeof rawOutput.result?.response === 'string') return rawOutput.result.response;
  if (typeof rawOutput.output_text === 'string') return rawOutput.output_text;
  if (typeof rawOutput.text === 'string') return rawOutput.text;

  const choiceContent = rawOutput.choices?.[0]?.message?.content;
  if (typeof choiceContent === 'string') return choiceContent;
  if (Array.isArray(choiceContent)) {
    return choiceContent.map((part) => (typeof part === 'string' ? part : String(part?.text || ''))).join('');
  }
  if (Array.isArray(rawOutput.content)) {
    return rawOutput.content.map((part) => (typeof part === 'string' ? part : String(part?.text || ''))).join('');
  }
  return '';
}

export function stripThinkAndFences(rawText) {
  let cleaned = String(rawText || '').replace(/<think>[\s\S]*?<\/think>/gi, '');
  // If an unclosed <think> block appears with no closing tag, drop it cleanly.
  const danglingThink = cleaned.search(/<think>/i);
  if (danglingThink !== -1) {
    cleaned = cleaned.slice(0, danglingThink);
  }
  const trimmed = cleaned.trim();
  if (!trimmed) return '';
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return fenceMatch ? fenceMatch[1].trim() : trimmed;
}

export function extractJsonObject(rawOutput) {
  const rawText = extractAiText(rawOutput);
  const candidate = stripThinkAndFences(rawText);
  if (!candidate) {
    return { ok: false, error: 'empty_ai_response', message: 'Workers AI returned an empty response.' };
  }
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) {
    return { ok: false, error: 'invalid_ai_json', message: 'Workers AI did not return a JSON object.' };
  }
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'invalid_ai_json', message: 'Workers AI JSON root must be an object.' };
    }
    return { ok: true, data: parsed };
  } catch {
    return { ok: false, error: 'invalid_ai_json', message: 'Workers AI JSON could not be parsed.' };
  }
}

export async function runAiWithFallback(
  ai,
  {
    primaryModel = DEFAULT_AI_MODEL,
    fallbackModel = FALLBACK_AI_MODEL,
    input,
    parse,
    sleep,
  },
) {
  const chosenPrimary = primaryModel || DEFAULT_AI_MODEL;
  const primaryOut = await runAiWithBackoff(ai, chosenPrimary, input, { sleep });
  const primaryParsed = parse(primaryOut);
  if (primaryParsed.ok) {
    return { ...primaryParsed, modelUsed: chosenPrimary, usedFallback: false };
  }
  const shouldFallback = (
    (primaryParsed.error === 'empty_ai_response' || primaryParsed.error === 'invalid_ai_json')
    && fallbackModel
    && fallbackModel !== chosenPrimary
  );
  if (!shouldFallback) {
    return { ...primaryParsed, modelUsed: chosenPrimary, usedFallback: false };
  }
  const fallbackOut = await runAiWithBackoff(ai, fallbackModel, input, { sleep });
  const fallbackParsed = parse(fallbackOut);
  return { ...fallbackParsed, modelUsed: fallbackModel, usedFallback: true };
}

export function parseEditPlanSteps(rawOutput, { maxSteps = MAX_PLAN_STEPS } = {}) {
  const extracted = extractJsonObject(rawOutput);
  if (!extracted.ok) return extracted;
  const parsed = extracted.data;
  const rawSteps = Array.isArray(parsed.steps) ? parsed.steps : [];
  if (rawSteps.length === 0) {
    return { ok: false, error: 'invalid_ai_json', message: 'Workers AI plan did not include any steps.' };
  }

  // Validate ALL proposed steps for protected paths before capping so no
  // protected path can hide past the cap.
  const validated = [];
  for (const item of rawSteps) {
    const normPath = normalizeRepoPath(item?.path);
    if (!normPath) {
      return { ok: false, error: 'invalid_path', message: `Invalid planned file path: ${String(item?.path || '')}` };
    }
    if (isProtectedPath(normPath)) {
      return {
        ok: false,
        error: 'protected_path_blocked',
        message: `Blocked protected path in plan: ${normPath}`,
      };
    }
    const modeRaw = String(item?.mode || 'patch').trim().toLowerCase();
    const mode = modeRaw === 'write' ? 'write' : 'patch';
    const goal = String(item?.goal || '').trim().slice(0, 240) || `Update ${normPath}`;
    validated.push({ path: normPath, mode, goal });
  }

  const cap = Math.min(Math.max(Number(maxSteps) || MAX_PLAN_STEPS, 1), MAX_PLAN_STEPS);
  const steps = validated.slice(0, cap).map((step, index) => ({
    id: index + 1,
    path: step.path,
    mode: step.mode,
    goal: step.goal,
  }));
  const summary = String(parsed.summary || '').trim().slice(0, 240);
  return { ok: true, summary, steps };
}

export function applyFileReplacements(sourceText, replacements = []) {
  if (typeof sourceText !== 'string') {
    return { ok: false, error: 'invalid_source', message: 'Target file content must be a string.' };
  }
  if (!Array.isArray(replacements) || replacements.length === 0) {
    return { ok: false, error: 'no_replacements', message: 'Patch did not include any replacements.' };
  }
  if (replacements.length > MAX_PATCH_REPLACEMENTS) {
    return { ok: false, error: 'too_many_replacements', message: `Patch cannot exceed ${MAX_PATCH_REPLACEMENTS} replacements.` };
  }
  let next = sourceText;
  let appliedCount = 0;
  for (let i = 0; i < replacements.length; i += 1) {
    const hunk = replacements[i];
    const find = typeof hunk?.find === 'string' ? hunk.find : '';
    const replace = typeof hunk?.replace === 'string' ? hunk.replace : null;
    if (!find || replace === null) {
      return { ok: false, error: 'invalid_replacement', message: `Replacement #${i + 1} requires non-empty "find" and string "replace".` };
    }
    const idx = next.indexOf(find);
    if (idx === -1) {
      return {
        ok: false,
        error: 'patch_target_not_found',
        message: `Replacement #${i + 1} snippet was not found in the target file.`,
      };
    }
    // Use slice concatenation so `$` sequences inside `replace` are kept verbatim.
    next = next.slice(0, idx) + replace + next.slice(idx + find.length);
    appliedCount += 1;
  }
  return { ok: true, content: next, appliedCount };
}

export function parseSingleFileEdit(rawOutput, targetPath) {
  const normTarget = normalizeRepoPath(targetPath);
  if (!normTarget) {
    return { ok: false, error: 'invalid_path', message: `Invalid target path: ${String(targetPath || '')}` };
  }
  if (isProtectedPath(normTarget)) {
    return {
      ok: false,
      error: 'protected_path_blocked',
      message: `Blocked modification of protected path: ${normTarget}`,
    };
  }

  const extracted = extractJsonObject(rawOutput);
  if (!extracted.ok) return extracted;
  const parsed = extracted.data;

  // If the AI specifies a path, ensure it cannot redirect onto a protected path.
  if (parsed.path !== undefined) {
    const proposedPath = normalizeRepoPath(parsed.path);
    if (!proposedPath) {
      return { ok: false, error: 'invalid_path', message: `Invalid edit path: ${String(parsed.path || '')}` };
    }
    if (isProtectedPath(proposedPath)) {
      return {
        ok: false,
        error: 'protected_path_blocked',
        message: `Blocked modification of protected path: ${proposedPath}`,
      };
    }
  }

  const summary = String(parsed.summary || '').trim().slice(0, 240);

  // Preferred compact patch format.
  if (Array.isArray(parsed.replacements) && (parsed.mode === 'patch' || parsed.mode === undefined)) {
    if (parsed.replacements.length === 0) {
      return { ok: false, error: 'invalid_ai_json', message: 'Patch mode returned an empty replacements array.' };
    }
    if (parsed.replacements.length > MAX_PATCH_REPLACEMENTS) {
      return { ok: false, error: 'too_many_replacements', message: `Patch cannot exceed ${MAX_PATCH_REPLACEMENTS} replacements.` };
    }
    const replacements = [];
    for (let i = 0; i < parsed.replacements.length; i += 1) {
      const hunk = parsed.replacements[i];
      const find = typeof hunk?.find === 'string' ? hunk.find : '';
      const replace = typeof hunk?.replace === 'string' ? hunk.replace : null;
      if (!find || replace === null) {
        return {
          ok: false,
          error: 'invalid_ai_json',
          message: `Replacement #${i + 1} requires non-empty "find" and string "replace".`,
        };
      }
      if (hasWranglerSecretValue(normTarget, replace)) {
        return {
          ok: false,
          error: 'secret_in_wrangler_toml',
          message: `Blocked secret value inside ${normTarget}`,
        };
      }
      replacements.push({ find, replace });
    }
    return { ok: true, path: normTarget, mode: 'patch', summary, replacements };
  }

  // Full-file write format (or single-element legacy `edits` wrapper).
  let content = null;
  if (typeof parsed.content === 'string') {
    content = parsed.content;
  } else if (Array.isArray(parsed.edits) && parsed.edits.length === 1 && typeof parsed.edits[0]?.content === 'string') {
    const legacyPath = normalizeRepoPath(parsed.edits[0]?.path || normTarget);
    if (!legacyPath || isProtectedPath(legacyPath)) {
      return {
        ok: false,
        error: 'protected_path_blocked',
        message: `Blocked modification of protected path: ${legacyPath || String(parsed.edits[0]?.path || '')}`,
      };
    }
    content = parsed.edits[0].content;
  }

  if (content === null) {
    return { ok: false, error: 'invalid_ai_json', message: 'Workers AI did not return patch replacements or file content.' };
  }
  if (hasWranglerSecretValue(normTarget, content)) {
    return {
      ok: false,
      error: 'secret_in_wrangler_toml',
      message: `Blocked secret value inside ${normTarget}`,
    };
  }
  return { ok: true, path: normTarget, mode: 'write', summary, content };
}

export function extractImportedRelativePaths(sourceText, currentRelPath, fileTree = [], maxImports = 3) {
  const normCurrent = normalizeRepoPath(currentRelPath);
  if (!normCurrent || !sourceText) return [];
  const available = new Set(
    (Array.isArray(fileTree) ? fileTree : [])
      .map((p) => normalizeRepoPath(p))
      .filter((p) => p && !isProtectedPath(p)),
  );
  const parts = normCurrent.split('/');
  parts.pop();
  const baseDir = parts.join('/');

  const re = /(?:import\s+[\s\S]*?from\s+|require\s*\(\s*|import\s*\(\s*)['"](\.\.?\/[^'"]+)['"]/g;
  const results = [];
  const seen = new Set([normCurrent]);
  const exts = ['', '.js', '.mjs', '.jsx', '.ts', '.tsx', '.json', '/index.js', '/index.mjs', '/index.jsx', '/index.ts', '/index.tsx'];

  let match;
  while ((match = re.exec(sourceText)) !== null && results.length < maxImports) {
    const rawRel = match[1];
    const joined = baseDir ? `${baseDir}/${rawRel}` : rawRel;
    // Resolve `..` and `.` safely without node:path so Workers & tests share it.
    const stack = [];
    for (const seg of joined.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') stack.pop();
      else stack.push(seg);
    }
    const base = stack.join('/');
    for (const ext of exts) {
      const candidate = normalizeRepoPath(`${base}${ext}`);
      if (!candidate || seen.has(candidate) || isProtectedPath(candidate)) continue;
      if (available.has(candidate)) {
        seen.add(candidate);
        results.push(candidate);
        break;
      }
    }
  }
  return results;
}

export async function generateEditPlan({
  ai,
  model = DEFAULT_AI_MODEL,
  fallbackModel = FALLBACK_AI_MODEL,
  prompt,
  fileTree = [],
  errorLog = '',
  secretsToRedact = [],
  sleep,
}) {
  const safeTree = (Array.isArray(fileTree) ? fileTree : [])
    .filter((p) => !isProtectedPath(p))
    .slice(0, 200);
  const safeError = redactSecrets(errorLog, secretsToRedact).slice(-2500);

  const system = [
    'You are a senior software engineer planning minimal, safe repository edits.',
    'Return ONLY a single valid JSON object (no markdown, no explanation) with shape:',
    '{"summary":"short plan summary","steps":[{"id":1,"path":"relative/path","mode":"patch","goal":"specific single-file edit goal"}]}',
    `Plan at most ${MAX_PLAN_STEPS} ordered file steps. Prefer "mode":"patch" for existing files and "mode":"write" only for new files.`,
    `Never include protected paths: ${PROTECTED_PATHS_NOTE}.`,
    'Never include API keys, tokens, or secrets in any plan or file.',
  ].join(' ');

  const user = [
    `Task:\n${redactSecrets(prompt, secretsToRedact)}`,
    `Editable repository files (subset):\n${safeTree.join('\n')}`,
    safeError ? `Sanitized error log to fix:\n${safeError}` : '',
  ].filter(Boolean).join('\n\n');

  return runAiWithFallback(ai, {
    primaryModel: model,
    fallbackModel,
    input: {
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature: 0.1,
      max_tokens: AI_MAX_TOKENS,
    },
    parse: (out) => parseEditPlanSteps(out, { maxSteps: MAX_PLAN_STEPS }),
    sleep,
  });
}

export async function generateSingleFileEdit({
  ai,
  model = DEFAULT_AI_MODEL,
  fallbackModel = FALLBACK_AI_MODEL,
  prompt,
  step,
  fileTree = [],
  fileContent = '',
  relatedFiles = [],
  errorLog = '',
  attempt = 1,
  secretsToRedact = [],
  sleep,
}) {
  const normTarget = normalizeRepoPath(step?.path);
  if (!normTarget || isProtectedPath(normTarget)) {
    return {
      ok: false,
      error: 'protected_path_blocked',
      message: `Blocked modification of protected path: ${normTarget || String(step?.path || '')}`,
    };
  }
  const safeError = redactSecrets(errorLog, secretsToRedact).slice(-3500);
  const relatedContext = (Array.isArray(relatedFiles) ? relatedFiles : [])
    .slice(0, 3)
    .map((f) => `--- IMPORTED CONTEXT: ${f.path} ---\n${String(f.content || '').slice(0, 1800)}`)
    .join('\n\n');

  const isExisting = typeof fileContent === 'string' && fileContent.length > 0;
  const system = [
    'You are a senior engineer editing ONE file only.',
    'Return ONLY a single valid JSON object (no markdown fences, no commentary).',
    isExisting
      ? 'Strongly prefer compact patch format: {"mode":"patch","summary":"short note","replacements":[{"find":"exact existing snippet","replace":"new snippet"}]}. Every "find" string must match the target file verbatim.'
      : 'This file is new or empty; return {"mode":"write","summary":"short note","content":"full file content"}.',
    'Only use {"mode":"write","summary":"...","content":"..."} on an existing file if a targeted patch cannot express the change.',
    `Never touch protected paths: ${PROTECTED_PATHS_NOTE}.`,
    'Never include API keys, tokens, or secrets.',
  ].join(' ');

  const user = [
    `Attempt: ${attempt}`,
    `Overall task:\n${redactSecrets(prompt, secretsToRedact)}`,
    `Target file: ${normTarget}\nPreferred mode: ${step?.mode || 'patch'}\nStep goal: ${step?.goal || 'Apply required edit'}`,
    isExisting
      ? `Current content of ${normTarget}:\n${fileContent.slice(0, 24000)}`
      : `${normTarget} does not exist yet (or is empty).`,
    relatedContext ? `Directly imported context snippets:\n${relatedContext}` : '',
    safeError ? `Previous error trace (fix root cause in ${normTarget}):\n${safeError}` : '',
    `Repository file hints:\n${(Array.isArray(fileTree) ? fileTree : []).filter((p) => !isProtectedPath(p)).slice(0, 60).join('\n')}`,
  ].filter(Boolean).join('\n\n');

  return runAiWithFallback(ai, {
    primaryModel: model,
    fallbackModel,
    input: {
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature: attempt > 1 ? 0.1 : 0.15,
      max_tokens: AI_MAX_TOKENS,
    },
    parse: (out) => parseSingleFileEdit(out, normTarget),
    sleep,
  });
}

export async function generateFixTarget({
  ai,
  model = DEFAULT_AI_MODEL,
  fallbackModel = FALLBACK_AI_MODEL,
  prompt,
  changedFiles = [],
  fileTree = [],
  errorLog = '',
  secretsToRedact = [],
  sleep,
}) {
  const safeChanged = (Array.isArray(changedFiles) ? changedFiles : []).filter((p) => !isProtectedPath(p));
  const safeError = redactSecrets(errorLog, secretsToRedact).slice(-3500);
  const safeTree = (Array.isArray(fileTree) ? fileTree : []).filter((p) => !isProtectedPath(p)).slice(0, 120);

  const system = [
    'You are debugging a build, test, or deploy failure.',
    'Choose the SINGLE most likely editable file to fix and return ONLY JSON:',
    '{"summary":"root cause","steps":[{"id":1,"path":"relative/path","mode":"patch","goal":"targeted fix"}]}',
    `Never choose protected paths: ${PROTECTED_PATHS_NOTE}.`,
  ].join(' ');

  const user = [
    `Original task:\n${redactSecrets(prompt, secretsToRedact)}`,
    safeChanged.length ? `Files already edited (prefer fixing one of these if related):\n${safeChanged.join('\n')}` : '',
    `Sanitized error trace:\n${safeError}`,
    `Editable repo files (subset):\n${safeTree.join('\n')}`,
  ].filter(Boolean).join('\n\n');

  return runAiWithFallback(ai, {
    primaryModel: model,
    fallbackModel,
    input: {
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature: 0.1,
      max_tokens: AI_MAX_TOKENS,
    },
    parse: (out) => parseEditPlanSteps(out, { maxSteps: 1 }),
    sleep,
  });
}

// Legacy multi-edit parser & generator retained for backward compatibility.
export function parseAiEditPlan(rawOutput) {
  const extracted = extractJsonObject(rawOutput);
  if (!extracted.ok) return extracted;
  const parsed = extracted.data;
  const summary = String(parsed.summary || '').trim().slice(0, 240);
  const checked = assertSafeEdits(parsed.edits);
  if (!checked.ok) return checked;
  return { ok: true, summary, edits: checked.edits };
}

export async function generateScopedEdits({
  ai,
  model = DEFAULT_AI_MODEL,
  fallbackModel = FALLBACK_AI_MODEL,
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
    `Never modify protected paths: ${PROTECTED_PATHS_NOTE}.`,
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

  return runAiWithFallback(ai, {
    primaryModel: model,
    fallbackModel,
    input: {
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature: attempt > 1 ? 0.1 : 0.2,
      max_tokens: AI_MAX_TOKENS,
    },
    parse: parseAiEditPlan,
    sleep,
  });
}
