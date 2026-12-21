// Synthesized sound effects beyond the original editing stingers: interface cues, comic accents,
// ambience beds, game blips and stylised hits. Everything is plain math on a 48 kHz grid, so a
// seed always yields the same samples. These are designed sounds, not recordings: a project sample
// pack (<project>/00-音乐/采样包/<kind>.wav) replaces any of them with a real one.
const RATE = 48000;
const TAU = Math.PI * 2;
const { sin, exp, tanh, min, max, abs, floor, round, sqrt, PI } = Math;

export function rng(seed) {
  let state = Math.imul((seed >>> 0) ^ 0x517cc1b7, 0x27d4eb2d) || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

// State-variable filter for resonant sweeps.
export function makeSvf() {
  let low = 0, band = 0;
  return (x, freq, q = 1.4) => {
    const f = min(0.85, 2 * sin(PI * min(freq, RATE * 0.42) / RATE));
    const damp = 1 / max(0.55, q);
    low += f * band;
    const high = x - low - damp * band;
    band += f * high;
    return { low, band, high };
  };
}

const hz = midi => 440 * 2 ** ((midi - 69) / 12);
const gainL = pan => sqrt(.5 * (1 - pan));
const gainR = pan => sqrt(.5 * (1 + pan));
const at = seconds => round(seconds * RATE);
const noise = r => r() * 2 - 1;
// The caller fades the first 2 ms in. Sharp attacks start just after it so the transient survives.
const HEAD = .003;

// Plucked string as a sum of decaying, slightly stretched partials. Exact pitch at any frequency,
// which a delay-line string cannot give for the short periods of high notes.
export function pluckSample(frequency, t, bright = 1) {
  const top = min(12, floor(19000 / frequency));
  const p = TAU * frequency * t;
  let x = 0;
  for (let k = 1; k <= top; k++) {
    const fall = t * (1.5 + .42 * k / bright);
    if (fall > 6) break; // higher partials fade faster, so the rest are silent too
    x += sin(k * PI * .21) / k ** .9 * sin(k * p * (1 + .00012 * k * k)) * exp(-fall);
  }
  return x;
}

// Adds one voice into both channels from its own start time. `voice(tt)` returns the mono sample.
function add(ctx, start, length, pan, gain, voice) {
  const from = max(0, at(start)), to = min(ctx.n, from + at(length));
  const l = gain * gainL(pan), r = gain * gainR(pan);
  for (let i = from; i < to; i++) {
    const x = voice((i - from) / RATE);
    ctx.L[i] += x * l;
    ctx.R[i] += x * r;
  }
}

const bell = (f, decay, tt) =>
  (sin(TAU * f * tt) + .36 * sin(TAU * f * 2.76 * tt) * exp(-tt * decay * 1.8) + .2 * sin(TAU * f * 5.4 * tt) * exp(-tt * decay * 3))
  * exp(-tt * decay) * (1 - exp(-tt * 1800));
const square = p => sin(p) + sin(3 * p) / 3 + sin(5 * p) / 5 + sin(7 * p) / 7;

const render = {
  swish(ctx) {
    const a = rng(ctx.seed + 11), b = rng(ctx.seed + 12), fl = makeSvf(), fr = makeSvf();
    for (let i = 0; i < ctx.n; i++) {
      const u = i / max(1, ctx.n - 1), arc = sin(PI * u);
      const f = 900 + 5200 * arc ** 2.2, pan = (u - .5) * 1.1;
      const x = fl(noise(a), f, 1.8), y = fr(noise(b), f * 1.07, 1.8);
      ctx.L[i] = tanh(1.6 * (x.band + .3 * x.high)) * arc ** 2.4 * gainL(pan);
      ctx.R[i] = tanh(1.6 * (y.band + .3 * y.high)) * arc ** 2.4 * gainR(pan);
    }
  },

  reverse(ctx) {
    const a = rng(ctx.seed + 21), b = rng(ctx.seed + 22), fl = makeSvf(), fr = makeSvf();
    let phase = 0;
    for (let i = 0; i < ctx.n; i++) {
      const u = i / max(1, ctx.n - 1), t = i / RATE;
      const f = 2400 + 6800 * u;
      phase += TAU * (48 + 90 * u * u) / RATE;
      let metal = 0;
      for (const m of [3344, 4070, 5753, 8800]) metal += sin(TAU * m * t) >= 0 ? .1 : -.1;
      const x = fl(noise(a) + metal, f, 1.2), y = fr(noise(b) + metal, f * 1.05, 1.2);
      const env = u ** 3.2, suck = .3 * sin(phase) * u ** 2;
      ctx.L[i] = tanh(1.4 * (x.high * .8 + x.band * .5) + suck) * env;
      ctx.R[i] = tanh(1.4 * (y.high * .8 + y.band * .5) + suck) * env;
    }
  },

  glitch(ctx) {
    const r = rng(ctx.seed + 31), nz = rng(ctx.seed + 32);
    for (let i = 0, slice = 0; i < ctx.n; slice++) {
      const length = min(ctx.n - i, round(RATE * (.012 + .05 * r())));
      const mode = slice ? r() : .3 + .7 * r();
      const f = 180 * 2 ** (r() * 4.2), gain = .45 + .5 * r(), pan = r() * 1.2 - .6;
      const hold = 1 + floor(r() * 24);
      let held = 0;
      for (let j = 0; j < length; j++, i++) {
        const t = j / RATE;
        let x = 0;
        if (mode >= .22 && mode < .6) x = (sin(TAU * f * t) >= 0 ? .6 : -.6) + .3 * sin(TAU * f * 2.01 * t);
        else if (mode >= .6 && mode < .85) { if (j % hold === 0) held = noise(nz); x = held; }
        else if (mode >= .85) x = sin(TAU * f * t * (1 + 6 * j / length));
        const edge = min(1, j / 24, (length - 1 - j) / 24);
        ctx.L[i] = x * gain * edge * gainL(pan);
        ctx.R[i] = x * gain * edge * gainR(pan);
      }
    }
  },

  tape_stop(ctx) {
    const notes = [196, 246.94, 293.66, 392];
    let pl = 0, pr = 0, ll = 0, lr = 0;
    for (let i = 0; i < ctx.n; i++) {
      const u = i / max(1, ctx.n - 1), speed = (1 - u) ** 1.6;
      pl += speed / RATE;
      pr += speed * 1.004 / RATE;
      let x = 0, y = 0;
      for (const f of notes) { x += 2 * ((pl * f) % 1) - 1; y += 2 * ((pr * f) % 1) - 1; }
      const open = .04 + .5 * speed;
      ll += open * (x / 4 - ll);
      lr += open * (y / 4 - lr);
      const env = min(1, i / 200) * (1 - u ** 6);
      ctx.L[i] = tanh(1.8 * ll) * env * .8;
      ctx.R[i] = tanh(1.8 * lr) * env * .8;
    }
  },

  sub_drop(ctx) {
    const a = rng(ctx.seed + 51), b = rng(ctx.seed + 52), k = 1.4 / ctx.dur;
    let phase = 0;
    for (let i = 0; i < ctx.n; i++) {
      const t = i / RATE;
      phase += TAU * (34 + 150 * exp(-t * 5.2 * k)) / RATE;
      const env = (1 - exp(-t * 600)) * exp(-t * 2.6 * k);
      const x = (sin(phase) + .32 * sin(2 * phase) * exp(-t * 4) + .12 * sin(3 * phase) * exp(-t * 6)) * env;
      ctx.L[i] = tanh(1.5 * x + .25 * noise(a) * exp(-t * 160));
      ctx.R[i] = tanh(1.5 * x + .25 * noise(b) * exp(-t * 160));
    }
  },

  braam(ctx) {
    const notes = [[55, 1], [55.6, 1], [82.4, .7], [110.3, .6], [164.8, .35]];
    const pl = notes.map(() => 0), pr = notes.map((_, k) => .37 * k % 1);
    let l1 = 0, l2 = 0, r1 = 0, r2 = 0;
    for (let i = 0; i < ctx.n; i++) {
      const t = i / RATE;
      const attack = 1 - exp(-t * 38);
      const env = attack * min(1, (ctx.dur - t) / (ctx.dur * .45)) ** 1.5;
      const open = .015 + .16 * exp(-t * 1.6) + .05 * attack;
      const growl = 1 + .12 * sin(TAU * 27 * t);
      let x = 0, y = 0;
      for (let k = 0; k < notes.length; k++) {
        pl[k] = (pl[k] + notes[k][0] / RATE) % 1;
        pr[k] = (pr[k] + notes[k][0] * 1.0035 / RATE) % 1;
        x += (2 * pl[k] - 1) * notes[k][1];
        y += (2 * pr[k] - 1) * notes[k][1];
      }
      l1 += open * (x * growl / 3 - l1); l2 += open * (l1 - l2);
      r1 += open * (y * growl / 3 - r1); r2 += open * (r1 - r2);
      ctx.L[i] = tanh(2.6 * l2) * env * .85;
      ctx.R[i] = tanh(2.6 * r2) * env * .85;
    }
  },

  shimmer(ctx) {
    const r = rng(ctx.seed + 71), scale = [0, 2, 4, 7, 9];
    const count = max(5, min(16, round(ctx.dur * 10)));
    for (let k = 0; k < count; k++) {
      const start = ctx.dur * .62 * (k / count) ** 1.1 + r() * .02;
      const midi = 84 + scale[(k * 2) % 5] + 12 * ((k >> 1) % 2) + (k > count * .6 ? 12 : 0);
      add(ctx, start, ctx.dur, r() * 1.4 - .7, .32, tt => bell(hz(midi), 7, tt));
    }
  },

  clock(ctx) {
    const r = rng(ctx.seed + 81);
    for (let k = 0; k * .5 < ctx.dur - .03; k++) {
      const f = k % 2 ? 1900 : 2600;
      add(ctx, HEAD + k * .5, .06, k % 2 ? .08 : -.08, 1, tt =>
        (.6 * sin(TAU * f * tt) + .3 * sin(TAU * f * 1.53 * tt) + .5 * noise(r) * exp(-tt * 900)) * exp(-tt * 140)
        + .25 * sin(TAU * 320 * tt) * exp(-tt * 90));
    }
  },

  heartbeat(ctx) {
    const thump = (f, tt) => {
      const p = TAU * (f * tt + f * 1.2 * (1 - exp(-tt * 40)) / 40);
      return (sin(p) * exp(-tt * 17) + .45 * sin(2 * p) * exp(-tt * 24) + .2 * sin(3 * p) * exp(-tt * 32)) * (1 - exp(-tt * 700));
    };
    for (let k = 0; k * .8 < ctx.dur - .1; k++) {
      add(ctx, k * .8, .4, 0, 1.25, tt => thump(52, tt));
      add(ctx, k * .8 + .27, .4, 0, .9, tt => thump(62, tt));
    }
    for (let i = 0; i < ctx.n; i++) { ctx.L[i] = tanh(1.6 * ctx.L[i]) * .8; ctx.R[i] = tanh(1.6 * ctx.R[i]) * .8; }
  },

  ding(ctx) {
    const decay = 4.2 / ctx.dur;
    add(ctx, 0, ctx.dur, -.2, .5, tt => bell(1318.5, decay, tt));
    add(ctx, 0, ctx.dur, .2, .5, tt => bell(1319.6, decay, tt));
  },

  message(ctx) {
    const tone = (f, tt) => (sin(TAU * f * tt) + .3 * sin(TAU * 2 * f * tt) * exp(-tt * 10) + .1 * sin(TAU * 3 * f * tt) * exp(-tt * 20))
      * exp(-tt * 11) * (1 - exp(-tt * 1500));
    add(ctx, 0, ctx.dur, -.1, .6, tt => tone(880, tt));
    add(ctx, .11, ctx.dur, .1, .66, tt => tone(1174.66, tt));
  },

  success(ctx) {
    [72 + 12, 76 + 12, 79 + 12, 84 + 12].forEach((midi, k) =>
      add(ctx, k * .085, ctx.dur, (k - 1.5) * .22, .4, tt => bell(hz(midi), k === 3 ? 5 : 8, tt)));
  },

  error(ctx) {
    const k = ctx.dur / .5;
    for (const [from, to] of [[0, .15], [.21, .42]]) {
      const length = (to - from) * k;
      add(ctx, from * k, length, 0, .9, tt =>
        (square(TAU * 146.83 * tt) + square(TAU * 155.56 * tt)) * .5 * min(1, tt / .006, (length - tt) / .008));
    }
  },

  shutter(ctx) {
    const a = rng(ctx.seed + 141), b = rng(ctx.seed + 142), f1 = makeSvf(), f2 = makeSvf(), f3 = makeSvf();
    add(ctx, HEAD, .05, -.05, 1.1, tt => f1(noise(a), 3400, 2).band * exp(-tt * 380) + .5 * sin(TAU * 210 * tt) * exp(-tt * 70));
    add(ctx, .02, .065, 0, .06, () => f3(noise(a), 5200, 1.2).band);
    add(ctx, .085, .12, .05, 1, tt => f2(noise(b), 1900, 2).band * exp(-tt * 190) + .35 * sin(TAU * 150 * tt) * exp(-tt * 60));
  },

  typing(ctx) {
    const r = rng(ctx.seed + 151), nz = rng(ctx.seed + 152);
    for (let start = .02; start < ctx.dur - .06;) {
      const space = r() < .14, f = (950 + r() * 700) * (space ? .45 : 1), gain = .55 + .45 * r();
      add(ctx, start, .09, r() * .7 - .35, gain, tt => {
        const up = tt - .045;
        return .4 * sin(TAU * f * tt) * exp(-tt * (space ? 45 : 70)) + .2 * sin(TAU * f * 2.7 * tt) * exp(-tt * 110)
          + noise(nz) * (.55 * exp(-tt * 150) + (up > 0 ? .3 * exp(-up * 190) : 0));
      });
      start += .075 + .11 * r() + (r() < .12 ? .16 : 0);
    }
  },

  cash(ctx) {
    const a = rng(ctx.seed + 161), f1 = makeSvf();
    const clack = tt => f1(noise(a), 1500, 1.6).band * exp(-tt * 120) + .4 * sin(TAU * 320 * tt) * exp(-tt * 60);
    add(ctx, HEAD, .05, 0, .6, clack);
    add(ctx, .055, .04, 0, .4, clack);
    const ring = (detune, tt) => (sin(TAU * 2217.5 * detune * tt) + .5 * sin(TAU * 3322.4 * detune * tt) + .28 * sin(TAU * 4448 * detune * tt) * exp(-tt * 6))
      * exp(-tt * 5.5) * (1 + .2 * sin(TAU * 11 * tt)) * (1 - exp(-tt * 2500));
    add(ctx, .09, ctx.dur, -.25, .34, tt => ring(1, tt));
    add(ctx, .09, ctx.dur, .25, .34, tt => ring(1.0007, tt));
  },

  coin(ctx) {
    const decay = 7 * .5 / ctx.dur;
    add(ctx, 0, .075, 0, .9, tt => square(TAU * 987.77 * tt) * min(1, tt / .001, (.075 - tt) / .001));
    add(ctx, .075, ctx.dur, 0, .9, tt => square(TAU * 1318.5 * tt) * min(1, tt / .001) * exp(-tt * decay));
  },

  level_up(ctx) {
    const notes = [72, 76, 79, 84, 88, 91, 96];
    const voice = (f, tt) => .6 * (sin(TAU * f * tt) + sin(3 * TAU * f * tt) / 9 + sin(5 * TAU * f * tt) / 25) + .25 * square(TAU * f * tt);
    notes.forEach((midi, k) => {
      const last = k === notes.length - 1, length = last ? ctx.dur : .075;
      add(ctx, k * .065, length, (k - 3) * .12, .65, tt =>
        voice(hz(midi), tt) * min(1, tt / .002) * (last ? exp(-tt * 5) : min(1, (length - tt) / .01)));
    });
  },

  thunder(ctx) {
    const r = rng(ctx.seed + 191), a = rng(ctx.seed + 192), b = rng(ctx.seed + 193), k = 4.5 / ctx.dur;
    const bursts = [{ start: 0, gain: 1, length: 1.2 }];
    for (let j = 0, total = 4 + floor(r() * 3); j < total; j++) {
      bursts.push({ start: .15 + r() * ctx.dur * .45, gain: .35 + .5 * r(), length: .9 + r() * 1.3 });
    }
    let bl = 0, br = 0, ml = 0, mr = 0, hl = 0, hr = 0;
    for (let i = 0; i < ctx.n; i++) {
      const t = i / RATE, nl = noise(a), nr = noise(b);
      let env = 0, crack = 0;
      for (const burst of bursts) {
        const tt = t - burst.start;
        if (tt < 0) continue;
        env += burst.gain * exp(-tt * 3 / burst.length) * (1 - exp(-tt * 60));
        crack += burst.gain * exp(-tt * 22);
      }
      env *= exp(-t * 1.1 * k);
      bl += .012 * (nl - bl); br += .012 * (nr - br);
      ml += .05 * (nl - ml); mr += .05 * (nr - mr);
      hl += .3 * (nl - hl); hr += .3 * (nr - hr);
      ctx.L[i] = tanh(1.3 * ((bl * 9 + ml * 2.2) * env + (nl - hl) * .45 * crack));
      ctx.R[i] = tanh(1.3 * ((br * 9 + mr * 2.2) * env + (nr - hr) * .45 * crack));
    }
  },

  wind(ctx) {
    const a = rng(ctx.seed + 201), b = rng(ctx.seed + 202);
    const fl = makeSvf(), fr = makeSvf(), wl = makeSvf(), wr = makeSvf();
    const fade = min(.35, ctx.dur * .2);
    for (let i = 0; i < ctx.n; i++) {
      const t = i / RATE, nl = noise(a), nr = noise(b);
      const m1 = sin(TAU * .13 * t + 1.1), m2 = sin(TAU * .31 * t + 4), m3 = sin(TAU * .071 * t);
      const gust = .55 + .25 * m1 + .2 * m2 * m3;
      const f = 380 + 520 * gust + 90 * m2;
      const edge = min(1, t / fade, (ctx.dur - t) / fade);
      ctx.L[i] = tanh(.9 * (fl(nl, f, 3.2).band * (.35 + .75 * gust) + wl(nl, f * 2.9, 6).band * .18 * gust * gust)) * edge;
      ctx.R[i] = tanh(.9 * (fr(nr, f * 1.06, 3.2).band * (.35 + .75 * gust) + wr(nr, f * 3.1, 6).band * .18 * gust * gust)) * edge;
    }
  },

  drone(ctx) {
    const a = rng(ctx.seed + 211), b = rng(ctx.seed + 212), fl = makeSvf(), fr = makeSvf();
    // A1 with its octave and fifth, plus a faint minor second above for unease.
    const voices = [[55, .5, .07], [55.4, .4, .11], [110, .34, .09], [164.8, .2, .17], [116.54, .13, .05], [220.6, .1, .23], [330.4, .05, .13]];
    const fade = min(.8, ctx.dur * .25);
    for (let i = 0; i < ctx.n; i++) {
      const t = i / RATE;
      let x = 0, y = 0;
      for (let k = 0; k < voices.length; k++) {
        const [f, gain, rate] = voices[k];
        const level = gain * (.7 + .3 * sin(TAU * rate * t + k));
        x += level * sin(TAU * f * t);
        y += level * sin(TAU * (f + .3) * t + .5 * k);
      }
      const air = .5 + .5 * sin(TAU * .09 * t);
      const edge = min(1, t / fade, (ctx.dur - t) / fade);
      ctx.L[i] = tanh(1.4 * x + fl(noise(a), 1800, 1).band * .035 * air) * .7 * edge;
      ctx.R[i] = tanh(1.4 * y + fr(noise(b), 2000, 1).band * .035 * air) * .7 * edge;
    }
  },

  hum(ctx) {
    const r = rng(ctx.seed + 221), a = rng(ctx.seed + 222), fl = makeSvf();
    const harmonics = [[1, .5], [2, .35], [3, .42], [4, .16], [5, .25], [7, .12], [9, .08], [11, .05]];
    let dip = 1, sparkL = 0, sparkR = 0;
    for (let i = 0; i < ctx.n; i++) {
      const t = i / RATE, p = TAU * 50 * t;
      if (i % 2880 === 0) dip = r() < .06 ? .5 : 1;
      if (r() < 1 / 9000) { sparkL = r() - .5; sparkR = r() - .5; }
      sparkL *= .983; sparkR *= .983;
      let x = 0, y = 0;
      for (const [k, gain] of harmonics) { x += gain * sin(k * p); y += gain * sin(k * p + .2 * k); }
      const level = (.85 + .15 * sin(TAU * .9 * t)) * dip;
      const buzz = fl(noise(a), 2400, 1.5).band * .04;
      ctx.L[i] = (x * .45 * level + buzz + sparkL) * .8;
      ctx.R[i] = (y * .45 * level + buzz + sparkR) * .8;
    }
  },

  static(ctx) {
    const r = rng(ctx.seed + 231), a = rng(ctx.seed + 232), b = rng(ctx.seed + 233);
    let ll = 0, lr = 0, level = 1;
    for (let i = 0; i < ctx.n; i++) {
      const t = i / RATE, nl = noise(a), nr = noise(b);
      if (i % 1440 === 0) level = .6 + .4 * r();
      ll += .06 * (nl - ll); lr += .06 * (nr - lr);
      const flicker = (.8 + .2 * sin(TAU * 50 * t)) * level * .5;
      ctx.L[i] = (nl - ll) * flicker;
      ctx.R[i] = (nr - lr) * flicker;
    }
  },

  beep(ctx) {
    for (let i = 0; i < ctx.n; i++) {
      ctx.L[i] = ctx.R[i] = .5 * sin(TAU * 1000 * i / RATE) * min(1, i / 288, (ctx.n - 1 - i) / 288);
    }
  },

  alarm(ctx) {
    let phase = 0;
    for (let i = 0; i < ctx.n; i++) {
      const t = i / RATE, turn = (t / .28) % 1;
      phase += TAU * (floor(t / .28) % 2 ? 740 : 932) / RATE;
      const x = (sin(phase) + sin(3 * phase) / 3 + sin(5 * phase) / 5) * .68 * min(1, turn / .03, (1 - turn) / .03);
      ctx.L[i] = x;
      ctx.R[i] = x;
    }
  },

  phone_ring(ctx) {
    let phase = 0;
    for (let i = 0; i < ctx.n; i++) {
      const t = i / RATE, turn = t % 1.5;
      phase += TAU * (floor(t * 40) % 2 ? 1568 : 1245) / RATE;
      const on = min(1, turn / .008, (1 - turn) / .008);
      const x = on > 0 ? (sin(phase) + .3 * sin(2 * phase) + .15 * sin(3 * phase)) * .52 * on : 0;
      ctx.L[i] = x;
      ctx.R[i] = x;
    }
  },

  suspense_hit(ctx) {
    const a = rng(ctx.seed + 271), k = 2.2 / ctx.dur;
    const string = (f, tt) => {
      let x = 0;
      for (let h = 1; h <= 6; h++) x += sin(h * TAU * f * tt * (1 + .0004 * h * h)) / h ** 1.1 * exp(-tt * (1.3 + .5 * h) * k);
      return x * (1 - exp(-tt * 900));
    };
    let low = 0;
    for (const [f, gain] of [[73.42, 1], [36.71, .7], [155.56, .5], [220, .35], [415.3, .16]]) {
      add(ctx, 0, ctx.dur, -.3, gain * .3, tt => string(f, tt));
      add(ctx, 0, ctx.dur, .3, gain * .3, tt => string(f * 1.0015, tt));
    }
    add(ctx, 0, .6, 0, .6, tt => {
      low += .08 * (noise(a) - low);
      return sin(TAU * (45 * tt + 1.2 * (1 - exp(-tt * 30)))) * exp(-tt * 5) + low * 2.4 * exp(-tt * 80);
    });
    for (let i = 0; i < ctx.n; i++) { ctx.L[i] = tanh(1.5 * ctx.L[i]) * .8; ctx.R[i] = tanh(1.5 * ctx.R[i]) * .8; }
  },

  water_drop(ctx) {
    const drop = (scale, tt) => {
      const p = TAU * scale * (620 * tt + 1500 * (tt - (1 - exp(-tt * 55)) / 55));
      return (sin(p) + .18 * sin(2 * p)) * exp(-tt * 26) * (1 - exp(-tt * 1400));
    };
    add(ctx, 0, ctx.dur, -.15, .8, tt => drop(1, tt));
    add(ctx, .15, ctx.dur, .3, .32, tt => drop(1.25, tt));
    add(ctx, .27, ctx.dur, -.35, .14, tt => drop(1.5, tt));
  },

  boing(ctx) {
    const k = .7 / ctx.dur;
    let phase = 0;
    for (let i = 0; i < ctx.n; i++) {
      const t = i / RATE;
      phase += TAU * (260 + 150 * sin(TAU * (9 + 10 * exp(-t * 2.5)) * t) * exp(-t * 2.8) - 60 * t * k) / RATE;
      const x = (sin(phase) + .5 * sin(2 * phase) + .28 * sin(3 * phase) + .12 * sin(5 * phase))
        * exp(-t * 4.2 * k) * (1 - exp(-t * 900)) * .45;
      ctx.L[i] = x;
      ctx.R[i] = x;
    }
  },

  womp(ctx) {
    const k = ctx.dur / 1.6, notes = [233.08, 220, 207.65, 196];
    notes.forEach((f, j) => {
      const last = j === notes.length - 1, length = (last ? .58 : .32) * k;
      let phase = 0;
      add(ctx, j * .34 * k, length, 0, .55, tt => {
        const u = tt / length;
        phase += TAU * f * (last ? 1 - .08 * u * u + .012 * sin(TAU * 5.5 * tt) : 1) / RATE;
        const dark = 1 - (.25 + .75 * sin(PI * min(1, u)) ** .7);
        let x = 0;
        for (let h = 1; h <= 12; h++) x += sin(h * phase) / h * exp(-h * dark * .55);
        return x * min(1, tt / .025, (length - tt) / .05);
      });
    });
  },

  swell(ctx) {
    const a = rng(ctx.seed + 311), b = rng(ctx.seed + 312), fl = makeSvf(), fr = makeSvf();
    const notes = [146.83, 220, 293.66, 369.99, 440, 659.25];
    for (let i = 0; i < ctx.n; i++) {
      const t = i / RATE, u = i / max(1, ctx.n - 1);
      let x = 0, y = 0;
      for (let k = 0; k < notes.length; k++) {
        const p = TAU * notes[k] * t, enter = max(0, min(1, (u - .1 * k) / .4)) * (k > 3 ? .6 : 1);
        x += enter * (.5 * sin(.997 * p) + .5 * sin(1.003 * p + .3) + .2 * sin(2 * p));
        y += enter * (.5 * sin(.998 * p + 1) + .5 * sin(1.002 * p + .7) + .2 * sin(2 * p + .4));
      }
      const env = u ** 1.8 * min(1, (ctx.dur - t) / .12);
      ctx.L[i] = tanh(.5 * x + fl(noise(a), 6000, 1).band * .05 * u ** 3) * env * .8;
      ctx.R[i] = tanh(.5 * y + fr(noise(b), 6400, 1).band * .05 * u ** 3) * env * .8;
    }
  },

  click(ctx) {
    const a = rng(ctx.seed + 321);
    add(ctx, HEAD, ctx.dur, 0, 1.15, tt =>
      .7 * noise(a) * exp(-tt * 2200) + .6 * sin(TAU * 3100 * tt) * exp(-tt * 520) + .4 * sin(TAU * 1150 * tt) * exp(-tt * 180));
  },

  zap(ctx) {
    const k = .4 / ctx.dur;
    let phase = 0;
    for (let i = 0; i < ctx.n; i++) {
      const t = i / RATE, u = i / max(1, ctx.n - 1), pan = (u - .5) * .8;
      phase += TAU * (300 + 2600 * exp(-t * 14 * k)) / RATE;
      const x = (sin(phase) + .4 * tanh(3 * sin(2 * phase)) * .4 + .2 * sin(3 * phase)) * exp(-t * 7 * k) * .75;
      ctx.L[i] = x * gainL(pan);
      ctx.R[i] = x * gainR(pan);
    }
  },

  countdown(ctx) {
    const tone = (f, length, tt) => (sin(TAU * f * tt) + .2 * sin(2 * TAU * f * tt)) * min(1, tt / .005, (length - tt) / .012);
    for (let k = 0; k < 3; k++) add(ctx, k, .13, 0, .85, tt => tone(880, .13, tt));
    add(ctx, 3, .55, 0, .85, tt => tone(1760, .55, tt));
  },

  gong(ctx) {
    const a = rng(ctx.seed + 351), k = 3 / ctx.dur;
    const ratios = [1, 1.503, 2, 2.52, 2.98, 3.61, 4.17, 5.43, 6.79];
    ratios.forEach((ratio, j) => {
      const f = 98 * ratio, gain = .42 / (1 + .32 * j), bloom = 40 / (1 + 1.5 * j), decay = (1.1 + .55 * j) * k;
      add(ctx, 0, ctx.dur, -.3, gain, tt => sin(TAU * f * tt) * exp(-tt * decay) * (1 - exp(-tt * bloom)));
      add(ctx, 0, ctx.dur, .3, gain, tt => sin(TAU * (f + .4 + .1 * j) * tt + j) * exp(-tt * decay) * (1 - exp(-tt * bloom)));
    });
    let low = 0;
    add(ctx, 0, .3, 0, .9, tt => { low += .1 * (noise(a) - low); return low * exp(-tt * 60); });
    for (let i = 0; i < ctx.n; i++) { ctx.L[i] = tanh(1.2 * ctx.L[i]) * .8; ctx.R[i] = tanh(1.2 * ctx.R[i]) * .8; }
  },

  guzheng(ctx) {
    // Ascending sweep across a D pentatonic tuning, the way a player rakes the strings.
    const notes = [62, 64, 66, 69, 71, 74, 76, 78, 81, 83, 86, 88, 90, 93];
    const spread = min(.62, ctx.dur * .4);
    notes.forEach((midi, k) => {
      const u = k / (notes.length - 1);
      add(ctx, spread * u ** .9, ctx.dur, (u - .5) * 1.3, .2, tt => pluckSample(hz(midi) * (1 + .01 * exp(-tt * 30)), tt, 1.2) * (1 - exp(-tt * 3000)));
    });
  },

  war_drum(ctx) {
    const a = rng(ctx.seed + 371), k = 1.4 / ctx.dur;
    let low = 0;
    add(ctx, HEAD, ctx.dur, 0, 1.3, tt => {
      const p = TAU * (62 * tt + .9 * (1 - exp(-tt * 26)));
      low += .15 * (noise(a) - low);
      return tanh(1.5 * (sin(p) * exp(-tt * 5.5 * k) + .5 * sin(1.59 * p) * exp(-tt * 9 * k) + .3 * sin(2.14 * p) * exp(-tt * 13 * k)
        + .2 * sin(2.65 * p) * exp(-tt * 17 * k) + low * 1.6 * exp(-tt * 90))) * .85 * (1 - exp(-tt * 1500));
    });
  },

  blade(ctx) {
    const a = rng(ctx.seed + 381), b = rng(ctx.seed + 382), fl = makeSvf(), fr = makeSvf(), k = .9 / ctx.dur;
    const partials = [2890, 3740, 4630, 5810, 7260, 9050];
    partials.forEach((f, j) => {
      const rise = 55 - 6 * j, decay = (4.5 + .9 * j) * k, gain = .16 / (1 + .25 * j);
      add(ctx, 0, ctx.dur, -.35, gain, tt => sin(TAU * f * tt * (1 + .02 * min(1, tt / .2))) * (1 - exp(-tt * rise)) * exp(-tt * decay));
      add(ctx, 0, ctx.dur, .35, gain, tt => sin(TAU * f * 1.003 * tt * (1 + .02 * min(1, tt / .2)) + j) * (1 - exp(-tt * rise)) * exp(-tt * decay));
    });
    const scrape = min(.28, ctx.dur * .5);
    add(ctx, 0, scrape, -.2, .5, tt => fl(noise(a), 2500 + 4500 * tt / scrape, 2.4).band * sin(PI * tt / scrape) ** 1.5);
    add(ctx, 0, scrape, .2, .5, tt => fr(noise(b), 2700 + 4700 * tt / scrape, 2.4).band * sin(PI * tt / scrape) ** 1.5);
  }
};

const preset = (label, defaultDuration, defaultVolume) => Object.freeze({ label, defaultDuration, defaultVolume });

export const FX_PRESETS = Object.freeze({
  swish: preset('短促嗖声', .32, .5),
  reverse: preset('倒吸入场', 1.2, .45),
  glitch: preset('故障电流', .45, .45),
  tape_stop: preset('磁带急停', .8, .5),
  sub_drop: preset('低频下坠', 1.4, .55),
  braam: preset('预告片号角重音', 2.4, .55),
  shimmer: preset('闪亮星光', 1.4, .4),
  clock: preset('时钟滴答', 4, .45),
  heartbeat: preset('心跳', 3.2, .55),
  ding: preset('提示叮', 1, .45),
  message: preset('消息提示音', .6, .5),
  success: preset('成功提示', .9, .45),
  error: preset('错误提示', .5, .45),
  shutter: preset('相机快门', .32, .55),
  typing: preset('键盘打字', 2, .45),
  cash: preset('收银叮', .9, .45),
  coin: preset('金币得分', .5, .4),
  level_up: preset('升级解锁', .95, .42),
  thunder: preset('雷声', 4.5, .55),
  wind: preset('风声', 6, .35),
  drone: preset('悬疑低鸣', 6, .4),
  hum: preset('电流嗡鸣', 4, .3),
  static: preset('电视雪花', 1.5, .35),
  beep: preset('消音哔', .6, .35),
  alarm: preset('警报', 2.24, .4),
  phone_ring: preset('电话铃', 2.5, .42),
  suspense_hit: preset('悬疑重音', 2.2, .58),
  water_drop: preset('水滴', .5, .5),
  boing: preset('弹簧', .7, .45),
  womp: preset('尴尬下滑音', 1.6, .45),
  swell: preset('情绪上扬', 3, .42),
  click: preset('点击', .15, .5),
  zap: preset('能量射线', .4, .42),
  countdown: preset('倒计时三二一', 3.6, .45),
  gong: preset('锣', 3, .5),
  guzheng: preset('古筝刮奏', 1.6, .5),
  war_drum: preset('战鼓', 1.4, .6),
  blade: preset('刀剑出鞘', .9, .45)
});

/** Fill two zeroed channel buffers with one effect. The caller owns fades, ceiling and file output. */
export function renderFx(kind, { left, right, duration, seed }) {
  render[kind]({ L: left, R: right, n: left.length, dur: duration, seed });
}
