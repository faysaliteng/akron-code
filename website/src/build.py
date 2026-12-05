#!/usr/bin/env python3
"""Optional authoring helper (not needed to serve the site): wrap page fragments in the shared head/header/footer and write static HTML.

Each fragment starts with one line of JSON metadata:
  {"file": "index.html", "title": "...", "description": "...", "path": "/", "nav": "features", "signup": true}
The rest is the page's <main> content.
"""
import json, os, sys, html

SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "pages")
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public")
SITE = "https://akroncode.dev"
GH = "https://github.com/faysaliteng/akron-code-source"
DL = "/download"

ICON_SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>'
ICON_MENU = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>'
ICON_DL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12M7 10l5 5 5-5M5 21h14"/></svg>'


def head(meta):
    title = meta["title"]
    desc = meta["description"]
    url = SITE + meta["path"]
    og_img = SITE + "/assets/og-image.png"
    robots = '<meta name="robots" content="noindex">\n' if meta.get("noindex") else ""
    canonical = "" if meta.get("noindex") else f'<link rel="canonical" href="{url}">\n'
    extra = meta.get("head", "")
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>{html.escape(title)}</title>
<meta name="description" content="{html.escape(desc)}">
{robots}{canonical}<meta name="theme-color" content="#0e0e11" media="(prefers-color-scheme: dark)">
<meta name="theme-color" content="#faf9f5" media="(prefers-color-scheme: light)">
<meta name="color-scheme" content="dark light">
<meta property="og:type" content="{meta.get('ogtype', 'website')}">
<meta property="og:site_name" content="Akron Code">
<meta property="og:title" content="{html.escape(meta.get('ogtitle', title))}">
<meta property="og:description" content="{html.escape(desc)}">
<meta property="og:url" content="{url}">
<meta property="og:image" content="{og_img}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="Akron Code — one desktop coding agent for every AI subscription you already pay for">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="{html.escape(meta.get('ogtitle', title))}">
<meta name="twitter:description" content="{html.escape(desc)}">
<meta name="twitter:image" content="{og_img}">
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" href="/assets/logo-mark.svg" type="image/svg+xml">
<link rel="icon" href="/assets/favicon-32.png" type="image/png" sizes="32x32">
<link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600;700&display=swap">
<link rel="stylesheet" href="/assets/site.css">
<script src="/assets/site.js" defer></script>
{extra}</head>
"""


def nav_link(href, label, key, cur, ext=False):
    attrs = ' aria-current="page"' if key and key == cur else ""
    if ext:
        return f'<li><a class="nav-ext" href="{href}" rel="noopener">{label}</a></li>'
    return f'<li><a href="{href}"{attrs}>{label}</a></li>'


def header(meta):
    cur = meta.get("nav", "")
    links = "\n        ".join([
        nav_link("/#features", "Features", "features", cur),
        nav_link("/pricing.html", "Pricing", "pricing", cur),
        nav_link("/research.html", "Research", "research", cur),
        nav_link(GH + "#readme", "Docs", "", cur, ext=True),
        nav_link(GH + "/releases", "Changelog", "", cur, ext=True),
    ])
    return f"""<body>
<a class="skip-link" href="#main">Skip to content</a>
<header class="site-header">
  <div class="container nav">
    <a class="brand" href="/" aria-label="Akron Code home">
      <img src="/assets/logo-mark.svg" alt="" width="30" height="30">
      <span class="wm">Akron <b>Code</b><i aria-hidden="true">_</i> <span class="by">by Akronlogic</span></span>
    </a>
    <nav aria-label="Main">
      <ul class="nav-links" id="nav-links">
        {links}
      </ul>
    </nav>
    <div class="nav-cta">
      <button class="theme-toggle" type="button" aria-label="Switch theme">{ICON_SUN}</button>
      <a class="btn btn-ghost btn-sm" href="/pricing.html">Start free trial</a>
      <a class="btn btn-primary btn-sm" href="{DL}" rel="noopener" aria-label="Download Akron Code">{ICON_DL}<span>Download</span></a>
      <button class="menu-toggle" type="button" aria-label="Menu" aria-expanded="false" aria-controls="nav-links">{ICON_MENU}</button>
    </div>
  </div>
