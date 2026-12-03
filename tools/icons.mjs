// Rendert src/icon.svg als PNG (für iOS-Homescreen und Manifest).
// Nur nötig, wenn sich das Icon ändert:  node tools/icons.mjs
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { readFile } from 'node:fs/promises';

const root = new URL('..', import.meta.url);
const svg = await readFile(new URL('src/icon.svg', root), 'utf8');
const browser = await chromium.launch();
for (const size of [180, 512]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<style>*{margin:0}body{background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  await page.screenshot({ path: new URL(`assets/icon-${size}.png`, root).pathname, omitBackground: true });
  await page.close();
}
await browser.close();
console.log('assets/icon-180.png und assets/icon-512.png erzeugt');
