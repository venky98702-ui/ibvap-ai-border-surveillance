# IBVAP frontend redesign: Impeccable audit record

Last updated 26 Nov 2026. Scope: the whole React frontend (`src/`). Mode: Operate.

## 1. Impeccable methods actually executed

| Step | What happened |
|---|---|
| Installed skill | `impeccable` **v4.9.0**. Only SKILL.md is installed; there is no `reference/` folder and no `scripts/` launcher. |
| Reference playbooks | Following SKILL.md's instruction for missing files, I read the playbooks from the public repo `github.com/pbakaus/impeccable` at tag **`skill-v4.9.0`**, whose SKILL.md matches the installed copy. Files read: `craft-floor`, `operate`, `mode-operate`, `audit`, `critique`, `typeset`, `layout`, `polish`, `init`, `document`, `component-review`. |
| `impeccable context` (launcher) | **Did not run.** It downloads and executes a prebuilt engine binary, which Claude Code's permission classifier blocked. I followed SKILL.md's documented "Launcher unavailable" path instead. |
| `impeccable detect` (built-in checker) | **Did not run** (it is part of the same blocked engine). In its place I used these substitutes, labelled as such: axe-core 4 WCAG 2.2 AA scans, `antipattern-scan.sh` (craft-floor source scan), `audit-capture.mjs` (rendered overflow and target checks) and `verify-behaviour.mjs` (35 interaction checks). |
| `init` | One interview round, which produced `PRODUCT.md`. |
| `document` | Produced `DESIGN.md` (token frontmatter plus the eight canonical sections). |
| `critique`, Assessment A | Ran **five times** as an isolated sub-agent (initial, then after each fix round). It never saw axe or scan output or earlier scores. |
| `critique`, Assessment B | The substitute evidence above, run separately from A and combined afterwards. |
| `audit` (5 technical dimensions) | Scored before and after (§3). |
| `typeset`, `layout`, `harden`, `clarify`, `distill`, `adapt`, `polish` | Applied as playbooks in the fix rounds (§4). |
| Snapshot persistence (`critique-storage`, `audit-storage`) | Unavailable without the engine; this file is the persisted record. |

## 2. Usability score history (Nielsen, independent Assessment A)

| Round | Build | Score | Band |
|---|---|---|---|
| Initial | Pre-Impeccable redesign | 18/40 | Poor |
| 1 | First redesign pass | 25/40 | Acceptable |
| 2 | Pass 2: critical pill, undo, sidebar collapse, list keys | 28/40 | Good |
| 3 | Pass 3: alert/incident clarity, truthful demo feed, critical resolve note | 28/40 | Good |
| 4 | Pass 4: one clock, announcements, zone safety | 28/40 | Good |
| **Final** | **Pass 5: map sectors, count names, acknowledge labels (this build)** | **29/40** | **Good** |

Each round fixed the previous round's P1s; the fresh, stricter reviewer then surfaced new ones. The final score covers every code change: no source file changed after the final evidence capture or the final review.

### Final heuristic scores

| # | Heuristic | Score | Remaining issue |
|---|---|---|---|
| 1 | Visibility of system status | 3 | The collapsed rail (1024–1279px) shows badge counts as dots. With 2 faults at 1440 the fault pill truncates. |
| 2 | Match with real world | 3 | An alert whose incident is resolved still reads "In progress" in Threat Intelligence. |
| 3 | User control and freedom | 3 | Restricted-zone pause is protected only by undo. |
| 4 | Consistency and standards | 3 | Two acknowledge actions in the incident sheet. Dashed zone outlines vs dashed = fault. |
| 5 | Error prevention | 3 | One-click restricted-zone pause. The incident acknowledge leaves its alert open (warned after the fact). |
| 6 | Recognition rather than recall | 3 | Icon-only rail at 1024–1279. `u` is not listed in the shortcut sheet. |
| 7 | Flexibility and efficiency | 3 | No bulk acknowledge and no resolve or investigate keys. |
| 8 | Aesthetic and minimalist design | 3 | "1 critical" is repeated on Command. Stat strips repeat across pages. |
| 9 | Error recovery | 3 | Health's fault panel gives no next step. |
| 10 | Help and documentation | 2 | No explanation of threat score, risk weight or triage policy. |

## 3. Technical audit (Impeccable `audit` rubric)

| # | Dimension | Before | Final | Evidence |
|---|---|---|---|---|
| 1 | Accessibility | 2 | **3** | **0 axe violations** (WCAG 2.2 AA tags) on 12 routes and 3 overlay states, down from contrast failures on every page. 322 tab stops all show visible focus. 200% zoom reflows. New criticals are announced via an assertive live region. Not 4: no real screen-reader pass. |
| 2 | Performance | 3 | 3 | Route splitting unchanged. Main bundle 303 kB (95 kB gzip). No new dependencies. |
| 3 | Theming | 2 | 3 | Pages use tokens and shared classes. Inline colour remains in `SurveillanceVideo.tsx` (on-video HUD) and the login SVG. |
| 4 | Responsive | 2 | 3 | No overflow at 1920, 1440, 1024 or 390, and none at 200% zoom. 0 of 126 targets are under 24px, but 108 are under the 44px AAA guidance. |
| 5 | Implementation integrity | 1 | 3 | Scan totals before → after: uppercase-mono labels 13→3 (on-video HUD only), glyph icons 37→0 (the 14 remaining hits are `→` in comments), side stripes 2→0, `font-mono` 134→24 (data only). |
| | **Total** | **10/20 (Acceptable)** | **15/20 (Good)** | |

