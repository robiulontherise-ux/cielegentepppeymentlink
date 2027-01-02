import React, { useEffect, useRef, useState } from 'react';
import { ADMIN_EMAIL } from '../lib/supabaseClient';
import { signOutNoCodeAuth } from '../lib/authWorker';
import { Category, SiteSettings } from '../types';
import {
  ShieldCheck,
  LogOut,
  X,
  BookOpen,
  Search,
  ArrowLeft,
  LayoutDashboard,
  ShoppingBag,
  KeyRound,
  FileCheck2,
  Award,
  Menu,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
} from 'lucide-react';

interface NavbarProps {
  categories: Category[];
  siteSettings?: SiteSettings | null;
  brandLogoUrl?: string;
  activeCategory: string | null;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  onSelectCategory: (categoryId: string | null) => void;
  user: any;
  isAdmin: boolean;
  onOpenAuthModal: (context?: string) => void;
  currentView: 'home' | 'post-detail' | 'my-account' | 'admin';
  onNavigateHome: () => void;
  onNavigateAdmin: () => void;
  onBackToHub?: () => void;
  onSimulateLogin?: (email: string) => void;
  disableAuthActions?: boolean;
}

export const Navbar: React.FC<NavbarProps> = ({
  categories,
  siteSettings,
  brandLogoUrl,
  activeCategory,
  searchQuery,
  setSearchQuery,
  onSelectCategory,
  user,
  isAdmin,
  onOpenAuthModal,
  currentView,
  onNavigateHome,
  onNavigateAdmin,
  onBackToHub,
  disableAuthActions = false,
}) => {
  const [userDropdownOpen, setUserDropdownOpen] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [catDrawerOpen, setCatDrawerOpen] = useState(false);
  const [expandedDrawerCats, setExpandedDrawerCats] = useState<Record<string, boolean>>({});
  const acctMenuRef = useRef<HTMLDivElement | null>(null);
  const catScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!catDrawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCatDrawerOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [catDrawerOpen]);

  useEffect(() => {
    if (!userDropdownOpen) return;
    const handleOutside = (event: MouseEvent) => {
      if (acctMenuRef.current && !acctMenuRef.current.contains(event.target as Node)) {
        setUserDropdownOpen(false);
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setUserDropdownOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [userDropdownOpen]);

  const handleSignOut = async () => {
    try {
      await signOutNoCodeAuth();
      localStorage.removeItem('simulated_user_email');
      window.location.reload();
    } catch (err) {
      console.error('Sign out error:', err);
    }
  };

  const logoPosition = siteSettings?.logo_position === 'center' || siteSettings?.logo_position === 'right'
    ? siteSettings.logo_position
    : 'left';
  const accountIconPosition = siteSettings?.account_icon_position === 'center' || siteSettings?.account_icon_position === 'left'
    ? siteSettings.account_icon_position
    : 'right';
  const effectiveLogo = (brandLogoUrl || siteSettings?.brand_logo_url || siteSettings?.site_logo || '').trim();
  const showLogo = siteSettings?.show_logo !== false && Boolean(effectiveLogo);
  const trimmedSiteName = siteSettings?.site_name?.trim() || '';
  const showSiteName = siteSettings?.show_site_name !== false && Boolean(trimmedSiteName);
  const siteNameBold = siteSettings?.site_name_bold !== false;
  const siteType = siteSettings?.site_type === 'edtech' ? 'edtech' : 'ecommerce';
  const bothCentered = logoPosition === 'center' && accountIconPosition === 'center';
  const nameStops = Array.isArray(siteSettings?.site_name_gradient?.stops)
    ? siteSettings!.site_name_gradient!.stops.filter((s) => /^#[0-9a-fA-F]{3,8}$/.test(s))
    : [];
  const nameAngle = Number.isFinite(Number(siteSettings?.site_name_gradient?.angle))
    ? Number(siteSettings!.site_name_gradient!.angle)
    : 90;
  const useGradientName = siteSettings?.site_name_mode === 'gradient' && nameStops.length >= 2;

  const FONT_STACKS: Record<string, string> = {
    sans: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
    geometric: "'Avenir Next', 'Montserrat', 'Century Gothic', 'Trebuchet MS', sans-serif",
    display: "'Impact', 'Arial Black', 'Franklin Gothic Heavy', system-ui, sans-serif",
    serif: "Georgia, 'Times New Roman', Cambria, serif",
    mono: "ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace",
  };
  const siteNameFont = FONT_STACKS[siteSettings?.site_name_font_style || 'sans'] || FONT_STACKS.sans;
  const acctColor = /^#[0-9a-fA-F]{3,8}$/.test(siteSettings?.account_icon_color || '') ? siteSettings!.account_icon_color! : '';
  const acctBg = /^#[0-9a-fA-F]{3,8}$/.test(siteSettings?.account_icon_bg_color || '') ? siteSettings!.account_icon_bg_color! : '';
  const safeHttpsOnly = (raw?: string) => {
    const t = String(raw || '').trim();
    if (!t) return '';
    try {
      const u = new URL(t);
      return u.protocol === 'https:' ? u.toString() : '';
    } catch {
      return '';
    }
  };
  const noticeMode: 'text' | 'image' | 'both' =
    siteSettings?.notice_mode === 'image' || siteSettings?.notice_mode === 'both'
      ? siteSettings.notice_mode
      : 'text';
  const noticeText = (siteSettings?.notice_text || '').trim();
  const noticeImgUrl = safeHttpsOnly(siteSettings?.notice_image_url);
  const noticeLinkUrl = safeHttpsOnly(siteSettings?.notice_link);
  const noticeShowText = (noticeMode === 'text' || noticeMode === 'both') && Boolean(noticeText);
  const noticeShowImg = (noticeMode === 'image' || noticeMode === 'both') && Boolean(noticeImgUrl);
  const showNotice = siteSettings?.notice_enabled === true && (noticeShowText || noticeShowImg);
  const noticeBg = /^#[0-9a-fA-F]{3,8}$/.test(siteSettings?.notice_bg_color || '') ? siteSettings!.notice_bg_color! : '#0f172a';
  const noticeColor = /^#[0-9a-fA-F]{3,8}$/.test(siteSettings?.notice_text_color || '') ? siteSettings!.notice_text_color! : '#f8fafc';
  const noticeFont = FONT_STACKS[siteSettings?.notice_font_style || 'sans'] || FONT_STACKS.sans;
  const noticeFontSizePx = Math.max(
    10,
    Math.min(
      28,
      Math.trunc(
        Number(siteSettings?.notice_font_size)
        || (siteSettings?.notice_size === 'small' ? 12 : siteSettings?.notice_size === 'large' ? 17 : 14),
      ),
    ),
  );
  const noticeFontWeight = [400, 500, 600, 700, 800].includes(Number(siteSettings?.notice_font_weight))
    ? Number(siteSettings!.notice_font_weight)
    : (siteSettings?.notice_bold ? 700 : 500);
  const noticeImgWidth = Math.max(16, Math.min(1200, Math.trunc(Number(siteSettings?.notice_image_width) || 120)));
  const noticeImgHeight = Math.max(16, Math.min(160, Math.trunc(Number(siteSettings?.notice_image_height) || 32)));

  const rootCategories = categories
    .filter((c) => !c.parent_id)
    .slice()
    .sort((a, b) => (Number(a.order_index) || 999) - (Number(b.order_index) || 999));
  const catDesktopMax = Math.max(1, Math.trunc(Number(siteSettings?.category_desktop_max) || 8));
  const catMobileMax = Number.isFinite(Number(siteSettings?.category_mobile_max))
    ? Math.max(0, Math.trunc(Number(siteSettings?.category_mobile_max)))
    : 3;
  const catGlobalMode = siteSettings?.category_display_mode || 'text';
  const catShowNamesDesktop = siteSettings?.category_show_names_desktop !== false;
  const catShowNamesMobile = siteSettings?.category_show_names_mobile !== false;
  const catTextColor = /^#[0-9a-fA-F]{3,8}$/.test(siteSettings?.category_text_color || '') ? siteSettings!.category_text_color! : '';
  const catFontSizePx = Math.max(12, Math.min(20, Math.trunc(Number(siteSettings?.category_font_size) || 14)));
  const catIconPos: 'top' | 'bottom' | 'left' | 'right' = (
    siteSettings?.category_icon_position === 'top'
    || siteSettings?.category_icon_position === 'bottom'
    || siteSettings?.category_icon_position === 'right'
  ) ? siteSettings.category_icon_position : 'left';
  const catIconSizePx = Math.max(12, Math.min(48, Math.round(Number(siteSettings?.category_icon_size) || 18)));
  const catDirCls = catIconPos === 'top'
    ? 'flex-col'
    : catIconPos === 'bottom'
      ? 'flex-col-reverse'
      : catIconPos === 'right'
        ? 'flex-row-reverse'
        : 'flex-row';

  const renderCategoryContent = (cat: Category, compact = false) => {
    const mode = cat.display_mode || catGlobalMode || 'text';
    const hasImg = Boolean(cat.icon_image);
    const hasIcon = Boolean(cat.icon_name) && !/^[A-Za-z]+Open$|^BookOpen$/.test(String(cat.icon_name || ''));
    const showMediaImg = hasImg && (mode === 'image' || mode === 'image_text' || (!hasIcon && (mode === 'icon' || mode === 'icon_text')));
    const showMediaIcon = !showMediaImg && hasIcon && (mode === 'icon' || mode === 'icon_text');
    const wantsText = mode === 'text' || mode === 'icon_text' || mode === 'image_text' || (!showMediaImg && !showMediaIcon);
    const labelVisibilityCls = compact
      ? ''
      : `${catShowNamesDesktop ? 'sm:inline' : 'sm:hidden'} ${catShowNamesMobile ? 'inline' : 'hidden'}`;
    const mediaPx = compact ? Math.max(12, Math.min(24, catIconSizePx)) : catIconSizePx;
    return (
      <span
        className={`flex items-center justify-center gap-1.5 ${compact ? 'flex-row' : catDirCls}`}
        style={{ fontSize: `${catFontSizePx}px`, ...(catTextColor ? { color: catTextColor } : {}) }}
      >
        {showMediaImg && (
          <img
            src={cat.icon_image}
            alt={wantsText ? '' : cat.name}
            style={{ width: `${mediaPx}px`, height: `${mediaPx}px` }}
            className="rounded object-cover shrink-0"
          />
        )}
        {showMediaIcon && (
          <span
            className="leading-none shrink-0 inline-flex items-center justify-center"
            style={{ fontSize: `${mediaPx}px`, lineHeight: 1 }}
            aria-hidden="true"
          >
            {cat.icon_name}
          </span>
        )}
        {wantsText && (
          <span className={labelVisibilityCls}>{cat.name}</span>
        )}
        {cat.custom_badge && (
          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">
            {cat.custom_badge}
          </span>
        )}
      </span>
    );
  };

  const noticeBarNode = showNotice ? (
    <div
      role="region"
      aria-label="Announcement"
      style={{
        backgroundColor: noticeBg,
        color: noticeColor,
        fontFamily: noticeFont,
        fontSize: `${noticeFontSizePx}px`,
        fontWeight: noticeFontWeight,
      }}
      className="w-full overflow-hidden whitespace-nowrap border-t border-white/10 py-1.5"
    >
      <div className="flex items-center justify-center gap-4 px-4 overflow-x-auto no-scrollbar">
        {noticeLinkUrl ? (
          <a
            href={noticeLinkUrl}
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2.5 text-inherit no-underline hover:opacity-90"
          >
            {noticeShowImg && (
              <img
                src={noticeImgUrl}
                alt={noticeText || 'Announcement'}
                style={{ maxWidth: `${noticeImgWidth}px`, height: `${noticeImgHeight}px` }}
                className="object-contain shrink-0"
              />
            )}
            {noticeShowText && <span>{noticeText}</span>}
          </a>
        ) : (
          <span className="inline-flex items-center gap-2.5">
            {noticeShowImg && (
              <img
                src={noticeImgUrl}
                alt={noticeText || 'Announcement'}
                style={{ maxWidth: `${noticeImgWidth}px`, height: `${noticeImgHeight}px` }}
                className="object-contain shrink-0"
              />
            )}
            {noticeShowText && <span>{noticeText}</span>}
          </span>
        )}
      </div>
    </div>
  ) : null;

  const brandNode = (showLogo || showSiteName) ? (
    <div
      className={`flex items-center gap-2 cursor-pointer select-none shrink-0 ${
        logoPosition === 'center'
          ? `sm:absolute sm:left-1/2 sm:-translate-x-1/2 sm:z-10 ${isSearchOpen ? 'hidden sm:flex' : ''}`
          : ''
      }`}
      onClick={onNavigateHome}
    >
      {showLogo && (
        <img
          src={effectiveLogo}
          alt={trimmedSiteName || 'Logo'}
          className="h-8 w-auto object-contain rounded"
        />
      )}
      {showSiteName && (
        <div className="flex items-center gap-1.5 whitespace-nowrap">
          <span
            className={`${siteNameBold ? 'font-black' : 'font-normal'} tracking-tight ${
              siteSettings?.site_name_size === 'small' ? 'text-sm sm:text-base' :
              siteSettings?.site_name_size === 'large' ? 'text-xl sm:text-2xl' :
              'text-base sm:text-lg'
            }`}
            style={useGradientName ? {
              fontFamily: siteNameFont,
              backgroundImage: `linear-gradient(${nameAngle}deg, ${nameStops.join(', ')})`,
              WebkitBackgroundClip: 'text',
              backgroundClip: 'text',
              WebkitTextFillColor: 'transparent',
              color: 'transparent',
            } : {
              fontFamily: siteNameFont,
              color: siteSettings?.site_name_color || '#ffffff',
            }}
          >
            {trimmedSiteName}
          </span>
        </div>
      )}
    </div>
  ) : (
    <div className="shrink-0" aria-hidden="true" />
  );

  const accountMenuNode = user && !disableAuthActions ? (
    <div
      ref={acctMenuRef}
      className={`relative shrink-0 ${
        accountIconPosition === 'center' && !bothCentered
          ? 'sm:absolute sm:left-1/2 sm:-translate-x-1/2 sm:z-20'
          : accountIconPosition === 'left'
            ? 'order-first'
            : ''
      }`}
    >
      <button
        type="button"
        onClick={() => setUserDropdownOpen((open) => !open)}
        aria-label="Account menu"
        aria-expanded={userDropdownOpen}
        title="Account"
        style={{
          color: acctColor || undefined,
          backgroundColor: acctBg || undefined,
          borderColor: acctBg || 'transparent',
        }}
        className="w-9 h-9 rounded-full border flex items-center justify-center text-slate-200 hover:bg-white/10 transition-colors cursor-pointer"
      >
        <svg
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="10" />
          <circle cx="12" cy="9.2" r="3.2" />
          <path d="M6.2 18.6a6.4 6.4 0 0 1 11.6 0" />
        </svg>
      </button>

      {userDropdownOpen && (
        <div
          role="menu"
          className={`absolute ${accountIconPosition === 'left' ? 'left-0' : 'right-0'} mt-2 w-64 bg-slate-900 border border-slate-800 rounded-xl shadow-2xl p-2 z-50 text-slate-200 animate-in fade-in slide-in-from-top-2`}
        >
          <div className="px-3 py-2 border-b border-slate-800 flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-white truncate">
                {user.user_metadata?.full_name || user.email?.split('@')[0] || 'Account'}
              </p>
              <p className="text-[11px] text-slate-400 truncate">{user.email}</p>
            </div>
            <button
              type="button"
              onClick={() => setUserDropdownOpen(false)}
              aria-label="Close account menu"
              title="Close"
              className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="py-1">
            <button
              type="button"
              onClick={() => { setUserDropdownOpen(false); onNavigateHome(); }}
              className="w-full text-left px-3 py-2 text-xs text-slate-200 hover:bg-slate-800 rounded-lg flex items-center gap-2"
            >
              <LayoutDashboard className="w-4 h-4 text-slate-400" />
              <span>Dashboard</span>
            </button>
            {siteType === 'edtech' && (
              <a
                href="/account/courses"
                className="w-full text-left px-3 py-2 text-xs text-slate-200 hover:bg-slate-800 rounded-lg flex items-center gap-2"
              >
                <BookOpen className="w-4 h-4 text-sky-400" />
                <span>My Courses</span>
              </a>
            )}
            <a
              href="/account/orders"
              className="w-full text-left px-3 py-2 text-xs text-slate-200 hover:bg-slate-800 rounded-lg flex items-center gap-2"
            >
              <ShoppingBag className="w-4 h-4 text-emerald-400" />
              <span>Orders</span>
            </a>
            <a
              href="/account/access"
              className="w-full text-left px-3 py-2 text-xs text-slate-200 hover:bg-slate-800 rounded-lg flex items-center gap-2"
            >
              <KeyRound className="w-4 h-4 text-amber-400" />
              <span>Access</span>
            </a>
            {siteType === 'edtech' && (
              <>
                <a
                  href="/account/exams"
                  className="w-full text-left px-3 py-2 text-xs text-slate-200 hover:bg-slate-800 rounded-lg flex items-center gap-2"
                >
                  <FileCheck2 className="w-4 h-4 text-indigo-400" />
                  <span>Exams</span>
                </a>
                <a
                  href="/account/results"
                  className="w-full text-left px-3 py-2 text-xs text-slate-200 hover:bg-slate-800 rounded-lg flex items-center gap-2"
                >
                  <Award className="w-4 h-4 text-purple-400" />
                  <span>Results</span>
                </a>
              </>
            )}
            {isAdmin && (
              <button
                type="button"
                onClick={() => {
                  setUserDropdownOpen(false);
                  onNavigateAdmin();
                }}
                className="w-full text-left px-3 py-2 text-xs text-slate-200 hover:bg-slate-800 rounded-lg flex items-center gap-2"
              >
                <ShieldCheck className="w-4 h-4 text-purple-400" />
                <span>Admin Panel</span>
              </button>
            )}
          </div>
          <div className="pt-1 border-t border-slate-800">
            <button
              type="button"
              onClick={handleSignOut}
              className="w-full text-left px-3 py-2 text-xs text-red-400 hover:bg-red-500/10 rounded-lg flex items-center gap-2"
            >
              <LogOut className="w-4 h-4" />
              <span>Logout</span>
            </button>
          </div>
        </div>
      )}
    </div>
  ) : null;

  return (
    <header className="sticky top-0 z-40 w-full border-b border-slate-800 bg-slate-950/90 backdrop-blur-md text-slate-100 shadow-lg transition-all">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Top Row: Logo & Actions */}
        <div
          className={`relative flex items-center justify-between gap-2 h-16 border-b border-slate-800/50 ${
            logoPosition === 'right' ? 'flex-row-reverse' : ''
          }`}
        >
          {accountIconPosition === 'left' && accountMenuNode}
          {brandNode}

          <div
            className={`flex items-center gap-2 sm:gap-3 flex-1 ${
              logoPosition === 'right'
                ? 'justify-start mr-4'
                : 'justify-end ml-4'
            }`}
          >
            {/* Search Icon & Input */}
            <div className={`flex items-center transition-all ${isSearchOpen ? 'w-full max-w-xs' : 'w-auto'}`}>
              {isSearchOpen ? (
                <div className="relative w-full flex items-center animate-in fade-in slide-in-from-right-4 duration-300">
                  <Search className="w-3.5 h-3.5 absolute left-3 text-slate-400" />
                  <input
                    autoFocus
                    type="text"
                    placeholder="Search..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onBlur={() => {
                      if (!searchQuery) setIsSearchOpen(false);
                    }}
                    className="w-full pl-9 pr-8 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-100 text-xs focus:outline-none focus:ring-1 focus:ring-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setIsSearchOpen(false);
                    }}
                    className="absolute right-2 text-slate-400 hover:text-white"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setIsSearchOpen(true)}
                  className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-300 transition-colors"
                >
                  <Search className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Admin Dashboard CTA (Only shown if Admin Email matches) */}
            {isAdmin && (
              <div className="flex items-center gap-2">
                {currentView === 'admin' && onBackToHub && (
                  <button
                    type="button"
                    onClick={onBackToHub}
                    className="hidden md:flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700 transition-all border border-slate-700"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    <span>Back to Hub</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onNavigateAdmin}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all border shadow-sm ${
                    currentView === 'admin'
                      ? 'bg-purple-600 text-white border-purple-400 shadow-purple-500/30'
                      : 'bg-purple-950/60 text-purple-200 border-purple-700/60 hover:bg-purple-900/60'
                  }`}
                  title={`Admin CMS Panel for ${ADMIN_EMAIL}`}
                >
                  <ShieldCheck className="w-4 h-4 text-purple-400" />
                  <span className="hidden sm:inline">Admin CMS Studio</span>
                  <span className="sm:hidden">Admin</span>
                </button>
              </div>
            )}

            {/* Auth CTA (logged-out pill buttons) / Oracle-style Account Icon (logged-in) */}
            {user && !disableAuthActions ? (
              accountIconPosition !== 'left' ? accountMenuNode : null
            ) : disableAuthActions ? null : (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => onOpenAuthModal('navbar')}
                  aria-haspopup="dialog"
                  className="px-3 py-1.5 rounded-full border border-sky-200/35 bg-sky-950/40 text-sky-100 hover:bg-sky-200 hover:text-slate-950 text-[11px] sm:text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => onOpenAuthModal('signup')}
                  aria-haspopup="dialog"
                  className="px-3 py-1.5 rounded-full border border-sky-200/35 bg-sky-950/40 text-sky-100 hover:bg-sky-200 hover:text-slate-950 text-[11px] sm:text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
                >
                  Sign Up
                </button>
              </div>
            )}
          </div>
        </div>

      </div>

      {/* Notice Bar strictly ABOVE Category Bar (auto-collapses to 0px when empty or OFF) */}
      {noticeBarNode}

      {/* Bottom Row: Unified Category Navigation Bar (NO forced All button) */}
      {rootCategories.length > 0 && (
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 border-t border-slate-800/40 relative z-30">
          <div className="flex items-center gap-2 py-2">
            {/* Left-side Hamburger Drawer Trigger (Mobile) */}
            <button
              type="button"
              onClick={() => setCatDrawerOpen(true)}
              aria-label="Open categories menu"
              aria-expanded={catDrawerOpen}
              className="sm:hidden inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-700/80 bg-slate-900 text-slate-200 hover:bg-slate-800 shrink-0"
            >
              <Menu className="w-4 h-4" />
            </button>

            {/* Desktop overflow left arrow */}
            {rootCategories.length > catDesktopMax && (
              <button
                type="button"
                onClick={() => catScrollRef.current?.scrollBy({ left: -240, behavior: 'smooth' })}
                aria-label="Scroll categories left"
                className="hidden sm:inline-flex items-center justify-center w-7 h-7 rounded-full border border-slate-700 bg-slate-900 text-slate-200 hover:border-indigo-400 shrink-0"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
            )}

            {/* Single-row scrollable category rail (hidden on mobile when category_mobile_max === 0) */}
            <div
              ref={catScrollRef}
              className={`${catMobileMax === 0 ? 'hidden sm:flex' : 'flex'} items-center gap-2 flex-1 min-w-0 overflow-x-auto no-scrollbar snap-x snap-proximity`}
            >
              {rootCategories.map((cat, idx) => {
                const subcategories = categories
                  .filter((sub) => sub.parent_id === cat.id)
                  .sort((a, b) => (Number(a.order_index) || 999) - (Number(b.order_index) || 999));
                const hasSub = subcategories.length > 0;
                const isCatActive = activeCategory === cat.id || subcategories.some((sub) => sub.id === activeCategory);
                const mobHideCls = idx >= catMobileMax ? 'hidden sm:block' : 'block';

                return (
                  <div key={cat.id} className={`relative group shrink-0 snap-start ${mobHideCls}`}>
                    <button
                      type="button"
                      onClick={() => {
                        onNavigateHome();
                        onSelectCategory(cat.id);
                      }}
                      className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-all whitespace-nowrap border flex items-center gap-1.5 cursor-pointer ${
                        currentView === 'home' && isCatActive
                          ? 'bg-indigo-600/10 text-indigo-400 border-indigo-500/30 shadow-sm shadow-indigo-600/10 font-semibold'
                          : 'text-slate-300 border-transparent hover:text-white hover:bg-slate-800/60 hover:border-slate-700/50'
                      }`}
                    >
                      {renderCategoryContent(cat)}
                      {hasSub && <ChevronDown className="w-3 h-3 opacity-60 shrink-0" />}
                    </button>

                    {hasSub && (
                      <div className="hidden sm:group-hover:block sm:group-focus-within:block absolute left-0 mt-1 w-52 bg-slate-900 border border-slate-800 rounded-xl shadow-2xl py-1.5 z-50">
                        {subcategories.map((sub) => (
                          <button
                            key={sub.id}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onNavigateHome();
                              onSelectCategory(sub.id);
                            }}
                            className={`w-full text-left px-3.5 py-2 text-xs transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                              activeCategory === sub.id
                                ? 'text-indigo-400 bg-indigo-500/10 font-semibold'
                                : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                            }`}
                          >
                            {renderCategoryContent(sub, true)}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Desktop overflow right arrow */}
            {rootCategories.length > catDesktopMax && (
              <button
                type="button"
                onClick={() => catScrollRef.current?.scrollBy({ left: 240, behavior: 'smooth' })}
                aria-label="Scroll categories right"
                className="hidden sm:inline-flex items-center justify-center w-7 h-7 rounded-full border border-slate-700 bg-slate-900 text-slate-200 hover:border-indigo-400 shrink-0"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Left-side Slide-out Categories Drawer (Mobile) */}
      {catDrawerOpen && (
        <div className="fixed inset-0 z-50 sm:hidden" role="dialog" aria-modal="true" aria-label="Categories">
          <div
            className="absolute inset-0 bg-black/60"
            onClick={() => setCatDrawerOpen(false)}
          />
          <aside className="absolute top-0 left-0 bottom-0 w-72 max-w-[84vw] bg-slate-950 border-r border-slate-800 shadow-2xl p-4 flex flex-col overflow-y-auto">
            <div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-800">
              <span className="text-sm font-bold text-white">Categories</span>
              <button
                type="button"
                onClick={() => setCatDrawerOpen(false)}
                aria-label="Close categories menu"
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-1">
              {rootCategories.map((cat) => {
                const subs = categories
                  .filter((s) => s.parent_id === cat.id)
                  .sort((a, b) => (Number(a.order_index) || 999) - (Number(b.order_index) || 999));
                const isExpanded = Boolean(expandedDrawerCats[cat.id]);
                const isActive = activeCategory === cat.id || subs.some((s) => s.id === activeCategory);
                return (
                  <div key={cat.id}>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          onNavigateHome();
                          onSelectCategory(cat.id);
                          setCatDrawerOpen(false);
                        }}
                        className={`flex-1 text-left px-3 py-2 rounded-lg text-sm transition-colors ${
                          isActive
                            ? 'bg-indigo-600/15 text-indigo-300 font-semibold'
                            : 'text-slate-200 hover:bg-slate-900'
                        }`}
                      >
                        {renderCategoryContent(cat, true)}
                      </button>
                      {subs.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setExpandedDrawerCats((p) => ({ ...p, [cat.id]: !p[cat.id] }))}
                          aria-label={`Toggle ${cat.name} subcategories`}
                          aria-expanded={isExpanded}
                          className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-900"
                        >
                          <ChevronDown className={`w-4 h-4 transition-transform ${isExpanded ? 'rotate-180' : ''}`} />
                        </button>
                      )}
                    </div>
                    {subs.length > 0 && isExpanded && (
                      <div className="pl-5 mt-0.5 space-y-0.5">
                        {subs.map((sub) => (
                          <button
                            key={sub.id}
                            type="button"
                            onClick={() => {
                              onNavigateHome();
                              onSelectCategory(sub.id);
                              setCatDrawerOpen(false);
                            }}
                            className={`w-full text-left px-3 py-1.5 rounded-lg text-xs transition-colors ${
                              activeCategory === sub.id
                                ? 'bg-indigo-600/15 text-indigo-300 font-semibold'
                                : 'text-slate-300 hover:bg-slate-900 hover:text-white'
                            }`}
                          >
                            {renderCategoryContent(sub, true)}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </aside>
        </div>
      )}
    </header>
  );
};

export default Navbar;
