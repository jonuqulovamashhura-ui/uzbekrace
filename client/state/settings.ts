// Local player settings (graphics, audio, controls), persisted in localStorage.

import type { GraphicsPreset, GraphicsOptions } from '../game/rendering/quality';
import type { BackendPref, GpuTier } from '../game/rendering/gpu';

export type { GraphicsPreset, GraphicsOptions, BackendPref };
export type CameraMode = 'chase' | 'close' | 'hood' | 'cockpit' | 'cinematic';
export type BindAction =
  | 'throttle' | 'brake' | 'left' | 'right' | 'handbrake' | 'nitro' | 'shiftUp' | 'shiftDown' | 'camera' | 'horn' | 'lights' | 'lookback' | 'reset' | 'map' | 'menu' | 'debug';

export interface Settings {
  graphics: GraphicsPreset;
  /** Set once the player picks a preset; until then the preset follows the detected GPU. */
  graphicsChosen: boolean;
  /** Per-option overrides on top of the preset (Advanced graphics). */
  graphicsOptions: GraphicsOptions;
  /** Rendering backend: WebGPU where available (auto), or force one. Applies on reload. */
  backend: BackendPref;
  /** Frame-rate cap in fps (0: the display's refresh rate). */
  fpsLimit: number;
  /** Lower the render resolution automatically to hold the frame rate. */
  dynamicResolution: boolean;
  volumes: { master: number; engine: number; environment: number; music: number; sfx: number };
  muted: boolean;
  bindings: Record<BindAction, string[]>;
  camera: CameraMode;
  /** Chase camera feel: distance and shake are multipliers, follow is how quickly it swings behind the car. */
  cameraFeel: { distance: number; follow: number; shake: number; fov: number };
  showFps: boolean;
  /** Decorative street life (pedestrians). Client only; traffic is a room setting. */
  cityLife: boolean;
  /** Gearbox: automatic (brake at a standstill to reverse) or manual (shift up/down yourself). */
  transmission: 'auto' | 'manual';
  /** Rear-view mirror at the top of the screen while driving. */
  mirror: boolean;
  units: 'kmh';
  touchSteering: 'buttons';
}

export const DEFAULT_BINDINGS: Record<BindAction, string[]> = {
  throttle: ['KeyW', 'ArrowUp'],
  brake: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  handbrake: ['Space'],
  nitro: ['ShiftLeft', 'ShiftRight'],
  shiftUp: ['KeyE'],
  shiftDown: ['KeyQ'],
  camera: ['KeyC'],
  horn: ['KeyH'],
  lights: ['KeyL'],
  lookback: ['KeyB'],
  reset: ['KeyR'],
  map: ['KeyM'],
  menu: ['Escape'],
  debug: ['F3', 'Backquote'],
};

export const ACTION_LABELS: Record<BindAction, string> = {
  throttle: 'Accelerate', brake: 'Brake / reverse', left: 'Steer left', right: 'Steer right', handbrake: 'Handbrake',
  nitro: 'Nitrous', shiftUp: 'Shift up (manual)', shiftDown: 'Shift down (manual)', camera: 'Change camera', horn: 'Horn', lights: 'Headlights', lookback: 'Look back', reset: 'Reset vehicle',
  map: 'Full map', menu: 'Menu', debug: 'Debug overlay',
};

/**
 * The first preset for a detected GPU tier (adaptive quality refines it from measured frame times).
 * On the WebGL 2 fallback a fast GPU starts on Medium: ANGLE spends more CPU time per draw, and High
 * runs at 35-40 fps there at 1080p on an M1 Pro, against 59 fps on WebGPU.
 */
export function presetForTier(tier: GpuTier, backend: 'webgpu' | 'webgl2' = 'webgpu'): GraphicsPreset {
  if (tier === 'high') return backend === 'webgl2' ? 'medium' : 'high';
  return tier === 'mid' ? 'medium' : 'low';
}

function detectPreset(): GraphicsPreset {
  if (typeof navigator === 'undefined') return 'medium';
  const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && innerWidth < 1100);
  if (mobile) return 'low';
  // Software rendering (no GPU, remote desktops, some VMs) can only cope with the lightest preset.
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    const name = info ? String(gl!.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    if (/swiftshader|llvmpipe|software|basic render/i.test(name)) return 'low';
  } catch { /* fall through */ }
  const cores = navigator.hardwareConcurrency ?? 4;
  return cores >= 8 ? 'high' : 'medium';
}

const KEY = 'UzbekRace:settings:v1';

export function loadSettings(): Settings {
  const base: Settings = {
    graphics: detectPreset(),
    graphicsChosen: false,
    graphicsOptions: {},
    backend: 'auto',
    fpsLimit: 0,
    dynamicResolution: true,
    volumes: { master: 0.8, engine: 0.8, environment: 0.6, music: 0.4, sfx: 0.8 },
    muted: false,
    bindings: structuredClone(DEFAULT_BINDINGS),
    camera: 'chase',
    cameraFeel: { distance: 1, follow: 1, shake: 1, fov: 1 },
    showFps: false,
    cityLife: true,
    transmission: 'auto',
    mirror: false,
    units: 'kmh',
    touchSteering: 'buttons',
  };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return base;
    const s = JSON.parse(raw) as Partial<Settings>;
    // Saves from before graphicsChosen existed: a stored preset was the player's own choice.
    if (s.graphics && s.graphicsChosen === undefined) s.graphicsChosen = true;
    return { ...base, ...s, graphicsOptions: { ...s.graphicsOptions }, volumes: { ...base.volumes, ...s.volumes }, bindings: { ...base.bindings, ...s.bindings }, cameraFeel: { ...base.cameraFeel, ...s.cameraFeel } };
  } catch {
    return base;
  }
}

export function saveSettings(s: Settings) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode */ }
}


