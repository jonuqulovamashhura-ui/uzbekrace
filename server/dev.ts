// Development entry: Vite (with hot reload) and the game server share one port.
import type { Connect } from 'vite';
import { createServer as createVite } from 'vite';
import { createGameServer } from './networking/server';
import { getWorld } from '../shared/maps/world';

const port = Number(process.env.PORT ?? 5173);
getWorld();
let vite: Connect.Server | null = null;
const app = createGameServer({
  port,
  host: process.env.HOST ?? '0.0.0.0',
  log: (m) => console.log(`[UzbekRace] ${m}`),
  middleware: (req, res, next) => (vite ? vite(req, res, next) : next()),
});
const viteServer = await createVite({
  configFile: 'vite.config.ts',
  server: { middlewareMode: true, hmr: { server: app.server } },
  appType: 'spa',
});
vite = viteServer.middlewares;
await app.listen();
console.log(`\n  UzbekRace dev server: http://localhost:${port}\n`);


