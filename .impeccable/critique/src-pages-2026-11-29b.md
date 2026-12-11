---
target: src/pages
total_score: 27
max_score: 40
na_heuristics: ""
p0_count: 1
p1_count: 2
date: 2026-11-29
method: dual-agent (A design review, B substitute evidence; impeccable detect and live overlay unavailable, launcher blocked)
note: Written by hand; critique-storage helper unavailable. Re-run after the critique fixes (harden, optimize, polish, audit, and the wall view). The reviewer differs from the 29/40 run, so the two scores are not like-for-like.
---

# Critique: src/pages, re-run (29 Nov 2026)

## Scores
| # | Heuristic | Score |
|---|---|---|
| 1 | Visibility of system status | 2 |
| 2 | Match with real world | 3 |
| 3 | User control and freedom | 3 |
| 4 | Consistency and standards | 3 |
| 5 | Error prevention | 2 |
| 6 | Recognition rather than recall | 3 |
| 7 | Flexibility and efficiency | 3 |
| 8 | Aesthetic and minimalist design | 3 |
| 9 | Error recovery | 2 |
| 10 | Help and documentation | 3 |
| | **Total** | **27/40** |

- Cognitive load: 2 of 8 checks fail (minimal choices, working memory).

## Assessment B (substitute evidence)

| Check | Result |
|---|---|
| axe | 0 violations on 13 routes (including /wall) and 3 states; run at 1920 only |
| Overflow and small targets, 7 widths | None |
| Console errors | 0 |
| Behaviour checks | 64/64 |
| Polish checks | 5/5 |

**Literal values:** none in TSX except four inline shadow or backdrop values; three in CSS.

**Caveats:**
- `ttff.mjs` is a proxy measure. The stronger evidence is readyState 4 at 1.5 s.
- The connect-timeout check is vacuous now. The hung-stream test was re-run on the current build and passed: "No signal" with Retry at about 80 s.

## Priority issues
1. **[P0] In demo mode, a wall-view tab does not follow desk actions.**
   - Each tab has its own in-memory store. Live sessions agree through the API and event stream.
   - Fix: sync tabs with BroadcastChannel and show a "data as of" or stale indicator.
2. **[P1] A NEW critical incident can be closed as a false positive without acknowledgement.**
   - This silently resolves its critical alert.
   - Fix: require acknowledgement first; state the alert consequence; show the closer and reason; offer Reopen.
3. **[P1] Sector and camera counts use DEMO_CAMERAS even in live sessions.**
   - Locations: `posture.ts:76`, WallView. This predates the critique fixes; the wall inherited it.
4. **[P2] A paused restricted zone fades out visually.**
   - The confirm button is blue primary.
5. **[P2] Wall-view details at 3 m.**
   - Small demo mark; sector counts without a noun; the fault cell doesn't name the camera; empty posture space.

## Persona red flags
- **Alex:**
  - No skip link.
  - No `g w` shortcut.
  - No bulk acknowledge.
- **Jordan:**
  - Elevated vs Guarded is not explained.
  - Resolve sits next to Acknowledge.
  - "Run demo scenario" looks like a real action.
- **Sam:**
  - 8+ Tab stops before reaching content.
  - The wall's status region re-announces.
- **3 m operator:**
  - The demo mark and fault camera are too small or missing.
  - No staleness cue.

## Minor
- The desk lead alert is the first unacknowledged one, while the wall shows the newest.
- "Guarded" covers both MEDIUM and LOW.
- A closed LOW alert has no resolution line.
- The AI reason text does not match the footage.
- The wall tints the unacknowledged-alert count red when only 1 of 3 is critical.
