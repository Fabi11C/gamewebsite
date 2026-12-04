# Spielhalle – games.fcerny.dev

14 Browserspiele in einem einzigen Cloudflare Worker, mit allem, was eine Gaming-Plattform braucht:

- **Spiele:** Würfelsprung (Ein-Knopf-Läufer), Quiz-Duell gegen Bots, Reaktionstest, Nachtdrift (3D und Vollbild), Poker gegen Bots, Casino (Blackjack, Automat, Roulette, Hoch/Tief, Würfel), Snake, 2048 (3×3, 4×4, 5×5), Minesweeper, Memory, Tic-Tac-Toe, Schiffe versenken, Vier gewinnt, Galgenmännchen.
- **Plattform:** XP und Level mit Titeln, 28 Erfolge, drei Tagesaufgaben pro Tag (für alle gleich), Tagesbonus mit Serie, Favoriten, Kategorien, Profil mit Spitzname und Avatar, dunkles Gaming-Design als Standard (Hell und Auto bleiben wählbar).
- **Online:** weltweite Rangliste (Bestwerte je Spiel und Stufe plus Spieler-Level) und Mehrspieler-Räume mit Einladungscode für bis zu 8 Spieler: Zeichnen & Raten, Quiz-Duell, Tic-Tac-Toe und Vier gewinnt.
- **Konten (freiwillig):** Knopf oben rechts auf der Startseite. Registrierung nur mit Benutzername und Passwort, keine E-Mail. Der Fortschritt (XP, Erfolge, Rekorde, Tagesserie, Spielgeld) wird automatisch synchronisiert und auf anderen Geräten zusammengeführt (es zählt jeweils der bessere Wert). Der Name ist in der Rangliste geschützt und bekommt einen ✓. Für vergessene Passwörter gibt es einen einmalig angezeigten Wiederherstellungscode. Abmelden sichert den Stand und leert das Gerät (gut für geteilte Rechner).
- **Mit SchulPilot anmelden:** Großer Knopf auf der Konto-Seite. Beim ersten Mal wird automatisch ein Spielhalle-Konto angelegt und der Gast-Fortschritt übernommen; auf weiteren Geräten wird der gesicherte Stand geladen und zusammengeführt. Der automatisch vergebene Name (z. B. `Fabian_2F63`) lässt sich unter „Benutzernamen ändern“ anpassen. Löschen bestätigt man bei SchulPilot-Konten durch Eintippen des Namens (es gibt kein Passwort).

Ohne Konto bleiben Fortschritt, Rekorde und Spielgeld im `localStorage` des Geräts. Rangliste, Räume und Konten laufen über den Server (Cloudflare Durable Objects). Ohne Server funktioniert alles andere weiter, auch offline.

**Nur Spielgeld:** Casino und Poker nutzen ein gemeinsames Konto mit Fantasie-Chips (Start 1.000, Nachschub per Knopf, Tagesbonus). Es gibt nichts zu kaufen und nichts auszuzahlen.

## Aufbau

| Pfad | Inhalt |
|---|---|
| `src/index.html` | Die komplette Seite (HTML, CSS, alle Spiele, Profil, Rangliste, Räume) – **hier wird bearbeitet** |
| `src/server.js` | Server-Teil: `/api/…`, Durable Objects `Hub` (Rangliste und Konten) und `Room` (Mehrspieler) |
| `src/quiz.json` | Fragen für das Quiz-Duell (Kategorie, Frage, richtige Antwort zuerst + drei falsche) |
| `src/sw.js` | Service Worker für Offline-Nutzung (Netzwerk zuerst, Cache nur ohne Verbindung) |
| `src/icon.svg`, `assets/icon-*.png` | App-Icon (`node tools/icons.mjs`) |
| `tools/build.mjs` | Baut alles zu **einer** Datei: `dist/worker.js` |
| `tools/smoke-test.mjs` | Startet den Worker lokal und spielt alle Spiele automatisch an |
| `tools/sso-test.mjs` | Prüft Konten, Umbenennen und die SchulPilot-Anmeldung mit nachgebautem Speicher (ohne Cloudflare) |
| `schulpilot-sso/` | Gegenstelle für den SchulPilot-Worker (hs.fcerny.dev) samt Einbau-Anleitung – ohne sie meldet SchulPilot „Nicht gefunden“ |
| `wrangler.toml` | Worker-Name und die beiden Durable-Object-Bindungen |
| `original/worker.js` | Der Worker vor der Überarbeitung (Stand 26.11.2026) zum Zurückrollen |

## Bauen, testen, veröffentlichen

```bash
node tools/build.mjs
```

```bash
node tools/smoke-test.mjs
```

```bash
node tools/sso-test.mjs
```

