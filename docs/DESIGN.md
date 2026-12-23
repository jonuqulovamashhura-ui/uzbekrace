# Design

## Goals and constraints

- **Distribution:** a playable 3D racing game that runs on one machine and is shared with a link.
  No databases, accounts, cloud services or paid assets.
- **Authority:** the server decides everything that matters (positions, races, money). Browsers
  only predict and present.
- **Minimal dependencies:**
  - Runtime: `three`, `react`, `react-dom` and `ws`.
  - Tooling: Vite, esbuild, TypeScript, Vitest and Playwright.
  - The physics, city generator, audio and UI are written for this project.

## Architecture

```
shared/        (runs on both sides, no DOM / no Node APIs)
  configuration/  tunables: tick rates, limits, economy, race timings, modes
  maps/           procedural city: terrain, roads (with junction heights), world (buildings,
                  props, colliders, height/surface grids), routes (racing lines, gates, grids)
  physics/        vehicle model, per-tick step, spec from car + upgrades, measured stats
  race/           checkpoint progress, ranking, wrong-way, autopilot (tests/bots)
  protocol/       JSON message types, binary input/snapshot codecs
  vehicle-catalog/, upgrade-catalog/  cars, upgrades, cosmetics, garage rules + pricing

server/
  networking/server.ts  HTTP static + /healthz + WebSocket /ws, rate limits, 60 Hz loop
  rooms/room.ts         players, host, settings, phases, garage, kick, resets, broadcasts
  races/race.ts         grid, countdown, progress, DNF, results
  simulation/world-sim.ts  authoritative cars: input queues, physics, collisions
  security/security.ts  ids/tokens, name sanitising, token buckets, origin + IP checks
  dev.ts / index.ts     dev (Vite middleware) and production entry points

client/
  App.tsx, screens/, components/   React UI: menu, join, lobby, garage, HUD, map, settings…
  state/                           store (useSyncExternalStore), session, settings
  game/Game.ts                     the runtime: loop, prediction, interpolation, cameras, audio
  game/rendering/                  renderer + post-processing, effects, garage studio, textures
  game/world/                      city meshes, sky/lighting, race gates and ribbons
  game/vehicles/                   procedural car models and their per-frame view
  game/cameras/, controls/, audio/, networking/, physics/
```

The React UI and the game runtime are separate on purpose:

- React re-renders only on store changes.
- The game loop runs at display rate in `Game.ts`, outside React.
- The HUD reads a plain mutable `game.hud` object at 20 Hz, so typing in the garage never stalls
  the 3D view and 60 fps driving never re-renders React.

## The world: Uzbek Race

The whole city is **generated from a fixed seed** at startup. It takes about 0.7 s on the server
and about 1.7 s in the browser, including meshes. No map files are shipped. It covers about
2 × 2 km:

- **Downtown:** a 7 × 8 grid of avenues and streets with towers.
- **Residential hills:** to the west, with houses and gardens.
- **Docks:** the industrial district east of the river.
- **Ring highway:** circles the city, with bridges over the river and coastline sweepers.
- **Coast road:** a beach road along the sea.
- **Serpent Pass:** a mountain road with switchbacks and a summit tunnel.

The details:

- **Roads:** polylines with a height profile that follows the terrain, smoothed and grade-limited,
  bridged over water and tunnelled under ridges.
  - **Junction pass:** wherever a road meets a more important one, it takes that road's height and
    ramps into it within the grade limit. Without this, separately profiled roads met with steps
    of up to 7 m.
  - **Test:** a unit test checks that every racing line stays under a 20% grade.
- **Terrain:** a 1025 × 1025 height grid at 2 m spacing. Roads are carved into it, and a separate
  "visual" grid keeps ground under bridges.
  - The physics height, surface type (road, concrete, grass, dirt, sand, water, rock) and colliders
    are all derived from the same data, so what you see is what you drive on.