Evidence files:
- `screenshots/after/axe-report.json`
- `screenshots/verification/verify-report.json`
- `scan-before.txt`, `scan-after.txt`

## 4. Changes by round

**Pass 1 (redesign):**
- Tokens, contrast fixes, and shared components (`PageHeader`, `Panel`, `StatStrip`, `Segmented`, `GuardedButton`, `FeedBadge`, `Timeline`, `Meter`, the sheet Modal).
- Every page rebuilt.
- Keycloak-only login.
- Permission-aware controls.
- Demo scenario limited to demo sessions.
- `g` navigation and the `?` shortcut sheet.

**Pass 2:**
- Top-bar critical pill and nav count badges.
- Undo toast.
- One shared acknowledge style.
- Four-item Command stat strip.
- Sidebar rail below 1280px.
- Display-only `sentenceCase` / `titleCase`.
- `j/k/a/Enter` list keys (`useListKeys`).

**Pass 3:**
- **Biometric removal:** removed the remaining identity-implying copy ("Unknown person") and the stale "face panels" comment. FaceAnalysisPanel, `DEMO_IDENTITIES` and the "identity match" reason were already absent from runtime code.
- **Demo permissions:** the demo user now carries the database's OPERATOR grant under authoritative names (`alerts.ack`). The UI alias is deleted. Live sessions are unaffected.
- **Incidents:** the incident sheet lists its source alerts, each with its own acknowledge.
- **Truthful demo feed:** demo footage is reported as Recorded, never Live; the REC and LIVE HUD labels show only for real streams. Emoji are removed from the HUD.
- **Critical resolve:** HIGH and CRITICAL alert resolve requires a note (mirrors `ApiAlert.resolution`).
- **Header and layout:**
  - The header never overlaps at 200% zoom.
  - The closed phone drawer is hidden from the tab order and accessibility tree.
  - Table cells no longer wrap.
  - Threat Intelligence action columns are aligned.

**Pass 4:**
- One 24-hour clock across the console (`src/lib/time.ts`).
- Assertive announcement of new criticals on every page.
- The undo toast pauses on hover or focus, and `u` undoes.
- A paused RESTRICTED or CRITICAL zone raises a "Detection paused" fault and can be undone.
- The Critical tile turns neutral once acknowledged.
- Incident titles in sentence case and camera types in title case.

**Pass 5:**
- Border Map cameras are placed by their own sector, with six regions including F.
- Command KPI renamed "Unacknowledged alerts".
- Incident sheet button reads "Acknowledge incident".
- Analytics panel retitled "Detections by severity · demo dataset".

## 5. Verification (final build)

| Check | Result |
|---|---|
| TypeScript `tsc --noEmit` | Pass |
| Vite production build | Pass |
| Existing tests `npm run test:backend` | **111 / 111 pass**, 26 suites |
| Frontend unit tests | None exist in the repository |
| axe-core WCAG 2.2 AA | **0 violations**, 15 routes and states |
| Behaviour checks (`verify-behaviour.mjs`) | **35 / 35 pass** |
| Rendered layout 1920 / 1440 / 1024 / 390 | No page or document overflow; no runtime errors |
| 200% browser zoom (1280×800 window at 200%) | All 11 console pages reflow; header items do not overlap |
| Keyboard-only | 322 tab stops, all with visible focus. `g`+letter navigation, `j/k/a/Enter/u`, Esc closes sheets and returns focus. Shortcuts never fire while typing. `g a` does not acknowledge. |
| Touch (390, emulated touch) | 0 of 126 targets under 24px; tap opens an incident sheet; drawer close button is 36px |
| Biometric strings in production bundle | 0 |
| **Screen reader** | **Not verified.** No real assistive technology (VoiceOver or NVDA) was run. Roles, names and live regions are covered only by axe. |

## 5b. Round 6 (26 Nov 2026): "changes not visible" investigation and the outstanding fixes

**Diagnosis of `localhost:8443`:**
- Port 8443 is a Vite **dev server** (PID 27638, started 22:45) for this same folder. It is not git-managed. There is no service worker, and the browser console shows no errors.
- `curl` of `/src/pages/CommandCenter.tsx` and `/src/components/Layout.tsx` from 8443 returned the current code. Headless Chromium on 8443 rendered the current UI (the "Unacknowledged alerts" KPI, the critical pill, "RECORDED", the 24-hour clock).
- Earlier verification ran against a separate preview server on port 5199 (`dist/`). From this round on, every check runs against **8443 itself**.
- What was missing: the five fixes in §6 had been reported as *open* but were never implemented. An old browser tab can also keep stale modules until a hard refresh.

**Fixes implemented and verified on 8443:**

