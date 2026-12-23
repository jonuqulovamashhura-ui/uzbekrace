import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { act } from '../state/session';
import { me, setState, useStore } from '../state/store';
import { GaragePreview } from '../game/rendering/garagePreview';
import { VEHICLES, VEHICLE_BY_ID, vehicleName } from '../../shared/vehicle-catalog/vehicles';
import { UPGRADES, UPGRADE_BY_ID, COSMETIC_SLOTS, PAINT_PRICES, PAINT_SWATCHES, RIM_SWATCHES, type UpgradeDef } from '../../shared/upgrade-catalog/upgrades';
import { ECONOMY } from '../../shared/configuration/game';
import type { GarageAction } from '../../shared/upgrade-catalog/garage';
import { money } from '../components/format';
import { statsFor, statsCached } from '../components/stats';
import { audio } from '../game/audio/audio';

type Tab = 'cars' | 'performance' | 'visual';
const GROUP_LABEL: Record<UpgradeDef['group'], string> = { engine: 'Engine', drivetrain: 'Drivetrain', chassis: 'Chassis', tires: 'Tires', aero: 'Aero', boost: 'Boost' };

async function garage(a: GarageAction, sound?: 'buy' | 'sell') {
  const r = await act({ kind: 'garage', garage: a });
  if (r.ok && sound === 'buy') audio.purchase();
  if (r.ok && sound === 'sell') audio.refund();
  return r;
}

export function Garage() {
  const self = useStore((s) => me(s));
  const phase = useStore((s) => s.room?.phase);
  const [tab, setTab] = useState<Tab>('cars');
  const canvas = useRef<HTMLCanvasElement>(null);
  const preview = useRef<GaragePreview | null>(null);
  const [, force] = useState(0);

  useEffect(() => { audio.garage(true); return () => audio.garage(false); }, []);
  useEffect(() => {
    preview.current = new GaragePreview(canvas.current!);
    return () => { preview.current?.dispose(); preview.current = null; };
  }, []);
  useEffect(() => { if (self) preview.current?.set(self.config); }, [self?.config]);
  // Measure every stock car in the background for the car list.
  useEffect(() => {
    let i = 0;
    const id = setInterval(() => { if (i >= VEHICLES.length) { clearInterval(id); return; } statsFor(VEHICLES[i++].id, []); force((n) => n + 1); }, 30);
    return () => clearInterval(id);
  }, []);
  useEffect(() => { if (phase && phase !== 'lobby') setState({ screen: 'game' }); }, [phase]);

  if (!self) return null;
  const cfg = self.config;
  const def = VEHICLE_BY_ID.get(cfg.vehicleId)!;
  const cost = self.cost;
  const back = () => { void act({ kind: 'status', status: 'selecting' }, true); setState({ screen: 'lobby' }); };

  return (
    <div className="garage">
      <aside className="panel garage-left">
        <div className="tabs">
          {(['cars', 'performance', 'visual'] as Tab[]).map((t) => (
            <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)} data-testid={`tab-${t}`}>{t === 'cars' ? 'Cars' : t === 'performance' ? 'Performance' : 'Visual'}</button>
          ))}
        </div>
        <div className="garage-scroll">
          {tab === 'cars' && <CarList current={cfg.vehicleId} />}
          {tab === 'performance' && <Performance owned={cfg.upgrades} remaining={cost.remaining} />}
          {tab === 'visual' && <Visual cfg={cfg} remaining={cost.remaining} plateDefault={self.plateDefault} vehicleDefaults={{ primary: def.defaultColor, secondary: def.defaultSecondary }} />}
        </div>
      </aside>

      <main className="garage-stage">
        <canvas ref={canvas} className="garage-canvas" />
        <div className="stage-title">
          <div className="eyebrow">{def.category} · {def.drivetrain} · {def.cylinders} cyl</div>
          <h1>{vehicleName(def)}</h1>
          <p className="muted">{def.blurb}</p>
        </div>
        <div className="stage-views">
          {(['hero', 'front', 'side', 'rear', 'wheel', 'top'] as const).map((v) => (
            <button key={v} className="view-btn" onClick={() => preview.current?.focus(v)} data-testid={`view-${v}`}>{v === 'hero' ? '3/4' : v}</button>
          ))}
        </div>
        <div className="stage-hint muted small">Drag to rotate · scroll to zoom</div>
      </main>

      <aside className="panel garage-right">
        <Budget performance={cost.performance} cosmetic={cost.cosmetic} remaining={cost.remaining} />
        <StatsPanel vehicleId={cfg.vehicleId} upgrades={cfg.upgrades} />
        <div className="garage-actions">
          <button className="btn ghost" onClick={() => { if (confirm('Remove all upgrades and customisation and refund your budget?')) void garage({ kind: 'reset' }, 'sell'); }} data-testid="garage-reset">Reset & refund</button>
          <button className="btn" onClick={back} data-testid="garage-back">Back to lobby</button>
          <button className={`btn ${self.ready ? 'good' : 'primary'}`} onClick={async () => { const r = await act({ kind: 'ready', ready: !self.ready }); if (r.ok && !self.ready) setState({ screen: 'lobby' }); }} data-testid="garage-ready">{self.ready ? 'Ready ✓' : 'Ready'}</button>
        </div>
      </aside>
    </div>
  );
}

