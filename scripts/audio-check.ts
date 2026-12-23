// Dev check: builds the whole Web Audio graph in a headless page, drives every voice type and
// one-shot for a few seconds and reports runtime errors and the output level of each engine.
import { chromium } from '@playwright/test';

const url = process.argv[2] ?? 'http://localhost:8080';
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage();
const errors: string[] = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
await page.goto(url);
await page.waitForFunction('window.UzbekRace && window.UzbekRace.game.ready', undefined, { timeout: 120_000 });
// Passed as a string so the bundler's helper functions are not needed inside the page.
const result = await page.evaluate(`(async () => {
  const audio = window.UzbekRace.audio;
  // Stop the game loop so its own per-frame audio update does not override the test values.
  window.UzbekRace.game.paused = true;
  const cam = window.UzbekRace.game.camera.position;
  audio.unlock();
  audio.setVolumes({ master: 1, engine: 1, environment: 1, music: 0, sfx: 1 }, false);
  const c = audio.c;
  await c.resume();
  const an = new AnalyserNode(c, { fftSize: 2048 });
  audio.master.connect(an);
  const buf = new Float32Array(an.fftSize);
  const rms = () => { an.getFloatTimeDomainData(buf); let s = 0, pk = 0; for (const v of buf) { s += v * v; pk = Math.max(pk, Math.abs(v)); } return { rms: Math.sqrt(s / buf.length), peak: pk }; };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = { state: c.state };
  const specs = [
    { name: 'i4-stock', cylinders: 4, category: 'hatchback', redline: 7000, exhaust: false, turbo: false, intake: false, built: false, gearbox: false },
    { name: 'i4-full', cylinders: 4, category: 'drift', redline: 7800, exhaust: true, turbo: true, intake: true, built: true, gearbox: true },
    { name: 'v6-sports', cylinders: 6, category: 'sports', redline: 8200, exhaust: false, turbo: false, intake: false, built: false, gearbox: false },
    { name: 'v8-muscle', cylinders: 8, category: 'muscle', redline: 6500, exhaust: true, turbo: false, intake: false, built: false, gearbox: false },
  ];
  for (const s of specs) {
    const v = audio.createVoice(s, false);
    const levels = [];
    for (const [rpm, thr] of [[900, 0], [3000, 1], [s.redline * 0.99, 1], [s.redline * 0.7, 0]]) {
      for (let i = 0; i < 12; i++) { v.update({ rpm, throttle: thr, boost: thr * 0.8, slip: 0, speed: 30, nitro: false, horn: false, gear: 3 }, 1); await wait(30); }
      levels.push(Number(rms().rms.toFixed(3)));
    }
    v.update({ rpm: 5000, throttle: 1, boost: 1, slip: 0.9, speed: 30, nitro: true, horn: true, gear: 4 }, 1);
    await wait(200);
    const loud = rms();
    out[s.name] = { idle: levels[0], mid: levels[1], limiter: levels[2], overrun: levels[3], everything: Number(loud.rms.toFixed(3)), peak: Number(loud.peak.toFixed(3)) };
    v.dispose();
    await wait(400);
  }
  audio.environment(50, 0, false, true, 1, 1); await wait(600); out.rain = Number(rms().rms.toFixed(3));
  audio.environment(50, 0, true, true, 1, 1); await wait(600); out.tunnel = Number(rms().rms.toFixed(3));
  audio.environment(0, 0, false, false, 0, 0); await wait(900); out.quiet = Number(rms().rms.toFixed(3));
  audio.setListener(cam.x, cam.y, cam.z, 0, 0, -1); await wait(200);
  audio.collision(22, { x: cam.x + 5, y: cam.y, z: cam.z - 8 }); await wait(60); out.crash = Number(rms().peak.toFixed(3));
  audio.collision(6); audio.thunder(); audio.checkpoint(); audio.lap(true); audio.finish(1); audio.countdown(0); audio.purchase();
  audio.distant(); audio.distant();
  audio.registerSamples({ nothing: ['/audio/does-not-exist.mp3'] });
  await wait(500);
  out.sampleFallback = audio.playSample('nothing', audio.sfxBus) === false;
  // Report-only: true when generated files are installed (see the asset manifest).
  const man = await fetch('/manifests/runtime.json').then((r) => r.json()).catch(() => ({}));
  audio.registerSamples(man.audio || {}); await wait(1500);
  out.generatedSamples = Object.keys(man.audio || {}).filter((id) => audio.playSample(id, audio.sfxBus, 0.2));
  audio.environment(0, 0, false, true, 1, 1); await wait(200);
  audio.setVolumes({ master: 1, engine: 1, environment: 1, music: 0, sfx: 1 }, true); await wait(500); out.muted = Number(rms().rms.toFixed(4));
  return out;
})()`);
console.log(JSON.stringify(result, null, 1));
console.log(errors.length ? `ERRORS:\n${errors.join('\n')}` : 'no runtime errors');
await browser.close();


