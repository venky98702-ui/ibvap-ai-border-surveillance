---
name: IBVAP: Daylight Intelligence
description: Light-mode security-operations console for AI-assisted border surveillance; warm off-white ground, white panels, dark navy type, one electric-blue accent, signal cyan for live state, severity colour only where it means something.
world: pinned (user requirement, 29 Nov 2026): "IBVAP must use LIGHT MODE. Warm off-white background, white panels, very light cool grey secondary surfaces, light neutral sidebar, dark navy and charcoal typography, subtle grey borders, restrained natural shadows." Electric blue, signal cyan, red/orange/amber/green severity and violet faults are kept from the previous world.
colors:
  ground: "#f6f5f1"
  rail: "#ecebe6"
  panel: "#ffffff"
  raised: "#f3f5f8"
  selected: "#e8effd"
  table-head: "#f7f8fa"
  line: "#e2e6ec"
  line-strong: "#cdd3dc"
  text-primary: "#111b2e"
  text-secondary: "#354157"
  text-tertiary: "#4c586e"
  text-meta: "#5b667c"
  text-disabled: "#8a93a4"
  accent: "#1d4ed8"
  accent-fill: "#2563eb"
  accent-fill-hover: "#1d4ed8"
  signal: "#0b7287"
  signal-fill: "#0ea5c4"
  threat-critical: "#ef4444"
  threat-high: "#f97316"
  threat-medium: "#f59e0b"
  threat-low: "#22c55e"
  threat-critical-text: "#b91c1c"
  threat-high-text: "#a8360a"
  threat-medium-text: "#a15c07"
  threat-low-text: "#15803d"
  sys-fault: "#7c3aed"
  media-dark-ground: "#060a13"
typography:
  page-title:
    fontFamily: "Inter Tight, Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 600
    lineHeight: 1.33
    letterSpacing: "-0.02em"
  figure:
    fontFamily: "Inter Tight, Inter, sans-serif"
    fontSize: "1.625rem"
    fontWeight: 600
    lineHeight: 1.23
    letterSpacing: "-0.02em"
  panel-title:
    fontFamily: "Inter Tight, Inter, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "-0.01em"
  label-caps:
    fontFamily: "Inter, sans-serif"
    fontSize: "0.6875rem"
    fontWeight: 600
    lineHeight: 1.45
    letterSpacing: "0.07em"
  body:
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1.5
  data:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "0.78125rem"
    fontWeight: 400
    lineHeight: 1.4
rounded:
  sm: "6px"
  md: "9px"
  lg: "14px"
  pill: "9999px"
spacing:
  "1": "4px"
  "2": "8px"
  "3": "12px"
  "4": "16px"
  "5": "20px"
  "6": "24px"
components:
  button-primary:
    backgroundColor: "{colors.accent-fill}"
    textColor: "#ffffff"
    rounded: "{rounded.md}"
    height: "36px"
    padding: "0 14px"
  button-primary-hover:
    backgroundColor: "{colors.accent-fill-hover}"
  button-neutral:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.md}"
    height: "36px"
  panel:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.lg}"
  field:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.md}"
    height: "36px"
  badge:
    rounded: "{rounded.sm}"
---

# Design System: IBVAP, Daylight Intelligence

Source of truth: `src/index.css` (tokens and the component layer), `src/components/ui.tsx` (shared components), `src/lib/semantics.ts` (meaning-to-colour) and `src/lib/time.ts` (the one clock). Product context: `PRODUCT.md`. This light world replaced "Midnight Intelligence" on 29 Nov 2026, because light mode is a product requirement. The midnight captures are kept in `docs/design/screenshots/previous-midnight/`, and the earlier graphite ones in `previous-graphite/`.

## Overview

**Creative North Star: "Daylight watch, perfect instruments."**

A calm, precise light-mode operations console. The ground is warm off-white and panels are white, so the page reads like well-lit paper. Secondary surfaces are a very light cool grey. The sidebar is a light neutral, a step darker than the ground. Type is dark navy and charcoal. Lines are subtle grey, and shadows are short and natural: a hairline contact shadow plus a soft ambient one, never a halo. Colour is rationed:
- **Electric blue** means "you can act here" and "this is selected".
- **Signal cyan** means "this is live and healthy".
- **Red, orange, amber and green** mean threat severity.
- **Violet** means equipment fault.

