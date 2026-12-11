import { chromium } from 'playwright';
import { AxeBuilder } from '@axe-core/playwright';
import fs from 'fs';
const out = process.argv[2] || 'shots'; fs.mkdirSync(out, { recursive: true });
const sizes = (process.argv[3] || '1440x900,390x844').split(',').map(s => s.split('x').map(Number));
const routes = ['login','/','surveillance','threat-intelligence','incidents','evidence','cameras','analytics','zones','map','health','settings','wall'];
const b = await chromium.launch({ executablePath: '/Users/diveshreddy/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell' });
const report = {};
for (const [w,h] of sizes) {
  const ctx = await b.newContext({ viewport: { width: w, height: h } });
  const p = await ctx.newPage();
  const errors = []; p.on('pageerror', e => errors.push(e.message)); p.on('console', m => { if (m.type()==='error') errors.push(m.text()); });
  await p.goto('' + (process.env.BASE || 'http://localhost:8443/') + 'login'); await p.waitForTimeout(700);
  await p.screenshot({ path: `${out}/${w}-login.png` });
  if (w===sizes[0][0]) report['login'] = await scan(p);
  await p.evaluate(() => localStorage.clear());
  await p.getByRole('button', { name: /demo/i }).first().click(); await p.waitForTimeout(800);
  for (const r of routes.slice(1)) {
    await p.goto('' + (process.env.BASE || 'http://localhost:8443/') + '' + (r==='/'?'':r)); await p.waitForTimeout(r==='surveillance'||r==='/' ? 6000 : 1500);
    const name = r==='/'?'command':r;
    await p.screenshot({ path: `${out}/${w}-${name}.png`, fullPage: true });
    if (w===sizes[0][0]) report[name] = await scan(p);
    const overflow = await p.evaluate(() => { const m = document.querySelector('main'); return document.documentElement.scrollWidth > window.innerWidth + 1 || (m ? m.scrollWidth > m.clientWidth + 1 : false); });
    (report[name] ||= {})['overflow'+w] = overflow;
  }
  // Interactive states (sheets, dialogs, drawer) on the first and last viewport
  if (w===sizes[0][0] || w===sizes[sizes.length-1][0]) {
    const states = [
      ['incident-sheet', 'incidents?open=INC-2026-0003', null],
      ['evidence-sheet', 'evidence?open=EVD-2026-0003', null],
      ['shortcuts', 'analytics', async () => { await p.keyboard.press('Shift+Slash'); }],
    ];
    if (w < 768) states.push(['drawer', '', async () => { await p.getByRole('button', { name: 'Open navigation' }).click(); }]);
    for (const [name, url, act] of states) {
      await p.goto('' + (process.env.BASE || 'http://localhost:8443/') + '' + url); await p.waitForTimeout(1200);
      if (act) { await act(); await p.waitForTimeout(500); }
      await p.screenshot({ path: `${out}/${w}-state-${name}.png` });
      if (w===sizes[0][0]) report['state-'+name] = await scan(p);
    }
    // Keyboard: g then i navigates to Incidents
    await p.goto('' + (process.env.BASE || 'http://localhost:8443/') + ''); await p.waitForTimeout(800);
    await p.keyboard.press('g'); await p.keyboard.press('i'); await p.waitForTimeout(500);
    report['kbd-nav'+w] = new URL(p.url()).pathname;
  }
  report['errors'+w] = errors.slice(0,10);
  await ctx.close();
}
async function scan(p) {
  const axe = await new AxeBuilder({ page: p }).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']).analyze();
  const small = await p.evaluate(() => [...document.querySelectorAll('button, a[href], input, select, [role=button]')].filter(e => { const t = (e.matches('input[type=checkbox],input[type=radio]') && e.closest('label')) || e; const r = t.getBoundingClientRect(); return r.width>0 && (r.width<24 || r.height<24); }).map(e => (e.getAttribute('aria-label')||e.textContent||e.tagName).trim().slice(0,30)));
  return { violations: axe.violations.map(v => ({ id: v.id, impact: v.impact, n: v.nodes.length, sample: v.nodes.slice(0,2).map(n => n.target.join(' ') + ' :: ' + (n.any[0]?.message||'').slice(0,110)) })), smallTargets: small.slice(0,12), smallCount: small.length };
}
fs.writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 1));
await b.close();
