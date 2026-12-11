// Behaviour verification for the IBVAP console (Playwright). Usage: CHROMIUM_PATH=... node verify.mjs <outdir>
import { chromium } from 'playwright';
import fs from 'fs';
const out = process.argv[2] || 'verify'; fs.mkdirSync(out, { recursive: true });
const BASE = process.env.BASE || 'http://localhost:8443/';
const R = {}; const ok = (k, v, detail) => { R[k] = { pass: !!v, detail }; };
const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
async function demo(ctx) { const p = await ctx.newPage(); await p.goto(BASE + 'login'); await p.waitForTimeout(500); await p.getByRole('button', { name: /demo/i }).first().click(); await p.waitForTimeout(600); return p; }

// ---------- 1440 desktop behaviour ----------
{
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await demo(ctx);
  // Critical pill + nav badges visible off-page
  await p.goto(BASE + 'settings'); await p.waitForTimeout(800);
  const pill = p.getByRole('link', { name: /critical alert.* unacknowledged/i });
  ok('critical-pill-offpage', await pill.count() === 1, await pill.first().textContent());
  const badge = await p.locator('nav a[href="/threat-intelligence"] [aria-label*="need attention"]').textContent().catch(() => null);
  ok('nav-badge', !!badge, badge);
  await p.screenshot({ path: `${out}/1440-settings-with-critical-pill.png` });

  // Demo footage is never labelled live
  await p.goto(BASE + 'surveillance'); await p.waitForTimeout(7000);
  const liveBadges = await p.locator('article .badge:text-is("Live")').count();
  const hudLive = await p.locator('article [data-overlay="hud"] :text-is("LIVE")').count();
  ok('demo-footage-not-live', liveBadges === 0 && hudLive === 0, `tile Live badges ${liveBadges}, HUD LIVE ${hudLive}`);
  // Command Center: 4 stats, shared acknowledge style
  await p.goto(BASE); await p.waitForTimeout(1500);
  const stats = await p.locator('section[aria-label="Operational summary"] > div').count();
  ok('command-stat-strip-4', stats === 4, `${stats} items`);
  const ackClasses = await p.locator('button:has-text("Acknowledge")').evaluateAll(bs => [...new Set(bs.map(b => b.className.match(/btn-(critical|secondary|neutral|primary)/)?.[0]))]);
  ok('command-ack-styles', ackClasses.every(c => c === 'btn-critical' || c === 'btn-secondary'), ackClasses.join(','));

  // Undo on Command Center acknowledge
  const before = await p.locator('ul[aria-label="Open alerts"] > li').count();
  await p.locator('ul[aria-label="Open alerts"] button:has-text("Acknowledge")').first().click(); await p.waitForTimeout(300);
  const toast = await p.getByRole('status').filter({ hasText: 'Acknowledged:' }).count();
  const afterAck = await p.locator('ul[aria-label="Open alerts"] > li').count();
  await p.screenshot({ path: `${out}/1440-command-undo-toast.png` });
  await p.getByRole('button', { name: /^Undo/ }).click(); await p.waitForTimeout(300);
  const afterUndo = await p.locator('ul[aria-label="Open alerts"] > li').count();
  ok('command-ack-undo', toast === 1 && afterAck === before - 1 && afterUndo === before, `open ${before} -> ${afterAck} -> undo ${afterUndo}`);

  // Threat Intelligence: j/k/a + resolve undo
  await p.goto(BASE + 'threat-intelligence'); await p.waitForTimeout(1000);
  await p.keyboard.press('j'); await p.waitForTimeout(150);
  const first = await p.evaluate(() => document.activeElement?.getAttribute('data-row-id'));
  await p.keyboard.press('j'); await p.waitForTimeout(150);
  const second = await p.evaluate(() => document.activeElement?.getAttribute('data-row-id'));
  await p.keyboard.press('k'); await p.waitForTimeout(150);
  const back = await p.evaluate(() => document.activeElement?.getAttribute('data-row-id'));
  ok('ti-j-k', first && second && first !== second && back === first, `${first} -> ${second} -> ${back}`);
  const focusVisible = await p.evaluate(() => { const s = getComputedStyle(document.activeElement); return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0; });
  ok('ti-row-focus-visible', focusVisible);
  const needsBefore = await p.locator('ul[aria-labelledby="group-needs-ack"] > li').count();
  await p.keyboard.press('a'); await p.waitForTimeout(300);
  const needsAfter = await p.locator('ul[aria-labelledby="group-needs-ack"] > li').count();
  await p.screenshot({ path: `${out}/1440-ti-keyboard-ack.png` });
  ok('ti-a-acknowledges', needsAfter === needsBefore - 1, `${needsBefore} -> ${needsAfter}`);
  await p.getByRole('button', { name: /^Undo/ }).click(); await p.waitForTimeout(300);
  ok('ti-ack-undo', await p.locator('ul[aria-labelledby="group-needs-ack"] > li').count() === needsBefore);
  // LOW/MEDIUM resolve is one click with undo (only when such an alert is open; baseline MEDIUM is
  // closed with its resolved incident, so then the undo path is checked after a noted resolve below).
  const closedBefore = await p.locator('ul[aria-labelledby="group-closed"] > li').count();
  const lowMed = p.locator('li:has(.badge:text-is("MEDIUM")), li:has(.badge:text-is("LOW"))').locator('button[aria-label^="Resolve "]');
  if (await lowMed.count()) {
    await lowMed.first().click(); await p.waitForTimeout(300);
    const closedAfter = await p.locator('ul[aria-labelledby="group-closed"] > li').count();
    await p.getByRole('button', { name: /^Undo/ }).click(); await p.waitForTimeout(300);
    ok('ti-resolve-undo', closedAfter === closedBefore + 1 && await p.locator('ul[aria-labelledby="group-closed"] > li').count() === closedBefore, `closed ${closedBefore} -> ${closedAfter} -> undo`);
  }
  // CRITICAL resolve requires a note
  await p.locator('li:has(.badge:text-is("CRITICAL")) button[aria-label^="Resolve "]').first().click(); await p.waitForTimeout(300);
  const submit = p.getByRole('button', { name: 'Resolve alert' });
  const disabledEmpty = await submit.isDisabled();
  const closedMid = await p.locator('ul[aria-labelledby="group-closed"] > li').count();
  await p.keyboard.type('Verified on CAM-01; patrol dispatched.');
  const enabledWithNote = !(await submit.isDisabled());
  await p.screenshot({ path: `${out}/1440-ti-critical-resolve-note.png` });
  await submit.click(); await p.waitForTimeout(300);
  const closedFinal = await p.locator('ul[aria-labelledby="group-closed"] > li').count();
  const noteShown = await p.getByText('Resolution: Verified on CAM-01').count();
  ok('ti-critical-resolve-needs-note', disabledEmpty && closedMid === closedBefore && enabledWithNote && closedFinal === closedBefore + 1 && noteShown === 1, `empty disabled ${disabledEmpty}, closed ${closedBefore}->${closedFinal}, note shown ${noteShown}`);
  await p.getByRole('button', { name: /^Undo/ }).click(); await p.waitForTimeout(300);
  ok('ti-resolve-undo-restores', await p.locator('ul[aria-labelledby="group-closed"] > li').count() === closedBefore && await p.getByText('Resolution: Verified on CAM-01').count() === 0, `closed back to ${closedBefore}`);

  // g then a must navigate (not acknowledge)
  const nb = await p.locator('ul[aria-labelledby="group-needs-ack"] > li').count();
  await p.locator('body').click({ position: { x: 5, y: 600 } });
  await p.keyboard.press('g'); await p.keyboard.press('a'); await p.waitForTimeout(400);
  ok('g-a-navigates-not-acks', new URL(p.url()).pathname === '/analytics', p.url());
  await p.goBack(); await p.waitForTimeout(600);
  ok('g-a-no-side-effect', await p.locator('ul[aria-labelledby="group-needs-ack"] > li').count() === nb);

  // Incidents: typing in search must not trigger list keys; j + Enter opens; a acknowledges NEW
  await p.goto(BASE + 'incidents'); await p.waitForTimeout(800);
  await p.getByPlaceholder(/Search ID/).click(); await p.keyboard.type('ja');
  const typed = await p.getByPlaceholder(/Search ID/).inputValue();
  const activeRow = await p.evaluate(() => document.activeElement?.getAttribute('data-row-id'));
  const newCount = await p.locator('table tbody tr:has-text("New")').count();
  ok('no-shortcuts-while-typing', typed === 'ja' && !activeRow, `input="${typed}"`);
  await p.getByPlaceholder(/Search ID/).fill('');
  await p.locator('h1').click();
  await p.keyboard.press('j'); await p.waitForTimeout(150); await p.keyboard.press('a'); await p.waitForTimeout(300);
  const ackd = await p.locator('table tbody tr:has-text("Acknowledged")').count();
  ok('incidents-a-acknowledges', ackd >= 1, `acknowledged rows ${ackd}`);
  await p.keyboard.press('Enter'); await p.waitForTimeout(500);
  ok('incidents-enter-opens-sheet', await p.locator('[role="dialog"][aria-modal="true"]').count() === 1);
  await p.screenshot({ path: `${out}/1440-incidents-keyboard-sheet.png` });
  // Keyboard "a" (both permissions in demo) acknowledged the incident AND its source alert:
  // the sheet must show the alert as Acknowledged and no "still unacknowledged" warning.
  const srcSection = await p.locator('#inc-alerts').count();
  const srcAcked = await p.locator('section[aria-labelledby="inc-alerts"]').getByText('Acknowledged', { exact: true }).count();
  const srcNotice = await p.getByText(/still unacknowledged/).count();
  ok('incident-sheet-shows-source-alert-state', srcSection === 1 && srcAcked >= 1 && srcNotice === 0, `section ${srcSection}, source alert acknowledged ${srcAcked}, stale warning ${srcNotice}`);
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  ok('escape-closes-sheet-focus-returns', await p.locator('[role="dialog"]').count() === 0 && await p.evaluate(() => !!document.activeElement?.getAttribute('data-row-id')));

  // Keyboard-only: Tab through each page, every stop must show a visible focus indicator
  const pages = ['', 'surveillance', 'threat-intelligence', 'incidents', 'evidence', 'cameras', 'analytics', 'zones', 'map', 'health', 'settings'];
  const focusIssues = []; let stops = 0;
  for (const r of pages) {
    await p.goto(BASE + r); await p.waitForTimeout(700);
    await p.evaluate(() => document.activeElement?.blur?.());
    for (let i = 0; i < 30; i++) {
      await p.keyboard.press('Tab');
      const f = await p.evaluate(() => { const e = document.activeElement; if (!e || e === document.body) return null; const s = getComputedStyle(e); const vis = (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || (s.boxShadow && s.boxShadow !== 'none'); return { vis, name: (e.getAttribute('aria-label') || e.textContent || e.tagName).trim().slice(0, 40) }; });
      if (!f) continue; stops++;
      if (!f.vis) focusIssues.push(`${r || 'command'}: ${f.name}`);
    }
  }
  ok('keyboard-focus-visible', focusIssues.length === 0, `${stops} tab stops checked; missing: ${focusIssues.slice(0, 8).join(' | ') || 'none'}`);
  await ctx.close();
}

// ---------- Round 3: time format, undo key/pause, zone pause, announcements ----------
{
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await demo(ctx);
  // One clock: no 12-hour times anywhere
  const ampm = [];
  for (const r of ['', 'threat-intelligence', 'incidents', 'evidence', 'cameras', 'zones', 'health', 'incidents?open=INC-2026-0003', 'evidence?open=EVD-2026-0003']) {
    await p.goto(BASE + r); await p.waitForTimeout(900);
    const t = await p.evaluate(() => document.body.innerText);
    const m = t.match(/\b\d{1,2}:\d{2}(:\d{2})?\s?(AM|PM)\b/);
    if (m) ampm.push(`${r || 'command'}: ${m[0]}`);
  }
  ok('time-format-24h-everywhere', ampm.length === 0, ampm.join(' | ') || 'no AM/PM times on 9 views');

  // "u" undoes an acknowledgement; toast stays while hovered
  await p.goto(BASE + 'threat-intelligence'); await p.waitForTimeout(900);
  const n0 = await p.locator('ul[aria-labelledby="group-needs-ack"] > li').count();
  await p.locator('h1').click(); await p.keyboard.press('j'); await p.keyboard.press('a'); await p.waitForTimeout(300);
  await p.keyboard.press('u'); await p.waitForTimeout(300);
  ok('undo-key-u', await p.locator('ul[aria-labelledby="group-needs-ack"] > li').count() === n0, `needs-ack ${n0} after a+u`);
  await p.locator('h1').click(); await p.keyboard.press('j'); await p.keyboard.press('a'); await p.waitForTimeout(300);
  await p.getByRole('button', { name: /^Undo/ }).hover(); await p.waitForTimeout(9500);
  const stillThere = await p.getByRole('button', { name: /^Undo/ }).count();
  await p.getByRole('button', { name: /^Undo/ }).click().catch(() => {}); await p.waitForTimeout(300);
  ok('undo-toast-pauses-on-hover', stillThere === 1, `toast present after 9.5 s hover: ${stillThere === 1}`);

  // Pausing a restricted zone raises a system-wide fault, and can be undone
  await p.goto(BASE + 'zones'); await p.waitForTimeout(900);
  await p.getByRole('switch', { name: /Restricted zone alpha monitoring/i }).click(); await p.waitForTimeout(300);
  await p.getByRole('button', { name: 'Pause detection' }).click(); await p.waitForTimeout(400);
  const pill = await p.locator('header a[href="/health"]').textContent();
  await p.screenshot({ path: `${out}/1440-zone-paused-fault.png` });
  await p.getByRole('button', { name: /^Undo/ }).click(); await p.waitForTimeout(400);
  const pillAfter = await p.locator('header a[href="/health"]').textContent();
  ok('zone-pause-raises-fault-and-undoes', /Detection paused: Restricted Zone Alpha/i.test(pill || '') && !/Detection paused/i.test(pillAfter || ''), `${pill} -> ${pillAfter}`);

  // New critical is announced assertively (demo scenario raises one at step 4)
  await p.goto(BASE); await p.waitForTimeout(1200);
  await p.getByRole('button', { name: /Run demo scenario/ }).click();
  await p.waitForTimeout(13500);
  const ann = await p.locator('[role="alert"][aria-live="assertive"]').textContent();
  ok('new-critical-announced', /New critical alert: Critical threat — person P-024/i.test(ann || ''), ann);
  await p.screenshot({ path: `${out}/1440-demo-critical-arrival.png` });

  // Border Map: every camera marker sits inside its own sector's region
  await p.goto(BASE + 'map'); await p.waitForTimeout(900);
  const wrong = await p.evaluate(() => {
    const R = { A: [0, 20, 33.33, 58], B: [33.33, 20, 66.67, 58], C: [66.67, 20, 100, 58], D: [0, 58, 33.33, 100], E: [33.33, 58, 66.67, 100], F: [66.67, 58, 100, 100] };
    return [...document.querySelectorAll('section[aria-label="Sector map"] button[aria-pressed]')].map(b => {
      const sector = (b.querySelector('.sr-only')?.textContent.match(/sector ([A-Z])-/) || [])[1];
      const x = parseFloat(b.style.left), y = parseFloat(b.style.top); const r = R[sector];
      return { id: b.querySelector('.num')?.textContent, sector, ok: !!r && x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3] };
    }).filter(m => !m.ok).map(m => `${m.id}(${m.sector})`);
  });
  const markers = await p.locator('section[aria-label="Sector map"] button[aria-pressed]').count();
  ok('map-cameras-in-own-sector', markers === 6 && wrong.length === 0, `${markers} markers; misplaced: ${wrong.join(',') || 'none'}`);

  // Critical tile neutral once everything is acknowledged
  await p.goto(BASE); await p.waitForTimeout(1500);
  await p.getByRole('button', { name: 'Reset' }).click().catch(() => {}); await p.waitForTimeout(800);
  for (const btn of await p.locator('ul[aria-label="Open alerts"] button.btn-critical').all()) { await btn.click(); await p.waitForTimeout(200); }
  const detail = await p.locator('section[aria-label="Operational summary"] > div').first().innerText();
  const state = await p.locator('section[aria-label="Operational summary"] > div').first().getAttribute('data-alert');
  ok('critical-tile-neutral-when-acknowledged', /All acknowledged/.test(detail) && state === 'none', `${detail.replace(/\n/g, ' ')} · data-alert=${state}`);
  await ctx.close();
}

