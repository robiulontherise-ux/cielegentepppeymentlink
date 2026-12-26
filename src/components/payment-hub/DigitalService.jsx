// Backwards-compatible entry point.
//
// Payment Hub → Digital Service now exposes ONLY Telegram (one-time joining ON/OFF +
// Group ID). Facebook group auto-approval and Google Drive Secure Vault were removed.
export { default } from './DigitalServiceTelegram';
