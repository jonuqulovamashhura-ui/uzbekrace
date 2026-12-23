// Rendering backend and post-processing.
//
// One renderer, two backends: Three.js `WebGPURenderer` drives WebGPU where the browser offers a
// real adapter and falls back to its own WebGL 2 backend everywhere else (or when the player picks
// WebGL in Settings). Every material in the game is a node material (TSL), so the same shaders
// compile to WGSL or GLSL. The post chain is built from TSL nodes per graphics preset:
//
//   scene pass (MRT: colour, normals, velocity, metal/rough as needed)
//     → ambient occlusion (GTAO, reduced resolution)
//     → screen-space reflections (wet roads, paint, glass; Ultra and Cinematic)
//     → temporal anti-aliasing (TRAA) or nothing yet
//     → motion blur (per-pixel velocity) or a cheap radial speed blur
//     → bloom (only light above a threshold, capped per pixel)
//     → eye adaptation (exposure follows the scene's average luminance)
//     → filmic tone mapping → colour grade (saturation, contrast, vignette, grain)
//     → SMAA or FXAA when TAA is off.

import * as THREE from 'three';
import { BlendMode, WebGPURenderer, RenderPipeline, RenderTarget, MeshBasicNodeMaterial, QuadMesh } from 'three/webgpu';
import {
  pass, output, normalView, normalWorld, velocity, packNormalToRGB, unpackRGBToNormal, sample, renderOutput, convertToTexture,
  uniform, vec2, vec3, vec4, float, Fn, uv, screenUV, luminance, mix, smoothstep, max, min, length, fract, sin, dot, clamp,
  metalness, roughness, Loop, int, texture, exp, log, pow, select,
} from 'three/tsl';
import { ao } from 'three/examples/jsm/tsl/display/GTAONode.js';
import { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js';
import { traa } from 'three/examples/jsm/tsl/display/TRAANode.js';
import { smaa } from 'three/examples/jsm/tsl/display/SMAANode.js';
import { fxaa } from 'three/examples/jsm/tsl/display/FXAANode.js';
import { ssr } from 'three/examples/jsm/tsl/display/SSRNode.js';
import { dof } from 'three/examples/jsm/tsl/display/DepthOfFieldNode.js';
import { motionBlur } from 'three/examples/jsm/tsl/display/MotionBlur.js';
import type { Node } from 'three/webgpu';
import { resolveQuality, PRESETS, QualityGovernor, FrameStats, type GraphicsOptions, type GraphicsPreset, type PresetConfig } from './quality';
import { pickBackend, type Backend, type BackendPref, type GpuCaps } from './gpu';
import { sceneMRT } from './tsl';

export { PRESETS };
export type { PresetConfig };

/** The most light above the bloom threshold that one pixel may feed into the bloom (HDR units). */
const BLOOM_CAP = 2.5;
/** Longest motion-blur streak, as a fraction of the screen. */
const MOTION_CAP = 0.016;

/**
 * Works around a three.js (r187) bug in compileAsync. Each queued object is built with the state
 * of the call that queued it, but between objects (and while a shader build yields) the renderer
 * goes back to its current state, and the render target given to the call is not put back: only
 * the canvas's own frame-buffer target is. Shaders built after the first yield then read whatever
 * target is current (usually none): their outputs do not match the target they were compiled for,
 * so the pipelines are built again, mid-frame, when first drawn (or the build fails outright with
 * an empty output struct). Here the call's target is current for exactly those builds.
 */
function keepCompileTarget(renderer: WebGPURenderer) {
  type State = { useFrameBufferTarget: boolean; renderTarget: THREE.RenderTarget | null; swapped?: THREE.RenderTarget | null | undefined };
  const r = renderer as unknown as { _renderTarget: THREE.RenderTarget | null; _precompilationState: State | null; _beginPreCompile(s: State): void; _finishPreCompile(): void };
  if (typeof r._beginPreCompile !== 'function' || typeof r._finishPreCompile !== 'function') return;
  const begin = r._beginPreCompile.bind(r), finish = r._finishPreCompile.bind(r);
  r._beginPreCompile = (st) => {
    st.swapped = undefined;
    if (!st.useFrameBufferTarget && st.renderTarget !== r._renderTarget) { st.swapped = r._renderTarget; r._renderTarget = st.renderTarget; }
    begin(st);
  };
  r._finishPreCompile = () => {
    const st = r._precompilationState;
    finish();
    if (st && st.swapped !== undefined) { r._renderTarget = st.swapped; st.swapped = undefined; }
  };
}

/**
 * For a compile: every level of detail shown and nothing frustum-culled under `root`, so the
 * compile covers what the camera will see later, not only what it sees now (for the mirror,
 * without what reads the scene depth). Returns the undo.
 */
function showWhole(root: THREE.Object3D, mirror = false): () => void {
  const undo: (() => void)[] = [];
  root.traverse((o) => {
    // Left out of the mirror's compile (see Effects: soft particles read the scene depth).
    if (mirror && o.userData.readsDepth && o.visible) { o.visible = false; undo.push(() => { o.visible = true; }); }
    const lod = o as THREE.LOD;
    if (lod.isLOD) {
      const auto = lod.autoUpdate;
      lod.autoUpdate = false;
      undo.push(() => { lod.autoUpdate = auto; });
      for (const { object } of lod.levels) { const v = object.visible; object.visible = true; undo.push(() => { object.visible = v; }); }
    }
    const m = o as THREE.Mesh;
    if (m.isMesh || (o as THREE.Points).isPoints || (o as THREE.Sprite).isSprite) { const f = o.frustumCulled; o.frustumCulled = false; undo.push(() => { o.frustumCulled = f; }); }
  });
  return () => { for (let k = undo.length - 1; k >= 0; k--) undo[k](); };
}

/**
 * three.js keeps one render context per render target, output set and call depth, and builds each
 * object's shader nodes per context. The scene pass renders nested inside the post-processing
 * renders (depth 3 with the High pipeline), the mirror at the top level (0), but a background
 * compileAsync starts at depth -1:
 * its contexts were never the frame's, so every object it compiled had its nodes built again on
 * first draw (~7 ms each; the pipelines themselves were shared). This records the depth each
 * target is really rendered at, for the compiles to use (Renderer.atDepth).
 */
function trackContextDepth(renderer: WebGPURenderer, depths: WeakMap<object, number>) {
  type Contexts = { get(rt: object | null, mrt: unknown, depth: number, camera: unknown): unknown };
  const r = renderer as unknown as { _renderContexts?: Contexts; _precompilationState: unknown };
  const contexts = r._renderContexts;
  if (!contexts || typeof contexts.get !== 'function') return;
  const get = contexts.get.bind(contexts);
  contexts.get = (rt, mrt, depth, camera) => {
    if (rt && r._precompilationState == null) depths.set(rt, depth);
    return get(rt, mrt, depth, camera);
  };
}

/** Width : height of the rear-view mirror. */
export const MIRROR_ASPECT = 3.3;

type TNode = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export class Renderer {
  readonly renderer: WebGPURenderer;
  /** The backend asked for: WebGPU unless the player or the probe ruled it out (three.js still falls back to WebGL 2 if the device request fails). */
  readonly requested: Backend;
  /** Resolves once the GPU device or GL context is ready. */
  readonly ready: Promise<void>;
  private pipeline: RenderPipeline | null = null;
  private scenePass: TNode | null = null;
  preset: PresetConfig;
  presetName: GraphicsPreset;
  options: GraphicsOptions;
  readonly governor = new QualityGovernor();
  readonly frames = new FrameStats(240);
  /** Adaptive quality on/off (also gates dynamic resolution). */
  dynamic = true;
  /** Render scale applied on top of the preset's pixel ratio by the governor. */
  scale = 1;
  /** Frame limit in fps (0: display rate). */
  fpsLimit = 0;
  private width = 1;
  private height = 1;
  /** Live post-processing parameters (uniforms, so changing them never recompiles). */
  private u = {
    saturation: uniform(1.06), contrast: uniform(0.3), vignette: uniform(0.28), grainTime: uniform(0),
    bloomStrength: uniform(0.3), bloomThreshold: uniform(6), speedBlur: uniform(0), motion: uniform(0.3),
    exposureKey: uniform(1), adapt: uniform(1), adaptOn: uniform(0), aoMix: uniform(0.75), ssrMix: uniform(1),
    focus: uniform(8), focal: uniform(45), bokeh: uniform(0.45), wet: uniform(0),
  };
  private aoNode: TNode | null = null;
  private ssrNode: TNode | null = null;
  private bloomNode: TNode | null = null;
  /** Eye adaptation: luminance is reduced to one value on the GPU and eased there; no readback. */
  private eye: { lum: RenderTarget; adapted: [RenderTarget, RenderTarget]; quad: QuadMesh; lumMat: MeshBasicNodeMaterial; adaptMat: MeshBasicNodeMaterial; src: TNode; prev: TNode; idx: number; dt: TNode } | null = null;
  private gpuMs = -1;
  private gpuFrames = 0;
  private resolving = false;
  readonly caps: GpuCaps | null;

  constructor(readonly canvas: HTMLCanvasElement, preset: GraphicsPreset, private scene: THREE.Scene, private camera: THREE.PerspectiveCamera, opts: { backend?: BackendPref; caps?: GpuCaps | null; options?: GraphicsOptions } = {}) {
    this.caps = opts.caps ?? null;
    // Without a probe result, 'auto' lets three.js try WebGPU and fall back to WebGL 2 by itself.
    this.requested = opts.backend === 'webgl' ? 'webgl2' : this.caps ? pickBackend(opts.backend ?? 'auto', this.caps) : 'webgpu';
    this.presetName = preset;
    this.options = opts.options ?? {};
    this.preset = resolveQuality(preset, this.options);
    this.renderer = new WebGPURenderer({
      canvas, antialias: false, powerPreference: 'high-performance', stencil: false,
      forceWebGL: this.requested === 'webgl2',
      // GPU timer queries where the adapter has them (WebGPU timestamp-query, or the WebGL timer extension).
      trackTimestamp: true,
    });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.info.autoReset = false;
    keepCompileTarget(this.renderer);
    this.ready = this.renderer.init().then(() => { trackContextDepth(this.renderer, this.depths); this.configure(preset, this.options); });
  }

  /** The backend actually running (WebGPU can still fail at init and fall back). */
  get activeBackend(): Backend {
    const b = (this.renderer as unknown as { backend: { isWebGPUBackend?: boolean } }).backend;
    return b?.isWebGPUBackend ? 'webgpu' : 'webgl2';
  }

  configure(preset: GraphicsPreset, options: GraphicsOptions = this.options) {
    this.presetName = preset;
    this.options = options;
    this.preset = resolveQuality(preset, options);
    this.scale = 1;
    this.governor.reset();
    this.applyPixelRatio();
    this.renderer.shadowMap.enabled = this.preset.shadows;
    this.buildPipeline();
    this.resize(this.width, this.height);
  }

  private applyPixelRatio() {
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.preset.pixelRatio) * this.scale);
  }

  /** Effects shed by the governor (2: no SSR, 1+: AO at a lower resolution). */
  private get shed() { return this.governor.state.shed; }

  private buildPipeline() {
    this.pipeline?.dispose();
    this.disposeEye();
    const p = this.preset, u = this.u, camera = this.camera;
    const scenePass = pass(this.scene, camera) as TNode;
    this.scenePass = scenePass;
    const ssrOn = p.ssr > 0 && this.shed < 2;
    const taa = p.aa === 'taa';
    const needVel = taa || p.motionBlur === 'velocity';
    const needNormal = p.ao > 0 || ssrOn;
    const targets: Record<string, Node> = { output };
    if (needNormal) targets.normal = packNormalToRGB(normalView);
    if (needVel) targets.velocity = velocity;
    // Screen-space reflections only on surfaces that face up (wet road, puddles, bonnets and roofs):
    // a ray from a glass facade mostly leaves the screen or hits the sky, which shows as white
    // speckle, and the facades already reflect the environment map. Elsewhere the roughness written
    // here is 1, which SSR skips.
    if (ssrOn) targets.metalrough = vec2(metalness, mix(float(1), roughness, smoothstep(0.6, 0.9, normalWorld.y)));
    if (Object.keys(targets).length > 1) {
      const m = sceneMRT(targets);
      // Extra targets blend like the colour (opaque: overwrite). See keepSceneTargets().
      for (const k of Object.keys(targets)) if (k !== 'output') m.setBlendMode(k, new BlendMode(THREE.MaterialBlending));
      scenePass.setMRT(m);
    }
    const color = scenePass.getTextureNode('output') as TNode;
    const depth = scenePass.getTextureNode('depth') as TNode;
    const vel = needVel ? scenePass.getTextureNode('velocity') as TNode : null;
    let normal: TNode | null = null;
    if (needNormal) {
      const nt = scenePass.getTextureNode('normal') as TNode;
      normal = sample((c: TNode) => unpackRGBToNormal(nt.sample(c))) as TNode;
    }
    let hdr: TNode = color;
    this.aoNode = null;
    if (p.ao > 0 && normal) {
      const a = ao(depth, normal, camera) as TNode;
      a.resolutionScale = this.shed >= 1 ? Math.min(0.5, p.ao) : p.ao;
      a.radius.value = 0.6; a.distanceExponent.value = 1.2; a.thickness.value = 1.5; a.samples.value = p.ao >= 1 ? 16 : 10;
      this.aoNode = a;
      // Soft overlays (contact shadows, light pools, rain) write no depth, so they never occlude.
      hdr = vec4(color.rgb.mul(mix(float(1), a.getTextureNode().r, u.aoMix)), color.a) as TNode;
    }
    this.ssrNode = null;
    if (ssrOn && normal) {
      const mr = scenePass.getTextureNode('metalrough') as TNode;
      // SSR samples its colour input along each ray, so it takes the scene pass's colour texture
      // (after AO, `hdr` is an expression, which cannot be sampled).
      const s = ssr(color, depth, normal, { metalnessNode: mr.r, roughnessNode: mr.g, reflectNonMetals: true, camera }) as TNode;
      // The SSR level is a fraction of the display's pixels, not of the supersampled render (Ultra
      // and Cinematic render at twice the display resolution): full-size rays there cost ~55 ms of
      // GPU time a frame at 1080p on an M1 Pro, for reflections that are blurred by roughness anyway.
      s.resolutionScale = Math.min(1, p.ssr / Math.max(1, p.pixelRatio));
      s.maxDistance.value = 60; s.thickness.value = 0.25; s.quality.value = p.ssr >= 1 ? 0.5 : 0.35; s.maxLuminance.value = 8;
      this.ssrNode = s;
      // Reflections are weighted by the surface's own Fresnel and roughness: glossy wet asphalt
      // mirrors the street at grazing angles, dry asphalt barely at all.
      const refl = s as TNode;
      hdr = vec4(hdr.rgb.add(refl.rgb.mul(refl.a).mul(u.ssrMix)), hdr.a) as TNode;
    }
    if (taa && vel) hdr = traa(hdr, depth, vel, camera) as TNode;
    if (p.motionBlur === 'velocity' && vel) {
      const src = convertToTexture(hdr) as TNode;
      // Velocity is in NDC (twice UV units). The shutter is a fraction of the frame (u.motion), and
      // the streak is capped at 1.6% of the screen, so a fast pass blurs the road's texture without
      // smearing kerbs, crossings and people into ghosts.
      const v = (vel as TNode).xy.mul(u.motion.mul(0.5));
      const len = length(v);
      const capped = v.mul(min(float(1), float(MOTION_CAP).div(max(len, 1e-5))));
      hdr = motionBlur(src, capped, int(p.aa === 'taa' && p.ao >= 1 ? 12 : 8)) as TNode;
    } else if (p.motionBlur === 'speed') {
      hdr = speedBlur(convertToTexture(hdr) as TNode, u.speedBlur) as TNode;
    }
    if (p.dof) {
      // Sharp from the car out to the near blocks (the full blur is 45 m behind the focus), so the
      // street stays readable and only the skyline softens.
      const viewZ = scenePass.getViewZNode() as TNode;
      hdr = dof(convertToTexture(hdr), viewZ, u.focus, u.focal, u.bokeh) as TNode;
    }
    this.bloomNode = null;
    if (p.bloom) {
      // Only the light above the threshold blooms, and at most BLOOM_CAP of it: a lamp just over the
      // line glows like a lamp, and the moon's pin-sharp glint on glossy paint (HDR values in the
      // tens) no longer spreads into a haze over the whole bonnet.
      // Fn bodies run when the graph is built, so bind the pre-bloom image now: `hdr` is
      // reassigned below, and reading it lazily would feed the bloom its own output.
      const pre = hdr;
      const capped = Fn(() => {
        const c = pre.rgb;
        const v = luminance(c);
        const k = min(max(v.sub(u.bloomThreshold), 0), BLOOM_CAP);
        return vec4(c.mul(k.div(max(v, 1e-4))), 1);
      })();
      const b = bloom(capped, 1, 0.45, 0) as TNode;
      b.strength = u.bloomStrength;
      this.bloomNode = b;
      hdr = vec4(hdr.rgb.add(b.rgb), hdr.a) as TNode;
    }
    if (p.exposure) hdr = this.eyeAdaptation(hdr);
    // Tone mapping and sRGB here, so the grade and the edge AA run in display space.
    let ldr = renderOutput(hdr) as TNode;
    ldr = grade(ldr, u) as TNode;
    if (!taa && p.aa === 'smaa') ldr = smaa(ldr) as TNode;
    else if (!taa && p.aa === 'fxaa') ldr = fxaa(ldr) as TNode;
    // Development views of the scene pass's buffers: ?view=velocity|normal|ao|depth
    const view = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('view') : null;
    if (view === 'velocity' && vel) ldr = vec4(vel.xy.mul(20).add(0.5), 0, 1) as TNode;
    else if (view === 'normal' && normal) ldr = vec4(normal.mul(0.5).add(0.5), 1) as TNode;
    else if (view === 'ao' && this.aoNode) ldr = vec4(vec3(this.aoNode.getTextureNode().r), 1) as TNode;
    const pipe = new RenderPipeline(this.renderer, ldr as Node);
    pipe.outputColorTransform = false;
    this.pipeline = pipe;
  }

  /**
   * Eye adaptation entirely on the GPU: the frame's log-luminance is drawn into a small target
   * and mip-reduced to one texel, then eased towards (over about a second, faster into the light)
   * in a 1×1 ping-pong target that the post chain reads. Nothing is read back to the CPU.
   */
  private eyeAdaptation(hdr: TNode): TNode {
    const u = this.u;
    const lum = new RenderTarget(64, 64, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false });
    const mk = () => new RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
    const adapted: [RenderTarget, RenderTarget] = [mk(), mk()];
    const src = convertToTexture(hdr) as TNode;
    const lumMat = new MeshBasicNodeMaterial();
    lumMat.colorNode = Fn(() => {
      // Ignore the sky's top and the HUD corners; weight the centre, where the road is.
      const c = src.sample(uv()).rgb;
      const l = log(max(luminance(c), 1e-3));
      const w = smoothstep(0.75, 0.15, length(uv().sub(vec2(0.5, 0.45))));
      return vec4(l.mul(w), w, 0, 1);
    })();
    const prevTex = texture(adapted[0].texture) as TNode;
    const lumTex = texture(lum.texture) as TNode;
    const dt = uniform(1 / 60);
    const adaptMat = new MeshBasicNodeMaterial();
    adaptMat.colorNode = Fn(() => {
      const m = lumTex.sample(vec2(0.5)).level(6);
      const avg = exp(m.r.div(max(m.g, 1e-3)));
      const prev = prevTex.sample(vec2(0.5)).r;
      const target = clamp(float(0.22).div(avg), 0.35, 2.6); // mid-grey key
      // Opening up in a dark tunnel takes longer than closing down into daylight.
      const rate = select(target.lessThan(prev), float(2.4), float(1.1));
      const k = float(1).sub(exp(dt.mul(rate).negate()));
      const next = select(prev.lessThan(0.01), target, mix(prev, target, k));
      return vec4(next, 0, 0, 1);
    })();
    this.eye = { lum, adapted, quad: new QuadMesh(lumMat), lumMat, adaptMat, src, prev: prevTex, idx: 0, dt };
    const adaptedTex = texture(adapted[1].texture) as TNode;
    this.eyeTex = adaptedTex;
    // Blend: the preset's exposure (set per time of day) times a gentle share of the adaptation.
    const k = mix(float(1), pow(adaptedTex.sample(vec2(0.5)).r, 0.55), u.adaptOn);
    return vec4(hdr.rgb.mul(k), hdr.a) as TNode;
  }

  private eyeTex: TNode | null = null;

  private runEye(dt: number) {
    const e = this.eye;
    if (!e) return;
    const r = this.renderer;
    e.dt.value = Math.min(0.1, dt);
    e.quad.material = e.lumMat;
    r.setRenderTarget(e.lum);
    e.quad.render(r);
    // Ping-pong: read last frame's value, write this frame's.
    const read = e.adapted[e.idx], write = e.adapted[1 - e.idx];
    e.prev.value = read.texture;
    e.quad.material = e.adaptMat;
    r.setRenderTarget(write);
    e.quad.render(r);
    r.setRenderTarget(null);
    if (this.eyeTex) this.eyeTex.value = write.texture;
    e.idx = 1 - e.idx;
  }

  private disposeEye() {
    if (!this.eye) return;
    this.eye.lum.dispose(); this.eye.adapted.forEach((t) => t.dispose()); this.eye.lumMat.dispose(); this.eye.adaptMat.dispose();
    this.eye = null;
    this.eyeTex = null;
  }

  setNight(night: number) {
    // The scene is HDR (sun ~9): only genuinely hot pixels bloom by day, lamps by night.
    this.u.bloomStrength.value = 0.28 + night * 0.4;
    this.u.bloomThreshold.value = 6 - night * 5;
    // Adaptation matters most at night and in tunnels; by day the time-of-day exposure is right.
    this.u.adaptOn.value = 0.6 + night * 0.4;
  }

  /** Scene-wide saturation (weather greys the picture down). */
  setGrade(saturation: number, time = 0) {
    this.u.saturation.value = saturation;
    this.u.grainTime.value = time % 17;
  }

  /** Wetness (0..1): wet roads get stronger screen-space reflections. */
  setWet(w: number) { this.u.wet.value = w; this.u.ssrMix.value = 0.6 + w * 0.5; }

  setSpeedBlur(v: number) {
    this.u.speedBlur.value = v;
    // Velocity blur: the shutter opens a little wider with speed, but never smears the road ahead.
    this.u.motion.value = 0.3 + Math.min(1, v * 12) * 0.2;
  }

  /** Depth of field focus (metres) for Cinematic; cameras call it with the target distance. */
  setFocus(dist: number) { this.u.focus.value = dist; }

  resize(w: number, h: number) {
    this.width = Math.max(1, w);
    this.height = Math.max(1, h);
    this.renderer.setSize(this.width, this.height, false);
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
  }

  private lastFrame = 0;
  /** True when this animation frame should render (frame limiter). */
  due(now: number) {
    if (!this.fpsLimit) return true;
    const step = 1000 / this.fpsLimit;
    if (now - this.lastFrame < step - 1.5) return false;
    this.lastFrame = Math.max(this.lastFrame + step, now - step);
    return true;
  }

  /** Start a frame's counters (before any compute pass the frame dispatches). */
  beginFrame() { this.renderer.info.reset(); }

  render(dt = 1 / 60) {
    if (!this.pipeline) return;
    this.runEye(dt);
    this.pipeline.render();
    if (this.mirrorOn) this.renderMirror();
    this.timing();
  }

  /** GPU time per frame from timestamp queries (WebGPU only), resolved every 20 frames. */
  private timing() {
    if (!(this.renderer as unknown as { backend: { trackTimestamp?: boolean } }).backend.trackTimestamp) return;
    this.gpuFrames++;
    if (this.gpuFrames < 20 || this.resolving) return;
    const n = this.gpuFrames;
    this.gpuFrames = 0;
    this.resolving = true;
    void this.renderer.resolveTimestampsAsync('render').then(() => {
      const total = this.renderer.info.render.timestamp;
      if (total > 0) this.gpuMs = total / n;
    }).catch(() => { /* lost device */ }).finally(() => { this.resolving = false; });
  }

  /** Measured GPU milliseconds per frame, or -1 when the backend cannot measure it. */
  get gpuTime() { return this.gpuMs; }

  /** Feed one frame time to the adaptive quality governor; reconfigures when it acts. */
  observe(frameMs: number, now: number) {
    this.frames.push(frameMs);
    this.governor.enabled = this.dynamic;
    this.governor.targetMs = 1000 / (this.fpsLimit || 60);
    // The GPU timer covers the whole frame only on WebGPU with the post chain (Low draws straight
    // to the canvas, outside the timed pass).
    this.governor.gpuMs = this.activeBackend === 'webgpu' && this.presetName !== 'low' ? this.gpuMs : -1;
    const shedBefore = this.governor.state.shed;
    if (!this.governor.push(frameMs, now)) return;
    const s = this.governor.state;
    if (s.scale !== this.scale) { this.scale = s.scale; this.applyPixelRatio(); this.resize(this.width, this.height); }
    if (s.shed !== shedBefore) {
      // AO's resolution changes in place; only adding or removing SSR needs a new post chain (and
      // its pipelines, a visible hitch), so that happens only on presets that have SSR.
      if (this.aoNode) this.aoNode.resolutionScale = s.shed >= 1 ? Math.min(0.5, this.preset.ao) : this.preset.ao;
      if (this.preset.ssr > 0 && (s.shed >= 2) !== (shedBefore >= 2)) this.buildPipeline();
    }
  }

  /** Crowd multiplier chosen by the governor (1 = the preset's density). */
  get crowdScale() { return this.governor.state.crowd; }

  // ------------------------------------------------------------------ rear-view mirror
  /** Camera for the rear-view mirror; Game places it each frame and sets mirrorOn. */
  readonly mirrorCam = new THREE.PerspectiveCamera(17, MIRROR_ASPECT, 2, 120);
  mirrorOn = false;
  private mirrorFrame = 0;
  private mirror: { rt: RenderTarget; scene: THREE.Scene; cam: THREE.OrthographicCamera; mat: MeshBasicNodeMaterial; ready: boolean } | null = null;

  /** The mirror's place on screen in CSS pixels (top centre). The HUD's frame uses the same rule. */
  static mirrorRect(w: number) {
    const mw = Math.min(400, Math.max(220, w * 0.28)), mh = mw / MIRROR_ASPECT;
    return { x: (w - mw) / 2, y: 10, w: mw, h: mh };
  }

  /**
   * Draws the scene behind the car into a small target and pastes it, mirrored left to right like
   * a real mirror, at the top of the screen. It skips the post-processing, reuses this frame's
   * shadow maps, sees 120 m, and redraws every other frame (30 Hz is plenty for a glance).
   */
  private renderMirror() {
    const r = this.renderer, pr = r.getPixelRatio();
    const rect = Renderer.mirrorRect(this.width);
    const pw = Math.max(1, Math.round(rect.w * pr)), ph = Math.max(1, Math.round(rect.h * pr));
    if (!this.mirror) {
      const rt = new RenderTarget(pw, ph, { type: THREE.HalfFloatType, samples: 4 });
      const mat = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false });
      // Mirrored left to right. three.js's node renderer reads render targets with v = 0 at the
      // top on both backends, so a plain quad's v is flipped too.
      mat.colorNode = texture(rt.texture, vec2(float(1).sub(uv().x), float(1).sub(uv().y)));
      const scene = new THREE.Scene();
      scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));
      this.mirror = { rt, scene, cam: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), mat, ready: true };
      // What the mirror sees now is compiled for its own target in the background (it has no
      // extra outputs, so the scene pass's pipelines do not fit it); cars arriving later are
      // prepared for it as they are built.
      if (this.activeBackend === 'webgpu') {
        this.mirrorCam.updateProjectionMatrix();
        const mirror = this.mirror;
        mirror.ready = false;
        // It is drawn by a top-level render (depth 0), and not before this compile is done.
        this.depths.set(rt, 0);
        const ready = () => { mirror.ready = true; };
        void this.enqueue(() => this.compileOne(this.scene, rt, this.mirrorCam)).then(ready, ready);
      }
    }
    const m = this.mirror;
    // Drawn into before its compile is done, the mirror would build every pipeline of the scene
    // for its own target in one frame (a freeze of about half a second when a race starts).
    if (!m.ready) return;
    const resized = m.rt.width !== pw || m.rt.height !== ph;
    if (resized) m.rt.setSize(pw, ph);
    if (resized || (this.mirrorFrame++ & 1) === 0) {
      this.mirrorCam.updateProjectionMatrix();
      // The mirror reuses this frame's shadow maps instead of re-rendering them from its own view.
      const casters: THREE.LightShadow[] = [];
      // That includes the cascades of a cascaded shadow (CSMShadowNode), which are lights of their
      // own: left updating, they redrew every shadow caster for the mirror (~500 draws a frame).
      const pause = (sh: THREE.LightShadow | undefined) => { if (sh?.autoUpdate) { sh.autoUpdate = false; casters.push(sh); } };
      for (const o of this.scene.children) {
        const l = o as THREE.DirectionalLight;
        if (!l.isLight || !l.castShadow) continue;
        pause(l.shadow);
        const csm = (l.shadow as unknown as { shadowNode?: { lights?: THREE.DirectionalLight[] } }).shadowNode;
        for (const c of csm?.lights ?? []) pause(c.shadow);
      }
      // Colour only, as compiled in the background (the scene pass's extra outputs do not exist here).
      const mrt = r.getMRT();
      r.setMRT(null);
      r.setRenderTarget(m.rt);
      r.render(this.scene, this.mirrorCam);
      r.setRenderTarget(null);
      r.setMRT(mrt);
      for (const sh of casters) sh.autoUpdate = true;
    }
    const autoClear = r.autoClear;
    r.autoClear = false;
    // three.js's node renderer measures the viewport from the top left on both backends (the old
    // WebGLRenderer measured from the bottom left).
    r.setViewport(rect.x, rect.y, rect.w, rect.h);
    r.render(m.scene, m.cam);
    r.setViewport(0, 0, this.width, this.height);
    r.autoClear = autoClear;
  }

  setDynamic(on: boolean) {
    this.dynamic = on;
    if (!on) {
      this.governor.reset();
      if (this.scale !== 1) { this.scale = 1; this.applyPixelRatio(); this.resize(this.width, this.height); }
    }
  }

  info() {
    const i = this.renderer.info;
    return {
      calls: i.render.drawCalls, triangles: i.render.triangles, geometries: i.memory.geometries, textures: i.memory.textures,
      textureBytes: i.memory.texturesSize, bufferBytes: i.memory.attributesSize + i.memory.indexAttributesSize + i.memory.storageAttributesSize,
      programs: i.memory.programs, computeCalls: i.compute.frameCalls,
    };
  }

  // ------------------------------------------------------------------ background compiles
  // Pipelines are compiled ahead of first use with three.js's compileAsync, in the background.
  // three.js (r187) keeps one compile in flight at a time: a second call started before the first
  // ends fails ("_precompilationState is null") and its objects then compile in the middle of a
  // frame. So every compile goes through one queue.
  /** The call depth each render target was last rendered at (see trackContextDepth). */
  private readonly depths = new WeakMap<object, number>();

  /**
   * Runs `call` (a compileAsync, which reads the call depth when called) as if at the depth `rt` is
   * really rendered at, so it fills the same render context as the frame. Undone by the depth
   * added, not to the old value: the compile's own begin/end steps stay balanced.
   */
  private atDepth<T>(rt: object | null | undefined, call: () => T): T {
    const r = this.renderer as unknown as { _callDepth: number };
    const depth = rt ? this.depths.get(rt) : undefined;
    const shift = depth === undefined ? 0 : depth - r._callDepth;
    r._callDepth += shift;
    try { return call(); } finally { r._callDepth -= shift; }
  }

  // Urgent jobs (what the player is about to see: their car, the race furniture) go to the front.
  private jobs: { run: () => Promise<void>; done: () => void }[] = [];
  private compiling = false;

  private enqueue(run: () => Promise<void>, urgent = false): Promise<void> {
    return new Promise<void>((done) => {
      const job = { run, done };
      if (urgent) this.jobs.unshift(job); else this.jobs.push(job);
      void this.pump();
    });
  }

  /** Resolves once `rt` has been rendered (its call depth is known), or after ~2 s. */
  private async rendered(rt: object | null | undefined) {
    for (let i = 0; rt && !this.depths.has(rt) && i < 120; i++) await new Promise((r) => requestAnimationFrame(() => r(null)));
  }

  private async pump() {
    if (this.compiling) return;
    this.compiling = true;
    // Compiles wait for the scene pass's first frame: until then its call depth is unknown, and a
    // compile would fill a context the frame never uses (see trackContextDepth).
    await this.rendered((this.scenePass as unknown as { renderTarget?: object } | null)?.renderTarget);
    for (let job = this.jobs.shift(); job; job = this.jobs.shift()) {
      try { await job.run(); } catch (e) { console.warn('[UzbekRace] precompile failed', e); }
      job.done();
    }
    this.compiling = false;
  }

  /** Compile every material in the scene before the first frame that shows it (avoids hitches). */
  precompile(scene: THREE.Object3D = this.scene): Promise<void> {
    if (this.activeBackend !== 'webgpu') return Promise.resolve();
    return this.enqueue(() => (scene === this.scene ? this.compileScene() : this.compileOne(scene)));
  }

  /**
   * Compiles one object's render pipelines in the background before it is first seen: every level
   * of detail, wherever the object is when its turn comes (parked out of sight, hidden, off
   * screen), for the scene pass and, when it is in use, the rear-view mirror. A car drawn without
   * this compiles ~50 pipelines when it first comes into view, which freezes the game for up to a
   * second. Until a pipeline is ready three.js skips the object for that frame instead of waiting.
   */
  prepare(root: THREE.Object3D, urgent = false): Promise<void> {
    if (this.activeBackend !== 'webgpu') return Promise.resolve();
    return this.enqueue(async () => {
      if (!root.parent) return; // removed while it waited its turn
      await this.compileOne(root);
      if (this.mirror) await this.compileOne(root, this.mirror.rt, this.mirrorCam);
    }, urgent);
  }

  /**
   * Hides `root` until its pipelines are compiled (prepare), then shows it. If that takes longer
   * than `maxMs` (a busy queue, a throttled background tab) it is shown anyway: compiling on first
   * sight costs a hitch, never showing it would be worse.
   */
  reveal(root: THREE.Object3D, urgent = false, maxMs = 1500) {
    if (this.activeBackend !== 'webgpu') return;
    root.visible = false;
    let shown = false;
    const show = () => { if (!shown) { shown = true; root.visible = true; } };
    const timer = setTimeout(show, maxMs);
    this.prepare(root, urgent).then(show, show).finally(() => clearTimeout(timer));
  }

  /** The whole scene, through the scene pass (which sizes and configures its own target). */
  private async compileScene() {
    // Compile through the scene pass, for its own target: pipelines are keyed on the target's
    // formats, depth, sample count and MRT outputs, so compiling for the canvas would build
    // pipelines the frame never uses, and the real ones would still compile on first sight.
    // Known three.js (r187) issue: with the scene pass's extra outputs (High and up), the async
    // precompile now and then builds one pipeline against a target with fewer outputs, and the
    // browser rejects it with a console error. That pipeline is then compiled on first use.
    // Everything, not only what the camera sees now (compileAsync culls to the camera's view):
    // the lobby camera sees a small part of the city, and the rest compiled mid-frame when the
    // race started (54 pipelines, a ~0.5 s freeze).
    const pass = this.scenePass as unknown as { compileAsync?: (r: WebGPURenderer) => Promise<void> } | null;
    if (!pass?.compileAsync) return;
    const restore = showWhole(this.scene);
    let job: Promise<void>;
    const rt = (this.scenePass as unknown as { renderTarget?: object }).renderTarget;
    try { job = this.atDepth(rt, () => pass.compileAsync!(this.renderer)); } finally { restore(); }
    await job;
  }

  /**
   * One object, for the scene pass's target (or `target` drawn by `camera`, with no extra outputs:
   * the mirror). The object is shown whole for the call: hidden, every level of detail, no
   * frustum culling. three.js collects what to compile when called, so the overrides, like the
   * render target, last only the call, not the wait.
   */
  private compileOne(root: THREE.Object3D, target?: THREE.RenderTarget, camera: THREE.Camera = this.camera): Promise<void> {
    const pt = this.scenePass as unknown as { renderTarget?: THREE.RenderTarget; getMRT?: () => unknown } | null;
    const rt = target ?? pt?.renderTarget;
    if (!rt) return Promise.resolve();
    const r = this.renderer as unknown as { getRenderTarget(): THREE.RenderTarget | null; setRenderTarget(t: THREE.RenderTarget | null): void; getMRT(): unknown; setMRT(m: unknown): void; compileAsync(s: THREE.Object3D, c: THREE.Camera, t: THREE.Object3D): Promise<void> };
    const restore = showWhole(root, !!target), shown = root.visible, prevT = r.getRenderTarget(), prevM = r.getMRT();
    root.visible = true;
    try {
      r.setRenderTarget(rt);
      r.setMRT(target ? null : pt?.getMRT?.() ?? null);
      return this.atDepth(rt, () => r.compileAsync(root, camera, this.scene));
    } finally {
      r.setRenderTarget(prevT); r.setMRT(prevM);
      root.visible = shown;
      restore();
    }
  }

  dispose() {
    if (this.mirror) { this.mirror.rt.dispose(); this.mirror.mat.dispose(); }
    this.disposeEye();
    this.pipeline?.dispose();
    this.renderer.dispose();
  }
}

