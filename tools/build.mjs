// Baut aus src/ und assets/ eine einzige Datei dist/worker.js für Cloudflare Workers.
//   node tools/build.mjs
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const root = new URL('..', import.meta.url);
const read = (p, enc) => readFile(new URL(p, root), enc);

const quiz = JSON.parse(await read('src/quiz.json', 'utf8'));
for (const [c, q, a] of quiz) if (!c || !q || !Array.isArray(a) || a.length !== 4 || new Set(a).size !== 4) throw new Error('Quizfrage fehlerhaft: ' + q);
const quizJs = JSON.stringify(quiz);
const src = await read('src/index.html', 'utf8');
if (!src.includes('/*QUIZ*/[]')) throw new Error('Platzhalter /*QUIZ*/[] fehlt in index.html');
const html = src.replace('/*QUIZ*/[]', () => quizJs);
const server = await read('src/server.js', 'utf8');
const icon = await read('src/icon.svg', 'utf8');
const png180 = (await read('assets/icon-180.png')).toString('base64');
const png512 = (await read('assets/icon-512.png')).toString('base64');
const swSrc = await read('src/sw.js', 'utf8');
const version = createHash('sha256').update(html + icon + png180 + png512).update(server).update(swSrc).digest('hex').slice(0, 12);
const sw = swSrc.replace('__VERSION__', version);

const manifest = JSON.stringify({
  name: 'Spielhalle',
  short_name: 'Spielhalle',
  description: 'Klassiker direkt im Browser – ohne Anmeldung, ohne Werbung.',
  lang: 'de',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: '#0b0a1f',
  theme_color: '#14113a',
  icons: [
    { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' },
    { src: '/icon-180.png', sizes: '180x180', type: 'image/png' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png' }
  ]
});

const worker = `// Spielhalle – games.fcerny.dev
// Automatisch erzeugt von tools/build.mjs aus src/ (Version ${version}). Nicht direkt bearbeiten.
const V = ${JSON.stringify(version)};
const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const SEC = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "content-security-policy": "frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
  "permissions-policy": "camera=(), microphone=(), geolocation=()"
};
const FILES = {
  "/": { body: ${JSON.stringify(html)}, type: "text/html; charset=utf-8", cache: "public, max-age=300" },
  "/sw.js": { body: ${JSON.stringify(sw)}, type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/manifest.webmanifest": { body: ${JSON.stringify(manifest)}, type: "application/manifest+json", cache: "public, max-age=3600" },
  "/icon.svg": { body: ${JSON.stringify(icon)}, type: "image/svg+xml", cache: "public, max-age=86400" },
  "/icon-180.png": { body: b64(${JSON.stringify(png180)}), type: "image/png", cache: "public, max-age=86400" },
  "/icon-512.png": { body: b64(${JSON.stringify(png512)}), type: "image/png", cache: "public, max-age=86400" },
  "/robots.txt": { body: "User-agent: *\\nAllow: /\\n", type: "text/plain; charset=utf-8", cache: "public, max-age=86400" }
};
FILES["/index.html"] = FILES["/"];
FILES["/apple-touch-icon.png"] = FILES["/icon-180.png"];
FILES["/favicon.ico"] = FILES["/icon.svg"];
const NOT_FOUND = '<!DOCTYPE html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nicht gefunden – Spielhalle</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0a1f;color:#f5f3ff;font:18px/1.5 system-ui,sans-serif;text-align:center}a{color:#ffb703;font-weight:700}</style><main><p style="font-size:4rem;margin:0">🕹️</p><h1>Seite nicht gefunden</h1><p><a href="/">Zur Spielhalle</a></p></main></html>';

const QUIZ = ${quizJs};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try { return await api(request, env, url); }
      catch (e) { return new Response(JSON.stringify({ err: "Serverfehler" }), { status: 500, headers: { "content-type": "application/json; charset=utf-8", ...SEC } }); }
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405, headers: { allow: "GET, HEAD", ...SEC } });
    }
    const f = FILES[url.pathname];
    if (!f) {
      return new Response(request.method === "HEAD" ? null : NOT_FOUND, { status: 404, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...SEC } });
    }
    const etag = '"' + V + '"';
    const headers = { "content-type": f.type, "cache-control": f.cache, etag, ...SEC };
    if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
    return new Response(request.method === "HEAD" ? null : f.body, { headers });
  }
};

${server}
export { Hub, Room };
`;

await mkdir(new URL('dist/', root), { recursive: true });
await writeFile(new URL('dist/worker.js', root), worker);
console.log(`dist/worker.js geschrieben (${(worker.length / 1024).toFixed(1)} KB, Version ${version})`);
