#!/usr/bin/env python3
"""Builds website/public/showcase.html from scripts/showcase/data.json.
Header and footer come from website/public/research.html so the page matches the
site. Builds live in website/public/showcase/<brief>/<build>/ and screenshots in
website/public/showcase/<brief>/shots/<build>-{desktop,phone}.jpg."""
import html, json, os, re, sys
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PUB = os.path.join(ROOT, 'website', 'public')
data = json.load(open(os.path.join(os.path.dirname(__file__), 'data.json')))
research = open(os.path.join(PUB, 'research.html')).read()
head = research[:research.index('<main id="main">') + len('<main id="main">')]
foot = research[research.index('<footer class="site-footer">'):]
desc = 'The same briefs for 3D websites, built by Akron Code, Claude Code, Google Antigravity and Cursor on the same machine and day: full pages, source code, time and tokens side by side.'
head = re.sub(r'<title>.*?</title>', '<title>Showcase — Akron Code</title>', head, flags=re.S)
for pat, val in [(r'<meta name="description" content="[^"]*">', f'<meta name="description" content="{desc}">'),
                 (r'<meta property="og:title" content="[^"]*">', '<meta property="og:title" content="Akron Code showcase: one brief, every tool">'),
                 (r'<meta property="og:description" content="[^"]*">', f'<meta property="og:description" content="{desc}">'),
                 (r'<meta name="twitter:title" content="[^"]*">', '<meta name="twitter:title" content="Akron Code showcase: one brief, every tool">'),
                 (r'<meta name="twitter:description" content="[^"]*">', f'<meta name="twitter:description" content="{desc}">'),
                 (r'<meta property="og:type" content="article">', '<meta property="og:type" content="website">')]:
    head = re.sub(pat, val, head)
head = head.replace('https://akroncode.dev/research.html', 'https://akroncode.dev/showcase.html')
head = head.replace('<li><a href="/research.html" aria-current="page">Research</a></li>', '<li><a href="/research.html">Research</a></li>')
head = head.replace('<li><a href="/showcase.html">Showcase</a></li>', '<li><a href="/showcase.html" aria-current="page">Showcase</a></li>')

def video_html(bid, x):
    """A short recording of the build (scripts/showcase/page-video.mjs), if there is one."""
    rel = f"showcase/{bid}/video/{x['id']}.mp4"
    if not os.path.exists(os.path.join(PUB, rel)):
        return ''
    return (f'<figure class="window sc-video sc-build-video"><video controls muted playsinline preload="none" '
            f'poster="/showcase/{bid}/shots/{x["id"]}-desktop.jpg" width="1280" height="800">'
            f'<source src="/{rel}" type="video/mp4"></video>'
            f'<figcaption class="muted">12 seconds of the page as delivered: a short hold, then a slow scroll to the bottom (Chrome, 1440×900).</figcaption></figure>')

def build_section(b):
    bid = b['id']
    rows = ''.join(f'<tr><th scope="row"><a href="#{bid}-{x["id"]}">{x["name"]}</a></th><td>{x["time"]}</td><td>{x["tokens"]}</td><td>{x["lines"]}</td></tr>' for x in b['builds'])
    cards = ''
    for x in b['builds']:
        base = f'/showcase/{bid}'
        cards += f'''
    <article class="sc-build" id="{bid}-{x['id']}" aria-labelledby="h-{bid}-{x['id']}">
      <div class="sc-build-head">
        <h3 id="h-{bid}-{x['id']}">{x['name']}</h3>
        <p class="muted">{x['how']}</p>
        <p class="sc-stats"><span>{x['time']}</span><span>{x['tokens']} tokens</span><span>{x['lines']} lines</span></p>
      </div>
      <div class="sc-shots">
        <figure class="sc-desktop window"><img src="{base}/shots/{x['id']}-desktop.jpg" width="1440" height="900" loading="lazy" decoding="async" alt="{x['name']}: the page at desktop size"></figure>
        <figure class="sc-phone window"><img src="{base}/shots/{x['id']}-phone.jpg" width="390" height="844" loading="lazy" decoding="async" alt="{x['name']}: the page at phone size"></figure>
      </div>
      {video_html(bid, x)}
      <p class="sc-links"><a class="btn btn-primary btn-sm" href="{base}/{x['id']}/index.html" target="_blank" rel="noopener">Open the full page</a>
        <span class="sc-src">Source: <a href="/showcase/source.html?s={bid}&amp;b={x['id']}&amp;f=index.html">index.html</a> · <a href="/showcase/source.html?s={bid}&amp;b={x['id']}&amp;f=style.css">style.css</a> · <a href="/showcase/source.html?s={bid}&amp;b={x['id']}&amp;f=main.js">main.js</a></span></p>
    </article>'''
    brief = open(os.path.expanduser(f'~/akron-showcase/briefs/{b["brief_file"]}')).read().strip() if os.path.exists(os.path.expanduser(f'~/akron-showcase/briefs/{b["brief_file"]}')) else b.get('brief_text', '')
    return f'''
  <section class="section-tight sc-brief-section" id="{bid}" aria-labelledby="t-{bid}">
    <p class="label">Brief</p>
    <h2 id="t-{bid}">{b['title']}</h2>
    <div class="table-wrap">
      <table class="compare">
        <thead><tr><th scope="col">Tool</th><th scope="col">Time</th><th scope="col">Tokens</th><th scope="col">Lines of code</th></tr></thead>
        <tbody>{rows}</tbody>
      </table>
    </div>
    <details class="sc-brief"><summary>Read the full prompt every tool received</summary><pre>{html.escape(brief)}</pre></details>
    {cards}
  </section>'''

