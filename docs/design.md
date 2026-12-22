# Orbit design system

The rules every screen, control and change follow. Set in v1.133 (17 Dec 2026) from Louis's picks on the "Orbit UI tidy: now vs proposed" design canvas (https://claude.ai/artifact/R47ktq9FGEoRTuMVcxncr6), in the same shape as Axiom's `docs/design.md`. Changing a rule is his call: show him a drawn "now vs proposed" first.

The code lives in one block at the end of the `<style>` in `src/head.html` (marked `v1.133 design system`), plus the tokens at the top of `:root`. `node test/design.mjs` checks the rules that can be checked automatically.

## Exempt: screens matched to WHOOP
The Sleep, Recovery and Strain screens, Today's rings and tiles, Health monitor, activity tiles and Healthspan were measured off his WHOOP screenshots. Their sizes and colours stay as measured (`EXEMPT` in test/design.mjs lists their selectors). Everything else follows the rules below.

## Before you add or change UI
1. Use an existing class: `.btn` (`sm`, `wide`, `ghost`, `acc`, `danger`), `.link` (action capsule: `dim`, `acc`, `danger`, `quiet`; `.inline` only inside a sentence), `.seg`, `.chip`, `.pill`, `.iconbtn`, `.card`. Don't make a new one-off button, pill or toggle style.
2. Take sizes from the scales below. If a value isn't on a scale, change the design or ask.
3. Theme tokens only (`var(--accent)`, `--ink`, `--white`, `--wc-*` …), never hex outside `:root`.
4. Check phone (iPhone 13 Pro Max emulation) and desktop.

## Scales
- Text: 12, 13, 15, 17, 22, 34, plus 32 for headline figures. No half pixels.
- Radius: 8 (`--r-sm`), 12 (`--r-md`), 16 (`--r-lg`, cards), 20 (`--r-xl`), 999 (capsules). 4 or less only for marks (chart bars, ticks).
- Control height: 32 (`--h-sm`), 40 (`--h-md`), 48 (`--h-lg`). Phone touch targets are at least 44: small controls keep their height and an invisible `::after` widens the tap area.
- Motion: `--ease-ios` (cubic-bezier(.32, .72, 0, 1)), 120 ms for presses, no overshoot or bounce. Everything stops under Reduce Motion (the Today ring scroll effect is scroll-driven, so it stays).

## Buttons
- Primary is solid white with dark text (WHOOP's look, kept). Accent purple stays the brand colour.
- Actions are borderless capsules (`.link`): tonal fill (`--tone`, 8% of the text colour), 32 high, 13 px semibold, text centred. Figtree's caps sit about 1 px high in a centred line box, so capsules pad 2 px on top (measured centred to 1 device pixel).
- `+ Set` in a log is the accent-tinted capsule (`.link.acc`); More is `.link.quiet`.
- Every control has a press state: scale .97 and darken, 120 ms.

## Surfaces (v1.145)
- Two layers: a card (`--card-bg`, hairline border) and what sits in it (`--tile-bg`, no border): tiles, fields, notes, secondary buttons, switches. The chosen half of a switch is `--tone-on`; a chosen chip or answer is the light fill.
- Only the log's set boxes keep an outline, so the numbers to fill in stand out.
- Quiet text on a tile uses `--ink-3t`; `--ink-3` is for cards and the page.
- Card titles sit inside the card. Anything that opens another screen ends in a chevron.
- Check 375 px as well as 428: nothing cut off, tables included unless they scroll by design.

## Status
- Read-only status is a coloured dot and text, never a container (Body's Garmin and MacroFactor freshness).

## Header
- Tab titles live in the header, centred, tracked uppercase (`TAB_TITLE` in whoop.js); pages have no big title. Today keeps its day switcher.
- Header icons are bare 22 px in 44 px targets, no box.

## Light
- Glow only on the header logo (his pick) and the current rotation pip. No glow on buttons, icons, the next-set button or the seek ring.

## Copy
- Short. No em dashes. Sentence case.
