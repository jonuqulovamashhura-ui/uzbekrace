// Records a short race for the README as a GIF, from a running dev server (npm run dev).
//
// A GPU-backed Chromium (WebGPU, High preset) hosts the room; headless bots (tests/support/bot.ts) join it over the
// network as opponents. The page's own car is driven by the same autopilot, through the game's
// analog (touch) input, starting at the back of the grid. Frames come from Chrome's screencast
// with their timestamps; ffmpeg turns them into a GIF with a shared palette.
//
//   npx tsx scripts/race-gif.ts [--url http://localhost:8080] [--from 0] [--secs 7] [--width 520]
//                               [--fps 10] [--route downtown] [--time day] [--pass] [--record 70]
//
// --pass records up to --record seconds with telemetry (the car's place, yaw rate and speed) and
// cuts the GIF around the first place the car gains while cornering hard: an overtake in a corner.
// For that everyone drives the same car, without nitrous, and the car from the back drives harder:
// its edge is in the corners, so that is where it makes its passes.
//
// A moving camera through the city changes every pixel of every frame, so GIFs grow fast: the
// defaults (7 s, 520 px, 10 fps, 128 colours) come to about 6 MB.
//
// Output: docs/screenshots/readme/race.gif. Frames go to a temporary folder, removed afterwards.
// With --pass and no corner pass in the race, it exits with code 2 and writes nothing.

import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bot } from '../tests/support/bot';

