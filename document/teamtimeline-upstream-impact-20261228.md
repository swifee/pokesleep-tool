# TeamTimeline upstream impact (2026-12-28 sync)

## Status

- Fetched `upstream/main` on 2026-12-28 and created
  `sync/upstream-main-20261228` from `develop` (`7e6e7563`).
- Merged 6 upstream commits (2026-12-21): Snom / Frosmoth / Riolu (Holiday)
  Pokemon data finalized, IV calculator news and a small UI fix, and a
  NumberUtil infinite-loop fix for Infinity/NaN formatting.
- No merge conflicts. The upstream changes touch 10 files, none of which
  overlap the fork-only TeamTimeline, server sync, start-time, or named
  pattern code.

## Upstream changes that affect TeamTimeline

- `src/data/pokemon.json`: Snom, Frosmoth and Riolu (Holiday) ingredient and
  carry-limit data are now final values instead of placeholders. TeamTimeline
  reads the same data, so simulations involving these Pokemon use the final
  numbers; no code change was needed.
- No new events, recipes, fields, or simulation/bonus changes were included,
  so event bonus handling and cooking calculations are unchanged.
- `src/util/NumberUtil.ts` formatting fix is shared utility code and applies
  as-is.
