/* ---------- Spielhalle-Server: globale Rangliste + Mehrspieler-Räume ----------
   Läuft im selben Worker wie die Seite. Benötigt zwei Durable-Object-Bindungen
   (HUB → Hub, ROOMS → Room, siehe wrangler.toml). Fehlen sie, antwortet /api mit 503
   und die Seite funktioniert weiter – nur eben ohne Online-Funktionen. */

const J = (o, status = 200) => new Response(JSON.stringify(o), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SEC }
});
const clip = (s, n) => Array.from(String(s == null ? '' : s)).slice(0, n).join('');
/* Namen: Steuer-, Richtungs- und unsichtbare Zeichen raus, Leerraum zusammenfassen */
const cleanName = s => clip(String(s == null ? '' : s).normalize('NFC')
  .replace(/[\u0000-\u001f\u007f-\u009f­​-‏‪-‮⁠-⁯﻿<>]/g, '')
  .replace(/\s+/g, ' ').trim(), 16).trim();
const cleanUid = s => String(s || '').replace(/[^a-z0-9]/gi, '').slice(0, 32);
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

/* Ranglisten: n = Anzahl Stufen, lo = kleiner ist besser, min/max = Plausibilitätsgrenzen */
const LB = {
  xp: { n: 1, max: 1e8 },
  drift: { n: 1, max: 1e5 },
  sprung: { n: 1, max: 1e6 },
  reaktion: { n: 1, lo: 1, min: 100, max: 2000 },
  quiz: { n: 1, max: 10000 },
  poker: { n: 1, max: 1e9 },
  casino: { n: 1, max: 1e9 },
  snake: { n: 3, max: 1e4 },
  '2048': { n: 3, max: 1e7 },
  minesweeper: { n: 3, lo: 1, min: 1, max: 9999 },
  memory: { n: 1, lo: 1, min: 8, max: 999 },
  tictactoe: { n: 1, max: 1e5 },
  schiffe: { n: 3, lo: 1, min: 17, max: 100 },
  viergewinnt: { n: 3, lo: 1, min: 4, max: 21 },
  galgen: { n: 1, max: 1e5 }
};
const TOP = 100;
const ACCT = /^\/api\/acct\/(check|register|login|me|save|logout|delete|reset|rename)$/;

/* SchulPilot-Anmeldung (SSO über hs.fcerny.dev) */
const SSO_BASE = 'https://hs.fcerny.dev', SSO_REDIRECT = 'https://games.fcerny.dev/api/sso/callback';
const escH = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
/* kleine, eigenständige Seite für Weiterleitung und Fehler beim SSO */
function ssoPage(title, text, status, cookie, js) {
  const html = '<!DOCTYPE html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>' + escH(title) + ' – Spielhalle</title>' +
    '<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0a1f;color:#f5f3ff;font:17px/1.5 system-ui,sans-serif;text-align:center;padding:1rem;box-sizing:border-box}main{max-width:28rem}h1{font-size:1.5rem;margin:.4rem 0}p{color:#c9c3ee}a{display:inline-block;margin:.3rem;padding:.6rem 1.1rem;border-radius:.7rem;background:#ffb703;color:#1b1430;font-weight:700;text-decoration:none}a.s{background:#2a2552;color:#f5f3ff}</style>' +
    '<main><p style="font-size:3.2rem;margin:0">' + (js ? '🎓' : '⚠️') + '</p><h1>' + escH(title) + '</h1><p>' + escH(text) + '</p>' +
    (js ? '<script>' + js + '</script>' : '<p><a href="/api/sso/start">Nochmal versuchen</a><a class="s" href="/#konto">Zur Spielhalle</a></p>') + '</main></html>';
  const h = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...SEC };
  if (cookie) h['set-cookie'] = cookie;
  return new Response(html, { status, headers: h });
}