**Media islands stay dark.** Live video, recorded footage and its overlays are dark whatever the theme, so `.theme-dark` restores the dark token values inside `SurveillanceVideo` and `LivePlayer` only. The page around them is light.

**Pinned brief.** The user pinned light mode and its materials, and kept the previous world's accents, severity colours, typography and information architecture. Per Impeccable new-work, no concept roll was run. It is an Operate surface, built code-led.

**Signature move: the threat posture band.** The Command Center opens with three things:
- **One posture word:** Critical, Elevated, Guarded or Nominal.
- **A six-sector strip:** each sector is tinted by its most severe open threat, with hatched violet for a camera fault and cyan for nominal, and links to the Border Map.
- **The operational figures.**

## Colors

Warm light neutrals with two rationed accents. Every text colour clears 4.5:1 on white, on the ground and on severity-tinted rows; this is checked by axe at every capture.

### Primary
- **Electric blue:** fill `#2563eb` (white on it is 5.2:1), text `#1d4ed8`. Used for primary buttons, links, selection, focus rings, the active nav item, and persons in charts.
- **Signal cyan:** text `#0b7287` (5.4:1), dots and fills `#0ea5c4`. Used for live dots, "Live" badges, healthy equipment, nominal sectors, the "All systems operational" pill, vehicles in charts, and reliability bars. It is never a button.

### Semantic
- **Severity fills stay the product hues:** critical `#ef4444`, high `#f97316`, medium `#f59e0b`, low `#22c55e`. Use them for dots, bars, strokes and tints.
- **Severity text uses darker shades:** critical `#b91c1c`, high `#a8360a`, medium `#a15c07`, low `#15803d`. Text drawn over video uses the light tints instead (`THREAT_TEXT_ON_DARK`).
- **Fault** `#7c3aed` (violet-600) marks equipment and system faults only, always with a dashed outline, hatching or a fault icon. Over video it is `#c084fc`.

### Neutral
- **Ground** `#f6f5f1`, **sidebar** `#ecebe6`, **panel** `#ffffff`, **secondary** `#f3f5f8`, **selected** `#e8effd`, **table head** `#f7f8fa`.
- **Lines:** `#e2e6ec` and `#cdd3dc` (strong).
- **Text:** primary `#111b2e`, secondary `#354157`, tertiary `#4c586e`, meta `#5b667c` (the floor for readable text). Disabled and decorative is `#8a93a4`.

### Token mechanics
Tailwind's `slate` scale is remapped as an ink scale:
- `50`–`500` are text, darkest first.
- `600` is decorative.
- `700`–`950` are lines and fills, lightest last.

The other remapped scales:
- `cyan` is the electric-blue accent scale (historical name).
- `signal` is true cyan.
- `red-100/200/300`, `orange-300`, `amber-300/400` and `emerald-400` are remapped to text-strength shades.

`.theme-dark` restores every one of these for media islands. Interaction surfaces use `var(--hover)`, `var(--hover-strong)` and `var(--scrim)`, never literal white or black.

**Meaning tints:** each meaning has a wash and a border: `--critical-tint`, `--critical-tint-strong`, `--critical-border`, `--fault-tint`, `--fault-border`, `--signal-tint`, `--signal-border` and `--accent-tint`.

**Control fills:** `--accent-fill`, `--accent-fill-hover` and `--accent-fill-active`, `--accent-wash`, `--critical-fill`, `--placeholder`, `--row-hover` and `--focus-halo`.

**Literal values left on purpose:** the three shadow values, the fullscreen-video backdrop, and the 10px rail badge.

### Named Rules
**The One Job Rule.** Blue is for acting and selecting; cyan is for live and healthy. Neither does the other's job, and neither decorates.

**The Calm-at-Rest Rule.** With nothing wrong, the only colour on screen is the cyan of things working.

**The Two Vocabularies Rule.** Threat hues never mark equipment state, and violet never marks a threat.

**The One Source Rule.** Every alert count (raised today, per camera, threat events, severity and sector breakdowns) is derived from the one alert list in `useOperations`, through `src/lib/alertStats.ts`. Only person and vehicle detection counts are a static demo dataset, and the page says so.

**The Light-First Rule.** No primary surface is dark. Dark appears only where the content itself is dark: video and footage.

## Typography

- **Display:** Inter Tight 600 (page titles, panel titles, figures, the posture word).
- **Interface:** Inter.
- **Data:** JetBrains Mono, through `.num` only.

