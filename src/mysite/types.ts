export interface Category {
  client_id?: string;
  brand_id?: string | null;
  id: string;
  name: string;
  slug: string;
  order_index: number;
  description?: string;
  icon_name?: string;
  icon_image?: string;
  custom_badge?: string;
  created_at?: string;
  parent_id?: string | null;
  display_mode?: 'text' | 'icon' | 'image' | 'icon_text' | 'image_text';
  featured?: boolean;
  featured_order?: number;
  featured_image?: string;
  featured_show_name?: boolean;
  featured_display_mode?: 'icon' | 'icon_text' | 'image' | 'image_text';
  featured_text_color?: string;
  featured_text_size?: 'small' | 'normal' | 'large';
  featured_text_bold?: boolean;
  featured_label?: string;
  featured_icon_position?: IconPosition;
  featured_icon_size?: number;
}

export type IconPosition = 'top' | 'bottom' | 'left' | 'right';

export interface HomepageRow {
  id: string;
  title: string;
  post_ids: string[];
  mode: 'grid' | 'slider';
  auto_slide: boolean;
  interval_sec: 3 | 5 | 7;
  enabled: boolean;
}

export interface Post {
  client_id?: string;
  brand_id?: string | null;
  id: string;
  title: string;
  slug: string;
  content: string;
  category_id: string;
  thumbnail: string;
  created_at: string;
  updated_at?: string;
  views_count?: number;
  format_type?: 'standard' | 'code';
  code_language?: string;
  
  // Custom Display Options
  show_details_btn?: boolean;
  show_share_btn?: boolean;
  show_thumbnail?: boolean;
  show_full_post?: boolean;
  show_as_landing?: boolean;
  is_custom_page?: boolean;
  is_private?: boolean;
  homepage_placement?: 'below_banner' | 'below_grid';
  product_type?: 'physical' | 'digital' | 'just_form' | 'gadget';
  product_category_tag?: string;
  payment_mode?: 'full_advance' | 'partial_advance' | 'full_cod';
  // Inventory (3 ON/OFF controls) — kept separate from the courier settings.
  stock?: number;
  stock_auto_decrement?: boolean;
  stock_block_when_zero?: boolean;
  low_stock_alert?: boolean;
  low_stock_threshold?: number;
  stock_blocked?: boolean;
  // Gadget authenticity badge (mandatory for product_type "gadget").
  authenticity_type?: 'original' | 'master_copy' | 'copy' | '';
  // Auto courier per product-type switches (OFF unless explicitly enabled).
  courier_auto?: { full_cod?: boolean; partial_cod?: boolean; prepaid?: boolean };
  digital_settings?: {
    buttons?: Array<{
      label: string;
      page_id: string; // The ID of the post/page that contains the content
      icon?: string;
    }>;
    // Prompt 6 AI Designer structured fields (mirror of the top-level keys).
    design_blocks?: any[];
    design_seo?: any;
    shape?: any;
    sync_to_social_agent?: boolean;
    video_url?: string;
    video_thumbnail?: string;
    video_radius?: number;
  };
  sync_to_social_agent?: boolean;
  video_url?: string;
  video_thumbnail?: string;
  video_radius?: number;
  card_animation?: string;
  card_aspect?: '1:1' | '4:3' | '4:5' | 'auto';
  card_fit?: 'cover' | 'contain';
  show_card_title?: boolean;
  card_action_mode?: 'none' | 'buy_now' | 'enroll_now' | 'custom';
  card_action_label?: string;
  summary?: string;
  tags?: string[];
  // No-Code Middle Worker KV fields
  price?: number;
  serial?: number;
  course_id?: string;
  is_hidden?: boolean;
  status?: 'published' | 'draft';
  show_on_home?: boolean;
  show_views?: boolean;
  reviews_enabled?: boolean;
  seo_title?: string;
  seo_description?: string;
  seo_keywords?: string[];
  category_slug?: string;
  // Prompt 6 AI Designer (Admin Panel new-post / edit-post): structured
  // safe blocks + SEO/JSON-LD + ShapeShifter metadata. The No-Code
  // storefront renderer consumes design_blocks when present.
  design_blocks?: any[];
  design_seo?: any;
  shape?: any;
  // Phase 3 multi-variant product showcase, BD delivery zones & custom order fields (1 main link_id).
  slider_interval_ms?: 0 | 1000 | 2000 | 3000 | 5000 | number;
  sold_badge?: string;
  stock_status?: 'in_stock' | 'low_stock' | 'out_of_stock';
  show_trust_accordion?: boolean;
  product_details?: string;
  trust_points?: string[];
  order_instructions?: string;
  order_video_url?: string;
  advance_amount?: number;
  delivery_zones?: DeliveryZonesConfig;
  variants?: ProductVariant[];
  customer_fields?: CustomerFieldConfig[];
  link_id?: string;
  pay_url?: string;
}

export interface ProductVariantSize {
  size: string;
  price_override?: number;
  stock?: number;
}

export interface ProductVariant {
  id: string;
  label: string;
  image_url: string;
  price?: number;
  sizes: ProductVariantSize[];
}

export interface DeliveryZonesConfig {
  inside_dhaka: number;
  sub_dhaka: number;
  outside_dhaka: number;
  custom_zones?: Array<{ key?: string; label: string; fee: number }>;
}

export interface CustomerFieldConfig {
  name: string;
  label: string;
  type: 'text' | 'email' | 'tel' | 'number' | 'textarea' | 'select';
  required: boolean;
  placeholder?: string;
  options?: string[];
}

