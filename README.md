# UZBEK RACE

A browser-based, real-time multiplayer 3D street racing game set in **Uzbek Race**, an original
fictional coastal city. Up to **20 players** share one private room: pick a car, spend a €10,000
budget on server-validated upgrades and cosmetics, ready up and race. The modes are Circuit,
Sprint, Time Trial, Drag and Free Roam. One host runs everything on their own machine. Friends
join with a link in a normal browser and need no accounts, installs or cloud services.

<p align="center">
  <img src="docs/screenshots/readme/race.gif" width="520" alt="On the Downtown Circuit, the red car closes on two rivals, takes the inside of a corner past the white car and comes out ahead, from sixth to fifth">
  <br><sub>An overtake in a corner on the Downtown Circuit, recorded in the game: the red car takes the inside of the white one, from sixth to fifth. The other five cars are headless bots racing over the network.</sub>
</p>

![Racing through downtown Uzbek Race, with the pit bay ahead on the right](docs/screenshots/readme/04-race.jpg)

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/readme/01-menu.jpg" alt="Main menu: pick a car, shown in the city with its measured numbers"><br><sub><b>Main menu.</b> Pick a car; it waits in the city with its measured numbers.</sub></td>
    <td width="50%"><img src="docs/screenshots/readme/02-lobby.jpg" alt="Lobby with the invitation link and race settings"><br><sub><b>Lobby.</b> Share the link, set the mode, map, laps, weather, traffic, and tyre wear &amp; fuel.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/readme/03-garage.jpg" alt="Garage with the 12 cars and measured performance"><br><sub><b>Garage.</b> 12 cars, €10,000 for upgrades and cosmetics, stats measured on the game's own physics.</sub></td>
    <td><img src="docs/screenshots/readme/09-pit-stop.jpg" alt="A car stopped in the yellow pit bay with the PIT STOP panel"><br><sub><b>Pit stop.</b> Stop in the bay and the crew refuels and changes tyres.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/readme/06-night.jpg" alt="Night race downtown with headlights and traffic"><br><sub><b>Night.</b> Lit windows, headlights and city traffic.</sub></td>
    <td><img src="docs/screenshots/readme/07-rain.jpg" alt="Racing in the rain on the Grand Loop"><br><sub><b>Rain</b> on the Grand Loop, with wet roads and puddles.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/readme/05-sunset.jpg" alt="Sunset on the Harbor Circuit"><br><sub><b>Sunset</b> on the Harbor Circuit.</sub></td>
    <td><img src="docs/screenshots/readme/08-map.jpg" alt="Full map of Uzbek Race with the Grand Loop highlighted"><br><sub><b>City map</b> (M): Uzbek Race and the route.</sub></td>
  </tr>
</table>

- TypeScript everywhere. Three.js renders the game, React draws the UI, and Node runs the server
  with `ws` on a single port.
- The server is authoritative and runs a fixed 60 Hz simulation. Clients predict their own car
  and reconcile with the server. Other players' cars are drawn by interpolation.
- Everything is original: the city is procedural; cars, materials, sounds and music come from
  openly licensed models and photos or were generated for this project (see `docs/ASSETS.md`).
  The game makes no requests to any generation service.

## Quick start

Requirements: **Node 20+** and a recent Chrome, Edge, Firefox or Safari. The game renders with
**WebGPU** where the browser has it and falls back to **WebGL 2** automatically (or pick one under
Settings → Graphics); nothing extra is installed.

```bash
npm install
```

```bash
npm run dev
```

Open http://localhost:8080. The dev server is Vite (hot reload) plus the game server on one port.

| Command | What it does |
| --- | --- |
| `npm run dev` | Development: Vite middleware and game server on port 8080, with hot reload |
| `npm run build` | Production build into `dist/` (client bundle plus bundled server) |
| `npm run serve` | Serve the production build on `PORT` (default 8080) |
| `npm run share` | Build if needed, start the server and open an ngrok HTTPS tunnel, then print the public link |
| `npm test` | Unit and integration tests (Vitest), including a 20-client multiplayer race |
| `npm run test:e2e` | Browser end-to-end and visual checks (Playwright, Chromium) |
| `npm run loadtest` | 20 headless clients race with simulated latency, jitter and reconnects |
| `npm run typecheck` | TypeScript, no emit |

