import React, { useState } from 'react';
import { ADMIN_EMAIL } from '../lib/supabaseClient';
import { signOutNoCodeAuth } from '../lib/authWorker';
import { Category, SiteSettings } from '../types';
import { 
  Sparkles, 
  ShieldCheck, 
  LogIn, 
  LogOut, 
  Menu, 
  X, 
  User, 
  Radio, 
  Database,
  ExternalLink,
  BookOpen,
  Search,
  ArrowLeft
} from 'lucide-react';

interface NavbarProps {
  categories: Category[];
  siteSettings?: SiteSettings | null;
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
  const showSiteName = siteSettings?.show_site_name !== false;
  const siteNameBold = siteSettings?.site_name_bold !== false;

  const brandNode = (
    <div
      className={`flex items-center gap-2 cursor-pointer select-none shrink-0 ${
        logoPosition === 'center'
          ? `sm:absolute sm:left-1/2 sm:-translate-x-1/2 sm:z-10 ${isSearchOpen ? 'hidden sm:flex' : ''}`
          : ''
      }`}
      onClick={onNavigateHome}
    >
      {siteSettings?.site_logo ? (
        <img src={siteSettings.site_logo} alt={siteSettings?.site_name?.trim() || 'Logo'} className="h-8 w-auto object-contain rounded" />
      ) : (
        <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-indigo-600 via-indigo-500 to-purple-600 flex items-center justify-center shadow-md shadow-indigo-500/20 ring-1 ring-indigo-400/30">
          <Sparkles className="w-4 h-4 text-white animate-pulse" />
        </div>
      )}
      {showSiteName && (
        <div className="flex items-center gap-1.5 whitespace-nowrap">
          <span
            className={`${siteNameBold ? 'font-black' : 'font-normal'} tracking-tight ${
              siteSettings?.site_name_size === 'small' ? 'text-sm sm:text-base' : 
              siteSettings?.site_name_size === 'large' ? 'text-xl sm:text-2xl' : 
              'text-base sm:text-lg'
            }`}
            style={{
              color: siteSettings?.site_name_color || 'transparent',
              backgroundImage: siteSettings?.site_name_color ? 'none' : (siteSettings?.primary_color ? `linear-gradient(to right, white, ${siteSettings.primary_color})` : 'linear-gradient(to right, white, #e2e8f0)'),
              WebkitBackgroundClip: siteSettings?.site_name_color ? 'unset' : 'text',
              backgroundClip: siteSettings?.site_name_color ? 'unset' : 'text'
            }}
          >
            {siteSettings?.site_name?.trim() || 'My Site'}
          </span>
        </div>
      )}
    </div>
  );

  return (
    <header className="sticky top-0 z-40 w-full border-b border-slate-800 bg-slate-950/90 backdrop-blur-md text-slate-100 shadow-lg transition-all">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Top Row: Logo & Actions */}
        <div
          className={`relative flex items-center justify-between h-16 border-b border-slate-800/50 ${
            logoPosition === 'right' ? 'flex-row-reverse' : ''
          }`}
        >
          {/* Logo Brand */}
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
                    onClick={onBackToHub}
                    className="hidden md:flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700 transition-all border border-slate-700"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    <span>Back to Hub</span>
                  </button>
                )}
                <button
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

            {/* Auth CTA / User Profile Menu */}
            {user && !disableAuthActions ? (
              <div className="relative">
                <button
                  onClick={() => setUserDropdownOpen(!userDropdownOpen)}
                  className="flex items-center gap-2 p-1.5 sm:px-3 sm:py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-200 text-xs transition-all"
                >
                  <div className="w-6 h-6 rounded-full bg-gradient-to-tr from-indigo-500 to-purple-500 flex items-center justify-center font-bold text-white text-[11px] overflow-hidden">
                    {user.user_metadata?.avatar_url ? (
                      <img 
                        src={user.user_metadata.avatar_url} 
                        alt="Avatar" 
                        className="w-full h-full object-cover" 
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      user.email?.[0]?.toUpperCase() || 'U'
                    )}
                  </div>
                  <span className="hidden md:inline max-w-[120px] truncate font-medium">
                    {user.user_metadata?.full_name || user.email?.split('@')[0]}
                  </span>
                  <span className="text-slate-500 text-[10px]">▼</span>
                </button>

                {/* Dropdown Menu */}
                {userDropdownOpen && (
                  <div 
                    className="absolute right-0 mt-2 w-64 bg-slate-900 border border-slate-800 rounded-xl shadow-2xl p-2 z-50 text-slate-200 animate-in fade-in slide-in-from-top-2"
                    onMouseLeave={() => setUserDropdownOpen(false)}
                  >
                    <div className="px-3 py-2 border-b border-slate-800">
                      <p className="text-xs font-semibold text-white truncate">
                        {user.user_metadata?.full_name || 'Enrolled Student'}
                      </p>
                      <p className="text-[11px] text-slate-400 truncate">{user.email}</p>
                      {isAdmin && (
                        <span className="mt-1 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-purple-500/20 text-purple-300 border border-purple-500/30">
                          Admin Role
                        </span>
                      )}
                    </div>
                    <div className="py-1">
                      {isAdmin && (
                        <button
                          onClick={() => {
                            setUserDropdownOpen(false);
                            onNavigateAdmin();
                          }}
                          className="w-full text-left px-3 py-2 text-xs text-slate-200 hover:bg-slate-800 rounded-lg flex items-center gap-2"
                        >
                          <ShieldCheck className="w-4 h-4 text-purple-400" />
                          <span>Admin Content Manager</span>
                        </button>
                      )}
                      <a
                        href="https://t.me/buet_dmc_dreamers_official"
                        target="_blank"
                        rel="noreferrer"
                        className="w-full text-left px-3 py-2 text-xs text-slate-200 hover:bg-slate-800 rounded-lg flex items-center justify-between"
                      >
                        <span className="flex items-center gap-2">
                          <BookOpen className="w-4 h-4 text-sky-400" />
                          <span>Telegram Community</span>
                        </span>
                        <ExternalLink className="w-3 h-3 text-slate-500" />
                      </a>
                    </div>
                    <div className="pt-1 border-t border-slate-800">
                      <button
                        onClick={handleSignOut}
                        className="w-full text-left px-3 py-2 text-xs text-red-400 hover:bg-red-500/10 rounded-lg flex items-center gap-2"
                      >
                        <LogOut className="w-4 h-4" />
                        <span>Sign Out</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : disableAuthActions ? null : (
              <button
                type="button"
                onClick={() => onOpenAuthModal('navbar')}
                aria-haspopup="dialog"
                className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-gradient-to-r from-indigo-600 to-indigo-700 hover:from-indigo-500 hover:to-indigo-600 text-white text-[11px] sm:text-xs font-semibold shadow-md shadow-indigo-600/20 transition-all cursor-pointer whitespace-nowrap shrink-0"
              >
                <LogIn className="w-3 h-3 sm:w-3.5 sm:h-3.5" aria-hidden="true" />
                <span>Sign In</span>
              </button>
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
    </header>
  );
};

export default Navbar;
