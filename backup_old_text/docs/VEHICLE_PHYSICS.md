# Vehicle physics

`shared/physics/` is deterministic TypeScript with no engine dependency. The server runs it
authoritatively. Every client runs the identical code to predict its own car and to measure garage
stats. The goal is to feel **arcade-realistic**: weight transfer, grip limits, oversteer and
understeer you can feel, while still being forgiving enough for a party race with 20 people on
keyboards.

## Model

Each car is a 6-degree-of-freedom rigid body: position, orientation quaternion, linear and angular
velocity, and principal inertia derived from its mass and dimensions.

The simulation steps at **60 Hz with 2 substeps** (1/120 s each). Every substep runs the
following stages.

1. **Suspension:** four spring-dampers (`springK` and `damperC` from each car's natural frequency
   and damping ratio). Each one raycasts down to the terrain/road heightfield, and contact normals
   come from the heightfield gradient. An anti-roll bar couples left and right. Compression is
   exported for the visuals. On landing, the bump stops add a harshness term scaled by
   `bumpSensitivity`.
2. **Tyres:** a slip-angle model per wheel.
   - **Lateral force:** rises linearly to the tyre's `peakSlip`, then falls towards the sliding
     level `slideGrip`. This gives a clear limit you can feel.
   - **Friction circle:** longitudinal and lateral demand share one friction circle, so braking or
     full throttle in a corner reduces cornering grip.
   - **Load sensitivity:** grip grows less than linearly with load, so weight transfer matters.
   - **Speed:** grip fades at high speed (heat, and less time for the rubber to key into the
     road). There is no loss up to 80 km/h, then `speedGripLoss · f^1.5`, where `f` runs from 0
     at 80 km/h to 1 at 250 km/h. The loss is 12% of grip at 250 km/h (about 4% at 160 and 7% at
     200), and racing tyres lose a quarter less. Downforce wins some of it back, and it also
     lengthens braking from very high speeds.
   - **Surface:** grip and rolling drag are multiplied per surface. Road is 1.0, concrete 0.95,
     dirt 0.74, grass 0.66, sand 0.55 and water 0.3.
   - **Skid output:** each wheel reports a 0–1 slip value that drives tyre smoke, skid marks and
     squeal.
3. **Engine:** a torque curve built from peak torque, idle, redline and the rpm of the torque peak,
   with a soft limiter.
   - **Turbo:** boost spools with a first-order lag (`turboLag`), adds up to `turboGain` torque,
     and makes a blow-off sound when you lift.
   - **Nitrous:** adds `nitroGain` torque while held. It drains over `nitroCapacity` seconds and
     recharges slowly.
   - **Engine braking:** off the throttle with the clutch in, the engine drags
     `peakTorque · (0.06 + 0.24·(rpm/redline)²) · (1 − throttle)`. The gearbox multiplies this
     at the driven wheels, so a lower gear slows the car harder.
     - **When it applies:** it fades out near idle (where the clutch would slip), is off during
       shifts, and only resists the direction the gear drives.
     - **Through the drivetrain:** it goes through the differential like drive torque, so a lift
       mid-corner gently loads a rear-drive car's tail.
     - **How much:** lifting at 100 km/h for 2 s now loses 3–5 km/h in 5th and 5–8 km/h in 3rd,
       against about 2 km/h before. That's 0.05–0.15 g, depending on gear and revs.
     - **Per car:** `engineBraking` on the spec (1 for every car today).
4. **Gearbox:** automatic by default, manual as a player setting.
   - **Upshift** at 93% of the redline.
   - **Downshift** when revs fall and the lower gear won't over-rev. It kicks down earlier at full
     throttle.
   - **Off the throttle:** the lower gear may rev to 72% of the redline under braking (a little
     engine braking) and 55% when coasting. A long lift is a calm coast, not a string of
     high-rev downshifts.
   - **Shift time:** each shift cuts torque for the car's `shiftTime`.
   - **Reverse:** hold brake while stopped for 0.25 s. The pedals then swap roles, and reverse is
     limited to about 35 km/h. Throttle returns to first gear.
   - **Manual:** the input carries the gear the driver wants (`manual`, `gear`) and the car takes
     it when that is safe. One shift at a time, each with the usual torque cut. A downshift that
     would spin the engine past 103% of its redline is refused, as a real gearbox's protection
     would. Reverse goes in, and comes out, only below 1.5 m/s. The pedals never swap: brake is
     always brake, and throttle drives backwards in reverse. The requested gear is absolute
     rather than an "up"/"down" event, so the server repeating a car's last input when its queue
     runs dry can never shift twice.
