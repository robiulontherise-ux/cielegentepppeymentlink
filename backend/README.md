# Backend boundary

This directory is reserved for server-side integrations and source assets, including the Android income SMS gateway webhook archive.

- Do not import files from `backend/` into `src/`.
- Do not expose gateway credentials, webhook signing secrets, or payment secrets to the browser.
- The React/Vite application communicates with server-side authentication and payment routes through `/api/*` only.
- Backend implementations can be added here or in the connected Worker service without changing the frontend bundle.
