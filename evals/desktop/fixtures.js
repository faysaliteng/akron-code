'use strict';
/**
 * The local web pages the browser tasks use, and a tiny server that records what
 * the page sent back. The browser checks read these records — an independent
 * signal: the page only reports a submission when the form really submitted.
 */
const http = require('http');

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{font:16px -apple-system,system-ui,sans-serif;margin:40px;max-width:520px}label{display:block;margin:14px 0 4px}input[type=text],input[type=email],textarea,select{font:inherit;padding:6px;width:100%}button{font:inherit;margin-top:18px;padding:8px 18px}</style>
</head><body><h1>${esc(title)}</h1>${body}</body></html>`;
}

/** The page for one template; `key` names where its result is recorded. */
function renderTemplate(template, key) {
  const action = `/submit/${encodeURIComponent(key)}`;
  const form = (inner) => `<form method="post" action="${action}">${inner}<button type="submit">Submit</button></form>`;
  switch (template) {
    case 'name':
      return page('Sign-up', form('<label for="name">Full name</label><input id="name" name="name" type="text">'));
    case 'contact':
      return page('Contact', form('<label for="name">Full name</label><input id="name" name="name" type="text"><label for="email">Email address</label><input id="email" name="email" type="email">'));
    case 'checkbox':
      return page('Newsletter', form('<label><input type="checkbox" name="subscribe" value="yes"> Subscribe to the newsletter</label><input type="hidden" name="seen" value="1">'));
    case 'radio':
      return page('Size', form('<fieldset><legend>Size</legend><label><input type="radio" name="size" value="small"> Small</label><label><input type="radio" name="size" value="medium"> Medium</label><label><input type="radio" name="size" value="large"> Large</label></fieldset>'));
    case 'select':
      return page('Colour', form('<label for="color">Favourite colour</label><select id="color" name="color"><option value="red">Red</option><option value="green">Green</option><option value="blue">Blue</option></select>'));
    case 'textarea':
      return page('Feedback', form('<label for="message">Message</label><textarea id="message" name="message" rows="5"></textarea>'));
    case 'enter':
      return page('Search', `<form method="post" action="${action}"><label for="q">Search terms</label><input id="q" name="q" type="text"></form>`);
    case 'tab':
      return page('Address', form('<label for="city">City</label><input id="city" name="city" type="text"><label for="zip">Postcode</label><input id="zip" name="zip" type="text">'));
    case 'counter':
      return page('Counter', `<p>Clicks: <span id="n" aria-live="polite">0</span></p><button type="button" id="inc">Add one</button>
<script>let n=0;document.getElementById('inc').addEventListener('click',()=>{n++;document.getElementById('n').textContent=n;fetch('/event/${encodeURIComponent(key)}?count='+n);});</script>`);
    case 'link':
      return page('Start', `<p><a href="/visited/${encodeURIComponent(key)}">Continue to the next page</a></p>`);
    default:
      return page('Not found', '<p>No such page.</p>');
  }
}

function parseForm(body) {
  const out = {};
  for (const [k, v] of new URLSearchParams(String(body || ''))) out[k] = v;
  return out;
}

/**
 * Start the fixture server on 127.0.0.1 (a free port). Returns { base, records, close }.
 * `records` maps a key to the last fields recorded for it.
 */
function startFixtureServer({ port = 0 } = {}) {
  const records = new Map();
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const send = (code, html) => { res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(html); };
    if (parts[0] === 'page' && parts.length === 3) return send(200, renderTemplate(parts[1], parts[2]));
    if (parts[0] === 'submit' && parts.length === 2 && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 1e5) req.destroy(); });
      req.on('end', () => { records.set(parts[1], parseForm(body)); send(200, page('Thank you', '<p>Received.</p>')); });
      return undefined;
    }
    if (parts[0] === 'event' && parts.length === 2) {
      records.set(parts[1], Object.fromEntries(url.searchParams));
      return send(200, 'ok');
    }
    if (parts[0] === 'visited' && parts.length === 2) {
      records.set(parts[1], { visited: 'yes' });
      return send(200, page('Next page', '<p>You made it.</p>'));
    }
    return send(404, page('Not found', ''));
  });
  return new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(port, '127.0.0.1', () => {
      resolve({
        base: `http://127.0.0.1:${srv.address().port}`,
        records,
        close: () => new Promise((r) => srv.close(() => r())),
      });
    });
  });
}

module.exports = { renderTemplate, parseForm, startFixtureServer };
