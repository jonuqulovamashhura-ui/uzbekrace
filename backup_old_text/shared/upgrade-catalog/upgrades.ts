// Performance upgrades and cosmetic options, with prices in fictional euros.
// Prices are balancing suggestions: change them here and both server validation and UI follow.
// Every performance upgrade changes the physics spec (see shared/physics/spec.ts) and has a trade-off.

export type UpgradeId =
  | 'ecu' | 'intake' | 'exhaust' | 'turbo' | 'engine' | 'transmission' | 'sport-tires' | 'racing-tires'
  | 'brakes' | 'suspension' | 'weight' | 'lsd' | 'aero' | 'nitrous';

export interface UpgradeDef {
  id: UpgradeId;
  name: string;
  price: number;
  group: 'engine' | 'drivetrain' | 'chassis' | 'tires' | 'aero' | 'boost';
  /** Only one upgrade per exclusive slot. */
  slot?: string;
  effect: string;
  tradeoff: string;
}

export const UPGRADES: UpgradeDef[] = [
  { id: 'ecu', name: 'ECU tuning', price: 800, group: 'engine', effect: '+8% torque, +300 rpm redline', tradeoff: 'Engine takes 8% more damage from impacts' },
  { id: 'intake', name: 'Sport air intake', price: 400, group: 'engine', effect: '+4% torque, quicker turbo spool', tradeoff: 'Torque peak moves up the rev range' },
  { id: 'exhaust', name: 'Sport exhaust', price: 650, group: 'engine', effect: '+6% torque, louder engine note', tradeoff: 'Less low-rpm pull, +6 kg' },
  { id: 'turbo', name: 'Turbocharger', price: 2500, group: 'engine', effect: '+24% torque once spooled', tradeoff: 'Turbo lag, +35 kg, harder to put power down' },
  { id: 'engine', name: 'Engine upgrade', price: 3500, group: 'engine', effect: '+18% torque, +500 rpm redline', tradeoff: '+45 kg over the front axle' },
  { id: 'transmission', name: 'Transmission upgrade', price: 1500, group: 'drivetrain', effect: 'Shifts 55% faster, closer ratios', tradeoff: 'About 3% lower top speed' },
  { id: 'sport-tires', name: 'Sport tires', price: 900, group: 'tires', slot: 'tires', effect: '+7% grip', tradeoff: 'More rolling resistance' },
  { id: 'racing-tires', name: 'Racing tires', price: 1800, group: 'tires', slot: 'tires', effect: '+15% grip, sharper turn-in, a quarter less grip fade at high speed', tradeoff: 'Snappier breakaway when sliding, more rolling resistance' },
  { id: 'brakes', name: 'Performance brakes', price: 1200, group: 'chassis', effect: '+30% braking force', tradeoff: 'More nose-dive under braking makes the rear light, +8 kg' },
  { id: 'suspension', name: 'Sport suspension', price: 1100, group: 'chassis', effect: 'Stiffer springs and bars, 3 cm lower', tradeoff: 'Bumps and landings unsettle the car more' },
  { id: 'weight', name: 'Weight reduction', price: 1600, group: 'chassis', effect: '-8% mass', tradeoff: 'Takes 20% more damage' },
  { id: 'lsd', name: 'Limited-slip differential', price: 1000, group: 'drivetrain', effect: 'Much better traction out of corners', tradeoff: 'More push on turn-in, rear-drive cars step out on power' },
  { id: 'aero', name: 'Aerodynamic package', price: 1400, group: 'aero', effect: 'Large downforce gain at speed', tradeoff: '+12% drag: lower top speed' },
  { id: 'nitrous', name: 'Nitrous system', price: 2000, group: 'boost', effect: '+40% torque boost on demand (Shift)', tradeoff: '+18 kg, limited supply that refills slowly' },
];

export const UPGRADE_BY_ID = new Map(UPGRADES.map((u) => [u.id, u]));

// ---------------------------------------------------------------- cosmetics

export interface CosmeticOption {
  id: string;
  name: string;
  price: number;
}

export type CosmeticSlot =
  | 'finish' | 'rims' | 'wheelSize' | 'tires' | 'spoiler' | 'frontBumper' | 'rearBumper' | 'skirts'
  | 'bodyKit' | 'tint' | 'decal' | 'underglow' | 'exhaustTips' | 'rideHeight';

