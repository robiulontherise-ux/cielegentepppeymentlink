import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_ATTEMPTS,
  assertSafeEdits,
  buildCommitMessage,
  buildTargetBranch,
  canRetryAttempt,
  extractSecretlessJobParams,
  isProtectedPath,
  isProtectedWorkerDir,
  redactSecrets,
  requireSuperAdmin,
  validateBranchName,
  validateDeployTargets,
  validateJobInput,
  validatePagesProject,
  validateRepoUrl,
} from '../src/guards.js';
import { parseAiEditPlan, runAiWithBackoff } from '../src/aiClient.js';

function fakeBinding(handler) {
  return { fetch: async (req) => handler(req) };
}

function makeEnv({ authStatus = 200, authBody = { email: 'admin@example.com' }, accessStatus = 200, accessBody = { ok: true, email: 'admin@example.com', revoked: false, role: { role: 'super_admin', status: 'active' } } } = {}) {
  return {
    ALLOWED_ORIGINS: 'https://socialagent.site',
    AUTH_WORKER: fakeBinding(() => new Response(JSON.stringify(authBody), { status: authStatus, headers: { 'content-type': 'application/json' } })),
    ACCESS_WORKER: fakeBinding(() => new Response(JSON.stringify(accessBody), { status: accessStatus, headers: { 'content-type': 'application/json' } })),
  };
}

test('validateRepoUrl accepts only https://github.com/<owner>/<repo>', () => {
  const ok = validateRepoUrl('https://github.com/acme-org/my-app');
  assert.equal(ok.ok, true);
  assert.equal(ok.owner, 'acme-org');
  assert.equal(ok.repo, 'my-app');
  assert.equal(ok.value, 'https://github.com/acme-org/my-app.git');

  assert.equal(validateRepoUrl('https://github.com/acme-org/my-app.git').ok, true);
  assert.equal(validateRepoUrl('http://github.com/acme/repo').ok, false);
  assert.equal(validateRepoUrl('https://evil.com/acme/repo').ok, false);
  assert.equal(validateRepoUrl('https://user:pass@github.com/acme/repo').ok, false);
  assert.equal(validateRepoUrl('git@github.com:acme/repo.git').ok, false);
  assert.equal(validateRepoUrl('https://github.com/acme/repo;rm -rf /').ok, false);
});

test('branch and Pages project validation reject unsafe characters', () => {
  assert.equal(validateBranchName('main').ok, true);
  assert.equal(validateBranchName('sandbox/sbx_123').ok, true);
  assert.equal(validateBranchName('../etc/passwd').ok, false);
  assert.equal(validateBranchName('-option').ok, false);
  assert.equal(validateBranchName('a..b').ok, false);

  assert.equal(validatePagesProject('social-agent-web').ok, true);
  assert.equal(validatePagesProject('').ok, true);
  assert.equal(validatePagesProject('Bad_Name!').ok, false);
  assert.equal(validatePagesProject('a--b').ok, false);
});

test('redactSecrets scrubs GitHub tokens, Bearer, x-access-token, CF token, and exact secondary token', () => {
  const secondary = 'cf_secondary_SUPER_SECRET_TOKEN_987654';
  const raw = [
    'ghp_1234567890abcdefghij',
    'github_pat_1234567890ABCDEFGH',
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abcdef123456',
    'https://x-access-token:mySecretToken@github.com/a/b.git',
    'CLOUDFLARE_API_TOKEN=superSecretCfValue123',
    `deploy failed using ${secondary}`,
  ].join(' | ');

  const redacted = redactSecrets(raw, [secondary]);
  assert.equal(redacted.includes('ghp_1234567890'), false);
  assert.equal(redacted.includes('github_pat_1234567890'), false);
  assert.equal(redacted.includes('eyJhbGciOiJIUzI1NiJ9'), false);
  assert.equal(redacted.includes('mySecretToken'), false);
  assert.equal(redacted.includes('superSecretCfValue123'), false);
  assert.equal(redacted.includes(secondary), false);
});