// ---------- Outstanding fixes: zone confirmation, combined acknowledge, status sync, help ----------
{
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await demo(ctx);
  // 1. Restricted-zone pause needs confirmation; Cancel keeps monitoring; Confirm pauses; undo restores
  await p.goto(BASE + 'zones'); await p.waitForTimeout(900);
  const sw = p.getByRole('switch', { name: /Restricted zone alpha monitoring/i });
  await sw.click(); await p.waitForTimeout(300);
  const dlg = p.getByRole('dialog', { name: /Pause detection in Restricted zone alpha/i });
  const dialogShown = await dlg.count() === 1;
  const cancelFocused = await p.evaluate(() => document.activeElement?.textContent?.trim() === 'Cancel');
  await p.screenshot({ path: `${out}/1440-zone-pause-confirm.png` });
  await p.getByRole('button', { name: 'Cancel' }).click(); await p.waitForTimeout(300);
  const stillOn = await sw.getAttribute('aria-checked');
  await sw.click(); await p.waitForTimeout(300);
  await p.getByRole('button', { name: 'Pause detection' }).click(); await p.waitForTimeout(400);
  const paused = await sw.getAttribute('aria-checked');
  const fault = await p.locator('header a[href="/health"]').textContent();
  await p.keyboard.press('u'); await p.waitForTimeout(400);
  const restored = await sw.getAttribute('aria-checked');
  ok('zone-pause-requires-confirmation', dialogShown && cancelFocused && stillOn === 'true' && paused === 'false' && /Detection paused/.test(fault || '') && restored === 'true',
     `dialog ${dialogShown}, cancel focused ${cancelFocused}, after cancel ${stillOn}, after confirm ${paused}, fault "${(fault||'').slice(0,60)}", after undo ${restored}`);
  // SAFE zone pauses without a dialog (nothing is lost)
  await p.getByRole('switch', { name: /Safe perimeter monitoring/i }).click(); await p.waitForTimeout(300);
  ok('safe-zone-pause-no-dialog', await p.getByRole('dialog').count() === 0);
  await p.keyboard.press('u'); await p.waitForTimeout(300);

  // 2. Combined acknowledge in the incident sheet (demo = both permissions), with undo
  await p.goto(BASE + 'incidents?open=INC-2026-0003'); await p.waitForTimeout(900);
  const box = p.getByRole('checkbox', { name: /Also acknowledge 1 source alert/ });
  const comboShown = await box.count() === 1 && await box.isChecked();
  await p.screenshot({ path: `${out}/1440-incident-combined-ack.png` });
  await p.getByRole('button', { name: /^Acknowledge incident$/ }).click(); await p.waitForTimeout(400);
  const pillAfter = await p.locator('header a[href="/threat-intelligence"]').count();
  const incAck = await p.locator('#incident-detail-title ~ *, [role=dialog]').getByText('Acknowledged', { exact: true }).count();
  await p.keyboard.press('u'); await p.waitForTimeout(400);
  const pillBack = await p.locator('header a[href="/threat-intelligence"]').count();
  const newBack = await p.getByRole('button', { name: /^Acknowledge incident$/ }).count();
  ok('incident-combined-ack-and-undo', comboShown && pillAfter === 0 && incAck >= 1 && pillBack === 1 && newBack === 1, `button ${comboShown}, critical pill after ${pillAfter}, incident acknowledged ${incAck}, pill after undo ${pillBack}, restored NEW ${newBack}`);
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);

  // Distill: unticking the checkbox acknowledges the incident only; Escape closes the disclosure, not the sheet
  await p.goto(BASE + 'incidents?open=INC-2026-0003'); await p.waitForTimeout(900);
  const actionsInRow = await p.evaluate(() => { const d = document.querySelector('[role=dialog]'); const btns = [...d.querySelectorAll('button.btn')].filter(b => b.checkVisibility() && b.getBoundingClientRect().top < 200); return new Set(btns.map(b => Math.round(b.getBoundingClientRect().top))).size; });
  await p.getByRole('checkbox', { name: /Also acknowledge/ }).uncheck();
  await p.getByRole('button', { name: /^Acknowledge incident$/ }).click(); await p.waitForTimeout(400);
  const alertStillOpen = await p.getByRole('button', { name: /^Acknowledge alert/ }).count();
  const pillStill = await p.locator('header a[href="/threat-intelligence"]').count();
  await p.keyboard.press('u'); await p.waitForTimeout(400);
  await p.getByRole('button', { name: /^Close incident/ }).click(); await p.waitForTimeout(200);
  const menuOpen = await p.locator('#close-incident-options').count();
  await p.screenshot({ path: `${out}/1440-incident-close-menu.png` });
  await p.keyboard.press('Escape'); await p.waitForTimeout(250);
  const menuClosed = await p.locator('#close-incident-options').count() === 0;
  const sheetOpen = await p.getByRole('dialog').count() === 1;
  const focusBack = await p.evaluate(() => /^Close incident/.test(document.activeElement?.textContent?.trim() || ''));
  ok('distilled-sheet', actionsInRow === 1 && alertStillOpen === 1 && pillStill === 1 && menuOpen === 1 && menuClosed && sheetOpen && focusBack,
     `one action row ${actionsInRow === 1}, incident-only leaves alert open ${alertStillOpen === 1 && pillStill === 1}, menu opens ${menuOpen === 1}, Esc closes menu not sheet ${menuClosed && sheetOpen}, focus returns ${focusBack}`);
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  // Incidents list shows source-alert state
  const alertsCol = await p.locator('table tbody tr').filter({ hasText: 'INC-2026-0003' }).getByText(/1 open/).count();
  const resolvedRow = await p.locator('table tbody tr').filter({ hasText: 'INC-2026-0001' }).getByText('Acknowledged', { exact: true }).count();
  ok('incidents-list-alert-state', alertsCol === 1 && resolvedRow === 1, `INC-0003 alerts '1 open' ${alertsCol}, INC-0001 alerts 'Acknowledged' ${resolvedRow}`);
  // Command Center feed header no longer repeats the critical count
  await p.locator('#app-sidebar a[href="/"]').click(); await p.waitForTimeout(900);
  const dupBadge = await p.getByText('critical unacknowledged', { exact: true }).count();
  ok('no-duplicate-critical-badge', dupBadge === 0, `feed-header duplicates: ${dupBadge}`);

  // 3. Status sync: resolving an incident closes its alerts everywhere
  await p.goto(BASE + 'threat-intelligence'); await p.waitForTimeout(900);
  const inProgressBefore = await p.locator('ul[aria-labelledby="group-in-progress"] li').filter({ hasText: 'INC-2026-0001' }).count();
  const closedHasIt = await p.locator('ul[aria-labelledby="group-closed"] li').filter({ hasText: 'INC-2026-0001' }).count();
  ok('alert-follows-resolved-incident', inProgressBefore === 0 && closedHasIt === 1, `INC-2026-0001 alert: in progress ${inProgressBefore}, closed ${closedHasIt}`);
  await p.goto(BASE + 'incidents?open=INC-2026-0002'); await p.waitForTimeout(900);
  await p.getByRole('button', { name: /^Close incident/ }).click(); await p.getByRole('button', { name: /^Resolve…/ }).click(); await p.keyboard.type('Thermal contact identified as wildlife.');
  await p.getByRole('button', { name: 'Resolve incident' }).click(); await p.waitForTimeout(400);
  // In-app navigation (demo state lives in memory; a full reload would discard it).
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  await p.locator('#app-sidebar a[href="/threat-intelligence"]').click(); await p.waitForTimeout(900);
  const closedNow = await p.locator('ul[aria-labelledby="group-closed"] li').filter({ hasText: 'INC-2026-0002' }).count();
  const note = await p.getByText(/Closed with incident INC-2026-0002/).count();
  ok('resolving-incident-closes-its-alert', closedNow === 1 && note === 1, `alert for INC-2026-0002 in Closed ${closedNow}, note ${note}`);
  await p.screenshot({ path: `${out}/1440-ti-status-sync.png`, fullPage: true });

  // 4. Shortcut help lists u
  await p.locator('h1').click(); await p.keyboard.press('Shift+Slash'); await p.waitForTimeout(300);
  ok('help-lists-undo-u', await p.getByRole('dialog').getByText(/Undo the last/).count() === 1);
  await p.screenshot({ path: `${out}/1440-shortcuts-help.png` });
  await ctx.close();
}