- **Buildings:** each zone has its own style: glass towers, brick, offices, houses, warehouses.
  - Lit windows at night come from a shader, not textures per building.
  - Buildings are instanced and batched (≈ 8.7k instances in about 340 meshes).
- **Props:** streetlights (real lights near the camera at night), traffic lights, trees, bushes,
  parked cars, benches, barriers, guard rails and lane markings.
- **Routes:** six racing lines built from road slices, each with checkpoint gates (every 90–200 m,
  plus every sharp turn) and a 20-car grid.

## Rendering

- **Pipeline:** Three.js r187 with WebGL2. An `EffectComposer` runs RenderPass → GTAO (ambient
  occlusion) → UnrealBloom → speed blur (custom radial shader) → OutputPass (ACES tone mapping) →
  colour grade (saturation, contrast, vignette) → SMAA.
  - **Rear-view mirror:** when on, after the composer the scene is drawn again into a small
    half-float target (MSAA on Medium and up), then pasted mirrored left to right at the top
    centre of the screen. This pass skips post-processing, reuses the frame's shadow maps, sees
    200 m, and redraws every other frame. It cost about 1–2 ms on High in a downtown street. The
    HUD draws the housing and moves the checkpoint arrow below it.
  - Ambient occlusion reads the frame's own depth buffer (no second scene pass) and runs at half
    resolution on High, two thirds on Ultra.
  - **Dynamic resolution** (on by default, Settings → Graphics) lowers the internal render scale
    in 10% steps, to 60% at most, when a one-second window drops under 52 fps, and steps back up
    after a run of clean windows.
- **Sky, time and weather:**
  - A physically based sky with clouds and a sun direction per time of day (morning, day, sunset,
    night), and a PMREM environment map of the sky plus a ring of skyline boxes so paint and glass
    have something to reflect.
  - Hemisphere fill and a shadow-casting sun whose shadow frustum follows the camera.
  - Weather (clear, cloudy, rain, fog) is a room setting, so everyone sees the same sky. It
    changes cloud cover, sun strength, fog, exposure and saturation. Rain adds streaks, wet roads
    with puddles, spray off the rear tyres, and lightning with thunder. Weather is cosmetic: it
    does not change grip.
- **Materials:** cars use clearcoat paint, tinted glass, chrome and rubber over a lofted body
  (`carBody.ts`). Buildings are one instanced box each, drawn by a facade shader with eight wall
  types, windows fitted to each wall, storefronts and lit windows at night (`buildings.ts`).
  Roads, pavements and terrain share a ground shader with world-space wear and wetness
  (`groundShader.ts`).
- **Night:** headlight spotlights, emissive tail, brake and reverse lights, streetlight pools,
  window and sign glow, and stronger bloom. Exposure and fill are raised so the road stays readable.
- **Vehicle animation:** wheel spin and steering, suspension travel, body roll and pitch from
  acceleration, brake and reverse lamps, exhaust flames, and paint that dulls with damage.
- **Effects:** tyre smoke, sparks on impact, exhaust flames (nitro and pops), rain, wheel spray and
  skid marks (a ring buffer of 6000 quads that fades out).
- **Level of detail and culling:** cars switch to a simplified body beyond 160 m. Props and
  building trim are instanced in 360 m chunks that are hidden by distance, and terrain resolution
  and view distance scale with the preset.

| Preset | Pixel ratio | Shadows | AO / Bloom / SMAA / blur | View distance |
| --- | --- | --- | --- | --- |
| Low | 0.8 | off | — / — / — / — | 650 m |
| Medium | 1.0 | 1024 | — / ✓ / ✓ / — | 1000 m |
| High | 1.25 | 2048 | ✓ (½ res) / ✓ / ✓ / ✓ | 1500 m |
| Ultra | 2.0 | 4096 | ✓ (⅔ res) / ✓ / ✓ / ✓ | 2400 m |

The first run auto-detects the preset:

