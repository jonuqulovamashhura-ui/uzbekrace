# Graphics record

Three passes are recorded here. The **GPU and pedestrian upgrade** (latest, next section) moved
rendering to WebGPU with a WebGL 2 fallback and replaced the stylised pedestrians with realistic,
animated people. The **photorealism pass** replaced the procedural cars with
real 3D models, moved lighting to photographed HDR environments, rebuilt the roads with
photographed surfaces, added a detailed downtown district, traffic and pedestrians, and fixed the
look problems listed below. The **first upgrade** (further down) took the original prototype to a
consistent art direction.

- [screenshots/compare-phase2.html](screenshots/compare-phase2.html): photorealism pass, 18 matched
  before/after views (`phase1/` → `phase2/`), four new views, and phone screenshots.
- The first upgrade's before/after screenshots were removed from the repository to keep it small.
  Its write-up below stands on its own.

All shots are captured by `scripts/shots.ts` on the High preset at 1600 × 900. GTA V was used as a
quality reference only; no assets, maps, textures or designs from it or any other game are used.

## GPU and pedestrian upgrade

- Screenshots: [compare-phase3.html](screenshots/compare-phase3.html) puts them side by side:
  [phase3/before/](screenshots/phase3/before/) (the start of this upgrade, WebGL),
  [phase3/after/](screenshots/phase3/after/) (WebGPU, High, all 26 views) and
  [phase3/webgl/](screenshots/phase3/webgl/) (the same build on the WebGL 2 fallback).
- Benchmarks: [benchmarks/](benchmarks/) (`baseline-webgl.json` before; `after-*.json` after).

### Rendering architecture

- **One renderer, two backends.** `client/game/rendering/gpu.ts` detects WebGPU (adapter request,
  software adapters refused) and `renderer.ts` creates Three.js's `WebGPURenderer`; without WebGPU,
  or when the player picks it, the same renderer runs on its WebGL 2 backend. Every material is a
  node (TSL) material, so both backends draw the same shaders: no second material path to keep in
  step. Settings → Graphics can force either backend; the choice applies on the next load.
- **Node post-processing.** The scene pass writes colour, normals, velocity and (with reflections)
  metalness/roughness as multiple render targets; ambient occlusion (GTAO), screen-space
  reflections, temporal anti-aliasing (TRAA), velocity motion blur, depth of field, bloom, eye
  adaptation, tonemapping and grading are one node graph. Transparent surfaces (glass, rain,
  particles) write their colour only and leave the opaque surface's velocity and normal in place
  (`keepSceneTargets` in `tsl.ts`), so TAA and motion blur follow what is behind them.
- **Motion blur** uses the scene's velocity buffer with a 0.3–0.5 frame shutter (wider with speed),
  and each streak is capped at 1.6% of the screen. The first version had a full-frame shutter and
  no cap; at 90 km/h the road, crossings and people at the kerb smeared into ghosts
  (`screenshots/phase3/after/13-rain-chase.jpg` was retaken after the fix).
- **Lighting.** Cascaded shadow maps (1–4 cascades by preset), HDR panoramas through PMREM for
  image-based light, and analytic height fog with sun in-scattering (Volumetric light on).
- **GPU work.** Smoke, spray, dust, sparks and nitrous flames are compute particles (one pool per
  kind, spawned from a small upload, simulated and drawn on the GPU). Rain streaks and splashes are
  GPU-animated; wet roads and puddles are in the ground shader. Pedestrians are skinned on the GPU.
  The multiplayer physics is untouched: the server stays authoritative and the client keeps
  predicting and reconciling its own car on the CPU. Only cosmetic simulation runs on the GPU.
- **Pipeline compilation.** On WebGPU the scene's pipelines are compiled in the background for the
  scene pass's own target (`precompile`: pipelines are keyed on the target's formats and outputs,
  so compiling for the canvas would build ones the frame never uses). This happens when the city is
  ready, when the preset changes and, for the race furniture only, at the countdown. Each
  pedestrian character is compiled the same way as it loads, then drawn out of sight for two frames
  for its shadow pipelines. Before this, driving on Medium had a 450–550 ms hitch every 3 s or so,
  and drawing the whole cast at once could freeze the first race for 4–15 s on a browser profile
  with no shader cache.
- **Adaptive quality** (`QualityGovernor` in `quality.ts`, Dynamic resolution on). Each second it
  compares the 90th-percentile frame time with the target (60 fps or the frame limit). Over budget it
  lowers the render scale (to 0.6), then crowd density (to 0.4), then halves the AO resolution and
  finally drops SSR. When the measured GPU time is well inside the budget the frame is CPU-bound,
  and it only thins the crowd, since a lower resolution would not help; under budget it climbs back in reverse, but only after a run of calm seconds
  that grows 1.6× after every drop, so it settles
  instead of oscillating.
