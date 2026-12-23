import { useEffect, useRef } from 'react';
import { game } from '../game/Game';
import { getState } from '../state/store';
import { NET } from '../../shared/configuration/game';

// Developer performance overlay (F3 or the backquote key). Every value says
// how it was obtained: [m] measured, [e] estimated, [n/a] not measurable in this browser.

const M = '[m]', E = '[e]', NA = '[n/a]';

export function DebugOverlay() {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const id = setInterval(() => {
      const m = game.metrics, p = m.perf;
      const st = getState();
      if (!ref.current) return;
      const gov = p.governor;
      ref.current.textContent = [
        `backend     ${p.backend}`,
        `preset      ${st.settings.graphics} · res ${Math.round(m.renderScale * 100)}%`,
        `FPS         ${m.fps} ${M}`,
        `frame       p50 ${p.p50} · p95 ${p.p95} · p99 ${p.p99} ms ${M}`,
        `CPU         ${m.frameMs} ms (update + submit) ${M}`,
        // WebGL timer queries in three.js cover only part of the frame's passes: shown as an estimate.
        `GPU         ${p.gpuMs < 0 ? `— ${NA} (no timestamp queries)` : p.backend === 'WebGPU' ? `${p.gpuMs} ms ${M}` : `${p.gpuMs} ms ${E} (partial timer)`}`,
        `draw calls  ${m.calls} · compute ${p.computeCalls} ${M}`,
        `triangles   ${(m.triangles / 1000).toFixed(0)}k ${M}`,
        `textures    ${p.textures} · ${p.textureMB} MB ${E}`,
        `buffers     ${p.bufferMB} MB · programs ${p.programs} ${E}`,
        `pedestrians ${p.peds.visible} visible / ${p.peds.agents} sim · ${p.peds.near} skinned · ${p.peds.thinks} thinks ${M}`,
        `traffic     ${p.traffic} NPC cars ${M}`,
        `particles   ${p.particles} ${E}`,
        `governor    ${gov.on ? `scale ${gov.scale} · crowd ${gov.crowd} · shed ${gov.shed} · ${gov.changes} changes` : 'off'}`,
        `latency     ${m.rtt} ms RTT ${M}`,
        `snapshots   ${m.snapshotsPerSec}/s (server ${NET.SNAPSHOT_HZ}/s) · ${m.kbpsIn} kbit/s ${M}`,
        `server sim  ${NET.SIM_HZ} Hz · tick ${m.serverTick} · interp ${m.renderDelayMs} ms`,
        `prediction  ${m.pendingInputs} pending · ${m.corrections} corrections (last ${m.lastCorrection} m)`,
        `cars        ${m.cars} · players ${st.room?.players.length ?? 0}`,
        `[m] measured  [e] estimated  [n/a] unavailable`,
      ].join('\n');
    }, 250);
    return () => clearInterval(id);
  }, []);
  return <pre className="debug" ref={ref} />;
}
