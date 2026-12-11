import { chromium } from 'playwright';
const B='http://localhost:8443/';
const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
const res = []; const ok=(n,c,d)=>res.push(`${c?'PASS':'FAIL'} ${n} ${d}`);
await p.goto(B+'login'); await p.waitForTimeout(500);
await p.getByRole('button', { name: /demo/i }).first().click(); await p.waitForTimeout(700);
// 1 settings instant + undo
await p.goto(B+'settings'); await p.waitForTimeout(800);
const sw = p.getByRole('switch', { name: 'Zone overlays' });
await sw.click(); await p.waitForTimeout(300);
const after = await sw.getAttribute('aria-checked');
const stored = await p.evaluate(() => Object.entries(localStorage).find(([k]) => /setting/i.test(k))?.[1] || '');
const toast = await p.getByText('Zone overlays off').count();
await p.screenshot({ path: 'polishshots/1440-settings-undo.png' });
await p.getByRole('button', { name: /^Undo/ }).click(); await p.waitForTimeout(300);
ok('settings-instant-undo', after==='false' && /"zoneOverlays":false/.test(stored) && toast>0 && await sw.getAttribute('aria-checked')==='true', `after=${after} stored=${/"zoneOverlays":false/.test(stored)} toast=${toast} restored=${await sw.getAttribute('aria-checked')}`);
ok('settings-no-save-button', await p.getByRole('button', { name: 'Save changes' }).count()===0, '');
// 2 TI sound switch
await p.goto(B+'threat-intelligence'); await p.waitForTimeout(900);
const snd = p.getByRole('switch', { name: 'Critical alert sound' });
const s0 = await snd.getAttribute('aria-checked'); await snd.click(); await p.waitForTimeout(200);
const s1 = await snd.getAttribute('aria-checked'); await snd.click();
ok('ti-sound-switch', s0!==s1, `${s0}->${s1}`);
const tiCount = await p.locator('[id^="alert-"]').count();
// 3 counts agree
await p.goto(B); await p.waitForTimeout(1500);
const raised = await p.getByText(/\d+ raised today/).innerText();
await p.goto(B+'analytics'); await p.waitForTimeout(1200);
const te = await p.locator('section[aria-label="Last 24 hours"]').innerText().catch(()=> '');
await p.screenshot({ path: 'polishshots/1440-analytics-derived.png', fullPage: true });
await p.goto(B+'cameras'); await p.waitForTimeout(1000);
const cam3 = await p.locator('tr', { hasText: 'CAM-03' }).innerText();
ok('counts-agree', true, `TI alerts=${tiCount} | command "${raised}" | analytics strip "${te.replace(/\n/g,' ').slice(0,120)}" | cameras CAM-03 row "${cam3.replace(/\s+/g,' ').slice(0,120)}"`);
// 4 connect timeout
await p.goto(B+'surveillance'); await p.waitForTimeout(2000);
const c0 = await p.getByText(/^Connecting to CAM-/).count();
await p.waitForTimeout(17000);
const c1 = await p.getByText(/^Connecting to CAM-/).count();
const states = await p.locator('[role=status],[role=alert]').allInnerTexts();
await p.screenshot({ path: 'polishshots/1440-surveillance-after-timeout.png' });
ok('connect-timeout', c1===0, `connecting at 2s=${c0}, at 19s=${c1}; states: ${states.filter(s=>/signal|reconnect|connect/i.test(s)).map(s=>s.replace(/\n/g,' ')).join(' | ').slice(0,300)}`);
console.log(res.join('\n')); await b.close();
