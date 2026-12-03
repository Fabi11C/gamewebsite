# Spielhalle – games.fcerny.dev

Neun Browserspiele in einem einzigen Cloudflare Worker. Keine Datenbank: Rekorde und Einstellungen bleiben im `localStorage` des Geräts.

## Aufbau

| Pfad | Inhalt |
|---|---|
| `src/index.html` | Die komplette Seite (HTML, CSS, alle Spiele) – **hier wird bearbeitet** |
| `src/sw.js` | Service Worker für Offline-Nutzung (Netzwerk zuerst, Cache nur ohne Verbindung) |
| `src/icon.svg` | App-Icon |
| `assets/icon-*.png` | Icon als PNG für iOS und das Manifest (`node tools/icons.mjs`) |
| `tools/build.mjs` | Baut alles zu **einer** Datei: `dist/worker.js` |
| `tools/smoke-test.mjs` | Startet den Worker lokal und spielt alle Spiele automatisch an |
| `original/worker.js` | Der Worker vor der Überarbeitung (Stand 26.11.2026) zum Zurückrollen |

## Bauen, testen, veröffentlichen

```bash
node tools/build.mjs
```

```bash
node tools/smoke-test.mjs
```

Veröffentlichen – entweder mit Wrangler:

```bash
npx wrangler deploy
```

oder im Cloudflare-Dashboard: Workers & Pages → `games` → Code bearbeiten → Inhalt von `dist/worker.js` einfügen → Deploy.

Zurückrollen: `original/worker.js` genauso einfügen (oder im Dashboard unter „Deployments“ die alte Version wählen).

## Was der Worker ausliefert

`/` (Seite), `/sw.js`, `/manifest.webmanifest`, `/icon.svg`, `/icon-180.png`, `/icon-512.png`, `/robots.txt`, `/favicon.ico`.
Alle anderen Pfade → 404. Jede Antwort hat ein ETag (Version = Hash des Inhalts), dadurch gibt es 304-Antworten ohne erneuten Download.
