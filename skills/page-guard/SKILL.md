---
name: page-guard
description: A live page-health guard — scan a page in the browser for accessibility, SEO, performance, broken links, Persian/RTL, security, mobile, privacy, HTML and runtime errors, with a score badge and report panel. Use when a site needs a quick in-browser health check without a build step, a server, or an external audit service. Install via CDN or local file; optional admin reporting via two PHP files.
---

# page-guard

A 79 KB (23 KB gzip) snippet that audits the page it runs on. No dependencies, no framework, no CSS file, no build step, no server required.

## What it does — and what it doesn't

**It does:** scan the live DOM with 19 packs (a11y, SEO, perf, links, fa/RTL, security, mobile, privacy, HTML, errors, media, PWA, Schema, ARIA, motion, focus, tables, forms, consent); auto-fix the safe issues (alt from filename, `rel="noopener"`, `loading="lazy"`); show a floating score badge (green ≥ 90, amber ≥ 70, red below) and a click-to-open report panel, bilingual English-first + Persian; fire `pageguard:ready` / `pageguard:reported` events; optionally report repeated errors to the admin's server (check-then-send, escalates at 5 sends, stops until the admin re-requests).

**It doesn't:** crawl other pages, take screenshots, run AI, check server response headers (CSP, HSTS), detect unclosed tags (the parser hides them), scan inside shadow DOM, or verify cross-origin links (they become `info`/`unverifiable`, never dead). It never sends anything anywhere unless `reportUrl` is set.

## Install

One tag, anywhere in the page (before `</body>` is fine):

```html
<script src="https://cdn.jsdelivr.net/gh/D1YAK0/page-guard@main/page-guard.js"></script>
```

Or download `page-guard.js` from the repo and self-host it. `npm install page-guard` is prepared — publish is the next step after the GitHub release.

## Usage — three steps

### 1. Include the script

That's it — the page is scanned on load and the badge appears. To take control yourself:

```html
<script>window.PageGuardNoAuto = true;</script>
<script src="page-guard.js"></script>
<script>PageGuard.init({ packs: ['a11y', 'seo'] }); PageGuard.scan();</script>
```

Or pass options before loading: `window.PageGuardConfig = {...}`.

### 2. Read the report

Click the badge, or listen for the event:

```js
document.addEventListener('pageguard:ready', function (e) {
  console.log('Score:', e.detail.score);
  console.log('Findings:', e.detail.findings); // { pack, rule, severity, message, selector, suggestion }
});
```

Clicking a finding in the panel scrolls to the element and outlines it.

### 3. Configure when the defaults don't fit

```js
PageGuard.init({
  packs: ['a11y', 'seo', 'perf'],
  autofix: false,
  badge: false,
  panelLang: 'fa',          // 'both' (default) | 'en' | 'fa'
  reportUrl: '/pageguard/report.php',
  reportAfter: 3,
  reportCheckTtlHours: 24
});
```

## JS API

| Call | Does what |
| --- | --- |
| `PageGuard.scan(options?)` | run a scan, returns `Promise<report>` |
| `PageGuard.init(options)` | change the global config |
| `PageGuard.report` | the last report (or `null` before the first scan) |
| `PageGuard.packs` | the list of all 19 pack names |
| `PageGuard.version` | `'1.0.0'` |

### Report shape

```js
{
  version: '1.0.0', url: location.href, score: 87,
  counts: { error: 3, warning: 5, info: 2 }, total: 10,
  findings: [ { pack, rule, severity, message, selector, suggestion } ],
  fixed: [ { kind, message, selector } ], durationMs: 412
}
```

Score starts at 100: error −5, warning −2, info −0.5, floored at 0.

### Options

| Option | Default | Does what |
| --- | --- | --- |
| `packs` | all 19 | which packs run |
| `autofix` | `true` | apply the safe auto-fixes |
| `badge` | `true` | show the floating score badge |
| `reportUrl` | `null` | endpoint for admin reporting — `null` = off, zero traffic |
| `reportAfter` | `3` | an error must be seen in this many separate scans before it is a reporting candidate |
| `reportCheckTtlHours` | `24` | how long the server's muted-list answer is cached per browser |
| `panelLang` | `'both'` | `'both'` (English first + Persian second) · `'en'` · `'fa'` (Persian only, panel switches to `dir="rtl"`) |

## The 19 packs

