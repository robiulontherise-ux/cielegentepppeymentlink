import { useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Download,
  RefreshCw,
  Settings,
  Smartphone,
  Trash2,
  Video,
} from 'lucide-react';
import { AFRICA_COUNTRIES, ASIA_COUNTRIES } from '../../lib/countries';
import { copyToClipboard, generateSecureToken } from './shared';

export default function AppsTab({
  user,
  brands = [],
  devices = [],
  setDevices,
  hmacSecret,
  setHmacSecret,
  forwarderSettings,
  showToast,
}) {
  const [copiedField, setCopiedField] = useState('');
  const [newDeviceInput, setNewDeviceInput] = useState('');
  const [newDeviceBrandId, setNewDeviceBrandId] = useState('');
  const [newDeviceCountry, setNewDeviceCountry] = useState('Bangladesh');
  const [deviceToDelete, setDeviceToDelete] = useState(null);
  const [deleteDeviceInput, setDeleteDeviceInput] = useState('');

  const userId = user?.id || user?.email || 'USER_ID';
  const displayHmac = hmacSecret || 'HMAC_SECRET';
  const apkDownloadUrl = 'https://github.com/robiulontherise-ux/mecopay.apk/raw/refs/heads/main/app-release.apk';
  const videoGuideUrl = '#';

  async function handleCopy(text, fieldKey) {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedField(fieldKey);
      showToast('Copied!', 'success');
      setTimeout(() => setCopiedField(''), 2000);
    } else {
      showToast('Failed to copy!', 'error');
    }
  }

  function handleRegenerateHmac() {
    setHmacSecret(generateSecureToken('whsec_', 16));
    showToast('HMAC Secret regenerated!', 'success');
  }

  function handleAddDevice() {
    const trimmed = newDeviceInput.trim();
    if (!trimmed) {
      showToast('Please enter a device name', 'error');
      return;
    }
    const exists = devices.some(
      (d) => (typeof d === 'string' ? d : d.device_id).toLowerCase() === trimmed.toLowerCase(),
    );
    if (exists) {
      showToast('Device already exists', 'error');
      return;
    }
    const targetBrandId = newDeviceBrandId || (brands[0]?.id ? String(brands[0].id) : 'default');
    const brandDeviceCount = devices.filter(
      (d) => typeof d === 'object' && String(d.brand_id) === String(targetBrandId),
    ).length;
    if (brandDeviceCount >= 2) {
      showToast('Maximum 2 devices allowed per brand.', 'error');
      return;
    }
    setDevices((prev) => [
      ...prev,
      {
        device_id: trimmed,
        brand_id: targetBrandId,
        country: newDeviceCountry || 'Bangladesh',
        connected: false,
        created_at: new Date().toISOString(),
      },
    ]);
    setNewDeviceInput('');
    showToast('Device created and saved!', 'success');
  }

  function confirmDeleteDevice() {
    if (deleteDeviceInput !== 'delete' || !deviceToDelete) return;
    setDevices((prev) =>
      prev.filter((d) => (typeof d === 'string' ? d : d.device_id) !== deviceToDelete),
    );
    setDeviceToDelete(null);
    setDeleteDeviceInput('');
    showToast('Device deleted successfully', 'success');
  }

  const webhookFullUrl = `${forwarderSettings.webhook_edge_url}?user_id=${encodeURIComponent(userId)}`;

  return (
    <div className="ms-container ms-narrow ms-stack-lg">
      <div>
        <h2 className="ms-heading-lg ms-flex-head ms-mb-xs">
          <Smartphone size={26} className="ms-text-emerald" />
          MecoPay Sync App (Android)
        </h2>
        <p className="ms-muted-sm">অ্যান্ড্রয়েড অ্যাপ ডাউনলোড, লাইভ সিঙ্ক তথ্য এবং ডিভাইস ম্যানেজমেন্ট।</p>
      </div>

      <div className="ms-panel ms-stack-md">
        <div>
          <span className="ms-badge-emerald-outline">Official Android App v2.5</span>
          <h3 className="ms-subheading ms-flex-head ms-mt-sm">
            <Smartphone size={18} className="ms-text-emerald" /> MecoPay Sync App
          </h3>
          <p className="ms-muted-xs">
            আপনার মোবাইল থেকে পেমেন্ট ভেরিফাই করতে অ্যাপটি ডাউনলোড করুন। নিচের সেটআপ গাইড অনুযায়ী অ্যাপ কনফিগার করুন।
          </p>
        </div>
        <div className="ms-two-col-grid">
          <a href={apkDownloadUrl} target="_blank" rel="noopener noreferrer" className="ms-btn ms-btn-emerald-lg">
            <Download size={16} /> Download App (APK)
          </a>
          <a
            href={videoGuideUrl}
            onClick={(e) => {
              if (videoGuideUrl === '#') {
                e.preventDefault();
                showToast('Setup video guide will be published soon.', 'success');
              }
            }}
            className="ms-btn ms-btn-slate-lg"
          >
            <Video size={16} /> App Setup Guide Video
          </a>
        </div>
      </div>

      <div className="ms-panel ms-stack-lg">
        <div className="ms-panel-head-split">
          <h3 className="ms-subheading ms-flex-head">
            <Settings size={19} className="ms-text-purple" />
            Setup Link &amp; Information (Dynamic App Config)
          </h3>
          <div className="ms-chip-group">
            <span className="ms-badge-emerald-outline">
              <CheckCircle2 size={12} /> App Auto-Sync Active
            </span>
            <span className="ms-badge-blue-outline">User ID &amp; HMAC Connected</span>
          </div>
        </div>

        <div className="ms-info-banner">
          <p>
            <strong>স্মার্ট অটো সিঙ্ক:</strong> অ্যাপে আপনার অ্যাকাউন্ট লগইন করলেই এই বক্সগুলোর তথ্য স্বয়ংক্রিয়ভাবে অ্যাপে সেট হয়ে যাবে। ম্যানুয়াল সেটআপের ক্ষেত্রে নিচের তথ্যগুলো কপি করে ব্যবহার করতে পারেন।
          </p>
          <p className="ms-muted-xs">
            অ্যাডমিন প্যানেলে কোনো পরিবর্তন করা হলে আপনার অ্যাপ স্বয়ংক্রিয়ভাবে আপডেট গ্রহণ করবে।
          </p>
        </div>

        <div className="ms-stack-md">
          <div className="ms-copy-block">
            <div className="ms-copy-label-row">
              <span>Sender Number (Box)</span>
              <em className="ms-text-purple">Dynamic Live Setting</em>
            </div>
            <div className="ms-copy-box">
              <code>{forwarderSettings.sender_number}</code>
              <button
                type="button"
                className="ms-copy-btn"
                onClick={() => handleCopy(forwarderSettings.sender_number, 'sender')}
              >
                {copiedField === 'sender' ? (
                  <>
                    <CheckCircle2 size={14} className="ms-text-emerald" /> Copied!
                  </>
                ) : (
                  <>
                    <Copy size={14} /> Copy
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="ms-copy-block">
            <div className="ms-copy-label-row">
              <span>Text Filter (Box)</span>
              <em className="ms-text-purple">Regex Pattern</em>
            </div>
            <div className="ms-copy-box">
              <code>{forwarderSettings.text_filter}</code>
              <button
                type="button"
                className="ms-copy-btn"
                onClick={() => handleCopy(forwarderSettings.text_filter, 'filter')}
              >
                {copiedField === 'filter' ? (
                  <>
                    <CheckCircle2 size={14} className="ms-text-emerald" /> Copied!
                  </>
                ) : (
                  <>
                    <Copy size={14} /> Copy
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="ms-copy-block">
            <div className="ms-copy-label-row">
              <span>Webhook URL (Edge Function + User ID)</span>
              <em className="ms-text-emerald">Dynamic Live Sync</em>
            </div>
            <div className="ms-copy-box">
              <code className="ms-text-emerald">{webhookFullUrl}</code>
              <button type="button" className="ms-copy-btn" onClick={() => handleCopy(webhookFullUrl, 'webhook')}>
                {copiedField === 'webhook' ? (
                  <>
                    <CheckCircle2 size={14} className="ms-text-emerald" /> Copied!
                  </>
                ) : (
                  <>
                    <Copy size={14} /> Copy
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="ms-copy-block">
            <div className="ms-copy-label-row">
              <span>Headers (Box)</span>
            </div>
            <div className="ms-copy-box">
              <pre>{forwarderSettings.headers}</pre>
              <button
                type="button"
                className="ms-copy-btn"
                onClick={() => handleCopy(forwarderSettings.headers, 'headers')}
              >
                {copiedField === 'headers' ? (
                  <>
                    <CheckCircle2 size={14} className="ms-text-emerald" /> Copied!
                  </>
                ) : (
                  <>
                    <Copy size={14} /> Copy
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="ms-copy-block">
            <div className="ms-copy-label-row">
              <span>JSON Payload Template</span>
            </div>
            <div className="ms-copy-box">
              <pre>{forwarderSettings.json_payload_template}</pre>
              <button
                type="button"
                className="ms-copy-btn"
                onClick={() => handleCopy(forwarderSettings.json_payload_template, 'payload')}
              >
                {copiedField === 'payload' ? (
                  <>
                    <CheckCircle2 size={14} className="ms-text-emerald" /> Copied!
                  </>
                ) : (
                  <>
                    <Copy size={14} /> Copy
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="ms-copy-block">
            <div className="ms-copy-label-row">
              <span>HMAC Secret (Box)</span>
              <button type="button" className="ms-regen-btn" onClick={handleRegenerateHmac}>
                <RefreshCw size={12} /> Regenerate
              </button>
            </div>
            <div className="ms-copy-box">
              <code className="ms-text-purple">{displayHmac}</code>
              <button type="button" className="ms-copy-btn" onClick={() => handleCopy(displayHmac, 'hmac')}>
                {copiedField === 'hmac' ? (
                  <>
                    <CheckCircle2 size={14} className="ms-text-emerald" /> Copied!
                  </>
                ) : (
                  <>
                    <Copy size={14} /> Copy
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="ms-copy-block">
            <div className="ms-copy-label-row">
              <span>WebSocket Realtime URL (Direct Realtime Connection)</span>
              <em className="ms-text-emerald">channel={forwarderSettings.ws_channel}</em>
            </div>

            <div className="ms-stack-sm ms-mb-sm">
              {devices.length === 0 ? (
                <div className="ms-empty-box">
                  No devices added yet. Enter a phone name below to generate a WebSocket URL and save.
                </div>
              ) : (
                devices.map((dev, idx) => {
                  const deviceName = typeof dev === 'string' ? dev : dev.device_id;
                  const brandId = (typeof dev === 'object' && dev.brand_id) || brands[0]?.id || 'default';
                  const wsRealtimeUrl = `wss://${forwarderSettings.project_url}/realtime/v1/websocket?vsn=1.0.0&channel=${encodeURIComponent(forwarderSettings.ws_channel)}&user_id=${encodeURIComponent(userId)}&brand_id=${encodeURIComponent(brandId)}&device_id=${encodeURIComponent(deviceName)}`;

                  return (
                    <div key={deviceName || idx} className="ms-ws-device-card">
                      <div className="ms-ws-meta">
                        <div className="ms-ws-badges">
                          <strong className="ms-text-purple">Device: {deviceName}</strong>
                          <span className="ms-mini-tag purple">WebSocket</span>
                          <span className="ms-mini-tag emerald">Synced</span>
                        </div>
                        <code className="ms-text-emerald">{wsRealtimeUrl}</code>
                      </div>
                      <div className="ms-ws-actions">
                        <button
                          type="button"
                          className="ms-copy-btn"
                          onClick={() => handleCopy(wsRealtimeUrl, `ws-${idx}`)}
                        >
                          {copiedField === `ws-${idx}` ? (
                            <>
                              <CheckCircle2 size={14} className="ms-text-emerald" /> Copied!
                            </>
                          ) : (
                            <>
                              <Copy size={14} /> Copy
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          className="ms-copy-btn danger"
                          title="Delete Device"
                          onClick={() => {
                            setDeviceToDelete(deviceName);
                            setDeleteDeviceInput('');
                          }}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="ms-add-device-box">
              <div className="ms-add-device-title">Add New Phone / SMS Device (Max 2 per Brand)</div>
              <div className="ms-three-col-grid">
                <label className="ms-field">
                  <span>Device Name</span>
                  <input
                    type="text"
                    placeholder="e.g. Walton Primo, Samsung S23"
                    value={newDeviceInput}
                    onChange={(e) => setNewDeviceInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleAddDevice();
                    }}
                  />
                </label>
                <label className="ms-field">
                  <span>Select Brand</span>
                  <select
                    value={newDeviceBrandId || (brands[0]?.id ? String(brands[0].id) : '')}
                    onChange={(e) => setNewDeviceBrandId(e.target.value)}
                  >
                    {brands.length > 0 ? (
                      brands.map((b) => (
                        <option key={b.id} value={String(b.id)}>
                          {b.name || `Brand #${b.id}`}
                        </option>
                      ))
                    ) : (
                      <option value="">Default Brand</option>
                    )}
                  </select>
                </label>
                <label className="ms-field">
                  <span>Select Country</span>
                  <select value={newDeviceCountry} onChange={(e) => setNewDeviceCountry(e.target.value)}>
                    <optgroup label="Asia">
                      {ASIA_COUNTRIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Africa">
                      {AFRICA_COUNTRIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </label>
              </div>
              <div className="ms-right-row">
                <button type="button" className="ms-btn ms-btn-purple" onClick={handleAddDevice}>
                  Create Device
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {deviceToDelete && (
        <div className="ms-modal-backdrop" role="dialog" aria-modal="true">
          <div className="ms-modal-panel ms-modal-sm">
            <div className="ms-modal-head">
              <h2>Delete Device</h2>
            </div>
            <div className="ms-modal-body ms-stack-sm">
              <p className="ms-muted-md">
                You are about to delete device <strong>{deviceToDelete}</strong>.
              </p>
              <label className="ms-field">
                <span>
                  Type <strong className="ms-text-rose">delete</strong> to confirm:
                </span>
                <input
                  type="text"
                  value={deleteDeviceInput}
                  onChange={(e) => setDeleteDeviceInput(e.target.value)}
                  placeholder="delete"
                />
              </label>
            </div>
            <div className="ms-modal-foot">
              <button type="button" className="ms-btn ms-btn-slate" onClick={() => setDeviceToDelete(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="ms-btn ms-btn-danger"
                disabled={deleteDeviceInput !== 'delete'}
                onClick={confirmDeleteDevice}
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
