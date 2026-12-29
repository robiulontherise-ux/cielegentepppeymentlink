// Autonomous Super Admin AI Sandbox & Direct-Deploy Worker.
//
// Security invariants:
// - workers_dev = false; reachable only via socialagent.site/api/sandbox*.
// - Every /api/sandbox/* route verifies session via AUTH_WORKER and active
//   `super_admin` role via ACCESS_WORKER (fail-closed 401/403).
// - State-changing routes enforce `x-requested-with` CSRF header and Origin.
// - Optional secondary Cloudflare credentials are held strictly in memory on
//   SandboxRunnerObject for the single running job — NEVER stored in DO storage,
//   Workflow params, KV, Neon, logs, or responses — and cleared immediately.
// - All logs and errors pass through redactSecrets() before buffering/return.

import { DurableObject, WorkflowEntrypoint } from 'cloudflare:workers';
import {
  DEFAULT_AI_MODEL,
  MAX_ATTEMPTS,
  MAX_HISTORY_ITEMS,
  MAX_JOB_TIMEOUT_MS,
  MAX_LOG_LINES,
  allowedOrigins,
  buildCommitMessage,
  buildTargetBranch,
  canRetryAttempt,
  extractSecretlessJobParams,
  isProtectedPath,
  jsonError,
  jsonResponse,
  requireSuperAdmin,
  sanitizeLogLine,
  validateDeployTargets,
  validateJobInput,
} from './guards.js';
import { generateScopedEdits } from './aiClient.js';

const RUNNER_NAME = 'singleton-sandbox-runner';
const CONTAINER_PORT = 8090;
const JOB_STATE_KEY = 'active_job';
const HISTORY_KEY = 'job_history';
const CONTAINER_TOKEN_HEADER = 'x-sandbox-token';

// Strictly in-memory map (NOT persisted to DO storage / SQLite / Workflow / KV).
// Lives only while a single job executes and is deleted in `finally` / cancel / alarm.
const ephemeralCredentialsByJob = new Map();

function corsHeaders(request, env) {
  const origin = request.headers.get('origin') || '';
  if (!origin || !allowedOrigins(env).includes(origin)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'authorization,content-type,x-requested-with',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    vary: 'Origin',
  };
}

function withCors(response, request, env) {
  const extra = corsHeaders(request, env);
  if (!Object.keys(extra).length) return response;
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  return new Response(response.body, { status: response.status, headers });
}

