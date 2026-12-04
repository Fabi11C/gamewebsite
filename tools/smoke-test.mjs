// Startet dist/worker.js lokal und spielt alle Spiele automatisiert im Browser an.
//   node tools/build.mjs && node tools/smoke-test.mjs [screenshot-ordner]
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
const { chromium, devices } = createRequire(import.meta.url)('playwright');

const root = new URL('..', import.meta.url);
const shots = process.argv[2];
const worker = (await import(new URL('dist/worker.js', root).href + '?t=' + Date.now())).default;

// Mini-Server: leitet jede Anfrage an den Worker weiter
const server = createServer(async (req, res) => {
  const r = await worker.fetch(new Request('http://localhost' + req.url, { method: req.method, headers: req.headers }));
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
}).listen(0);
const base = `http://localhost:${server.address().port}`;

let failed = 0;
const ok = (cond, msg) => { console.log((cond ? '  ✓ ' : '  ✗ ') + msg); if (!cond) failed++; };
const wait = ms => new Promise(r => setTimeout(r, ms));

// --- HTTP ---
console.log('HTTP');
{
  const r = await fetch(base + '/');
  ok(r.status === 200 && r.headers.get('content-type').startsWith('text/html'), 'Startseite 200 + HTML');
  const etag = r.headers.get('etag');
  ok((await fetch(base + '/', { headers: { 'if-none-match': etag } })).status === 304, 'ETag liefert 304');
  for (const p of ['/sw.js', '/manifest.webmanifest', '/icon.svg', '/icon-180.png', '/icon-512.png', '/favicon.ico', '/robots.txt'])
    ok((await fetch(base + p)).status === 200, p + ' 200');
  ok((await fetch(base + '/gibtsnicht')).status === 404, 'unbekannter Pfad 404');
  ok((await fetch(base + '/', { method: 'POST' })).status === 405, 'POST 405');
  JSON.parse(await (await fetch(base + '/manifest.webmanifest')).text());
  ok(true, 'Manifest ist gültiges JSON');
}