5. **Drivetrain:**
   - FWD, RWD or AWD, with an AWD torque split (`frontDriveShare`).
   - The differential is modelled as a partial lock (`diffLock`) between the driven wheels.
   - Open diffs spin the inside wheel when you power out of a corner; the LSD upgrade locks it.
6. **Brakes:** a total `brakeForce` with a front/rear bias. The handbrake locks the rear axle,
   which is how you start a drift.
7. **Aerodynamics:** drag `½ρCdA·v²`, which sets top speed, and downforce `½ρClA·v²`, which adds
   tyre load at speed.
8. **Steering:** the maximum wheel angle shrinks with speed,
   `maxSteer / (1 + (v − 4)/13)`, so keyboard steering stays stable at 200 km/h.
   - **Grip cap:** at speed, full lock is also capped at `0.6·peakSlip + L·μ·g/v²`, near the angle
     where the front tyres grip best. A full keypress then corners on the limit instead of
     scrubbing the front past it and washing wide.
   - **Weight at speed:** the wheel's travel is a time to full lock, not a fixed rate. In town it
     takes 0.2 s to turn in and 0.13 s to centre, as before. From about 45 km/h it slows smoothly to
     0.52 s in and 0.3 s back by 180 km/h, scaled by `√(mass/1400)` (within 0.85–1.2), so heavy
     cars are a touch slower. Before this, the small high-speed lock arrived in about 0.03 s, so
     fast cars darted.
   - **Counter-steer assist:** a gentle assist (at most 0.35 rad) helps catch slides. It starts
     past 0.1 rad of body slip, the few degrees every corner has, so it never takes steering away
     from a car that is simply turning.
9. **Stability aid:** a yaw controller like a road car's stability control. It compares the yaw
   rate with what the steering asks for, capped at what the tyres can hold (`μg/v`), and applies a
   yaw torque against the difference.
   - **Target:** `v·tan(δ) / (L·(1 + ((v − 12)/14)²))`, a road car's understeer gradient past town
     speeds.
   - **Over-rotation:** rotation beyond the target, or against the steering, is damped fully.
   - **Under-rotation:** helped at half strength, which removes the slow yaw swing the tyres alone
     left after turn-in.
   - **Slide damping:** body slip beyond 0.1 rad is damped too, so slides come back straight.
   - **At speed:** the yaw gain rises 2.5× between 70 and 160 km/h, and the dead band narrows.
     Left alone, a fast car's yaw is barely damped. It rotates, the body slip catches up about a
     second later, and the yaw rate sags and swings back (0.34 → 0.15 → 0.23 rad/s at 160 km/h).
     With the aid, it settles into a fast corner in one smooth movement.
   - **When it acts:** above about 4 m/s in a forward gear, with at least three wheels on the
     ground. It is off while the handbrake is held, so handbrake turns still swing round, and it
     takes over again when you let go.
   - **Per car:** `stability` on the car (default 1). The Kaido Drift runs at 0.45, so it still
     holds a power slide.
   - **Deterministic:** no new state, so prediction and snapshots are unchanged.
10. **Contacts:**
   - **Buildings and props:** solid oriented boxes and cylinders, queried from a spatial grid,
     with a restitution and friction impulse.
   - **Car to car:** box-to-box impulses, server-side. Ghosted cars are skipped, for example in
     Time Trial or after finishing.
   - **Damage:** impact energy adds damage (`damageScale`), which reduces engine torque (up to −35%) and
     dulls the paint. It is cosmetic-plus, never race-ending.
   - **Auto-reset:** in deep water or after 3 s upside down, the car is put back on the route.

## Race wear: tyres and fuel

In races, with the room's **Tyre wear & fuel** setting on (the default), each car is fuelled and
shod for the race distance: laps × lap length on a circuit, or the route length for a sprint.
The server sets `raceLen` on the car's state at the start (`shared/race/wear.ts`). Free roam, the
lobby, drag races and rooms with the setting off use `raceLen = 0`, which means no wear and no
fuel use. All of this lives in the deterministic state (`raceLen`, `fuel`, `wear`), so prediction
and reconciliation cover it. Circuits have a pit box for refuelling and new tyres (below), and
the setting's **one stop** option sizes each tank and set of tyres for half the laps, rounded up,
plus 10% for the run from the grid and into the box (`wearDistance` in `shared/race/wear.ts`), on
circuits of two laps or more. The box comes round once a lap, so that is the longest stint a
one-stop race can need (on 3 laps, stopping after lap 1 or lap 2 both work), while the whole race
is out of reach.

