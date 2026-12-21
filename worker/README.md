# Social Agent Auth Worker

This directory contains the server-side authentication service for the payment-link frontend. The browser calls `/api/auth/request-code`, `/api/auth/verify-code`, and `/api/auth/set-password`; it never receives the email binding, Durable Object credentials, or any database secret.

Each normalized email address maps to one `UserRecord` Durable Object. The object stores the verified email state, a short-lived hashed OTP, the PBKDF2 password hash and salt, and opaque session hashes. The raw OTP and raw password are never stored.

Copy `wrangler.toml.example` to `wrangler.toml`, replace the verified sender and destination placeholders with the existing Cloudflare Email Routing configuration, and deploy with Wrangler. Keep `wrangler.toml` out of commits if it contains account-specific values. Store the Cloudflare API token only in the local shell or CI secret store; never put it in the repository.

The current frontend expects this Worker to be mounted behind the same origin so that `/api/auth/*` requests work without exposing a cross-origin auth endpoint.
