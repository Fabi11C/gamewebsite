/* ===================== SchulPilot → Spielhalle: Anmeldung (SSO) =====================
   Gegenstelle für die Spielhalle (games.fcerny.dev). Gehört in den SchulPilot-Worker
   „hausaufgaben“ (hs.fcerny.dev). Einbau: siehe schulpilot-sso/README.md.

   Ablauf:
   1. games.fcerny.dev/api/sso/start leitet hierher: GET /api/sso/authorize?state=…&redirect_uri=…
   2. Hier: angemeldet? → „Als <Name> fortfahren“; sonst kleines Anmeldeformular (nutzt /api/login)
   3. Bestätigt → einmaliger Code (2 Minuten gültig) → zurück zu redirect_uri?state=…&code=…
   4. Die Spielhalle tauscht den Code serverseitig ein: POST /api/sso/exchange
      (Header x-sso-secret = gemeinsames Geheimnis SSO_SECRET) → { id, name }

   Benötigt aus dem Worker: J, sha, eq, who, hex (sind dort schon vorhanden) und env.DB.
   Neue Umgebungsvariable (Secret): SSO_SECRET – derselbe Wert wie im Worker „games“. */

const SSO_CLIENTS = { "https://games.fcerny.dev/api/sso/callback": "Spielhalle" };
const SSO_CODE_MS = 120000;

