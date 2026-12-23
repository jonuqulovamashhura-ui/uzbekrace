// Graphics presets, per-option overrides and the adaptive quality governor.
//
// A preset is a full set of rendering choices. The player can override any single option in
// Settings → Graphics → Advanced; `resolveQuality` merges the two. The governor watches measured
// frame times and steps a small ladder of cheap-to-change levers (render scale first, then crowd
// density, then the most expensive screen-space effects) with hysteresis, so quality never
// flickers back and forth.

export type GraphicsPreset = 'low' | 'medium' | 'high' | 'ultra' | 'cinematic';
export const PRESET_ORDER: GraphicsPreset[] = ['low', 'medium', 'high', 'ultra', 'cinematic'];

export type Level = 'off' | 'low' | 'medium' | 'high' | 'ultra';
export type AntiAliasing = 'off' | 'fxaa' | 'smaa' | 'taa';

export interface PresetConfig {
  /** Cap on the device pixel ratio (1 = CSS pixels). */
  pixelRatio: number;
  textures: 'low' | 'high';
  anisotropy: number;
  shadows: boolean;
  shadowMap: number;
  shadowRange: number;
  /** Cascaded shadow maps (1 = a single map that follows the car). */
  cascades: number;
  bloom: boolean;
  /** Ambient occlusion: off, or the fraction of the frame it is computed at. */
  ao: number;
  aa: AntiAliasing;
  /** off, a cheap radial speed blur, or per-pixel velocity blur. */
  motionBlur: 'off' | 'speed' | 'velocity';
  /** Screen-space reflections: off, or the fraction of the frame they are traced at. */
  ssr: number;
  dof: boolean;
  /** Height fog with sun in-scattering and light shafts. */
  volumetric: boolean;
  /** Auto exposure (eye adaptation in tunnels and at night). */
  exposure: boolean;
  viewDistance: number;
  terrainStep: number;
  propDistance: number;
  fog: number;
  carLights: number;
  /** GPU particle budget (smoke, spray, dust, sparks). */
  particles: number;
  /** Rain: drop count multiplier; splashes and windscreen drops above 'low'. */
  weather: 'low' | 'high';
  vegetation: number;
  /** Pedestrians simulated around the camera. */
  pedestrians: number;
  /** Near pedestrians drawn as full skinned characters (the rest use the GPU crowd). */
  nearCharacters: number;
  characters: 'low' | 'medium' | 'high';
}

export const PRESETS: Record<GraphicsPreset, PresetConfig> = {
  low: { pixelRatio: 0.85, textures: 'low', anisotropy: 2, shadows: false, shadowMap: 1024, shadowRange: 50, cascades: 1, bloom: false, ao: 0, aa: 'fxaa', motionBlur: 'off', ssr: 0, dof: false, volumetric: false, exposure: false, viewDistance: 650, terrainStep: 4, propDistance: 220, fog: 1.5, carLights: 0, particles: 1500, weather: 'low', vegetation: 0.6, pedestrians: 24, nearCharacters: 0, characters: 'low' },
  medium: { pixelRatio: 1, textures: 'high', anisotropy: 4, shadows: true, shadowMap: 2048, shadowRange: 70, cascades: 1, bloom: true, ao: 0, aa: 'smaa', motionBlur: 'speed', ssr: 0, dof: false, volumetric: false, exposure: true, viewDistance: 1000, terrainStep: 2, propDistance: 380, fog: 1.1, carLights: 2, particles: 4000, weather: 'high', vegetation: 0.85, pedestrians: 60, nearCharacters: 4, characters: 'medium' },
  high: { pixelRatio: 1.25, textures: 'high', anisotropy: 8, shadows: true, shadowMap: 2048, shadowRange: 95, cascades: 3, bloom: true, ao: 0.5, aa: 'taa', motionBlur: 'velocity', ssr: 0, dof: false, volumetric: true, exposure: true, viewDistance: 1500, terrainStep: 2, propDistance: 600, fog: 0.9, carLights: 2, particles: 8000, weather: 'high', vegetation: 1, pedestrians: 100, nearCharacters: 8, characters: 'high' },
  ultra: { pixelRatio: 2, textures: 'high', anisotropy: 16, shadows: true, shadowMap: 4096, shadowRange: 130, cascades: 3, bloom: true, ao: 0.67, aa: 'taa', motionBlur: 'velocity', ssr: 0.5, dof: false, volumetric: true, exposure: true, viewDistance: 2400, terrainStep: 1, propDistance: 900, fog: 0.75, carLights: 4, particles: 16000, weather: 'high', vegetation: 1.2, pedestrians: 150, nearCharacters: 12, characters: 'high' },
  cinematic: { pixelRatio: 2, textures: 'high', anisotropy: 16, shadows: true, shadowMap: 4096, shadowRange: 160, cascades: 4, bloom: true, ao: 1, aa: 'taa', motionBlur: 'velocity', ssr: 1, dof: true, volumetric: true, exposure: true, viewDistance: 3000, terrainStep: 1, propDistance: 1100, fog: 0.7, carLights: 6, particles: 32000, weather: 'high', vegetation: 1.4, pedestrians: 200, nearCharacters: 16, characters: 'high' },
};