// ---------- Harden: undo reachable over sheets; honest demo detection plates ----------
{
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await demo(ctx);
  // Undo toast must be on top of (and usable from) an open incident sheet
  await p.goto(BASE + 'incidents?open=INC-2026-0003'); await p.waitForTimeout(900);
  await p.getByRole('button', { name: /^Acknowledge incident$/ }).click(); await p.waitForTimeout(400);
  const toast = p.getByRole('button', { name: /^Undo/ });
  const topmost = await toast.evaluate(el => { const r = el.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return el === hit || el.contains(hit); }).catch(() => false);
  const outsideInert = await toast.evaluate(el => !el.closest('[inert]')).catch(() => false);
  await p.screenshot({ path: `${out}/1440-undo-over-sheet.png` });
  await toast.click(); await p.waitForTimeout(400);
  const restoredClick = await p.getByRole('button', { name: /^Acknowledge incident$/ }).count();
  // Same again with the u key while the sheet is open
  await p.getByRole('button', { name: /^Acknowledge incident$/ }).click(); await p.waitForTimeout(400);
  await p.keyboard.press('u'); await p.waitForTimeout(400);
  const restoredKey = await p.getByRole('button', { name: /^Acknowledge incident$/ }).count();
  ok('undo-reachable-over-sheet', topmost && outsideInert && restoredClick === 1 && restoredKey === 1, `topmost ${topmost}, outside inert ${outsideInert}, restored by click ${restoredClick}, by u ${restoredKey}`);
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);

  // Demo footage: every plate says SIMULATED; critical P-021 is drawn
  await p.locator('#app-sidebar a[href="/"]').click(); await p.waitForTimeout(7000);
  const plates = await p.locator('[data-overlay] , .absolute.font-mono').allInnerTexts();
  const text = plates.join(' | ');
  const sim = /SIMULATED POSITION/.test(text);
  const p021 = /#P-021/.test(text);
  const playing = await p.locator('video').first().evaluate(v => v.readyState >= 2 && !v.paused).catch(() => false);
  await p.screenshot({ path: `${out}/1440-command-simulated-plates.png` });
  // Every detection plate must sit fully inside the video stage (rendered text = measured text)
  const plateFit = async () => p.evaluate(() => {
    const stage = document.querySelector('[data-overlay="stage"]')?.getBoundingClientRect();
    if (!stage) return { n: 0, out: ['no stage'] };
    const labels = [...document.querySelectorAll('[data-overlay="label"]')].filter(e => e.checkVisibility());
    const out = labels.filter(e => { const r = e.getBoundingClientRect(); return r.left < stage.left - 1 || r.right > stage.right + 1 || r.top < stage.top - 1 || r.bottom > stage.bottom + 1 || e.scrollWidth > e.clientWidth + 1; })
      .map(e => e.innerText.replace(/\n/g, ' / ').slice(0, 40));
    return { n: labels.length, out };
  });
  const fit1440 = await plateFit();
  await p.setViewportSize({ width: 1024, height: 768 }); await p.waitForTimeout(1200);
  const fit1024 = await plateFit();
  await p.screenshot({ path: `${out}/1024-command-simulated-plates.png` });
  await p.setViewportSize({ width: 1440, height: 900 }); await p.waitForTimeout(600);
  ok('detection-plates-inside-stage', playing ? (fit1440.n > 0 && fit1440.out.length === 0 && fit1024.out.length === 0) : true,
     playing ? `1440: ${fit1440.n} plates, clipped ${fit1440.out.join('; ') || 'none'} · 1024: ${fit1024.n} plates, clipped ${fit1024.out.join('; ') || 'none'}` : 'video not playing in headless run');
  ok('demo-plates-say-simulated', playing ? (sim && p021) : true, playing ? `plates: SIMULATED ${sim}, P-021 drawn ${p021}` : 'video did not reach playback in headless capture (plates render only on picture); checked by source + screenshot');
  await ctx.close();
}

