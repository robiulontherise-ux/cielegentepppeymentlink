import React, { useState, useRef } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Crop,
  Image as ImageIcon,
  Link2,
  Loader2,
  Plus,
  Trash2,
  UploadCloud,
  Video,
  X,
} from 'lucide-react';
import ShapeShifterUploader from '../../components/my-site/ShapeShifterUploader';
import { ncIsSiteConfigured, ncUploadFile, ncUploadPromoVideo, NcSiteRef } from '../lib/nocodeAdmin';
import { uploadEditorImage } from '../lib/r2Storage';
import {
  buildVideoInsertHtml,
  clampVideoRadius,
  getVideoEmbedUrl,
  isDirectVideoUrl,
  resolveImageMime,
  resolveVideoMime,
  safeHttpsUrl,
} from '../lib/mediaUtils';

const MAX_VIDEO_BYTES = 25 * 1024 * 1024; // 25 MB public video limit
const MAX_IMAGE_BYTES = 3 * 1024 * 1024; // 3 MB image limit

export interface MediaHelperProps {
  mode: 'manual' | 'ai' | 'code';
  accent?: 'indigo' | 'emerald' | 'cyan';
  site: NcSiteRef | null;
  siteKind: 'ecommerce' | 'edtech';
  disableExternalEffects?: boolean;
  thumbnail: string;
  onThumbnailChange: (url: string) => void;
  insideImages?: string[];
  onInsideImagesChange?: (urls: string[]) => void;
  videoUrl: string;
  onVideoUrlChange: (url: string) => void;
  videoThumbnail: string;
  onVideoThumbnailChange: (url: string) => void;
  videoRadius: number;
  onVideoRadiusChange: (radius: number) => void;
  shape: any;
  onShapeChange: (meta: any) => void;
  onInsertHtml: (snippet: string, notice: string) => void;
  onCroppedInsideImage?: (oldUrl: string, newUrl: string) => void;
  cardAspect?: '1:1' | '4:3' | '4:5' | 'auto';
  onUseAutoFit?: () => void;
  onNotice: (message: string) => void;
}

type VideoOption = 'upload' | 'external';

function CleanThumb({
  src,
  alt,
  className = '',
  onImageLoad,
}: {
  src: string;
  alt: string;
  className?: string;
  onImageLoad?: (dims: { width: number; height: number }) => void;
}) {
  const [failed, setFailed] = useState(false);
  const safe = safeHttpsUrl(src) || (src.startsWith('data:image/') ? src : '');

  if (!safe || failed) {
    return (
      <div
        className={`flex items-center justify-center bg-slate-900 text-slate-500 border border-slate-700/80 ${className}`}
        title={failed ? 'Image could not be loaded' : 'No image'}
      >
        <ImageIcon className="w-4 h-4" />
      </div>
    );
  }
  return (
    <img
      src={safe}
      alt={alt}
      onError={() => setFailed(true)}
      onLoad={(e) => {
        const img = e.currentTarget;
        if (onImageLoad && img.naturalWidth > 0 && img.naturalHeight > 0) {
          onImageLoad({ width: img.naturalWidth, height: img.naturalHeight });
        }
      }}
      className={`object-cover bg-slate-900 border border-slate-700/80 ${className}`}
    />
  );
}

