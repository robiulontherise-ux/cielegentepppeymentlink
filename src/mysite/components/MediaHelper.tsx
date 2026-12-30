import React, { useState, useRef } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  ExternalLink,
  Image as ImageIcon,
  Link2,
  Loader2,
  Plus,
  UploadCloud,
  Video,
} from 'lucide-react';
import ShapeShifterUploader from '../../components/my-site/ShapeShifterUploader';
import { ncIsSiteConfigured, ncUploadFile, ncUploadPromoVideo, NcSiteRef } from '../lib/nocodeAdmin';
import { uploadEditorImage } from '../lib/r2Storage';
import { buildVideoInsertHtml, clampVideoRadius, isDirectVideoUrl, safeHttpsUrl } from '../lib/mediaUtils';

const MAX_VIDEO_BYTES = 25 * 1024 * 1024; // 25 MB public promo video limit
const MAX_IMAGE_BYTES = 3 * 1024 * 1024; // 3 MB image/thumbnail limit
const ALLOWED_VIDEO_TYPES = new Set(['video/mp4', 'video/webm']);
const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export interface MediaHelperProps {
  mode: 'manual' | 'ai' | 'code';
  accent?: 'indigo' | 'emerald' | 'cyan';
  site: NcSiteRef | null;
  siteKind: 'ecommerce' | 'edtech';
  disableExternalEffects?: boolean;
  thumbnail: string;
  onThumbnailChange: (url: string) => void;
  videoUrl: string;
  onVideoUrlChange: (url: string) => void;
  videoThumbnail: string;
  onVideoThumbnailChange: (url: string) => void;
  videoRadius: number;
  onVideoRadiusChange: (radius: number) => void;
  shape: any;
  onShapeChange: (meta: any) => void;
  onInsertHtml: (snippet: string, notice: string) => void;
  onNotice: (message: string) => void;
}

type MediaTab = 'image' | 'promo-video' | 'external-link';

