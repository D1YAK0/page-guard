/* page-guard.js v1.0.0 \u2014 a live page-health guard.
 *
 * One script tag scans the page for accessibility, SEO, performance,
 * broken links, Persian/RTL, security, mobile, privacy, HTML structure
 * and page errors, auto-fixes the safe ones and reports the rest with
 * a score badge + panel. Zero dependencies, no build step.
 *
 * By default nothing leaves the browser \u2014 no telemetry at all. If the
 * admin sets reportUrl, the library can report REPEATED errors to that
 * endpoint (see "Admin reporting" below): only severity "error" findings
 * that keep coming back, checked against the server first so an already
 * known bug is never sent twice. No cookies, no visitor IDs, no personal
 * data, no DOM content \u2014 only the error description and how often it
 * was seen.
 *
 * Usage:
 *   <script src="page-guard.js"></script>          <!-- auto-scans on load -->
 *   PageGuard.scan();                               <!-- scan again -->
 *   PageGuard.init({ packs: ['a11y', 'seo'] });     <!-- only some packs -->
 *   PageGuard.init({ reportUrl: '/pageguard/report.php' });  <!-- report repeated errors -->
 *   PageGuard.init({ panelLang: 'fa' });  <!-- panel in Persian only (default is bilingual: EN first + FA second) -->
 *   document.addEventListener('pageguard:ready', e => console.log(e.detail));
 *   document.addEventListener('pageguard:reported', e => console.log(e.detail));
 */