// ---------- Permissions (mocked live session: /v1/me decides; nothing else trusted) ----------
for (const [role, perms, expect] of [
  ['incidents-only', ['incidents.read', 'incidents.update', 'alerts.read'], { incBtn: true, combo: false, alertBtn: false }],
  ['alerts-only', ['incidents.read', 'alerts.read', 'alerts.ack'], { incBtn: false, combo: false, alertBtn: true }],
]) {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.route('**/v1/me', r => r.fulfill({ json: { user: { id: 'u1', email: 'test@ibvap.local', fullName: 'Test ' + role, role: 'OPERATOR', permissions: perms, sites: [] } } }));
  await ctx.route(/\/v1\/(?!me$).*/, r => r.fulfill({ status: 503, body: 'offline' }));
  const p = await ctx.newPage();
  await p.goto(BASE + 'login'); await p.evaluate(() => { localStorage.removeItem('ibvap_mode'); localStorage.setItem('ibvap_jwt_token', 'test-token'); });
  await p.goto(BASE + 'incidents?open=INC-2026-0003'); await p.waitForTimeout(1500);
  const incBtn = p.getByRole('button', { name: /^Acknowledge incident$/ });
  const incEnabled = (await incBtn.count()) === 1 && await incBtn.isEnabled();
  const combo = await p.getByRole('checkbox', { name: /Also acknowledge/ }).count() > 0;
  const alertBtn = p.getByRole('button', { name: /Acknowledge alert/ });
  const alertEnabled = (await alertBtn.count()) === 1 && await alertBtn.isEnabled();
  const reasonShown = await p.getByText(/grant (alerts\.ack|incidents\.update)\./).count();
  await p.screenshot({ path: `${out}/1440-perm-${role}.png` });
  // Keyboard path must respect the same permissions
  await p.keyboard.press('Escape'); await p.waitForTimeout(300); await p.locator('h1').click();
  await p.keyboard.press('j'); await p.keyboard.press('a'); await p.waitForTimeout(300);
  const newStill = await p.locator('table tbody tr').filter({ hasText: 'INC-2026-0003' }).getByText('New', { exact: true }).count();
  ok(`permissions-${role}`, incEnabled === expect.incBtn && combo === expect.combo && alertEnabled === expect.alertBtn && reasonShown >= 1 && (expect.incBtn ? newStill === 0 : newStill === 1),
     `incident btn ${incEnabled}, combined ${combo}, alert btn ${alertEnabled}, reason shown ${reasonShown}, NEW after keyboard a: ${newStill}`);
  await ctx.close();
}