| Pack | Checks |
| --- | --- |
| `a11y` | alt text, real WCAG contrast ratios, accessible names, labels, heading order, positive tabindex, click handlers on non-focusable elements, missing `lang` |
| `seo` | title, meta description, H1 count, Open Graph / Twitter Card, canonical |
| `perf` | oversized images, render-blocking scripts/CSS, below-fold images without lazy loading, `@font-face` without `font-display: swap` |
| `links` | broken images, broken `#anchor` links, dead links (same-origin fetch, HEAD with GET retry) |
| `fa` | Persian/Arabic text without `dir`, Persian mixed with Latin digits, no loaded webfont covering Persian |
| `security` | mixed content, external `target="_blank"` without `rel="noopener"`, forms posting to `http:` |
| `mobile` | viewport meta, tap targets under 24px (WCAG 2.2 AA), horizontal overflow, body text under 12px |
| `privacy` | third-party hosts loading resources (report-only) |
| `html` | duplicate `id` attributes, missing `<!DOCTYPE>` |
| `errors` | JS errors and `console.error` calls, failed resources (HTTP ≥ 400) |
| `media` | autoplay with sound, video without captions, media without controls |
| `pwa` | favicon, `theme-color`, web-app manifest |
| `schema` | JSON-LD structured data (info only) |
| `aria` | unknown ARIA roles, duplicate landmarks |
| `motion` | animations without `prefers-reduced-motion` handling |
| `focus` | stylesheets removing the focus outline |
| `tables` | tables without any `<th>` |
| `forms` | wrong input types (email/tel/url as text), common fields without `autocomplete` |
| `consent` | no cookie-consent banner found (heuristic, info only) |

## Admin reporting

Drop `report.php` + `admin.php` on any plain PHP host, set `reportUrl`, and repeated errors are sent to the admin: check-then-send (tiny `GET ?check=` first, POST once via `sendBeacon` only if not muted), fingerprint per error, escalates at 5 distinct sends, then stops until the admin re-requests it from `admin.php` ("بررسی دوباره"). Measured: one persistent bug, 100 fresh browsers → exactly 5 POSTs, visitors 6–100 sent 0. Only `severity: "error"` findings are ever sent — no cookies, no visitor IDs, no DOM content. Restrict access to `admin.php` (admin login, `.htaccess`, or IP allowlist).

## Events

CustomEvents on `document`, `detail` is the report (or the payload for `reported`):

| Event | Fires when |
| --- | --- |
| `pageguard:ready` | a scan finished |
| `pageguard:reported` | a report was sent to the admin |

## Safety rules — the honest part

- **Nothing leaves the browser by default.** No telemetry, no network requests at all without `reportUrl`.
- **Findings are built with `textContent`.** Selectors and messages never run as HTML.
- **No `eval`, no `innerHTML` in the library.** The UI is built with DOM APIs.
- **Auto-fixes are safe and reversible** — alt from filename, `noopener`, `lazy` — logged in `report.fixed`, undone by reloading.
- **Cross-origin links are never called dead** — a failed fetch is `info`/`unverifiable` (usually just CORS).
- **Contrast on gradients/images is never guessed** — if the background can't be determined, it is one `info`/`unverifiable` finding instead of a false error.
- **Reporting failures can never break the page** — all reporting is wrapped; a dead endpoint means no reports, not a broken scan.
- **The score is a guide, not a grade.** A page can score 100 and still have real problems no automated check can see.

## Testing

- **Broken demo:** open `demo-test.html` — all 19 packs find something, score 0.
- **Clean page:** a well-formed page scores 100 with 0 findings.
- **Panel:** click the badge, click a finding — the page scrolls to the element and outlines it.
- **Re-scan:** scan twice — totals are stable.
- **Reporting:** with `reportUrl` unset, zero reporting requests. With it set, an error seen fewer than `reportAfter` times sends nothing.
- **What to check on each deploy:** badge appears with the right score and color, the panel opens and groups findings by pack, and the page has zero console errors caused by the guard.

## Common mistakes

1. **Expecting it to check other pages.** It checks the page it runs on, in the browser, right now. Run it on each page (or in CI with headless Chrome) for multi-page audits.
2. **Expecting server-header checks.** CSP, HSTS and friends are response headers — a page script cannot read them. PageGuard checks what it can see in the DOM.
3. **Expecting cross-origin dead links.** CORS blocks verification from a page; those links are `unverifiable`, never dead.
4. **Expecting reporting without the PHP files.** `reportUrl` needs `report.php` on a server; without it, nothing is sent — by design.
5. **Expecting the panel in one language only.** The default is bilingual (English first + Persian second); use `panelLang: 'en'` or `'fa'` to change it.

## Reference

- Demo + docs: <https://d1yak0.github.io/page-guard/>
- Repo: <https://github.com/D1YAK0/page-guard>
- README (English): <https://github.com/D1YAK0/page-guard/blob/main/README.md>
- README (Persian): <https://github.com/D1YAK0/page-guard/blob/main/README-fa.md>
