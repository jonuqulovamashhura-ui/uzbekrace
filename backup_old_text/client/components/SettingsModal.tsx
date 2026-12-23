import { useState } from 'react';
import { getState, setState, useStore } from '../state/store';
import { ACTION_LABELS, DEFAULT_BINDINGS, type BindAction, type CameraMode, type GraphicsPreset, type GraphicsOptions, type BackendPref } from '../state/settings';
import { PRESET_ORDER } from '../game/rendering/quality';
import { CAMERA_ORDER, CAMERA_LABEL } from '../game/cameras/cameraRig';
import { game } from '../game/Game';
import { keyLabel } from './format';

type Tab = 'graphics' | 'audio' | 'controls' | 'camera';
const PRESET_INFO: Record<GraphicsPreset, string> = {
  low: 'No shadows, FXAA, light crowds. Holds 30+ fps on integrated and older GPUs.',
  medium: 'Shadows, bloom, SMAA, speed blur and denser crowds. Aims for 60 fps on modern laptops.',
  high: 'Cascaded shadows, ambient occlusion, TAA, motion blur, light shafts. 60 fps on fast iGPUs and dedicated GPUs.',
  ultra: 'Screen-space reflections, 4K shadow maps, larger crowds, longest view distance. Dedicated GPUs.',
  cinematic: 'Full-resolution reflections and AO, depth of field, maximum crowds. For screenshots and replays.',
};

