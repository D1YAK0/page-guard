<p align="center"><a href="README-fa.md">📖 نسخه فارسی</a></p>

<p align="center">
  <img src="logo.svg" alt="page-guard logo" width="200" height="200">
</p>

<h1 align="center">page-guard</h1>

<p align="center">A live page-health guard — one script tag, 19 checks, a score badge and a report panel.</p>

<p align="center">
  <a href="https://d1yak0.github.io/page-guard/"><strong>Explore the live demo »</strong></a>
</p>

<p align="center">
  <a href="https://github.com/D1YAK0/page-guard/releases"><img src="https://img.shields.io/badge/version-1.0.0-red" alt="version 1.0.0"></a>
  <a href="https://d1yak0.github.io/page-guard/"><img src="https://img.shields.io/badge/demo-live-brightgreen" alt="live demo"></a>
  <img src="https://img.shields.io/badge/size-79%20KB-blueviolet" alt="79 KB">
  <img src="https://img.shields.io/badge/gzip-23%20KB-blueviolet" alt="23 KB gzipped">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT license"></a>
</p>

<p align="center">
  <img src="banner.jpg" alt="page-guard banner — red shield and checkmark on black" width="100%">
</p>

A live page-health guard. One script tag scans the page for accessibility, SEO, performance, broken links, Persian/RTL, security, mobile, privacy, HTML structure and page errors — auto-fixes the safe ones, reports the rest with a score badge and a panel. Zero dependencies, no build step, no server required. By default nothing leaves the browser — no telemetry at all. Optionally, repeated errors can be reported to the admin (see [Reporting to the admin](#reporting-to-the-admin)).

```html
<script src="page-guard.js"></script>
```

That's it. On page load the page is scanned, a score badge appears in the bottom-right corner (green ≥ 90, amber ≥ 70, red below), and clicking it opens the report. Every finding has a severity, a selector, and a concrete suggestion. Clicking a finding scrolls to the element and outlines it.

## Quick start

```html
<script src="page-guard.js"></script>
<script>
  document.addEventListener('pageguard:ready', function (e) {
    console.log('Score:', e.detail.score);
    console.log('Findings:', e.detail.findings);
  });
</script>
```

Only some packs, no auto-fix, no badge:

```js
PageGuard.init({ packs: ['a11y', 'seo', 'perf'], autofix: false, badge: false });
PageGuard.scan(); // returns a Promise<report>
```

Scans are serialized: calling `scan()` while one is running queues it — only one queued scan runs (with the latest options), and every queued caller receives that scan's report. So double-clicking Re-scan, or a manual `scan()` racing the auto-scan on load, can never corrupt the results.

Or set options before the script loads:

```js
window.PageGuardConfig = { packs: ['a11y'] };
// set window.PageGuardNoAuto = true to skip the automatic scan on load.
```

## Packs

19 packs, all on by default. Every finding is `{ pack, rule, severity, message, selector, suggestion }`.

| Pack | What it checks |
| --- | --- |
| `a11y` | Images without alt; text contrast below WCAG AA (real computed ratios); buttons/links without accessible names; form fields without labels; heading order jumps; positive tabindex; click handlers on non-focusable elements; missing `lang` |
| `seo` | Missing/empty/over-60-char `<title>`; missing meta description; zero or multiple H1; missing Open Graph / Twitter Card; missing canonical |
| `perf` | Oversized images (natural size vs displayed size); render-blocking scripts/CSS in `<head>`; images without `loading="lazy"` below the fold; `@font-face` without `font-display: swap` |
| `links` | Broken images; broken `#anchor` links; dead links (async fetch — see below) |
| `fa` | Persian/Arabic text without `dir` on `<html>`; Persian text mixed with Latin digits; Persian text with no loaded webfont covering it (waits for fonts to finish loading, max 3s) |
| `security` | Mixed content (`http:` resources on an `https:` page); external `target="_blank"` links without `rel="noopener"`; forms submitting to `http:` |
| `mobile` | Missing viewport meta; tap targets smaller than 24px (WCAG 2.2 AA); horizontal overflow (with the offending elements listed); body text under 12px |
| `privacy` | Third-party hosts loading resources (report-only; cookie contents cannot be inspected from a page) |
| `html` | Duplicate `id` attributes; missing `<!DOCTYPE>` |
| `errors` | JavaScript errors and `console.error` calls (hooks installed when the script loads); failed resources (HTTP ≥ 400, where the browser reports it) |
| `media` | Video/audio autoplaying with sound; `<video>` without a captions track; media without controls |
| `pwa` | Missing favicon link; missing `theme-color` meta; missing web-app manifest link |
| `schema` | No JSON-LD structured data (info only) |
| `aria` | Unknown ARIA `role` values; duplicate landmarks (`banner`/`main`/`contentinfo`) |
| `motion` | Animations/transitions with no `prefers-reduced-motion` handling (readable stylesheets only) |
| `focus` | Stylesheets that remove the focus outline (`:focus { outline: none }`) |
| `tables` | `<table>` without any `<th>` |
| `forms` | `type="text"` inputs whose name/id suggests email/tel/url; common fields (text, email, tel, url, search) without `autocomplete` |
| `consent` | No cookie-consent banner found (heuristic, info only) |

## API

| Call | Does what |
| --- | --- |
| `PageGuard.scan(options?)` | Run a scan, returns `Promise<report>` |
| `PageGuard.init(options)` | Change options (`packs`, `autofix`, `badge`, `reportUrl`, `reportAfter`, `reportCheckTtlHours`, `panelLang`) |
| `PageGuard.report` | The last report (or `null` before the first scan) |
| `PageGuard.packs` | The list of all 19 pack names |
| `PageGuard.version` | `'1.0.0'` |

### Report shape

```js
{
  version: '1.0.0',
  url: location.href,
  score: 87,                       // 0–100
  counts: { error: 3, warning: 5, info: 2 },
  total: 10,
  findings: [ { pack, rule, severity, message, selector, suggestion } ],
  fixed: [ { kind, message, selector } ],  // auto-fixes applied
  packs: [ /* packs that ran */ ],
  durationMs: 412
}
```

Score starts at 100: error −5, warning −2, info −0.5, floored at 0.

### Events

`pageguard:ready` on `document`, `detail` is the full report.

### Bilingual panel

The badge + panel are bilingual by default: every UI label shows **English first, Persian second** — header "PageGuard report / گزارش پیج‌گارد", score label "Score / نمره", counts "3 errors · 2 warnings · 1 info / ۳ خطا · ۲ هشدار · ۱ اطلاعات", buttons "Re-scan / اسکن دوباره", the reported tag "reported ✓ / گزارش شد ✓", and pack headings "Accessibility / دسترس‌پذیری (3)". Finding messages themselves (the per-rule technical text, e.g. "Text contrast 1.61:1") stay in English. The badge tooltip is bilingual too ("Page health: 84 — click for details / سلامت صفحه: ۸۴ — برای جزئیات کلیک کنید").

| `panelLang` | Panel language |
| --- | --- |
| `'both'` (default) | English first + Persian second |
| `'en'` | English only |
| `'fa'` | Persian only, panel switches to `dir="rtl"` |

```js
PageGuard.init({ panelLang: 'fa' });   // Persian-only panel
PageGuard.init({ panelLang: 'en' });   // English-only panel
```

## Auto-fix

Safe fixes only — all logged in `report.fixed` and reversible by reloading the page (nothing is persisted):

- Images missing `alt` get one from the filename (`green-square.png` → `alt="Green square"`).
- External `target="_blank"` links get `rel="noopener"`.
- Below-fold images get `loading="lazy"`.

Everything else is report-only with a concrete suggestion. Auto-fixed issues are not counted as findings (and do not lower the score).

## Reporting to the admin

The badge + panel already show everything to whoever opens the page. Reporting adds a second channel: **repeated errors are sent to the admin's server** — quietly, and only once per bug, so a busy site never spams the admin.

### Options

| Option | Default | Does what |
| --- | --- | --- |
| `reportUrl` | `null` | Endpoint that receives reports (e.g. `'/pageguard/report.php'`). `null` = reporting off, **zero** reporting network traffic. |
| `reportAfter` | `3` | An error must be seen in this many separate scans before it is even considered for reporting. |
| `reportCheckTtlHours` | `24` | How long the server's muted-list answer is cached before the next check. |

```js
PageGuard.init({
  reportUrl: '/pageguard/report.php',
  reportAfter: 3,          // seen 3 times before it is a candidate
  reportCheckTtlHours: 24  // check the server at most once a day per browser
});
```

### How it works (check-then-send)

1. **Fingerprint.** Every `severity: "error"` finding gets a stable fingerprint from `pack + rule + selector + message` (FNV-1a hash). Warnings and info are never reported.
2. **Count sightings.** The browser keeps a small ledger in `localStorage` (`pageguard:reports:v1`): how many separate scans saw this error, when it was first/last seen, whether it was sent, whether the server muted it.
3. **Check first.** Once a fingerprint has been seen `reportAfter` times, the browser does ONE tiny GET — `reportUrl?check=fp1,fp2` — and asks: does the admin already know about these? The answer is cached for `reportCheckTtlHours`, so a browser checks at most once a day.
4. **Send only the unknown ones.** Each non-muted fingerprint is POSTed once (JSON via `sendBeacon`, with a `fetch({keepalive: true})` fallback). Payload: `{version, page, fingerprint, pack, rule, message, selector, seenCount, firstSeen, lastSeen, score, sentAt}`. The panel marks sent findings with a small "reported ✓" tag and shows "N error(s) reported to admin" in its header.
5. **Stop once the admin knows.** The server escalates a fingerprint after **5 distinct sends** and adds it to the muted list. From then on, browsers that check first send **0 POSTs** for it. The admin can re-request a bug from `admin.php` ("بررسی دوباره"), which un-mutes it — the next client check sees it as unknown again and the cycle repeats.

### Traffic budget

One persistent bug on a busy site produces **at most ~5 POSTs total** (the first five reporting browsers, before escalation). After that, each new browser does at most one tiny cached check-GET per day and sends nothing for that bug. A site without `reportUrl` sends **0 reporting requests, ever**. Reporting never blocks the scan or the `pageguard:ready` event, and a dead or garbage-responding endpoint can never break the badge, the panel, or the page.

### Server setup

Drop the two included files on any plain PHP host (no database, no extensions, no Composer):

- `report.php` — accepts the POSTs, keeps `pageguard-reports.json` (file locking, max 1000 entries, oldest first out), escalates at 5 sends, answers the `?check=` GETs. It also has a commented-out Telegram-forward hook (token via environment variable, never hardcoded).
- `admin.php` — a tiny viewer: a table of fingerprints with counts, pages, first/last seen and escalation status, plus the "بررسی دوباره" (re-request) button per bug.

Restrict access to `admin.php` — put it behind your site's existing admin login, an `.htaccess` password, or an IP allowlist. `report.php` is public by design (visitors' browsers POST to it); it stores only error fingerprints, never personal data.

### Privacy — what is (and isn't) sent

Sent: the page URL, the error's pack/rule/message/selector, a fingerprint hash of those, how many times this browser saw it, first/last seen timestamps, and the page score. **Not sent:** cookies, visitor IDs, IP addresses (the server sees the request IP as any web server does, but it is not stored), DOM content, form values, or anything the user typed. Warnings and info findings are never sent at all.

## Dead links, honestly

- Same-origin links are fetched (`HEAD`, 5s timeout, 4 at a time). HTTP ≥ 400 → error. A server that answers 405/403/429 to `HEAD` gets one `GET` retry before the link is called dead.
- Link checking is capped (200 links / 60s per scan). On link-heavy pages the scan stops there, reports what it checked, and notes the rest as `info`/`unverifiable` instead of stalling the report.
- A fetch that fails *without an HTTP status* (DNS, offline, a CSP the page cannot see) is reported as `info`/`unverifiable`, not as a dead link — only a real HTTP error (404, 500, …) is called dead.
- Cross-origin links are attempted too — but a failed fetch is **never** reported as a dead link (it is usually just CORS). It becomes an `info` finding with `status: 'unverifiable'`.

## Limitations — the honest part

- **Unclosed tags are undetectable client-side.** The browser parser auto-closes them before JavaScript ever sees the DOM. A server-side validator is the only way to check them.
- **Security headers need a server check.** `Content-Security-Policy`, `Strict-Transport-Security` and friends are response headers — a page script cannot read them. PageGuard checks what it can see in the DOM (mixed content, `noopener`, form actions).
- **Cross-origin links are unverifiable** from a page (CORS). They are reported as `info`/`unverifiable`, never as dead.
- **Cookie contents cannot be inspected** from a page. The privacy pack counts third-party hosts; the consent pack only looks for a banner.
- **Contrast is computed from computed styles**, including background colors inherited from ancestors. For gradients, the contrast must be good against every color stop; if the background is an image or an unparsable gradient, it is reported once as `info`/`unverifiable` instead of a false error.
- **Open shadow roots are scanned; closed ones are not.** A closed shadow root cannot be pierced by design (`shadowRoot` is `null`), so content inside it stays unchecked.
- **A page that renders a guard report into its own DOM** (e.g. a demo page dumping the report JSON) should mark that element `data-pg-skip`, or the guard will read its own previous output on the next scan.
- **Some checks read stylesheets**, and cross-origin sheets are unreadable from a page. Those checks skip silently instead of guessing.
- **The score is a guide, not a grade.** A page can score 100 and still have real problems no automated check can see (unclear wording, confusing navigation). Use it to catch the mechanical stuff fast.
- **Reporting needs the two PHP files on a server.** Without `reportUrl` nothing is sent. The muted-list answer is cached per browser for `reportCheckTtlHours`, so after the admin re-requests a bug it can take up to that long before a browser checks again. If a visitor clears `localStorage`, that browser's sighting counts restart from zero.
- **Reporting uses `sendBeacon` first**, which cannot see the server's response — a report the server rejects (HTTP 500) still counts as sent from the browser's side. The `fetch` fallback path does see failures and retries on the next scan. The guard's own reporting requests are never reported as page errors (a failed report POST would otherwise make the guard report its own traffic).

## What it doesn't do

No server required, no crawling, no login, no screenshots, no AI. It checks the page it runs on, in the browser, right now. If you need multi-page audits, run it on each page (or in CI with headless Chrome). Reporting to the admin needs the two included PHP files on a server — and only if you set `reportUrl`.

## License

MIT — Copyright (c) 2026 D1YAK0
