// The first screen. Left: what UzbekRace is, how a session works, and one clear call to action (host
// a room, or join one with a friend's link), plus the driving options people ask about first.
// Centre: the car you will start in, parked in the city behind the menu. Right: tabs with that
// car's measured numbers, a map of UzbekRace and its race routes, the controls, and credits.

import { useEffect, useMemo, useRef, useState } from 'react';
import { createRoom, savedName } from '../state/session';
import { setState, useStore } from '../state/store';
import { ControlsHelp } from '../components/ControlsHelp';
import { Credits } from '../components/Credits';
import { baseMap } from '../components/Minimap';
import { statsFor } from '../components/stats';
import { LIMITS } from '../../shared/configuration/game';
import { ROUTE_DEFS, getRoute } from '../../shared/maps/routes';
import { HALF } from '../../shared/maps/terrain';
import { VEHICLES, VEHICLE_BY_ID, DEFAULT_VEHICLE_ID } from '../../shared/vehicle-catalog/vehicles';
import { game } from '../game/Game';
import type { Settings } from '../state/settings';

type Start = 'host' | 'join';
type Tab = 'car' | 'map' | 'controls' | 'about';

/** The car picked on the menu; the lobby switches to it once you are in a room. */
const CAR_KEY = 'UzbekRace:menu-car';
export const WANT_CAR_KEY = 'UzbekRace:want-car';

function savedCar() {
  try { const id = localStorage.getItem(CAR_KEY); if (id && VEHICLE_BY_ID.has(id)) return id; } catch { /* private mode */ }
  return DEFAULT_VEHICLE_ID;
}

