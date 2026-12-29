// Internal control server running inside the SandboxRunnerObject container.
// - Authenticated strictly via timing-safe `x-sandbox-token`.
// - Uses `spawn(bin, argv, { shell: false })` everywhere (zero shell interpolation).
// - Enforces protected-path checks before writing or deploying (defense in depth).
// - Streams redacted stdout/stderr and supports immediate SIGTERM/SIGKILL cancel.

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';

const PORT = Number(process.env.PORT) || 8090;
const CONTROL_TOKEN = String(process.env.SANDBOX_CONTROL_TOKEN || '');
const WORKSPACE_ROOT = path.resolve(process.env.SANDBOX_WORKSPACE || '/workspace');
const REPO_DIR = path.join(WORKSPACE_ROOT, 'repo');

const PROTECTED_EXACT = new Set([
  'src/components/my-section/appstab.jsx',
  'worker/middle-worker/src/clienttemplate.js',
  'worker/nocode-client-worker/src/index.js',
]);
const PROTECTED_PREFIXES = [
  'worker/rizon-email-worker/',
  'worker/email-routing-worker/',
  'worker/baileys-bridge-worker/',
  'worker/sandbox-deploy-worker/',
  'worker/migrations/',
  'mecopay-brand-logos/',
  '.github/workflows/',
];

let activeChild = null;
let cancelRequested = false;
let lastEditedFiles = new Set();
let repoHadLockfile = false;

function tokenValid(headerVal) {
  if (!CONTROL_TOKEN || typeof headerVal !== 'string') return false;
  const a = Buffer.from(CONTROL_TOKEN);
  const b = Buffer.from(headerVal);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function redact(input, extra = []) {
  let out = String(input ?? '');
  for (const s of extra) {
    if (s && String(s).length >= 6) out = out.split(String(s)).join('[REDACTED]');
  }
  return out
    .replace(/\bghp_[A-Za-z0-9_]{10,}\b/g, '[REDACTED_GH_TOKEN]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{10,}\b/g, '[REDACTED_GH_TOKEN]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/x-access-token:[^@\s"']+/gi, 'x-access-token:[REDACTED]')
    .replace(/(CLOUDFLARE_API_TOKEN|DEFAULT_CF_TOKEN|GH_TOKEN|GITHUB_TOKEN)\s*[:=]\s*["']?[^\s"'&;,]+["']?/gi, '$1=[REDACTED]')
    .replace(/(https?:\/\/)[^/@\s]+:[^/@\s]+@/gi, '$1[REDACTED]@');
}

function normalizeRelPath(p) {
  const raw = String(p || '').replace(/\\/g, '/').trim();
  if (!raw || raw.startsWith('/') || raw.includes('\0')) return '';
  const parts = raw.replace(/^\.\/+/, '').split('/');
  if (parts.some((seg) => seg === '..' || seg === '.' || seg === '')) return '';
  return parts.join('/');
}

function isProtected(p) {
  const norm = normalizeRelPath(p);
  if (!norm) return true;
  const lower = norm.toLowerCase();
  const base = lower.split('/').pop() || '';
  if (base === '.env' || base.startsWith('.env.')) return true;
  if (lower.startsWith('.git/')) return true;
  if (PROTECTED_EXACT.has(lower)) return true;
  return PROTECTED_PREFIXES.some((prefix) => lower.startsWith(prefix) || lower === prefix.slice(0, -1));
}

function resolveInsideRepo(relPath) {
  const norm = normalizeRelPath(relPath);
  if (!norm) return '';
  const full = path.resolve(REPO_DIR, norm);
  if (!full.startsWith(`${REPO_DIR}${path.sep}`)) return '';
  return full;
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

async function readJson(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 8 * 1024 * 1024) throw new Error('payload_too_large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

function killActiveChild() {
  cancelRequested = true;
  const proc = activeChild;
  if (!proc) return;
  try { proc.kill('SIGTERM'); } catch {}
  setTimeout(() => {
    if (activeChild === proc && !proc.killed) {
      try { proc.kill('SIGKILL'); } catch {}
    }
  }, 2000).unref();
}

function runCommand(bin, args, { cwd = REPO_DIR, env = {}, extraSecrets = [], timeoutMs = 5 * 60 * 1000 } = {}) {
  return new Promise((resolve) => {
    if (cancelRequested) {
      resolve({ code: -1, output: 'cancelled', logs: ['[cancel] Skipped command after cancel.'] });
      return;
    }
    const childEnv = { ...process.env, ...env };
    const proc = spawn(bin, args, { cwd, env: childEnv, shell: false });
    activeChild = proc;
    const chunks = [];
    let timer = null;
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        try { proc.kill('SIGTERM'); } catch {}
      }, timeoutMs);
    }
    const push = (buf) => {
      chunks.push(buf.toString('utf8'));
      if (chunks.length > 200) chunks.shift();
    };
    proc.stdout.on('data', push);
    proc.stderr.on('data', push);
    proc.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (activeChild === proc) activeChild = null;
      const combined = redact(chunks.join(''), extraSecrets).slice(-8000);
      const logs = combined.split(/\r?\n/).filter(Boolean).slice(-40);
      resolve({ code: code ?? -1, output: combined, logs });
    });
    proc.on('error', (err) => {
      if (timer) clearTimeout(timer);
      if (activeChild === proc) activeChild = null;
      const msg = redact(err.message, extraSecrets);
      resolve({ code: -1, output: msg, logs: [msg] });
    });
  });
}