- **Fuel:** a race load is 45 kg (`FUEL_MASS`). It burns with distance times effort,
  `(0.55 + 0.45·throttle) × (1 + 0.8·nitrous)`, sized so a flat-out run without nitrous would
  need 95% of it (`FUEL_MARGIN`).
  - **Weight:** the car carries the fuel's mass, so it gets up to 45 kg lighter as the race goes
    on.
  - **Running dry: limp mode.** The engine keeps 22% of its torque at walking pace
    (`OUT_OF_FUEL_POWER`), fading to none at the limp limit: 45 km/h (`LIMP_SPEED`), or the
    route's own `limpKmh`. The car crawls home at 30–45 km/h, and the HUD says so.
    - **Per route:** the Grand Loop allows 60 km/h, because its long fast sweepers made running
      dry at 45 km/h cost nearly two minutes. The server puts the route's limit in the car's
      state (`VehicleState.limp`, from `limpSpeed` in `shared/race/wear.ts`) at the start, so
      prediction applies the same limit. A reset keeps it.
    - **Why not a flat cut:** a flat cut low enough to matter strands cars on hills. At 10% of
      torque most cars cannot pull away up 7.5%, and Harbor's bridge is 7%. In limp mode every
      car still climbs the steepest grade in the city, 10% on Serpent Pass, from a standstill
      (a unit test checks this).
    - **Skipping a one-stop race's stop is clearly slower.** Bots that skip it
      (`racewear.ts --nopit`) lose 21–29 s on 3-lap Downtown, about 60 s on 2-lap Harbor and
      75–90 s on the 2-lap Grand Loop (at its 60 km/h limit), against a stop of 2.5–7 s plus slowing down and
      pulling away. A flat 15% (the earlier figure) cost as little as 3 s on Downtown.
- **Tyres:** wear grows with tyre work, roughly the energy that scrubs rubber off.
  - **Per wheel and tick:** `use × slideSpeed × (1 + slideSpeed/8) + 0.02 × rollingSpeed`, where
    `use` is the share of the tyre's grip in use, and `slideSpeed` is the sideways sliding speed,
    plus 2 m/s for wheelspin or the whole speed for a locked wheel.
  - **Sized for the race:** like the fuel, it is normalised by the race distance (`TYRE_LIFE`),
    as if each team picked a compound for the race length.
  - **Grip:** worn tyres lose up to 14% (`WEAR_GRIP`) at wear 1.
  - **What costs most:** a clean corner costs 15–24% per km of cornering, a held drift 40–60%,
    and rolling straight about 2%.
- **Measured** with `npx tsx scripts/racewear.ts`, which runs bots through real races in three
  styles:
  - **Clean** (the autopilot): finishes with 12–20% fuel. Tyre wear is 20–30% for most cars, but
    46–54% for the heavy Ironclad and 68–78% for the Kaido Drift (on its locked diff) on the tight
    circuits.
  - **Hard** (nitrous fitted and used whenever charged): 6–16% fuel left.
  - **Sloppy** (handbrake through every bend): down to 1–9% fuel, and tyres can go bald within a
    sprint.
  - **One stop** (`--wear one-stop`): on Downtown (3 and 5 laps), Harbor and the Grand Loop (2
    laps), every bot in every style makes exactly one stop of 2.5–7 s and none runs dry.

## Pit stops

Each circuit has a **pit box** (`Route.pit`, `shared/maps/routes.ts`): a 9 × 3.6 m bay in the
right-hand lane on the first straight 45–300 m past the start line, so cars can pull in, stop
and rejoin before the first corner. Sprints and drag races have none.

- **Starting a stop** (server, `Room.pitCheck`, using the shared rule `pitEntry` in
  `shared/race/wear.ts` that the bench uses too): during a race with wear on, a car not finished
  that stops (under 1.5 m/s) with its centre in the box, grown by 1.2 m, starts a stop if it has
  used anything (fuel under 99.5% or wear over 0.5%). It must leave the box before it can start
  another. The server sets `VehicleState.pit` and broadcasts `pit-in`.
- **The stop** (shared, `pitStep` in `shared/physics/car-step.ts`): the car is held on the jacks.
  Fuel goes in at an empty tank per 8 s (`PIT.FUEL_TIME`) while the tyres are changed, a bald
  set in 4 s (`PIT.TYRE_TIME`). The car is released when both are done, but never before 2.5 s
  (`PIT.MIN_TIME`). From then on, throttle over 60% leaves early with what has gone in. Because
  this runs in the shared step, the driver's prediction follows the stop exactly; only its
  start arrives from the server.
