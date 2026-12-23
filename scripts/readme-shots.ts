// Captures the README screenshots from a running dev server (npm run dev) with a GPU-backed
// Chromium (WebGPU, High preset): menu, lobby, garage, races by day, sunset, night and rain, the
// city map and a pit stop.
// Saved as JPEG (small enough to keep in the repository) in docs/screenshots/readme/.
//
//   npx tsx scripts/readme-shots.ts [--url http://localhost:8080] [--only pit,night]

import { chromium, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const url = arg('url', 'http://localhost:8080');
const only = arg('only', '').split(',').filter(Boolean);
const want = (name: string) => !only.length || only.includes(name);
const out = join('docs', 'screenshots', 'readme');
mkdirSync(out, { recursive: true });

const js = <T>(page: Page, fn: string) => page.evaluate(`(async () => { ${fn} })()`) as Promise<T>;
const shot = (page: Page, name: string) => page.screenshot({ path: join(out, `${name}.jpg`), type: 'jpeg', quality: 80 });
const keys = (page: Page, down: string[], up: string[] = []) =>
  js(page, `${down.map((c) => `dispatchEvent(new KeyboardEvent('keydown', { code: '${c}' }));`).join('')}${up.map((c) => `dispatchEvent(new KeyboardEvent('keyup', { code: '${c}' }));`).join('')}`);
const releaseAll = (page: Page) => keys(page, [], ['KeyW', 'KeyS', 'KeyA', 'KeyD', 'Space', 'ShiftLeft', 'KeyM']);

/** Back to the lobby, then start a race with these settings and car; resolves once it is GO. */
async function race(page: Page, settings: Record<string, unknown>, vehicle = 'orion-sabre') {
  await releaseAll(page);
  await js(page, `
    const S = revlineSession;
    await S.act({ kind: 'lobby' }).catch(() => {});
    await new Promise(r => setTimeout(r, 400));
    await S.act({ kind: 'garage', garage: { kind: 'vehicle', vehicleId: '${vehicle}' } });
    await S.act({ kind: 'settings', settings: ${JSON.stringify({ laps: 2, weather: 'clear', wear: 'on', traffic: 'light', ...settings })} });
    await S.act({ kind: 'start' });
    UzbekRace.game.debugCam = null;
    await new Promise(r => setTimeout(r, 7600));`);
}

/** Drives the local car into the pit box and holds it there until the stop starts. */
async function pitIn(page: Page) {
  return js<string>(page, `
    const G = UzbekRace.game, box = G.route().pit;
    const press = (code, on) => dispatchEvent(new KeyboardEvent(on ? 'keydown' : 'keyup', { code }));
    const t0 = performance.now();
    while (performance.now() - t0 < 40000) {
      const s = G.local.predictor.state;
      if (s.pit > 0) { ['KeyW', 'KeyS', 'KeyA', 'KeyD'].forEach((c) => press(c, false)); return 'in the box'; }
      const along = (s.p[0] - box.x) * box.dx + (s.p[2] - box.z) * box.dz;
      const speed = Math.hypot(s.v[0], s.v[2]);
      // Aim along the bay's lane a little ahead of the car; steer by the heading of travel.
      const ahead = Math.min(along + 8 + speed * 0.5, box.halfLen);
      const ax = box.x + box.dx * ahead - s.p[0], az = box.z + box.dz * ahead - s.p[2];
      const hx = speed > 1 ? s.v[0] / speed : box.dx, hz = speed > 1 ? s.v[2] / speed : box.dz;
      const angle = Math.atan2(hx * az - hz * ax, hx * ax + hz * az);
      press('KeyD', angle > 0.03); press('KeyA', angle < -0.03);
      // Brake on a gentle curve to rest at the bay's centre.
      const target = along < -0.3 ? Math.min(14, Math.sqrt(2 * 2.5 * (-along - 0.3)) + 0.4) : 0;
      press('KeyW', speed < target - 0.5);
      press('KeyS', speed > target + 0.8 && speed > 1.2);
      press('Space', target === 0 || (speed > target + 0.8 && speed <= 1.2));
      await new Promise(r => setTimeout(r, 16));
    }
    ['KeyW', 'KeyS', 'KeyA', 'KeyD', 'Space'].forEach((c) => press(c, false));
    const s = G.local.predictor.state;
    return 'gave up at ' + ((s.p[0] - box.x) * box.dx + (s.p[2] - box.z) * box.dz).toFixed(1) + ' m, fuel ' + s.fuel.toFixed(3);`);
}

async function main() {
  const browser = await chromium.launch({ headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-webgl', '--enable-unsafe-webgpu', '--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  await ctx.addInitScript(`try { const k='UzbekRace:settings:v1'; const s=JSON.parse(localStorage.getItem(k)||'{}'); s.graphics='high'; s.graphicsChosen=true; s.backend='webgpu'; s.dynamicResolution=false; s.volumes={master:0,engine:0,environment:0,music:0,sfx:0}; localStorage.setItem(k, JSON.stringify(s)); } catch {}`);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('[page error]', e.message));
  await page.goto(url);
  await page.waitForFunction('window.UzbekRace && window.UzbekRace.game.ready', undefined, { timeout: 120_000 });
  await page.waitForTimeout(3000);
  if (want('menu')) await shot(page, '01-menu');
  await js(page, `revlineSession.createRoom('Nova'); await new Promise(r => setTimeout(r, 1500));`);
  if (want('lobby')) await shot(page, '02-lobby');
  if (want('garage')) {
    await page.getByTestId('open-garage').click();
    await page.waitForTimeout(3500);
    await shot(page, '03-garage');
    await page.getByTestId('garage-back').click();
    await page.waitForTimeout(600);
  }
  const drives: [string, Record<string, unknown>, string, number][] = [
    ['race', { mode: 'circuit', routeId: 'downtown', timeOfDay: 'day', wear: 'one-stop' }, 'vanta-pulse', 4.5],
    ['sunset', { mode: 'circuit', routeId: 'harbor', timeOfDay: 'sunset' }, 'strada-veloce', 6],
    ['night', { mode: 'circuit', routeId: 'downtown', timeOfDay: 'night' }, 'brava-stallion', 6],
    ['rain', { mode: 'circuit', routeId: 'grandloop', timeOfDay: 'day', weather: 'rain' }, 'hakuto-ryu', 5],
  ];
  let n = 4;
  for (const [name, settings, vehicle, secs] of drives) {
    const idx = String(n++).padStart(2, '0');
    if (!want(name)) continue;
    await race(page, settings, vehicle);
    await keys(page, ['KeyW']);
    await page.waitForTimeout(secs * 1000);
    await shot(page, `${idx}-${name}`);
    await releaseAll(page);
  }
  if (want('map')) {
    await race(page, { mode: 'circuit', routeId: 'grandloop', timeOfDay: 'morning' }, 'orion-sabre');
    await keys(page, ['KeyM'], ['KeyM']);
    await page.waitForTimeout(1200);
    await shot(page, '08-map');
    await keys(page, ['KeyM'], ['KeyM']);
  }
  if (want('pit')) {
    await race(page, { mode: 'circuit', routeId: 'downtown', timeOfDay: 'day', wear: 'one-stop', traffic: 'off' }, 'kaido-drift');
    console.log('pit:', await pitIn(page));
    await page.waitForTimeout(1500);
    await shot(page, '09-pit-stop');
  }
  await browser.close();
}

main().catch((e) => { console.error(e); process.exit(1); });


