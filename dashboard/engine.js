// engine.js - generated from lib/horror.js by tools/to-browser.mjs; do not edit by hand.
// lib/horror.js: the whole game - four dark sites, a flashlight with a battery, sanity that
// ebbs in the dark, lockers and shadow to hide in, and hunters with a real state machine.
//
// It is written to run in both places at once: in Node it is a CommonJS module that main.ts
// imports to play the game against itself, and in the browser it publishes globalThis.Horror for
// the dashboard. The simulation is plain data advanced on a fixed 1/60s tick with a seeded RNG -
// no Math.random, no Date, no DOM - so two runs from the same seed are identical, and the
// auto-player in lib/pilot.js can look ahead through the same step() the keyboard drives.
//
// Tiles:
//   # wall        . floor          s shadow (dark debris: hard to see in, sanity drains slowly)
//   L locker      c crate/shelf    D key door          G powered gate
//   p page        k key            v power lever       B battery       t tonic (sanity)
//   o stones      E exit           S start (parsed to floor)
// Hunters move through D/G like they own a key; the player cannot. Lockers block a hunter's body
// and sight, but the player can stand in one: nearly invisible to a passing patrol, no shelter
// at all from one that already knows where you are.

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module !== null && module.exports) module.exports = api; // Node
  root.Horror = api; // browser
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VERSION = 1;
  const TICK = 1 / 60;
  const TAU = Math.PI * 2;
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const dist2 = (x0, y0, x1, y1) => { const dx = x1 - x0; const dy = y1 - y0; return dx * dx + dy * dy; };

  function angDiff(a, b) {
    let d = a - b;
    while (d > Math.PI) d -= TAU;
    while (d < -Math.PI) d += TAU;
    return d;
  }
  function turnToward(cur, want, maxStep) {
    const d = angDiff(want, cur);
    if (Math.abs(d) <= maxStep) return want;
    return cur + Math.sign(d) * maxStep;
  }

  // mulberry32: small, fast, seedable. The seed places each hunter on its route and picks the
  // flashlight's flicker phase; nothing else in a tick is random.
  function makeRng(seed) {
    let a = (seed >>> 0) || 1;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hash2(x, y) { // deterministic per-tile hash for renderer grime and flicker dips
    let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  const RADIUS = 0.31;
  const SPEED = { walk: 3.1, crouch: 1.45, run: 4.7 };
  const CATCH_R = 0.72;
  const ITEM_REACH = 0.62;
  const LIGHT_RANGE = 8.6;
  const LIGHT_CONE = 0.66; // half-angle, radians (~76 degrees total)
  const NOISE = { walk: 2.6, run: 5.0, bump: 3.8, door: 3.4, page: 3.0, key: 2.6, battery: 1.4, stoneHit: 5.6, stoneThrow: 1.8, power: 6.8, rattle: 2.8, whimper: 2.2 };
  const SEARCH_OFFSETS = [[0, 3], [3, 0], [0, -3], [-3, 0], [2, 2], [-2, 2], [-2, -2], [2, -2], [4, 1], [-4, -1]];

  // ---------------------------------------------------------------------------
  // The four sites. Hand-drawn, then checked by main.ts: rectangular, every pickup and the
  // exit reachable, every hunter route on walkable tiles. Difficulty rises on purpose -
  // bigger, darker, hungrier, and each site adds a gate the last one did not have.
  // ---------------------------------------------------------------------------

  const LEVELS = [
    {
      id: 'cellar', name: 'The Cellar', subtitle: 'Cold storage under the house',
      brief: 'Two pages are kept in the dark below. She sleeps in the north hall - do not wake her kindly.',
      par: 80, seed: 20261201,
      ambient: 0.10, batteryDrain: 0.85, sanityMul: 1.0,
      wakeOnFirstPage: true,
      lamps: [[6, 5], [22, 9]],
      hunters: [
        { id: 'moth', name: 'Mother', x: 14, y: 2, route: [[24, 2], [24, 10], [3, 10], [3, 2]], range: 8, fovDeg: 104, patrolSpeed: 1.9, huntSpeed: 3.9, dormant: true, wakeOnPage: true, desc: 'sleeps until woken' },
      ],
      map: [
        '############################',
        '#S...s...................p.#',
        '#....c...L.....c......s....#',
        '#......######..####........#',
        '#........####..####........#',
        '#..c.....#........#....c...#',
        '#...L....#..p...L.#.....s..#',
        '#........#........#...c....#',
        '#........####..#####.......#',
        '#..s........c.......L......#',
        '#....L..........s..........#',
        '#B.......o...........t....E#',
        '############################',
      ],
    },
    {
      id: 'ward', name: 'Night Ward', subtitle: 'Locked beds, lit hallways',
      brief: 'Three pages, and the exit wing is behind a key door. The key sleeps in the south-west. He never sleeps.',
      par: 115, seed: 771203,
      ambient: 0.08, batteryDrain: 1.05, sanityMul: 1.15,
      needsKey: true,
      lamps: [[5, 2], [15, 12], [26, 3]],
      hunters: [
        { id: 'orderly', name: 'The Orderly', x: 19, y: 2, route: [[19, 2], [28, 2], [28, 11], [19, 11], [8, 11], [8, 2]], range: 8.2, fovDeg: 100, patrolSpeed: 1.75, huntSpeed: 3.9, dormant: false, desc: 'rounds the ward all night' },
      ],
      map: [
        '################################',
        '#S........p..........#......s..#',
        '#..c...L......c......#...c.....#',
        '#....................#..L......#',
        '#....############....#.........#',
        '#....#..........#....#....s....#',
        '#.s..#..p....L..#....D.......p.#',
        '#....#..........#....#.........#',
        '#....#####..#####....#....c....#',
        '#....................#.........#',
        '#..L.....c........s..#..B....s.#',
        '#..........s.........#.........#',
        '#k.t.L....B..........#....t...E#',
        '#..............................#',
        '################################',
      ],
    },
    {
      id: 'archive', name: 'The Archive', subtitle: 'Stack rooms and a dead generator',
      brief: 'Restore the power to open the east vault. The clunk will be heard. One hunter reads the halls; the other guards the vault.',
      par: 145, seed: 9918,
      ambient: 0.07, batteryDrain: 1.2, sanityMul: 1.3,
      needsPower: true,
      lamps: [[10, 2], [18, 13], [28, 3], [28, 12]],
      hunters: [
        { id: 'librarian', name: 'The Librarian', x: 20, y: 2, route: [[20, 2], [20, 12], [5, 12], [5, 2]], range: 8.4, fovDeg: 104, patrolSpeed: 1.8, huntSpeed: 4.0, dormant: false, desc: 'patrols the reading halls' },
        { id: 'warden', name: 'The Warden', x: 29, y: 8, route: [[30, 3], [30, 12], [26, 12], [26, 3]], range: 8.5, fovDeg: 110, patrolSpeed: 1.75, huntSpeed: 4.1, dormant: true, wakeOnPower: true, desc: 'dormant in the vault' },
      ],
      map: [
        '##################################',
        '#S......s........k....#..........#',
        '#..c.........L........#...c......#',
        '#........##########...#..........#',
        '#..L.....#........#...#....s.....#',
        '#........D...p..p.#...G.......p..#',
        '#.c......#........#...#..........#',
        '#........#...L....#...#....L.....#',
        '#..s.....##########...#..........#',
        '#..........c..........#....c.....#',
        '#....L..........s.....#..........#',
        '#.....................#....B.....#',
        '#B....t.......o.......#..........#',
        '#v....................#....t....E#',
        '#.....................#...L...s..#',
        '##################################',
      ],
    },
    {
      id: 'hollow', name: 'Black Hollow Asylum', subtitle: 'The deep ward',
      brief: 'Four pages. Power for the office, the office holds the key, the key opens the south-east wing. Two of them are awake down here - one of them only pretends to be.',
      par: 185, seed: 424240,
      ambient: 0.055, batteryDrain: 1.4, sanityMul: 1.5,
      needsKey: true, needsPower: true, wakeOnFirstPage: true,
      lamps: [[8, 2], [19, 11], [29, 4], [28, 10]],
      hunters: [
        { id: 'sister', name: 'Sister Mercy', x: 20, y: 2, route: [[20, 2], [20, 13], [9, 13], [9, 3]], range: 9.5, fovDeg: 112, patrolSpeed: 2.15, huntSpeed: 4.4, dormant: false, desc: 'makes her rounds, fast' },
        { id: 'penitent', name: 'The Penitent', x: 32, y: 4, route: [[32, 2], [32, 6], [28, 6], [28, 2]], range: 9, fovDeg: 110, patrolSpeed: 1.95, huntSpeed: 4.3, dormant: true, wakeOnPage: true, desc: 'kneels in the chapel' },
      ],
      map: [
        '####################################',
        '#S.....p...s..........#.........p..#',
        '#..c.......L.......B..#....c.......#',
        '#..........##########.#............#',
        '#..L.......#........#.#......t.....#',
        '#..........G...p.k..#.D.L..........#',
        '#.s........#........#.#......L.....#',
        '#..........#...L....#.#.....s......#',
        '#....c.....##########.#............#',
        '#.....................#....c.......#',
        '#..s..........L.......#......B.....#',
        '#..L....B.............#.....s......#',
        '#..t#.......c....o....#....s.......#',
        '#.p#.......s..........#............#',
        '#v..#o.............t..#...........E#',
        '#...........L.........#......c.....#',
        '####################################',
      ],
    },
  ];
  const LEVEL_IDS = LEVELS.map((l) => l.id);
  function levelById(id) { return LEVELS.find((l) => l.id === id) || LEVELS[0]; }

  // ---------------------------------------------------------------------------
  // Parsing and basic grid queries
  // ---------------------------------------------------------------------------

  const parsed = new Map();
  const PICKUP_KINDS = { p: 'page', k: 'key', v: 'power', B: 'battery', t: 'tonic', o: 'stone' };
  function parseLevel(id) {
    if (parsed.has(id)) return parsed.get(id);
    const def = levelById(id);
    const h = def.map.length;
    const w = Math.max.apply(null, def.map.map((r) => r.length));
    const grid = [];
    let start = { x: 1, y: 1 };
    let exit = { x: w - 2, y: h - 2 };
    const pickups = [];
    for (let y = 0; y < h; y++) {
      const row = def.map[y].padEnd(w, '#');
      for (let x = 0; x < w; x++) {
        let ch = row[x];
        if (ch === 'S') { start = { x, y }; ch = '.'; }
        if (ch === 'E') exit = { x, y };
        const kind = PICKUP_KINDS[ch];
        if (kind) { pickups.push({ id: kind + '@' + x + ',' + y, kind, x, y }); ch = '.'; }
        grid.push(ch);
      }
    }
    const lvl = { def, id: def.id, w, h, grid, start, exit, pickups, lamps: (def.lamps || []).map((p) => ({ x: p[0], y: p[1] })) };
    lvl.pagesTotal = pickups.filter((p) => p.kind === 'page').length;
    parsed.set(id, lvl);
    return lvl;
  }
  function tileAt(lvl, x, y) {
    x = Math.floor(x); y = Math.floor(y);
    if (x < 0 || y < 0 || x >= lvl.w || y >= lvl.h) return '#';
    return lvl.grid[y * lvl.w + x];
  }

  // Passability. who='player' respects the key/power locks; who='hunter' goes through doors but
  // never through lockers, crates or walls; who='open' is "doors open" for reachability checks.
  function passable(lvl, st, x, y, who) {
    const ch = tileAt(lvl, x, y);
    if (ch === '#'|| ch === 'c') return false;
    if (ch === 'L') return who !== 'hunter';
    if (ch === 'D') {
      if (who === 'hunter' || who === 'open') return true;
      return !!(st && (st.hasKey || st.doorsOpened[x + ',' + y]));
    }
    if (ch === 'G') {
      if (who === 'hunter' || who === 'open') return true;
      return !!(st && (st.powerRestored || st.doorsOpened[x + ',' + y]));
    }
    return true;
  }
  function canStand(lvl, st, x, y, r, who) {
    const pts = [[x - r, y - r], [x + r, y - r], [x - r, y + r], [x + r, y + r]];
    for (const p of pts) if (!passable(lvl, st, p[0], p[1], who)) return false;
    return true;
  }
  function nearestFree(lvl, st, tx, ty, who) {
    tx = Math.round(tx); ty = Math.round(ty);
    if (passable(lvl, st, tx, ty, who)) return { x: tx, y: ty };
    for (let r = 1; r < 8; r++) {
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        if (passable(lvl, st, tx + dx, ty + dy, who)) return { x: tx + dx, y: ty + dy };
      }
    }
    return { x: tx, y: ty };
  }
  function sightBlocked(lvl, st, x, y) {
    const ch = tileAt(lvl, x, y);
    if (ch === '#' || ch === 'c' || ch === 'L') return true;
    if ((ch === 'D' || ch === 'G') && !(st && st.doorsOpened[x + ',' + y])) return true;
    return false;
  }
  function losClear(lvl, st, x0, y0, x1, y1) {
    const d = Math.sqrt(dist2(x0, y0, x1, y1));
    const steps = Math.max(1, Math.ceil(d / 0.22));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const x = x0 + (x1 - x0) * t; const y = y0 + (y1 - y0) * t;
      // the destination tile itself never blocks its own sight line
      if (Math.floor(x) === Math.floor(x1) && Math.floor(y) === Math.floor(y1)) continue;
      if (sightBlocked(lvl, st, x, y)) return false;
    }
    return true;
  }

  // ---------------------------------------------------------------------------
  // A* over the tile grid. cost(x,y) adds to the step cost (the pilot uses it for danger);
  // passableFn overrides passable(). Returns [{x,y}...] excluding the start, or null.
  // ---------------------------------------------------------------------------
  function astar(lvl, st, sx, sy, gx, gy, who, costFn, passableFn) {
    sx = Math.floor(sx); sy = Math.floor(sy); gx = Math.floor(gx); gy = Math.floor(gy);
    const ok = (x, y) => x >= 0 && y >= 0 && x < lvl.w && y < lvl.h && (passableFn ? passableFn(x, y) : passable(lvl, st, x, y, who));
    if (!ok(gx, gy)) { const n = nearestFree(lvl, st, gx, gy, who || 'player'); gx = n.x; gy = n.y; if (!ok(gx, gy)) return null; }
    if (sx === gx && sy === gy) return [];
    const W = lvl.w;
    const gScore = new Array(lvl.w * lvl.h).fill(Infinity);
    const came = new Int32Array(lvl.w * lvl.h).fill(-1);
    const closed = new Uint8Array(lvl.w * lvl.h);
    const heap = []; // [f, idx]
    const push = (f, idx) => { heap.push([f, idx]); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; const tmp = heap[p]; heap[p] = heap[i]; heap[i] = tmp; i = p; } };
    const pop = () => { const top = heap[0]; const last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { let l = 2 * i + 1; let r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; const tmp = heap[m]; heap[m] = heap[i]; heap[i] = tmp; i = m; } } return top; };
    const start = sy * W + sx;
    gScore[start] = 0;
    push(Math.abs(gx - sx) + Math.abs(gy - sy), start);
    const dirs = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.42], [1, -1, 1.42], [-1, 1, 1.42], [-1, -1, 1.42]];
    while (heap.length) {
      const cur = pop()[1];
      if (closed[cur]) continue;
      closed[cur] = 1;
      const cx = cur % W; const cy = (cur / W) | 0;
      if (cx === gx && cy === gy) {
        const path = [];
        let at = cur;
        while (at !== start && at >= 0) { path.push({ x: at % W, y: (at / W) | 0 }); at = came[at]; }
        path.reverse();
        return path;
      }
      for (const d of dirs) {
        const nx = cx + d[0]; const ny = cy + d[1];
        if (!ok(nx, ny)) continue;
        if (d[0] !== 0 && d[1] !== 0 && (!ok(cx + d[0], cy) || !ok(cx, cy + d[1]))) continue; // no corner cutting
        const ni = ny * W + nx;
        if (closed[ni]) continue;
        let stepCost = d[2];
        if (costFn) stepCost += costFn(nx, ny);
        const ng = gScore[cur] + stepCost;
        if (ng < gScore[ni]) { gScore[ni] = ng; came[ni] = cur; push(ng + Math.abs(gx - nx) + Math.abs(gy - ny), ni); }
      }
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Light. tileLightAt is the one function both sanity and the renderer ask: ambient gloom,
  // ceiling lamps once the power is back, the small glow around your own body, and the
  // flashlight cone - range- and angle-falloff, cut by walls, and it flickers when the
  // battery is low or something is near you in the dark.
  // ---------------------------------------------------------------------------
  function tileLightAt(lvl, st, x, y) {
    const def = lvl.def;
    const cx = Math.floor(x) + 0.5; const cy = Math.floor(y) + 0.5;
    let v = def.ambient;
    if (st && st.powerRestored) v += 0.07;
    if (st && st.powerRestored) {
      for (const lamp of lvl.lamps) {
        const d = Math.sqrt(dist2(cx, cy, lamp.x + 0.5, lamp.y + 0.5));
        if (d < 3.1) v += 0.55 * (1 - d / 3.1);
      }
    }
    if (!st) return clamp(v, 0, 1);
    const p = st.player;
    const dBody = Math.sqrt(dist2(cx, cy, p.x, p.y));
    if (dBody < 1.9) v += (p.lightOn ? 0.34 : 0.20) * (1 - dBody / 1.9);
    if (p.lightOn && p.battery > 0) {
      const d = Math.sqrt(dist2(cx, cy, p.x, p.y));
      if (d < LIGHT_RANGE) {
        const ang = Math.abs(angDiff(Math.atan2(cy - p.y, cx - p.x), p.facing));
        if (ang < LIGHT_CONE && losClear(lvl, st, p.x, p.y, cx, cy)) {
          const coneFall = 1 - Math.pow(ang / LIGHT_CONE, 2) * 0.55;
          v += 1.15 * Math.pow(1 - d / LIGHT_RANGE, 1.25) * coneFall * st.flicker;
        }
      }
    }
    return clamp(v, 0, 1);
  }

  // ---------------------------------------------------------------------------
  // State creation
  // ---------------------------------------------------------------------------
  function createState(levelId, seed) {
    const lvl = parseLevel(levelId);
    const def = lvl.def;
    const rng = makeRng(seed === undefined ? def.seed : seed);
    const hunters = def.hunters.map((hd, hi) => {
      let sx = hd.x, sy = hd.y, routeIdx = 0;
      const seedBase = seed === undefined ? def.seed : seed;
      if (hd.route && hd.route.length) {
        // The seed rotates each hunter's start along its route (hunter hi is offset by two
        // waypoints, so seed+1 moves every patrol one waypoint on). Neighbouring seeds are
        // neighbouring problems - which is what makes a canonical seed's winning cluster
        // checkable. A dormant hunter sleeps where it fell; the seed chooses which way it
        // will be heading when it wakes.
        routeIdx = (((seedBase + hi * 2) % hd.route.length) + hd.route.length) % hd.route.length;
        if (!hd.dormant) { sx = hd.route[routeIdx][0]; sy = hd.route[routeIdx][1]; }
      }
      const next = hd.route && hd.route.length > 1 ? hd.route[(routeIdx + 1) % hd.route.length] : null;
      const free = nearestFree(lvl, null, sx, sy, 'hunter');
      return {
        id: hd.id, name: hd.name, desc: hd.desc || '',
        x: free.x + 0.5, y: free.y + 0.5, spawnX: free.x + 0.5, spawnY: free.y + 0.5,
        facing: next ? Math.atan2(next[1] - free.y, next[0] - free.x) : (hi * 1.7),
        baseFacing: next ? Math.atan2(next[1] - free.y, next[0] - free.x) : (hi * 1.7),
        state: hd.dormant ? 'dormant' : 'patrol',
        dormant: !!hd.dormant, wakeOnPage: !!hd.wakeOnPage, wakeOnPower: !!hd.wakeOnPower,
        route: (hd.route || []).map((p) => [p[0], p[1]]),
        routeIdx, range: hd.range, fov: (hd.fovDeg * Math.PI) / 180,
        patrolSpeed: hd.patrolSpeed, huntSpeed: hd.huntSpeed,
        awareness: 0, seenPlayer: false, distPlayer: 99,
        target: null, path: null, pathKey: '', pauseT: 0, scanDir: hi % 2 ? -1 : 1,
        lastKnown: null, lostT: 0, searchPoints: [], searchIdx: 0, hearCooldown: 0,
        phase: rng() * TAU,
      };
    });
    const st = {
      version: VERSION, levelId: lvl.id, seed: seed === undefined ? def.seed : seed,
      tick: 0, t: 0, phase: 'playing', caughtBy: null, endReason: null,
      player: {
        x: lvl.start.x + 0.5, y: lvl.start.y + 0.5, facing: 0,
        moving: false, run: false, crouch: false,
        lightOn: true, battery: 100, sanity: 100, stones: 1,
        bumpCd: 0, whimperCd: 0, throwCd: 0, stepAcc: 0, lastNoiseT: -9,
      },
      hunters,
      pickups: lvl.pickups.map((p) => ({ id: p.id, kind: p.kind, x: p.x, y: p.y, taken: false })),
      pagesGot: 0, pagesTotal: lvl.pagesTotal, hasKey: false, powerRestored: false,
      doorsOpened: {}, firstPageTaken: false,
      flicker: 1, flickerPhase: rng() * 100,
      noiseQueue: [], rings: [], projectiles: [],
      message: '', messageTtl: 0, exitRattleCd: 0,
      events: [],
      stats: { peakAwareness: 0, minSanity: 100, minBattery: 100, noises: 0, bumps: 0, throws: 0, doorsOpened: 0, pagesTaken: 0, hunts: 0, investigations: 0 },
    };
    log(st, 'start', def.brief, st.player.x, st.player.y);
    return st;
  }
  function cloneState(st) { return JSON.parse(JSON.stringify(st)); }
  function log(st, kind, text, x, y) {
    st.events.push({ tick: st.tick, t: +st.t.toFixed(2), kind, text, x: x === undefined ? st.player.x : x, y: y === undefined ? st.player.y : y });
    if (st.events.length > 400) st.events.splice(0, st.events.length - 400);
  }
  function setMessage(st, text, ttl) { st.message = text; st.messageTtl = ttl || 240; }

  function emitNoise(lvl, st, x, y, radius, kind) {
    st.noiseQueue.push({ x, y, radius, kind });
    st.rings.push({ x, y, r: 0.15, maxR: radius, age: 0, total: 1.1, kind });
    if (st.rings.length > 48) st.rings.splice(0, st.rings.length - 48);
    st.stats.noises++;
  }

  // ---------------------------------------------------------------------------
  // Vision and hearing
  // ---------------------------------------------------------------------------
  // What a hunter makes of the player right now. Returns seen/dist/rate; the caller folds
  // rate into awareness. The flashlight is a double-edged thing: it finds the way, and it
  // can be seen - a lit runner registers from farther off and outside the cone at close range.
  function hunterVision(lvl, st, h) {
    const p = st.player;
    const dx = p.x - h.x; const dy = p.y - h.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    const onLocker = tileAt(lvl, p.x, p.y) === 'L';
    let range = h.range;
    if (p.lightOn && p.battery > 0 && !onLocker) range += 2.2;
    if (dist > range) return { seen: false, dist, rate: 0, onLocker };
    if (onLocker && dist > 0.95) return { seen: false, dist, rate: 0, onLocker };
    const ang = Math.abs(angDiff(Math.atan2(dy, dx), h.facing));
    const inCone = ang < h.fov / 2;
    const glowClose = p.lightOn && p.battery > 0 && dist < 2.6;
    if (!inCone && !glowClose) {
      // peripheral: only a touch, and only if close
      if (dist > 2.2) return { seen: false, dist, rate: 0, onLocker };
    }
    if (!losClear(lvl, st, h.x, h.y, p.x, p.y)) return { seen: false, dist, rate: 0, onLocker };
    let rate = 1.5 * (1 - dist / (h.range + 2.2)) + 0.25;
    if (!inCone) rate *= 0.45;
    if (p.crouch) rate *= 0.45;
    if (p.lightOn && p.battery > 0) rate *= 1.35;
    if (p.run && p.moving) rate *= 1.3;
    if (!p.moving) rate *= 0.7;
    const pt = tileAt(lvl, p.x, p.y);
    if (pt === 's') rate *= 0.32;
    if (onLocker) rate *= 0.06;
    if (h.state === 'dormant') rate *= 0.55; // eyes half shut
    return { seen: rate > 0, dist, rate: Math.max(0.05, rate), onLocker };
  }
  // For the pilot's danger field: how threatening is this tile to stand on, for this hunter,
  // ignoring stance (a tile in the open cone is a tile to avoid whatever you are doing).
  function hunterThreatAt(lvl, st, h, tx, ty) {
    const cx = tx + 0.5; const cy = ty + 0.5;
    const d = Math.sqrt(dist2(cx, cy, h.x, h.y));
    if (d > h.range + 2.2) return 0;
    const ang = Math.abs(angDiff(Math.atan2(cy - h.y, cx - h.x), h.facing));
    let threat = 0;
    if (ang < h.fov / 2) threat = 1 - d / (h.range + 2.2);
    else if (d < 2.6) threat = 0.35;
    if (threat <= 0) return 0;
    if (!losClear(lvl, st, h.x, h.y, cx, cy)) return 0;
    const ch = tileAt(lvl, tx, ty);
    if (ch === 's') threat *= 0.35;
    if (ch === 'L') threat *= 0.06;
    if (h.state === 'dormant') threat *= 0.5;
    if (h.state === 'hunt') threat = Math.min(1, threat * 1.5 + 0.15);
    return clamp(threat, 0, 1);
  }
  function hearsNoise(lvl, st, h, n) {
    const d = Math.sqrt(dist2(n.x, n.y, h.x, h.y));
    if (d > n.radius + 3.5) return false;
    let r = n.radius;
    if (!losClear(lvl, st, h.x, h.y, n.x, n.y)) r *= 0.55; // muffled through walls
    return d <= r + 0.6;
  }

  // ---------------------------------------------------------------------------
  // Hunter movement helpers
  // ---------------------------------------------------------------------------
  function setHunterState(st, h, next, why) {
    if (h.state === next) return;
    const prev = h.state;
    h.state = next; h.stimulus = null;
    if (next === 'hunt') st.stats.hunts++;
    if (next === 'investigate') st.stats.investigations++;
    log(st, 'hunter', `${h.name}: ${prev} -> ${next}${why ? ' (' + why + ')' : ''}`, h.x, h.y);
  }
  function hunterPathTo(lvl, st, h, tx, ty, force) {
    const key = Math.round(tx) + ',' + Math.round(ty);
    if (!force && h.path && h.pathKey === key) return true;
    const path = astar(lvl, st, h.x, h.y, tx, ty, 'hunter', null, null);
    h.path = path; h.pathKey = path ? key : '';
    return !!path;
  }
  // Steer a hunter along its path (or toward a point). Returns distance moved this tick.
  function moveHunter(lvl, st, h, dt, speed) {
    let gx = h.x; let gy = h.y;
    if (h.path && h.path.length) {
      const n = h.path[0];
      gx = n.x + 0.5; gy = n.y + 0.5;
      if (Math.sqrt(dist2(h.x, h.y, gx, gy)) < 0.22) { h.path.shift(); if (!h.path.length) return 0; const m = h.path[0]; gx = m.x + 0.5; gy = m.y + 0.5; }
    } else if (h.target) { gx = h.target.x; gy = h.target.y; }
    else return 0;
    const dx = gx - h.x; const dy = gy - h.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < 0.001) return 0;
    const want = Math.atan2(dy, dx);
    const turnRate = h.state === 'hunt' ? 7.5 : 4.2;
    h.facing = turnToward(h.facing, want, turnRate * dt);
    const align = clamp(1 - Math.abs(angDiff(want, h.facing)) / 1.6, 0.35, 1);
    const vx = (dx / d) * speed * align * dt; const vy = (dy / d) * speed * align * dt;
    let moved = 0;
    if (canStand(lvl, st, h.x + vx, h.y, RADIUS, 'hunter')) { h.x += vx; moved += Math.abs(vx); }
    if (canStand(lvl, st, h.x, h.y + vy, RADIUS, 'hunter')) { h.y += vy; moved += Math.abs(vy); }
    return moved;
  }
  function arrivedAt(h, x, y, r) { return Math.sqrt(dist2(h.x, h.y, x, y)) < (r || 0.55); }

  function scanAround(st, h, dt) {
    h.scanT = (h.scanT || 0) + dt;
    h.facing += h.scanDir * 1.5 * dt;
    if (h.scanT > 1.1) { h.scanT = 0; h.scanDir *= -1; }
  }
  function routeTarget(lvl, st, h) {
    if (!h.route.length) return null;
    const wp = h.route[h.routeIdx % h.route.length];
    return { x: wp[0] + 0.5, y: wp[1] + 0.5 };
  }
  function nearestRouteIdx(h) {
    let best = 0; let bd = Infinity;
    h.route.forEach((wp, i) => { const d = dist2(h.x, h.y, wp[0] + 0.5, wp[1] + 0.5); if (d < bd) { bd = d; best = i; } });
    return best;
  }

  // ---------------------------------------------------------------------------
  // Player
  // ---------------------------------------------------------------------------
  function stepPlayer(lvl, st, input, dt) {
    const p = st.player;
    const mx = clamp(+input.mx || 0, -1, 1); const my = clamp(+input.my || 0, -1, 1);
    const mag = Math.sqrt(mx * mx + my * my);
    p.crouch = !!input.crouch;
    p.run = !!input.run && !p.crouch && mag > 0.05;
    p.moving = mag > 0.05;
    const speed = p.crouch ? SPEED.crouch : (p.run ? SPEED.run : SPEED.walk);
    p.vx = 0; p.vy = 0;
    if (p.moving) {
      const vx = (mx / Math.max(1, mag)) * speed * dt * Math.min(1, mag);
      const vy = (my / Math.max(1, mag)) * speed * dt * Math.min(1, mag);
      const ox = p.x; const oy = p.y;
      const before = tileAt(lvl, p.x + vx, p.y);
      if (canStand(lvl, st, p.x + vx, p.y, RADIUS, 'player')) p.x += vx;
      if (canStand(lvl, st, p.x, p.y + vy, RADIUS, 'player')) p.y += vy;
      const movedDist = Math.sqrt(dist2(ox, oy, p.x, p.y));
      if (dt > 0) { p.vx = (p.x - ox) / dt; p.vy = (p.y - oy) / dt; }
      const wanted = speed * dt;
      // running into furniture is loud: a bump with a short cooldown so it is an event, not a drone
      p.bumpCd -= dt;
      if (movedDist < wanted * 0.25 && p.bumpCd <= 0) {
        void before;
        emitNoise(lvl, st, p.x, p.y, p.run ? NOISE.run : NOISE.bump, 'bump');
        st.stats.bumps++;
        p.bumpCd = 0.7;
        if (p.run) setMessage(st, 'You cannon into the furniture - too loud!', 200);
      }
      // footsteps, on a stride accumulator so cadence matches speed
      p.stepAcc += movedDist;
      const stride = p.crouch ? 2.4 : (p.run ? 1.7 : 2.0);
      if (p.stepAcc > stride) {
        p.stepAcc = 0;
        if (!p.crouch) emitNoise(lvl, st, p.x, p.y, p.run ? NOISE.run : NOISE.walk, p.run ? 'run' : 'walk');
      }
      p.lastNoiseT = st.t;
      if (input.face === undefined || input.face === null) {
        p.facing = turnToward(p.facing, Math.atan2(my, mx), 11 * dt);
      }
    }
    if (input.face !== undefined && input.face !== null && isFinite(input.face)) {
      p.facing = turnToward(p.facing, +input.face, 11 * dt);
    }
    // flashlight desired state
    if (input.light === true && p.battery <= 0) {
      // dead battery: a click, nothing more (message throttled by the caller's cadence)
      if (st.tick % 90 === 0) setMessage(st, 'The flashlight is dead. Find a battery.', 200);
    } else if (input.light === true || input.light === false) {
      p.lightOn = !!input.light;
    }
    p.throwCd -= dt;
    if (input.throw && p.stones > 0 && p.throwCd <= 0) {
      const a = (input.throwAngle !== undefined && isFinite(input.throwAngle)) ? +input.throwAngle : p.facing;
      st.projectiles.push({ x: p.x + Math.cos(a) * 0.4, y: p.y + Math.sin(a) * 0.4, vx: Math.cos(a) * 11, vy: Math.sin(a) * 11, life: 2.2, kind: 'stone' });
      p.stones--; p.throwCd = 0.6; st.stats.throws++;
      emitNoise(lvl, st, p.x, p.y, NOISE.stoneThrow, 'throw');
      log(st, 'throw', 'A stone, thrown into the dark.', p.x, p.y);
    }
    // battery
    if (p.lightOn) {
      p.battery -= lvl.def.batteryDrain * dt;
      if (p.battery <= 0) {
        p.battery = 0; p.lightOn = false;
        setMessage(st, 'The flashlight dies. The dark comes in.', 320);
        log(st, 'battery', 'Flashlight battery spent.', p.x, p.y);
      }
    }
    st.stats.minBattery = Math.min(st.stats.minBattery, p.battery);
  }

  function stepSanity(lvl, st, dt) {
    const p = st.player;
    const lit = tileLightAt(lvl, st, p.x, p.y);
    let drain = 0;
    if (lit < 0.28) drain += (0.28 - lit) * 7.5 * lvl.def.sanityMul; // darkness gnaws
    const ch = tileAt(lvl, p.x, p.y);
    if (ch === 's') drain *= 0.55; // shadow is oppressive but sheltered - less to fixate on
    let nearest = 99; let huntingNear = false;
    for (const h of st.hunters) {
      const d = Math.sqrt(dist2(p.x, p.y, h.x, h.y));
      nearest = Math.min(nearest, d);
      if (d < 8 && h.state !== 'dormant') drain += (8 - d) * 0.45 * lvl.def.sanityMul + (h.state === 'hunt' ? 1.4 : 0);
      if (h.state === 'hunt') huntingNear = true;
      if (h.seenPlayer) drain += 1.2;
    }
    if (lit >= 0.34 && nearest > 8) drain -= 3.5; // lamplight and quiet restore you
    if (ch === 'L' && nearest > 6) drain -= 0.8; // breathing room in the locker, if he is far
    if (drain > 0) p.sanity -= drain * dt; else p.sanity -= drain * dt; // drain<0 heals
    p.sanity = clamp(p.sanity, 0, 100);
    st.stats.minSanity = Math.min(st.stats.minSanity, p.sanity);
    // a breaking mind makes small sounds
    p.whimperCd -= dt;
    if (p.sanity < 28 && p.whimperCd <= 0) {
      emitNoise(lvl, st, p.x, p.y, NOISE.whimper, 'whimper');
      p.whimperCd = 2.6;
      setMessage(st, 'Your breathing sounds too loud in here.', 180);
    }
    if (p.sanity <= 0 || huntingNear && p.sanity <= 0) { /* fallthrough below */ }
    if (p.sanity <= 0 && st.phase === 'playing') {
      st.phase = 'broken'; st.endReason = 'sanity';
      setMessage(st, 'Your mind gives way in the dark.', 9999);
      log(st, 'broken', 'Sanity spent - the run ends here.', p.x, p.y);
    }
  }

  function stepFlicker(lvl, st) {
    const p = st.player;
    let nearest = 99;
    for (const h of st.hunters) if (h.state !== 'dormant') nearest = Math.min(nearest, Math.sqrt(dist2(p.x, p.y, h.x, h.y)));
    let f = 1;
    const dipSeed = Math.floor(st.t * 9) + Math.floor(st.flickerPhase);
    const r = hash2(dipSeed, lvl.w * 7 + lvl.h);
    if (p.battery < 22 && p.battery > 0 && r > 0.82) f = 0.35 + r * 0.3;
    if (nearest < 5.5) {
      const prox = 1 - nearest / 5.5;
      const wob = Math.sin(st.t * 23 + st.flickerPhase) * 0.5 + Math.sin(st.t * 7.3) * 0.5;
      f *= 1 - prox * (0.35 + 0.3 * Math.abs(wob));
      if (r > 0.9) f *= 0.4;
    }
    st.flicker = clamp(f, 0.18, 1);
  }

  // ---------------------------------------------------------------------------
  // Pickups, doors, the exit
  // ---------------------------------------------------------------------------
  function exitReady(lvl, st) {
    if (st.pagesGot < st.pagesTotal) return false;
    if (lvl.def.needsKey && !st.hasKey) return false;
    if (lvl.def.needsPower && !st.powerRestored) return false;
    return true;
  }
  function missingPieces(lvl, st) {
    const miss = [];
    if (st.pagesGot < st.pagesTotal) miss.push(`${st.pagesTotal - st.pagesGot} page(s)`);
    if (lvl.def.needsPower && !st.powerRestored) miss.push('power');
    if (lvl.def.needsKey && !st.hasKey) miss.push('the key');
    return miss;
  }
  function stepPickups(lvl, st, dt) {
    const p = st.player;
    for (const pk of st.pickups) {
      if (pk.taken) continue;
      if (Math.sqrt(dist2(p.x, p.y, pk.x + 0.5, pk.y + 0.5)) > ITEM_REACH) continue;
      pk.taken = true;
      if (pk.kind === 'page') {
        st.pagesGot++; st.stats.pagesTaken++;
        emitNoise(lvl, st, pk.x + 0.5, pk.y + 0.5, NOISE.page, 'page');
        setMessage(st, `Page taken (${st.pagesGot}/${st.pagesTotal}). Something heard that.`, 280);
        log(st, 'page', `Page ${st.pagesGot}/${st.pagesTotal} taken.`, pk.x, pk.y);
        if (!st.firstPageTaken) {
          st.firstPageTaken = true;
          if (lvl.def.wakeOnFirstPage) {
            for (const h of st.hunters) if (h.dormant && h.wakeOnPage) wakeHunter(st, h, pk.x + 0.5, pk.y + 0.5, 'the first page');
          }
        }
      } else if (pk.kind === 'key') {
        st.hasKey = true;
        emitNoise(lvl, st, p.x, p.y, NOISE.key, 'key');
        setMessage(st, 'Brass key taken. The key door will turn now.', 300);
        log(st, 'key', 'Key taken.', pk.x, pk.y);
      } else if (pk.kind === 'power') {
        st.powerRestored = true;
        emitNoise(lvl, st, pk.x + 0.5, pk.y + 0.5, NOISE.power, 'power');
        setMessage(st, 'The generator coughs awake. Somewhere, something stands up.', 340);
        log(st, 'power', 'Power restored - lamps and the gate come alive.', pk.x, pk.y);
        for (const h of st.hunters) if (h.dormant && h.wakeOnPower) wakeHunter(st, h, pk.x + 0.5, pk.y + 0.5, 'the generator');
      } else if (pk.kind === 'battery') {
        p.battery = clamp(p.battery + 55, 0, 100);
        if (p.battery > 1) { /* light stays as the player left it */ }
        emitNoise(lvl, st, p.x, p.y, NOISE.battery, 'battery');
        setMessage(st, 'Fresh batteries. The beam steadies.', 240);
        log(st, 'battery', 'Battery fitted.', pk.x, pk.y);
      } else if (pk.kind === 'tonic') {
        p.sanity = clamp(p.sanity + 45, 0, 100);
        setMessage(st, 'Bitter tonic. Your hands stop shaking.', 240);
        log(st, 'tonic', 'Tonic taken - sanity steadied.', pk.x, pk.y);
      } else if (pk.kind === 'stone') {
        p.stones++;
        setMessage(st, 'A pocketful of stones. Click or Space throws one.', 240);
        log(st, 'stone', 'Stones pocketed.', pk.x, pk.y);
      }
    }
    // doors creak when the player first steps into them
    const tx = Math.floor(p.x); const ty = Math.floor(p.y);
    const tch = tileAt(lvl, tx, ty);
    if ((tch === 'D' || tch === 'G') && !st.doorsOpened[tx + ',' + ty]) {
      st.doorsOpened[tx + ',' + ty] = true; st.stats.doorsOpened++;
      emitNoise(lvl, st, p.x, p.y, NOISE.door, 'door');
      setMessage(st, tch === 'D' ? 'The key door swings in with a groan.' : 'The powered gate grinds open.', 240);
      log(st, 'door', tch === 'D' ? 'Key door opened.' : 'Powered gate opened.', p.x, p.y);
    }
    // the exit
    if (tx === lvl.exit.x && ty === lvl.exit.y) {
      if (exitReady(lvl, st)) {
        st.phase = 'won'; st.endReason = 'escaped';
        setMessage(st, 'Out. The door closes on the dark behind you.', 9999);
        log(st, 'won', `Escaped with ${st.pagesGot} pages in ${st.t.toFixed(1)}s.`, p.x, p.y);
      } else {
        st.exitRattleCd -= dt;
        if (st.exitRattleCd <= 0) {
          st.exitRattleCd = 2.2;
          emitNoise(lvl, st, p.x, p.y, NOISE.rattle, 'rattle');
          setMessage(st, `The exit will not give. Still missing: ${missingPieces(lvl, st).join(', ')}.`, 280);
          log(st, 'exit', 'Exit tried and found shut.', p.x, p.y);
        }
      }
    }
  }
  function wakeHunter(st, h, x, y, why) {
    if (h.state !== 'dormant') return;
    h.dormant = false;
    h.target = { x, y };
    h.path = null; h.pathKey = '';
    setHunterState(st, h, 'investigate', 'woken by ' + why);
    log(st, 'wake', `${h.name} wakes - ${why}.`, h.x, h.y);
  }

  function stepProjectiles(lvl, st, dt) {
    for (let i = st.projectiles.length - 1; i >= 0; i--) {
      const pr = st.projectiles[i];
      const nx = pr.x + pr.vx * dt; const ny = pr.y + pr.vy * dt;
      pr.life -= dt;
      if (sightBlocked(lvl, st, nx, ny)) {
        emitNoise(lvl, st, pr.x, pr.y, NOISE.stoneHit, 'stone');
        log(st, 'noise', 'A stone clatters off the wall.', pr.x, pr.y);
        st.projectiles.splice(i, 1);
        continue;
      }
      pr.x = nx; pr.y = ny;
      if (pr.life <= 0) {
        emitNoise(lvl, st, pr.x, pr.y, NOISE.stoneHit * 0.8, 'stone');
        st.projectiles.splice(i, 1);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // The hunter state machine. dormant -> patrol -> investigate -> hunt -> search -> return.
  // Hearing a stimulus moves a patrol to investigate; a full awareness meter locks onto the
  // last known position and runs for it; losing the trail starts a sweep of the neighbourhood,
  // then it walks back to its route. Catching is positional: close, and found.
  // ---------------------------------------------------------------------------
  function stepHunter(lvl, st, h, dt) {
    const p = st.player;
    const vis = hunterVision(lvl, st, h);
    h.seenPlayer = vis.seen;
    h.distPlayer = vis.dist;
    h.hearCooldown -= dt;
    if (vis.seen) {
      const before = h.awareness;
      h.awareness = clamp(h.awareness + vis.rate * dt, 0, 1);
      if (before < 1 && h.awareness >= 1) {
        h.lastKnown = { x: p.x, y: p.y }; h.lostT = 0;
        if (h.state !== 'dormant') { setHunterState(st, h, 'hunt', 'clear sight'); h.path = null; h.pathKey = ''; }
        else { wakeHunterAt(st, h, p.x, p.y); }
        emitNoise(lvl, st, h.x, h.y, 3.2, 'screech');
        p.sanity = clamp(p.sanity - 4, 0, 100);
        log(st, 'spot', `${h.name} has you - and it does not look away.`, h.x, h.y);
      }
    } else {
      h.awareness = clamp(h.awareness - dt * (h.state === 'hunt' ? 0.06 : 0.34), 0, 1);
    }
    st.stats.peakAwareness = Math.max(st.stats.peakAwareness, h.awareness);

    // hearing, this tick's stimuli (player steps, bumps, doors, stones, the generator...)
    let heard = null;
    for (const n of st.noiseQueue) {
      if (n.kind === 'screech') continue;
      if (hearsNoise(lvl, st, h, n)) {
        const d = Math.sqrt(dist2(n.x, n.y, h.x, h.y));
        if (!heard || d < heard.d) heard = { x: n.x, y: n.y, d, radius: n.radius, kind: n.kind };
      }
    }
    if (heard && h.state !== 'hunt') {
      if (h.state === 'dormant') {
        wakeHunterAt(st, h, heard.x, heard.y);
        // noise right beside a sleeper is not a mystery to investigate at leisure
        if (heard.d < 4.5) h.awareness = Math.max(h.awareness, 0.65);
      } else if (h.state === 'patrol' || h.state === 'return') {
        h.target = { x: heard.x, y: heard.y }; h.path = null; h.pathKey = ''; h.pauseT = 0;
        setHunterState(st, h, 'investigate', 'heard ' + heard.kind);
      } else if (h.state === 'investigate' && (!h.target || Math.sqrt(dist2(heard.x, heard.y, h.target.x, h.target.y)) > 2)) {
        h.target = { x: heard.x, y: heard.y }; h.path = null; h.pathKey = '';
      } else if (h.state === 'search') {
        h.target = { x: heard.x, y: heard.y }; h.path = null; h.pathKey = ''; h.pauseT = 0;
        setHunterState(st, h, 'investigate', 'heard ' + heard.kind + ' mid-search');
      }
    }
    // a half-glimpse turns a patrol's head: investigate the glimpse itself
    if (vis.seen && h.awareness > 0.55 && (h.state === 'patrol' || h.state === 'return' || h.state === 'dormant')) {
      if (h.state === 'dormant') wakeHunterAt(st, h, p.x, p.y);
      else { h.target = { x: p.x, y: p.y }; h.path = null; h.pathKey = ''; setHunterState(st, h, 'investigate', 'a glimpse'); }
    }

    const onLocker = tileAt(lvl, p.x, p.y) === 'L';
    switch (h.state) {
      case 'dormant': {
        h.facing = h.baseFacing + Math.sin(st.t * 0.45 + h.phase) * 0.55;
        break;
      }
      case 'patrol': {
        const tgt = routeTarget(lvl, st, h);
        if (!tgt) { setHunterState(st, h, 'return', 'no route'); break; }
        if (h.pauseT > 0) { h.pauseT -= dt; scanAround(st, h, dt); break; }
        if (!hunterPathTo(lvl, st, h, tgt.x, tgt.y, false)) { h.routeIdx++; break; }
        moveHunter(lvl, st, h, dt, h.patrolSpeed);
        if (arrivedAt(h, tgt.x, tgt.y, 0.6)) {
          h.routeIdx = (h.routeIdx + 1) % Math.max(1, h.route.length);
          h.pauseT = 0.9; h.scanT = 0; h.path = null; h.pathKey = '';
        }
        break;
      }
      case 'investigate': {
        const tgt = h.target || (h.lastKnown ? { x: h.lastKnown.x, y: h.lastKnown.y } : null);
        if (!tgt) { setHunterState(st, h, 'return', 'stimulus lost'); break; }
        if (h.pauseT > 0) {
          h.pauseT -= dt; scanAround(st, h, dt);
          if (h.pauseT <= 0) { h.target = null; setHunterState(st, h, h.awareness > 0.25 ? 'search' : 'return', 'nothing there'); if (h.state === 'search') beginSearch(lvl, st, h); }
          break;
        }
        if (arrivedAt(h, tgt.x, tgt.y, 0.65)) { h.pauseT = 1.7; h.scanT = 0; h.path = null; break; }
        hunterPathTo(lvl, st, h, tgt.x, tgt.y, false);
        moveHunter(lvl, st, h, dt, h.patrolSpeed * 1.45);
        break;
      }
      case 'hunt': {
        if (vis.seen) { h.lastKnown = { x: p.x, y: p.y }; h.lostT = 0; }
        else h.lostT += dt;
        const lk = h.lastKnown;
        if (!lk) { setHunterState(st, h, 'return', 'no trail'); break; }
        if (h.pauseT > 0) { h.pauseT -= dt; scanAround(st, h, dt); break; }
        const atLast = arrivedAt(h, lk.x, lk.y, 0.8);
        if (!vis.seen && atLast) {
          h.pauseT = 0.7; h.scanT = 0; h.path = null;
          if (h.lostT > 1.1) { setHunterState(st, h, 'search', 'trail lost'); beginSearch(lvl, st, h); }
          break;
        }
        // replan steadily while hunting, aiming where the runner is going: an intercept
        // course, not a memory. Close and seen, it lunges - the last metres are the fastest.
        let txp = lk.x; let typ = lk.y;
        if (vis.seen && (p.vx || p.vy)) {
          const lead = clamp(Math.sqrt(dist2(h.x, h.y, lk.x, lk.y)) / Math.max(1, h.huntSpeed), 0, 0.55) * 0.35;
          const free = nearestFree(lvl, st, lk.x + p.vx * lead, lk.y + p.vy * lead, 'hunter');
          txp = free.x + 0.5; typ = free.y + 0.5;
        }
        hunterPathTo(lvl, st, h, txp, typ, st.tick % 24 === 0);
        const lunge = vis.seen && vis.dist < 3.5 ? 1.14 : 1;
        moveHunter(lvl, st, h, dt, h.huntSpeed * lunge);
        break;
      }
      case 'search': {
        if (h.pauseT > 0) {
          h.pauseT -= dt; scanAround(st, h, dt);
          if (h.pauseT <= 0) advanceSearch(h);
          break;
        }
        const tgt = h.searchPoints[h.searchIdx];
        if (!tgt || h.searchIdx >= h.searchPoints.length) { setHunterState(st, h, 'return', 'sweep done'); break; }
        if (arrivedAt(h, tgt.x, tgt.y, 0.6)) { h.pauseT = 1.3; h.scanT = 0; h.path = null; break; }
        hunterPathTo(lvl, st, h, tgt.x, tgt.y, false);
        moveHunter(lvl, st, h, dt, h.patrolSpeed * 1.15);
        break;
      }
      case 'return': {
        if (!h.route.length) { setHunterState(st, h, 'patrol', 'no route to return to'); break; }
        const idx = nearestRouteIdx(h);
        const wp = h.route[idx];
        const tgt = { x: wp[0] + 0.5, y: wp[1] + 0.5 };
        if (arrivedAt(h, tgt.x, tgt.y, 0.6)) {
          h.routeIdx = (idx + 1) % h.route.length; h.path = null; h.pathKey = ''; h.pauseT = 0.5;
          setHunterState(st, h, 'patrol', 'back on route');
          break;
        }
        hunterPathTo(lvl, st, h, tgt.x, tgt.y, false);
        moveHunter(lvl, st, h, dt, h.patrolSpeed * 1.25);
        break;
      }
      default: break;
    }

    // catching: positional and discovered. A locker hides you from a passer-by, never from a
    // hunter that is already hunting your position.
    if (st.phase === 'playing') {
      const d = Math.sqrt(dist2(p.x, p.y, h.x, h.y));
      const found = d < 0.55 || (d < CATCH_R && (h.state === 'hunt' || h.awareness > 0.65 || vis.seen)) || (h.state === 'hunt' && d < 0.85 && vis.seen);
      const lockerSafe = onLocker && h.state !== 'hunt' && d > 0.45;
      if (found && !lockerSafe) {
        st.phase = 'caught'; st.caughtBy = h.name; st.endReason = 'caught';
        setMessage(st, `${h.name} finds you in the dark.`, 9999);
        log(st, 'caught', `Caught by ${h.name} at ${st.t.toFixed(1)}s.`, h.x, h.y);
      }
    }
  }
  function wakeHunterAt(st, h, x, y) {
    h.dormant = false;
    h.target = { x, y }; h.path = null; h.pathKey = ''; h.pauseT = 0;
    setHunterState(st, h, 'investigate', 'woken');
  }
  function beginSearch(lvl, st, h) {
    const base = h.lastKnown || h.target || { x: h.x, y: h.y };
    const pts = [];
    for (const off of SEARCH_OFFSETS) {
      const free = nearestFree(lvl, st, Math.round(base.x) + off[0], Math.round(base.y) + off[1], 'hunter');
      if (passable(lvl, st, free.x, free.y, 'hunter')) pts.push({ x: free.x + 0.5, y: free.y + 0.5 });
      if (pts.length >= 3) break;
    }
    if (!pts.length) pts.push({ x: base.x, y: base.y });
    h.searchPoints = pts; h.searchIdx = 0; h.path = null; h.pathKey = ''; h.pauseT = 0;
    log(st, 'hunter', `${h.name} sweeps the area (${pts.length} points).`, h.x, h.y);
  }
  function advanceSearch(h) {
    h.searchIdx++;
    h.path = null; h.pathKey = '';
  }

  function stepRings(st, dt) {
    for (let i = st.rings.length - 1; i >= 0; i--) {
      const r = st.rings[i];
      r.age += dt;
      r.r = 0.15 + (r.maxR - 0.15) * (r.age / r.total);
      if (r.age >= r.total) st.rings.splice(i, 1);
    }
  }

  // ---------------------------------------------------------------------------
  // The tick. Order matters inside a step: the player moves and makes noise, pickups happen,
  // stones land, then every hunter sees and hears this tick's stimuli, then the world settles.
  // ---------------------------------------------------------------------------
  function step(st, input, dt) {
    const stepDt = dt === undefined ? TICK : dt;
    if (st.phase !== 'playing') return st;
    const lvl = parseLevel(st.levelId);
    input = input || {};
    st.tick++; st.t += stepDt;
    st.noiseQueue.length = 0;
    stepPlayer(lvl, st, input, stepDt);
    stepPickups(lvl, st, stepDt);
    if (st.phase === 'playing') stepProjectiles(lvl, st, stepDt);
    stepFlicker(lvl, st);
    for (const h of st.hunters) {
      if (st.phase !== 'playing') break;
      stepHunter(lvl, st, h, stepDt);
    }
    if (st.phase === 'playing') stepSanity(lvl, st, stepDt);
    stepRings(st, stepDt);
    if (st.messageTtl > 0) { st.messageTtl--; if (st.messageTtl === 0) st.message = ''; }
    st.exitRattleCd -= stepDt;
    return st;
  }

  function detection(st) {
    let m = 0;
    for (const h of st.hunters) m = Math.max(m, h.awareness);
    return m;
  }
  function scoreOf(st) {
    const lvl = parseLevel(st.levelId);
    void lvl;
    let s = st.pagesGot * 1200 + (st.hasKey ? 300 : 0) + (st.powerRestored ? 500 : 0) + (st.phase === 'won' ? 2000 : 0);
    s += st.stats.doorsOpened * 100;
    s -= st.t * 3;
    s -= st.stats.peakAwareness * 500;
    s -= Math.max(0, st.stats.noises - 20) * 6;
    return Math.max(0, Math.round(s));
  }
  function pickupAt(st, x, y) {
    for (const pk of st.pickups) if (!pk.taken && pk.x === x && pk.y === y) return pk;
    return null;
  }
  function objectiveInfo(lvl, st) {
    const exitOk = exitReady(lvl, st);
    let next = null;
    if (!exitOk) {
      if (st.pagesGot < st.pagesTotal) next = 'pages';
      else if (lvl.def.needsPower && !st.powerRestored) next = 'power';
      else if (lvl.def.needsKey && !st.hasKey) next = 'key';
      else next = 'exit';
    }
    return {
      pagesGot: st.pagesGot, pagesTotal: st.pagesTotal,
      hasKey: st.hasKey, needsKey: !!lvl.def.needsKey,
      powerRestored: st.powerRestored, needsPower: !!lvl.def.needsPower,
      exitReady: exitOk, next, missing: missingPieces(lvl, st),
    };
  }

  function digest(st) {
    const r4 = (v) => Math.round(v * 10000) / 10000;
    const snap = {
      level: st.levelId, seed: st.seed, tick: st.tick, phase: st.phase,
      player: [r4(st.player.x), r4(st.player.y), r4(st.player.facing), r4(st.player.battery), r4(st.player.sanity), st.player.lightOn ? 1 : 0, st.player.stones],
      pages: st.pagesGot, key: st.hasKey ? 1 : 0, power: st.powerRestored ? 1 : 0,
      hunters: st.hunters.map((h) => [h.state, r4(h.x), r4(h.y), r4(h.facing), r4(h.awareness)]),
    };
    const s = JSON.stringify(snap);
    let h1 = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h1 ^= s.charCodeAt(i); h1 = Math.imul(h1, 0x01000193); }
    return ('0000000' + (h1 >>> 0).toString(16)).slice(-8);
  }

  return {
    VERSION, TICK, LEVELS, LEVEL_IDS, levelById, parseLevel, tileAt,
    createState, cloneState, step, astar, passable, canStand, nearestFree,
    losClear, sightBlocked, tileLightAt, hunterVision, hunterThreatAt, hearsNoise,
    exitReady, missingPieces, objectiveInfo, detection, scoreOf, digest, pickupAt,
    makeRng, hash2, BLOCKS_SIGHT_NOTE: 'sightBlocked()',
    SPEED, LIGHT_RANGE, LIGHT_CONE, CATCH_R, NOISE, RADIUS,
  };
});
