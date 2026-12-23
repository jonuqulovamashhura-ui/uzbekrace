// Production entry: serves the built client from dist/client and the game on one port.
//   PORT=8080 HOST=0.0.0.0 PUBLIC_URL=https://example.ngrok-free.app node dist/server/index.mjs

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createGameServer } from './networking/server';
import { getWorld } from '../shared/maps/world';

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 8080);
const host = process.env.HOST ?? '0.0.0.0';

export async function start(publicUrl: string | null = process.env.PUBLIC_URL ?? null, { handleSignals = true } = {}) {
  const t0 = performance.now();
  getWorld(); // build the city once before accepting players
  const app = createGameServer({ port, host, staticDir: join(here, '..', 'client'), publicUrl, log: (m) => console.log(`[UzbekRace] ${m}`) });
  const actual = await app.listen();
  console.log(`[UzbekRace] world ready in ${Math.round(performance.now() - t0)} ms`);
  console.log(`[UzbekRace] game running on http://localhost:${actual}`);
  if (handleSignals) {
    const stop = () => { void app.close().then(() => process.exit(0)); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  }
  return app;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) void start();