- **Performance overlay** (F3): backend, preset and render scale, FPS, p50/p95/p99 frame times,
  CPU time, GPU time from timestamp queries, draw and compute calls, triangles, texture and buffer
  memory, pedestrians (simulated, visible, skinned), traffic, particles, governor state, latency,
  snapshots and prediction. Each value is marked `[m]` measured, `[e]` estimated (memory as tracked
  by the renderer, live particles counted on the CPU, GPU time on WebGL whose timer covers only part
  of the frame) or `[n/a]` where the browser cannot measure it.

### Presets

| | Low | Medium | High | Ultra | Cinematic |
| --- | --- | --- | --- | --- | --- |
| Render scale | 0.85 | 1 | 1.25 | 2 | 2 |
| Shadows | off | 2048, 1 cascade | 2048, 3 cascades | 4096, 3 cascades | 4096, 4 cascades |
| Anti-aliasing | FXAA | SMAA | TAA | TAA | TAA |
| AO / SSR / DOF | – / – / – | – / – / – | 0.5 / – / – | 0.67 / 0.5 / – | 1 / 1 / on |
| Motion blur | off | screen-edge speed blur | per-pixel velocity | velocity | velocity |
| Volumetric light | off | off | on | on | on |
| Particles (pool) | 1,500 | 4,000 | 8,000 | 16,000 | 32,000 |
| Pedestrians (simulated / skinned near) | 24 / 0 | 60 / 4 | 100 / 8 | 150 / 12 | 200 / 16 |
| View distance | 650 m | 1000 m | 1500 m | 2400 m | 3000 m |

Every row can be overridden on its own in Settings → Graphics. First run picks a preset from the
detected GPU: High for a fast GPU on WebGPU, Medium for a fast GPU on the WebGL 2 fallback (High
measured 35–40 fps there, see below), and Low for software renderers. SSR runs at a fraction of the
display's pixels, not of the supersampled render (0.25 on Ultra, 0.5 on Cinematic), and only on
surfaces that face up (road, puddles, bonnets and roofs).

### Pedestrians

- **Characters.** Ten people built from CC0 MakeHuman data by `scripts/assets/characters.mjs`
  (details and licences in [ASSETS.md](ASSETS.md)): photographed skin textures with normal maps,
  real eyes, brows, lashes and hair cards, fitted clothes and shoes, a 53-bone skeleton, and three
  levels of detail (26k–38k, 9k–13k and 2.5k–3.8k triangles). Per person the game recolours tops,
  bottoms and hair by luminance (folds, seams and prints survive) and varies height by ±4%, so the
  ten read as many more.
- **Animation.** 18 CC0 Quaternius clips retargeted to every character at load time
  (`crowd/retarget.ts`). Limbs follow the library's bone directions, so A-pose characters copy a
  T-pose library's arm angles; the torso, neck and head take plain rotations, since the two rigs put
  their bone tails in different places (matching those tilted the pelvis by 35°). Standing clips
  get a relaxed stance by two-bone leg IK (the library stands wide and staggered), and the
  library's tight fists are relaxed halfway. Each locomotion clip's natural speed is measured from
  the planted foot, and people play it at their ground speed over that speed (within 0.6–1.6×), so
  feet do not slide; speeds are chosen to stay inside each gait's range. Clip changes blend over
  0.3 s.
- **Drawing.** Close people (up to 8 on High, within 22 m) are full skinned meshes with head
  tracking (looking at fast cars, horns and incidents) and leg IK that plants each foot on the
  ground under it.
  Everyone else is GPU-skinned: one instanced draw per character and level of detail, with the
  pose read from a bone-matrix texture (all clips baked at 30 fps, half floats) in the vertex
  shader; the CPU writes 28 floats per person. Previous-frame poses are kept, so walking people
  produce correct motion vectors. People are culled by frustum and distance (hidden beyond 145 m on
  High) and pooled.
- **Behaviour** (`crowd/sim.ts`). A navigation graph of pavement lanes on both sides of every road,
  joined round corners and across junctions by crossings; crossings at signalled junctions follow
  the city's own light cycle, others wait for a gap in traffic. People keep right of oncoming
  people, follow or overtake slower ones, step round street furniture, press the crossing button,
  hurry when the signal changes, and stop to talk in pairs, phone, wait or look around on a
  schedule; each has a profile (pace, patience, nerves, curiosity, sociability). Close people think
  every frame, further ones at 20 or 8 Hz, drawn smoothly in between. Density follows the preset and
  the adaptive governor; spawning prefers places out of view.
