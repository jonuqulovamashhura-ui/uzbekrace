// Loads the game in a GPU-backed Chromium on one rendering backend, reports page errors and
// renderer status, and saves a screenshot of the menu scene. A quick check after shader changes.
//
//   npx tsx scripts/smoke.ts --backend webgpu|webgl [--preset high] [--url http://localhost:8080] [--out /path.png]

import { chromium } from '@playwright/test';

const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const backend = arg('backend', 'webgpu');
const preset = arg('preset', 'high');
const url = arg('url', 'http://localhost:8080');
const out = arg('out', '');
const wait = Number(arg('wait', '6000'));

async function main() {
  const browser = await chromium.launch({ headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  await ctx.addInitScript(`try { const k='UzbekRace:settings:v1'; const s=JSON.parse(localStorage.getItem(k)||'{}'); s.graphics='${preset}'; s.graphicsChosen=true; s.backend='${backend}'; s.dynamicResolution=false; s.volumes={master:0,engine:0,environment:0,music:0,sfx:0}; localStorage.setItem(k, JSON.stringify(s)); } catch {}`);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}\n${(e.stack ?? '').split('\n').slice(0, 6).join('\n')}`));
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`[${m.type()}] ${m.text().slice(0, 1500)}`); });
  await page.goto(url);
  try {
    await page.waitForFunction('window.UzbekRace && window.UzbekRace.game.ready', undefined, { timeout: Number(arg('timeout', '60000')) });
    await page.waitForTimeout(wait);
    const status = await page.evaluate(`(() => { const g = window.UzbekRace.game; const r = g.renderer; return { backend: r.activeBackend, preset: r.presetName, gpuMs: r.gpuTime, info: r.info(), fps: g.metrics.fps }; })()`);
    console.log(JSON.stringify(status));
  } catch (e) { console.log('NOT READY:', (e as Error).message.split('\n')[0]); }
  if (out) await page.screenshot({ path: out });
  const seen = new Set<string>();
  for (const e of errors) { const k = e.slice(0, 200); if (seen.has(k)) continue; seen.add(k); console.log(e); }
  console.log(`${errors.length} errors/warnings (${seen.size} distinct)`);
  await browser.close();
}

main().catch((e) => { console.error(e); process.exit(1); });