export interface Purchase {
  id: string;
  client_id: string;
  brand_id?: string | null;
  customer_id: string;
  post_id: string;
  amount: number;
  payment_status: 'pending' | 'paid' | 'failed';
  fulfillment_status: 'pending' | 'shipped' | 'delivered';
  created_at: string;
  post?: Post;
}

export interface Profile {
  id: string;
  email: string;
  full_name?: string;
  avatar_url?: string;
  role: 'admin' | 'student';
  created_at?: string;
}

export interface CAPITrackingEvent {
  event_name: 'PageView' | 'ViewContent' | 'InitiateCheckout' | 'Purchase' | 'Lead' | 'CompleteRegistration' | 'TakeExamClick' | 'Custom';
  event_time: number;
  event_id: string;
  user_data: {
    em?: string; // SHA-256 hashed or raw email
    client_ip_address?: string;
    client_user_agent?: string;
    fbp?: string;
    fbc?: string;
    session_id?: string;
  };
  custom_data?: Record<string, any>;
  event_source_url: string;
  action_source: 'website';
}

export interface SiteSettings {
  client_id?: string;
  brand_id?: string | null;
  // No-Code Middle Worker fields (used by the Admin Panel bridge + site type dashboard).
  brand_unique_code?: string | null;
  site_type?: 'ecommerce' | 'edtech' | null;
  domain?: string;
  subdomain?: string;
  owner_email?: string;
  id: string;
  site_name: string;
  tagline?: string;
  site_logo: string;
  brand_logo_url?: string;
  site_favicon?: string;
  show_logo?: boolean;
  show_favicon?: boolean;
  logo_position?: 'left' | 'center' | 'right';
  account_icon_position?: 'left' | 'center' | 'right';
  account_icon_color?: string;
  account_icon_bg_color?: string;
  site_name_bold?: boolean;
  show_site_name?: boolean;
  show_hero_heading?: boolean;
  site_name_color?: string;
  site_name_mode?: 'solid' | 'gradient';
  site_name_gradient?: { stops: string[]; angle: number };
  site_name_size?: string;
  site_name_font_style?: 'sans' | 'geometric' | 'display' | 'serif' | 'mono';
  notice_enabled?: boolean;
  notice_mode?: 'text' | 'image' | 'both';
  notice_text?: string;
  notice_link?: string;
  notice_image_url?: string;
  notice_image_width?: number;
  notice_image_height?: number;
  notice_direction?: 'left' | 'right';
  notice_speed?: 'slow' | 'normal' | 'fast';
  notice_bg_color?: string;
  notice_text_color?: string;
  notice_size?: string;
  notice_font_size?: number;
  notice_bold?: boolean;
  notice_font_weight?: 400 | 500 | 600 | 700 | 800;
  notice_font_style?: 'sans' | 'geometric' | 'display' | 'serif' | 'mono';
  category_display_mode?: 'text' | 'icon' | 'image' | 'icon_text' | 'image_text';
  category_desktop_max?: number;
  category_mobile_max?: number;
  category_show_names_desktop?: boolean;
  category_show_names_mobile?: boolean;
  category_text_color?: string;
  category_font_size?: number;
  category_icon_position?: IconPosition;
  category_icon_size?: number;
  ad_banners_enabled?: boolean;
  ad_banners?: AdBanner[];
  ad_banners_direction?: 'ltr' | 'rtl';
  ad_banners_interval_sec?: 2 | 3 | 5 | 7 | 10;
  ad_banners_pause_on_hover?: boolean;
  featured_categories_enabled?: boolean;
  featured_categories_title?: string;
  featured_categories_auto_slide?: boolean;
  homepage_rows?: HomepageRow[];
  post_style?: 'seamless' | 'boxed';
  edtech_carousel?: boolean;
  primary_color: string;
  bg_color?: string;
  page_bg_mode?: 'solid' | 'linear' | 'radial';
  page_gradient?: { stops: string[]; angle: number };
  header_bg_color?: string;
  header_bg_mode?: 'solid' | 'linear' | 'radial';
  header_gradient?: { stops: string[]; angle: number };
  footer_bg_color?: string;
  footer_bg_mode?: 'solid' | 'linear' | 'radial';
  footer_gradient?: { stops: string[]; angle: number };
  card_bg_color?: string;
  text_color?: string;
  btn_text_color?: string;
  bg_mode?: 'solid' | 'linear' | 'radial';
  bg_gradient_stops?: string[];
  bg_gradient_angle?: number;
  header_bg_gradient_stops?: string[];
  header_bg_gradient_angle?: number;
  footer_bg_gradient_stops?: string[];
  footer_bg_gradient_angle?: number;
  custom_theme_css?: string;
  footer_note?: string;
  social_links?: Array<{ label: string; url: string }>;
  text_size: string;
  // Product / course grid columns. Mobile 1-3 (default 2), Desktop 2-6 (default 3).
  mobile_cols?: 1 | 2 | 3;
  desktop_cols?: 2 | 3 | 4 | 5 | 6;
  show_default_home: boolean;
  default_home_content: string;
  default_home_format_type?: 'standard' | 'code';
  footer_buttons?: Array<{
    label: string;
    url_or_page: string;
    is_external?: boolean;
  }>;
}

export interface AdBanner {
  id: string;
  image_url: string;
  link_url?: string;
  alt?: string;
  order_index?: number;
}