function generateId(prefix = 'job') {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${Date.now().toString(36)}_${hex}`;
}

function deriveControlToken() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function parseTimeoutMs(env) {
  const raw = Number(env?.SANDBOX_TIMEOUT_MS);
  if (Number.isFinite(raw) && raw >= 60_000 && raw <= MAX_JOB_TIMEOUT_MS) return raw;
  return MAX_JOB_TIMEOUT_MS;
}

function parseMaxAttempts(env) {
  const raw = Number(env?.SANDBOX_MAX_ATTEMPTS);
  if (Number.isFinite(raw) && raw >= 1 && raw <= MAX_ATTEMPTS) return Math.trunc(raw);
  return MAX_ATTEMPTS;
}

function clearEphemeralCredentials(jobId) {
  if (!jobId) {
    ephemeralCredentialsByJob.clear();
    return;
  }
  const entry = ephemeralCredentialsByJob.get(jobId);
  if (entry) {
    entry.cfToken = '';
    entry.accountId = '';
    ephemeralCredentialsByJob.delete(jobId);
  }
}

const CONTAINER_IDLE_MS = 10 * 60 * 1000;
const CONTAINER_READY_TIMEOUT_MS = 25_000;
const CONTAINER_READY_POLL_MS = 500;

const NON_TRANSIENT_CLONE_ERROR_RE = /could not resolve host|name or service not known|temporary failure in name resolution|repository not found|authentication failed|permission denied|invalid_repo_url|missing_gh_token|remote branch .* not found|not found in upstream/i;

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class SandboxRunnerObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.controlToken = deriveControlToken();
    this.envVars = {
      PORT: String(CONTAINER_PORT),
      SANDBOX_CONTROL_TOKEN: this.controlToken,
      SANDBOX_WORKSPACE: '/workspace',
    };
  }

  _getContainerTransport() {
    if (!this.ctx.container) return null;
    return this.ctx.container.getTcpPort
      ? this.ctx.container.getTcpPort(CONTAINER_PORT)
      : this.ctx.container;
  }

  async _ensureContainerStarted() {
    if (!this.ctx.container) return;
    if (this.ctx.container.running !== true) {
      try {
        this.ctx.container.start?.({ env: this.envVars, enableInternet: true });
      } catch {
        // Already starting/running or unavailable in unit tests.
      }
    }
    try {
      this.ctx.container.setInactivityTimeout?.(CONTAINER_IDLE_MS);
    } catch {
      // noop
    }
  }

  async _waitForContainerReady({ timeoutMs = CONTAINER_READY_TIMEOUT_MS } = {}) {
    await this._ensureContainerStarted();
    const transport = this._getContainerTransport();
    if (!transport || typeof transport.fetch !== 'function') {
      return { ok: false, status: 503, error: 'container_unavailable' };
    }

    const deadline = Date.now() + timeoutMs;
    let lastError = 'Container did not become ready on port 8090.';

    while (Date.now() < deadline) {
      // Re-issue start if container stopped mid-retry.
      await this._ensureContainerStarted();
      try {
        const res = await transport.fetch(new Request(`http://localhost:${CONTAINER_PORT}/health`, {
          method: 'GET',
          headers: { accept: 'application/json' },
        }));
        if (res.ok) return { ok: true };
        lastError = `Container health check returned HTTP ${res.status}.`;
      } catch (err) {
        lastError = err?.message || 'Container port 8090 not ready yet.';
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await sleepMs(Math.min(CONTAINER_READY_POLL_MS, remaining));
    }

    return { ok: false, status: 503, error: `Container startup timed out after ${Math.round(timeoutMs / 1000)}s: ${lastError}` };
  }

  async _destroyContainer() {
    if (!this.ctx.container) return;
    try {
      await this.ctx.container.destroy?.();
    } catch {
      // noop
    }
  }

  async _readState() {
    const active = (await this.ctx.storage.get(JOB_STATE_KEY)) || null;
    const history = (await this.ctx.storage.get(HISTORY_KEY)) || [];
    return { active, history: Array.isArray(history) ? history : [] };
  }

  async _saveActive(job) {
    if (!job) {
      await this.ctx.storage.delete(JOB_STATE_KEY);
    } else {
      await this.ctx.storage.put(JOB_STATE_KEY, job);
    }
  }

  async _appendHistory(job) {
    const { history } = await this._readState();
    const summary = {
      id: job.id,
      status: job.status,
      step: job.step,
      attempt: job.attempt,
      maxAttempts: job.maxAttempts,
      repoDisplayUrl: job.repoDisplayUrl,
      baseBranch: job.baseBranch,
      targetBranch: job.targetBranch,
      pushMode: job.pushMode,
      deployMode: job.deployMode,
      skipCi: job.skipCi,
      usedSecondaryAccount: Boolean(job.usedSecondaryAccount),
      requestedBy: job.requestedBy,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      error: job.error || '',
      commitSha: job.commitSha || '',
      deployedWorkers: Array.isArray(job.deployedWorkers) ? job.deployedWorkers : [],
      deployedFrontend: Boolean(job.deployedFrontend),
    };
    const next = [summary, ...history.filter((h) => h.id !== job.id)].slice(0, MAX_HISTORY_ITEMS);
    await this.ctx.storage.put(HISTORY_KEY, next);
  }

  async _appendLogs(jobId, lines = [], extraSecrets = []) {
    const { active } = await this._readState();
    if (!active || active.id !== jobId) return null;
    const secrets = [
      this.env?.GH_TOKEN,
      this.env?.DEFAULT_CF_TOKEN,
      this.controlToken,
      ...(Array.isArray(extraSecrets) ? extraSecrets : []),
    ].filter(Boolean);
    const ts = new Date().toISOString();
    const nextLines = [...(Array.isArray(active.logs) ? active.logs : [])];
    for (const raw of Array.isArray(lines) ? lines : [lines]) {
      const text = sanitizeLogLine(raw, secrets);
      if (!text) continue;
      nextLines.push({ ts, line: text });
    }
    active.logs = nextLines.slice(-MAX_LOG_LINES);
    active.updatedAt = ts;
    await this._saveActive(active);
    return active;
  }

  async _callContainer(path, payload = {}) {
    if (path !== '/cancel') {
      const ready = await this._waitForContainerReady();
      if (!ready.ok) {
        return { ok: false, status: ready.status || 503, data: { ok: false, error: ready.error } };
      }
    } else if (!this.ctx.container) {
      return { ok: false, status: 503, data: { ok: false, error: 'container_unavailable' } };
    }
    const targetUrl = `http://localhost:${CONTAINER_PORT}${path}`;
    const init = {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [CONTAINER_TOKEN_HEADER]: this.controlToken,
      },
      body: JSON.stringify(payload),
    };
    const transport = this._getContainerTransport();
    if (!transport || typeof transport.fetch !== 'function') {
      return { ok: false, status: 503, data: { ok: false, error: 'container_unavailable' } };
    }
    const res = await transport.fetch(new Request(targetUrl, init));
    const data = await res.json().catch(() => ({ ok: false, error: 'invalid_container_response' }));
    return { ok: res.ok && data?.ok !== false, status: res.status, data };
  }

  async alarm() {
    const { active } = await this._readState();
    if (active && (active.status === 'queued' || active.status === 'running')) {
      active.status = 'timed_out';
      active.step = 'timed_out';
      active.cancelRequested = true;
      active.error = 'Job exceeded maximum 15-minute execution timeout.';
      active.finishedAt = new Date().toISOString();
      active.updatedAt = active.finishedAt;
      await this._appendLogs(active.id, ['[timeout] Job reached 15-minute limit. Aborting without pushing.']);
      await this._appendHistory(active);
      await this._saveActive(active);
      clearEphemeralCredentials(active.id);
      await this._callContainer('/cancel', { jobId: active.id }).catch(() => {});
      await this._destroyContainer();
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();

    if (method === 'GET' && path === '/status') {
      const { active, history } = await this._readState();
      const running = Boolean(active && (active.status === 'queued' || active.status === 'running'));
      return jsonResponse({
        ok: true,
        locked: running,
        activeJob: active ? { ...active, logs: active.logs || [] } : null,
        history,
        maxAttempts: parseMaxAttempts(this.env),
        timeoutMs: parseTimeoutMs(this.env),
      });
    }

    if (method === 'POST' && path === '/start') {
      const body = await request.json().catch(() => null);
      if (!body || !body.job) return jsonError(400, 'invalid_json', 'Missing job payload.');
      const { active } = await this._readState();
      if (active && (active.status === 'queued' || active.status === 'running')) {
        return jsonError(409, 'sandbox_busy', `Another deploy job (${active.id}) is already running.`, {
          activeJobId: active.id,
        });
      }

      const jobId = generateId('sbx');
      const maxAttempts = parseMaxAttempts(this.env);
      const targetBranch = buildTargetBranch({
        jobId,
        pushMode: body.job.pushMode,
        targetBranch: body.job.targetBranch,
      });

      const secretless = extractSecretlessJobParams({
        ...body.job,
        id: jobId,
        targetBranch,
        usedSecondaryAccount: Boolean(body.ephemeralCredentials?.cfToken && body.ephemeralCredentials?.accountId),
      });

      // Strictly in-memory ONLY — never stored in DO storage or Workflow params.
      if (body.ephemeralCredentials?.cfToken && body.ephemeralCredentials?.accountId) {
        ephemeralCredentialsByJob.set(jobId, {
          cfToken: String(body.ephemeralCredentials.cfToken),
          accountId: String(body.ephemeralCredentials.accountId),
          isSecondary: true,
        });
      }

      const now = new Date().toISOString();
      const jobRecord = {
        ...secretless,
        status: 'queued',
        step: 'queued',
        attempt: 0,
        maxAttempts,
        cancelRequested: false,
        requestedBy: String(body.requestedBy || ''),
        startedAt: now,
        updatedAt: now,
        finishedAt: '',
        error: '',
        commitSha: '',
        deployedWorkers: [],
        deployedFrontend: false,
        logs: [{ ts: now, line: `[start] Job ${jobId} created (${secretless.deployMode}, branch=${targetBranch}, skipCi=${secretless.skipCi}).` }],
      };

      await this._saveActive(jobRecord);
      await this.ctx.storage.setAlarm(Date.now() + parseTimeoutMs(this.env));

      try {
        // Only secretless params are persisted into Cloudflare Workflows!
        await this.env.SANDBOX_WORKFLOW.create({
          id: jobId,
          params: { job: secretless },
        });
      } catch (err) {
        clearEphemeralCredentials(jobId);
        jobRecord.status = 'failed';
        jobRecord.step = 'workflow_start_failed';
        jobRecord.finishedAt = new Date().toISOString();
        jobRecord.error = sanitizeLogLine(err?.message || 'Failed to launch workflow.');
        await this._appendHistory(jobRecord);
        await this._saveActive(jobRecord);
        return jsonError(503, 'workflow_start_failed', jobRecord.error);
      }

      return jsonResponse({ ok: true, job: jobRecord }, 201);
    }

    if (method === 'POST' && path === '/cancel') {
      const body = await request.json().catch(() => ({}));
      const { active } = await this._readState();
      if (!active || (body.jobId && active.id !== body.jobId)) {
        return jsonError(404, 'job_not_found', 'No matching active job found.');
      }
      if (active.status !== 'queued' && active.status !== 'running') {
        return jsonResponse({ ok: true, job: active, alreadyFinished: true });
      }
      active.cancelRequested = true;
      active.status = 'cancelled';
      active.step = 'cancelled';
      active.error = 'Cancelled by Super Admin.';
      active.finishedAt = new Date().toISOString();
      active.updatedAt = active.finishedAt;
      await this._appendLogs(active.id, ['[cancel] Cancel requested by Super Admin. Terminating running processes.']);
      await this._appendHistory(active);
      await this._saveActive(active);
      clearEphemeralCredentials(active.id);
      await this._callContainer('/cancel', { jobId: active.id }).catch(() => {});
      await this._destroyContainer();
      return jsonResponse({ ok: true, job: active });
    }

    // Internal control endpoints called by SandboxDeployWorkflow only.
    if (method === 'POST' && path === '/internal/update') {
      const body = await request.json().catch(() => ({}));
      const { active } = await this._readState();
      if (!active || active.id !== body.jobId) return jsonError(404, 'job_not_found', 'Job not active.');
      if (active.cancelRequested) return jsonResponse({ ok: true, cancelled: true, job: active });
      if (body.status) active.status = String(body.status);
      if (body.step) active.step = String(body.step);
      if (Number.isFinite(Number(body.attempt))) active.attempt = Math.trunc(Number(body.attempt));
      if (typeof body.error === 'string') active.error = sanitizeLogLine(body.error, [this.env?.GH_TOKEN, this.env?.DEFAULT_CF_TOKEN]);
      if (typeof body.commitSha === 'string') active.commitSha = body.commitSha.slice(0, 64);
      if (Array.isArray(body.deployedWorkers)) active.deployedWorkers = body.deployedWorkers;
      if (typeof body.deployedFrontend === 'boolean') active.deployedFrontend = body.deployedFrontend;
      active.updatedAt = new Date().toISOString();
      if (['succeeded', 'failed', 'cancelled', 'timed_out'].includes(active.status)) {
        active.finishedAt = active.updatedAt;
        clearEphemeralCredentials(active.id);
        await this.ctx.storage.deleteAlarm().catch(() => {});
        await this._appendHistory(active);
      }
      await this._saveActive(active);
      if (Array.isArray(body.logs) && body.logs.length) {
        await this._appendLogs(active.id, body.logs);
      }
      return jsonResponse({ ok: true, cancelled: Boolean(active.cancelRequested), job: active });
    }

    if (method === 'POST' && path === '/internal/exec') {
      const body = await request.json().catch(() => ({}));
      const { active } = await this._readState();
      if (!active || active.id !== body.jobId || active.cancelRequested) {
        return jsonError(409, 'job_cancelled', 'Job is no longer active.');
      }

      const op = String(body.op || '');
      const extraSecrets = [this.env?.GH_TOKEN, this.env?.DEFAULT_CF_TOKEN, this.controlToken];
      const payload = { ...(body.payload || {}), jobId: active.id };

      if (op === '/clone' || op === '/git-sync') {
        if (!this.env?.GH_TOKEN) {
          return jsonError(503, 'missing_gh_token', 'GH_TOKEN secret is not configured.');
        }
        payload.ghToken = this.env.GH_TOKEN;
      }

      if (op === '/deploy') {
        const ephemeral = ephemeralCredentialsByJob.get(active.id);
        const cfToken = ephemeral?.cfToken || this.env?.DEFAULT_CF_TOKEN || '';
        const cfAccountId = ephemeral?.accountId || this.env?.DEFAULT_ACC_ID || '';
        if (!cfToken || !cfAccountId) {
          return jsonError(503, 'missing_cf_credentials', 'Cloudflare deploy token/account ID is not configured.');
        }
        extraSecrets.push(cfToken, cfAccountId);
        payload.cfToken = cfToken;
        payload.cfAccountId = cfAccountId;
      }

      try {
        const result = await this._callContainer(op, payload);
        if (Array.isArray(result.data?.logs) && result.data.logs.length) {
          await this._appendLogs(active.id, result.data.logs, extraSecrets);
        }
        // Zero credential copies before returning.
        payload.ghToken = '';
        payload.cfToken = '';
        payload.cfAccountId = '';
        const sanitized = {
          ...result.data,
          error: result.data?.error ? sanitizeLogLine(result.data.error, extraSecrets) : '',
          output: result.data?.output ? sanitizeLogLine(result.data.output, extraSecrets) : '',
          logs: undefined,
        };
        return jsonResponse(sanitized, result.ok ? 200 : (result.status >= 400 ? result.status : 500));
      } catch (err) {
        payload.ghToken = '';
        payload.cfToken = '';
        payload.cfAccountId = '';
        const msg = sanitizeLogLine(err?.message || 'Container call failed.', extraSecrets);
        await this._appendLogs(active.id, [`[container-error] ${msg}`], extraSecrets);
        return jsonError(500, 'container_error', msg);
      }
    }

    return jsonError(404, 'not_found', 'Unknown runner route.');
  }
}