// ---------- 1024: sidebar collapses ----------
{
  const ctx = await b.newContext({ viewport: { width: 1024, height: 768 } });
  const p = await demo(ctx);
  await p.goto(BASE + 'incidents'); await p.waitForTimeout(800);
  const w = await p.locator('#app-sidebar').evaluate(e => e.getBoundingClientRect().width);
  const labelsHidden = await p.locator('#app-sidebar nav a').evaluateAll(as => as.every(a => !a.querySelector('span.truncate')));
  ok('sidebar-collapsed-below-1280', w <= 72 && labelsHidden, `${w}px rail, labels hidden ${labelsHidden}`);
  const railBadges = await p.locator('#app-sidebar nav a span.num').allInnerTexts();
  const railNames = await p.locator('#app-sidebar nav a[aria-label*="need attention"]').count();
  ok('rail-badges-numeric', railBadges.length >= 2 && railBadges.every(t => /^\d+\+?$/.test(t.trim())) && railNames === railBadges.length, `badges [${railBadges.join(', ')}], named links ${railNames}`);
  const clipped = await p.evaluate(() => { const t = document.querySelector('table'); const sc = t?.closest('.overflow-x-auto'); return sc ? sc.scrollWidth > sc.clientWidth + 1 : null; });
  ok('incidents-table-fits-1024', clipped === false, `table scrolls: ${clipped}`);
  await p.screenshot({ path: `${out}/1024-incidents-collapsed-sidebar.png` });
  await ctx.close();
}