| Fix | Implementation | Verified by |
|---|---|---|
| Restricted-zone confirmation | Dialog names the zone, camera and sector, explains that detection pauses, Cancel is focused first, then "Pause detection". Undo is kept. SAFE and WARNING zones need no dialog. | `zone-pause-requires-confirmation`, `safe-zone-pause-no-dialog` |
| Incident acknowledgement | Each permission is checked independently: both → "Acknowledge incident and N alerts" plus "Incident only"; `incidents.update` only → incident only, with a note; `alerts.ack` only → incident disabled with the reason, alert enabled. Undo restores the exact prior incident and alerts. The `a` key uses the same path. | `incident-combined-ack-and-undo`, `permissions-incidents-only`, `permissions-alerts-only` (mocked live `/v1/me`) |
| Status synchronisation | Alerts are derived in `OperationsProvider`: a closed incident closes its alerts everywhere, with a note. Raw state is untouched, so undo or reopen restores them. | `alert-follows-resolved-incident`, `resolving-incident-closes-its-alert` |
| Tablet navigation | The rail shows numeric badges, and each link's accessible name includes the count and "including critical". | `rail-badges-numeric` (1024), screenshot `after/1279-command.png` |
| Mobile | Filters wrap full-width. Every control has a hit area of at least 44px below 768px (switches through an extended touch region, video controls included). Dialogs, sheet and drawer fit at 360, 375 and 390. | `phone-{360,375,390}-*` (no overflow, filters not clipped, 134 controls ≥44px, 8 video controls ≥44px, dialogs fit) |
| Shortcut help | `u` (undo) is listed in the `?` sheet. | `help-lists-undo-u` |
| Found while testing | The incident close-reason field did not receive focus when revealed, so keyboard typing was lost. Fixed with `autoFocus`. | The resolve flow in `resolving-incident-closes-its-alert` |

**Tests changed:** none were removed or weakened.
- Three assertions that encoded the old behaviour now assert the new behaviour:
  - the nav badge name now includes "including critical";
  - `a` now acknowledges the source alert as well;
  - in-app navigation replaces a full reload that discarded demo state.
- The one-click LOW/MEDIUM resolve test now runs whenever such an alert is open. With baseline data it is replaced by a stricter undo-after-noted-resolve check.

**Round 6 results (all against `http://localhost:8443`):**
- Behaviour checks: **55 / 55**.
- axe: **0 violations** across 15 routes and states.
- No overflow and no runtime errors at **1920, 1440, 1279, 1024, 390, 375 and 360**.
- TypeScript and production build pass.
- Test suite: **111 / 111**.
- Evidence: `screenshots/after/` (91 page captures), `screenshots/verification/` (29 interaction captures and the report), and the earlier set in `screenshots/previous-verified/` for comparison.

The usability score (29/40) was **not re-run** for this round; it still describes the build before these fixes.

## 5c. `/impeccable harden` (26 Nov 2026): the two P1s from the `src/pages` critique (28/40)

Snapshot read: `.impeccable/critique/src-pages-2026-11-26.md`. Both P1s are resolved; the P2s are untouched.

| Issue | Fix | Verified by (on `localhost:8443`) |
|---|---|---|
| Undo unreachable from an open incident sheet. The toast rendered inside the inert app root, below the modal's z-50. | `UndoToast` is portalled to `<body>` at z-60. The topmost element at its own position is the toast, it sits outside `[inert]`, and both click and `u` restore. | `undo-reachable-over-sheet` |
| The AI box contradicted the footage: boxes placed by zone framed empty road, and critical P-021 had no box. | On recorded demo footage every plate reads **SIMULATED POSITION**. Every active CAM-01 track is drawn (P-021 included), offset so boxes don't stack. Real streams are unchanged. | `demo-plates-say-simulated` (verified with the video playing) |
| Found while verifying: detection plates were clipped at the stage edge. The render printed a hardcoded line that differed from the measured text. | The plate renders exactly the lines used for placement. | `detection-plates-inside-stage` (1440 and 1024: 4 plates, 0 clipped) |

**Results:**
- Behaviour checks: **58 / 58**.
- axe: **0 violations**; no overflow or console errors at 1920, 1440, 1279, 1024, 390, 375 and 360.
- TypeScript and build pass; test suite **111 / 111**.

**Not tested:** right-to-left, CJK and long-translation text, network failure, slow connections, and real touch hardware (touch was emulated in Chromium).

## 5d. `/impeccable distill` (27 Nov 2026): incident sheet, Incidents list, duplicate critical count

Scope: P2 #3 from the `src/pages` critique, plus its "repeated critical count" observation.

| Before | After | Verified by (on `localhost:8443`) |
|---|---|---|
| The sheet had 4 peer buttons (Acknowledge incident and 1 alert / Incident only / Resolve… / Mark false positive…) wrapping onto 2–3 rows. | **One primary action** plus a **"Close incident"** disclosure holding Resolve… and Mark false positive…, each with a one-line meaning. "Incident only" became a pre-checked **"Also acknowledge N source alert(s)"** checkbox, shown only when the role holds `alerts.ack`. | `distilled-sheet` (1 action row; unticking leaves the alert open; Esc closes the disclosure, not the sheet; focus returns to the trigger), `incident-combined-ack-and-undo`, `permissions-*` |
| The Incidents list hid source-alert state. | An **Alerts** column ("1 open" in red/amber, "Acknowledged", "None"), on phones as well. Below 1280px, Track yields and Detected shows the time only (full date in the tooltip and for screen readers), so the table still fits at 1024. | `incidents-list-alert-state`, `incidents-table-fits-1024` |
| The critical count appeared 4 times on Command Center. | The feed-header badge is removed; the top-bar pill and the Critical stat carry it. | `no-duplicate-critical-badge` |

**Found during this pass and fixed:**
- **Duplicate names:** the sheet's X button and the new trigger were both named "Close incident". The X is now "Close details".
- **Small target:** the checkbox was 16px. The clickable label row is now ≥32px on desktop and ≥44px on phones. The probes now measure a labelled checkbox by its label, as WCAG 2.5.8 defines the target.
- **Escape:** the modal's focus trap closes an open disclosure (`[data-dismiss-on-escape]`) before the dialog itself.
- **Build break:** a misplaced JSX comment broke compilation for about a minute while I worked. It was caught by `tsc` and fixed before verification.

