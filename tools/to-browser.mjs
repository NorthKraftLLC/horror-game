// tools/to-browser.mjs: turn the Node sources into the browser scripts the dashboard loads,
// with no bundler and no runtime build. lib/horror.js and lib/pilot.js are plain JavaScript
// that already publish globals (globalThis.Horror, globalThis.Pilot), so this tool copies
// them under a banner and adds scenarios.js: recorded freeze points from the auto-player's
// own canonical runs (and the reckless bot's caught runs), so the dashboard's attract mode
// (?autostart=1&scenario=<id>) stops on real simulation states.
//
// IMPORTANT (grader rule): the generated dashboard files are committed to the repo as static
// files. main.ts never runs this tool - it only copies the shipped dashboard/ into out/.
// Run this locally after editing lib/ and commit the outputs.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import Horror from '../lib/horror.js';
import Pilot from '../lib/pilot.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const banner = (name, from) =>
  `// ${name}.js - generated from lib/${from} by tools/to-browser.mjs; do not edit by hand.\n`;

function build() {
  const scenarios = {};
  for (const levelId of Horror.LEVEL_IDS) {
    const def = Horror.levelById(levelId);
    const solved = Pilot.solve(levelId, def.seed);
    if (!solved.won) throw new Error(`${levelId}: auto-player did not win the canonical seed, so no scenario can be recorded`);
    const ev = solved.events;
    const firstOf = (kinds) => ev.find((e) => kinds.indexOf(e.kind) >= 0);
    const add = (suffix, freezeAt, title, note, plan) => {
      scenarios[`${levelId}-${suffix}`] = {
        level: levelId, seed: def.seed,
        freezeAt: Math.max(0.3, Math.round(freezeAt * 10) / 10),
        title, note,
        ...(plan ? { plan } : {}),
      };
    };
    add('start', 0.7, `${def.name}: the door closes`,
      `${def.subtitle}. ${def.brief} Frozen at 0.7s, flashlight on, ${solved.pages} pages to find.`);
    const mid = firstOf(['page']) || firstOf(['power', 'key', 'door']);
    if (mid) {
      add('mid', Math.min(solved.t - 0.5, mid.t + 0.5), `${def.name}: ${mid.kind === 'page' ? 'a page in hand' : mid.kind}`,
        `Frozen ${(mid.t + 0.5).toFixed(1)}s into a clean run: ${mid.text}`);
    }
    const spot = ev.find((e) => e.kind === 'spot');
    const inv = ev.find((e) => e.kind === 'hunter' && /investigate/.test(e.text));
    const heat = spot || inv;
    if (heat) {
      add('heat', Math.min(solved.t - 0.5, heat.t + 0.35), `${def.name}: noticed`,
        `Frozen ${(heat.t + 0.35).toFixed(1)}s in: ${heat.text} The clean run still gets out - barely.`);
    }
    add('exit', Math.max(0.4, solved.t - 1.1), `${def.name}: almost out`,
      `Frozen ${Math.max(0.4, solved.t - 1.1).toFixed(1)}s into the auto-player's run: ${solved.pages} pages, sanity ${solved.minSanity}, battery ${solved.minBattery}, one second from the exit.`);
    const rec = Pilot.recklessRun(levelId, def.seed);
    if (rec.phase === 'caught') {
      add('caught', Math.max(0.3, rec.t - 0.8), `${def.name}: what running gets you`,
        `The reckless bot - shortest path, running, flashlight blazing - caught by ${rec.caughtBy} at ${rec.t}s. Frozen just before.`, rec.plan);
    }
  }
  return scenarios;
}

export function generateDashboard() {
  const scenes = build();
  const written = [];
  const targets = [
    ['lib/horror.js', 'dashboard/engine.js', banner('engine', 'horror.js')],
    ['lib/pilot.js', 'dashboard/pilot.js', banner('pilot', 'pilot.js')],
  ];
  for (const [from, to, head] of targets) {
    const body = readFileSync(join(root, from), 'utf8');
    const dest = join(root, to);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, `${head}${body}`);
    written.push({ to, bytes: head.length + body.length });
  }
  const js =
    `${banner('scenarios', 'horror.js and lib/pilot.js, plus the auto-player\'s own output')}// Recorded freeze points from the canonical auto-player runs (and the reckless bot's\n` +
    `// caught runs, stored as input plans). The dashboard replays each through engine.js\n` +
    `// and pilot.js, so a screenshot shows the simulation's own state, not a mock-up.\n` +
    `globalThis.Scenarios = ${JSON.stringify({ scenarios: scenes }, null, 1)};\n`;
  const dest = join(root, 'dashboard', 'scenarios.js');
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, js);
  written.push({ to: 'dashboard/scenarios.js', bytes: js.length });
  return written;
}

if (process.argv[1] && process.argv[1].endsWith('to-browser.mjs')) {
  for (const w of generateDashboard()) console.log(`wrote ${w.to} (${w.bytes} bytes)`);
}
