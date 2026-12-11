import { chromium } from 'playwright';
const B='http://localhost:8443/';
const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto(B+'login'); await p.waitForTimeout(500);
await p.getByRole('button', { name: /demo/i }).first().click(); await p.waitForTimeout(700);
await p.route(/cam02\.mp4/, () => {}); // never answers: a hung stream
await p.goto(B+'surveillance');
const tile = p.locator('article', { hasText: 'CAM-02' });
for (const s of [5, 20, 45, 80]) {
  await p.waitForTimeout((s - (s===5?0:[5,20,45][[20,45,80].indexOf(s)])) * 1000);
  const txt = (await tile.innerText()).replace(/\s+/g,' ');
  console.log(`t≈${s}s:`, (txt.match(/Connecting to CAM-02…|Signal lost, reconnecting|Attempt \d of 3|No signal|Retry connection/g) || ['(none)']).join(' / '));
}
await tile.screenshot({ path: 'polishshots/cam02-hung-stream.png' });
await b.close();