**Nothing removed:** both closing outcomes, incident-only acknowledgement and the track ID remain, one step away.

**Results:**
- Behaviour checks: **64 / 64**.
- axe: **0 violations**, no small targets, no overflow and no console errors at 1920, 1440, 1279, 1024, 390, 375 and 360.
- TypeScript and build pass; test suite **111 / 111**.

## 5e. Full visual redesign: "Midnight Intelligence" (27 Nov 2026)

**Route:** Impeccable new-work, *replace the visual world*. The user pinned the direction whole: "sophisticated dark intelligence aesthetic: deep charcoal/midnight navy surfaces, restrained electric blue and cyan accents, clear red/amber severity indicators, refined typography, subtle borders…", plus a premium Command Center. Per new-work §3, a direction pinned this completely runs no concept roll and no decision page (the `concept-seed` and `serve-question` scripts also need the blocked launcher). It is an Operate surface, so the build is code-led. **DESIGN.md is replaced.** The pin is recorded in its frontmatter (`world: pinned …`). Backup: `../IBVAP-src-backup-20261127-002223-pre-midnight`. Previous captures: `screenshots/previous-graphite/`.

**What changed (structure, not only colour):**

| Area | Change |
|---|---|
| Tokens | Four midnight surface depths (`#060a13` → `#16223a`) with blue-tinted text. Electric-blue accent (fill `#2563eb`, white text 5.2:1). New **signal cyan** (`#5fd4e6`) reserved for live and healthy state, so the `INFO` and `ok` tones in `semantics.ts` moved to cyan. 35 hardcoded graphite literals remapped across 15 files. Contrast measured before writing: text 15.8 / 9.5 / 6.6 / 5.4 : 1 on panels. |
| Type | Inter Tight for display roles (page titles 24px, panel titles, figures, the posture word). New `label-caps` role (11px, +0.07em, uppercase) for table heads, stat labels and nav groups. Mono stays data-only. |
| Depth | Panels: a top-lit gradient, a 1px hairline and an offset-plus-blur shadow with an inner top highlight. Overlays get a deeper shadow. Severity appears as **washes** (posture block, critical cell, incident sheet header), never stripes. |
| **Signature: threat posture band** | Command Center opens with one posture word (Critical / Elevated / Guarded / Nominal from the most severe unresolved alert), a **six-sector strip** (each sector coloured by its most severe open threat, violet hatching for a camera fault, cyan for nominal, linking to the Border Map), and the four operational figures. All values are derived from the same alerts and tracks shown below. Stacks on phones; 3×2 sectors below 400px. |
| Navigation | 252px gradient rail with a new brand mark (coverage arcs over a horizon, no emblem), caps group labels, 40px items, an active item lifted with a hairline blue edge, and the user card as a raised panel. 68px icon rail below 1280px with numeric badges. 64px top bar. |
| Tables | Caps heads on a translucent rail (sortable heads now inherit the role), 12px row padding, blue-tinted hover. |
| Charts | Series told apart by hue: persons electric blue, vehicles signal cyan, threat events near-white. Midnight gridlines, raised tooltip. |
| Threat feed, incident sheet, auth | The feed inherits the new depth and severity tints. The incident sheet header gets a severity wash. Login gets the brand mark and palette. |

**Preserved:** every feature, permission gate, keyboard shortcut, undo path, announcement, and the video-left, feed-right Command Center layout. Nothing removed.

**Found and fixed during verification:**
- Sector buttons were 43px at 360px; they now form a 3×2 grid below 400px.
- Stat labels truncated at 1440 and on phones; the band was rebalanced and caps labels wrap on phones.
- Sortable table heads didn't inherit the caps role.
- Dead `3xl:` variants were removed so the code matches what renders.

**Tests:** one assertion updated to the new design spec (rail ≤ 72px *and* labels hidden; it was ≤ 64px). One strengthened: the critical tile now asserts `data-alert="none"`, replacing a comparison against a hard-coded old RGB value.

**Results (all against `http://localhost:8443`):**
- Behaviour checks: **64 / 64**.
- axe: **0 violations**, no small targets, no overflow, no console errors at **1920, 1440, 1279, 1024, 390, 375, 360**.
- 200% zoom reflows, and the header never overlaps.
- TypeScript and Vite build pass; test suite **111 / 111**.
- Evidence: `screenshots/after/` (redesign), `screenshots/previous-graphite/` (before).

**Superseded:** this dark appearance was replaced by light mode in §5f, where the critique, adapt and polish passes were also done.

## 5f. Light-mode correction, independent critique, adapt and polish (27–29 Nov 2026)

**Why.** The Midnight redesign (§5e) put midnight-navy surfaces across the whole interface. That broke an explicit requirement: **IBVAP must use light mode.** This round restores light mode first, then runs the critique, adapt and polish passes. It does not polish the dark look.

**Backup:** `../IBVAP-src-backup-20261127-015243-pre-light` (src and DESIGN.md).

### Appearance (`DESIGN.md`, now "IBVAP: Daylight Intelligence")

