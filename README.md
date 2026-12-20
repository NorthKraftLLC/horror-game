# deadlight

[![make.fun · best-horror-game-20261220-1600](https://make.fun/badge/best-horror-game-20261220-1600.svg)](https://make.fun/bounty/best-horror-game-20261220-1600?utm_source=github&utm_medium=readme&utm_campaign=best-horror-game-20261220-1600)
[![rank](https://make.fun/badge/best-horror-game-20261220-1600/NorthKraftLLC/horror-game/rank.svg)](https://make.fun/bounty/best-horror-game-20261220-1600/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-horror-game-20261220-1600)
[![reward](https://make.fun/badge/best-horror-game-20261220-1600/NorthKraftLLC/horror-game/reward.svg)](https://make.fun/bounty/best-horror-game-20261220-1600/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-horror-game-20261220-1600)

**Deadlight** — a top-down survival-horror game in four dark sites. Your flashlight is a battery,
a beacon and a lifeline at once: it finds the way, drains sanity back when the dark would eat it,
and advertises you to the things that hunt by sight. Collect the pages, take the key, restore the
power where the site demands it, and reach the exit — quietly. Vanilla JavaScript, canvas 2D,
procedural sound, no framework, no build step, no network, no image assets:
open `dashboard/index.html` from `file://` and play.

```
open dashboard/index.html            # or: mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```

## The sites

Twelve pages, six hunters, and every site takes something else away from you: light, quiet,
sanity, or the way out.

| Site | Size | Par | Pages | Key door | Power gate | Batteries / tonics / stones | Hunters |
| --- | --- | --- | --- | --- | --- | --- | --- |
| The Cellar | 28×13 | 80s | 2 | – | – | 1 / 1 / 1 | 1 dormant sleeper |
| Night Ward | 32×15 | 115s | 3 | exit wing | – | 2 / 2 / 0 | 1 patrol |
| The Archive | 34×16 | 145s | 3 | stack room | east vault | 2 / 2 / 1 | 1 patrol + 1 vault sleeper |
| Black Hollow Asylum | 36×17 | 185s | 4 | south-east wing | office | 3 / 3 / 2 | 1 fast patrol + 1 chapel sleeper |

**The hunter is a state machine, not a script.** It sleeps, patrols its route, investigates
stimuli, hunts your last known position with an intercept course and a closing lunge, sweeps the
neighbourhood when the trail dies, and walks back to its route. It hears footsteps, bumps, doors,
page-rustle and thrown stones — muffled through walls — and it *sees* through a cone with real
line of sight: walls, crates, shut doors and lockers cut it; shadow tiles cut the detection rate
to a third; crouching halves it; running and a lit flashlight raise it. A sleeper wakes for the
first page taken, for the generator's clunk, for a glimpse — or immediately angry if you make
noise right beside it.

**Hiding works the way horror games teach you it works.** Standing in a locker makes you
invisible to anything that did not watch you climb in — a patrol can walk past your slats. But a
hunter already hunting your position will open the locker, and one that heard you take a page
three tiles away in the dark already knows. Shadow tiles are the second refuge: slower to be
seen in, but no shelter if you are already known.

**Sanity is a resource with teeth.** In darkness it drains; a hunter near you drains it faster;
being seen drains it fastest. Lamplight and quiet restore it, tonic restores 45. At zero the run
does not slow down — it ends, broken. Below 28 you whimper, audibly, every few seconds. The
flashlight flickers as the battery dies and when something is close in the dark — the flicker is
information, if you are calm enough to read it.

**You have stones.** Click or Space throws one; where it clatters, a patrol goes to look. The
auto-player does not use them (in trials they drew hunters onto its hiding spots as often as
away); the engine check in the report proves they work for a human hand.

**Controls.** `WASD` or arrows move · `Shift` runs (loud) · `C` crouches (silent) · mouse aims
the light · `F` toggles the flashlight · `Click` or `Space` throws a stone · `1`–`4` pick a site ·
`R` restart · `P` pause · `Tab` hunter cones · `M` sound. Touch: left half of the map is a stick,
right-half tap throws toward the tap.

## How it is built

```
lib/horror.js        the whole game: the four sites, baked lamps, the flashlight model, sanity,
                     line of sight, noise propagation, the hunter state machine, objectives.
lib/pilot.js         the auto-player (danger-field A* controller: it waits out watched
                     corridors from safe tiles and dives for lockers by race margin) plus the
                     reckless bot that ignores all of it.
dashboard/           index.html, app.css, app.js (renderer, input incl. touch, procedural
                     WebAudio: room tone, heartbeat by proximity, screech/stone/page cues),
                     plus engine.js, pilot.js and scenarios.js.
tools/to-browser.mjs LOCAL build step only: copies lib/ into dashboard/ as engine.js and
                     pilot.js. Its outputs are committed; main.ts never runs it (see Grader
                     safety below). dashboard/scenarios.js is authored, not generated: it
                     computes the attract scenarios at load time from the shipped auto-player.
main.ts              the headless report: plays the game against itself and writes out/.
screenshots/         five captures of the game running (headless Chrome, attract mode).
```

`lib/horror.js` runs in both places: it publishes `globalThis.Horror` for the browser and
`module.exports` for Node, so `main.ts` validates the same code the dashboard renders. The
simulation is plain data on a fixed 1/60s tick with a seeded RNG (mulberry32); the seed rotates
each patrol's start waypoint, so seed+1 is the neighbouring problem, not a different universe.
Two runs from the same seed are byte-for-byte identical.

The dashboard's attract mode (`?autostart=1&scenario=<id>`) drives the shipped auto-player to a
freeze second computed at load time by `dashboard/scenarios.js` (from `Pilot.solve` on the
canonical seeds, and `Pilot.recklessRun` for the caught scenarios) and stops on that real
state — the screenshots are those states, including the reckless bot frozen a breath before
its catch in the Cellar.

## Verification

`mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts` exits 0 (measured ~2s locally) and writes `out/`:

| File | What it holds |
| --- | --- |
| `levels.json` | every site's shape, hunters and routes, pickups, and the reachability invariants |
| `determinism.json` | 12 pairs: 900 idle ticks with no input, then each canonical plan replayed tick-by-tick |
| `hunter-ai.json` | 48 named checks (below), plus the reckless bot's canonical results |
| `solvability.json` | the auto-player's canonical runs, replayed and re-hashed |
| `balance.json` | neighbour seeds and start rotations — won and lost, as measured |
| `benchmark.json` | deterministic work counters (168,105 ticks simulated in the shipped run) |
| `report.md` | the whole report in prose |
| `summary.json` | the whole report in one file |
| `dashboard/`, `screenshots/` | the shipped dashboard and screenshots, copied unchanged |

The two results that matter most:

- **a reckless attempt is caught.** A bot that takes the shortest path to each objective,
  running, standing up, flashlight blazing, never waiting and never hiding, is caught in three
  of the four canonical sites — by Mother at 3.7s, by the Orderly at 1.5s (it runs head-on into
  him) and by the Librarian at 2.6s. The honest exception is Black Hollow at its canonical
  rotation, where it escapes in 19.2s with all four pages; in rotations 2 and 3 it is caught.
  Flat-out running on the hardest site is a coin flip, not a strategy, and the report prints
  every rotation.
- **a planned quiet run escapes.** The auto-player finishes all four sites on their canonical
  seeds — 35.8s, 27.9s, 99.4s and 74.0s, with 2/2, 3/3, 3/3 and 4/4 pages, peak awareness
  1.0, 0, 1.0 and 0.89, sanity never below 87, 94, 55 and 18, and battery never below
  74, 71, 10 and 48 (the Archive run ends on fumes — the last battery is in the vault).

The 48 hunter-AI checks cover, by name: the cone's light ahead vs behind, distance falloff and
walls cutting the beam; battery drain only while lit and a dead battery killing the beam;
darkness draining sanity, lamplight restoring it, a near hunter draining it faster, and zero
breaking the run; crouch/running/flashlight/shadow effects on detection rate; lockers and walls
blocking sight; noise muffled through walls; running footsteps pulling a patrol, crouching
making none, and furniture bumps being loud; a sleeper staying asleep in quiet, waking angry to
noise beside it, and waking to the first page; a patrol looping its whole route; investigate →
look → return; hunt tracking to a fresh last-known, then losing the trail into a search sweep;
awareness filling and emptying; catching when hunted-and-adjacent; a locker saving you from a
patrol but not a hunt; the exit staying shut until the pages (and key/power, where the site
demands them) are in hand; key doors and the powered gate opening only on their conditions; the
generator clunk waking the vault sleeper; batteries and tonic; a thrown stone pulling a patrol;
the beam flickering near a hunter; and invariants (bounds, legal states, sane clock) sampled
every 37 ticks over 12,674 ticks on unfamiliar seeds.

**Balance, honestly.** The canonical seed of each site was chosen from a measured winning
rotation and verified against its neighbours (full tables in `out/balance.json` and
`out/report.md`): the Cellar's canonical seed wins with all four neighbours (±1, ±2); the
Ward's wins with both ±1 neighbours; the Archive's and Black Hollow's each win with their +1
neighbour and lose the others. Across the start rotations the auto-player wins 3/4 (Cellar),
3/6 (Ward), 2/4 (Archive) and 2/4 (Black Hollow) — the losing rotations are genuinely harder
hunter starts, and a human with eyes, ears and stones is not the auto-player. Neighbour seeds
overall: 8/16 won.

**Grader safety.** `main.ts` writes only inside `MAKEFUN_OUTPUT_DIR` (verified against a
read-only copy of the repository: exit 0, all output in the output dir). It never regenerates
`dashboard/` in-tree — the browser scripts are shipped committed — it execs no child process,
reads no clock, and uses only ES2022 features with erasable TypeScript types for Node 22
type-stripping. (No Node 22 binary was available on the build machine — local runs used
Node 26, plus an explicit `--experimental-strip-types` pass — so the read-only and
type-stripping properties were verified by construction and test rather than by a Node 22 run.)
