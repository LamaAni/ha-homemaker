# Furniture models

Homemaker shows a 3D model for every catalog type (`js/catalog.js`).
There are two ways a type gets its model, and the app prefers the
first when it exists:

1. **Real GLB file** — `models/<style>/<type>.glb`, e.g.
   `models/lowpoly/sofa.glb`. The plan stores only the type name
   (e.g. `sofa`) + position/size/height; `js/model3d.js` looks up
   name → style → file and loads it. Switching the style (the model
   set) re-runs the lookup, so the same sofa shows a different
   model's art. A GLB's own colours are its art — the style's
   palette transform is not applied to it.
2. **Procedural builder** — `js/model3d.js` (`BUILDERS`), built from
   boxes, capsules and spheres in code. This is the fallback and the
   only art for styles with no files.

## How loading works (`js/model3d.js`)

- `buildItemModel(type, w, h, color, styleId)` always returns a
  group **immediately**, with the procedural model as a placeholder.
- Before any GLB is fetched, the loader consults
  `models/manifest.json` (fetched once per page load), which lists
  per style the types that actually have a file. Only a listed
  (style, type) pair is ever fetched: a style with no files makes
  zero GLB requests, so the browser console stays clean — a fetch
  for a missing file logs a failed 404 request even when the JS
  catches it. HA device types (`media_player`, `sensor`, `light`,
  `switch`) are never fetched. If the manifest itself cannot be
  loaded, no GLB is fetched at all (procedural only).
- A listed file is fetched as an arraybuffer and parsed with the
  vendored `GLTFLoader` (`vendor/GLTFLoader.js`, three.js r149).
  Fetch + parse means the server's MIME type for `.glb` does not
  matter.
- When the GLB arrives it swaps into the **same group** (only the
  children are replaced), so the scene's position, rotation, scale
  and selection are untouched. The GLB is normalised to the
  placeholder's box — same footprint (`w` × `h`) and same natural
  height — so the scene's height scaling stays correct whether the
  swap happens before or after the scene measures the group.
- When the file is missing (404) or fails to parse, the placeholder
  simply stays and the failure is cached for the session (`GLB_CACHE`
  in `js/model3d.js`), so a missing file is never re-requested and
  the scene never breaks or goes empty.
- Kenney models are half-scale and face +Z (front toward +Z, same
  as the procedural builders); the loader centres each model on its
  footprint and grounds it at y = 0, so the source scale and origin
  do not matter. Kenney files use `KHR_materials_unlit`; the loader
  converts those to lit standard materials (same colour) so the
  models shade like the rest of the scene.

## Sets with real files

| Style (model set) | Real files | Source |
| --- | --- | --- |
| `lowpoly` | 37 types (see mapping below) | Kenney Furniture Kit 2.0, CC0 |
| all other 13 styles | none — procedural only | — |

## Adding a new set

1. Create `models/<style>/` (the style id must already exist in
   `js/model3d.js` `STYLES` — do not rename style ids).
2. Drop one GLB per catalog type, named `<type>.glb` (type ids are
   in `js/catalog.js`). Any type without a file keeps its procedural
   builder.
3. Regenerate `models/manifest.json` from the files on disk — the
   loader only fetches pairs the manifest lists, so a file not in
   the manifest is never requested:
   `python3 models/gen-manifest.py`
3. Record the source pack and its license in a `LICENSE.txt` next to
   the files, as `models/lowpoly/LICENSE.txt` does.

## Low-poly set: catalog type → Kenney file

Kenney Furniture Kit 2.0 (140 models, CC0). Several catalog types
share one Kenney file (e.g. `loveseat` reuses the sofa, scaled to
its smaller footprint by the loader). Types with no sensible match
stay procedural: `wardrobe`, `chest`, `printer`, `artwork`,
`dog_bed`, `cat_tree`. HA device types (`media_player`, `sensor`,
`light`, `switch`) are not furniture and stay procedural.

| Catalog type | Kenney file |
| --- | --- |
| sofa, loveseat | loungesofa.glb |
| armchair | loungechair.glb |
| chair | chairrounded.glb |
| bench | bench.glb |
| stool | stoolbar.glb |
| table | table.glb |
| coffee_table | tablecoffee.glb |
| side_table | sidetable.glb |
| desk | desk.glb |
| console_table | sidetabledrawers.glb |
| bed | beddouble.glb |
| bed_single | bedsingle.glb |
| nightstand | cabinetbed.glb |
| dresser | cabinetbeddrawer.glb |
| bookshelf | bookcaseopen.glb |
| cabinet, counter | kitchencabinet.glb |
| stove | kitchenstove.glb |
| fridge | kitchenfridge.glb |
| sink | kitchensink.glb |
| island | kitchenbar.glb |
| bathtub | bathtub.glb |
| toilet | toilet.glb |
| vanity | bathroomsink.glb |
| floor_lamp | lamproundfloor.glb |
| table_lamp | lamproundtable.glb |
| pendant | lampsquareceiling.glb |
| plant, floor_plant | pottedplant.glb |
| hanging_plant | plantsmall1.glb |
| tv | televisionmodern.glb |
| tv_console | cabinettelevision.glb |
| speaker | speaker.glb |
| rug | rugrectangle.glb |
| mirror | bathroommirror.glb |
| laundry | washer.glb |

## Where models come from

Use openly licensed libraries only. Good sources:

- [Kenney](https://kenney.nl/assets) — CC0, no attribution required.
  Furniture packs such as "Furniture Kit" are the recommended default.
- [Quaternius](https://quaternius.com/) — CC0.
- [Poly Pizza](https://poly.pizza/) — CC0, programmatic search.

Record the source pack and its license here when you add models. Do not
commit models with unknown, non-commercial, or attribution-unclear
licenses — this repo is public.