**Surfaces and type**
- **Surfaces:** ground `#f6f5f1` (warm off-white), panels `#ffffff`, secondary `#f3f5f8` (light cool grey), sidebar `#ecebe6` (light neutral), selected `#e8effd`.
- **Text:** dark navy and charcoal, `#111b2e` down to `#5b667c`.
- **Lines and shadows:** lines `#e2e6ec`; shadows are a hairline plus a soft ambient shadow.

**Colours kept from the previous world**
- **Electric blue:** the fill `#2563eb`, with text `#1d4ed8`.
- **Signal cyan:** text `#0b7287`, fills `#0ea5c4`.
- **Severity:** the fills are unchanged, and the text uses darker shades that pass contrast on light surfaces.
- **Violet faults:** `#7c3aed`.

**How it was done**
- The `slate`, `cyan` and `signal` scales and the severity text shades were remapped as light-mode tokens. That fixed the existing class names in one place, with no edits per class.
- A `.theme-dark` scope restores the dark values for the media islands only: `SurveillanceVideo` and `LivePlayer`. Video stays dark because footage is dark.
- `semantics.ts` gained `THREAT_TEXT_ON_DARK` and `SYS_FAULT_ON_DARK` for the video overlay.

**Converted by hand**
- Literal `text-white` and `bg-white/x`: ink and `var(--hover)` tokens outside the media.
- Modal scrims: now navy.
- The sign-in illustration.
- Evidence "no media" placeholders: now light hatching.
- The zone canvas: now a light grid.
- Chart colours.

**Kept unchanged:** the posture band, the A–F sector strip, the operational figures, the brand mark, grouped navigation, tables and charts, the severity-tinted incident header, and video-left, feed-right.

### Independent critique (`src/pages`, light build)

An isolated reviewer agent scored the light-mode screenshots plus the source. It had no access to the design rationale. **Score: 29/40, +1 against the 28/40 baseline.**

| # | Heuristic | Score |
|---|---|---|
| 1 | Visibility of system status | 3 |
| 2 | Match with real world | 3 |
| 3 | User control and freedom | 3 |
| 4 | Consistency and standards | 2 |
| 5 | Error prevention | 3 |
| 6 | Recognition rather than recall | 3 |
| 7 | Flexibility and efficiency | 3 |
| 8 | Aesthetic and minimalist design | 3 |
| 9 | Error recovery | 3 |
| 10 | Help and documentation | 3 |

The reviewer confirmed that the screens "read as one light UI", and that the only dark surfaces outside the video were the evidence thumbnails, which are now fixed.

**Caveat:** the reviewer saw screenshots taken before adapt and polish. Its P1–P5 findings are fixed below, so this score is the **pre-fix** score. It was not re-run after the fixes.

### Adapt
- **Tablet Command Center (1024–1279):**
  - The layout is video-left, feed-right from `lg`, with a 300–340px feed column (400px from `xl`).
  - Before, the feed ran full width and the video sat below the fold.
- **Phone incident sheet:**
  - The workflow actions moved into a sticky footer in thumb reach. They render once, via `useIsPhone`, with no duplicate IDs.
  - Source-alert titles wrap instead of being cut off.
  - The per-alert button is now a neutral button, so the sheet has one filled primary.
- **Border Map:**
  - Zoom controls are one row inside the border strip, and the legend is a bar under the canvas. Before, at 390px, the controls covered Sector C or CAM-06 and the legend covered CAM-04 and CAM-05.
  - The critical ring was off-centre: the marker was translated twice, by a Tailwind `translate` class plus an inline transform. It is now centred.
  - Threat labels use the text-strength shades.

### Polish
- **Navigation badges:** one style at every width, solid red for critical and neutral grey otherwise. Before, the sidebar used a pale pink pill and the rail a red disc.
- **Preference toggles and duplicate switches:**
  - Settings and Virtual Zones had separate switch copies. Both now use one shared `Switch` in `ui.tsx`.
  - The off state was a white knob on a pale track. It is now a white track with a 3:1 outline and a slate knob.
- **Analytics reconciliation:**
  - **Before:** threat events were 14 hourly but 7 by camera, severity and sector, and detections were 91 against 67 by camera.
  - **After:** one dataset totals 7 and 67 in every view. "Detections by severity" is renamed "Threat events by severity", and sector C-07, with 0 alerts, shows "None" instead of LOW.
  - A `RECONCILES` check shows a visible warning if a breakdown drifts.
- **Fault breadcrumb:** the header shows the first fault plus "+N more" instead of one string cut off mid-word. The accessible name keeps the full list.
- **Design tokens:**
  - Every hard-coded dark hex value outside the media was mapped to the light tokens.
  - New `--hover`, `--hover-strong`, `--scrim`, `--field` and `--thead` variables and the `.media-placeholder` class.
  - The dead `3xl:` class was removed.
  - **Contrast fix:** HIGH text was darkened to `#a8360a`. axe had measured the earlier `#c2410c` at 4.3:1 on orange-tinted feed cards.

### Final verification (`http://localhost:8443`, after every change above)
- **Accessibility (axe, WCAG 2.2 AA tags):** **0 violations** across 24 pages and states.
- **Responsive:** no overflow, no targets under 44px on phones, and no console errors at **1920, 1440, 1279, 1024, 390, 375 and 360**.
- **Behaviour checks:** **64 / 64**, including 200% zoom reflow, keyboard navigation, the sheet touch targets and no header overlap.
- **Type check:** `tsc --noEmit` passes.
- **Production build:** `vite build` passes.
- **Existing test suite:** `npm run test:backend`, **111 / 111**.
- **Screenshots:** fresh captures in `screenshots/after/` (92 PNGs plus `axe-report.json`) and behaviour captures in `screenshots/verification/`. The Midnight captures moved to `screenshots/previous-midnight/`, and the critique inputs are in `screenshots/light-critique/`.
- **Screen reader:** still **unverified**. No real assistive technology was run.

