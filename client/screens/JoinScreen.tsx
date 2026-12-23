import { useEffect, useState } from 'react';
import { joinRoom, savedName, leaveRoom, connection } from '../state/session';
import { useStore } from '../state/store';
import { LIMITS } from '../../shared/configuration/game';
import { PHASE_LABEL, type RoomPhase } from '../../shared/protocol/messages';

export function JoinScreen() {
  const invite = useStore((s) => s.invite);
  const preview = useStore((s) => s.preview);
  const err = useStore((s) => s.lastError);
  const conn = useStore((s) => s.conn);
  const [name, setName] = useState(savedName());
  const [busy, setBusy] = useState(false);
  const valid = name.trim().length >= 2;
  const blocked = preview && (!preview.ok || preview.locked || (preview.players ?? 0) >= (preview.max ?? LIMITS.MAX_PLAYERS));

  // While a race runs the room is locked: keep checking so the form unlocks by itself.
  useEffect(() => {
    if (!invite || !preview?.locked) return;
    const id = setInterval(() => connection().send({ type: 'peek', invite }), 3000);
    return () => clearInterval(id);
  }, [invite, preview?.locked]);

  const submit = () => {
    if (!invite || !valid) return;
    setBusy(true);
    joinRoom(invite, name.trim());
    setTimeout(() => setBusy(false), 3000);
  };

  return (
    <div className="menu">
      <div className="menu-left">
      <header className="menu-hero">
        <div className="brand-mark big">UzbekRace</div>
        <p className="tagline">You have been invited to race.</p>
      </header>
      <section className="panel start-card">
        {!preview && <p className="muted"><span className="spinner" /> {conn === 'open' ? 'Looking up the room…' : 'Connecting…'}</p>}
        {preview && !preview.ok && (
          <>
            <h2>Room unavailable</h2>
            <p className="error">{preview.reason}</p>
            <button className="btn wide" onClick={leaveRoom}>Back to main menu</button>
          </>
        )}
        {preview?.ok && (
          <form onSubmit={(e) => { e.preventDefault(); submit(); }}>
            <h2>{preview.host ? `${preview.host}'s room` : 'Private room'}</h2>
            <div className="join-meta">
              <span className="chip">{preview.players}/{preview.max} players</span>
              <span className={`chip ${preview.locked ? 'warn' : 'good'}`}>{preview.locked ? 'Race in progress' : PHASE_LABEL[(preview.phase ?? 'lobby') as RoomPhase]}</span>
            </div>
            {preview.locked && <p className="muted">The room is locked while a race runs. You can join as soon as the host returns to the lobby — this page will update.</p>}
            <label className="field">
              <span>Your driver name</span>
              <input autoFocus value={name} maxLength={LIMITS.NAME_MAX} onChange={(e) => setName(e.target.value)} placeholder="e.g. Nova" data-testid="name-input" />
            </label>
            {err && <p className="error">{err}</p>}
            <button className="btn primary wide" disabled={!valid || busy || !!blocked} data-testid="join-room">{busy ? 'Joining…' : 'Join room'}</button>
            <button type="button" className="btn ghost wide" onClick={leaveRoom}>Cancel</button>
          </form>
        )}
      </section>
      </div>
    </div>
  );
}


