export const WORDPRESS_PLUGIN_PHP_CODE = `<?php
/**
 * Plugin Name: Social Agent Smart Dual-Gateway for WooCommerce
 * Plugin URI: https://socialagent.site
 * Description: High-Performance bKash, Nagad, Rocket, Upay & Card payment gateway with Zero-Waste Full COD support, paid-only digital delivery (Telegram, PDF, Google Drive, download links), and authenticated product catalog API for Social AI links. Synced with live Social Agent API Worker.
 * Version: 2.9.0
 * Author: Social Agent
 * Author URI: https://socialagent.site
 * Text Domain: socialagent-gateway
 * Domain Path: /languages
 * Requires at least: 5.4
 * Requires PHP: 7.4
 */

if (!defined('ABSPATH')) {
    exit; // Exit if accessed directly
}

add_action('plugins_loaded', 'socialagent_init_smart_gateway_class', 0);

function socialagent_init_smart_gateway_class() {
    if (!class_exists('WC_Payment_Gateway')) {
        return;
    }

    class WC_Gateway_SocialAgent extends WC_Payment_Gateway {

        public function __construct() {
            $this->id                 = 'socialagent';
            $this->icon               = 'https://socialagent.site/assets/aistudio/image-Photoroom__67__e509f24d.png';
            $this->has_fields         = false;
            $this->method_title       = 'Social Agent Dual-Gateway';
            $this->method_description = 'Accept Personal MFS (TrxID) & Merchant Gateways with Smart Cart Detection, paid-only Digital Delivery (PDF / Drive / Telegram), and signed checkout.paid webhooks.';

            $this->supports = array(
                'products',
                'refunds'
            );

            $this->init_form_fields();
            $this->init_settings();

            $this->title             = $this->get_option('title', 'bKash / Nagad / Rocket / Cards (Social Agent)');
            $this->description       = $this->get_option('description', 'Pay securely via bKash, Nagad, Rocket, Upay, or Cards.');
            $this->enabled           = $this->get_option('enabled', 'yes');
            $this->brand_unique_code = trim($this->get_option('brand_unique_code', ''));
            $this->api_key           = trim($this->get_option('api_key', ''));
            $this->api_endpoint      = trim($this->get_option('api_endpoint', 'https://api.socialagent.site/v1/create-checkout'));
            $this->webhook_secret    = trim($this->get_option('webhook_secret', ''));

            // Actions & Webhooks
            add_action('woocommerce_update_options_payment_gateways_' . $this->id, array($this, 'process_admin_options'));
            add_action('woocommerce_api_socialagent_webhook', array($this, 'handle_webhook'));
            add_action('woocommerce_thankyou_' . $this->id, array($this, 'thankyou_page'));
            add_action('woocommerce_order_details_after_order_table', array($this, 'display_order_details_access'), 20);

            // Single Digital Product & Mixed Cart Protection Filters
            add_action('woocommerce_check_cart_items', array($this, 'validate_cart_integrity'));
        }

        /**
         * Gateway Admin Configuration Form Fields
         */
        public function init_form_fields() {
            $this->form_fields = array(
                'enabled' => array(
                    'title'   => __('Enable/Disable', 'socialagent-gateway'),
                    'type'    => 'checkbox',
                    'label'   => __('Enable Social Agent Gateway', 'socialagent-gateway'),
                    'default' => 'yes'
                ),
                'title' => array(
                    'title'       => __('Method Title', 'socialagent-gateway'),
                    'type'        => 'text',
                    'description' => __('Payment method title visible to customers on Checkout.', 'socialagent-gateway'),
                    'default'     => __('bKash / Nagad / Cards (Social Agent)', 'socialagent-gateway'),
                    'desc_tip'    => true,
                ),
                'description' => array(
                    'title'       => __('Description', 'socialagent-gateway'),
                    'type'        => 'textarea',
                    'description' => __('Payment instructions visible to customers.', 'socialagent-gateway'),
                    'default'     => __('Pay instantly using Personal MFS or Automatic Merchant Gateway.', 'socialagent-gateway'),
                ),
                'brand_unique_code' => array(
                    'title'       => __('Brand Unique Code (Required)', 'socialagent-gateway'),
                    'type'        => 'text',
                    'description' => __('Required by POST /v1/create-checkout. Find it in Social Agent Dashboard > Brand Settings (sent as brand_unique_code and x-brand-code header).', 'socialagent-gateway'),
                    'default'     => '',
                    'placeholder' => '12-000012',
                    'desc_tip'    => true,
                ),
                'api_key' => array(
                    'title'       => __('Social Agent Live API Key', 'socialagent-gateway'),
                    'type'        => 'password',
                    'description' => __('Find your Brand API Key in Social Agent Dashboard > Brand Settings. Sent as Authorization: Bearer <api_key>.', 'socialagent-gateway'),
                    'default'     => '',
                    'placeholder' => 'mp_live_...',
                    'desc_tip'    => true,
                ),
                'api_endpoint' => array(
                    'title'       => __('API Worker Endpoint', 'socialagent-gateway'),
                    'type'        => 'text',
                    'description' => __('Live Social Agent Checkout API URL.', 'socialagent-gateway'),
                    'default'     => 'https://api.socialagent.site/v1/create-checkout',
                    'placeholder' => 'https://api.socialagent.site/v1/create-checkout',
                    'desc_tip'    => true,
                ),
                'webhook_secret' => array(
                    'title'       => __('Webhook Signing Secret (Required)', 'socialagent-gateway'),
                    'type'        => 'password',
                    'description' => __('Required. Store the exact webhook secret from Social Agent Dashboard > My Section > Webhooks. Used to verify x-sa-signature (HMAC-SHA256 of invoice_no|status|amount|ref|ts).', 'socialagent-gateway'),
                    'default'     => '',
                    'desc_tip'    => true,
                ),
                'advance_amount' => array(
                    'title'       => __('Physical Advance Amount', 'socialagent-gateway'),
                    'type'        => 'number',
                    'description' => __('Enter advance fee to charge online for physical products (e.g. 150). Set 0 for 100% Cash On Delivery (Just Form).', 'socialagent-gateway'),
                    'default'     => '150',
                    'desc_tip'    => true,
                )
            );
        }

        /**
         * Cart Validation Rules:
         * 1. Max 1 Digital Product per order.
         * 2. Prohibit Mixed Cart (Physical + Digital in same order).
         */
        public function validate_cart_integrity() {
            if (is_admin() || !WC()->cart) return;

            $digital_count = 0;
            $physical_count = 0;

            foreach (WC()->cart->get_cart() as $cart_item) {
                $product = $cart_item['data'];
                if ($product->is_virtual() || $product->is_downloadable()) {
                    $digital_count += $cart_item['quantity'];
                } else {
                    $physical_count += $cart_item['quantity'];
                }
            }

            if ($digital_count > 1) {
                wc_add_notice(__('ডিজিটাল ফাইল ও পাসকোড সুরক্ষার স্বার্থে একবারে ১টির বেশি ডিজিটাল প্রোডাক্ট অর্ডার করা যাবে না।', 'socialagent-gateway'), 'error');
            }

            if ($digital_count > 0 && $physical_count > 0) {
                wc_add_notice(__('মিক্সড কার্ট নিষিদ্ধ: ডিজিটাল ও ফিজিক্যাল প্রোডাক্ট একসাথে অর্ডার করা যাবে না। অনুগ্রহ করে আলাদা অর্ডার সম্পন্ন করুন।', 'socialagent-gateway'), 'error');
            }
        }

        /**
         * Process Order Payment: Dispatches payload to Social Agent API Worker (/v1/create-checkout)
         */
        public function process_payment($order_id) {
            $order = wc_get_order($order_id);
            if (!$order) {
                return array('result' => 'fail', 'redirect' => '');
            }

            if (empty($this->api_key) || empty($this->brand_unique_code)) {
                wc_add_notice(__('Social Agent API Key এবং Brand Unique Code কনফিগার করা নেই। অনুগ্রহ করে WooCommerce > Settings > Payments > Social Agent সেটিংস চেক করুন।', 'socialagent-gateway'), 'error');
                return array('result' => 'fail', 'redirect' => '');
            }

            $total_amount = (float) $order->get_total();
            $shipping_fee = (float) $order->get_shipping_total();
            $product_subtotal = max(0, $total_amount - $shipping_fee);

            // ১. স্মার্ট কার্ট স্ক্যান: ডিজিটাল বনাম ফিজিক্যাল ডিটেকশন (live checkout.js reads body.cart)
            $is_digital = true;
            $items = $order->get_items();
            $cart = array();

            foreach ($items as $item) {
                $product = $item->get_product();
                $item_is_digital = $product && ($product->is_virtual() || $product->is_downloadable());
                $qty = max(1, (int) $item->get_quantity());
                $line_total = (float) $item->get_total();
                $cart[] = array(
                    'name'  => $item->get_name(),
                    'price' => round($line_total / $qty, 2),
                    'qty'   => $qty,
                    'type'  => $item_is_digital ? 'digital' : 'physical',
                );
                if (!$item_is_digital) {
                    $is_digital = false;
                }
            }

            // ২. পে-লোড প্রস্তুতি (live POST /v1/create-checkout contract)
            $first_item = reset($items);
            $first_product_name = $first_item ? $first_item->get_name() : ('Order #' . $order_id);
            $order_currency = $order->get_currency();
            $advance_config = (float) $this->get_option('advance_amount', 150);
            $return_url = $this->get_return_url($order);
            $webhook_url = home_url('/?wc-api=socialagent_webhook');

            $recipient_name = trim($order->get_billing_first_name() . ' ' . $order->get_billing_last_name());
            $recipient_phone = $order->get_billing_phone();
            $recipient_address = trim($order->get_billing_address_1() . ' ' . $order->get_billing_address_2() . ', ' . $order->get_billing_city());
            $city = $order->get_shipping_city() ? $order->get_shipping_city() : $order->get_billing_city();
            $postal_code = $order->get_shipping_postcode() ? $order->get_shipping_postcode() : $order->get_billing_postcode();
            $country = $order->get_shipping_country() ? $order->get_shipping_country() : $order->get_billing_country();
            $total_weight_grams = 0;
            foreach ($items as $w_item) {
                $w_product = $w_item->get_product();
                if ($w_product && $w_product->has_weight()) {
                    $w_kg = (float) wc_get_weight($w_product->get_weight(), 'kg');
                    $total_weight_grams += (int) round($w_kg * 1000 * max(1, (int) $w_item->get_quantity()));
                }
            }

            $payload = array(
                'brand_unique_code' => $this->brand_unique_code,
                'order_id'          => (string) $order_id,
                'product_name'      => $first_product_name,
                'currency'          => $order_currency,
                'customer_name'     => $recipient_name,
                'customer_phone'    => $recipient_phone,
                'customer_email'    => $order->get_billing_email(),
                'customer_address'  => $is_digital ? '' : $recipient_address,
                'success_url'       => $return_url,
                'cancel_url'        => wc_get_checkout_url(),
                'webhook_url'       => $webhook_url,
                'ref'               => 'wc_order_' . (string) $order_id,
                'cart'              => $cart,
            );

            if (!$is_digital) {
                $payload['recipient_name']    = $recipient_name;
                $payload['recipient_phone']   = $recipient_phone;
                $payload['recipient_address'] = $recipient_address;
                $payload['city']              = (string) $city;
                $payload['postal_code']       = (string) $postal_code;
                $payload['country']           = strtoupper((string) $country);
                $payload['note']              = (string) $order->get_customer_note();
                if ($total_weight_grams > 0) {
                    $payload['weight_grams'] = $total_weight_grams;
                }
            }

            if ($is_digital) {
                $payload['product_type']  = 'digital';
                $payload['product_price'] = $total_amount;
                $payload['amount']        = $total_amount;
            } else {
                $payload['product_price']  = $product_subtotal > 0 ? $product_subtotal : $total_amount;
                $payload['courier_charge'] = $shipping_fee;

                if ($advance_config <= 0) {
                    $payload['product_type']   = 'physical_cod';
                    $payload['advance_amount'] = 0;
                } elseif ($advance_config >= ($payload['product_price'] + $shipping_fee)) {
                    $payload['product_type']   = 'physical_full_payment';
                } else {
                    $payload['product_type']   = 'physical_advance';
                    $payload['advance_amount'] = $advance_config;
                }
            }

            // ৩. Social Agent API Worker-এ POST কল (returns HTTP 201 Created on success)
            $api_url = !empty($this->api_endpoint) ? $this->api_endpoint : 'https://api.socialagent.site/v1/create-checkout';

            $response = wp_remote_post($api_url, array(
                'headers'     => array(
                    'Content-Type'  => 'application/json',
                    'Authorization' => 'Bearer ' . $this->api_key,
                    'x-brand-code'  => $this->brand_unique_code,
                ),
                'body'        => wp_json_encode($payload),
                'timeout'     => 45,
                'data_format' => 'body'
            ));

            if (is_wp_error($response)) {
                wc_add_notice(__('Social Agent কানেকশন ত্রুটি: ', 'socialagent-gateway') . $response->get_error_message(), 'error');
                return array('result' => 'fail', 'redirect' => '');
            }

            $status_code = (int) wp_remote_retrieve_response_code($response);
            $body = json_decode(wp_remote_retrieve_body($response), true);
            if (!is_array($body)) {
                $body = array();
            }

            $invoice_no = sanitize_text_field($body['invoice_no'] ?? '');
            if (!empty($invoice_no)) {
                $order->update_meta_data('_socialagent_invoice_no', $invoice_no);
                $order->save();
            }

            $is_http_ok = ($status_code >= 200 && $status_code < 300);
            $checkout_url = !empty($body['checkout_url']) ? $body['checkout_url'] : '';

            if ($is_http_ok && !empty($checkout_url)) {
                return array(
                    'result'   => 'success',
                    'redirect' => $checkout_url
                );
            }

            // Full COD (no online payment required)
            if ($is_http_ok && isset($body['requires_payment']) && $body['requires_payment'] === false) {
                $order->update_status('on-hold', __('Social Agent Full COD order confirmed.', 'socialagent-gateway'));
                WC()->cart->empty_cart();
                return array(
                    'result'   => 'success',
                    'redirect' => $this->get_return_url($order)
                );
            }

            $error_message = $body['message'] ?? ($body['error'] ?? sprintf(__('চেকআউট সেশন তৈরি করা সম্ভব হয়নি (স্ট্যাটাস: %d)। অনুগ্রহ করে পুনরায় চেষ্টা করুন।', 'socialagent-gateway'), $status_code));
            wc_add_notice(esc_html((string) $error_message), 'error');
            return array('result' => 'fail', 'redirect' => '');
        }

        /**
         * Webhook Handler: Synced with live checkoutworker & My Section fallback webhook.
         * Listens to: https://your-site.com/?wc-api=socialagent_webhook
         *
         * Live headers:
         *   x-sa-event: checkout.paid | checkout.test
         *   x-sa-timestamp: <unix seconds>
         *   x-sa-signature: hex HMAC-SHA256("{invoice_no}|{status}|{amount}|{ref}|{timestamp}", secret)
         */
        public function handle_webhook() {
            $input = file_get_contents('php://input');
            $payload = json_decode($input, true);

            if (empty($payload) || !is_array($payload)) {
                wp_send_json(array('status' => 'ignored', 'message' => 'Empty or invalid JSON payload'), 400);
                exit;
            }

            $signature = isset($_SERVER['HTTP_X_SA_SIGNATURE']) ? trim((string) $_SERVER['HTTP_X_SA_SIGNATURE']) : '';
            $timestamp = isset($_SERVER['HTTP_X_SA_TIMESTAMP']) ? trim((string) $_SERVER['HTTP_X_SA_TIMESTAMP']) : (string) ($payload['timestamp'] ?? '');
            $event     = isset($_SERVER['HTTP_X_SA_EVENT']) ? trim((string) $_SERVER['HTTP_X_SA_EVENT']) : (string) ($payload['event'] ?? '');

            if (empty($this->webhook_secret) || empty($signature) || empty($timestamp)) {
                wp_send_json(array('status' => 'error', 'message' => 'Webhook secret, x-sa-signature, or x-sa-timestamp header is missing'), 401);
                exit;
            }

            $invoice_no = (string) ($payload['invoice_no'] ?? '');
            $status     = (string) ($payload['status'] ?? '');
            $amount     = $payload['amount'] ?? 0;
            $ref        = (string) ($payload['ref'] ?? '');

            $signing_text = $invoice_no . '|' . $status . '|' . $amount . '|' . $ref . '|' . $timestamp;
            $expected_signature = hash_hmac('sha256', $signing_text, $this->webhook_secret);

            if (!hash_equals(strtolower($expected_signature), strtolower($signature))) {
                wp_send_json(array('status' => 'error', 'message' => 'Invalid x-sa-signature'), 401);
                exit;
            }

            // Test ping from Social Agent Dashboard > My Section > Webhooks
            if ($event === 'checkout.test' || !empty($payload['test'])) {
                wp_send_json(array('status' => 'ok', 'event' => 'checkout.test', 'received' => true), 200);
                exit;
            }

            if ($event !== 'checkout.paid' || $status !== 'paid') {
                wp_send_json(array('status' => 'ignored', 'event' => $event, 'payload_status' => $status), 200);
                exit;
            }

            $order_id = $payload['order_id'] ?? null;
            $order = null;

            if (!empty($order_id) && !empty($invoice_no)) {
                $candidate = wc_get_order($order_id);
                if ($candidate) {
                    $saved_invoice = (string) $candidate->get_meta('_socialagent_invoice_no');
                    if ($saved_invoice === '' || $saved_invoice === $invoice_no) {
                        $order = $candidate;
                    }
                }
            } elseif (!empty($order_id)) {
                $order = wc_get_order($order_id);
            } elseif (!empty($invoice_no)) {
                $invoice_orders = wc_get_orders(array(
                    'limit'      => 1,
                    'type'       => 'shop_order',
                    'meta_key'   => '_socialagent_invoice_no',
                    'meta_value' => sanitize_text_field($invoice_no),
                ));
                $order = !empty($invoice_orders) ? $invoice_orders[0] : null;
            }

            if (!$order) {
                wp_send_json(array('status' => 'error', 'message' => 'Order not found for invoice: ' . $invoice_no), 404);
                exit;
            }

            // Idempotent update: avoid double-processing already paid orders
            if (!$order->is_paid()) {
                $order->payment_complete(sanitize_text_field($invoice_no));
            }

            if (!empty($invoice_no)) {
                $order->update_meta_data('_socialagent_invoice_no', sanitize_text_field($invoice_no));
            }
            if (!empty($ref)) {
                $order->update_meta_data('_socialagent_ref', sanitize_text_field($ref));
            }
            if ($amount !== '' && $amount !== null) {
                $order->update_meta_data('_socialagent_amount_paid', sanitize_text_field((string) $amount));
            }
            if (!empty($payload['currency'])) {
                $order->update_meta_data('_socialagent_currency', sanitize_text_field((string) $payload['currency']));
            }
            if (!empty($payload['paid_at'])) {
                $order->update_meta_data('_socialagent_paid_at', sanitize_text_field((string) $payload['paid_at']));
            }

            // Optional digital delivery fields only persisted after verified status === 'paid'
            if (!empty($payload['passcode'])) {
                $order->update_meta_data('_socialagent_passcode', sanitize_text_field((string) $payload['passcode']));
            }
            if (!empty($payload['facebook_group_link'])) {
                $order->update_meta_data('_socialagent_fb_group', esc_url_raw((string) $payload['facebook_group_link']));
            }
            if (!empty($payload['google_drive_link'])) {
                $order->update_meta_data('_socialagent_drive_link', esc_url_raw((string) $payload['google_drive_link']));
            }
            if (!empty($payload['telegram_link'])) {
                $order->update_meta_data('_socialagent_telegram_link', esc_url_raw((string) $payload['telegram_link']));
            }

            $order->save();
            $order->add_order_note(sprintf(
                __('Social Agent checkout.paid verified. Invoice: %s, Amount: %s %s, Ref: %s', 'socialagent-gateway'),
                sanitize_text_field($invoice_no),
                sanitize_text_field((string) $amount),
                sanitize_text_field((string) ($payload['currency'] ?? '')),
                sanitize_text_field($ref)
            ));

            wp_send_json(array(
                'status'     => 'success',
                'event'      => 'checkout.paid',
                'order_id'   => $order->get_id(),
                'invoice_no' => $invoice_no,
            ), 200);
            exit;
        }

        /**
         * Customer Thank You Page Details (Payment Success Page)
         */
        public function thankyou_page($order_id) {
            $this->render_socialagent_success_card($order_id);
        }

        /**
         * My Account > View Order Details (Customers can log in and see their orders & delivery)
         */
        public function display_order_details_access($order) {
            if (is_numeric($order)) {
                $order = wc_get_order($order);
            }
            if ($order) {
                $this->render_socialagent_success_card($order->get_id());
            }
        }

        /**
         * Render verified payment summary card.
         * Security: Digital delivery links/passcodes are STRICTLY hidden until $order->is_paid() is true.
         */
        private function render_socialagent_success_card($order_id) {
            $order = wc_get_order($order_id);
            if (!$order) return;

            $invoice       = $order->get_meta('_socialagent_invoice_no');
            $amount_paid   = $order->get_meta('_socialagent_amount_paid');
            $currency      = $order->get_meta('_socialagent_currency');
            $is_paid       = $order->is_paid();

            if (empty($invoice)) {
                return;
            }

            $passcode      = $is_paid ? $order->get_meta('_socialagent_passcode') : '';
            $fb_group      = $is_paid ? $order->get_meta('_socialagent_fb_group') : '';
            $drive_link    = $is_paid ? $order->get_meta('_socialagent_drive_link') : '';
            $telegram_link = $is_paid ? $order->get_meta('_socialagent_telegram_link') : '';
            $downloads     = $is_paid ? $order->get_downloadable_items() : array();
            ?>
            <div style="background: <?php echo $is_paid ? '#f0fdf4' : '#fefce8'; ?>; border: 1.5px solid <?php echo $is_paid ? '#86efac' : '#fde047'; ?>; border-radius: 14px; padding: 20px; margin: 24px 0; font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;">
                <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;">
                    <div>
                        <h3 style="color: <?php echo $is_paid ? '#14532d' : '#713f12'; ?>; margin: 0; font-size: 18px; font-weight: 800;">
                            <?php echo $is_paid ? esc_html__('Social Agent পেমেন্ট ভেরিফাইড', 'socialagent-gateway') : esc_html__('পেমেন্ট ভেরিফিকেশনের অপেক্ষায়', 'socialagent-gateway'); ?>
                        </h3>
                        <p style="color: <?php echo $is_paid ? '#166534' : '#854d0e'; ?>; margin: 4px 0 0 0; font-size: 13px;">
                            <?php echo $is_paid
                                ? esc_html__('আপনার পেমেন্ট সফলভাবে নিশ্চিত করা হয়েছে।', 'socialagent-gateway')
                                : esc_html__('Signed checkout.paid webhook পাওয়ার পরই ডিজিটাল ডাউনলোড ও অ্যাক্সেস লিংক চালু হবে।', 'socialagent-gateway'); ?>
                        </p>
                    </div>
                    <div style="background: #ffffff; color: #0f172a; font-weight: 700; font-size: 13px; padding: 4px 12px; border-radius: 20px; border: 1px solid #cbd5e1;">
                        <?php echo esc_html__('ইনভয়েস: ', 'socialagent-gateway') . esc_html($invoice); ?>
                    </div>
                </div>

                <?php if ($is_paid && !empty($amount_paid)): ?>
                    <p style="margin: 12px 0 0 0; font-size: 13px; color: #166534;">
                        <strong><?php echo esc_html__('পরিশোধিত:', 'socialagent-gateway'); ?></strong>
                        <?php echo esc_html($amount_paid . ($currency ? ' ' . $currency : '')); ?>
                    </p>
                <?php endif; ?>

                <?php if ($is_paid && (!empty($passcode) || !empty($fb_group) || !empty($drive_link) || !empty($telegram_link) || !empty($downloads))): ?>
                    <div style="background: #ffffff; border: 1.5px dashed #10b981; border-radius: 10px; padding: 16px; margin-top: 14px;">
                        <h4 style="margin: 0 0 10px 0; color: #065f46; font-size: 15px; font-weight: 800;">
                            <?php echo esc_html__('ডিজিটাল ডেলিভারি ও অ্যাক্সেস', 'socialagent-gateway'); ?>
                        </h4>

                        <?php if (!empty($passcode)): ?>
                            <div style="display: flex; align-items: center; gap: 10px; margin-bottom: 12px; background: #ecfdf5; padding: 10px 14px; border-radius: 8px;">
                                <span style="font-size: 13px; font-weight: 700; color: #047857;"><?php echo esc_html__('পাসকোড:', 'socialagent-gateway'); ?></span>
                                <code style="background: #059669; color: #ffffff; padding: 4px 10px; border-radius: 6px; font-size: 14px; font-weight: 800;"><?php echo esc_html($passcode); ?></code>
                            </div>
                        <?php endif; ?>

                        <div style="display: flex; flex-wrap: wrap; gap: 10px;">
                            <?php if (!empty($fb_group)): ?>
                                <a href="<?php echo esc_url($fb_group); ?>" target="_blank" rel="noopener noreferrer" style="display: inline-flex; align-items: center; background: #1877f2; color: #ffffff; font-weight: 700; font-size: 13px; padding: 9px 16px; border-radius: 8px; text-decoration: none;">
                                    <?php echo esc_html__('Join Facebook VIP Group', 'socialagent-gateway'); ?>
                                </a>
                            <?php endif; ?>

                            <?php if (!empty($drive_link)): ?>
                                <a href="<?php echo esc_url($drive_link); ?>" target="_blank" rel="noopener noreferrer" style="display: inline-flex; align-items: center; background: #0f9d58; color: #ffffff; font-weight: 700; font-size: 13px; padding: 9px 16px; border-radius: 8px; text-decoration: none;">
                                    <?php echo esc_html__('Open Google Drive / PDF', 'socialagent-gateway'); ?>
                                </a>
                            <?php endif; ?>

                            <?php if (!empty($telegram_link)): ?>
                                <a href="<?php echo esc_url($telegram_link); ?>" target="_blank" rel="noopener noreferrer" style="display: inline-flex; align-items: center; background: #229ed9; color: #ffffff; font-weight: 700; font-size: 13px; padding: 9px 16px; border-radius: 8px; text-decoration: none;">
                                    <?php echo esc_html__('Join Telegram', 'socialagent-gateway'); ?>
                                </a>
                            <?php endif; ?>
                        </div>
                    </div>
                <?php endif; ?>
            </div>
            <?php
        }
    }
}

// Register Gateway in WooCommerce
add_filter('woocommerce_payment_gateways', 'socialagent_add_smart_gateway_class');
function socialagent_add_smart_gateway_class($gateways) {
    $gateways[] = 'WC_Gateway_SocialAgent';
    return $gateways;
}

// Authenticated, paginated read-only product catalog endpoint for Social AI links:
//   GET /wp-json/socialagent/v1/products?page=1&per_page=50
add_action('rest_api_init', 'socialagent_register_catalog_rest_routes');
function socialagent_register_catalog_rest_routes() {
    register_rest_route('socialagent/v1', '/products', array(
        'methods'             => 'GET',
        'callback'            => 'socialagent_rest_list_products',
        'permission_callback' => 'socialagent_rest_verify_api_key',
        'args'                => array(
            'page' => array(
                'default'           => 1,
                'sanitize_callback' => 'absint',
            ),
            'per_page' => array(
                'default'           => 50,
                'sanitize_callback' => 'absint',
            ),
        ),
    ));
}

function socialagent_rest_verify_api_key($request) {
    $settings = get_option('woocommerce_socialagent_settings', array());
    $expected = isset($settings['api_key']) ? trim((string) $settings['api_key']) : '';
    if (empty($expected)) {
        return new WP_Error('socialagent_not_configured', __('Social Agent API key is not configured.', 'socialagent-gateway'), array('status' => 401));
    }

    $auth_header = (string) $request->get_header('authorization');
    $provided = '';
    if (stripos($auth_header, 'Bearer ') === 0) {
        $provided = trim(substr($auth_header, 7));
    }
    if (empty($provided) || !hash_equals($expected, $provided)) {
        return new WP_Error('socialagent_unauthorized', __('Invalid or missing Authorization Bearer key.', 'socialagent-gateway'), array('status' => 401));
    }
    return true;
}

function socialagent_rest_list_products($request) {
    if (!function_exists('wc_get_products')) {
        return new WP_Error('woocommerce_inactive', __('WooCommerce is required.', 'socialagent-gateway'), array('status' => 503));
    }

    $page = max(1, (int) $request->get_param('page'));
    $per_page = max(1, min(100, (int) $request->get_param('per_page')));
    $currency = function_exists('get_woocommerce_currency') ? get_woocommerce_currency() : 'BDT';

    $query = wc_get_products(array(
        'status'   => 'publish',
        'paginate' => true,
        'page'     => $page,
        'limit'    => $per_page,
        'orderby'  => 'ID',
        'order'    => 'DESC',
    ));

    $items = array();
    $wc_products = isset($query->products) && is_array($query->products) ? $query->products : array();
    foreach ($wc_products as $product) {
        if (!$product || !is_object($product)) continue;
        $product_id = $product->get_id();
        $cats = wp_get_post_terms($product_id, 'product_cat', array('fields' => 'names'));
        $primary_category = (!is_wp_error($cats) && !empty($cats)) ? (string) $cats[0] : 'general';
        $image_id = $product->get_image_id();
        $image_url = $image_id ? (string) wp_get_attachment_image_url($image_id, 'medium') : '';
        $raw_desc = $product->get_short_description();
        if (empty($raw_desc)) {
            $raw_desc = $product->get_description();
        }
        $description_short = mb_substr(trim(wp_strip_all_tags((string) $raw_desc)), 0, 280);

        $item_is_digital = ($product->is_virtual() || $product->is_downloadable());

        $items[] = array(
            'id'                => (string) $product_id,
            'title'             => (string) $product->get_name(),
            'sku'               => (string) $product->get_sku(),
            'price'             => (float) $product->get_price(),
            'currency'          => (string) $currency,
            'stock_status'      => (string) $product->get_stock_status(),
            'category'          => $primary_category,
            'product_type'      => $item_is_digital ? 'digital' : 'physical',
            'description_short' => $description_short,
            'image_url'         => $image_url ? esc_url_raw($image_url) : '',
            'product_url'       => esc_url_raw((string) get_permalink($product_id)),
        );
    }

    return rest_ensure_response(array(
        'ok'       => true,
        'page'     => $page,
        'per_page' => $per_page,
        'total'    => isset($query->total) ? (int) $query->total : count($items),
        'products' => $items,
    ));
}
`;