### Hierarchy
| Role | Spec | Use |
|---|---|---|
| Page title | Inter Tight 600, 24/32, −0.02em, `#0b1424` | Identical to the nav label |
| Posture word / figure | Inter Tight 600, 26/32, tabular | Posture word, stat figures |
| Panel title | Inter Tight 600, 15px, −0.01em | Panel headers |
| Label caps | Inter 600, 11px, +0.07em, uppercase, `#5b667c` | Table heads, stat labels, nav group labels, sector heading |
| Body | Inter 400, 13px, 1.5 | Rows, descriptions, alerts; prose ≤ 72ch |
| Data | JetBrains Mono, 12.5px, tabular, no wrap | IDs, times, scores, coordinates, hashes |

**Type tokens** (`@theme` in `index.css`):
- `text-meta` 11px, `text-data` 12.5px (monospace data), `text-ui` 13px, `text-title` 15px, `text-figure-sm` 22px, `text-figure` 26px, plus the wall scale `text-wall-md/lg/xl/figure/hero`. Bracketed `text-[Npx]` sizes are not used.
- **Exceptions:** the 10px count on the 18px rail badge, the 14px sign-in inputs, and the video HUD.

### Named Rules
**The No-Costume Rule.** Monospace never sets a label or a sentence. Tracked caps is a sans role and appears only on short labels.

**The One Clock Rule.** Every time is 24-hour and every date is unambiguous, through `src/lib/time.ts`.

**The Tabular Rule.** Tabular figures apply in data contexts only.

## Layout

- **Shell:**
  - The sidebar is 252px on `#ecebe6`: brand mark, caps group labels, 40px items. The active item is a white lifted chip with blue text.
  - Below 1280px it is a 68px icon rail; below 768px it is a drawer that is hidden from assistive technology while closed.
  - The top bar is 64px of white with a hairline beneath.
- **Pages:** padding 16px on phones, 24px from `sm`; maximum widths 1400–1800px; 20px between blocks.
- **Command Center:**
  - The posture band runs full width: posture beside sectors, with the figures beneath. The sector strip goes 3×2 below 400px.
  - Below it the layout is video-left, feed-right from 1024px (`lg`): the feed column is 300–340px, and 400px from 1280px. Below 1024px the feed leads.
- **Incident sheet on phones:** the workflow actions (Acknowledge incident, Close incident, "Also acknowledge N source alerts") move into a sticky footer in thumb reach. They render once, never duplicated.
- **Border Map:**
  - Zoom controls are one row inside the border strip, clear of the sector grid.
  - The legend is a bar under the canvas, so no control covers a camera.
  - Threat rings are centred on their marker.
- **Verified at** 1920, 1440, 1279, 1024, 390, 375 and 360px, and at 200% zoom.

## Elevation & Depth

| Layer | Treatment |
|---|---|
| Panels | White, a 1px `#e2e6ec` border, and `--shadow-panel`: `0 1px 2px rgba(16,24,40,.05), 0 4px 14px -8px rgba(16,24,40,.08)`. |
| Overlays | `--shadow-overlay` over a navy scrim `rgba(17,27,46,.28–.40)`. Fullscreen video keeps a near-black backdrop. |
| Severity | Wash only: the critical cell, the posture block and the incident sheet header take a top-to-transparent tint of their severity. Never a side stripe. |

## Shapes

- **Radius:** 6px badges, 9px controls, 11px segmented groups and the brand mark, 14px panels, pills for status chips.
- **Borders:** always 1px.
- **Brand mark:** coverage arcs over a horizon line with a cyan dot. Neutral geometry, no emblem.

## Components

All components live in `src/components/ui.tsx` and the `@layer components` section of `src/index.css`.

### Buttons
- **Primary:** a blue fill with a faint top highlight. One per view; it is the next workflow step.
- **Secondary:** a blue tint.
- **Neutral:** raised with a highlight.
- **Ghost:** text only.
- **Critical:** red tint. Only for acknowledging an open CRITICAL alert.
- **Size:** 36px tall (`btn-sm` 32px). On phones every control is at least 44×44px.
- **`GuardedButton`:** disabled, with the reason, when the role lacks the permission.