/** Player overrides; anything left undefined follows the preset. */
export interface GraphicsOptions {
  renderScale?: number; // 0.5..2 (pixel-ratio cap)
  textures?: 'low' | 'high';
  shadows?: Level; // off/low/medium/high/ultra
  reflections?: Level; // off/low (probes only)/medium/high/ultra (SSR scale)
  aa?: AntiAliasing;
  ao?: Level;
  motionBlur?: 'off' | 'speed' | 'velocity';
  volumetric?: boolean;
  dof?: boolean;
  weather?: 'low' | 'high';
  vegetation?: number; // 0.5..1.5
  pedestrians?: number; // 0..1.5 multiplier
  characters?: 'low' | 'medium' | 'high';
  viewDistance?: number; // 0.6..1.4 multiplier
}

const SHADOW: Record<Exclude<Level, 'off'>, [number, number, number]> = { low: [1024, 60, 1], medium: [2048, 80, 1], high: [2048, 100, 3], ultra: [4096, 140, 4] };
const AO: Record<Level, number> = { off: 0, low: 0.5, medium: 0.5, high: 0.67, ultra: 1 };
const SSR: Record<Level, number> = { off: 0, low: 0, medium: 0, high: 0.5, ultra: 1 };

export function resolveQuality(preset: GraphicsPreset, o: GraphicsOptions = {}): PresetConfig {
  const p = { ...PRESETS[preset] };
  if (o.renderScale) p.pixelRatio = clamp(o.renderScale, 0.5, 2);
  if (o.textures) { p.textures = o.textures; p.anisotropy = o.textures === 'low' ? 2 : Math.max(p.anisotropy, 8); }
  if (o.shadows) {
    p.shadows = o.shadows !== 'off';
    if (o.shadows !== 'off') [p.shadowMap, p.shadowRange, p.cascades] = SHADOW[o.shadows];
  }
  if (o.reflections) p.ssr = SSR[o.reflections];
  if (o.aa) p.aa = o.aa;
  if (o.ao) p.ao = AO[o.ao];
  if (o.motionBlur) p.motionBlur = o.motionBlur;
  if (o.volumetric !== undefined) p.volumetric = o.volumetric;
  if (o.dof !== undefined) p.dof = o.dof;
  if (o.weather) p.weather = o.weather;
  if (o.vegetation) p.vegetation = clamp(o.vegetation, 0.3, 1.6);
  if (o.pedestrians !== undefined) { p.pedestrians = Math.round(PRESETS.high.pedestrians * clamp(o.pedestrians, 0, 2)); p.nearCharacters = Math.min(p.nearCharacters || 6, p.pedestrians); }
  if (o.characters) p.characters = o.characters;
  if (o.viewDistance) { const k = clamp(o.viewDistance, 0.5, 1.5); p.viewDistance *= k; p.propDistance *= k; }
  return p;
}

/** Options that change the world's geometry (the city is rebuilt when they change). */
export function worldKey(p: PresetConfig) {
  return `${p.terrainStep}|${p.propDistance}|${p.viewDistance}|${p.shadows}|${p.vegetation}|${p.textures}|${p.anisotropy}`;
}

function clamp(v: number, a: number, b: number) { return Math.min(b, Math.max(a, v)); }

// ---------------------------------------------------------------------------------- governor

export interface GovernorState {
  /** Render scale multiplier on top of the preset's pixel ratio (0.6..1). */
  scale: number;
  /** Crowd density multiplier (0.4..1). */
  crowd: number;
  /** Expensive screen effects dropped (SSR, then AO resolution) while true. */
  shed: number;
}

