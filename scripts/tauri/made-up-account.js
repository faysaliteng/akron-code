'use strict';
// A stand-in for the account side of akroncode.dev, for the walk (tour-yes.js): one account, alice, with everything that
// somebody signed in can do. It answers only while `on` is set, so that every other line of the walk has no account.
// The app is a test build and asks this address because the walk tells it to; a released app asks akroncode.dev only.
function madeUpAccount(port) {
  const user = { email: 'alice@example.test', name: 'Alice' }; const license = { active: true, status: 'lifetime', plan: 'org_comp' }; const inIt = { token: 'made-up-device-token', user, license };
  const sync = { salt: null, sections: {} }; const reviews = new Map(); let hook = null; let asked = 0;
  const no = (code, error) => [code, { ok: false, error }];
  const me = {
    on: false, user, sync, reviews, heard: [], code: '246810', password: 'made-up-password', get hook() { return hook; },
    answer(q, text) {
      const url = new URL(q.url, 'http://127.0.0.1'); const p = url.pathname; const m = q.method; let b = {}; try { b = text ? JSON.parse(text) : {}; } catch (_) { return no(400, 'no JSON'); }
      me.heard.push({ m, p, b });
      if (p === '/slack/auth.test') return [200, { ok: true, team: 'Made up', user: 'alice', user_id: 'U1', bot_id: 'B1', url: 'https://made-up.slack.com/' }];
      if (p.startsWith('/slack/')) return [200, { ok: true, channels: [], messages: [] }];
      if (p === '/api/app/auth/link/start') { asked = 0; return [200, { user_code: 'SIX-SEVEN', poll_token: 'made-up-poll', interval: 1, expires_in: 600, verification_url: `http://127.0.0.1:${port()}/app/link?code=SIX-SEVEN` }]; }
      if (p === '/api/app/auth/link/poll') return b.poll_token !== 'made-up-poll' ? no(403, 'invalid_poll_token') : (asked += 1) < 2 ? [202, { status: 'pending' }] : [200, inIt];
      if (p === '/api/app/auth/start') return [200, { ok: true }];
      if (p === '/api/app/auth/verify') return b.code === me.code && b.email === user.email ? [200, inIt] : no(400, 'bad_code');
      if (p === '/api/app/auth/password') return b.password === me.password && b.email === user.email ? [200, inIt] : no(401, 'bad_credentials');
      if (p === '/api/app/reviews/summary') return [200, { items: Object.fromEntries([...reviews].map(([k, r]) => [k, { average: r.rating, count: 1 }])) }];
      if (p === '/api/app/reviews' && m === 'GET') { const r = reviews.get(url.searchParams.get('key')); return [200, { average: r ? r.rating : 0, count: r ? 1 : 0, reviews: r ? [r] : [], mine: r || null }]; }
      if (!/^Bearer made-up-device-token$/.test(String(q.headers.authorization || ''))) return p.startsWith('/api/app/') ? no(401, 'unauthorized') : null;
      if (p === '/api/app/tiny/complete') return [200, { ok: true, json: { summary: 'Six tomatoes are planted.', prompts: ['Water the tomatoes', 'Count the tomatoes again', 'Plant a seventh one'] } }];
      if (p === '/api/app/license') return [200, { user, license }];
      if (p === '/api/app/reviews' && m === 'PUT') { const r = { key: b.key, rating: b.rating, body: b.body, author: user.name, created_at: new Date().toISOString() }; reviews.set(b.key, r); return [200, { review: r }]; }
      if (p === '/api/app/reviews' && m === 'DELETE') return [200, { ok: true, deleted: reviews.delete(url.searchParams.get('key') || b.key) }];
      if (p === '/api/app/bugbot/hook') { if (m === 'POST') hook = { id: 'hook-1', url: `http://127.0.0.1:${port()}/hook/1`, secret: 'made-up-secret', room: b.room, public_key: b.public_key, active: true }; if (m === 'GET') return [200, { hook }]; if (m === 'DELETE') { hook = null; return [200, { ok: true }]; } return [200, hook]; }
      if (p === '/api/app/sync' && m === 'GET') return [200, { salt: sync.salt, sections: Object.fromEntries(Object.entries(sync.sections).map(([k, v]) => [k, { version: v.version, updated_at: v.updated_at, device_name: v.device_name, size: v.ciphertext.length }])) }];
      if (p === '/api/app/sync' && m === 'DELETE') { const n = Object.keys(sync.sections).length; sync.sections = {}; sync.salt = null; return [200, { ok: true, deleted: n }]; }
      const s = /^\/api\/app\/sync\/(settings|keybindings|skills|commands)$/.exec(p); if (!s) return null; const cur = sync.sections[s[1]];
      if (m === 'GET') return cur ? [200, { section: s[1], ...cur, salt: sync.salt }] : no(404, 'not_found');
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b.ciphertext || '')) return no(400, 'only sealed text is taken'); if (sync.salt && sync.salt !== b.salt) return no(409, 'salt_mismatch');
      const v = cur ? cur.version : 0; if (b.base_version != null && b.base_version !== v) return no(409, 'conflict');
      sync.salt = b.salt; sync.sections[s[1]] = { ciphertext: b.ciphertext, version: v + 1, updated_at: new Date().toISOString(), device_name: 'Made up' }; return [200, { ok: true, version: v + 1 }];
    },
  };
  return me;
}
module.exports = { madeUpAccount };