- **Vehicles.** People look at fast cars and turn to horns. Seeing a car coming at them, they
  startle for 0.3–0.7 s and then run aside, so a slow car is dodged and a fast one may not be. A car
  that reaches someone knocks them back: a stumble, or at speed a fall to the ground, then they get
  up and walk on, while people within 12 m flinch and watch. Nothing is graphic, nothing is
  rewarded or scored, and all of it is client-side: the server, the race and other players are not
  affected.
- **Tests** (`tests/unit/crowd.test.ts`): signals agree with the lights, lanes stay off other
  roads, nobody walks backwards or jumps, clip rates stay in range, a fast car knocks someone down
  who gets up again, and a slow one is dodged.

### Performance

`npx tsx scripts/perf.ts --backend webgpu|webgl`: a real race on Downtown, driving, every frame
timed against a 60 Hz display for six seconds per scene, after a 9 s countdown and run-up. Apple
M1 Pro, headless Chromium (Metal), **1920 × 1080**, dynamic resolution off, light traffic, the
preset's own pedestrian density. Each preset runs in a fresh browser (no shader cache). Raw data:
[benchmarks/](benchmarks/). Values are day / night / rain.

**WebGPU** (`after-webgpu.json`)

| Preset | Average fps | 99th pct frame (ms) | CPU (ms) | GPU (ms) | Draw calls | Triangles |
| --- | --- | --- | --- | --- | --- | --- |
| Low | 60 / 60 / 60 | 19.9 / 20.3 / 20.6 | 4.5 / 5.1 / 5.1 | 0.6 / 0.6 / 0.6 * | 478–501 | 0.6–0.7 M |
| Medium | 60 / 60 / 60 | 21.0 / 22.4 / 23.3 | 6.9 / 7.5 / 7.9 | 4.7 / 5.0 / 4.3 | 662–725 | 3.7–4.0 M |
| High | 59 / 59 / 59 | 21.8 / 25.8 / 25.9 | 12.0 / 13.2 / 13.0 | 5.1 / 5.3 / 4.4 | 1094–1218 | 7.1–7.8 M |
| Ultra | 56 / 54 / 54 | 24.1 / 28.5 / 27.6 | 12.9 / 15.2 / 14.6 | 8.0 / 7.8 / 7.1 | 1133–1317 | 7.1–9.1 M |
| Cinematic | 38 / 33 / 32 | 52.2 / 47.8 / 44.2 | 16.0 / 21.4 / 19.8 | 21.0 / 22.5 / 20.0 | 1386–1664 | 9.1–11.9 M |

**WebGL 2 fallback** (`after-webgl.json`, same build, `--backend webgl`)

| Preset | Average fps | 99th pct frame (ms) | CPU (ms) | GPU (ms) | Draw calls | Triangles |
| --- | --- | --- | --- | --- | --- | --- |
| Low | 60 / 60 / 60 | 25.2 / 22.8 / 22.8 | 4.5 / 4.9 / 5.2 | – | 478–501 | 0.6–0.7 M |
| Medium | 57 / 59 / 59 | 31.9 / 24.1 / 25.0 | 8.5 / 8.1 / 8.6 | – | 662–719 | 3.7–3.9 M |
| High | 40 / 39 / 35 | 43.5 / 40.9 / 42.6 | 13.6 / 15.3 / 15.5 | – | 1097–1218 | 7.1–7.8 M |
| Ultra | 33 / 30 / 29 | 54.8 / 56.4 / 48.0 | 15.5 / 17.6 / 16.8 | – | 1133–1318 | 7.1–9.1 M |
| Cinematic | 22 / 21 / 21 | 73.7 / 70.5 / 63.4 | 20.6 / 22.0 / 21.0 | – | 1386–1665 | 9.1–11.8 M |

CPU is the time the renderer spends per frame on the main thread (scene traversal, draw
submission). GPU is from timestamp queries.

\* On Low the scene renders straight to the canvas, outside the timed pass, so the GPU figure
covers only part of the frame. On WebGL the timer query covers only part of the frame as well, so
those figures are left out here (they are in the JSON, marked estimated in the overlay).

**Against the start of this upgrade** (`baseline-webgl.json`: the old WebGL renderer, 1600 × 900,
the same scenes): High gave 57 / 60 / 57 fps then (1% low 37 / 54 / 40) and gives 59 / 59 / 58
now at the same resolution (1% low 48 / 38 / 37, `after-webgpu-high-1600x900.json`), while
drawing about 1.8 times the triangles (7–8 M against 4.1 M: skinned people, cascaded shadows,
denser props).

