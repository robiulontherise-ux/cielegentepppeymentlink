// Backwards-compatible entry point.
//
// The old multi-channel (WhatsApp / Domestic SMS / Global SMS) screen was replaced by
// NotificationsSettings, which keeps exactly TWO channels: Telegram and Email.
export { default } from './NotificationsSettings';