/**
 * Adaptive quality. Fed with one frame time per frame; every window (1 s) it compares the
 * window's 90th-percentile frame time with the target. Over budget steps quality down at once;
 * under budget only steps back up after a run of calm windows, and that run grows after every
 * step down, so the governor settles instead of oscillating. Changes are small (10% of render
 * scale, 15% of crowd) so they are not visible as pops.
 */
export class QualityGovernor {
  state: GovernorState = { scale: 1, crowd: 1, shed: 0 };
  enabled = true;
  /** Target frame time in ms (16.7 for 60 Hz; follows the frame limit). */
  targetMs = 1000 / 60;
  /**
   * Measured GPU time per frame in ms, or -1 when the backend cannot measure the whole frame. A
   * slow frame whose GPU work is well inside the budget is limited by the CPU (draw submission,
   * game logic), where a lower resolution or cheaper screen effects only blur the picture: then
   * only the crowd is thinned.
   */
  gpuMs = -1;
  private win: number[] = [];
  private winStart = 0;
  private calm = 0;
  private wait = 4;
  private hold = 3;
  private slowRun = 0;
  /** Number of quality changes so far (for the overlay and tests). */
  changes = 0;

  reset() { this.state = { scale: 1, crowd: 1, shed: 0 }; this.win = []; this.winStart = 0; this.calm = 0; this.wait = 4; this.hold = 3; this.slowRun = 0; }

  /** Returns true when the state changed this call. */
  push(frameMs: number, now: number): boolean {
    if (!this.enabled) return false;
    if (frameMs <= 0) return false;
    // A lone long frame is a stall or a tab switch, and is ignored. Long frames in a row are a
    // machine that is simply that slow (software rendering): they count, capped at a second.
    if (frameMs > 250) {
      if (++this.slowRun < 3) { this.win = []; this.winStart = now; return false; }
      frameMs = Math.min(frameMs, 1000);
    } else this.slowRun = 0;
    if (!this.winStart) this.winStart = now;
    this.win.push(frameMs);
    if (now - this.winStart < 1000) return false;
    const sorted = this.win.sort((a, b) => a - b);
    const p90 = sorted[Math.floor(sorted.length * 0.9)];
    this.win = [];
    this.winStart = now;
    if (this.hold > 0) { this.hold--; return false; }
    const s = this.state;
    const over = p90 > this.targetMs * 1.18;
    const room = p90 < this.targetMs * 0.92;
    let changed = false;
    if (over) {
      this.calm = 0;
      this.wait = Math.min(40, Math.round(this.wait * 1.6));
      const big = p90 > this.targetMs * 1.6;
      const cpuBound = this.gpuMs >= 0 && this.gpuMs < this.targetMs * 0.6;
      if (s.scale > 0.6 && !cpuBound) { s.scale = round(Math.max(0.6, s.scale - (big ? 0.2 : 0.1))); changed = true; }
      else if (s.crowd > 0.4) { s.crowd = round(Math.max(0.4, s.crowd - 0.15)); changed = true; }
      else if (s.shed < 2 && !cpuBound) { s.shed++; changed = true; }
    } else if (room) {
      if (++this.calm >= this.wait) {
        this.calm = 0;
        if (s.shed > 0) { s.shed--; changed = true; }
        else if (s.crowd < 1) { s.crowd = round(Math.min(1, s.crowd + 0.15)); changed = true; }
        else if (s.scale < 1) { s.scale = round(Math.min(1, s.scale + 0.1)); changed = true; }
      }
    } else this.calm = 0;
    if (changed) { this.hold = 2; this.changes++; }
    return changed;
  }
}

function round(v: number) { return Math.round(v * 100) / 100; }

/** Rolling frame-time statistics for the performance overlay. */
export class FrameStats {
  private buf: Float32Array;
  private n = 0;
  private i = 0;
  constructor(size = 240) { this.buf = new Float32Array(size); }
  push(ms: number) { this.buf[this.i] = ms; this.i = (this.i + 1) % this.buf.length; this.n = Math.min(this.n + 1, this.buf.length); }
  summary() {
    if (!this.n) return { avg: 0, p50: 0, p95: 0, p99: 0, max: 0 };
    const a = Array.from(this.buf.subarray(0, this.n)).sort((x, y) => x - y);
    const at = (q: number) => a[Math.min(a.length - 1, Math.floor(a.length * q))];
    return { avg: a.reduce((s, v) => s + v, 0) / a.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: a[a.length - 1] };
  }
}
