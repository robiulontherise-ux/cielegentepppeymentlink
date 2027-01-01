import React, { useState, useEffect, useCallback } from 'react';
import { supabase } from './lib/supabaseClient';
import { Category, Post, SiteSettings } from './types';
import Navbar from './components/Navbar';
import Home from './components/Home';
import PostDetail from './components/PostDetail';
import AdminPanel from './components/AdminPanel';
import LazyAuthModal from './components/LazyAuthModal';
import Footer from './components/Footer';
import CustomerPortal from './components/CustomerPortal';
import { getNoCodeAuthSession } from './lib/authWorker';
import { ncIsSiteConfigured, ncGetSite, ncListPosts, ncDeletePost, ncSaveCategories } from './lib/nocodeAdmin';
import { clampVideoRadius, resolveSiteKind } from './lib/mediaUtils';
import { resolveFaviconUrl, resolveSiteTabTitle } from './lib/faviconHelper';
import {
  deleteRow,
  getPublicSiteSettings,
  getSiteSettings,
  listPublicRows,
  listRows,
  resolveOwnerId,
  saveSiteSettings,
  upsertRow,
} from '../lib/siteStore';
import type { SharedDashboardPageContext } from "../components/my-site/types";

// KV documents only ever store a lowercase slug; keep the dashboard in step so a
// category / post is always addressable on the live No-Code site.
const slugify = (value: any, fallback: string): string => {
  const slug = String(value === null || value === undefined ? '' : value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return slug || fallback;
};


export default function App(props: { builderUser?: any, activeSiteId?: string, brandLogoUrl?: string, brandName?: string, onNavigateBrands?: () => void, sharedContext?: SharedDashboardPageContext, onNavigateUpload?: () => void, onBackToHub?: () => void } = {}) {
  const { builderUser, activeSiteId, brandLogoUrl, onNavigateBrands, sharedContext, onNavigateUpload } = props;
  const isSharedMode = Boolean(sharedContext);
  const dataOwnerId = resolveOwnerId(builderUser, sharedContext);
  const dataBrandId = sharedContext?.brandId || activeSiteId || '';

  // If this site app is loaded on checkout subdomain or checkout path/session, render the CheckoutPage directly
  const isCheckoutRequest = 
    window.location.hostname.startsWith('checkout.') || 
    window.location.pathname.startsWith('/pay') || 
    window.location.pathname.startsWith('/checkout') || 
    window.location.search.includes('session=');

  // Standalone checkout route omitted inside embedded Website Builder
  // 1. Auth State
  const [user, setUser] = useState<any>(null);
  const [authLoading, setAuthLoading] = useState(true);

  // 2. Data State (Categories & Posts)
  const [categories, setCategories] = useState<Category[]>([]);
  const [posts, setPosts] = useState<Post[]>([]);
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [siteSettings, setSiteSettings] = useState<SiteSettings | null>(null);

  // 3. Routing / Navigation State
  const [currentView, setCurrentView] = useState<'home' | 'post-detail' | 'admin' | 'my-account'>('home');
  const [activePost, setActivePost] = useState<Post | null>(null);

  // 4. Modal Triggers, Notifications & Context
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalContext, setAuthModalContext] = useState<string>('navbar');
  const [pendingAction, setPendingAction] = useState<{ type: 'buy_volume' | 'take_exam' | 'telegram'; post: Post } | null>(null);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' | 'info' } | null>(null);

  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(null), 4000);
      return () => clearTimeout(timer);
    }
  }, [toast]);

  // Dynamic Browser Tab Title & Favicon Synchronizer
  const updateBrowserTabAndFavicon = useCallback((
    titleName?: string,
    logoUrl?: string,
    primaryColor?: string,
    postTitle?: string,
    faviconOverride?: string,
    domain?: string,
    subdomain?: string,
  ) => {
    const effectiveName = resolveSiteTabTitle({
      siteName: titleName,
      domain,
      subdomain,
    });
    if (!effectiveName) return;

    // Set tab title: if user is viewing a post, show "Post Title — Site Name", otherwise "Site Name"
    const cleanPostTitle = (postTitle && !['untitled', 'untitled post'].includes(postTitle.trim().toLowerCase()))
      ? postTitle.trim()
      : '';
    const finalTitle = cleanPostTitle ? `${cleanPostTitle} — ${effectiveName}` : effectiveName;
    document.title = finalTitle;

    try {
      localStorage.setItem('cached_site_name', effectiveName);
      localStorage.setItem('mysite_cached_title', effectiveName);
    } catch (e) {}

    // Determine Favicon (dedicated favicon -> custom client logo -> dynamic letter badge)
    const faviconUrl = resolveFaviconUrl({
      siteFavicon: faviconOverride,
      siteLogo: logoUrl,
      siteName: effectiveName,
      primaryColor,
    });

    try {
      const iconLinks = document.querySelectorAll<HTMLLinkElement>("link[id='mysite-favicon'], link[id='app-favicon'], link[rel*='icon']");
      if (iconLinks.length > 0) {
        iconLinks.forEach(l => { l.href = faviconUrl; });
      } else {
        const iconLink = document.createElement('link');
        iconLink.id = 'app-favicon';
        iconLink.rel = 'icon';
        iconLink.href = faviconUrl;
        document.head.appendChild(iconLink);
      }

      const appleIconLinks = document.querySelectorAll<HTMLLinkElement>("link[id='mysite-apple-favicon'], link[id='app-apple-favicon'], link[rel='apple-touch-icon']");
      if (appleIconLinks.length > 0) {
        appleIconLinks.forEach(l => { l.href = faviconUrl; });
      } else {
        const appleIconLink = document.createElement('link');
        appleIconLink.id = 'app-apple-favicon';
        appleIconLink.rel = 'apple-touch-icon';
        appleIconLink.href = faviconUrl;
        document.head.appendChild(appleIconLink);
      }

      localStorage.setItem('cached_site_logo', faviconUrl);
      localStorage.setItem('mysite_cached_logo', faviconUrl);
    } catch (e) {}
  }, []);

  // Real-time tab title and favicon sync whenever siteSettings or activePost updates
  useEffect(() => {
    if (siteSettings) {
      updateBrowserTabAndFavicon(
        siteSettings.site_name,
        siteSettings.site_logo,
        siteSettings.primary_color,
        activePost?.title,
        siteSettings.site_favicon,
        siteSettings.domain,
        siteSettings.subdomain,
      );
    }
  }, [siteSettings?.site_name, siteSettings?.site_logo, siteSettings?.site_favicon, siteSettings?.primary_color, siteSettings?.domain, siteSettings?.subdomain, activePost?.title, updateBrowserTabAndFavicon]);

  // 5. Meta CAPI Tracking Hook

  // Check if current user is Admin
  const currentUserOwnerId = resolveOwnerId(user);
  const isAdmin = isSharedMode || (user && siteSettings?.client_id && currentUserOwnerId === siteSettings.client_id) ||
                  (user && siteSettings?.owner_email && user.email === siteSettings.owner_email);

  const verifySharedAccess = useCallback(async (action: 'view' | 'edit') => {
    if (!sharedContext) return;
    if (sharedContext.pageKey !== 'website_builder' && sharedContext.pageKey !== '*') {
      throw new Error('This shared access grant is not valid for Website Builder.');
    }
    const { data: allowed, error } = await supabase.rpc('has_dashboard_page_access', {
      p_client_id: sharedContext.clientId,
      p_brand_id: sharedContext.brandId,
      p_page_key: 'website_builder',
      p_action: action,
    });
    if (error) throw error;
    if (allowed !== true) throw new Error(`Active shared ${action} access for Website Builder was not verified.`);
  }, [sharedContext]);

  const verifySharedEditWithFeedback = useCallback(async () => {
    try {
      await verifySharedAccess('edit');
    } catch (error: any) {
      setToast({ message: `Save blocked: ${error?.message || 'Active shared edit access was not verified.'}`, type: 'error' });
      throw error;
    }
  }, [verifySharedAccess]);

  // Resolve the no-code site's first-party Auth Worker session.
  useEffect(() => {
    if (builderUser) {
      setUser(builderUser);
      setAuthLoading(false);
      return;
    }
    let active = true;
    getNoCodeAuthSession()
      .then((authSession) => {
        if (!active) return;
        const authUser = authSession?.user;
        setUser(authUser ? {
          ...authUser,
          user_metadata: {
            full_name: authUser.name,
            avatar_url: authUser.image || null,
          },
        } : null);
      })
      .catch((error) => {
        console.error('Auth Worker session check failed:', error);
        if (active) setUser(null);
      })
      .finally(() => {
        if (active) setAuthLoading(false);
      });

    return () => { active = false; };
  }, [builderUser]);

  // Fetch site_settings / categories / posts from Cloudflare KV (site-read-worker).
  // There is no Supabase and no Neon on this path: every document is KV + Durable Objects.
  const fetchSiteData = useCallback(async () => {
    try {
      let settingsData: any = null;
      let settingsExist = false;
      let targetClientId: string | null = dataOwnerId || null;
      let targetBrandId: string | null = dataBrandId || activeSiteId || null;

      if (isSharedMode) {
        await verifySharedAccess('view');
        targetClientId = dataOwnerId || null;
        const result = await getSiteSettings({ clientId: dataOwnerId || '', brandId: targetBrandId || '' });
        settingsExist = result.exists === true;
        settingsData = settingsExist ? result.settings : null;
      } else if (activeSiteId) {
        // The brand id is the site id (one site_settings document per brand).
        const result = await getSiteSettings({
          clientId: dataOwnerId,
          brandId: activeSiteId,
          siteId: activeSiteId,
        });
        settingsExist = result.exists === true;
        settingsData = settingsExist ? result.settings : null;
        if (settingsData?.client_id) targetClientId = settingsData.client_id;
      } else if (dataOwnerId) {
        // Legacy mode (first site for the user): newest client-scoped settings document.
        targetClientId = dataOwnerId;
        const result = await getSiteSettings({ clientId: targetClientId });
        settingsExist = result.exists === true;
        settingsData = settingsExist ? result.settings : null;
      } else {
        // Public storefront: resolve the hostname through the anonymous KV route.
        const params = new URLSearchParams(window.location.search);
        const paramSubdomain = params.get('subdomain') || '';
        const paramCustomDomain = params.get('custom_domain') || '';
        const currentDomain = window.location.hostname;
        let subdomain = paramSubdomain.trim().toLowerCase();
        if (!subdomain && currentDomain.endsWith('.socialagent.site')) {
          const raw = currentDomain.replace('.socialagent.site', '');
          if (raw && raw !== 'www' && raw !== 'socialagent.site') subdomain = raw;
        }
        try {
          const result = await getPublicSiteSettings({
            hostname: paramCustomDomain || (subdomain ? '' : currentDomain),
            subdomain,
          });
          settingsData = result.settings;
          settingsExist = Boolean(result.settings);
        } catch (publicError) {
          console.warn('No public site is registered for this hostname yet.', publicError);
        }
        if (settingsData?.client_id) targetClientId = settingsData.client_id;
      }

      if (settingsExist && settingsData) {
        // Authoritative site_type lookup: if siteSettings omits site_type (or stores legacy 'digital'),
        // check the provisioned No-Code site record so EdTech sites always show Courses & Videos.
        let resolvedSettings = settingsData;
        const brandCodeForType = String(settingsData.brand_unique_code || '').trim();
        const rawStoredType = String(settingsData.site_type || '').trim().toLowerCase();
        if (brandCodeForType && !rawStoredType) {
          try {
            const provRes = await ncGetSite(brandCodeForType);
            const provType = provRes.data?.site?.site_type;
            if (provRes.ok && provType) {
              resolvedSettings = {
                ...settingsData,
                site_type: resolveSiteKind(rawStoredType, provType),
              };
            }
          } catch {
            // Keep loaded settings if provisioning lookup is unreachable.
          }
        } else if (rawStoredType === 'digital') {
          resolvedSettings = { ...settingsData, site_type: 'edtech' };
        }
        setSiteSettings(resolvedSettings);

        // Subdomain to Custom Domain 301/Canonical Redirect:
        // If the brand has a custom domain configured and user hits the free subdomain outside iframe:
        if (resolvedSettings.domain && !builderUser && typeof window !== 'undefined' && window.self === window.top) {
          const currentHost = window.location.hostname.toLowerCase().trim();
          const targetDomain = resolvedSettings.domain.toLowerCase().trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
          if (targetDomain && currentHost !== targetDomain && currentHost.endsWith('.socialagent.site')) {
            window.location.replace(`https://${targetDomain}${window.location.pathname}${window.location.search}`);
            return;
          }
        }
      } else {
        setSiteSettings(null);
      }

      // Set browser tab title & favicon using site_name or domain/subdomain fallback
      if (settingsData) {
        updateBrowserTabAndFavicon(
          settingsData.site_name,
          brandLogoUrl || settingsData.brand_logo_url || settingsData.site_logo,
          settingsData.primary_color,
          activePost?.title,
          settingsData.show_favicon === false ? '' : settingsData.site_favicon,
          settingsData.domain,
          settingsData.subdomain,
        );
      }

      targetBrandId = settingsData?.brand_id || targetBrandId;
      if (!targetClientId) return;

      // An anonymous visitor reads the public projection; a signed-in owner (or a shared
      // freelancer) reads the authenticated Site Section routes.
      const isPublicView = !isSharedMode && !activeSiteId && !builderUser?.id;
      const rowScope = isSharedMode ? 'brand' : 'brand_or_client';
      const readRows = async (kind: 'categories' | 'posts' | 'pages') => {
        if (isPublicView) {
          const res = await listPublicRows(kind, { clientId: targetClientId as string, brandId: targetBrandId || '' });
          return res.rows;
        }
        const res = await listRows(kind, {
          clientId: targetClientId as string,
          brandId: targetBrandId || '',
          scope: rowScope,
        });
        return res.rows;
      };

      // Categories (brand-scoped document + the legacy brand-less rows in owner mode).
      const catRows = await readRows('categories');
      setCategories(
        [...catRows].sort(
          (a: any, b: any) => (Number(a.order_index) || 0) - (Number(b.order_index) || 0),
        ) as Category[],
      );

      // Posts
      const postRows = await readRows('posts');
      // Strip any legacy 'Untitled Post' placeholder and resolve the display flags stored
      // inside digital_settings, so a checked checkbox always reloads checked.
      const cleanPosts = postRows.map((p: any) => {
        const ds = (typeof p.digital_settings === 'object' && p.digital_settings) ? p.digital_settings : {};
        return {
          ...p,
          title: (p.title && ['untitled', 'untitled post'].includes(String(p.title).trim().toLowerCase())) ? '' : (p.title || ''),
          format_type: p.format_type || ds.format_type || 'standard',
          code_language: p.code_language || ds.code_language || null,
          show_details_btn: p.show_details_btn !== undefined ? p.show_details_btn : (ds.show_details_btn ?? true),
          show_share_btn: p.show_share_btn !== undefined ? p.show_share_btn : (ds.show_share_btn ?? true),
          show_thumbnail: ds.show_thumbnail ?? (p.show_thumbnail ?? true),
          show_full_post: p.show_full_post !== undefined ? p.show_full_post : (ds.show_full_post ?? false),
          show_as_landing: p.show_as_landing !== undefined ? p.show_as_landing : (ds.show_as_landing ?? false),
          is_custom_page: p.is_custom_page !== undefined ? p.is_custom_page : (ds.is_custom_page ?? false),
          status: (p.status === 'draft' || ds.status === 'draft') ? 'draft' : 'published',
          show_on_home: p.show_on_home !== undefined ? p.show_on_home !== false : (ds.show_on_home !== false),
          summary: p.summary || ds.summary || '',
          tags: p.tags || ds.tags || [],
          digital_settings: ds
        };
      });
      setPosts(
        cleanPosts.sort((a: any, b: any) => String(b.created_at || '').localeCompare(String(a.created_at || ''))) as Post[],
      );

      // No-Code sites keep published posts in KV (serial order + SEO + hidden flags). Prefer that
      // list when reachable so the builder preview matches the live Client Worker.
      const ncSite = settingsData as any;
      if (ncIsSiteConfigured(ncSite)) {
        try {
          const ncRes = await ncListPosts(ncSite);
          const ncPosts = Array.isArray((ncRes.data as any)?.posts) ? (ncRes.data as any).posts : [];
          if (ncRes.ok && ncPosts.length) {
            setPosts(ncPosts.map((p: any) => ({
              id: `nc_${p.category || 'general'}_${p.slug}`,
              title: p.title || '',
              slug: p.slug,
              content: p.body || '',
              category_id: p.category || 'general',
              category_slug: p.category || 'general',
              thumbnail: p.thumb_url || '',
              created_at: p.created_at || new Date().toISOString(),
              updated_at: p.updated_at || undefined,
              product_type: p.product_type || 'digital',
              price: Number(p.price) || 0,
              serial: Number(p.serial) || undefined,
              course_id: p.course_id || undefined,
              is_hidden: p.isHidden === true,
              is_custom_page: p.isHidden === true,
              status: p.status === 'draft' ? 'draft' : 'published',
              show_on_home: p.show_on_home !== false,
              summary: p.seoDescription || '',
              tags: Array.isArray(p.seoKeywords) ? p.seoKeywords : [],
              seo_title: p.seoTitle || '',
              seo_description: p.seoDescription || '',
              seo_keywords: Array.isArray(p.seoKeywords) ? p.seoKeywords : [],
              video_url: p.video_url || '',
              video_thumbnail: p.video_thumbnail || '',
              video_radius: clampVideoRadius(p.video_radius),
              digital_settings: {
                buttons: Array.isArray(p.buttons) ? p.buttons : [],
                ...(p.video_url ? { video_url: p.video_url } : {}),
                ...(p.video_thumbnail ? { video_thumbnail: p.video_thumbnail } : {}),
                video_radius: clampVideoRadius(p.video_radius),
              },
            })) as Post[]);
          }
        } catch (ncError) {
          console.warn('No-Code KV posts unavailable, keeping the KV posts document', ncError);
        }
      }
    } catch (err) {
      console.warn('Error fetching the site documents from KV', err);
    }
  }, [activeSiteId, builderUser, dataBrandId, dataOwnerId, isSharedMode, verifySharedAccess]);
  useEffect(() => {
    fetchSiteData();
  }, [fetchSiteData]);

  // Sync Hash in URL for deep linking / bookmarking
  useEffect(() => {
    const handleHashChange = () => {
      const hash = window.location.hash.replace('#', '');
      if (hash.startsWith('post/')) {
        const slug = hash.replace('post/', '');
        const found = posts.find((p) => p.slug === slug || p.id === slug);
        if (found) {
          if (found.status === 'draft' && !isAdmin) {
            setActivePost(null);
            setCurrentView('home');
            return;
          }
          setActivePost(found);
          setCurrentView('post-detail');
        }
      } else if (hash === 'admin') {
        setCurrentView('admin');
      } else if (hash === 'my-account') {
        setCurrentView('my-account');
      } else if (hash.startsWith('category/')) {
        const catSlug = hash.replace('category/', '');
        const foundCat = categories.find((c) => c.slug === catSlug || c.id === catSlug);
        if (foundCat) {
          setActiveCategory(foundCat.id);
          setCurrentView('home');
        }
      } else if (hash === '' || hash === 'home') {
        setCurrentView('home');
      }
    };

    window.addEventListener('hashchange', handleHashChange);
    handleHashChange();

    return () => window.removeEventListener('hashchange', handleHashChange);
  }, [posts, categories, isAdmin]);

  // Navigate to Post Detail
  const handleSelectPost = (post: Post) => {
    setActivePost(post);
    setCurrentView('post-detail');
    window.location.hash = `post/${post.slug}`;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Navigate Home
  const handleNavigateHome = () => {
    setCurrentView('home');
    setActivePost(null);
    window.location.hash = '';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Navigate Admin
  const handleNavigateAdmin = () => {
    if (!user) {
      setAuthModalContext('admin');
      setAuthModalOpen(true);
      return;
    }
    if (isAdmin) {
      setCurrentView('admin');
      window.location.hash = 'admin';
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      setToast({ message: 'Access Restricted. You are not the owner of this website.', type: "error" });
    }
  };

  // --- LAZY AUTH TRIGGERS ---



  // --- ADMIN CMS ACTIONS ---

  // Keep browser title in sync with site name
  useEffect(() => {
    if (siteSettings?.site_name?.trim()) {
      document.title = siteSettings.site_name.trim();
    }
  }, [siteSettings?.site_name]);

  const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const handleSaveCategory = async (cat: Category) => {
    const effectiveClientId = resolveOwnerId(user)
      || ((siteSettings?.client_id && UUID_REGEX.test(siteSettings.client_id)) ? siteSettings.client_id : siteSettings?.client_id)
      || null;

    const validCatIds = categories.map((c) => c.id);
    const sanitizedCat: any = {
      id: cat.id || `cat_${Date.now()}`,
      client_id: dataOwnerId || effectiveClientId,
      name: (cat.name || '').trim() || 'General',
      slug: slugify(cat.slug || cat.name, `cat-${Date.now()}`),
      order_index: typeof cat.order_index === 'number' ? cat.order_index : 0,
      description: cat.description || null,
      icon_name: cat.icon_name || 'BookOpen',
      icon_image: cat.icon_image || null,
      custom_badge: cat.custom_badge || null,
      parent_id: (cat.parent_id && validCatIds.includes(cat.parent_id)) ? cat.parent_id : null,
      brand_id: isSharedMode ? dataBrandId : siteSettings?.brand_id || cat.brand_id || null,
      created_at: cat.created_at || new Date().toISOString()
    };

    // No-Code sites keep nav categories in the Middle Worker (embedded in the Client Worker).
    const ncSite = siteSettings as any;
    if (ncIsSiteConfigured(ncSite)) {
      const savedCat: Category = { ...cat, ...sanitizedCat } as Category;
      try {
        const nextCategories = [...categories.filter((c) => c.id !== savedCat.id), savedCat]
          .sort((a, b) => (a.order_index || 0) - (b.order_index || 0))
          .map((c) => ({ ...c, id: String(c.slug || c.id) }));
        const ncRes = await ncSaveCategories(ncSite, nextCategories);
        if (!ncRes.ok) {
          setToast({ message: (ncRes.data as any)?.message || 'No-Code category save failed.', type: 'error' });
          return;
        }
        setCategories((prev) => {
          const idx = prev.findIndex((c) => c.id === savedCat.id);
          const updated = idx >= 0 ? prev.map((c, i) => (i === idx ? savedCat : c)) : [...prev, savedCat];
          return [...updated].sort((a, b) => (a.order_index || 0) - (b.order_index || 0));
        });
      } catch (err: any) {
        setToast({ message: `No-Code category save failed: ${err?.message || err}`, type: 'error' });
      }
      return;
    }

    try {
      await verifySharedEditWithFeedback();
      const saved = await upsertRow('categories', sanitizedCat, {
        brandId: String(sanitizedCat.brand_id || dataBrandId || ''),
        clientId: String(sanitizedCat.client_id || ''),
      });
      const savedCat: Category = {
        ...cat,
        ...sanitizedCat,
        ...(saved?.row || {}),
      } as Category;
      setCategories((prev) => {
        const idx = prev.findIndex((c) => c.id === savedCat.id);
        let updated;
        if (idx >= 0) {
          updated = [...prev];
          updated[idx] = savedCat;
        } else {
          updated = [...prev, savedCat];
        }
        updated.sort((a, b) => a.order_index - b.order_index);
        return updated;
      });
    } catch (err: any) {
      console.warn('KV categories error:', err);
      setToast({ message: `Error saving category: ${err?.message || err}`, type: 'error' });
    }
  };

  const handleSaveCategoriesBatch = async (orderedCategories: Category[]) => {
    const ncSite = siteSettings as any;
    if (ncIsSiteConfigured(ncSite)) {
      try {
        const payload = orderedCategories.map((c, idx) => ({
          ...c,
          id: String(c.slug || c.id),
          order_index: idx + 1,
        }));
        const ncRes = await ncSaveCategories(ncSite, payload);
        if (!ncRes.ok) {
          setToast({ message: (ncRes.data as any)?.message || 'Category reorder failed.', type: 'error' });
          return;
        }
        setCategories(orderedCategories.map((c, idx) => ({ ...c, order_index: idx + 1 })));
      } catch (err: any) {
        setToast({ message: `Category reorder failed: ${err?.message || err}`, type: 'error' });
      }
      return;
    }
    const normalized = orderedCategories.map((c, idx) => ({ ...c, order_index: idx + 1 }));
    setCategories(normalized);
    for (const c of normalized) {
      await handleSaveCategory(c);
    }
  };

  const handleDeleteCategory = async (catId: string) => {
    try {
      await verifySharedEditWithFeedback();
      const ncSite = siteSettings as any;
      if (ncIsSiteConfigured(ncSite)) {
        const nextCategories = categories
          .filter((c) => c.id !== catId)
          .map((c) => ({ ...c, id: String(c.slug || c.id) }));
        const ncRes = await ncSaveCategories(ncSite, nextCategories);
        if (!ncRes.ok) {
          setToast({ message: (ncRes.data as any)?.message || 'No-Code category delete failed.', type: 'error' });
          return;
        }
        setCategories((prev) => prev.filter((c) => c.id !== catId));
        return;
      }
      await deleteRow('categories', catId, {
        brandId: String(isSharedMode ? dataBrandId : siteSettings?.brand_id || ''),
        clientId: String(dataOwnerId || ''),
      });
    } catch (err: any) {
      console.warn('KV delete category error:', err);
      setToast({ message: `Error deleting category: ${err?.message || err}`, type: 'error' });
      return;
    }

    setCategories((prev) => prev.filter((c) => c.id !== catId));
  };

  const handleSavePost = async (post: Post) => {
    const effectiveClientId = resolveOwnerId(user)
      || ((siteSettings?.client_id && UUID_REGEX.test(siteSettings.client_id)) ? siteSettings.client_id : siteSettings?.client_id)
      || null;

    const validCatIds = categories.map((c) => c.id);
    const validCategoryId = (post.category_id && validCatIds.includes(post.category_id))
      ? post.category_id
      : null;

    const isUntitlePlaceholder = post.title && ['untitled', 'untitled post'].includes(post.title.trim().toLowerCase());
    const cleanTitle = isUntitlePlaceholder ? '' : (post.title || '').trim();

    // Display flags are stored inside digital_settings so one KV document carries every
    // post option (no schema migrations, no nullable columns).
    const digitalSettingsPayload: any = {
      ...(post.digital_settings || {}),
      format_type: post.format_type || 'standard',
      code_language: post.code_language || null,
      show_details_btn: post.show_details_btn !== false,
      show_share_btn: post.show_share_btn !== false,
      show_thumbnail: post.show_thumbnail !== false,
      show_full_post: !!post.show_full_post,
      show_as_landing: !!post.show_as_landing,
      is_custom_page: !!post.is_custom_page,
      status: post.status === 'draft' ? 'draft' : 'published',
      show_on_home: post.show_on_home !== false,
      summary: post.summary || null,
      tags: post.tags || [],
      ...(post.video_url ? { video_url: post.video_url } : { video_url: undefined }),
      ...(post.video_thumbnail ? { video_thumbnail: post.video_thumbnail } : { video_thumbnail: undefined }),
      video_radius: clampVideoRadius(post.video_radius),
    };

    // The KV post document (section:site:{client}:{brand}:posts row).
    const sanitizedPayload: any = {
      id: post.id || `post_${Date.now()}`,
      client_id: effectiveClientId,
      title: cleanTitle,
      slug: slugify(post.slug || cleanTitle, `post-${Date.now()}`),
      content: post.content || '',
      category_id: validCategoryId,
      category_slug: slugify((categories.find((c) => c.id === validCategoryId) as any)?.slug || 'general', 'general'),
      thumbnail: post.thumbnail || null,
      video_url: post.video_url || '',
      video_thumbnail: post.video_thumbnail || '',
      video_radius: clampVideoRadius(post.video_radius),
      views_count: typeof post.views_count === 'number' ? post.views_count : 0,
      created_at: post.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
      product_type: post.product_type || 'physical',
      price: (post as any).price || 0,
      serial: (post as any).serial || 0,
      is_hidden: !!(post as any).is_hidden,
      status: post.status === 'draft' ? 'draft' : 'published',
      show_on_home: post.show_on_home !== false,
      seo_title: (post as any).seo_title || '',
      seo_description: (post as any).seo_description || '',
      seo_keywords: (post as any).seo_keywords || [],
      digital_settings: digitalSettingsPayload,
      brand_id: isSharedMode ? dataBrandId : siteSettings?.brand_id || post.brand_id || null,
    };

    try {
      await verifySharedEditWithFeedback();
      const saved = await upsertRow('posts', sanitizedPayload, {
        brandId: String(sanitizedPayload.brand_id || dataBrandId || ''),
        clientId: String(sanitizedPayload.client_id || ''),
      });
      const successData = saved?.row || null;

      // Merge saved data with any UI-only fields so preview works seamlessly
      const savedPost: Post = {
        ...post,
        ...sanitizedPayload,
        format_type: post.format_type || 'standard',
        code_language: post.code_language || null,
        show_as_landing: !!post.show_as_landing,
        show_full_post: !!post.show_full_post,
        show_details_btn: post.show_details_btn !== false,
        show_share_btn: post.show_share_btn !== false,
        show_thumbnail: post.show_thumbnail !== false,
        is_custom_page: !!post.is_custom_page,
        status: post.status === 'draft' ? 'draft' : 'published',
        show_on_home: post.show_on_home !== false,
        ...(successData || {})
      };

      setPosts((prev) => {
        const idx = prev.findIndex((p) => p.id === savedPost.id);
        if (idx >= 0) {
          const updated = [...prev];
          updated[idx] = savedPost;
          return updated;
        } else {
          return [savedPost, ...prev];
        }
      });
      setToast({ message: 'Post saved and published successfully!', type: 'success' });
    } catch (err: any) {
      console.warn('KV posts error:', err);
      setToast({ message: `Error saving post: ${err?.message || err}`, type: 'error' });
    }
  };

  // Local state refresh after a successful No-Code publish (no KV write needed).
  const handlePostPublished = (post: Post) => {
    setPosts((prev) => {
      const idx = prev.findIndex((p) => p.slug === post.slug);
      if (idx >= 0) {
        const updated = [...prev];
        updated[idx] = post;
        return updated;
      }
      return [post, ...prev];
    });
  };

  const handleSaveSiteSettings = async (settings: SiteSettings) => {
    const effectiveClientId = resolveOwnerId(user)
      || ((siteSettings?.client_id && UUID_REGEX.test(siteSettings.client_id)) ? siteSettings.client_id : siteSettings?.client_id)
      || null;

    const resolvedOwnerId = String(dataOwnerId || resolveOwnerId(builderUser) || effectiveClientId || '').trim();
    const resolvedBrandId = String(settings.brand_id || siteSettings?.brand_id || dataBrandId || activeSiteId || '').trim();
    const siteId = siteSettings?.id || settings.id || resolvedBrandId || 'default';
    const resolvedBrandLogo = String(brandLogoUrl || siteSettings?.brand_logo_url || siteSettings?.site_logo || '').trim();
    const sitePayload: any = {
      ...siteSettings,
      ...settings,
      id: siteId,
      site_name: typeof settings.site_name === 'string'
        ? settings.site_name.trim()
        : (siteSettings?.site_name || ''),
      site_logo: resolvedBrandLogo,
      brand_logo_url: resolvedBrandLogo,
    };
    if (resolvedOwnerId) sitePayload.client_id = resolvedOwnerId;
    if (resolvedBrandId) sitePayload.brand_id = resolvedBrandId;
    if (!isSharedMode && sitePayload.website_service_active === undefined) sitePayload.website_service_active = true;
    if (!isSharedMode && !sitePayload.website_service_expires_at) {
      sitePayload.website_service_expires_at = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    }

    await verifySharedEditWithFeedback();
    // Same-origin save -> KV persist + NC_MIDDLE_WORKER service-binding auto-redeploy.
    const saved = await saveSiteSettings(sitePayload, {
      brandId: resolvedBrandId,
      clientId: resolvedOwnerId,
    });

    // A freelancer may manage an existing site but cannot initialize a new paid site.
    if (isSharedMode && saved?.created) {
      throw new Error('The client must initialize this website in Website Builder before a freelancer can manage its settings.');
    }

    const nextSettings = (saved?.settings || sitePayload) as SiteSettings;
    setSiteSettings(nextSettings);
    updateBrowserTabAndFavicon(
      nextSettings.site_name,
      nextSettings.brand_logo_url || nextSettings.site_logo || resolvedBrandLogo,
      nextSettings.primary_color,
      activePost?.title,
      nextSettings.show_favicon === false ? '' : nextSettings.site_favicon,
      nextSettings.domain,
      nextSettings.subdomain,
    );

    return {
      redeployed: saved?.redeployed === true,
      redeploy_error: String(saved?.redeploy_error || ''),
    };
  };

  const handleDeletePost = async (postId: string) => {
    const ncSite = siteSettings as any;
    const targetPost = posts.find((p) => p.id === postId);
    if (ncIsSiteConfigured(ncSite) && targetPost) {
      try {
        const ncRes = await ncDeletePost(ncSite, targetPost.slug, targetPost.category_slug || targetPost.category_id);
        if (!ncRes.ok) {
          setToast({ message: (ncRes.data as any)?.message || 'No-Code delete failed.', type: 'error' });
          return;
        }
        setPosts((prev) => prev.filter((p) => p.id !== postId));
        setToast({ message: 'Post deleted from your No-Code site.', type: 'info' });
      } catch (err: any) {
        setToast({ message: `Delete failed: ${err?.message || err}`, type: 'error' });
      }
      return;
    }
    try {
      await verifySharedEditWithFeedback();
      await deleteRow('posts', postId, {
        brandId: String(isSharedMode ? dataBrandId : siteSettings?.brand_id || ''),
        clientId: String(dataOwnerId || ''),
      });
      setToast({ message: 'Post deleted successfully.', type: 'info' });
    } catch (err: any) {
      console.warn('KV delete post error:', err);
      setToast({ message: `Error deleting post: ${err?.message || err}`, type: 'error' });
      return;
    }

    setPosts((prev) => prev.filter((p) => p.id !== postId));
  };

  return (
    <div className={`${builderUser ? 'min-h-[650px]' : 'min-h-screen'} bg-slate-950 text-slate-100 flex flex-col font-sans antialiased selection:bg-indigo-500 selection:text-white ${siteSettings?.text_size === 'small' ? 'text-sm' : siteSettings?.text_size === 'large' ? 'text-lg' : 'text-base'}`}>
      
      {siteSettings?.primary_color && (
        <style dangerouslySetInnerHTML={{__html: `
          :root {
            --color-indigo-400: ${siteSettings.primary_color};
            --color-indigo-500: ${siteSettings.primary_color};
            --color-indigo-600: ${siteSettings.primary_color};
          }
          .text-indigo-400, .text-indigo-500, .hover\:text-indigo-400:hover, .group-hover\:text-indigo-400:hover, .group-hover\:text-indigo-300:hover {
            color: var(--color-indigo-500) !important;
          }
          .bg-indigo-500, .bg-indigo-600, .hover\:bg-indigo-600:hover {
            background-color: var(--color-indigo-500) !important;
          }
          .border-indigo-500, .hover\:border-indigo-500:hover, .focus\:ring-indigo-500:focus, .group-hover\:border-indigo-500\/50:hover {
            border-color: var(--color-indigo-500) !important;
          }
          .focus\:ring-indigo-500:focus {
            --tw-ring-color: var(--color-indigo-500) !important;
          }
          .shadow-indigo-500\/10, .hover\:shadow-indigo-500\/10:hover {
            --tw-shadow-color: color-mix(in srgb, var(--color-indigo-500) 10%, transparent);
          }
        `}} />
      )}

      
      {/* 1. Primary Header Navigation */}
      <Navbar
        siteSettings={siteSettings}
        brandLogoUrl={brandLogoUrl}
        categories={categories}
        activeCategory={activeCategory}
        onSelectCategory={(catId) => {
          setActiveCategory(catId);
          setCurrentView('home');
          window.location.hash = catId ? `category/${categories.find((c) => c.id === catId)?.slug || catId}` : '';
        }}
        user={user}
        isAdmin={isAdmin}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        onOpenAuthModal={(ctx) => {
          setAuthModalContext(ctx || 'navbar');
          setAuthModalOpen(true);
        }}
        currentView={currentView}
        onNavigateHome={handleNavigateHome}
        onNavigateAdmin={handleNavigateAdmin}
        onBackToHub={props.onBackToHub}
      />

      {/* 2. Main Content Routing View */}
      <div className="flex-1">
        {currentView === 'home' && (
          <Home
            categories={categories}
            posts={posts}
            siteSettings={siteSettings}
            activeCategory={activeCategory}
            searchQuery={searchQuery}
            setSearchQuery={setSearchQuery}
            onSelectCategory={(catId) => {
              setActiveCategory(catId);
              window.location.hash = catId ? `category/${categories.find((c) => c.id === catId)?.slug || catId}` : '';
            }}
            onSelectPost={handleSelectPost}
            onOpenAuthModal={() => {
              setAuthModalContext('navbar');
              setAuthModalOpen(true);
            }}
          />
        )}

        {currentView === 'post-detail' && activePost && (
          <PostDetail
            post={activePost}
            category={categories.find((c) => c.id === activePost.category_id)}
            relatedPosts={posts.filter((p) => (
              p.category_id === activePost.category_id
              && p.id !== activePost.id
              && p.status !== 'draft'
              && p.show_on_home !== false
            ))}
            user={user}
            onBack={handleNavigateHome}
            onSelectPost={handleSelectPost}
            onOpenAuthModal={() => {
              setAuthModalContext('checkout');
              setAuthModalOpen(true);
            }}
          />
        )}
        
        {currentView === 'my-account' && user && !isAdmin && (
          <React.Suspense fallback={<div className="p-8 text-center"><span className="animate-spin text-gray-500">Loading portal...</span></div>}>
            <CustomerPortal siteSettings={siteSettings} user={user} />
          </React.Suspense>
        )}

        {currentView === 'admin' && (
          <AdminPanel
            categories={categories}
            posts={posts}
            siteSettings={siteSettings}
            brandLogoUrl={brandLogoUrl}
            onNavigateBrands={onNavigateBrands}
            onSaveSiteSettings={handleSaveSiteSettings}
            onSaveCategory={handleSaveCategory}
            onSaveCategories={handleSaveCategoriesBatch}
            onDeleteCategory={handleDeleteCategory}
            onSavePost={handleSavePost}
            onDeletePost={handleDeletePost}
            onPostPublished={handlePostPublished}
            onBackToSite={handleNavigateHome}
            onNavigateUpload={onNavigateUpload}
            userEmail={user?.email || 'admin@example.com'}
          />
        )}
      </div>

      {/* 3. Footer */}
      <Footer siteSettings={siteSettings} />

      {/* 4. Modals & Drawers */}
      <LazyAuthModal
        isOpen={authModalOpen}
        contextAction={authModalContext}
        onClose={() => setAuthModalOpen(false)}
      />
      
      {/* Toast Notification Banner (prevents native browser alerts displaying socialagent.site) */}
      {toast && (
        <div
          className="fixed bottom-6 right-6 z-[100000] max-w-md flex items-center justify-between gap-3 px-4 py-3 rounded-xl shadow-2xl backdrop-blur-md border animate-in fade-in slide-in-from-bottom-3 duration-200"
          style={{
            backgroundColor: toast.type === 'error' ? 'rgba(153, 27, 27, 0.95)' : toast.type === 'success' ? 'rgba(6, 78, 59, 0.95)' : 'rgba(30, 41, 59, 0.95)',
            borderColor: toast.type === 'error' ? '#ef4444' : toast.type === 'success' ? '#10b981' : '#64748b',
            color: '#fff'
          }}
        >
          <span className="text-xs sm:text-sm font-semibold">{toast.message}</span>
          <button
            onClick={() => setToast(null)}
            className="text-xs text-white/70 hover:text-white px-1.5 py-0.5 rounded hover:bg-white/10 transition-colors ml-2"
          >
            ✕
          </button>
        </div>
      )}

    </div>
  );
}
