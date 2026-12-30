/**
 * Dynamic Favicon and Document Title Synchronization helper
 */

export function resolveFaviconUrl(options: {
  siteFavicon?: string | null;
  siteLogo?: string | null;
  siteName?: string | null;
  primaryColor?: string | null;
}): string {
  const cleanFavicon = options.siteFavicon && !options.siteFavicon.includes('cJk7YcMb')
    ? options.siteFavicon.trim()
    : '';
  if (cleanFavicon) return cleanFavicon;

  const cleanLogo = options.siteLogo && !options.siteLogo.includes('cJk7YcMb')
    ? options.siteLogo.trim()
    : '';
  if (cleanLogo) return cleanLogo;

  const effectiveName = options.siteName?.trim() || 'S';
  const char = effectiveName.charAt(0).toUpperCase() || 'S';
  const color = options.primaryColor?.trim() || '#6366f1';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="${color}"/><text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" font-family="system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif" font-size="36" font-weight="bold" fill="#ffffff">${char}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export function updateFavicon(iconUrl: string | null | undefined): void {
  if (typeof document === 'undefined') return;

  // Purge any stale mother site favicon from client cache
  if (iconUrl && iconUrl.includes('cJk7YcMb')) {
    try {
      localStorage.removeItem('cached_site_logo');
      localStorage.removeItem('mysite_cached_logo');
    } catch (e) {}
    return;
  }

  const linkRels = ['icon', 'shortcut icon', 'apple-touch-icon'];
  const finalUrl = iconUrl?.trim() || '';

  if (finalUrl) {
    linkRels.forEach((rel) => {
      let link: HTMLLinkElement | null = document.querySelector(`link[rel="${rel}"]`);
      if (!link) {
        link = document.createElement('link');
        link.rel = rel;
        document.head.appendChild(link);
      }
      link.href = finalUrl;
    });

    try {
      localStorage.setItem('cached_site_logo', finalUrl);
      localStorage.setItem('mysite_cached_logo', finalUrl);
    } catch (e) {}
  }
}

export function updateDocumentTitle(title: string | null | undefined, fallback = ''): void {
  if (typeof document === 'undefined') return;
  const raw = title?.trim() || fallback?.trim() || '';

  // Purge stale 'Store' or 'Social Agent Store'
  if (raw === 'Store' || raw === 'Social Agent Store') {
    try {
      localStorage.removeItem('cached_site_name');
      localStorage.removeItem('mysite_cached_title');
    } catch (e) {}
    return;
  }

  if (raw) {
    document.title = raw;
    try {
      localStorage.setItem('cached_site_name', raw);
      localStorage.setItem('mysite_cached_title', raw);
    } catch (e) {}
  }
}
