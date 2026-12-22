export interface NoCodeAuthSession {
  session: { id: string; expiresAt: string; [key: string]: unknown };
  user: { id: string; name: string; email: string; emailVerified?: boolean; image?: string | null; [key: string]: unknown };
}

export async function getNoCodeAuthSession(): Promise<NoCodeAuthSession | null> {
  return null;
}

export async function signOutNoCodeAuth(): Promise<void> {}

export async function requestNoCodeEmailOtp(_email: string, _brandId?: string): Promise<{ ok: boolean; message?: string }> {
  return { ok: true, message: 'Preview mode: tenant email auth is disabled locally.' };
}

export async function verifyNoCodeEmailOtp(_email: string, _otp: string, _brandId?: string): Promise<NoCodeAuthSession | null> {
  throw new Error('Preview mode: tenant email verification is disabled locally.');
}

export async function requestNoCodeTelegramLink(_brandId?: string): Promise<{ url?: string; token?: string; expiresIn?: number }> {
  throw new Error('Preview mode: Telegram login is disabled locally.');
}

export async function verifyNoCodeTelegram(_token: string): Promise<NoCodeAuthSession | null> {
  throw new Error('Preview mode: Telegram login is disabled locally.');
}

export function startNoCodeGoogleLogin(_callbackUrl?: string): void {
  // No-op in local preview mode
}