- **Bots** (`shared/race/autopilot.ts`, given the distance left): about 220 m before the box
  each lap, a bot decides whether to stop. It stops on the last lap it can: when its fuel (at
  92% of a stint per stint length) will not take it round to the box again but the finish is
  further than that, or when its tyres are over 85% worn with half a lap or more to go.
  - **Driving in:** it brakes on a gentle 3 m/s² curve measured along the route, and in the last
    60 m leaves the racing line to follow the bay's lane. It holds the brake in the bay until
    the stop starts.
  - **In the box:** it waits for new tyres and leaves once it has the fuel to finish with the
    same reserve, plus 6% of a tank for nitrous, rather than filling the tank. It makes one stop at most. If it overshoots the box or
    no stop starts within 2 s, it races on and decides again next lap.
  - **Nitrous** (when fitted): bots fire it on straights and fast sweepers, wherever there is
    grip to spare. The conditions are:
    - the car above 65 km/h (below that, wheelspin wastes it) and below its target speed;
    - not cornering hard: under 0.5 g sideways now;
    - the road for the next 2.5 s asking under 0.5 g at 6 m/s more, judged by its curvature over
      20 m chords, with the next real corner far enough off to brake for;
    - in races with fuel, the fuel left covers the reserve: the distance to the finish at the
      rate the bot has burnt without nitrous so far this race, plus 5% for misjudging that rate,
      plus 6% of a tank to keep at the flag (`FUEL_RESERVE`). So the boost's extra burn comes
      only out of spare fuel. A burst starts only with 1.5% of a tank more than that, so it
      does not flicker on and off at the limit.

    - on a circuit before the last lap, the burst costs nothing the bottle won't win back by the
      time the last lap starts. That is judged from the bottle's refill rate (`NITRO_REGEN`, a
      full bottle in about 55 s) and the bot's own average speed, with 8% of a bottle to spare.
      The bot also keeps back the extra fuel a full bottle burns (`bottleFuel`). So it starts
      the last lap with a full bottle and the fuel to use it. In sprints and one-lap races it
      boosts freely.

    A burst needs 30% of the bottle to start. Once on, it holds through a little more (0.58 g)
    until the road tightens or the bottle is empty, so the boost comes in long bursts rather
    than stabs out of corners. Wherever the road ahead could be taken at 187 km/h within the
    bots' 0.7 g corner planning for the next 150 m or more, their cruising cap rises from 144
    to 187 km/h. They look 240 m ahead for braking.
    - **Coastline Run:** the road is one long run of 260–500 m sweepers, not straights. Bots now
      boost through its two fastest sweepers, reaching about 170 km/h: 2.2–2.6 s of nitrous a
      run, out of the 10–12% of a tank they have spare. A sprint's tank is sized to the route,
      so there is no fuel to spare for a burst off the line.
    - **Measured** with nitrous fitted (Vanta, Ironclad, Kaido):
      - Grand Loop: 170 → 157 s.
      - Coastline Run: 50.0 → 49.1 s.
      - Downtown (3 laps) and Harbor (2 laps): 2–3 s faster.
      - Every bot finishes with at least 5.6% of a tank, with 4–12 bursts per race. The reserve
        cost under half a second a race against spending fuel down to 1%.
      - One-stop races: at least 5% left.
      - **Saving for the last lap** (Downtown 3 and 5 laps, Harbor 2, Grand Loop 2): every bot
        starts the last lap with a full bottle (before: 4–100%) and uses 8–16 s of nitrous on
        it (before: 0–7 s). On Downtown and Harbor, where fuel is tight, that is all their
        nitrous. Race times are the same or up to 0.5 s quicker, and fuel at the flag stays at
        6.6% or more.
      - Only the bench's "sloppy" style, which forces nitrous whenever the bottle has any, can
        run a heavy car dry on the Coast.
  - **Who uses them:** the headless bots in `tests/support/bot.ts` (load test and integration
    tests) work out the distance left from the server's standings.
