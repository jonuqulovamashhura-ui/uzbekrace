// Audio with the Web Audio API. Nothing needs a sample file: engine sound is synthesised per
// vehicle from RPM, throttle, engine layout, body type and fitted parts; tyres, wind, collisions,
// horn, ambience, UI, countdown and a small generative music loop are synthesised too. Generated
// samples (scripts/assets/generate.mjs), where present, layer over or replace that: engine loops
// blended by revs and throttle, tyre, nitrous, turbo, backfire and gear sounds, and streamed music
// tracks. Separate buses for engine, environment, music and effects follow the volume settings.

import type { Settings } from '../../state/settings';

let ctx: AudioContext | null = null;
let noiseBuf: AudioBuffer | null = null;

function noise(c: AudioContext) {
  if (noiseBuf) return noiseBuf;
  noiseBuf = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return noiseBuf;
}

function noiseSource(c: AudioContext) {
  const s = c.createBufferSource();
  s.buffer = noise(c);
  s.loop = true;
  s.loopStart = Math.random();
  s.start(0, Math.random() * 1.5);
  return s;
}

function shaper(c: AudioContext, amount: number) {
  const ws = c.createWaveShaper();
  const n = 1024;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; curve[i] = ((1 + amount) * x) / (1 + amount * Math.abs(x)); }
  ws.curve = curve;
  return ws;
}

/** Cross-fades the tail of a clip into its head so it loops without a click or a gap. */
function seamless(c: AudioContext, b: AudioBuffer) {
  const ov = Math.floor(Math.min(1.2, b.duration * 0.15) * b.sampleRate);
  const len = b.length - ov;
  if (ov < 64 || len < ov * 2) return b;
  const out = c.createBuffer(b.numberOfChannels, len, b.sampleRate);
  for (let ch = 0; ch < b.numberOfChannels; ch++) {
    const s = b.getChannelData(ch), d = out.getChannelData(ch);
    d.set(s.subarray(0, len));
    for (let i = 0; i < ov; i++) { const k = i / ov; d[i] = s[i] * Math.sqrt(k) + s[len + i] * Math.sqrt(1 - k); }
  }
  return out;
}

/** Optional generated samples, as engine voices see them. Either may be null until decoded. */
export interface SampleBank {
  /** A clip prepared for looping (trimmed, level-matched, seam cross-faded). */
  loop(id: string): AudioBuffer | null;
  /** One variant of a one-shot clip. */
  one(id: string): AudioBuffer | null;
}

/** Engine-loop family for an engine layout: inline-four, six (and the V12, pitched up), V8. */
function engineFamily(cylinders: number) { return cylinders >= 8 && cylinders !== 12 ? 'v8' : cylinders >= 6 ? 'v6' : 'i4'; }
const ENGINE_STATES = ['idle', 'low', 'high', 'off'] as const;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

export interface EngineParams { rpm: number; throttle: number; boost: number; slip: number; speed: number; nitro: boolean; horn: boolean; gear: number }

/** What makes one car sound different from another: engine layout, body type and fitted parts. */
export interface VoiceSpec { cylinders: number; category: string; redline: number; exhaust: boolean; turbo: boolean; intake: boolean; built: boolean; gearbox: boolean }

interface Timbre { order: number; sub: number; lump: number; drive: number; q: number; res1: number; res2: number; rough: number; level: number; horn: [number, number] }

function timbre(v: VoiceSpec): Timbre {
  const t: Timbre = v.cylinders >= 8
    ? { order: 1.5, sub: 0.5, lump: 0.42, drive: 9, q: 1.7, res1: 150, res2: 780, rough: 0.2, level: 0.62, horn: [349, 440] }
    : v.cylinders >= 6
      ? { order: 1, sub: 0.28, lump: 0.1, drive: 6, q: 2.0, res1: 200, res2: 1050, rough: 0.12, level: 0.8, horn: [415, 523] }
      : { order: 1, sub: 0.17, lump: 0.05, drive: 5, q: 2.4, res1: 235, res2: 1280, rough: 0.1, level: 0.8, horn: [440, 554] };
  switch (v.category) {
    case 'muscle': t.res1 *= 0.85; t.lump += 0.14; t.level *= 1.06; break;
    case 'sports': t.res2 *= 1.25; t.q += 0.6; t.drive += 2; break;
    case 'suv': t.res1 *= 0.8; t.res2 *= 0.85; t.horn = [311, 392]; break;
    case 'classic': t.rough += 0.06; t.drive -= 1; t.res2 *= 0.9; break;
    case 'drift': t.drive += 3; t.res2 *= 1.15; break;
    default: t.res2 *= 1.08;
  }
  if (v.exhaust) { t.level *= 1.18; t.drive += 3; t.q += 0.4; t.res1 *= 0.94; }
  if (v.built) { t.lump += 0.08; t.rough += 0.04; }
  return t;
}

/**
 * One car's engine, induction, turbo, tyre squeal and horn. The note is built from engine
 * orders (firing frequency, its octave, the half order and a lumpy sub order for V8s), driven
 * through a shaper and two body resonances, then opened up by throttle load. Fitted parts
 * change it: a sport exhaust is louder and pops on the overrun, a turbo whistles and dumps
 * boost, an intake adds induction roar and a race gearbox whines.
 */
export class EngineVoice {
  private oscA: OscillatorNode;
  private oscB: OscillatorNode;
  private oscC: OscillatorNode;
  private oscD: OscillatorNode;
  private filter: BiquadFilterNode;
  private gain: GainNode;
  private cut: GainNode;
  private intakeFilter: BiquadFilterNode;
  private intakeGain: GainNode;
  private turbo: OscillatorNode;
  private turboGain: GainNode;
  private whine: OscillatorNode;
  private whineGain: GainNode;
  private squealGain: GainNode;
  private squealFilter: BiquadFilterNode;
  private hornGain: GainNode;
  private nitroGain: GainNode;
  private roughFilter: BiquadFilterNode;
  readonly out: GainNode;
  readonly panner: PannerNode | null;
  private lastGear = 1;
  private lastThrottle = 0;
  private limitUntil = 0;
  private nodes: AudioNode[] = [];
  private sources: AudioScheduledSourceNode[] = [];
  private tone: Timbre;
  readonly cylinders: number;
  /** Generated engine loops (idle, low, high, off) and the skid and nitrous loops, once decoded. */
  private layers: { g: GainNode; src: AudioBufferSourceNode }[] | null = null;
  private skid: { g: GainNode; src: AudioBufferSourceNode } | null = null;
  private nitroLoop: { g: GainNode; src: AudioBufferSourceNode } | null = null;