const browser = await chromium.launch();
const errors = [];
const watch = (page, tag) => {
  page.on('pageerror', e => errors.push(`${tag}: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`${tag}: ${m.text()}`); });
};
const stat = page => page.locator('#stat').innerText();

// Prüft, dass nichts über die Spielfläche hinausragt
async function noOverflow(page, tag) {
  const bad = await page.evaluate(() => {
    const cab = document.querySelector('.cab'), out = [];
    if (document.documentElement.scrollWidth > innerWidth + 1) out.push('Seite breiter als Fenster');
    if (cab) {
      const c = cab.getBoundingClientRect();
      for (const e of cab.querySelectorAll('*')) {
        if (e.closest('.rwh')) continue; // gedrehtes Rad: Rahmen wächst rechnerisch, der Kreis nicht
        const r = e.getBoundingClientRect();
        if (r.width && (r.left < c.left - 1 || r.right > c.right + 1)) { out.push(e.className || e.tagName); if (out.length > 3) break; }
      }
    }
    return out;
  });
  ok(bad.length === 0, `${tag}: nichts ragt heraus ${bad.length ? JSON.stringify(bad) : ''}`);
}

async function run(viewport, tag) {
  console.log(`\n${tag}`);
  const ctx = await browser.newContext(viewport);
  const page = await ctx.newPage();
  watch(page, tag);
  // alter Rekord aus der Vorversion – muss in den Stufen-Rekord übernommen werden
  await page.addInitScript(() => { if (!sessionStorage.getItem('init')) { sessionStorage.setItem('init', 1); localStorage.clear(); localStorage.setItem('fc-snake', '7'); localStorage.setItem('fc-minesweeper', '99'); localStorage.setItem('fc-2048', '512'); } });
  await page.goto(base + '/');
  ok(await page.locator('.card').count() === 14, '14 Spielkarten');
  ok(await page.evaluate(() => localStorage.getItem('fc-snake-1') === '7' && localStorage.getItem('fc-minesweeper-0') === '99' && localStorage.getItem('fc-snake') === null && localStorage.getItem('fc-2048-1') === '512'), 'alte Rekorde übernommen');
  ok(await page.evaluate(() => document.documentElement.dataset.theme) === 'dark', 'Dunkles Design ist Standard');
  ok((await page.locator('.card', { hasText: 'Snake' }).innerText()).includes('🏆 7 Pkt. · Normal'), 'Rekord auf der Karte sichtbar');
  await wait(600);
  if (shots) await page.screenshot({ path: `${shots}/${tag}-home.png`, fullPage: true });

  // Snake
  await page.click('.card:has-text("Snake")');
  ok((await stat(page)).includes('Richtung'), 'Snake: Startanzeige');
  await page.keyboard.press('ArrowUp'); await wait(300);
  ok((await stat(page)).startsWith('Punkte'), 'Snake läuft');
  await page.keyboard.press('p'); await wait(50);
  ok((await stat(page)).startsWith('Pause'), 'Snake: P pausiert');
  await page.keyboard.press('ArrowLeft'); await wait(50);
  ok(!(await stat(page)).startsWith('Pause'), 'Snake: Richtung setzt fort');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.evaluate(() => window.dispatchEvent(new Event('blur'))); await wait(50);
  ok((await stat(page)).startsWith('Pause'), 'Snake: pausiert beim Verlassen');
  await page.click('#box .btn:has-text("Weiter")');
  for (let i = 0; i < 60 && !(await stat(page)).includes('Game over'); i++) await wait(150);
  ok((await stat(page)).includes('Game over'), 'Snake: Game over erreicht');
  await noOverflow(page, 'Snake');
  if (shots) await page.screenshot({ path: `${shots}/${tag}-snake.png` });

  // Nachtdrift: Start beim Loslassen, erste Kurve per Timing, Abflug, Neustart, Pause
  await page.goto(base + '/#drift');
  ok((await stat(page)).includes('Halten'), 'Nachtdrift: Startanzeige');
  await page.keyboard.down('Space'); await wait(80);
  ok(!(await stat(page)).startsWith('Punkte'), 'Nachtdrift: startet erst beim Loslassen');
  await page.keyboard.up('Space');
  await wait(2030); await page.keyboard.down('Space');
  for (let i = 0; i < 60 && !(await stat(page)).includes('Abgeflogen'); i++) await wait(100);
  await page.keyboard.up('Space');
  const ds = await stat(page), dp = parseInt(ds.replace(/\D+/, ''), 10);
  ok(ds.includes('Abgeflogen') && dp >= 1, `Nachtdrift: erste Kurve geschafft, dann abgeflogen („${ds}“)`);
  ok((await page.locator('#bst').innerText()).includes('Pkt.'), 'Nachtdrift: Rekord gespeichert');
  await wait(650); await page.locator('.dv').click();
  ok((await stat(page)).startsWith('Punkte: 0'), 'Nachtdrift: Tippen startet neue Runde');
  await page.keyboard.press('p');
  ok((await stat(page)).startsWith('Pause'), 'Nachtdrift: P pausiert');
  await page.locator('.dv').click();
  ok((await stat(page)).startsWith('Punkte'), 'Nachtdrift: Tippen setzt fort');
  await noOverflow(page, 'Nachtdrift');
  // Vollbild an und aus (Knopf, Taste F, Esc darf nicht ins Menü springen)
  await page.click('[data-u="f"]'); await wait(250);
  const vp = page.viewportSize();
  const fsz = await page.evaluate(() => { const c = document.querySelector('.dv'); return [!!document.querySelector('.dw.fs'), c.clientWidth, c.clientHeight]; });
  ok(fsz[0] && Math.abs(fsz[1] - vp.width) <= 2 && Math.abs(fsz[2] - vp.height) <= 2, `Nachtdrift: Vollbild füllt den Bildschirm (${fsz[1]}×${fsz[2]})`);
  await page.keyboard.press('Escape'); await wait(250);
  ok(!(await page.locator('.dw.fs').count()) && (await page.evaluate(() => location.hash)) === '#drift', 'Nachtdrift: Esc beendet nur das Vollbild');
  await page.keyboard.press('f'); await wait(150);
  ok(await page.locator('.dw.fs').count() === 1, 'Nachtdrift: Taste F startet Vollbild');
  await page.click('[data-u="f"]'); await wait(150);
  ok(!(await page.locator('.dw.fs').count()) && (await page.locator('.cab .dw').count()) === 1, 'Nachtdrift: ✕ bringt das Spielfeld zurück');
  // Ansicht von oben und wieder 3D
  await page.click('[data-v="2d"]');
  ok(await page.evaluate(() => localStorage.getItem('fc-drift-view')) === '2d', 'Nachtdrift: Ansicht „Von oben“ gespeichert');
  await page.click('[data-v="3d"]');
  // Vollbild beim Verlassen der Seite aufräumen
  await page.click('[data-u="f"]'); await wait(150); await page.evaluate(() => { location.hash = '#2048'; }); await wait(250);
  ok(!(await page.locator('.dw').count()) && !(await page.evaluate(() => document.body.classList.contains('fsl'))), 'Nachtdrift: Vollbild wird beim Verlassen aufgeräumt');
  if (shots) await page.screenshot({ path: `${shots}/${tag}-drift.png` });

  // 2048
  await page.goto(base + '/#2048');
  const before = await page.locator('.t:not(:empty)').count();
  for (const k of ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp']) await page.keyboard.press(k);
  ok(before === 2 && (await stat(page)).startsWith('Punkte'), '2048 spielbar');
  await noOverflow(page, '2048');

  // Minesweeper: Stufen + erster Klick + Flagge per langem Druck
  await page.goto(base + '/#minesweeper');
  for (const [lvl, n] of [['Leicht', 81], ['Mittel', 144], ['Schwer', 196]]) {
    await page.click(`.seg .btn:has-text("${lvl}")`);
    ok(await page.locator('.bm .c').count() === n, `Minesweeper ${lvl}: ${n} Felder`);
    await noOverflow(page, `Minesweeper ${lvl}`);
  }
  ok((await page.locator('#bstl').innerText()).includes('Schwer'), 'Rekord-Anzeige nennt Stufe');
  await page.click('.seg .btn:has-text("Leicht")');
  await page.locator('.bm .c').nth(40).click();
  ok(await page.locator('.bm .c.o').count() > 1, 'Minesweeper: erster Klick deckt auf');
  const closed = page.locator('.bm .c:not(.o)').first();
  await closed.dispatchEvent('pointerdown', { pointerType: 'touch', clientX: 1, clientY: 1 });
  await wait(520);
  await page.locator('.bm').dispatchEvent('pointerup', { pointerType: 'touch' });
  ok(await page.locator('.bm .c:not(.o)', { hasText: '🚩' }).count() === 1, 'Minesweeper: langes Drücken setzt Flagge');
  if (shots) await page.screenshot({ path: `${shots}/${tag}-mines.png` });

  // Memory komplett lösen
  await page.goto(base + '/#memory');
  const seen = {};
  for (let guard = 0; guard < 80 && !(await stat(page)).startsWith('Geschafft'); guard++) {
    const cards = page.locator('.mc');
    const closedIdx = [];
    for (let i = 0; i < 16; i++) if ((await cards.nth(i).innerText()) === '?') closedIdx.push(i);
    const a = closedIdx.find(i => seen[i] === undefined) ?? closedIdx[0];
    await cards.nth(a).click(); seen[a] = await cards.nth(a).innerText();
    let b = closedIdx.find(i => i !== a && seen[i] === seen[a]);
    if (b === undefined) b = closedIdx.find(i => i !== a && seen[i] === undefined) ?? closedIdx.find(i => i !== a);
    await cards.nth(b).click(); seen[b] = await cards.nth(b).innerText();
    await wait(950);
  }
  ok((await stat(page)).startsWith('Geschafft'), 'Memory gelöst');
  ok(await page.locator('.confetti').count() === 1, 'Memory: Konfetti beim Sieg');
  ok((await page.locator('#bst').innerText()).includes('Züge'), 'Memory: Rekord gespeichert');

  // Tic-Tac-Toe zu zweit: X gewinnt
  await page.goto(base + '/#tictactoe');
  await page.click('.seg .btn:has-text("Zu zweit")');
  for (const i of [0, 3, 1, 4, 2]) await page.locator('.tc').nth(i).click();
  ok((await stat(page)).startsWith('X gewinnt'), 'Tic-Tac-Toe zu zweit');
  await page.click('.seg .btn:has-text("Schwer")');
  await page.locator('.tc').nth(4).click(); await wait(600);
  ok(await page.locator('.tc.O').count() === 1, 'Tic-Tac-Toe: Computer antwortet');

  // Schiffe versenken: zufällig platzieren und alles beschießen
  await page.goto(base + '/#schiffe');
  await page.click('.seg .btn:has-text("Leicht")');
  await page.click('[data-a="rnd"]');
  for (let i = 0; i < 100; i++) {
    const s = await stat(page);
    if (/Gewonnen|Verloren/.test(s)) break;
    const cell = page.locator('[data-b="e"] .sc:not([disabled])').first();
    if (await cell.count()) await cell.click();
    await wait(760);
  }
  ok(/Gewonnen|Verloren/.test(await stat(page)), 'Schiffe versenken: Partie zu Ende gespielt');
  await noOverflow(page, 'Schiffe');
  if (shots) await page.screenshot({ path: `${shots}/${tag}-schiffe.png`, fullPage: true });

  // Vier gewinnt zu zweit: Rot gewinnt
  await page.goto(base + '/#viergewinnt');
  await page.click('.seg .btn:has-text("Zu zweit")');
  for (const c of [0, 1, 0, 1, 0, 1, 0]) { await page.locator(`.cc[data-c="${c}"]`).first().click(); }
  ok((await stat(page)).startsWith('Rot gewinnt'), 'Vier gewinnt zu zweit');
  await page.click('.seg .btn:has-text("Leicht")');
  await page.locator('.cc[data-c="3"]').first().click(); await wait(700);
  ok(await page.locator('.cc.Y').count() === 1, 'Vier gewinnt: Computer antwortet');
  await noOverflow(page, 'Vier gewinnt');

  // Galgenmännchen per Tastatur
  await page.goto(base + '/#galgen');
  for (const ch of 'ENRISTAHULÄÖÜBCDFGKMOPWZJQVXY') {
    if (/Gewonnen|Verloren/.test(await stat(page))) break;
    if ('ÄÖÜ'.includes(ch)) await page.click(`.lt[data-l="${ch}"]`); else await page.keyboard.press(ch.toLowerCase());
  }
  ok(/Gewonnen|Verloren/.test(await stat(page)), 'Galgenmännchen zu Ende gespielt');
  await noOverflow(page, 'Galgen');

  // 2048: Feldgrößen mit eigenem Rekord
  await page.goto(base + '/#2048');
  await page.click('.seg .btn:has-text("3×3")');
  ok(await page.locator('.b2048 .t').count() === 9 && (await page.locator('#bstl').innerText()).includes('3×3'), '2048: 3×3-Feld mit eigenem Rekord');
  await page.click('.seg .btn:has-text("5×5")');
  ok(await page.locator('.b2048 .t').count() === 25, '2048: 5×5-Feld');
  await noOverflow(page, '2048 5×5');
  await page.click('.seg .btn:has-text("4×4")');
  ok((await page.locator('#bst').innerText()).includes('512'), '2048: alter Rekord gilt für 4×4');

  // Würfelsprung: Start, Absturz ohne Springen, Neustart
  await page.goto(base + '/#sprung');
  await page.waitForSelector('canvas.jv');
  ok((await stat(page)).includes('springen'), 'Würfelsprung: Startanzeige');
  await page.locator('canvas.jv').click(); await wait(500);
  ok(/\d+ m/.test(await stat(page)), 'Würfelsprung läuft');
  await page.waitForFunction(() => document.querySelector('#stat').textContent.includes('💥'), null, { timeout: 15000 });
  ok(true, 'Würfelsprung: Absturz am ersten Hindernis');
  if (shots) await page.screenshot({ path: `${shots}/${tag}-sprung.png` });
  await wait(500); await page.locator('canvas.jv').click(); await wait(300);
  ok(!(await stat(page)).includes('💥'), 'Würfelsprung: Neustart per Tippen');
  await noOverflow(page, 'Würfelsprung');

  // Reaktionstest: zu früh, dann fünf Runden
  await page.goto(base + '/#reaktion');
  await page.click('.rx');
  ok(await page.locator('.rx.w').count() === 1, 'Reaktionstest: Warten auf Grün');
  await page.click('.rx');
  ok(await page.locator('.rx.e').count() === 1, 'Reaktionstest: zu frühes Tippen erkannt');
  for (let i = 0; i < 5; i++) { await page.click('.rx'); await page.waitForSelector('.rx.g', { timeout: 6000 }); await page.click('.rx'); }
  ok(/Durchschnitt \d+ ms/.test(await stat(page)) && await page.locator('.rxr .on').count() === 5, 'Reaktionstest: ' + await stat(page));
  await noOverflow(page, 'Reaktionstest');

  // Quiz-Duell gegen Bots: eine Frage bis zur Auflösung
  await page.goto(base + '/#quiz');
  await page.click('.seg .btn:has-text("Profi-Bots")');
  await page.click('#qgo');
  ok(await page.locator('.qb').count() === 4, 'Quiz: Frage mit vier Antworten');
  await page.click('.qb[data-i="0"]');
  await page.waitForSelector('.qb.ok', { timeout: 12000 });
  ok(/Richtig|Falsch/.test(await stat(page)), 'Quiz: Auflösung – ' + await stat(page));
  if (shots) await page.screenshot({ path: `${shots}/${tag}-quiz.png`, fullPage: true });
  await noOverflow(page, 'Quiz');

  // Casino: Spielgeld-Konto und alle fünf Spiele
  const wal = async () => +(await page.locator('#wal').innerText()).replace(/\./g, '');
  await page.goto(base + '/#casino');
  ok(await wal() === 1000, 'Casino: Startguthaben 1.000');
  ok(await page.locator('#refill').isHidden(), 'Casino: kein Nachschub-Knopf bei vollem Konto');
  ok((await page.locator('.cab').innerText()).includes('Nur Spielgeld'), 'Casino: Hinweis „Nur Spielgeld“');
  // Blackjack
  await page.click('[data-t="bj"]');
  await page.click('[data-a="deal"]');
  for (let i = 0; i < 30; i++) {
    if (await page.locator('[data-a="deal"]').count()) break;
    if (await page.locator('[data-a="stand"]').count()) await page.click('[data-a="stand"]');
    await wait(250);
  }
  const bjMsg = await page.locator('.felt .msg').innerText();
  ok(bjMsg.length > 5 && await page.locator('[data-a="deal"]').count() === 1, `Blackjack: Runde gespielt („${bjMsg}“)`);
  ok(await page.locator('.dh .pc.back').count() === 0, 'Blackjack: verdeckte Karte am Ende aufgedeckt');
  await noOverflow(page, 'Blackjack');
  // Automat: Konto = vorher − Einsatz + Gewinn
  await page.click('[data-t="slot"]');
  let w0 = await wal();
  await page.click('[data-a="spin"]');
  ok(await page.locator('[data-t="bj"]').isDisabled(), 'Automat: Spielwechsel während der Runde gesperrt');
  await wait(1900);
  const sr = await page.locator('.rres').innerText(), gain = +(sr.match(/Gewinn ([\d.]+)/)?.[1] || '0').replace(/\./g, '');
  ok(await wal() === w0 - 10 + gain, `Automat: Abrechnung stimmt (${sr})`);
  await noOverflow(page, 'Automat');
  if (shots) await page.screenshot({ path: `${shots}/${tag}-slot.png`, fullPage: true });
  // Roulette: zwei Chips, Rad, Abrechnung
  await page.click('[data-t="rou"]');
  ok(await page.locator('.rn').count() === 37, 'Roulette: 37 Zahlen');
  w0 = await wal();
  await page.click('[data-k="rd"]'); await page.click('[data-k="n17"]');
  ok(await wal() === w0 - 20 && (await page.locator('.mk').count()) === 2, 'Roulette: Chips gesetzt');
  await page.click('[data-a="spin"]'); await wait(5800);
  const res = await page.locator('.rres').innerText(), n = parseInt(res, 10);
  const red = [1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36].includes(n);
  ok(await wal() === w0 - 20 + (red ? 20 : 0) + (n === 17 ? 360 : 0), `Roulette: Abrechnung stimmt (${res})`);
  const geo = await page.evaluate(() => {
    const c = r => { const b = r.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; };
    const ball = c(document.querySelector('.rb')), ptr = c(document.querySelector('.rp'));
    let best = null, d = 1e9;
    for (const s of document.querySelectorAll('.rn')) { const p = c(s); const dd = Math.hypot(p.x - ptr.x, p.y - ptr.y); if (dd < d) { d = dd; best = +s.textContent; } }
    return { dx: Math.abs(ball.x - ptr.x), top: best };
  });
  ok(geo.dx < 4, `Roulette: Kugel liegt unter dem Zeiger (Abweichung ${geo.dx.toFixed(1)} px)`);
  ok(geo.top === n, `Roulette: Zahl unter dem Zeiger (${geo.top}) = Ergebnis (${n})`);
  ok(await page.locator(`[data-k="n${n}"].hit`).count() === 1, 'Roulette: Gewinnzahl markiert');
  await noOverflow(page, 'Roulette');
  if (shots) await page.screenshot({ path: `${shots}/${tag}-roulette.png`, fullPage: true });
  // Hoch/Tief
  await page.click('[data-t="hilo"]');
  w0 = await wal();
  await page.click('[data-a="start"]');
  await page.click('[data-a="up"]:not([disabled]), [data-a="dn"]:not([disabled])');
  if (await page.locator('[data-a="cash"]').count()) await page.click('[data-a="cash"]');
  ok(await page.locator('[data-a="start"]').count() === 1 && (await page.locator('.hist .pc').count()) >= 1, `Hoch/Tief: Runde gespielt (${await page.locator('.felt .msg').innerText()})`);
  await noOverflow(page, 'Hoch/Tief');
  // Würfel
  await page.click('[data-t="dice"]');
  await page.click('[data-b="lo"]'); await wait(900);
  ok((await page.locator('.felt .big').innerText()).includes('='), `Würfel: ${await page.locator('.felt .big').innerText()}`);
  await noOverflow(page, 'Würfel');
  // Leeres Konto: Nachschub
  await page.evaluate(() => localStorage.setItem('fc-chips', '0'));
  await page.reload();
  ok(await page.locator('#refill').isVisible(), 'Leeres Konto: Nachschub-Knopf sichtbar');
  await page.click('#refill');
  ok(await wal() === 1000, 'Nachschub: +1.000 Spielgeld');

  // Poker gegen Bots (mit reduzierter Bewegung läuft es schneller)
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(base + '/#poker');
  w0 = await wal();
  await page.click('[data-buy="400"]');
  ok(await wal() === w0 - 400, 'Poker: Einstieg zieht 400 vom Konto ab');
  ok(await page.locator('.seat').count() === 4 && (await page.locator('.seat.me .pc:not(.back)').count()) === 2, 'Poker: 4 Plätze, eigene Karten offen');
  let hands = 0, raised = false;
  for (let i = 0; i < 400 && hands < 3; i++) {
    if (await page.locator('[data-buy]').count()) { hands++; ok(/pleite/.test(await page.locator('.pkm .msg').innerText()), `Poker: Hand ${hands} – pleite, Neueinstieg angeboten`); break; }
    if (await page.locator('[data-a="next"]').count()) {
      hands++;
      ok(/gewinn|teil/.test(await page.locator('.pkm .msg').innerText()), `Poker: Hand ${hands} – ${await page.locator('.pkm .msg').innerText()}`);
      if (hands === 1 && shots) await page.screenshot({ path: `${shots}/${tag}-poker.png`, fullPage: true });
      if (hands < 3) await page.click('[data-a="next"]');
      continue;
    }
    if (!raised && await page.locator('[data-q="1"]').count()) {
      await page.click('[data-q="1"]'); await page.click('[data-a="raise"]'); raised = true;
      ok(true, 'Poker: Pot-Erhöhung gesetzt');
    } else if (await page.locator('[data-a="call"]').count()) await page.click('[data-a="call"]');
    await wait(120);
  }
  ok(hands >= 1, `Poker: ${hands} Hände zu Ende gespielt`);
  await noOverflow(page, 'Poker');
  const stack = await page.locator('.seat.me .stk').count() ? +(await page.locator('.seat.me .stk').innerText()).replace(/\D/g, '') : 0;
  w0 = await wal();
  if (await page.locator('[data-a="leave"]').count()) await page.click('[data-a="leave"]');
  ok(await wal() === w0 + stack && await page.locator('[data-buy]').count() >= 3, `Poker: Aufstehen bucht ${stack} zurück aufs Konto`);
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  // Startseite: „Weiter“-Knopf
  await page.goto(base + '/');
  ok((await page.locator('.cta').innerText()).includes('Weiter: Poker'), 'Startseite: Weiterspielen-Knopf');
  ok((await page.locator('.card', { hasText: 'Casino' }).innerText()).includes('🏆'), 'Casino-Rekord (höchster Kontostand) auf der Karte');

  // Plattform: Tagesbonus, Favoriten, XP/Erfolge, Profil; Rangliste und Räume ohne Server
  const chips = await page.evaluate(() => +localStorage.getItem('fc-chips'));
  await page.click('#claim');
  ok(await page.evaluate(() => +localStorage.getItem('fc-chips')) === chips + 100, 'Tagesbonus: +100 Spielgeld');
  ok(await page.locator('#claim').count() === 0 && (await page.locator('.bonus').innerText()).includes('abgeholt'), 'Tagesbonus nur einmal am Tag');
  await page.click('.cw:has(h3:text-is("Snake")) .fav');
  await page.click('.cats [data-k="fav"]');
  ok(await page.locator('.card').count() === 1, 'Favoriten-Filter zeigt nur Snake');
  await page.click('.cats [data-k="alle"]');
  ok(await page.locator('.toast').count() >= 1, 'Toasts erscheinen');
  if (shots) await page.screenshot({ path: `${shots}/${tag}-home2.png` });
  await page.goto(base + '/#profil');
  await page.waitForSelector('.achs');
  const prof = await page.evaluate(() => JSON.parse(localStorage.getItem('fc-prof')));
  ok(prof.xp > 100 && Object.values(prof.plays).reduce((a, b) => a + b, 0) >= 5, `XP gesammelt: ${prof.xp} XP, ${Object.keys(prof.plays).length} Spiele`);
  ok(await page.locator('.ach').count() === 28 && await page.locator('.ach.on').count() >= 4, `Profil: ${await page.locator('.ach.on').count()} Erfolge freigeschaltet`);
  await page.fill('#nfn', 'Testerin'); await page.click('.nf .btn');
  await page.waitForFunction(() => document.querySelector('.pme h3').innerText === 'Testerin', null, { timeout: 8000 }).catch(() => {});
  ok((await page.locator('.pme h3').innerText()) === 'Testerin', 'Profil: Spitzname gespeichert');
  if (shots) await page.screenshot({ path: `${shots}/${tag}-profil.png`, fullPage: true });
  await page.goto(base + '/#rangliste');
  await page.waitForSelector('.lbb .panel.warn');
  ok(true, 'Rangliste ohne Server: verständlicher Hinweis');
  await page.goto(base + '/#menu');
  await page.waitForSelector('.hero .acct');
  const ab = await page.evaluate(() => { const r = document.querySelector('.hero .acct').getBoundingClientRect(), h = document.querySelector('.hero h1').getBoundingClientRect(); return { t: document.querySelector('.hero .acct').innerText, fits: r.left >= 0 && r.right <= innerWidth, free: !(r.bottom > h.top && r.left < h.right && r.right > h.left) }; });
  ok(ab.t.includes('Anmelden') && ab.t.includes('SchulPilot') && ab.fits && ab.free, 'Startseite: Konto-Knopf in der Ecke, überdeckt nichts');
  await page.click('.hero .acct');
  await page.waitForSelector('.acc .panel.warn');
  ok(page.url().endsWith('#konto') && (await page.locator('.acc .panel.warn').innerText()).includes('nicht erreichbar'), 'Konto ohne Server: verständlicher Hinweis');
  await page.goto(base + '/#raum/ABC234');
  await page.waitForSelector('#rerr .panel.warn');
  ok(await page.inputValue('#jc') === 'ABC234', 'Mehrspieler ohne Server: Hinweis, Code vorausgefüllt');
  await page.goto(base + '/');

  // Offline: Service Worker liefert die Seite aus dem Cache
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload(); await wait(300);
  await ctx.setOffline(true);
  await page.reload();
  ok(await page.locator('.card').count() === 14, 'Offline: Seite lädt aus dem Cache');
  await ctx.setOffline(false);
  await ctx.close();
}

await run({ viewport: { width: 1280, height: 900 } }, 'desktop');
await run({ ...devices['iPhone 13'] }, 'mobile');
await run({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true }, 'schmal');

console.log('\nKonsolenfehler:', errors.length ? errors : 'keine');
await browser.close();
server.close();
if (errors.length) failed++;
console.log(failed ? `\n${failed} Prüfung(en) fehlgeschlagen` : '\nAlle Prüfungen bestanden');
process.exit(failed ? 1 : 0);