async function ssoTable(env) {
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS sso_codes(code_hash TEXT PRIMARY KEY,user_id INTEGER NOT NULL,state TEXT NOT NULL,redirect_uri TEXT NOT NULL,expires_at INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0)",
  ).run();
}
const ssoEsc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function ssoHtml(title, inner, script) {
  return new Response(
    `<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${ssoEsc(title)} – SchulPilot</title>` +
      `<style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f1f5f0;color:#1b2a22;font:16px/1.5 system-ui,sans-serif;padding:16px}main{width:100%;max-width:400px;background:#fff;border-radius:20px;padding:28px;box-shadow:0 10px 40px -20px #0004}h1{font-size:1.35rem;margin:.2rem 0 .6rem}p{margin:.5rem 0;color:#4a5a50}label{display:block;font-weight:700;font-size:.9rem;margin:12px 0 4px}input{width:100%;padding:12px 14px;border:1px solid #cdd8d0;border-radius:12px;font:inherit}button,.b{display:block;width:100%;margin-top:14px;padding:13px 16px;border:0;border-radius:12px;background:#286b4b;color:#fff;font:700 1rem system-ui,sans-serif;cursor:pointer;text-align:center;text-decoration:none}.s{background:#e7eee9;color:#1b2a22}.e{color:#b42318;font-weight:600;min-height:1.4em}.who{display:flex;align-items:center;gap:12px;padding:12px;border-radius:14px;background:#f1f5f0;margin:12px 0}.who b{font-size:1.05rem}.av{width:42px;height:42px;border-radius:50%;display:grid;place-items:center;background:#286b4b;color:#fff;font-weight:800}small{color:#6b7a70}</style>` +
      `<main><p style="font-size:2.2rem;margin:0">🎓</p>${inner}</main>${script ? "<script>" + script + "</script>" : ""}</html>`,
    { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
}

/* Liefert eine Antwort für /api/sso/…, sonst null */
async function schoolPilotSso(req, env, u, p) {
  if (!p.startsWith("/api/sso/")) return null;
  const m = req.method;

  /* --- 1. Anmeldeseite --- */
  if (p === "/api/sso/authorize" && m === "GET") {
    const state = u.searchParams.get("state") || "",
      redirect = u.searchParams.get("redirect_uri") || "",
      client = SSO_CLIENTS[redirect];
    if (!client || !/^[a-f0-9]{48}$/.test(state))
      return ssoHtml("Ungültige Anfrage", "<h1>Ungültige Anfrage</h1><p>Dieser Anmelde-Link ist unvollständig oder gehört zu keiner bekannten App.</p><a class='b' href='/'>Zu SchulPilot</a>");
    if (!env.SSO_SECRET)
      return ssoHtml("Nicht eingerichtet", "<h1>Noch nicht eingerichtet</h1><p>Die Anmeldung für andere Apps ist bei SchulPilot noch nicht aktiviert.</p>");
    const me = await who(req, env);
    const data = JSON.stringify({ state, redirect_uri: redirect }).replace(/</g, "\\u003c");
    if (me) {
      return ssoHtml(
        "Anmelden bei " + client,
        `<h1>Bei der ${ssoEsc(client)} anmelden</h1><p>Die ${ssoEsc(client)} erhält nur deinen SchulPilot-Namen – keine Hausaufgaben, Noten oder Passwörter.</p>` +
          `<div class="who"><span class="av">${ssoEsc(Array.from(me.name)[0] || "?").toUpperCase()}</span><span><small>Angemeldet als</small><br><b>${ssoEsc(me.name)}</b></span></div>` +
          `<button id="go">Als ${ssoEsc(me.name)} fortfahren</button><button class="s" id="other">Anderes Konto verwenden</button><a class="b s" href="${ssoEsc(redirect)}?error=access_denied">Abbrechen</a><p class="e" id="err" role="alert"></p>`,
        `const D=${data},go=document.getElementById("go"),err=document.getElementById("err");
go.onclick=async()=>{go.disabled=true;go.textContent="Einen Moment …";try{const r=await fetch("/api/sso/approve",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(D)});const j=await r.json();if(!r.ok||!j.url)throw Error(j.error||"Das hat nicht geklappt.");location.replace(j.url)}catch(e){err.textContent=e.message;go.disabled=false;go.textContent="Nochmal versuchen"}};
document.getElementById("other").onclick=async()=>{await fetch("/api/logout",{method:"POST",headers:{"content-type":"application/json"},body:"{}"}).catch(()=>{});location.reload()};`,
      );
    }
    return ssoHtml(
      "Anmelden bei " + client,
      `<h1>Mit SchulPilot bei der ${ssoEsc(client)} anmelden</h1><p>Melde dich mit deinem SchulPilot-Konto an.</p>` +
        `<form id="f"><label for="n">Name</label><input id="n" autocomplete="username" required><label for="pw">Passwort</label><input id="pw" type="password" autocomplete="current-password" required><button>Anmelden</button></form>` +
        `<a class="b s" href="${ssoEsc(redirect)}?error=access_denied">Abbrechen</a><p class="e" id="err" role="alert"></p><p><small>Noch kein Konto? <a href="/">Bei SchulPilot registrieren</a></small></p>`,
      `const f=document.getElementById("f"),err=document.getElementById("err");document.getElementById("n").focus();
f.onsubmit=async e=>{e.preventDefault();const b=f.querySelector("button");b.disabled=true;err.textContent="";try{const r=await fetch("/api/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:document.getElementById("n").value,pw:document.getElementById("pw").value})});const j=await r.json().catch(()=>({}));if(!r.ok)throw Error(j.error||"Anmeldung fehlgeschlagen.");location.reload()}catch(e){err.textContent=e.message;b.disabled=false}};`,
    );
  }

  /* --- 2. Bestätigung: einmaligen Code ausstellen (nur von dieser Seite aus) --- */
  if (p === "/api/sso/approve" && m === "POST") {
    if (req.headers.get("origin") !== u.origin) return J({ error: "Nicht erlaubt." }, 403);
    const me = await who(req, env);
    if (!me) return J({ error: "Bitte melde dich an." }, 401);
    const body = await req.json().catch(() => ({}));
    const state = String(body.state || ""),
      redirect = String(body.redirect_uri || "");
    if (!SSO_CLIENTS[redirect] || !/^[a-f0-9]{48}$/.test(state)) return J({ error: "Ungültige Anfrage." }, 400);
    await ssoTable(env);
    const now = Date.now(),
      code = hex(crypto.getRandomValues(new Uint8Array(32)));
    await env.DB.prepare("DELETE FROM sso_codes WHERE expires_at<?").bind(now).run();
    await env.DB.prepare("INSERT INTO sso_codes(code_hash,user_id,state,redirect_uri,expires_at,used) VALUES(?,?,?,?,?,0)")
      .bind(await sha(code), me.id, state, redirect, now + SSO_CODE_MS)
      .run();
    const back = new URL(redirect);
    back.searchParams.set("state", state);
    back.searchParams.set("code", code);
    return J({ url: back.toString() });
  }

  /* --- 3. Code eintauschen (Server zu Server, mit gemeinsamem Geheimnis) --- */
  if (p === "/api/sso/exchange" && m === "POST") {
    const secret = req.headers.get("x-sso-secret") || "";
    if (!env.SSO_SECRET || !eq(secret, String(env.SSO_SECRET))) return J({ error: "Nicht erlaubt." }, 403);
    const body = await req.json().catch(() => ({}));
    const code = String(body.code || ""),
      state = String(body.state || "");
    if (!/^[a-f0-9]{64}$/.test(code) || !/^[a-f0-9]{48}$/.test(state)) return J({ error: "Ungültiger Code." }, 400);
    await ssoTable(env);
    const h = await sha(code),
      now = Date.now();
    const used = await env.DB.prepare("UPDATE sso_codes SET used=1 WHERE code_hash=? AND state=? AND used=0 AND expires_at>?")
      .bind(h, state, now)
      .run();
    if (!used || !used.meta || used.meta.changes !== 1)
      return J({ error: "Der Code ist ungültig, abgelaufen oder wurde schon benutzt." }, 400);
    const row = await env.DB.prepare("SELECT u.id AS id,u.name AS name FROM sso_codes c JOIN users u ON u.id=c.user_id WHERE c.code_hash=?")
      .bind(h)
      .first();
    if (!row) return J({ error: "Konto nicht gefunden." }, 404);
    return J({ id: String(row.id), name: row.name });
  }
  return J({ error: "Nicht gefunden." }, 404);
}