  constructor(private c: AudioContext, dest: AudioNode, sfxDest: AudioNode, readonly spec: VoiceSpec, spatial: boolean, private bank: SampleBank | null = null) {
    const cylinders = (this.cylinders = spec.cylinders);
    const T = (this.tone = timbre(spec));
    this.out = c.createGain();
    this.out.gain.value = 0;
    if (spatial) {
      this.panner = new PannerNode(c, { panningModel: 'equalpower', distanceModel: 'inverse', refDistance: 7, maxDistance: 400, rolloffFactor: 1.4 });
      this.out.connect(this.panner).connect(dest);
    } else {
      this.panner = null;
      this.out.connect(dest);
    }
    const mix = c.createGain();
    this.oscA = new OscillatorNode(c, { type: 'sawtooth' });
    this.oscB = new OscillatorNode(c, { type: 'square' });
    this.oscC = new OscillatorNode(c, { type: 'triangle' });
    this.oscD = new OscillatorNode(c, { type: 'sawtooth', detune: 9 });
    const gA = new GainNode(c, { gain: 0.5 }), gB = new GainNode(c, { gain: T.sub }), gC = new GainNode(c, { gain: 0.3 }), gD = new GainNode(c, { gain: T.lump });
    this.oscA.connect(gA).connect(mix);
    this.oscB.connect(gB).connect(mix);
    this.oscC.connect(gC).connect(mix);
    this.oscD.connect(gD).connect(mix);
    // Combustion roughness: noise band that follows the firing frequency.
    const rough = noiseSource(c);
    const roughGain = new GainNode(c, { gain: T.rough });
    this.roughFilter = new BiquadFilterNode(c, { type: 'bandpass', frequency: 600, Q: 0.8 });
    rough.connect(this.roughFilter).connect(roughGain).connect(mix);
    const dist = shaper(c, T.drive);
    // Exhaust and intake tract resonances give each engine a fixed "body" under the moving pitch.
    const r1 = new BiquadFilterNode(c, { type: 'peaking', frequency: T.res1, Q: 1.6, gain: 8 });
    const r2 = new BiquadFilterNode(c, { type: 'peaking', frequency: T.res2, Q: 2.2, gain: 6 });
    this.filter = new BiquadFilterNode(c, { type: 'lowpass', frequency: 900, Q: T.q });
    this.gain = new GainNode(c, { gain: 0.2 });
    this.cut = new GainNode(c, { gain: 1 });
    mix.connect(dist).connect(r1).connect(r2).connect(this.filter).connect(this.gain).connect(this.cut).connect(this.out);
    // Induction roar, opened by the throttle.
    const ind = noiseSource(c);
    this.intakeFilter = new BiquadFilterNode(c, { type: 'bandpass', frequency: 700, Q: 1.1 });
    this.intakeGain = new GainNode(c, { gain: 0 });
    ind.connect(this.intakeFilter).connect(this.intakeGain).connect(this.cut);
    // Turbo whistle.
    this.turbo = new OscillatorNode(c, { type: 'sine', frequency: 3000 });
    this.turboGain = new GainNode(c, { gain: 0 });
    this.turbo.connect(this.turboGain).connect(this.out);
    // Straight-cut gear whine (transmission upgrade).
    this.whine = new OscillatorNode(c, { type: 'triangle', frequency: 800 });
    this.whineGain = new GainNode(c, { gain: 0 });
    this.whine.connect(this.whineGain).connect(this.out);
    // Tyre squeal: resonant band-passed noise.
    const sq = noiseSource(c);
    this.squealFilter = new BiquadFilterNode(c, { type: 'bandpass', frequency: 1100, Q: 9 });
    this.squealGain = new GainNode(c, { gain: 0 });
    sq.connect(this.squealFilter).connect(this.squealGain).connect(this.out);
    // Nitrous hiss.
    const nz = noiseSource(c);
    const nf = new BiquadFilterNode(c, { type: 'highpass', frequency: 2500 });
    this.nitroGain = new GainNode(c, { gain: 0 });
    nz.connect(nf).connect(this.nitroGain).connect(this.out);
    // Horn: two detuned squares through a band-pass, pitched by vehicle size.
    const h1 = new OscillatorNode(c, { type: 'square', frequency: T.horn[0] }), h2 = new OscillatorNode(c, { type: 'square', frequency: T.horn[1] });
    const hf = new BiquadFilterNode(c, { type: 'bandpass', frequency: 900, Q: 1.2 });
    this.hornGain = new GainNode(c, { gain: 0 });
    h1.connect(hf); h2.connect(hf); hf.connect(this.hornGain).connect(spatial ? this.out : sfxDest);
    for (const o of [this.oscA, this.oscB, this.oscC, this.oscD, this.turbo, this.whine, h1, h2]) o.start();
    this.sources.push(this.oscA, this.oscB, this.oscC, this.oscD, this.turbo, this.whine, h1, h2, rough, sq, nz, ind);
    this.nodes.push(mix, gA, gB, gC, gD, roughGain, this.roughFilter, dist, r1, r2, this.filter, this.gain, this.cut, this.intakeFilter, this.intakeGain, this.turboGain, this.whineGain, this.squealFilter, this.squealGain, nf, this.nitroGain, hf, this.hornGain, this.out);
    void cylinders;
  }

  /** Starts a generated loop through this voice (into `into`, the engine path by default). */
  private loopLayer(buf: AudioBuffer, into: AudioNode = this.cut) {
    const src = new AudioBufferSourceNode(this.c, { buffer: buf, loop: true });
    const g = new GainNode(this.c, { gain: 0 });
    src.connect(g).connect(into);
    src.start(0, Math.random() * buf.duration);
    this.sources.push(src);
    this.nodes.push(g);
    return { g, src };
  }

  /** Builds the sample layers as soon as the bank has them (samples decode after start-up). */
  private attachSamples() {
    const b = this.bank;
    if (!b) return;
    if (!this.layers) {
      const fam = engineFamily(this.cylinders);
      const bufs = ENGINE_STATES.map((st) => b.loop(`engine-${fam}-${st}`));
      if (bufs.every((x): x is AudioBuffer => !!x)) this.layers = bufs.map((x) => this.loopLayer(x));
    }
    if (!this.skid) { const x = b.loop('skid'); if (x) this.skid = this.loopLayer(x, this.out); }
    if (!this.nitroLoop) { const x = b.loop('nitro'); if (x) this.nitroLoop = this.loopLayer(x, this.out); }
  }