def build_team_run(t):
    """A recorded team run (item 3): video, figures, app screenshots, the prompt."""
    tid = t['id']; base = f"/showcase/team/{t.get('dir', tid)}"
    stats = ''.join(f'<span>{html.escape(v)}</span>' for v in t['stats'])
    shots = ''.join(f'<figure class="window"><img src="{base}/{s["file"]}" width="{s["w"]}" height="{s["h"]}" loading="lazy" decoding="async" alt="{html.escape(s["alt"])}"></figure>' for s in t.get('shots', []))
    brief = open(os.path.expanduser(f'~/akron-showcase/briefs/{t["brief_file"]}')).read().split('<!--')[0].strip() if os.path.exists(os.path.expanduser(f'~/akron-showcase/briefs/{t["brief_file"]}')) else t.get('brief_text', '')
    notes = ''.join(f'<li>{n}</li>' for n in t.get('notes', []))
    return f'''
  <section class="section-tight sc-brief-section" id="{tid}" aria-labelledby="t-{tid}">
    <p class="label">Team run, recorded</p>
    <h2 id="t-{tid}">{t['title']}</h2>
    <p class="muted">{t['how']}</p>
    <p class="sc-stats">{stats}</p>
    <figure class="window sc-video">
      <video controls muted loop playsinline data-autoplay preload="metadata" poster="{base}/{t['poster']}" width="1600" height="{t['video_h']}">
        <source src="{base}/{t['webm']}" type="video/webm">
        <source src="{base}/{t['mp4']}" type="video/mp4">
      </video>
      <figcaption class="muted">{t['caption']}</figcaption>
    </figure>
    <div class="sc-team-shots">{shots}</div>
    <ul class="sc-notes">{notes}</ul>
    <details class="sc-brief"><summary>Read the prompt</summary><pre>{html.escape(brief)}</pre></details>
  </section>'''

def build_evals(e):
    """Real coding evals (item 5 / 21): hidden-test scores, time and tokens per tool."""
    res = json.load(open(os.path.join(os.path.dirname(__file__), e['results_file'])))
    if e.get('round'): res = [r for r in res if r.get('round') == e['round']]  # one model per table
    tools = [t for t in e['tools'] if any(r['tool'] == t['id'] for r in res)]
    tasks = []
    for r in res:
        if r['task'] not in tasks: tasks.append(r['task'])
    def tok(n):
        return '—' if not n else (f"{n/1e6:.2f}M" if n >= 1e6 else f"{round(n/1000)}K")
    head = ''.join(f'<th scope="col">{html.escape(t["name"])}</th>' for t in tools)
    rows = ''
    for task in tasks:
        cells = ''
        for t in tools:
            r = next((x for x in res if x['tool'] == t['id'] and x['task'] == task), None)
            if not r: cells += '<td>—</td>'; continue
            mark = '<span class="ev-ok">✓</span>' if r['solved'] else '<span class="ev-no">✗</span>'
            secs = '—' if r.get('seconds') is None else f"{round(r['seconds'])} s"
            cells += f'<td>{mark} {r["pass"]}/{r["total"]}<br><span class="muted">{secs} · {tok(r.get("tokens"))}</span></td>'
        rows += f'<tr><th scope="row"><code>{html.escape(task)}</code></th>{cells}</tr>'
    tot = ''
    for t in tools:
        rs = [x for x in res if x['tool'] == t['id']]
        solved = sum(1 for x in rs if x['solved']); tests = sum(x['pass'] for x in rs); alln = sum(x['total'] for x in rs)
        secs = sum(x.get('seconds') or 0 for x in rs); toks = sum(x.get('tokens') or 0 for x in rs)
        tot += f'<td><b>{solved}/{len(rs)} solved</b><br>{tests}/{alln} tests<br><span class="muted">{round(secs)} s · {tok(toks)}</span></td>'
    how = ''.join(f'<li>{x}</li>' for x in e['method'])
    review = ''.join(f'<p>{x}</p>' for x in e['review'])
    return f'''
  <section class="section-tight sc-brief-section" id="{e['id']}" aria-labelledby="t-{e['id']}">
    <p class="label">Coding evals</p>
    <h2 id="t-{e['id']}">{e['title']}</h2>
    <p class="muted">{e['lead']}</p>
    <div class="table-wrap">
      <table class="compare ev-table">
        <thead><tr><th scope="col">Task</th>{head}</tr></thead>
        <tbody>{rows}<tr class="ev-total"><th scope="row">Total</th>{tot}</tr></tbody>
      </table>
    </div>
    <div class="prose ev-review">{review}</div>
    <ul class="sc-notes">{how}</ul>
  </section>'''

