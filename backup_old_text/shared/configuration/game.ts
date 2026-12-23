// Tunable game, network and race settings. Everything here is plain data so it can be
// adjusted without touching simulation code. Values are starting points; see docs/MULTIPLAYER.md.

export const NET = Object.freeze({
  SIM_HZ: 60, // fixed simulation step on server and client
  SNAPSHOT_HZ: 20, // authoritative state broadcast rate
  INPUT_BATCH: 2, // client sends one packet per N simulation ticks
  INTERP_DELAY_MS: 110, // remote vehicles are drawn this far in the past
  FAR_SNAPSHOT_DIVISOR: 3, // vehicles farther than FAR_DISTANCE are sent every Nth snapshot
  FAR_DISTANCE: 450,
  TRAFFIC_DISTANCE: 320, // traffic cars are sent to players within this range
  MAX_INPUT_QUEUE: 24,
  /** Queued inputs beyond this are dropped (latency cap after a stall). */
  MAX_INPUT_BACKLOG: 10,
  /** Ticks a missing input is predicted from the last one before the car is stopped. */
  STARVE_PREDICT_TICKS: 12, // inputs buffered per player on the server
  ROOM_BROADCAST_MS: 50, // lobby/room state changes are coalesced
  RACE_BROADCAST_MS: 200, // standings update rate
  PING_MS: 2000,
});

export const LIMITS = Object.freeze({
  MAX_PLAYERS: 20,
  NAME_MAX: 18,
  PLATE_MAX: 8,
  MAX_ROOMS: 100,
  MAX_CONNECTIONS: 600,
  MAX_CONNECTIONS_PER_IP: 40,
  ROOMS_PER_IP_PER_HOUR: 15,
  MAX_JSON_BYTES: 4096,
  MAX_BINARY_BYTES: 256,
  JSON_RATE_PER_S: 25,
  JSON_BURST: 50,
  INPUT_RATE_PER_S: 90,
  INPUT_BURST: 150,
  MAX_INPUTS_PER_PACKET: 8,
  UNJOINED_IDLE_MS: 5 * 60_000,
  ROOM_EMPTY_TTL_MS: 5 * 60_000,
  DISCONNECTED_SEAT_TTL_MS: 5 * 60_000,
  HOST_GRACE_MS: 20_000,
  HEARTBEAT_MS: 15_000,
});

export const ECONOMY = Object.freeze({
  START_BUDGET: 10_000, // fictional euros, no real value
  CURRENCY: '€',
});

/** Pit stops (circuits, with tyre wear and fuel on). */
export const PIT = Object.freeze({
  /** Seconds to fill an empty tank. Fuel and tyres are done at the same time. */
  FUEL_TIME: 8,
  /** Seconds to change a fully worn set of tyres (less for part-worn ones). */
  TYRE_TIME: 4,
  /** Jacks up and down: the shortest stop, and when the driver may leave early. */
  MIN_TIME: 2.5,
  /** Stop below this speed (m/s) in the box to start a stop. */
  ENTRY_SPEED: 1.5,
});

/**
 * Tyre wear and fuel: off; on (sized to the whole race, pit stops optional); or one stop (on
 * circuits of two laps or more, sized to half the laps rounded up, so every car has to pit once).
 */
export type WearMode = 'off' | 'on' | 'one-stop';
export const WEAR_MODES: WearMode[] = ['off', 'on', 'one-stop'];

export const RACE = Object.freeze({
  COUNTDOWN_MS: 4_000, // "3, 2, 1, GO" after cars are on the grid
  INTRO_MS: 2_500, // grid flyover before the countdown
  DNF_AFTER_FIRST_FINISH_MS: 60_000,
  MAX_RACE_MS: 25 * 60_000,
  FINISHED_TO_RESULTS_MS: 4_000,
  RESET_COOLDOWN_MS: 2_500,
  MIN_LAPS: 1,
  MAX_LAPS: 10,
  GRID_ROW_SPACING: 9,
  GRID_COLUMN_SPACING: 4.6,
  AUTO_RESET_WATER_MS: 1_200,
  AUTO_RESET_FLIPPED_MS: 3_000,
});

export type RaceMode = 'circuit' | 'sprint' | 'timetrial' | 'drag' | 'freeroam';
export type TimeOfDay = 'morning' | 'day' | 'sunset' | 'night';
export type Weather = 'clear' | 'cloudy' | 'rain' | 'fog';
export type GridOrder = 'random' | 'join' | 'reverse-join';

export const RACE_MODES: { id: RaceMode; name: string; description: string }[] = [
  { id: 'circuit', name: 'Circuit', description: 'Lap a closed route. Most laps first, then fastest time.' },
  { id: 'sprint', name: 'Sprint', description: 'Point to point through every checkpoint.' },
  { id: 'timetrial', name: 'Time Trial', description: 'Everyone runs at once as ghosts — fastest single lap or run wins.' },
  { id: 'drag', name: 'Drag', description: 'Straight-line race. Launch, shifts and power decide it.' },
  { id: 'freeroam', name: 'Free Roam', description: 'Explore the city together. No rules, no timer.' },
];

export const TIMES_OF_DAY: { id: TimeOfDay; name: string }[] = [
  { id: 'morning', name: 'Morning' },
  { id: 'day', name: 'Noon' },
  { id: 'sunset', name: 'Sunset' },
  { id: 'night', name: 'Night' },
];

/** Weather is cosmetic (lighting, rain, wet roads, visibility). It never changes grip, so results stay comparable. */
export const WEATHERS: { id: Weather; name: string }[] = [
  { id: 'clear', name: 'Clear' },
  { id: 'cloudy', name: 'Cloudy' },
  { id: 'rain', name: 'Rain' },
  { id: 'fog', name: 'Fog' },
];