export default function MediaHelper({
  mode,
  accent = 'indigo',
  site,
  siteKind,
  disableExternalEffects = false,
  thumbnail,
  onThumbnailChange,
  insideImages,
  onInsideImagesChange,
  videoUrl,
  onVideoUrlChange,
  videoThumbnail,
  onVideoThumbnailChange,
  videoRadius,
  onVideoRadiusChange,
  shape,
  onShapeChange,
  onInsertHtml,
  onCroppedInsideImage,
  cardAspect = '4:3',
  onUseAutoFit,
  onNotice,
}: MediaHelperProps) {
  const [localInsideImages, setLocalInsideImages] = useState<string[]>([]);
  const bodyImages = insideImages ?? localInsideImages;
  const setBodyImages = (next: string[]) => {
    setLocalInsideImages(next);
    onInsideImagesChange?.(next);
  };

  // Cropper toggles — collapsed by default so MediaHelper stays clean and compact
  const [cropTarget, setCropTarget] = useState<null | { kind: 'thumbnail' } | { kind: 'inside'; url: string }>(null);
  const [thumbDims, setThumbDims] = useState<{ src: string; width: number; height: number } | null>(null);

  // Upload states
  const [thumbUploading, setThumbUploading] = useState(false);
  const [thumbError, setThumbError] = useState('');
  const [insideUploading, setInsideUploading] = useState(false);
  const [insideError, setInsideError] = useState('');

  // Video section — ONLY 2 clean options
  const [videoOption, setVideoOption] = useState<VideoOption>(
    videoUrl && !isDirectVideoUrl(videoUrl) ? 'external' : 'upload',
  );
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoThumbFile, setVideoThumbFile] = useState<File | null>(null);
  const [videoThumbPreview, setVideoThumbPreview] = useState('');
  const [videoThumbUploading, setVideoThumbUploading] = useState(false);
  const [videoUploading, setVideoUploading] = useState(false);
  const [videoError, setVideoError] = useState('');

  const videoInputRef = useRef<HTMLInputElement>(null);
  const videoThumbInputRef = useRef<HTMLInputElement>(null);
  const [copiedKey, setCopiedKey] = useState('');

  const copyText = (text: string, key: string, label: string) => {
    if (!text) return;
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKey(key);
    onNotice(`${label} copied.`);
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? '' : prev)), 1600);
  };

  const accentBorder =
    accent === 'emerald'
      ? 'border-emerald-500/30 bg-slate-900/70'
      : accent === 'cyan'
        ? 'border-cyan-500/30 bg-slate-900/70'
        : 'border-indigo-500/30 bg-slate-900/70';

  const uploadOneImage = async (file: File): Promise<string> => {
    const mime = resolveImageMime(file);
    if (!mime) throw new Error('Only JPG, PNG, or WebP images are supported.');
    if (file.size <= 0 || file.size > MAX_IMAGE_BYTES) throw new Error('Images must be 3 MB or smaller.');
    let url = '';
    if (ncIsSiteConfigured(site)) {
      const res = await ncUploadFile(site, file);
      if (res.ok && res.data?.url) {
        url = res.data.url;
      } else if (res.status !== 404 && res.status !== 503) {
        throw new Error(res.data?.message || `Image upload failed (HTTP ${res.status}).`);
      }
    }
    if (!url) {
      const fallback = await uploadEditorImage(file, 'posts', site);
      if (fallback.provider === 'inline_data_url' || String(fallback.url || '').startsWith('data:')) {
        throw new Error('Image storage is not configured for this site yet.');
      }
      url = fallback.url || '';
    }
    if (!url) throw new Error('Upload returned no public HTTPS URL.');
    return url;
  };

  const handleUploadThumbnail = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setThumbError('');
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (disableExternalEffects) {
      setThumbError('Uploads are disabled in preview mode.');
      return;
    }
    try {
      setThumbUploading(true);
      const url = await uploadOneImage(file);
      onThumbnailChange(url);
      onNotice('Cover thumbnail uploaded.');
    } catch (err: any) {
      setThumbError(err?.message || 'Could not upload thumbnail.');
    } finally {
      setThumbUploading(false);
    }
  };

  const handleUploadInsideImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setInsideError('');
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    if (disableExternalEffects) {
      setInsideError('Uploads are disabled in preview mode.');
      return;
    }
    try {
      setInsideUploading(true);
      const uploaded: string[] = [];
      for (const file of files) {
        const url = await uploadOneImage(file);
        uploaded.push(url);
      }
      const next = Array.from(new Set([...uploaded, ...bodyImages]));
      setBodyImages(next);
      onNotice(`${uploaded.length === 1 ? 'Inside image' : `${uploaded.length} inside images`} uploaded.`);
    } catch (err: any) {
      setInsideError(err?.message || 'Could not upload image.');
    } finally {
      setInsideUploading(false);
    }
  };

  const handleSelectVideoFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    setVideoError('');
    const file = e.target.files?.[0] || null;
    e.target.value = '';
    if (!file) return;
    const mime = resolveVideoMime(file);
    if (!mime) {
      setVideoError('Only MP4 and WebM videos are supported.');
      return;
    }
    if (file.size <= 0 || file.size > MAX_VIDEO_BYTES) {
      setVideoError(`Videos must be 25 MB or smaller (selected ${(file.size / (1024 * 1024)).toFixed(1)} MB).`);
      return;
    }
    setVideoFile(file);
  };

  const handleSelectVideoThumb = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setVideoError('');
    const file = e.target.files?.[0] || null;
    e.target.value = '';
    if (!file) return;
    const mime = resolveImageMime(file);
    if (!mime) {
      setVideoError('Video thumbnail must be a JPG, PNG, or WebP image.');
      return;
    }
    if (file.size <= 0 || file.size > MAX_IMAGE_BYTES) {
      setVideoError('Video thumbnail must be 3 MB or smaller.');
      return;
    }

    if (videoOption === 'external') {
      if (disableExternalEffects) {
        setVideoError('Uploads are disabled in preview mode.');
        return;
      }
      try {
        setVideoThumbUploading(true);
        const url = await uploadOneImage(file);
        onVideoThumbnailChange(url);
        onNotice('Video thumbnail uploaded.');
      } catch (err: any) {
        setVideoError(err?.message || 'Could not upload video thumbnail.');
      } finally {
        setVideoThumbUploading(false);
      }
      return;
    }

    setVideoThumbFile(file);
    const reader = new FileReader();
    reader.onload = () => setVideoThumbPreview(String(reader.result || ''));
    reader.readAsDataURL(file);
  };

  const handleUploadVideo = async () => {
    setVideoError('');
    if (disableExternalEffects) {
      setVideoError('Video uploads are disabled in preview mode.');
      return;
    }
    if (!ncIsSiteConfigured(site)) {
      setVideoError('This site is not connected to a Website Builder brand yet. Save or connect the site first.');
      return;
    }
    if (!videoFile) {
      setVideoError('Choose an MP4 or WebM video file first.');
      return;
    }

    try {
      setVideoUploading(true);
      const optionalThumbUrl = safeHttpsUrl(videoThumbnail) || undefined;
      const res = await ncUploadPromoVideo(site, {
        file: videoFile,
        thumbnailFile: videoThumbFile,
        thumbnailUrl: videoThumbFile ? undefined : optionalThumbUrl,
      });
      if (!res.ok || !res.data?.url) {
        throw new Error(res.data?.message || `Video upload failed (HTTP ${res.status}).`);
      }
      onVideoUrlChange(res.data.url);
      if (res.data.thumbnail_url) {
        onVideoThumbnailChange(res.data.thumbnail_url);
      }
      setVideoFile(null);
      setVideoThumbFile(null);
      setVideoThumbPreview('');
      onNotice('Video uploaded and ready to insert.');
    } catch (err: any) {
      setVideoError(err?.message || 'Video upload failed. Please try again.');
    } finally {
      setVideoUploading(false);
    }
  };

  const handleInsertImage = (url: string, alt = 'Post image') => {
    const safe = safeHttpsUrl(url);
    if (!safe) return;
    if (mode === 'ai') {
      copyText(safe, `img_${safe}`, 'Image URL');
      return;
    }
    const snippet = `\n<img src="${safe}" alt="${alt}" style="max-width:100%;border-radius:12px;display:block;margin:12px 0;" />\n`;
    onInsertHtml(snippet, 'Image inserted into post.');
  };

  const handleInsertVideo = (targetUrl: string, posterUrl = '') => {
    const safe = safeHttpsUrl(targetUrl);
    if (!safe) {
      onNotice('Enter or upload a valid https:// video URL first.');
      return;
    }
    if (mode === 'ai') {
      copyText(safe, 'vid_ai', 'Video URL');
      return;
    }
    const snippet = `\n${buildVideoInsertHtml(safe, posterUrl, clampVideoRadius(videoRadius))}\n`;
    onInsertHtml(snippet, isDirectVideoUrl(safe) ? 'Playable video inserted.' : 'Video player inserted.');
  };

  const isEdtech = siteKind === 'edtech';
  const safeThumb = isEdtech ? safeHttpsUrl(thumbnail) : '';
  const safeVideo = safeHttpsUrl(videoUrl);
  const safeVideoThumb = safeHttpsUrl(videoThumbnail);
  const directVideoActive = safeVideo && isDirectVideoUrl(safeVideo);
  const externalEmbedUrl = safeVideo && !directVideoActive ? getVideoEmbedUrl(safeVideo) : '';
  const attachedImageCount = (safeThumb ? 1 : 0) + bodyImages.length + (safeVideoThumb && safeVideoThumb !== safeThumb ? 1 : 0);
  const attachedVideoCount = safeVideo ? 1 : 0;

  return (
    <div className={`rounded-xl border p-3.5 space-y-3 ${accentBorder}`}>
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <UploadCloud className="w-4 h-4 text-emerald-400 shrink-0" />
          <span className="text-xs font-bold text-slate-100">Media Helper</span>
          {mode === 'ai' && (attachedImageCount > 0 || attachedVideoCount > 0) && (
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
              {[
                attachedImageCount > 0 ? `${attachedImageCount} ${attachedImageCount === 1 ? 'image' : 'images'}` : '',
                attachedVideoCount > 0 ? `${attachedVideoCount} video` : '',
              ].filter(Boolean).join(', ')} attached
            </span>
          )}
          {mode === 'code' && (
            <span className="text-[11px] text-slate-400">One-click Copy URL for HTML</span>
          )}
        </div>
        {siteKind === 'edtech' && (
          <span className="text-[11px] text-slate-400">
            Private lesson videos live in <strong className="text-emerald-300">Courses &amp; Videos</strong>
          </span>
        )}
      </div>

      {/* Site-Type Scoped Slots: 3 on EdTech (Cover + Inside + Video), 2 on E-Commerce (Product/Inside + Video) */}
      <div className={`grid grid-cols-1 gap-3 ${isEdtech ? 'lg:grid-cols-3' : 'lg:grid-cols-2'}`}>
        {/* SLOT 1 (EdTech ONLY): THUMBNAIL (COVER IMAGE) */}
        {isEdtech && (
        <div className="rounded-lg border border-slate-800 bg-slate-950/80 p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold text-slate-200 flex items-center gap-1.5">
              <ImageIcon className="w-3.5 h-3.5 text-indigo-400" />
              <span>1. Thumbnail (Optional Cover Image)</span>
            </span>
            <label className={`px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 text-[11px] font-semibold cursor-pointer shrink-0 ${thumbUploading || disableExternalEffects ? 'opacity-50 pointer-events-none' : ''}`}>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handleUploadThumbnail}
                className="hidden"
                disabled={thumbUploading || disableExternalEffects}
              />
              {thumbUploading ? 'Uploading…' : (safeThumb ? 'Replace' : 'Upload')}
            </label>
          </div>

          {safeThumb ? (
            <div className="space-y-2">
              <CleanThumb
                src={safeThumb}
                alt="Cover thumbnail"
                className="w-full h-24 rounded-md"
                onImageLoad={(dims) => setThumbDims({ src: safeThumb, width: dims.width, height: dims.height })}
              />
              {thumbDims && thumbDims.src === safeThumb && (thumbDims.width / thumbDims.height) >= 1.55 && cardAspect !== 'auto' && (
                <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-[10px] text-amber-200 flex flex-wrap items-center justify-between gap-1.5">
                  <span>
                    Wide image ({thumbDims.width}×{thumbDims.height}, ≈16:9) may side-clip in {cardAspect}.
                  </span>
                  {onUseAutoFit && (
                    <button
                      type="button"
                      onClick={onUseAutoFit}
                      className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-100 font-bold cursor-pointer shrink-0"
                    >
                      Use Auto / Fit
                    </button>
                  )}
                </div>
              )}
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => copyText(safeThumb, 'cover_copy', 'Thumbnail URL')}
                  className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                >
                  {copiedKey === 'cover_copy' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  <span>Copy URL</span>
                </button>
                {mode !== 'ai' && (
                  <button
                    type="button"
                    onClick={() => handleInsertImage(safeThumb, 'Cover image')}
                    className="px-2 py-1 rounded bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-300 border border-indigo-500/30 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Insert</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setCropTarget((prev) => (prev?.kind === 'thumbnail' ? null : { kind: 'thumbnail' }))}
                  className={`px-2 py-1 rounded border text-[10px] font-bold flex items-center gap-1 cursor-pointer ${
                    cropTarget?.kind === 'thumbnail'
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                      : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700'
                  }`}
                >
                  <Crop className="w-3 h-3" />
                  <span>Crop</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onThumbnailChange('');
                    if (cropTarget?.kind === 'thumbnail') setCropTarget(null);
                  }}
                  className="px-2 py-1 rounded bg-red-500/10 hover:bg-red-500/20 text-red-300 border border-red-500/25 text-[10px] font-bold flex items-center gap-1 cursor-pointer ml-auto"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Remove</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="h-16 rounded-md border border-dashed border-slate-700 flex items-center justify-center text-[11px] text-slate-500">
                Shown on home &amp; card grid
              </div>
              <div className="flex gap-1.5">
                <input
                  type="url"
                  placeholder="Or paste https:// cover URL"
                  value={thumbnail}
                  onChange={(e) => onThumbnailChange(e.target.value)}
                  className="flex-1 min-w-0 px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-slate-100 text-[11px]"
                />
                <button
                  type="button"
                  onClick={() => setCropTarget((prev) => (prev?.kind === 'thumbnail' ? null : { kind: 'thumbnail' }))}
                  className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[10px] font-bold flex items-center gap-1 cursor-pointer shrink-0"
                  title="Upload & crop cover image"
                >
                  <Crop className="w-3 h-3" />
                  <span>Crop</span>
                </button>
              </div>
            </div>
          )}

          <p className="text-[10px] text-slate-400 leading-snug">
            Home card image only (recommended: <code className="text-slate-300">1:1</code>, <code className="text-slate-300">4:3</code>, or <code className="text-slate-300">4:5</code> — avoid wide <code className="text-slate-300">16:9</code>). Clicking the card opens the full post.
          </p>
          {thumbError && (
            <p role="alert" className="text-[11px] text-amber-300 flex items-start gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{thumbError}</span>
            </p>
          )}
        </div>
        )}

        {/* SLOT 2 (Slot 1 on E-Commerce): PRODUCT / INSIDE IMAGES (MULTIPLE) */}
        <div className="rounded-lg border border-slate-800 bg-slate-950/80 p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold text-slate-200 flex items-center gap-1.5">
              <ImageIcon className="w-3.5 h-3.5 text-emerald-400" />
              <span>{isEdtech ? '2. Inside Image' : '1. Product / Inside Images'}</span>
            </span>
            <label className={`px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 text-[11px] font-semibold cursor-pointer shrink-0 ${insideUploading || disableExternalEffects ? 'opacity-50 pointer-events-none' : ''}`}>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                onChange={handleUploadInsideImage}
                className="hidden"
                disabled={insideUploading || disableExternalEffects}
              />
              {insideUploading ? 'Uploading…' : 'Upload'}
            </label>
          </div>

          {bodyImages.length === 0 ? (
            <div className="h-24 rounded-md border border-dashed border-slate-700 flex flex-col items-center justify-center text-center px-2 text-[11px] text-slate-500">
              <span>Upload images to place inside your post</span>
              <span className="text-[10px] text-slate-600 mt-0.5">JPG, PNG, or WebP ≤ 3 MB</span>
            </div>
          ) : (
            <div className="space-y-2 max-h-40 overflow-y-auto pr-0.5">
              {bodyImages.map((imgUrl, idx) => (
                <div key={`${imgUrl}-${idx}`} className="flex items-center gap-2 p-1.5 rounded-md border border-slate-800 bg-slate-900/70">
                  <CleanThumb src={imgUrl} alt={`Inside image ${idx + 1}`} className="w-11 h-11 rounded shrink-0" />
                  <div className="flex flex-wrap gap-1 flex-1 min-w-0">
                    <button
                      type="button"
                      onClick={() => copyText(imgUrl, `in_${idx}`, 'Image URL')}
                      className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                    >
                      {copiedKey === `in_${idx}` ? <Check className="w-2.5 h-2.5 text-emerald-400" /> : <Copy className="w-2.5 h-2.5" />}
                      <span>Copy</span>
                    </button>
                    {mode !== 'ai' && (
                      <button
                        type="button"
                        onClick={() => handleInsertImage(imgUrl, `Post image ${idx + 1}`)}
                        className="px-1.5 py-0.5 rounded bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/30 text-[10px] font-bold cursor-pointer"
                      >
                        Insert into Post
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setCropTarget((prev) => (prev?.kind === 'inside' && prev.url === imgUrl ? null : { kind: 'inside', url: imgUrl }))}
                      className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[10px] font-bold cursor-pointer"
                    >
                      Crop
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setBodyImages(bodyImages.filter((u) => u !== imgUrl));
                        if (cropTarget?.kind === 'inside' && cropTarget.url === imgUrl) setCropTarget(null);
                      }}
                      className="px-1.5 py-0.5 rounded bg-red-500/10 hover:bg-red-500/20 text-red-300 text-[10px] font-bold cursor-pointer ml-auto"
                      title="Remove image"
                    >
                      Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <p className="text-[10px] text-slate-400 leading-snug">
            Shown inside the post body only — never forced into the home card.
          </p>
          {insideError && (
            <p role="alert" className="text-[11px] text-amber-300 flex items-start gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{insideError}</span>
            </p>
          )}
        </div>

        {/* VIDEO SLOT (ONLY 2 OPTIONS: UPLOAD OR EXTERNAL LINK) */}
        <div className="rounded-lg border border-slate-800 bg-slate-950/80 p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold text-slate-200 flex items-center gap-1.5">
              <Video className="w-3.5 h-3.5 text-cyan-400" />
              <span>{isEdtech ? '3. Video' : '2. Video'}</span>
            </span>
            <div className="inline-flex rounded-md border border-slate-700 bg-slate-900 p-0.5 text-[10px] font-bold">
              <button
                type="button"
                onClick={() => { setVideoOption('upload'); setVideoError(''); }}
                className={`px-2 py-0.5 rounded cursor-pointer ${videoOption === 'upload' ? 'bg-cyan-600 text-white' : 'text-slate-400 hover:text-white'}`}
              >
                Upload
              </button>
              <button
                type="button"
                onClick={() => { setVideoOption('external'); setVideoError(''); }}
                className={`px-2 py-0.5 rounded cursor-pointer ${videoOption === 'external' ? 'bg-cyan-600 text-white' : 'text-slate-400 hover:text-white'}`}
              >
                Link
              </button>
            </div>
          </div>

          {videoOption === 'upload' ? (
            <div className="space-y-2">
              <input ref={videoInputRef} type="file" accept="video/mp4,video/webm,.mp4,.m4v,.webm" onChange={handleSelectVideoFile} className="hidden" />
              <input ref={videoThumbInputRef} type="file" accept="image/jpeg,image/png,image/webp" onChange={handleSelectVideoThumb} className="hidden" />

              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  disabled={videoUploading || disableExternalEffects}
                  onClick={() => videoInputRef.current?.click()}
                  className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                >
                  {videoFile ? 'Change MP4/WebM' : 'Choose MP4/WebM'}
                </button>
                <button
                  type="button"
                  disabled={videoUploading || disableExternalEffects}
                  onClick={() => videoThumbInputRef.current?.click()}
                  className="px-2.5 py-1 rounded-md bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-700 text-[11px] font-medium cursor-pointer disabled:opacity-50"
                >
                  {videoThumbFile ? 'Change Poster' : 'Poster (optional)'}
                </button>
              </div>

              {(videoFile || videoThumbPreview) && (
                <div className="flex items-center gap-2 text-[11px] text-slate-300">
                  {videoThumbPreview && (
                    <CleanThumb src={videoThumbPreview} alt="Poster preview" className="w-10 h-7 rounded shrink-0" />
                  )}
                  <span className="truncate flex-1">
                    {videoFile ? `${videoFile.name} (${(videoFile.size / (1024 * 1024)).toFixed(1)} MB)` : 'Poster ready'}
                  </span>
                </div>
              )}

              <div className="flex items-center gap-2">
                <input
                  type="range"
                  min={0}
                  max={40}
                  step={1}
                  value={clampVideoRadius(videoRadius)}
                  onChange={(e) => onVideoRadiusChange(clampVideoRadius(e.target.value))}
                  className="flex-1 accent-cyan-500 cursor-pointer"
                  aria-label="Video corner radius"
                />
                <span className="text-[10px] font-mono text-slate-400 w-8 text-right">{clampVideoRadius(videoRadius)}px</span>
                <button
                  type="button"
                  onClick={() => void handleUploadVideo()}
                  disabled={videoUploading || !videoFile || disableExternalEffects}
                  className="px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed shrink-0"
                >
                  {videoUploading ? <Loader2 className="w-3 h-3 animate-spin" /> : <UploadCloud className="w-3 h-3" />}
                  <span>{videoUploading ? 'Uploading…' : 'Upload'}</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5">
                <Link2 className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <input
                  type="url"
                  placeholder="YouTube, Vimeo, or direct https:// link"
                  value={directVideoActive ? '' : videoUrl}
                  onChange={(e) => onVideoUrlChange(e.target.value)}
                  className="flex-1 min-w-0 px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-slate-100 text-[11px]"
                />
              </div>
              <div className="flex items-center gap-1.5">
                <input ref={videoThumbInputRef} type="file" accept="image/jpeg,image/png,image/webp" onChange={handleSelectVideoThumb} className="hidden" />
                <button
                  type="button"
                  disabled={videoThumbUploading || disableExternalEffects}
                  onClick={() => videoThumbInputRef.current?.click()}
                  className="px-2.5 py-1 rounded-md bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-700 text-[10px] font-semibold cursor-pointer disabled:opacity-50"
                >
                  {videoThumbUploading ? 'Uploading…' : (safeVideoThumb ? 'Change Poster' : 'Video Thumbnail (optional)')}
                </button>
                {safeVideoThumb && (
                  <CleanThumb src={safeVideoThumb} alt="Video poster" className="w-9 h-6 rounded shrink-0" />
                )}
              </div>
            </div>
          )}

          <p className="text-[10px] text-slate-400 leading-snug">
            {isEdtech ? (
              <>Recommended: 2–3 min intro / how-to-enroll video. Upload full private classes in <strong>Courses &amp; Videos</strong>.</>
            ) : (
              <>Recommended: up to 1 min product demo (max 25 MB).</>
            )}
          </p>

          {videoError && (
            <p role="alert" className="text-[11px] text-amber-300 flex items-start gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{videoError}</span>
            </p>
          )}

          {safeVideo && (
            <div className="rounded-md border border-cyan-500/30 bg-slate-900/70 p-2 space-y-1.5">
              {directVideoActive ? (
                <video
                  controls
                  playsInline
                  preload="metadata"
                  poster={safeVideoThumb || undefined}
                  src={safeVideo}
                  style={{ borderRadius: `${clampVideoRadius(videoRadius)}px` }}
                  className="w-full max-h-28 bg-black block"
                />
              ) : externalEmbedUrl ? (
                <div className="relative w-full aspect-video rounded overflow-hidden bg-black">
                  <iframe
                    src={externalEmbedUrl}
                    title="Video preview"
                    className="absolute inset-0 w-full h-full border-0"
                    loading="lazy"
                    allowFullScreen
                    referrerPolicy="strict-origin-when-cross-origin"
                  />
                </div>
              ) : (
                <div className="text-[11px] text-cyan-300 truncate">{safeVideo}</div>
              )}
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => copyText(safeVideo, 'vid_copy', 'Video URL')}
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                >
                  {copiedKey === 'vid_copy' ? <Check className="w-2.5 h-2.5 text-emerald-400" /> : <Copy className="w-2.5 h-2.5" />}
                  <span>Copy URL</span>
                </button>
                {mode !== 'ai' && (
                  <button
                    type="button"
                    onClick={() => handleInsertVideo(safeVideo, safeVideoThumb)}
                    className="px-2 py-0.5 rounded bg-cyan-600/20 hover:bg-cyan-600/30 text-cyan-300 border border-cyan-500/35 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-2.5 h-2.5" />
                    <span>Insert</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    onVideoUrlChange('');
                    onVideoThumbnailChange('');
                  }}
                  className="px-2 py-0.5 rounded bg-red-500/10 hover:bg-red-500/20 text-red-300 text-[10px] font-bold cursor-pointer ml-auto"
                >
                  Remove
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Collapsible Crop Panel — ShapeShifterUploader opens ONLY when user clicks Crop */}
      {cropTarget && (
        <div className="pt-2 border-t border-slate-800 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold text-emerald-300 flex items-center gap-1.5">
              <Crop className="w-3.5 h-3.5" />
              <span>{cropTarget.kind === 'thumbnail' ? 'Crop / Shape Cover Thumbnail' : 'Crop / Shape Inside Image'}</span>
            </span>
            <button
              type="button"
              onClick={() => setCropTarget(null)}
              className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
            >
              <X className="w-3 h-3" />
              <span>Close Crop</span>
            </button>
          </div>
          <ShapeShifterUploader
            site={site}
            folder="posts"
            initialShape={shape}
            initialImageUrl={cropTarget.kind === 'thumbnail' ? safeThumb : cropTarget.url}
            onShapeChange={onShapeChange}
            onUploaded={({ url }: any) => {
              if (!url || String(url).startsWith('data:')) {
                onNotice('Shape preview updated. Configure cloud storage to save cropped PNGs.');
                return;
              }
              if (cropTarget.kind === 'thumbnail') {
                onThumbnailChange(url);
                setThumbDims(null);
                onNotice('Cropped cover thumbnail saved.');
              } else {
                const oldUrl = cropTarget.url;
                setBodyImages(bodyImages.map((u) => (u === oldUrl ? url : u)));
                if (onCroppedInsideImage) {
                  onCroppedInsideImage(oldUrl, url);
                } else {
                  onNotice('Cropped inside image saved.');
                }
              }
              setCropTarget(null);
            }}
          />
        </div>
      )}
    </div>
  );
}
