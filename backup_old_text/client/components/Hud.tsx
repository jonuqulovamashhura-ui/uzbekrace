import { useEffect, useState } from 'react';
import { game, type HudState } from '../game/Game';
import { useStore } from '../state/store';
import { ordinal, raceTime } from './format';
import { PLAYER_COLORS } from '../game/vehicles/carView';
import { PIT } from '../../shared/configuration/game';
import { getRoute } from '../../shared/maps/routes';
import { pitsOn } from '../../shared/race/wear';

export function useHud(hz = 20): HudState {
  const [h, set] = useState<HudState>({ ...game.hud });
  useEffect(() => {
    const id = setInterval(() => set({ ...game.hud }), 1000 / hz);
    return () => clearInterval(id);
  }, [hz]);
  return h;
}

/** Tachometer: a swept dial marked in thousands, redline band, shift light, speed and gear in the centre. */
function Speedo({ h }: { h: HudState }) {
  const manual = useStore((s) => s.settings.transmission === 'manual');
  const max = Math.ceil((h.redline * 1.08) / 1000) * 1000;
  const frac = Math.max(0, Math.min(1, h.rpm / max));
  const red = h.rpm > h.redline * 0.94;
  const R = 74, C = Math.PI * 2 * R, arc = 0.72, start = 140;
  const ticks = [];
  for (let k = 0; k <= max / 500; k++) {
    const rpm = k * 500, major = rpm % 1000 === 0;
    const a = ((start + (rpm / max) * arc * 360) * Math.PI) / 180;
    const r0 = major ? 58 : 62, r1 = 67;
    ticks.push(<line key={k} x1={90 + Math.cos(a) * r0} y1={90 + Math.sin(a) * r0} x2={90 + Math.cos(a) * r1} y2={90 + Math.sin(a) * r1} className={`tick ${major ? 'major' : ''} ${rpm >= h.redline ? 'hot' : ''}`} />);
    if (major) ticks.push(<text key={`t${k}`} x={90 + Math.cos(a) * 49} y={90 + Math.sin(a) * 49 + 3.5} className={`tick-num ${rpm >= h.redline ? 'hot' : ''}`}>{rpm / 1000}</text>);
  }
  return (
    <div className={`speedo ${red ? 'shift' : ''}`} data-testid="speedo">
      <svg viewBox="0 0 180 180">
        <circle cx="90" cy="90" r="86" className="dial" />
        <circle cx="90" cy="90" r={R} className="track" strokeDasharray={`${C * arc} ${C}`} transform={`rotate(${start} 90 90)`} />
        <circle cx="90" cy="90" r={R} className="redzone" strokeDasharray={`${C * arc * (1 - h.redline / max)} ${C}`} strokeDashoffset={-C * arc * (h.redline / max)} transform={`rotate(${start} 90 90)`} />
        <circle cx="90" cy="90" r={R} className={`rpm ${red ? 'red' : ''}`} strokeDasharray={`${C * arc * frac} ${C}`} transform={`rotate(${start} 90 90)`} />
        {ticks}
      </svg>
      <div className="speed-num">{Math.round(h.speed)}</div>
      <div className="speed-unit">km/h</div>
      <div className={`gear ${red ? 'red' : ''}`} data-testid="gear">{h.gear < 0 ? 'R' : !manual && h.speed < 1 && h.gear === 1 ? 'N' : h.gear}</div>
      <div className="gear-mode" title={manual ? 'Manual gearbox' : 'Automatic gearbox'}>{manual ? 'M' : 'A'}</div>
      <div className="rpm-num">×1000 rpm</div>
    </div>
  );
}