### Still open (from the critique, not in this round's scope)

**Data consistency**
- CAM-03 shows 0 threats in the static Analytics data, but has an open HIGH alert in the live demo store.
- "7 raised today" doesn't match the 5 alerts on Threat Intelligence.
- Fix: derive Analytics from the operations store.

**Consistency (heuristic 4)**
- Settings switches need Save, while zone switches and the Threat Intelligence sound button apply at once.

**`clarify` items**
- Define the threat-score scale.
- Warn before enabling auto-acknowledge.
- Make disabled analytics ranges look clearly disabled.

**Other gaps**
- "Connecting" video tiles have no timeout or retry.
- There is no bulk acknowledge.
- Arbitrary `text-[Npx]` sizes should move onto a type scale, and the inverted scale names could become semantic (`ink-*`, `line-*`).

## 5g. `/impeccable clarify src/pages` (29 Nov 2026)

**How it was run.** The Impeccable launcher was not run, so the context came from PRODUCT.md and DESIGN.md (the documented fallback). The guidance came from `reference/clarify.md` at tag v4.9.0.

**Audience.** Operators on long shifts, deciding under pressure. Each message says what happened, why it matters, and what to do next. Every rewrite was checked against what the code actually does:
- No threat-score bands are defined anywhere, so none are claimed.
- Risk weight is validated only as 1–10 (`core.py:206`), so only that scale is stated.

| Where | Before | After |
|---|---|---|
| Incident sheet | "Threat score out of 100" | "Threat score, 0–100: how strongly the AI rates this as a threat, from the reasons below. Higher is more urgent." |
| Settings, auto-acknowledge | "New low-severity alerts arrive already acknowledged." | Adds the consequence: they skip Needs acknowledgement, nobody is prompted to review them, and they stay under In progress. |
| Threat Intelligence, empty groups | "Nothing here." | In progress: "No alert is being worked on. Alerts move here once someone acknowledges them." Closed: "No alert has been resolved yet…" |
| Analytics, 7 and 30 days | Faded buttons; the reason only in a hover tooltip | A visible sentence that the button points to: "7- and 30-day views need stored history, which the demo dataset does not have." |
| Disabled controls | "Your role (VIEWER) lacks alerts.ack" | "The Viewer role can't acknowledge alerts. Ask an administrator to grant alerts.ack." (the ID is kept for the administrator) |
| Sign-in errors | Raw Keycloak strings, for example "Authentication failed (HTTP 401)" or "Failed to fetch" | Wrong credentials, disabled account, account not set up, server error and unreachable service each say what happened and what to do. The technical detail goes to the console. |
| Failed alert broadcast | "Broadcast failed · {raw error}" | "Broadcast failed. Other operators were not notified of this alert. Retry, or tell them directly." (the raw error moves to a tooltip) |
| Confidence | "AI confidence", "Confidence" and "Detection confidence" | "Detection confidence" everywhere; the Command Center reads "Average detection confidence". |
| Zones | "risk weight 8/10" | "risk weight 8 of 10", with a tooltip giving the 1–10 scale |
| Command Center feed | "No incident yet" | "No incident linked" (the same wording as Threat Intelligence) |
| Demo event log | Capitals and jargon, for example "HUMAN HEAT SIGNATURE DETECTED — D-03" or "PTZ tracking enabled" | Sentence case and plain words, for example "Human heat signature detected in sector D-03" or "Pan-tilt-zoom tracking on" |
| System Health, edge nodes | "Nothing is shown rather than invented values." (written for developers) | "Edge-node health appears here once the platform backend is connected." |

**Test change.** The permission check `permissions-*` looked for `/lacks (alerts.ack|incidents.update)/`. It now looks for `/grant (alerts.ack|incidents.update)./`. It still requires the specific missing permission to be named, so it is just as strict. Both copies were changed: the scratchpad one and `docs/design/verify-behaviour.mjs`.

**Verification (`http://localhost:8443`):**

| Check | Result |
|---|---|
| Accessibility (axe) | 0 violations across 24 pages and states |
| Responsive, at 1920, 1440, 1279, 1024, 390, 375 and 360 | No overflow, no small targets, no console errors |
| Behaviour checks | **64 / 64** |
| Type check and build | Pass |
| Existing test suite | **111 / 111** |
| Failed sign-in, checked in the browser against the absent Keycloak | Shows the "Can't reach the sign-in service" message |

Captures are in `screenshots/clarify/`.

**Still open:** making the Settings switches apply instantly (a behaviour change, not copy), a timeout and retry message for "Connecting" video tiles, and deriving Analytics from the operations store.

## 5h. `/impeccable polish src/pages` (29 Nov 2026)

**How it was run.** The Impeccable launcher was not run, so the context came from PRODUCT.md and DESIGN.md. The guidance came from `reference/polish.md` at v4.9.0. No critique snapshot was read through `critique-storage`, because that needs the launcher; the open findings from §5f and §5g were used instead. The pass is refinement only: the light world, the layout and the copy are unchanged.

Fixes in triage order (polish.md §3):

