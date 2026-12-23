import { useEffect, useState } from 'react';
import { VEHICLES } from '../../shared/vehicle-catalog/vehicles';

// Credits for third-party assets, read from the manifests the game ships with, so they follow the
// assets: whatever the importers list is credited here. CC BY models need this; CC0 sources get a
// thank-you all the same.
interface Source { kind?: string; licence?: string; attribution?: string; author?: string; name?: string; url?: string }
interface Line { what: string; text: string; url?: string }

async function load(): Promise<{ cars: Line[]; cc0: Line[] }> {
  const get = (u: string): Promise<Record<string, any>> => fetch(u, { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  const [vehicles, environment, props, surfaces, kit] = await Promise.all([...['vehicles', 'environment', 'props', 'surfaces'].map((m) => get(`/manifests/${m}.json`)), get('/kits/urban-facade.json')]);
  const cars: Line[] = [];
  for (const [id, e] of Object.entries((vehicles.vehicles ?? {}) as Record<string, { source?: Source }>)) {
    const s = e.source;
    if (s?.kind !== 'licensed' || !s.attribution) continue;
    const v = VEHICLES.find((x) => x.id === id);
    cars.push({ what: v ? `${v.brand} ${v.model}` : id, text: s.attribution, url: s.url });
  }
  const cc0: Line[] = [];
  const seen = new Set<string>();
  for (const group of [environment.environments, props.props, surfaces.surfaces] as Record<string, { source?: Source }>[]) {
    for (const e of Object.values(group ?? {})) {
      const s = e.source;
      if (!s?.name || seen.has(s.name)) continue;
      seen.add(s.name);
      cc0.push({ what: s.name, text: s.author ? `by ${s.author}` : '', url: s.url });
    }
  }
  // The district's facade kit has a manifest of its own; its name is the start of its attribution.
  const ks = kit.source as Source | undefined;
  if (ks?.attribution) cc0.push({ what: ks.attribution.split(',')[0], text: '', url: ks.url });
  return { cars, cc0 };
}

export function Credits() {
  const [data, setData] = useState<{ cars: Line[]; cc0: Line[] } | null>(null);
  useEffect(() => { load().then(setData); }, []);
  if (!data) return <p className="muted small">Loading credits…</p>;
  return (
    <div className="credits" data-testid="credits">
      <h3>Credits</h3>
      {data.cars.length > 0 && (
        <>
          <p className="muted small">Car bodies (Creative Commons Attribution 4.0):</p>
          <ul className="small">
            {data.cars.map((l) => <li key={l.what}><strong>{l.what}</strong>: {l.text}</li>)}
          </ul>
        </>
      )}
      {data.cc0.length > 0 && (
        <p className="muted small">
          Sky lighting, street props and ground photographs from Poly Haven (CC0):{' '}
          {data.cc0.map((l) => `${l.what}${l.text ? ` ${l.text}` : ''}`).join(', ')}.
        </p>
      )}
      <p className="muted small">Generated textures, sound effects and music: made for this project with Runware and ElevenLabs (Eleven Music).</p>
    </div>
  );
}