  /** One generated one-shot through this voice (so it is placed with the car); false if none. */
  private shot(id: string, vol: number, at = 0, rate = 1) {
    const buf = this.bank?.one(id);
    if (!buf) return false;
    const t = this.c.currentTime + at;
    const src = new AudioBufferSourceNode(this.c, { buffer: buf, playbackRate: rate });
    const g = new GainNode(this.c, { gain: vol });
    src.connect(g).connect(this.out);
    src.start(t);
    src.onended = () => g.disconnect();
    return true;
  }

  update(p: EngineParams, volume = 1) {
    const t = this.c.currentTime;
    const T = this.tone, S = this.spec;
    if (!this.layers || !this.skid || !this.nitroLoop) this.attachSamples();
    const crank = Math.max(5, p.rpm / 60);
    const fire = Math.max(10, crank * (this.cylinders / 2));
    const k = 0.04;
    this.oscA.frequency.setTargetAtTime(fire, t, k);
    this.oscB.frequency.setTargetAtTime(fire * 0.5, t, k);
    this.oscC.frequency.setTargetAtTime(fire * 2.01, t, k);
    this.oscD.frequency.setTargetAtTime(crank * T.order, t, k);
    this.roughFilter.frequency.setTargetAtTime(Math.min(4000, fire * 3), t, k);
    // Load: an open throttle is brighter and louder; on the overrun the note closes down.
    const load = 0.35 + p.throttle * 0.65;
    const level = (0.1 + load * 0.16) * volume * T.level;
    this.filter.frequency.setTargetAtTime(350 + fire * (2.5 + p.throttle * 5) + p.throttle * 900, t, 0.05);
    // With the generated loops playing, the synthesised note stays underneath for each car's
    // own character (its parts, its firing order) and the loops carry the body of the sound.
    const synth = this.layers ? 0.4 : 1;
    this.gain.gain.setTargetAtTime(level * synth, t, 0.05);
    this.out.gain.setTargetAtTime(1, t, 0.1);
    if (this.layers) {
      // Each loop is a recording at one engine speed: idle, low and high revs under load, and
      // coasting. They cross-fade (equal power) by rpm, the coasting loop takes over when the
      // throttle closes, and each is bent in pitch around the rpm it stands for.
      const R = S.redline, rpm = p.rpm;
      const anchor = [R * 0.13, R * 0.42, R * 0.85, R * 0.6];
      const up1 = clamp01((rpm - anchor[0] * 1.2) / (anchor[1] - anchor[0] * 1.2));
      const up2 = clamp01((rpm - anchor[1]) / (anchor[2] - anchor[1]));
      const off = (1 - p.throttle) ** 1.5 * clamp01((rpm - anchor[0] * 1.5) / (anchor[1] - anchor[0] * 1.5));
      const onLoad = (0.55 + 0.45 * p.throttle) * (1 - off * 0.85);
      const w = [Math.cos(up1 * Math.PI / 2), Math.sin(up1 * Math.PI / 2) * Math.cos(up2 * Math.PI / 2) * onLoad, Math.sin(up2 * Math.PI / 2) * onLoad, off];
      const pitch = this.cylinders === 12 ? 1.12 : 1;
      const lvl = 0.65 * volume * (S.exhaust ? 1.2 : 1) * (S.built ? 1.08 : 1);
      this.layers.forEach((l, i) => {
        l.g.gain.setTargetAtTime(w[i] * lvl, t, 0.05);
        l.src.playbackRate.setTargetAtTime(Math.min(1.55, Math.max(0.7, (rpm / anchor[i]) ** 0.65)) * pitch, t, 0.04);
      });
    }
    this.intakeFilter.frequency.setTargetAtTime(420 + fire * 2.2, t, 0.06);
    this.intakeGain.gain.setTargetAtTime(p.throttle * p.throttle * (S.intake ? 0.075 : 0.035) * Math.min(1, p.rpm / 3500) * volume, t, 0.05);
    this.turbo.frequency.setTargetAtTime(1800 + p.boost * 5200, t, 0.08);
    this.turboGain.gain.setTargetAtTime(p.boost * (S.turbo ? 0.036 : 0.016) * p.throttle * volume, t, 0.08);
    this.whine.frequency.setTargetAtTime(Math.max(60, p.rpm * 0.42), t, 0.05);
    this.whineGain.gain.setTargetAtTime(S.gearbox ? Math.min(1, p.speed / 8) * (0.004 + load * 0.008) * volume : 0, t, 0.08);
    const frac = p.rpm / S.redline;
    if (this.lastThrottle > 0.6 && p.throttle < 0.2) {
      // Blow-off valve when lifting off under boost (a fitted turbo flutters), then exhaust pops.
      if (p.boost > 0.4 && !this.shot('blowoff', (S.turbo ? 0.5 : 0.28) * volume, 0, 0.95 + Math.random() * 0.1)) {
        this.burst(2600, 0.25, (S.turbo ? 0.09 : 0.05) * volume);
        if (S.turbo) for (let i = 1; i <= 3; i++) this.burst(1900 - i * 220, 0.06, 0.05 * volume, i * 0.075);
      }
      if (frac > 0.5 && (S.exhaust || this.cylinders >= 8)) {
        const n = S.exhaust ? 2 + Math.floor(Math.random() * 4) : Math.random() < 0.5 ? 1 : 0;
        if (n && !this.shot('backfire', (S.exhaust ? 0.55 : 0.35) * volume, 0.1, 0.9 + Math.random() * 0.2)) {
          let at = 0.12;
          for (let i = 0; i < n; i++) { this.burst(160 + Math.random() * 180, 0.05, (0.16 + Math.random() * 0.14) * volume, at, 2.4); at += 0.07 + Math.random() * 0.2; }
        }
      }
    }
    this.lastThrottle = p.throttle;
    // Rev limiter: the ignition cut stutters the note at the redline.
    if (frac > 0.985 && p.throttle > 0.7 && t > this.limitUntil) {
      this.cut.gain.cancelScheduledValues(t);
      this.cut.gain.setValueAtTime(0.22, t);
      this.cut.gain.setValueAtTime(1, t + 0.042);
      this.limitUntil = t + 0.088;
    }
    if (p.gear !== this.lastGear) {
      if (p.gear > this.lastGear && p.gear > 1 && p.throttle > 0.5) {
        // Upshift: short torque cut and a pop.
        this.gain.gain.cancelScheduledValues(t);
        this.gain.gain.setValueAtTime(this.gain.gain.value * 0.35, t);
        this.gain.gain.setTargetAtTime(level, t + (S.gearbox ? 0.05 : 0.09), 0.05);
        this.burst(S.exhaust ? 260 : 400, 0.08, (S.exhaust ? 0.14 : 0.08) * volume);
        this.shot('shift', (S.gearbox ? 0.3 : 0.18) * volume);
      }
      this.lastGear = p.gear;
    }
    this.squealFilter.frequency.setTargetAtTime(900 + p.speed * 6, t, 0.1);
    const squeal = Math.max(0, p.slip - 0.3) * Math.min(1, p.speed / 4) * volume;
    this.squealGain.gain.setTargetAtTime(this.skid ? 0 : squeal * 0.12, t, 0.06);
    if (this.skid) {
      this.skid.g.gain.setTargetAtTime(Math.min(0.6, squeal * 0.6), t, 0.06);
      this.skid.src.playbackRate.setTargetAtTime(Math.min(1.2, 0.85 + p.speed * 0.006), t, 0.1);
    }
    this.nitroGain.gain.setTargetAtTime(p.nitro && !this.nitroLoop ? 0.05 * volume : 0, t, 0.05);
    this.nitroLoop?.g.gain.setTargetAtTime(p.nitro ? 0.4 * volume : 0, t, 0.08);
    this.hornGain.gain.setTargetAtTime(p.horn ? 0.12 : 0, t, 0.015);
  }

