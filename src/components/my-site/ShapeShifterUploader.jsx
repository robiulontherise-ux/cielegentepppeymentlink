// Prompt 6 — ShapeShifter image uploader (Round Corners + Circle Crop).
//
// Clean React component: no window.alert, no global CSS leak (all styles are
// inline/scoped under `.ss-root`). Two tabs:
//   1. Round Corners — slider 0–100 mapped to 0–50% radius, live transparent
//      checkerboard preview.
//   2. Circle Crop — auto-centered circular clip (diameter = min(w, h)).
//
// Primary path: render on HTML5 <canvas> and upload the cropped transparent
// PNG through the existing No-Code R2 endpoint (`uploadEditorImage`).
// Fallback: the caller stores `{ shape, radius_pct }` metadata and renders
// CSS masking (border-radius / clip-path + object-cover) so edges blend
// cleanly with zero harsh box edges.

import { useCallback, useEffect, useRef, useState } from 'react';
import { uploadEditorImage } from '../../mysite/lib/r2Storage';

export function roundRadiusPct(slider) {
  const numeric = Number(slider);
  if (!Number.isFinite(numeric)) return 0;
  const clamped = Math.min(100, Math.max(0, numeric));
  return Math.round((clamped / 100) * 50 * 100) / 100;
}

export function circleCropRect(width, height) {
  const w = Math.max(0, Number(width) || 0);
  const h = Math.max(0, Number(height) || 0);
  const diameter = Math.min(w, h);
  return {
    diameter,
    radius: diameter / 2,
    offset_x: Math.max(0, (w - diameter) / 2),
    offset_y: Math.max(0, (h - diameter) / 2),
    width: w,
    height: h,
  };
}

export function normalizeShapeMetadata(raw = {}) {
  const shape = String(raw?.shape || '').trim().toLowerCase();
  if (shape === 'circle') return { shape: 'circle', radius_pct: 50 };
  if (shape === 'round') return { shape: 'round', radius_pct: roundRadiusPct(raw?.radius_pct ?? raw?.slider) };
  return { shape: 'none', radius_pct: 0 };
}

export function shapeCss(metadata) {
  const meta = normalizeShapeMetadata(metadata);
  if (meta.shape === 'circle') return 'border-radius:50%;clip-path:circle(50% at 50% 50%);object-fit:cover;';
  if (meta.shape === 'round' && meta.radius_pct > 0) return `border-radius:${meta.radius_pct}%;object-fit:cover;`;
  return 'object-fit:cover;';
}

const CHECKER = 'background-image:linear-gradient(45deg,#2a2a33 25%,transparent 25%),linear-gradient(-45deg,#2a2a33 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#2a2a33 75%),linear-gradient(-45deg,transparent 75%,#2a2a33 75%);background-size:16px 16px;background-position:0 0,0 8px,8px -8px,-8px 0;background-color:#17171d;';

