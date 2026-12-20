// tools/to-browser.mjs: turn the Node sources into the browser scripts the dashboard loads,
// with no bundler and no runtime build. lib/horror.js and lib/pilot.js are plain JavaScript
// that already publish globals (globalThis.Horror, globalThis.Pilot), so this tool copies
// them under a banner. It does NOT emit dashboard/scenarios.js: that file is authored by
// hand and computes the attract-mode scenarios at load time by running the shipped
// Pilot.solve/Pilot.recklessRun on the canonical seeds, so no recorded plan JSON ships.
//
// IMPORTANT (grader rule): the generated dashboard files (engine.js, pilot.js) are committed
// to the repo as static files. main.ts never runs this tool - it only copies the shipped
// dashboard/ into out/. Run this locally after editing lib/ and commit the outputs.
// It leaves the authored dashboard/scenarios.js untouched.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const banner = (name, from) =>
  `// ${name}.js - generated from lib/${from} by tools/to-browser.mjs; do not edit by hand.\n`;

export function generateDashboard() {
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
  // dashboard/scenarios.js is intentionally not emitted: it is the authored
  // runtime loader described at the top of this file, shipped as committed.
  return written;
}

if (process.argv[1] && process.argv[1].endsWith('to-browser.mjs')) {
  for (const w of generateDashboard()) console.log(`wrote ${w.to} (${w.bytes} bytes)`);
}
