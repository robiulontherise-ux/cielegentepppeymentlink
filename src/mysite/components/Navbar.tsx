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
  const acctMenuRef = useRef<HTMLDivElement | null>(null);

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
  const noticeText = (siteSettings?.notice_text || '').trim();
  const showNotice = siteSettings?.notice_enabled === true && Boolean(noticeText);
  const noticeBg = /^#[0-9a-fA-F]{3,8}$/.test(siteSettings?.notice_bg_color || '') ? siteSettings!.notice_bg_color! : '#0f172a';
  const noticeColor = /^#[0-9a-fA-F]{3,8}$/.test(siteSettings?.notice_text_color || '') ? siteSettings!.notice_text_color! : '#f8fafc';
  const noticeFont = FONT_STACKS[siteSettings?.notice_font_style || 'sans'] || FONT_STACKS.sans;
  const noticeSizeCls = siteSettings?.notice_size === 'small' ? 'text-xs' : siteSettings?.notice_size === 'large' ? 'text-base' : 'text-sm';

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

        {/* Bottom Row: Category Navigation Links */}
        <div className="flex flex-wrap items-center justify-center py-2 gap-2 sm:gap-3 w-full border-b border-slate-800/30 relative z-30">
          {categories.filter(c => !c.parent_id).map((cat) => {
            const subcategories = categories.filter(sub => sub.parent_id === cat.id);
            const hasSub = subcategories.length > 0;
            const isCatActive = activeCategory === cat.id || subcategories.some(sub => sub.id === activeCategory);

            return (
              <div key={cat.id} className="relative group">
                <button
                  onClick={() => {
                    onNavigateHome();
                    onSelectCategory(cat.id);
                  }}
                  className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-all whitespace-nowrap border ${
                    currentView === 'home' && isCatActive
                      ? 'bg-indigo-600/10 text-indigo-400 border-indigo-500/30 shadow-sm shadow-indigo-600/10 font-semibold'
                      : 'text-slate-300 border-transparent hover:text-white hover:bg-slate-800/60 hover:border-slate-700/50'
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    {cat.icon_image && (
                      <img src={cat.icon_image} alt="" className="w-4 h-4 rounded object-cover shrink-0" />
                    )}
                    <span>{cat.name}</span>
                    {cat.custom_badge && (
                      <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">
                        {cat.custom_badge}
                      </span>
                    )}
                    {hasSub && <span className="text-[10px] opacity-60">▼</span>}
                  </span>
                </button>

                {hasSub && (
                  <div className="absolute left-0 mt-1 w-48 bg-slate-900 border border-slate-800 rounded-xl shadow-2xl py-1.5 hidden group-hover:block z-50">
                    {subcategories.map(sub => (
                      <button
                        key={sub.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          onNavigateHome();
                          onSelectCategory(sub.id);
                        }}
                        className={`w-full text-left px-4 py-2 text-xs transition-colors flex items-center justify-between gap-2 ${
                          activeCategory === sub.id
                            ? 'text-indigo-400 bg-indigo-500/10 font-semibold'
                            : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                        }`}
                      >
                        <span className="flex items-center gap-1.5">
                          {sub.icon_image && (
                            <img src={sub.icon_image} alt="" className="w-3.5 h-3.5 rounded object-cover shrink-0" />
                          )}
                          <span>{sub.name}</span>
                        </span>
                        {sub.custom_badge && (
                          <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">
                            {sub.custom_badge}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
      {showNotice && (
        <div
          role="region"
          aria-label="Announcement"
          style={{ backgroundColor: noticeBg, color: noticeColor, fontFamily: noticeFont }}
          className={`w-full overflow-hidden whitespace-nowrap border-t border-white/10 py-1.5 ${noticeSizeCls} ${siteSettings?.notice_bold ? 'font-bold' : 'font-medium'}`}
        >
          <div className="flex items-center gap-12 px-4 overflow-x-auto no-scrollbar">
            <span>{noticeText}</span>
          </div>
        </div>
      )}
    </header>
  );
};

export default Navbar;