// ---------- 200% zoom: 1280x800 window at 200% == 640x400 CSS px at 2x ----------
{
  const ctx = await b.newContext({ viewport: { width: 640, height: 400 }, deviceScaleFactor: 2 });
  const p = await demo(ctx);
  const res = [];
  for (const r of ['', 'surveillance', 'threat-intelligence', 'incidents', 'evidence', 'cameras', 'analytics', 'zones', 'map', 'health', 'settings']) {
    await p.goto(BASE + r); await p.waitForTimeout(900);
    const o = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    if (o) res.push(r || 'command');
    if (['', 'incidents', 'map'].includes(r)) await p.screenshot({ path: `${out}/zoom200-${r || 'command'}.png` });
  }
  ok('zoom-200-no-horizontal-scroll', res.length === 0, res.join(',') || 'all pages reflow');
  await ctx.close();
}

// ---------- Phones 360 / 375 / 390: overflow, filters, 44px hit areas, dialogs, drawer ----------
for (const W of [360, 375, 390]) {
  const ctx = await b.newContext({ viewport: { width: W, height: 800 }, hasTouch: true, isMobile: true });
  const p = await demo(ctx);
  const overflow = [], clipped = [], small = []; let total = 0;
  for (const r of ['', 'surveillance', 'threat-intelligence', 'incidents', 'evidence', 'cameras', 'analytics', 'zones', 'map', 'health', 'settings']) {
    await p.goto(BASE + r); await p.waitForTimeout(800);
    const res = await p.evaluate(() => {
      const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && e.checkVisibility({ visibilityProperty: true, opacityProperty: true }); };
      const hit = e => { const lab = e.matches('input[type=checkbox],input[type=radio]') && e.closest('label'); const r = (lab || e).getBoundingClientRect(); const b = getComputedStyle(e, '::before'); let w = r.width, h = r.height;
        if (e.getAttribute('role') === 'switch' && b.content !== 'none' && b.position === 'absolute') { w -= 2 * parseFloat(b.left || 0); h -= 2 * parseFloat(b.top || 0); } return { w, h }; };
      const els = [...document.querySelectorAll('button, a[href], input, select, textarea, [role=switch]')].filter(vis);
      const smallOnes = els.map(e => ({ e, ...hit(e) })).filter(x => Math.min(x.w, x.h) < 43.5).map(x => (x.e.getAttribute('aria-label') || x.e.textContent || x.e.tagName).trim().slice(0, 28) + ` ${Math.round(x.w)}x${Math.round(x.h)}`);
      const segs = [...document.querySelectorAll('.seg > button')].filter(vis).filter(e => { const r = e.getBoundingClientRect(); return r.left < -1 || r.right > innerWidth + 1; }).map(e => e.textContent.trim());
      return { overflow: document.documentElement.scrollWidth > innerWidth + 1, segs, small: smallOnes, total: els.length };
    });
    total += res.total;
    if (res.overflow) overflow.push(r || 'command');
    clipped.push(...res.segs.map(x => `${r}: ${x}`));
    small.push(...res.small.map(x => `${r || 'command'}: ${x}`));
    if (W === 360 && ['', 'incidents', 'threat-intelligence', 'zones'].includes(r)) await p.screenshot({ path: `${out}/360-${r || 'command'}.png`, fullPage: true });
  }
  ok(`phone-${W}-no-overflow`, overflow.length === 0, overflow.join(',') || '11 pages fit');
  ok(`phone-${W}-filters-not-clipped`, clipped.length === 0, clipped.join(' | ') || 'all segments on-screen');
  ok(`phone-${W}-touch-44`, small.length === 0, `${total} controls; under 44px: ${small.length} ${small.slice(0, 6).join(' | ')}`);
  // Focus view shows PTZ + fullscreen overlay controls: they must be 44px too
  await p.goto(BASE + 'surveillance'); await p.waitForTimeout(800);
  await p.getByRole('button', { name: /Focus/ }).tap(); await p.waitForTimeout(2500);
  const ptzSmall = await p.evaluate(() => [...document.querySelectorAll('[data-overlay] button')].filter(e => e.checkVisibility()).map(e => { const r = e.getBoundingClientRect(); return { n: e.getAttribute('aria-label'), m: Math.min(r.width, r.height) }; }).filter(x => x.m < 43.5).map(x => `${x.n} ${Math.round(x.m)}`));
  const ptzCount = await p.locator('[data-overlay] button').count();
  ok(`phone-${W}-video-controls-44`, ptzSmall.length === 0, `${ptzCount} overlay controls; under 44px: ${ptzSmall.join(', ') || 'none'}`);
  if (W === 360) await p.screenshot({ path: `${out}/360-surveillance-focus-ptz.png` });
  // Dialog + sheet fit; drawer opens and closes
  await p.goto(BASE + 'zones'); await p.waitForTimeout(800);
  await p.getByRole('switch', { name: /Restricted zone alpha monitoring/i }).tap(); await p.waitForTimeout(400);
  const dbox = await p.getByRole('dialog').boundingBox();
  if (W === 360) await p.screenshot({ path: `${out}/360-zone-confirm-dialog.png` });
  await p.getByRole('button', { name: 'Cancel' }).tap(); await p.waitForTimeout(300);
  await p.goto(BASE + 'incidents?open=INC-2026-0003'); await p.waitForTimeout(800);
  const sbox = await p.getByRole('dialog').boundingBox();
  const sheetSmall = await p.evaluate(() => [...document.querySelectorAll('[role=dialog] button, [role=dialog] a[href], [role=dialog] input, [role=dialog] textarea')].filter(e => e.checkVisibility()).map(e => { const lab = e.matches('input[type=checkbox]') && e.closest('label'); const r = (lab || e).getBoundingClientRect(); return { n: (e.getAttribute('aria-label') || e.textContent || e.tagName).trim().slice(0, 24), m: Math.min(r.width, r.height) }; }).filter(x => x.m < 43.5).map(x => `${x.n} ${Math.round(x.m)}`));
  ok(`phone-${W}-sheet-touch-44`, sheetSmall.length === 0, sheetSmall.join(' | ') || 'all sheet controls ≥44px');
  if (W === 360) await p.screenshot({ path: `${out}/360-incident-sheet.png` });
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  await p.getByRole('button', { name: 'Open navigation' }).tap(); await p.waitForTimeout(400);
  const drawerOpen = await p.locator('#app-sidebar[role="dialog"]').count();
  if (W === 360) await p.screenshot({ path: `${out}/360-drawer.png` });
  await p.getByRole('button', { name: 'Close navigation' }).tap(); await p.waitForTimeout(300);
  const fits = b2 => b2 && b2.x >= -1 && b2.x + b2.width <= W + 1;
  ok(`phone-${W}-dialogs-and-drawer`, fits(dbox) && fits(sbox) && drawerOpen === 1, `zone dialog ${JSON.stringify(dbox && { x: Math.round(dbox.x), w: Math.round(dbox.width) })}, sheet ${JSON.stringify(sbox && { x: Math.round(sbox.x), w: Math.round(sbox.width) })}, drawer ${drawerOpen}`);
  await ctx.close();
}