toc = ''.join(f'<li><a href="#{b["id"]}">{b["title"]}</a></li>' for b in data['briefs']) + ''.join(f'<li><a href="#{t["id"]}">{t["toc"]}</a></li>' for t in data.get('team_runs', [])) + (f'<li><a href="#{data["evals"]["id"]}">{data["evals"]["toc"]}</a></li>' if data.get('evals') else '')
# Pages of their own that belong in this list (the cost report used to be added here by hand
# and was lost on every rebuild).
toc += ''.join(f'<li><a href="{x["href"]}">{x["toc"]}</a></li>' for x in data.get('toc_links', []))
body = f'''
<section class="doc-hero">
  <div class="container">
    <p class="label">Showcase</p>
    <h1>One brief, every tool</h1>
    <p class="lead">We give the same brief for a 3D website to Akron Code, Claude Code, Google Antigravity and Cursor: same Mac, same day, one prompt each, no follow-ups. Here is what each one built, how long it took and how many tokens it used. Every page opens in full, with its source.</p>
    <ul class="sc-toc">{toc}</ul>
  </div>
</section>
<div class="container">
  {''.join(build_section(b) for b in data['briefs'])}
  {''.join(build_team_run(t) for t in data.get('team_runs', []))}
  {build_evals(data['evals']) if data.get('evals') else ''}
  <section class="section-tight prose" aria-labelledby="method-title">
    <h2 id="method-title">How we measure</h2>
    <ul>
      <li><b>Tokens</b> are every model call added up, including prompt tokens read from cache (billed at about a tenth of the input price). <b>Time</b> is wall time from sending the prompt to the final answer. <b>Lines</b> count index.html, style.css and main.js.</li>
      <li>Screenshots: desktop at 1440×900 and phone at 390×844 with phone emulation, in headless Chrome after the page settled, from the pages as served here.</li>
      <li>Videos: 12 seconds of each page in headless Chrome at 1440×900 on the same Mac (GPU rendering; most pages ran at 50–60 frames a second there, the Antigravity LUMEN page at about 15, so its video is choppier): a two-second hold on the first screen, then one slow scroll to the bottom. Nothing is clicked.</li>
      <li>Builds are shown exactly as delivered. Each runs here in a sandbox so its scripts cannot touch this site.</li>
    </ul>
  </section>
{data.get('learned_html', '')}
</div>
</main>
'''
# Every image and video URL carries a hash of its file: Cloudflare and browsers keep
# /showcase/ files for 7 days, so a re-recorded video under the same name stayed
# old on the live page (owner, 7 Dec 2026: the clinic video still showed squares).
import hashlib
def _versioned(m):
    rel = m.group(2)
    f = os.path.join(PUB, rel.lstrip('/'))
    if not os.path.exists(f):
        return m.group(0)
    h = hashlib.sha1(open(f, 'rb').read()).hexdigest()[:10]
    return f'{m.group(1)}="{rel}?v={h}"'
body = re.sub(r'\b(src|poster)="(/showcase/[^"?]+\.(?:jpg|jpeg|png|webp|mp4|webm))"', _versioned, body)
open(os.path.join(PUB, 'showcase.html'), 'w').write(head + body + foot)
print('showcase.html written:', len(data['briefs']), 'briefs')