const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const url = arg('url', 'http://localhost:8080');
const from = Number(arg('from', '0')); // seconds after GO where the GIF starts
const secs = Number(arg('secs', '7'));
const width = Number(arg('width', '520'));
const fps = Number(arg('fps', '10'));
const routeId = arg('route', 'downtown');
const timeOfDay = arg('time', 'day');
const pass = process.argv.includes('--pass');
const record = Number(arg('record', pass ? '70' : String(from + secs)));
/** Yaw rate (rad/s) that counts as cornering hard, and the speed (m/s) a pass must be made at. */
const CORNER_YAW = 0.3, PASS_SPEED = 5;
const out = join('docs', 'screenshots', 'readme', 'race.gif');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const browser = await chromium.launch({ headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-webgl', '--enable-unsafe-webgpu', '--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  await ctx.addInitScript(`try { const k='UzbekRace:settings:v1'; const s=JSON.parse(localStorage.getItem(k)||'{}'); s.graphics='high'; s.graphicsChosen=true; s.backend='webgpu'; s.dynamicResolution=false; s.volumes={master:0,engine:0,environment:0,music:0,sfx:0}; localStorage.setItem(k, JSON.stringify(s)); } catch {}`);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('[page error]', e.message));
  await page.goto(url);
  await page.waitForFunction('window.UzbekRace && window.UzbekRace.game.ready', undefined, { timeout: 120_000 });
  await page.waitForTimeout(2000);

  // Host a room in the page, with the fastest car and nitrous.
  await page.evaluate(`(async () => {
    revlineSession.createRoom('Nova');
    for (let i = 0; i < 40 && !location.pathname.startsWith('/r/'); i++) await new Promise(r => setTimeout(r, 100));
    await revlineSession.act({ kind: 'garage', garage: { kind: 'vehicle', vehicleId: '${pass ? 'vanta-pulse' : 'strada-veloce'}' } });
    ${pass ? '' : `await revlineSession.act({ kind: 'garage', garage: { kind: 'buy', upgrade: 'nitrous' } });`}
  })()`);
  const invite = new URL(page.url()).pathname.split('/r/')[1];
  if (!invite) throw new Error('no room');

  // Opponents: headless bots over the network, in a spread of cars.
  const ws = url.replace(/^http/, 'ws') + '/ws';
  const cars = pass ? Array(5).fill('vanta-pulse') : ['nimbus-aero', 'brava-stallion', 'hakuto-ryu', 'kaido-drift', 'ironclad-brute'];
  const bots = await Promise.all(cars.map(async (car, i) => {
    const b = new Bot({ url: ws, name: ['Kai', 'Mara', 'Juno', 'Rex', 'Ola'][i], aggression: pass ? 1 : 0.95 + i * 0.02 });
    await b.join(invite);
    await b.act({ kind: 'garage', garage: { kind: 'vehicle', vehicleId: car } });
    if (!pass) await b.act({ kind: 'garage', garage: { kind: 'buy', upgrade: 'nitrous' } }).catch(() => undefined);
    // Same car for everyone with --pass: paint the bots apart from the red car in the middle.
    if (pass) await b.act({ kind: 'garage', garage: { kind: 'cosmetic', slot: 'primary', value: ['#1f5fd1', '#f2f2f2', '#f0b400', '#1d1d1d', '#2a9d4b'][i] } });
    await b.act({ kind: 'ready', ready: true });
    return b;
  }));
  console.log(`room ${invite.slice(0, 4)}…, ${bots.length} bots joined`);

  // Start from the back of the grid, and drive the page's car with the autopilot.
  const started = await page.evaluate(`(async () => {
    const S = revlineSession, G = UzbekRace.game;
    await S.act({ kind: 'ready', ready: true });
    const a = await S.act({ kind: 'settings', settings: { mode: 'circuit', routeId: '${routeId}', laps: 1, timeOfDay: '${timeOfDay}', weather: 'clear', traffic: 'light', wear: 'on', collisions: true, gridOrder: 'reverse-join' } });
    const b = await S.act({ kind: 'start' });
    const { drive, newAutopilot } = await import('/@fs${process.cwd()}/shared/race/autopilot.ts');
    const { getRoute } = await import('/@fs${process.cwd()}/shared/maps/routes.ts');
    const route = getRoute('${routeId}');
    const ap = newAutopilot(${pass ? 1.2 : 1.1});
    // With --pass, no faster than the bots in a straight line (their 40 m/s cruising cap), except
    // the usual push while passing: the car's edge is all in the corners.
    const straightCap = ${pass ? 40 : Infinity};
    window.__drive = setInterval(() => {
      const st = G.local?.predictor?.state;
      if (!st || UzbekRace.getState().room?.phase !== 'racing') return;
      const rivals = [...G.cars.values()].filter((e) => e.slot !== G.local.slot).map((e) => ({ x: e.vis.p.x, z: e.vis.p.z, vx: e.vis.v.x, vz: e.vis.v.z }));
      const v = drive(ap, route, st, 1 / 60, { remaining: Math.max(0, route.length - ap.raceDist), rivals });
      const over = Math.hypot(st.v[0], st.v[2]) > straightCap * (ap.craft === 'avoid' ? 1.1 : 1);
      G.input.touch = { throttle: over ? 0 : v.throttle, brake: v.brake, steer: v.steer, handbrake: v.handbrake, nitro: v.nitro, lookback: false };
    }, 1000 / 60);
    return JSON.stringify({ settings: a.ok || a.error, start: b.ok || b.error });
  })()`);
  console.log('start:', started);
  await page.waitForFunction(`UzbekRace.getState().room?.phase === 'racing'`, undefined, { timeout: 30_000 });

  // Record from GO: screencast frames with their timestamps.
  const dir = mkdtempSync(join(tmpdir(), 'UzbekRace-gif-'));
  const cdp = await ctx.newCDPSession(page);
  const frames: { file: string; t: number }[] = [];
  (cdp as unknown as { on(e: string, fn: (f: { data: string; sessionId: number; metadata: { timestamp: number } }) => void): void }).on('Page.screencastFrame', async (f) => {
    const file = join(dir, `f${String(frames.length).padStart(5, '0')}.jpg`);
    frames.push({ file, t: f.metadata.timestamp });
    writeFileSync(file, Buffer.from(f.data, 'base64'));
    await cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined);
  });
  // Long recordings keep every third frame (20/s) at half size, enough for the GIF.
  await cdp.send('Page.startScreencast', pass
    ? { format: 'jpeg', quality: 90, maxWidth: width * 2, maxHeight: Math.round(width * 2 * 9 / 16), everyNthFrame: 3 }
    : { format: 'jpeg', quality: 92, maxWidth: 1280, maxHeight: 720 });
  // Telemetry on the same clock as the frames (wall-clock seconds).
  const tele: { t: number; pos: number; yaw: number; v: number }[] = [];
  const end = Date.now() + record * 1000 + 300;
  while (Date.now() < end) {
    const r = await page.evaluate(`(() => { const st = UzbekRace.game.local?.predictor?.state; return st ? [UzbekRace.game.hud.position, st.w[1], Math.hypot(st.v[0], st.v[2]), UzbekRace.getState().room?.phase] : null; })()`) as [number, number, number, string] | null;
    if (r) tele.push({ t: Date.now() / 1000, pos: r[0], yaw: r[1], v: r[2] });
    if (r && r[3] !== 'racing') break;
    await sleep(100);
  }
  await cdp.send('Page.stopScreencast');
  await page.evaluate('clearInterval(window.__drive)');
  for (const b of bots) b.close();
  await browser.close();

  // With --pass: the places gained, and of those made while cornering hard (and not just taking
  // back a place lost a moment before), the one in the tightest corner.
  let start = frames[0].t + from;
  if (pass) {
    const gains = tele.filter((x, i) => i > 0 && x.pos > 0 && tele[i - 1].pos > x.pos);
    const near = (t: number) => tele.filter((x) => x.t > t - 1.5 && x.t < t + 0.5);
    const yawAt = (t: number) => Math.max(...near(t).map((x) => Math.abs(x.yaw)));
    const before = (t: number) => tele.filter((x) => x.t > t - 3.5 && x.t < t - 2.5).map((x) => x.pos);
    const fresh = (g: (typeof tele)[number]) => before(g.t).every((p) => p > g.pos);
    const ok = (g: (typeof tele)[number]) => g.v > PASS_SPEED && yawAt(g.t) > CORNER_YAW && fresh(g);
    for (const g of gains) {
      console.log(`  gained P${g.pos} at ${(g.t - frames[0].t).toFixed(1)} s, ${(g.v * 3.6).toFixed(0)} km/h, yaw ${yawAt(g.t).toFixed(2)} rad/s${!fresh(g) ? ' (retaken)' : ''}${ok(g) ? '  <- a pass in a corner' : ''}`);
    }
    const pick = gains.filter(ok).sort((a, b) => yawAt(b.t) - yawAt(a.t))[0];
    if (!pick) { rmSync(dir, { recursive: true, force: true }); console.error('no pass in a corner in this race: run it again'); process.exit(2); }
    start = Math.max(frames[0].t, pick.t - secs * 0.6);
  }
  // Keep the frames from the start for `secs`, each shown until the next one.
  const t0 = start;
  const kept = frames.filter((f) => f.t >= t0 && f.t <= t0 + secs);
  const list = kept.map((f, i) => `file '${f.file}'\nduration ${((kept[i + 1]?.t ?? f.t + 1 / fps) - f.t).toFixed(4)}`).join('\n') + `\nfile '${kept[kept.length - 1].file}'\n`;
  writeFileSync(join(dir, 'list.txt'), list);
  console.log(`${frames.length} frames captured, ${kept.length} used (${(kept.length / secs).toFixed(1)}/s)`);
  const filter = `fps=${fps},scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`;
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', join(dir, 'list.txt'), '-vf', filter, '-loop', '0', out], { stdio: 'inherit' });
  rmSync(dir, { recursive: true, force: true });
  console.log(`wrote ${out}`);
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });


