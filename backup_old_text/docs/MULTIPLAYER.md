# Multiplayer

The server is authoritative: it owns every car's position, every race result and every player's
budget. Browsers send only **inputs** (pedals, steering and buttons) and **requests** (buy this,
ready up, start). The server validates each request and answers it.

## Topology

```
 browser ──HTTPS/WSS──► ngrok (optional) ──► Node: one HTTP server on PORT
                                               ├─ static files (dist/client)
                                               ├─ GET /healthz
                                               └─ WebSocket /ws ── rooms ── 60 Hz world simulation
```

The page and the WebSocket share one port and one origin. This is why a single ngrok tunnel is
enough, and why the WebSocket becomes `wss://` automatically when the page is served over HTTPS.

## Rooms and sessions

- **Creating a room:** the server makes a random 16-byte **invite** (base64url), which is the room
  id used in `/r/<invite>`. It also makes a random 24-byte **seat token** for the host.
  Invites cannot be guessed, so a room is private unless someone shares its link.
- **Joining:** `join {invite, name}` validates the name: it must be unique in the room, 2–18
  characters, sanitised, with control characters and HTML removed. It then checks the room isn't
  full (20 players) or locked, and returns `session {token, playerId, slot}`.
- **Seat tokens:** the token is stored in the tab's `sessionStorage`. After a reload or a dropped
  connection the client sends `resume {invite, token}`, which puts it back into the same seat even
  mid-race. Tokens are compared in constant time and are never logged. A disconnected seat is kept
  for 5 minutes.
- **Duplicate tabs:** if the same token connects twice, the older socket is told `replaced` and is
  closed.
- **Host:** the host is whoever created the room. If the host leaves, the earliest-joined player
  becomes host immediately. If the host only disconnects, they get a 20 s grace period to return
  before the host role passes on. Only the host can change settings, kick players
  (lobby only), start, restart or return to the lobby.
- **Lifecycle:** waiting → selection/customisation → ready → countdown → racing → completed → results → lobby.
  - In the protocol these are the `lobby` phase plus per-player `status`/`ready` flags, then
    `countdown`, `racing`, `finished` and `results`.
  - The room **locks** at countdown, which refuses new joins, garage changes and settings changes.
  - It unlocks when the host returns to the lobby.
- **Cleanup:** empty rooms are removed after 5 minutes. Sockets that never join are closed after 5
  minutes.

## Messages

JSON is used for low-rate state and binary for high-rate state. The complete type definitions are
in `shared/protocol/messages.ts` (JSON) and `shared/protocol/binary.ts` (binary).

| Direction | Message | Rate |
| --- | --- | --- |
| C→S | `create`, `join`, `resume`, `peek`, `leave` | on demand |
| C→S | `act {id, action}`: garage, ready, settings, kick, start, restart, lobby, testdrive, reset, rename, status | on demand; each is answered by `ack {id, ok, code?, error?}` |
| C→S | `ping {t}` → `pong {t, tick, serverTime}` | every 2 s |
| C→S | **binary inputs**: `[u8 type][u32 firstSeq][u8 n]` then n × `[u8 throttle][u8 brake][i8 steer][u8 flags]`. Flags: handbrake, nitrous, horn, lights and manual gearbox; with manual set, the top 3 bits are the wanted gear (0 = reverse) | 30 packets/s, 2 inputs each |
| S→C | `room` (full room view, coalesced) | on change, at most every 50 ms |
| S→C | `race {standings}` | 5 Hz during races |
| S→C | `event`: checkpoint, lap, finish, dnf, collision, reset, pit-in, pit-out, kicked | on occurrence |
| S→C | **binary snapshot**: `[u8 type][u32 tick][u32 ack][u8 count][u8 hasOwn]` + 42 B per car + 124 B own full state (31 floats: race fuel, tyre wear, pit stop and limp limit included) | 20 Hz |

In a snapshot, each car's position is stored as float32 and its rotation and velocities as
quantised int16. The receiver's own car is included as its **complete** physics state (26
float32 values) so prediction can rewind to it exactly.

## Simulation and prediction

- **Fixed timestep:** both sides step the same `shared/physics` code at 60 Hz, in two substeps of
  1/120 s.
- **Inputs:** the client samples its controls every tick and quantises them exactly as the wire
  does. It numbers each input with a `seq`, sends them in batches of 2, and keeps them in a history.
- **Prediction:** the client applies each input to its own car immediately, so steering has zero
  latency.
- **Server queue:** the server queues inputs per car and consumes one per tick.
  - If the queue runs dry, the server repeats the last input for up to 12 ticks (200 ms), still
    consuming sequence numbers so the client's replay lines up.
  - After that it holds the car with the handbrake and stops consuming numbers.
  - If the backlog grows beyond 10 inputs (for example after a burst), the server drops the oldest
    ones so lag cannot accumulate.
- **Reconciliation:** each snapshot carries `ack`, the last `seq` the server applied, plus the
  authoritative own-car state. The client:
  1. resets its car to that state;
  2. replays every input after `ack`;
  3. compares the result with what it was showing;
  4. turns the difference into a visual offset that decays smoothly, with a time constant of about
     100 ms, so corrections never pop. A difference over 8 m (for example after a reset) snaps
     instead.
- **Countdown:** cars are frozen on the grid until the GO tick. The client estimates the server
  tick from ping and starts its prediction a half-RTT early, so the local car leaves the line at
  the same moment it does on the server.
- **Finished cars:** these coast to a stop on both sides, using the same `COAST_INPUT`.

## Remote cars

Other cars are drawn **110 ms in the past** (`NET.INTERP_DELAY_MS`), between the two snapshots
around that time.

- **Position:** cubic Hermite interpolation using each snapshot's velocity, which gives smooth
  curves rather than straight polyline segments.
- **Rotation:** slerp between the two snapshots.
- **Packet loss:** a car may extrapolate for at most 250 ms, after which it holds still.
- **Engine sound:** rpm, gear, throttle and nitro travel in the snapshot, so remote engine sounds
  are accurate.

## Traffic (server-authoritative)

Traffic cars can hit players, so the server owns them (`server/simulation/traffic.ts`). The room
setting `traffic` is `off`, `light` (14 cars, the default) or `normal` (28); only the host can
change it, and the server validates it like every other setting.

- **Driving.** Each traffic car follows the right-hand lane of a road kinematically at the road's
  cruising speed, keeps a following distance to anything ahead in its lane (players included),
  and at crossings gives way to traffic with a lower slot number.
- **Spawning.** Cars appear 140–340 m from the nearest player, never in the tunnel, and are recycled
  beyond 460 m or at the end of a road. Players never see one pop in.
- **Collisions.** Players collide with traffic using the same car-to-car solver as with each other
  (ghosted players excepted). A hard hit turns the traffic car into a wreck that is then simulated
  with full car physics, and impacts above 6 m/s are reported to the player like any crash.
- **Network.** Traffic travels in the normal binary snapshots in its own slot range
  (`TRAFFIC_SLOT_BASE` = 64 and up), only to players within 320 m (`NET.TRAFFIC_DISTANCE`). The
  client derives model and colour from the slot (`trafficLook`), so nothing extra is sent, and
  interpolates traffic exactly like remote players. Traffic never appears in standings, the
  minimap or spectating.
- **Decoration stays on the client.** Pedestrians are drawn and animated by each client only; they
  have no effect on the simulation and are switched off with the *City life* setting.

## Clock sync

Every pong carries the server tick. The client keeps a smoothed offset between the server tick and
`performance.now()`, using half the RTT. That offset drives interpolation timing, countdown display
and freeze timing. It is accurate to about one tick on a stable connection.

## Validation and anti-cheat

