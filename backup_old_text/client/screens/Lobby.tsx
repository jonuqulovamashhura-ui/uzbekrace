import { useEffect, useState } from 'react';
import { act, leaveRoom } from '../state/session';
import { isHost, me, setState, toast, useStore } from '../state/store';
import { RACE, RACE_MODES, TIMES_OF_DAY, WEATHERS, LIMITS, type RaceMode, type WearMode } from '../../shared/configuration/game';
import { ROUTE_DEFS, getRoute, routesForMode } from '../../shared/maps/routes';
import { oneStopPossible } from '../../shared/race/wear';
import { VEHICLE_BY_ID, vehicleName } from '../../shared/vehicle-catalog/vehicles';
import { PLAYER_COLORS } from '../game/vehicles/carView';
import { money } from '../components/format';
import { WANT_CAR_KEY } from './MainMenu';
import type { PlayerView, RaceSettings } from '../../shared/protocol/messages';

const STATUS_LABEL = { selecting: 'Choosing car', customizing: 'In garage', ready: 'Ready' } as const;

export function Lobby() {
  const room = useStore((s) => s.room);
  const host = useStore((s) => isHost(s));
  const self = useStore((s) => me(s));
  const [copied, setCopied] = useState(false);
  // Back in the lobby (e.g. after a reload from the garage): no longer "in garage".
  const stuck = self?.status === 'customizing';
  useEffect(() => { if (stuck) void act({ kind: 'status', status: 'selecting' }, true); }, [stuck]);
  // The car picked on the main menu: switch to it once, on arrival.
  const current = self?.config.vehicleId;
  useEffect(() => {
    if (!current) return;
    let want: string | null = null;
    try { want = sessionStorage.getItem(WANT_CAR_KEY); sessionStorage.removeItem(WANT_CAR_KEY); } catch { /* private mode */ }
    if (want && want !== current) void act({ kind: 'garage', garage: { kind: 'vehicle', vehicleId: want } }, true);
  }, [!!current]);
  if (!room || !self) return null;
  const players = [...room.players].sort((a, b) => a.slot - b.slot);
  const readyCount = players.filter((p) => p.ready).length;
  const connected = players.filter((p) => p.connected).length;
  const allReady = readyCount === connected;
  const def = VEHICLE_BY_ID.get(self.config.vehicleId)!;
  const rs = room.settings;
  const wearApplies = rs.mode !== 'freeroam' && rs.mode !== 'drag';
  const wearMode: WearMode = rs.wear ?? 'on';
  const lobbyRoute = wearApplies ? getRoute(rs.routeId) : null;
  const pitsHere = !!lobbyRoute?.pit;
  const oneStop = oneStopPossible(lobbyRoute, rs.laps);

  const copy = async () => {
    try { await navigator.clipboard.writeText(room.inviteUrl); } catch {
      const ta = document.createElement('textarea');
      ta.value = room.inviteUrl; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };
  const set = (patch: Partial<RaceSettings>) => void act({ kind: 'settings', settings: patch });
  const start = async () => {
    if (!allReady && !confirm(`${connected - readyCount} player(s) are not ready. Start anyway?`)) return;
    const r = await act({ kind: 'start' });
    if (r.ok) toast('Race starting!', 'good');
  };
  const testDrive = async () => {
    const r = await act({ kind: 'testdrive', on: true });
    if (r.ok) setState({ screen: 'game', menuOpen: false });
  };
  const openGarage = () => { void act({ kind: 'status', status: 'customizing' }, true); setState({ screen: 'garage' }); };

  return (
    <div className="lobby">
      <header className="lobby-top panel">
        <div>
          <div className="eyebrow">Private room · {players.length}/{LIMITS.MAX_PLAYERS}</div>
          <h1>{players.find((p) => p.isHost)?.name}'s room</h1>
        </div>
        <div className="invite">
          <span className="eyebrow">Invitation link</span>
          <div className="invite-row">
            <input readOnly value={room.inviteUrl} onFocus={(e) => e.currentTarget.select()} data-testid="invite-url" />
            <button className="btn primary" onClick={copy} data-testid="copy-invite">{copied ? 'Copied ✓' : 'Copy'}</button>
          </div>
        </div>
        <div className="top-actions">
          <button className="btn ghost" onClick={() => setState({ settingsOpen: true })}>Settings</button>
          <button className="btn ghost" onClick={() => { if (confirm('Leave this room?')) leaveRoom(); }}>Leave</button>
        </div>
      </header>

      <section className="panel players">
        <h2>Drivers <span className="muted">{readyCount}/{connected} ready</span></h2>
        <ul data-testid="player-list">
          {players.map((p) => <PlayerRow key={p.id} p={p} canKick={host && p.id !== self.id} you={p.id === self.id} />)}
        </ul>
        {players.length < 2 && <p className="muted small">Share the invitation link — friends join straight from their browser.</p>}
      </section>

      <section className="panel race-settings">
        <h2>Race settings {!host && <span className="muted small">(host decides)</span>}</h2>
        <div className="setting">
          <span>Mode</span>
          <div className="seg">
            {RACE_MODES.map((m) => (
              <button key={m.id} disabled={!host} className={room.settings.mode === m.id ? 'on' : ''} title={m.description}
                onClick={() => set({ mode: m.id as RaceMode, ...(m.id !== 'freeroam' && !routesForMode(m.id).some((r) => r.id === room.settings.routeId) ? { routeId: routesForMode(m.id)[0].id } : {}) })}>{m.name}</button>
            ))}
          </div>
          <p className="muted small">{RACE_MODES.find((m) => m.id === room.settings.mode)?.description}</p>
        </div>
        {room.settings.mode !== 'freeroam' && (
          <div className="setting">
            <span>Map</span>
            <div className="maps">
              {routesForMode(room.settings.mode).map((r) => (
                <button key={r.id} disabled={!host} className={`map-card ${room.settings.routeId === r.id ? 'on' : ''}`} onClick={() => set({ routeId: r.id, laps: r.loop ? r.defaultLaps : 1 })}>
                  <b>{r.name}</b>
                  <small>{r.description}</small>
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="setting-row">
          {ROUTE_DEFS.find((r) => r.id === room.settings.routeId)?.loop && room.settings.mode !== 'freeroam' && room.settings.mode !== 'drag' && (
            <label className="setting compact">
              <span>Laps</span>
              <div className="stepper">
                <button disabled={!host || room.settings.laps <= RACE.MIN_LAPS} onClick={() => set({ laps: room.settings.laps - 1 })}>−</button>
                <b>{room.settings.laps}</b>
                <button disabled={!host || room.settings.laps >= RACE.MAX_LAPS} onClick={() => set({ laps: room.settings.laps + 1 })}>+</button>
              </div>
            </label>
          )}
          <label className="setting compact">
            <span>Time of day</span>
            <select disabled={!host} value={room.settings.timeOfDay} onChange={(e) => set({ timeOfDay: e.target.value as RaceSettings['timeOfDay'] })}>
              {TIMES_OF_DAY.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <label className="setting compact">
            <span>Weather</span>
            <select disabled={!host} value={room.settings.weather ?? 'clear'} onChange={(e) => set({ weather: e.target.value as RaceSettings['weather'] })}>
              {WEATHERS.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <label className="setting compact">
            <span>Grid order</span>
            <select disabled={!host} value={room.settings.gridOrder} onChange={(e) => set({ gridOrder: e.target.value as RaceSettings['gridOrder'] })}>
              <option value="random">Random</option>
              <option value="join">Join order</option>
              <option value="reverse-join">Reverse join order</option>
            </select>
          </label>
          <label className="setting compact">
            <span>Car collisions</span>
            <select disabled={!host || room.settings.mode === 'timetrial'} value={room.settings.collisions && room.settings.mode !== 'timetrial' ? 'on' : 'off'} onChange={(e) => set({ collisions: e.target.value === 'on' })}>
              <option value="on">On</option>
              <option value="off">Off (ghosts)</option>
            </select>
          </label>
          <label className="setting compact wide" title="Cars are fuelled and given tyres for the race. Hard driving, nitrous and slides burn through both; worn tyres grip less, and a car that runs dry crawls home in limp mode at no more than 45 km/h (60 on the Grand Loop). On circuits, stop in the pit box after the start line to refuel and change tyres. One stop: each tank and set of tyres lasts about half the laps, so everyone has to pit once.">
            <span>Tyre wear &amp; fuel</span>
            <select data-testid="wear" disabled={!host || !wearApplies} value={wearApplies ? wearMode : 'off'} onChange={(e) => set({ wear: e.target.value as WearMode })}>
              <option value="on">On{pitsHere ? ' · pits optional' : ''}</option>
              <option value="one-stop" disabled={!oneStop}>One stop{oneStop ? '' : ' (circuits, 2+ laps)'}</option>
              <option value="off">Off</option>
            </select>
          </label>
          <label className="setting compact">
            <span>Traffic</span>
            <select data-testid="traffic" disabled={!host} value={room.settings.traffic ?? 'light'} onChange={(e) => set({ traffic: e.target.value as RaceSettings['traffic'] })}>
              <option value="off">Off</option>
              <option value="light">Light</option>
              <option value="normal">Normal</option>
            </select>
          </label>
        </div>
      </section>

      <section className="panel my-car">
        <div className="my-car-info">
          <div className="eyebrow">Your car</div>
          <h2>{vehicleName(def)}</h2>
          <div className="chips">
            <span className="chip">{def.category}</span>
            <span className="chip">{def.drivetrain}</span>
            <span className="chip">{self.config.upgrades.length} upgrades</span>
            <span className={`chip ${self.cost.remaining < 500 ? 'warn' : 'gold'}`}>{money(self.cost.remaining)} left</span>
          </div>
        </div>
        <div className="my-car-actions">
          <button className="btn" onClick={openGarage} data-testid="open-garage">Garage</button>
          <button className="btn" onClick={testDrive} data-testid="test-drive">Test drive</button>
          <button className={`btn ${self.ready ? 'good' : 'primary'}`} onClick={() => act({ kind: 'ready', ready: !self.ready })} data-testid="ready">{self.ready ? 'Ready ✓' : 'Ready up'}</button>
          {host && <button className="btn hot" onClick={start} data-testid="start-race">Start race</button>}
        </div>
      </section>
    </div>
  );
}

function PlayerRow({ p, canKick, you }: { p: PlayerView; canKick: boolean; you: boolean }) {
  const def = VEHICLE_BY_ID.get(p.config.vehicleId);
  const status = p.ready ? 'ready' : p.status;
  return (
    <li className={`player ${p.connected ? '' : 'away'}`}>
      <span className="dot" style={{ background: PLAYER_COLORS[p.slot % PLAYER_COLORS.length] }} />
      <div className="pname">
        <b>{p.name}{you && <em> (you)</em>}</b>
        <small>{def ? vehicleName(def) : ''}{p.config.upgrades.length ? ` · ${p.config.upgrades.length} upgrades` : ''}</small>
      </div>
      {p.isHost && <span className="chip host">Host</span>}
      {!p.connected ? <span className="chip warn">Reconnecting</span> : <span className={`chip ${status === 'ready' ? 'good' : ''}`}>{STATUS_LABEL[status]}</span>}
      {p.inWorld && <span className="chip">Driving</span>}
      <span className="ping">{p.connected ? `${p.ping} ms` : '—'}</span>
      {canKick && <button className="icon-btn" title={`Remove ${p.name}`} onClick={() => { if (confirm(`Remove ${p.name} from the room?`)) void act({ kind: 'kick', playerId: p.id }); }}>✕</button>}
    </li>
  );
}
