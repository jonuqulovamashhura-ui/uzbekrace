import { useEffect, useState } from 'react';
import { game } from '../game/Game';
import { act } from '../state/session';
import { setState } from '../state/store';

type Key = 'left' | 'right' | 'throttle' | 'brake' | 'handbrake' | 'nitro' | 'lookback';

/** On-screen controls for phones and tablets (landscape). */
export function TouchControls() {
  const [portrait, setPortrait] = useState(matchMedia('(orientation: portrait)').matches);
  useEffect(() => {
    const mq = matchMedia('(orientation: portrait)');
    const on = () => setPortrait(mq.matches);
    mq.addEventListener('change', on);
    return () => { mq.removeEventListener('change', on); const t = game.input?.touch; if (t) Object.assign(t, { throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: false, lookback: false }); };
  }, []);
  const held = new Set<Key>();
  const apply = () => {
    const t = game.input.touch;
    t.steer = (held.has('right') ? 1 : 0) - (held.has('left') ? 1 : 0);
    t.throttle = held.has('throttle') ? 1 : 0;
    t.brake = held.has('brake') ? 1 : 0;
    t.handbrake = held.has('handbrake');
    t.nitro = held.has('nitro');
    t.lookback = held.has('lookback');
  };
  const pad = (k: Key, label: string, cls = '') => (
    <button
      className={`tbtn ${cls}`}
      onPointerDown={(e) => { (e.target as HTMLElement).setPointerCapture(e.pointerId); held.add(k); apply(); }}
      onPointerUp={() => { held.delete(k); apply(); }}
      onPointerCancel={() => { held.delete(k); apply(); }}
      onContextMenu={(e) => e.preventDefault()}
    >{label}</button>
  );
  return (
    <div className="touch">
      {portrait && <div className="rotate-hint">Rotate your device to landscape to drive</div>}
      <div className="touch-left">{pad('left', '◀', 'steer')}{pad('right', '▶', 'steer')}</div>
      <div className="touch-right">
        <div className="col">{pad('nitro', 'NOS', 'small')}{pad('handbrake', 'HB', 'small')}</div>
        <div className="col">{pad('brake', 'BRAKE', 'pedal')}</div>
        <div className="col">{pad('throttle', 'GAS', 'pedal gas')}</div>
      </div>
      <div className="touch-top">
        <button className="tbtn mini" onClick={() => { const m = game.rig.cycle(); setState((s) => ({ settings: { ...s.settings, camera: m } })); }}>CAM</button>
        <button className="tbtn mini" onClick={() => act({ kind: 'reset' }, true)}>RESET</button>
        <button className="tbtn mini" onClick={() => setState((s) => ({ menuOpen: !s.menuOpen }))}>☰</button>
        {pad('lookback', 'LOOK', 'mini')}
      </div>
    </div>
  );
}
