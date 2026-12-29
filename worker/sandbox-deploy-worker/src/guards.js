// Pure security, validation, redaction, protected-path, and auth guards for
// `sandbox-deploy-worker`. Zero `cloudflare:workers` imports so unit tests run
// directly under `node --test`.

export const DEFAULT_AI_MODEL = '@cf/deepseek-ai/deepseek-v4.1-flash-1214';
export const MAX_ATTEMPTS = 3;
export const MAX_JOB_TIMEOUT_MS = 15 * 60 * 1000;
export const CONTAINER_SLEEP_AFTER = '10m';
export const MAX_LOG_LINES = 400;
export const MAX_LOG_LINE_LEN = 500;
export const MAX_HISTORY_ITEMS = 20;
export const SANDBOX_CSRF_HEADER = 'x-requested-with';

export const ALLOWED_PUSH_MODES = Object.freeze(['main', 'branch']);
export const ALLOWED_DEPLOY_MODES = Object.freeze(['direct_and_push', 'push_only']);

// Hard-blocked files and directory prefixes: neither AI edits nor direct deploys
// may touch or deploy any of these paths.
export const PROTECTED_EXACT_PATHS = Object.freeze([
  'src/components/my-section/AppsTab.jsx',
  'worker/middle-worker/src/clientTemplate.js',
  'worker/nocode-client-worker/src/index.js',
]);

export const PROTECTED_PREFIXES = Object.freeze([
  'worker/rizon-email-worker/',
  'worker/email-routing-worker/',
  'worker/baileys-bridge-worker/',
  'worker/sandbox-deploy-worker/',
  'worker/migrations/',
  'mecopay-brand-logos/',
  '.github/workflows/',
]);

export const PROTECTED_WORKER_DIRS = Object.freeze([
  'worker/rizon-email-worker',
  'worker/email-routing-worker',
  'worker/baileys-bridge-worker',
  'worker/sandbox-deploy-worker',
  'worker/migrations',
]);

const REPO_URL_RE = /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})(?:\.git)?\/?$/;
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,99}$/;
const PAGES_PROJECT_RE = /^[a-z0-9][a-z0-9-]{0,56}[a-z0-9]?$/;
const CF_ACCOUNT_ID_RE = /^[a-f0-9]{32}$/i;
const WORKER_DIR_RE = /^worker\/[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/;

const WRANGLER_SECRET_VALUE_RE = /^\s*(?:GH_TOKEN|DEFAULT_CF_TOKEN|CLOUDFLARE_API_TOKEN|API_KEY|SECRET|PASSWORD|PRIVATE_KEY|TOKEN|JWT_SECRET|HMAC_SECRET)\s*=\s*["']?[^\s"']{6,}["']?/gim;

export function normalizeRepoPath(input) {
  const raw = String(input || '').replace(/\\/g, '/').trim();
  if (!raw || raw.startsWith('/') || /^[A-Za-z]:/.test(raw) || raw.includes('\0')) return '';
  const cleaned = raw.replace(/^\.\/+/, '').replace(/\/+/g, '/');
  const segments = cleaned.split('/');
  if (segments.some((seg) => seg === '..' || seg === '.' || seg === '')) return '';
  return segments.join('/');
}

export function isProtectedPath(input) {
  const normalized = normalizeRepoPath(input);
  if (!normalized) return true; // Invalid / traversal / absolute paths fail closed.
  const lower = normalized.toLowerCase();
  const base = lower.split('/').pop() || '';
  if (base === '.env' || base.startsWith('.env.')) return true;
  if (lower.startsWith('.git/')) return true;
  if (PROTECTED_EXACT_PATHS.some((p) => lower === p.toLowerCase())) return true;
  if (PROTECTED_PREFIXES.some((prefix) => {
    const p = prefix.toLowerCase();
    return lower.startsWith(p) || lower === p.slice(0, -1);
  })) return true;
  return false;
}

export function hasWranglerSecretValue(path, content) {
  const normalized = normalizeRepoPath(path);
  if (!normalized.toLowerCase().endsWith('wrangler.toml')) return false;
  WRANGLER_SECRET_VALUE_RE.lastIndex = 0;
  return WRANGLER_SECRET_VALUE_RE.test(String(content || ''));
}

export function assertSafeEdits(edits = []) {
  if (!Array.isArray(edits) || edits.length === 0) {
    return { ok: false, error: 'no_edits', message: 'No file edits were proposed.' };
  }
  if (edits.length > 25) {
    return { ok: false, error: 'too_many_edits', message: 'A single job cannot edit more than 25 files.' };
  }
  const normalized = [];
  for (const edit of edits) {
    const path = normalizeRepoPath(edit?.path);
    if (!path) {
      return { ok: false, error: 'invalid_path', message: `Invalid file path: ${String(edit?.path || '')}` };
    }
    if (isProtectedPath(path)) {
      return {
        ok: false,
        error: 'protected_path_blocked',
        message: `Blocked modification of protected path: ${path}`,
      };
    }
    const content = typeof edit?.content === 'string' ? edit.content : null;
    if (content === null) {
      return { ok: false, error: 'invalid_edit_content', message: `Missing content for ${path}` };
    }
    if (hasWranglerSecretValue(path, content)) {
      return {
        ok: false,
        error: 'secret_in_wrangler_toml',
        message: `Blocked secret value inside ${path}`,
      };
    }
    normalized.push({ path, content });
  }
  return { ok: true, edits: normalized };
}

export function isProtectedWorkerDir(dir) {
  const cleaned = String(dir || '').replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '');
  const lower = cleaned.toLowerCase();
  if (!WORKER_DIR_RE.test(cleaned)) return true;
  return PROTECTED_WORKER_DIRS.some((p) => lower === p.toLowerCase());
}