### Posture band (signature)
`PostureBand` in `pages/CommandCenter.tsx`:
- the posture block with a severity wash;
- sector buttons ("Sector C: High, 1 open alerts. Open Border Map");
- the "Operational summary" figures, each carrying `data-alert`.

### Containers
- `Panel` (header with an Inter Tight title, meta and actions).
- `StatStrip`: hairline-divided figures with caps labels and display numbers; only an `alert` item takes colour.
- `PageHeader`.

### Tables
`.data-table`:
- Heads are caps labels on a translucent rail, and sortable heads inherit the role.
- Rows are 1px-separated with a blue-tinted hover. The selected row uses `aria-selected`; the keyboard-selected row uses `aria-current`.

### Badges
- `SeverityBadge`: severity hue, uppercase level.
- `StatusBadge`: tone, sentence case. Fault is dashed; healthy ("ok") is cyan.
- `FeedBadge`: Live (cyan), Recorded, Connecting, Degraded and Offline (violet).
- `.badge-demo`: dashed neutral.

### Charts
- Recharts on light gridlines (`#e2e6ec`), axis text `#5b667c`, and a light tooltip with a 10px radius.
- Series are told apart by hue, never by lightness alone: persons electric blue `#2563eb`, vehicles signal cyan `#0ea5c4`, threat events navy `#111b2e`, severity in severity hues.
- **One dataset reconciles everywhere.** Threat events are derived from the alert list, so every view agrees with Threat Intelligence. Person and vehicle detections are a static demo dataset (67), and the page says so.

### Inputs and fields
`.field` is white with a `#cdd3dc` border. Focus is a blue border plus a 3px blue ring; invalid is a violet border.

**Switch** (`ui.tsx`, the only switch; used by Settings, Virtual Zones and the Threat Intelligence alert-sound control):
- **Applies at once, everywhere.** There is no Save step; every change offers undo (a toast, or `u`). Zone pauses on restricted or critical zones still ask for confirmation first.
- **On:** a blue track with a white knob.
- **Off:** a white track with a 3:1 outline and a smaller slate knob, so the state reads without colour.

### Overlays
`Modal` traps focus, closes on Escape (an open disclosure inside it closes first), makes the app inert and restores focus. It has three variants:
- **Centred dialog:** shortcuts, add camera, zone-pause confirmation.
- **Side sheet:** incident and evidence detail, with a severity wash on the incident header.
- **Fullscreen:** video.

### Posture feedback (`src/lib/posture.ts`)
- **Shared logic.** The posture word, hint and next step are derived once, and used by both the Command Center band and the wall view.
- **The word stays while a threat is open, but the hint changes when an operator acts:**
  - "1 critical alert not acknowledged" (bold red), with a red **Review alert** button.
  - "Acknowledged · not yet investigated", with an **Investigate INC-…** button.
  - "Acknowledged · under investigation".
- **Once the alerts are handled,** the wash halves and the shield icon becomes a check.
- **No time is shown,** because alerts do not record when they were acknowledged.
- **Sector cells print their state and count** ("Critical 1", "Fault", "Nominal"). Severity never rests on colour alone, and the accessible name starts with the visible text.

### Wall view (`/wall`)
- **Purpose:** a read-only display for a wall monitor read from about 3 m.
- **Content:** the posture word at `text-wall-hero`, the hint, the newest unacknowledged critical alert, six large sector cells with printed state, and three figures.
- **Type:** the fluid `text-wall-*` tokens, roughly twice the desk scale.
- **Data:** the same `ConsoleProviders` and posture logic as the desk.
  - **Live sessions:** every tab loads from the API and follows the event stream, so the wall reflects actions taken on the desk.
  - **Demo sessions (known gap):** each tab keeps its own in-memory store, so actions on the desk do **not** reach a wall view opened in another tab. Found by the 29 Nov re-critique; not yet fixed.
- **Controls:** nothing can be actioned except a "Console" link.
- **Opening it:** the monitor icon in the console header opens it in a new tab.

### Workflow tones
- **Investigating** uses the `progress` tone: the action blue. Healthy cyan is never used for owned work.
- The zone-pause confirmation uses a primary button, because `btn-critical` is reserved for acknowledging critical alerts.
- **Incident sheet:** while "Also acknowledge N source alerts" is ticked, the source-alert row reads "Included in Acknowledge incident" and has no second button. There is one acknowledge control per sheet.