function Budget({ performance, cosmetic, remaining }: { performance: number; cosmetic: number; remaining: number }) {
  const pct = Math.max(0, remaining / ECONOMY.START_BUDGET) * 100;
  return (
    <div className="budget" data-testid="budget">
      <div className="eyebrow">Budget</div>
      <div className="budget-left">{money(remaining)}<small> of {money(ECONOMY.START_BUDGET)}</small></div>
      <div className="bar"><span style={{ width: `${pct}%` }} /></div>
      <div className="budget-split"><span>Performance {money(performance)}</span><span>Visual {money(cosmetic)}</span></div>
    </div>
  );
}

function CarList({ current }: { current: string }) {
  return (
    <div className="car-list">
      {VEHICLES.map((v) => {
        const st = statsCached(v.id);
        return (
          <button key={v.id} className={`car-card ${current === v.id ? 'on' : ''}`} onClick={() => current !== v.id && void garage({ kind: 'vehicle', vehicleId: v.id })} data-testid={`car-${v.id}`}>
            <span className="swatch" style={{ background: `linear-gradient(135deg, ${v.defaultColor}, ${v.defaultSecondary})` }} />
            <div>
              <b>{vehicleName(v)}</b>
              <small>{v.category} · {v.drivetrain}{st ? ` · ${Math.round(st.powerHp)} hp · 0–100 ${st.zeroTo100.toFixed(1)} s` : ''}</small>
            </div>
            {st && <span className="pi">PI {Math.round(st.pi)}</span>}
          </button>
        );
      })}
      <p className="muted small">Every car is free. They are balanced to within a few percent: pick the one that suits your style.</p>
    </div>
  );
}