export function validateDeployTargets({ changedFiles = [], workerDirsWithWrangler = [], pagesProject = '' } = {}) {
  const available = new Set(
    (Array.isArray(workerDirsWithWrangler) ? workerDirsWithWrangler : [])
      .map((d) => String(d || '').replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '')),
  );
  const changedWorkerDirs = new Set();
  let frontendChanged = false;

  for (const file of Array.isArray(changedFiles) ? changedFiles : []) {
    const normalized = normalizeRepoPath(file);
    if (!normalized) continue;
    if (isProtectedPath(normalized)) {
      return {
        ok: false,
        error: 'protected_path_blocked',
        message: `Refusing to deploy changes touching protected path: ${normalized}`,
      };
    }
    if (normalized.startsWith('worker/')) {
      const parts = normalized.split('/');
      if (parts.length >= 2) {
        const dir = `worker/${parts[1]}`;
        if (isProtectedWorkerDir(dir)) {
          return {
            ok: false,
            error: 'protected_worker_blocked',
            message: `Refusing to deploy protected worker: ${dir}`,
          };
        }
        if (available.has(dir)) changedWorkerDirs.add(dir);
      }
    } else if (
      normalized.startsWith('src/')
      || normalized.startsWith('public/')
      || normalized === 'index.html'
      || normalized === 'package.json'
    ) {
      frontendChanged = true;
    }
  }

  let validatedPages = '';
  if (pagesProject) {
    const check = validatePagesProject(pagesProject);
    if (!check.ok) return check;
    validatedPages = check.value;
  }

  return {
    ok: true,
    workerDirs: [...changedWorkerDirs].sort(),
    deployFrontend: Boolean(frontendChanged && validatedPages),
    pagesProject: validatedPages,
  };
}

export function validateRepoUrl(rawUrl) {
  const value = String(rawUrl || '').trim();
  const match = value.match(REPO_URL_RE);
  if (!match) {
    return {
      ok: false,
      error: 'invalid_repo_url',
      message: 'Repo URL must match https://github.com/<owner>/<repo>.',
    };
  }
  const owner = match[1];
  const repo = match[2].replace(/\.git$/i, '');
  if (!repo || repo === '.' || repo === '..' || repo.includes('..')) {
    return { ok: false, error: 'invalid_repo_url', message: 'Invalid repository name.' };
  }
  return {
    ok: true,
    owner,
    repo,
    value: `https://github.com/${owner}/${repo}.git`,
    displayUrl: `https://github.com/${owner}/${repo}`,
  };
}