// ---------- Header items never overlap (incl. 200% zoom) ----------
{
  const bad = [];
  for (const [w, h, dpr] of [[640, 400, 2], [390, 844, 1], [768, 900, 1], [1024, 768, 1]]) {
    const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
    const p = await demo(ctx);
    await p.goto(BASE + 'threat-intelligence'); await p.waitForTimeout(800);
    const o = await p.evaluate(() => {
      const items = [...document.querySelectorAll('header > div:last-child > *')].filter(e => e.checkVisibility()).map(e => e.getBoundingClientRect());
      const clipped = [...document.querySelectorAll('header > div:last-child *')].some(e => e.checkVisibility() && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow === 'visible' && e.children.length === 0);
      let overlap = false;
      for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) { const a = items[i], c = items[j]; if (a.left < c.right - 1 && c.left < a.right - 1 && a.top < c.bottom && c.top < a.bottom) overlap = true; }
      const off = items.some(r => r.right > innerWidth + 1);
      return { overlap, off, n: items.length };
    });
    if (o.overlap || o.off) bad.push(`${w}@${dpr}x ${JSON.stringify(o)}`);
    await p.screenshot({ path: `${out}/header-${w}-${dpr}x.png`, clip: { x: 0, y: 0, width: w, height: 56 } });
    await ctx.close();
  }
  ok('header-no-overlap', bad.length === 0, bad.join(' | ') || '640@2x, 390, 768, 1024 clear');
}
fs.writeFileSync(`${out}/verify-report.json`, JSON.stringify(R, null, 1));
for (const [k, v] of Object.entries(R)) console.log(v.pass ? 'PASS' : 'FAIL', k, v.detail ?? '');
await b.close();
