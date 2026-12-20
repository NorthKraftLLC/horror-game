// dashboard/app.js: renderer, input, HUD and procedural sound for Deadlight.
// The simulation is engine.js (lib/horror.js via tools/to-browser.mjs); this file only draws
// it and feeds it. ?autostart=1&scenario=<id> drives the auto-player (pilot.js) to the
// scenario's freeze second and stops on that real state - that is what the screenshots show.

(function () {
  'use strict';
  const Horror = window.Horror;
  const Pilot = window.Pilot;
  const $ = (id) => document.getElementById(id);
  const canvas = $('board');
  const ctx = canvas.getContext('2d');

  const THEMES = {
    cellar: { floor: '#474039', floorAlt: '#3f3833', wall: '#2b2521', wallTop: '#66584b', carpet: null },
    ward: { floor: '#4c534b', floorAlt: '#434a43', wall: '#2c302c', wallTop: '#5e685e', carpet: '#553633' },
    archive: { floor: '#5f4830', floorAlt: '#55402a', wall: '#302216', wallTop: '#755c3f', carpet: '#442a26' },
    hollow: { floor: '#453b35', floorAlt: '#3b342f', wall: '#27211e', wallTop: '#59473c', carpet: '#4a2c28' },
  };
  const STATE_LABEL = {
    dormant: 'dormant', patrol: 'patrolling', investigate: 'investigating',
    hunt: 'HUNTING YOU', search: 'searching', return: 'returning',
  };

  let lvl = null;
  let st = null;
  let TS = 32;
  let mode = 'live';
  let frozen = false;
  let paused = false;
  let showCones = true;
  let soundOn = true;
  let desiredLight = true;
  let overlayShown = false;
  let frame = 0;
  let acc = 0;
  let lastTs = 0;

  const keys = {};
  const mouse = { x: 0, y: 0, moved: false, inside: false };
  const touchStick = { id: null, ox: 0, oy: 0, x: 0, y: 0 };
  let pendingThrow = null;
  let lastEventIdx = 0;

  // ------------------------------------------------------------------ setup
  function newGame(levelId, seed) {
    lvl = Horror.parseLevel(levelId);
    TS = Math.max(22, Math.floor(1008 / lvl.w));
    canvas.width = lvl.w * TS;
    canvas.height = lvl.h * TS;
    st = Horror.createState(levelId, seed === undefined ? lvl.def.seed : seed);
    desiredLight = true;
    frozen = false;
    paused = false;
    mode = 'live';
    overlayShown = false;
    lastEventIdx = 0;
    acc = 0;
    $('overlay').classList.add('hidden');
    $('banner').textContent = lvl.def.brief;
    $('level-select').value = levelId;
    updateStaticHud();
    render();
  }
  function updateStaticHud() {
    $('subline').textContent = lvl.def.subtitle + ' — ' + lvl.def.brief;
  }

  const select = $('level-select');
  for (const def of Horror.LEVELS) {
    const opt = document.createElement('option');
    opt.value = def.id;
    opt.textContent = def.name;
    select.appendChild(opt);
  }
  select.addEventListener('change', () => newGame(select.value));

  // ------------------------------------------------------------------ input
  function canvasPos(ev) {
    const r = canvas.getBoundingClientRect();
    return { x: ((ev.clientX - r.left) / r.width) * canvas.width, y: ((ev.clientY - r.top) / r.height) * canvas.height };
  }
  function aimAngleAt(pt) {
    return Math.atan2(pt.y - st.player.y * TS, pt.x - st.player.x * TS);
  }
  window.addEventListener('keydown', (ev) => {
    initAudio();
    if (ev.code === 'Tab') { ev.preventDefault(); toggleCones(); return; }
    if (ev.code === 'Space') { ev.preventDefault(); if (!ev.repeat) pendingThrow = { angle: st ? st.player.facing : 0 }; return; }
    keys[ev.code] = true;
    if (ev.repeat) return;
    if (ev.code === 'KeyF') desiredLight = !desiredLight;
    if (ev.code === 'KeyR') newGame(lvl.id);
    if (ev.code === 'KeyP' && mode === 'live') paused = !paused;
    if (ev.code === 'KeyM') toggleSound();
    const digit = parseInt(ev.key, 10);
    if (digit >= 1 && digit <= Horror.LEVELS.length) newGame(Horror.LEVELS[digit - 1].id);
  });
  window.addEventListener('keyup', (ev) => { keys[ev.code] = false; });
  canvas.addEventListener('pointermove', (ev) => {
    const pt = canvasPos(ev);
    if (ev.pointerType === 'mouse') { mouse.x = pt.x; mouse.y = pt.y; mouse.moved = true; mouse.inside = true; }
    else if (touchStick.id === ev.pointerId) { touchStick.x = pt.x; touchStick.y = pt.y; }
  });
  canvas.addEventListener('pointerdown', (ev) => {
    initAudio();
    const pt = canvasPos(ev);
    if (ev.pointerType === 'mouse') {
      mouse.x = pt.x; mouse.y = pt.y; mouse.moved = true;
      if (ev.button === 0) pendingThrow = { angle: aimAngleAt(pt) };
    } else {
      if (pt.x < canvas.width / 2 && touchStick.id === null) {
        touchStick.id = ev.pointerId; touchStick.ox = pt.x; touchStick.oy = pt.y; touchStick.x = pt.x; touchStick.y = pt.y;
        canvas.setPointerCapture(ev.pointerId);
      } else {
        pendingThrow = { angle: aimAngleAt(pt) };
      }
    }
  });
  const endPointer = (ev) => { if (ev.pointerId === touchStick.id) touchStick.id = null; };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('pointerleave', () => { mouse.inside = false; });

  function inputForTick() {
    let mx = 0; let my = 0;
    if (keys.KeyA || keys.ArrowLeft) mx -= 1;
    if (keys.KeyD || keys.ArrowRight) mx += 1;
    if (keys.KeyW || keys.ArrowUp) my -= 1;
    if (keys.KeyS || keys.ArrowDown) my += 1;
    if (touchStick.id !== null) {
      const dx = touchStick.x - touchStick.ox; const dy = touchStick.y - touchStick.oy;
      const d = Math.hypot(dx, dy);
      if (d > 6) { const m = Math.min(1, d / 42); mx = (dx / d) * m; my = (dy / d) * m; }
    }
    const input = {
      mx, my,
      run: !!(keys.ShiftLeft || keys.ShiftRight),
      crouch: !!(keys.KeyC || keys.ControlLeft),
      light: desiredLight,
    };
    if (mode === 'attract') { /* frozen: input unused */ }
    if (mouse.moved && mouse.inside) input.face = aimAngleAt(mouse);
    if (pendingThrow) {
      input.throw = true;
      input.throwAngle = pendingThrow.angle;
      input.face = pendingThrow.angle;
      pendingThrow = null;
    }
    return input;
  }

  // ------------------------------------------------------------------ buttons
  function toggleCones() {
    showCones = !showCones;
    $('cones').innerHTML = `Cones ${showCones ? '✓' : '✗'} <kbd>Tab</kbd>`;
  }
  $('cones').addEventListener('click', toggleCones);
  $('restart').addEventListener('click', () => newGame(lvl.id));
  $('overlay-again').addEventListener('click', () => newGame(lvl.id));
  function toggleSound() {
    soundOn = !soundOn;
    $('sound').textContent = soundOn ? 'Sound ✓' : 'Sound ✗';
    if (audioCtx) { if (soundOn) audioCtx.resume(); else audioCtx.suspend(); }
  }
  $('sound').addEventListener('click', () => { initAudio(); toggleSound(); });

  // ------------------------------------------------------------------ audio (procedural, no assets)
  let audioCtx = null;
  let masterGain = null;
  let nextBeatAt = 0;
  function initAudio() {
    if (audioCtx || !soundOn) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      audioCtx = new AC();
      masterGain = audioCtx.createGain();
      masterGain.gain.value = 0.5;
      masterGain.connect(audioCtx.destination);
      // room tone: two detuned lows + filtered noise loop
      const droneGain = audioCtx.createGain(); droneGain.gain.value = 0.016; droneGain.connect(masterGain);
      for (const f of [54, 57.5]) {
        const o = audioCtx.createOscillator(); o.type = 'sine'; o.frequency.value = f;
        o.connect(droneGain); o.start();
      }
      const noiseBuf = audioCtx.createBuffer(1, audioCtx.sampleRate * 2, audioCtx.sampleRate);
      const data = noiseBuf.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      const noise = audioCtx.createBufferSource(); noise.buffer = noiseBuf; noise.loop = true;
      const nf = audioCtx.createBiquadFilter(); nf.type = 'lowpass'; nf.frequency.value = 320;
      const ng = audioCtx.createGain(); ng.gain.value = 0.012;
      noise.connect(nf); nf.connect(ng); ng.connect(masterGain); noise.start();
      audioCtx._noiseBuf = noiseBuf;
    } catch (e) { audioCtx = null; }
  }
  function tone(freq0, freq1, dur, type, gain) {
    if (!audioCtx || !soundOn) return;
    try {
      const t = audioCtx.currentTime;
      const o = audioCtx.createOscillator(); o.type = type;
      o.frequency.setValueAtTime(freq0, t);
      o.frequency.exponentialRampToValueAtTime(Math.max(20, freq1), t + dur);
      const g = audioCtx.createGain();
      g.gain.setValueAtTime(gain, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(masterGain); o.start(t); o.stop(t + dur + 0.02);
    } catch (e) { /* silent */ }
  }
  function noiseBurst(dur, freq, type, gain) {
    if (!audioCtx || !soundOn || !audioCtx._noiseBuf) return;
    try {
      const t = audioCtx.currentTime;
      const src = audioCtx.createBufferSource(); src.buffer = audioCtx._noiseBuf;
      src.playbackRate.value = 0.7 + Math.random() * 0.6;
      const f = audioCtx.createBiquadFilter(); f.type = type; f.frequency.value = freq;
      const g = audioCtx.createGain();
      g.gain.setValueAtTime(gain, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(f); f.connect(g); g.connect(masterGain);
      src.start(t, Math.random()); src.stop(t + dur + 0.02);
    } catch (e) { /* silent */ }
  }
  function eventSound(ev) {
    if (!audioCtx || !soundOn) return;
    try {
      if (ev.kind === 'page') noiseBurst(0.22, 2800, 'highpass', 0.20);
      else if (ev.kind === 'key') { tone(880, 660, 0.12, 'square', 0.08); noiseBurst(0.08, 4000, 'highpass', 0.12); }
      else if (ev.kind === 'power') { tone(70, 38, 0.8, 'sine', 0.4); noiseBurst(0.5, 500, 'lowpass', 0.18); }
      else if (ev.kind === 'door') tone(110, 55, 0.35, 'sawtooth', 0.06);
      else if (ev.kind === 'battery') tone(1200, 900, 0.07, 'square', 0.07);
      else if (ev.kind === 'tonic') tone(300, 140, 0.25, 'sine', 0.12);
      else if (ev.kind === 'noise' && /stone/i.test(ev.text)) { noiseBurst(0.06, 3200, 'bandpass', 0.22); setTimeout(() => noiseBurst(0.05, 2400, 'bandpass', 0.14), 70); }
      else if (ev.kind === 'spot') { tone(1350, 320, 0.45, 'sawtooth', 0.10); tone(1420, 340, 0.45, 'square', 0.05); }
      else if (ev.kind === 'caught') { tone(90, 30, 1.2, 'sawtooth', 0.3); noiseBurst(0.9, 700, 'lowpass', 0.3); }
      else if (ev.kind === 'won') { tone(523, 523, 0.3, 'sine', 0.10); setTimeout(() => tone(784, 784, 0.5, 'sine', 0.10), 180); }
      else if (ev.kind === 'broken') tone(65, 30, 1.6, 'sine', 0.3);
    } catch (e) { /* silent */ }
  }
  function heartbeat() {
    if (!audioCtx || !soundOn || mode !== 'live' || !st || st.phase !== 'playing') return;
    const now = audioCtx.currentTime;
    if (now < nextBeatAt) return;
    let nearest = 99; let awake = false;
    for (const h of st.hunters) {
      if (h.state === 'dormant') continue;
      awake = true;
      nearest = Math.min(nearest, Math.hypot(h.x - st.player.x, h.y - st.player.y));
    }
    const fear = st.player.sanity < 35;
    if (!awake && !fear) { nextBeatAt = now + 0.5; return; }
    const danger = awake ? clamp01((10 - nearest) / 10) : 0.3;
    const inten = Math.max(danger, fear ? 0.45 : 0);
    const bpm = 52 + inten * 78;
    nextBeatAt = now + 60 / bpm;
    tone(58, 36, 0.16, 'sine', 0.10 + inten * 0.30);
    setTimeout(() => tone(52, 34, 0.12, 'sine', 0.06 + inten * 0.18), 170);
  }
  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

  // ------------------------------------------------------------------ drawing helpers
  function hash(x, y, s) { return Horror.hash2(x * 3 + (s || 0), y * 5 + 11); }
  function tilePx(x, y) { return { x: x * TS, y: y * TS }; }

  function drawFloorTile(x, y, ch, theme, siteIdx) {
    const px = x * TS; const py = y * TS;
    const h = hash(x, y, 1);
    ctx.fillStyle = h > 0.5 ? theme.floor : theme.floorAlt;
    ctx.fillRect(px, py, TS, TS);
    if (ch === 's') {
      ctx.fillStyle = 'rgba(8,8,10,0.45)';
      ctx.fillRect(px, py, TS, TS);
      ctx.fillStyle = 'rgba(0,0,0,0.5)';
      for (let i = 0; i < 4; i++) {
        const dx = hash(x, y, 20 + i) * TS; const dy = hash(x, y, 30 + i) * TS;
        ctx.fillRect(px + dx, py + dy, 2.5, 2.5);
      }
    }
    // tile seams
    ctx.strokeStyle = 'rgba(0,0,0,0.28)';
    ctx.lineWidth = 1;
    ctx.strokeRect(px + 0.5, py + 0.5, TS - 1, TS - 1);
    // cracks and stains
    if (h > 0.62) {
      ctx.strokeStyle = 'rgba(0,0,0,0.35)';
      ctx.beginPath();
      let cx = px + hash(x, y, 41) * TS; let cy = py + hash(x, y, 42) * TS;
      ctx.moveTo(cx, cy);
      for (let i = 0; i < 3; i++) { cx += (hash(x, y, 43 + i) - 0.5) * TS * 0.7; cy += (hash(x, y, 53 + i) - 0.5) * TS * 0.7; ctx.lineTo(cx, cy); }
      ctx.stroke();
    }
    if (siteIdx >= 1 && hash(x, y, 77) > 0.90) {
      ctx.fillStyle = 'rgba(80,10,10,0.5)';
      ctx.beginPath();
      ctx.ellipse(px + hash(x, y, 71) * TS, py + hash(x, y, 72) * TS, TS * 0.22 * (0.5 + hash(x, y, 73)), TS * 0.13, hash(x, y, 74) * 3, 0, 7);
      ctx.fill();
    }
    if (theme.carpet && hash(x, y, 91) > 0.55 && (x + y) % 2 === 0) {
      ctx.fillStyle = theme.carpet;
      ctx.globalAlpha = 0.35;
      ctx.fillRect(px + 2, py + 2, TS - 4, TS - 4);
      ctx.globalAlpha = 1;
    }
  }
  function drawWallTile(x, y, theme) {
    const px = x * TS; const py = y * TS;
    ctx.fillStyle = theme.wall;
    ctx.fillRect(px, py, TS, TS);
    ctx.fillStyle = 'rgba(255,255,255,0.045)';
    const off = (y % 2) * TS * 0.25;
    ctx.fillRect(px + off, py + TS * 0.3, TS, 1.5);
    ctx.fillRect(px - off + TS * 0.5, py + TS * 0.62, TS * 0.5, 1.5);
    if (Horror.tileAt(lvl, x, y + 1) !== '#') {
      ctx.fillStyle = theme.wallTop;
      ctx.fillRect(px, py, TS, Math.max(3, TS * 0.16));
      ctx.fillStyle = 'rgba(0,0,0,0.4)';
      ctx.fillRect(px, py + TS - 3, TS, 3);
    }
  }
  function drawCrate(x, y) {
    const px = x * TS; const py = y * TS;
    const inset = TS * 0.08;
    ctx.fillStyle = lvl.id === 'archive' ? '#3a2a1c' : '#4d3a22';
    ctx.fillRect(px + inset, py + inset, TS - inset * 2, TS - inset * 2);
    if (lvl.id === 'archive') {
      const cols = ['#6b2737', '#274a6b', '#6b5a27', '#33513a', '#5d3a6b'];
      const n = 5;
      for (let i = 0; i < n; i++) {
        ctx.fillStyle = cols[Math.floor(hash(x, y, 100 + i) * cols.length)];
        ctx.fillRect(px + inset + (TS - inset * 2) * (i / n) + 1, py + inset + 2, (TS - inset * 2) / n - 2, TS - inset * 2 - 4);
      }
    } else {
      ctx.strokeStyle = '#241708'; ctx.lineWidth = Math.max(2, TS * 0.07);
      ctx.strokeRect(px + inset + 2, py + inset + 2, TS - inset * 2 - 4, TS - inset * 2 - 4);
      ctx.beginPath();
      ctx.moveTo(px + inset + 2, py + inset + 2); ctx.lineTo(px + TS - inset - 2, py + TS - inset - 2);
      ctx.moveTo(px + TS - inset - 2, py + inset + 2); ctx.lineTo(px + inset + 2, py + TS - inset - 2);
      ctx.stroke();
    }
  }
  function drawLocker(x, y) {
    const px = x * TS; const py = y * TS;
    const w = TS * 0.72; const hgt = TS * 0.9;
    const ox = px + (TS - w) / 2; const oy = py + (TS - hgt) / 2;
    const occupied = Math.floor(st.player.x) === x && Math.floor(st.player.y) === y;
    ctx.fillStyle = '#20262b';
    ctx.fillRect(ox, oy, w, hgt);
    ctx.fillStyle = '#39424a';
    ctx.fillRect(ox + (occupied ? 3 : 0), oy, w - 3, hgt * 0.92);
    ctx.fillStyle = '#12171b';
    for (let i = 0; i < 3; i++) ctx.fillRect(ox + w * 0.18 + (occupied ? 3 : 0), oy + hgt * (0.16 + i * 0.11), w * 0.64, Math.max(2, TS * 0.05));
    ctx.fillStyle = '#0c0f12';
    ctx.fillRect(ox + w * 0.72 + (occupied ? 3 : 0), oy + hgt * 0.55, w * 0.1, hgt * 0.16);
    ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 1;
    ctx.strokeRect(ox + 0.5, oy + 0.5, w - 1, hgt - 1);
    if (occupied) {
      ctx.fillStyle = 'rgba(255,230,160,0.85)';
      ctx.fillRect(ox + w * 0.72 + 3, oy + hgt * 0.55, 2, hgt * 0.16);
    }
  }
  function drawDoor(x, y, ch) {
    const px = x * TS; const py = y * TS;
    const opened = !!st.doorsOpened[x + ',' + y];
    if (opened) {
      ctx.fillStyle = '#070605';
      ctx.fillRect(px, py, TS, TS);
      ctx.fillStyle = ch === 'D' ? '#4d3a22' : '#39424a';
      ctx.fillRect(px, py, TS * 0.16, TS);
      return;
    }
    if (ch === 'D') {
      ctx.fillStyle = '#4d3a22'; ctx.fillRect(px + 1, py + 1, TS - 2, TS - 2);
      ctx.fillStyle = '#6e5836';
      for (let i = 0; i < 3; i++) ctx.fillRect(px + TS * (0.22 + i * 0.28), py + 2, TS * 0.1, TS - 4);
      ctx.fillStyle = '#1c1c1e';
      ctx.fillRect(px + 1, py + TS * 0.3, TS - 2, TS * 0.08);
      ctx.fillRect(px + 1, py + TS * 0.62, TS - 2, TS * 0.08);
      ctx.fillStyle = st.hasKey ? '#fbbf24' : '#57534e';
      ctx.beginPath(); ctx.arc(px + TS * 0.68, py + TS * 0.5, Math.max(2.5, TS * 0.09), 0, 7); ctx.fill();
    } else {
      ctx.fillStyle = '#2b3238'; ctx.fillRect(px + 1, py + 1, TS - 2, TS - 2);
      ctx.fillStyle = '#46505a';
      for (let i = 0; i < 4; i++) ctx.fillRect(px + 2, py + TS * (0.14 + i * 0.2), TS - 4, TS * 0.09);
      ctx.fillStyle = st.powerRestored ? '#22c55e' : '#dc2626';
      ctx.beginPath(); ctx.arc(px + TS * 0.5, py + TS * 0.12, Math.max(2, TS * 0.07), 0, 7); ctx.fill();
    }
  }
  function drawLamp(lamp) {
    const px = lamp.x * TS; const py = lamp.y * TS;
    ctx.fillStyle = '#111';
    ctx.fillRect(px + TS * 0.3, py + TS * 0.18, TS * 0.4, TS * 0.2);
    ctx.fillStyle = st.powerRestored ? '#fde68a' : '#3f3f46';
    ctx.beginPath(); ctx.arc(px + TS / 2, py + TS * 0.42, Math.max(2, TS * 0.09), 0, 7); ctx.fill();
  }
  function drawPickup(pk) {
    const px = pk.x * TS; const py = pk.y * TS;
    const cx = px + TS / 2; const cy = py + TS / 2;
    const lit = Horror.tileLightAt(lvl, st, pk.x, pk.y);
    const dPlayer = Math.hypot(pk.x + 0.5 - st.player.x, pk.y + 0.5 - st.player.y);
    let alpha = clamp01(lit * 1.5);
    if (dPlayer < 5) alpha = Math.max(alpha, 0.30 * (1 - dPlayer / 5) + 0.12);
    if (alpha <= 0.02) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    const pulse = 0.8 + 0.2 * Math.sin(st.t * 3 + pk.x * 1.7 + pk.y);
    if (pk.kind === 'page') {
      ctx.translate(cx, cy); ctx.rotate(hash(pk.x, pk.y, 5) * 1.2 - 0.6);
      const w = TS * 0.42 * pulse; const hgt = TS * 0.56 * pulse;
      ctx.fillStyle = '#e8ddc9'; ctx.fillRect(-w / 2, -hgt / 2, w, hgt);
      ctx.strokeStyle = 'rgba(80,60,30,0.8)'; ctx.lineWidth = 1;
      for (let i = 0; i < 4; i++) { ctx.beginPath(); ctx.moveTo(-w / 2 + 3, -hgt / 2 + 5 + i * hgt * 0.18); ctx.lineTo(w / 2 - 3, -hgt / 2 + 5 + i * hgt * 0.18); ctx.stroke(); }
      ctx.fillStyle = 'rgba(220,38,38,0.75)';
      ctx.fillRect(-w / 2 + 2, hgt / 2 - 5, w - 4, 2.5);
    } else if (pk.kind === 'key') {
      ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = Math.max(2, TS * 0.09);
      ctx.beginPath(); ctx.arc(cx - TS * 0.1, cy, TS * 0.14 * pulse, 0, 7); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx + TS * 0.02, cy); ctx.lineTo(cx + TS * 0.3, cy + TS * 0.16); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx + TS * 0.22, cy + TS * 0.12); ctx.lineTo(cx + TS * 0.2, cy + TS * 0.22); ctx.stroke();
    } else if (pk.kind === 'battery') {
      ctx.fillStyle = '#166534'; ctx.fillRect(cx - TS * 0.13, cy - TS * 0.2 * pulse, TS * 0.26, TS * 0.4 * pulse);
      ctx.fillStyle = '#d9f99d'; ctx.fillRect(cx - TS * 0.13, cy - TS * 0.2 * pulse, TS * 0.26, TS * 0.1);
      ctx.fillStyle = '#71717a'; ctx.fillRect(cx - TS * 0.06, cy - TS * 0.26 * pulse, TS * 0.12, TS * 0.07);
    } else if (pk.kind === 'tonic') {
      ctx.fillStyle = '#e8ddc9'; ctx.fillRect(cx - TS * 0.05, cy - TS * 0.24, TS * 0.1, TS * 0.16);
      ctx.fillStyle = '#b91c1c';
      ctx.beginPath(); ctx.arc(cx, cy + TS * 0.05, TS * 0.17, 0, 7); ctx.fill();
      ctx.fillRect(cx - TS * 0.09, cy + TS * 0.1, TS * 0.18, TS * 0.14);
    } else if (pk.kind === 'stone') {
      ctx.fillStyle = '#a8a29e';
      ctx.beginPath(); ctx.arc(cx - 3, cy + 2, TS * 0.12, 0, 7); ctx.fill();
      ctx.beginPath(); ctx.arc(cx + TS * 0.14, cy - 2, TS * 0.1, 0, 7); ctx.fill();
      ctx.beginPath(); ctx.arc(cx + 1, cy - TS * 0.14, TS * 0.09, 0, 7); ctx.fill();
    } else if (pk.kind === 'power') {
      ctx.fillStyle = '#27272a'; ctx.fillRect(cx - TS * 0.26, cy - TS * 0.1, TS * 0.52, TS * 0.36);
      ctx.strokeStyle = '#71717a'; ctx.lineWidth = 1.5; ctx.strokeRect(cx - TS * 0.26, cy - TS * 0.1, TS * 0.52, TS * 0.36);
      ctx.strokeStyle = '#d4d4d8'; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.moveTo(cx, cy + TS * 0.12); ctx.lineTo(cx + (st.powerRestored ? TS * 0.16 : -TS * 0.16), cy - TS * 0.24); ctx.stroke();
      ctx.fillStyle = st.powerRestored ? '#22c55e' : '#dc2626';
      ctx.beginPath(); ctx.arc(cx + TS * 0.16, cy - TS * 0.02, 2.5, 0, 7); ctx.fill();
    }
    ctx.restore();
  }
  function drawExitTile() {
    const e = lvl.exit;
    const px = e.x * TS; const py = e.y * TS;
    const ready = Horror.exitReady(lvl, st);
    ctx.fillStyle = ready ? '#14532d' : '#450a0a';
    ctx.fillRect(px + 1, py + 1, TS - 2, TS - 2);
    ctx.fillStyle = '#111';
    ctx.fillRect(px + TS * 0.18, py + TS * 0.22, TS * 0.64, TS * 0.56);
    ctx.fillStyle = ready ? '#4ade80' : '#f87171';
    ctx.font = `bold ${Math.max(8, TS * 0.3)}px ui-monospace, monospace`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('EXIT', px + TS / 2, py + TS * 0.5);
    if (ready) {
      ctx.fillStyle = `rgba(74,222,128,${0.25 + 0.15 * Math.sin(st.t * 4)})`;
      ctx.fillRect(px + 1, py + 1, TS - 2, TS - 2);
    }
  }
  function drawFigure(x, y, facing, kind, opts) {
    const o = opts || {};
    const px = x * TS; const py = y * TS;
    const s = TS * (o.scale || 0.42);
    ctx.save();
    ctx.translate(px, py);
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.beginPath(); ctx.ellipse(0, s * 0.55, s * 0.62, s * 0.3, 0, 0, 7); ctx.fill();
    ctx.rotate(facing);
    const crouch = o.crouch ? 0.78 : 1;
    ctx.scale(1, crouch);
    // body: a tapered robe/coat along facing (+x is forward)
    ctx.fillStyle = o.body;
    ctx.beginPath();
    ctx.moveTo(s * 0.55, 0);
    ctx.lineTo(-s * 0.5, -s * 0.72);
    ctx.lineTo(-s * 0.72, 0);
    ctx.lineTo(-s * 0.5, s * 0.72);
    ctx.closePath(); ctx.fill();
    // head
    ctx.fillStyle = o.head;
    ctx.beginPath(); ctx.arc(s * 0.18, 0, s * 0.34, 0, 7); ctx.fill();
    if (kind === 'moth' || kind === 'sister') {
      ctx.fillStyle = kind === 'moth' ? '#292524' : '#1c1917';
      ctx.beginPath(); ctx.arc(s * 0.02, 0, s * 0.37, Math.PI * 0.45, Math.PI * 1.55); ctx.fill();
    }
    if (kind === 'orderly') {
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(s * 0.02, -s * 0.3, s * 0.42, s * 0.16);
      ctx.fillRect(s * 0.02, s * 0.14, s * 0.42, s * 0.16);
    }
    if (kind === 'librarian' || kind === 'warden') {
      ctx.fillStyle = 'rgba(220,38,38,0.9)';
      ctx.beginPath(); ctx.arc(s * 0.38, -s * 0.13, s * 0.07, 0, 7); ctx.fill();
      ctx.beginPath(); ctx.arc(s * 0.38, s * 0.13, s * 0.07, 0, 7); ctx.fill();
    }
    if (kind === 'player') {
      ctx.strokeStyle = '#d6c9a8'; ctx.lineWidth = Math.max(2, s * 0.14);
      ctx.beginPath(); ctx.moveTo(s * 0.3, s * 0.3); ctx.lineTo(s * 0.85, s * 0.42); ctx.stroke();
      if (o.lightOn) {
        ctx.fillStyle = '#fef3c7';
        ctx.beginPath(); ctx.arc(s * 0.92, s * 0.43, Math.max(2, s * 0.14), 0, 7); ctx.fill();
      }
    }
    ctx.restore();
  }
  const HUNTER_LOOK = {
    moth: { body: '#cfc4ae', head: '#e7ddcb' },
    orderly: { body: '#3d4c63', head: '#d8bfa5' },
    librarian: { body: '#17151a', head: '#e5e0d5' },
    warden: { body: '#4a2320', head: '#cdb49c' },
    sister: { body: '#d8d2c4', head: '#e8e2d2' },
    penitent: { body: '#57534e', head: '#44403c' },
  };
  function drawHunterCone(h) {
    const range = h.range + (st.player.lightOn && st.player.battery > 0 ? 1.2 : 0);
    const steps = 26;
    ctx.beginPath();
    ctx.moveTo(h.x * TS, h.y * TS);
    for (let i = 0; i <= steps; i++) {
      const a = h.facing - h.fov / 2 + (h.fov * i) / steps;
      let d = range;
      for (let dd = 0.4; dd <= range; dd += 0.3) {
        const x = h.x + Math.cos(a) * dd; const y = h.y + Math.sin(a) * dd;
        if (Horror.sightBlocked(lvl, st, x, y)) { d = dd; break; }
      }
      ctx.lineTo((h.x + Math.cos(a) * d) * TS, (h.y + Math.sin(a) * d) * TS);
    }
    ctx.closePath();
    const col = h.state === 'hunt' ? 'rgba(220,38,38,0.20)' : (h.state === 'investigate' || h.state === 'search') ? 'rgba(249,115,22,0.15)' : 'rgba(251,191,36,0.09)';
    ctx.fillStyle = col;
    ctx.fill();
  }
  function drawHunter(h) {
    const lit = Horror.tileLightAt(lvl, st, h.x, h.y);
    const dPlayer = Math.sqrt((h.x - st.player.x) * (h.x - st.player.x) + (h.y - st.player.y) * (h.y - st.player.y));
    const look = HUNTER_LOOK[h.id] || { body: '#444', head: '#ccc' };
    const seenBody = lit > 0.14 || dPlayer < 3.2;
    if (seenBody) {
      ctx.save();
      ctx.globalAlpha = clamp01(Math.max(lit * 1.6, dPlayer < 3.2 ? 1 : 0));
      drawFigure(h.x, h.y, h.facing, h.id, { body: look.body, head: look.head, scale: h.id === 'warden' ? 0.58 : 0.52 });
      ctx.restore();
    }
    // eyes in the dark: the thing you actually watch for
    if (h.state !== 'dormant' && dPlayer < 11 && (!seenBody || h.state === 'hunt')) {
      const px = h.x * TS; const py = h.y * TS;
      const fx = Math.cos(h.facing); const fy = Math.sin(h.facing);
      const perpX = -fy; const perpY = fx;
      const ex = px + fx * TS * 0.22; const ey = py + fy * TS * 0.22;
      const col = h.state === 'hunt' ? '#ef4444' : (h.state === 'investigate' || h.state === 'search') ? '#fb923c' : '#fbbf24';
      ctx.fillStyle = col;
      ctx.shadowColor = col; ctx.shadowBlur = 10;
      for (const sgn of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(ex + perpX * TS * 0.11 * sgn, ey + perpY * TS * 0.11 * sgn, Math.max(2.2, TS * 0.07), 0, 7);
        ctx.fill();
      }
      ctx.shadowBlur = 0;
    }
    if (h.state === 'dormant' && dPlayer < 6) {
      ctx.fillStyle = 'rgba(216,203,184,0.75)';
      ctx.font = `${Math.max(10, TS * 0.4)}px Georgia, serif`;
      ctx.textAlign = 'center';
      ctx.fillText('Z', h.x * TS + TS * 0.3, h.y * TS - TS * 0.35 + Math.sin(st.t * 1.4 + h.phase || 0) * 2);
    }
    if (h.awareness > 0.04 && h.state !== 'dormant') {
      const px = h.x * TS; const py = h.y * TS - TS * 0.62;
      const w = TS * 0.8;
      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      ctx.fillRect(px - w / 2, py, w, 4);
      ctx.fillStyle = h.awareness >= 1 ? '#ef4444' : '#f59e0b';
      ctx.fillRect(px - w / 2, py, w * clamp01(h.awareness), 4);
    }
  }

  function render() {
    if (!st || !lvl) return;
    const theme = THEMES[lvl.id] || THEMES.cellar;
    const siteIdx = Horror.LEVEL_IDS.indexOf(lvl.id);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // floor + walls + fixtures
    for (let y = 0; y < lvl.h; y++) for (let x = 0; x < lvl.w; x++) {
      const ch = Horror.tileAt(lvl, x, y);
      if (ch === '#') drawWallTile(x, y, theme);
      else drawFloorTile(x, y, ch, theme, siteIdx);
    }
    drawExitTile();
    for (const lamp of lvl.lamps) drawLamp(lamp);
    for (let y = 0; y < lvl.h; y++) for (let x = 0; x < lvl.w; x++) {
      const ch = Horror.tileAt(lvl, x, y);
      if (ch === 'c') drawCrate(x, y);
      else if (ch === 'L') drawLocker(x, y);
      else if (ch === 'D' || ch === 'G') drawDoor(x, y, ch);
    }
    // powered lamps glow pools
    if (st.powerRestored) {
      for (const lamp of lvl.lamps) {
        const g = ctx.createRadialGradient((lamp.x + 0.5) * TS, (lamp.y + 0.5) * TS, 2, (lamp.x + 0.5) * TS, (lamp.y + 0.5) * TS, TS * 3);
        g.addColorStop(0, 'rgba(253,230,138,0.20)');
        g.addColorStop(1, 'rgba(253,230,138,0)');
        ctx.fillStyle = g;
        ctx.fillRect((lamp.x - 2.5) * TS, (lamp.y - 2.5) * TS, TS * 6, TS * 6);
      }
    }
    // hunter cones under the dark they reveal
    if (showCones) for (const h of st.hunters) if (h.state !== 'dormant') drawHunterCone(h);
    // darkness
    for (let y = 0; y < lvl.h; y++) for (let x = 0; x < lvl.w; x++) {
      const lit = Horror.tileLightAt(lvl, st, x, y);
      const a = Math.pow(1 - lit, 1.15) * 0.84;
      if (a > 0.03) {
        ctx.fillStyle = `rgba(2,2,6,${a.toFixed(3)})`;
        ctx.fillRect(x * TS, y * TS, TS, TS);
      }
    }
    // flashlight cone glow
    const p = st.player;
    if (p.lightOn && p.battery > 0) {
      const px = p.x * TS; const py = p.y * TS;
      const range = Horror.LIGHT_RANGE * TS;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const g = ctx.createRadialGradient(px, py, TS * 0.3, px, py, range);
      g.addColorStop(0, `rgba(255,214,140,${0.27 * st.flicker})`);
      g.addColorStop(0.55, `rgba(255,190,100,${0.11 * st.flicker})`);
      g.addColorStop(1, 'rgba(255,180,90,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.arc(px, py, range, p.facing - Horror.LIGHT_CONE, p.facing + Horror.LIGHT_CONE);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    // pickups (faint glints carry through the dark nearby)
    for (const pk of st.pickups) if (!pk.taken) drawPickup(pk);
    // noise rings
    for (const r of st.rings) {
      const frac = 1 - r.age / r.total;
      const col = (r.kind === 'run' || r.kind === 'bump' || r.kind === 'screech') ? '239,68,68' : (r.kind === 'door' || r.kind === 'power') ? '251,191,36' : '216,203,184';
      ctx.strokeStyle = `rgba(${col},${(0.38 * frac).toFixed(3)})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(r.x * TS, r.y * TS, r.r * TS, 0, 7); ctx.stroke();
    }
    // stones in flight
    for (const pr of st.projectiles) {
      ctx.fillStyle = '#d6d3d1';
      ctx.beginPath(); ctx.arc(pr.x * TS, pr.y * TS, Math.max(2, TS * 0.08), 0, 7); ctx.fill();
    }
    // hunters then player
    for (const h of st.hunters) drawHunter(h);
    const tremble = p.sanity < 40 ? Math.sin(st.t * 13) * (1 - p.sanity / 40) * TS * 0.03 : 0;
    drawFigure(p.x + tremble / TS, p.y, p.facing, 'player', {
      body: '#8a7126', head: '#d8bfa5', lightOn: p.lightOn && p.battery > 0, crouch: p.crouch, scale: 0.5,
    });
    // vignette + sanity squeeze
    const sane = clamp01(p.sanity / 100);
    const pulse = 0.5 + 0.5 * Math.sin(st.t * (2 + (1 - sane) * 5));
    const vigA = 0.30 + (1 - sane) * 0.30 * (0.7 + 0.3 * pulse);
    const vg = ctx.createRadialGradient(canvas.width / 2, canvas.height / 2, canvas.height * 0.42, canvas.width / 2, canvas.height / 2, canvas.width * 0.72);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, `rgba(0,0,0,${vigA.toFixed(3)})`);
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // grain (deterministic by tick, so frozen states still look like film)
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    const gSeed = Math.floor(st.tick / 3);
    for (let i = 0; i < 90; i++) {
      const gx = Horror.hash2(i * 7 + 1, gSeed) * canvas.width;
      const gy = Horror.hash2(i * 13 + 5, gSeed * 3) * canvas.height;
      ctx.fillRect(gx, gy, 1.6, 1.6);
    }
  }

  // ------------------------------------------------------------------ HUD
  function fmtTime(t) { return t.toFixed(1) + 's'; }
  function updateHud() {
    const p = st.player;
    const sanityPct = Math.round(p.sanity);
    $('sanity-fill').style.width = sanityPct + '%';
    $('sanity-text').textContent = p.sanity > 65 ? `steady · ${sanityPct}` : p.sanity > 35 ? `trembling · ${sanityPct}` : p.sanity > 15 ? `breaking · ${sanityPct}` : `gone · ${sanityPct}`;
    $('battery-fill').style.width = Math.round(p.battery) + '%';
    $('battery-text').textContent = p.battery <= 0 ? 'dead — find a battery' : !p.lightOn ? `off · ${Math.round(p.battery)}` : p.battery < 25 ? `dying · ${Math.round(p.battery)}` : `charged · ${Math.round(p.battery)}`;
    $('battery-fill').parentElement.classList.toggle('flicker', p.battery < 25 && p.battery > 0 && p.lightOn);
    const det = Horror.detection(st);
    const anyHunt = st.hunters.some((h) => h.state === 'hunt');
    $('detect-fill').style.width = Math.round(det * 100) + '%';
    $('detect-text').textContent = anyHunt ? 'HUNTED' : det > 0.7 ? 'they know' : det > 0.4 ? 'sensed' : det > 0.12 ? 'glimpsed' : 'unseen';
    $('stat-list').innerHTML =
      `<li><span>Time</span><b>${fmtTime(st.t)}</b></li>` +
      `<li><span>Pages</span><b>${st.pagesGot}/${st.pagesTotal}</b></li>` +
      `<li><span>Stones</span><b>${p.stones}</b></li>` +
      `<li><span>Score</span><b>${Horror.scoreOf(st)}</b></li>` +
      `<li><span>Seed</span><b>${st.seed}</b></li>`;
    const info = Horror.objectiveInfo(lvl, st);
    const objs = [];
    objs.push({ label: `Pages (${info.pagesGot}/${info.pagesTotal})`, done: info.pagesGot >= info.pagesTotal, next: info.next === 'pages' });
    if (info.needsPower) objs.push({ label: 'Restore the power', done: info.powerRestored, next: info.next === 'power' });
    if (info.needsKey || st.pickups.some((pk) => pk.kind === 'key')) objs.push({ label: 'Take the brass key', done: info.hasKey, next: info.next === 'key' });
    objs.push({ label: info.exitReady ? 'Reach the exit — now' : 'Reach the exit', done: st.phase === 'won', next: info.exitReady });
    $('kit-list').innerHTML = objs.map((o) =>
      `<div class="obj ${o.done ? 'done' : ''} ${o.next && !o.done ? 'next' : ''}"><span class="tick">${o.done ? '✓' : o.next ? '▸' : '·'}</span><span>${o.label}</span></div>`).join('');
    $('watch-list').innerHTML = st.hunters.map((h) =>
      `<li><div class="wrow"><span class="wname">${h.name}</span><span class="wstate ${h.state}">${STATE_LABEL[h.state] || h.state}</span></div>` +
      `<div class="wdesc">${h.desc}</div><div class="wbar"><div style="width:${Math.round(h.awareness * 100)}%"></div></div></li>`).join('');
    // the log is for the player, not the debugger: raw hunter transitions stay in out/
    const recent = st.events.filter((e) => e.kind !== 'hunter').slice(-5).reverse();
    $('log-list').innerHTML = recent.map((e, i) =>
      `<li class="${i === 0 ? 'latest' : ''}"><span class="lt">${e.t.toFixed(0)}s</span>${e.text}</li>`).join('');
    $('objective-line').textContent = info.exitReady
      ? 'The exit is open. Run.'
      : st.phase === 'playing' ? `Still missing: ${info.missing.join(', ') || 'nothing'}` : '';
    $('status-line').textContent = st.message || '';
    if (!overlayShown && st.phase !== 'playing' && mode === 'live') {
      overlayShown = true;
      const ov = $('overlay');
      if (st.phase === 'won') {
        $('overlay-title').textContent = 'Out';
        $('overlay-note').textContent = `You escaped ${lvl.def.name} in ${fmtTime(st.t)} with ${st.pagesGot}/${st.pagesTotal} pages and ${Math.round(p.sanity)} sanity left. Score ${Horror.scoreOf(st)}. The dark keeps the rest.`;
      } else if (st.phase === 'caught') {
        $('overlay-title').textContent = 'Taken';
        $('overlay-note').textContent = `${st.caughtBy} found you in ${lvl.def.name} after ${fmtTime(st.t)}. Score ${Horror.scoreOf(st)}.`;
      } else {
        $('overlay-title').textContent = 'Broken';
        $('overlay-note').textContent = `Your mind gave way in the dark after ${fmtTime(st.t)} — ${st.pagesGot}/${st.pagesTotal} pages. Score ${Horror.scoreOf(st)}.`;
      }
      ov.classList.remove('hidden');
    }
  }

  // ------------------------------------------------------------------ attract mode
  function startAttract(scenarioId) {
    const all = window.Scenarios && window.Scenarios.scenarios;
    const sc = all && all[scenarioId];
    if (!sc) { newGame(Horror.LEVELS[0].id); return; }
    lvl = Horror.parseLevel(sc.level);
    TS = Math.max(22, Math.floor(1008 / lvl.w));
    canvas.width = lvl.w * TS;
    canvas.height = lvl.h * TS;
    st = Horror.createState(sc.level, sc.seed);
    mode = 'attract';
    if (sc.plan) {
      for (const input of sc.plan) {
        if (st.t >= sc.freezeAt || st.phase !== 'playing') break;
        Horror.step(st, input);
      }
    } else {
      const ctrl = Pilot.createController();
      Pilot.driveTo(st, sc.freezeAt, ctrl);
    }
    frozen = true;
    paused = true;
    overlayShown = true;
    lastEventIdx = st.events.length;
    $('level-select').value = sc.level;
    $('banner').textContent = `${sc.title} — ${sc.note}`;
    updateStaticHud();
    render();
    updateHud();
  }

  // ------------------------------------------------------------------ main loop
  function loop(ts) {
    requestAnimationFrame(loop);
    const dtReal = Math.min(0.1, (ts - lastTs) / 1000 || 0);
    lastTs = ts;
    frame++;
    if (mode === 'live' && !paused && st && st.phase === 'playing') {
      acc += dtReal;
      let steps = 0;
      while (acc >= Horror.TICK && steps < 5) {
        Horror.step(st, inputForTick());
        acc -= Horror.TICK;
        steps++;
      }
      if (steps === 5) acc = 0;
    }
    // sounds for new events (live play only; attract is silent)
    if (mode === 'live' && st) {
      if (st.events.length < lastEventIdx) lastEventIdx = 0;
      for (let i = lastEventIdx; i < st.events.length; i++) eventSound(st.events[i]);
      lastEventIdx = st.events.length;
      heartbeat();
    }
    render();
    if (frame % 4 === 0 || mode === 'attract') updateHud();
  }

  // boot
  const params = new URLSearchParams(window.location.search);
  const scenarioId = params.get('scenario');
  if (params.get('autostart') === '1' && scenarioId) startAttract(scenarioId);
  else if (scenarioId) startAttract(scenarioId);
  else newGame(Horror.LEVELS[0].id);
  requestAnimationFrame(loop);
})();
