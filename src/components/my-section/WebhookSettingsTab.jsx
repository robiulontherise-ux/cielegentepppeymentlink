import { useCallback, useEffect, useState } from 'react';
import { Inbox, Plus, Send, Trash2 } from 'lucide-react';
import { myApi } from '../../lib/sectionApi';
import {
  brandOptionKey,
  brandOptionLabel,
  brandOptionValue,
  isBrandFailed,
  isBrandProcessing,
} from '../../lib/brandSelection';

function isValidHttpsUrl(raw) {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export default function WebhookSettingsTab({
  brands = [],
  selectedBrandId = '',
  setSelectedBrandId,
  webhooks = [],
  setWebhooks,
  showToast,
}) {
  const [form, setForm] = useState({ brand_id: '', payload_url: '', webhook_secret: '' });
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingBrandId, setTestingBrandId] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);

  const activeBrandId = String(selectedBrandId || '');
  const activeSaved = webhooks.find((w) => String(w.brand_id) === activeBrandId) || null;

  const loadWebhooks = useCallback(async () => {
    setLoading(true);
    try {
      const list = await myApi.listWebhooks();
      setWebhooks(Array.isArray(list) ? list : []);
    } catch (error) {
      showToast(error?.message || 'Could not load webhook endpoints.', 'error');
    } finally {
      setLoading(false);
    }
  }, [setWebhooks, showToast]);

  useEffect(() => {
    loadWebhooks();
  }, [loadWebhooks]);

  useEffect(() => {
    setForm((prev) => ({
      ...prev,
      brand_id: activeBrandId,
      payload_url: activeSaved?.payload_url || '',
      webhook_secret: '',
    }));
  }, [activeBrandId, activeSaved?.payload_url]);

  async function handleSaveEndpoint() {
    const targetBrandId = activeBrandId || form.brand_id;
    if (!targetBrandId) {
      showToast('Please select a brand', 'error');
      return;
    }
    const cleanUrl = form.payload_url.trim();
    if (!cleanUrl) {
      showToast('Please enter a Payload URL', 'error');
      return;
    }
    if (!isValidHttpsUrl(cleanUrl)) {
      showToast('Payload URL must use https://', 'error');
      return;
    }
    const cleanSecret = form.webhook_secret.trim();
    if (cleanSecret && cleanSecret.length < 32) {
      showToast('Webhook secret must be at least 32 characters (or leave blank to keep/generate).', 'error');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        brand_id: targetBrandId,
        payload_url: cleanUrl,
      };
      if (cleanSecret) payload.webhook_secret = cleanSecret;
      const saved = await myApi.saveWebhook(payload);
      setWebhooks((prev) => {
        const rest = prev.filter((w) => String(w.brand_id) !== String(targetBrandId));
        return [...rest, saved];
      });
      setForm((prev) => ({ ...prev, payload_url: saved?.payload_url || cleanUrl, webhook_secret: '' }));
      showToast('Webhook endpoint saved securely!', 'success');
    } catch (error) {
      showToast(error?.message || 'Failed to save webhook endpoint.', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleTestWebhook(wh) {
    const brandId = String(wh?.brand_id || '');
    if (!brandId) return;
    setTestingBrandId(brandId);
    try {
      const res = await myApi.testWebhook(brandId);
      if (res?.webhook) {
        setWebhooks((prev) =>
          prev.map((item) => (String(item.brand_id) === brandId ? res.webhook : item)),
        );
      }
      const statusCode = Number(res?.status || 0);
      if (res?.ok) {
        showToast(`Test webhook delivered (HTTP ${statusCode}).`, 'success');
      } else {
        showToast(
          statusCode > 0
            ? `Test webhook returned HTTP ${statusCode}.`
            : `Test webhook failed (${res?.error || 'network error'}).`,
          'error',
        );
      }
    } catch (error) {
      const statusCode = Number(error?.status || 0);
      showToast(
        statusCode > 0
          ? `${error?.message || 'Test webhook failed.'} (HTTP ${statusCode})`
          : (error?.message || 'Test webhook failed.'),
        'error',
      );
    } finally {
      setTestingBrandId('');
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    const brandId = String(deleteTarget.brand_id || '');
    setDeleting(true);
    try {
      await myApi.deleteWebhook(brandId);
      setWebhooks((prev) => prev.filter((w) => String(w.brand_id) !== brandId));
      setDeleteTarget(null);
      showToast('Webhook endpoint removed.', 'success');
    } catch (error) {
      showToast(error?.message || 'Failed to delete webhook endpoint.', 'error');
    } finally {
      setDeleting(false);
    }
  }

  const secretPlaceholder = activeSaved?.has_secret
    ? `Saved (${activeSaved.secret_hint || '••••'}) — leave blank to keep`
    : 'Optional: 32+ char secret (auto-generated if blank)';

  return (
    <div className="ms-container ms-narrow ms-stack-lg">
      <div>
        <h2 className="ms-heading-lg ms-mb-xs">Webhook Settings</h2>
        <p className="ms-muted-sm">Configure endpoints that receive matched payment events from Social Agent.</p>
      </div>

      <div className="ms-panel">
        <div className="ms-panel-head">
          <h3>Add Webhook Endpoint</h3>
          <p className="ms-muted-sm">One endpoint is allowed per brand. Only public HTTPS URLs are accepted.</p>
        </div>

        <div className="ms-stack-md">
          <label className="ms-field">
            <span>Brand</span>
            <select
              value={activeBrandId}
              onChange={(e) => {
                setSelectedBrandId?.(e.target.value);
              }}
            >
              <option value="">Select a brand</option>
              {brands.map((b, idx) => (
                <option
                  key={brandOptionKey(b, idx)}
                  value={brandOptionValue(b)}
                  disabled={isBrandProcessing(b) || isBrandFailed(b) || !b?.id}
                >
                  {brandOptionLabel(b)}
                </option>
              ))}
            </select>
          </label>

          <div className="ms-two-col-grid">
            <label className="ms-field">
              <span>Payload URL</span>
              <input
                type="url"
                placeholder="https://example.com/webhook"
                value={form.payload_url}
                onChange={(e) => setForm({ ...form, payload_url: e.target.value })}
              />
            </label>
            <label className="ms-field">
              <span>Webhook Secret (write-only)</span>
              <input
                type="password"
                autoComplete="new-password"
                placeholder={secretPlaceholder}
                value={form.webhook_secret}
                onChange={(e) => setForm({ ...form, webhook_secret: e.target.value })}
              />
            </label>
          </div>

          <div className="ms-right-row">
            <button
              type="button"
              className="ms-btn ms-btn-emerald"
              disabled={saving}
              onClick={handleSaveEndpoint}
            >
              <Plus size={16} /> {saving ? 'Saving...' : 'Save Endpoint'}
            </button>
          </div>
        </div>
      </div>

      <div className="ms-card-table">
        <div className="ms-table-scroll">
          <table className="ms-table">
            <thead>
              <tr>
                <th>Brand</th>
                <th>URL</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {loading && webhooks.length === 0 ? (
                <tr>
                  <td colSpan={4} className="ms-table-empty">
                    <div className="ms-empty-centered">
                      <span>Loading endpoints...</span>
                    </div>
                  </td>
                </tr>
              ) : webhooks.length === 0 ? (
                <tr>
                  <td colSpan={4} className="ms-table-empty">
                    <div className="ms-empty-centered">
                      <Inbox size={32} className="ms-opacity-soft" />
                      <span>No endpoints configured.</span>
                    </div>
                  </td>
                </tr>
              ) : (
                webhooks.map((wh, idx) => {
                  const matchedBrand = brands.find((b) => String(b.id) === String(wh.brand_id));
                  const brandName = matchedBrand?.name || wh.brand_name || 'Brand';
                  const isTesting = testingBrandId === String(wh.brand_id);
                  const hasTest = wh.last_test_status !== null && wh.last_test_status !== undefined;
                  return (
                    <tr key={wh.id || wh.brand_id || idx}>
                      <td className="ms-strong-white">{brandName}</td>
                      <td className="ms-url-cell">{wh.payload_url}</td>
                      <td>
                        <span className="ms-status-pill completed">
                          <span className="ms-pulse-dot" /> Active
                        </span>
                        {hasTest && (
                          <div className="ms-muted-sm">
                            Last test: HTTP {wh.last_test_status}
                          </div>
                        )}
                      </td>
                      <td>
                        <div className="ms-inline-input">
                          <button
                            type="button"
                            className="ms-btn ms-btn-slate"
                            title="Send Test Webhook"
                            disabled={isTesting}
                            onClick={() => handleTestWebhook(wh)}
                          >
                            <Send size={14} /> {isTesting ? 'Sending...' : 'Send Test Webhook'}
                          </button>
                          <button
                            type="button"
                            className="ms-icon-btn danger"
                            title="Delete Endpoint"
                            onClick={() => setDeleteTarget(wh)}
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {deleteTarget && (
        <div className="ms-modal-backdrop" role="dialog" aria-modal="true">
          <div className="ms-modal-panel ms-modal-sm">
            <div className="ms-modal-body">
              <h3 className="ms-danger-title">Delete Webhook Endpoint</h3>
              <p className="ms-muted-md">
                Are you sure you want to remove <strong>{deleteTarget.payload_url}</strong>?
              </p>
            </div>
            <div className="ms-modal-foot">
              <button type="button" className="ms-btn ms-btn-slate" disabled={deleting} onClick={() => setDeleteTarget(null)}>
                Cancel
              </button>
              <button type="button" className="ms-btn ms-btn-danger" disabled={deleting} onClick={confirmDelete}>
                {deleting ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