test('isProtectedPath and assertSafeEdits block every protected path, traversal, and wrangler secret', () => {
  const blocked = [
    'src/components/my-section/AppsTab.jsx',
    'worker/rizon-email-worker/src/index.js',
    'worker/email-routing-worker/wrangler.toml',
    'worker/baileys-bridge-worker/src/index.js',
    'worker/sandbox-deploy-worker/src/index.js',
    'worker/sandbox-deploy-worker/container/server.mjs',
    'worker/migrations/0001_init.sql',
    'mecopay-brand-logos/logo.png',
    'worker/middle-worker/src/clientTemplate.js',
    'worker/nocode-client-worker/src/index.js',
    '.github/workflows/deploy-workers.yml',
    '.env',
    '.env.production',
    '../escape.js',
    '/etc/passwd',
  ];
  for (const path of blocked) {
    assert.equal(isProtectedPath(path), true, `Expected protected: ${path}`);
  }
  assert.equal(isProtectedPath('src/components/payment-hub/SomeSafeView.jsx'), false);
  assert.equal(isProtectedPath('worker/accessmaintainworker/src/index.js'), false);

  const secretCheck = assertSafeEdits([
    { path: 'worker/demo/wrangler.toml', content: 'CLOUDFLARE_API_TOKEN = "abc123def456"' },
  ]);
  assert.equal(secretCheck.ok, false);
  assert.equal(secretCheck.error, 'secret_in_wrangler_toml');

  const safeCheck = assertSafeEdits([
    { path: 'src/utils/helper.js', content: 'export const ok = true;\n' },
  ]);
  assert.equal(safeCheck.ok, true);
});

test('validateDeployTargets blocks protected workers and self-deploy of sandbox-deploy-worker', () => {
  assert.equal(isProtectedWorkerDir('worker/sandbox-deploy-worker'), true);
  assert.equal(isProtectedWorkerDir('worker/rizon-email-worker'), true);
  assert.equal(isProtectedWorkerDir('worker/email-routing-worker'), true);
  assert.equal(isProtectedWorkerDir('worker/baileys-bridge-worker'), true);
  assert.equal(isProtectedWorkerDir('worker/accessmaintainworker'), false);

  const selfBlocked = validateDeployTargets({
    changedFiles: ['worker/sandbox-deploy-worker/src/index.js'],
    workerDirsWithWrangler: ['worker/sandbox-deploy-worker'],
  });
  assert.equal(selfBlocked.ok, false);

  const safe = validateDeployTargets({
    changedFiles: ['worker/accessmaintainworker/src/index.js', 'src/App.tsx'],
    workerDirsWithWrangler: ['worker/accessmaintainworker', 'worker/billingworker'],
    pagesProject: 'social-agent-ui',
  });
  assert.equal(safe.ok, true);
  assert.deepEqual(safe.workerDirs, ['worker/accessmaintainworker']);
  assert.equal(safe.deployFrontend, true);
  assert.equal(safe.pagesProject, 'social-agent-ui');
});

test('buildCommitMessage appends [skip ci] by default and omits it when skipCi is false', () => {
  const withSkip = buildCommitMessage({ prompt: 'Fix button alignment', jobId: 'sbx_1', skipCi: true });
  assert.ok(withSkip.endsWith('[skip ci]'));

  const withoutSkip = buildCommitMessage({ prompt: 'Fix button alignment', jobId: 'sbx_1', skipCi: false });
  assert.equal(withoutSkip.includes('[skip ci]'), false);

  assert.equal(buildTargetBranch({ jobId: 'sbx_abc', pushMode: 'branch' }), 'sandbox/sbx_abc');
  assert.equal(buildTargetBranch({ jobId: 'sbx_abc', pushMode: 'main' }), 'main');
});

test('canRetryAttempt caps retries strictly at max 3 attempts', () => {
  assert.equal(MAX_ATTEMPTS, 3);
  assert.equal(canRetryAttempt(1), true);
  assert.equal(canRetryAttempt(2), true);
  assert.equal(canRetryAttempt(3), false);
  assert.equal(canRetryAttempt(4), false);
  assert.equal(canRetryAttempt(3, 10), false);
});

