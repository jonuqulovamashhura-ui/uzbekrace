// Frame-rate benchmark across the graphics presets, on a running dev or production server.
//
//   npx tsx scripts/perf.ts [--url http://localhost:8080] [--presets low,medium,high,ultra,cinematic]
//                           [--size 1920x1080] [--backend webgpu|webgl] [--out docs/benchmarks/x.json]
//
// For each preset it starts a real race, drives for a few seconds through three scenes (downtown by
// day, downtown at night, downtown in rain) and measures every frame against the display's 60 Hz
// refresh: average fps, share of frames slower than 20 ms and the 1% low. Results go to
// docs/perf.json. Dynamic resolution is off unless --dynamic is given, so the preset itself is
// measured. (--uncapped switches v-sync off; without a display to wait for, Chromium's frame
// callbacks then run ahead of the GPU, so treat those numbers as throughput, not frame rate.)

import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';

const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const url = arg('url', 'http://localhost:8080');
const presets = arg('presets', 'low,medium,high,ultra,cinematic').split(',');
const [W, H] = arg('size', '1920x1080').split('x').map(Number);
const backend = arg('backend', 'webgpu');
const vsync = !process.argv.includes('--uncapped');
const SCENES = [
  { name: 'downtown day', settings: { mode: 'circuit', routeId: 'downtown', timeOfDay: 'day', weather: 'clear' } },
  { name: 'downtown night', settings: { mode: 'circuit', routeId: 'downtown', timeOfDay: 'night', weather: 'clear' } },
  { name: 'downtown rain', settings: { mode: 'circuit', routeId: 'downtown', timeOfDay: 'day', weather: 'rain' } },
];

const results: Record<string, unknown> = { size: `${W}x${H}`, vsync, backend, date: new Date().toISOString().slice(0, 10) };
for (const preset of presets) {
  const browser = await chromium.launch({ headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', ...(vsync ? [] : ['--disable-gpu-vsync', '--disable-frame-rate-limit']), '--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  await ctx.addInitScript(`try { const k='UzbekRace:settings:v1'; const s=JSON.parse(localStorage.getItem(k)||'{}'); s.graphics='${preset}'; s.graphicsChosen=true; s.backend='${backend}'; s.muted=true; s.dynamicResolution=${process.argv.includes('--dynamic')}; localStorage.setItem(k, JSON.stringify(s)); } catch {}`);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('[page error]', e.message));
  await page.goto(url);
  await page.waitForFunction('window.UzbekRace && window.UzbekRace.game.ready', undefined, { timeout: 120_000 });
  if (!results.gpu) results.gpu = await page.evaluate(`(() => { const gl = document.createElement('canvas').getContext('webgl2'); const i = gl.getExtension('WEBGL_debug_renderer_info'); return i ? gl.getParameter(i.UNMASKED_RENDERER_WEBGL) : 'unknown'; })()`);
  await page.evaluate(`(async () => { revlineSession.createRoom('Perf'); await new Promise(r => setTimeout(r, 1500)); })()`);
  const rows: Record<string, unknown> = {};
  for (const s of SCENES) {
    const res = await page.evaluate(`(async () => {
      const S = revlineSession, G = UzbekRace.game;
      await S.act({ kind: 'lobby' }).catch(() => {});
      await new Promise(r => setTimeout(r, 400));
      await S.act({ kind: 'settings', settings: ${JSON.stringify({ laps: 2, ...s.settings })} });
      await S.act({ kind: 'start' });
      await new Promise(r => setTimeout(r, 7600));
      dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
      await new Promise(r => setTimeout(r, 1500));
      const dts = []; let last = performance.now(); const end = last + 6000; let calls = 0, tris = 0; const gpu = [], cpu = [];
      await new Promise(done => { const tick = () => { const t = performance.now(); dts.push(t - last); last = t; calls = Math.max(calls, G.metrics.calls); tris = Math.max(tris, G.metrics.triangles); cpu.push(G.metrics.frameMs); const p = G.metrics.perf; if (p && p.gpuMs > 0) gpu.push(p.gpuMs); t < end ? requestAnimationFrame(tick) : done(); }; requestAnimationFrame(tick); });
      dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' }));
      dts.sort((a, b) => a - b);
      const avg = dts.reduce((a, b) => a + b, 0) / dts.length;
      return { fps: Math.round(1000 / avg), over20ms: +(dts.filter(d => d > 20).length / dts.length * 100).toFixed(1), low1: Math.round(1000 / dts[Math.floor(dts.length * 0.99)]), worstMs: Math.round(dts[dts.length - 1]), p50Ms: +dts[Math.floor(dts.length * 0.5)].toFixed(1), p95Ms: +dts[Math.floor(dts.length * 0.95)].toFixed(1), p99Ms: +dts[Math.floor(dts.length * 0.99)].toFixed(1), cpuMs: +(cpu.reduce((a, b) => a + b, 0) / cpu.length).toFixed(1), gpuMs: gpu.length ? +(gpu.reduce((a, b) => a + b, 0) / gpu.length).toFixed(1) : null, calls, tris, scale: G.metrics.renderScale, backend: G.metrics.perf?.backend, peds: G.metrics.perf?.peds?.visible ?? null };
    })()`);
    rows[s.name] = res;
    console.log(preset.padEnd(7), s.name.padEnd(15), JSON.stringify(res));
  }
  results[preset] = rows;
  await browser.close();
}
writeFileSync(arg('out', vsync ? 'docs/perf.json' : 'docs/perf-uncapped.json'), `${JSON.stringify(results, null, 2)}\n`);