async function api(request, env, url) {
  const p = url.pathname, ok = !!(env && env.HUB && env.ROOMS);
  if (p === '/api/health') return J({ ok });
  if (p === '/api/sso/start' && request.method === 'GET') {
    if (!env.SSO_SECRET) return ssoPage('SchulPilot-Anmeldung ist gerade nicht verfügbar', 'Die Anmeldung mit SchulPilot ist auf diesem Server noch nicht eingerichtet. Du kannst trotzdem spielen oder ein normales Konto benutzen.', 503);
    const state = randHex(24), target = new URL(SSO_BASE + '/api/sso/authorize');
    target.searchParams.set('state', state);
    target.searchParams.set('redirect_uri', SSO_REDIRECT);
    return new Response(null, { status: 302, headers: {
      location: target.toString(),
      'set-cookie': 'games_sso=' + state + '; Max-Age=600; Path=/api/sso/callback; Secure; HttpOnly; SameSite=Lax',
      'cache-control': 'no-store', ...SEC
    }});
  }
  if (p === '/api/sso/callback' && request.method === 'GET') {
    const q = url.searchParams, state = q.get('state') || '', code = q.get('code') || '';
    const cookie = (request.headers.get('cookie') || '').split(';').map(x => x.trim()).find(x => x.startsWith('games_sso='));
    const saved = cookie ? cookie.slice('games_sso='.length) : '';
    const clear = 'games_sso=; Max-Age=0; Path=/api/sso/callback; Secure; HttpOnly; SameSite=Lax';
    if (q.get('error')) return ssoPage('Anmeldung abgebrochen', 'Die Anmeldung bei SchulPilot wurde abgebrochen. Du kannst es jederzeit nochmal versuchen.', 400, clear);
    if (!env.SSO_SECRET || !/^[a-f0-9]{48}$/.test(state) || !/^[a-f0-9]{64}$/.test(code) || !same(saved, state))
      return ssoPage('Anmeldung abgelaufen', 'Die SchulPilot-Anmeldung ist ungültig oder abgelaufen (nach 10 Minuten). Bitte versuch es noch einmal.', 400, clear);
    if (!ok) return ssoPage('Konten nicht verfügbar', 'Die Online-Funktionen sind auf diesem Server noch nicht eingerichtet.', 503, clear);
    try {
      const ex = await fetch(SSO_BASE + '/api/sso/exchange', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-sso-secret': env.SSO_SECRET },
        body: JSON.stringify({ code, state })
      });
      let identity = {};
      try { identity = await ex.json(); } catch (e) {}
      if (!ex.ok || !identity || !identity.id || !identity.name) throw new Error('SchulPilot konnte dein Konto nicht bestätigen.');
      const hub = env.HUB.get(env.HUB.idFromName('global'));
      const pr = await hub.fetch('https://hub/api/acct/sso-provision', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-sso-internal': 'VERIFIED_BY_OUTER_WORKER' },
        body: JSON.stringify({ id: String(identity.id), name: String(identity.name) })
      });
      const account = await pr.json();
      if (!pr.ok || !account.token) throw new Error(account.err || 'Das Spielhalle-Konto konnte nicht angelegt werden.');
      /* Übergabe an die Seite über sessionStorage (gleicher Ursprung); der Spielstand wird danach mit dem Token geholt */
      const payload = { u: account.u, token: account.token, uid: account.uid, c: account.c, sp: 1, fresh: account.fresh ? 1 : 0 };
      const js = 'try{sessionStorage.setItem("fc-sso-pending",' + JSON.stringify(JSON.stringify(payload)) + ')}catch(e){}location.replace("/#konto")';
      return ssoPage('Anmeldung erfolgreich', 'Du wirst zur Spielhalle weitergeleitet …', 200, clear, js.replace(/</g, '\\u003c'));
    } catch (e) {
      return ssoPage('Anmeldung fehlgeschlagen', String((e && e.message) || e).slice(0, 180) + ' Bitte versuch es später nochmal.', 502, clear);
    }
  }
  if (!ok) return J({ err: 'Online-Funktionen sind auf diesem Server noch nicht eingerichtet.' }, 503);
  if (p === '/api/lb' || p === '/api/lb/champs' || ACCT.test(p)) {
    const mt = request.method;
    if (mt !== 'GET' && mt !== 'POST' && mt !== 'PUT') return J({ err: 'Methode nicht erlaubt' }, 405);
    let body;
    if (mt !== 'GET') {
      body = await request.text();
      if (body.length > (p.startsWith('/api/acct/') ? 80000 : 1000)) return J({ err: 'Zu groß' }, 413);
    }
    const hub = env.HUB.get(env.HUB.idFromName('global'));
    return hub.fetch('https://hub' + p + url.search, {
      method: mt, body,
      headers: {
        'content-type': 'application/json', 'x-ip': request.headers.get('cf-connecting-ip') || '',
        authorization: request.headers.get('authorization') || ''
      }
    });
  }
  const m = p.match(/^\/api\/room\/([A-Za-z0-9]{6}|new)$/);
  if (m) {
    if ((request.headers.get('upgrade') || '').toLowerCase() !== 'websocket') return J({ err: 'WebSocket erwartet' }, 426);
    const q = new URLSearchParams(url.search);
    let code = m[1].toUpperCase();
    if (code === 'NEW') {
      const g = q.get('game');
      if (!ROOM_GAMES.includes(g)) return J({ err: 'Unbekanntes Spiel' }, 400);
      code = newCode();
      q.set('create', g);
    } else q.delete('create');
    q.set('code', code);
    const room = env.ROOMS.get(env.ROOMS.idFromName(code));
    return room.fetch(new Request('https://room/ws?' + q, request));
  }
  return J({ err: 'Nicht gefunden' }, 404);
}

/* ===================== Konten ===================== */
/* Benutzername + Passwort, keine E-Mail. Passwörter: PBKDF2-SHA-256 (100.000 Runden,
   mehr erlaubt Workers nicht) mit zufälligem Salt. Sitzungen: zufälliges Token, gespeichert
   wird nur sein SHA-256. Wiederherstellung: einmaliger Code, der bei der Registrierung
   angezeigt wird. */
