// Dev-only: records a 3 s CPU profile of the running game and prints the top functions by self time.
//   npx tsx scripts/cpuprofile.ts --backend webgl --url http://127.0.0.1:8080 [--js "<setup>"] [--top 30]
import { chromium } from '@playwright/test';
const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
async function main() {
  // --software: SwiftShader, as in the end-to-end tests, with the game's own first-run choices.
  const software = process.argv.includes('--software');
  const browser = await chromium.launch({ headless: true, args: software
    ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required']
    : ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: software ? { width: 1280, height: 720 } : { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  if (!software) await ctx.addInitScript(`try { const k='UzbekRace:settings:v1'; const s=JSON.parse(localStorage.getItem(k)||'{}'); s.graphics='${arg('preset', 'high')}'; s.graphicsChosen=true; s.backend='${arg('backend', 'webgpu')}'; s.dynamicResolution=false; s.volumes={master:0,engine:0,environment:0,music:0,sfx:0}; localStorage.setItem(k, JSON.stringify(s)); } catch {}`);
  const page = await ctx.newPage();
  await page.goto(arg('url', 'http://127.0.0.1:8080'));
  await page.waitForFunction('window.UzbekRace && window.UzbekRace.game.ready', undefined, { timeout: 90_000 });
  await page.waitForTimeout(Number(arg('wait', '8000')));
  // Optional setup first (start a race, place the camera): --js "<async body>".
  if (arg('js', '')) await page.evaluate(`(async () => { const g = window.UzbekRace.game; ${arg('js', '')} })()`);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.start');
  await page.waitForTimeout(Number(arg('secs', '3')) * 1000);
  const { profile } = await cdp.send('Profiler.stop') as { profile: { nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number } }[]; samples: number[]; timeDeltas: number[] } };
  const self = new Map<number, number>();
  profile.samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0)));
  const byFn = new Map<string, number>();
  for (const n of profile.nodes) {
    const k = `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').pop()?.split('?')[0]}:${n.callFrame.lineNumber}`;
    byFn.set(k, (byFn.get(k) ?? 0) + (self.get(n.id) ?? 0));
  }
  const total = [...byFn.values()].reduce((a, b) => a + b, 0);
  for (const [k, v] of [...byFn].sort((a, b) => b[1] - a[1]).slice(0, Number(arg('top', '30')))) console.log(`${(v / 1000).toFixed(0).padStart(6)} ms ${(100 * v / total).toFixed(1).padStart(5)}%  ${k}`);
  await browser.close();
}
main().catch((e) => { console.error(e); process.exit(1); });