Run `npx playwright install chromium` once before running the e2e tests.

To retake the README screenshots, run `npm run dev` and then:

```bash
npx tsx scripts/readme-shots.ts
```

It uses a GPU-backed Chromium on WebGPU with the High preset, and saves JPEGs to
`docs/screenshots/readme/`. Use `--only pit,night` for a subset.

To record the race GIF, run:

```bash
npx tsx scripts/race-gif.ts --pass
```

It hosts a room in the browser and has five headless bots join over the network. Your car is
driven by the same autopilot from the back of the grid. With `--pass`, everyone drives the same
car and yours drives harder, so its edge is in the corners. The script records up to 70 s with
telemetry and cuts the GIF around the place gained in the tightest corner. Not every race has a
pass in a corner: then it exits with code 2 and writes nothing, so run it again (2 races in 22
had one in the last retake; in most, the car gains its places on the opening straight). Each try
creates a room, and the server allows 15 an hour from one address: restart it to go on. Without `--pass` it records the start. The script needs `ffmpeg`. The defaults
(7 s, 520 px, 10 fps) give about 6 MB; `--from`, `--secs`, `--width`, `--fps`, `--route` and
`--time` change them.

## Playing with friends

### Same network

1. Run `npm run build` and then `npm run serve`.
2. Share `http://<your-LAN-IP>:8080`.

### Over the internet (ngrok)

Only the host needs ngrok. Players just open the link.

1. Create a free account at https://ngrok.com and install the `ngrok` agent.
2. Save your token once:

   ```bash
   ngrok config add-authtoken <your token>
   ```

   Alternatively, export `NGROK_AUTHTOKEN` in your shell. Never commit it.
3. Run the share script:

   ```bash
   npm run share
   ```

4. The script prints `https://<something>.ngrok-free.app`. Open it, create a room, press
   **Copy** and send the invitation link.

The page and the game's WebSocket share that one HTTPS tunnel, so the socket runs as `wss://`.
The free ngrok plan shows visitors a one-time "Visit Site" notice.

If something is wrong, `npm run share` explains it and exits cleanly. It handles:

- ngrok not installed
- missing or rejected token
- another ngrok session already running
- port already in use
- no tunnel after 25 s

It never prints your token, and it scrubs token-like strings from any ngrok output it relays.

## How a session works

1. **Host:** on the main menu, picks a car with the arrows (it is shown in the city behind the
   menu, with its measured numbers in the **Car** tab; the **City map** tab shows every route),
   enters a name, then **Create room**. Players start the session in the car they picked. The URL becomes `/r/<invite>`, and the lobby
   shows the invitation link with a Copy button.
2. **Players:** open the link, enter a unique name and **Join room**. Each player gets a seat
   token, kept in sessionStorage, so a reload or a dropped connection puts them back in the same
   seat.
3. **Everyone:** opens the **Garage**. Pick one of 12 cars, buy upgrades with before/after stats,
   and change paint, wheels, kits, tint, decals, underglow and plates. Then **Ready up**.
   **Test drive** lets you roam the city while you wait.
4. **Host:** sets the mode, map, laps, time of day, grid order, collisions and tyre wear & fuel, can kick players
   before the race, and presses **Start race**. If anyone isn't ready, the host is asked to
   confirm. The room then **locks**: nobody new can join, and cars and settings are frozen.
5. **The race:**
   1. A grid flyover, then "3, 2, 1, GO".
   2. The race runs through checkpoints and laps, with positions, wrong-way warnings, a
      minimap and name tags.
   3. Finished players spectate.
   4. Stragglers are marked DNF 60 s after the winner finishes.
6. **Results:** the host can **Restart** or go **Back to lobby**, where everyone can change cars
   again.

## Race features

- **Modes:** Circuit (laps), Sprint (A to B), Time Trial (everyone at once as ghosts), Drag and
  Free Roam.
- **Routes:** six of them: Downtown Circuit, Grand Loop, Harbor Circuit, Serpent Pass, Coastline
  Run and Highway Drag.
- **Conditions:** the host sets these, and they are the same for everyone:
  - time of day: morning, noon, sunset or night;
  - weather: clear, cloudy, rain or fog (visual only);
  - city traffic: off, light or normal.
