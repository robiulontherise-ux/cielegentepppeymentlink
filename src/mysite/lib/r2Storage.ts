export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
  publicDomain: string;
}

// Media never goes to Supabase Storage. In production the No-Code Middle Worker uploads
// to the `SITE_ASSETS` R2 bucket (`ncUploadFile`); without R2 credentials the editor
// keeps working with an inline data URL (preview only).
export type UploadProvider = 'cloudflare_r2' | 'nocode_r2' | 'inline_data_url';

const R2_STORAGE_KEY = 'meco_r2_config';

export function getSavedR2Config(): R2Config | null {
  try {
    const raw = localStorage.getItem(R2_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch (e) {
    console.warn('Failed to parse cached R2 config', e);
  }
  return null;
}

export function saveR2Config(config: R2Config): void {
  try {
    localStorage.setItem(R2_STORAGE_KEY, JSON.stringify(config));
  } catch (e) {
    console.warn('Failed to save R2 config to localStorage', e);
  }
}

/**
 * Upload a file to Cloudflare R2 bucket.
 * Falls back to Supabase storage if R2 is not configured or fails.
 */
export async function uploadImageToR2(
  file: File,
  folder: 'logos' | 'posts' | 'uploads' = 'uploads',
  overrideConfig?: R2Config | null
): Promise<{ url: string; provider: UploadProvider }> {
  const r2Config = overrideConfig || getSavedR2Config();

  // Try Cloudflare R2 first via the backend /api/upload-r2 endpoint
  try {
    const fileBase64 = await fileToBase64(file);
    const response = await fetch('/api/upload-r2', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fileData: fileBase64,
        fileName: file.name,
        folder,
        r2Config: r2Config || undefined,
      }),
    });

    const result = await response.json();

    if (response.ok && result.success && result.url) {
      return {
        url: result.url,
        provider: 'cloudflare_r2',
      };
    }

    if (result.error === 'MISSING_R2_CREDENTIALS') {
      console.warn('R2 is not configured for /api/upload-r2. Falling back to the inline editor image.');
    } else {
      console.warn('R2 upload failed with response:', result);
    }
  } catch (r2Err) {
    console.warn('R2 upload request error, falling back to the inline editor image:', r2Err);
  }

  // Fallback: an inline data URL keeps the editor usable without any storage secret.
  const inlineUrl = await fileToBase64(file);
  return { url: inlineUrl, provider: 'inline_data_url' };
}

/**
 * Editor upload used by the Admin Panel: No-Code R2 (SITE_ASSETS) first, then the
 * optional `/api/upload-r2` endpoint, then an inline data URL. Never Supabase Storage.
 */
export async function uploadEditorImage(
  file: File,
  folder: 'logos' | 'posts' | 'uploads' = 'uploads',
  site?: { brand_unique_code?: string | null; subdomain?: string | null; domain?: string | null } | null,
): Promise<{ url: string; provider: UploadProvider }> {
  if (site && (site.brand_unique_code || site.subdomain || site.domain)) {
    try {
      const { ncUploadFile } = await import('./nocodeAdmin');
      const result = await ncUploadFile(site as any, file);
      const url = result.data?.url || '';
      if (result.ok && url) return { url, provider: 'nocode_r2' };
    } catch (error) {
      console.warn('No-Code R2 upload failed, trying /api/upload-r2:', error);
    }
  }
  return uploadImageToR2(file, folder);
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = (err) => reject(err);
    reader.readAsDataURL(file);
  });
}