**Fixes after the first measurements.** The first version of this upgrade was slow in a normal,
visible browser window: 17–34 fps on High with stalls of up to a second, and once a 20 s freeze
at the start of a race. Three causes, all fixed:

1. **The lobby rebuilt the route preview every frame** (a bug from before this upgrade: the race
   view's key was reset each frame and the preview made again). Under the old WebGL renderer
   that was cheap; under WebGPU every new material is a new shader build, so the lobby built
   ~40 shaders and 4 GPU pipelines a frame. Now the preview is built once per route.
2. **Every part of every car cast shadows.** The hand-built cars are ~50 meshes split by material,
   so the player's car alone cost ~170 shadow draws across the cascades. Each car now casts from
   one low-detail stand-in on a shadow-only layer (`SHADOW_LAYER`): its shadow looks the same and
   costs a few draws. High went from ~1,650 to ~1,100–1,200 draws a frame.
3. **The governor made a CPU-bound frame worse.** It lowered the resolution (no help when the CPU
   is the limit) and rebuilt the post chain to change the AO resolution (a shader-compile stall,
   which it then read as more slowness). Now, when the measured GPU time is well inside the
   budget, it only thins the crowd, and AO resolution changes in place.

**Freezes when cars appeared, and the rear-view mirror.** After that, a car coming into view
still froze the game for up to a second, and the mirror sat at the bottom of the screen, upside
down. On WebGPU every shader is compiled for the exact render target and set of lights it is drawn
with, and a pipeline first needed mid-frame stalls that frame. The causes, all fixed:

1. **Background compiles failed.** three.js (r187) runs one `compileAsync` at a time (a second one
   started meanwhile fails), and it does not restore the render target it was given between the
   objects it builds, so most shaders were built for the wrong target and built again when first
   drawn. All compiles now go through one queue in the renderer, and a small patch
   (`keepCompileTarget`) restores the target for each build.
2. **New cars were drawn before they were compiled.** Traffic and other players' cars are now
   compiled in the background, every level of detail, and stay hidden until that is done (a few
   frames, about 300 m away). The precompile of the city covers all of it, not only what the
   camera sees in the lobby.
3. **Your car's headlights rebuilt every lit shader.** Each light is part of every lit shader's
   key, so the headlight spots made with your car rebuilt the whole city's shaders when a race
   started or the car changed (50+ pipelines, about half a second). The spots are now made once
   and lent to your car.
4. **The mirror.** It was placed with the old renderer's bottom-left viewport origin and sampled
   its image with the wrong vertical direction; both are fixed. It also produced invalid shaders
   for materials with their own outputs (three.js merges output sets into a plain node, which
   lost the guard that maps them to the mirror's single colour target), and every one of its
   frames re-rendered the three shadow cascades (~500 draws). The guard now survives the merge, the
   mirror draws colour only and reuses the frame's cascades, and it sees 120 m behind.
5. **The countdown hitch.** Four causes, each found by timing the start frame:
   - Lending the headlight spots by re-parenting them to your car still changed the scene's light
     order, which is part of the same key (~225 ms). The spots now stay where they are in the
     scene and are moved to the car's lamps every frame.
   - Your own car and the race furniture were drawn on the frame they were made. Both are now
     compiled first in the queue and shown when that is done, or after 1.5 s at the latest.
   - Everything compiled in the background had its shader nodes built a second time when first
     drawn (~7 ms an object, ~100 ms for the pedestrians at the start). three.js keys that work
     on the render call's nesting depth, and a background compile starts at a different depth
     from the frame's scene pass, which renders inside post-processing. The renderer now records
     the depth each target is really drawn at and compiles at it (`trackContextDepth`).
   - The pedestrians' warm-up drew them 500 m below the camera, outside the shadow cascades, so
     their shadow pipelines were left for the first race. They now warm up just under the ground,
     and when the camera jumps at most one new close-up figure is made a frame.

Measured headless at 1600 × 900 on High, free roam with normal traffic (`scripts/probe.ts`):
driving with ~20 traffic cars had no frame over 100 ms with the mirror off or on; with the mirror
on the drive averaged 55 fps, against 43 before (59 with it off). The mirror now costs ~67 draws
and ~2 ms of CPU a frame. In a visible browser window, 15 s of driving with the mirror and traffic
ran at 57 fps with no frame over 100 ms.

At the start of a race (same setup, Downtown Circuit with normal traffic), the worst frame of the
countdown went from ~430 ms to under 100 ms on WebGPU, mirror off or on: in six runs, none of the
frames from the start to driving took over 100 ms. Your car appears 0.65 s after the start (1.1 s with the
mirror, whose shaders are compiled too). On the WebGL fallback (Medium) the start frame was
~230 ms in two of three runs; its compile times vary a lot from one fresh browser to the next
(the committed code before this measured 585 ms in the run it was compared with).

What the numbers say:

- **Low, Medium and High hold 60 fps** at 1080p on WebGPU on this laptop (High 59 average; its
  1% lows of 39–46 are a few frames over budget a second at most). In a visible browser window a
  full race on High ran at 60 fps with 8–13 ms of CPU per frame and no frame over 150 ms from the
  countdown to 198 km/h.
- **Ultra is 54–56 fps**: still CPU-bound (13–15 ms), with the GPU at ~8 ms.
- **Cinematic is a stills and replay preset**: 32–38 fps (2× supersampling, SSR, depth of field,
  four cascades).
- **WebGL is the fallback, not the target.** ANGLE on Metal spends more CPU per draw, so High
  runs at 35–40 fps there and a fast GPU without WebGPU starts on Medium (57–60 fps).
- **Stalls.** With the background precompile, no frame over 300 ms remains after the countdown in
  repeated traces, and none of the 15 benchmark scenes above had a frame over 73 ms. One
  fresh-browser run earlier froze once for 9.6 s at the first scene and could not be reproduced
  since; it is noted under Limitations.

20-player load test (`npm run loadtest`, unchanged server), three runs: server tick 0.40–0.49 ms
average (2.16 ms worst), 20.5 snapshots/s and 351–360 kbit/s per client, no errors; 20/20 bots
finished in two runs, and in one a bot did not finish in time. Pedestrians add no network traffic
and no server work.

### Limitations

- **Characters come from a free generator, not a scan library.** MakeHuman bodies and outfits are
  convincing at street distance and good up close, but faces are less detailed than film or AAA
  heads, hair is cards with alpha test (no strand shading), clothes are skinned with the body (no
  cloth simulation), and there are ten base people and nine outfits.
- **No full ragdoll.** A knock-down is an authored stumble or fall with a physically driven slide
  and a get-up, not a simulated body; balance recovery and pushes are the same clips.
- **Animation set.** One walk per character (from three gaits), no turn-in-place, start or stop
  clips (turns and stops are blended), and foot placement (two-bone leg IK onto the ground height)
  runs only on the close, fully skinned people; GPU-crowd feet follow the clip on flat ground.
- **Pedestrians are cosmetic and local.** The server does not simulate them, so players see
  different crowds, and cars are never slowed or damaged by them.
- **No ray tracing.** Reflections are screen-space (Ultra and Cinematic) over the HDR environment.
- **Shadow cost.** The three cascades on High still re-draw the city's shadow casters (about 400
  of the ~1,100 draws a frame).
- **Measured on one machine** (Apple M1 Pro, Chromium). The targets for low-end GPUs (Low ≥ 30
  fps) and for discrete GPUs (Ultra ≥ 60 fps) were not checked on such hardware. On this laptop
  Ultra reaches 54–56 fps at 1080p, not 60, because the CPU limits it (see Performance).
- **Known issues.** Now and then the background precompile on High and up logs one rejected
  pipeline ("Color target has no corresponding fragment stage output", a three.js r187 issue with
  multiple render targets). That pipeline is then compiled on first use, as all pipelines were
  before. One fresh-browser benchmark run froze once for 9.6 s at its first scene, and repeated
  traces have not reproduced it. It is probably Metal shader compilation in Chrome's GPU process,
  which a normal browser profile caches after the first visit.

## Photorealism pass

### Problems found at the start

1. **Cars** were procedural lofts. They had the right proportions but read as game props.
2. **Colour**: an unnatural blue cast in shade and washed-out, sky-blue reflections on paint.
3. **Contact shadows** showed as soft rectangles under every car, with visible edges.
4. **Night** was too dark overall, while lit windows were over-bright.
5. **Rain**: oversized streaks, white spray at night, and wet roads that behaved like mirrors.
6. **Roads** were one clean tiling texture, with no cracks, drains or furniture.
7. **The city** had no traffic and no people.
8. **Garage**: a mirror floor that doubled every car, and poor framing on phones.
9. **Phones**: lobby panels squeezed to their headers, a clipped garage, and HUD elements
   overlapping the touch pedals in landscape.

### What changed

| Area | Change |
| --- | --- |
| Cars | Twelve hand-built CC BY 4.0 models of original designs: eleven by vinish.dev and one from the Khronos samples ([ASSETS.md](ASSETS.md#third-party-art)). Each keeps its own materials, lamp units and interior; the game sets the paint, spins and steers the model's own wheels and fits bought rims (other cars' own rims) and tyre looks onto them, writes its plate text on the model's plates, lights the model's own lamps, and places the cockpit camera behind the modelled steering wheel. Two levels of detail. Physics shapes are separate and unchanged. (The earlier image-to-3D bodies and their importer remain available, see ASSETS.md) |
| Lamps | Head, tail and indicator glow is limited to the front and rear ends of the body, so lamp-coloured texels on the flanks no longer light up at night |
| Image-based lighting | A photographed CC0 HDR panorama per time of day (and one for the garage), prefiltered with PMREM. On load each map is normalised and **white-balanced against its upper hemisphere**; this is what removed the blue cast and the blue reflections |
| Contact shadows | A superellipse falloff instead of a separable box, so there is no rectangular outline |
| Night | Panorama strength set for night rather than normalised to day, a cool moonlit key, and window glow toned down |
| Bloom | Only light above the threshold blooms, capped per pixel, so the moon's glint on glossy paint and a lamp just over the line no longer flood the frame; lit headlamps glow from the reflector rather than blowing out as one flat patch (`screenshots/cars/night-headlamps-before-after.jpg`, before on the left); the smoked lamps on the Vanta Pulse and Hakuto Ryu now keep a lit reflector too (`screenshots/cars/dark-headlamps-before-after.jpg`) |
| Rain | Darker exposure and fill; short streaks (0.55–1.05 m) that fade near the camera and dim with the scene light; spray tinted by scene light. Wet asphalt darkens and drops to roughness 0.2, and only puddles approach a mirror (0.07, with ripples), so roads are wet, not chrome |
| Roads | CC0 photographed asphalt, pavement and concrete with derived normal and roughness; cracks, patches and oil in the ground shader; kerb drain grates every 32 m; lane markings kept crisp |
| Reference district | 16 downtown buildings rebuilt from a CC0 modular facade kit (7,375 instanced pieces, 100 draws) |
| Street furniture | CC0 fire hydrants, bins and utility cabinets, instanced and collidable on the server |
| Traffic | Server-authoritative: the server drives traffic cars along lanes with following distance and give-way at crossings, collides them with players (a hard hit turns one into a physics-driven wreck), and sends them in the normal snapshots. Room setting **Traffic: Off / Light / Normal** (host only, default Light) |
| Pedestrians | Client-only decoration: up to 100 instanced walkers on the pavements (by preset) who step aside from cars. Settings toggle **City life** |
| Garage | CC0 workshop equipment (welding cart, generator, toolboxes, crates, boxes, drums) and a steel bench; the `autoshop_01` panorama for paint reflections; the floor mirror much weaker under a near-opaque polished slab; a wall washer behind the car |
| Phones | Lobby panels keep their height and the page scrolls; three-column garage in landscape and a taller car list in portrait; the race HUD moves to the top row when touch controls are shown |
| Finish banner | Text no longer mirrored when seen from behind |

### Performance

`npx tsx scripts/perf.ts`, Apple M1 Pro, Chromium, 1600 × 900, dynamic resolution off, light
traffic and pedestrians on. Raw data: [perf.json](perf.json).

| Preset | Scene | Average fps | Frames over 20 ms | 1% low | Worst frame | Draw calls | Triangles |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Low | day / night / rain | 60 / 60 / 60 | 0.6% / 0.3% / 0.3% | 53 / 51 / 51 | 31 / 60 / 20 ms | 336–344 | 0.55–0.59 M |
| Medium | day / night / rain | 60 / 60 / 60 | 0.3% / 0.3% / 0% | 52 / 53 / 53 | 29 / 60 / 19 ms | 577–626 | 3.6–3.7 M |
| High | day / night / rain | 60 / 60 / 60 | 0.3% / 0.3% / 0% | 53 / 52 / 53 | 31 / 60 / 19 ms | 644–705 | 4.0–4.1 M |
| Ultra | day / night / rain | 60 / 60 / 60 | 0.3% / 0.3% / 0% | 53 / 53 / 53 | 30 / 58 / 19 ms | 735–777 | 4.9–5.0 M |

The 20-player load test (`npm run loadtest`) with light traffic: server tick 1.6 ms average
(6.6 ms worst) of a 16.7 ms budget, 20 snapshots per second to every client, and **334 kbit/s per
client** down (305 kbit/s before traffic).

How it is held at 60 fps:

- **Car levels of detail.** Each body has a low-detail mesh with vertex colours, and far cars draw
  a single impostor mesh.
- **Instancing everywhere.** District kit pieces, street furniture, trees and pedestrians are
  instanced per material and culled by distance in chunks.
- **Pooled traffic cars.** Building a car view costs about 40 ms on the main thread. Traffic views
  are built ahead during the countdown (enough for the room's density) and reused with a repaint,
  so cars arriving mid-race never stall a frame. Before this, the 1% low with traffic was 22–24.
- **Compressed assets.** Meshopt geometry and WebP textures; the car bodies are 2.6–3.2 MB each.

### Limitations

- **Cars are free hand-built models, not studio assets.** The eleven bodies that were generated by
  image-to-3D are replaced by CC BY 4.0 models built by vinish.dev (`screenshots/cars/handbuilt-before-after.jpg`,
  generated on the left): clean panels and shut lines, real grilles, lamp units with lenses and
  reflectors that light at night (`lamps-night.jpg`), and full interiors for the cockpit camera.
  They are still a free library's work: materials are plain colours with few textures, badges
  and fine trim are simple, and the cars are picked by body type, so a few read differently from
  their catalogue names (the Taiga Ranger is a road SUV, the Rosso Classico a sixties coupe of
  another shape). Bought rims are other cars' stock rims, so there are ten designs in all
  (two per option). Painted rims are one flat colour over the whole rim, so a two-tone rim
  (black spokes, polished lip) becomes one colour; bolts and cap stay bare metal. A smooth
  windscreen at night mirrors the moon as a small glint; its brightness is capped so it does not
  bloom.
- **No screen-space or planar reflections** outside the garage. Wet roads and paint reflect the
  HDR environment, not nearby buildings, lights or cars.
- **Traffic is simple.** Cars drive straight through junctions (no turns), give way by slot order
  rather than by rules, and do not use traffic lights. They spawn and despawn out of sight.
- **Pedestrians are stylised** low-poly figures and purely decorative: they never cross roads and
  step aside from cars, but a car that reaches one anyway passes through.
- **One stall per night race.** Night scenes still show one frame of about 60 ms during the
  benchmark window (a first-use upload); averages and 1% lows are unaffected.
- **Only the reference district is kit-built.** The rest of the city still uses the shader
  buildings, which are flatter up close.
- **Measured on one machine**, in headless Chromium on an Apple M1 Pro. High-density displays rely
  on dynamic resolution, which is on by default.

## First upgrade: review of the starting point

The first build was complete as a game but read as a prototype. In order of how much each hurt:

1. **Cars** were an extruded side profile with a box greenhouse: no wheel arches, no curvature
   across the body, lights and plates floating on flat faces.
2. **Buildings** were plain boxes with a repeating window grid and nothing at street level.
3. **Lighting** was flat: navy shadows, washed-out paint, nothing for glass or clearcoat to
   reflect, and a night that was mostly black.
4. **Ground** was a single tiling canvas texture per surface, with no wear and no wet state.
5. **Trees and props** were cones and spheres.
6. **Garage** was a bare turntable in a studio environment.
7. **HUD and menus** worked but had a generic cyan "dashboard" look.
8. **Audio** was one engine recipe for every car, with no weather, no space and centred impacts.

## First upgrade: what changed

| Area | Before | After |
| --- | --- | --- |
| Car bodies | Extruded profile | Lofted from cross-sections per body style, with wheel-arch cut-outs, fender bulges, raked glass, rounded plan-view corners; lamps, grille and shut lines projected onto the surface; interior, brakes, arch liners, mirrors, wipers. Collision shape unchanged |
| Car motion | Wheel spin, steering, suspension | Adds body roll and pitch from acceleration, contact shadow, rear-wheel spray in rain, paint that dulls with damage |
| Paint and glass | Flat standard material | Clearcoat paint per finish, tinted glass with interior visible, chrome, reflections of a real skyline |
| Buildings | Box + window grid | Facade shader with eight wall types, windows fitted to each wall, frames, sills, blinds, storefronts with signs, plinths, parapets, weathering; instanced cornices, canopies, awnings, balconies, rooftop plant, masts, tiled gable roofs on houses |
| Ground | Tiling canvas | World-space shader: aggregate, repair panels, oil, manhole covers, grass variation; wet roads and puddles in rain |
| Vegetation | Cones and spheres | Limbed trees with leaf-textured crowns that sway, tiered pines, palms |
| Sky and light | One look per time | Morning, day, sunset, night × clear, cloudy, rain, fog, each with its own sun, fill, fog, exposure and grade; lightning in rain; brighter, readable night |
| Post | AO, bloom, SMAA | Adds a grade pass (saturation, contrast, vignette); AO no longer outlines soft overlays |
| Garage | Turntable | Tuning workshop with mirror-polished floor, lift, tool chests, tyre racks, overhead battens, preset camera views |
| HUD and menus | Cyan dashboard | UZBEK RACE identity: rev-limiter red on graphite, angular controls, tachometer dial with redline and shift light |
| Camera | Fixed feel | Corner lead, and sliders for distance, follow speed, shake and speed zoom |
| Audio | One engine recipe | Engine character per layout, body type and fitted parts; rev limiter, overrun pops, turbo flutter, gear whine; rain, wet-road hiss, thunder, tunnel reverb, distant city; impacts placed in 3D; mute switch |
| Assets | Procedural only | Procedural plus an optional, costed generator for textures and sounds ([ASSETS.md](ASSETS.md#generated-assets)) |

Multiplayer, rooms, the garage economy and its server validation, race rules, physics and the
ngrok flow were not changed. The one protocol addition is `weather` in the race settings, so
every player sees the same sky. Weather does not affect handling.

## First upgrade: performance

Measured with `npx tsx scripts/perf.ts`: a real race, driving through downtown, every frame timed
against a 60 Hz display for six seconds per scene. Apple M1 Pro, Chromium, 1600 × 900, dynamic
resolution **off** so the preset itself is measured. Raw data: [perf.json](perf.json).

| Preset | Scene | Average fps | Frames over 20 ms | 1% low | Draw calls | Triangles |
| --- | --- | --- | --- | --- | --- | --- |
| Low | day / night / rain | 60 / 60 / 60 | 0% / 0% / 0.3% | 56 / 57 / 56 | 302 | 0.39 M |
| Medium | day / night / rain | 60 / 60 / 60 | 0% / 0% / 0% | 55 / 56 / 55 | 461 | 0.87 M |
| High | day / night / rain | 60 / 60 / 60 | 0% / 0% / 0% | 55 / 55 / 56 | 519 | 1.11 M |
| Ultra | day / night / rain | 60 / 57 / 55 | 0% / 13.9% / 17.7% | 56 / 43 / 42 | 564 | 1.89 M |

Against the first build on the same High view (downtown, day, chase camera): draw calls went from
644 to 514 and triangles from 2.57 M to 1.11 M, while every surface gained detail.

How the budget was held:

- **One draw per building.** All facade detail is in the shader; trim is instanced.
- **Chunked culling.** Props and trim are instanced per 360 m cell and hidden by distance, which
  took the scene from 4.1 M triangles (first pass of the new city) to 1.1 M.
- **Decimated distant cars.** Parked and far cars use a nine-point ring version of the same loft.
- **Ambient occlusion from the frame's depth buffer.** The stock pass re-draws the whole scene for
  depth and normals. Reading the depth already rendered, at half resolution, cut High from about
  14.2 ms to 10.2 ms of GPU work per frame and halved the draw calls. Before this change the same
  benchmark gave **45 fps on High and 34 fps on Ultra**.
- **Dynamic resolution** as a safety net on slower GPUs and high-density displays.

Server cost is unchanged: the 20-player load test still runs the simulation in 0.35 ms per tick
with 20 snapshots per second to every client.

## First upgrade: limitations (superseded by the photorealism pass above)

- **Cars are procedural.** They read as a sedan, a muscle car, a sports car and an SUV with
  correct proportions, but they are not hand-modelled production cars: surfacing is simple around
  the nose and tail, and there is no damage deformation (damage shows as dulled paint, smoke and
  sparks).
- **No generated assets are installed.** The generator is built and its runtime path is tested
  with local stand-in files, but no paid generation has been run. Roads, walls and sounds are
  the procedural versions.
- **Ultra** drops below 60 fps at night and in rain on an M1 Pro at 1600 × 900 unless dynamic
  resolution is on (it is by default).
- **High-density displays** render 1.5 to 4 times the pixels of the benchmark. Dynamic resolution
  covers this; the table above does not.
- **Weather is cosmetic** and identical for everyone in the room. There is no wet-grip model.
- **City life is light.** There is no moving traffic or pedestrians; life comes from parked cars,
  signals, lit windows, signs, swaying trees and distant sound.
- **Reflections** are from one captured environment per time of day, not screen-space or
  ray-traced. Only the garage floor is a true mirror.
- **Measured on one machine.** Frame rates are from one Apple silicon laptop in headless Chromium.