const USER_RE = /^[A-Za-z0-9ÄÖÜäöüß][A-Za-z0-9ÄÖÜäöüß_.-]{2,15}$/;
const RESERVED = ['admin', 'administrator', 'moderator', 'mod', 'system', 'root', 'support', 'spielhalle', 'gast', 'guest', 'server', 'bot'];
const ITER = 100000, TOKEN_DAYS = 180, MAX_TOKENS = 10, SAVE_MAX = 65536;
const enc = new TextEncoder();
const hex = buf => Array.from(new Uint8Array(buf), x => x.toString(16).padStart(2, '0')).join('');
const randHex = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha = async s => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
async function pbkdf2(pw, saltHex, iter) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  const salt = new Uint8Array(saltHex.match(/../g).map(x => parseInt(x, 16)));
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256));
}
const same = (a, b) => { if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
async function hashPw(pw) { const s = randHex(16); return { s, i: ITER, d: await pbkdf2(pw, s, ITER) }; }
async function checkPw(pw, h) { return !!h && same(await pbkdf2(pw, h.s, h.i), h.d); }
const DUMMY = { s: '00112233445566778899aabbccddeeff', i: ITER, d: '' };
function newRecovery() {
  const r = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(r, x => CODE_CH[x % 32]).join('').replace(/(.{4})(?!$)/g, '$1-');
}
const normRecovery = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const pwErr = p => typeof p !== 'string' || p.length < 8 ? 'Das Passwort braucht mindestens 8 Zeichen.' : p.length > 128 ? 'Das Passwort ist zu lang (höchstens 128 Zeichen).' : '';
function cleanSave(sv) {
  if (sv == null) return null;
  if (typeof sv !== 'object' || Array.isArray(sv)) return undefined;
  return JSON.stringify(sv).length > SAVE_MAX ? undefined : sv;
}

/* ===================== Ranglisten + Konten (ein globales Objekt) ===================== */
class Hub {
  constructor(state) {
    this.state = state;
    this.boards = new Map();
    this.hits = new Map();
  }
  async board(k) {
    let b = this.boards.get(k);
    if (!b) { b = (await this.state.storage.get('b:' + k)) || []; this.boards.set(k, b); }
    return b;
  }
  limited(key, max, win = 60000) {
    const now = Date.now(), h = (this.hits.get(key) || []).filter(t => now - t < win);
    h.push(now); this.hits.set(key, h);
    if (this.hits.size > 5000) this.hits.clear();
    return h.length > max;
  }
  /* angemeldet? → { k, a, th } */
  async auth(req) {
    const m = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.get('authorization') || '');
    if (!m) return null;
    const th = await sha(m[1]), S = this.state.storage, t = await S.get('t:' + th);
    if (!t || t.exp < Date.now()) { if (t) await S.delete('t:' + th); return null; }
    const a = await S.get('a:' + t.k);
    if (!a || !a.tk.includes(th)) { await S.delete('t:' + th); return null; }
    if (t.exp - Date.now() < (TOKEN_DAYS - 30) * 864e5) { t.exp = Date.now() + TOKEN_DAYS * 864e5; await S.put('t:' + th, t); }
    return { k: t.k, a, th };
  }
  /* Token erzeugen (Krypto zuerst, damit danach nur noch Speicherzugriffe folgen –
     so kann keine andere Anfrage zwischen Lesen und Schreiben des Kontos dazwischenkommen) */
  async mkTok() { const tok = randHex(32); return { tok, th: await sha(tok) }; }
  async attach(k, a, th) {
    const S = this.state.storage;
    a.tk.push(th);
    while (a.tk.length > MAX_TOKENS) await S.delete('t:' + a.tk.shift());
    await S.put('t:' + th, { k, exp: Date.now() + TOKEN_DAYS * 864e5 });
  }
  async dropTokens(a) { for (const th of a.tk) await this.state.storage.delete('t:' + th); a.tk = []; }
  async acct(req, op) {
    const S = this.state.storage, ip = 'ip:' + (req.headers.get('x-ip') || '?');
    if (op === 'check') {
      if (this.limited('chk:' + ip, 60)) return J({ err: 'Zu viele Anfragen – kurz warten.' }, 429);
      const u = new URL(req.url).searchParams.get('u') || '', k = u.toLowerCase();
      const valid = USER_RE.test(u) && !RESERVED.includes(k);
      return J({ valid, taken: valid ? !!(await S.get('a:' + k)) : false });
    }
    if (op === 'me') {
      const A = await this.auth(req);
      if (!A) return J({ err: 'Bitte neu anmelden.' }, 401);
      const sv = await S.get('s:' + A.k);
      return J({ u: A.a.u, uid: A.a.uid, c: A.a.c, save: sv ? sv.save : null, at: sv ? sv.at : 0, sp: A.a.provider === 'schoolpilot' ? 1 : 0 });
    }
    if (req.method === 'GET') return J({ err: 'Methode nicht erlaubt' }, 405);
    let d;
    try { d = JSON.parse((await req.text()) || '{}'); } catch (e) { return J({ err: 'Ungültige Daten' }, 400); }
    if (!d || typeof d !== 'object') return J({ err: 'Ungültige Daten' }, 400);

    if (op === 'sso-provision') {
      if (req.headers.get('x-sso-internal') !== 'VERIFIED_BY_OUTER_WORKER') return J({ err: 'Nicht erlaubt.' }, 403);
      const id = String(d.id || '').slice(0, 128), display = cleanName(d.name || 'SchulPilot');
      if (!id) return J({ err: 'Ungültige SchulPilot-ID.' }, 400);
      let k = await S.get('sp:' + id), a = k ? await S.get('a:' + k) : null;
      if (!a) {
        const suffix = (await sha(id)).slice(0, 4).toUpperCase();
        const base = String(d.name || '').replace(/[^A-Za-z0-9ÄÖÜäöüß]/g, '').slice(0, 8) || 'SchulPilot';
        let u = base + '_' + suffix;
        while (await S.get('a:' + u.toLowerCase())) u = base.slice(0, 6) + '_' + randHex(3).toUpperCase();
        k = u.toLowerCase();
        const T = await this.mkTok(), uid = randHex(12);
        a = { u, h: '', rh: '', uid, c: Date.now(), tk: [], provider: 'schoolpilot', externalId: id, displayName: display };
        await this.attach(k, a, T.th);
        await S.put({ ['a:' + k]: a, ['u:' + uid]: k, ['sp:' + id]: k });
        return J({ token: T.tok, u, uid, c: a.c, at: 0, sp: 1, fresh: 1 });
      }
      const T = await this.mkTok();
      await this.attach(k, a, T.th);
      a.displayName = display;
      await S.put('a:' + k, a);
      const sv = await S.get('s:' + k);
      return J({ token: T.tok, u: a.u, uid: a.uid, c: a.c, save: sv ? sv.save : null, at: sv ? sv.at : 0, sp: 1 });
    }
    if (op === 'register') {
      const u = String(d.u || ''), k = u.toLowerCase();
      if (!USER_RE.test(u)) return J({ err: 'Benutzername: 3–16 Zeichen, nur Buchstaben, Ziffern und _ . -' }, 400);
      if (RESERVED.includes(k)) return J({ err: 'Dieser Name ist reserviert.' }, 409);
      const pe = pwErr(d.p); if (pe) return J({ err: pe }, 400);
      if (String(d.p).toLowerCase() === k) return J({ err: 'Das Passwort darf nicht der Benutzername sein.' }, 400);
      const save = cleanSave(d.save); if (save === undefined) return J({ err: 'Spielstand ist zu groß.' }, 413);
      if (this.limited('reg:' + ip, 5, 3600000)) return J({ err: 'Zu viele neue Konten von hier – bitte später nochmal.' }, 429);
      if (await S.get('a:' + k)) return J({ err: 'Der Name ist schon vergeben.' }, 409);
      const code = newRecovery(), h = await hashPw(d.p), rh = await sha(normRecovery(code));
      const T = await this.mkTok();
      /* ab hier nur noch Speicherzugriffe: prüfen und schreiben am Stück */
      let uid = cleanUid(d.uid);
      if (uid.length < 12 || await S.get('u:' + uid)) uid = randHex(12);
      if (await S.get('a:' + k)) return J({ err: 'Der Name ist schon vergeben.' }, 409);
      const a = { u, h, rh, uid, c: Date.now(), tk: [] };
      await this.attach(k, a, T.th);
      const tok = T.tok;
      await S.put({ ['a:' + k]: a, ['u:' + uid]: k });
      const at = save ? Date.now() : 0;
      if (save) await S.put('s:' + k, { save, at });
      return J({ token: tok, u, uid, code, c: a.c, at });
    }
    if (op === 'login' || op === 'reset') {
      const u = String(d.u || '').trim(), k = u.toLowerCase();
      if (this.limited('login:' + ip, 20, 600000) || this.limited('login:u:' + k, 10, 600000)) return J({ err: 'Zu viele Versuche – warte ein paar Minuten.' }, 429);
      if (op === 'reset') { const pe = pwErr(d.p); if (pe) return J({ err: pe }, 400); }
      const a = USER_RE.test(u) ? await S.get('a:' + k) : null;
      let ok;
      if (op === 'login') ok = await checkPw(String(d.p || ''), a ? a.h : DUMMY) && !!a;
      else ok = !!a && same(await sha(normRecovery(d.code)), a.rh);
      if (!ok) return J({ err: op === 'login' ? 'Benutzername oder Passwort stimmt nicht.' : 'Benutzername oder Wiederherstellungscode stimmt nicht.' }, 401);
      let code, h, rh;
      if (op === 'reset') { h = await hashPw(d.p); code = newRecovery(); rh = await sha(normRecovery(code)); }
      const T = await this.mkTok();
      /* ab hier nur noch Speicherzugriffe */
      const cur = await S.get('a:' + k); if (!cur) return J({ err: 'Konto nicht gefunden.' }, 404);
      if (op === 'reset') { await this.dropTokens(cur); cur.h = h; cur.rh = rh; }
      await this.attach(k, cur, T.th); await S.put('a:' + k, cur);
      const sv = await S.get('s:' + k);
      return J({ token: T.tok, u: cur.u, uid: cur.uid, code, c: cur.c, save: sv ? sv.save : null, at: sv ? sv.at : 0, sp: cur.provider === 'schoolpilot' ? 1 : 0 });
    }
    const A = await this.auth(req);
    if (!A) return J({ err: 'Bitte neu anmelden.' }, 401);
    if (op === 'save') {
      if (req.method !== 'PUT') return J({ err: 'Methode nicht erlaubt' }, 405);
      if (this.limited('save:' + A.k, 30)) return J({ err: 'Zu oft gespeichert – kurz warten.' }, 429);
      const save = cleanSave(d.save);
      if (!save) return J({ err: 'Spielstand ist zu groß oder leer.' }, 413);
      /* Ein anderes Gerät hat inzwischen gespeichert: erst dessen Stand einmischen */
      const cur = await S.get('s:' + A.k);
      if (cur && typeof d.base === 'number' && cur.at > d.base) return J({ conflict: true, save: cur.save, at: cur.at });
      const at = Math.max(Date.now(), cur ? cur.at + 1 : 0);
      await S.put('s:' + A.k, { save, at });
      return J({ ok: true, at });
    }
    if (op === 'logout') {
      A.a.tk = A.a.tk.filter(x => x !== A.th);
      await S.delete('t:' + A.th); await S.put('a:' + A.k, A.a);
      return J({ ok: true });
    }
    if (op === 'rename') {
      /* Benutzernamen ändern (z. B. den automatisch vergebenen SchulPilot-Namen) */
      const u = String(d.u || '').trim(), nk = u.toLowerCase();
      if (!USER_RE.test(u)) return J({ err: 'Benutzername: 3–16 Zeichen, nur Buchstaben, Ziffern und _ . -' }, 400);
      if (RESERVED.includes(nk)) return J({ err: 'Dieser Name ist reserviert.' }, 409);
      if (this.limited('ren:' + A.k, 5, 3600000)) return J({ err: 'Zu viele Namensänderungen – bitte später nochmal.' }, 429);
      const a = A.a;
      if (u === a.u) return J({ ok: true, u });
      if (nk !== A.k && await S.get('a:' + nk)) return J({ err: 'Der Name ist schon vergeben.' }, 409);
      a.u = u;
      if (nk !== A.k) {
        const sv = await S.get('s:' + A.k), put = { ['a:' + nk]: a, ['u:' + a.uid]: nk };
        if (sv) put['s:' + nk] = sv;
        if (a.externalId) put['sp:' + a.externalId] = nk;
        for (const th of a.tk) { const t = await S.get('t:' + th); if (t) { t.k = nk; put['t:' + th] = t; } }
        await S.put(put);
        await S.delete(['a:' + A.k, 's:' + A.k]);
      } else await S.put('a:' + nk, a);
      /* Ranglisten-Einträge gleich mit umbenennen */
      for (const g of Object.keys(LB)) for (let l = 0; l < LB[g].n; l++) {
        const key = g + ':' + l, b = await this.board(key), e = b.find(x => x.u === a.uid);
        if (e && e.n !== u) { e.n = u; await S.put('b:' + key, b); }
      }
      return J({ ok: true, u });
    }
    if (op === 'delete') {
      if (this.limited('login:u:' + A.k, 10, 600000)) return J({ err: 'Zu viele Versuche – warte ein paar Minuten.' }, 429);
      /* SchulPilot-Konten haben kein Passwort: Bestätigung durch Eintippen des Benutzernamens */
      if (A.a.provider === 'schoolpilot' && !A.a.h) {
        if (String(d.confirm || '').trim().toLowerCase() !== A.k) return J({ err: 'Bitte tippe zur Bestätigung deinen Benutzernamen ein.' }, 403);
      } else if (!(await checkPw(String(d.p || ''), A.a.h))) return J({ err: 'Das Passwort stimmt nicht.' }, 403);
      const a = await S.get('a:' + A.k); if (!a) return J({ ok: true });
      await this.dropTokens(a);
      await S.delete(['a:' + A.k, 's:' + A.k, 'u:' + a.uid]);
      if (a.externalId) await S.delete('sp:' + a.externalId);
      for (const g of Object.keys(LB)) for (let l = 0; l < LB[g].n; l++) {
        const key = g + ':' + l, b = await this.board(key), i = b.findIndex(e => e.u === a.uid);
        if (i >= 0) { b.splice(i, 1); await S.put('b:' + key, b); }
      }
      return J({ ok: true });
    }
    return J({ err: 'Nicht gefunden' }, 404);
  }
  async fetch(req) {
    const url = new URL(req.url), q = url.searchParams;
    if (url.pathname.startsWith('/api/acct/')) return this.acct(req, url.pathname.slice(10));
    if (url.pathname === '/api/lb/champs') {
      const out = {};
      for (const g of Object.keys(LB)) for (let l = 0; l < LB[g].n; l++) {
        const b = await this.board(g + ':' + l);
        if (b[0]) out[g + ':' + l] = { n: b[0].n, v: b[0].v, c: b.length, ac: b[0].ac || undefined };
      }
      return J({ champs: out });
    }
    if (req.method === 'GET') {
      const g = q.get('g'), L = LB[g];
      if (!L) return J({ err: 'Unbekanntes Spiel' }, 400);
      const l = Math.min(L.n - 1, Math.max(0, q.get('l') | 0)), u = cleanUid(q.get('u')),
        n = Math.min(TOP, Math.max(1, q.get('n') | 0 || 25)), b = await this.board(g + ':' + l),
        mi = u ? b.findIndex(e => e.u === u) : -1;
      return J({
        g, l, lo: !!L.lo, total: b.length,
        top: b.slice(0, n).map((e, i) => ({ r: i + 1, n: e.n, v: e.v, t: e.t, ac: e.ac || undefined, me: e.u === u || undefined })),
        me: mi < 0 ? null : { r: mi + 1, v: b[mi].v, n: b[mi].n }
      });
    }
    if (req.method !== 'POST') return J({ err: 'Methode nicht erlaubt' }, 405);
    let d;
    try { d = JSON.parse(await req.text()); } catch (e) { return J({ err: 'Ungültige Daten' }, 400); }
    const L = LB[d && d.g];
    if (!L) return J({ err: 'Unbekanntes Spiel' }, 400);
    let u = cleanUid(d.u), name = cleanName(d.n), ac = 0;
    const l = d.l | 0, v = Math.round(+d.v);
    /* angemeldet: Name und Kennung kommen vom Konto */
    if (req.headers.get('authorization')) {
      const A = await this.auth(req);
      if (!A) return J({ err: 'Bitte neu anmelden.', relogin: true }, 401);
      u = A.a.uid; name = A.a.u; ac = 1;
    }
    if (u.length < 8) return J({ err: 'Ungültige Kennung' }, 400);
    if (Array.from(name).length < 2) return J({ err: 'Der Name braucht mindestens 2 Zeichen.' }, 400);
    if (l < 0 || l >= L.n || !Number.isFinite(v) || v < (L.min || 1) || v > L.max) return J({ err: 'Wert nicht plausibel' }, 422);
    if (this.limited('ip:' + (req.headers.get('x-ip') || '?'), 80) || this.limited('u:' + u, 40)) return J({ err: 'Zu viele Einträge – kurz warten.' }, 429);
    /* Gäste dürfen keinen Namen benutzen, der einem Konto gehört */
    if (!ac) {
      if (await this.state.storage.get('u:' + u)) return J({ err: 'Bitte neu anmelden.', relogin: true }, 401);
      const owner = await this.state.storage.get('a:' + name.toLowerCase());
      if (owner && owner.uid !== u) return J({ err: 'Der Name „' + owner.u + '“ gehört zu einem Konto.', taken: true }, 409);
    }
    const k = d.g + ':' + l, b = await this.board(k), better = (a, c) => L.lo ? a < c : a > c;
    let e = b.find(x => x.u === u), changed = false;
    if (e) {
      if (e.n !== name) { e.n = name; changed = true; }
      if ((e.ac || 0) !== ac) { if (ac) e.ac = 1; else delete e.ac; changed = true; }
      if (better(v, e.v)) { e.v = v; e.t = Date.now(); changed = true; }
    } else if (b.length < TOP || better(v, b[b.length - 1].v)) {
      e = { u, n: name, v, t: Date.now() };
      if (ac) e.ac = 1;
      b.push(e); changed = true;
    }
    if (changed) {
      b.sort((a, c) => L.lo ? a.v - c.v || a.t - c.t : c.v - a.v || a.t - c.t);
      if (b.length > TOP) b.length = TOP;
      await this.state.storage.put('b:' + k, b);
    }
    const r = b.findIndex(x => x.u === u);
    return J({ ok: true, rank: r < 0 ? null : r + 1, best: r < 0 ? null : b[r].v, total: b.length });
  }
}

