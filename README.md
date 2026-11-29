# Homemaker

A Sims-like floorplan app for the home — build the walls, furnish the rooms, and control your house from the plan.

Sims 4 Build Mode for feel, real-house precision for the numbers: metres stored internally, live wall lengths, typed exact lengths, metric/imperial toggle.

## Modes

- **View mode (default)** — the finished plan, clean and interactive. A 3D dollhouse view (orbit, zoom, low-walls toggle) and a 2D plan. Tap a device on the plan — a speaker, a light — to control it in Home Assistant.
- **Edit mode — Floorplan** — grid-based structure editor. Draw walls with a pencil (free angle, hold Shift for 45° steps, chains from the last point), rooms, doors, windows, stairs, multiple floors.
- **Edit mode — Appliances** — add furniture, plants, electronics and decor from a catalog, move, rotate, resize and duplicate them. The floorplan is locked while furnishing.

Editor details: Alt + drag with Select pans; arrow keys nudge 5 cm with no grid snap; Shift-click and marquee select several things at once; doors show a dotted line for both the closed leaf and the swing arc; undo/redo everywhere.

## The base file

One versioned JSON is the whole plan: `floors → rooms → openings → items`, in metres, with stable string ids and human names. Rooms map to Home Assistant areas, items to HA entities (`area_id` / `entity_id`). The same file is what the app edits, what the HA card uses, and what an LLM edits through typed tools.

- Default plan: `data/apartment.json` — a demo two-story house.
- Your edits save to the browser (localStorage); Import/Export moves the file around.

## Run it standalone

No build step — static files only. Serve the folder and open it:

```sh
python3 -m http.server 8080
# open http://localhost:8080
```

Three.js is vendored in `vendor/three.min.js` (r149, MIT), so the app works offline.

## Use it in Home Assistant

The same code runs inside Home Assistant as a Lovelace card. The card wrapper (a thin custom card that hands the app the `hass` object via `Homemaker.connect(hass)`) is the next step — it is not in this build. Standalone, the app shows "HA: not connected" and device taps explain that instead of failing.

No URL or token is ever stored in the app or the repo.

## Files

| File | What it is |
| --- | --- |
| `index.html` | App shell: top bar, view bar, rail, floating panel, stage, inspector, status bar |
| `style.css` | Layout and light theme |
| `js/app.js` | State, 2D editor, UI wiring, undo/redo, import/export |
| `js/geom.js` | Pure geometry helpers (wall splitting, hit testing, formatting) |
| `js/catalog.js` | Furniture catalog: categories, types, footprints, colours |
| `js/model3d.js` | Procedural 3D models (boxes/cylinders, Sims-like look) |
| `js/view3d.js` | Three.js dollhouse view with custom orbit controls |
| `js/ha.js` | Home Assistant connector (no URL/token stored) |
| `data/apartment.json` | Default plan (the base file) |
| `smoke-test.js` | Headless smoke test (jsdom, dev-only) |
| `models/` | Real GLB models go here — see `models/README.md` |
| `vendor/three.min.js` | Three.js r149 (MIT) |

## Development

```sh
npm install jsdom   # dev-only, for the smoke test
node smoke-test.js  # serves the folder, loads the app headlessly, checks the main flows
```

## Contributions welcome

This is a public repo and contributions are welcome — bug fixes, new catalog items, better models, HA card work, or docs. Open an issue or a pull request. Keep it clean and small: one focused change per PR, no secrets or personal data in any file.

## Contributors

- [LamaAni](https://github.com/LamaAni) — creator, design and direction
- Aida — built by Muse AI

## License

MIT — see [LICENSE](LICENSE). Free to use.
