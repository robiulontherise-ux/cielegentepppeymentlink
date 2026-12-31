// Prompt 6 — ShapeShifter image uploader (Round Corners + Circle Crop).
//
// Clean React component: no window.alert, no global CSS leak (all styles are
// inline/scoped under `.ss-root`). Two primary modes:
//   1. Round Corners — slider 0–100 mapped to 0–50% radius, live transparent
//      checkerboard preview.
//   2. Circle Crop — auto-centered circular clip (diameter = min(w, h)).
//
// Primary path: render on HTML5 <canvas> (safely bounded to max 1600px) and
// upload the cropped transparent PNG through `uploadEditorImage`.

import { useCallback, useEffect, useRef, useState } from 'react';
import { uploadEditorImage } from '../../mysite/lib/r2Storage';

const MAX_CANVAS_DIM = 1600;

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

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, radius);
    return;
  }
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
}

export default function ShapeShifterUploader({
  site = null,
  folder = 'posts',
  onUploaded,
  onShapeChange,
  initialShape = null,
  initialImageUrl = '',
}) {
  const [tab, setTab] = useState('round');
  const [slider, setSlider] = useState(20);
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

  useEffect(() => {
    if (!sourceUrl && initialImageUrl && !String(initialImageUrl).startsWith('javascript:')) {
      setSourceUrl(String(initialImageUrl));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialImageUrl]);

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
    let cancelled = false;
    let objectUrlToRevoke = '';
    const controller = new AbortController();

    const drawFromUrl = (targetSrc) => new Promise((resolve, reject) => {
      const img = new Image();
      const isLocal = String(targetSrc).startsWith('data:') || String(targetSrc).startsWith('blob:');
      if (!isLocal) img.crossOrigin = 'anonymous';
      img.onload = () => {
        if (cancelled) { resolve(true); return; }
        const rawW = img.naturalWidth || img.width;
        const rawH = img.naturalHeight || img.height;
        if (!rawW || !rawH) { reject(new Error('empty_dimensions')); return; }
        const scale = Math.min(1, MAX_CANVAS_DIM / Math.max(rawW, rawH));
        const w = Math.max(1, Math.round(rawW * scale));
        const h = Math.max(1, Math.round(rawH * scale));
        setSourceSize({ width: rawW, height: rawH });
        const ctx = canvas.getContext('2d');
        if (!ctx) { reject(new Error('no_canvas_context')); return; }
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
          drawRoundedRectPath(ctx, 0, 0, w, h, radius);
          ctx.closePath();
          ctx.clip();
          ctx.drawImage(img, 0, 0, w, h);
          ctx.restore();
        }
        try {
          setPreviewUrl(canvas.toDataURL('image/png'));
          setError('');
          resolve(true);
        } catch (err) {
          reject(err || new Error('canvas_tainted'));
        }
      };
      img.onerror = () => reject(new Error('image_load_failed'));
      img.src = targetSrc;
    });

    const loadAndRender = async () => {
      const raw = String(sourceUrl || '');
      const isLocal = raw.startsWith('data:') || raw.startsWith('blob:');
      if (isLocal) {
        try {
          await drawFromUrl(raw);
        } catch {
          if (!cancelled) {
            setPreviewUrl('');
            setError('Could not load this image for cropping. Choose a JPG, PNG, or WebP file from your device.');
          }
        }
        return;
      }

      // Remote image (R2 CDN / external HTTPS): prefer CORS fetch -> Blob URL -> Canvas,
      // then fall back to same-origin authenticated proxy so canvas export never taints.
      try {
        const corsRes = await fetch(raw, { mode: 'cors', credentials: 'omit', signal: controller.signal });
        if (corsRes.ok) {
          const blob = await corsRes.blob();
          if (blob.size > 0 && blob.type.startsWith('image/')) {
            objectUrlToRevoke = URL.createObjectURL(blob);
            await drawFromUrl(objectUrlToRevoke);
            return;
          }
        }
      } catch {
        // Fall through to same-origin authenticated media proxy.
      }
      if (cancelled) return;

      try {
        const proxyUrl = `/api/site/read/nc-admin/media-proxy?url=${encodeURIComponent(raw)}`;
        const proxyRes = await fetch(proxyUrl, { credentials: 'same-origin', signal: controller.signal });
        if (proxyRes.ok) {
          const blob = await proxyRes.blob();
          if (blob.size > 0 && blob.type.startsWith('image/')) {
            if (objectUrlToRevoke) URL.revokeObjectURL(objectUrlToRevoke);
            objectUrlToRevoke = URL.createObjectURL(blob);
            await drawFromUrl(objectUrlToRevoke);
            return;
          }
        }
      } catch {
        // Fall through to direct crossOrigin Image attempt.
      }
      if (cancelled) return;

      try {
        await drawFromUrl(raw);
      } catch {
        if (!cancelled) {
          setPreviewUrl('');
          setError('Could not load this image for cropping. Choose a JPG, PNG, or WebP file from your device.');
        }
      }
    };

    void loadAndRender();

    return () => {
      cancelled = true;
      controller.abort();
      if (objectUrlToRevoke) URL.revokeObjectURL(objectUrlToRevoke);
    };
  }, [sourceUrl, tab, slider]);

  useEffect(() => renderPreview(), [renderPreview]);

  function handleFile(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    setError('');
    setDoneUrl('');
    const reader = new FileReader();
    reader.onload = () => setSourceUrl(String(reader.result || ''));
    reader.onerror = () => setError('Could not read the selected image file.');
    reader.readAsDataURL(file);
  }

  async function handleUpload() {
    setError('');
    const canvas = canvasRef.current;
    if (!canvas || !sourceUrl || !previewUrl) {
      setError('Choose a local image first.');
      return;
    }
    setBusy(true);
    try {
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('Could not render the cropped image.');
      const file = new File([blob], `shaped-${Date.now()}.png`, { type: 'image/png' });
      const { url, provider } = await uploadEditorImage(file, folder, site);
      if (!url || provider === 'inline_data_url' || String(url).startsWith('data:')) {
        throw new Error('Cloud storage did not return a public HTTPS URL.');
      }
      setDoneUrl(url);
      if (typeof onUploaded === 'function') onUploaded({ url, shape: metadata, provider: 'canvas_png' });
    } catch (err) {
      setError(`Could not upload cropped image (${err?.message || 'error'}). Try again or keep the original image.`);
    } finally {
      setBusy(false);
    }
  }

  const tabStyle = (active) => ({
    padding: '5px 12px',
    borderRadius: 8,
    fontSize: 11,
    fontWeight: 700,
    cursor: 'pointer',
    border: active ? '1px solid #10b981' : '1px solid rgba(255,255,255,.16)',
    background: active ? 'rgba(16,185,129,.18)' : 'rgba(255,255,255,.04)',
    color: active ? '#34d399' : '#d4d4d8',
  });

  return (
    <div className="ss-root" style={{ border: '1px solid rgba(255,255,255,.12)', borderRadius: 12, padding: 12, background: '#0b0b12' }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" style={tabStyle(tab === 'square')} onClick={() => { setTab('square'); setSlider(0); }}>Square</button>
        <button type="button" style={tabStyle(tab === 'round')} onClick={() => setTab('round')}>Round Corners</button>
        <button type="button" style={tabStyle(tab === 'circle')} onClick={() => setTab('circle')}>Circle Crop</button>
        <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" onChange={handleFile} style={{ display: 'none' }} />
        <button
          type="button"
          onClick={() => fileRef.current && fileRef.current.click()}
          style={{ marginLeft: 'auto', padding: '5px 12px', borderRadius: 8, fontSize: 11, fontWeight: 700, cursor: 'pointer', border: '1px solid rgba(255,255,255,.18)', background: '#1c1c26', color: '#e4e4e7' }}
        >
          Choose image
        </button>
      </div>

      {tab === 'round' && (
        <div style={{ marginTop: 10 }}>
          <label style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: '#a1a1aa', marginBottom: 4 }}>
            <span>Corner roundness</span>
            <span>{roundRadiusPct(slider)}%</span>
          </label>
          <input
            type="range"
            min="0"
            max="100"
            value={slider}
            onChange={(e) => setSlider(Number(e.target.value))}
            style={{ width: '100%', accentColor: '#10b981' }}
            aria-label="Round corners slider"
          />
        </div>
      )}

      {previewUrl ? (
        <div style={{ marginTop: 10, borderRadius: 10, overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 10, backgroundImage: 'linear-gradient(45deg,#24242f 25%,transparent 25%),linear-gradient(-45deg,#24242f 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#24242f 75%),linear-gradient(-45deg,transparent 75%,#24242f 75%)', backgroundSize: '14px 14px', backgroundPosition: '0 0,0 7px,7px -7px,-7px 0', backgroundColor: '#15151c' }}>
          <img src={previewUrl} alt="Shape preview" style={{ maxWidth: '100%', maxHeight: 200, display: 'block', objectFit: 'contain' }} />
        </div>
      ) : (
        <div style={{ marginTop: 10, borderRadius: 10, padding: '18px 12px', textAlign: 'center', border: '1px dashed rgba(255,255,255,.15)', color: '#94a3b8', fontSize: 11 }}>
          Choose a JPG, PNG, or WebP image to crop or round its corners.
        </div>
      )}
      <canvas ref={canvasRef} style={{ display: 'none' }} aria-hidden="true" />

      {sourceSize.width > 0 && (
        <p style={{ fontSize: 11, color: '#94a3b8', marginTop: 6 }}>
          Source {sourceSize.width}×{sourceSize.height}
          {tab === 'circle' ? ` · circle ${circleCropRect(sourceSize.width, sourceSize.height).diameter}px` : ` · radius ${roundRadiusPct(slider)}%`}
        </p>
      )}

      {error && (
        <div role="alert" style={{ marginTop: 8, padding: '8px 10px', borderRadius: 8, background: 'rgba(245,158,11,.12)', border: '1px solid rgba(245,158,11,.35)', color: '#fcd34d', fontSize: 11 }}>
          {error}
        </div>
      )}
      {doneUrl && (
        <div style={{ marginTop: 8, padding: '8px 10px', borderRadius: 8, background: 'rgba(16,185,129,.12)', border: '1px solid rgba(16,185,129,.35)', color: '#6ee7b7', fontSize: 11, wordBreak: 'break-all' }}>
          Saved: {doneUrl}
        </div>
      )}

      <div style={{ marginTop: 10, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button
          type="button"
          disabled={busy || !previewUrl}
          onClick={handleUpload}
          style={{ padding: '7px 14px', borderRadius: 8, border: 0, fontWeight: 700, fontSize: 11, cursor: busy ? 'wait' : 'pointer', background: '#10b981', color: '#04120c', opacity: busy || !previewUrl ? 0.5 : 1 }}
        >
          {busy ? 'Uploading…' : 'Save Cropped PNG'}
        </button>
      </div>
    </div>
  );
}
