import { chromium } from 'playwright';
const B='http://localhost:8443/';
const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
const p = await ctx.newPage();
await p.goto(B+'login'); await p.waitForTimeout(500);
await p.getByRole('button', { name: /demo/i }).first().click(); await p.waitForTimeout(700);
await p.route('**/videos/**', r => r.continue({ headers: { ...r.request().headers(), 'cache-control': 'no-cache' } }));
const t0 = Date.now();
await p.goto(B+'surveillance');
const seen = {};
while (Date.now() - t0 < 25000) {
  const r = await p.evaluate(() => [...document.querySelectorAll('article')].map(a => ({ id: (a.innerText.match(/CAM-0\d/)||[''])[0], connecting: /Connecting to CAM/.test(a.innerText) })));
  for (const x of r) if (x.id && !x.connecting && !(x.id in seen)) seen[x.id] = Date.now() - t0;
  if (Object.keys(seen).length >= 6) break;
  await p.waitForTimeout(100);
}
console.log(JSON.stringify(seen));
await b.close();