export const COSMETIC_SLOTS: { slot: CosmeticSlot; name: string; options: CosmeticOption[] }[] = [
  { slot: 'finish', name: 'Paint finish', options: [
    { id: 'gloss', name: 'Gloss', price: 0 }, { id: 'metallic', name: 'Metallic', price: 350 },
    { id: 'matte', name: 'Matte', price: 450 }, { id: 'pearl', name: 'Pearlescent', price: 650 }, { id: 'chrome', name: 'Chrome', price: 1200 },
  ] },
  { slot: 'rims', name: 'Rims', options: [
    { id: 'stock', name: 'Stock', price: 0 }, { id: 'five-spoke', name: 'Five spoke', price: 300 },
    { id: 'mesh', name: 'Mesh', price: 450 }, { id: 'deep-dish', name: 'Deep dish', price: 550 },
    { id: 'turbine', name: 'Turbine', price: 500 }, { id: 'split', name: 'Split spoke', price: 650 },
  ] },
  { slot: 'wheelSize', name: 'Wheel size', options: [
    { id: 'stock', name: 'Stock', price: 0 }, { id: 'plus1', name: '+1 inch', price: 250 }, { id: 'plus2', name: '+2 inch', price: 450 },
  ] },
  { slot: 'tires', name: 'Tire look', options: [
    { id: 'stock', name: 'Stock', price: 0 }, { id: 'lettered', name: 'White lettering', price: 150 },
    { id: 'whitewall', name: 'Whitewall', price: 200 }, { id: 'offroad', name: 'Chunky tread', price: 250 },
  ] },
  { slot: 'spoiler', name: 'Spoiler', options: [
    { id: 'none', name: 'None', price: 0 }, { id: 'lip', name: 'Lip', price: 250 },
    { id: 'ducktail', name: 'Ducktail', price: 450 }, { id: 'gt-wing', name: 'GT wing', price: 900 }, { id: 'swan', name: 'Swan neck', price: 1100 },
  ] },
  { slot: 'frontBumper', name: 'Front bumper', options: [
    { id: 'stock', name: 'Stock', price: 0 }, { id: 'sport', name: 'Sport', price: 350 }, { id: 'race', name: 'Race splitter', price: 600 },
  ] },
  { slot: 'rearBumper', name: 'Rear bumper', options: [
    { id: 'stock', name: 'Stock', price: 0 }, { id: 'sport', name: 'Sport', price: 300 }, { id: 'diffuser', name: 'Diffuser', price: 550 },
  ] },
  { slot: 'skirts', name: 'Side skirts', options: [
    { id: 'stock', name: 'Stock', price: 0 }, { id: 'sport', name: 'Sport skirts', price: 300 },
  ] },
  { slot: 'bodyKit', name: 'Body kit', options: [
    { id: 'stock', name: 'Stock', price: 0 }, { id: 'street', name: 'Street kit', price: 800 }, { id: 'widebody', name: 'Widebody', price: 1500 },
  ] },
  { slot: 'tint', name: 'Window tint', options: [
    { id: 'none', name: 'Clear', price: 0 }, { id: 'light', name: 'Light', price: 120 }, { id: 'dark', name: 'Dark', price: 200 }, { id: 'limo', name: 'Limo', price: 300 },
  ] },
  { slot: 'decal', name: 'Decals', options: [
    { id: 'none', name: 'None', price: 0 }, { id: 'stripes', name: 'Racing stripes', price: 300 },
    { id: 'side-stripe', name: 'Side stripe', price: 250 }, { id: 'number', name: 'Race number', price: 200 }, { id: 'livery', name: 'Full livery', price: 650 },
  ] },
  { slot: 'underglow', name: 'Underglow', options: [
    { id: 'none', name: 'None', price: 0 }, { id: 'cyan', name: 'Cyan', price: 450 }, { id: 'magenta', name: 'Magenta', price: 450 },
    { id: 'lime', name: 'Lime', price: 450 }, { id: 'amber', name: 'Amber', price: 450 }, { id: 'white', name: 'White', price: 450 },
  ] },
  { slot: 'exhaustTips', name: 'Exhaust tips', options: [
    { id: 'stock', name: 'Stock', price: 0 }, { id: 'dual', name: 'Dual', price: 150 }, { id: 'quad', name: 'Quad', price: 300 }, { id: 'cannon', name: 'Cannon', price: 350 },
  ] },
  { slot: 'rideHeight', name: 'Ride height (visual)', options: [
    { id: 'stock', name: 'Stock', price: 0 }, { id: 'low', name: 'Lowered', price: 250 }, { id: 'slammed', name: 'Slammed', price: 400 }, { id: 'lifted', name: 'Lifted', price: 300 },
  ] },
];

export const COSMETIC_SLOT_BY_ID = new Map(COSMETIC_SLOTS.map((s) => [s.slot, s]));

export const PAINT_PRICES = Object.freeze({ primary: 200, secondary: 120, plate: 50, rim: 150 });

/** Suggested rim colours (painted finishes); any #rrggbb colour is accepted. */
export const RIM_SWATCHES = ['#f2f2f2', '#bfc5cc', '#4a4f57', '#151515', '#c9a45c', '#d01818', '#2457c5', '#e2c044', '#7ac943', '#e86a1d'];

export const UNDERGLOW_COLORS: Record<string, string> = {
  cyan: '#22e3ff', magenta: '#ff2bd6', lime: '#8dff2b', amber: '#ffae1a', white: '#f4f6ff',
};

/** Suggested swatches; any #rrggbb colour is accepted. */
export const PAINT_SWATCHES = [
  '#f2f2f2', '#bfc5cc', '#6b7280', '#151515', '#d01818', '#8a1c1c', '#e86a1d', '#e2c044',
  '#7ac943', '#1f6f63', '#22a6b3', '#2457c5', '#1b2a6b', '#6c2bd9', '#e0255c', '#c08a52',
];