**1. Misleading state**
- **Alert counts disagreed across pages.**
  - Command Center said "7 raised today": a hard-coded 7 plus new alerts. Threat Intelligence listed 5.
  - Camera Network and Live Surveillance used hard-coded per-camera "Alerts today", so CAM-03 showed 0 despite an open HIGH alert.
  - Analytics used its own static threat data.
  - **Fix:** all of them now derive from the one alert list, via the new `src/lib/alertStats.ts`. Analytics threat events, the per-camera and per-severity breakdowns, the sectors and the hourly threat line come from the alerts and incidents. Person and vehicle detections stay a labelled static dataset, because there is no detection store.
  - **Checked in the browser:** Threat Intelligence 5, Command Center "5 raised today", Analytics 5 threat events, and CAM-03 shows 1 alert today.
- **The video tile could spin forever on "Connecting".** Any connect or reconnect attempt with no frame after 15 seconds now counts as a failure and uses the existing back-off.
  - **Checked in the browser with a hung stream** (`docs/design/hang.mjs`): "Connecting" at 5s, "Reconnecting, attempt 1 of 3" at 20s, attempt 2 at 45s, then "No signal" with Retry connection at about 80s.

**2. Interaction consistency**
- **Save behaviour:** Settings needed a Save step, while zone switches and the alert-sound control applied at once. Settings now applies instantly with an undo toast (and `u`). "Restore defaults" can be undone too and is disabled when nothing differs from the defaults.
- **The Threat Intelligence alert-sound control** was a button pretending to be a switch. It now uses the shared `Switch` with a visible label.

**3. Design-system drift**
- **Colours:** every literal colour left in pages and shared components is now a token. New variables: `--line-hover`, `--critical-wash` and `--critical-line`. Values that code adds an alpha suffix to use the `INFO_FILL` and `SYS_FAULT` constants instead.
- **Type scale:** five theme tokens (`text-meta`, `text-ui`, `text-title`, `text-figure-sm`, `text-figure`) replace about 100 bracketed px sizes in 19 files and in the component CSS.

**4. Visual**
- The zero-offset orange glow on the thermal detection box is removed.
- The avatar gradient faded to `#c4d5fa`, so the white initial lost contrast at one corner. It is now a solid accent fill.

**5. Cleanup**
- The dead `hover:text-cyan-300` on `.link` and the unused Settings draft state are removed.
- A temporary test hook for the connect timeout was added and then removed: the hung-stream check runs against the real 15 seconds.

**Verification (`http://localhost:8443`, after the last change)**

| Check | Result |
|---|---|
| Accessibility (axe) | **0 violations** across 24 pages and states |
| Responsive, at 1920, 1440, 1279, 1024, 390, 375 and 360 | No overflow, no small targets, no console errors |
| Behaviour checks | **64 / 64** |
| New polish checks (`docs/design/polishcheck.mjs`) | **5 / 5**: Settings applies instantly with undo, no Save button, the sound switch toggles, counts agree, the connect timeout |
| Hung-stream walk-through | As above |
| Type check and production build | Pass |
| Existing test suite | **111 / 111** |
| Screen reader | Still unverified |

Screenshots: `screenshots/after/` (92, refreshed), `screenshots/polish/`, `screenshots/verification/`.

**Still open (outside polish scope):** a re-run of the independent critique score (the last is 29/40, taken before the adapt, clarify and polish fixes); bulk acknowledge; and stored history for the 7-day and 30-day analytics ranges, which needs a backend.

## 5i. Critique fixes, run in order (29 Nov 2026)

**How it was run.** The fixes come from the `/impeccable critique src/pages` run of 29 Nov: 29/40, snapshot `.impeccable/critique/src-pages-2026-11-29.md`. The user chose: operator feedback first, all five priority issues, and a new wall view.
- **Launcher:** unavailable throughout, so context came from PRODUCT.md and DESIGN.md.
- **Backups:** `../IBVAP-src-backup-20261129-204449-pre-critique-fixes`, plus the original videos in `../IBVAP-videos-original-20261129/`.

### 1. `harden`: operator feedback (P1 ×2)
- **Shared logic.** The posture logic moved to `src/lib/posture.ts`, where `derivePosture` and `deriveSectors` serve both the Command Center and the wall view.
- **The hint now tracks handling state**, and gains one next-step button:

| State | Hint | Button |
|---|---|---|
| Not acknowledged | "1 critical alert not acknowledged" (bold red) | Review alert (red) |
| Acknowledged | "Acknowledged · not yet investigated" | Investigate INC-2026-0003 |
| Investigating | "Acknowledged · under investigation" | Open INC-… |

- **Visual change once handled:** the wash halves and the shield becomes a check.
- **No time is shown,** because alerts do not record when they were acknowledged. None was invented.
- **Checked in the browser:** the hint changed from "1 critical alert not acknowledged" to "Acknowledged · not yet investigated", and the button became "Investigate INC-2026-0003".
- **Sector cells print their state and count** ("Critical 1", "High 1", "Fault", "Nominal"). They are at least 64px tall, and 3×2 below 640px.

### 2. `optimize`: Live Surveillance "Connecting" (P1)

**Measured** with `docs/design/ttff.mjs`: every tile left "Connecting" only at about 15.4s, when the timeout fired. Tracing the media events found two causes:
- **Missed event.** On first load, `loadeddata` never reached the component, although `canplay` fired at about 8.7s. **Fix:** a frame counts as arrived on `loadeddata`, `canplay` or `playing`.
- **Index at the end.** Four of the five recordings stored their `moov` index at the end of the file, so the browser had to download all of it first. **Fix:** a lossless `ffmpeg -c copy -movflags +faststart` remux. Codec, duration and packet count were checked identical (h264, 8.0s, 192 packets).