  private burst(freq: number, dur: number, vol: number, at = 0, q = 1.5) {
    const c = this.c;
    const t = c.currentTime + at;
    const s = c.createBufferSource();
    s.buffer = noise(c);
    const f = new BiquadFilterNode(c, { type: 'bandpass', frequency: freq, Q: q });
    const g = new GainNode(c, { gain: 0 });
    g.gain.setValueAtTime(vol, t);
    g.gain.setTargetAtTime(0, t + dur * 0.3, dur * 0.3);
    s.connect(f).connect(g).connect(this.out);
    s.start(t, Math.random());
    s.stop(t + dur + 0.2);
  }

  setPosition(x: number, y: number, z: number) {
    if (!this.panner) return;
    const t = this.c.currentTime;
    this.panner.positionX.setTargetAtTime(x, t, 0.03);
    this.panner.positionY.setTargetAtTime(y, t, 0.03);
    this.panner.positionZ.setTargetAtTime(z, t, 0.03);
  }

  silence() { this.out.gain.setTargetAtTime(0, this.c.currentTime, 0.1); }

  dispose() {
    this.out.gain.setTargetAtTime(0, this.c.currentTime, 0.05);
    const c = this.c;
    setTimeout(() => {
      for (const s of this.sources) { try { s.stop(); } catch { /* stopped */ } s.disconnect(); }
      for (const n of this.nodes) n.disconnect();
      this.panner?.disconnect();
      void c;
    }, 300);
  }
}

class Music {
  private timer: ReturnType<typeof setInterval> | null = null;
  private next = 0;
  private step = 0;
  intensity = 0; // 0 menu, 1 race
  constructor(private c: AudioContext, private dest: AudioNode) {}
  start() {
    if (this.timer) return;
    this.next = this.c.currentTime + 0.1;
    this.timer = setInterval(() => this.schedule(), 100);
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  private schedule() {
    const c = this.c;
    const bpm = 104;
    const sixteenth = 60 / bpm / 4;
    // Am - F - C - G progression, minor synthwave feel.
    const roots = [57, 53, 48, 55];
    while (this.next < c.currentTime + 0.4) {
      const s = this.step % 256;
      const bar = Math.floor(s / 16) % 4;
      const root = roots[bar];
      const pos = s % 16;
      const t = this.next;
      if (pos % 2 === 0) this.note(root - 12, t, sixteenth * 1.6, 'sawtooth', 0.05, 500 + (pos % 4 === 0 ? 400 : 0));
      if (pos === 0) for (const iv of [0, 3, 7, 12]) this.note(root + iv + (bar === 1 || bar === 2 ? (iv === 3 ? 1 : 0) : 0), t, sixteenth * 15, 'triangle', 0.018, 1800);
      if (this.intensity > 0.3 || this.step >= 64) {
        if (pos % 4 === 0) this.kick(t);
        if (pos % 2 === 1) this.hat(t, pos % 4 === 3 ? 0.03 : 0.015);
        if (pos === 4 || pos === 12) this.snare(t);
      }
      if (pos % 3 === 0 && this.step % 64 >= 32) this.note(root + 12 + [0, 7, 3, 10, 12][(this.step / 3) % 5 | 0], t, sixteenth * 2, 'square', 0.012, 2500);
      this.next += sixteenth;
      this.step++;
    }
  }
  private note(midi: number, t: number, dur: number, type: OscillatorType, vol: number, cutoff: number) {
    const c = this.c;
    const o = new OscillatorNode(c, { type, frequency: 440 * 2 ** ((midi - 69) / 12) });
    const f = new BiquadFilterNode(c, { type: 'lowpass', frequency: cutoff });
    const g = new GainNode(c, { gain: 0 });
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.01);
    g.gain.setTargetAtTime(0, t + dur * 0.6, dur * 0.3);
    o.connect(f).connect(g).connect(this.dest);
    o.start(t);
    o.stop(t + dur + 0.3);
  }
  private kick(t: number) {
    const c = this.c;
    const o = new OscillatorNode(c, { type: 'sine', frequency: 120 });
    o.frequency.exponentialRampToValueAtTime(40, t + 0.15);
    const g = new GainNode(c, { gain: 0.25 });
    g.gain.setTargetAtTime(0, t + 0.02, 0.06);
    o.connect(g).connect(this.dest);
    o.start(t);
    o.stop(t + 0.4);
  }
  private hat(t: number, vol: number) {
    const c = this.c;
    const s = c.createBufferSource();
    s.buffer = noise(c);
    const f = new BiquadFilterNode(c, { type: 'highpass', frequency: 7000 });
    const g = new GainNode(c, { gain: vol });
    g.gain.setTargetAtTime(0, t + 0.005, 0.02);
    s.connect(f).connect(g).connect(this.dest);
    s.start(t, Math.random());
    s.stop(t + 0.1);
  }
  private snare(t: number) {
    const c = this.c;
    const s = c.createBufferSource();
    s.buffer = noise(c);
    const f = new BiquadFilterNode(c, { type: 'bandpass', frequency: 1800, Q: 0.7 });
    const g = new GainNode(c, { gain: 0.06 });
    g.gain.setTargetAtTime(0, t + 0.01, 0.06);
    s.connect(f).connect(g).connect(this.dest);
    s.start(t, Math.random());
    s.stop(t + 0.3);
  }
}

