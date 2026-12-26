# seoworker (`worker/seo-worker`)

SEO renderer for the **mother site only**. Deploy with:

```bash
cd worker/seo-worker && npx wrangler deploy --keep-vars
```

No public route: `gatewayworker` calls it through the `SEO_WORKER` service binding, and only
for bot user agents on `socialagent.site` / `www.socialagent.site`. Custom Website hosts are
never sent here (they get their origin server's own Yoast/SEO output).

## What it does

1. Fetches the production Pages project (`MOTHER_SITE_ORIGIN`, default
   `https://mainbdsed.pages.dev`) for the requested path + query.
2. Rewrites `<head>` with `HTMLRewriter`:
   * `<title>`, `description`, `keywords`, `robots`
   * `<link rel="canonical">` (apex `https://socialagent.site…`, no query string)
   * OpenGraph (`og:type`, `og:site_name`, `og:title`, `og:description`, `og:url`,
     `og:image`, `og:image:alt`, `og:locale`)
   * Twitter Card (`twitter:card`, `twitter:title`, `twitter:description`,
     `twitter:image`, optional `twitter:site`)
   * Schema.org JSON-LD (`Organization`, `WebSite`, `WebPage`, `BreadcrumbList`) with
     `data-social-agent="1"`
3. Existing `title`, `meta description/keywords/robots`, `og:*`, `twitter:*`,
   `link[rel=canonical]` and its own JSON-LD are removed first, so nothing is duplicated.
4. `.pages.dev` hosts get `noindex, nofollow, noarchive, nosnippet` (meta **and**
   `X-Robots-Tag`) and no canonical. Mother responses get `index, follow` and the Pages
   project's `noindex` header is dropped.
5. `GET /robots.txt` is generated locally: `Allow: /` for the mother site, `Disallow: /`
   for previews. `SEO_SITEMAP_URL` adds a `Sitemap:` line when set.

The old No-Code Supabase `site_settings` / `posts` queries are removed — this Worker makes no
database call at all (no Supabase, no Neon, no SQL). Email Service and Marketplace are not
touched.

## Security

* Every attribute (`og:image`, `canonical`, `title`, …) is HTML-escaped.
* JSON-LD escapes `<`, `>`, `&`, U+2028/U+2029 (`<` becomes `\u003c`), so a payload such as
  `</script><script>alert(1)</script>` cannot break out of the script element.
* `javascript:` / `data:` URLs are rejected (`SEO_OG_IMAGE` falls back to
  `https://socialagent.site/og-image.png`).

## Vars (`wrangler.toml`)

| Var | Purpose |
|---|---|
| `MOTHER_HOST` / `MOTHER_WWW_HOST` | Allowed hosts (default `socialagent.site`, `www.socialagent.site`) |
| `MOTHER_SITE_ORIGIN` | Pages project to render (`https://mainbdsed.pages.dev`) |
| `SITE_NAME` | Brand name used in titles/JSON-LD |
| `SEO_OG_IMAGE` | OpenGraph/Twitter image (upload this file to the Pages project) |
| `SEO_SITEMAP_URL` | Optional sitemap URL for `robots.txt` |

## Dashboard bindings to create

| Binding | Type | Value |
|---|---|---|
| — | — | None required. Add `SEO_WORKER` → `seoworker` on **gatewayworker** instead. |

## Notes

* Only `GET`/`HEAD` are accepted (`405` otherwise), and only mother/`.pages.dev` hosts
  (`404` otherwise).
* Non-HTML responses (CSS, JS, images) are proxied untouched apart from the robots header.