### Video connection states
- A frame counts as arrived on `loadeddata`, `canplay` or `playing`. `loadeddata` alone was missed when several feeds loaded at once.
- Demo recordings are faststart MP4s (index first, remuxed losslessly).
- A connect or reconnect attempt that shows no frame within 15 seconds counts as a failure.
- Retries back off at 1.5s, 3s and 6s. After three attempts the tile shows "No signal" with a Retry button. A tile never says "Connecting" indefinitely.
- No glow or halo on detection boxes, the thermal box included.

### Navigation
- Groups (Monitor / Investigate / Infrastructure) under caps labels.
- The active item is a lifted surface with a hairline blue edge and a blue icon.
- Count badges are one style at every width: solid red with white text for critical, neutral grey otherwise. Accessible names include the count and "including critical".
- **Fault pill:** "Degraded · N faults", plus the first fault and "+N more" from 1280px. The full list is in its accessible name and on System Health.
- **Critical pill:** a red "N critical alert unacknowledged" pill on every page.

### Keyboard
- `g` then a letter jumps to a page; `?` opens the shortcut sheet (also a top-bar button).
- In Threat Intelligence and Incidents lists, via `useListKeys` (`src/hooks/useListKeys.ts`):
  - `j` / `k` move real focus between rows. Rows use a roving tabindex, and the selected row is marked with `aria-current`.
  - `a` acknowledges the selected row, after the same permission check as the button.
  - `Enter` opens the selected incident.
- Shortcuts never fire while typing, with a modifier held, or with a dialog open, and they stand down while a `g` prefix is pending.
- Each list shows a one-line key hint that doubles as an `aria-live` notice when a key press is refused (no permission, already acknowledged).

### Undo
- **`UndoToast` (portalled to `<body>` above dialogs, z-60):** after one-click Acknowledge, Investigate, low/medium Resolve, or a zone pause, an 8-second toast offers Undo and restores the item's exact previous state.
- The toast never times out while hovered or focused (WCAG 2.2.1). Pressing `u` anywhere (not while typing) triggers Undo.
- **Not one-click:** resolving a HIGH or CRITICAL alert needs a resolution note, and closing an incident needs a written reason.

### Announcements
- The shell holds one assertive live region. Each new unacknowledged critical alert is announced once, on every page: "New critical alert: …, camera, sector".
- Page lists no longer carry their own `aria-live`, so screen-reader users get one clear message, not a feed read aloud.

### Alerts vs incidents
- Acknowledging an incident (`incidents.update`) and acknowledging its alerts (`alerts.ack`) are separate permissions and separate actions.
- The incident sheet lists its source alerts, each with its own state and Acknowledge alert button. It says plainly when an acknowledged incident still has unacknowledged alerts.

### Faults the operator caused
Pausing a RESTRICTED or CRITICAL zone turns detection off there, so it raises a "Detection paused: <zone>" fault in the top-bar Degraded pill until the zone is resumed.

### Display case
`sentenceCase()` (alert titles) and `titleCase()` (camera names) are display-only formatters for data stored in capitals. Tokens containing digits (P-024, CAM-01, INC-2026-0003) and known acronyms (AI, PTZ, RGB, CCTV) keep their case. Stored values are never changed.

### Timeline
`Timeline` shows an incident history or chain of custody with done / active / pending markers and monospace times.

## Do's and Don'ts

### Do:
- **Do** make the most urgent unhandled item the most visible thing on screen; the posture word comes first.
- **Do** keep blue for acting and cyan for live and healthy.
- **Do** give every list one primary next step per row, and require a reason before closing an incident or resolving a high or critical alert.
- **Do** show unavailable capability honestly: disabled with the reason, or an empty state that says what is missing.
- **Do** keep page titles identical to nav labels, and use lucide-react icons at 1.75 stroke.

### Don't:
- **Don't** make any primary surface dark. Midnight-navy backgrounds are retired; dark is for media only.
- **Don't** add neon, glows, glass, scanlines or corner-bracket HUD frames outside the video overlay.
- **Don't** use coloured side stripes; severity is a badge, a 1px tinted border or a wash.
- **Don't** put an eyebrow or kicker above a heading, or set labels and prose in monospace.
- **Don't** use emoji or Unicode glyphs as icons.
- **Don't** use a threat colour for equipment state, or violet for a threat.
- **Don't** claim live status (for example "AI engine online") before the platform reports it.
