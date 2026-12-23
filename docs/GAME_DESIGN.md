# Game design

## Pitch

Twenty friends, one link and a whole city. A UZBEK RACE night out has four beats:

1. Show up in the lobby.
2. Argue in the garage about whether a turbo beats racing tyres on a €10,000 budget.
3. Line up on a grid between downtown towers and race.
4. Laugh at the replay of who went into the harbour.

Between races, everyone can cruise the city in Test Drive or Free Roam.

## Modes

| Mode | Routes | Rules | Ranking |
| --- | --- | --- | --- |
| **Circuit** | Downtown Circuit (1.9 km), Grand Loop (6 km), Harbor Circuit (2.7 km) | 1–10 laps, collisions on or off | finish order |
| **Sprint** | Serpent Pass (2.6 km), Coastline Run (1.8 km) | point to point through every checkpoint | finish order |
| **Time Trial** | any circuit or sprint | everyone starts together as **ghosts** (no collisions) | best single lap or run |
| **Drag** | Highway Drag (800 m) | straight line, launch and shifts | finish order |
| **Free Roam** | whole city | no timer, no checkpoints; resets put you on the nearest road | — |

The host can also choose:

- **Time of day:** day, sunset or night. This changes lighting, headlights, bloom and city lights.
- **Grid order:** random, join order, or reverse join order.
- **Collisions:** on or off. When off, cars are ghosts.

## Race rules (all enforced by the server)

- **Start:** a 2.5 s flyover of the grid, then a 3-2-1-GO countdown. Cars are held until GO.
  Revving on the line is allowed; jumping the start is impossible.
- **Checkpoints:** gates must be crossed **in order and forwards**. The HUD arrow and the minimap
  always point to the next one. Skipping gates gains nothing.
- **Laps:** in circuits, the first crossing of the start line from the grid starts lap 1. Lap and
  best-lap times are measured on the server.
- **Wrong way:** driving against the route shows a red WRONG WAY warning and plays a sound.
- **Reset (R):** puts you back at your last checkpoint (or your grid slot) facing the right way. It
  has a 2.5 s cooldown and is not allowed during the countdown. The car also resets automatically
  after 1.2 s in deep water or 3 s upside down.
- **Finish:**
  - Finished cars become ghosts and coast to a stop, and their drivers can spectate.
  - 60 s after the first finisher, everyone still racing is marked **DNF**.
  - There is a hard cap of 25 minutes per race.
- **Disconnects:** your car stays in the race, held with the handbrake if your inputs stop. Rejoin
  with the same tab or link within 5 minutes to carry on.
  - Players who leave for good are ghosted and finish as DNF.
- **Results:** a table with positions, total times, best laps and DNFs. The host can **Restart**
  (same settings and cars) or go **Back to lobby** (unlocks the garage).

## Economy

- **Budget:** every player has a fictional **€10,000** budget per room. It has no real value and
  is never saved.
- **Pricing:** all 12 cars are free. Upgrades cost €400–€3,500 and cosmetic parts €0–€1,500. Paint
  differing from factory colours costs €200 for primary, €120 for secondary and €50 for a custom
  plate. Bought rims can be painted any colour for €150 (stock rims cannot); going back to stock
  rims removes and refunds the paint.
- **Refunds:** removing an item refunds it in full, and **Reset & refund** returns everything.
- **Choices:** the budget fits about three big upgrades, or two upgrades plus a full visual
  makeover. The interesting decisions are trade-offs:
  - Turbo against Engine.
  - Racing tyres against Brakes plus Suspension.
  - Nitrous against looks.
- **Authority:** all of it is validated by the server. The client only *displays* the price and
  the remaining budget, and any purchase the server refuses shows a clear message.

## Garage

- **Cars tab:** 12 fictional cars, with class, drivetrain, power, 0–100 km/h time and performance
  index (PI).
- **Performance tab:** 14 upgrades in groups (engine, drivetrain, tyres, chassis, aero, boost).
  Each shows its effect, trade-off, price and installed state. Incompatible items such as two tyre
  sets offer a swap.
- **Visual tab:**
  - Primary and secondary paint (swatches or any colour), paint finish (gloss, metallic, matte,
    pearl, chrome).
  - Rims, wheel size, tyre look, spoiler, front and rear bumpers, side skirts, body kit (street or
    widebody).
  - Window tint, decals (stripes, side stripe, race number, livery), underglow colour, exhaust tips, ride height and
    licence plate text.
- **Stats panel:** power, torque, weight, 0–100 km/h, top speed, braking 100–0, cornering g,
  handling, launch and PI. A purchase shows **before → after** bars. The numbers come from running
  the real physics (see [VEHICLE_PHYSICS.md](VEHICLE_PHYSICS.md)).
- **3D workshop:** shows the car you are building, on a lift bay in a tuning workshop, with live
  cosmetic changes. Drag to rotate, scroll to zoom, or use the view buttons (3/4, front, side,
  rear, wheel, top).

## HUD

- **Position and laps:** position (1/20), lap (2/3), race timer, best and last lap, checkpoint
  count.
- **Standings:** a live list with gaps and your own row highlighted, plus a finished or DNF state
  for each driver.
- **Tachometer:** a dial marked in thousands of rpm with a redline band and shift light, digital
  speed and gear (R/N/1…) in the centre, and nitro, damage and boost bars.
- **Navigation:** a next-checkpoint arrow with distance, and a rotating minimap with the route,
  next gate and every car in its player colour. Press **M** for the full city map.
- **Race messages:** countdown, GO, WRONG WAY, finish banner with position, and a spectating bar
  with previous and next controls.
- **Connection and camera:** connection quality (ping) and the camera name.
- **Name tags:** shown above other cars, fading with distance.
- **Debug overlay (F3):** FPS, frame time, draw calls, triangles, RTT, snapshot rate, bandwidth,
  server tick, interpolation delay, pending inputs, prediction corrections and preset.

## Accessibility and comfort

- Every key can be rebound.
- Gamepads use standard mapping with analogue triggers and steering.
- Touch controls appear automatically on touch devices.
- Speed blur is off on Low. Camera shake, speed zoom, chase distance and follow speed each have a
  slider (Settings → Camera); shake and zoom can be turned off completely.
- Sound has per-bus sliders and a mute-all switch.
- All text is real DOM text, so it is readable by screen readers and zoomable.

## Fiction and originality

- **Setting:** Uzbek Race is an invented coastal city.
- **Cars:** the brands (Kessler, Vanta, Orion, Hakuto, Brava, Ironclad, Strada, Nimbus, Taiga,
  Kaido, Rosso, Meridian) are invented. The car shapes are generic body styles generated from
  dimensions.
- **Assets:** nothing is taken from any commercial game (see [ASSETS.md](ASSETS.md)).

