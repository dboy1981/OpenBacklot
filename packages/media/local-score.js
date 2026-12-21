// Local instrumental scoring. A sixteenth-note sequencer drives a small bank of
// synthesized instruments (with optional project CC0 WAV drum/stinger overrides).
// All times are converted from the absolute beat grid (never by accumulating rounded sample lengths).
import fs from 'node:fs';
import { open } from 'node:fs/promises';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { synthesizeDrumMono, loadSamplePack } from './sound-bank.js';
import { pluckSample } from './sound-fx.js';

const RATE = 48000;
const BLOCK = 16384;
const TAU = Math.PI * 2;
const { sin, exp, tanh } = Math;
const samples = seconds => Math.round(seconds * RATE);
const hz = midi => 440 * 2 ** ((midi - 69) / 12);

function random(seed) {
  let state = Math.imul((seed >>> 0) ^ 0x4a375c91, 0x9e3779b1) || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

// Bass note followed by a closed or open upper voicing. The upper notes double
// as a pitch palette for the lead, so a new seed keeps the harmony coherent.
const harmony = {
  funk: [
    [38,53,57,60,64], [31,53,59,62,64], [34,53,57,60,62], [33,55,61,64,70],
    [38,53,57,60,64], [31,53,59,62,64], [34,53,57,60,62], [33,55,61,64,70]
  ],
  lofi: [
    [33,55,59,60,64], [38,54,57,60,64], [31,54,57,59,62], [36,52,55,59,62],
    [29,52,55,57,60], [35,53,57,59,62], [28,50,56,59,65], [33,52,55,59,60]
  ],
  suspense: [
    [38,50,57,63,65], [38,51,57,62,66], [34,53,57,60,64], [33,52,55,61,70],
    [38,50,57,62,65], [39,51,58,62,67], [35,53,57,62,65], [33,52,58,61,67]
  ],
  cinematic: [
    [36,48,55,62,64], [31,50,55,59,62], [33,48,52,59,64], [29,48,53,57,64],
    [36,48,55,60,64], [28,52,55,59,67], [29,48,53,57,60], [31,50,55,60,62]
  ],
  electronic: [
    [33,52,57,60,64], [29,53,57,60,67], [36,55,60,64,67], [31,55,59,62,69],
    [33,52,57,60,64], [29,53,57,60,67], [38,53,57,62,65], [28,52,56,59,62]
  ],
  // The three below open on their tonic, so the closing chord lands at home.
  // Upper voices stay on C D E G A: any melody drawn from them is pentatonic.
  guofeng: [
    [33,57,60,64,67], [29,57,60,62,67], [36,55,60,64,69], [31,55,62,64,69],
    [33,52,57,60,64], [38,57,60,62,67], [28,55,62,64,67], [31,55,62,67,69]
  ],
  piano: [
    [36,52,55,60,64], [35,50,55,59,62], [33,52,57,60,64], [31,52,55,59,64],
    [29,53,57,60,65], [28,52,55,60,67], [38,53,57,60,65], [31,50,55,60,62]
  ],
  upbeat: [
    [36,55,60,64,67], [31,55,59,62,67], [33,57,60,64,69], [29,57,60,65,69],
    [36,55,60,64,72], [31,59,62,67,71], [29,53,57,60,65], [31,55,59,62,67]
  ]
};
export const SCORE_STYLES = Object.freeze(Object.keys(harmony));

// Each pair is a sixteenth offset and a position in the upper voicing.
// The short answer in bar four leaves space for the pickup of the second phrase.
const hooks = {
  funk: [
    [[0,0],[3,1],[6,3],[9,2],[10,1],[14,0]], [[1,1],[3,2],[6,3],[11,2],[14,1]],
    [[0,0],[3,1],[6,3],[9,2],[10,3],[14,1]], [[2,1],[5,2],[6,3],[10,2],[11,1]]
  ],
  lofi: [
    [[2,1],[5,2],[8,3],[14,0]], [[3,1],[7,3],[12,2]], [[0,1],[6,3],[11,2],[14,1]], [[5,0],[10,2]]
  ],
  suspense: [
    [[3,1],[11,2]], [[3,1],[10,2],[13,1]], [[2,0],[6,2],[11,1]], [[0,1],[11,3]]
  ],
  cinematic: [
    [[0,0],[4,1],[8,2],[12,3]], [[0,2],[6,1],[12,0]], [[0,1],[4,2],[8,3],[12,2]], [[0,1],[8,0]]
  ],
  electronic: [
    [[0,0],[2,2],[5,1],[7,2],[10,3],[12,2],[14,1]], [[0,0],[3,1],[6,3],[10,2],[12,1]],
    [[0,0],[2,2],[5,1],[7,2],[10,3],[13,2],[14,1]], [[0,1],[3,2],[6,3],[8,2],[11,1],[14,0]]
  ],
  guofeng: [
    [[0,1],[4,2],[6,3],[8,2],[12,1]], [[0,3],[6,2],[8,1],[12,2]], [[2,1],[4,2],[8,3],[10,2],[12,3],[14,2]], [[0,2],[8,1]]
  ],
  piano: [
    [[0,2],[6,1],[8,2],[12,3]], [[0,2],[4,1],[8,0],[14,1]], [[0,3],[6,2],[8,3],[10,2],[12,1]], [[0,1],[8,0]]
  ],
  upbeat: [
    [[0,0],[3,1],[6,2],[8,3],[11,2],[14,1]], [[0,2],[4,3],[6,2],[10,1],[12,0]],
    [[0,0],[3,1],[6,2],[8,3],[10,2],[12,3],[14,2]], [[0,1],[4,0],[8,1]]
  ]
};

function arrange({ duration, bpm, style, seed, cues }) {
  const rnd = random(seed);
  const transpose = [0, 2, -2, 3, -1, 1][Math.floor(rnd() * 6)];
  const hookShift = Math.floor(rnd() * 4);
  const beat = 60 / bpm;
  const step = beat / 4;
  const swing = {funk: .092, lofi: .16, suspense: .02, cinematic: 0, electronic: .012, guofeng: 0, piano: 0, upbeat: .03}[style];
  const endHit = Math.max(0, Math.floor(duration / beat - .72 + 1e-8)) * beat;
  const events = [];
  function note(kind, sec, midi, length, gain, pan = 0, send = .08) {
    const at = samples(sec);
    if (at < 0 || at >= samples(duration)) return;
    const pitch = midi ? midi + transpose : 0;
    const count = Math.min(samples(length), samples(duration) - at);
    if (count < 2) return;
    events.push({ kind, at, count, pitch, gain, l: Math.sqrt(1-pan), r: Math.sqrt(1+pan), send });
  }
  const accent = (t, g, chord) => {
    note('swell', t, 0, .51, g * .08, -.38, .47);
    note('bell', t, chord[2] + 24, .72, g * .085, .32, .58);
  };
  for (let bar = 0; bar * 4 * beat < endHit; bar++) {
    const chord = harmony[style][bar % 8];
    const root = chord[0];
    const swingAt = n => (bar * 16 + n + (n % 2 ? swing : 0)) * step;
    const mood = bar % 8 >= 4 ? 1 : .88;
    const lift = bar % 4 === 3;
    const breakdown = bar >= 8 && bar % 16 >= 8 && bar % 16 < 10;
    const barGain = mood * (breakdown ? .71 : 1);
    function put(kind, n, midi, len, gain, pan, send, lag = 0) {
      const t = swingAt(n) + lag;
      if (t >= endHit - .005) return;
      note(kind, t, midi, Math.min(len, endHit - t + .045), gain * barGain, pan, send);
    }
    const kit = (kind, n, g, pan = 0, lag = 0) =>
      put(kind, n, 0, kind === 'kick' ? .49 : kind === 'hat' ? .12 : .36, g, pan, kind === 'kick' ? 0 : .22, lag);
    function chordHit(kind, n, steps, g, pan = 0) {
      for (let v = 1; v <= 4; v++) {
        put(kind, n, chord[v], step * steps, g * (v === 4 ? .86 : 1), pan + (v - 2.5) * .22,
          kind === 'pad' ? .55 : .28, (v - 1) * .0028);
      }
    }
    const low = (n, pitch, steps, gain = .31) => put('bass', n, pitch, step * steps, gain, 0, .012, .002);
    if (bar % 4 === 0) accent(swingAt(0), bar ? 1 : .73, chord);
    if (style === 'funk') {
      const kicks = lift ? [0,6,8,10] : bar % 2 ? [0,6,8,11,14] : [0,3,6,8,10,14];
      for (const n of kicks) kit('kick', n, n % 4 ? .35 : .53);
      for (const n of [4,12]) kit('snare',n,.43,-.08,.005);
      if (bar % 2) kit('snare', 15, .105, -.2);
      for (let n = 0; n < 16; n++) {
        if (n % 2 && n % 4 !== 3) continue;
        kit(n === 14 && bar % 2 ? 'open' : 'hat', n, (n % 2 ? .038 : .085) * (.86+.24*rnd()), n % 4 ? .27 : -.16, .003*rnd());
      }
      for (const n of bar % 2 ? [3,9,15] : [5,11]) kit('wood',n,.105,-.45);
      const nextRoot = harmony.funk[(bar+1)%8][0];
      for (const [n, pitch, len] of [
        [0,root,2.52],[3,root+12,.82],[5,root-2,.69],[6,root,1.5],[9,root+7,.78],
        [10,root+(bar%2 ? 12 : 7),1.52],[13,root+7,.82],[14,nextRoot+(lift ? 11 : 1),1.23]
      ]) low(n,pitch,len,len < 1 ? .24 : .31);
      for (const n of bar % 2 ? [0,5,7,10,14] : [2,5,6,10,13]) chordHit('keys', n, n === 6 ? 1.66 : 1.02, .066, n%2 ? -.26 : .3);
    } else if (style === 'lofi') {
      for (const n of bar%2 ? [0,7,10] : [0,6,9,14]) kit('kick',n,n ? .34 : .46);
      for (const n of [4,12]) kit('snare',n,.3,-.12,.018);
      for (let n=0;n<16;n+=2) kit('hat',n,.052*(.7+rnd()*.42),.28,.008*rnd());
      low(0,root,5.4); low(7,root+7,2.3,.2); low(10,root+12,3.85,.23);
      chordHit('keys',0,6.7,.094); chordHit('keys',bar%2 ? 9 : 10,4.75,.085,-.24);
      if (lift) kit('wood',15,.088,-.3);
    } else if (style === 'suspense') {
      chordHit('pad',0,16.45,.075);
      for (const n of [0,3,8,11]) {
        kit('kick',n,n%8 ? .23 : .5);
        low(n,root - (n%8 ? 0 : 12),n%8 ? 1.2 : 2.42,.31);
      }
      for (const n of lift ? [2,6,9,12,14,15] : [2,6,13]) kit('wood',n,.115,n%3 ? -.51 : .46);
      if (bar%2 && swingAt(16) <= endHit) note('riser',swingAt(12),0,beat,.12,.38,.51);
    } else if (style === 'cinematic') {
      chordHit('pad',0,17.2,.126);
      low(0,root,10,.235); low(10,root+7,5.4,.195);
      kit('kick',0,.39);
      if (mood===1) { kit('kick',10,.29); kit('snare',12,.18,-.06); }
      for (let n=0;n<16;n+=2) put('keys',n,chord[1+[0,1,2,3,1,2,3,2][n/2]],step*3.4,.122,n%4 ? -.38 : .28,.5);
      if (lift && swingAt(16) <= endHit) note('riser',swingAt(8),0,2*beat,.103,.22,.46);
    } else if (style === 'guofeng') {
      // Plucked eighths climb and fall through the voicing over a soft pad, a low drum and wood block.
      chordHit('pad',0,16.4,.05);
      low(0,root+12,7.5,.2); low(8,root+19,6,.13);
      const shape = bar%2 ? [3,2,1,2,3,4,3,2] : [0,1,2,3,4,3,2,1];
      for (let n=0;n<16;n+=2) {
        const voice = shape[n/2];
        put('pluck',n,voice ? chord[voice]+12 : root+24,step*5,.1*(n%8 ? .82 : 1),n%4 ? .3 : -.3,.42);
      }
      kit('kick',0,.2);
      for (const n of lift ? [4,10,12,14] : [4,12]) kit('wood',n,.06,.4);
    } else if (style === 'piano') {
      // Solo piano: a held left-hand root, broken chords in eighths, strings only in the second phrase.
      put('piano',0,root+12,step*14,.15,-.25,.4);
      const shape = bar%2 ? [2,3,4,3,2,3,1] : [1,2,3,2,4,3,2];
      for (let n=2;n<16;n+=2) put('piano',n,chord[shape[n/2-1]],step*6,.078*(n===8 ? 1.15 : 1),n%4 ? .22 : -.12,.45,.004*rnd());
      if (mood===1) chordHit('pad',0,16.4,.04);
    } else if (style === 'upbeat') {
      for (const n of bar%2 ? [0,7,8,14] : [0,8,10]) kit('kick',n,n%8 ? .36 : .52);
      for (const n of [4,12]) kit('snare',n,.36,-.08);
      for (let n=0;n<16;n+=2) kit(n===14 && lift ? 'open' : 'hat',n,n%4 ? .075 : .05,.26);
      low(0,root,3.2); low(6,root,1.6,.25); low(8,root+7,3,.27); low(14,root+12,1.4,.22);
      for (const n of [2,6,10,14]) chordHit('pluck',n,1.6,.06,n%8===2 ? -.25 : .25);
      chordHit('keys',0,7.5,.05); chordHit('keys',8,7.5,.045);
      if (lift) for (const n of [13,14,15]) kit('snare',n,.1+(n-13)*.04,n%2 ? -.3 : .3);
    } else {
      for (let n=0;n<16;n+=4) {
        kit('kick',n,.59); kit('open',n+2,.094,.25);
        if (n%8) kit('snare',n,.38,-.09);
        low(n+1,root,2.65,.36);
        chordHit('synth',n+2,1.74,.084,n%8 ? .24 : -.24);
      }
      if (lift) for (const n of [11,13,14,15]) kit('snare',n,.12 + (n - 11) * .033,n%2 ? -.36 : .36);
    }
    if (!breakdown) {
      const motif = hooks[style][(bar + hookShift) % 4];
      const tone = {funk:'lead',lofi:'keys',cinematic:'lead',suspense:'bell',electronic:'synth',guofeng:'flute',piano:'piano',upbeat:'bell'}[style];
      const level = {funk:.16,lofi:.158,cinematic:.125,suspense:.155,electronic:.144,guofeng:.12,piano:.17,upbeat:.12}[style];
      const articulation = {funk:.77,lofi:1.13,cinematic:1.18,suspense:.7,electronic:.78,guofeng:1.12,piano:1.25,upbeat:.9}[style];
      for (let j=0; j<motif.length; j++) {
        const [n, voice] = motif[j];
        const slot = 1 + ((voice + (bar%8 >= 4 && j === 1 ? 1 : 0)) % 4);
        const len = Math.min(6, (motif[j+1]?.[0] ?? 16) - n) * step * articulation;
        const midi = chord[slot] + (style === 'lofi' || style === 'cinematic' ? 0 : 12);
        put(tone,n,midi,len,level*(j===0 ? 1.08 : .93),.08,.4);
        if ((j+bar)%3===0) put(tone,n+2,midi,len,.023,-.64,.52);
      }
      if (bar%8 === 4 || (lift && rnd() > .5)) put('bell',6,chord[3]+12,.51,.071,-.31,.51);
    }
  }
  // Short editorial hits on cut points, with room left for the final tonic.
  let lastCue = -1;
  for (const t of [...cues].sort((a,b)=>a-b)) {
    if (t < .12 || t < lastCue + .18 || t >= endHit - .15) continue;
    lastCue = t;
    const chord = harmony[style][Math.floor(t / (beat * 4)) % 8];
    note('wood', t, 0, .14, .145, .15, .29);
    if (style === 'cinematic' || style === 'suspense') note('boom', t, 0, Math.min(.72, endHit - t), .155, 0, .38);
    else if (style === 'electronic' || style === 'funk') note('whoosh', t, 0, Math.min(.26, endHit - t), .11, .2, .35);
    accent(t,.83,chord);
  }
  const home = harmony[style][0];
  const tail = duration - endHit;
  // Each style closes on its own instruments: chord voice, top voice and how hard the last drum lands.
  const [chordVoice,topVoice,thump] = {guofeng:['pluck','flute',.2],piano:['piano','piano',0],upbeat:['pluck','bell',.5]}[style] ?? ['keys','lead',.57];
  if (thump) note('kick',endHit,0,Math.min(tail,.46),thump,0,0);
  if (style === 'piano') note('piano',endHit,home[0]+12,tail*.84,.2,0,.3);
  else note('bass',endHit,home[0],tail*.84,.36,0,.018);
  for (let v=1;v<=4;v++) note(chordVoice,endHit,home[v],tail*.79,.094,(v-2.5)*.23,.36);
  note(topVoice,endHit,home[0]+36,tail*.69,.155,.05,.43);
  accent(endHit,1.25,home);
  return events.sort((a,b)=>a.at-b.at);
}

const DRUM_KINDS = new Set(['kick', 'snare', 'hat', 'open', 'wood', 'swell', 'riser', 'boom', 'whoosh']);

// Build each note once per pitch. Note lengths and short releases live in the
// sequencer, so held pads and repeated sixteenths share the same sample bank.
function instrument({ kind, pitch }, count, seed, style, samplePack) {
  if (DRUM_KINDS.has(kind)) return synthesizeDrumMono(kind, count, seed, style, samplePack);
  const x = new Float32Array(count);
  const rnd = random(seed + 3571 * pitch + kind.charCodeAt(0)*337);
  const frequency = TAU * hz(pitch);
  let lp = 0, hp = 0;
  for (let i=0; i<count; i++) {
    const t = i / RATE;
    const p = frequency * t;
    const n = rnd() * 2 - 1;
    lp += (n - lp) * .48;
    hp += (lp - hp) * .05;
    const mid = lp - hp;
    switch (kind) {
      case 'bass': {
        const bend = p + frequency*.00084*(1-exp(-t*54));
        const signal = .93*sin(bend)+.42*sin(2*bend)*exp(-3*t)+.31*sin(3*bend)*exp(-5*t)
          +.2*sin(4.004*bend)*exp(-9*t)+(.18*sin(7*bend)+.12*sin(10*bend)+.1*mid)*exp(-28*t);
        x[i] = tanh(1.25*signal)*exp(-t*(style==='cinematic' ? .35 : 1.86));
        break;
      }
      case 'keys': {
        const a = style==='lofi' ? p+.35*sin(t*TAU*1.23) : p;
        x[i] = (.68*sin(a+.96*exp(-t*19)*sin(2*a))+.28*sin(a*1.002)+.32*sin(2*a)*exp(-t*8)+.14*sin(3.01*a)*exp(-17*t))
          *exp(-t*(style==='funk' ? 3.4 : 1.51));
        break;
      }
      case 'bell':
        x[i] = (sin(p)+.35*sin(2.76*p)*exp(-t*8)+.22*sin(4.18*p)*exp(-t*13))*exp(-3.9*t);
        break;
      case 'pad':
        x[i] = (.43*sin(.997*p)+.49*sin(1.003*p+.3)+.25*sin(2.002*p)+.09*sin(3.002*p))*(.84+.16*sin(TAU*.68*t));
        break;
      case 'lead': {
        const a = p+.078*sin(t*TAU*5.8);
        x[i] = (sin(a+.53*sin(2*a)*exp(-18*t))+.19*sin(2*a)+.21*sin(p*1.003)+.18*sin(4.01*p)*exp(-24*t))
          *(.57*exp(-1.75*t)+.43*exp(-8*t));
        break;
      }
      case 'synth':
        x[i] = (.6*sin(p)+.44*sin(.995*p)+(.38*sin(2*p)+.28*sin(3.007*p)+.2*sin(4*p)+.155*sin(5.006*p))*exp(-7*t))*exp(-2*t);
        break;
      case 'pluck':
        x[i] = .6*pluckSample(hz(pitch),t)+.2*mid*exp(-t*240);
        break;
      case 'flute': {
        // Vibrato of about 0.3% that grows in after the attack, with breath noise on the onset.
        const a = p+.003*hz(pitch)/5.3*(1-exp(-t*3.5))*sin(TAU*5.3*t);
        x[i] = (sin(a)+.3*sin(2*a)+.09*sin(3*a)+.04*sin(4*a)+mid*(.1+.45*exp(-t*18)))
          *(1-exp(-t*36))*(.8+.2*(1-exp(-t*2.2)))*.62;
        break;
      }
      case 'piano': {
        // Stretched partials that die faster the higher they are, a second detuned string and a hammer thud.
        const speed = (hz(pitch)/261.6)**.35;
        let tone = .45*sin(p*1.0011)*exp(-t*.85*speed);
        for (let k=1, top=Math.min(9,Math.floor(18000/hz(pitch))); k<=top; k++) {
          const fall = t*(.85+.5*k)*speed;
          if (fall > 7) break; // higher partials fade faster, so the rest are silent too
          tone += sin(k*p*(1+.00038*k*k))/k**1.2*exp(-fall);
        }
        x[i] = (tone+.3*mid*exp(-t*150))*.62;
        break;
      }
    }
  }
  return x;
}

function waveHeader(frames) {
  const b = Buffer.alloc(44);
  b.write('RIFF',0); b.writeUInt32LE(36+frames*4,4); b.write('WAVEfmt ',8);
  b.writeUInt32LE(16,16); b.writeUInt16LE(1,20); b.writeUInt16LE(2,22);
  b.writeUInt32LE(RATE,24); b.writeUInt32LE(RATE*4,28); b.writeUInt16LE(4,32); b.writeUInt16LE(16,34);
  b.write('data',36); b.writeUInt32LE(frames*4,40);
  return b;
}

async function writeFully(f, data) {
  for (let offset=0;offset<data.length;) {
    const {bytesWritten} = await f.write(data,offset,data.length-offset);
    if (!bytesWritten) throw new Error('WAV 写入中断');
    offset += bytesWritten;
  }
}

function ducking(dialogue, frames) {
  const spans = [];
  for (const {start,end} of [...dialogue].sort((a,b)=>a.start-b.start)) {
    const a = Math.max(samples(start),0);
    const b = Math.min(samples(end),frames);
    if (!(b>a)) continue;
    const prev = spans.at(-1);
    if (prev && a <= prev.b + samples(.3)) prev.b = Math.max(b,prev.b);
    else spans.push({a,b});
  }
  let index = 0;
  const up = samples(.2), down = samples(.1);
  return i => {
    if (index < spans.length && i >= spans[index].b+up) index++;
    const s = spans[index];
    if (!s || i < s.a-down) return 1;
    return .54 + .46 * Math.max(0, (s.a-i)/down, (i-s.b)/up);
  };
}

// Short cross-fed stereo reflections, low-pass damping and an optional tape
// filter for the lo-fi arrangement. Delay memory survives chunk boundaries.
function space(style) {
  const l = new Float32Array(1789), r = new Float32Array(2269);
  const d = new Float32Array(3499);
  const wet = ['cinematic','suspense','guofeng','piano'].includes(style) ? .48 : .31;
  const filter = style==='lofi' ? .51 : .93;
  let li=0,ri=0,di=0,dl=0,dr=0,al=0,ar=0;
  const pair = [0,0];
  return (left,right,send) => {
    dl += .51*(l[li]-dl);
    dr += .49*(r[ri]-dr);
    const late = d[di];
    l[li] = send + .47*dr + .23*late;
    r[ri] = send - .53*dl + .19*late;
    d[di] = .48*(dl+dr) - .52*late;
    if (++li===l.length) li=0;
    if (++ri===r.length) ri=0;
    if (++di===d.length) di=0;
    al += filter*(left + wet*(dl+.43*late)-al);
    ar += filter*(right + wet*(dr+.41*late)-ar);
    pair[0]=al;
    pair[1]=ar;
    return pair;
  };
}

// Validates the request and returns a generator of WAV chunks. A `null` chunk marks a point where
// the async writer lets other work run. The generator's return value is the render summary.
function score({ file, duration, bpm, style, seed, cues = [], dialogue = [], sampleDir = null }) {
  if (!Number.isFinite(duration) || duration < 1 || duration > 600 || !Number.isFinite(bpm) || bpm<50 || bpm>200 ||
      !Object.hasOwn(harmony,style) || !Number.isSafeInteger(seed) || seed<1) throw new RangeError('配乐时长、节奏、风格或种子无效');
  return (function* () {
    const samplePack = sampleDir ? loadSamplePack(sampleDir) : null;
    const frames = samples(duration);
    const events = arrange({duration,bpm,style,seed,cues});
    const bank = new Map();
    for (const v of events) {
      v.key = v.kind + '-' + v.pitch;
      const prior = bank.get(v.key);
      if (!prior || prior.count < v.count) bank.set(v.key,v);
    }
    for (const [key,v] of bank) {
      bank.set(key,instrument(v,v.count,seed,style,samplePack));
      yield null;
    }
    const room = space(style);
    const duck = ducking(dialogue,frames);
    const [left,right,send,pulse] = Array.from({length:4},()=>new Float32Array(BLOCK));
    const out = Buffer.allocUnsafe(BLOCK*4);
    const fadeOut = samples(Math.min(.145,duration*.11));
    const fadeIn = samples(.001);
    const drive = {funk:1.61,electronic:1.54,cinematic:1.98,lofi:1.97,suspense:2.08,guofeng:2.2,piano:2.45,upbeat:1.7}[style];
    // How far each kick pushes the sustained parts down. The solo piano has no kick to follow.
    const pump = {electronic:.72,guofeng:.12,piano:0}[style] ?? .4;
    let peak=0, next=0;
    const active=[];
    yield waveHeader(frames);
    for (let base=0;base<frames;base+=BLOCK) {
      const len = Math.min(BLOCK,frames-base);
      left.fill(0); right.fill(0); send.fill(0); pulse.fill(1);
      while (next < events.length && events[next].at < base+len) active.push(events[next++]);
      for (const v of active) {
        if (v.kind!=='kick') continue;
        for (let j=Math.max(0,v.at-base); j<Math.min(len,v.at+v.count-base); j++) {
          pulse[j] = Math.min(pulse[j], 1 - pump*exp(-15*(base+j-v.at)/RATE));
        }
      }
      for (let k=active.length-1;k>=0;k--) {
        const v = active[k], src = bank.get(v.key);
        const swell = v.kind === 'pad';
        const percussive = !v.pitch;
        const attack = Math.min(samples(swell ? .18 : percussive ? .0004 : .0026),v.count*.42);
        const release = Math.min(samples(swell ? .29 : percussive ? .009 : .042),v.count*.3);
        const to = Math.min(len,v.at+v.count-base);
        for (let j=Math.max(0,v.at-base); j<to; j++) {
          const i=base+j-v.at;
          const env = Math.min(1,i/attack,(v.count-1-i)/release);
          const x = src[i]*v.gain*env*(percussive?1:pulse[j]);
          left[j]+=x*v.l; right[j]+=x*v.r; send[j]+=x*v.send;
        }
        if (v.at+v.count<=base+len) active.splice(k,1);
      }
      for (let j=0; j<len; j++) {
        const i=base+j;
        const gain=.855*duck(i)*Math.min(1,i/fadeIn,(frames-1-i)/fadeOut);
        const stereo = room(left[j],right[j],send[j]);
        const a=Math.round(32767*tanh(drive*stereo[0])*gain);
        const b=Math.round(32767*tanh(drive*stereo[1])*gain);
        peak=Math.max(peak,Math.abs(a),Math.abs(b));
        out.writeInt16LE(a,4*j); out.writeInt16LE(b,4*j+2);
      }
      yield out.subarray(0,len*4);
    }
    return {file,duration:frames/RATE,frames,sampleRate:RATE,channels:2,peak:peak/32767};
  })();
}

/** Render one deterministic 48 kHz stereo PCM score into a new, caller-owned file. */
export async function renderLocalScore(options) {
  const chunks = score(options);
  // Build the instruments before the file exists, as a failed request must not leave one behind.
  let step = chunks.next();
  while (!step.done && step.value === null) { await yieldTurn(); step = chunks.next(); }
  const f = await open(options.file,'wx');
  try {
    for (; !step.done; step = chunks.next()) {
      if (step.value) await writeFully(f,step.value);
      await yieldTurn();
    }
  } finally {
    await f.close();
  }
  return step.value;
}

/**
 * Same samples as renderLocalScore, written in one blocking pass. For short on-demand renders
 * (about half a second per minute of music) where the caller cannot wait on a promise.
 */
export function renderLocalScoreSync(options) {
  const chunks = score(options);
  let step = chunks.next();
  while (!step.done && step.value === null) step = chunks.next();
  const fd = fs.openSync(options.file,'wx');
  try {
    for (; !step.done; step = chunks.next()) {
      for (let offset=0; step.value && offset<step.value.length;) offset += fs.writeSync(fd,step.value,offset);
    }
  } finally {
    fs.closeSync(fd);
  }
  return step.value;
}
