import { useEffect, useState } from 'react';
import { CheckCircle2, Copy, Inbox, Plus, Trash2 } from 'lucide-react';
import { copyToClipboard, generateSecureToken } from './shared';
import {
  brandOptionKey,
  brandOptionLabel,
  brandOptionValue,
  isBrandFailed,
  isBrandProcessing,
} from '../../lib/brandSelection';

export default function WebhookSettingsTab({
  brands = [],
  selectedBrandId = '',
  setSelectedBrandId,
  webhooks = [],
  setWebhooks,
  showToast,
}) {
  const [form, setForm] = useState({ brand_id: '', payload_url: '', webhook_secret: '' });
  const [saving, setSaving] = useState(false);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);

  const activeBrandId = String(selectedBrandId || '');

  useEffect(() => {
    const selectedBrand = brands.find((b) => String(b.id) === activeBrandId);
    setForm((prev) => {
      const nextSecret = selectedBrand?.webhook_secret || '';
      if (prev.brand_id === activeBrandId && prev.webhook_secret === nextSecret) return prev;
      return { ...prev, brand_id: activeBrandId, webhook_secret: nextSecret };
    });
  }, [activeBrandId, brands]);

  function handleSaveEndpoint() {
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
    if (!cleanUrl.startsWith('http://') && !cleanUrl.startsWith('https://')) {
      showToast('Payload URL must start with http:// or https://', 'error');
      return;
    }

    const selectedBrand = brands.find((b) => String(b.id) === String(targetBrandId));
    const secret = form.webhook_secret || selectedBrand?.webhook_secret || '';

    setSaving(true);
    setWebhooks((prev) => {
      const existing = prev.find((w) => String(w.brand_id) === String(targetBrandId));
      if (existing) {
        return prev.map((w) =>
          String(w.brand_id) === String(targetBrandId)
            ? { ...w, payload_url: cleanUrl, webhook_secret: secret, updated_at: new Date().toISOString() }
            : w,
        );
      }
      return [
        ...prev,
        {
          id: generateSecureToken('wh_', 8),
          brand_id: targetBrandId,
          brand_name: selectedBrand?.name || 'Brand',
          payload_url: cleanUrl,
          webhook_secret: secret,
          created_at: new Date().toISOString(),
        },
      ];
    });
    setSaving(false);
    setForm((prev) => ({ ...prev, payload_url: '' }));
    showToast('Webhook endpoint saved successfully!', 'success');
  }

  async function handleCopySecret() {
    if (!form.webhook_secret) return;
    const ok = await copyToClipboard(form.webhook_secret);
    if (ok) {
      setCopiedSecret(true);
      showToast('Copied!', 'success');
      setTimeout(() => setCopiedSecret(false), 2000);
    } else {
      showToast('Failed to copy!', 'error');
    }
  }

  function confirmDelete() {
    if (!deleteTarget) return;
    setWebhooks((prev) => prev.filter((w) => String(w.id) !== String(deleteTarget.id)));
    setDeleteTarget(null);
    showToast('Webhook endpoint removed.', 'success');
  }

  return (
    <div className="ms-container ms-narrow ms-stack-lg">
      <div>
        <h2 className="ms-heading-lg ms-mb-xs">Webhook Settings</h2>
        <p className="ms-muted-sm">Configure endpoints that receive matched payment events from Social Agent.</p>
      </div>

      <div className="ms-panel">
        <div className="ms-panel-head">
          <h3>Add Webhook Endpoint</h3>
          <p className="ms-muted-sm">One endpoint is allowed per brand, and the endpoint domain must match the brand domain.</p>
        </div>

        <div className="ms-stack-md">
          <label className="ms-field">
            <span>Brand</span>
            <select
              value={activeBrandId}
              onChange={(e) => {
                const nextBrandId = e.target.value;
                const selectedBrand = brands.find((b) => String(b.id) === String(nextBrandId));
                setSelectedBrandId?.(nextBrandId);
                setForm({
                  ...form,
                  brand_id: nextBrandId,
                  webhook_secret: selectedBrand?.webhook_secret || '',
                });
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
            <div className="ms-field">
              <span>Webhook Secret</span>
              <div className="ms-inline-input">
                <input
                  type="text"
                  placeholder="Select a brand to view secret"
                  value={form.webhook_secret}
                  readOnly
                  className="ms-readonly"
                />
                <button
                  type="button"
                  className="ms-btn ms-btn-slate-icon"
                  title="Copy Secret"
                  disabled={!form.webhook_secret}
                  onClick={handleCopySecret}
                >
                  {copiedSecret ? <CheckCircle2 size={16} className="ms-text-emerald" /> : <Copy size={16} />}
                </button>
              </div>
            </div>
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
              {webhooks.length === 0 ? (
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
                  return (
                    <tr key={wh.id || idx}>
                      <td className="ms-strong-white">{brandName}</td>
                      <td className="ms-url-cell">{wh.payload_url}</td>
                      <td>
                        <span className="ms-status-pill completed">
                          <span className="ms-pulse-dot" /> Active
                        </span>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="ms-icon-btn danger"
                          title="Delete Endpoint"
                          onClick={() => setDeleteTarget(wh)}
                        >
                          <Trash2 size={16} />
                        </button>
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
              <button type="button" className="ms-btn ms-btn-slate" onClick={() => setDeleteTarget(null)}>
                Cancel
              </button>
              <button type="button" className="ms-btn ms-btn-danger" onClick={confirmDelete}>
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
