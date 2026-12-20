// pilot.js - generated from lib/pilot.js by tools/to-browser.mjs; do not edit by hand.
// lib/pilot.js: the auto-player. A controller that plays the shipped game through the same
// step() the keyboard drives - it replans an A* route to the nearest unfinished objective on a
// danger field built from the hunters' current cones, waits crouched in the dark when a cone
// is sitting on its route, dives for a locker when it has been properly seen, manages the
// flashlight and sanity, and fetches batteries and tonic when it needs them.
//
// It is a controller, not a search tree: every decision is a pure function of the current
// state plus a small memory (cached path, wait start, stuck watchdog). That makes a run
// reproducible tick for tick, which is what main.ts checks, and it makes the dashboard's
// attract mode possible: ?autostart=1&scenario=<id> drives this same controller to a freeze
// second and stops on a real state.
//
// The reckless bot at the bottom is the control group: shortest path, running, flashlight
// blazing, never crouching, never waiting. main.ts reports what happens to it.

(function (root, factory) {
  const api = factory(typeof module === 'object' && module !== null && module.exports ? module.exports : null, root);
  if (typeof module === 'object' && module !== null && module.exports) module.exports = api; // Node
  root.Pilot = api; // browser
})(typeof globalThis !== 'undefined' ? globalThis : this, function (existing, root) {
  'use strict';
  const Horror = (typeof module === 'object' && module !== null && module.exports) ? require('./horror.js') : root.Horror;
  void existing;
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const d2 = (x0, y0, x1, y1) => { const dx = x1 - x0; const dy = y1 - y0; return dx * dx + dy * dy; };

  function threatField(lvl, st) {
    const field = new Float32Array(lvl.w * lvl.h);
    for (const h of st.hunters) {
      const wmul = h.state === 'hunt' ? 1.6 : (h.state === 'investigate' ? 1.2 : (h.state === 'dormant' ? 0.55 : 1.0));
      for (let y = 0; y < lvl.h; y++) for (let x = 0; x < lvl.w; x++) {
        const ch = lvl.grid[y * lvl.w + x];
        if (ch === '#' || ch === 'c') { field[y * lvl.w + x] = 4; continue; }
        const t = Horror.hunterThreatAt(lvl, st, h, x, y) * wmul;
        if (t > field[y * lvl.w + x]) field[y * lvl.w + x] = t;
      }
      // a hunting or investigating hunter owns the ground around its quarry/stimulus too
      const focus = h.state === 'hunt' ? h.lastKnown : (h.state === 'investigate' ? h.target : null);
      if (focus) {
        for (let y = 0; y < lvl.h; y++) for (let x = 0; x < lvl.w; x++) {
          const dd = Math.sqrt(d2(x + 0.5, y + 0.5, focus.x, focus.y));
          if (dd < 3.2) field[y * lvl.w + x] = Math.max(field[y * lvl.w + x], (1 - dd / 3.2) * 0.85);
        }
      }
    }
    return field;
  }
  function threatAt(lvl, field, x, y) {
    x = Math.floor(x); y = Math.floor(y);
    if (x < 0 || y < 0 || x >= lvl.w || y >= lvl.h) return 1;
    return field[y * lvl.w + x];
  }
  function nearestHunter(st) {
    let best = null; let bd = 1e9;
    for (const h of st.hunters) { const d = Math.sqrt(d2(st.player.x, st.player.y, h.x, h.y)); if (d < bd) { bd = d; best = h; } }
    return { hunter: best, dist: bd };
  }
  function objectives(lvl, st) {
    const list = [];
    for (const pk of st.pickups) {
      if (pk.taken) continue;
      if (pk.kind === 'page') list.push({ kind: 'page', x: pk.x, y: pk.y, id: pk.id });
      else if (pk.kind === 'key' && !st.hasKey) list.push({ kind: 'key', x: pk.x, y: pk.y, id: pk.id });
      else if (pk.kind === 'power' && lvl.def.needsPower && !st.powerRestored) list.push({ kind: 'power', x: pk.x, y: pk.y, id: pk.id });
    }
    if (Horror.exitReady(lvl, st)) list.push({ kind: 'exit', x: lvl.exit.x, y: lvl.exit.y, id: 'exit' });
    return list;
  }
  function supplies(lvl, st) {
    const list = [];
    for (const pk of st.pickups) {
      if (pk.taken) continue;
      if (pk.kind === 'battery') list.push({ kind: 'battery', x: pk.x, y: pk.y, id: pk.id });
      if (pk.kind === 'tonic') list.push({ kind: 'tonic', x: pk.x, y: pk.y, id: pk.id });
      if (pk.kind === 'stone') list.push({ kind: 'stone', x: pk.x, y: pk.y, id: pk.id });
    }
    void lvl;
    return list;
  }

  function createController(opts) {
    const options = opts || {};
    const ctrl = {
      path: null, pathTargetId: null, pathForTick: -99, waitUntil: -1, waitStart: -1,
      fleeTarget: null, fleeUntil: -1, lastPos: null, stuckT: 0, replanBoost: 0,
      stats: { replans: 0, astarCalls: 0, waits: 0, flees: 0, ticks: 0 },
      input(st) { return decide(st); },
    };
    function planTo(lvl, st, field, tx, ty, dangerW) {
      ctrl.stats.astarCalls++;
      const cost = (x, y) => {
        let c = threatAt(lvl, field, x, y) * dangerW;
        for (const h of st.hunters) {
          if (h.state === 'dormant') continue;
          const dd = Math.sqrt(d2(x + 0.5, y + 0.5, h.x, h.y));
          if (dd < 4) c += (4 - dd) * 0.55;
        }
        const ch = lvl.grid[y * lvl.w + x];
        if (ch === 'L') c *= 0.25;
        if (ch === 's') c *= 0.6;
        return c;
      };
      return Horror.astar(lvl, st, st.player.x, st.player.y, tx, ty, 'player', cost, null);
    }
    function pathThreat(lvl, field, path, n) {
      let worst = 0; let sum = 0; const m = Math.min(n || 4, path ? path.length : 0);
      if (!path) return 1;
      for (let i = 0; i < m; i++) { const t = threatAt(lvl, field, path[i].x, path[i].y); worst = Math.max(worst, t); sum += t; }
      return (worst + sum / Math.max(1, m)) / 2;
    }
    function pickDestination(lvl, st, field) {
      const prim = objectives(lvl, st);
      const supp = supplies(lvl, st);
      const wantBattery = st.player.battery < 42;
      const wantTonic = st.player.sanity < 58;
      const dangerW = 7 + ctrl.replanBoost * 3;
      let best = null;
      const consider = (cands, isSupply) => {
        for (const c of cands) {
          if (isSupply && c.kind === 'battery' && !wantBattery) continue;
          if (isSupply && c.kind === 'tonic' && !wantTonic) continue;
          if (isSupply && c.kind === 'stone') continue; // stones are for humans; the bot does not throw
          if (Math.floor(c.x) === Math.floor(st.player.x) && Math.floor(c.y) === Math.floor(st.player.y) && c.kind !== 'exit') continue;
          const path = planTo(lvl, st, field, c.x, c.y, dangerW);
          if (!path) continue;
          const pt = pathThreat(lvl, field, path, Math.min(6, path.length));
          const score = path.length + pt * 10 + (isSupply ? 4 : 0);
          if (!best || score < best.score) best = { cand: c, path, score };
        }
      };
      consider(prim, false);
      consider(supp, true);
      return best;
    }
    function findHide(lvl, st, field) {
      // preferred: a locker the hunter cone does not cover; fallback: any shadow tile far from the hunters
      let best = null;
      for (const pk of [{ kind: 'locker' }]) void pk;
      const tiles = [];
      for (let y = 0; y < lvl.h; y++) for (let x = 0; x < lvl.w; x++) {
        const ch = lvl.grid[y * lvl.w + x];
        if (ch === 'L' || ch === 's') tiles.push({ x, y, ch });
      }
      // a hide is only a hide if we win the race to it against every awake hunter:
      // the worst (smallest) margin of hunter-path-time minus our run time
      let pursuer = null;
      for (const h of st.hunters) if (!pursuer || h.awareness > pursuer.awareness) pursuer = h;
      for (const t of tiles) {
        const path = planTo(lvl, st, field, t.x, t.y, 10);
        if (!path) continue;
        let exposure = 0;
        for (const node of path) exposure = Math.max(exposure, threatAt(lvl, field, node.x, node.y));
        let losBonus = 0;
        if (pursuer && !Horror.losClear(lvl, st, pursuer.x, pursuer.y, t.x + 0.5, t.y + 0.5)) losBonus = 4;
        let raceMargin = 3;
        for (const h of st.hunters) {
          if (h.state === 'dormant') continue;
          const hp = Horror.astar(lvl, st, h.x, h.y, t.x, t.y, 'hunter', null, null);
          const hunterTime = hp ? hp.length / Math.max(1, h.huntSpeed) : 30;
          raceMargin = Math.min(raceMargin, hunterTime - path.length / 4.7);
        }
        const score = -raceMargin * 12 + exposure * 8 + threatAt(lvl, field, t.x, t.y) * 14 - losBonus + (t.ch === 'L' ? -5 : 0);
        if (!best || score < best.score) best = { x: t.x, y: t.y, path, score };
      }
      return best;
    }
    // A tile to sit out a watched corridor on: the safest reachable tile nearby, lockers and
    // shadow preferred. Standing still where you happen to be is how a runner gets caught
    // at the turn of a patrol, one tile from safety.
    function findWaitTile(lvl, st, field) {
      const px = Math.floor(st.player.x); const py = Math.floor(st.player.y);
      let best = null;
      for (let y = Math.max(0, py - 7); y <= Math.min(lvl.h - 1, py + 7); y++) {
        for (let x = Math.max(0, px - 7); x <= Math.min(lvl.w - 1, px + 7); x++) {
          if (!Horror.passable(lvl, st, x, y, 'player')) continue;
          const ch = lvl.grid[y * lvl.w + x];
          const d = Math.sqrt(d2(x + 0.5, y + 0.5, st.player.x, st.player.y));
          const score = threatAt(lvl, field, x, y) * 22 + d * 1.15 + (ch === 'L' ? -7 : (ch === 's' ? -3.5 : 0));
          if (!best || score < best.score) best = { x, y, score };
        }
      }
      if (!best) return null;
      if (best.x === px && best.y === py) { best.path = []; return best; }
      const path = planTo(lvl, st, field, best.x, best.y, 8);
      if (!path) return null;
      best.path = path;
      return best;
    }
    function decide(st) {
      const lvl = Horror.parseLevel(st.levelId);
      const p = st.player;
      ctrl.stats.ticks++;
      if (st.phase !== 'playing') return {};
      const field = (st.tick - (ctrl.fieldTick || -99) >= 10 || !ctrl.field) ? (ctrl.field = threatField(lvl, st), ctrl.fieldTick = st.tick) : ctrl.field;
      const nh = nearestHunter(st);
      const threatNow = threatAt(lvl, field, p.x, p.y);
      const maxAware = Horror.detection(st);
      const seenNow = st.hunters.some((h) => h.seenPlayer);
      const hunting = st.hunters.some((h) => h.state === 'hunt');

      // ---- panic: something awake is on top of us. Run directly away, light off. ----
      const onLockerNow = lvl.grid[Math.floor(p.y) * lvl.w + Math.floor(p.x)] === 'L';
      if (nh.hunter && nh.hunter.state !== 'dormant' && nh.dist < 2.1 && !onLockerNow) {
        const dx = p.x - nh.hunter.x; const dy = p.y - nh.hunter.y;
        const d = Math.sqrt(dx * dx + dy * dy) || 0.001;
        // blend away with the planned route so panic does not mean running into the wall we came from
        let mx = dx / d; let my = dy / d;
        if (ctrl.path && ctrl.path.length) {
          const n = ctrl.path[0];
          const px = n.x + 0.5 - p.x; const py = n.y + 0.5 - p.y; const pd = Math.sqrt(px * px + py * py) || 0.001;
          mx = mx * 0.75 + (px / pd) * 0.25; my = my * 0.75 + (py / pd) * 0.25;
          const md = Math.sqrt(mx * mx + my * my) || 0.001; mx /= md; my /= md;
        }
        return { mx, my, run: true, crouch: false, light: p.sanity < 25 && p.battery > 0, face: Math.atan2(my, mx) };
      }

      // ---- flee: seen and hunted (or half-seen by an investigator who is closing). Break
      // line of sight to a locker/shadow and stay put. ----
      const fleeing = ctrl.fleeTarget && st.tick < ctrl.fleeUntil;
      const nhInvestigating = nh.hunter && nh.hunter.state === 'investigate' && seenNow && nh.dist < 5 && maxAware > 0.3;
      if (!fleeing && ((hunting && (seenNow || maxAware > 0.55)) || nhInvestigating || (maxAware > 0.75 && nh.dist < 6))) {
        const hide = findHide(lvl, st, field);
        if (hide) {
          ctrl.fleeTarget = hide; ctrl.fleeUntil = st.tick + 60 * 14; ctrl.path = hide.path; ctrl.pathTargetId = 'flee';
          ctrl.stats.flees++;
        }
      }
      if (ctrl.fleeTarget) {
        const ft = ctrl.fleeTarget;
        const atHide = Math.floor(p.x) === ft.x && Math.floor(p.y) === ft.y;
        // settled only when nobody is hunting or sweeping the area any more, and the nearest
        // hunter is clear of the locker: leaving a locker while a patrol is walking past it
        // (or while a hunter searches the next room) is how runners die
        const settled = st.hunters.every((h) => h.state === 'patrol' || h.state === 'return' || h.state === 'dormant') && maxAware < 0.25 && !seenNow && nh.dist > 6.5;
        // while running for cover, occasionally re-choose it - but rarely: re-choosing every
        // half second sends the runner on a lap of the map while the hunter does the chasing
        if (!atHide && st.tick - (ctrl.fleePlanTick || -9999) >= 150) {
          ctrl.fleePlanTick = st.tick;
          const replanned = findHide(lvl, st, field);
          if (replanned && (replanned.x !== ft.x || replanned.y !== ft.y)) {
            ctrl.fleeTarget = replanned; ctrl.path = replanned.path; ctrl.pathTargetId = 'flee';
          }
        }
        if (atHide) {
          if (settled || st.tick >= ctrl.fleeUntil) { ctrl.fleeTarget = null; ctrl.path = null; }
          else {
            // in a locker the beam cannot betray you (the slats face the wall side); in shadow
            // it only comes on when your mind is going
            const inLocker = lvl.grid[ft.y * lvl.w + ft.x] === 'L';
            return {
              mx: 0, my: 0, crouch: true,
              light: (inLocker ? p.battery > 15 : p.sanity < 45) && p.battery > 0,
              face: nh.hunter ? Math.atan2(nh.hunter.y - p.y, nh.hunter.x - p.x) : p.facing,
            };
          }
        } else if (st.tick >= ctrl.fleeUntil) {
          ctrl.fleeTarget = null; ctrl.path = null;
        }
      }
      if (ctrl.fleeTarget && ctrl.path) {
        // no beam while a hunter is actively on the trail: it is a beacon. (In the locker
        // itself the beam is safe again - see the atHide branch.)
        const trailHot = hunting || st.hunters.some((h) => h.state === 'investigate' && Math.sqrt(d2(p.x, p.y, h.x, h.y)) < 9);
        return steer(st, lvl, field, ctrl, { run: seenNow || hunting, crouch: !seenNow, lightWanted: !trailHot && !seenNow });
      }

      // ---- stuck watchdog: if we meant to move and did not, replan harder ----
      if (ctrl.lastPos && ctrl.path && !ctrl.waitTile && st.tick % 20 === 0) {
        const moved = Math.sqrt(d2(p.x, p.y, ctrl.lastPos.x, ctrl.lastPos.y));
        if (moved < 0.25) { ctrl.replanBoost = Math.min(3, ctrl.replanBoost + 1); ctrl.path = null; }
        else ctrl.replanBoost = Math.max(0, ctrl.replanBoost - 1);
      }
      if (st.tick % 20 === 0) ctrl.lastPos = { x: p.x, y: p.y };

      // ---- (re)plan ----
      const needPlan = !ctrl.waitTile && (!ctrl.path || st.tick - ctrl.pathForTick >= 14 || ctrl.path.length === 0);
      if (needPlan) {
        const dest = pickDestination(lvl, st, field);
        ctrl.path = dest ? dest.path : null;
        ctrl.pathTargetId = dest ? dest.cand.id : null;
        ctrl.pathForTick = st.tick;
        ctrl.stats.replans++;
        if (!ctrl.path) {
          // nowhere reachable on the danger field: wait a beat and try again
          return { mx: 0, my: 0, crouch: true, light: p.battery > 0 && (p.sanity < 35 || nh.dist > 7), face: p.facing };
        }
      }

      // ---- wait out a watched corridor, from a genuinely safe tile ----
      const ahead = pathThreat(lvl, field, ctrl.path, 3);
      if (ctrl.waitTile) {
        const wt = ctrl.waitTile;
        const atWait = Math.floor(p.x) === wt.x && Math.floor(p.y) === wt.y;
        // a hunter closing on the waiting spot itself: abandon it for a locker
        if (nh.hunter && nh.hunter.state !== 'dormant' && nh.dist < 3.4 && !ctrl.fleeTarget) {
          const hide = findHide(lvl, st, field);
          if (hide) { ctrl.waitTile = null; ctrl.fleeTarget = hide; ctrl.fleeUntil = st.tick + 60 * 14; ctrl.path = hide.path; ctrl.pathTargetId = 'flee'; ctrl.stats.flees++; return steer(st, lvl, field, ctrl, { run: true, crouch: false, lightWanted: false }); }
        }
        if (!atWait) {
          if (st.tick > ctrl.waitTileUntil) { ctrl.waitTile = null; ctrl.path = null; ctrl.forceGoUntil = st.tick + 60 * 4; }
          else return steer(st, lvl, field, ctrl, { run: false, crouch: true, lightWanted: p.sanity < 35 });
        } else if (threatNow > 0.30 && lvl.grid[wt.y * lvl.w + wt.x] !== 'L') {
          // the watched corridor moved: this tile is in the cone now. Abandon it and let
          // the replan below pick a new hole before the hunter arrives
          ctrl.waitTile = null; ctrl.path = null; ctrl.waitThrew = false;
        } else {
          // sitting safe: periodically ask whether the corridor has cleared
          if (st.tick - (ctrl.waitCheckTick || 0) >= 30) {
            ctrl.waitCheckTick = st.tick;
            const dest = pickDestination(lvl, st, field);
            ctrl.path = dest ? dest.path : null;
            ctrl.pathTargetId = dest ? dest.cand.id : null;
            ctrl.pathForTick = st.tick;
            const aheadNow = pathThreat(lvl, field, ctrl.path, 3);
            if (!dest || aheadNow <= 0.5 || st.tick > ctrl.waitTileUntil) {
              if (st.tick > ctrl.waitTileUntil) ctrl.forceGoUntil = st.tick + 60 * 4; // waited long enough: go in crouched
              ctrl.waitTile = null; ctrl.waitThrew = false;
            }
          }
          if (ctrl.waitTile) {
            const inLocker = lvl.grid[wt.y * lvl.w + wt.x] === 'L';
            const input = {
              mx: 0, my: 0, crouch: true,
              light: (inLocker ? p.battery > 15 : p.sanity < 30) && p.battery > 0,
              face: nh.hunter ? Math.atan2(nh.hunter.y - p.y, nh.hunter.x - p.x) : p.facing,
            };
            // (The bot does not throw stones: in trials a thrown stone drew the hunter onto
            // the waiting tile as often as it drew it away. Stones are a human tool - the
            // engine check in main.ts proves they work.)
            return input;
          }
        }
      }
      if (!ctrl.waitTile && st.tick > (ctrl.forceGoUntil || 0) && ahead > 0.5 && ctrl.path && ctrl.path.length > 2 && !seenNow) {
        const wt = findWaitTile(lvl, st, field);
        if (wt && threatAt(lvl, field, wt.x, wt.y) <= Math.max(0.26, threatNow * 0.7)) {
          ctrl.waitTile = wt; ctrl.waitTileUntil = st.tick + 60 * 7; ctrl.waitCheckTick = st.tick; ctrl.waitSinceTick = st.tick; ctrl.waitThrew = false;
          ctrl.stats.waits++;
          ctrl.path = wt.path; ctrl.pathTargetId = 'wait'; ctrl.pathForTick = st.tick;
          const atWait = Math.floor(p.x) === wt.x && Math.floor(p.y) === wt.y;
          if (atWait) {
            const inLocker = lvl.grid[wt.y * lvl.w + wt.x] === 'L';
            return {
              mx: 0, my: 0, crouch: true,
              light: (inLocker ? p.battery > 15 : p.sanity < 45) && p.battery > 0,
              face: nh.hunter ? Math.atan2(nh.hunter.y - p.y, nh.hunter.x - p.x) : p.facing,
            };
          }
          return steer(st, lvl, field, ctrl, { run: false, crouch: true, lightWanted: p.sanity < 35 });
        }
      }

      const crouch = threatNow > 0.10 || maxAware > 0.06 || nh.dist < 7.5 || ahead > 0.3;
      const lightWanted = !((nh.dist < 7.0 && maxAware > 0.10) || (p.battery < 16 && nh.dist > 5));
      return steer(st, lvl, field, ctrl, { run: false, crouch, lightWanted: lightWanted || p.sanity < 45 });
    }
    return ctrl;
  }

  function steer(st, lvl, field, ctrl, mode) {
    const p = st.player;
    void lvl; void field;
    if (!ctrl.path || !ctrl.path.length) {
      return { mx: 0, my: 0, crouch: !!mode.crouch, light: mode.lightWanted && p.battery > 0, face: p.facing };
    }
    let node = ctrl.path[0];
    if (Math.sqrt(d2(p.x, p.y, node.x + 0.5, node.y + 0.5)) < 0.30) {
      ctrl.path.shift();
      if (!ctrl.path.length) return { mx: 0, my: 0, crouch: !!mode.crouch, light: mode.lightWanted && p.battery > 0, face: p.facing };
      node = ctrl.path[0];
    }
    const look = ctrl.path[Math.min(2, ctrl.path.length - 1)];
    const tx = node.x + 0.5; const ty = node.y + 0.5;
    const dx = tx - p.x; const dy = ty - p.y;
    const d = Math.sqrt(dx * dx + dy * dy) || 0.001;
    const face = Math.atan2((look.y + 0.5) - p.y, (look.x + 0.5) - p.x);
    return {
      mx: (dx / d), my: (dy / d),
      run: !!mode.run, crouch: !!mode.crouch && !mode.run,
      light: mode.lightWanted && p.battery > 0,
      face,
    };
  }

  function solve(levelId, seed, opts) {
    const o = opts || {};
    const lvl = Horror.parseLevel(levelId);
    const st = Horror.createState(levelId, seed);
    const ctrl = createController(o);
    const plan = [];
    const maxTicks = o.maxTicks || Math.ceil(lvl.def.par * 60 * 3.2);
    let ticks = 0;
    while (st.phase === 'playing' && ticks < maxTicks) {
      const input = ctrl.input(st);
      plan.push(input);
      Horror.step(st, input);
      ticks++;
    }
    return {
      levelId, seed: st.seed, won: st.phase === 'won', phase: st.phase, caughtBy: st.caughtBy,
      t: +st.t.toFixed(2), ticks, plan,
      peakAwareness: +st.stats.peakAwareness.toFixed(3),
      minSanity: +st.stats.minSanity.toFixed(1), minBattery: +st.stats.minBattery.toFixed(1),
      pages: st.pagesGot, score: Horror.scoreOf(st), digest: Horror.digest(st),
      stats: ctrl.stats, events: st.events,
    };
  }

  function runPlan(st, plan) {
    let ticks = 0;
    for (const input of plan) {
      if (st.phase !== 'playing') break;
      Horror.step(st, input);
      ticks++;
    }
    return { phase: st.phase, ticks, t: st.t, finished: st.phase !== 'playing' };
  }
  // Drive a fresh state with the controller until a time in seconds (the attract mode).
  function driveTo(st, seconds, ctrl) {
    const c = ctrl || createController();
    const target = Math.round(seconds * 60);
    while (st.phase === 'playing' && st.tick < target) Horror.step(st, c.input(st));
    return st;
  }

  // The reckless bot: shortest path to the nearest objective, running, standing up,
  // flashlight on, no waiting, no hiding. The horror is measurable.
  function recklessRun(levelId, seed, opts) {
    const o = opts || {};
    const lvl = Horror.parseLevel(levelId);
    const st = Horror.createState(levelId, seed);
    const maxTicks = o.maxTicks || Math.ceil(lvl.def.par * 60 * 2.5);
    let path = null; let pathTick = -99; let ticks = 0; const plan = [];
    while (st.phase === 'playing' && ticks < maxTicks) {
      if (!path || !path.length || st.tick - pathTick > 45) {
        const cands = objectives(lvl, st);
        let best = null;
        for (const c of cands) {
          const pth = Horror.astar(lvl, st, st.player.x, st.player.y, c.x, c.y, 'player', null, null);
          if (pth && (!best || pth.length < best.length)) best = pth;
        }
        path = best; pathTick = st.tick;
      }
      let input = { mx: 0, my: 0, run: true, crouch: false, light: true, face: st.player.facing };
      if (path && path.length) {
        let node = path[0];
        if (Math.sqrt(d2(st.player.x, st.player.y, node.x + 0.5, node.y + 0.5)) < 0.3) { path.shift(); node = path[0]; }
        if (node) {
          const dx = node.x + 0.5 - st.player.x; const dy = node.y + 0.5 - st.player.y;
          const d = Math.sqrt(dx * dx + dy * dy) || 0.001;
          input = { mx: dx / d, my: dy / d, run: true, crouch: false, light: true, face: Math.atan2(dy, dx) };
        }
      }
      plan.push(input);
      Horror.step(st, input);
      ticks++;
    }
    return {
      levelId, seed: st.seed, phase: st.phase, caughtBy: st.caughtBy, endReason: st.endReason,
      t: +st.t.toFixed(2), ticks, plan, pages: st.pagesGot,
      peakAwareness: +st.stats.peakAwareness.toFixed(3), digest: Horror.digest(st),
    };
  }

  return { createController, solve, runPlan, driveTo, recklessRun, threatField, objectives };
});