export class SandboxDeployWorkflow extends WorkflowEntrypoint {
  async run(event, step) {
    const job = event?.payload?.job;
    if (!job?.id) throw new Error('Missing job payload.');
    const runnerId = this.env.SANDBOX_RUNNER.idFromName(RUNNER_NAME);
    const runner = this.env.SANDBOX_RUNNER.get(runnerId);

    const callRunner = async (path, body) => {
      const res = await runner.fetch(new Request(`https://sandbox-runner${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }));
      const data = await res.json().catch(() => ({ ok: false }));
      return { ok: res.ok && data?.ok !== false, status: res.status, data };
    };

    const maxAttempts = parseMaxAttempts(this.env);
    let lastError = '';
    let deployedWorkers = [];
    let deployedFrontend = false;

    try {
      const cloned = await step.do('clone-repo', { retries: { limit: 1, delay: '2 seconds' } }, async () => {
        const up = await callRunner('/internal/update', {
          jobId: job.id,
          status: 'running',
          step: 'cloning',
          attempt: 1,
          logs: [`[clone] Cloning ${job.repoDisplayUrl} (base=${job.baseBranch})...`],
        });
        if (up.data?.cancelled) return { cancelled: true };
        const res = await callRunner('/internal/exec', {
          jobId: job.id,
          op: '/clone',
          payload: { repoUrl: job.repoUrl, baseBranch: job.baseBranch },
        });
        if (!res.ok) {
          const cloneErr = sanitizeLogLine(res.data?.error || res.data?.output || 'Git clone failed.', [
            this.env.GH_TOKEN,
            this.env.DEFAULT_CF_TOKEN,
          ]);
          // Do not retry non-transient DNS/auth/config errors in a tight loop;
          // return cleanly so the real redacted git stderr is surfaced immediately.
          if (res.status < 500 || NON_TRANSIENT_CLONE_ERROR_RE.test(cloneErr)) {
            return { failed: true, error: cloneErr };
          }
          throw new Error(cloneErr);
        }
        return res.data;
      });
      if (cloned?.cancelled) return { ok: false, cancelled: true };
      if (cloned?.failed) throw new Error(cloned.error || 'Git clone failed.');

      const fileTree = Array.isArray(cloned?.fileTree) ? cloned.fileTree : [];
      const workerDirsWithWrangler = Array.isArray(cloned?.workerDirs) ? cloned.workerDirs : [];

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const outcome = await step.do(`attempt-${attempt}`, async () => {
          const checkCancel = await callRunner('/internal/update', {
            jobId: job.id,
            status: 'running',
            step: attempt === 1 ? 'generating_edits' : 'auto_fixing',
            attempt,
            logs: [`[ai] Attempt ${attempt}/${maxAttempts}: generating scoped edits...`],
          });
          if (checkCancel.data?.cancelled) return { cancelled: true };

          // Read top candidate files matching prompt terms (skipping protected paths).
          const candidatePaths = fileTree
            .filter((p) => !isProtectedPath(p))
            .slice(0, 12);
          const readRes = await callRunner('/internal/exec', {
            jobId: job.id,
            op: '/read-files',
            payload: { paths: candidatePaths },
          });
          const files = readRes.ok && Array.isArray(readRes.data?.files) ? readRes.data.files : [];

          const plan = await generateScopedEdits({
            ai: this.env.AI,
            model: this.env.AI_MODEL || DEFAULT_AI_MODEL,
            prompt: job.prompt,
            fileTree: fileTree.filter((p) => !isProtectedPath(p)),
            files,
            errorLog: lastError,
            attempt,
            secretsToRedact: [this.env.GH_TOKEN, this.env.DEFAULT_CF_TOKEN],
          });
          if (!plan.ok) {
            return { ok: false, error: plan.message || plan.error || 'AI edit generation failed.' };
          }

          const patchRes = await callRunner('/internal/exec', {
            jobId: job.id,
            op: '/apply-edits',
            payload: { edits: plan.edits },
          });
          if (!patchRes.ok) {
            return { ok: false, error: patchRes.data?.error || 'Failed to apply edits.' };
          }

          const changedFiles = Array.isArray(patchRes.data?.changedFiles)
            ? patchRes.data.changedFiles
            : plan.edits.map((e) => e.path);

          const targets = validateDeployTargets({
            changedFiles,
            workerDirsWithWrangler,
            pagesProject: job.pagesProject,
          });
          if (!targets.ok) {
            return { ok: false, error: targets.message || targets.error, fatal: true };
          }

          await callRunner('/internal/update', {
            jobId: job.id,
            step: 'checking_and_building',
            attempt,
            logs: [`[check] Running syntax checks, tests, and build for ${changedFiles.length} file(s)...`],
          });

          const verifyRes = await callRunner('/internal/exec', {
            jobId: job.id,
            op: '/verify',
            payload: { changedFiles },
          });
          if (!verifyRes.ok) {
            return { ok: false, error: verifyRes.data?.output || verifyRes.data?.error || 'Checks/build failed.' };
          }

          if (job.deployMode === 'direct_and_push') {
            await callRunner('/internal/update', {
              jobId: job.id,
              step: 'deploying',
              attempt,
              logs: [`[deploy] Direct Cloudflare deploy (workers=${targets.workerDirs.length}, frontend=${targets.deployFrontend})...`],
            });
            const deployRes = await callRunner('/internal/exec', {
              jobId: job.id,
              op: '/deploy',
              payload: {
                workerDirs: targets.workerDirs,
                deployFrontend: targets.deployFrontend,
                pagesProject: targets.pagesProject,
              },
            });
            if (!deployRes.ok) {
              return { ok: false, error: deployRes.data?.output || deployRes.data?.error || 'Direct deploy failed.' };
            }
            return {
              ok: true,
              deployedWorkers: deployRes.data?.deployedWorkers || targets.workerDirs,
              deployedFrontend: Boolean(deployRes.data?.deployedFrontend),
            };
          }

          return { ok: true, deployedWorkers: [], deployedFrontend: false };
        });

        if (outcome?.cancelled) return { ok: false, cancelled: true };
        if (outcome?.ok) {
          deployedWorkers = outcome.deployedWorkers || [];
          deployedFrontend = Boolean(outcome.deployedFrontend);
          lastError = '';
          break;
        }
        lastError = sanitizeLogLine(outcome?.error || 'Attempt failed.');
        await callRunner('/internal/update', {
          jobId: job.id,
          step: canRetryAttempt(attempt, maxAttempts) && !outcome?.fatal ? 'retrying' : 'failed',
          attempt,
          error: lastError,
          logs: [`[attempt-${attempt}] Failed: ${lastError}`],
        });
        if (outcome?.fatal || !canRetryAttempt(attempt, maxAttempts)) {
          throw new Error(lastError || 'Job failed after maximum attempts.');
        }
      }

      // Final Git Sync ONLY after build/tests AND direct deploy succeed.
      const commitMessage = buildCommitMessage({
        prompt: job.prompt,
        jobId: job.id,
        skipCi: job.skipCi,
      });

      const synced = await step.do('final-git-sync', async () => {
        await callRunner('/internal/update', {
          jobId: job.id,
          step: 'git_sync',
          logs: [`[git] Committing & pushing to ${job.targetBranch}: "${commitMessage}"`],
        });
        const res = await callRunner('/internal/exec', {
          jobId: job.id,
          op: '/git-sync',
          payload: {
            targetBranch: job.targetBranch,
            commitMessage,
          },
        });
        if (!res.ok) throw new Error(res.data?.error || 'Git push failed.');
        return res.data;
      });

      await callRunner('/internal/update', {
        jobId: job.id,
        status: 'succeeded',
        step: 'completed',
        commitSha: synced?.commitSha || '',
        deployedWorkers,
        deployedFrontend,
        logs: [`[done] Verified & synced (${synced?.commitSha || 'no-sha'}).`],
      });

      return { ok: true, jobId: job.id, commitSha: synced?.commitSha || '', deployedWorkers, deployedFrontend };
    } catch (err) {
      const safeError = sanitizeLogLine(err?.message || 'Sandbox deploy job failed.', [
        this.env.GH_TOKEN,
        this.env.DEFAULT_CF_TOKEN,
      ]);
      await callRunner('/internal/update', {
        jobId: job.id,
        status: 'failed',
        step: 'failed',
        error: safeError,
        logs: [`[abort] ${safeError} — NO broken code pushed to GitHub.`],
      });
      return { ok: false, error: safeError };
    } finally {
      clearEphemeralCredentials(job.id);
    }
  }
}

export async function handleRequest(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return withCors(new Response(null, { status: 204 }), request, env);
  }

  if (method === 'GET' && (path === '/health' || path === '/api/sandbox/health')) {
    return withCors(jsonResponse({
      ok: true,
      service: 'sandbox-deploy-worker',
      ai_model: env?.AI_MODEL || DEFAULT_AI_MODEL,
      gh_token_configured: Boolean(env?.GH_TOKEN),
      default_cf_configured: Boolean(env?.DEFAULT_CF_TOKEN && env?.DEFAULT_ACC_ID),
    }), request, env);
  }

  if (!path.startsWith('/api/sandbox')) {
    return withCors(jsonError(404, 'not_found', 'Route not found.'), request, env);
  }

  const isWrite = method !== 'GET' && method !== 'HEAD';
  const auth = await requireSuperAdmin(request, env, { write: isWrite });
  if (!auth.ok) return withCors(auth.response, request, env);

  const runnerId = env.SANDBOX_RUNNER.idFromName(RUNNER_NAME);
  const runner = env.SANDBOX_RUNNER.get(runnerId);

  if (method === 'GET' && path === '/api/sandbox/status') {
    const res = await runner.fetch(new Request('https://sandbox-runner/status'));
    return withCors(res, request, env);
  }

  if (method === 'POST' && path === '/api/sandbox/jobs') {
    const body = await request.json().catch(() => null);
    const validated = validateJobInput(body);
    if (!validated.ok) {
      return withCors(jsonError(400, validated.error, validated.message), request, env);
    }
    const res = await runner.fetch(new Request('https://sandbox-runner/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        job: validated.job,
        ephemeralCredentials: validated.ephemeralCredentials,
        requestedBy: auth.email,
      }),
    }));
    // Clear local references right after handoff.
    if (validated.ephemeralCredentials) {
      validated.ephemeralCredentials.cfToken = '';
      validated.ephemeralCredentials.accountId = '';
    }
    return withCors(res, request, env);
  }

  const cancelMatch = path.match(/^\/api\/sandbox\/jobs\/([A-Za-z0-9_-]{4,64})\/cancel$/);
  if (method === 'POST' && cancelMatch) {
    const res = await runner.fetch(new Request('https://sandbox-runner/cancel', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jobId: cancelMatch[1] }),
    }));
    return withCors(res, request, env);
  }

  return withCors(jsonError(404, 'not_found', 'Unknown /api/sandbox route.'), request, env);
}

export default {
  fetch: handleRequest,
};