/**
 * Generated music tracks, streamed (a decoded two-minute track would hold ~40 MB) through the
 * music bus, so volume and mute still apply. One plays at a time; changes cross-fade.
 */
class Tracks {
  private els = new Map<string, { el: HTMLAudioElement; g: GainNode }>();
  current: string | null = null;
  constructor(private c: AudioContext, private dest: AudioNode, readonly urls: Record<string, string>) {}
  has(id: string) { return !!this.urls[id]; }
  play(id: string | null) {
    if (id === this.current) return;
    const t = this.c.currentTime;
    const old = this.current ? this.els.get(this.current) : null;
    if (old) {
      old.g.gain.setTargetAtTime(0, t, 0.5);
      const was = this.current;
      setTimeout(() => { if (this.current !== was) old.el.pause(); }, 2500);
    }
    this.current = id;
    if (!id || !this.urls[id]) return;
    let e = this.els.get(id);
    if (!e) {
      const el = new Audio(this.urls[id]);
      el.loop = true;
      el.preload = 'auto';
      const g = new GainNode(this.c, { gain: 0 });
      this.c.createMediaElementSource(el).connect(g).connect(this.dest);
      e = { el, g };
      this.els.set(id, e);
    }
    // A race track starts from its top each race; the menu track carries on where it was.
    if (e.el.paused && id !== 'music-menu') e.el.currentTime = 0;
    void e.el.play().catch(() => { /* not allowed yet: the next change retries */ if (this.current === id) this.current = null; });
    e.g.gain.cancelScheduledValues(t);
    e.g.gain.setTargetAtTime(0.42, t, 0.6);
  }
}

export type MusicKind = 'menu' | 'race' | 'final';

export class AudioSystem {
  c: AudioContext | null = null;
  master!: GainNode;
  engineBus!: GainNode;
  envBus!: GainNode;
  musicBus!: GainNode;
  sfxBus!: GainNode;
  private wind!: GainNode;
  private windFilter!: BiquadFilterNode;
  private rumble!: GainNode;
  private ambient!: GainNode;
  private roar!: GainNode;
  private roarFilter!: BiquadFilterNode;
  private hiss!: GainNode;
  private rain!: GainNode;
  private rainFilter!: BiquadFilterNode;
  private patter!: GainNode;
  private reverbSend!: GainNode;
  private nextDistant = 0;
  private music: Music | null = null;
  private volumes: Settings['volumes'] | null = null;
  private muted = false;
  private sampleUrls: Record<string, string[]> = {};
  private samples = new Map<string, AudioBuffer[]>();
  private prepared = new Map<string, AudioBuffer | null>();
  private trackUrls: Record<string, string> = {};
  private tracks: Tracks | null = null;
  private musicKind: MusicKind = 'menu';
  /** Engine voices read generated samples through this; null until they have decoded. */
  readonly bank: SampleBank = {
    loop: (id) => this.loopBuffer(id),
    one: (id) => { const l = this.samples.get(id); return l?.length ? l[Math.floor(Math.random() * l.length)] : null; },
  };
  private loops = new Map<string, GainNode>();

  /** Must be called from a user gesture (browser autoplay rules). */
  unlock() {
    if (!this.c) {
      try {
        ctx = ctx ?? new AudioContext({ latencyHint: 'interactive' });
      } catch { return; }
      const c = (this.c = ctx);
      const comp = new DynamicsCompressorNode(c, { threshold: -14, ratio: 4, attack: 0.005, release: 0.2 });
      this.master = new GainNode(c, { gain: 0.8 });
      this.master.connect(comp).connect(c.destination);
      this.engineBus = new GainNode(c);
      this.envBus = new GainNode(c);
      this.musicBus = new GainNode(c);
      this.sfxBus = new GainNode(c);
      for (const b of [this.engineBus, this.envBus, this.musicBus, this.sfxBus]) b.connect(this.master);
      // Wind and road rumble for the local car.
      const wn = noiseSource(c);
      this.windFilter = new BiquadFilterNode(c, { type: 'lowpass', frequency: 500, Q: 0.4 });
      this.wind = new GainNode(c, { gain: 0 });
      wn.connect(this.windFilter).connect(this.wind).connect(this.envBus);
      const rn = noiseSource(c);
      const rf = new BiquadFilterNode(c, { type: 'lowpass', frequency: 140 });
      this.rumble = new GainNode(c, { gain: 0 });
      rn.connect(rf).connect(this.rumble).connect(this.envBus);
      // City ambience: low hum with slow swells.
      const an = noiseSource(c);
      const af = new BiquadFilterNode(c, { type: 'lowpass', frequency: 260 });
      this.ambient = new GainNode(c, { gain: 0.05 });
      const lfo = new OscillatorNode(c, { frequency: 0.07 });
      const lfoGain = new GainNode(c, { gain: 0.025 });
      lfo.connect(lfoGain).connect(this.ambient.gain);
      lfo.start();
      an.connect(af).connect(this.ambient).connect(this.envBus);
      // Tyre roar on the road surface, and the hiss of water off the tread when it is wet.
      const tn = noiseSource(c);
      this.roarFilter = new BiquadFilterNode(c, { type: 'bandpass', frequency: 300, Q: 0.6 });
      this.roar = new GainNode(c, { gain: 0 });
      tn.connect(this.roarFilter).connect(this.roar).connect(this.envBus);
      const hn = noiseSource(c);
      const hf = new BiquadFilterNode(c, { type: 'highpass', frequency: 3200 });
      this.hiss = new GainNode(c, { gain: 0 });
      hn.connect(hf).connect(this.hiss).connect(this.envBus);
      // Rain: a bright wash plus low drumming on the roof.
      const rn2 = noiseSource(c);
      const rhp = new BiquadFilterNode(c, { type: 'highpass', frequency: 1900 });
      this.rainFilter = new BiquadFilterNode(c, { type: 'lowpass', frequency: 9000 });
      this.rain = new GainNode(c, { gain: 0 });
      rn2.connect(rhp).connect(this.rainFilter).connect(this.rain).connect(this.envBus);
      const pn = noiseSource(c);
      const pf = new BiquadFilterNode(c, { type: 'bandpass', frequency: 480, Q: 0.7 });
      this.patter = new GainNode(c, { gain: 0 });
      const plfo = new OscillatorNode(c, { type: 'sawtooth', frequency: 11.3 });
      const plg = new GainNode(c, { gain: 0 });
      this.patterDepth = plg.gain;
      plfo.connect(plg).connect(this.patter.gain);
      plfo.start();
      pn.connect(pf).connect(this.patter).connect(this.envBus);
      // Tunnel reverb: engines and impacts ring off the walls. The impulse is generated here.
      const len = Math.floor(c.sampleRate * 1.9);
      const ir = c.createBuffer(2, len, c.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const d = ir.getChannelData(ch);
        let lp = 0;
        for (let i = 0; i < len; i++) { lp += ((Math.random() * 2 - 1) - lp) * 0.35; d[i] = lp * (1 - i / len) ** 2.8 * (i < 400 ? i / 400 : 1); }
      }
      const reverb = new ConvolverNode(c, { buffer: ir });
      this.reverbSend = new GainNode(c, { gain: 0 });
      this.engineBus.connect(this.reverbSend);
      this.sfxBus.connect(this.reverbSend);
      this.reverbSend.connect(reverb).connect(this.master);
      this.music = new Music(c, this.musicBus);
      this.tracks = new Tracks(c, this.musicBus, this.trackUrls);
      if (this.volumes) this.setVolumes(this.volumes, this.muted);
      void this.decodeSamples();
    }
    if (this.c.state !== 'running') void this.c.resume();
    this.setMusic(this.musicKind, true);
  }