export const WORDPRESS_PLUGIN_README = `=== Social Agent Smart Dual-Gateway for WooCommerce ===
Contributors: socialagent
Tags: socialagent, bkash, nagad, rocket, upay, payment gateway, bangladesh, digital delivery
Requires at least: 5.4
Tested up to: 6.7
Requires PHP: 7.4
Stable tag: 2.9.0
License: GPLv2 or later

Accept Personal MFS (TrxID) & Merchant Gateways with Smart Cart Detection, paid-only digital delivery (PDF, Google Drive, Telegram), HMAC-verified checkout.paid webhooks, and authenticated WooCommerce catalog API for Social AI links.

== Description ==
Social Agent Smart Dual-Gateway connects WooCommerce stores directly to the live Social Agent API Worker:
- Sends POST https://api.socialagent.site/v1/create-checkout with Authorization: Bearer <api_key>, x-brand-code header, brand_unique_code, canonical shipping keys (recipient_name, recipient_phone, recipient_address, city, postal_code, country, currency, weight_grams, note), cart items ({ name, price, qty, type }), webhook_url, and success_url.
- Handles HTTP 201 Created responses and stores _socialagent_invoice_no on the WooCommerce order.
- Verifies incoming webhooks strictly via x-sa-signature (hex HMAC-SHA256 of "{invoice_no}|{status}|{amount}|{ref}|{timestamp}") and handles x-sa-event: checkout.paid and checkout.test.
- Exposes authenticated, paginated read-only product catalog endpoint: GET /wp-json/socialagent/v1/products?page=1&per_page=50 (Authorization: Bearer <api_key>, timing-safe hash_equals check).
- Single Digital Order Guard & Mixed-Cart Protection built-in.
- Strictly hides digital delivery links (PDF / Google Drive / Telegram / passcode) until status === 'paid' ($order->is_paid()).
- Supports server-side verification fallback via GET https://api.socialagent.site/v1/invoices/:invoice_no (alias /v1/orders/:invoice_no).

== Installation ==
1. Upload \`socialagent-woocommerce.zip\` via WordPress Admin > Plugins > Add New > Upload Plugin.
2. Activate the plugin.
3. Go to WooCommerce > Settings > Payments > Social Agent Dual-Gateway.
4. Enter your Brand Unique Code and Social Agent Live API Key from Social Agent Dashboard > Brand Settings.
5. Set the exact HMAC-SHA256 Webhook Signing Secret from Social Agent Dashboard > My Section > Webhooks.
6. The plugin automatically sends webhook_url: https://your-site.com/?wc-api=socialagent_webhook (and also works with the My Section Brand Webhook fallback).
7. Save changes. Every webhook missing a valid x-sa-signature and x-sa-timestamp is rejected with HTTP 401.
`;

/**
 * Generates and downloads a clean socialagent-woocommerce.zip file directly in the browser
 */
export async function downloadWordPressPluginZip() {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();

  // Create folder inside zip
  const folder = zip.folder('socialagent-woocommerce');
  if (folder) {
    folder.file('socialagent-gateway.php', WORDPRESS_PLUGIN_PHP_CODE);
    folder.file('readme.txt', WORDPRESS_PLUGIN_README);
  }

  const content = await zip.generateAsync({ type: 'blob' });
  const downloadUrl = URL.createObjectURL(content);

  const link = document.createElement('a');
  link.href = downloadUrl;
  link.download = 'socialagent-woocommerce.zip';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(downloadUrl);
}