async function listRepoFiles(dir, prefix = '', acc = [], workerDirs = []) {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === 'dist') continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (prefix === 'worker') {
        const hasWrangler = await fs.access(path.join(full, 'wrangler.toml')).then(() => true, () => false);
        if (hasWrangler && !isProtected(`${rel}/`)) workerDirs.push(rel);
      }
      if (acc.length < 1500) await listRepoFiles(full, rel, acc, workerDirs);
    } else if (!isProtected(rel)) {
      acc.push(rel);
    }
  }
  return { fileTree: acc, workerDirs };
}

function gitAuthHeader(ghToken) {
  const basic = Buffer.from(`x-access-token:${ghToken}`).toString('base64');
  return `http.https://github.com/.extraheader=AUTHORIZATION: basic ${basic}`;
}

async function fileExists(fullPath) {
  return fs.access(fullPath).then(() => true, () => false);
}

async function restoreUnintendedManifests() {
  const toRestore = [];
  if (!lastEditedFiles.has('package.json')) toRestore.push('package.json');
  if (!lastEditedFiles.has('package-lock.json')) {
    if (repoHadLockfile) {
      toRestore.push('package-lock.json');
    } else {
      await fs.rm(path.join(REPO_DIR, 'package-lock.json'), { force: true }).catch(() => {});
    }
  }
  if (toRestore.length > 0) {
    await runCommand('git', ['checkout', '--', ...toRestore]);
  }
}