/* ===================== Mehrspieler-Räume ===================== */
const ROOM_GAMES = ['ttt', 'four', 'draw', 'quiz'];
const NEED = { ttt: 2, four: 2, draw: 2, quiz: 1 };
const CODE_CH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newCode() {
  const r = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(r, x => CODE_CH[x % 32]).join('');
}
const norm = s => String(s).toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z]/g, '');
function lev(a, b) {
  if (Math.abs(a.length - b.length) > 1) return 2;
  let p = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const c = [i];
    for (let j = 1; j <= b.length; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    p = c;
  }
  return p[b.length];
}
const T3 = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
function four4(b, i) {
  const r = Math.floor(i / 7), c = i % 7, s = b[i];
  for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
    const line = [i];
    for (const k of [1, -1]) {
      let rr = r + dr * k, cc = c + dc * k;
      while (rr >= 0 && rr < 6 && cc >= 0 && cc < 7 && b[rr * 7 + cc] === s) { line.push(rr * 7 + cc); rr += dr * k; cc += dc * k; }
    }
    if (line.length >= 4) return line;
  }
  return null;
}
const WORDS = ('Haus Baum Sonne Mond Stern Auto Fahrrad Hund Katze Fisch Vogel Blume Apfel Banane Birne Kirsche Erdbeere Ananas Karotte Pilz ' +
  'Brille Hut Schuh Socke Hose Krone Schlüssel Tür Fenster Leiter Brücke Burg Zelt Schiff Boot Flugzeug Rakete Zug Bus Traktor ' +
  'Luftballon Drache Regenschirm Wolke Regenbogen Blitz Schneemann Tannenbaum Geschenk Kerze Torte Eis Pizza Brezel Tasse Flasche ' +
  'Gabel Löffel Topf Lampe Uhr Wecker Telefon Handy Computer Fernseher Kamera Gitarre Trommel Klavier Glocke Fußball Würfel Herz ' +
  'Buch Stift Schere Brief Koffer Rucksack Zahnbürste Bett Stuhl Tisch Sofa Badewanne Spinne Schnecke Schmetterling Biene ' +
  'Marienkäfer Schlange Frosch Ente Huhn Ei Pferd Kuh Schwein Schaf Elefant Giraffe Löwe Affe Hase Maus Igel Eule Pinguin Wal ' +
  'Hai Krake Krokodil Dinosaurier Einhorn Gespenst Roboter Pirat König Zauberer Ritter Hexe Insel Vulkan Berg Wasserfall Strand ' +
  'Leuchtturm Anker Kaktus Palme Blatt Feuer Schneeflocke Mund Auge Nase Ohr Hand Fuß Zahn Skelett Muschel Seestern Pyramide ' +
  'Ampel Zaun Briefkasten Schaukel Rutsche Riesenrad Kürbis Zitrone Hamburger Pommes Sandwich Lolli Bleistift Laptop Kopfhörer ' +
  'Mikrofon Fernglas Lupe Kompass Landkarte Schatzkiste Pfeil Bogen Schwert Schild Fackel Iglu Kirche Turm Mühle Windrad Kran ' +
  'Bagger Feuerwehrauto Hubschrauber Ufo Planet Astronaut Kaninchen Hamster Papagei Qualle Tintenfisch Seepferdchen Bär Fuchs ' +
  'Wolf Zebra Kamel Nashorn Koala Panda Flamingo Storch Biber Waschbär Raupe Ameise Spinnennetz Sonnenblume Rose Tulpe Pilz').split(' ')
  .filter((w, i, a) => a.indexOf(w) === i);

