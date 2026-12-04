# SchulPilot-Seite der Anmeldung

Die Spielhalle schickt beim Klick auf „Mit SchulPilot anmelden“ zu
`https://hs.fcerny.dev/api/sso/authorize`. Diese Schnittstelle muss im SchulPilot-Worker
(**hausaufgaben**) vorhanden sein. Fehlt sie, antwortet SchulPilot mit
`{"error":"Nicht gefunden."}`.

`sso.js` enthält die drei Endpunkte:

| Pfad | Zweck |
|---|---|
| `GET /api/sso/authorize?state=…&redirect_uri=…` | Seite „Als <Name> fortfahren“ bzw. Anmeldeformular (nutzt das vorhandene `/api/login`) |
| `POST /api/sso/approve` | Stellt einen einmaligen Code aus (2 Minuten gültig, nur gleicher Ursprung) |
| `POST /api/sso/exchange` | Spielhalle tauscht den Code gegen `{id, name}` – nur mit Header `x-sso-secret` |

Erlaubt ist nur die Rücksprungadresse `https://games.fcerny.dev/api/sso/callback`.
Die Spielhalle erfährt nur Kennung und Namen, nichts anderes aus SchulPilot.
Die Tabelle `sso_codes` legt der Code beim ersten Aufruf selbst an.

## Einbauen (Cloudflare-Dashboard → Workers → hausaufgaben → Code bearbeiten)

1. Den ganzen Inhalt von `sso.js` **direkt über** der Zeile
   `async function schoolPilotFetch(req, env) {` einfügen.
2. In `schoolPilotFetch` **direkt vor** der Zeile
   `if (p === "/api/approve-account" && req.method === "GET") {` diese zwei Zeilen einfügen:

   ```js
   const ssoRes = await schoolPilotSso(req, env, u, p);
   if (ssoRes) return ssoRes;
   ```

   Wichtig: Die Zeilen müssen vor der Origin-Prüfung stehen, weil `/api/sso/exchange` von Server zu Server
   ohne `Origin`-Header aufgerufen wird.
3. Speichern und bereitstellen.
4. Unter **Einstellungen → Variablen und Geheimnisse** ein Secret `SSO_SECRET` anlegen. Es muss **genau denselben Wert** haben
   wie `SSO_SECRET` im Worker **games**. Kennst du den Wert nicht mehr, setz in beiden Workern einen neuen,
   z. B. mit `openssl rand -hex 32`.

## Test

`https://hs.fcerny.dev/api/sso/authorize?state=000000000000000000000000000000000000000000000000&redirect_uri=https%3A%2F%2Fgames.fcerny.dev%2Fapi%2Fsso%2Fcallback`
muss die SchulPilot-Anmeldeseite zeigen, nicht mehr „Nicht gefunden“.
