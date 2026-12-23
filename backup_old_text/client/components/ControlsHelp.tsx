import { useStore } from '../state/store';
import { ACTION_LABELS, type BindAction } from '../state/settings';
import { keyLabel } from './format';

export function ControlsHelp() {
  const bindings = useStore((s) => s.settings.bindings);
  return (
    <div className="controls-help">
      <h2>Controls</h2>
      <div className="keys-grid">
        {(Object.keys(ACTION_LABELS) as BindAction[]).map((a) => (
          <div key={a} className="key-row">
            <span>{ACTION_LABELS[a]}</span>
            <span className="keys">{bindings[a].map((k) => <kbd key={k}>{keyLabel(k)}</kbd>)}</span>
          </div>
        ))}
      </div>
      <h3>Gamepad</h3>
      <p className="muted small">Left stick steer · RT accelerate · LT brake/reverse · A handbrake · B nitrous (RB too with the automatic) · RB/LB shift up/down with the manual gearbox · Y camera · Back reset · Start menu · D-pad up lights, down map.</p>
      <h3>Gearbox</h3>
      <p className="muted small">Automatic shifts for you: hold brake at a standstill to reverse. Manual: shift up and down yourself; shift down from 1st at a standstill for reverse. Switch in Settings → Controls or on the main menu.</p>
      <h3>Touch</h3>
      <p className="muted small">Hold your phone in landscape. Steering buttons on the left, pedals on the right. Keys can be changed in Settings → Controls.</p>
    </div>
  );
}