- **Nitrous** (a €2,000 upgrade): about 6 s of +40% torque on Shift, from a bottle that refills
  slowly (about 55 s from empty).
- **Tyre wear and fuel** (on by default in circuits, sprints and time trials; the host can set
  them to off, on, or one stop): every car is fuelled and shod for the race distance.
  - **Fuel:** a clean drive finishes with about 15–20% left. Flat out on nitrous it gets tight,
    and a car that runs dry goes into limp mode: it crawls home at no more than 45 km/h (60 on
    the Grand Loop, whose long sweepers would otherwise cost a whole race).
  - **Tyres:** they wear with the grip you use and much faster when sliding. Worn tyres grip up
    to 14% less.
  - **Weight:** the fuel load weighs 45 kg and burns off, so cars get lighter through a race.
  - **HUD:** FUEL and TYRE meters, and a low-fuel warning.
- **Pit stops** (circuits): a yellow PIT bay sits in the right-hand lane on the first straight
  after the start line, with a sign and a fuel pump, and a yellow square on the minimap.
  - **The stop:** stop in the bay and the crew refuels and changes tyres at the same time. It
    takes up to 8 s for an empty tank and 4 s for a bald set, and 2.5 s at least.
  - **Leaving early:** once the jacks are down, flooring the throttle leaves with whatever has
    gone in.
- **One stop** (circuits of 2+ laps): each tank and set of tyres lasts half the laps (rounded up)
  plus 10%, so everyone has to pit once. Skipping it and crawling home in limp mode is far slower
  than stopping.
- **Headless bots** (`tests/support/bot.ts`, used by the integration tests and the load test)
  drive the same physics over the network. They:
  - make their own pit stops;
  - use nitrous on straights and fast sweepers, saving it for the last lap while keeping a fuel
    reserve;
  - pass other cars cleanly.

  See [docs/VEHICLE_PHYSICS.md](docs/VEHICLE_PHYSICS.md).

## Graphics and city life

- **Renderer:** Three.js's WebGPU renderer with node (TSL) materials, and the same materials on its
  WebGL 2 fallback. Post-processing runs as one node graph: temporal anti-aliasing, ground-truth
  ambient occlusion, screen-space reflections, motion blur, depth of field, bloom, eye adaptation,
  filmic tonemapping and grading. Cascaded shadows, image-based lighting from HDR panoramas and
  height fog with sun in-scattering light the city.
- **GPU work:** smoke, spray, sparks and nitrous flames are GPU compute particles; rain, splashes
  and wet roads are drawn on the GPU; pedestrians are skinned on the GPU from an animation texture.
- **Pedestrians:** ten realistic, rigged people (CC0 MakeHuman bodies, clothes and hair; CC0
  Quaternius motion), each recoloured per person. They walk the pavements, wait for the walk
  signal or a gap in traffic, cross, stop to talk, phone or wait, look at fast cars, turn to a horn
  and jump out of the way. Someone a car reaches anyway stumbles or falls over and gets up again,
  and people nearby react. Nothing is scored, nothing is graphic, and the pedestrians are drawn by
  each player's browser only: the server and the race never see them.
- **Adaptive quality:** an optional governor lowers resolution, then crowd density, then the most
  expensive effects to hold the frame rate, and only steps back up after a calm period, so it does
  not oscillate. **F3** shows a performance overlay (backend, frame-time percentiles, CPU and GPU
  time, draw calls, memory, pedestrians, particles), each value marked as measured or estimated.

See [docs/VISUALS.md](docs/VISUALS.md) for the architecture, measurements and limitations.

## Controls

