import { act } from '../state/session';
import { isHost, useStore } from '../state/store';
import { VEHICLE_BY_ID, vehicleName } from '../../shared/vehicle-catalog/vehicles';
import { PLAYER_COLORS } from '../game/vehicles/carView';
import { raceTime, ordinal } from './format';
import { RACE_MODES } from '../../shared/configuration/game';
import { ROUTE_DEFS } from '../../shared/maps/routes';

export function Results() {
  const room = useStore((s) => s.room);
  const host = useStore((s) => isHost(s));
  const slot = useStore((s) => s.slot);
  if (!room?.results) return null;
  const rows = [...room.results].sort((a, b) => a.position - b.position);
  const winner = rows.find((r) => !r.dnf);
  const mine = rows.find((r) => r.slot === slot);
  const settings = room.race?.settings ?? room.settings;
  const bestOverall = Math.min(...rows.map((r) => r.bestLap ?? Infinity));
  return (
    <div className="results-back">
      <div className="results panel" data-testid="results">
        <div className="eyebrow">{RACE_MODES.find((m) => m.id === settings.mode)?.name} · {ROUTE_DEFS.find((r) => r.id === settings.routeId)?.name}</div>
        <h1>{winner ? `${winner.name} wins` : 'Race over'}</h1>
        {mine && <p className="muted">{mine.dnf ? 'You did not finish' : `You finished ${ordinal(mine.position)}`}{mine.time != null ? ` in ${raceTime(mine.time)}` : ''}</p>}
        <table>
          <thead><tr><th>#</th><th>Driver</th><th>Car</th><th>Time</th><th>Best lap</th><th>Gap</th></tr></thead>
          <tbody>
            {rows.map((r) => {
              const def = VEHICLE_BY_ID.get(r.vehicleId);
              const gap = r.time != null && winner?.time != null && r !== winner ? `+${((r.time - winner.time) / 1000).toFixed(2)}s` : '';
              return (
                <tr key={r.slot} className={`${r.slot === slot ? 'me' : ''} ${r.position <= 3 && !r.dnf ? `p${r.position}` : ''}`}>
                  <td>{r.dnf ? 'DNF' : r.position}</td>
                  <td><span className="dot" style={{ background: PLAYER_COLORS[r.slot % PLAYER_COLORS.length] }} /> {r.name}</td>
                  <td className="muted">{def ? vehicleName(def) : ''}</td>
                  <td>{r.dnf ? <span className="muted">{r.reason ?? '—'}</span> : raceTime(r.time)}</td>
                  <td className={r.bestLap === bestOverall ? 'gold' : ''}>{raceTime(r.bestLap)}</td>
                  <td className="muted">{gap}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {host ? (
          <div className="results-actions">
            <button className="btn" onClick={() => act({ kind: 'lobby' })} data-testid="to-lobby">Back to lobby</button>
            <button className="btn hot" onClick={() => act({ kind: 'restart' })} data-testid="restart">Race again</button>
          </div>
        ) : <p className="muted small">Waiting for the host to restart or return to the lobby…</p>}
      </div>
    </div>
  );
}
