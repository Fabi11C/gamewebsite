// Prüft Konten und die SchulPilot-Anmeldung (SSO) ohne Cloudflare: Durable Objects und
// der SchulPilot-Server werden im Speicher nachgebaut.
//   node tools/build.mjs && node tools/sso-test.mjs
const root = new URL('..', import.meta.url);
const mod = await import(new URL('dist/worker.js', root).href + '?t=' + Date.now());
const worker = mod.default, { Hub } = mod;

let failed = 0;
const ok = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✗ ') + msg); if (!cond) failed++; };

/* Speicher wie in Durable Objects (get/put/delete mit Einzelwert, Objekt oder Liste) */
class Storage {
  m = new Map();
  async get(k) { return this.m.has(k) ? structuredClone(this.m.get(k)) : undefined; }
  async put(k, v) { if (typeof k === 'object') for (const [a, b] of Object.entries(k)) this.m.set(a, structuredClone(b)); else this.m.set(k, structuredClone(v)); }
  async delete(k) { for (const x of [].concat(k)) this.m.delete(x); }
}
const hub = new Hub({ storage: new Storage() });
const ns = { idFromName: n => n, get: () => ({ fetch: (u, init) => hub.fetch(new Request(u, init)) }) };
const env = { HUB: ns, ROOMS: ns, SSO_SECRET: 'geheim' };

/* SchulPilot-Attrappe: jeder Code steht für eine Person */
const people = { ['a'.repeat(64)]: { id: 'sp-1', name: 'Fabian' }, ['b'.repeat(64)]: { id: 'sp-2', name: 'Lea' } };
const realFetch = globalThis.fetch;
globalThis.fetch = async (u, init) => {
  if (String(u) === 'https://hs.fcerny.dev/api/sso/exchange') {
    if (init.headers['x-sso-secret'] !== 'geheim') return Response.json({ error: 'secret' }, { status: 403 });
    const p = people[JSON.parse(init.body).code];
    return p ? Response.json(p) : Response.json({ error: 'bad code' }, { status: 400 });
  }
  return realFetch(u, init);
};
const call = (path, init = {}) => worker.fetch(new Request('https://games.fcerny.dev' + path, init), env);
const api = async (path, method = 'GET', body, token) => {
  const r = await call('/api/acct/' + path, { method, body: body ? JSON.stringify(body) : undefined, headers: token ? { authorization: 'Bearer ' + token } : {} });
  return { status: r.status, j: await r.json() };
};
async function sso(code) {
  const s = await call('/api/sso/start');
  const loc = new URL(s.headers.get('location')), state = loc.searchParams.get('state');
  const cookie = s.headers.get('set-cookie').split(';')[0];
  const r = await call(`/api/sso/callback?state=${state}&code=${code}`, { headers: { cookie } });
  const html = await r.text(), m = /setItem\("fc-sso-pending",("(?:[^"\\]|\\.)*")\)/.exec(html);
  return { r, html, s, loc, j: m ? JSON.parse(JSON.parse(m[1])) : null };
}