export function MainMenu() {
  const [start, setStart] = useState<Start>('host');
  const [tab, setTab] = useState<Tab>('car');
  const [name, setName] = useState(savedName());
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [carId, setCarId] = useState(savedCar);
  const conn = useStore((s) => s.conn);
  const err = useStore((s) => s.lastError);
  const settings = useStore((s) => s.settings);
  const valid = name.trim().length >= 2;

  useEffect(() => {
    game.showcaseCar(carId);
    try { localStorage.setItem(CAR_KEY, carId); } catch { /* private mode */ }
  }, [carId]);
  useEffect(() => () => game.showcaseCar(null), []);

  const step = (d: number) => {
    const i = VEHICLES.findIndex((v) => v.id === carId);
    setCarId(VEHICLES[(i + d + VEHICLES.length) % VEHICLES.length].id);
  };
  const wantCar = () => { try { sessionStorage.setItem(WANT_CAR_KEY, carId); } catch { /* private mode */ } };
  const create = () => {
    if (!valid) return;
    setBusy(true);
    wantCar();
    createRoom(name.trim());
    setTimeout(() => setBusy(false), 4000);
  };
  const join = () => {
    const m = link.trim().match(/\/r\/([\w-]{16,32})/) ?? link.trim().match(/^([\w-]{16,32})$/);
    if (!m) { setState({ lastError: 'Paste the full invitation link from the host.' }); return; }
    wantCar();
    location.href = `/r/${m[1]}`;
  };
  const put = (patch: Partial<Settings>) => setState({ settings: { ...settings, ...patch } });

  return (
    <div className="menu">
      <div className="menu-left">
        <header className="menu-hero">
          <div className="brand-mark big">UzbekRace</div>
          <p className="tagline">Street racing across UzbekRace. Up to {LIMITS.MAX_PLAYERS} friends, one link, nothing to install.</p>
        </header>

        <section className="panel start-card">
          <div className="seg start-seg" role="tablist">
            <button role="tab" className={start === 'host' ? 'on' : ''} onClick={() => { setStart('host'); setState({ lastError: null }); }} data-testid="start-host">Host a race</button>
            <button role="tab" className={start === 'join' ? 'on' : ''} onClick={() => { setStart('join'); setState({ lastError: null }); }} data-testid="start-join">Join a friend</button>
          </div>
          {start === 'host' ? (
            <form onSubmit={(e) => { e.preventDefault(); create(); }}>
              <label className="field">
                <span>Your driver name</span>
                <input autoFocus value={name} maxLength={LIMITS.NAME_MAX} onChange={(e) => setName(e.target.value)} placeholder="e.g. Nova" data-testid="name-input" />
              </label>
              {err && <p className="error">{err}</p>}
              <button className="btn primary wide big-cta" disabled={!valid || busy} data-testid="create-room">{busy ? 'Creating…' : 'Create room'}</button>
              <p className="muted small cta-note">
                {valid ? <>You will start in the <b>{VEHICLE_BY_ID.get(carId)?.brand} {VEHICLE_BY_ID.get(carId)?.model}</b> and get a link to send your friends.</> : 'Enter a name of at least 2 letters.'}
              </p>
            </form>
          ) : (
            <form onSubmit={(e) => { e.preventDefault(); join(); }}>
              <label className="field">
                <span>Invitation link from the host</span>
                <input autoFocus value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…/r/…" data-testid="join-link" />
              </label>
              {err && <p className="error">{err}</p>}
              <button className="btn primary wide big-cta" disabled={!link.trim()}>Join room</button>
              <p className="muted small cta-note">Or simply open the link: it brings you straight to the room.</p>
            </form>
          )}
          {conn === 'closed' && <div className="server-state closed"><i />Server unreachable, retrying…</div>}
        </section>

        <ol className="how">
          <li><b>Host and share</b><span>Create a room and send the invitation link.</span></li>
          <li><b>Pick and tune</b><span>Choose a car and spend €10,000 on parts and paint.</span></li>
          <li><b>Race</b><span>Circuit, sprint, time trial, drag or free roam.</span></li>
        </ol>

        <section className="quick-setup">
          <span className="eyebrow">Driving setup</span>
          <div className="quick-row">
            <span>Gearbox</span>
            <div className="seg mini">
              <button className={settings.transmission === 'auto' ? 'on' : ''} onClick={() => put({ transmission: 'auto' })}>Auto</button>
              <button className={settings.transmission === 'manual' ? 'on' : ''} onClick={() => put({ transmission: 'manual' })} data-testid="menu-manual">Manual</button>
            </div>
          </div>
          <div className="quick-row">
            <span>Mirror</span>
            <div className="seg mini">
              <button className={!settings.mirror ? 'on' : ''} onClick={() => put({ mirror: false })}>Off</button>
              <button className={settings.mirror ? 'on' : ''} onClick={() => put({ mirror: true })} data-testid="menu-mirror">On</button>
            </div>
          </div>
          <button className="btn ghost small" onClick={() => setState({ settingsOpen: true })}>All settings</button>
        </section>
      </div>

      <div className="menu-stage">
        <div className="car-picker">
          <button className="pick-arrow" onClick={() => step(-1)} aria-label="Previous car" data-testid="car-prev">‹</button>
          <div className="pick-name">
            <span className="eyebrow">{VEHICLE_BY_ID.get(carId)!.category} · {VEHICLES.findIndex((v) => v.id === carId) + 1} / {VEHICLES.length}</span>
            <b data-testid="menu-car">{VEHICLE_BY_ID.get(carId)!.brand} {VEHICLE_BY_ID.get(carId)!.model}</b>
          </div>
          <button className="pick-arrow" onClick={() => step(1)} aria-label="Next car" data-testid="car-next">›</button>
        </div>
        <div className="pick-dots">
          {VEHICLES.map((v) => <button key={v.id} className={v.id === carId ? 'on' : ''} title={`${v.brand} ${v.model}`} onClick={() => setCarId(v.id)} />)}
        </div>
      </div>

      <aside className="panel menu-info">
        <nav className="tabs">
          {(['car', 'map', 'controls', 'about'] as Tab[]).map((t) => (
            <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)} data-testid={`menu-tab-${t}`}>
              {t === 'car' ? 'Car' : t === 'map' ? 'City map' : t === 'controls' ? 'Controls' : 'About'}
            </button>
          ))}
        </nav>
        <div className="menu-info-body">
          {tab === 'car' && <CarInfo id={carId} />}
          {tab === 'map' && <CityMap />}
          {tab === 'controls' && <ControlsHelp />}
          {tab === 'about' && (
            <div className="about">
              <p>UzbekRace is an original browser racing game: a fictional coastal city, twelve fictional cars, and real-time multiplayer for up to {LIMITS.MAX_PLAYERS} players hosted from one computer.</p>
              <ul>
                <li>The city is made by code; textures, sound effects and music were generated for the game. The car bodies are free, openly licensed models of original designs (no real makes or logos) with the game's own paint and plates. Sky lighting, street props and ground photographs come from public CC0 libraries. Credits are below.</li>
                <li>The server is authoritative: it runs the same physics as your browser, validates purchases and decides race results.</li>
              </ul>
              <p className="muted small">Built with TypeScript, Three.js, React, Vite and Node.js.</p>
              <Credits />
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}

function CarInfo({ id }: { id: string }) {
  const v = VEHICLE_BY_ID.get(id)!;
  const p = useMemo(() => statsFor(id, []), [id]);
  const rows: [string, string, number][] = [
    ['Power', `${Math.round(p.powerHp)} hp`, p.powerHp / 600],
    ['0–100 km/h', `${p.zeroTo100.toFixed(1)} s`, (9 - p.zeroTo100) / 6.5],
    ['Top speed', `${Math.round(p.topSpeed)} km/h`, (p.topSpeed - 120) / 180],
    ['Cornering', `${p.lateralG.toFixed(2)} g`, (p.lateralG - 0.5) / 0.8],
    ['Braking 100–0', `${p.braking100.toFixed(1)} m`, (55 - p.braking100) / 30],
  ];
  return (
    <div className="car-info" data-testid="car-info">
      <div className="car-info-head">
        <div>
          <h2>{v.brand} {v.model}</h2>
          <div className="chips">
            <span className="chip">{v.category}</span>
            <span className="chip">{v.drivetrain}</span>
            <span className="chip">{v.cylinders === 12 ? 'V12' : v.cylinders === 8 ? 'V8' : v.cylinders === 6 ? 'V6' : `${v.cylinders}-cyl`}</span>
            <span className="chip">{Math.round(v.mass)} kg</span>
          </div>
        </div>
        <span className="pi big">PI {Math.round(p.pi)}</span>
      </div>
      <p className="muted">{v.blurb}</p>
      {rows.map(([label, val, f]) => (
        <div key={label} className="stat">
          <div className="stat-top"><span>{label}</span><span>{val}</span></div>
          <div className="stat-bar"><span className="base fill" style={{ width: `${Math.round(Math.max(0.04, Math.min(1, f)) * 100)}%` }} /></div>
        </div>
      ))}
      <p className="muted small">Measured on the game's own physics, stock. Every car can be upgraded and repainted in the garage, and you can switch cars in the lobby.</p>
    </div>
  );
}

const ROUTE_COLORS: Record<string, string> = { downtown: '#39d0ff', grandloop: '#ffd25a', harbor: '#3ee08f', pass: '#ff5a92', coast: '#b98cff', drag: '#ff8f3a' };

function CityMap() {
  const ref = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<string | null>(null);
  const routes = useMemo(() => ROUTE_DEFS.map((d) => ({ def: d, r: getRoute(d.id) })), []);
  useEffect(() => {
    const c = ref.current!;
    const g = c.getContext('2d')!;
    const bm = baseMap();
    const D = c.width, k = D / bm.width, S = bm.width / (HALF * 2);
    const tx = (v: number) => (v + HALF) * S;
    g.setTransform(k, 0, 0, k, 0, 0);
    g.clearRect(0, 0, bm.width, bm.height);
    g.globalAlpha = 0.9;
    g.drawImage(bm, 0, 0);
    g.globalAlpha = 1;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    const order = [...routes].sort((a, b) => (a.def.id === hover ? 1 : 0) - (b.def.id === hover ? 1 : 0));
    for (const { def, r } of order) {
      const on = !hover || hover === def.id;
      g.globalAlpha = on ? 1 : 0.25;
      g.strokeStyle = ROUTE_COLORS[def.id] ?? '#fff';
      g.lineWidth = (hover === def.id ? 9 : 5) / k;
      g.beginPath();
      for (let i = 0; i < r.x.length; i++) { const X = tx(r.x[i]), Z = tx(r.z[i]); if (i) g.lineTo(X, Z); else g.moveTo(X, Z); }
      if (r.loop) g.closePath();
      g.stroke();
      // Start marker.
      g.fillStyle = '#fff';
      g.beginPath(); g.arc(tx(r.x[0]), tx(r.z[0]), 5 / k, 0, Math.PI * 2); g.fill();
    }
    g.globalAlpha = 1;
  }, [hover, routes]);
  return (
    <div className="city-map" data-testid="city-map">
      <canvas ref={ref} width={560} height={560} />
      <ul className="route-list">
        {routes.map(({ def, r }) => (
          <li key={def.id} onMouseEnter={() => setHover(def.id)} onMouseLeave={() => setHover(null)} className={hover === def.id ? 'on' : ''}>
            <i style={{ background: ROUTE_COLORS[def.id] }} />
            <b>{def.name}</b>
            <span className="muted small">{(r.length / 1000).toFixed(1)} km · {def.modes.map((m) => (m === 'timetrial' ? 'time trial' : m)).join(', ')}</span>
          </li>
        ))}
      </ul>
      <p className="muted small">Downtown towers in the centre, houses to the west, docks and industry to the east, mountains north and the beach south. Free roam lets you drive all of it. White dots mark the starts.</p>
    </div>
  );
}