Für die SchulPilot-Anmeldung braucht der Worker das gemeinsame Geheimnis mit SchulPilot (hs.fcerny.dev):

```bash
npx wrangler secret put SSO_SECRET
```

Ohne `SSO_SECRET` zeigt der Knopf eine freundliche Hinweisseite, alles andere läuft weiter.

Veröffentlichen – **mit Wrangler**, damit die Durable Objects für Rangliste und Räume angelegt werden:

```bash
npx wrangler deploy
```

Beim ersten Deploy legt Wrangler die Klassen `Hub` und `Room` an (Migration `v1`, SQLite-basiert – das geht auch im kostenlosen Tarif). Danach prüft `https://games.fcerny.dev/api/health`, ob alles läuft: `{"ok":true}`.

Nur den Code im Dashboard einzufügen reicht für die Online-Funktionen nicht, weil dort die Bindungen `HUB` und `ROOMS` fehlen. Die Seite läuft dann trotzdem; Rangliste und Mehrspieler zeigen einen Hinweis.

Lokal mit Server testen:

```bash
npx wrangler dev
```

Zurückrollen: im Dashboard unter „Deployments“ die alte Version wählen (oder `original/worker.js` einfügen).

## Server-Schnittstelle

| Pfad | Zweck |
|---|---|
| `GET /api/health` | `{"ok":true}`, wenn die Durable Objects verbunden sind |
| `GET /api/lb?g=snake&l=1&u=<id>` | Top-Liste eines Spiels (Stufe `l`) und der eigene Platz |
| `POST /api/lb` | Bestwert eintragen: `{g, l, v, n, u}` – mit Plausibilitätsgrenzen je Spiel und Begrenzung der Einträge pro Minute |
| `GET /api/lb/champs` | Platz 1 aller Ranglisten |
| `GET /api/room/new?game=draw` | WebSocket: neuen Raum anlegen (Code wird vom Server vergeben) |
| `GET /api/room/ABC234` | WebSocket: Raum beitreten |
| `GET /api/acct/check?u=Name` | Ist der Benutzername frei? |
| `POST /api/acct/register` | Konto anlegen: `{u, p, uid, save}` → Token und Wiederherstellungscode |
| `POST /api/acct/login` | Anmelden: `{u, p}` → Token und gespeicherter Stand |
| `GET /api/acct/me` | Eigener Stand (mit `Authorization: Bearer <Token>`) |
| `PUT /api/acct/save` | Stand sichern: `{save, base}` – war ein anderes Gerät schneller, kommt dessen Stand zum Zusammenführen zurück |
| `POST /api/acct/reset` | Neues Passwort mit Wiederherstellungscode: `{u, code, p}` |
| `POST /api/acct/rename` | Benutzernamen ändern: `{u}` (angemeldet) – Ranglisten-Einträge werden mit umbenannt |
| `POST /api/acct/logout`, `POST /api/acct/delete` | Abmelden bzw. Konto samt Ranglisten-Einträgen löschen (`{p}`, bei SchulPilot-Konten `{confirm: Benutzername}`) |
| `GET /api/sso/start` | Weiterleitung zur SchulPilot-Anmeldung (mit `state`-Cookie) |
| `GET /api/sso/callback` | Rückkehr von SchulPilot: Code gegen Identität tauschen, Konto anlegen oder finden, Token an die Seite übergeben |

**Konten:** Passwörter werden mit PBKDF2-SHA-256 (100.000 Runden, zufälliges Salt) gespeichert, Sitzungs-Token und Wiederherstellungscode nur als SHA-256-Hash. Token gelten 180 Tage, höchstens 10 Geräte gleichzeitig. Registrierung (5 pro Stunde und IP) und Anmeldung (20 Versuche pro 10 Minuten und IP, 10 pro Name) sind begrenzt. Es wird keine E-Mail-Adresse gespeichert.

Gespeichert werden nur Spitzname, Bestwert, Datum und eine zufällige Geräte-Kennung (die nie ausgeliefert wird), bei Konten zusätzlich der Passwort-Hash und der Spielstand. Räume halten nichts dauerhaft fest und verfallen, sobald alle gegangen sind. Da die Spiele im Browser laufen, lassen sich Ranglisten-Werte grundsätzlich fälschen; die Grenzen im Server fangen nur offensichtlich unmögliche Werte ab.

## Was der Worker ausliefert

`/` (Seite), `/sw.js`, `/manifest.webmanifest`, `/icon.svg`, `/icon-180.png`, `/icon-512.png`, `/robots.txt`, `/favicon.ico` und `/api/…`.
Alle anderen Pfade → 404. Jede Seitenantwort hat ein ETag (Version = Hash des Inhalts), dadurch gibt es 304-Antworten ohne erneuten Download.
