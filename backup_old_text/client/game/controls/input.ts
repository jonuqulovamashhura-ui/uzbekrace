// Keyboard, gamepad and touch input merged into one driving input per tick, plus one-shot actions
// (camera, reset, map...). Bindings come from settings and can be changed at runtime.

import type { BindAction } from '../../state/settings';
import type { InputFrame } from '../../../shared/protocol/binary';

export type OneShot = 'camera' | 'reset' | 'map' | 'menu' | 'debug' | 'lights' | 'shiftUp' | 'shiftDown';

export class InputManager {
  private down = new Set<string>();
  private bindings: Record<BindAction, string[]>;
  private steer = 0;
  lights = false;
  touch = { throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: false, lookback: false };
  enabled = true;
  /** Manual gearbox: the pad's bumpers shift (RB up, LB down) and nitrous stays on B. */
  manual = false;
  /** When set, the next key press is reported here instead of being handled (key rebinding). */
  capture: ((code: string) => void) | null = null;
  onShot: (a: OneShot) => void = () => {};
  lastDevice: 'keyboard' | 'gamepad' | 'touch' = 'keyboard';
  private padPrev = new Set<number>();
  private onKeyDown = (e: KeyboardEvent) => {
    if (this.capture) { e.preventDefault(); const c = this.capture; this.capture = null; c(e.code); return; }
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    this.lastDevice = 'keyboard';
    if (!this.down.has(e.code)) {
      for (const a of ['camera', 'reset', 'map', 'menu', 'debug', 'lights', 'shiftUp', 'shiftDown'] as const) {
        if (this.bindings[a]?.includes(e.code)) {
          if (a === 'lights') this.lights = !this.lights;
          if (this.enabled || a === 'menu' || a === 'debug') this.onShot(a);
        }
      }
    }
    this.down.add(e.code);
    if (this.enabled && Object.values(this.bindings).some((b) => b.includes(e.code))) e.preventDefault();
  };
  private onKeyUp = (e: KeyboardEvent) => { this.down.delete(e.code); };
  private onBlur = () => { this.down.clear(); };

  constructor(bindings: Record<BindAction, string[]>) {
    this.bindings = bindings;
    addEventListener('keydown', this.onKeyDown);
    addEventListener('keyup', this.onKeyUp);
    addEventListener('blur', this.onBlur);
  }
  setBindings(b: Record<BindAction, string[]>) { this.bindings = b; }
  private held(a: BindAction) { return this.bindings[a].some((c) => this.down.has(c)); }

  lookBack() { return this.enabled && (this.held('lookback') || this.touch.lookback || this.padButton(3)); }

  private pad(): Gamepad | null {
    const pads = navigator.getGamepads?.() ?? [];
    for (const p of pads) if (p && p.connected) return p;
    return null;
  }
  private padButton(i: number) { const p = this.pad(); return !!p && !!p.buttons[i]?.pressed; }

  /** Sample the driving input for one simulation tick (dt seconds). */
  sample(dt: number): InputFrame {
    if (!this.enabled) { this.steer = 0; return { throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: false, horn: false, lights: this.lights }; }
    let throttle = this.held('throttle') ? 1 : 0;
    let brake = this.held('brake') ? 1 : 0;
    let target = (this.held('right') ? 1 : 0) - (this.held('left') ? 1 : 0);
    let handbrake = this.held('handbrake');
    let nitro = this.held('nitro');
    const horn = this.held('horn');
    // Keyboard steering ramps in and snaps back faster, like a real wheel being centred.
    const rate = target === 0 ? 7 : Math.sign(target) !== Math.sign(this.steer) ? 9 : 4.2;
    this.steer += Math.max(-rate * dt, Math.min(rate * dt, target - this.steer));
    let steer = this.steer;
    const p = this.pad();
    if (p) {
      const ax = p.axes[0] ?? 0;
      const rt = p.buttons[7]?.value ?? 0, lt = p.buttons[6]?.value ?? 0;
      if (Math.abs(ax) > 0.12 || rt > 0.05 || lt > 0.05) this.lastDevice = 'gamepad';
      if (Math.abs(ax) > 0.12) { const s = (Math.abs(ax) - 0.12) / 0.88; steer = Math.sign(ax) * s * s * 0.6 + Math.sign(ax) * s * 0.4; }
      throttle = Math.max(throttle, rt);
      brake = Math.max(brake, lt);
      handbrake ||= !!p.buttons[0]?.pressed;
      nitro ||= !!p.buttons[1]?.pressed || (!this.manual && !!p.buttons[5]?.pressed);
      // Edge-triggered pad buttons: Y camera, Back reset, Start menu, D-pad up lights, View map,
      // and with a manual gearbox RB/LB to shift.
      const map: [number, OneShot][] = [[3, 'camera'], [8, 'reset'], [9, 'menu'], [12, 'lights'], [13, 'map']];
      if (this.manual) map.push([5, 'shiftUp'], [4, 'shiftDown']);
      for (const [b, shot] of map) {
        const on = !!p.buttons[b]?.pressed;
        if (on && !this.padPrev.has(b)) { if (shot === 'lights') this.lights = !this.lights; this.onShot(shot); }
        if (on) this.padPrev.add(b); else this.padPrev.delete(b);
      }
    }
    const t = this.touch;
    if (t.throttle || t.brake || t.steer || t.handbrake || t.nitro) this.lastDevice = 'touch';
    throttle = Math.max(throttle, t.throttle);
    brake = Math.max(brake, t.brake);
    if (t.steer) steer = t.steer;
    handbrake ||= t.handbrake;
    nitro ||= t.nitro;
    return { throttle, brake, steer: Math.max(-1, Math.min(1, steer)), handbrake, nitro, horn, lights: this.lights };
  }

  dispose() {
    removeEventListener('keydown', this.onKeyDown);
    removeEventListener('keyup', this.onKeyUp);
    removeEventListener('blur', this.onBlur);
  }
}
