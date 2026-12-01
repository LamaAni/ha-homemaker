#!/usr/bin/env python3
"""Regenerate models/manifest.json from the GLB files on disk.

The Homemaker loader (js/model3d.js) only ever fetches a GLB for a
(style, type) pair listed in the manifest, so a new set (or a new
file in an existing set) is invisible to the app until this runs.
Run from the repo root after adding or removing model files:

    python3 models/gen-manifest.py

Writes models/manifest.json: {"<style>": ["<type>", ...], ...}
with styles and types sorted, only styles that have files.
"""
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODELS = os.path.join(ROOT, 'models')

manifest = {}
for style in sorted(os.listdir(MODELS)):
    d = os.path.join(MODELS, style)
    if not os.path.isdir(d):
        continue
    types = sorted(f[:-4] for f in os.listdir(d) if f.endswith('.glb'))
    if types:
        manifest[style] = types

with open(os.path.join(MODELS, 'manifest.json'), 'w') as fh:
    json.dump(manifest, fh, indent=2)
    fh.write('\n')

print('wrote models/manifest.json: %s' % json.dumps(manifest))