export function validateBranchName(rawBranch, field = 'branch') {
  const value = String(rawBranch || '').trim();
  if (!value || !BRANCH_RE.test(value) || value.includes('..') || value.startsWith('-') || value.endsWith('/') || value.endsWith('.lock') || value.includes('//')) {
    return {
      ok: false,
      error: `invalid_${field}`,
      message: `Invalid ${field} name.`,
    };
  }
  return { ok: true, value };
}

export function validatePagesProject(rawName) {
  const value = String(rawName || '').trim().toLowerCase();
  if (!value) return { ok: true, value: '' };
  if (!PAGES_PROJECT_RE.test(value) || value.includes('--')) {
    return {
      ok: false,
      error: 'invalid_pages_project',
      message: 'Pages project name must be lowercase letters, digits, or single hyphens.',
    };
  }
  return { ok: true, value };
}

export function buildTargetBranch({ jobId, pushMode = 'branch', targetBranch = '' } = {}) {
  if (pushMode === 'main') return 'main';
  if (targetBranch) {
    const check = validateBranchName(targetBranch, 'target_branch');
    if (check.ok) return check.value;
  }
  const safeId = String(jobId || 'job').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'job';
  return `sandbox/${safeId}`;
}

export function buildCommitMessage({ prompt = '', jobId = '', skipCi = true } = {}) {
  const summary = String(prompt || 'Autonomous sandbox update')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 72);
  const tag = jobId ? ` (${String(jobId).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 16)})` : '';
  const base = `chore(sandbox): ${summary}${tag}`;
  return skipCi === false ? base : `${base} [skip ci]`;
}

export function canRetryAttempt(attempt, maxAttempts = MAX_ATTEMPTS) {
  const current = Number(attempt) || 0;
  const limit = Math.min(Math.max(Number(maxAttempts) || MAX_ATTEMPTS, 1), MAX_ATTEMPTS);
  return current < limit;
}

