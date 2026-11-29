# Furniture models

v1 ships **no model files**. The 3D view builds every piece of furniture
procedurally from boxes, cylinders and spheres (`js/model3d.js`) — a clean
Sims-like look that works with zero downloads.

## Adding real models

Drop a GLB file named after its catalog type id into this folder, e.g.
`sofa.glb`, `bed.glb`, `plant.glb` (type ids are listed in
`js/catalog.js`). A future version of `js/model3d.js` will prefer a
matching GLB over the procedural builder.

## Where models come from

Use openly licensed libraries only. Good sources:

- [Kenney](https://kenney.nl/assets) — CC0, no attribution required.
  Furniture packs such as "Furniture Kit" are the recommended default.
- [Quaternius](https://quaternius.com/) — CC0.
- [Poly Pizza](https://poly.pizza/) — CC0, programmatic search.

Record the source pack and its license here when you add models. Do not
commit models with unknown, non-commercial, or attribution-unclear
licenses — this repo is public.