const server = http.createServer(async (req, res) => {
  if (req.url === '/health') {
    sendJson(res, 200, { ok: true });
    return;
  }
  if (!tokenValid(req.headers['x-sandbox-token'])) {
    sendJson(res, 401, { ok: false, error: 'unauthorized' });
    return;
  }
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
    return;
  }

  let body;
  try {
    body = await readJson(req);
  } catch {
    sendJson(res, 400, { ok: false, error: 'invalid_json' });
    return;
  }

  const op = req.url;

  if (op === '/cancel') {
    killActiveChild();
    sendJson(res, 200, { ok: true, logs: ['[container] Terminated active process.'] });
    return;
  }

  if (op === '/clone') {
    cancelRequested = false;
    lastEditedFiles = new Set();
    repoHadLockfile = false;
    const ghToken = String(body.ghToken || '');
    const repoUrl = String(body.repoUrl || '');
    const baseBranch = String(body.baseBranch || 'main');
    if (!/^https:\/\/github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\.git$/.test(repoUrl)) {
      sendJson(res, 400, { ok: false, error: 'invalid_repo_url' });
      return;
    }
    await fs.rm(REPO_DIR, { recursive: true, force: true });
    const clone = await runCommand(
      'git',
      ['-c', gitAuthHeader(ghToken), 'clone', '--depth', '1', '--branch', baseBranch, repoUrl, REPO_DIR],
      { cwd: WORKSPACE_ROOT, extraSecrets: [ghToken] },
    );
    body.ghToken = '';
    if (clone.code !== 0) {
      sendJson(res, 500, { ok: false, error: clone.output || 'git clone failed', logs: clone.logs });
      return;
    }
    repoHadLockfile = await fileExists(path.join(REPO_DIR, 'package-lock.json'));
    const listing = await listRepoFiles(REPO_DIR);
    sendJson(res, 200, { ok: true, ...listing, logs: [`[clone] Ready (${listing.fileTree.length} editable files).`] });
    return;
  }

  if (op === '/read-files') {
    const paths = Array.isArray(body.paths) ? body.paths.slice(0, 20) : [];
    const files = [];
    for (const rel of paths) {
      if (isProtected(rel)) continue;
      const full = resolveInsideRepo(rel);
      if (!full) continue;
      const content = await fs.readFile(full, 'utf8').catch(() => null);
      if (content !== null) files.push({ path: normalizeRelPath(rel), content: content.slice(0, 20000) });
    }
    sendJson(res, 200, { ok: true, files });
    return;
  }

  if (op === '/apply-edits') {
    const edits = Array.isArray(body.edits) ? body.edits : [];
    const changedFiles = [];
    for (const edit of edits) {
      const rel = normalizeRelPath(edit?.path);
      if (!rel || isProtected(rel)) {
        sendJson(res, 403, { ok: false, error: `Blocked protected path: ${rel || edit?.path}` });
        return;
      }
      const full = resolveInsideRepo(rel);
      if (!full) {
        sendJson(res, 400, { ok: false, error: `Invalid target path: ${rel}` });
        return;
      }
      if (edit?.mode === 'patch' || Array.isArray(edit?.replacements)) {
        const replacements = Array.isArray(edit?.replacements) ? edit.replacements : [];
        if (replacements.length === 0) {
          sendJson(res, 422, { ok: false, error: `Patch for ${rel} included no replacements.` });
          return;
        }
        const original = await fs.readFile(full, 'utf8').catch(() => null);
        if (original === null) {
          sendJson(res, 422, { ok: false, error: `patch_target_missing: ${rel}` });
          return;
        }
        let next = original;
        for (let i = 0; i < replacements.length; i += 1) {
          const find = typeof replacements[i]?.find === 'string' ? replacements[i].find : '';
          const replace = typeof replacements[i]?.replace === 'string' ? replacements[i].replace : null;
          if (!find || replace === null) {
            sendJson(res, 422, { ok: false, error: `Invalid replacement #${i + 1} for ${rel}.` });
            return;
          }
          const idx = next.indexOf(find);
          if (idx === -1) {
            sendJson(res, 422, { ok: false, error: `patch_target_not_found: snippet #${i + 1} not found in ${rel}.` });
            return;
          }
          next = next.slice(0, idx) + replace + next.slice(idx + find.length);
        }
        await fs.writeFile(full, next, 'utf8');
      } else {
        await fs.mkdir(path.dirname(full), { recursive: true });
        await fs.writeFile(full, String(edit?.content ?? ''), 'utf8');
      }
      changedFiles.push(rel);
      lastEditedFiles.add(rel);
    }
    sendJson(res, 200, { ok: true, changedFiles, logs: [`[patch] Applied ${changedFiles.length} file edit(s).`] });
    return;
  }

  if (op === '/verify') {
    const changedFiles = Array.isArray(body.changedFiles) ? body.changedFiles : [];
    const logs = [];
    for (const rel of changedFiles) {
      if (isProtected(rel)) {
        sendJson(res, 403, { ok: false, error: `Protected path changed: ${rel}` });
        return;
      }
      if (/\.(m?js)$/.test(rel)) {
        const syntax = await runCommand('node', ['--check', rel]);
        logs.push(...syntax.logs);
        if (syntax.code !== 0) {
          sendJson(res, 422, { ok: false, output: syntax.output, logs });
          return;
        }
      }
    }
    const pkgRaw = await fs.readFile(path.join(REPO_DIR, 'package.json'), 'utf8').catch(() => '{}');
    const pkg = JSON.parse(pkgRaw || '{}');
    if (pkg.scripts?.build) {
      const installEnv = { NODE_ENV: 'development' };
      const hasLock = await fileExists(path.join(REPO_DIR, 'package-lock.json'));
      if (hasLock) {
        const install = await runCommand('npm', ['ci', '--include=dev', '--no-audit', '--no-fund'], { env: installEnv });
        logs.push(`[npm] ci --include=dev exited ${install.code}`, ...install.logs.slice(-15));
        if (install.code !== 0) {
          const fallback = await runCommand('npm', ['install', '--include=dev', '--no-audit', '--no-fund'], { env: installEnv });
          logs.push(`[npm] install --include=dev fallback exited ${fallback.code}`, ...fallback.logs.slice(-15));
          if (fallback.code !== 0) {
            await restoreUnintendedManifests();
            sendJson(res, 422, { ok: false, output: fallback.output, logs });
            return;
          }
        }
      } else {
        const install = await runCommand('npm', ['install', '--include=dev', '--no-audit', '--no-fund'], { env: installEnv });
        logs.push(`[npm] install --include=dev exited ${install.code}`, ...install.logs.slice(-15));
        if (install.code !== 0) {
          await restoreUnintendedManifests();
          sendJson(res, 422, { ok: false, output: install.output, logs });
          return;
        }
      }

      const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      const needsVite = Boolean(allDeps.vite) || /\bvite\b/.test(String(pkg.scripts?.build || ''));
      const needsPluginReact = Boolean(allDeps['@vitejs/plugin-react']);
      const missingTools = [];
      if (needsVite && !(await fileExists(path.join(REPO_DIR, 'node_modules', '.bin', 'vite')))) {
        missingTools.push('node_modules/.bin/vite');
      }
      if (needsPluginReact && !(await fileExists(path.join(REPO_DIR, 'node_modules', '@vitejs', 'plugin-react', 'package.json')))) {
        missingTools.push('@vitejs/plugin-react');
      }
      if (missingTools.length > 0) {
        logs.push(`[npm] Missing build tool(s): ${missingTools.join(', ')}; reinstalling with --include=dev.`);
        const repair = await runCommand('npm', ['install', '--include=dev', '--no-audit', '--no-fund'], { env: installEnv });
        logs.push(`[npm] repair install exited ${repair.code}`, ...repair.logs.slice(-15));
        if (repair.code !== 0) {
          await restoreUnintendedManifests();
          sendJson(res, 422, { ok: false, output: repair.output, logs });
          return;
        }
      }

      await restoreUnintendedManifests();

      const build = await runCommand('npm', ['run', 'build']);
      logs.push(...build.logs);
      if (build.code !== 0) {
        sendJson(res, 422, { ok: false, output: build.output, logs });
        return;
      }
    }
    if (pkg.scripts?.test) {
      const testRun = await runCommand('npm', ['test']);
      logs.push(...testRun.logs);
      if (testRun.code !== 0) {
        sendJson(res, 422, { ok: false, output: testRun.output, logs });
        return;
      }
    }
    sendJson(res, 200, { ok: true, logs });
    return;
  }

  if (op === '/deploy') {
    const cfToken = String(body.cfToken || '');
    const cfAccountId = String(body.cfAccountId || '');
    const workerDirs = Array.isArray(body.workerDirs) ? body.workerDirs : [];
    const deployFrontend = Boolean(body.deployFrontend);
    const pagesProject = String(body.pagesProject || '').trim();
    const extraSecrets = [cfToken, cfAccountId];
    const cfEnv = { CLOUDFLARE_API_TOKEN: cfToken, CLOUDFLARE_ACCOUNT_ID: cfAccountId };
    const deployedWorkers = [];
    const logs = [];

    try {
      for (const dir of workerDirs) {
        const norm = normalizeRelPath(dir);
        if (!norm || !norm.startsWith('worker/') || isProtected(`${norm}/`)) {
          sendJson(res, 403, { ok: false, error: `Refusing to deploy protected worker: ${norm}` });
          return;
        }
        const run = await runCommand('wrangler', ['deploy', '--keep-vars'], {
          cwd: path.join(REPO_DIR, norm),
          env: cfEnv,
          extraSecrets,
        });
        logs.push(...run.logs);
        if (run.code !== 0) {
          sendJson(res, 500, { ok: false, output: run.output, logs });
          return;
        }
        deployedWorkers.push(norm);
      }

      let deployedFrontendOk = false;
      if (deployFrontend && pagesProject) {
        if (!/^[a-z0-9][a-z0-9-]{0,56}[a-z0-9]?$/.test(pagesProject)) {
          sendJson(res, 400, { ok: false, error: 'Invalid Pages project name.' });
          return;
        }
        const pages = await runCommand('wrangler', ['pages', 'deploy', 'dist', '--project-name', pagesProject], {
          cwd: REPO_DIR,
          env: cfEnv,
          extraSecrets,
        });
        logs.push(...pages.logs);
        if (pages.code !== 0) {
          sendJson(res, 500, { ok: false, output: pages.output, logs });
          return;
        }
        deployedFrontendOk = true;
      }

      sendJson(res, 200, { ok: true, deployedWorkers, deployedFrontend: deployedFrontendOk, logs });
    } finally {
      body.cfToken = '';
      body.cfAccountId = '';
      cfEnv.CLOUDFLARE_API_TOKEN = '';
      cfEnv.CLOUDFLARE_ACCOUNT_ID = '';
    }
    return;
  }

  if (op === '/git-sync') {
    const ghToken = String(body.ghToken || '');
    const targetBranch = String(body.targetBranch || '').trim();
    const commitMessage = String(body.commitMessage || 'chore(sandbox): verified update [skip ci]');
    const extraSecrets = [ghToken];
    try {
      await runCommand('git', ['config', 'user.name', 'sandbox-deploy-bot'], { extraSecrets });
      await runCommand('git', ['config', 'user.email', 'sandbox-bot@socialagent.site'], { extraSecrets });
      if (targetBranch && targetBranch !== 'main') {
        const co = await runCommand('git', ['checkout', '-B', targetBranch], { extraSecrets });
        if (co.code !== 0) {
          sendJson(res, 500, { ok: false, error: co.output, logs: co.logs });
          return;
        }
      }
      await restoreUnintendedManifests();
      const intended = new Set(lastEditedFiles);
      if (Array.isArray(body.changedFiles)) {
        for (const rel of body.changedFiles) {
          const norm = normalizeRelPath(rel);
          if (norm && !isProtected(norm)) intended.add(norm);
        }
      }
      const filesToStage = [...intended].filter((rel) => rel && !isProtected(rel));
      if (filesToStage.length === 0) {
        sendJson(res, 200, { ok: true, commitSha: '', logs: ['[git] No intended changes to commit.'] });
        return;
      }
      const add = await runCommand('git', ['add', '--', ...filesToStage], { extraSecrets });
      if (add.code !== 0) {
        sendJson(res, 500, { ok: false, error: add.output, logs: add.logs });
        return;
      }
      const status = await runCommand('git', ['diff', '--cached', '--name-only'], { extraSecrets });
      if (!status.output.trim()) {
        sendJson(res, 200, { ok: true, commitSha: '', logs: ['[git] No changes to commit.'] });
        return;
      }
      const commit = await runCommand('git', ['commit', '-m', commitMessage], { extraSecrets });
      if (commit.code !== 0) {
        sendJson(res, 500, { ok: false, error: commit.output, logs: commit.logs });
        return;
      }
      const sha = await runCommand('git', ['rev-parse', '--short', 'HEAD'], { extraSecrets });
      const push = await runCommand(
        'git',
        ['-c', gitAuthHeader(ghToken), 'push', 'origin', `HEAD:${targetBranch || 'main'}`],
        { extraSecrets },
      );
      if (push.code !== 0) {
        sendJson(res, 500, { ok: false, error: push.output, logs: push.logs });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        commitSha: sha.output.trim(),
        logs: [`[git] Pushed ${sha.output.trim()} to ${targetBranch || 'main'}.`],
      });
    } finally {
      body.ghToken = '';
    }
    return;
  }

  sendJson(res, 404, { ok: false, error: 'unknown_op' });
});

server.listen(PORT, '0.0.0.0', () => {
  // Keep startup log strictly secret-free.
  console.log(`sandbox-runner listening on :${PORT}`);
});