export function redactSecrets(input, extraSecrets = []) {
  let out = String(input ?? '');
  if (!out) return '';

  // Exact caller-provided secret strings first (e.g. secondary CF token, GH_TOKEN, DEFAULT_CF_TOKEN).
  for (const secret of Array.isArray(extraSecrets) ? extraSecrets : []) {
    const s = String(secret || '').trim();
    if (s.length >= 6) {
      out = out.split(s).join('[REDACTED]');
    }
  }

  return out
    .replace(/\bghp_[A-Za-z0-9_]{10,}\b/g, '[REDACTED_GH_TOKEN]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{10,}\b/g, '[REDACTED_GH_TOKEN]')
    .replace(/\bgho_[A-Za-z0-9_]{10,}\b/g, '[REDACTED_GH_TOKEN]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/x-access-token:[^@\s"']+/gi, 'x-access-token:[REDACTED]')
    .replace(/(CLOUDFLARE_API_TOKEN|DEFAULT_CF_TOKEN|GH_TOKEN|GITHUB_TOKEN)\s*[:=]\s*["']?[^\s"'&;,]+["']?/gi, '$1=[REDACTED]')
    .replace(/(https?:\/\/)[^/@\s]+:[^/@\s]+@/gi, '$1[REDACTED]@')
    .replace(/Authorization:\s*(?:Basic|token|Bearer)\s+[^\r\n"']+/gi, 'Authorization: [REDACTED]');
}

export function sanitizeLogLine(line, extraSecrets = []) {
  return redactSecrets(line, extraSecrets).replace(/[\r\n]+/g, ' ').slice(0, MAX_LOG_LINE_LEN);
}

export function validateJobInput(body = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'invalid_json', message: 'Send a valid JSON object.' };
  }
  const repo = validateRepoUrl(body.repoUrl);
  if (!repo.ok) return repo;

  const baseBranch = validateBranchName(body.baseBranch || 'main', 'base_branch');
  if (!baseBranch.ok) return baseBranch;

  const pushMode = String(body.pushMode || 'branch').trim().toLowerCase();
  if (!ALLOWED_PUSH_MODES.includes(pushMode)) {
    return { ok: false, error: 'invalid_push_mode', message: 'pushMode must be "main" or "branch".' };
  }

  const deployMode = String(body.deployMode || 'direct_and_push').trim().toLowerCase();
  if (!ALLOWED_DEPLOY_MODES.includes(deployMode)) {
    return { ok: false, error: 'invalid_deploy_mode', message: 'deployMode must be "direct_and_push" or "push_only".' };
  }

  const pages = validatePagesProject(body.pagesProject || '');
  if (!pages.ok) return pages;

  const prompt = String(body.prompt || '').trim();
  if (prompt.length < 5 || prompt.length > 4000) {
    return { ok: false, error: 'invalid_prompt', message: 'Prompt must be between 5 and 4000 characters.' };
  }

  let targetBranchRaw = String(body.targetBranch || '').trim();
  if (pushMode === 'branch' && targetBranchRaw) {
    const check = validateBranchName(targetBranchRaw, 'target_branch');
    if (!check.ok) return check;
    targetBranchRaw = check.value;
  }

  const secondaryCfToken = String(body.secondaryCfToken || '').trim();
  const secondaryAccountId = String(body.secondaryAccountId || '').trim();
  if ((secondaryCfToken && !secondaryAccountId) || (!secondaryCfToken && secondaryAccountId)) {
    return {
      ok: false,
      error: 'incomplete_secondary_credentials',
      message: 'Provide both Secondary Cloudflare API Token and Secondary Account ID, or leave both empty.',
    };
  }
  if (secondaryAccountId && !CF_ACCOUNT_ID_RE.test(secondaryAccountId)) {
    return {
      ok: false,
      error: 'invalid_secondary_account_id',
      message: 'Secondary Account ID must be a 32-character hexadecimal Cloudflare Account ID.',
    };
  }

  return {
    ok: true,
    job: {
      repoUrl: repo.value,
      repoDisplayUrl: repo.displayUrl,
      owner: repo.owner,
      repo: repo.repo,
      baseBranch: baseBranch.value,
      targetBranch: targetBranchRaw,
      pushMode,
      deployMode,
      pagesProject: pages.value,
      skipCi: body.skipCi !== false,
      prompt,
    },
    // Held strictly in memory for this single running job — NEVER persisted.
    ephemeralCredentials: secondaryCfToken && secondaryAccountId
      ? { cfToken: secondaryCfToken, accountId: secondaryAccountId, isSecondary: true }
      : null,
  };
}

// Strips any sensitive credential keys before persisting job metadata in DO storage,
// Workflow params, or returning responses.
export function extractSecretlessJobParams(job = {}) {
  return {
    id: String(job.id || ''),
    repoUrl: String(job.repoUrl || ''),
    repoDisplayUrl: String(job.repoDisplayUrl || ''),
    owner: String(job.owner || ''),
    repo: String(job.repo || ''),
    baseBranch: String(job.baseBranch || 'main'),
    targetBranch: String(job.targetBranch || ''),
    pushMode: ALLOWED_PUSH_MODES.includes(job.pushMode) ? job.pushMode : 'branch',
    deployMode: ALLOWED_DEPLOY_MODES.includes(job.deployMode) ? job.deployMode : 'direct_and_push',
    pagesProject: String(job.pagesProject || ''),
    skipCi: job.skipCi !== false,
    prompt: redactSecrets(job.prompt || '').slice(0, 4000),
    usedSecondaryAccount: Boolean(job.usedSecondaryAccount),
  };
}