  /**
   * Which music plays: the menu and garage track, the race track, or the final-lap track. Uses
   * the generated tracks where they exist, the generative loop otherwise. Cheap to call often.
   */
  setMusic(kind: MusicKind, force = false) {
    if (kind === this.musicKind && !force) return;
    this.musicKind = kind;
    if (!this.c || !this.tracks) return;
    const id = kind === 'final' && this.tracks.has('music-race-final') ? 'music-race-final' : kind === 'menu' ? 'music-menu' : 'music-race';
    if (this.tracks.has(id)) {
      this.music?.stop();
      this.tracks.play(id);
    } else {
      this.tracks.play(null);
      if (this.music) { this.music.intensity = kind === 'menu' ? 0 : 1; this.music.start(); }
    }
  }

  get ready() { return !!this.c && this.c.state === 'running'; }

  private patterDepth: AudioParam | null = null;

  setVolumes(v: Settings['volumes'], muted = false) {
    this.volumes = v;
    this.muted = muted;
    if (!this.c) return;
    const t = this.c.currentTime;
    this.master.gain.setTargetAtTime(muted ? 0 : v.master, t, 0.05);
    this.engineBus.gain.setTargetAtTime(v.engine, t, 0.05);
    this.envBus.gain.setTargetAtTime(v.environment, t, 0.05);
    this.musicBus.gain.setTargetAtTime(v.music * 0.8, t, 0.05);
    this.sfxBus.gain.setTargetAtTime(v.sfx, t, 0.05);
  }


  createVoice(spec: VoiceSpec, spatial: boolean) {
    if (!this.c) return null;
    return new EngineVoice(this.c, this.engineBus, this.sfxBus, spec, spatial, this.bank);
  }

  setListener(px: number, py: number, pz: number, fx: number, fy: number, fz: number) {
    if (!this.c) return;
    const l = this.c.listener;
    const t = this.c.currentTime;
    if (l.positionX) {
      l.positionX.setTargetAtTime(px, t, 0.02); l.positionY.setTargetAtTime(py, t, 0.02); l.positionZ.setTargetAtTime(pz, t, 0.02);
      l.forwardX.setTargetAtTime(fx, t, 0.02); l.forwardY.setTargetAtTime(fy, t, 0.02); l.forwardZ.setTargetAtTime(fz, t, 0.02);
      l.upX.value = 0; l.upY.value = 1; l.upZ.value = 0;
    } else {
      l.setPosition(px, py, pz);
      l.setOrientation(fx, fy, fz, 0, 1, 0);
    }
  }

  /**
   * Per-frame environment for the local car: wind and tyre roar with speed, rumble off the road,
   * rain and wet-road hiss, tunnel reverb, and the city in the distance.
   */
  environment(speed: number, rough: number, inTunnel: boolean, active: boolean, rain = 0, wet = 0) {
    if (!this.c) return;
    const t = this.c.currentTime;
    const s = active ? speed : 0;
    this.wind.gain.setTargetAtTime(Math.min(0.22, (s / 60) ** 2 * 0.2), t, 0.1);
    this.windFilter.frequency.setTargetAtTime(300 + s * 18, t, 0.1);
    this.rumble.gain.setTargetAtTime(active ? Math.min(0.25, rough * Math.min(1, speed / 15) * 0.3) : 0, t, 0.08);
    this.roar.gain.setTargetAtTime(Math.min(0.085, (s / 55) * 0.075) * (1 - rough * 0.5), t, 0.1);
    this.roarFilter.frequency.setTargetAtTime(210 + s * 8, t, 0.1);
    this.hiss.gain.setTargetAtTime(wet * Math.min(1, s / 32) * 0.06 * (inTunnel ? 0.3 : 1), t, 0.12);
    const cover = inTunnel ? 0.18 : 1;
    this.rain.gain.setTargetAtTime(rain * 0.085 * cover, t, 0.4);
    this.rainFilter.frequency.setTargetAtTime(inTunnel ? 1400 : 9000, t, 0.3);
    this.patter.gain.setTargetAtTime(active ? rain * 0.05 * cover : rain * 0.015, t, 0.4);
    this.patterDepth?.setTargetAtTime(rain * 0.018 * cover, t, 0.4);
    this.ambient.gain.setTargetAtTime(inTunnel ? 0.12 : 0.05, t, 0.3);
    this.reverbSend.gain.setTargetAtTime(inTunnel ? 0.55 : 0.035, t, 0.25);
    this.setLoop('rain', rain * 0.5 * cover);
    this.setLoop('city', inTunnel ? 0.05 : 0.22);
    if (active && !inTunnel && t > this.nextDistant) {
      if (this.nextDistant > 0) this.distant();
      this.nextDistant = t + 6 + Math.random() * 13;
    }
  }

