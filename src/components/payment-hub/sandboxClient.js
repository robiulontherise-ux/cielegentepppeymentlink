// Browser client for `sandbox-deploy-worker` (same-origin `/api/sandbox/*`).
// Every request carries the authworker session JWT/cookie + `x-requested-with`
// CSRF header. Optional secondary Cloudflare credentials are sent ONLY in the
// single POST body and are never stored in browser storage.

import { getBillingSessionToken } from '../my-section/billingClient';

const SANDBOX_BASE = String(import.meta?.env?.VITE_SANDBOX_WORKER_URL || '/api/sandbox').replace(/\/+$/, '');

async function sandboxRequest(path, options = {}) {
  const headers = { 'x-requested-with': 'sa-sandbox', accept: 'application/json' };
  const token = getBillingSessionToken();
  if (token) headers.authorization = `Bearer ${token}`;
  let body;
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const response = await fetch(`${SANDBOX_BASE}${path}`, {
    method: options.method || 'GET',
    headers,
    credentials: 'include',
    body,
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data: data || {} };
}

export const fetchSandboxStatus = () => sandboxRequest('/status');

export const startSandboxJob = (payload) => sandboxRequest('/jobs', {
  method: 'POST',
  body: payload,
});

export const cancelSandboxJob = (jobId) => sandboxRequest(
  `/jobs/${encodeURIComponent(String(jobId || ''))}/cancel`,
  { method: 'POST', body: {} },
);

export default {
  fetchSandboxStatus,
  startSandboxJob,
  cancelSandboxJob,
};