class Room {
  constructor(state) {
    this.state = state;
    this.reset();
  }
  reset() {
    for (const p of this.players || []) { const w = p.ws; p.ws = null; if (w) try { w.close(4002, 'Raum geschlossen'); } catch (e) {} }
    clearInterval(this.iv); clearInterval(this.idleIv); clearTimeout(this.emptyT);
    Object.assign(this, { code: '', game: '', players: [], host: '', phase: 'lobby', g: null, n: 0, iv: 0, idleIv: 0, emptyT: 0, strokes: [], pts: 0, starter: 1, act: Date.now() });
  }
  async fetch(req) {
    const q = new URL(req.url).searchParams;
    if ((req.headers.get('upgrade') || '').toLowerCase() !== 'websocket') return new Response('WebSocket erwartet', { status: 426 });
    const [client, ws] = Object.values(new WebSocketPair());
    ws.accept();
    const res = new Response(null, { status: 101, webSocket: client });
    const fail = m => { try { ws.send(JSON.stringify({ t: 'err', m, fatal: 1 })); ws.close(4004, 'Abgelehnt'); } catch (e) {} return res; };
    const create = q.get('create'), uid = cleanUid(q.get('uid'));
    if (create) {
      if (this.game) return fail('Der Code ist zufällig schon vergeben – bitte nochmal versuchen.');
      if (!ROOM_GAMES.includes(create)) return fail('Unbekanntes Spiel.');
      this.reset();
      this.game = create; this.code = q.get('code') || '';
      this.idleIv = setInterval(() => { if (Date.now() - this.act > 30 * 60e3) this.reset(); }, 60e3);
    } else if (!this.game) return fail('Raum nicht gefunden. Stimmt der Code? Räume verfallen, wenn alle gegangen sind.');
    clearTimeout(this.emptyT);
    let p = uid && this.players.find(x => x.uid === uid);
    if (p) {
      if (p.ws) { const o = p.ws; p.ws = null; try { o.send(JSON.stringify({ t: 'err', m: 'Du bist diesem Raum in einem anderen Fenster beigetreten.', fatal: 1 })); o.close(4001, 'Anderes Fenster'); } catch (e) {} }
    } else {
      if (this.players.length >= 8) return fail('Der Raum ist voll (höchstens 8 Spieler).');
      p = { id: 'p' + (++this.n), uid: uid || 'x' + this.n, name: '', score: 0, ws: null, tk: 40, tt: Date.now() };
      this.players.push(p);
    }
    let nm = cleanName(q.get('name'));
    if (Array.from(nm).length < 2) nm = 'Gast ' + p.id.slice(1);
    const taken = s => this.players.some(x => x !== p && x.name.toLowerCase() === s.toLowerCase());
    for (let i = 2, b = nm; taken(nm); i++) nm = clip(b, 13) + ' ' + i;
    p.name = nm;
    p.ws = ws;
    this.act = Date.now();
    if (this.phase === 'play' && (this.game === 'draw' || this.game === 'quiz') && this.online().length === 1) this.tickOn();
    if (!this.on(this.host)) this.host = p.id;
    ws.addEventListener('message', e => this.msg(p, ws, e.data));
    const bye = () => this.leave(p, ws);
    ws.addEventListener('close', bye);
    ws.addEventListener('error', bye);
    this.feed({ k: 'sys', m: p.name + ' ist dabei' });
    this.push();
    if (this.strokes.length) this.send(p, { t: 'strokes', list: this.strokes });
    return res;
  }
  on(id) { const p = this.players.find(x => x.id === id); return p && p.ws ? p : null; }
  online() { return this.players.filter(p => p.ws); }
  send(p, o) { if (p.ws) try { p.ws.send(typeof o === 'string' ? o : JSON.stringify(o)); } catch (e) {} }
  all(o, skip) { const s = JSON.stringify(o); for (const p of this.players) if (p !== skip) this.send(p, s); }
  feed(f) { this.all({ t: 'feed', ...f }); }
  push() { const now = Date.now(); for (const p of this.players) if (p.ws) this.send(p, this.view(p, now)); }
  view(p, now) {
    return {
      t: 'st', code: this.code, game: this.game, phase: this.phase, host: this.host, you: p.id, now,
      ps: this.players.map(x => ({ id: x.id, n: x.name, s: x.score, on: !!x.ws })),
      g: this.g ? this['v_' + this.game](p) : null
    };
  }
  leave(p, ws) {
    if (p.ws !== ws) return;
    p.ws = null;
    if (this.phase === 'lobby') this.players = this.players.filter(x => x !== p);
    this.feed({ k: 'sys', m: p.name + ' ist gegangen' });
    if (this.host === p.id) { const h = this.online()[0]; this.host = h ? h.id : ''; }
    if (this.phase === 'play' && this['l_' + this.game]) this['l_' + this.game](p);
    if (!this.online().length) {
      clearInterval(this.iv);
      this.emptyT = setTimeout(() => { if (!this.online().length) this.reset(); }, 90e3);
      return;
    }
    this.push();
  }
  msg(p, ws, data) {
    if (p.ws !== ws || typeof data !== 'string' || data.length > 12000) return;
    const now = Date.now();
    p.tk = Math.min(40, p.tk + (now - p.tt) * .04); p.tt = now;
    if (p.tk < 1) return;
    p.tk--;
    let m;
    try { m = JSON.parse(data); } catch (e) { return; }
    if (!m || typeof m.t !== 'string') return;
    this.act = now;
    if (m.t === 'start') return this.start(p, m.g);
    if (m.t === 'lobby') {
      if (p.id !== this.host) return;
      clearInterval(this.iv);
      this.phase = 'lobby'; this.g = null; this.strokes = [];
      this.players = this.players.filter(x => x.ws);
      this.all({ t: 'clr' });
      return this.push();
    }
    if (m.t === 'emo') return this.all({ t: 'emo', who: p.id, e: Math.abs(m.e | 0) % 8 });
    if (m.t === 'ping') return this.send(p, { t: 'pong', now });
    if (this.phase === 'play' && this.g) { const f = this['m_' + this.game]; if (f) f.call(this, p, m, now); }
  }
  start(p, g) {
    if (this.phase === 'play') return;
    const change = g && g !== this.game;
    if (change) {
      if (p.id !== this.host || !ROOM_GAMES.includes(g)) return;
      this.game = g; this.g = null; this.phase = 'lobby';
    } else if (p.id !== this.host && this.phase !== 'over') return;
    this.players = this.players.filter(x => x.ws);
    if (this.online().length < NEED[this.game]) {
      if (change) this.push();
      return this.send(p, { t: 'err', m: 'Dafür braucht ihr mindestens ' + NEED[this.game] + ' Spieler. Schick den Code an deine Freunde!' });
    }
    if (change || this.game === 'draw' || this.game === 'quiz' || this.last !== this.game) for (const x of this.players) x.score = 0;
    this.last = this.game;
    clearInterval(this.iv);
    this.phase = 'play'; this.strokes = []; this.all({ t: 'clr' });
    this['s_' + this.game]();
    this.push();
  }
  over() { clearInterval(this.iv); this.phase = 'over'; }
  tickOn() { clearInterval(this.iv); this.iv = setInterval(() => this.tick(), 250); }
  tick() { const f = this['t_' + this.game]; if (f && this.phase === 'play' && this.g) f.call(this, Date.now()); }

