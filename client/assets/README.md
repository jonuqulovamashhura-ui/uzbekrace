# UZBEK RACE assets

Everything in this folder is served as-is at the site root (it is Vite's `publicDir`).

UZBEK RACE draws its cars, city, garage, effects and sounds in code, so the game is complete with
this folder almost empty. Files here are optional upgrades that are layered over the procedural
versions when present.

| Folder | Holds |
| --- | --- |
| `vehicles/` | Hand-authored vehicle files (none: car bodies are lofted in `client/game/vehicles`) |
| `environment/` | Hand-authored city textures (none: see `client/game/world`) |
| `garage/` | Hand-authored garage files |
| `effects/` | Hand-authored particle and decal images |
| `audio/` | Hand-authored sound files |
| `ui/` | Icons and interface images (`favicon.svg` lives at the root) |
| `generated/` | Output of `npm run assets -- --run`, grouped by the same categories. Optimised, shippable files only |
| `manifests/` | `generated.json`: provenance of every generated file (source, model, prompt, parameters, cost, licence). `runtime.json`: the id → file list the game loads |

Originals from the generation services are kept outside this folder in `.cache/assets/`
(git-ignored) so they are never shipped or committed.

See `docs/ASSETS.md` for the generation workflow, budget and licensing notes.

