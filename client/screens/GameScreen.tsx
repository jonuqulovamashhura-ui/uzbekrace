import { useEffect, useState } from 'react';
import { Hud, useHud } from '../components/Hud';
import { Minimap, FullMap } from '../components/Minimap';
import { TouchControls } from '../components/TouchControls';
import { Results } from '../components/Results';
import { act, leaveRoom } from '../state/session';
import { isHost, onGameEvent, setState, useStore } from '../state/store';
import { game } from '../game/Game';
import { isTouchDevice, ordinal, raceTime } from '../components/format';

interface Banner { id: number; title: string; sub?: string; tone?: 'gold' | 'good' }

export function GameScreen() {
  const room = useStore((s) => s.room);
  const slot = useStore((s) => s.slot);
  const menuOpen = useStore((s) => s.menuOpen);
  const host = useStore((s) => isHost(s));
  const [map, setMap] = useState(false);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [touch] = useState(isTouchDevice());

  useEffect(() => {
    const m = () => setMap((v) => !v);
    addEventListener('UzbekRace:map', m);
    let n = 0;
    const show = (b: Omit<Banner, 'id'>, ms = 2600) => {
      const id = ++n;
      setBanner({ ...b, id });
      setTimeout(() => setBanner((cur) => (cur?.id === id ? null : cur)), ms);
    };
    const off = onGameEvent((e) => {
      if (e.kind === 'lap' && e.slot === slot) show({ title: e.best ? 'Best lap!' : `Lap ${e.lap} complete`, sub: raceTime(e.time), tone: e.best ? 'gold' : undefined });
      if (e.kind === 'finish' && e.slot === slot) show({ title: `You finished ${ordinal(e.position)}`, sub: raceTime(e.time), tone: e.position === 1 ? 'gold' : 'good' }, 5000);
      if (e.kind === 'dnf' && e.slot === slot) show({ title: 'Did not finish', sub: e.reason }, 5000);
      if (e.kind === 'pit-out' && e.slot === slot) show({ title: `Pit stop · ${e.time.toFixed(1)} s`, sub: `Fuel ${Math.round(e.fuel * 100)}% · tyres ${e.wear < 0.01 ? 'new' : `${Math.round((1 - e.wear) * 100)}%`}`, tone: 'good' });
      if (e.kind === 'finish' && e.slot !== slot && e.position === 1) {
        const name = room?.players.find((p) => p.slot === e.slot)?.name;
        show({ title: `${name ?? 'Winner'} wins!`, sub: 'Finish within 60 s or DNF' }, 3500);
      }
    });
    return () => { removeEventListener('UzbekRace:map', m); off(); };
  }, [slot, room?.players]);

  if (!room) return null;
  const testDrive = room.phase === 'lobby';
  const results = room.phase === 'results';
  const leaveTestDrive = async () => { await act({ kind: 'testdrive', on: false }); setState({ screen: 'lobby', menuOpen: false }); };

  return (
    <div className="game-ui">
      {!results && <Hud />}
      {!results && <Minimap />}
      {!results && <Spectate />}
      {testDrive && !menuOpen && (
        <div className="testdrive-bar panel">
          <b>Test drive</b><span className="muted small">Free roam while you wait · Esc for menu</span>
          <button className="btn small" onClick={leaveTestDrive} data-testid="end-test-drive">Back to lobby</button>
        </div>
      )}
      {room.phase === 'finished' && <div className="phase-banner">Race complete</div>}
      {banner && <div className={`event-banner ${banner.tone ?? ''}`} key={banner.id}><b>{banner.title}</b>{banner.sub && <span>{banner.sub}</span>}</div>}
      {results && <Results />}
      {map && <FullMap onClose={() => setMap(false)} />}
      {touch && !results && !menuOpen && <TouchControls />}
      {menuOpen && (
        <div className="modal-back" onClick={() => setState({ menuOpen: false })}>
          <div className="pause panel" onClick={(e) => e.stopPropagation()}>
            <h2>Paused</h2>
            <p className="muted small">The race keeps running for everyone else.</p>
            <button className="btn primary wide" onClick={() => setState({ menuOpen: false })}>Resume</button>
            <button className="btn wide" onClick={() => { void act({ kind: 'reset' }); setState({ menuOpen: false }); }}>Reset car</button>
            <button className="btn wide" onClick={() => { const m = game.rig.cycle(); setState((s) => ({ settings: { ...s.settings, camera: m } })); }}>Change camera</button>
            <button className="btn wide" onClick={() => setMap(true)}>Map</button>
            <button className="btn wide" onClick={() => setState({ settingsOpen: true })}>Settings</button>
            {testDrive && <button className="btn wide" onClick={leaveTestDrive}>Back to lobby</button>}
            {!testDrive && host && <button className="btn wide" onClick={() => { if (confirm('End the race for everyone and return to the lobby?')) void act({ kind: 'lobby' }); }}>End race (host)</button>}
            <button className="btn ghost wide" onClick={() => { if (confirm('Leave the room?')) leaveRoom(); }}>Leave room</button>
          </div>
        </div>
      )}
    </div>
  );
}

function Spectate() {
  const h = useHud(8);
  if (!h.spectating) return null;
  return (
    <div className="spectate panel">
      <button className="icon-btn" onClick={() => game.cycleSpectate(-1)}>◀</button>
      <span>Spectating <b>{h.spectating}</b></span>
      <button className="icon-btn" onClick={() => game.cycleSpectate(1)}>▶</button>
    </div>
  );
}