- **Physics:** positions, velocities and collisions are computed only on the server. A client
  cannot send a position.
- **Inputs:** clamped to their ranges. At most 8 are accepted per packet. Each socket has an input
  rate limit (90/s with a burst of 150) and a JSON rate limit (25/s with a burst of 50).
  - Oversized frames are rejected: 4 KB for JSON, 256 B for binary.
- **Garage:** every action is re-validated with `applyGarageAction`:
  - unknown car or upgrade ids, already-owned items and incompatible items are refused;
  - over-budget purchases are refused;
  - colours and plates are format-checked;
  - prices come from the server's catalogue.

  There is no "balance" the client could set. The budget is always €10,000 minus the price of the
  current build.
- **Race results:** checkpoints must be crossed in order, forwards, and inside the gate width.
  Lap times, positions and DNF are decided by the server.
- **Resets:** rate-limited (2.5 s cooldown) and refused during the countdown. A reset puts the car
  back at the last checkpoint it passed, or on its grid slot before the first one. In free roam it
  goes to the nearest road. Reset can never move a car forward along the route. It keeps the
  car's fuel and tyre wear, and cancels a pit stop in progress.
- **Fuel, tyres and pit stops:** the server owns them. Only the server can start a pit stop (the
  car must really be stopped in the box), and the stop then runs in the shared deterministic car
  step, so a client cannot refuel itself or shorten a stop.
- **Origins and abuse limits:**
  - WebSocket `Origin` must be the server's own host or the configured public (ngrok) URL.
  - Up to 40 connections per IP, 600 in total, and 100 rooms.
  - Room creation is limited to 15 per IP per hour.
  - Behind ngrok, the client IP comes from `X-Forwarded-For`, and only when the request arrives
    from loopback.

## Bandwidth and timing (measured)

From `npm run loadtest` (`--traffic off|light|normal`, default `light`): 20 clients,
40 ± 15 ms simulated one-way latency, 3 mid-race reconnects, a 1-lap Downtown Circuit, on an
Apple-silicon laptop. The table below is the original run without traffic; with light traffic
(December 2026) downstream rose to **334 kbit/s per client** and 19 of 20 bots finished (the test
bots do not steer around traffic cars); with traffic off, 20 of 20 finished
at 309 kbit/s. The bots run in the same process as the server, so the tick time it reports includes
their work. Measured alone (`WorldSim.step` with 20 cars driving), the simulation costs 0.1 ms per tick with traffic
off, 0.13 ms with light and 0.18 ms with normal traffic.

| Metric | Value |
| --- | --- |
| Players joined | 20 in 116 ms |
| Finished | 20 / 20 (0 DNF), including the 3 that reconnected mid-race |
| Snapshots per client | 20.5 / s |
| Downstream per client | ≈ 305 kbit/s (20 cars × 20 Hz binary + 5 Hz standings JSON) |
| Upstream per client | ≈ 12 kbit/s (30 input packets/s) |
| Server tick (20 cars) | 0.39 ms average, 1.8 ms worst (budget 16.7 ms) |
| Round trip | ≈ 84 ms (2 × 40 ms simulated + processing) |

In a browser (dev overlay, F3), on the same machine over loopback:

- prediction corrections: 0 while driving normally;
- input packets: 30/s;
- snapshot jitter: absorbed by the 110 ms interpolation delay.

## Failure handling

- **Socket drops:** the client shows a "Reconnecting…" pill and retries with exponential backoff,
  then resumes the seat with its token. The car keeps rolling on the server in the meantime and is
  held with the handbrake once inputs run out.
- **Room gone or kicked:**
  - After a server restart, the room no longer exists: the client shows "Room unavailable" with a
    way back to the menu.
  - A kicked player sees a message and returns to the menu.
- **Locked room:** a player opening the invite while a race is running sees "Race in progress".
  The join screen re-checks every 3 s and lets them in when the room returns to the lobby.
