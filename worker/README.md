# Social Agent Auth Worker (`authworker`)

This directory contains the server-side authentication service for the payment-link frontend. The browser calls:

- `POST /api/auth/request-code` — sends a 6-digit OTP email with a `Verify Code:` prefix (`intent: "signup"` or `"reset"`) using Cloudflare Email Service (`env.EMAIL.send()`). On `signup`, returns `409` (`ACCOUNT_EXISTS`) if the email already has an account. On `reset`, returns `{ ok: true }` generically if no account exists to avoid disclosing registered emails.
- `POST /api/auth/verify-code` — checks the hashed OTP (constant-time comparison, max 5 attempts, intent-bound). On `signup` or `reset`, returns a short-lived `setupToken` scoped to that purpose.
- `POST /api/auth/set-password` — requires a valid `setupToken` matching `intent`, verifies `password` and `confirmPassword` match (minimum 8 characters), hashes the password with PBKDF2-SHA256 in the per-user Durable Object, revokes prior sessions on password reset, and issues a cryptographically signed HS256 JWT.
- `POST /api/auth/login` — verifies email and password against the PBKDF2-SHA256 hash in the Durable Object (with constant-time comparison and failed-attempt cooldown) and issues a cryptographically signed HS256 JWT.
- `GET /api/auth/me` — verifies the HS256 JWT signature, claims, and active `jti` entry in the Durable Object on page refresh.
- `POST /api/auth/logout` — revokes the current JWT `jti` in the Durable Object and clears the session cookie.

Each normalized email address maps to one `AuthVerifyObject` Durable Object via the `AUTH_VERIFY_OBJECT` binding (`env.AUTH_VERIFY_OBJECT.idFromName(email)`). The object stores the verified email state, short-lived hashed OTP, short-lived hashed password-setup token, PBKDF2 password hash/salt, failed-login cooldown state, and active JWT `jti` hashes for server-side revocation. Raw OTPs, raw setup tokens, and raw passwords are never stored.

JWTs use symmetric **HS256** (`crypto.subtle` HMAC-SHA256). There is **no separate public key**: the same `JWT_Secret` inside the Worker both signs and verifies tokens.

## Live Cloudflare Dashboard Settings (`authworker`)

- **Variable**: `EMAIL_FROM` = `auth@socialagent.site`
- **Secret**: `JWT_Secret` (Type: Secret)
- **Durable Object Binding**: `AUTH_VERIFY_OBJECT` -> `authworker_AuthVerifyObject` (`AuthVerifyObject`)
- **Email Service Binding**: `EMAIL`

> Note: On the Cloudflare Free plan, `env.EMAIL.send()` can only deliver to verified destination addresses on the account. If sending fails, the Worker clears the temporary OTP and returns `503`.

## Generating `JWT_Secret` (Windows PowerShell)

PowerShell 7+:

```powershell
[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
```

Windows PowerShell 5.1:

```powershell
$bytes = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes); [Convert]::ToBase64String($bytes)
```

Save the generated value as a Worker secret (never commit it to Git):

```powershell
npx wrangler secret put JWT_Secret
```

The frontend expects this Worker to be mounted behind the same origin so that `/api/auth/*` requests work without exposing a cross-origin auth endpoint.
