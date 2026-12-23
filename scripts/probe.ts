// Dev-only: loads the game and runs JavaScript experiments in the page, printing each result.
//   npx tsx scripts/probe.ts --backend webgl --url http://127.0.0.1:8080 --js "<expr>;;<expr>"
//   --software renders in SwiftShader like the end-to-end tests, with the game's own first-run
//   choices (no preset or backend forced). --mirror turns the rear-view mirror on.
// Inside --js, `await window.__shot('/abs/path.png')` saves a screenshot at that moment.
import { chromium } from '@playwright/test';
const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
async function main() {
  const software = process.argv.includes('--software');
  const browser = await chromium.launch({ headless: true, args: software
    ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required']
    : ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: software ? { width: 1280, height: 720 } : { width: 1600, height: 900 }, deviceScaleFactor: Number(arg('dpr', '1')), bypassCSP: true });
  if (!software) await ctx.addInitScript(`try { const k='UzbekRace:settings:v1'; const s=JSON.parse(localStorage.getItem(k)||'{}'); s.graphics='${arg('preset', 'high')}'; s.graphicsChosen=true; s.backend='${arg('backend', 'webgpu')}'; if (${process.argv.includes('--mirror')}) s.mirror=true; s.dynamicResolution=${process.argv.includes('--dynamic')}; s.volumes={master:0,engine:0,environment:0,music:0,sfx:0}; localStorage.setItem(k, JSON.stringify(s)); } catch {}`);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  const seen = new Set<string>();
  page.on('console', (m) => { if (m.type() !== 'error' && m.type() !== 'warning') return; const t = m.text().slice(0, 600); if (!seen.has(t)) { seen.add(t); console.log(`[${m.type()}]`, t); } });
  // Scripts can take screenshots part-way through: await window.__shot('/path/name.png').
  await page.exposeFunction('__shot', (path: string) => page.screenshot({ path }).then(() => true));
  await page.goto(arg('url', 'http://127.0.0.1:8080'));
  await page.waitForFunction('window.UzbekRace && window.UzbekRace.game.ready', undefined, { timeout: 90_000 });
  await page.waitForTimeout(Number(arg('wait', '8000')));
  for (const js of arg('js', 'window.UzbekRace.game.metrics.fps').split(';;')) {
    const r = await page.evaluate(`(async () => { const g = window.UzbekRace.game, r = g.renderer; ${js} })()`);
    console.log(JSON.stringify(r));
  }
  if (arg('shot', '')) await page.screenshot({ path: arg('shot', '') });
  await browser.close();
}
main().catch((e) => { console.error(e); process.exit(1); });