/** Radial blur towards the screen centre, scaled by speed (Medium preset). */
const speedBlur = Fn(([src, strength]: [TNode, TNode]) => {
  const p = screenUV;
  const dir = p.sub(vec2(0.5, 0.55));
  const s = min(strength, 0.09).mul(smoothstep(0.3, 0.85, length(dir)));
  const acc = vec3(0).toVar();
  Loop(8, ({ i }: { i: TNode }) => { acc.addAssign(src.sample(p.sub(dir.mul(s).mul(float(i).div(8)))).rgb); });
  return vec4(acc.div(8), 1);
});

/** Final grade in display space: filmic contrast, saturation, vignette and a trace of grain. */
function grade(ldr: TNode, u: Renderer['u' & keyof Renderer] | Record<string, TNode>) {
  const g = u as unknown as Record<string, TNode>;
  return Fn(() => {
    const c0 = ldr.rgb;
    const c1 = mix(c0, c0.mul(c0).mul(float(3).sub(c0.mul(2))), g.contrast);
    const l = luminance(c1);
    const c2 = mix(vec3(l), c1, g.saturation);
    const q = screenUV.sub(0.5).mul(vec2(1, 0.82));
    const c3 = c2.mul(mix(float(1), smoothstep(0.92, 0.3, length(q)), g.vignette));
    const n = fract(sin(dot(screenUV.mul(913.7).add(g.grainTime), vec2(12.9898, 78.233))).mul(43758.5453));
    return vec4(c3.add(n.sub(0.5).mul(0.01)), 1);
  })();
}