export function allowedOrigins(env) {
  return String(env?.ALLOWED_ORIGINS || 'https://socialagent.site,https://www.socialagent.site')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function checkCsrf(request, env) {
  const origin = request.headers.get('origin') || '';
  if (origin && !allowedOrigins(env).includes(origin)) {
    return jsonError(403, 'csrf_origin_rejected', 'Origin is not allowed.');
  }
  const custom = (request.headers.get(SANDBOX_CSRF_HEADER) || '').trim();
  if (!custom) {
    return jsonError(403, 'csrf_header_missing', 'State-changing requests require x-requested-with.');
  }
  return null;
}

export function jsonResponse(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extra,
    },
  });
}

export function jsonError(status, error, message, extra = {}) {
  return jsonResponse({ ok: false, error, message, ...extra }, status);
}

// Fail-closed Super Admin gate:
//  1) Verifies the session cookie/Bearer token via AUTH_WORKER (`/api/auth/me`).
//  2) Verifies `role === 'super_admin' && status === 'active' && !revoked` via ACCESS_WORKER (`/api/access/me`).
//  3) Enforces `x-requested-with` CSRF header on state-changing requests.
export async function requireSuperAdmin(request, env, { write = false } = {}) {
  if (write) {
    const csrf = checkCsrf(request, env);
    if (csrf) return { ok: false, response: csrf };
  }

  const authWorker = env?.AUTH_WORKER;
  const accessWorker = env?.ACCESS_WORKER;
  if (!authWorker || typeof authWorker.fetch !== 'function') {
    return { ok: false, response: jsonError(503, 'auth_worker_unavailable', 'Authentication service unavailable.') };
  }
  if (!accessWorker || typeof accessWorker.fetch !== 'function') {
    return { ok: false, response: jsonError(503, 'access_worker_unavailable', 'Access service unavailable.') };
  }

  const forwarded = new Headers({ accept: 'application/json' });
  const authorization = request.headers.get('authorization');
  if (authorization) forwarded.set('authorization', authorization);
  const cookie = request.headers.get('cookie');
  if (cookie) forwarded.set('cookie', cookie);
  if (!authorization && !cookie) {
    return { ok: false, response: jsonError(401, 'unauthorized', 'Sign in as a Super Admin first.') };
  }

  try {
    const authRes = await authWorker.fetch(new Request('https://authworker/api/auth/me', { headers: forwarded }));
    if (authRes.status === 401 || authRes.status === 403) {
      return { ok: false, response: jsonError(401, 'unauthorized', 'Your session is invalid or expired.') };
    }
    if (!authRes.ok) {
      return { ok: false, response: jsonError(503, 'auth_check_failed', 'Could not verify session.') };
    }
    const authData = await authRes.json().catch(() => null);
    if (!authData || (!authData.email && !authData.user?.email)) {
      return { ok: false, response: jsonError(401, 'unauthorized', 'Session did not include a verified user.') };
    }

    const accessRes = await accessWorker.fetch(new Request('https://accessmaintainworker/api/access/me', { headers: forwarded }));
    if (accessRes.status === 401) {
      return { ok: false, response: jsonError(401, 'unauthorized', 'Your session is not valid.') };
    }
    if (!accessRes.ok) {
      return { ok: false, response: jsonError(403, 'forbidden', 'Access denied.') };
    }
    const accessData = await accessRes.json().catch(() => null);
    const roleObj = accessData?.role;
    const isActiveSuperAdmin = accessData?.ok === true
      && accessData?.revoked !== true
      && roleObj?.role === 'super_admin'
      && roleObj?.status === 'active';

    if (!isActiveSuperAdmin) {
      return { ok: false, response: jsonError(403, 'super_admin_required', 'Active Super Admin role required.') };
    }

    return {
      ok: true,
      email: String(accessData.email || authData.email || authData.user?.email || '').trim().toLowerCase(),
    };
  } catch {
    return { ok: false, response: jsonError(503, 'auth_check_failed', 'Could not complete authorization check.') };
  }
}
