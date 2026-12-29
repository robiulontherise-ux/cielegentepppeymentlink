import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Loader2, Play, RefreshCw, ShieldAlert, Square, Terminal } from 'lucide-react';
import { showToast } from './uiBridge';
import { cancelSandboxJob, fetchSandboxStatus, startSandboxJob } from './sandboxClient';

const STEPS = [
  ['cloning', '1. Clone Repo'],
  ['generating_edits', '2. AI Edits'],
  ['checking_and_building', '3. Checks & Build'],
  ['deploying', '4. Direct Deploy'],
  ['git_sync', '5. Git Sync'],
  ['completed', 'Done'],
];

const ACTIVE_STATUSES = new Set(['queued', 'running']);

function stepIndex(stepName) {
  if (stepName === 'auto_fixing' || stepName === 'retrying') return 1;
  return STEPS.findIndex(([key]) => key === stepName);
}

export default function SandboxDeploymentTab({ isSuper }) {
  const [statusData, setStatusData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const [repoUrl, setRepoUrl] = useState('');
  const [baseBranch, setBaseBranch] = useState('main');
  const [deployMode, setDeployMode] = useState('direct_and_push');
  const [pushMode, setPushMode] = useState('branch');
  const [skipCi, setSkipCi] = useState(true);
  const [confirmMainPush, setConfirmMainPush] = useState(false);
  const [pagesProject, setPagesProject] = useState('');
  const [prompt, setPrompt] = useState('');

  // Optional secondary account credentials — held strictly in React state for submit,
  // cleared immediately on submit, never persisted to localStorage/sessionStorage.
  const [showSecondary, setShowSecondary] = useState(false);
  const [secondaryCfToken, setSecondaryCfToken] = useState('');
  const [secondaryAccountId, setSecondaryAccountId] = useState('');

  const loadStatus = useCallback(async ({ silent = false } = {}) => {
    if (!isSuper) return;
    if (!silent) setLoading(true);
    const result = await fetchSandboxStatus();
    if (!silent) setLoading(false);
    if (!result.ok) {
      if (!silent) showToast(result.data?.message || result.data?.error || 'Could not load deployment status.', 'error');
      return;
    }
    setStatusData(result.data);
  }, [isSuper]);

  const activeJob = statusData?.activeJob || null;
  const isRunning = Boolean(statusData?.locked || (activeJob && ACTIVE_STATUSES.has(activeJob.status)));

  useEffect(() => {
    if (!isSuper) return;
    void loadStatus();
  }, [isSuper, loadStatus]);

  useEffect(() => {
    if (!isSuper || !isRunning) return undefined;
    const timer = window.setInterval(() => {
      void loadStatus({ silent: true });
    }, 3000);
    return () => window.clearInterval(timer);
  }, [isSuper, isRunning, loadStatus]);

  async function handleStart(e) {
    e.preventDefault();
    if (!isSuper || isRunning || submitting) return;
    if (pushMode === 'main' && !confirmMainPush) {
      showToast('Confirm direct push to main before starting.', 'error');
      return;
    }

    const payload = {
      repoUrl: repoUrl.trim(),
      baseBranch: baseBranch.trim() || 'main',
      pushMode,
      deployMode,
      pagesProject: pagesProject.trim(),
      skipCi,
      prompt: prompt.trim(),
    };

    const tokenDraft = secondaryCfToken.trim();
    const accountDraft = secondaryAccountId.trim();
    if (tokenDraft || accountDraft) {
      if (!tokenDraft || !accountDraft) {
        showToast('Provide both Secondary API Token and Account ID, or leave both empty.', 'error');
        return;
      }
      payload.secondaryCfToken = tokenDraft;
      payload.secondaryAccountId = accountDraft;
    }

    setSubmitting(true);
    // Clear password/token input immediately so it never lingers in state.
    setSecondaryCfToken('');
    const result = await startSandboxJob(payload);
    payload.secondaryCfToken = '';
    setSubmitting(false);

    if (!result.ok) {
      showToast(result.data?.message || result.data?.error || 'Could not start deploy job.', 'error');
      return;
    }

    setSecondaryAccountId('');
    setConfirmMainPush(false);
    showToast(`Deploy job ${result.data?.job?.id || ''} started.`, 'success');
    await loadStatus({ silent: true });
  }

  async function handleCancel() {
    if (!isSuper || !activeJob?.id || cancelling) return;
    setCancelling(true);
    const result = await cancelSandboxJob(activeJob.id);
    setCancelling(false);
    if (!result.ok) {
      showToast(result.data?.message || result.data?.error || 'Could not cancel job.', 'error');
      return;
    }
    showToast('Cancel requested. Stopping container and releasing lock.', 'success');
    await loadStatus({ silent: true });
  }

  if (!isSuper) return null;

  const currentIdx = stepIndex(activeJob?.step);
  const attempt = Number(activeJob?.attempt) || 0;
  const maxAttempts = Number(activeJob?.maxAttempts || statusData?.maxAttempts) || 3;
  const logs = Array.isArray(activeJob?.logs) ? activeJob.logs : [];
  const history = Array.isArray(statusData?.history) ? statusData.history : [];

  return (
    <div className="mt-5 space-y-4">
      <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100">
        <div className="flex items-start gap-2">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          <div>
            <p className="font-bold">Autonomous AI Sandbox &amp; Direct Deploy</p>
            <p className="mt-1 text-xs text-amber-200/90">
              Runs inside an isolated Cloudflare Container (standard-2, $0 idle after 10m). Protected workers, migrations,
              email workers, workflows, and <code>.env*</code> files are hard-blocked. Final Git push runs only after checks,
              build, and direct deploy succeed.
            </p>
          </div>
        </div>
      </div>

      <form onSubmit={handleStart} className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold text-white">Start Deployment Job</h3>
          <button
            type="button"
            onClick={() => void loadStatus()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-300"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <label className="text-xs text-slate-400 sm:col-span-2">
            GitHub Repository URL
            <input
              type="url"
              required
              placeholder="https://github.com/owner/repo"
              value={repoUrl}
              onChange={(e) => setRepoUrl(e.target.value)}
              disabled={isRunning}
              className="mt-1 block w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white disabled:opacity-50"
            />
          </label>

          <label className="text-xs text-slate-400">
            Base Branch
            <input
              type="text"
              required
              value={baseBranch}
              onChange={(e) => setBaseBranch(e.target.value)}
              disabled={isRunning}
              className="mt-1 block w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white disabled:opacity-50"
            />
          </label>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs text-slate-400">
            Target Mode
            <select
              value={deployMode}
              onChange={(e) => setDeployMode(e.target.value)}
              disabled={isRunning}
              className="mt-1 block w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white disabled:opacity-50"
            >
              <option value="direct_and_push">Direct Deploy + Auto-Fix + Git Push ([skip ci])</option>
              <option value="push_only">Git Push Only</option>
            </select>
          </label>

          <label className="text-xs text-slate-400">
            Push Branch
            <select
              value={pushMode}
              onChange={(e) => {
                setPushMode(e.target.value);
                if (e.target.value !== 'main') setConfirmMainPush(false);
              }}
              disabled={isRunning}
              className="mt-1 block w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white disabled:opacity-50"
            >
              <option value="branch">sandbox/&lt;job-id&gt; (recommended)</option>
              <option value="main">main (direct push)</option>
            </select>
          </label>
        </div>

        {pushMode === 'main' && (
          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-100">
            <input
              type="checkbox"
              checked={confirmMainPush}
              onChange={(e) => setConfirmMainPush(e.target.checked)}
              disabled={isRunning}
              className="accent-rose-500"
            />
            <span>I confirm pushing verified commits directly to <strong>main</strong>.</span>
          </label>
        )}

        <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-300">
          <input
            type="checkbox"
            checked={skipCi}
            onChange={(e) => setSkipCi(e.target.checked)}
            disabled={isRunning}
            className="accent-cyan-500"
          />
          <span>Include <code>[skip ci]</code> in final commit message (prevents duplicate GitHub Actions deploy)</span>
        </label>

        <div className="rounded-lg border border-slate-800 bg-slate-950/60">
          <button
            type="button"
            onClick={() => setShowSecondary((cur) => !cur)}
            className="flex w-full items-center justify-between px-3 py-2 text-xs font-semibold text-slate-300"
          >
            <span>Optional Secondary Cloudflare Account &amp; Pages Project</span>
            {showSecondary ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          </button>
          {showSecondary && (
            <div className="grid gap-3 border-t border-slate-800 p-3 sm:grid-cols-3">
              <label className="text-xs text-slate-400">
                Secondary CF API Token (in-memory only)
                <input
                  type="password"
                  autoComplete="new-password"
                  placeholder="Cleared after submit"
                  value={secondaryCfToken}
                  onChange={(e) => setSecondaryCfToken(e.target.value)}
                  disabled={isRunning}
                  className="mt-1 block w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white disabled:opacity-50"
                />
              </label>
              <label className="text-xs text-slate-400">
                Secondary Account ID
                <input
                  type="text"
                  autoComplete="off"
                  placeholder="32-char hex account ID"
                  value={secondaryAccountId}
                  onChange={(e) => setSecondaryAccountId(e.target.value)}
                  disabled={isRunning}
                  className="mt-1 block w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white disabled:opacity-50"
                />
              </label>
              <label className="text-xs text-slate-400">
                Pages Project Name (optional)
                <input
                  type="text"
                  placeholder="my-pages-project"
                  value={pagesProject}
                  onChange={(e) => setPagesProject(e.target.value)}
                  disabled={isRunning}
                  className="mt-1 block w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white disabled:opacity-50"
                />
              </label>
            </div>
          )}
        </div>

        <label className="block text-xs text-slate-400">
          Task Prompt
          <textarea
            required
            rows={4}
            placeholder="Describe the scoped code change, fix, or feature to build, test, and deploy..."
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            disabled={isRunning}
            className="mt-1 block w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white disabled:opacity-50"
          />
        </label>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            disabled={isRunning || submitting}
            className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-4 py-2 text-xs font-bold text-white disabled:opacity-40"
          >
            {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
            {submitting ? 'Starting…' : 'Start Deploy Job'}
          </button>

          {isRunning && (
            <button
              type="button"
              onClick={() => void handleCancel()}
              disabled={cancelling}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/50 bg-rose-500/10 px-4 py-2 text-xs font-bold text-rose-200 disabled:opacity-40"
            >
              <Square className="h-3.5 w-3.5" />
              {cancelling ? 'Stopping…' : 'Cancel / Stop'}
            </button>
          )}
        </div>
      </form>

      {activeJob && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-sm font-bold text-white">
                Job {activeJob.id} · <span className="uppercase text-cyan-300">{activeJob.status}</span>
              </p>
              <p className="text-xs text-slate-400">
                {activeJob.repoDisplayUrl} → {activeJob.targetBranch}
                {activeJob.usedSecondaryAccount ? ' · Secondary CF Account (in-memory)' : ''}
              </p>
            </div>
            <span className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs font-bold text-slate-200">
              Attempt {Math.max(attempt, 0)} / {maxAttempts}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
            {STEPS.map(([key, label], idx) => {
              const done = activeJob.status === 'succeeded' || (currentIdx > idx && currentIdx !== -1);
              const active = ACTIVE_STATUSES.has(activeJob.status) && currentIdx === idx;
              return (
                <div
                  key={key}
                  className={`rounded-lg border px-2 py-1.5 text-[11px] font-semibold ${
                    done
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                      : active
                        ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-100'
                        : 'border-slate-800 bg-slate-950 text-slate-500'
                  }`}
                >
                  {label}
                </div>
              );
            })}
          </div>

          {activeJob.error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
              {activeJob.error}
            </div>
          )}

          <div className="rounded-lg border border-slate-800 bg-slate-950 p-3">
            <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold text-slate-400">
              <Terminal className="h-3.5 w-3.5" /> Redacted Execution Log
            </div>
            <div className="max-h-64 overflow-y-auto space-y-1 font-mono text-[11px] text-slate-200">
              {logs.length === 0 && <p className="text-slate-500">Waiting for logs…</p>}
              {logs.map((entry, idx) => (
                <div key={`${entry.ts}-${idx}`} className="break-words">
                  <span className="text-slate-500">{String(entry.ts || '').slice(11, 19)} </span>
                  <span>{entry.line}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {history.length > 0 && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 space-y-2">
          <h4 className="text-xs font-bold uppercase tracking-wide text-slate-400">Recent Jobs</h4>
          <div className="space-y-1.5 text-xs">
            {history.slice(0, 8).map((item) => (
              <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950 px-3 py-2">
                <div className="text-slate-200">
                  <span className="font-semibold text-white">{item.id}</span> · {item.targetBranch}
                  {item.commitSha ? ` · ${item.commitSha}` : ''}
                </div>
                <span className={`font-semibold uppercase ${
                  item.status === 'succeeded'
                    ? 'text-emerald-300'
                    : item.status === 'failed' || item.status === 'timed_out'
                      ? 'text-rose-300'
                      : 'text-slate-400'
                }`}>
                  {item.status} ({item.attempt}/{item.maxAttempts})
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