function Performance({ owned, remaining }: { owned: string[]; remaining: number }) {
  const groups = [...new Set(UPGRADES.map((u) => u.group))];
  return (
    <div className="upgrades">
      {groups.map((g) => (
        <div key={g}>
          <h3>{GROUP_LABEL[g]}</h3>
          {UPGRADES.filter((u) => u.group === g).map((u) => {
            const has = owned.includes(u.id);
            const clash = !has && u.slot ? owned.map((id) => UPGRADE_BY_ID.get(id as never)!).find((o) => o?.slot === u.slot) : undefined;
            const afford = u.price <= remaining;
            return (
              <div key={u.id} className={`upgrade ${has ? 'owned' : ''}`}>
                <div className="u-main">
                  <b>{u.name}</b>
                  <span className="u-effect">▲ {u.effect}</span>
                  <span className="u-trade">▼ {u.tradeoff}</span>
                </div>
                <div className="u-side">
                  <span className="price">{money(u.price)}</span>
                  {has
                    ? <button className="btn small" onClick={() => garage({ kind: 'sell', upgrade: u.id }, 'sell')} data-testid={`sell-${u.id}`}>Remove</button>
                    : <button className="btn small primary" disabled={!!clash || !afford} title={clash ? `Remove ${clash.name} first` : !afford ? 'Not enough budget' : ''} onClick={() => garage({ kind: 'buy', upgrade: u.id }, 'buy')} data-testid={`buy-${u.id}`}>{clash ? 'Swap…' : 'Buy'}</button>}
                </div>
                {clash && <small className="muted u-note">Replaces {clash.name} — remove it first.</small>}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function Visual({ cfg, remaining, plateDefault, vehicleDefaults }: { cfg: { cosmetics: Record<string, string> }; remaining: number; plateDefault: string; vehicleDefaults: { primary: string; secondary: string } }) {
  const c = cfg.cosmetics;
  const [plate, setPlate] = useState(c.plate);
  useEffect(() => setPlate(c.plate), [c.plate]);
  const paint = (slot: 'primary' | 'secondary', label: string, price: number) => (
    <div className="paint">
      <div className="paint-head"><b>{label}</b><span className="price">{c[slot] === vehicleDefaults[slot] ? 'Factory' : money(price)}</span></div>
      <div className="swatches">
        <button className={`sw factory ${c[slot] === vehicleDefaults[slot] ? 'on' : ''}`} style={{ background: vehicleDefaults[slot] }} title="Factory colour (free)" onClick={() => garage({ kind: 'cosmetic', slot, value: vehicleDefaults[slot] })} />
        {PAINT_SWATCHES.map((h) => <button key={h} className={`sw ${c[slot] === h ? 'on' : ''}`} style={{ background: h }} onClick={() => garage({ kind: 'cosmetic', slot, value: h }, 'buy')} />)}
        <label className="sw custom" title="Custom colour"><input type="color" value={c[slot]} onChange={(e) => garage({ kind: 'cosmetic', slot, value: e.target.value })} /></label>
      </div>
    </div>
  );
  return (
    <div className="visual">
      {paint('primary', 'Body colour', PAINT_PRICES.primary)}
      {paint('secondary', 'Accent colour', PAINT_PRICES.secondary)}
      <div className="cos-slot">
        <div className="paint-head"><b>License plate</b><span className="price">{c.plate === plateDefault ? 'Included' : money(PAINT_PRICES.plate)}</span></div>
        <form className="plate-row" onSubmit={(e) => { e.preventDefault(); void garage({ kind: 'cosmetic', slot: 'plate', value: plate || plateDefault }); }}>
          <input value={plate} maxLength={8} onChange={(e) => setPlate(e.target.value.toUpperCase().replace(/[^A-Z0-9 -]/g, ''))} />
          <button className="btn small">Apply</button>
        </form>
      </div>
      {COSMETIC_SLOTS.map((s) => (<Fragment key={s.slot}>
        <div className="cos-slot">
          <div className="paint-head"><b>{s.name}</b></div>
          <div className="opts">
            {s.options.map((o) => {
              const on = c[s.slot] === o.id;
              const cur = s.options.find((x) => x.id === c[s.slot])?.price ?? 0;
              const afford = o.price - cur <= remaining;
              return (
                <button key={o.id} className={`opt ${on ? 'on' : ''}`} disabled={!on && !afford} onClick={() => !on && garage({ kind: 'cosmetic', slot: s.slot, value: o.id }, o.price ? 'buy' : 'sell')}>
                  {o.name}<small>{o.price ? money(o.price) : 'Free'}</small>
                </button>
              );
            })}
          </div>
        </div>
        {s.slot === 'rims' && c.rims !== 'stock' && (
          <div className="paint">
            <div className="paint-head"><b>Rim colour</b><span className="price">{(c.rimColor ?? 'stock') === 'stock' ? 'Own finish' : money(PAINT_PRICES.rim)}</span></div>
            <div className="swatches">
              <button className={`sw factory rim-own ${(c.rimColor ?? 'stock') === 'stock' ? 'on' : ''}`} title="The rim's own finish (free)" onClick={() => garage({ kind: 'cosmetic', slot: 'rimColor', value: 'stock' }, 'sell')} data-testid="rim-color-stock" />
              {RIM_SWATCHES.map((h) => <button key={h} className={`sw ${c.rimColor === h ? 'on' : ''}`} style={{ background: h }} disabled={(c.rimColor ?? 'stock') === 'stock' && PAINT_PRICES.rim > remaining} onClick={() => garage({ kind: 'cosmetic', slot: 'rimColor', value: h }, 'buy')} data-testid={`rim-color-${h.slice(1)}`} />)}
              <label className="sw custom" title="Custom colour"><input type="color" value={c.rimColor?.startsWith('#') ? c.rimColor : '#bfc5cc'} onChange={(e) => garage({ kind: 'cosmetic', slot: 'rimColor', value: e.target.value })} /></label>
            </div>
          </div>
        )}
      </Fragment>))}
    </div>
  );
}

function StatsPanel({ vehicleId, upgrades }: { vehicleId: string; upgrades: string[] }) {
  const base = useMemo(() => statsFor(vehicleId, []), [vehicleId]);
  const now = useMemo(() => statsFor(vehicleId, upgrades as never[]), [vehicleId, upgrades.join(',')]);
  const rows: { label: string; a: number; b: number; fmt: (n: number) => string; better: 'up' | 'down'; max: number }[] = [
    { label: 'Power', a: base.powerHp, b: now.powerHp, fmt: (n) => `${Math.round(n)} hp`, better: 'up', max: 600 },
    { label: 'Torque', a: base.torque, b: now.torque, fmt: (n) => `${Math.round(n)} N·m`, better: 'up', max: 900 },
    { label: 'Weight', a: base.mass, b: now.mass, fmt: (n) => `${Math.round(n)} kg`, better: 'down', max: 2400 },
    { label: '0–100 km/h', a: base.zeroTo100, b: now.zeroTo100, fmt: (n) => `${n.toFixed(2)} s`, better: 'down', max: 9 },
    { label: 'Top speed', a: base.topSpeed, b: now.topSpeed, fmt: (n) => `${Math.round(n)} km/h`, better: 'up', max: 300 },
    { label: 'Braking 100–0', a: base.braking100, b: now.braking100, fmt: (n) => `${n.toFixed(1)} m`, better: 'down', max: 50 },
    { label: 'Cornering', a: base.lateralG, b: now.lateralG, fmt: (n) => `${n.toFixed(2)} g`, better: 'up', max: 1.6 },
    { label: 'Handling', a: base.handling, b: now.handling, fmt: (n) => n.toFixed(1), better: 'up', max: 10 },
    { label: 'Launch', a: base.launch, b: now.launch, fmt: (n) => n.toFixed(1), better: 'up', max: 10 },
  ];
  return (
    <div className="stats" data-testid="stats">
      <div className="stats-head"><span className="eyebrow">Measured performance</span><span className="pi big">PI {Math.round(now.pi)}{now.pi !== base.pi && <small className={now.pi > base.pi ? 'up' : 'down'}> {now.pi > base.pi ? '+' : ''}{(now.pi - base.pi).toFixed(1)}</small>}</span></div>
      {rows.map((r) => {
        const d = r.b - r.a;
        const improved = r.better === 'up' ? d > 1e-3 : d < -1e-3;
        const worse = r.better === 'up' ? d < -1e-3 : d > 1e-3;
        const pa = Math.min(100, (r.a / r.max) * 100), pb = Math.min(100, (r.b / r.max) * 100);
        return (
          <div key={r.label} className="stat">
            <div className="stat-top"><span>{r.label}</span><span className={improved ? 'up' : worse ? 'down' : ''}>{r.fmt(r.b)}{(improved || worse) && <small> (was {r.fmt(r.a)})</small>}</span></div>
            <div className="stat-bar"><span className="base" style={{ width: `${Math.min(pa, pb)}%` }} /><span className={`delta ${improved ? 'up' : 'down'}`} style={{ left: `${Math.min(pa, pb)}%`, width: `${Math.abs(pb - pa)}%` }} /></div>
          </div>
        );
      })}
    </div>
  );
}
