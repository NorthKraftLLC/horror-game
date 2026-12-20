// dashboard/scenarios.js: attract-mode scenarios, computed at load time.
//
// This file is authored, not generated. It runs Pilot.solve() on each site's
// canonical seed and derives the same freeze points the screenshots use, so
// no recorded plan JSON is shipped. Caught scenarios carry the reckless
// bot's plan in memory only (Pilot.recklessRun), for app.js to replay up to
// freezeAt; clean scenarios are driven live by Pilot.createController().
// tools/to-browser.mjs does not emit this file.

(function () {
  'use strict';
  const Horror = globalThis.Horror;
  const Pilot = globalThis.Pilot;
  const scenarios = {};

  for (const levelId of Horror.LEVEL_IDS) {
    const def = Horror.levelById(levelId);
    const solved = Pilot.solve(levelId, def.seed);
    if (!solved.won) throw new Error(levelId + ': auto-player did not win the canonical seed');
    const events = solved.events;
    const add = (suffix, freezeAt, title, note, plan) => {
      scenarios[levelId + '-' + suffix] = {
        level: levelId,
        seed: def.seed,
        freezeAt: Math.max(0.3, Math.round(freezeAt * 10) / 10),
        title,
        note,
        ...(plan ? { plan } : {}),
      };
    };

    add('start', 0.7, def.name + ': the door closes',
      def.subtitle + '. ' + def.brief + ' Frozen at 0.7s, flashlight on, ' + solved.pages + ' pages to find.');

    const mid = events.find((e) => e.kind === 'page')
      || events.find((e) => ['power', 'key', 'door'].indexOf(e.kind) >= 0);
    if (mid) {
      add('mid', Math.min(solved.t - 0.5, mid.t + 0.5),
        def.name + ': ' + (mid.kind === 'page' ? 'a page in hand' : mid.kind),
        'Frozen ' + (mid.t + 0.5).toFixed(1) + 's into a clean run: ' + mid.text);
    }

    const heat = events.find((e) => e.kind === 'spot')
      || events.find((e) => e.kind === 'hunter' && /investigate/.test(e.text));
    if (heat) {
      add('heat', Math.min(solved.t - 0.5, heat.t + 0.35),
        def.name + ': noticed',
        'Frozen ' + (heat.t + 0.35).toFixed(1) + 's in: ' + heat.text + ' The clean run still gets out - barely.');
    }

    const exitAt = Math.max(0.4, solved.t - 1.1);
    add('exit', exitAt, def.name + ': almost out',
      'Frozen ' + exitAt.toFixed(1) + 's into the auto-player\'s run: ' + solved.pages
      + ' pages, sanity ' + solved.minSanity + ', battery ' + solved.minBattery + ', one second from the exit.');

    const reckless = Pilot.recklessRun(levelId, def.seed);
    if (reckless.phase === 'caught') {
      add('caught', Math.max(0.3, reckless.t - 0.8), def.name + ': what running gets you',
        'The reckless bot - shortest path, running, flashlight blazing - caught by '
        + reckless.caughtBy + ' at ' + reckless.t + 's. Frozen just before.', reckless.plan);
    }
  }

  globalThis.Scenarios = { scenarios };
})();