console.log('SSO');
{
  const { s, loc, r, j } = await sso('a'.repeat(64));
  ok(s.status === 302 && loc.origin === 'https://hs.fcerny.dev' && loc.searchParams.get('redirect_uri') === 'https://games.fcerny.dev/api/sso/callback', 'Start leitet zu SchulPilot weiter');
  ok(/HttpOnly/.test(s.headers.get('set-cookie')), 'state-Cookie ist HttpOnly');
  ok(r.status === 200 && j && j.token && j.sp === 1 && j.fresh === 1 && /^Fabian_[0-9A-F]{4}$/.test(j.u), 'erste Anmeldung legt Konto an: ' + (j && j.u));
  const me = await api('me', 'GET', null, j.token);
  ok(me.status === 200 && me.j.sp === 1 && me.j.u === j.u, '/me kennt das SchulPilot-Konto');
  const save = await api('save', 'PUT', { save: { v: 1, prof: { xp: 500 } }, base: 0 }, j.token);
  ok(save.status === 200 && save.j.ok, 'Stand sichern');
  const again = await sso('a'.repeat(64));
  ok(again.j && again.j.u === j.u && again.j.uid === j.uid && !again.j.fresh, 'zweite Anmeldung findet dasselbe Konto');
  const me2 = await api('me', 'GET', null, again.j.token);
  ok(me2.j.save && me2.j.save.prof.xp === 500 && me2.j.at === save.j.at, 'gesicherter Stand ist für das neue Gerät abrufbar');

  const bad = await call(`/api/sso/callback?state=${'c'.repeat(48)}&code=${'a'.repeat(64)}`, { headers: { cookie: 'games_sso=' + 'd'.repeat(48) } });
  ok(bad.status === 400 && (await bad.text()).includes('abgelaufen'), 'falscher state wird abgelehnt');
  const un = await sso('e'.repeat(64));
  ok(un.r.status === 502 && !un.j && un.html.includes('fehlgeschlagen'), 'unbekannter Code: verständliche Fehlerseite');
  const cancel = await call('/api/sso/callback?error=access_denied');
  ok(cancel.status === 400 && (await cancel.text()).includes('abgebrochen'), 'Abbruch bei SchulPilot: Hinweis');
  const off = await worker.fetch(new Request('https://games.fcerny.dev/api/sso/start'), { HUB: ns, ROOMS: ns });
  ok(off.status === 503 && (off.headers.get('content-type') || '').includes('text/html'), 'ohne SSO_SECRET: HTML-Hinweis statt JSON');
  const prov = await call('/api/acct/sso-provision', { method: 'POST', body: JSON.stringify({ id: 'x', name: 'Hacker' }), headers: { 'x-sso-internal': 'VERIFIED_BY_OUTER_WORKER' } });
  ok(prov.status === 404, 'sso-provision ist von außen nicht erreichbar');
  const pwl = await api('login', 'POST', { u: j.u, p: '' });
  ok(pwl.status === 401, 'SchulPilot-Konto lässt sich nicht ohne Passwort anmelden');

  console.log('Umbenennen');
  const rn = await api('rename', 'POST', { u: 'Pixelfuchs' }, again.j.token);
  ok(rn.status === 200 && rn.j.u === 'Pixelfuchs', 'Name geändert');
  const me3 = await api('me', 'GET', null, j.token);
  ok(me3.status === 200 && me3.j.u === 'Pixelfuchs' && me3.j.save.prof.xp === 500, 'altes Token gilt weiter, Stand bleibt');
  const third = await sso('a'.repeat(64));
  ok(third.j && third.j.u === 'Pixelfuchs', 'SchulPilot-Anmeldung findet umbenanntes Konto');
  const lea = await sso('b'.repeat(64));
  const taken = await api('rename', 'POST', { u: 'pixelfuchs' }, lea.j.token);
  ok(taken.status === 409, 'vergebener Name wird abgelehnt');
  ok((await api('check?u=Pixelfuchs')).j.taken === true, 'neuer Name ist geschützt');

  console.log('Löschen');
  const d1 = await api('delete', 'POST', { confirm: 'falsch' }, j.token);
  ok(d1.status === 403, 'Löschen ohne richtige Bestätigung abgelehnt');
  const d2 = await api('delete', 'POST', { confirm: 'pixelfuchs' }, j.token);
  ok(d2.status === 200, 'SchulPilot-Konto gelöscht (Bestätigung per Name)');
  ok((await api('me', 'GET', null, third.j.token)).status === 401, 'alle Geräte abgemeldet');
  const fresh = await sso('a'.repeat(64));
  ok(fresh.j && fresh.j.fresh === 1, 'danach legt SchulPilot wieder ein neues Konto an');
}

console.log('Passwort-Konten');
{
  const reg = await api('register', 'POST', { u: 'Testerin', p: 'sicher123', uid: 'abcdefabcdef' });
  ok(reg.status === 200 && reg.j.token && reg.j.code, 'registrieren');
  const rn = await api('rename', 'POST', { u: 'Testerin2' }, reg.j.token);
  ok(rn.status === 200, 'umbenennen');
  ok((await api('login', 'POST', { u: 'Testerin2', p: 'sicher123' })).status === 200, 'Anmeldung mit neuem Namen');
  ok((await api('login', 'POST', { u: 'Testerin', p: 'sicher123' })).status === 401, 'alter Name gilt nicht mehr');
  ok((await api('delete', 'POST', { confirm: 'testerin2' }, reg.j.token)).status === 403, 'Passwort-Konto braucht weiter das Passwort');
  ok((await api('delete', 'POST', { p: 'sicher123' }, reg.j.token)).status === 200, 'Löschen mit Passwort');
}

console.log(failed ? `\n${failed} Fehler` : '\nAlles in Ordnung');
process.exit(failed ? 1 : 0);