  /* ----- Tic-Tac-Toe und Vier gewinnt: zwei Plätze, Gewinner bleibt sitzen ----- */
  seat(size) {
    const on = this.online();
    this.starter ^= 1;
    this.g = { b: Array(size).fill(-1), seats: [on[0].id, on[1].id], turn: this.starter, win: null, last: -1 };
  }
  s_ttt() { this.seat(9); }
  s_four() { this.seat(42); }
  v_ttt() { return this.g; }
  v_four() { return this.g; }
  m_ttt(p, m) { this.move(p, m.i | 0, i => i >= 0 && i < 9 && this.g.b[i] < 0 ? i : -1, (b, i) => { const l = T3.find(l => l.every(k => b[k] === b[i])); return l || null; }); }
  m_four(p, m) {
    this.move(p, m.c | 0, c => {
      if (c < 0 || c > 6) return -1;
      for (let r = 5; r >= 0; r--) if (this.g.b[r * 7 + c] < 0) return r * 7 + c;
      return -1;
    }, four4);
  }
  move(p, x, cell, line) {
    const g = this.g;
    if (g.win || g.seats[g.turn] !== p.id) return;
    const i = cell(x);
    if (i < 0) return;
    g.b[i] = g.turn; g.last = i;
    const l = line(g.b, i);
    if (l) {
      g.win = { s: g.turn, line: l };
      p.score++;
      if (this.online().length > 2) {
        const loser = this.players.find(x => x.id === g.seats[1 - g.turn]);
        this.players = this.players.filter(x => x !== loser).concat(loser);
      }
      this.over();
    } else if (!g.b.includes(-1)) { g.win = { s: -1, line: [] }; this.over(); }
    else g.turn ^= 1;
    this.push();
  }
  l_ttt(p) { this.abandon(p); }
  l_four(p) { this.abandon(p); }
  abandon(p) {
    const g = this.g;
    if (!g || g.win || !g.seats.includes(p.id)) return;
    const s = g.seats.indexOf(p.id), w = this.players.find(x => x.id === g.seats[1 - s]);
    g.win = { s: 1 - s, line: [], left: p.name };
    if (w) w.score++;
    this.over();
  }

