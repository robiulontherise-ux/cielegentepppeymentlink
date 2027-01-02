import React, { useMemo, useEffect, useRef, useState } from 'react';
import { Category, HomepageRow, Post, SiteSettings } from '../types';
import { 
  BookOpen, ArrowRight, Filter, ChevronLeft, ChevronRight
} from 'lucide-react';
import { AutoHeightIframe } from './AutoHeightIframe';

interface HomeProps {
  categories: Category[];
  posts: Post[];
  siteSettings?: SiteSettings | null;
  activeCategory: string | null;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  onSelectCategory: (categoryId: string | null) => void;
  onSelectPost: (post: Post) => void;
  onOpenAuthModal: (context?: string) => void;
}

const HomepageRowSection: React.FC<{
  row: HomepageRow;
  rowPosts: Post[];
  mobileCols: number;
  desktopCols: number;
  isBoxed: boolean;
  renderPostCard: (post: Post, extraClass?: string, style?: React.CSSProperties) => React.ReactNode;
}> = ({ row, rowPosts, mobileCols, desktopCols, renderPostCard }) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);

  const MOBILE_GRID: Record<number, string> = {
    1: 'grid-cols-1',
    2: 'grid-cols-2',
    3: 'grid-cols-3',
  };
  const DESKTOP_GRID: Record<number, string> = {
    2: 'lg:grid-cols-2',
    3: 'lg:grid-cols-3',
    4: 'lg:grid-cols-4',
    5: 'lg:grid-cols-5',
    6: 'lg:grid-cols-6',
  };

  const isSlider = row.mode === 'slider';
  const intervalMs = ([3, 5, 7].includes(Number(row.interval_sec)) ? Number(row.interval_sec) : 5) * 1000;

  useEffect(() => {
    if (!isSlider || row.auto_slide !== true || paused || rowPosts.length <= 1) return;
    const timer = window.setInterval(() => {
      const el = trackRef.current;
      if (!el) return;
      const step = Math.max(200, el.clientWidth);
      if (el.scrollLeft + el.clientWidth >= el.scrollWidth - 4) {
        el.scrollTo({ left: 0, behavior: 'smooth' });
      } else {
        el.scrollBy({ left: step, behavior: 'smooth' });
      }
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [isSlider, row.auto_slide, paused, intervalMs, rowPosts.length]);

  const slideBy = (dir: -1 | 1) => {
    const el = trackRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(200, el.clientWidth), behavior: 'smooth' });
  };

  const hasTitle = Boolean(row.title && row.title.trim());

  return (
    <section
      aria-label={hasTitle ? row.title.trim() : 'Featured Row'}
      className="space-y-4"
      onMouseEnter={() => { if (isSlider) setPaused(true); }}
      onMouseLeave={() => { if (isSlider) setPaused(false); }}
    >
      {(hasTitle || (isSlider && rowPosts.length > desktopCols)) && (
        <div className="flex items-center justify-between gap-3">
          {hasTitle ? (
            <h2 className="text-lg sm:text-xl font-bold text-white">{row.title.trim()}</h2>
          ) : (
            <span />
          )}
          {isSlider && rowPosts.length > 1 && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label={`Scroll ${row.title || 'row'} left`}
                onClick={() => slideBy(-1)}
                className="w-8 h-8 rounded-full bg-slate-900 border border-slate-700 hover:border-indigo-500 text-slate-200 flex items-center justify-center transition-colors"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                aria-label={`Scroll ${row.title || 'row'} right`}
                onClick={() => slideBy(1)}
                className="w-8 h-8 rounded-full bg-slate-900 border border-slate-700 hover:border-indigo-500 text-slate-200 flex items-center justify-center transition-colors"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      )}

      {isSlider ? (
        <div
          ref={trackRef}
          className="hrow-slider-track flex gap-[18px] overflow-x-auto no-scrollbar snap-x snap-mandatory pb-1"
          style={
            {
              ['--hrow-cols-desktop' as string]: desktopCols,
              ['--hrow-cols-mobile' as string]: mobileCols,
            } as React.CSSProperties
          }
        >
          {rowPosts.map((post) =>
            renderPostCard(
              post,
              'shrink-0 snap-start w-[calc((100%-((var(--hrow-cols-mobile,2)-1)*18px))/var(--hrow-cols-mobile,2))] lg:w-[calc((100%-((var(--hrow-cols-desktop,3)-1)*18px))/var(--hrow-cols-desktop,3))]',
            ),
          )}
        </div>
      ) : (
        <div className={`grid ${MOBILE_GRID[mobileCols]} md:grid-cols-2 ${DESKTOP_GRID[desktopCols]} gap-6`}>
          {rowPosts.map((post) => renderPostCard(post))}
        </div>
      )}
    </section>
  );
};

const Home: React.FC<HomeProps> = ({
  categories,
  posts,
  siteSettings,
  activeCategory,
  searchQuery,
  setSearchQuery,
  onSelectCategory,
  onSelectPost,
  onOpenAuthModal,
}) => {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const featTrackRef = useRef<HTMLDivElement>(null);
  const [bannerIdx, setBannerIdx] = useState(0);
  const [bannerPaused, setBannerPaused] = useState(false);
  const touchStartXRef = useRef<number | null>(null);

  const safeHttpsOnly = (val?: string) => {
    const raw = String(val || '').trim();
    if (!raw) return '';
    try {
      const p = new URL(raw);
      return p.protocol === 'https:' ? p.toString() : '';
    } catch {
      return '';
    }
  };

  const adBanners = useMemo(() => {
    const raw = Array.isArray(siteSettings?.ad_banners) ? siteSettings!.ad_banners! : [];
    return raw
      .filter((b) => b && safeHttpsOnly(b.image_url))
      .map((b, i) => ({
        ...b,
        image_url: safeHttpsOnly(b.image_url),
        link_url: safeHttpsOnly(b.link_url),
        order_index: Number.isFinite(Number(b.order_index)) && Number(b.order_index) >= 1 ? Number(b.order_index) : i + 1,
      }))
      .sort((a, b) => (a.order_index || 0) - (b.order_index || 0));
  }, [siteSettings?.ad_banners]);

  const showAdBanner = Boolean(
    siteSettings?.ad_banners_enabled === true && adBanners.length > 0 && !activeCategory && !searchQuery,
  );
  const adBannerIntervalMs = ([3, 5, 7, 10].includes(Number(siteSettings?.ad_banners_interval_sec))
    ? Number(siteSettings!.ad_banners_interval_sec)
    : 5) * 1000;
  const adBannerStep = siteSettings?.ad_banners_direction === 'rtl' ? -1 : 1;
  const adBannerPauseHover = siteSettings?.ad_banners_pause_on_hover !== false;

  useEffect(() => {
    if (!showAdBanner || adBanners.length <= 1 || bannerPaused) return;
    const timer = window.setInterval(() => {
      setBannerIdx((prev) => ((prev + adBannerStep) % adBanners.length + adBanners.length) % adBanners.length);
    }, adBannerIntervalMs);
    return () => window.clearInterval(timer);
  }, [showAdBanner, adBanners.length, bannerPaused, adBannerIntervalMs, adBannerStep]);

  useEffect(() => {
    if (bannerIdx >= adBanners.length) setBannerIdx(0);
  }, [adBanners.length, bannerIdx]);

  const featuredCategories = useMemo(() => {
    if (siteSettings?.featured_categories_enabled === false || activeCategory || searchQuery) return [];
    return categories
      .filter((c) => c && c.featured === true)
      .slice()
      .sort((a, b) => (Number(a.featured_order) || 99) - (Number(b.featured_order) || 99));
  }, [categories, siteSettings?.featured_categories_enabled, activeCategory, searchQuery]);

  const showFeaturedCats = siteSettings?.featured_categories_enabled !== false && featuredCategories.length > 0;
  const featuredTitle = (siteSettings?.featured_categories_title || 'Featured Categories').trim() || 'Featured Categories';

  useEffect(() => {
    if (!showFeaturedCats || siteSettings?.featured_categories_auto_slide !== true) return;
    const timer = window.setInterval(() => {
      const el = featTrackRef.current;
      if (!el) return;
      if (el.scrollLeft + el.clientWidth >= el.scrollWidth - 4) {
        el.scrollTo({ left: 0, behavior: 'smooth' });
      } else {
        el.scrollBy({ left: 160, behavior: 'smooth' });
      }
    }, 3500);
    return () => window.clearInterval(timer);
  }, [showFeaturedCats, siteSettings?.featured_categories_auto_slide]);

  useEffect(() => {
    const handleMessage = (e: MessageEvent) => {
      if (e.data && e.data.type === 'resize' && iframeRef.current && typeof e.data.height === 'number') {
        const cur = parseFloat(iframeRef.current.style.height || '0');
        if (Math.abs(cur - e.data.height) > 6) {
          iframeRef.current.style.height = `${e.data.height}px`;
        }
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, []);

  const publicHomePages = useMemo(() => {
    if (activeCategory || searchQuery) return [];
    return posts.filter((post) => (
      post.is_custom_page === true
      && post.status !== 'draft'
      && post.is_hidden !== true
      && post.is_private !== true
      && post.show_as_landing !== true
      && post.show_on_home !== false
    ));
  }, [posts, activeCategory, searchQuery]);

  const pagesBelowBanner = publicHomePages.filter((p) => p.homepage_placement === 'below_banner');
  const pagesBelowGrid = publicHomePages.filter((p) => p.homepage_placement !== 'below_banner');

  const filteredPosts = useMemo(() => {
    return posts
      .filter((post) => {
        // Skip custom pages, drafts, and standalone landing-only pages from the public feed
        if (post.is_custom_page) return false;
        if (post.status === 'draft') return false;
        if (post.show_on_home === false) return false;

        if (activeCategory && post.category_id !== activeCategory) return false;
        
        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase();
          const matchTitle = post.title?.toLowerCase().includes(q) || false;
          if (!matchTitle) return false;
        }
        
        return true;
      })
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }, [posts, activeCategory, searchQuery]);

  const renderHomePageCards = (list: Post[]) => {
    if (list.length === 0) return null;
    return (
      <section className="grid gap-4">
        {list.map((pg) => (
          <button
            key={pg.id}
            type="button"
            onClick={() => onSelectPost(pg)}
            className="w-full text-left p-5 rounded-2xl bg-slate-900 border border-slate-800 hover:border-indigo-500/50 transition-colors"
          >
            <h3 className="text-base sm:text-lg font-bold text-white">{pg.title || pg.slug}</h3>
            {pg.summary && <p className="text-sm text-slate-400 mt-1 line-clamp-2">{pg.summary}</p>}
          </button>
        ))}
      </section>
    );
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <main className="max-w-7xl mx-auto px-2 sm:px-6 lg:px-8 py-6 sm:py-10 space-y-8 sm:space-y-10">
        {/* 1. Unlimited 16:9 Ad Banner Slider (Directly Below Category Bar) */}
        {showAdBanner && (
          <section
            aria-label="Promotional Banners"
            onMouseEnter={() => { if (adBannerPauseHover) setBannerPaused(true); }}
            onMouseLeave={() => { if (adBannerPauseHover) setBannerPaused(false); }}
            onTouchStart={(e) => { touchStartXRef.current = e.touches[0].clientX; }}
            onTouchEnd={(e) => {
              if (touchStartXRef.current === null || adBanners.length <= 1) return;
              const dx = e.changedTouches[0].clientX - touchStartXRef.current;
              touchStartXRef.current = null;
              if (Math.abs(dx) > 40) {
                const delta = dx < 0 ? 1 : -1;
                setBannerIdx((prev) => ((prev + delta) % adBanners.length + adBanners.length) % adBanners.length);
              }
            }}
            className="relative w-full aspect-video rounded-2xl overflow-hidden bg-slate-900 border border-slate-800"
          >
            <div
              className="flex w-full h-full transition-transform duration-500 ease-out"
              style={{ transform: `translateX(-${bannerIdx * 100}%)` }}
            >
              {adBanners.map((banner, idx) => {
                const img = (
                  <img
                    src={banner.image_url}
                    alt={banner.alt || `Banner ${idx + 1}`}
                    className="w-full h-full object-cover"
                    loading={idx === 0 ? 'eager' : 'lazy'}
                  />
                );
                return banner.link_url ? (
                  <a
                    key={banner.id || idx}
                    href={banner.link_url}
                    rel="noopener noreferrer"
                    className="w-full h-full shrink-0 block"
                  >
                    {img}
                  </a>
                ) : (
                  <div key={banner.id || idx} className="w-full h-full shrink-0">
                    {img}
                  </div>
                );
              })}
            </div>
            {adBanners.length > 1 && (
              <>
                <button
                  type="button"
                  aria-label="Previous banner"
                  onClick={() => setBannerIdx((prev) => (prev - 1 + adBanners.length) % adBanners.length)}
                  className="absolute left-3 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-black/50 hover:bg-black/75 border border-white/25 text-white flex items-center justify-center transition-colors"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>
                <button
                  type="button"
                  aria-label="Next banner"
                  onClick={() => setBannerIdx((prev) => (prev + 1) % adBanners.length)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-black/50 hover:bg-black/75 border border-white/25 text-white flex items-center justify-center transition-colors"
                >
                  <ChevronRight className="w-5 h-5" />
                </button>
                <div className="absolute inset-x-0 bottom-3 flex items-center justify-center gap-2">
                  {adBanners.map((b, idx) => (
                    <button
                      key={b.id || idx}
                      type="button"
                      aria-label={`Go to banner ${idx + 1}`}
                      onClick={() => setBannerIdx(idx)}
                      className={`w-2 h-2 rounded-full transition-transform ${idx === bannerIdx ? 'bg-white scale-125' : 'bg-white/45'}`}
                    />
                  ))}
                </div>
              </>
            )}
          </section>
        )}

        {/* 2. Featured Categories Carousel (Below Ad Banner, Above Product Grid) */}
        {showFeaturedCats && (
          <section aria-label={featuredTitle} className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-lg sm:text-xl font-bold text-white">{featuredTitle}</h2>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-label="Scroll featured categories left"
                  onClick={() => featTrackRef.current?.scrollBy({ left: -260, behavior: 'smooth' })}
                  className="w-8 h-8 rounded-full bg-slate-900 border border-slate-700 hover:border-indigo-500 text-slate-200 flex items-center justify-center"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  aria-label="Scroll featured categories right"
                  onClick={() => featTrackRef.current?.scrollBy({ left: 260, behavior: 'smooth' })}
                  className="w-8 h-8 rounded-full bg-slate-900 border border-slate-700 hover:border-indigo-500 text-slate-200 flex items-center justify-center"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div
              ref={featTrackRef}
              className="flex gap-3 overflow-x-auto no-scrollbar snap-x snap-mandatory pb-1"
            >
              {featuredCategories.map((cat) => {
                const img = cat.featured_image || cat.icon_image || '';
                const fMode = cat.featured_display_mode || (img ? (cat.featured_show_name !== false ? 'image_text' : 'image') : (cat.featured_show_name !== false ? 'icon_text' : 'icon'));
                const wantsImg = (fMode === 'image' || fMode === 'image_text') && Boolean(img);
                const wantsName = fMode === 'icon_text' || fMode === 'image_text';
                const displayLabel = (cat.featured_label || cat.name || '').trim() || cat.name;
                const iconPos = (
                  cat.featured_icon_position === 'bottom'
                  || cat.featured_icon_position === 'left'
                  || cat.featured_icon_position === 'right'
                ) ? cat.featured_icon_position : 'top';
                const isHorizontal = iconPos === 'left' || iconPos === 'right';
                const dirCls = iconPos === 'bottom'
                  ? 'flex-col-reverse'
                  : iconPos === 'left'
                    ? 'flex-row'
                    : iconPos === 'right'
                      ? 'flex-row-reverse'
                      : 'flex-col';
                const iconSizePx = Math.max(24, Math.min(120, Math.round(Number(cat.featured_icon_size) || 64)));
                const textSizeCls = cat.featured_text_size === 'small'
                  ? 'text-xs'
                  : cat.featured_text_size === 'large'
                    ? 'text-base'
                    : 'text-sm';
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => onSelectCategory(cat.id)}
                    style={{ minWidth: isHorizontal ? `${Math.max(140, iconSizePx + 84)}px` : `${Math.max(96, iconSizePx + 36)}px` }}
                    className={`shrink-0 snap-start flex ${dirCls} items-center justify-center gap-2 p-2.5 rounded-xl bg-slate-900 border border-slate-800 hover:border-emerald-500/60 transition-all text-center`}
                  >
                    <div
                      className={`${wantsImg ? 'rounded-xl' : 'rounded-full'} overflow-hidden bg-slate-800 flex items-center justify-center shrink-0`}
                      style={{ width: `${iconSizePx}px`, height: `${iconSizePx}px`, fontSize: `${Math.round(iconSizePx * 0.45)}px`, lineHeight: 1 }}
                    >
                      {wantsImg ? (
                        <img src={img} alt={displayLabel} className="w-full h-full object-cover" loading="lazy" />
                      ) : (
                        <span>{cat.icon_name || displayLabel.charAt(0).toUpperCase()}</span>
                      )}
                    </div>
                    {wantsName && (
                      <span
                        className={`${textSizeCls} ${cat.featured_text_bold ? 'font-bold' : 'font-medium'} truncate max-w-[140px] text-slate-100`}
                        style={cat.featured_text_color ? { color: cat.featured_text_color } : undefined}
                      >
                        {displayLabel}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* 3. Public Pages Placed Below Ad Banner */}
        {renderHomePageCards(pagesBelowBanner)}
        
        {/* Optional Default Home / Hero Section */}
        {siteSettings?.show_default_home && !activeCategory && !searchQuery && (
          <div className="w-full bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
            {(siteSettings.default_home_content && (siteSettings.default_home_content.startsWith('<!-- LIVE_CODE -->') || siteSettings.default_home_content.startsWith('<!-- CODE:'))) ? (
              <iframe
                ref={iframeRef}
                srcDoc={`${siteSettings.default_home_content}<script>
                  var lastH = 0;
                  function sendHeight() {
                    var h = document.documentElement.scrollHeight;
                    if (Math.abs(h - lastH) > 6) {
                      lastH = h;
                      window.parent.postMessage({ type: 'resize', height: h }, '*');
                    }
                  }
                  window.onload = sendHeight;
                  if (window.ResizeObserver) {
                    new ResizeObserver(sendHeight).observe(document.body);
                  } else {
                    new MutationObserver(sendHeight).observe(document.body, { childList: true, subtree: true, attributes: true });
                  }
                </script>`}
                className="w-full border-none bg-transparent rounded-xl overflow-hidden"
                style={{ minHeight: '500px', height: '100%' }}
                title="Interactive Home Content"
                sandbox="allow-scripts allow-same-origin allow-popups allow-forms"
                scrolling="no"
              />
            ) : (
              <div className="prose prose-invert max-w-none p-6 sm:p-10" dangerouslySetInnerHTML={{ __html: siteSettings.default_home_content || '<h1>Welcome to ' + (siteSettings.site_name || 'our site') + '</h1>' }} />
            )}
          </div>
        )}

        {/* Posts Rendering Area */}
        {filteredPosts.length === 0 ? (
          !siteSettings?.show_default_home && (
            <div className="text-center py-20 bg-slate-900/50 rounded-2xl border border-slate-800 border-dashed">
              <BookOpen className="w-12 h-12 text-slate-700 mx-auto mb-4" />
              <h3 className="text-lg font-semibold text-slate-300">No resources found</h3>
              <p className="text-sm text-slate-500 mt-1 max-w-md mx-auto">
                We couldn't find any materials matching your current filters. 
                Try clearing your search or selecting a different category.
              </p>
              {(searchQuery) && (
                <button 
                  onClick={() => { setSearchQuery(''); onSelectCategory(null); }}
                  className="mt-6 px-4 py-2 bg-slate-800 hover:bg-slate-700 rounded-lg text-sm text-white transition-colors inline-flex items-center gap-2"
                >
                  <Filter className="w-4 h-4" />
                  Clear Search
                </button>
              )}
            </div>
          )
        ) : (
          <div className="space-y-8">
            {/* 1. Full-Width Direct / Landing Posts */}
            {filteredPosts.filter(p => p.show_as_landing).map((post) => {
              const hasValidTitle = post.title && !['untitled', 'untitled post'].includes(post.title.trim().toLowerCase());
              return (
                <div key={post.id} className="w-full max-w-5xl mx-auto bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl p-4 sm:p-6">
                  {hasValidTitle && (
                    <div className="py-2.5 px-2 sm:px-4 mb-3 border-b border-slate-800/60 flex items-center justify-between">
                      <h2 className="text-lg sm:text-2xl font-bold text-white">{post.title}</h2>
                      {post.show_share_btn !== false && (
                        <button
                          onClick={() => {
                            navigator.clipboard.writeText(window.location.origin + '/#post/' + post.slug);
                          }}
                          className="text-xs text-slate-400 hover:text-white px-3 py-1.5 rounded-lg bg-slate-800 transition-colors"
                        >
                          Share
                        </button>
                      )}
                    </div>
                  )}
                  {post.format_type === 'code' || post.content.startsWith('<!-- CODE:') ? (
                    <AutoHeightIframe
                      content={post.content}
                      title={hasValidTitle ? post.title : 'Interactive Content'}
                      minHeight={300}
                    />
                  ) : (
                    <div className="p-4 sm:p-6 prose prose-invert max-w-none" dangerouslySetInnerHTML={{ __html: post.content }} />
                  )}
                </div>
              );
            })}

            {/* 2. Custom Homepage Rows or Standard Grid Feed */}
            {(() => {
              const standardPosts = filteredPosts.filter(p => !p.show_as_landing);
              if (standardPosts.length === 0) return null;

              // Grid columns come from site_settings (`mobile_cols` 1-3 / `desktop_cols` 2-6).
              // Tailwind needs literal class names, so every combination is listed here.
              const mobileCols = [1, 2, 3].includes(Number(siteSettings?.mobile_cols))
                ? Number(siteSettings?.mobile_cols)
                : 2;
              const desktopCols = [2, 3, 4, 5, 6].includes(Number(siteSettings?.desktop_cols))
                ? Number(siteSettings?.desktop_cols)
                : 3;
              const isBoxed = siteSettings?.post_style === 'boxed';
              const MOBILE_GRID: Record<number, string> = {
                1: 'grid-cols-1',
                2: 'grid-cols-2',
                3: 'grid-cols-3',
              };
              const DESKTOP_GRID: Record<number, string> = {
                2: 'lg:grid-cols-2',
                3: 'lg:grid-cols-3',
                4: 'lg:grid-cols-4',
                5: 'lg:grid-cols-5',
                6: 'lg:grid-cols-6',
              };

              const renderStandardCard = (post: Post, extraClass = '', style?: React.CSSProperties) => {
                const aspectClass = post.card_aspect === '1:1'
                  ? 'aspect-square'
                  : post.card_aspect === '4:5'
                    ? 'aspect-[4/5]'
                    : post.card_aspect === 'auto'
                      ? 'aspect-auto'
                      : 'aspect-[4/3]';
                const isContain = post.card_aspect === 'auto' || post.card_fit === 'contain';
                const showTitleOnCard = post.show_card_title !== false
                  && post.title
                  && !['untitled', 'untitled post'].includes(post.title.trim().toLowerCase());
                const actionMode = post.card_action_mode || (post.show_details_btn === true ? 'custom' : 'none');
                const actionLabel = actionMode === 'buy_now'
                  ? 'Buy Now'
                  : actionMode === 'enroll_now'
                    ? 'Enroll Now'
                    : actionMode === 'custom'
                      ? (post.card_action_label?.trim() || (post.show_details_btn ? 'View Details' : ''))
                      : '';
                return (
                  <div
                    key={post.id}
                    onClick={() => onSelectPost(post)}
                    style={style}
                    className={`${extraClass ? extraClass + ' ' : ''}${isBoxed
                      ? "group flex flex-col bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden hover:border-indigo-500/50 transition-all cursor-pointer shadow-lg hover:shadow-indigo-500/10"
                      : "group flex flex-col bg-transparent border-0 overflow-visible transition-all cursor-pointer"}`}
                  >
                    {(post.show_thumbnail !== false) && (
                      <div className={`relative ${aspectClass} overflow-hidden bg-slate-800/40 ${isBoxed ? '' : 'rounded-2xl'}`}>
                        {post.thumbnail ? (
                          <img
                            src={post.thumbnail}
                            alt={post.title || ''}
                            className={`w-full ${post.card_aspect === 'auto' ? 'h-auto' : 'h-full'} ${isContain ? 'object-contain bg-slate-900/60' : 'object-cover'} group-hover:scale-105 transition-transform duration-500`}
                          />
                        ) : (
                          <div className="w-full min-h-[140px] h-full flex flex-col items-center justify-center text-slate-500 bg-gradient-to-br from-slate-800 to-slate-900">
                            <BookOpen className="w-8 h-8 mb-1.5 opacity-40" />
                            <span className="text-[11px] font-medium">No cover image</span>
                          </div>
                        )}
                      </div>
                    )}

                    {(showTitleOnCard || post.show_full_post || actionLabel || (Number(post.price) > 0)) && (
                    <div className="p-4 flex-1 flex flex-col">
                      {showTitleOnCard && (
                        <h3 className="text-base font-bold text-slate-100 mb-1.5 line-clamp-2 group-hover:text-indigo-400 transition-colors">
                          {post.title}
                        </h3>
                      )}

                      {post.show_full_post && (
                        <div className="prose prose-invert prose-sm max-w-none text-slate-300 mb-3 line-clamp-4">
                          {post.content.replace(/<[^>]*>?/gm, '').substring(0, 150)}...
                        </div>
                      )}

                      {actionLabel && (
                      <div className="mt-auto flex items-center justify-end pt-3">
                        <span className="text-emerald-300 bg-emerald-600/20 border border-emerald-500/30 rounded-lg px-3 py-1 flex items-center gap-1.5 text-xs font-semibold group-hover:bg-emerald-600/30 transition-colors">
                          {actionLabel}
                          <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                        </span>
                      </div>
                      )}
                    </div>
                    )}
                  </div>
                );
              };

              const isHomeRoot = !activeCategory && !searchQuery.trim();
              const configuredRows = isHomeRoot && Array.isArray(siteSettings?.homepage_rows)
                ? siteSettings!.homepage_rows!
                : [];
              if (configuredRows.length > 0) {
                const postLookup = new Map<string, Post>();
                standardPosts.forEach((p) => {
                  if (p.id) postLookup.set(String(p.id), p);
                  if (p.slug) postLookup.set(String(p.slug), p);
                });
                const resolvedRows = configuredRows
                  .filter((row) => row && row.enabled !== false)
                  .map((row) => {
                    const seenIds = new Set<string>();
                    const rowPosts: Post[] = [];
                    (Array.isArray(row.post_ids) ? row.post_ids : []).forEach((pid) => {
                      const found = postLookup.get(String(pid));
                      if (!found || seenIds.has(found.id)) return;
                      seenIds.add(found.id);
                      rowPosts.push(found);
                    });
                    return { row, rowPosts };
                  })
                  .filter((entry) => entry.rowPosts.length > 0);

                if (resolvedRows.length > 0) {
                  return (
                    <div className="space-y-10">
                      {resolvedRows.map(({ row, rowPosts }) => (
                        <HomepageRowSection
                          key={row.id}
                          row={row}
                          rowPosts={rowPosts}
                          mobileCols={mobileCols}
                          desktopCols={desktopCols}
                          isBoxed={isBoxed}
                          renderPostCard={renderStandardCard}
                        />
                      ))}
                    </div>
                  );
                }
              }

              const isCarousel = siteSettings?.edtech_carousel === true && standardPosts.length > 1;
              const gridClasses = standardPosts.length === 1
                ? "max-w-md mx-auto"
                : (isCarousel
                    ? "flex gap-5 overflow-x-auto snap-x snap-mandatory pb-3 -mx-1 px-1"
                    : `grid ${MOBILE_GRID[mobileCols]} md:grid-cols-2 ${DESKTOP_GRID[desktopCols]} gap-6`);

              return (
                <div className={gridClasses}>
                  {standardPosts.map((post) =>
                    renderStandardCard(post, isCarousel ? 'min-w-[260px] sm:min-w-[300px] shrink-0 snap-start' : ''),
                  )}
                </div>
              );
            })()}
          </div>
        )}

        {/* 4. Public Pages Placed Below Products Grid */}
        {renderHomePageCards(pagesBelowGrid)}
      </main>
    </div>
  );
};

export default Home;
