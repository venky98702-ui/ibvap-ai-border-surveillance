#!/bin/sh
# Manual stand-in for `impeccable detect` (engine unavailable). Counts craft-floor anti-patterns per file.
cd "$1"
printf "%-38s %6s %6s %6s %6s %6s %6s %6s\n" file monoLbl tracking glyph hexClr arbPx stripe uiMono
for f in $(find . -name "*.tsx" | sort); do
  mono=$(grep -o 'font-mono[^"]*tracking-wide[^"]*\|tracking-widest[^"]*font-mono' "$f" | wc -l)
  trk=$(grep -o 'tracking-widest\|tracking-wider' "$f" | wc -l)
  glyph=$(grep -oE '[▶⏸↺✓◌⚠→←●◉★✕⊘]' "$f" | wc -l)
  hex=$(grep -oE '#[0-9a-fA-F]{6}\b|rgba\(' "$f" | wc -l)
  arb=$(grep -oE 'text-\[[0-9]+px\]' "$f" | wc -l)
  stripe=$(grep -oE 'border-l-(2|4)|w-\[3px\]' "$f" | wc -l)
  uimono=$(grep -o 'font-mono' "$f" | wc -l)
  printf "%-38s %6s %6s %6s %6s %6s %6s %6s\n" "$f" $mono $trk $glyph $hex $arb $stripe $uimono
done