export function Hud() {
  const h = useHud();
  const room = useStore((s) => s.room);
  const standings = useStore((s) => s.standings);
  const slot = useStore((s) => s.slot);
  const ping = useStore((s) => s.ping);
  const players = room?.players ?? [];
  const nameOf = (sl: number) => players.find((p) => p.slot === sl)?.name ?? '?';
  const racing = !!room?.race && room.phase !== 'lobby' && room.race.settings.mode !== 'freeroam';
  const hasPits = racing && pitsOn(room?.race?.settings) && !!getRoute(room!.race!.settings.routeId).pit;
  const sorted = [...standings].sort((a, b) => a.position - b.position);
  return (
    <div className={`hud ${h.mirror ? 'mirror-on' : ''}`}>
      {h.mirror && <div className="mirror-frame" data-testid="mirror" />}
      {racing && (
        <div className="hud-tl">
          <div className="pos-block">
            <span className="pos">{h.position || '–'}</span><span className="pos-of">/{h.total}</span>
          </div>
          {h.laps > 1 && <div className="lap">Lap <b>{h.lap}</b>/{h.laps}</div>}
          <div className="timer">{raceTime(h.raceMs)}</div>
          {h.bestLap != null && <div className="sub">Best lap {raceTime(h.bestLap)}</div>}
          {h.gateCount > 0 && <div className="sub">Checkpoint {Math.min(h.gateIndex + 1, h.gateCount)}/{h.gateCount}</div>}
        </div>
      )}
      {racing && sorted.length > 0 && (
        <ol className="standings" data-testid="standings">
          {sorted.slice(0, 8).map((s) => (
            <li key={s.slot} className={s.slot === slot ? 'me' : ''}>
              <span className="sp">{s.position}</span>
              <span className="dot" style={{ background: PLAYER_COLORS[s.slot % PLAYER_COLORS.length] }} />
              <span className="sn">{nameOf(s.slot)}</span>
              <span className="sg">{s.dnf ? 'DNF' : s.finished ? raceTime(s.time) : s.gapMs != null && s.position > 1 ? `+${(s.gapMs / 1000).toFixed(1)}` : ''}</span>
            </li>
          ))}
        </ol>
      )}
      {h.gateAngle !== null && !h.finished && (
        <div className="gate-arrow" style={{ transform: `translateX(-50%) rotate(${-h.gateAngle}rad)` }} title="Next checkpoint">
          <svg viewBox="0 0 40 40"><path d="M20 4 L34 32 L20 25 L6 32 Z" /></svg>
          <span style={{ transform: `rotate(${h.gateAngle}rad)` }}>{Math.round(h.gateDist)} m</span>
        </div>
      )}
      {h.wrongWay && <div className="wrong-way">WRONG WAY</div>}
      {h.countdown !== null && <div className="countdown" key={h.countdown}>{h.countdown}</div>}
      {h.go && <div className="countdown go">GO!</div>}
      {(h.driving || h.spectating) && (
        <div className="hud-br">
          <div className="meters">
            <div className="meter"><span>NOS</span><div className="mbar nitro"><i style={{ width: `${h.nitro * 100}%` }} className={h.nitroOn ? 'on' : ''} /></div></div>
            <div className="meter"><span>DMG</span><div className="mbar damage"><i style={{ width: `${h.damage * 100}%` }} /></div></div>
            {h.fuel !== null && (
              <div className={`meter ${h.fuel < 0.1 ? 'warn' : ''}`} title="Fuel for the race distance">
                <span>FUEL</span><div className="mbar fuel"><i style={{ width: `${h.fuel * 100}%` }} /></div>
              </div>
            )}
            {h.wear !== null && (
              <div className={`meter ${h.wear > 0.7 ? 'warn' : ''}`} title="Tyre life: worn tyres grip less">
                <span>TYRE</span><div className="mbar tyres"><i style={{ width: `${(1 - h.wear) * 100}%`, background: `hsl(${Math.round((1 - h.wear) * 120)}, 75%, 52%)` }} /></div>
              </div>
            )}
            {h.boost > 0.02 && <div className="meter"><span>BST</span><div className="mbar boost"><i style={{ width: `${h.boost * 100}%` }} /></div></div>}
          </div>
          <Speedo h={h} />
        </div>
      )}
      <div className="hud-tr-mini">
        <span className={`net ${ping > 150 ? 'bad' : ping > 80 ? 'meh' : ''}`}>● {ping} ms</span>
        <span className="cam">{h.camera} cam (C)</span>
      </div>
      {racing && room?.phase === 'racing' && !h.finished && h.pit > 0 && h.fuel !== null && h.wear !== null && (
        <div className="pit-panel" data-testid="pit-panel">
          <div className="pit-title">PIT STOP <b>{h.pit.toFixed(1)} s</b></div>
          <div className="meter"><span>FUEL</span><div className="mbar fuel"><i style={{ width: `${h.fuel * 100}%` }} /></div><em>{Math.round(h.fuel * 100)}%</em></div>
          <div className="meter"><span>TYRE</span><div className="mbar tyres"><i style={{ width: `${(1 - h.wear) * 100}%`, background: `hsl(${Math.round((1 - h.wear) * 120)}, 75%, 52%)` }} /></div><em>{Math.round((1 - h.wear) * 100)}%</em></div>
          <div className="pit-hint">{h.pit < PIT.MIN_TIME ? 'Car on the jacks…' : 'Floor the throttle to leave now'}</div>
        </div>
      )}
      {racing && room?.phase === 'racing' && !h.finished && h.pit === 0 && h.pitAhead !== null && h.fuel !== null && h.wear !== null && (h.fuel < 0.75 || h.wear > 0.3) && (
        <div className="pit-ahead" data-testid="pit-ahead">PIT BOX {h.pitAhead > 12 ? `${Math.round(h.pitAhead)} m · ` : ''}RIGHT LANE · stop in it to refuel and change tyres</div>
      )}
      {racing && room?.phase === 'racing' && !h.finished && h.pit === 0 && h.fuel !== null && h.fuel < 0.1 && (
        <div className={`fuel-warning ${h.fuel <= 0 ? 'dry' : ''}`} data-testid="fuel-warning">{h.fuel <= 0 ? 'OUT OF FUEL · LIMP MODE' : 'LOW FUEL'}{hasPits ? ' · PIT AFTER THE START LINE' : h.fuel > 0 ? ' · EASE OFF' : ''}</div>
      )}
      {h.finished && racing && room?.phase === 'racing' && <div className="finished-banner">FINISHED · {ordinal(h.position)}</div>}
    </div>
  );
}