  /* ----- Zeichnen & Raten ----- */
  s_draw() {
    const ids = this.online().map(p => p.id), rounds = ids.length <= 4 ? 2 : 1;
    this.g = { turns: Array.from({ length: rounds }, () => ids).flat(), ti: -1, stage: '', drawer: '', word: '', choices: [], ends: 0, t0: 0, guessed: [], rev: [], used: [] };
    this.nextTurn();
    this.tickOn();
  }
  nextTurn() {
    const g = this.g;
    do g.ti++; while (g.ti < g.turns.length && !this.on(g.turns[g.ti]));
    if (g.ti >= g.turns.length || this.online().length < 2) { g.stage = 'end'; this.over(); return; }
    const pool = shuffle(WORDS.filter(w => !g.used.includes(w)));
    Object.assign(g, { stage: 'pick', drawer: g.turns[g.ti], word: '', choices: pool.slice(0, 3), ends: Date.now() + 15000, guessed: [], rev: [] });
    this.strokes = []; this.all({ t: 'clr' });
  }
  pick(i) {
    const g = this.g;
    g.word = g.choices[i] || g.choices[0]; g.used.push(g.word);
    g.stage = 'draw'; g.t0 = Date.now(); g.ends = g.t0 + 80000;
  }
  reveal() { const g = this.g; g.stage = 'reveal'; g.ends = Date.now() + 5000; }
  t_draw(now) {
    const g = this.g;
    if (g.stage === 'pick' && now >= g.ends) { this.pick(0); this.push(); }
    else if (g.stage === 'draw') {
      const left = g.ends - now, idx = [...g.word].map((c, i) => /[^\s-]/.test(c) && !g.rev.includes(i) ? i : -1).filter(i => i >= 0);
      if (now >= g.ends) { this.reveal(); this.push(); }
      else if ((left < 40000 && !g.rev.length && idx.length > 2) || (left < 20000 && g.rev.length < 2 && idx.length > 3)) {
        g.rev.push(idx[Math.floor(Math.random() * idx.length)]); this.push();
      }
    } else if (g.stage === 'reveal' && now >= g.ends) { this.nextTurn(); this.push(); }
  }
  knows(p) { const g = this.g; return g.stage === 'reveal' || g.stage === 'end' || p.id === g.drawer || g.guessed.includes(p.id); }
  v_draw(p) {
    const g = this.g, k = this.knows(p);
    return {
      stage: g.stage, drawer: g.drawer, turn: g.ti + 1, total: g.turns.length, ends: g.ends, dur: g.stage === 'pick' ? 15000 : g.stage === 'draw' ? 80000 : 5000,
      guessed: g.guessed, word: k ? g.word : null,
      mask: g.word ? [...g.word].map((c, i) => /[\s-]/.test(c) || k || g.rev.includes(i) ? c : '_') : null,
      choices: p.id === g.drawer && g.stage === 'pick' ? g.choices : null
    };
  }
  m_draw(p, m, now) {
    const g = this.g, dr = p.id === g.drawer;
    if (m.t === 'pick' && dr && g.stage === 'pick') { this.pick(m.i | 0); return this.push(); }
    if (m.t === 's' && dr && g.stage === 'draw' && Array.isArray(m.p)) {
      const pts = m.p.slice(0, 400).map((v, i) => Math.max(0, Math.min(i % 2 ? 750 : 1000, Math.round(+v) || 0)));
      if (pts.length < 2 || this.pts + pts.length > 60000) return;
      if (pts.length % 2) pts.pop();
      const id = m.id | 0, last = this.strokes[this.strokes.length - 1];
      const s = { id, c: Math.abs(m.c | 0) % 16, w: Math.abs(m.w | 0) % 4, p: pts };
      if (last && last.id === id) last.p.push(...pts); else this.strokes.push({ ...s, p: pts.slice() });
      this.pts += pts.length;
      return this.all({ t: 's', ...s }, p);
    }
    if (m.t === 'undo' && dr && g.stage === 'draw') { const s = this.strokes.pop(); if (s) this.pts -= s.p.length; return this.all({ t: 'undo' }, p); }
    if (m.t === 'clr' && dr && g.stage === 'draw') { this.strokes = []; this.pts = 0; return this.all({ t: 'clr' }, p); }
    if (m.t === 'g') {
      const txt = clip(String(m.m || '').replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮]/g, ''), 40).trim();
      if (!txt) return;
      if (g.stage === 'draw' && !dr && !g.guessed.includes(p.id)) {
        const a = norm(txt), w = norm(g.word);
        if (a && a === w) {
          const pts = 50 + Math.round(250 * Math.max(0, g.ends - now) / 80000);
          p.score += pts; g.guessed.push(p.id);
          const d = this.players.find(x => x.id === g.drawer);
          if (d) d.score += 50;
          this.feed({ k: 'ok', who: p.id, m: '+' + pts });
          if (this.online().every(x => x.id === g.drawer || g.guessed.includes(x.id))) this.reveal();
          return this.push();
        }
        if (w.length >= 4 && lev(a, w) === 1) return this.send(p, { t: 'feed', k: 'close', m: txt });
      }
      const f = JSON.stringify({ t: 'feed', k: 'msg', who: p.id, m: txt });
      if (g.stage === 'draw' && this.knows(p)) { for (const x of this.players) if (this.knows(x)) this.send(x, f); }
      else for (const x of this.players) this.send(x, f);
    }
  }
  l_draw(p) {
    const g = this.g;
    if ((g.stage === 'pick' || g.stage === 'draw') && p.id === g.drawer) this.reveal();
    else if (g.stage === 'draw' && this.online().every(x => x.id === g.drawer || g.guessed.includes(x.id))) this.reveal();
    if (this.online().length < 2 && g.stage !== 'end') { g.stage = 'end'; this.over(); }
  }

  /* ----- Quiz-Duell ----- */
  s_quiz() {
    const qs = shuffle(QUIZ.map((_, i) => i)).slice(0, 10);
    this.g = { qs, i: -1, n: qs.length, stage: '', ends: 0, cur: null, picks: {}, at: {}, gain: {} };
    this.nextQ();
    this.tickOn();
  }
  nextQ() {
    const g = this.g;
    g.i++;
    if (g.i >= g.n) { g.stage = 'end'; g.cur = null; this.over(); return; }
    const [c, q, a] = QUIZ[g.qs[g.i]], o = shuffle([0, 1, 2, 3]);
    g.cur = { c, q, a: o.map(k => a[k]), ok: o.indexOf(0) };
    Object.assign(g, { stage: 'q', ends: Date.now() + 15000, picks: {}, at: {}, gain: {} });
  }
  qReveal() {
    const g = this.g;
    for (const id in g.picks) if (g.picks[id] === g.cur.ok) {
      const p = this.players.find(x => x.id === id), pts = 500 + Math.round(500 * Math.max(0, g.ends - g.at[id]) / 15000);
      g.gain[id] = pts; if (p) p.score += pts;
    }
    g.stage = 'reveal'; g.ends = Date.now() + 4500;
  }
  t_quiz(now) {
    const g = this.g;
    if (g.stage === 'q' && now >= g.ends) { this.qReveal(); this.push(); }
    else if (g.stage === 'reveal' && now >= g.ends) { this.nextQ(); this.push(); }
  }
  v_quiz(p) {
    const g = this.g, r = g.stage === 'reveal';
    return {
      stage: g.stage, i: g.i + 1, n: g.n, ends: g.ends, dur: r ? 4500 : 15000,
      q: g.cur ? { c: g.cur.c, q: g.cur.q, a: g.cur.a } : null,
      done: Object.keys(g.picks), mine: g.picks[p.id] ?? null,
      ok: r ? g.cur.ok : null, picks: r ? g.picks : null, gain: r ? g.gain : null
    };
  }
  m_quiz(p, m, now) {
    const g = this.g, i = m.i | 0;
    if (m.t !== 'a' || g.stage !== 'q' || p.id in g.picks || i < 0 || i > 3) return;
    g.picks[p.id] = i; g.at[p.id] = now;
    if (this.online().every(x => x.id in g.picks)) this.qReveal();
    this.push();
  }
  l_quiz() {
    const g = this.g;
    if (g.stage === 'q' && this.online().every(x => x.id in g.picks)) this.qReveal();
  }
}