- **Low:** phones and software renderers (SwiftShader, llvmpipe).
- **High:** machines with 8 or more cores.
- **Medium:** everything else.

Measured frame rates are in [VISUALS.md](VISUALS.md#performance).

## Cameras

| Camera | Behaviour |
| --- | --- |
| Chase | Spring-follow with speed-based distance and FOV. Pulls in when a wall or terrain is between it and the car. Respects tunnel ceilings. |
| Close chase | Lower and nearer than chase. |
| Hood | Fixed to the car. |
| Cockpit | Fixed to the car, with the steering wheel and dashboard visible. |
| Cinematic | Roadside shots that cut as the car passes. |

- **Look-back:** available in every camera.
- **Shake:** on impacts (random jolts), and a smooth low road rumble at high speed.
- **Weight at speed:** the chase camera swings round behind the car up to 35% more slowly at
  speed, and the car body's roll and pitch take longer to build. Both carry the physics' slower
  high-speed steering.
- **Corner lead:** the chase cameras look slightly into the corner so the apex stays in frame.
- **Feel:** chase distance, follow speed, shake amount and speed zoom are sliders in Settings →
  Camera, saved per player.
- **Main menu:** the car picked on the menu, parked on a downtown street, with the camera slowly
  circling it at a long lens. Before the city has loaded, and on the join screen, a flyover of
  the city.
- **Rear-view mirror** (optional, Settings → Camera or the menu's Driving setup): a camera just
  above the roof looking back, its near plane past the car's own tail. Shown in the chase, hood
  and cockpit views, not while looking back or in the cinematic camera. See Rendering.
- **Results:** an orbit around the winner.
- **Spectating:** finished or spectating players cycle through the other cars.

## Audio (Web Audio)

Everything is synthesised live; optional generated samples can replace or layer over some sounds
(see [ASSETS.md](ASSETS.md#generated-assets)).

- **Engines:** each voice is built from engine orders: the firing frequency
  (`rpm/60 × cylinders/2`), its octave, the half order and a lumpy sub order for V8s. The mix goes
  through a waveshaper and two fixed body resonances, then a lowpass that opens with throttle.
  - **Per car:** engine layout (4, 6, 8 cylinders) and body type (muscle, sports, SUV, classic,
    drift) change the order mix, drive, resonances, level and horn pitch.
  - **Per upgrade:** sport exhaust is louder, raspier and pops on the overrun; a turbo whistles
    harder and flutters when it dumps boost; an intake adds induction roar; an engine build adds
    lump; a race gearbox whines and shifts faster.
  - **Load:** open throttle is brighter and louder, lifting off closes the note. A rev limiter
    stutters at the redline, and upshifts cut and pop.
  - Extras: nitrous hiss, tyre squeal and a horn. The 6 nearest remote cars get spatial voices.
  - **Generated engine loops:** where the files are present, each voice also plays its engine
    family's four loops (inline-four for 4 cylinders, six for 6 and 12, V8 for 8): idle, low and
    high revs under load, and coasting. They cross-fade by rpm (equal power, anchored at 13 %, 42 %
    and 85 % of the redline), the coasting loop takes over as the throttle closes, and each is bent
    in pitch around its anchor (rpm ratio to the 0.65 power, 0.7–1.55×). The synthesised note stays
    underneath at 40 % for each car's own character; the rev limiter cuts both. Generated tyre-skid
    and nitrous loops, turbo blow-off, backfire and gear-change clips replace their synthesised
    versions, and the engines start on the countdown's first beep.
- **Music:** three generated instrumental tracks stream through the music bus (menu and garage,
  race, final lap) and cross-fade when the race starts or the last lap begins. Without the files,
  a small generative synthwave loop plays instead.
- **World:** wind, tyre roar and road rumble scale with speed. Rain has a wash and roof patter,
  wet roads hiss, thunder follows lightning. Tunnels switch in a convolution reverb (generated
  impulse) and muffle the rain. A quiet city bed plays with occasional distant horns and passing
  traffic (local only, no network traffic).
- **Effects:** impacts are placed in 3D at the point of contact (thud, sheet-metal ring, glass on
  hard hits), plus UI and race one-shots (countdown beeps, checkpoint, lap, finish, wrong way,
  purchase and refund).
- **Mixing:** master, engine, environment, music and effects buses, each with a slider, and a
  mute-all switch. Audio unlocks on the first user gesture.

## UI

The UI is React 19 with one external store (`useSyncExternalStore`) and plain CSS.

- **Identity:** rev-limiter red on graphite with ice-white type; hard corners, forward-leaning
  (skewed) controls and a slash mark through the brand. Cyan is kept for nitrous and checkpoints.

- **Screens:** main menu, join (with a room preview), lobby, garage, game and results.
- **Main menu:** three columns around the showcase car.
  - **Left:** what UZBEK RACE is, one call to action (**Host a race** or **Join a friend**), the
    three steps of a session (host and share, pick and tune, race), and **Driving setup**
    (gearbox, mirror, all settings).
  - **Centre:** the car picker, with arrows and dots for the 12 cars.
  - **Right:** tabs. **Car** has the measured numbers and blurb. **City map** shows every route
    in its own colour on the city map, with start dots, and hovering a route picks it out.
    **Controls** and **About** are the other two.
  - **Carried over:** the picked car is remembered, and the lobby switches you to it once on
    arrival.
- **HUD meters:** nitrous, damage, turbo boost and, in races with wear on, **FUEL** and **TYRE**.
  The tyre bar runs green to red as the tyres wear. A blinking label flags fuel under 10% or tyres
  past 70% worn, and a banner reads "LOW FUEL" or "OUT OF FUEL · LIMP MODE" (on circuits with
  "· PIT AFTER THE START LINE"). During a pit stop a yellow-edged PIT STOP panel shows the stop
  time and the fuel and tyre bars filling.
- **Pit box:** a painted yellow bay with hatched ends and "PIT" on the road, a "PIT · FUEL ·
  TYRES" sign on a post and a fuel pump with a lit top. It is shown only when the race (or the
  lobby's settings) has wear on, and marked by a yellow square on the minimap and full map.
- **Overlays:** settings, pause menu, full map, toasts, a "Reconnecting…" pill and a debug overlay
  (F3).
- **Responsive layouts:** desktop, laptop (stacked garage below 1100 px), tablet and phone
  landscape (touch controls), with a portrait "rotate your device" hint.
- **Garage:** a separate WebGL renderer showing a tuning workshop: blockwork walls, roof trusses
  and LED battens, roller doors, a two-post lift, workbench, tool chests, tyre racks and a
  polished concrete floor that is a real mirror under a translucent slab. Reflections on the car
  are captured from the room itself. Orbit and zoom freely, or jump to preset views (3/4, front,
  side, rear, wheel, top). The main city scene pauses rendering while the garage is open.

## Security

| Concern | Measure |
| --- | --- |
| Room privacy | 128-bit random invite ids, no room listing, `Referrer-Policy: no-referrer` |
| Seat hijack | 192-bit seat tokens (sessionStorage), constant-time compare, never logged |
| Cheating | Server-side physics, races, economy and prices; inputs are the only gameplay data accepted |
| Malformed data | Strict shape checks, size caps (4 KB JSON / 256 B binary), bounded input batches |
| Flooding | Per-socket token buckets (JSON 25/s, inputs 90/s); per-IP connection and room-creation caps; global caps |
| Cross-site use | WebSocket `Origin` must be this host or the public URL; `X-Frame-Options: DENY`; CSP `default-src 'self'` |
| Injection | Names and plates sanitised server-side; React escapes all text; no `innerHTML` |
| Secrets | ngrok token never read, printed or stored by the project; `.env*` git-ignored; nothing secret in the client bundle |
| Path traversal | Static file server resolves inside `dist/client` only |