</header>
"""


FOOTER = f"""<footer class="site-footer">
  <div class="container">
    <div class="footer-grid">
      <div class="footer-brand">
        <a class="brand" href="/" aria-label="Akron Code home">
          <img src="/assets/logo-mark.svg" alt="" width="30" height="30" loading="lazy">
          <span class="wm">Akron <b>Code</b><i aria-hidden="true">_</i> <span class="by">by Akronlogic</span></span>
        </a>
        <p>One local-first coding agent for every AI subscription you already pay for — with the work verified before it is called done.</p>
      </div>
      <div class="footer-col">
        <h2>Product</h2>
        <ul>
          <li><a href="/#features">Features</a></li>
          <li><a href="/pricing.html">Pricing</a></li>
          <li><a href="{DL}" rel="noopener">Download</a></li>
          <li><a href="{GH}/releases" rel="noopener">Changelog</a></li>
          <li><a href="{GH}/blob/main/docs/ROADMAP-10.md" rel="noopener">Roadmap</a></li>
        </ul>
      </div>
      <div class="footer-col">
        <h2>Resources</h2>
        <ul>
          <li><a href="/research.html">Research paper</a></li>
          <li><a href="{GH}#readme" rel="noopener">Documentation</a></li>
          <li><a href="{GH}" rel="noopener">GitHub repository</a></li>
          <li><a href="{GH}/issues" rel="noopener">Report a problem</a></li>
        </ul>
      </div>
      <div class="footer-col">
        <h2>Company</h2>
        <ul>
          <li><a href="/about.html">About</a></li>
          <li><a href="/contact.html">Contact</a></li>
          <li><span class="muted">Careers</span> <span class="soon">coming soon</span></li>
          <li><a href="/about.html#press">Press kit</a></li>
        </ul>
      </div>
      <div class="footer-col">
        <h2>Legal</h2>
        <ul>
          <li><a href="/terms.html">Terms</a></li>
          <li><a href="/privacy.html">Privacy</a></li>
          <li><a href="/refund.html">Refunds</a></li>
          <li><a href="/security.html">Security</a></li>
        </ul>
      </div>
    </div>
    <div class="footer-bottom">
      <p>© 2026 Akronlogic. Akron Code is a product of Akronlogic (<a href="https://akronlogic.com" rel="noopener">akronlogic.com</a>).</p>
    </div>
  </div>
</footer>
"""

SIGNUP = """<dialog class="modal" id="signup" aria-labelledby="signup-title" aria-describedby="signup-sub">
  <div class="modal-inner">
    <form novalidate>
      <div class="modal-head">
        <h2 id="signup-title">Start your free month</h2>
        <button class="modal-close" type="button" data-close aria-label="Close"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </div>
      <p class="modal-sub" id="signup-sub">Create your Akron Code account. Payment is handled on our payment processor's secure checkout page — we never see your card number.</p>
      <div class="field">
        <label for="su-email">Email</label>
        <input class="input" id="su-email" name="email" type="email" autocomplete="email" inputmode="email" required maxlength="254" aria-describedby="su-email-err" placeholder="you@company.com">
        <div class="field-error" id="su-email-err" role="alert"></div>
      </div>
      <div class="field">
        <label for="su-name">Name <span class="opt">(optional)</span></label>
        <input class="input" id="su-name" name="name" type="text" autocomplete="name" maxlength="120">
      </div>
      <fieldset>
        <legend>Plan</legend>
        <div class="plan-options">
          <label class="plan-option"><input type="radio" name="plan" value="monthly" checked><span><b>Monthly — $2/mo</b>First 30 days free</span></label>
          <label class="plan-option"><input type="radio" name="plan" value="lifetime"><span><b>Lifetime — $22</b>One-time payment</span></label>
        </div>
      </fieldset>
      <p class="trial-note">You won't be charged until your 30-day trial ends. Cancel anytime. A card is required at sign-up.</p>
      <label class="check"><input type="checkbox" id="su-terms" name="terms" aria-labelledby="su-terms-label" aria-describedby="su-terms-err"><span id="su-terms-label">I agree to the <a href="/terms.html" target="_blank" rel="noopener">Terms</a> and <a href="/privacy.html" target="_blank" rel="noopener">Privacy Policy</a>.</span></label>
      <div class="field-error" id="su-terms-err" role="alert" style="margin:-10px 0 14px"></div>
      <button class="btn btn-primary btn-block btn-lg" type="submit">Continue</button>
      <div class="form-status" role="status" aria-live="polite" hidden></div>
      <p class="muted small" style="margin:14px 0 0;text-align:center">Lifetime purchases can be refunded within 14 days. <a href="/refund.html" target="_blank" rel="noopener">Refund policy</a></p>
    </form>
  </div>
</dialog>
"""


def build():
    pages = []
    for name in sorted(os.listdir(SRC)):
        if not name.endswith(".html"):
            continue
        with open(os.path.join(SRC, name), encoding="utf-8") as f:
            first, rest = f.read().split("\n", 1)
        meta = json.loads(first)
        pdir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "partials")
        for part in os.listdir(pdir):
            key = "<!--" + part[:-5].upper() + "-->"
            if key in rest:
                with open(os.path.join(pdir, part), encoding="utf-8") as pf:
                    rest = rest.replace(key, pf.read().strip())
        body =head(meta) + header(meta) + '<main id="main">\n' + rest.strip() + "\n</main>\n" + FOOTER
        if meta.get("signup"):
            body += SIGNUP
        body += "</body>\n</html>\n"
        with open(os.path.join(OUT, meta["file"]), "w", encoding="utf-8") as f:
            f.write(body)
        pages.append(meta)
        print("wrote", meta["file"], len(body))
    return pages


if __name__ == "__main__":
    build()