(function (global) {
  'use strict';

  var VERSION = '1.0.0';

  /* ------------------------------------------------------------------ */
  /* Config                                                              */
  /* ------------------------------------------------------------------ */

  var DEFAULTS = {
    packs: null,    // null = all packs; or an array of pack names to run
    autofix: true,  // apply the safe auto-fixes (alt, noopener, lazy)
    badge: true,    // show the floating score badge + panel
    reportUrl: null, // optional endpoint for reporting repeated errors (null = off, zero network traffic)
    reportAfter: 3,  // an error must be seen in this many separate scans before it is even considered for reporting
    reportCheckTtlHours: 24, // the server's muted-list is cached for this long before the next check-GET
    panelLang: 'both' // panel language: 'both' (English first + Persian second), 'en', or 'fa'
  };

  var options = {};
  var config = {};
  var lastReport = null;

  function mergeOptions() {
    config = {};
    var k;
    for (k in DEFAULTS) config[k] = DEFAULTS[k];
    if (global.PageGuardConfig) {
      for (k in global.PageGuardConfig) config[k] = global.PageGuardConfig[k];
    }
    for (k in options) config[k] = options[k];
    if (config.packs && !Array.isArray(config.packs)) config.packs = null;
    if (config.panelLang !== 'en' && config.panelLang !== 'fa') config.panelLang = 'both';
  }
  mergeOptions();

  /* ------------------------------------------------------------------ */
  /* Small helpers                                                       */
  /* ------------------------------------------------------------------ */

  function $(sel, root) { return (root || document).querySelector(sel); }

  /* Open shadow roots found on this page, collected once per scan.
   * querySelectorAll never pierces shadow roots, so without this every
   * pack would be blind inside web components. Closed shadow roots
   * cannot be pierced by design (shadowRoot is null) and stay unscanned. */
  var shadowRootsCache = null;

  function collectShadowRoots() {
    var out = [];
    function walk(node) {
      var tw = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT);
      var n;
      while ((n = tw.nextNode())) {
        if (n.shadowRoot) { out.push(n.shadowRoot); walk(n.shadowRoot); }
      }
    }
    try {
      if (document.documentElement) walk(document.documentElement);
    } catch (e) { /* ignore */ }
    return out;
  }

  /* Like querySelectorAll, but also sees inside open shadow roots. */
  function $$(sel, root) {
    var base = root || document;
    var out = Array.prototype.slice.call(base.querySelectorAll(sel));
    if (!root || root === document) {
      if (shadowRootsCache === null) shadowRootsCache = collectShadowRoots();
      for (var i = 0; i < shadowRootsCache.length; i++) {
        var list = shadowRootsCache[i].querySelectorAll(sel);
        for (var j = 0; j < list.length; j++) out.push(list[j]);
      }
    }
    return out;
  }

  /* Walk every text node in a subtree, including open shadow roots. */
  function forEachTextNode(root, cb) {
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    var node;
    while ((node = walker.nextNode())) cb(node);
    if (root === document.body || root === document.documentElement) {
      if (shadowRootsCache === null) shadowRootsCache = collectShadowRoots();
      for (var i = 0; i < shadowRootsCache.length; i++) {
        forEachTextNode(shadowRootsCache[i], cb);
      }
    }
  }
  function hasText(el) { return el && (el.textContent || '').trim().length > 0; }
  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    var r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    var cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  }
  function attr(el, name) { return el.getAttribute(name); }

  /* A short, stable selector for a finding, e.g. "img.hero#logo" or
   * "div > p:nth-of-type(2)". Used in the report and the panel. */
  function selectorFor(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) {
      var sameId = document.querySelectorAll('#' + CSS.escape(el.id)).length;
      if (sameId === 1) return '#' + el.id;
      return el.tagName.toLowerCase() + '#' + el.id;
    }
    var parts = [];
    var node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement && parts.length < 4) {
      var part = node.tagName.toLowerCase();
      if (node.className && typeof node.className === 'string') {
        var cls = node.className.trim().split(/\s+/).slice(0, 2).join('.');
        if (cls) part += '.' + cls;
      }
      var parent = node.parentNode;
      if (parent && parent.nodeType === 1) {
        var sibs = Array.prototype.filter.call(parent.children, function (c) {
          return c.tagName === node.tagName;
        });
        if (sibs.length > 1) part += ':nth-of-type(' + (sibs.indexOf(node) + 1) + ')';
      }
      parts.unshift(part);
      node = parent;
    }
    return parts.join(' > ');
  }

  function humanizeFilename(src) {
    try {
      var base = String(src).split('?')[0].split('/').pop() || '';
      base = decodeURIComponent(base).replace(/\.[a-z0-9]+$/i, '');
      var words = base.replace(/[-_]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim();
      if (!words) return 'Image';
      return words.charAt(0).toUpperCase() + words.slice(1);
    } catch (e) {
      return 'Image';
    }
  }

  /* ------------------------------------------------------------------ */
  /* Color / contrast (WCAG)                                             */
  /* ------------------------------------------------------------------ */

  function parseColor(str) {
    if (!str) return null;
    var m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/.exec(str);
    if (!m) return null;
    return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
  }

  function luminance(rgb) {
    function f(c) {
      c /= 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    }
    return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
  }

  function contrastRatio(fg, bg) {
    var l1 = luminance(fg), l2 = luminance(bg);
    var hi = Math.max(l1, l2), lo = Math.min(l1, l2);
    return (hi + 0.05) / (lo + 0.05);
  }

  /* Parse color tokens (rgb()/rgba()/#hex) out of a background-image value.
   * Returns an array of [r, g, b, a] colors, or [] if none could be parsed. */
  function gradientStops(bgImage) {
    var stops = [];
    var re = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)|#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})\b/g;
    var m;
    while ((m = re.exec(bgImage))) {
      if (m[1] !== undefined) {
        stops.push([+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]]);
      } else {
        var h = m[5];
        if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
        stops.push([parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1]);
      }
    }
    return stops;
  }

  /* Work out what sits behind an element's text. Walks up the ancestors
   * until something visible is found. Returns:
   *   { color: [r, g, b] }        \u2014 a solid background color, or
   *   { stops: [[r,g,b,a], ...] } \u2014 a gradient (the colors it blends between), or
   *   { unknown: 'image' }        \u2014 a background image (pixels unknowable), or
   *   { unknown: 'gradient' }     \u2014 a gradient whose stops could not be parsed.
   * The page default (nothing found anywhere) is solid white. A background
   * image paints above the background color, so it is checked first.
   * Translucent colors are composited over whatever sits behind them. */
  function effectiveBackground(el) {
    var node = el;
    var layers = []; /* translucent colors, topmost first */
    while (node && node.nodeType === 1) {
      var cs = getComputedStyle(node);
      var img = cs.backgroundImage || '';
      if (img && img !== 'none') {
        if (layers.length) return { unknown: 'gradient' };
        if (/url\(/i.test(img)) return { unknown: 'image' };
        if (/gradient\(/i.test(img)) {
          var stops = gradientStops(img);
          if (!stops.length) return { unknown: 'gradient' };
          if (stops.some(function (s) { return s[3] < 1; })) return { unknown: 'gradient' };
          return { stops: stops };
        }
        /* Some other background-image value: unknowable. */
        return { unknown: 'image' };
      }
      var bg = parseColor(cs.backgroundColor);
      if (bg && bg[3] > 0) {
        if (bg[3] >= 1) return { color: compositeLayers(layers, [bg[0], bg[1], bg[2]]) };
        layers.push(bg);
      }
      node = node.parentNode;
    }
    /* Nothing opaque found: composite the translucent layers over white. */
    return { color: compositeLayers(layers, [255, 255, 255]) };
  }

  /* Composite translucent color layers over a base color. Layers are
   * listed topmost first, so they are applied bottommost first. */
  function compositeLayers(layers, base) {
    for (var i = layers.length - 1; i >= 0; i--) {
      var L = layers[i];
      base = [
        Math.round(L[0] * L[3] + base[0] * (1 - L[3])),
        Math.round(L[1] * L[3] + base[1] * (1 - L[3])),
        Math.round(L[2] * L[3] + base[2] * (1 - L[3]))
      ];
    }
    return base;
  }

  function isLargeText(el) {
    var cs = getComputedStyle(el);
    var size = parseFloat(cs.fontSize) || 16;
    var weight = parseInt(cs.fontWeight, 10) || 400;
    return size >= 24 || (size >= 18.66 && weight >= 700);
  }

  /* ------------------------------------------------------------------ */
  /* Findings                                                            */
  /* ------------------------------------------------------------------ */

  var findings = [];
  var fixed = [];

  function add(pack, rule, severity, message, el, suggestion) {
    findings.push({
      pack: pack,
      rule: rule,
      severity: severity,
      message: message,
      selector: el ? selectorFor(el) : '',
      suggestion: suggestion || '',
      el: el || null
    });
  }

  function logFixed(kind, message, el) {
    fixed.push({ kind: kind, message: message, selector: el ? selectorFor(el) : '' });
  }

  function readableSheets() {
    var out = [];
    var sheets = document.styleSheets;
    for (var i = 0; i < sheets.length; i++) {
      try {
        var rules = sheets[i].cssRules;
        if (rules) out.push({ href: sheets[i].href || '(inline)', rules: rules });
      } catch (e) {
        /* Cross-origin stylesheet \u2014 unreadable, skip silently. */
      }
    }
    return out;
  }

  function sheetText(rules) {
    var text = '';
    for (var i = 0; i < rules.length; i++) {
      try { text += rules[i].cssText + '\n'; } catch (e) { /* ignore */ }
    }
    return text;
  }

  /* Is this node part of content the guard itself generated? The badge,
   * panel and style tag are the guard's own UI; elements marked
   * data-pg-skip are the page's own renderings of a guard report (e.g.
   * a demo page dumping the report JSON). Text packs must skip all of
   * it, or the guard ends up reporting its own previous output. */
  function isGuardGenerated(node) {
    var n = node;
    while (n && n.nodeType === 1) {
      if (n.hasAttribute && n.hasAttribute('data-pg-skip')) return true;
      if (n.classList && (n.classList.contains('pg-panel') || n.classList.contains('pg-badge'))) return true;
      if (n.id === 'page-guard-style') return true;
      n = n.parentNode;
    }
    return false;
  }

  var PERSIAN_RE = /[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\ufb50-\ufdff\ufe70-\ufe7f]/;
  function pageHasPersian() {
    if (!document.body) return false;
    /* Text nodes only - script/style/noscript/template text must not
     * count as page content, and neither must the guard's own output. */
    var found = false;
    forEachTextNode(document.body, function (node) {
      if (found) return;
      var p = node.parentNode;
      if (p && /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(p.tagName)) return;
      if (isGuardGenerated(p)) return;
      if (PERSIAN_RE.test(node.textContent || '')) found = true;
    });
    return found;
  }

  /* Rendered text of an element, excluding script/style/noscript/template
   * subtrees. Falls back to textContent when innerText is unavailable. */
  function visibleText(el) {
    try {
      if (typeof el.innerText === 'string') return el.innerText;
    } catch (e) { /* ignore */ }
    var clone = el.cloneNode(true);
    var bad = clone.querySelectorAll('script, style, noscript, template');
    for (var i = 0; i < bad.length; i++) {
      if (bad[i].parentNode) bad[i].parentNode.removeChild(bad[i]);
    }
    return clone.textContent || '';
  }

  function sameOrigin(url) {
    try {
      return new URL(url, location.href).origin === location.origin;
    } catch (e) {
      return false;
    }
  }

  function hostOf(url) {
    try { return new URL(url, location.href).hostname; } catch (e) { return ''; }
  }

  /* ------------------------------------------------------------------ */
  /* Auto-fix (safe only \u2014 everything is logged and reversible by reload) */
  /* ------------------------------------------------------------------ */

  function autoFix() {
    if (!config.autofix) return;
    // 1. Images missing alt get one from the filename.
    $$('img').forEach(function (img) {
      var alt = attr(img, 'alt');
      if (alt === null) {
        var src = attr(img, 'src') || '';
        if (src && src.slice(0, 5) !== 'data:') {
          var text = humanizeFilename(src);
          img.setAttribute('alt', text);
          logFixed('alt', 'Added alt="' + text + '" from the image filename.', img);
        }
      }
    });
    // 2. External target=_blank links get rel="noopener".
    $$('a[target="_blank"]').forEach(function (a) {
      var href = attr(a, 'href') || '';
      if (href && !sameOrigin(href)) {
        var rel = (attr(a, 'rel') || '').split(/\s+/).filter(Boolean);
        if (rel.indexOf('noopener') === -1) {
          rel.push('noopener');
          a.setAttribute('rel', rel.join(' '));
          logFixed('noopener', 'Added rel="noopener" to an external link opening in a new tab.', a);
        }
      }
    });
    // 3. Below-fold images get loading="lazy".
    $$('img').forEach(function (img) {
      if (!attr(img, 'loading')) {
        try {
          if (img.getBoundingClientRect().top > window.innerHeight) {
            img.setAttribute('loading', 'lazy');
            logFixed('lazy', 'Added loading="lazy" to a below-fold image.', img);
          }
        } catch (e) { /* ignore */ }
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Check packs \u2014 every rule returns findings; nothing here mutates     */
  /* the page except the documented auto-fixes and the badge/panel UI.   */
  /* ------------------------------------------------------------------ */

  var PACK_ORDER = ['a11y', 'seo', 'perf', 'links', 'fa', 'security', 'mobile',
    'privacy', 'html', 'errors', 'media', 'pwa', 'schema', 'aria', 'motion',
    'focus', 'tables', 'forms', 'consent'];

  var PACK_LABELS = {
    a11y: 'Accessibility', seo: 'SEO', perf: 'Performance', links: 'Links',
    fa: 'Persian / RTL', security: 'Security', mobile: 'Mobile',
    privacy: 'Privacy', html: 'HTML structure', errors: 'Page errors',
    media: 'Media', pwa: 'PWA / Meta', schema: 'Structured data',
    aria: 'ARIA', motion: 'Motion', focus: 'Focus', tables: 'Tables',
    forms: 'Forms', consent: 'Consent'
  };

  /* Persian pack names for the bilingual panel (English first, Persian
   * second). Finding messages themselves stay in English. */
  var PACK_LABELS_FA = {
    a11y: '\u062f\u0633\u062a\u0631\u0633\u200c\u067e\u0630\u06cc\u0631\u06cc', seo: '\u0633\u0626\u0648', perf: '\u0639\u0645\u0644\u06a9\u0631\u062f', links: '\u067e\u06cc\u0648\u0646\u062f\u0647\u0627',
    fa: '\u0641\u0627\u0631\u0633\u06cc / \u0631\u0627\u0633\u062a\u200c\u0628\u0647\u200c\u0686\u067e', security: '\u0627\u0645\u0646\u06cc\u062a', mobile: '\u0645\u0648\u0628\u0627\u06cc\u0644',
    privacy: '\u062d\u0631\u06cc\u0645 \u062e\u0635\u0648\u0635\u06cc', html: '\u0633\u0627\u062e\u062a\u0627\u0631 HTML', errors: '\u062e\u0637\u0627\u0647\u0627\u06cc \u0635\u0641\u062d\u0647',
    media: '\u0631\u0633\u0627\u0646\u0647', pwa: 'PWA / \u0645\u062a\u0627', schema: '\u062f\u0627\u062f\u0647\u200c\u0647\u0627\u06cc \u0633\u0627\u062e\u062a\u200c\u06cc\u0627\u0641\u062a\u0647',
    aria: '\u0622\u0631\u06cc\u0627', motion: '\u062d\u0631\u06a9\u062a', focus: '\u0641\u0648\u06a9\u0648\u0633', tables: '\u062c\u062f\u0648\u0644\u200c\u0647\u0627',
    forms: '\u0641\u0631\u0645\u200c\u0647\u0627', consent: '\u0631\u0636\u0627\u06cc\u062a'
  };

  /* Known ARIA roles (WAI-ARIA 1.2). */
  var KNOWN_ROLES = ('alert alertdialog application article banner button cell checkbox ' +
    'columnheader combobox complementary contentinfo definition dialog directory document ' +
    'feed figure form generic grid gridcell group heading img link list listbox listitem log ' +
    'main marquee math menu menubar menuitem menuitemcheckbox menuitemradio navigation none ' +
    'note option paragraph presentation progressbar radio radiogroup region row rowgroup ' +
    'rowheader scrollbar search searchbox separator slider spinbutton status switch tab table ' +
    'tablist tabpanel term textbox timer toolbar tooltip tree treegrid treeitem').split(' ');

  var PACKS = {};

  /* 1. Accessibility */
  PACKS.a11y = function () {
    // Images without alt (after auto-fix, only data: images or empty src remain).
    $$('img').forEach(function (img) {
      if (attr(img, 'alt') === null) {
        add('a11y', 'img-alt', 'error', 'Image has no alt text.', img,
          'Add a short alt attribute describing the image.');
      }
    });
    // Text contrast below WCAG AA (4.5 normal, 3.0 large text).
    var textEls = $$('p, li, td, th, span, a, button, h1, h2, h3, h4, h5, h6, label, div');
    var checked = 0;
    var unknownBg = 0;
    var unknownBgFirst = null;
    textEls.forEach(function (el) {
      if (checked >= 250) return;
      var hasDirectText = false;
      for (var i = 0; i < el.childNodes.length; i++) {
        if (el.childNodes[i].nodeType === 3 && el.childNodes[i].textContent.trim()) {
          hasDirectText = true;
          break;
        }
      }
      if (!hasDirectText || !isVisible(el)) return;
      checked++;
      var cs = getComputedStyle(el);
      var fg = parseColor(cs.color);
      if (!fg || fg[3] === 0) return;
      var need = isLargeText(el) ? 3 : 4.5;
      var bg = effectiveBackground(el);
      if (bg.unknown) {
        /* Gradient / image behind the text: the real background cannot be
         * measured from computed styles, so never call it a failure. */
        unknownBg++;
        if (!unknownBgFirst) unknownBgFirst = el;
        return;
      }
      if (bg.stops) {
        /* Gradient: the text sits somewhere on it. Only pass when the
         * contrast is good against EVERY stop; otherwise unknowable. */
        var worst = Infinity;
        bg.stops.forEach(function (s) {
          var r = contrastRatio([fg[0], fg[1], fg[2]], [s[0], s[1], s[2]]);
          if (r < worst) worst = r;
        });
        if (worst < need) {
          unknownBg++;
          if (!unknownBgFirst) unknownBgFirst = el;
        }
        return;
      }
      var ratio = contrastRatio([fg[0], fg[1], fg[2]], bg.color);
      if (ratio < need) {
        add('a11y', 'contrast', 'error',
          'Text contrast ' + ratio.toFixed(2) + ':1 is below WCAG AA (' + need + ':1).', el,
          'Darken the text or lighten the background until the ratio reaches ' + need + ':1.');
      }
    });
    if (unknownBg > 0) {
      add('a11y', 'contrast-unknown', 'info',
        unknownBg + ' text element(s) sit on a gradient or image background; contrast could not be checked automatically.',
        unknownBgFirst, 'Check those spots by eye: the text must stay readable on every part of the background.');
    }
    // Buttons / links without an accessible name.
    $$('button, a, [role="button"]').forEach(function (el) {
      if (!isVisible(el)) return;
      var name = (attr(el, 'aria-label') || '').trim() ||
        (el.textContent || '').trim() ||
        (attr(el, 'title') || '').trim();
      if (!name) {
        var img = el.querySelector('img');
        if (img && (attr(img, 'alt') || '').trim()) return;
        add('a11y', 'no-name', 'error',
          (el.tagName.toLowerCase() === 'a' ? 'Link' : 'Button') + ' has no accessible name.', el,
          'Give it visible text, an aria-label, or a title.');
      }
    });
    // Form fields without a label.
    $$('input, select, textarea').forEach(function (el) {
      if (el.type === 'hidden' || el.type === 'submit' || el.type === 'button') return;
      var id = el.id;
      var labelled = (attr(el, 'aria-label') || '').trim() ||
        (attr(el, 'aria-labelledby') || '').trim() ||
        (id && document.querySelector('label[for="' + CSS.escape(id) + '"]')) ||
        (el.closest && el.closest('label'));
      if (!labelled) {
        add('a11y', 'no-label', 'warning',
          'Form field "' + (el.name || el.type || el.tagName.toLowerCase()) + '" has no label.', el,
          'Add a <label for="...">, wrap it in a <label>, or use aria-label.');
      }
    });
    // Heading order jumps (H1 -> H4 and the like).
    var prev = 0;
    $$('h1, h2, h3, h4, h5, h6').forEach(function (h) {
      var level = parseInt(h.tagName.charAt(1), 10);
      if (prev && level > prev + 1) {
        add('a11y', 'heading-order', 'warning',
          'Heading jumps from H' + prev + ' to H' + level + ' \u2014 a level is skipped.', h,
          'Keep headings in order (H1, then H2, then H3...).');
      }
      prev = level;
    });
    // Positive tabindex breaks the natural tab order.
    $$('[tabindex]').forEach(function (el) {
      var t = parseInt(attr(el, 'tabindex'), 10);
      if (t > 0) {
        add('a11y', 'positive-tabindex', 'warning',
          'Positive tabindex="' + t + '" breaks the natural keyboard order.', el,
          'Use tabindex="0" (or none) and let the DOM order decide.');
      }
    });
    // Click handlers on elements that cannot receive keyboard focus.
    $$('[onclick]').forEach(function (el) {
      var tag = el.tagName.toLowerCase();
      var focusable = tag === 'a' || tag === 'button' || tag === 'input' ||
        tag === 'select' || tag === 'textarea' || el.hasAttribute('tabindex') ||
        el.isContentEditable;
      if (!focusable) {
        add('a11y', 'click-no-keyboard', 'warning',
          'Clickable element cannot be reached by keyboard.', el,
          'Use a <button> or add tabindex="0" plus a keydown handler.');
      }
    });
    // Missing lang on <html>.
    if (!(document.documentElement.lang || '').trim()) {
      add('a11y', 'no-lang', 'warning', '<html> has no lang attribute.', document.documentElement,
        'Set lang="en" (or the page language) so screen readers pronounce text correctly.');
    }
  };

  /* 2. SEO */
  PACKS.seo = function () {
    var title = document.title || '';
    if (!title.trim()) {
      add('seo', 'title-missing', 'error', 'Page has no <title>.', document.head,
        'Add a <title> of about 50\u201360 characters.');
    } else if (title.length > 60) {
      add('seo', 'title-long', 'warning',
        'Title is ' + title.length + ' characters \u2014 search results cut it off around 60.', document.head,
        'Shorten the <title> to under 60 characters.');
    }
    var desc = $('meta[name="description"]');
    if (!desc || !(attr(desc, 'content') || '').trim()) {
      add('seo', 'no-description', 'warning', 'No meta description.', document.head,
        'Add <meta name="description" content="..."> (~150 characters).');
    }
    var h1s = $$('h1').length;
    if (h1s === 0) {
      add('seo', 'no-h1', 'warning', 'Page has no H1 heading.', document.body,
        'Add one H1 that states the page topic.');
    } else if (h1s > 1) {
      add('seo', 'many-h1', 'warning', 'Page has ' + h1s + ' H1 headings (one is expected).', document.body,
        'Keep a single H1; use H2/H3 for the rest.');
    }
    if (!$('meta[property="og:title"]') && !$('meta[property="og:image"]')) {
      add('seo', 'no-og', 'info', 'No Open Graph tags (link previews will be plain).', document.head,
        'Add og:title, og:description and og:image.');
    }
    if (!$('meta[name="twitter:card"]')) {
      add('seo', 'no-twitter-card', 'info', 'No Twitter Card tag.', document.head,
        'Add <meta name="twitter:card" content="summary_large_image">.');
    }
    if (!$('link[rel="canonical"]')) {
      add('seo', 'no-canonical', 'info', 'No canonical link.', document.head,
        'Add <link rel="canonical" href="..."> with the page URL.');
    }
  };

  /* 3. Performance */
  PACKS.perf = function () {
    var oversized = 0;
    $$('img').forEach(function (img) {
      if (oversized >= 10) return;
      var nw = img.naturalWidth, dw = img.clientWidth;
      if (nw >= 200 && dw > 0 && nw > dw * 1.5) {
        oversized++;
        add('perf', 'oversized-image', 'warning',
          'Image is ' + nw + 'px wide but displayed at ' + dw + 'px \u2014 ' +
          Math.round(nw / dw * 10) / 10 + 'x larger than needed.', img,
          'Serve a resized image (or srcset) closer to the displayed size.');
      }
    });
    $$('head script[src]').forEach(function (s) {
      if (!s.hasAttribute('async') && !s.hasAttribute('defer')) {
        add('perf', 'blocking-script', 'warning',
          'Render-blocking script in <head>: ' + (attr(s, 'src') || '').slice(0, 80), s,
          'Add async or defer, or move it to the end of <body>.');
      }
    });
    $$('head link[rel="stylesheet"]').forEach(function (l) {
      var media = (attr(l, 'media') || 'all').toLowerCase();
      if (media !== 'print') {
        add('perf', 'blocking-css', 'info',
          'Stylesheet blocks first paint: ' + (attr(l, 'href') || '').slice(0, 80), l,
          'Consider inlining critical CSS or preloading the file.');
      }
    });
    readableSheets().forEach(function (sheet) {
      for (var i = 0; i < sheet.rules.length; i++) {
        var r = sheet.rules[i];
        try {
          if (r.type === 5 && r.style && !r.style.fontDisplay) {
            add('perf', 'font-display', 'warning',
              '@font-face "' + (r.style.fontFamily || '') + '" has no font-display (text may stay invisible while the font loads).',
              document.head, 'Add font-display: swap to the @font-face rule.');
          }
        } catch (e) { /* ignore */ }
      }
    });
    $$('img').forEach(function (img) {
      if (!attr(img, 'loading')) {
        try {
          if (img.getBoundingClientRect().top <= window.innerHeight) return;
        } catch (e) { return; }
        add('perf', 'no-lazy', 'info', 'Below-fold image has no loading="lazy".', img,
          'Add loading="lazy" so it loads only when scrolled to.');
      }
    });
  };

  /* 4. Links \u2014 sync part (broken images, bad anchors); async fetch part below. */
  PACKS.links = function () {
    $$('img').forEach(function (img) {
      if (img.complete && img.naturalWidth === 0 && attr(img, 'src')) {
        add('links', 'broken-image', 'error', 'Image failed to load: ' + (attr(img, 'src') || '').slice(0, 100), img,
          'Fix the image URL or remove the <img>.');
      }
    });
    $$('a[href^="#"]').forEach(function (a) {
      var href = attr(a, 'href');
      if (href && href.length > 1 && !document.getElementById(href.slice(1))) {
        add('links', 'broken-anchor', 'warning', 'Anchor link points to missing id "' + href + '".', a,
          'Fix the href or add the missing id to the page.');
      }
    });
  };

  /* 4b. Links - async dead-link check. Same-origin links are fetched;
   * cross-origin failures are NEVER reported as dead links: they become
   * an info finding with status 'unverifiable'. Capped at 200 links and
   * 60s total, so link-heavy pages still get a prompt report. */
  var LINK_MAX = 200;
  var LINK_BUDGET_MS = 60000;
  var deadLinkUrls = {};

  /* Does the page's own <meta> CSP block fetch() to this origin? A
   * response-header CSP cannot be read from a page at all, so this only
   * catches the meta form; the generic no-status downgrade in the catch
   * handler below covers the header form too. */
  function pageCspBlocksConnect() {
    var metas = document.querySelectorAll('meta[http-equiv]');
    for (var i = 0; i < metas.length; i++) {
      var m = metas[i];
      if ((attr(m, 'http-equiv') || '').toLowerCase() !== 'content-security-policy') continue;
      var content = attr(m, 'content') || '';
      var dir = /(?:^|;)\s*connect-src\s+([^;]*)/i.exec(content) ||
                /(?:^|;)\s*default-src\s+([^;]*)/i.exec(content);
      if (!dir) return false;
      var srcs = dir[1].trim().split(/\s+/);
      if (srcs.indexOf("'none'") !== -1) return true;
      if (srcs.indexOf("'self'") === -1 && srcs.indexOf('*') === -1 &&
          srcs.indexOf(location.origin) === -1) return true;
      return false;
    }
    return false;
  }

  function checkLinksAsync() {
    var anchors = $$('a[href]').filter(function (a) {
      var href = attr(a, 'href') || '';
      if (!href || href.charAt(0) === '#' || href.indexOf('javascript:') === 0 ||
          href.indexOf('mailto:') === 0 || href.indexOf('tel:') === 0) return false;
      return true;
    });
    var queue = anchors.slice();
    var linkStart = Date.now();
    var linksChecked = 0;
    var linkCapHit = false;
    var workers = [];

    /* One fetch attempt with its own 5s timeout. */
    function fetchOnce(url, method) {
      var ctrl, timer;
      try {
        ctrl = new AbortController();
        timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 5000);
      } catch (e) { /* old browser: no timeout */ }
      return fetch(url, { method: method, signal: ctrl ? ctrl.signal : undefined }).then(
        function (res) { if (timer) clearTimeout(timer); return res; },
        function (err) { if (timer) clearTimeout(timer); throw err; }
      );
    }

    function flagDead(url, href, a, status) {
      deadLinkUrls[url] = true;
      add('links', 'dead-link', 'error',
        'Link returns HTTP ' + status + ': ' + href.slice(0, 100), a,
        'Fix or remove the link.');
    }

    function worker() {
      function next() {
        if (linkCapHit) return Promise.resolve();
        if (linksChecked >= LINK_MAX || Date.now() - linkStart > LINK_BUDGET_MS) {
          linkCapHit = true;
          queue.length = 0;
          add('links', 'link-cap', 'info',
            'Link checking stopped after ' + linksChecked + ' of ' + anchors.length +
            ' links (cap: ' + LINK_MAX + ' links / ' + Math.round(LINK_BUDGET_MS / 1000) +
            's) - the rest were not checked.',
            null, 'Re-run the scan on a smaller page, or check the remaining links by hand.');
          return Promise.resolve();
        }
        var a = queue.shift();
        if (!a) return Promise.resolve();
        linksChecked++;
        var href = attr(a, 'href');
        var url;
        try { url = new URL(href, document.baseURI); } catch (e) { return next(); }
        return fetchOnce(url.href, 'HEAD').then(function (res) {
          if (res.status >= 400 && (res.status === 405 || res.status === 403 || res.status === 429)) {
            /* Some servers refuse HEAD (or rate-limit it) - retry with GET
             * before calling the link dead. */
            return fetchOnce(url.href, 'GET').then(function (res2) {
              if (res2.status >= 400) flagDead(url.href, href, a, res2.status);
            }, function () { flagDead(url.href, href, a, res.status); });
          }
          if (res.status >= 400) flagDead(url.href, href, a, res.status);
        }).catch(function (err) {
          if (url.origin === location.origin) {
            if (err && err.name === 'AbortError') {
              add('links', 'link-timeout', 'warning',
                'Link check timed out (5s): ' + href.slice(0, 100), a,
                'Check the link by hand - the server may just be slow.');
            } else if (pageCspBlocksConnect()) {
              /* The page's own CSP blocks fetch() - the link may be
               * perfectly healthy; the guard simply cannot check it. */
              findings.push({
                pack: 'links', rule: 'link-unverifiable', severity: 'info',
                message: 'Same-origin link could not be verified - the page CSP blocks fetch(): ' + href.slice(0, 100),
                selector: selectorFor(a), suggestion: 'Open it by hand if it matters.',
                status: 'unverifiable', el: a
              });
            } else {
              /* Any other fetch failure has NO HTTP status (DNS, offline,
               * a header CSP, a refused connection): the guard cannot tell
               * a dead link from a blocked request, so it reports "could
               * not verify" (info) instead of guessing "unreachable".
               * A genuinely dead link still returns an HTTP error and is
               * flagged as dead by the status path above. */
              findings.push({
                pack: 'links', rule: 'link-unverifiable', severity: 'info',
                message: 'Same-origin link could not be verified (fetch failed without an HTTP status): ' + href.slice(0, 100),
                selector: selectorFor(a), suggestion: 'Open it by hand if it matters.',
                status: 'unverifiable', el: a
              });
            }
          } else {
            /* Cross-origin: ANY failure (CORS, timeout, DNS) only means the
             * link cannot be verified from a page - never call it dead. */
            findings.push({
              pack: 'links', rule: 'link-unverifiable', severity: 'info',
              message: 'Cross-origin link could not be verified (CORS): ' + href.slice(0, 100),
              selector: selectorFor(a), suggestion: 'Open it by hand if it matters.',
              status: 'unverifiable', el: a
            });
          }
        }).then(next);
      }
      return next();
    }
    for (var i = 0; i < 4; i++) workers.push(worker());
    return Promise.all(workers);
  }

  /* 5. Persian / RTL */
  PACKS.fa = function () {
    if (!pageHasPersian()) return;
    if (!(document.documentElement.dir || '').trim()) {
      add('fa', 'no-dir', 'warning',
        'Page contains Persian/Arabic text but <html> has no dir attribute.', document.documentElement,
        'Set dir="rtl" on <html> for Persian pages.');
    }
    var mixed = 0, first = null;
    forEachTextNode(document.body, function (node) {
      var t = node.textContent || '';
      var parent = node.parentNode;
      if (parent && /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(parent.tagName)) return;
      if (isGuardGenerated(parent)) return;
      if (PERSIAN_RE.test(t) && /[0-9]/.test(t)) {
        mixed++;
        if (!first) first = node.parentNode;
      }
    });
    if (mixed > 0) {
      add('fa', 'mixed-digits', 'warning',
        mixed + ' text block(s) mix Persian text with Latin digits (use Persian digits \u06f0-\u06f9).', first,
        'Convert the digits inside Persian sentences to Persian digits.');
    }
  };

  /* 5b. Persian webfont check - async: waits for fonts to finish loading
   * (max 3s), then checks whether any declared webfont (an @font-face
   * with a url() source) that is actually loaded covers Persian text.
   * System fallback alone does not count. */
  function webfontFamilies() {
    var fams = [];
    readableSheets().forEach(function (sheet) {
      for (var i = 0; i < sheet.rules.length; i++) {
        var r = sheet.rules[i];
        try {
          if (r.type === 5 && r.style && /url\(/i.test(r.style.src || '')) {
            var fam = (r.style.fontFamily || '').replace(/['"]/g, '').trim();
            if (fam && fams.indexOf(fam) === -1) fams.push(fam);
          }
        } catch (e) { /* ignore */ }
      }
    });
    return fams;
  }

  function checkFontsAsync() {
    if (!pageHasPersian()) return Promise.resolve();
    var timeout = new Promise(function (resolve) { setTimeout(resolve, 3000); });
    var ready = Promise.resolve();
    try {
      if (document.fonts && document.fonts.ready) {
        ready = document.fonts.ready.catch(function () {});
      }
    } catch (e) { /* ignore */ }
    return Promise.race([ready, timeout]).then(function () {
      var covered = false;
      var fams = webfontFamilies();
      var probe = String.fromCharCode(0x627); /* Arabic letter alef */
      try {
        fams.forEach(function (fam) {
          if (covered) return;
          try {
            if (document.fonts && document.fonts.check('16px "' + fam + '"', probe)) covered = true;
          } catch (e) { /* check() unavailable - fall through */ }
        });
      } catch (e) { /* ignore */ }
      if (!covered) {
        add('fa', 'no-webfont', 'info',
          'Persian text is present but no loaded webfont covers it (system fallback is used).', document.body,
          'Load a Persian webfont (e.g. Vazirmatn) for consistent rendering.');
      }
    });
  }

  /* 6. Security */
  PACKS.security = function () {
    var isHttps = location.protocol === 'https:';
    ['img', 'script', 'link', 'iframe', 'video', 'audio', 'source', 'embed', 'track'].forEach(function (tag) {
      $$(tag).forEach(function (el) {
        var src = attr(el, 'src') || attr(el, 'href') || '';
        if (isHttps && src.slice(0, 5) === 'http:') {
          add('security', 'mixed-content', 'error',
            'Mixed content: ' + tag + ' loads over http: on an https: page.', el,
            'Change the URL to https: (or a protocol-relative URL).');
        }
      });
    });
    $$('a[target="_blank"]').forEach(function (a) {
      var href = attr(a, 'href') || '';
      if (href && !sameOrigin(href)) {
        var rel = (attr(a, 'rel') || '').split(/\s+/).filter(Boolean);
        if (rel.indexOf('noopener') === -1) {
          add('security', 'no-noopener', 'warning',
            'External link opens in a new tab without rel="noopener".', a,
            'Add rel="noopener" (prevents the new page from controlling this one).');
        }
      }
    });
    $$('form[action]').forEach(function (f) {
      var action = attr(f, 'action') || '';
      if (action.slice(0, 5) === 'http:') {
        add('security', 'http-form', isHttps ? 'error' : 'warning',
          'Form submits over plain http: \u2014 data can be read on the way.', f,
          'Change the form action to https:.');
      }
    });
  };

  /* 7. Mobile */
  PACKS.mobile = function () {
    var vp = $('meta[name="viewport"]');
    if (!vp || !(attr(vp, 'content') || '').trim()) {
      add('mobile', 'no-viewport', 'error', 'No viewport meta tag \u2014 phones render the desktop layout.', document.head,
        'Add <meta name="viewport" content="width=device-width, initial-scale=1">.');
    }
    var small = 0;
    $$('a, button, input, select, textarea, [role="button"], [onclick]').forEach(function (el) {
      if (small >= 10) return;
      if (!isVisible(el)) return;
      /* WCAG 2.2 excepts inline targets (e.g. links inside a sentence). */
      if (getComputedStyle(el).display === 'inline') return;
      var r = el.getBoundingClientRect();
      if ((r.width > 0 && r.width < 24) || (r.height > 0 && r.height < 24)) {
        small++;
        add('mobile', 'small-tap-target', 'warning',
          'Tap target is ' + Math.round(r.width) + '\u00d7' + Math.round(r.height) + 'px (smaller than a fingertip, 24px).', el,
          'Make interactive elements at least 24\u00d724px.');
      }
    });
    try {
      if (document.documentElement.scrollWidth > window.innerWidth + 1) {
        var offenders = [];
        $$('body *').forEach(function (el) {
          if (offenders.length >= 5) return;
          try {
            if (el.getBoundingClientRect().right > window.innerWidth + 1) offenders.push(el);
          } catch (e) { /* ignore */ }
        });
        add('mobile', 'h-overflow', 'error',
          'Page is wider than the screen (' + document.documentElement.scrollWidth + 'px vs ' +
          window.innerWidth + 'px) \u2014 horizontal scrolling on phones.', document.body,
          'Find the overflowing element(s) below and constrain their width.');
        offenders.forEach(function (el) {
          add('mobile', 'h-overflow-el', 'warning',
            'Element sticks out past the right edge.', el,
            'Give it max-width: 100% or move it inside a scrolling container.');
        });
      }
    } catch (e) { /* ignore */ }
    var tiny = 0;
    $$('p, li, td, th, span, a, button, label, h1, h2, h3, h4, h5, h6').forEach(function (el) {
      if (tiny >= 5) return;
      if (!isVisible(el) || !hasText(el)) return;
      var size = parseFloat(getComputedStyle(el).fontSize) || 16;
      if (size < 12) {
        tiny++;
        add('mobile', 'tiny-text', 'warning',
          'Text is ' + size + 'px \u2014 hard to read on a phone.', el,
          'Use at least 12px for body text (16px is the comfortable default).');
      }
    });
  };

  /* 8. Privacy \u2014 report-only. Cookie contents cannot be inspected
   * from a page, so this pack only counts third-party hosts. */
  PACKS.privacy = function () {
    var hosts = {};
    ['script', 'img', 'iframe', 'link', 'video', 'audio', 'source'].forEach(function (tag) {
      $$(tag).forEach(function (el) {
        var url = attr(el, 'src') || attr(el, 'href') || '';
        var host = hostOf(url);
        if (host && host !== location.hostname) {
          hosts[host] = (hosts[host] || 0) + 1;
        }
      });
    });
    var names = Object.keys(hosts).slice(0, 10);
    names.forEach(function (host) {
      add('privacy', 'third-party-host', 'info',
        'Third-party host "' + host + '" loads ' + hosts[host] + ' resource(s) on this page.', document.head,
        'Keep only the third parties the page really needs. (Cookie contents cannot be inspected from a page.)');
    });
  };

  /* 9. HTML structure. Note: unclosed tags CANNOT be detected from a
   * page \u2014 the browser parser auto-closes them before JS ever sees the
   * DOM. That is a parser limitation, not a missing feature. */
  PACKS.html = function () {
    if (document.doctype === null) {
      add('html', 'no-doctype', 'error', 'Page has no <!DOCTYPE> \u2014 browsers fall back to quirks mode.', document,
        'Start the document with <!DOCTYPE html>.');
    }
    var seen = {};
    $$('[id]').forEach(function (el) {
      var id = el.id;
      seen[id] = (seen[id] || 0) + 1;
    });
    Object.keys(seen).forEach(function (id) {
      if (seen[id] > 1) {
        var first = document.getElementById(id);
        add('html', 'duplicate-id', 'error',
          'id="' + id + '" appears ' + seen[id] + ' times (ids must be unique).', first,
          'Rename the duplicates \u2014 duplicate ids break anchors, labels and scripts.');
      }
    });
  };

  /* 10. Page errors \u2014 hooks are installed when this script loads so
   * errors from the very start of the page are caught; the buffer is
   * read when a scan finishes. */
  var errorBuffer = [];
  var resourceErrors = [];
  var seenRes = {}; /* resource URLs already recorded, by name */
  var hooksInstalled = false;
  var prevOnError = null;
  var origConsoleError = null;

  function installErrorHooks() {
    if (hooksInstalled) return;
    hooksInstalled = true;
    try {
      prevOnError = window.onerror;
      window.onerror = function (msg, src, line) {
        errorBuffer.push({ message: String(msg), source: src || '', line: line || 0 });
        if (typeof prevOnError === 'function') {
          try { return prevOnError.apply(window, arguments); } catch (e) { /* ignore */ }
        }
        return false;
      };
    } catch (e) { /* ignore */ }
    try {
      origConsoleError = console.error;
      console.error = function () {
        var args = Array.prototype.slice.call(arguments);
        errorBuffer.push({ message: 'console.error: ' + args.map(function (a) {
          try { return typeof a === 'string' ? a : JSON.stringify(a); } catch (e) { return String(a); }
        }).join(' '), source: '', line: 0 });
        return origConsoleError.apply(console, args);
      };
    } catch (e) { /* ignore */ }
    try {
      var obs = new PerformanceObserver(function (list) {
        list.getEntries().forEach(function (entry) {
          try {
            if (entry.responseStatus >= 400 && !seenRes[entry.name]) {
              seenRes[entry.name] = true;
              resourceErrors.push({ name: entry.name, status: entry.responseStatus,
                type: entry.initiatorType || '' });
            }
          } catch (e) { /* responseStatus may be unavailable */ }
        });
      });
      obs.observe({ type: 'resource', buffered: true });
    } catch (e) { /* PerformanceObserver unavailable */ }
  }

  /* Merge the resource-timing entries recorded so far into the error
   * buffer. PerformanceObserver callbacks are async, so whether a
   * failed entry (e.g. the favicon 404) has been delivered when the
   * errors pack runs is timing-dependent; reading the timeline
   * synchronously at scan start AND at errors-pack time gives the
   * same set on every load. */
  function snapshotResources() {
    var entries = null;
    try {
      if (performance && performance.getEntriesByType) {
        entries = performance.getEntriesByType('resource');
      }
    } catch (e) { /* ignore */ }
    if (!entries) return;
    for (var i = 0; i < entries.length; i++) {
      try {
        var entry = entries[i];
        if (entry.responseStatus >= 400 && !seenRes[entry.name]) {
          seenRes[entry.name] = true;
          resourceErrors.push({ name: entry.name, status: entry.responseStatus,
            type: entry.initiatorType || '' });
        }
      } catch (e) { /* responseStatus may be unavailable */ }
    }
  }

  PACKS.errors = function () {
    snapshotResources();
    errorBuffer.forEach(function (err) {
      add('errors', 'js-error', 'error',
        'JavaScript error: ' + err.message.slice(0, 200), document.body,
        'Open the page in devtools and fix the error at ' + (err.source || 'unknown source') + '.');
    });
    resourceErrors.forEach(function (res) {
      if (res.type === 'img') return; /* broken images are reported by the links pack */
      if (deadLinkUrls[res.name]) return; /* already reported as a dead link */
      if (isReportingUrl(res.name)) return; /* the guard's own reporting traffic, not a page bug */
      add('errors', 'failed-resource', 'error',
        'Resource failed with HTTP ' + res.status + ': ' + res.name.slice(0, 120), document.body,
        'Fix or remove the failing resource URL.');
    });
  };

  /* Is this URL one of the guard's own reporting requests? A failed
   * report POST (or check-GET) must not be reported as a page error \u2014
   * that would make the guard report its own reporting traffic to the
   * same failing endpoint, forever. Matches the reporting endpoint by
   * origin + pathname (query strings differ per check). */
  function isReportingUrl(name) {
    if (!config.reportUrl || !name) return false;
    try {
      var ru = new URL(String(config.reportUrl), location.href);
      var base = ru.origin + ru.pathname;
      return name.indexOf(base) === 0;
    } catch (e) {
      return false;
    }
  }

  /* 11. Media */
  PACKS.media = function () {
    $$('video, audio').forEach(function (m) {
      var tag = m.tagName.toLowerCase();
      if (m.hasAttribute('autoplay') && !m.muted) {
        add('media', 'autoplay-unmuted', 'warning',
          '<' + tag + '> autoplays with sound.', m,
          'Add muted, or remove autoplay \u2014 surprise sound is hostile.');
      }
      if (tag === 'video') {
        var hasCaptions = false;
        $$('track', m).forEach(function (t) {
          if ((attr(t, 'kind') || '').toLowerCase() === 'captions') hasCaptions = true;
        });
        if (!hasCaptions) {
          add('media', 'no-captions', 'warning', '<video> has no captions track.', m,
            'Add <track kind="captions" src="..."> for deaf users.');
        }
      }
      if (!m.hasAttribute('controls')) {
        add('media', 'no-controls', 'info',
          '<' + tag + '> has no controls \u2014 the user cannot pause it.', m,
          'Add the controls attribute.');
      }
    });
  };

  /* 12. PWA / Meta */
  PACKS.pwa = function () {
    if (!$('link[rel~="icon"]')) {
      add('pwa', 'no-favicon', 'info', 'No favicon link (browsers request /favicon.ico anyway).', document.head,
        'Add <link rel="icon" href="/favicon.ico">.');
    }
    if (!$('meta[name="theme-color"]')) {
      add('pwa', 'no-theme-color', 'info', 'No theme-color meta (browser chrome uses a default color).', document.head,
        'Add <meta name="theme-color" content="#000000">.');
    }
    if (!$('link[rel="manifest"]')) {
      add('pwa', 'no-manifest', 'info', 'No web-app manifest link (not installable as an app).', document.head,
        'Add <link rel="manifest" href="/manifest.webmanifest"> if the site is an app.');
    }
  };

  /* 13. Structured data */
  PACKS.schema = function () {
    if (!$('script[type="application/ld+json"]')) {
      add('schema', 'no-jsonld', 'info', 'No JSON-LD structured data.', document.head,
        'Add a <script type="application/ld+json"> block so search engines understand the page.');
    }
  };

  /* 14. ARIA */
  PACKS.aria = function () {
    $$('[role]').forEach(function (el) {
      var roles = (attr(el, 'role') || '').trim().split(/\s+/);
      roles.forEach(function (role) {
        if (role && KNOWN_ROLES.indexOf(role.toLowerCase()) === -1) {
          add('aria', 'unknown-role', 'error', 'Unknown ARIA role "' + role + '".', el,
            'Remove it or use a valid role \u2014 an unknown role is ignored by assistive tech.');
        }
      });
    });
    ['banner', 'main', 'contentinfo'].forEach(function (role) {
      var count = $$('[role="' + role + '"]').length;
      if (role === 'main') count += $$('main').length;
      if (count > 1) {
        add('aria', 'duplicate-landmark', 'warning',
          'Landmark "' + role + '" appears ' + count + ' times (there should be one).', document.body,
          'Keep a single ' + role + ' landmark per page.');
      }
    });
  };

  /* 15. Motion \u2014 only checks stylesheets the page lets us read;
   * cross-origin sheets are skipped silently, never reported. */
  PACKS.motion = function () {
    var text = '';
    var readable = 0;
    readableSheets().forEach(function (sheet) {
      readable++;
      text += sheetText(sheet.rules);
    });
    if (!readable) return;
    var hasMotion = /(animation|transition)\s*:/.test(text);
    var hasReduced = /@media[^{]*prefers-reduced-motion/.test(text);
    if (hasMotion && !hasReduced) {
      add('motion', 'no-reduced-motion', 'warning',
        'Page uses animations/transitions but has no prefers-reduced-motion handling.', document.body,
        'Add @media (prefers-reduced-motion: reduce) { * { animation: none; transition: none; } }.');
    }
  };

  /* 16. Focus \u2014 flags stylesheets that kill the focus outline.
   * Best-effort: only readable sheets are checked. */
  PACKS.focus = function () {
    var bad = 0;
    readableSheets().forEach(function (sheet) {
      for (var i = 0; i < sheet.rules.length; i++) {
        var r = sheet.rules[i];
        try {
          var sel = r.selectorText || '';
          var css = (r.cssText || '').toLowerCase();
          if (sel.indexOf(':focus') !== -1 && /outline\s*:\s*(none|0)(\s|;|!|$)/.test(css)) bad++;
        } catch (e) { /* ignore */ }
      }
    });
    if (bad > 0) {
      add('focus', 'outline-none', 'warning',
        bad + ' rule(s) remove the focus outline \u2014 keyboard users cannot see where they are.', document.body,
        'Keep a visible focus style, e.g. :focus-visible { outline: 2px solid currentColor; }.');
    }
  };

  /* 17. Tables */
  PACKS.tables = function () {
    $$('table').forEach(function (t) {
      if (!t.querySelector('th')) {
        add('tables', 'no-th', 'warning', '<table> has no <th> header cells.', t,
          'Use <th> for header cells (or scope attributes) so screen readers can read the table.');
      }
    });
  };

  /* Maps a field name to its correct autocomplete token (the token is
   * not always the name itself: "phone" fills with autocomplete="tel"). */
  function autocompleteToken(name) {
    if (/^(email|e-?mail)$/.test(name)) return 'email';
    if (/^(phone|tel|mobile|cell)$/.test(name)) return 'tel';
    if (/^(name|fullname|full-name)$/.test(name)) return 'name';
    if (/^address$/.test(name)) return 'street-address';
    if (/^city$/.test(name)) return 'address-level2';
    if (/^country$/.test(name)) return 'country-name';
    if (/^(postal|zip|postcode)$/.test(name)) return 'postal-code';
    return null;
  }

  /* 18. Forms */
  PACKS.forms = function () {
    $$('input').forEach(function (input) {
      var type = (attr(input, 'type') || 'text').toLowerCase();
      var hint = ((attr(input, 'name') || '') + ' ' + (attr(input, 'id') || '') + ' ' +
        (attr(input, 'placeholder') || '')).toLowerCase();
      if (type === 'text') {
        var want = null;
        if (/e-?mail|mail/.test(hint)) want = 'email';
        else if (/tel|phone|mobile|cell/.test(hint)) want = 'tel';
        else if (/url|website|site|link/.test(hint)) want = 'url';
        if (want) {
          add('forms', 'wrong-type', 'warning',
            'Text input looks like ' + want + ' but has type="text".', input,
            'Use type="' + want + '" \u2014 phones show the right keyboard.');
        }
      }
      /* Autocomplete matters for every type browsers can fill in, not
       * just text: email and tel are the most common autofill fields. */
      if (type === 'text' || type === 'email' || type === 'tel' ||
          type === 'url' || type === 'search') {
        var name = (attr(input, 'name') || '').toLowerCase();
        var token = autocompleteToken(name);
        if (token && !attr(input, 'autocomplete')) {
          add('forms', 'no-autocomplete', 'info',
            'Field "' + name + '" has no autocomplete attribute.', input,
            'Add autocomplete="' + token + '" so browsers can fill it in.');
        }
      }
    });
  };

  /* 19. Consent \u2014 heuristic only, info severity. */
  PACKS.consent = function () {
    var found = false;
    $$('button, a, div, section, dialog, aside').forEach(function (el) {
      if (found) return;
      if (isGuardGenerated(el)) return; /* the guard's own panel mentions "cookie" */
      var cls = (attr(el, 'class') || '').toLowerCase();
      var id = (el.id || '').toLowerCase();
      var text = (visibleText(el) || '').toLowerCase();
      if (/cookie|consent|\u06a9\u0648\u06a9\u06cc|\u0631\u0636\u0627\u06cc\u062a/.test(cls + ' ' + id) ||
          (/cookie|consent|\u06a9\u0648\u06a9\u06cc/.test(text) && text.length < 400 && isVisible(el))) {
        found = true;
      }
    });
    if (!found) {
      add('consent', 'no-consent-banner', 'info',
        'No cookie-consent banner found.', document.body,
        'If the site sets cookies for visitors in the EU, add a consent banner.');
    }
  };

  /* ------------------------------------------------------------------ */
  /* Score                                                               */
  /* ------------------------------------------------------------------ */

  var PENALTY = { error: 5, warning: 2, info: 0.5 };

  function computeScore(list) {
    var score = 100;
    list.forEach(function (f) { score -= PENALTY[f.severity] || 0; });
    if (score < 0) score = 0;
    return Math.round(score);
  }

  function scoreBand(score) {
    if (score >= 90) return 'good';
    if (score >= 70) return 'warn';
    return 'bad';
  }

  /* ------------------------------------------------------------------ */
  /* Admin reporting \u2014 optional, OFF unless reportUrl is set.            */
  /*                                                                    */
  /* Flow (check-then-send, so a busy site never spams the admin):      */
  /*   1. After every scan, each severity "error" finding gets a stable */
  /*      fingerprint (pack + rule + selector + message, FNV-1a hash).  */
  /*      Its sighting count in the local ledger goes up by one, once   */
  /*      per scan, however often it appears in that scan.              */
  /*   2. A fingerprint becomes a candidate only after `reportAfter`    */
  /*      sightings. Unsent candidates are sent; sent-but-muted ones    */
  /*      are still checked, so the browser notices an admin            */
  /*      re-request (the check then clears the local sentAt). Sent,    */
  /*      not-muted ones are re-checked once per TTL, so the browser    */
  /*      learns if the server later escalated them.                    */
  /*   3. Before sending, ONE tiny check-GET asks the server            */
  /*      (reportUrl?check=fp1,fp2) whether those fingerprints are      */
  /*      already known ("muted"). The answer is cached for             */
  /*      `reportCheckTtlHours`, so a busy site does at most one        */
  /*      check-GET per browser per day. A failed check means "not      */
  /*      muted" (fail open): the server still escalates after 5        */
  /*      distinct sends, so a failed check can never cause a storm.    */
  /*   4. Only non-muted candidates are POSTed, one POST per            */
  /*      fingerprint, via sendBeacon with a fetch({keepalive:true})    */
  /*      fallback. The server answers with its muted list; the client  */
  /*      stores it.                                                    */
  /*   5. The admin un-mutes a fingerprint server-side (admin.php       */
  /*      "re-request"). The next check then sees it as unmuted and     */
  /*      the cycle can repeat (the local sentAt is cleared on unmute). */
  /*                                                                    */
  /* Nothing here ever throws into the scan: every step is wrapped, and */
  /* reporting runs after the report is built, never blocking it.       */
  /* ------------------------------------------------------------------ */

  var REPORT_LEDGER_KEY = 'pageguard:reports:v1';
  var REPORT_MAX_FPS = 200; /* cap on fingerprints kept in the ledger */
  var memoryLedger = null; /* fallback when localStorage is unavailable */

  /* FNV-1a 32-bit hash -> 8 lowercase hex chars. Small, dependency-free,
   * deterministic: the same error always hashes to the same fingerprint. */
  function fnv1a(str) {
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = (h * 0x01000193) >>> 0;
    }
    var out = h.toString(16);
    while (out.length < 8) out = '0' + out;
    return out;
  }

  function fingerprintOf(f) {
    return fnv1a([f.pack, f.rule, f.selector, f.message].join('\n'));
  }

  function emptyLedger() {
    return { fps: {}, mutedCache: { at: 0, checked: [], muted: [] } };
  }

  function loadLedger() {
    try {
      var raw = global.localStorage && global.localStorage.getItem(REPORT_LEDGER_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && parsed.fps && typeof parsed.fps === 'object') {
          if (!parsed.mutedCache) parsed.mutedCache = { at: 0, checked: [], muted: [] };
          return parsed;
        }
      }
    } catch (e) { /* storage unavailable or corrupt - fall through */ }
    if (!memoryLedger) memoryLedger = emptyLedger();
    return memoryLedger;
  }

  function saveLedger(ledger) {
    pruneLedger(ledger);
    try {
      if (global.localStorage) {
        global.localStorage.setItem(REPORT_LEDGER_KEY, JSON.stringify(ledger));
      }
    } catch (e) { /* storage full/unavailable - keep the in-memory copy */ }
    memoryLedger = ledger;
  }

  /* Keep the ledger bounded: drop the least-recently-seen fingerprints
   * (never the muted ones - those are the admin's "already known" list). */
  function pruneLedger(ledger) {
    var keys = Object.keys(ledger.fps || {});
    if (keys.length <= REPORT_MAX_FPS) return;
    keys.sort(function (a, b) {
      return (ledger.fps[a].lastSeen || 0) - (ledger.fps[b].lastSeen || 0);
    });
    var drop = keys.length - REPORT_MAX_FPS;
    for (var i = 0; i < keys.length && drop > 0; i++) {
      if (ledger.fps[keys[i]].muted) continue;
      delete ledger.fps[keys[i]];
      drop--;
    }
    if (ledger.mutedCache) {
      if (ledger.mutedCache.checked) ledger.mutedCache.checked = ledger.mutedCache.checked.slice(-REPORT_MAX_FPS);
      if (ledger.mutedCache.muted) ledger.mutedCache.muted = ledger.mutedCache.muted.slice(-REPORT_MAX_FPS);
    }
  }

  /* Apply a muted list that came back for the fingerprints that were
   * asked about. Entries muted before but absent now were un-muted by
   * the admin: clear their sentAt so the cycle can repeat. */
  function applyMutedList(ledger, askedFps, mutedList) {
    var mutedSet = {};
    (mutedList || []).forEach(function (fp) { mutedSet[fp] = true; });
    var now = Date.now();
    askedFps.forEach(function (fp) {
      var e = ledger.fps[fp];
      if (!e) return;
      e.checkedAt = now; /* this fingerprint's muted status is fresh as of now */
      if (mutedSet[fp]) {
        e.muted = true;
      } else if (e.muted) {
        e.muted = false;
        e.sentAt = null; /* admin re-requested: this browser may report it again */
      }
    });
    var cache = ledger.mutedCache;
    var checked = (cache.checked || []).slice();
    var muted = (cache.muted || []).filter(function (fp) { return askedFps.indexOf(fp) === -1; });
    askedFps.forEach(function (fp) {
      if (checked.indexOf(fp) === -1) checked.push(fp);
      if (mutedSet[fp] && muted.indexOf(fp) === -1) muted.push(fp);
    });
    ledger.mutedCache = { at: now, checked: checked, muted: muted };
  }

  function reportEndpoint() {
    if (!config.reportUrl) return null;
    try {
      return new URL(String(config.reportUrl), location.href);
    } catch (e) {
      return null; /* invalid URL - reporting stays off, silently */
    }
  }

  /* Tiny check-GET: reportUrl?check=fp1,fp2 -> {"muted": [...]}.
   * Fails open (returns []) so a dead check endpoint never blocks a
   * report; the server-side escalation still caps the total sends. */
  function checkMuted(endpoint, fps) {
    var url = new URL(endpoint.href);
    url.searchParams.set('check', fps.join(','));
    return fetch(url.href, { method: 'GET', credentials: 'omit' }).then(function (res) {
      if (!res || !res.ok) return [];
      return res.json().then(function (data) {
        if (data && Array.isArray(data.muted)) {
          return data.muted.filter(function (fp) { return typeof fp === 'string'; });
        }
        return [];
      }, function () { return []; });
    }, function () { return []; });
  }

  /* One POST per fingerprint. sendBeacon first (fire-and-forget, no CORS
   * preflight because the body is sent as text/plain); if it reports
   * failure or is unavailable, fetch with keepalive, which also lets us
   * read the server's muted list from the response. Resolves to
   * { sent: bool, muted: [] }. */
  function postReport(endpoint, payload) {
    var body = JSON.stringify(payload);
    var sent = false;
    try {
      if (global.navigator && typeof global.navigator.sendBeacon === 'function') {
        var blob = new Blob([body], { type: 'text/plain' });
        sent = !!global.navigator.sendBeacon(endpoint.href, blob);
      }
    } catch (e) { sent = false; }
    if (sent) return Promise.resolve({ sent: true, muted: [] });
    return fetch(endpoint.href, {
      method: 'POST',
      body: body,
      headers: { 'Content-Type': 'text/plain' },
      credentials: 'omit',
      keepalive: true
    }).then(function (res) {
      if (!res || !res.ok) return { sent: false, muted: [] };
      return res.json().then(function (data) {
        var muted = (data && Array.isArray(data.muted)) ? data.muted : [];
        return { sent: true, muted: muted };
      }, function () { return { sent: true, muted: [] }; });
    }, function () { return { sent: false, muted: [] }; });
  }

  /* Update the open panel in place after reports go out: tag the rows
   * and refresh the header count. Never throws. */
  var panelReportLineEl = null;

  function markReportedInPanel(fps) {
    try {
      if (!panelEl) return;
      fps.forEach(function (fp) {
        var rows = panelEl.querySelectorAll('[data-pg-fp="' + fp + '"]');
        for (var i = 0; i < rows.length; i++) {
          var row = rows[i];
          if (row.querySelector('.pg-reported')) continue;
          row.appendChild(el('span', 'pg-reported', bi('reported \u2713', '\u06af\u0632\u0627\u0631\u0634 \u0634\u062f \u2713')));
        }
      });
      updatePanelReportLine();
    } catch (e) { /* ignore */ }
  }

  function updatePanelReportLine() {
    try {
      if (!panelReportLineEl || !lastReport) return;
      var ledger = loadLedger();
      var n = 0;
      lastReport.findings.forEach(function (f) {
        var e = ledger.fps[fingerprintOf(f)];
        if (e && e.sentAt) n++;
      });
      panelReportLineEl.textContent = uiReportLine(n);
    } catch (e) { /* ignore */ }
  }

  /* The reporting pass. Runs after the report is built and the
   * pageguard:ready event has fired; never awaited, never blocking. */
  function maybeReport(report) {
    try {
      var endpoint = reportEndpoint();
      if (!endpoint) return; /* reporting off - zero network traffic */
      var ledger = loadLedger();
      var now = Date.now();
      var after = Math.max(1, Math.floor(config.reportAfter) || 1);
      var ttlMs = Math.max(0, Number(config.reportCheckTtlHours) || 0) * 3600 * 1000;

      /* 1. Record sightings: errors only, once per fingerprint per scan. */
      var seenThisScan = {};
      report.findings.forEach(function (f) {
        if (f.severity !== 'error') return;
        var fp = fingerprintOf(f);
        if (seenThisScan[fp]) return;
        seenThisScan[fp] = f;
        var e = ledger.fps[fp];
        if (!e) e = ledger.fps[fp] = { count: 0, firstSeen: now, lastSeen: now };
        e.count++;
        e.lastSeen = now;
        if (!e.firstSeen) e.firstSeen = now;
      });
      saveLedger(ledger);

      /* 2. Candidates: seen often enough. Unsent ones are send-candidates;
       * sent-but-muted ones are check-candidates, so the browser notices
       * when the admin re-requests a bug (the check then clears sentAt).
       * Sent, not-muted ones are re-checked once per TTL, so the browser
       * learns if the server later escalated (or un-muted) them. */
      var candidates = Object.keys(seenThisScan).filter(function (fp) {
        var e = ledger.fps[fp];
        if (!e || e.count < after) return false;
        if (!e.sentAt || e.muted) return true;
        if (ttlMs <= 0) return true;
        return !e.checkedAt || (now - e.checkedAt) >= ttlMs;
      });
      if (!candidates.length) return;

      /* 3. Check first (cached answer when fresh and it covers the
       * candidates; otherwise one GET for the ones not yet checked). */
      var cache = ledger.mutedCache || { at: 0, checked: [], muted: [] };
      var cacheFresh = ttlMs > 0 && cache.at && (now - cache.at) < ttlMs;
      var needCheck = candidates.filter(function (fp) {
        return !(cacheFresh && cache.checked && cache.checked.indexOf(fp) !== -1);
      });
      var mutedSet = {};
      if (cacheFresh && cache.muted) {
        cache.muted.forEach(function (fp) { mutedSet[fp] = true; });
      }
      var checkDone = needCheck.length
        ? checkMuted(endpoint, needCheck).then(function (mutedList) {
            applyMutedList(ledger, needCheck, mutedList);
            saveLedger(ledger);
            mutedList.forEach(function (fp) { mutedSet[fp] = true; });
          })
        : Promise.resolve();

      /* 4. Send only the non-muted, never-sent candidates, one POST each.
       * sentAt is re-read here (not from step 2): the check above may
       * have cleared it for a fingerprint the admin re-requested. */
      checkDone.then(function () {
        var toSend = candidates.filter(function (fp) {
          var e = ledger.fps[fp];
          return e && !mutedSet[fp] && !e.sentAt;
        });
        var sentFps = [];
        var chain = Promise.resolve();
        toSend.forEach(function (fp) {
          chain = chain.then(function () {
            var f = seenThisScan[fp];
            var e = ledger.fps[fp];
            var payload = {
              version: VERSION,
              page: location.href,
              fingerprint: fp,
              pack: f.pack,
              rule: f.rule,
              message: f.message,
              selector: f.selector,
              seenCount: e.count,
              firstSeen: e.firstSeen,
              lastSeen: e.lastSeen,
              score: report.score,
              sentAt: Date.now()
            };
            return postReport(endpoint, payload).then(function (res) {
              if (!res || !res.sent) return; /* failed: stays unsent, retried next scan */
              e.sentAt = Date.now();
              sentFps.push(fp);
              if (res.muted && res.muted.length) {
                applyMutedList(ledger, res.muted, res.muted);
              }
              saveLedger(ledger);
              try {
                document.dispatchEvent(new CustomEvent('pageguard:reported', { detail: payload }));
              } catch (err) { /* ignore */ }
            });
          });
        });
        return chain.then(function () {
          if (sentFps.length) markReportedInPanel(sentFps);
        });
      }).catch(function () { /* reporting failure must never surface */ });
    } catch (e) { /* reporting must never break the scan */ }
  }

  /* ------------------------------------------------------------------ */
  /* UI \u2014 one injected <style> tag, badge + panel, textContent only.    */
  /* ------------------------------------------------------------------ */

  /* Bilingual panel labels. 'both' (default) shows "English / Persian",
   * 'en' English only, 'fa' Persian only (panel switches to dir=rtl). */
  function faDigits(s) {
    return String(s).replace(/[0-9]/g, function (d) {
      return '\u06f0\u06f1\u06f2\u06f3\u06f4\u06f5\u06f6\u06f7\u06f8\u06f9'.charAt(+d);
    });
  }

  function bi(en, fa) {
    if (config.panelLang === 'en') return en;
    if (config.panelLang === 'fa') return fa;
    return en + ' / ' + fa;
  }

  var SEV_EN = { error: 'Error', warning: 'Warning', info: 'Info' };
  var SEV_FA = { error: '\u062e\u0637\u0627', warning: '\u0647\u0634\u062f\u0627\u0631', info: '\u0627\u0637\u0644\u0627\u0639\u0627\u062a' };

  function uiCounts(c) {
    var en = c.error + ' errors \u00b7 ' + c.warning + ' warnings \u00b7 ' + c.info + ' info';
    var fa = faDigits(c.error) + ' \u062e\u0637\u0627 \u00b7 ' + faDigits(c.warning) + ' \u0647\u0634\u062f\u0627\u0631 \u00b7 ' + faDigits(c.info) + ' \u0627\u0637\u0644\u0627\u0639\u0627\u062a';
    return bi(en, fa);
  }

  function uiReportLine(n) {
    return bi(n + ' error(s) reported to admin',
      faDigits(n) + ' \u062e\u0637\u0627 \u0628\u0647 \u0627\u062f\u0645\u06cc\u0646 \u06af\u0632\u0627\u0631\u0634 \u0634\u062f');
  }

  function uiBadgeTitle(score) {
    return bi('Page health: ' + score + ' \u2014 click for details',
      '\u0633\u0644\u0627\u0645\u062a \u0635\u0641\u062d\u0647: ' + faDigits(score) + ' \u2014 \u0628\u0631\u0627\u06cc \u062c\u0632\u0626\u06cc\u0627\u062a \u06a9\u0644\u06cc\u06a9 \u06a9\u0646\u06cc\u062f');
  }

  function uiBadgeAria(score) {
    return bi('PageGuard score ' + score + ' \u2014 open report',
      '\u0646\u0645\u0631\u0647 \u067e\u06cc\u062c\u200c\u06af\u0627\u0631\u062f ' + faDigits(score) + ' \u2014 \u0628\u0627\u0632 \u06a9\u0631\u062f\u0646 \u06af\u0632\u0627\u0631\u0634');
  }

  var STYLE_ID = 'page-guard-style';
  var badgeEl = null;
  var panelEl = null;
  var panelWasOpen = false; /* restore the panel open after a re-scan */

  var UI_CSS = [
    '.pg-badge{position:fixed;right:16px;bottom:16px;z-index:2147483647;width:58px;height:58px;border-radius:50%;',
    'border:3px solid #fff;box-shadow:0 4px 16px rgba(0,0,0,.35);cursor:pointer;display:flex;flex-direction:column;',
    'align-items:center;justify-content:center;color:#fff;font-family:system-ui,sans-serif;line-height:1;padding:0}',
    '.pg-badge b{font-size:20px;font-weight:800}',
    '.pg-badge span{font-size:8px;letter-spacing:.5px;text-transform:uppercase;opacity:.9}',
    '.pg-badge.pg-good{background:#16a34a}.pg-badge.pg-warn{background:#d97706}.pg-badge.pg-bad{background:#dc2626}',
    '.pg-panel{position:fixed;right:16px;bottom:86px;z-index:2147483647;width:min(430px,calc(100vw - 32px));',
    'max-height:min(72vh,640px);overflow:auto;background:#fff;color:#111;border-radius:14px;',
    'box-shadow:0 12px 40px rgba(0,0,0,.35);font-family:system-ui,sans-serif;font-size:14px;line-height:1.45}',
    '.pg-head{position:sticky;top:0;background:#2b0a0a;color:#fff;padding:12px 14px;display:flex;gap:8px 10px;align-items:center;flex-wrap:wrap;border-bottom:2px solid #dc2626}',
    '.pg-head b{font-size:22px}',
    '.pg-head .pg-title{flex:1;font-weight:700;white-space:nowrap}',
    '.pg-head .pg-counts{font-size:12px;opacity:.85;flex:1 1 100%}',
    '.pg-head button{background:rgba(255,255,255,.15);color:#fff;border:0;border-radius:8px;padding:6px 10px;cursor:pointer;font:inherit;white-space:nowrap}',
    '.pg-pack{border-bottom:1px solid #eee;padding:10px 14px}',
    '.pg-pack h3{margin:0 0 8px;font-size:13px;text-transform:uppercase;letter-spacing:.4px;color:#555}',
    '.pg-finding{padding:8px 10px;margin:0 0 6px;border-radius:8px;background:#f8fafc;cursor:pointer;border:1px solid #e5e7eb}',
    '.pg-finding:hover{border-color:#94a3b8}',
    '.pg-sev{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:6px}',
    '.pg-sev-error{background:#dc2626}.pg-sev-warning{background:#d97706}.pg-sev-info{background:#2563eb}',
    '.pg-finding code{display:block;font-size:11px;color:#475569;margin-top:4px;word-break:break-all}',
    '.pg-finding .pg-sug{display:block;font-size:12px;color:#166534;margin-top:4px}',
    '.pg-fixed{padding:10px 14px;background:#f0fdf4;border-bottom:1px solid #bbf7d0;font-size:13px}',
    '.pg-fixed b{color:#166534}',
    '.pg-empty{padding:20px;text-align:center;color:#16a34a;font-weight:700}',
    '.pg-reported{display:inline-block;font-size:11px;color:#166534;background:#dcfce7;border-radius:6px;padding:1px 6px;margin-left:6px;white-space:nowrap}',
    '.pg-report-line{font-size:12px;opacity:.85;flex:1 1 100%}',
    '.pg-score-label{font-size:11px;opacity:.8;white-space:nowrap}',
    '.pg-panel[dir="rtl"] .pg-finding{direction:ltr;text-align:left}',
    '.pg-panel[dir="rtl"] .pg-fixed{direction:ltr;text-align:left}'
  ].join('\n');

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = UI_CSS;
    document.head.appendChild(style);
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function removeUI() {
    if (badgeEl && badgeEl.parentNode) badgeEl.parentNode.removeChild(badgeEl);
    if (panelEl && panelEl.parentNode) panelEl.parentNode.removeChild(panelEl);
    badgeEl = null;
    panelEl = null;
  }

  function renderUI(report) {
    if (!config.badge) { panelWasOpen = false; return; }
    ensureStyle();
    removeUI();
    var band = scoreBand(report.score);
    badgeEl = el('button', 'pg-badge pg-' + band);
    badgeEl.type = 'button';
    badgeEl.setAttribute('aria-label', uiBadgeAria(report.score));
    badgeEl.title = uiBadgeTitle(report.score);
    var scoreB = el('b', null, String(report.score));
    var label = el('span', null, 'guard');
    badgeEl.appendChild(scoreB);
    badgeEl.appendChild(label);
    badgeEl.addEventListener('click', function () {
      if (panelEl) {
        panelEl.style.display = panelEl.style.display === 'none' ? '' : 'none';
      }
    });
    document.body.appendChild(badgeEl);

    panelEl = el('div', 'pg-panel');
    panelEl.setAttribute('dir', config.panelLang === 'fa' ? 'rtl' : 'ltr');
    panelEl.setAttribute('lang', config.panelLang === 'fa' ? 'fa' : 'en');
    panelEl.style.display = 'none';
    var head = el('div', 'pg-head');
    head.appendChild(el('b', null, String(report.score)));
    head.appendChild(el('span', 'pg-score-label', bi('Score', '\u0646\u0645\u0631\u0647')));
    head.appendChild(el('span', 'pg-title', bi('PageGuard report', '\u06af\u0632\u0627\u0631\u0634 \u067e\u06cc\u062c\u200c\u06af\u0627\u0631\u062f')));
    head.appendChild(el('span', 'pg-counts', uiCounts(report.counts)));
    if (config.reportUrl) {
      panelReportLineEl = el('span', 'pg-report-line', '');
      head.appendChild(panelReportLineEl);
      updatePanelReportLine();
    } else {
      panelReportLineEl = null;
    }
    var rescan = el('button', null, bi('Re-scan', '\u0627\u0633\u06a9\u0646 \u062f\u0648\u0628\u0627\u0631\u0647'));
    rescan.type = 'button';
    rescan.addEventListener('click', function () { scan(); });
    var close = el('button', null, '\u2715');
    close.type = 'button';
    close.setAttribute('aria-label', bi('Close report', '\u0628\u0633\u062a\u0646 \u06af\u0632\u0627\u0631\u0634'));
    close.addEventListener('click', function () { panelEl.style.display = 'none'; });
    head.appendChild(rescan);
    head.appendChild(close);
    panelEl.appendChild(head);

    if (report.fixed.length) {
      var fixedBox = el('div', 'pg-fixed');
      fixedBox.appendChild(el('b', null, bi('Auto-fixed (' + report.fixed.length + ')', '\u062e\u0648\u062f\u06a9\u0627\u0631 \u0627\u0635\u0644\u0627\u062d \u0634\u062f (' + faDigits(report.fixed.length) + ')')));
      report.fixed.forEach(function (fx) {
        fixedBox.appendChild(el('div', null, '\u2713 ' + fx.message));
      });
      panelEl.appendChild(fixedBox);
    }

    if (!report.findings.length) {
      panelEl.appendChild(el('div', 'pg-empty', bi('\u2713 Nothing to fix \u2014 clean page.', '\u2713 \u0645\u0634\u06a9\u0644\u06cc \u067e\u06cc\u062f\u0627 \u0646\u0634\u062f \u2014 \u0635\u0641\u062d\u0647 \u062a\u0645\u06cc\u0632 \u0627\u0633\u062a.')));
    } else {
      var byPack = {};
      report.findings.forEach(function (f) {
        (byPack[f.pack] = byPack[f.pack] || []).push(f);
      });
      PACK_ORDER.forEach(function (pack) {
        var list = byPack[pack];
        if (!list) return;
        var section = el('div', 'pg-pack');
        section.appendChild(el('h3', null, bi((PACK_LABELS[pack] || pack) + ' (' + list.length + ')', (PACK_LABELS_FA[pack] || pack) + ' (' + faDigits(list.length) + ')')));
        list.forEach(function (f) {
          var row = el('div', 'pg-finding');
          var sev = el('span', 'pg-sev pg-sev-' + f.severity);
          sev.title = bi(SEV_EN[f.severity] || f.severity, SEV_FA[f.severity] || f.severity);
          row.appendChild(sev);
          row.appendChild(document.createTextNode(f.message));
          var fp = fingerprintOf(f);
          row.setAttribute('data-pg-fp', fp);
          var led = null;
          try { led = loadLedger().fps[fp]; } catch (e) { /* ignore */ }
          if (led && led.sentAt) row.appendChild(el('span', 'pg-reported', bi('reported \u2713', '\u06af\u0632\u0627\u0631\u0634 \u0634\u062f \u2713')));
          if (f.selector) row.appendChild(el('code', null, f.selector));
          if (f.suggestion) row.appendChild(el('span', 'pg-sug', f.suggestion));
          row.addEventListener('click', function () {
            highlight(f.el);
          });
          section.appendChild(row);
        });
        panelEl.appendChild(section);
      });
    }
    document.body.appendChild(panelEl);
    if (panelWasOpen) {
      /* The panel was open before this (re-)scan: bring it back open
       * with the fresh results instead of hiding it. */
      panelEl.style.display = '';
      panelWasOpen = false;
    }
  }

  function highlight(target) {
    if (!target || !target.scrollIntoView) return;
    try {
      target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      var prev = target.style.outline;
      target.style.outline = '3px solid #f59e0b';
      target.style.outlineOffset = '2px';
      setTimeout(function () {
        target.style.outline = prev;
        target.style.outlineOffset = '';
      }, 2000);
    } catch (e) { /* ignore */ }
  }

  /* ------------------------------------------------------------------ */
  /* Scan                                                                */
  /* ------------------------------------------------------------------ */

  function packsToRun() {
    if (config.packs && config.packs.length) {
      return PACK_ORDER.filter(function (p) { return config.packs.indexOf(p) !== -1; });
    }
    return PACK_ORDER.slice();
  }

  /* Scan serialization \u2014 two scans must never run at once: scan()
   * resets the module-level findings/fixed/deadLinkUrls arrays, and the
   * async link checks push into them, so concurrent scans used to merge
   * each other's findings (every link double-counted). While a scan is
   * running, further scan() calls are QUEUED: only one queued scan runs
   * (with the latest options), and every queued caller receives that
   * scan's report. */
  var scanRunning = false;
  var scanWaiters = [];
  var scanQueuedOpts = null;

  function flushScanQueue() {
    if (!scanWaiters.length) return;
    var waiters = scanWaiters;
    scanWaiters = [];
    var qOpts = scanQueuedOpts;
    scanQueuedOpts = null;
    var p;
    try { p = scan(qOpts); } catch (e) { p = Promise.reject(e); }
    p.then(function (r) {
      waiters.forEach(function (w) { try { w.resolve(r); } catch (e) {} });
    }, function (e) {
      waiters.forEach(function (w) { try { w.reject(e); } catch (e) {} });
    });
  }

  function scan(opts) {
    if (opts) {
      for (var k in opts) options[k] = opts[k];
      mergeOptions();
    }
    if (document.readyState === 'loading') {
      return new Promise(function (resolve) {
        document.addEventListener('DOMContentLoaded', function () { scan().then(resolve); });
      });
    }
    if (scanRunning) {
      /* A scan is already running: queue this one (latest options win). */
      if (opts) scanQueuedOpts = opts;
      return new Promise(function (resolve, reject) {
        scanWaiters.push({ resolve: resolve, reject: reject });
      });
    }
    scanRunning = true;
    /* Remember whether the panel was open: a re-scan rebuilds the UI,
     * and the panel must come back open (not vanish). */
    panelWasOpen = !!(panelEl && panelEl.style.display !== 'none');
    try {
    var startedAt = Date.now();
    findings = [];
    fixed = [];
    deadLinkUrls = {};
    shadowRootsCache = null; /* re-collected for this scan (DOM may have changed) */
    snapshotResources(); /* stable resource-error set from the start */
    /* NOTE: errorBuffer / resourceErrors are NOT cleared here \u2014 the hooks
     * collect from script load, so errors that happened before the scan
     * (e.g. during page load) are still included. They are cleared after
     * the report is built, and never cleared, so re-scans stay consistent. */
    removeUI();

    /* Safe auto-fixes run FIRST so fixed issues are not reported. */
    autoFix();

    var wanted = packsToRun();
    var asyncWork = [];
    wanted.forEach(function (name) {
      if (name === 'links') {
        PACKS.links();
        asyncWork.push(checkLinksAsync());
      } else if (name === 'errors') {
        /* The errors pack runs AFTER the async work, so errors raised
         * during the whole scan window are included. */
      } else if (name === 'fa') {
        PACKS.fa();
        asyncWork.push(checkFontsAsync());
      } else if (PACKS[name]) {
        try {
          PACKS[name]();
        } catch (e) {
          add(name, 'pack-crashed', 'warning',
            'Pack "' + name + '" crashed while scanning (' + (e && e.message ? e.message : 'unknown') + ').',
            null, 'This is a PageGuard bug \u2014 please report it.');
        }
      }
    });

    return Promise.all(asyncWork).then(function () {
      if (wanted.indexOf('errors') !== -1) {
        try { PACKS.errors(); } catch (e) { /* ignore */ }
      }
      var counts = { error: 0, warning: 0, info: 0 };
      findings.forEach(function (f) { counts[f.severity] = (counts[f.severity] || 0) + 1; });
      var report = {
        version: VERSION,
        url: location.href,
        score: computeScore(findings),
        counts: counts,
        total: findings.length,
        findings: findings.slice(),
        fixed: fixed.slice(),
        packs: wanted.slice(),
        durationMs: Date.now() - startedAt
      };
      lastReport = report;
      /* The error buffers are deliberately NOT cleared: they are append-only
       * logs of what happened during the page session, so a re-scan reports
       * the same errors again instead of silently dropping them. */
      renderUI(report);
      try {
        console.log('[PageGuard] score ' + report.score + ' \u2014 ' + counts.error + ' errors, ' +
          counts.warning + ' warnings, ' + counts.info + ' info, ' + report.fixed.length + ' auto-fixed.');
        if (findings.length && console.table) {
          console.table(findings.map(function (f) {
            return { pack: f.pack, severity: f.severity, rule: f.rule, message: f.message };
          }));
        }
      } catch (e) { /* ignore */ }
      try {
        document.dispatchEvent(new CustomEvent('pageguard:ready', { detail: report }));
      } catch (e) { /* ignore */ }
      /* Admin reporting runs after the report is built and the ready
       * event has fired; it is fire-and-forget and can never throw
       * into the scan. */
      try { maybeReport(report); } catch (e) { /* ignore */ }
      return report;
    }).then(function (report) {
      /* Scan finished: release the lock and run a queued scan, if any. */
      scanRunning = false;
      flushScanQueue();
      return report;
    }, function (err) {
      scanRunning = false;
      flushScanQueue();
      throw err;
    });
    } catch (e) {
      /* A synchronous failure must not leave the lock held forever. */
      scanRunning = false;
      flushScanQueue();
      throw e;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Public API + auto-run                                               */
  /* ------------------------------------------------------------------ */

  installErrorHooks();

  var PageGuard = {
    version: VERSION,
    scan: scan,
    init: function (opts) {
      if (opts) {
        for (var k in opts) options[k] = opts[k];
        mergeOptions();
      }
      return PageGuard;
    },
    get report() { return lastReport; },
    get packs() { return PACK_ORDER.slice(); }
  };

  global.PageGuard = PageGuard;

  if (!global.PageGuardNoAuto) {
    if (document.readyState === 'complete') {
      scan();
    } else {
      global.addEventListener('load', function () { scan(); });
    }
  }

})(typeof window !== 'undefined' ? window : this);
