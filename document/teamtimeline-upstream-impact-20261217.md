# TeamTimeline upstream impact (2026-12-17 sync)

## Status

- Fetched `upstream/main` (`59b08da5`) on 2026-12-17 and created
  `sync/upstream-main-20261217` from `develop` (`5501f066`).
- Merged 175 upstream commits (merge base `06569f6a`, the previous sync point
  of 2026-10-09). This is the first sync performed by Muse; push, PR and
  deploy were out of scope for the trial.
- Conflicts in 4 files, resolved per `document/upstream-sync.md`:
  - `.claude/settings.json`: kept deleted in the fork.
  - `package.json`: upstream now also declares `typescript` (`~5.9.3`), so the
    upstream pin was taken; the fork's `deploy` script is intact.
  - `package-lock.json`: regenerated with `npm install --package-lock-only`
    after resolving `package.json` (vitest 5.0.5, typescript 5.9.3).
  - `vite.config.ts`: the five `timeline*` entries and `base: "/pokesleep-tool/"`
    are intact. For tests, upstream switched the default environment to `node`
    with per-file `@vitest-environment jsdom` annotations; the fork keeps
    `jsdom` as the default (TeamTimeline component tests rely on it), takes
    upstream's `isolate: true`, and keeps the `**/.claude/**` exclude.
- `npm ci` (1m22s) and `npm run verify` (4m14s) pass: typecheck, lint,
  2065 tests (150 files), build.

## Upstream changes that affect TeamTimeline

### 1. PokemonBox moved and its API changed (adapted)

- `src/util/PokemonBox.ts` moved to `src/util/Box/PokemonBox.ts`
  (`PokemonBoxFilter` / `PokemonBoxSort` likewise). All extension imports
  were updated (72 files, mostly mechanical).
- `PokemonBoxItem` gained an `attributes` string parameter before `id`:
  `new PokemonBoxItem(iv, nickname, attributes, id)`. All fork call sites
  that passed an id as the third argument now pass `""` for attributes.
  Where an item is rebuilt from a deserialized one, `parsed.attributes` is
  preserved (favorites / neutralizing-mint flags survive a round trip).
- `PokemonBox.load()` and `box.deserializeItem()` were removed upstream in
  favour of `BoxRepository` (local / Firebase cloud sync). The extension now
  uses the exported `deserializeBoxItem()` function. For the initial box,
  `TeamTimelineApp` reads the same `PstPokeBox` localStorage entry
  synchronously (`loadUserBoxFromLocalStorage`), because the runtime box is
  initialised during render. Note: a cloud-synced box is **not** reflected
  in TeamTimeline; it still sees the local box only, as before.

### 2. bigBerry renamed to eventItem, extraIng added (adapted, numbers may shift)

- `BonusEffects.bigBerryRate` / `bigBerryCount` became
  `eventItemType` (`"bigBerry" | "extraIng" | "none"`), `eventItemRate`,
  `eventItemCount`. The new `extraIng` type (e.g. bountiful banquet week)
  grants extra ingredients instead of big berries.
- `TimelineSimulator.buildPokemonBonusContext` now applies the huge Mago
  berry pickup only when `eventItemType === "bigBerry"`, so extra-ingredient
  events no longer inflate berry pickup. **The `extraIng` bonus itself is
  not modelled in TeamTimeline yet** — during such events the simulation
  will under-count ingredients compared with the game / upstream team tab.
  Wiring it into `TimelineBonusSettingsBridge` is a follow-up.
- Related upstream calculation fixes flow in automatically through shared
  helpers: berry zone rate in Berry Burst, Cooking Assist using
  `magnetFactor`, recipe usage parameter, max area bonus 85% → 100%,
  Metronome fixes (`Skillful Help S`, Cooking Advance trigger), balance
  adjustments in game version 3.9.0. Simulation numbers will differ from
  the previous build for these reasons; that is upstream-intended.

### 3. New data (automatic)

- Pokémon: Misdreavus / Mismagius, Halloween forms, Cottonee / Whimsicott,
  Hisui Growlithe / Arcanine, Riolu (Holiday), Snom / Frosmoth
  (placeholders), Nuts ingredient.
- Events: halloween 2026, meal prep week vol1, bountiful banquet week vol1,
  dream shard week 3, super skill week part 4, holiday 2026.
- Placeholder entries are present in `pokemon.json`; verify (including the
  TeamTimeline test suite) passes with them, and no hang was observed.

### 4. Tooling (no behaviour impact)

- vitest upgraded to v5, dependency vulnerability fixes, `LICENSE.md` added,
  service worker registration / asset caching fix, Montserrat font in IV and
  Research Calc.

### 5. UI-only changes (no impact)

- Cloud box (Firebase login, sync status), box item drawer, favorite stars,
  multiple teams in the team tab, team members saved to localStorage,
  Night Cap Pikachu simulation in the upstream team tab, total flags panel.
  TeamTimeline has its own box selection and team handling.

## Follow-ups

- Model the `extraIng` event bonus in TeamTimeline (see §2).
- Decide whether TeamTimeline should read the cloud-synced box
  (`BoxRepository`) instead of localStorage only (see §1).
- Exercise TeamTimeline in `npm run dev` (cooking and event bonuses) before
  merging to `main` / deploying, per `document/upstream-sync.md`.