- **Racecraft (bots):** bots are told where the other racers are, but not traffic (`RaceInfo.rivals`;
  network bots read them from snapshots). They drive a lane: an offset from the route centreline,
  changed at a few m/s, which shifts their aim point and cross-track correction (`racecraft` in
  `shared/race/autopilot.ts`).
  - **Following:** a bot never closes on a car ahead that overlaps it across the road faster than
    it could stop in the gap left, braking at 4 m/s².
  - **Passing:** a bot pulls out to pass when it is closing on a car in its lane, or after 1.5 s
    stuck within 14 m of one. It commits to a side, keeping 3.4 m between the two cars' centres:
    - the side it is already on;
    - if it is squarely behind, the inside of a corner coming up;
    - otherwise the side nearer its own line.

    It holds that side until it is a car's length clear, has dropped 20 m back, or is well wide.
    While passing it may run 10% over its cruising cap.
  - **Side by side:** neither car moves across toward the other. The car in front holds its line
    and the car behind keeps 2.9 m off it. Either steers away directly if the gap is about to
    close.
  - **Defending** (`Autopilot.defend`, off by default; see the measurements below): on a
    circuit's last lap, and through a sprint, a bot treats a car behind as a threat when it is
    within 20 m and closing, or within 10 m. It then:
    - runs at up to 10% over its cruising cap;
    - before a corner, moves just far enough to the inside that no car fits there;
    - makes that move only while the chaser is more than 10 m and 1.5 s away, then holds its
      line, so it never blocks late or squeezes a car alongside. It drifts back to the racing
      line once the threat has been gone 1.5 s.
  - **Measured** with `scripts/duel.ts`: one-lap Downtown and Harbor races, a Vanta leading, the
    chaser held back 0.1–2.4 s (24 races per row). Contacts are counted as footprint overlaps.

    | Chaser | Unaware bots: contacts, chaser wins | Aware: contacts, wins | Defending: contacts, wins |
    |---|---|---|---|
    | Hakuto, Downtown | 95, 4 | 24, 1 | 42, 1 |
    | Strada, Downtown | 77, 24 | 30, 12 | 40, 13 |
    | Kaido, Downtown | 55, 2 | 5, 1 | 11, 1 |
    | Hakuto, Harbor | 70, 7 | 27, 1 | 30, 1 |
    | Strada, Harbor | 77, 24 | 33, 7 | 81, 9 |
    | Kaido, Harbor | 26, 0 | 1, 0 | 11, 0 |

    - **Awareness:** contacts drop 2–25 times, and the chaser can no longer barge through.
    - **Defending:** the Strada takes longer to get by once it has caught the leader (Downtown
      8.7 → 11.9 s, Harbor 19.5 → 28.8 s). It does not win any less often, and contacts rise by
      10–150%. Results are sensitive to tiny differences early in a race, so a dozen runs per
      case is not enough to compare. So bots do not defend unless a caller sets `defend`.
  - **Start:** a bot's stuck timer only runs once the car has got going. Before, the countdown
    (car held) counted as stuck, and every bot in a server room reversed for 2.2 s at the start
    and lost about 3 s.
- **When it ends**, the server broadcasts `pit-out` with the time and the fuel and tyres the car
  left with; the driver sees a "Pit stop · 6.2 s" banner.
- **HUD:** a PIT STOP panel with the stop time, fuel and tyre bars filling, and when the car may
  leave. Approaching the box with under 75% fuel or over 30% wear, a hint shows the distance.

The visual car follows the physics state, with suspension compression, steering angle and wheel
spin. It is never the other way around.

## Determinism and prediction