| Action | Keyboard (rebindable) | Gamepad | Touch |
| --- | --- | --- | --- |
| Accelerate / brake / reverse | W / S (or arrows). Automatic: hold brake when stopped to reverse | RT / LT | GAS / BRAKE |
| Shift up / down (manual gearbox) | E / Q. Shift down from 1st when stopped for reverse | RB / LB | — |
| Steer | A / D | Left stick | ◀ ▶ |
| Handbrake | Space | A | HB |
| Nitrous | Shift | B (and RB with the automatic) | NOS |
| Camera (chase, close, hood, cockpit, cinematic) | C | Y | CAM |
| Look back | B | — | LOOK |
| Reset car | R | Back | RESET |
| Headlights / horn | L / H | D-pad up / — | — |
| Full map | M | D-pad down | — |
| Menu | Esc | Start | ☰ |
| Debug overlay | F3 or ` | — | — |

Rebind keys in **Settings → Controls**, which also switches the **gearbox** between automatic and
manual. **Settings → Camera** turns on a **rear-view mirror** at the top of the screen. Both are
also on the main menu under **Driving setup**. The **Graphics** tab picks Low, Medium, High, Ultra
or Cinematic (auto-detected on first run), and each option can be set on its own: resolution scale,
textures, shadows, reflections, anti-aliasing, ambient occlusion, motion blur, volumetric light,
depth of field, weather effects, vegetation, pedestrian density, character quality and view
distance, plus the renderer (WebGPU or WebGL 2), a frame limit and dynamic resolution. The **Audio**
tab has master, engine, environment, music and effects volumes.

## Project layout

```
client/   React UI (screens/, components/, state/) and the Three.js game (game/: rendering,
          world, vehicles, cameras, controls, audio, networking, physics prediction)
server/   HTTP + WebSocket server (networking/), rooms/, races/, sessions and security/,
          authoritative world simulation (simulation/)
shared/   Code both sides run: protocol/, physics/, maps/ (procedural city and routes), race/,
          vehicle-catalog/, upgrade-catalog/, configuration/
tests/    unit/, integration/ (20 real WebSocket clients), e2e/ (Playwright), support/bot.ts
scripts/  share.mjs (ngrok), loadtest.ts, build-server.mjs, shots.ts (before/after screenshots),
          readme-shots.ts and race-gif.ts (the README screenshots and GIF), perf.ts (frame-rate benchmark), racewear.ts
          (fuel and tyre bench), duel.ts (two-bot racecraft bench), audio-check.ts, probe.ts,
          cpuprofile.ts and smoke.ts (renderer checks), shaders/ (TSL sources), assets/
          (asset pipelines: characters.mjs and animations.mjs for the pedestrians, and the
          optional AI texture and sound generator)
docs/     DESIGN, MULTIPLAYER, VEHICLE_PHYSICS, GAME_DESIGN, ASSETS, TESTING, VISUALS, screenshots/
          (readme/ holds the images above)
```

## Documentation

- [docs/DESIGN.md](docs/DESIGN.md) covers architecture, rendering, the world, the UI and security.
- [docs/MULTIPLAYER.md](docs/MULTIPLAYER.md) covers rooms, the protocol, prediction, interpolation, reconnection and measurements.
- [docs/VEHICLE_PHYSICS.md](docs/VEHICLE_PHYSICS.md) covers the vehicle model, tyres, drivetrain, upgrades and tuning.
- [docs/GAME_DESIGN.md](docs/GAME_DESIGN.md) covers modes, the economy, cars, race rules and the HUD.
- [docs/ASSETS.md](docs/ASSETS.md) explains where every asset comes from (all procedural and original) and how the optional AI-generated textures and sounds are made.
- [docs/VISUALS.md](docs/VISUALS.md) covers the graphics and audio upgrade: what changed, before/after screenshots, presets and measured frame rates.
- [docs/TESTING.md](docs/TESTING.md) covers the test suites, the load test and the measured results.

## Known limitations

- **Hosting:** the game is hosted on one machine. Rooms live in memory, so restarting the server
  ends all rooms.
- **ngrok free plan:** the tunnel adds latency (usually 30–120 ms depending on region), and
  visitors see a one-time interstitial.
- **Software rendering:** without a GPU (for example SwiftShader or remote desktops), only the Low
  preset is playable. The game detects this and picks Low automatically.
- **Weather is visual.** Rain, fog and cloud are synchronised for everyone in the room but do not
  change grip; handling is the same in every weather.
- **Mobile:** touch controls work in landscape. Phones should use Low or Medium graphics.
- **Pedestrians are local and cosmetic.** Each player sees their own crowd; the server does not
  simulate pedestrians, so two players never see the same person. A car never slows for them or
  takes damage. Falls are authored animations blended with a physically driven slide, not a full
  ragdoll.
- **Collisions:** car-to-car collisions are resolved on the server. Because of latency you may see
  a small correction after contact.
- **Fairness:** physics prediction means a player's own car responds instantly. Other cars are
  shown about 110 ms in the past, which is the standard trade-off for browser racing.