test('validateJobInput keeps secondary credentials strictly ephemeral and strips them from persisted params', () => {
  const res = validateJobInput({
    repoUrl: 'https://github.com/acme/project',
    baseBranch: 'main',
    pushMode: 'branch',
    deployMode: 'direct_and_push',
    pagesProject: 'acme-web',
    skipCi: true,
    prompt: 'Update footer copy safely',
    secondaryCfToken: 'cf_temp_token_1234567890',
    secondaryAccountId: '0123456789abcdef0123456789abcdef',
  });
  assert.equal(res.ok, true);
  assert.equal(res.ephemeralCredentials.cfToken, 'cf_temp_token_1234567890');
  const persisted = extractSecretlessJobParams({ ...res.job, usedSecondaryAccount: true });
  assert.equal('secondaryCfToken' in persisted, false);
  assert.equal('secondaryAccountId' in persisted, false);
  assert.equal('ephemeralCredentials' in persisted, false);
  assert.equal(JSON.stringify(persisted).includes('cf_temp_token_1234567890'), false);
  assert.equal(persisted.usedSecondaryAccount, true);

  const partial = validateJobInput({
    repoUrl: 'https://github.com/acme/project',
    prompt: 'Update footer copy safely',
    secondaryCfToken: 'only_token_no_account',
  });
  assert.equal(partial.ok, false);
  assert.equal(partial.error, 'incomplete_secondary_credentials');
});

test('requireSuperAdmin enforces AUTH_WORKER, active super_admin role, and CSRF header on writes', async () => {
  const noCreds = await requireSuperAdmin(new Request('https://socialagent.site/api/sandbox/status'), makeEnv());
  assert.equal(noCreds.ok, false);
  assert.equal(noCreds.response.status, 401);

  const badAuth = await requireSuperAdmin(
    new Request('https://socialagent.site/api/sandbox/status', { headers: { cookie: 'sa_session=x' } }),
    makeEnv({ authStatus: 401 }),
  );
  assert.equal(badAuth.ok, false);
  assert.equal(badAuth.response.status, 401);

  const subAdmin = await requireSuperAdmin(
    new Request('https://socialagent.site/api/sandbox/status', { headers: { authorization: 'Bearer tok' } }),
    makeEnv({ accessBody: { ok: true, email: 'sub@example.com', revoked: false, role: { role: 'sub_admin', status: 'active' } } }),
  );
  assert.equal(subAdmin.ok, false);
  assert.equal(subAdmin.response.status, 403);

  const revokedSuper = await requireSuperAdmin(
    new Request('https://socialagent.site/api/sandbox/status', { headers: { authorization: 'Bearer tok' } }),
    makeEnv({ accessBody: { ok: true, email: 'admin@example.com', revoked: true, role: { role: 'super_admin', status: 'revoked' } } }),
  );
  assert.equal(revokedSuper.ok, false);
  assert.equal(revokedSuper.response.status, 403);

  const missingCsrf = await requireSuperAdmin(
    new Request('https://socialagent.site/api/sandbox/jobs', {
      method: 'POST',
      headers: { authorization: 'Bearer tok', origin: 'https://socialagent.site' },
    }),
    makeEnv(),
    { write: true },
  );
  assert.equal(missingCsrf.ok, false);
  assert.equal(missingCsrf.response.status, 403);

  const ok = await requireSuperAdmin(
    new Request('https://socialagent.site/api/sandbox/jobs', {
      method: 'POST',
      headers: { authorization: 'Bearer tok', origin: 'https://socialagent.site', 'x-requested-with': 'sa-sandbox' },
    }),
    makeEnv(),
    { write: true },
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.email, 'admin@example.com');
});

test('runAiWithBackoff retries 429 responses and parseAiEditPlan blocks protected paths', async () => {
  let calls = 0;
  const ai = {
    async run() {
      calls += 1;
      if (calls < 3) throw Object.assign(new Error('429 rate limit exceeded'), { status: 429 });
      return { response: JSON.stringify({ summary: 'ok', edits: [{ path: 'src/a.js', content: 'export const x = 1;' }] }) };
    },
  };
  const out = await runAiWithBackoff(ai, undefined, {}, { baseDelayMs: 1, sleep: async () => {} });
  assert.equal(calls, 3);
  const parsed = parseAiEditPlan(out);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.edits[0].path, 'src/a.js');

  const blockedPlan = parseAiEditPlan(JSON.stringify({
    summary: 'bad',
    edits: [{ path: 'worker/rizon-email-worker/src/index.js', content: 'hack' }],
  }));
  assert.equal(blockedPlan.ok, false);
  assert.equal(blockedPlan.error, 'protected_path_blocked');
});
