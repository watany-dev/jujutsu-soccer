'use strict';
/*
 * 呪術サッカー MVP
 * - 256x224 の低解像度キャンバスを拡大表示（ファミコン風）
 * - サッカーはAI同士（赤 vs 青）。プレイヤーは場外の呪術師を操作して青チームを妨害する
 */
(() => {
  // ================= 定数 =================
  const W = 256, H = 224;
  const P = { l: 24, r: 232, t: 24, b: 200 };   // ピッチ
  const CX = 128, CY = 112;
  const GOAL_HALF = 20;
  const GOAL_DEPTH = 10;
  const MATCH_FRAMES = 90 * 60;                   // 90秒
  const COST = { A: 15, B: 35, SP: 100 };
  const BIND_RANGE = 96;
  const ENERGY_REGEN = 0.12;                      // 1フレームあたり
  const SHOT_SPEED = 4.0;
  const STEP = 1000 / 60;

  // バランス調整用パラメータ
  const TUNE = {
    speed: [0.78, 1.0],    // [赤, 青] 青のほうが強い＝妨害しないと負ける
    shootRange: 80,        // この距離以内でシュートを狙う
    shootChance: 0.3,      // シュート圏内でボールに触れたときにシュートする確率
    shootError: 0.85,      // 1 = ゴール幅いっぱいまでばらつく
    gkReach: 44,           // GKが飛び出す距離
    gkSpeed: 1.5,          // GKの飛び出し速度倍率
    gkTrack: 0.8,          // GKがボールのY位置に寄る割合
  };

  const C = {
    out: '#005800', out2: '#004800', out3: '#006800',
    grass1: '#00a800', grass2: '#00b820',
    white: '#fcfcfc', black: '#000000', skin: '#fca044', net: '#bcbcbc',
    red: '#d82800', blue: '#0058f8', gkR: '#f8b800', gkB: '#00e8d8',
    shadow: '#007000', shadow2: '#003000',
    purple: '#9878f8', deep: '#4428bc', curse: '#f878f8', yellow: '#f8d878',
    chain: '#bcbcbc', paper: '#fce0a8', uniform: '#000088', gold: '#f8b800',
  };

  // ================= スプライト =================
  const BODY = [
    '..hhhh..',
    '.hhhhhh.',
    '.hhssss.',
    '..ssss..',
    '.cccccc.',
    'sccccccs',
    's.cccc.s',
    '..wwww..',
  ];
  const SPR_P = [
    BODY.concat(['..w..w..', '..s..s..', '.kk..kk.']),
    BODY.concat(['.w....w.', '.s....s.', 'kk....kk']),
  ];
  const SOR_BODY = [
    '..hhhh..',
    '.hhhhhh.',
    '.hhssss.',
    '..ssss..',
    '.uuuuuu.',
    'uuuyuuuu',
    'uuuyuuuu',
    'suuyuuus',
    '.uuuuuu.',
    '.uuuuuu.',
  ];
  const SOR_CAST = [
    '..hhhh..',
    '.hhhhhh.',
    '.hhssss.',
    '..ssss..',
    '.uuuuuuu',
    'uuuyuuus',
    'uuuyuuu.',
    'suuyuuu.',
    '.uuuuuu.',
    '.uuuuuu.',
  ];
  const SOR_LEGS = [['..u..u..', '.kk..kk.'], ['.u....u.', 'kk....kk']];
  const SOR_MAP = { h: C.black, s: C.skin, u: C.uniform, y: C.gold, k: C.black };
  const HAIRS = ['#000000', '#503000', '#000000', '#881400', '#503000'];

  // ================= ユーティリティ =================
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const rnd = (a, b) => a + Math.random() * (b - a);
  const dist = (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay);
  const dir = t => (t === 0 ? 1 : -1);          // 赤は右へ攻める
  const oppGoalX = t => (t === 0 ? P.r : P.l);

  const $ = id => document.getElementById(id);
  const cvs = $('screen');
  const ctx = cvs.getContext('2d');
  const msgEl = $('msg'), toastEl = $('toast');
  const titleEl = $('title'), resultEl = $('result');

  // ================= サウンド（矩形波ピコピコ） =================
  let AC = null, muted = false;
  function initAudio() {
    if (!AC) {
      try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { AC = null; }
    }
    if (AC && AC.state === 'suspended') AC.resume();
  }
  function tone(f0, f1, dur, type = 'square', vol = 0.06, delay = 0) {
    if (!AC || muted) return;
    const t = AC.currentTime + delay;
    const o = AC.createOscillator(), g = AC.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(AC.destination);
    o.start(t); o.stop(t + dur + 0.02);
  }
  function noise(dur, vol = 0.08, delay = 0) {
    if (!AC || muted) return;
    const t = AC.currentTime + delay;
    const len = Math.floor(AC.sampleRate * dur);
    const buf = AC.createBuffer(1, len, AC.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = AC.createBufferSource(), g = AC.createGain();
    src.buffer = buf;
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(g).connect(AC.destination);
    src.start(t);
  }
  const SFX = {
    kick: () => tone(180, 90, 0.04, 'square', 0.03),
    shoot: () => { noise(0.08, 0.06); tone(400, 120, 0.1, 'square', 0.05); },
    shot: () => tone(900, 200, 0.18, 'sawtooth', 0.05),
    hit: () => { noise(0.12, 0.1); tone(150, 60, 0.12, 'square', 0.06); },
    bind: () => { tone(300, 300, 0.07, 'square', 0.05); tone(450, 450, 0.07, 'square', 0.05, 0.08); tone(600, 600, 0.14, 'square', 0.05, 0.16); },
    buzz: () => tone(110, 100, 0.12, 'square', 0.05),
    lock: () => tone(1200, 1200, 0.04, 'square', 0.04),
    ready: () => tone(660, 1320, 0.2, 'square', 0.05),
    domain: () => { tone(800, 60, 1.0, 'sawtooth', 0.07); tone(200, 50, 1.2, 'square', 0.05, 0.1); noise(0.6, 0.05, 0.2); },
    goal: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, f, 0.12, 'square', 0.06, i * 0.1)),
    concede: () => [392, 330, 262].forEach((f, i) => tone(f, f * 0.98, 0.18, 'square', 0.06, i * 0.16)),
    whistle: () => { tone(2000, 2000, 0.12, 'square', 0.025); tone(2000, 2000, 0.3, 'square', 0.025, 0.18); },
    end: () => [0, 0.2, 0.4].forEach(d => tone(2000, 2000, 0.15, 'square', 0.025, d)),
  };

  // ================= 背景（一度だけ描画） =================
  const bg = document.createElement('canvas');
  bg.width = W; bg.height = H;
  (function buildBg() {
    const b = bg.getContext('2d');
    const rect = (x, y, w, h, c) => { b.fillStyle = c; b.fillRect(x, y, w, h); };
    rect(0, 0, W, H, C.out);
    let seed = 7;
    const r = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let i = 0; i < 700; i++) rect((r() * W) | 0, (r() * H) | 0, 1, 1, r() < 0.5 ? C.out2 : C.out3);

    for (let x = P.l, i = 0; x < P.r; x += 16, i++) rect(x, P.t, Math.min(16, P.r - x), P.b - P.t, i % 2 ? C.grass2 : C.grass1);

    const L = C.white;
    rect(P.l, P.t, P.r - P.l, 1, L); rect(P.l, P.b - 1, P.r - P.l, 1, L);
    rect(P.l, P.t, 1, P.b - P.t, L); rect(P.r - 1, P.t, 1, P.b - P.t, L);
    rect(CX, P.t, 1, P.b - P.t, L);
    for (let a = 0; a < Math.PI * 2; a += 0.02) rect(Math.round(CX + Math.cos(a) * 20), Math.round(CY + Math.sin(a) * 20), 1, 1, L);
    rect(CX - 1, CY - 1, 3, 3, L);

    const box = (xa, xb, ya, yb) => {
      const xs = Math.min(xa, xb), xe = Math.max(xa, xb);
      rect(xs, ya, xe - xs + 1, 1, L); rect(xs, yb, xe - xs + 1, 1, L);
      rect(xb, ya, 1, yb - ya + 1, L);
    };
    for (const side of [0, 1]) {
      const x0 = side === 0 ? P.l : P.r - 1, s = side === 0 ? 1 : -1;
      box(x0, x0 + s * 36, CY - 44, CY + 44);
      box(x0, x0 + s * 14, CY - 28, CY + 28);
      rect(x0 + s * 26, CY, 1, 1, L);
      // ゴールネット
      const gx0 = side === 0 ? P.l - GOAL_DEPTH : P.r;
      rect(gx0, CY - GOAL_HALF, GOAL_DEPTH, GOAL_HALF * 2, C.shadow2);
      for (let y = CY - GOAL_HALF; y < CY + GOAL_HALF; y++) {
        for (let x = gx0; x < gx0 + GOAL_DEPTH; x++) {
          if (((x + y) & 3) === 0 || ((x - y) & 3) === 0) rect(x, y, 1, 1, C.net);
        }
      }
      rect(gx0, CY - GOAL_HALF - 1, GOAL_DEPTH, 1, L);
      rect(gx0, CY + GOAL_HALF, GOAL_DEPTH, 1, L);
      rect(side === 0 ? gx0 : gx0 + GOAL_DEPTH - 1, CY - GOAL_HALF - 1, 1, GOAL_HALF * 2 + 2, L);
      const px = side === 0 ? P.l - 1 : P.r - 1;
      rect(px, CY - GOAL_HALF - 1, 2, 2, L);
      rect(px, CY + GOAL_HALF - 1, 2, 2, L);
    }
  })();

  // 領域展開用のディザパターン
  const domainPattern = (() => {
    const c = document.createElement('canvas');
    c.width = 2; c.height = 2;
    const g = c.getContext('2d');
    g.fillStyle = '#200040';
    g.fillRect(0, 0, 1, 1); g.fillRect(1, 1, 1, 1);
    return ctx.createPattern(c, 'repeat');
  })();

  // ================= ゲーム状態 =================
  const G = {
    state: 'title', demo: true, frame: 0, timer: 0,
    players: [], ball: { x: CX, y: CY, vx: 0, vy: 0, spin: 0 },
    score: [0, 0], time: MATCH_FRAMES, lastTouch: -1,
    sor: { x: CX, y: 218, face: 1, anim: 0, moving: false, cast: 0 },
    energy: 50, castCd: 0, lock: null, domain: 0, beam: null,
    shots: [], parts: [], msgT: 0, toastT: 0, youT: 0, fullNotified: false,
  };

  const input = { pdx: 0, pdy: 0, kdx: 0, kdy: 0, a: false, b: false, sp: false };

  function makeTeam(team) {
    const forms = [['GK', 0.03, 0.5], ['DF', 0.22, 0.3], ['DF', 0.22, 0.7], ['FW', 0.42, 0.35], ['FW', 0.42, 0.65]];
    return forms.map(([role, fx, fy], i) => {
      const bx = team === 0 ? P.l + fx * (P.r - P.l) : P.r - fx * (P.r - P.l);
      const by = P.t + fy * (P.b - P.t);
      return {
        team, role, bx, by, x: bx, y: by, vx: 0, vy: 0,
        face: dir(team), anim: 0, moving: false,
        stun: 0, stunType: '', kickCd: 0,
        speed: TUNE.speed[team],
        hair: HAIRS[(i + team * 2) % HAIRS.length],
      };
    });
  }

  function newMatch(demo) {
    G.demo = demo;
    G.players = [...makeTeam(0), ...makeTeam(1)];
    G.score = [0, 0];
    G.time = MATCH_FRAMES;
    G.energy = demo ? 0 : 50;
    G.lock = null; G.domain = 0; G.beam = null;
    G.shots = []; G.parts = [];
    G.sor.x = CX; G.sor.y = 218; G.sor.cast = 0;
    G.castCd = 0; G.fullNotified = false;
    input.a = input.b = input.sp = false;
    kickoff();
    if (demo) {
      G.state = 'title';
    } else {
      G.state = 'play';
      G.youT = 180;
      SFX.whistle();
      showMsg('KICK OFF', 'white', 60);
    }
    hudCache.reset();
  }

  function kickoff() {
    for (const p of G.players) {
      p.x = p.bx; p.y = p.by; p.vx = p.vy = 0;
      p.stun = 0; p.stunType = ''; p.kickCd = 20; p.moving = false; p.face = dir(p.team);
    }
    Object.assign(G.ball, { x: CX, y: CY, vx: 0, vy: 0 });
    G.shots.length = 0;
    G.domain = 0;
    G.lastTouch = -1;
  }

  // ================= 更新 =================
  function update() {
    G.frame++;
    if (G.msgT > 0 && --G.msgT === 0) msgEl.classList.add('hidden');
    if (G.toastT > 0 && --G.toastT === 0) toastEl.classList.add('hidden');
    if (G.beam && --G.beam.t <= 0) G.beam = null;
    updateParts();

    switch (G.state) {
      case 'title': stepWorld(true); break;
      case 'play': stepWorld(false); break;
      case 'goal': {
        if (!G.demo) updateSorcerer();
        const b = G.ball;
        b.x += b.vx; b.y += b.vy; b.vx *= 0.9; b.vy *= 0.9;
        b.x = clamp(b.x, P.l - GOAL_DEPTH + 1, P.r + GOAL_DEPTH - 2);
        if (--G.timer <= 0) {
          kickoff();
          G.state = G.demo ? 'title' : 'play';
          if (!G.demo) SFX.whistle();
        }
        break;
      }
      case 'cutin':
        if (--G.timer <= 0) G.state = 'play';
        break;
      case 'end':
        if (G.timer > 0) G.timer--;
        break;
    }
    updateHud();
  }

  function stepWorld(demo) {
    if (!demo) updateSorcerer();
    updatePlayers();
    separate();
    updateShots();
    updateBall();
    if (G.domain > 0) G.domain--;
    if (G.youT > 0) G.youT--;
    if (!demo && G.state === 'play') {
      G.energy = Math.min(100, G.energy + ENERGY_REGEN);
      if (G.energy >= 100 && !G.fullNotified) {
        G.fullNotified = true;
        showToast('呪力MAX！ SPで領域展開', 90);
        SFX.ready();
      }
      if (--G.time <= 0) endMatch();
    }
  }

  // ---------- サッカーAI ----------
  function updatePlayers() {
    const b = G.ball;
    const chasers = [null, null];
    for (const t of [0, 1]) {
      let best = null, bd = Infinity;
      for (const p of G.players) {
        if (p.team !== t || p.role === 'GK' || p.stun > 0) continue;
        const d = dist(p.x, p.y, b.x, b.y);
        if (d < bd) { bd = d; best = p; }
      }
      chasers[t] = best;
    }

    for (const p of G.players) {
      if (p.kickCd > 0) p.kickCd--;
      if (p.stun > 0) {
        p.stun--; p.moving = false; p.vx = p.vy = 0;
        if (p.stun === 0) p.stunType = '';
        continue;
      }
      const dr = dir(p.team);
      let tx, ty, spd = p.speed;

      if (p.role === 'GK') {
        const gx = (p.team === 0 ? P.l : P.r) + dr * 6;
        if (dist(b.x, b.y, gx, CY) < TUNE.gkReach) {
          tx = b.x; ty = b.y; spd *= TUNE.gkSpeed;
        } else {
          tx = gx;
          ty = clamp(CY + (b.y - CY) * TUNE.gkTrack, CY - GOAL_HALF + 2, CY + GOAL_HALF - 2);
        }
        tx = p.team === 0 ? clamp(tx, P.l + 2, P.l + 40) : clamp(tx, P.r - 40, P.r - 3);
      } else if (p === chasers[p.team]) {
        // ボールの「後ろ側」に回り込んで相手ゴール方向へ蹴る
        const a = Math.atan2(CY - b.y, oppGoalX(p.team) - b.x);
        tx = b.x - Math.cos(a) * 3;
        ty = b.y - Math.sin(a) * 3;
      } else {
        let shift = 0;
        if (G.lastTouch === p.team && p.role === 'FW') shift = 24 * dr;
        if (G.lastTouch !== p.team && p.role === 'DF') shift = -10 * dr;
        tx = clamp(p.bx + (b.x - CX) * 0.65 + shift, P.l + 8, P.r - 8);
        ty = clamp(p.by + (b.y - CY) * 0.35, P.t + 6, P.b - 4);
      }
      moveToward(p, tx, ty, spd);
      tryKick(p);
    }
  }

  function moveToward(p, tx, ty, s) {
    const dx = tx - p.x, dy = ty - p.y, d = Math.hypot(dx, dy);
    if (d < 0.8) { p.moving = false; p.vx = p.vy = 0; return; }
    const k = Math.min(s, d) / d;
    p.vx = dx * k; p.vy = dy * k;
    p.x += p.vx; p.y += p.vy;
    p.moving = true;
    if (Math.abs(dx) > 0.3) p.face = dx > 0 ? 1 : -1;
    p.anim++;
  }

  function tryKick(p) {
    if (p.kickCd > 0) return;
    const b = G.ball;
    if (dist(p.x, p.y - 1, b.x, b.y) > 5) return;
    const dr = dir(p.team), gx = oppGoalX(p.team);
    let tx, ty, spd, cd = 10, sound = SFX.kick;

    if (p.role === 'GK') {
      tx = CX + dr * 30; ty = rnd(P.t + 20, P.b - 20); spd = 3.2; cd = 40; sound = SFX.shoot;
    } else {
      const dg = dist(b.x, b.y, gx, CY);
      const r = Math.random();
      let mate = null;
      if (r > 0.82) {
        let best = 8;
        for (const m of G.players) {
          if (m === p || m.team !== p.team || m.role === 'GK' || m.stun > 0) continue;
          const fwd = (m.x - p.x) * dr;
          if (fwd > best) { best = fwd; mate = m; }
        }
      }
      if (dg < TUNE.shootRange && r < TUNE.shootChance) {
        tx = gx; ty = CY + rnd(-1, 1) * GOAL_HALF * TUNE.shootError; spd = rnd(3.3, 4.0); cd = 30; sound = SFX.shoot;
      } else if (mate) {
        tx = mate.x + dr * 6; ty = mate.y;
        spd = clamp(dist(b.x, b.y, tx, ty) * 0.05 + 1.0, 1.8, 3.2); cd = 25;
      } else {
        tx = b.x + dr * 20; ty = b.y + (CY - b.y) * 0.3 + rnd(-6, 6); spd = 1.5;
      }
    }
    const a = Math.atan2(ty - b.y, tx - b.x);
    b.vx = Math.cos(a) * spd; b.vy = Math.sin(a) * spd;
    p.kickCd = cd;
    G.lastTouch = p.team;
    if (!G.demo) sound();
  }

  function separate() {
    const ps = G.players;
    for (let i = 0; i < ps.length; i++) {
      for (let j = i + 1; j < ps.length; j++) {
        const a = ps[i], b = ps[j];
        const dx = b.x - a.x, dy = b.y - a.y, d2 = dx * dx + dy * dy;
        if (d2 < 36 && d2 > 0.0001) {
          const d = Math.sqrt(d2), push = (6 - d) * 0.25, nx = dx / d, ny = dy / d;
          if (a.stun <= 0) { a.x -= nx * push; a.y -= ny * push; }
          if (b.stun <= 0) { b.x += nx * push; b.y += ny * push; }
        }
      }
    }
    for (const p of ps) { p.x = clamp(p.x, P.l + 2, P.r - 3); p.y = clamp(p.y, P.t + 4, P.b - 1); }
  }

  function updateBall() {
    const b = G.ball;
    b.x += b.vx; b.y += b.vy;
    b.vx *= 0.965; b.vy *= 0.965;
    const sp = Math.hypot(b.vx, b.vy);
    if (sp < 0.03) b.vx = b.vy = 0;
    b.spin += sp;

    const inMouth = Math.abs(b.y - CY) < GOAL_HALF;
    if (b.y < P.t + 1) { b.y = P.t + 1; b.vy = Math.abs(b.vy) * 0.7; }
    if (b.y > P.b - 2) { b.y = P.b - 2; b.vy = -Math.abs(b.vy) * 0.7; }
    if (b.x < P.l + 1) {
      if (inMouth) { if (b.x < P.l - 2) goal(1); }
      else { b.x = P.l + 1; b.vx = Math.abs(b.vx) * 0.7; }
    }
    if (b.x > P.r - 2) {
      if (inMouth) { if (b.x > P.r + 1) goal(0); }
      else { b.x = P.r - 2; b.vx = -Math.abs(b.vx) * 0.7; }
    }
  }

  function goal(team) {
    if (G.state !== 'play' && G.state !== 'title') return;
    G.state = 'goal';
    G.timer = G.demo ? 60 : 150;
    G.ball.vx *= 0.3; G.ball.vy *= 0.3;
    G.shots.length = 0;
    if (G.demo) return;
    G.score[team]++;
    showMsg('GOAL!', team === 0 ? 'red' : 'blue', 120, team === 0 ? '赤チーム 得点！' : '青チーム 得点…');
    (team === 0 ? SFX.goal : SFX.concede)();
    burst(team === 0 ? P.r : P.l, CY, team === 0 ? C.red : C.blue, 30, 2);
  }

  function endMatch() {
    G.state = 'end';
    G.timer = 60;   // 連打で即リスタートしないように少し待つ
    const [r, b] = G.score;
    const resTitle = $('resTitle');
    resTitle.textContent = r > b ? '勝利！' : r < b ? '敗北…' : '引き分け';
    resTitle.className = r > b ? 'tR' : r < b ? 'tB' : '';
    $('resScore').innerHTML = `<span class="tR">赤</span> ${r} - ${b} <span class="tB">青</span>`;
    $('resText').textContent = r > b ? '呪術で試合を支配した！' : r < b ? '呪力が足りなかった…' : 'あと一歩、呪いが足りない';
    resultEl.classList.remove('hidden');
    msgEl.classList.add('hidden');
    SFX.end();
  }

  // ---------- 呪術師 ----------
  function updateSorcerer() {
    const s = G.sor;
    const dx = input.pdx || input.kdx, dy = input.pdy || input.kdy;
    if (dx || dy) {
      const l = Math.hypot(dx, dy);
      s.x += (dx / l) * 1.7; s.y += (dy / l) * 1.7;
      s.moving = true; s.anim++;
      if (dx) s.face = dx > 0 ? 1 : -1;
    } else {
      s.moving = false;
    }
    // 画面内かつピッチの外側だけを歩ける
    s.x = clamp(s.x, 5, W - 5); s.y = clamp(s.y, 12, H - 1);
    const il = P.l - 4, ir = P.r + 4, it = P.t - 1, ib = P.b + 12;
    if (s.x > il && s.x < ir && s.y > it && s.y < ib) {
      const pen = [s.x - il, ir - s.x, s.y - it, ib - s.y];
      const m = Math.min(...pen);
      if (m === pen[0]) s.x = il; else if (m === pen[1]) s.x = ir; else if (m === pen[2]) s.y = it; else s.y = ib;
    }
    if (s.cast > 0) s.cast--;
    if (G.castCd > 0) G.castCd--;

    const a = input.a, b = input.b, sp = input.sp;
    input.a = input.b = input.sp = false;
    if (G.state !== 'play') return;
    if (sp) castDomain(); else if (b) castBind(); else if (a) castShot();
  }

  function getTarget() {
    if (G.lock && G.players.includes(G.lock)) return G.lock;
    let best = null, bd = Infinity;
    for (const p of G.players) {
      if (p.team !== 1) continue;
      const d = dist(G.sor.x, G.sor.y, p.x, p.y) + (p.stun > 0 ? 1000 : 0);
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }

  function lowEnergy() {
    showToast('呪力が足りない', 40);
    SFX.buzz();
    const e = $('energyBox');
    e.classList.remove('shake'); void e.offsetWidth; e.classList.add('shake');
  }

  // A: 呪弾（まっすぐ飛ぶ弾。当たった青選手はスタン。赤はすり抜け、ボールには当たる）
  function castShot() {
    if (G.castCd > 0) return;
    if (G.energy < COST.A) return lowEnergy();
    const t = getTarget(); if (!t) return;
    const s = G.sor, sx = s.x, sy = s.y - 7;
    const tt = (dist(sx, sy, t.x, t.y - 5) / SHOT_SPEED) * 0.7;  // 軽い偏差撃ち
    const tx = t.x + t.vx * tt, ty = t.y - 5 + t.vy * tt;
    const a = Math.atan2(ty - sy, tx - sx);
    G.shots.push({ x: sx, y: sy, vx: Math.cos(a) * SHOT_SPEED, vy: Math.sin(a) * SHOT_SPEED, life: 150, trail: [] });
    G.energy -= COST.A; G.castCd = 14; s.cast = 14; s.face = tx >= sx ? 1 : -1;
    SFX.shot();
  }

  // B: 呪縛（射程内のねらった相手を約3秒拘束）
  function castBind() {
    if (G.castCd > 0) return;
    if (G.energy < COST.B) return lowEnergy();
    const t = getTarget(); if (!t) return;
    if (dist(G.sor.x, G.sor.y, t.x, t.y) > BIND_RANGE) { showToast('とどかない！ 近づけ', 50); SFX.buzz(); return; }
    t.stun = 200; t.stunType = 'bind'; t.vx = t.vy = 0;
    G.energy -= COST.B; G.castCd = 20; G.sor.cast = 20;
    G.beam = { x1: G.sor.x, y1: G.sor.y - 7, x2: t.x, y2: t.y - 6, t: 14 };
    burst(t.x, t.y - 6, C.paper, 10, 1);
    SFX.bind();
  }

  // SP: 領域展開（呪力MAXで青チーム全員を5秒停止）
  function castDomain() {
    if (G.energy < COST.SP) { showToast('呪力MAXで発動できる', 50); SFX.buzz(); return; }
    G.energy = 0; G.fullNotified = false; G.domain = 300;
    for (const p of G.players) {
      if (p.team !== 1) continue;
      p.stun = Math.max(p.stun, 300); p.stunType = 'domain'; p.vx = p.vy = 0;
    }
    G.state = 'cutin'; G.timer = 80;
    showMsg('領域展開', 'curse', 80, '青チーム 全員停止');
    SFX.domain();
    if (navigator.vibrate) navigator.vibrate(80);
  }

  function updateShots() {
    for (let i = G.shots.length - 1; i >= 0; i--) {
      const sh = G.shots[i];
      sh.trail.push(sh.x, sh.y);
      if (sh.trail.length > 10) sh.trail.splice(0, 2);
      sh.x += sh.vx; sh.y += sh.vy;
      let hit = false;
      if (--sh.life <= 0 || sh.x < -4 || sh.x > W + 4 || sh.y < -4 || sh.y > H + 4) {
        hit = true;
      } else {
        for (const p of G.players) {
          if (p.team !== 1 || p.stun > 0) continue;   // 味方（赤）はすり抜ける
          if (dist(sh.x, sh.y, p.x, p.y - 5) < 6) { stunHit(p, sh); hit = true; break; }
        }
        const b = G.ball;
        if (!hit && dist(sh.x, sh.y, b.x, b.y - 1) < 3) {
          // ボールに当てると弾き飛ばせる（シュートを逸らすのにも使える）
          b.vx = sh.vx * 1.2; b.vy = sh.vy * 1.2; G.lastTouch = -1;
          burst(sh.x, sh.y, C.curse, 8, 1.2); SFX.hit();
          hit = true;
        }
      }
      if (hit) G.shots.splice(i, 1);
    }
  }

  function stunHit(p, sh) {
    p.stun = 120; p.stunType = 'hit'; p.vx = p.vy = 0;
    p.x = clamp(p.x + sh.vx * 2, P.l + 2, P.r - 3);
    p.y = clamp(p.y + sh.vy * 2, P.t + 4, P.b - 1);
    const b = G.ball;
    if (dist(p.x, p.y, b.x, b.y) < 12) { b.vx = sh.vx * 0.8; b.vy = sh.vy * 0.8; G.lastTouch = -1; }
    burst(p.x, p.y - 6, C.curse, 12, 1.5);
    SFX.hit();
  }

  // ---------- パーティクル ----------
  function burst(x, y, c, n, sp) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, v = Math.random() * sp;
      G.parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: (20 + Math.random() * 20) | 0, c });
    }
  }
  function updateParts() {
    for (let i = G.parts.length - 1; i >= 0; i--) {
      const p = G.parts[i];
      p.x += p.vx; p.y += p.vy; p.vx *= 0.94; p.vy *= 0.94;
      if (--p.life <= 0) G.parts.splice(i, 1);
    }
  }

  // ================= 描画 =================
  function drawSprite(spr, x, y, map, flip, scale = 1) {
    const w = spr[0].length;
    for (let r = 0; r < spr.length; r++) {
      const row = spr[r];
      for (let c = 0; c < w; c++) {
        const ch = row[c];
        if (ch === '.') continue;
        ctx.fillStyle = map[ch];
        ctx.fillRect(x + (flip ? w - 1 - c : c) * scale, y + r * scale, scale, scale);
      }
    }
  }

  function teamMap(p) {
    let shirt = p.team === 0 ? (p.role === 'GK' ? C.gkR : C.red) : (p.role === 'GK' ? C.gkB : C.blue);
    if (p.stunType === 'domain' && p.stun > 0 && (G.frame >> 2) & 1) shirt = C.curse;
    return { h: p.hair, s: C.skin, c: shirt, w: C.white, k: C.black };
  }

  function drawPlayer(p) {
    const x = Math.round(p.x), y = Math.round(p.y);
    ctx.fillStyle = C.shadow; ctx.fillRect(x - 3, y + 1, 6, 1);
    const frame = p.moving && p.stun <= 0 ? (p.anim >> 3) & 1 : 0;
    const ox = p.stun > 100 && p.stunType === 'hit' ? ((G.frame >> 1) & 1 ? 1 : -1) : 0;
    drawSprite(SPR_P[frame], x - 4 + ox, y - 10, teamMap(p), p.face < 0);

    if (p.stun <= 0) return;
    if (p.stunType === 'hit') {
      const a = G.frame * 0.25;
      ctx.fillStyle = C.yellow;
      for (const k of [0, Math.PI]) ctx.fillRect(x + Math.round(Math.cos(a + k) * 4), y - 12 + Math.round(Math.sin(a + k)), 1, 1);
    } else if (p.stunType === 'bind') {
      ctx.fillStyle = C.chain;
      for (let i = -5; i <= 5; i++) {
        if ((i + 6 + (G.frame >> 2)) % 3 === 0) continue;
        ctx.fillRect(x + i, y - 6 + (i & 1), 1, 1);
        ctx.fillRect(x + i, y - 3 + ((i + 1) & 1), 1, 1);
      }
      if (p.stun > 40 || (G.frame >> 2) & 1) {
        ctx.fillStyle = C.paper; ctx.fillRect(x - 1, y - 17, 3, 5);
        ctx.fillStyle = C.red; ctx.fillRect(x, y - 16, 1, 3);
      }
    } else if (p.stunType === 'domain') {
      ctx.fillStyle = C.curse;
      const a = G.frame * 0.15;
      ctx.fillRect(x + Math.round(Math.cos(a) * 5), y - 5 + Math.round(Math.sin(a) * 3), 1, 1);
    }
  }

  function drawBall() {
    const b = G.ball, x = Math.round(b.x), y = Math.round(b.y);
    ctx.fillStyle = C.shadow; ctx.fillRect(x - 1, y + 1, 3, 1);
    ctx.fillStyle = C.white; ctx.fillRect(x - 1, y - 2, 3, 3);
    const s = Math.floor(b.spin / 3) % 4;
    const [ox, oy] = [[-1, -2], [1, -2], [1, 0], [-1, 0]][s];
    ctx.fillStyle = C.black; ctx.fillRect(x + ox, y + oy, 1, 1);
  }

  function drawSorcerer() {
    const s = G.sor, x = Math.round(s.x), y = Math.round(s.y);
    ctx.fillStyle = C.shadow2; ctx.fillRect(x - 3, y + 1, 6, 1);
    const body = s.cast > 0 ? SOR_CAST : SOR_BODY;
    const legs = SOR_LEGS[s.moving ? (s.anim >> 3) & 1 : 0];
    drawSprite(body.concat(legs), x - 4, y - 11, SOR_MAP, s.face < 0);
    // 呪力のオーラ
    const n = s.cast > 0 ? 6 : 3, r = s.cast > 0 ? 8 + (14 - s.cast) * 0.6 : 7;
    for (let i = 0; i < n; i++) {
      const a = G.frame * 0.08 + (i * Math.PI * 2) / n;
      ctx.fillStyle = i % 2 ? C.purple : C.curse;
      ctx.fillRect(x + Math.round(Math.cos(a) * r), y - 6 + Math.round(Math.sin(a) * r * 0.6), 1, 1);
    }
    if (G.youT > 0 && (G.frame >> 3) & 1) {
      ctx.fillStyle = C.yellow;
      ctx.fillRect(x - 2, y - 17, 5, 1); ctx.fillRect(x - 1, y - 16, 3, 1); ctx.fillRect(x, y - 15, 1, 1);
    }
  }

  function drawShots() {
    for (const sh of G.shots) {
      ctx.fillStyle = C.deep;
      for (let k = 0; k < sh.trail.length; k += 2) ctx.fillRect(Math.round(sh.trail[k]), Math.round(sh.trail[k + 1]), 1, 1);
      const x = Math.round(sh.x), y = Math.round(sh.y);
      ctx.fillStyle = C.curse; ctx.fillRect(x - 1, y - 1, 3, 3);
      ctx.fillStyle = (G.frame >> 1) & 1 ? C.white : C.purple; ctx.fillRect(x, y, 1, 1);
    }
  }

  function drawBeam() {
    const bm = G.beam, n = Math.ceil(dist(bm.x1, bm.y1, bm.x2, bm.y2) / 2);
    ctx.fillStyle = (G.frame >> 1) & 1 ? C.curse : C.purple;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      ctx.fillRect(Math.round(bm.x1 + (bm.x2 - bm.x1) * t), Math.round(bm.y1 + (bm.y2 - bm.y1) * t + Math.sin(i + G.frame) * 1.5), 1, 1);
    }
  }

  function drawParts() {
    for (const p of G.parts) { ctx.fillStyle = p.c; ctx.fillRect(Math.round(p.x), Math.round(p.y), 1, 1); }
  }

  function drawReticle() {
    const t = getTarget(); if (!t) return;
    const locked = G.lock === t;
    if (!locked && (G.frame >> 4) % 4 === 3) return;
    const inRange = dist(G.sor.x, G.sor.y, t.x, t.y) <= BIND_RANGE;
    const x = Math.round(t.x), y = Math.round(t.y) - 5, r = 7;
    ctx.fillStyle = inRange ? C.curse : C.net;
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const cx = x + sx * r, cy = y + sy * r;
      ctx.fillRect(sx < 0 ? cx : cx - 2, cy, 3, 1);
      ctx.fillRect(cx, sy < 0 ? cy : cy - 2, 1, 3);
    }
    if (locked) {
      ctx.fillStyle = C.yellow;
      ctx.fillRect(x - 1, y - r - 4, 3, 1); ctx.fillRect(x, y - r - 3, 1, 1);
    }
  }

  function drawDomainBg() {
    if (G.domain < 60 && (G.frame >> 2) & 1) return;   // 終わりかけは点滅
    ctx.fillStyle = domainPattern;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = C.curse;
    for (let i = 0; i < 6; i++) ctx.fillRect((Math.random() * W) | 0, (Math.random() * H) | 0, 1, 1);
  }

  function drawCutin() {
    ctx.fillStyle = C.black; ctx.fillRect(0, 64, W, 96);
    ctx.fillStyle = C.deep;
    for (let i = 0; i < 14; i++) ctx.fillRect((Math.random() * W) | 0, 66 + ((Math.random() * 92) | 0), 20 + ((Math.random() * 40) | 0), 1);
    ctx.fillStyle = C.curse; ctx.fillRect(0, 64, W, 2); ctx.fillRect(0, 158, W, 2);
    drawSprite(SOR_CAST.concat(SOR_LEGS[0]), 24, 68, SOR_MAP, false, 7);
  }

  function draw() {
    ctx.drawImage(bg, 0, 0);
    if (G.domain > 0 && G.state !== 'title') drawDomainBg();

    const ents = G.players.map(p => ({ y: p.y, f: () => drawPlayer(p) }));
    ents.push({ y: G.ball.y, f: drawBall });
    if (G.state !== 'title') ents.push({ y: G.sor.y, f: drawSorcerer });
    ents.sort((a, b) => a.y - b.y);
    for (const e of ents) e.f();

    drawShots();
    if (G.beam) drawBeam();
    drawParts();
    if (G.state === 'play' || G.state === 'goal') drawReticle();
    if (G.state === 'cutin') drawCutin();
  }

  // ================= HUD / メッセージ =================
  const hudEls = { sR: $('sR'), sB: $('sB'), time: $('time'), timeBox: $('timeBox'), eFill: $('eFill'), energyBox: $('energyBox'), btnA: $('btnA'), btnB: $('btnB'), btnSP: $('btnSP') };
  const hudCache = { v: {}, reset() { this.v = {}; } };
  function updateHud() {
    const v = hudCache.v;
    const sec = Math.ceil(G.time / 60);
    const e = Math.floor(G.energy);
    if (v.r !== G.score[0]) { v.r = G.score[0]; hudEls.sR.textContent = v.r; }
    if (v.b !== G.score[1]) { v.b = G.score[1]; hudEls.sB.textContent = v.b; }
    if (v.sec !== sec) { v.sec = sec; hudEls.time.textContent = sec; hudEls.timeBox.classList.toggle('hurry', sec <= 10); }
    if (v.e !== e) {
      v.e = e;
      hudEls.eFill.style.width = e + '%';
      hudEls.energyBox.classList.toggle('full', e >= 100);
      hudEls.btnA.classList.toggle('low', e < COST.A);
      hudEls.btnB.classList.toggle('low', e < COST.B);
      hudEls.btnSP.classList.toggle('low', e < COST.SP);
      hudEls.btnSP.classList.toggle('ready', e >= COST.SP);
    }
  }

  function showMsg(text, cls, frames, sub) {
    msgEl.className = cls;
    msgEl.textContent = text;
    if (sub) { const s = document.createElement('small'); s.textContent = sub; msgEl.appendChild(s); }
    G.msgT = frames;
  }
  function showToast(text, frames) {
    toastEl.textContent = text;
    toastEl.classList.remove('hidden');
    G.toastT = frames;
  }

  // ================= 入力 =================
  function startGame() {
    initAudio();
    titleEl.classList.add('hidden');
    resultEl.classList.add('hidden');
    newMatch(false);
  }

  function press(k) {
    initAudio();
    if (G.state === 'title') { if (k === 'A' || k === 'START') startGame(); return; }
    if (G.state === 'end') { if ((k === 'A' || k === 'START') && G.timer <= 0) startGame(); return; }
    if (k === 'A') input.a = true;
    else if (k === 'B') input.b = true;
    else if (k === 'SP') input.sp = true;
  }

  // 十字キー（タッチ位置から8方向）
  const dpad = $('dpad');
  let dpadId = null;
  const DIRS8 = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  function dpadSet(e) {
    const r = dpad.getBoundingClientRect();
    const x = e.clientX - (r.left + r.width / 2), y = e.clientY - (r.top + r.height / 2);
    if (Math.hypot(x, y) < r.width * 0.12) { input.pdx = input.pdy = 0; }
    else {
      const d = DIRS8[(Math.round(Math.atan2(y, x) / (Math.PI / 4)) + 8) % 8];
      input.pdx = d[0]; input.pdy = d[1];
    }
    dpad.dataset.x = input.pdx; dpad.dataset.y = input.pdy;
  }
  function dpadRelease(e) {
    if (e.pointerId !== dpadId) return;
    dpadId = null; input.pdx = input.pdy = 0;
    dpad.dataset.x = 0; dpad.dataset.y = 0;
  }
  dpad.addEventListener('pointerdown', e => {
    e.preventDefault(); initAudio();
    dpadId = e.pointerId;
    dpad.setPointerCapture(e.pointerId);
    dpadSet(e);
  });
  dpad.addEventListener('pointermove', e => { if (e.pointerId === dpadId) dpadSet(e); });
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(ev => dpad.addEventListener(ev, dpadRelease));

  function bindBtn(id, key) {
    const el = $(id);
    el.addEventListener('pointerdown', e => { e.preventDefault(); el.classList.add('pressed'); press(key); });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => el.addEventListener(ev, () => el.classList.remove('pressed')));
  }
  bindBtn('btnA', 'A');
  bindBtn('btnB', 'B');
  bindBtn('btnSP', 'SP');

  $('startBtn').addEventListener('click', startGame);
  titleEl.addEventListener('click', e => { if (e.target === titleEl) startGame(); });
  $('againBtn').addEventListener('click', () => { if (G.timer <= 0) startGame(); });

  const muteBtn = $('mute');
  muteBtn.addEventListener('click', () => { muted = !muted; muteBtn.classList.toggle('off', muted); initAudio(); });

  // 画面タップで青の選手をロックオン
  cvs.addEventListener('pointerdown', e => {
    initAudio();
    if (G.state !== 'play' && G.state !== 'goal') return;
    const r = cvs.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * W, y = ((e.clientY - r.top) / r.height) * H;
    let best = null, bd = 16;
    for (const p of G.players) {
      if (p.team !== 1) continue;
      const d = dist(x, y, p.x, p.y - 5);
      if (d < bd) { bd = d; best = p; }
    }
    if (best && best !== G.lock) { G.lock = best; SFX.lock(); showToast('ロックオン', 30); }
    else if (G.lock) { G.lock = null; showToast('ロック解除', 30); }
  });

  // キーボード
  const keys = {};
  const KEYDIR = { ArrowLeft: [-1, 0], KeyA: [-1, 0], ArrowRight: [1, 0], KeyD: [1, 0], ArrowUp: [0, -1], KeyW: [0, -1], ArrowDown: [0, 1], KeyS: [0, 1] };
  function recalcKeys() {
    let x = 0, y = 0;
    for (const k in keys) if (keys[k]) { x += KEYDIR[k][0]; y += KEYDIR[k][1]; }
    input.kdx = Math.sign(x); input.kdy = Math.sign(y);
  }
  window.addEventListener('keydown', e => {
    if (KEYDIR[e.code]) { keys[e.code] = true; recalcKeys(); e.preventDefault(); return; }
    if (e.repeat) return;
    if (e.code === 'KeyZ' || e.code === 'KeyJ') press('A');
    else if (e.code === 'KeyX' || e.code === 'KeyK') press('B');
    else if (e.code === 'KeyC' || e.code === 'KeyL' || e.code === 'Space') { press('SP'); e.preventDefault(); }
    else if (e.code === 'Enter') press('START');
  });
  window.addEventListener('keyup', e => { if (KEYDIR[e.code]) { keys[e.code] = false; recalcKeys(); } });
  function clearInput() {
    for (const k in keys) keys[k] = false;
    recalcKeys();
    input.pdx = input.pdy = 0;
  }
  window.addEventListener('blur', clearInput);
  document.addEventListener('visibilitychange', () => { if (document.hidden) clearInput(); });

  // iOS のスクロール・ズーム抑止
  document.addEventListener('touchmove', e => e.preventDefault(), { passive: false });
  document.addEventListener('gesturestart', e => e.preventDefault());
  document.addEventListener('dblclick', e => e.preventDefault());
  document.addEventListener('contextmenu', e => e.preventDefault());

  // ================= メインループ =================
  let last = performance.now(), acc = 0;
  function loop(now) {
    acc += Math.min(100, now - last);
    last = now;
    while (acc >= STEP) { update(); acc -= STEP; }
    draw();
    requestAnimationFrame(loop);
  }

  newMatch(true);
  requestAnimationFrame(loop);

  // デバッグ用
  window.__jsoccer = { G, update, newMatch, startGame, press, input, TUNE };
})();