  /** City life out of sight: a far-off horn or a car passing on another street. Local only. */
  private distant() {
    if (!this.c) return;
    const c = this.c, t = c.currentTime;
    const pan = new StereoPannerNode(c, { pan: Math.random() * 1.6 - 0.8 });
    const lp = new BiquadFilterNode(c, { type: 'lowpass', frequency: 750 });
    lp.connect(pan).connect(this.envBus);
    if (Math.random() < 0.45) {
      const base = 300 + Math.random() * 140, dur = 0.25 + Math.random() * 0.6;
      const g = new GainNode(c, { gain: 0 });
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.02, t + 0.03);
      g.gain.setTargetAtTime(0, t + dur, 0.08);
      for (const f of [base, base * 1.26]) { const o = new OscillatorNode(c, { type: 'square', frequency: f }); o.connect(g); o.start(t); o.stop(t + dur + 0.6); }
      g.connect(lp);
    } else {
      // A car passing: band of noise that swells, drops in pitch and fades.
      const src = c.createBufferSource();
      src.buffer = noise(c);
      const bp = new BiquadFilterNode(c, { type: 'bandpass', frequency: 520, Q: 0.9 });
      bp.frequency.setValueAtTime(560, t);
      bp.frequency.linearRampToValueAtTime(330, t + 3.2);
      const g = new GainNode(c, { gain: 0 });
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.05, t + 1.4);
      g.gain.linearRampToValueAtTime(0, t + 3.4);
      lp.frequency.value = 1400;
      src.connect(bp).connect(g).connect(lp);
      pan.pan.setValueAtTime(pan.pan.value, t);
      pan.pan.linearRampToValueAtTime(-pan.pan.value, t + 3.4);
      src.start(t, Math.random());
      src.stop(t + 3.6);
    }
  }

  // ------------------------------------------------------------- one-shots
  private tone(freq: number, dur: number, type: OscillatorType, vol: number, at = 0, bus?: AudioNode) {
    if (!this.c) return;
    const c = this.c;
    const t = c.currentTime + at;
    const o = new OscillatorNode(c, { type, frequency: freq });
    const g = new GainNode(c, { gain: 0 });
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.008);
    g.gain.setTargetAtTime(0, t + dur * 0.5, dur * 0.35);
    o.connect(g).connect(bus ?? this.sfxBus);
    o.start(t);
    o.stop(t + dur + 0.5);
  }
  private noiseHit(dur: number, freq: number, vol: number, type: BiquadFilterType = 'lowpass', bus?: AudioNode, at = 0, q = 1) {
    if (!this.c) return;
    const c = this.c;
    const t = c.currentTime + at;
    const s = c.createBufferSource();
    s.buffer = noise(c);
    const f = new BiquadFilterNode(c, { type, frequency: freq, Q: q });
    const g = new GainNode(c, { gain: 0 });
    g.gain.setValueAtTime(vol, t);
    g.gain.setTargetAtTime(0, t + dur * 0.2, dur * 0.35);
    s.connect(f).connect(g).connect(bus ?? this.sfxBus);
    s.start(t, Math.random());
    s.stop(t + dur + 0.3);
  }

  click() { this.tone(1400, 0.04, 'triangle', 0.05); }
  hover() { this.tone(2200, 0.02, 'sine', 0.015); }
  purchase() { this.tone(1318, 0.12, 'triangle', 0.08); this.tone(1760, 0.25, 'triangle', 0.08, 0.08); if (this.c) this.playSample('wrench', this.sfxBus, 0.45, 0.95 + Math.random() * 0.1); }
  /** Workshop room tone while the garage is open (generated loop; silent without the file). */
  garage(on: boolean) { this.setLoop('garage', on ? 0.35 : 0); }
  refund() { this.tone(880, 0.12, 'triangle', 0.06); this.tone(660, 0.2, 'triangle', 0.05, 0.08); }
  error() { this.tone(180, 0.18, 'square', 0.05); this.tone(150, 0.2, 'square', 0.05, 0.1); }
  countdown(n: number) { if (n === 3) this.playSample('engine-start', this.engineBus, 0.45); if (n > 0) this.tone(660, 0.25, 'square', 0.08); else { this.tone(990, 0.7, 'square', 0.09); this.tone(1320, 0.7, 'sine', 0.05); } }
  checkpoint() { this.tone(1046, 0.12, 'sine', 0.07); this.tone(1568, 0.2, 'sine', 0.06, 0.07); }
  lap(best: boolean) { [784, 988, 1175, best ? 1568 : 1175].forEach((f, i) => this.tone(f, 0.18, 'triangle', 0.07, i * 0.09)); }
  finish(position: number) {
    const notes = position === 1 ? [523, 659, 784, 1046, 1318, 1568] : position <= 3 ? [523, 659, 784, 1046] : [440, 523, 659];
    notes.forEach((f, i) => { this.tone(f, 0.35, 'square', 0.05, i * 0.12); this.tone(f * 0.5, 0.35, 'triangle', 0.05, i * 0.12); });
  }
  wrongWay() { this.tone(330, 0.15, 'sawtooth', 0.04); }
  /**
   * Impact. With a world position the sound is placed in 3D (panned and attenuated by distance
   * from the camera); without one it plays centred. Layers: body thud, sheet-metal crunch at
   * panel resonances, and breaking glass on hard hits.
   */
  collision(speed: number, at?: { x: number; y: number; z: number }) {
    if (!this.c) return;
    const c = this.c;
    const vol = Math.min(0.55, (speed / 25) * 0.45);
    if (vol < 0.012) return;
    let bus: AudioNode = this.sfxBus;
    if (at) {
      const pan = new PannerNode(c, { panningModel: 'equalpower', distanceModel: 'inverse', refDistance: 6, maxDistance: 300, rolloffFactor: 1.3, positionX: at.x, positionY: at.y, positionZ: at.z });
      pan.connect(this.sfxBus);
      setTimeout(() => pan.disconnect(), 2500);
      bus = pan;
    }
    const hard = speed > 12;
    if (this.playSample(hard ? 'impact-heavy' : 'impact-light', bus, Math.min(1, vol * 2.2), 0.9 + Math.random() * 0.25)) {
      if (speed > 17) this.playSample('glass', bus, Math.min(1, vol * 1.6), 0.9 + Math.random() * 0.2);
      return;
    }
    this.noiseHit(0.35 + speed * 0.01, 900, vol, 'lowpass', bus);
    this.tone(70 + Math.random() * 30, 0.25, 'sine', vol * 0.9, 0, bus);
    // Sheet metal: short ringing bands.
    const bands = hard ? 4 : 2;
    for (let i = 0; i < bands; i++) this.noiseHit(0.12 + Math.random() * 0.12, 700 + Math.random() * 2400, vol * 0.5, 'bandpass', bus, i * 0.018, 7 + Math.random() * 6);
    if (hard) this.noiseHit(0.5, 4500, vol * 0.4, 'highpass', bus);
    if (speed > 17) for (let i = 0; i < 7; i++) this.tone(2800 + Math.random() * 4200, 0.06 + Math.random() * 0.08, 'sine', vol * 0.09, 0.05 + Math.random() * 0.45, bus);
  }
  reset() { this.tone(500, 0.1, 'sine', 0.05); this.tone(800, 0.15, 'sine', 0.05, 0.08); }
  /** Distant thunder: a low rumble with a slow tail, a moment after the flash. */
  thunder() {
    if (!this.c) return;
    if (this.playSample('thunder', this.envBus, 0.8, 0.9 + Math.random() * 0.2)) return;
    const c = this.c;
    const t = c.currentTime + 0.5 + Math.random() * 1.2;
    const s = c.createBufferSource();
    s.buffer = noise(c);
    s.loop = true;
    const f = new BiquadFilterNode(c, { type: 'lowpass', frequency: 160, Q: 0.6 });
    f.frequency.setTargetAtTime(60, t + 0.4, 1.2);
    const g = new GainNode(c, { gain: 0 });
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.5, t + 0.08);
    g.gain.setTargetAtTime(0.18, t + 0.2, 0.3);
    g.gain.setTargetAtTime(0, t + 1.2, 1.1);
    s.connect(f).connect(g).connect(this.envBus);
    s.start(t, Math.random());
    s.stop(t + 6);
  }
  // ------------------------------------------------------------- generated samples (optional)
  /**
   * Registers optional sample files (id → variant URLs) from the asset manifest. Nothing here is
   * required: every sound has a synthesised version, and samples only replace or layer over it
   * once they have decoded.
   */
  registerSamples(urls: Record<string, string[]>) {
    for (const [id, list] of Object.entries(urls)) {
      // Music streams; everything else is short and decoded once.
      if (id.startsWith('music-')) { if (list[0]) this.trackUrls[id] = list[0]; }
      else this.sampleUrls[id] = list;
    }
    void this.decodeSamples();
    // Music registered after start-up: switch from the generative loop now.
    if (this.c) this.setMusic(this.musicKind, true);
  }

  /**
   * A generated clip ready to loop: a usable stretch is cut out (the skid recording starts
   * quietly), engine loops are brought to one loudness so the cross-fades stay level, and the
   * seam is cross-faded. Prepared once; null until decoded.
   */
  private loopBuffer(id: string): AudioBuffer | null {
    if (this.prepared.has(id)) return this.prepared.get(id)!;
    const src = this.samples.get(id)?.[0];
    if (!this.c || !src) return null;
    const c = this.c;
    const [a, b] = LOOP_TRIM[id] ?? [0.03, src.duration];
    const from = Math.floor(a * src.sampleRate), to = Math.min(src.length, Math.floor(b * src.sampleRate));
    let buf = c.createBuffer(src.numberOfChannels, Math.max(1, to - from), src.sampleRate);
    let sum = 0;
    for (let ch = 0; ch < src.numberOfChannels; ch++) {
      const d = src.getChannelData(ch).subarray(from, to);
      buf.getChannelData(ch).set(d);
      for (let i = 0; i < d.length; i++) sum += d[i] * d[i];
    }
    const rms = Math.sqrt(sum / (buf.length * buf.numberOfChannels));
    if (id.startsWith('engine-') && rms > 1e-4) {
      const k = Math.min(4, 0.2 / rms);
      for (let ch = 0; ch < buf.numberOfChannels; ch++) { const d = buf.getChannelData(ch); for (let i = 0; i < d.length; i++) d[i] *= k; }
    }
    buf = seamless(c, buf);
    this.prepared.set(id, buf);
    return buf;
  }

  private async decodeSamples() {
    const c = this.c;
    if (!c) return;
    for (const [id, list] of Object.entries(this.sampleUrls)) {
      if (this.samples.has(id)) continue;
      const out: AudioBuffer[] = [];
      this.samples.set(id, out);
      for (const url of list) {
        try {
          const res = await fetch(url);
          if (!res.ok) continue;
          out.push(await c.decodeAudioData(await res.arrayBuffer()));
        } catch { /* missing or undecodable: synthesis stays in place */ }
      }
    }
  }

  /** Plays a generated sample if it has been loaded; returns false so callers can fall back to synthesis. */
  playSample(id: string, bus: AudioNode, vol = 1, rate = 1): boolean {
    const list = this.samples.get(id);
    if (!this.c || !list?.length) return false;
    const src = this.c.createBufferSource();
    src.buffer = list[Math.floor(Math.random() * list.length)];
    src.playbackRate.value = rate;
    const g = new GainNode(this.c, { gain: vol });
    src.connect(g).connect(bus);
    src.start();
    src.onended = () => g.disconnect();
    return true;
  }

  /** Looping ambience bed from a generated sample, layered over the synthesised bed. No-op without the file. */
  private setLoop(id: string, vol: number) {
    if (!this.c) return;
    let g = this.loops.get(id);
    if (!g) {
      const list = this.samples.get(id);
      if (!list?.length) return;
      const src = this.c.createBufferSource();
      src.buffer = seamless(this.c, list[0]);
      src.loop = true;
      g = new GainNode(this.c, { gain: 0 });
      src.connect(g).connect(this.envBus);
      src.start(0, Math.random() * src.buffer.duration);
      this.loops.set(id, g);
    }
    g.gain.setTargetAtTime(vol, this.c.currentTime, 0.4);
  }
}

/** Stretches of a loop clip to use, in seconds, where the whole clip will not do. */
const LOOP_TRIM: Record<string, [number, number]> = { skid: [2.1, 4], 'engine-v8-high': [0.5, 4] };

export const audio = new AudioSystem();