export default function ShapeShifterUploader({
  site = null,
  folder = 'posts',
  onUploaded,
  onShapeChange,
  initialShape = null,
}) {
  const [tab, setTab] = useState('round');
  const [slider, setSlider] = useState(40);
  const [sourceUrl, setSourceUrl] = useState('');
  const [sourceSize, setSourceSize] = useState({ width: 0, height: 0 });
  const [previewUrl, setPreviewUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [doneUrl, setDoneUrl] = useState('');
  const fileRef = useRef(null);
  const canvasRef = useRef(null);

  useEffect(() => {
    if (initialShape && typeof initialShape === 'object') {
      const meta = normalizeShapeMetadata(initialShape);
      if (meta.shape === 'circle') setTab('circle');
      if (meta.shape === 'round') {
        setTab('round');
        setSlider(Math.min(100, Math.round((meta.radius_pct / 50) * 100)));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const metadata = tab === 'circle'
    ? { shape: 'circle', radius_pct: 50 }
    : tab === 'square'
      ? { shape: 'none', radius_pct: 0 }
      : { shape: 'round', radius_pct: roundRadiusPct(slider) };

  const emitShape = useCallback((meta) => {
    if (typeof onShapeChange === 'function') onShapeChange(meta);
  }, [onShapeChange]);

  useEffect(() => { emitShape(metadata); }, [metadata.shape, metadata.radius_pct, emitShape]);

  const renderPreview = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !sourceUrl) return;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (!w || !h) return;
      setSourceSize({ width: w, height: h });
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      if (tab === 'circle') {
        const rect = circleCropRect(w, h);
        canvas.width = rect.diameter;
        canvas.height = rect.diameter;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.save();
        ctx.beginPath();
        ctx.arc(rect.diameter / 2, rect.diameter / 2, rect.radius, 0, Math.PI * 2);
        ctx.closePath();
        ctx.clip();
        ctx.drawImage(img, -rect.offset_x, -rect.offset_y, w, h);
        ctx.restore();
      } else {
        canvas.width = w;
        canvas.height = h;
        ctx.clearRect(0, 0, w, h);
        const pct = tab === 'square' ? 0 : roundRadiusPct(slider) / 100;
        const radius = pct * Math.min(w, h);
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(0, 0, w, h, radius);
        ctx.closePath();
        ctx.clip();
        ctx.drawImage(img, 0, 0, w, h);
        ctx.restore();
      }
      try {
        setPreviewUrl(canvas.toDataURL('image/png'));
      } catch {
        setPreviewUrl('');
      }
    };
    img.src = sourceUrl;
  }, [sourceUrl, tab, slider]);

  useEffect(() => { renderPreview(); }, [renderPreview]);

  function handleFile(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    setError('');
    setDoneUrl('');
    const reader = new FileReader();
    reader.onload = () => setSourceUrl(String(reader.result || ''));
    reader.readAsDataURL(file);
  }

  async function handleUpload() {
    setError('');
    const canvas = canvasRef.current;
    if (!canvas || !sourceUrl) {
      setError('Choose an image first.');
      return;
    }
    setBusy(true);
    try {
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('Could not render the cropped image.');
      const file = new File([blob], `shaped-${Date.now()}.png`, { type: 'image/png' });
      const { url } = await uploadEditorImage(file, folder, site);
      if (!url) throw new Error('The upload returned no URL.');
      setDoneUrl(url);
      if (typeof onUploaded === 'function') onUploaded({ url, shape: metadata, provider: 'canvas_png' });
    } catch (err) {
      // Fallback: keep the metadata so the storefront can mask with CSS.
      setError(`Canvas upload failed (${err?.message || 'error'}). The shape metadata will be saved instead — the image still blends cleanly via CSS masking.`);
      if (typeof onUploaded === 'function') onUploaded({ url: sourceUrl, shape: metadata, provider: 'metadata_fallback' });
    } finally {
      setBusy(false);
    }
  }

  const tabStyle = (active) => ({
    padding: '6px 14px', borderRadius: 999, fontSize: 12, fontWeight: 700, cursor: 'pointer',
    border: active ? '1px solid #10b981' : '1px solid rgba(255,255,255,.18)',
    background: active ? 'rgba(16,185,129,.16)' : 'transparent',
    color: active ? '#34d399' : '#d4d4d8',
  });

  return (
    <div className="ss-root" style={{ border: '1px solid rgba(255,255,255,.12)', borderRadius: 16, padding: 16, background: '#0b0b10' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" style={tabStyle(tab === 'square')} onClick={() => { setTab('square'); setSlider(0); }}>Square</button>
        <button type="button" style={tabStyle(tab === 'round')} onClick={() => setTab('round')}>Round Corners</button>
        <button type="button" style={tabStyle(tab === 'circle')} onClick={() => setTab('circle')}>Circle Crop</button>
        <input ref={fileRef} type="file" accept="image/*" onChange={handleFile} style={{ display: 'none' }} />
        <button
          type="button"
          onClick={() => fileRef.current && fileRef.current.click()}
          style={{ padding: '6px 14px', borderRadius: 999, fontSize: 12, fontWeight: 700, cursor: 'pointer', border: '1px solid rgba(255,255,255,.18)', background: '#1c1c24', color: '#e4e4e7' }}
        >
          Choose image
        </button>
      </div>

      {tab === 'round' && (
        <div style={{ marginTop: 14 }}>
          <label style={{ display: 'block', fontSize: 12, color: '#a1a1aa', marginBottom: 6 }}>
            Corner roundness: {slider} → {roundRadiusPct(slider)}% radius
          </label>
          <input
            type="range" min="0" max="100" value={slider}
            onChange={(e) => setSlider(Number(e.target.value))}
            style={{ width: '100%', accentColor: '#10b981' }}
            aria-label="Round corners slider"
          />
        </div>
      )}

      <div style={{ marginTop: 14, borderRadius: 12, overflow: 'hidden', minHeight: 140, display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#17171d' }}>
        <div style={{ backgroundImage: 'linear-gradient(45deg,#2a2a33 25%,transparent 25%),linear-gradient(-45deg,#2a2a33 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#2a2a33 75%),linear-gradient(-45deg,transparent 75%,#2a2a33 75%)', backgroundSize: '16px 16px', backgroundPosition: '0 0,0 8px,8px -8px,-8px 0', backgroundColor: '#17171d', width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }}>
          {previewUrl ? (
            <img src={previewUrl} alt="Shape preview" style={{ maxWidth: '100%', maxHeight: 260, display: 'block' }} />
          ) : (
            <span style={{ color: '#71717a', fontSize: 12 }}>Transparent preview — choose an image to see the shape.</span>
          )}
        </div>
      </div>
      <canvas ref={canvasRef} style={{ display: 'none' }} aria-hidden="true" />

      {sourceSize.width > 0 && (
        <p style={{ fontSize: 11, color: '#71717a', marginTop: 8 }}>
          Source {sourceSize.width}×{sourceSize.height}
          {tab === 'circle' ? ` · circle diameter ${circleCropRect(sourceSize.width, sourceSize.height).diameter}px (min(w,h))` : ` · radius ${roundRadiusPct(slider)}%`}
        </p>
      )}

      {error && (
        <div role="alert" style={{ marginTop: 10, padding: '10px 12px', borderRadius: 10, background: 'rgba(245,158,11,.12)', border: '1px solid rgba(245,158,11,.4)', color: '#fbbf24', fontSize: 12 }}>
          {error}
        </div>
      )}
      {doneUrl && (
        <div style={{ marginTop: 10, padding: '10px 12px', borderRadius: 10, background: 'rgba(16,185,129,.12)', border: '1px solid rgba(16,185,129,.4)', color: '#34d399', fontSize: 12, wordBreak: 'break-all' }}>
          Uploaded: {doneUrl}
        </div>
      )}

      <div style={{ marginTop: 14, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button
          type="button" disabled={busy || !sourceUrl} onClick={handleUpload}
          style={{ padding: '8px 18px', borderRadius: 10, border: 0, fontWeight: 700, fontSize: 12, cursor: busy ? 'wait' : 'pointer', background: '#10b981', color: '#04120c', opacity: busy || !sourceUrl ? 0.5 : 1 }}
        >
          {busy ? 'Uploading…' : 'Upload cropped PNG'}
        </button>
        <span style={{ fontSize: 11, color: '#71717a' }}>Transparent PNG → Social Agent cloud storage. Shape metadata is saved as fallback.</span>
      </div>
    </div>
  );
}