type Opt<K extends keyof GraphicsOptions> = { key: K; label: string; values: [GraphicsOptions[K], string][] };
const LEVELS: [GraphicsOptions['shadows'], string][] = [[undefined, 'Preset'], ['off', 'Off'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['ultra', 'Ultra']];
const ADVANCED: Opt<keyof GraphicsOptions>[] = [
  { key: 'renderScale', label: 'Resolution scale', values: [[undefined, 'Preset'], [0.67, '67%'], [0.85, '85%'], [1, '100%'], [1.5, '150%'], [2, '200%']] },
  { key: 'textures', label: 'Textures', values: [[undefined, 'Preset'], ['low', 'Low'], ['high', 'High']] },
  { key: 'shadows', label: 'Shadows', values: LEVELS },
  { key: 'reflections', label: 'Reflections (SSR)', values: [[undefined, 'Preset'], ['off', 'Off'], ['high', 'Half-res'], ['ultra', 'Full-res']] },
  { key: 'aa', label: 'Anti-aliasing', values: [[undefined, 'Preset'], ['off', 'Off'], ['fxaa', 'FXAA'], ['smaa', 'SMAA'], ['taa', 'TAA']] },
  { key: 'ao', label: 'Ambient occlusion', values: [[undefined, 'Preset'], ['off', 'Off'], ['medium', 'Half-res'], ['high', '2/3-res'], ['ultra', 'Full-res']] },
  { key: 'motionBlur', label: 'Motion blur', values: [[undefined, 'Preset'], ['off', 'Off'], ['speed', 'Speed'], ['velocity', 'Per-object']] },
  { key: 'volumetric', label: 'Volumetric light', values: [[undefined, 'Preset'], [false, 'Off'], [true, 'On']] },
  { key: 'dof', label: 'Depth of field', values: [[undefined, 'Preset'], [false, 'Off'], [true, 'On']] },
  { key: 'weather', label: 'Weather effects', values: [[undefined, 'Preset'], ['low', 'Low'], ['high', 'High']] },
  { key: 'vegetation', label: 'Vegetation density', values: [[undefined, 'Preset'], [0.6, 'Low'], [1, 'Normal'], [1.4, 'High']] },
  { key: 'pedestrians', label: 'Pedestrian density', values: [[undefined, 'Preset'], [0, 'Off'], [0.3, 'Low'], [0.6, 'Medium'], [1, 'High'], [1.5, 'Very high']] },
  { key: 'characters', label: 'Character quality', values: [[undefined, 'Preset'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High']] },
  { key: 'viewDistance', label: 'View distance', values: [[undefined, 'Preset'], [0.6, 'Short'], [1, 'Normal'], [1.4, 'Far']] },
] as Opt<keyof GraphicsOptions>[];

export function SettingsModal() {
  const s = useStore((st) => st.settings);
  const [tab, setTab] = useState<Tab>('graphics');
  const [waiting, setWaiting] = useState<BindAction | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const setOpt = (k: keyof GraphicsOptions, v: unknown) => {
    const o = { ...s.graphicsOptions } as Record<string, unknown>;
    if (v === undefined) delete o[k]; else o[k] = v;
    put({ graphicsOptions: o as GraphicsOptions });
  };
  const put = (patch: Partial<typeof s>) => setState({ settings: { ...s, ...patch } });

  const rebind = (a: BindAction) => {
    setWaiting(a);
    game.input.capture = (code) => {
      setWaiting(null);
      if (code === 'Escape' && a !== 'menu') return;
      const cur = getState().settings;
      const bindings = { ...cur.bindings };
      // A key can only do one thing: take it away from other actions.
      for (const k of Object.keys(bindings) as BindAction[]) if (k !== a) bindings[k] = bindings[k].filter((c) => c !== code);
      bindings[a] = [code, ...bindings[a].filter((c) => c !== code)].slice(0, 2);
      setState({ settings: { ...cur, bindings } });
    };
  };

  return (
    <div className="modal-back" onClick={() => setState({ settingsOpen: false })}>
      <div className="modal panel" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Settings">
        <div className="modal-head">
          <h2>Settings</h2>
          <button className="icon-btn" onClick={() => setState({ settingsOpen: false })} aria-label="Close">✕</button>
        </div>
        <div className="tabs">
          {(['graphics', 'audio', 'controls', 'camera'] as Tab[]).map((t) => <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t[0].toUpperCase() + t.slice(1)}</button>)}
        </div>
        <div className="modal-body">
          {tab === 'graphics' && (
            <>
              <div className="preset-grid">
                {PRESET_ORDER.map((p) => (
                  <button key={p} className={`preset ${s.graphics === p ? 'on' : ''}`} onClick={() => put({ graphics: p, graphicsChosen: true })} data-testid={`preset-${p}`}>
                    <b>{p[0].toUpperCase() + p.slice(1)}</b><small>{PRESET_INFO[p]}</small>
                  </button>
                ))}
              </div>
              <label className="toggle"><input type="checkbox" checked={s.cityLife} onChange={(e) => put({ cityLife: e.target.checked })} data-testid="city-life" /> City life (pedestrians on the pavements)</label>
              <label className="toggle"><input type="checkbox" checked={s.dynamicResolution} onChange={(e) => put({ dynamicResolution: e.target.checked })} data-testid="dynamic-res" /> Dynamic resolution (lower the render scale to hold 60 fps)</label>
              <label className="toggle"><input type="checkbox" checked={s.showFps} onChange={(e) => put({ showFps: e.target.checked })} /> Show performance overlay (F3)</label>
              <div className="seg-row">
                <span>Frame-rate limit</span>
                <div className="seg">
                  {[[0, 'Display'], [30, '30'], [60, '60'], [120, '120']].map(([v, l]) => <button key={v} className={s.fpsLimit === v ? 'on' : ''} onClick={() => put({ fpsLimit: v as number })} data-testid={`fps-${v}`}>{l}</button>)}
                </div>
              </div>
              <div className="seg-row">
                <span>Renderer</span>
                <div className="seg">
                  {([['auto', 'Auto'], ['webgpu', 'WebGPU'], ['webgl', 'WebGL 2']] as [BackendPref, string][]).map(([v, l]) => <button key={v} className={s.backend === v ? 'on' : ''} onClick={() => put({ backend: v })} data-testid={`backend-${v}`}>{l}</button>)}
                </div>
              </div>
              {s.backend !== (game.renderer?.activeBackend === 'webgpu' ? 'webgpu' : 'webgl') && s.backend !== 'auto' && <p className="hint">The renderer changes when the page reloads. Now running: {game.renderer?.activeBackend === 'webgpu' ? 'WebGPU' : 'WebGL 2'}.</p>}
              <button className="btn ghost" onClick={() => setAdvanced(!advanced)} data-testid="advanced-graphics">{advanced ? 'Hide advanced options' : 'Advanced options'}</button>
              {advanced && (
                <div className="advanced">
                  {ADVANCED.map((o) => (
                    <label key={o.key} className="slider">
                      <span>{o.label}</span>
                      <select value={String(o.values.findIndex(([v]) => v === s.graphicsOptions[o.key]))} onChange={(e) => setOpt(o.key, o.values[Number(e.target.value)][0])} data-testid={`opt-${o.key}`}>
                        {o.values.map(([, l], i) => <option key={l} value={i}>{l}</option>)}
                      </select>
                    </label>
                  ))}
                  <button className="btn ghost" onClick={() => put({ graphicsOptions: {} })}>Reset to preset</button>
                </div>
              )}
            </>
          )}
          {tab === 'audio' && (
            <div className="sliders">
              <label className="toggle"><input type="checkbox" checked={s.muted} onChange={(e) => put({ muted: e.target.checked })} data-testid="mute" /> Mute all sound</label>
              {(['master', 'engine', 'environment', 'music', 'sfx'] as const).map((k) => (
                <label key={k} className="slider">
                  <span>{k === 'sfx' ? 'Effects' : k[0].toUpperCase() + k.slice(1)}</span>
                  <input type="range" min={0} max={1} step={0.05} value={s.volumes[k]} onChange={(e) => put({ volumes: { ...s.volumes, [k]: Number(e.target.value) } })} />
                  <b>{Math.round(s.volumes[k] * 100)}%</b>
                </label>
              ))}
            </div>
          )}
          {tab === 'controls' && (
            <>
              <div className="seg-row">
                <span>Gearbox</span>
                <div className="seg">
                  <button className={s.transmission === 'auto' ? 'on' : ''} onClick={() => put({ transmission: 'auto' })} data-testid="gearbox-auto">Automatic</button>
                  <button className={s.transmission === 'manual' ? 'on' : ''} onClick={() => put({ transmission: 'manual' })} data-testid="gearbox-manual">Manual</button>
                </div>
              </div>
              <p className="hint">{s.transmission === 'auto'
                ? 'Shifts for you. Hold brake at a standstill to reverse.'
                : `Shift with ${keyLabel(s.bindings.shiftUp[0] ?? 'KeyE')} / ${keyLabel(s.bindings.shiftDown[0] ?? 'KeyQ')} (RB / LB on a pad). Shift down from 1st at a standstill for reverse. Downshifts that would over-rev are refused.`}</p>
              <div className="keys-grid">
                {(Object.keys(ACTION_LABELS) as BindAction[]).map((a) => (
                  <div key={a} className="key-row">
                    <span>{ACTION_LABELS[a]}</span>
                    <button className={`rebind ${waiting === a ? 'waiting' : ''}`} onClick={() => rebind(a)}>
                      {waiting === a ? 'Press a key…' : s.bindings[a].map((k) => <kbd key={k}>{keyLabel(k)}</kbd>)}
                    </button>
                  </div>
                ))}
              </div>
              <button className="btn ghost" onClick={() => put({ bindings: structuredClone(DEFAULT_BINDINGS) })}>Restore default keys</button>
            </>
          )}
          {tab === 'camera' && (
            <>
              <div className="preset-grid">
                {CAMERA_ORDER.map((c: CameraMode) => (
                  <button key={c} className={`preset ${s.camera === c ? 'on' : ''}`} onClick={() => { put({ camera: c }); game.setCamera(c); }}>
                    <b>{CAMERA_LABEL[c]}</b>
                  </button>
                ))}
              </div>
              <div className="sliders">
                {([['distance', 'Chase distance', 0.7, 1.6], ['follow', 'Follow speed', 0.4, 2], ['shake', 'Camera shake', 0, 1.5], ['fov', 'Speed zoom', 0, 1.5]] as const).map(([k, label, min, max]) => (
                  <label key={k} className="slider">
                    <span>{label}</span>
                    <input type="range" min={min} max={max} step={0.05} value={s.cameraFeel[k]} onChange={(e) => put({ cameraFeel: { ...s.cameraFeel, [k]: Number(e.target.value) } })} data-testid={`cam-${k}`} />
                    <b>{Math.round(s.cameraFeel[k] * 100)}%</b>
                  </label>
                ))}
              </div>
              <label className="toggle"><input type="checkbox" checked={s.mirror} onChange={(e) => put({ mirror: e.target.checked })} data-testid="mirror" /> Rear-view mirror (top of the screen, chase and in-car views)</label>
              <button className="btn ghost" onClick={() => put({ cameraFeel: { distance: 1, follow: 1, shake: 1, fov: 1 } })}>Reset camera</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