There are no random numbers, no `Date.now()` and no frame-rate-dependent terms. Given the same
spec, state and input sequence, the client and server produce **bit-identical** states. A unit test
checks this over 900 ticks. Inputs are quantised to the wire format *before* the client predicts
with them, so both sides see exactly the same numbers. See
[MULTIPLAYER.md](MULTIPLAYER.md#simulation-and-prediction) for reconciliation.

## Cars (`shared/vehicle-catalog/vehicles.ts`)

There are 12 fictional cars in 9 body styles: compact, hatch, sedan, coupe, sports, muscle, SUV,
drift and classic. Each has mass, dimensions, wheelbase, track, CG height, drivetrain, an engine
(peak torque, peak rpm, redline, cylinders), gear ratios, final drive, grip, brake force, drag and
downforce areas, and suspension frequency and damping.

All cars are free to pick, and the starting performance index (PI) is roughly balanced (93–112).
The differences show up as handling character rather than raw pace: FWD hatches are planted, RWD
muscle cars are tail-happy, the SUV is heavy and soft, and the drift car has a welded (85% locked) diff
that makes it easy to hold a slide.

## Upgrades (`shared/physics/spec.ts`)

Each upgrade changes the spec with a real trade-off. The garage shows each one's effect and
trade-off.

| Upgrade | Effect | Trade-off |
| --- | --- | --- |
| ECU tuning | +8% torque, +300 rpm | more engine damage from impacts |
| Air intake | +4% torque, quicker turbo spool | torque peak moves up |
| Sport exhaust | +6% torque | less low-rpm pull, +6 kg |
| Turbocharger | +24% torque once spooled | lag, +35 kg, harder to put down |
| Engine upgrade | +18% torque, +500 rpm | +45 kg, nose-heavy |
| Transmission | 55% faster shifts, closer ratios | slightly shorter top gear |
| Sport / racing tyres | +7% / +15% grip; racing tyres also lose a quarter less grip at high speed | rolling resistance; racing tyres have a sharper limit |
| Brakes | +30% brake force | +8 kg |
| Suspension | stiffer springs and roll bars, lower CG | harsher over bumps and kerbs |
| Weight reduction | −8% mass | takes 20% more damage |
| LSD | locked diff, better traction | a little more understeer |
| Aero package | large downforce at speed | +12% drag |
| Nitrous | +40% torque for 6 s, recharging | +18 kg |

## Measured stats (`shared/physics/measure.ts`)

The garage numbers are not hand-written. They come from **running the actual physics** on a flat
test track:

- **0–100 km/h and top speed:** full-throttle runs.
- **Braking 100–0:** distance under full brakes.
- **Cornering g:** the best steady-state centripetal acceleration (speed × rate of turn of the
  velocity vector) at 80 km/h, over a sweep of steering inputs. Runs where the car slides (slip
  angle > 0.2 rad) or spins are rejected, so this reports usable grip.
- **Handling and launch ratings, and PI:** derived from those numbers.

One measurement takes 30–90 ms and is cached per build. The garage shows **before and after**
values for every purchase.

Example (Orion Sabre, sedan, RWD) cornering: stock 0.87 g, sport tyres 0.93 g, racing tyres 1.02 g.

## Tuning notes

- **Grip and speed:** most cars sit between 0.8 and 1.0 g on stock tyres, and reach about
  200–260 km/h.
- **Handling bench:** `npx tsx scripts/handling.ts [--cars a,b] [--upgrades x,y] [--trace]` drives
  every car through scripted manoeuvres on a flat pad with keyboard-style steering: a step steer at
  100 km/h, a lane change at 120 km/h, a lift-off mid-corner, full throttle at full lock from
  50 km/h and a handbrake turn. It prints yaw overshoot, peak slide angle, heading change and
  lateral g.
  - **Before the stability aid:** six of the RWD cars spun on the 120 km/h lane change (heading
    change 80–95°), and their handbrake slides did not recover.
  - **Now:** no car spins (heading change within 6°), every slide recovers, turn-in overshoot is
    down from about 2× to 1.5–1.7×, and the Kaido still slides at about 20° under power.
  - **Unit test:** a unit test runs the lane change for every car.
  - **Engine braking and grip fade:** a bench script (lift-off in each gear, steady cornering at
    100, 160 and 200 km/h, braking from 200 km/h) measured the following.
    - **Cornering grip:** from 100 to 200 km/h it now falls 3–10% per car, where before it was
      nearly flat.
    - **Braking from 200 km/h:** about 12% longer (for example 150 → 169 m in the Vanta).
    - **Lifting mid-corner at 90 km/h:** slides grow by 0–4° on most cars and from 6° to 13° on
      the Kaido. That's lift-off oversteer, and it stays controlled.
    - **Unchanged:** the 120 km/h lane change, handbrake turns, and the performance ratings
      (93–112).
  - **High-speed weight:** at 160 km/h, yaw overshoot after a half-lock turn-in went from 1.5–1.7×
    to about 1.1×, with no sag. The time to 63% of the turn rose from 0.08 s to about 0.17 s, and
    town driving at 50 km/h is unchanged. Cornering grip and the performance ratings did not
    change.
- **Countdown:** cars are frozen on the grid but the engine revs freely (launch revs), and the
  freeze releases exactly at the GO tick.
- **Finished cars:** these coast (light brake, no driver input) and become ghosts so they don't
  block later finishers.
- **Bots:** `shared/race/autopilot.ts` drives the route for tests and the load test. It uses pure
  pursuit with yaw-rate and cross-track correction, a braking-distance speed planner, and
  unsticking. Players never race against it; the server never drives for anyone.