export default function MediaHelper({
  mode,
  accent = 'indigo',
  site,
  siteKind,
  disableExternalEffects = false,
  thumbnail,
  onThumbnailChange,
  videoUrl,
  onVideoUrlChange,
  videoThumbnail,
  onVideoThumbnailChange,
  videoRadius,
  onVideoRadiusChange,
  shape,
  onShapeChange,
  onInsertHtml,
  onNotice,
}: MediaHelperProps) {
  const [activeMediaTab, setActiveMediaTab] = useState<MediaTab>('image');

  // Image tab state
  const [imageUploading, setImageUploading] = useState(false);
  const [uploadedImages, setUploadedImages] = useState<string[]>([]);
  const [imageError, setImageError] = useState('');

  // Promo Video tab state
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [thumbFile, setThumbFile] = useState<File | null>(null);
  const [thumbFilePreview, setThumbFilePreview] = useState('');
  const [videoUploading, setVideoUploading] = useState(false);
  const [videoError, setVideoError] = useState('');
  const videoInputRef = useRef<HTMLInputElement>(null);
  const thumbInputRef = useRef<HTMLInputElement>(null);

  const [copiedKey, setCopiedKey] = useState('');

  const copyText = (text: string, key: string, label: string) => {
    if (!text) return;
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKey(key);
    onNotice(`${label} copied.`);
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? '' : prev));
    }, 1800);
  };

  const accentBorder =
    accent === 'emerald'
      ? 'border-emerald-500/30 bg-emerald-500/[0.04]'
      : accent === 'cyan'
        ? 'border-cyan-500/30 bg-cyan-500/[0.04]'
        : 'border-indigo-500/30 bg-indigo-500/[0.04]';

  const tabActiveClass = (tab: MediaTab) => {
    if (activeMediaTab !== tab) {
      return 'text-slate-400 hover:text-white hover:bg-slate-800/80 border-transparent';
    }
    if (accent === 'emerald') return 'bg-emerald-600/20 text-emerald-300 border-emerald-500/40';
    if (accent === 'cyan') return 'bg-cyan-600/20 text-cyan-300 border-cyan-500/40';
    return 'bg-indigo-600/20 text-indigo-300 border-indigo-500/40';
  };

  const recordUploadedImage = (url: string) => {
    if (!url || url.startsWith('data:')) return;
    setUploadedImages((prev) => [url, ...prev.filter((u) => u !== url)].slice(0, 8));
  };

  const handleQuickImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setImageError('');
    if (disableExternalEffects) {
      setImageError('Uploads are disabled in shared preview mode. Paste an existing HTTPS image URL.');
      return;
    }
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!ALLOWED_IMAGE_TYPES.has(file.type.toLowerCase())) {
      setImageError('Only JPG, PNG, or WebP images are supported.');
      return;
    }
    if (file.size <= 0 || file.size > MAX_IMAGE_BYTES) {
      setImageError('Images must be 3 MB or smaller.');
      return;
    }
    try {
      setImageUploading(true);
      let url = '';
      if (ncIsSiteConfigured(site)) {
        const res = await ncUploadFile(site, file);
        if (res.ok && res.data?.url) {
          url = res.data.url;
        } else if (res.status !== 404 && res.status !== 503) {
          throw new Error(res.data?.message || 'Image upload failed.');
        }
      }
      if (!url) {
        const fallback = await uploadEditorImage(file, 'posts', site);
        url = fallback.url || '';
      }
      if (!url) throw new Error('Upload returned no public URL.');
      recordUploadedImage(url);
      if (!thumbnail.trim()) onThumbnailChange(url);
      onNotice('Image uploaded to public storage.');
    } catch (err: any) {
      setImageError(err?.message || 'Could not upload image.');
    } finally {
      setImageUploading(false);
    }
  };

  const handleSelectVideoFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    setVideoError('');
    const file = e.target.files?.[0] || null;
    e.target.value = '';
    if (!file) return;
    if (!ALLOWED_VIDEO_TYPES.has(file.type.toLowerCase())) {
      setVideoError('Only MP4 and WebM promo videos are supported.');
      return;
    }
    if (file.size <= 0 || file.size > MAX_VIDEO_BYTES) {
      setVideoError(`Promo videos must be 25 MB or smaller (selected ${(file.size / (1024 * 1024)).toFixed(1)} MB).`);
      return;
    }
    setVideoFile(file);
  };

  const handleSelectThumbFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    setVideoError('');
    const file = e.target.files?.[0] || null;
    e.target.value = '';
    if (!file) return;
    if (!ALLOWED_IMAGE_TYPES.has(file.type.toLowerCase())) {
      setVideoError('Thumbnail must be a JPG, PNG, or WebP image.');
      return;
    }
    if (file.size <= 0 || file.size > MAX_IMAGE_BYTES) {
      setVideoError('Thumbnail must be 3 MB or smaller.');
      return;
    }
    setThumbFile(file);
    const reader = new FileReader();
    reader.onload = () => setThumbFilePreview(String(reader.result || ''));
    reader.readAsDataURL(file);
  };

  const effectiveVideoThumbUrl = safeHttpsUrl(videoThumbnail) || safeHttpsUrl(thumbnail);
  const hasReadyThumbnail = Boolean(thumbFile || effectiveVideoThumbUrl);
  const safeDirectVideo = isDirectVideoUrl(videoUrl) ? safeHttpsUrl(videoUrl) : '';
  const safeExternalVideo = videoUrl.trim() && !isDirectVideoUrl(videoUrl) ? safeHttpsUrl(videoUrl) : '';
  const clampedRadius = clampVideoRadius(videoRadius);

  const handleUploadPromoVideo = async () => {
    setVideoError('');
    if (disableExternalEffects) {
      setVideoError('Promo video uploads are disabled in shared preview mode.');
      return;
    }
    if (!ncIsSiteConfigured(site)) {
      setVideoError('This site does not have a No-Code brand code or hostname configured yet.');
      return;
    }
    if (!videoFile) {
      setVideoError('Select an MP4 or WebM promo video first.');
      return;
    }
    if (!hasReadyThumbnail) {
      setVideoError('Thumbnail image is required before uploading a promo video.');
      return;
    }

    try {
      setVideoUploading(true);
      const res = await ncUploadPromoVideo(site, {
        file: videoFile,
        thumbnailFile: thumbFile,
        thumbnailUrl: thumbFile ? undefined : effectiveVideoThumbUrl,
      });
      if (!res.ok || !res.data?.url) {
        throw new Error(res.data?.message || `Promo video upload failed (HTTP ${res.status}).`);
      }
      const nextVideoUrl = res.data.url;
      const nextThumbUrl = res.data.thumbnail_url || effectiveVideoThumbUrl;
      onVideoUrlChange(nextVideoUrl);
      if (nextThumbUrl) {
        onVideoThumbnailChange(nextThumbUrl);
        onThumbnailChange(nextThumbUrl);
        recordUploadedImage(nextThumbUrl);
      }
      setVideoFile(null);
      setThumbFile(null);
      setThumbFilePreview('');
      onNotice('Promo video uploaded with required thumbnail.');
    } catch (err: any) {
      setVideoError(err?.message || 'Could not upload promo video.');
    } finally {
      setVideoUploading(false);
    }
  };

  const handleInsertImage = (url: string) => {
    if (mode === 'ai') {
      copyText(url, `img_${url}`, 'Image URL');
      return;
    }
    const snippet = `\n<img src="${url}" alt="Post image" style="max-width:100%;border-radius:12px;" />\n`;
    onInsertHtml(snippet, 'Image inserted into post.');
  };

  const handleInsertVideo = (targetUrl: string, posterUrl: string, radius: number) => {
    if (!safeHttpsUrl(targetUrl)) {
      onNotice('Enter a valid https:// video URL first.');
      return;
    }
    if (mode === 'ai') {
      copyText(targetUrl, 'vid_ai', 'Video URL');
      return;
    }
    const snippet = `\n${buildVideoInsertHtml(targetUrl, posterUrl, radius)}\n`;
    onInsertHtml(snippet, isDirectVideoUrl(targetUrl) ? 'Promo video inserted into post.' : 'Video link inserted into post.');
  };

  const allPreviewImages = Array.from(
    new Set([
      ...uploadedImages,
      ...(safeHttpsUrl(thumbnail) ? [safeHttpsUrl(thumbnail)] : []),
    ]),
  ).slice(0, 8);

  return (
    <div className={`rounded-xl border p-3.5 space-y-3 ${accentBorder}`}>
      {/* Header + 3 Unified Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="min-w-0">
          <h4 className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
            <UploadCloud className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>Media Helper</span>
            <span className="text-[10px] font-medium text-slate-400">
              {mode === 'code'
                ? '— Copy or insert public URLs into HTML'
                : mode === 'ai'
                  ? '— Uploaded URLs are shared with AI prompt'
                  : '— Crop, upload & insert directly'}
            </span>
          </h4>
        </div>

        <div
          role="tablist"
          aria-label="Media helper tabs"
          className="inline-flex items-center gap-1 rounded-lg bg-slate-950/90 border border-slate-800 p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeMediaTab === 'image'}
            onClick={() => setActiveMediaTab('image')}
            className={`px-2.5 py-1.5 rounded-md border text-[11px] font-bold flex items-center gap-1.5 transition-colors cursor-pointer ${tabActiveClass('image')}`}
          >
            <ImageIcon className="w-3.5 h-3.5" />
            <span>Image</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeMediaTab === 'promo-video'}
            onClick={() => setActiveMediaTab('promo-video')}
            className={`px-2.5 py-1.5 rounded-md border text-[11px] font-bold flex items-center gap-1.5 transition-colors cursor-pointer ${tabActiveClass('promo-video')}`}
          >
            <Video className="w-3.5 h-3.5" />
            <span>Promo Video</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeMediaTab === 'external-link'}
            onClick={() => setActiveMediaTab('external-link')}
            className={`px-2.5 py-1.5 rounded-md border text-[11px] font-bold flex items-center gap-1.5 transition-colors cursor-pointer ${tabActiveClass('external-link')}`}
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>External Video Link</span>
          </button>
        </div>
      </div>

      {/* TAB 1: IMAGE (INTEGRATED SHAPESHIFTER) */}
      {activeMediaTab === 'image' && (
        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="url"
              placeholder="Active thumbnail / public image URL (https://...)"
              value={thumbnail}
              onChange={(e) => onThumbnailChange(e.target.value)}
              className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-xs focus:ring-2 focus:ring-indigo-500"
            />
            <div className="flex items-center gap-1.5 shrink-0">
              <label className={`px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${imageUploading || disableExternalEffects ? 'opacity-50 pointer-events-none' : ''}`}>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handleQuickImageUpload}
                  className="hidden"
                  disabled={imageUploading || disableExternalEffects}
                />
                {imageUploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UploadCloud className="w-3.5 h-3.5" />}
                <span>{imageUploading ? 'Uploading…' : 'Quick Upload'}</span>
              </label>
            </div>
          </div>

          {imageError && (
            <p className="text-[11px] text-amber-300 flex items-center gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{imageError}</span>
            </p>
          )}

          {/* Integrated ShapeShifter (square / round slider / circle crop uploaded straight to R2) */}
          <ShapeShifterUploader
            site={site}
            folder="posts"
            initialShape={shape}
            onShapeChange={onShapeChange}
            onUploaded={({ url }: any) => {
              if (!url || String(url).startsWith('data:')) {
                onNotice('Shape preview updated. Configure R2 to upload shaped PNGs publicly.');
                return;
              }
              recordUploadedImage(url);
              onThumbnailChange(url);
              onNotice('Shaped image uploaded to public storage and ready to use.');
            }}
          />

          {/* Uploaded Images Strip — 2 crisp actions per image */}
          {allPreviewImages.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 pt-1">
              {allPreviewImages.map((imgUrl) => {
                const isThumb = thumbnail.trim() === imgUrl;
                return (
                  <div
                    key={imgUrl}
                    className={`flex items-center gap-2.5 p-2 rounded-lg border bg-slate-950/90 ${
                      isThumb ? 'border-emerald-500/50' : 'border-slate-800'
                    }`}
                  >
                    <img
                      src={imgUrl}
                      alt="Uploaded asset"
                      className="w-12 h-12 rounded-md object-cover bg-slate-900 shrink-0 border border-slate-800"
                      referrerPolicy="no-referrer"
                    />
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            onThumbnailChange(imgUrl);
                            onNotice('Selected as post thumbnail.');
                          }}
                          className={`px-2 py-1 rounded text-[10px] font-bold cursor-pointer transition-colors ${
                            isThumb
                              ? 'bg-emerald-600 text-white'
                              : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
                          }`}
                        >
                          {isThumb ? 'Thumbnail ✓' : 'Use as Thumbnail'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleInsertImage(imgUrl)}
                          className="px-2 py-1 rounded bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-300 border border-indigo-500/30 text-[10px] font-bold flex items-center gap-1 cursor-pointer"
                        >
                          {copiedKey === `img_${imgUrl}` ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                          <span>{mode === 'ai' ? 'Copy URL' : 'Insert / Copy URL'}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: PROMO VIDEO (PUBLIC MP4/WEBM <= 25 MB, MANDATORY THUMBNAIL, CSS BORDER-RADIUS 0-40px) */}
      {activeMediaTab === 'promo-video' && (
        <div className="space-y-3">
          <div className="grid md:grid-cols-2 gap-3">
            {/* Step 1: Video file */}
            <div className="rounded-lg border border-slate-800 bg-slate-950/80 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-slate-200">
                  1. Public Promo Video (MP4 / WebM ≤ 25 MB)
                </span>
                <input
                  ref={videoInputRef}
                  type="file"
                  accept="video/mp4,video/webm"
                  onChange={handleSelectVideoFile}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => videoInputRef.current?.click()}
                  disabled={videoUploading || disableExternalEffects}
                  className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                >
                  {videoFile ? 'Change Video' : 'Choose MP4/WebM'}
                </button>
              </div>
              <p className="text-[11px] text-slate-400 truncate">
                {videoFile
                  ? `${videoFile.name} (${(videoFile.size / (1024 * 1024)).toFixed(1)} MB)`
                  : 'Stored under public nc-sites/{brand}/videos/. No re-encoding.'}
              </p>
              {siteKind === 'edtech' && (
                <p className="text-[10px] text-emerald-300/90">
                  Public promo videos are visible to all visitors. For private paid lessons, use the Courses &amp; Videos tab.
                </p>
              )}
            </div>

            {/* Step 2: Mandatory thumbnail */}
            <div className={`rounded-lg border p-3 space-y-2 bg-slate-950/80 ${hasReadyThumbnail ? 'border-slate-800' : 'border-amber-500/50'}`}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-slate-200">
                  2. Thumbnail Image <span className="text-amber-400">* Required</span>
                </span>
                <input
                  ref={thumbInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handleSelectThumbFile}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => thumbInputRef.current?.click()}
                  disabled={videoUploading || disableExternalEffects}
                  className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                >
                  {thumbFile ? 'Change Poster' : 'Upload Poster'}
                </button>
              </div>

              <div className="flex items-center gap-2">
                {(thumbFilePreview || effectiveVideoThumbUrl) && (
                  <img
                    src={thumbFilePreview || effectiveVideoThumbUrl}
                    alt="Video thumbnail preview"
                    className="w-12 h-9 rounded object-cover border border-slate-700 shrink-0"
                  />
                )}
                <input
                  type="url"
                  placeholder="Or paste HTTPS poster URL (uses post thumbnail if set)"
                  value={videoThumbnail}
                  onChange={(e) => onVideoThumbnailChange(e.target.value)}
                  className="flex-1 min-w-0 px-2.5 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-slate-100 text-[11px]"
                />
              </div>

              {!hasReadyThumbnail && (
                <p className="text-[11px] text-amber-300 flex items-center gap-1">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>Required before uploading or saving a promo video.</span>
                </p>
              )}
            </div>
          </div>

          {/* Corner Roundness Slider (CSS border-radius only — never re-encodes video) */}
          <div className="rounded-lg border border-slate-800 bg-slate-950/80 p-3 flex flex-col sm:flex-row sm:items-center gap-3">
            <div className="flex-1 space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-bold text-slate-200">Corner Roundness (CSS only)</span>
                <span className="font-mono text-emerald-300">{clampedRadius}px</span>
              </div>
              <input
                type="range"
                min={0}
                max={40}
                step={1}
                value={clampedRadius}
                onChange={(e) => onVideoRadiusChange(clampVideoRadius(e.target.value))}
                className="w-full accent-emerald-500 cursor-pointer"
                aria-label="Promo video corner roundness"
              />
            </div>

            <button
              type="button"
              onClick={() => void handleUploadPromoVideo()}
              disabled={videoUploading || !videoFile || !hasReadyThumbnail || disableExternalEffects}
              className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed shrink-0"
            >
              {videoUploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UploadCloud className="w-3.5 h-3.5" />}
              <span>{videoUploading ? 'Uploading Video…' : 'Upload Promo Video'}</span>
            </button>
          </div>

          {videoError && (
            <p className="text-[11px] text-amber-300 flex items-center gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{videoError}</span>
            </p>
          )}

          {/* Active Uploaded Promo Video Preview + 2 Actions */}
          {safeDirectVideo && (
            <div className="rounded-lg border border-emerald-500/30 bg-slate-950 p-3 space-y-2.5">
              <video
                controls
                preload="metadata"
                poster={effectiveVideoThumbUrl || undefined}
                src={safeDirectVideo}
                style={{ borderRadius: `${clampedRadius}px` }}
                className="w-full max-h-56 bg-black block"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-slate-400 truncate max-w-full sm:max-w-[55%] font-mono">
                  {safeDirectVideo}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => copyText(safeDirectVideo, 'promo_url', 'Video URL')}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                  >
                    {copiedKey === 'promo_url' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>Copy Video URL</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleInsertVideo(safeDirectVideo, effectiveVideoThumbUrl, clampedRadius)}
                    className="px-2.5 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/40 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{mode === 'ai' ? 'Use with AI' : 'Insert in Post'}</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: EXTERNAL VIDEO LINK (YOUTUBE / SOCIAL — PLAIN, UNTOUCHED) */}
      {activeMediaTab === 'external-link' && (
        <div className="space-y-2.5">
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="url"
              placeholder="Paste YouTube, Facebook, Vimeo, or social video URL (https://...)"
              value={isDirectVideoUrl(videoUrl) ? '' : videoUrl}
              onChange={(e) => onVideoUrlChange(e.target.value)}
              className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-xs focus:ring-2 focus:ring-cyan-500"
            />
            <div className="flex items-center gap-1.5 shrink-0">
              {safeExternalVideo && (
                <>
                  <button
                    type="button"
                    onClick={() => copyText(safeExternalVideo, 'ext_vid', 'Video link')}
                    className="px-2.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                  >
                    {copiedKey === 'ext_vid' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>Copy URL</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleInsertVideo(safeExternalVideo, '', 0)}
                    className="px-2.5 py-2 rounded-lg bg-cyan-600/20 hover:bg-cyan-600/30 text-cyan-300 border border-cyan-500/40 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>{mode === 'ai' ? 'Use with AI' : 'Insert in Post'}</span>
                  </button>
                </>
              )}
            </div>
          </div>
          <p className="text-[11px] text-slate-400">
            External YouTube and social media links are left completely untouched — no cropping, no forced video upload, and no required thumbnail upload.
          </p>
        </div>
      )}
    </div>
  );
}
