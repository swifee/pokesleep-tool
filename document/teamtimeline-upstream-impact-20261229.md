# TeamTimeline upstream impact (2026-12-29 sync)

## Status

- Fetched `upstream/main` (`91a8afe0`) on 2026-12-29 and created
  `sync/upstream-main-20261229` from `develop` (`db70ca47`).
- Merged 5 upstream commits (one is a merge; 4 substantive changes):
  New Year 2027 event data, an energy recovery factor double-application fix,
  and two IV calculator fixes.
- No merge conflicts. The upstream changes touch 13 files, none of which
  overlap the fork-only TeamTimeline extension, server sync, start-time, or
  named pattern code.

## Upstream changes that affect TeamTimeline

- `src/data/event.json`: New Year 2027 event added. Week 1
  (2026-12-28 to 2027-01-04) skill trigger x1.25 and skill level +1; week 2
  (2027-01-04 to 2027-01-11) dish energy x1.25; drowsy power x3 on
  2027-01-01 and x1.5 on 2027-01-02/03. TeamTimeline reads the same event
  data, so simulations for these weeks now pick the event up directly.
- `src/util/Team/TeamEnergy.ts` and `src/util/Team/Skill/EnergizingCheer.ts`:
  `energyRecoveryFactor` was applied twice for Energy for Everyone and
  Energizing Cheer; fixed upstream with tests. TeamTimeline uses this
  simulation code, so energy recovery from those skills is now slightly
  lower (correct) than before this sync.
- IV calculator fixes (Disguise great success scaling, Helping Bonus
  double-count in the RP tab) do not affect TeamTimeline.