**Result:** all tiles left "Connecting" at **0.55s** in two runs. At 1.5s every video is playing with readyState 4. The 15s timeout and retry path still works: the hung-stream test ends in "No signal" with Retry.

### 3. `polish`: consistency (P2)
- **Incident sheet:** while "Also acknowledge" is ticked, the source alert shows "Included in Acknowledge incident" and has no second button. Unticking brings the button back, as the existing test expects.
- **Investigating:** the new `progress` tone, in blue instead of the healthy cyan.
- **Zone pause:** the confirm button is now primary. `btn-critical` stays reserved for acknowledging critical alerts.
- **Tokens:**
  - New meaning tints (`--critical-*`, `--fault-*`, `--signal-*`, `--accent-tint`), control fills, and `--placeholder`, `--row-hover`, `--focus-halo` and the scrollbar colours.
  - Every inline `rgba()` tint in pages and components, and every hex in the component CSS, now uses them.
  - `text-data` (12.5px) and `text-sm` replace the last bracketed sizes.
  - **Literal values left on purpose:** three shadow values, the fullscreen-video backdrop, and the 10px rail badge.

### 4. `audit`: the Degraded pill (P2)
- **Before:** a link marked `role="status"`, which hid the fact that it is a link.
- **After:** a plain link whose name starts with its visible text and adds the full list: "Degraded · 1 fault CAM-06 offline . CAM-06 offline. Opens System Health". A separate, hidden polite status region announces fault changes.
- **Sector cell names** start with the visible text too: "Sector A Critical 1 open alert. Open Border Map".
- **axe now runs a rule it skipped before.** Once the pill was a plain link, axe's label-content-name-mismatch rule applied to it. It flagged 17 nodes; all are fixed.
- **Test change, not weakened:**
  - `verify.mjs` and `docs/design/verify-behaviour.mjs` found the pill by `[role="status"]` and read its `aria-label`.
  - They now read `header a[href="/health"]` text content.
  - They still require "Detection paused: Restricted Zone Alpha" to appear, and to disappear after undo.

### 5. `shape` and build: wall view (`/wall`)
- **Shape:**
  - **Purpose:** a read-only screen for the night-shift operator reading a wall monitor at about 3 m.
  - **Content:** posture, then sectors, then the newest unacknowledged critical alert, then three figures.
  - **Look:** the same light world and data. Fluid `text-wall-*` tokens, roughly twice the desk scale.
  - **Correction (re-critique):** in demo mode the wall tab has its own in-memory store, so it does **not** reflect desk actions. Only live sessions agree, through the API and event stream.
- **Build:** `src/pages/WallView.tsx`.
  - Outside the console shell, sharing `ConsoleProviders` (now exported from `Layout.tsx`) and `posture.ts`.
  - Opened in a new tab from the monitor icon in the console header.
  - Nothing on it can be actioned except a "Console" link.
- **Checked** at 1920, 1440, 1024 and 390, and covered by the audit at all 7 widths.

### Final verification (`http://localhost:8443`, after every change)

| Check | Result |
|---|---|
| axe (WCAG 2.2 AA tags) | **0 violations** across 25 pages and states, including `/wall` |
| Responsive, at 1920, 1440, 1279, 1024, 390, 375 and 360 | No overflow, no small targets, no console errors |
| Behaviour checks | **64 / 64** |
| Polish checks | **5 / 5** |
| Time to first frame | About 0.55s per tile |
| `tsc` and `vite build` | Pass |
| Existing test suite | **111 / 111** |
| Screen reader | Still unverified. Only the accessible names were checked, with Playwright's aria snapshot. |

**Evidence:**
- `screenshots/after/` (98 captures) and `screenshots/critique-fixes/`.
- The scripts `docs/design/ttff.mjs` and `docs/design/audit2.mjs` (`audit-capture` plus `/wall`).

## 6. Remaining issues (from the final review). Items 1–5 and the `u` help entry are now fixed (§5b); the rest of item 6 and item 7 remain.

1. **[P1] Restricted-zone pause** is one click, protected by undo only. It should require an inline reason.
2. **[P1] Two-step acknowledge** in the incident sheet: acknowledging the incident does not acknowledge its source alert. Merging them crosses two permissions (`incidents.update`, `alerts.ack`) and is a product decision.
3. **[P2] Alert state vs incident state:** a resolved incident's alert still shows "In progress" in Threat Intelligence and on the map.
4. **[P2] The 1024–1279 icon rail** shows badge counts as dots and relies on tooltips.
5. **[P2] Phones:** segmented filters clip; 108 of 126 targets are under 44px (AAA guidance); sheet actions sit at the top.
6. **[P3] Polish:**
   - `u` is missing from the shortcut sheet.
   - The map halo is off-centre.
   - Health sparklines and fault panel need work.
   - Analytics' disabled time ranges give no visible reason.
7. **Out of scope:**
   - The video HUD keeps its own monospace overlay and inline colours.
   - `src/imports/pasted_text/ibvap-platform-prompt.md` (not imported, not in the build) still describes the removed face-analysis feature. Delete or archive it; I left it because source files were not to be deleted.
   - Incident, zone and evidence workflows remain local session state until wired to the API.
