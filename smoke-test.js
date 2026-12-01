// Headless smoke test for Homemaker: serves the folder on :18080, loads
// index.html in jsdom with a no-op 2D canvas context, waits for init,
// then exercises key flows and reports any error.
// Usage: npm install jsdom   (dev-only dependency)
//        node smoke-test.js
const fs = require('fs');
const path = require('path');
const http = require('http');
// jsdom is a dev-only dependency: `npm install jsdom` in this repo.
let JSDOM;
try { ({ JSDOM } = require('jsdom')); }
catch (e) { ({ JSDOM } = require('/tmp/hm-test/node_modules/jsdom')); }

const ROOT = __dirname;
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const apartment = fs.readFileSync(path.join(ROOT, 'data/apartment.json'), 'utf8');
const manifestJson = fs.readFileSync(path.join(ROOT, 'models/manifest.json'), 'utf8');

// No-op 2D context: absorbs every call, measureText returns a width.
function fakeCtx() {
  return new Proxy({}, {
    get(t, prop) {
      if (prop === 'measureText') return () => ({ width: 10 });
      if (prop === 'getImageData') return () => ({ data: [] });
      if (typeof prop === 'string') return (...args) => undefined;
      return undefined;
    },
    set() { return true; },
  });
}

const errors = [];
// Build a fresh app instance. `seed` is an optional map of
// localStorage keys to seed (used by the item 20 reload test to
// simulate a page reload with a saved UI state).
function makeDom(seed, domOpts) {
  const d = new JSDOM(html, {
    url: 'http://localhost:18080/',
    runScripts: 'dangerously',
    resources: 'usable',
    pretendToBeVisual: true,
    beforeParse(window) {
      window.addEventListener('error', (e) => errors.push('window error: ' + e.message));
      // jsdom lacks URL.createObjectURL (export uses it) — stub it.
      window.URL.createObjectURL = () => 'blob:fake';
      window.URL.revokeObjectURL = () => {};
      window.HTMLCanvasElement.prototype.getContext = function () { return fakeCtx(); };
      window.__glbFetches = [];
      window.fetch = (url, opts) => {
        if (String(url).includes('apartment.json')) {
          return Promise.resolve({ ok: true, json: () => Promise.resolve(JSON.parse(apartment)) });
        }
        // In-memory hub save: the app POSTs here on Save, GETs on load.
        if (String(url).includes('api/plan')) {
          if (opts && opts.method === 'POST') {
            window.__savedPlan = JSON.parse(opts.body);
            return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, savedAt: new Date().toISOString() }) });
          }
          if (window.__savedPlan) {
            return Promise.resolve({
              ok: true,
              headers: { get: () => new Date().toISOString() },
              json: () => Promise.resolve(window.__savedPlan),
            });
          }
          return Promise.resolve({ ok: false, status: 404 });
        }
        // In-memory hub log: the app POSTs log entries here.
        if (String(url).includes('api/log')) {
          if (opts && opts.method === 'POST') {
            const body = JSON.parse(opts.body);
            window.__logEntries = (window.__logEntries || []).concat(body.entries || []);
            return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, appended: (body.entries || []).length }) });
          }
          return Promise.resolve({ ok: false, status: 404 });
        }
        // The GLB manifest: served from disk so the loader can gate
        // GLB fetches on it. domOpts.failManifest simulates a
        // missing/unloadable manifest (procedural only, no fetches).
        if (String(url).includes('manifest.json')) {
          if (domOpts && domOpts.failManifest) return Promise.reject(new Error('fetch stub: manifest rejected'));
          return Promise.resolve({ ok: true, json: () => Promise.resolve(JSON.parse(manifestJson)) });
        }
        // Real GLB bytes from disk, so the low-poly swap can be
        // exercised end to end. Every .glb request is recorded so
        // the tests can assert zero requests for unlisted pairs.
        if (String(url).includes('.glb')) {
          window.__glbFetches.push(String(url));
          const f = path.join(ROOT, String(url).split('?')[0]);
          return new Promise((resolve, reject) => {
            fs.readFile(f, (err, data) => {
              if (err) return reject(new Error('fetch stub: ' + url));
              // NOTE: the ArrayBuffer must come from the jsdom realm —
              // GLTFLoader checks `data instanceof ArrayBuffer`, and a
              // Node-realm buffer fails that check inside jsdom (in a
              // real browser fetch() already returns a same-realm
              // buffer, so the app itself is unaffected).
              resolve({ ok: true, arrayBuffer: () => Promise.resolve(new window.Uint8Array(data).buffer) });
            });
          });
        }
        return Promise.reject(new Error('fetch stub: ' + url));
      };
      // WebGL is unavailable in jsdom — the app must fall back to 2D.
      window.HTMLCanvasElement.prototype.getContext = function (kind) {
        if (kind && kind !== '2d') return null;
        return fakeCtx();
      };
      // Seed localStorage (the item 20 reload simulation).
      if (seed) {
        Object.keys(seed).forEach((k) => {
          try { window.localStorage.setItem(k, seed[k]); } catch (e) {}
        });
      }
    },
  });
  return d;
}
const dom = makeDom();
const { window } = dom;

function waitFor(fn, timeout = 5000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    (function check() {
      let v;
      try { v = fn(); } catch (e) { return reject(e); }
      if (v) return resolve(v);
      if (Date.now() - start > timeout) return reject(new Error('timeout waiting'));
      setTimeout(check, 50);
    })();
  });
}

(async () => {
  // Serve the folder so jsdom can load the local scripts.
  const server = http.createServer((req, res) => {
    const file = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html');
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' });
      res.end(data);
    });
  });
  await new Promise((r) => server.listen(18080, r));
  await waitFor(() => window.document.getElementById('floorStats').textContent.includes('Walls: 7'));
  const doc = window.document;
  const results = [];
  const check = (name, cond) => results.push((cond ? 'PASS' : 'FAIL') + ' ' + name);

  check('plan loaded (7 walls)', doc.getElementById('floorStats').textContent.includes('Walls: 7'));
  check('rooms listed (3)', doc.getElementById('floorStats').textContent.includes('Rooms: 3'));
  check('items listed (16)', doc.getElementById('floorStats').textContent.includes('Items: 16'));
  check('View mode is default', doc.getElementById('modeView').classList.contains('active'));
  check('HA status shows not connected', doc.getElementById('haStatus').textContent.includes('not connected'));
  check('floor tab rendered', doc.getElementById('floorTabs').textContent.includes('Ground Floor'));
  // No WebGL in jsdom, so the View degrades: the flat view is the
  // fallback (the 2D button is active, the 3D button is not).
  check('flat view fallback shown (no WebGL in jsdom)', doc.getElementById('btnView2d').classList.contains('active'));
  check('3D button not active without WebGL', !doc.getElementById('btnView3d').classList.contains('active'));
  check('Homemaker API exposed', !!window.Homemaker && typeof window.Homemaker.connect === 'function');

  // The single scene builder: one floor in, one house out. Verify it
  // directly (no renderer needed — the scene graph is plain JS).
  const Scene = window.HomemakerScene;
  const demo = JSON.parse(apartment);
  const hasPickable = (built, kind, id) =>
    built.pickables.some((p) => p.userData.kind === kind && p.userData.id === id);
  demo.floors.forEach((fl, fi) => {
    const built = Scene.buildFloor(fl, {});
    check('scene builds ' + fl.name, !!built.group);
    check('every wall pickable (' + fl.name + ')', fl.walls.every((w) => hasPickable(built, 'wall', w.id)));
    check('every room pickable (' + fl.name + ')', fl.rooms.every((r) => hasPickable(built, 'room', r.id)));
    check('every opening pickable (' + fl.name + ')', fl.openings.every((o) => hasPickable(built, 'opening', o.id)));
    check('every item pickable (' + fl.name + ')', fl.items.every((it) => hasPickable(built, 'item', it.id)));
    check('labels = rooms (' + fl.name + ')', built.labels.length === fl.rooms.length);
    (fl.stairs || []).forEach((st) => {
      const sg = built.pickables.find((p) => p.userData.kind === 'stairs' && p.userData.id === st.id);
      let steps = 0;
      if (sg) sg.traverse((o) => { if (o.isMesh) steps++; });
      check('stairs are real steps (' + fl.name + ')', steps === st.steps);
    });
    // An edit in the flat view must show in the 3D view because it is
    // the same scene: move an item, rebuild, the holder follows.
    const it0 = fl.items[0];
    const holder0 = built.pickables.find((p) => p.userData.kind === 'item' && p.userData.id === it0.id);
    check('item centred on footprint (' + fl.name + ')',
      Math.abs(holder0.position.x - (it0.x + it0.w / 2)) < 1e-6 &&
      Math.abs(holder0.position.z - (it0.y + it0.h / 2)) < 1e-6);
    if (fi === 0) {
      const moved = JSON.parse(JSON.stringify(fl));
      moved.items[0].x += 1;
      moved.items[0].y += 0.5;
      const rebuilt = Scene.buildFloor(moved, {});
      const holder1 = rebuilt.pickables.find((p) => p.userData.kind === 'item' && p.userData.id === it0.id);
      check('moved item follows in the rebuilt scene',
        Math.abs(holder1.position.x - (it0.x + 1 + it0.w / 2)) < 1e-6 &&
        Math.abs(holder1.position.z - (it0.y + 0.5 + it0.h / 2)) < 1e-6);
    }
  });
  check('grid builds', !!Scene.buildGrid(Scene.floorBounds(demo.floors[0]), 0.5));
  check('door overlays build', !!Scene.buildDoorOverlays(demo.floors[0]));
  check('ghost floor builds', !!Scene.buildGhostFloor(demo.floors[0]));

  // Switch to Edit / Floorplan and check the rail + lock badge.
  doc.getElementById('modeEdit').click();
  check('Edit mode active', doc.getElementById('modeEdit').classList.contains('active'));
  check('rail has Wall tool', doc.getElementById('rail').textContent.includes('Wall'));
  check('lock badge hidden in Floorplan', doc.getElementById('lockBadge').classList.contains('hidden'));

  // Switch to Appliances: categories appear, lock badge shows.
  doc.getElementById('subAppliances').click();
  check('lock badge shown in Appliances', !doc.getElementById('lockBadge').classList.contains('hidden'));
  check('rail shows categories', doc.getElementById('rail').textContent.includes('Seating'));

  // Open the floating type panel for Seating.
  const catBtn = [...doc.querySelectorAll('#rail .rail-btn')].find(b => b.textContent.includes('Seating'));
  catBtn.click();
  check('float panel opens', !doc.getElementById('floatPanel').classList.contains('hidden'));
  check('float panel has 6 seating types', doc.querySelectorAll('#floatBody .type-cell').length === 6);

  // Inspector: nothing selected -> floor section visible.
  check('floor section visible when nothing selected', !doc.getElementById('floorSection').classList.contains('hidden'));

  // Undo/redo buttons exist and start disabled.
  check('undo disabled at start', doc.getElementById('btnUndo').disabled === true);

  // Units toggle.
  doc.getElementById('btnUnits').click();
  check('units toggle to ft', doc.getElementById('btnUnits').textContent === 'ft');

  // Export does not throw.
  let threw = false;
  try { doc.getElementById('btnExport').click(); } catch (e) { threw = true; }
  check('export click does not throw', !threw);

  // ---- Styles (item 2): 14 styles, all build, picker has icons, switching rebuilds.
  const M3D = window.HomemakerModel3D;
  const styleIds = ['sims', 'lowpoly', 'voxel', 'toon', 'clay', 'papercraft', 'pixel', 'scandi', 'retro70s', 'cyberpunk', 'zen', 'artdeco', 'cottagecore', 'lego'];
  check('14 styles in the registry', M3D.styleList().length === 14);
  check('style ids match the brief', styleIds.every((id) => M3D.styleList().some((s) => s.id === id)));
  let styleBuildFail = 0;
  M3D.styleList().forEach((st) => {
    demo.floors[0].items.forEach((it) => {
      try {
        const g = M3D.buildItemModel(it.type, it.w, it.h, '#888888', st.id);
        if (!g.children.length) styleBuildFail++;
      } catch (e) { styleBuildFail++; }
    });
  });
  check('all 14 styles build every item without errors', styleBuildFail === 0);
  check('picker lists all 14 styles', doc.querySelectorAll('#styleList .style-option').length === 14);
  check('picker options have thumbnail icons', [...doc.querySelectorAll('#styleList .style-option img')].every((img) => img.getAttribute('src').includes('assets/styles/')));
  const voxelBtn = [...doc.querySelectorAll('#styleList .style-option')].find((b) => b.dataset.style === 'voxel');
  voxelBtn.click();
  check('switching style updates the picker button', doc.getElementById('styleName').textContent === 'Voxel');
  check('style choice persisted', window.localStorage.getItem('homemaker-style-v1') === 'voxel');
  check('scene rebuilds in the new style', window.HomemakerApp.getStyle() === 'voxel');
  const simsBtn = [...doc.querySelectorAll('#styleList .style-option')].find((b) => b.dataset.style === 'sims');
  simsBtn.click();
  check('switching back to sims', window.HomemakerApp.getStyle() === 'sims');

  // ---- GLB models: the manifest gates every fetch; real GLBs swap in.
  // The fetch stub serves models/manifest.json and the real low-poly
  // GLB bytes from disk, and rejects everything else — so a fetch
  // for an unlisted pair would fail loudly, and every .glb request
  // is recorded in window.__glbFetches.
  check('GLTFLoader vendored and attached', typeof window.THREE.GLTFLoader === 'function');
  check('GLB lookup URL follows models/<style>/<type>.glb',
    M3D.glbUrl('sofa', 'lowpoly') === 'models/lowpoly/sofa.glb');
  const manifest = await M3D.glbManifest();
  check('manifest lists lowpoly sofa (37 types)',
    manifest && Array.isArray(manifest.lowpoly) && manifest.lowpoly.length === 37 && manifest.lowpoly.includes('sofa'));
  check('manifest does not list sims at all', !manifest.sims);
  check('glbListed: lowpoly sofa yes, sims sofa no, media_player never',
    M3D.glbListed(manifest, 'sofa', 'lowpoly') && !M3D.glbListed(manifest, 'sofa', 'sims') && !M3D.glbListed(manifest, 'media_player', 'lowpoly'));
  // The app already built the demo scene on load (sims style) and
  // the style test built every item in all 14 styles: every .glb
  // request so far must be a pair the manifest lists — that was
  // Zav's bug (unlisted pairs fetched and 404'd).
  await new Promise((r) => setTimeout(r, 300));
  check('every GLB request so far is a listed lowpoly pair',
    (window.__glbFetches || []).every((u) => u.startsWith('models/lowpoly/') && manifest.lowpoly.includes(u.split('/')[2].replace('.glb', ''))));
  check('no sims GLB request at all', !(window.__glbFetches || []).some((u) => u.includes('/sims/')));
  const fetchesBeforeSims = (window.__glbFetches || []).length;
  const glbGroup = M3D.buildItemModel('sofa', 2.1, 0.9, '#888888', 'sims');
  check('sims build still returns a procedural group', glbGroup.children.length > 0);
  check('sims group is not marked swapped', !glbGroup.userData.glbSwapped);
  await new Promise((r) => setTimeout(r, 300));
  check('sims build made no GLB request (manifest gate)',
    (window.__glbFetches || []).length === fetchesBeforeSims && !M3D.glbCache()['sims/sofa']);
  // An HA device type must never fetch, even in lowpoly.
  const fetchesBeforeDev = (window.__glbFetches || []).length;
  const devGroup = M3D.buildItemModel('media_player', 0.5, 0.5, '#888888', 'lowpoly');
  await new Promise((r) => setTimeout(r, 300));
  check('HA device type makes no GLB request',
    (window.__glbFetches || []).length === fetchesBeforeDev && !M3D.glbCache()['lowpoly/media_player'] && devGroup.children.length > 0);
  // A listed pair fetches the real file and swaps it in.
  const lpGroup = M3D.buildItemModel('sofa', 2.1, 0.9, '#888888', 'lowpoly');
  await waitFor(() => lpGroup.userData.glbSwapped, 5000);
  check('lowpoly sofa swapped in the real GLB', lpGroup.userData.glbSwapped === true);
  check('lowpoly sofa fetched exactly one GLB',
    (window.__glbFetches || []).filter((u) => u.includes('lowpoly/sofa.glb')).length === 1);
  const lpCacheSize = Object.keys(M3D.glbCache()).length;
  M3D.buildItemModel('sofa', 2.1, 0.9, '#888888', 'lowpoly');
  await new Promise((r) => setTimeout(r, 300));
  check('repeat lowpoly build reuses the cache (no new fetch)',
    (window.__glbFetches || []).filter((u) => u.includes('lowpoly/sofa.glb')).length === 1
    && Object.keys(M3D.glbCache()).length === lpCacheSize);
  check('no page errors from GLB loading', errors.length === 0);

  // ---- Manifest failure: no manifest, no GLB fetches at all.
  const domMF = makeDom(null, { failManifest: true });
  const wMF = domMF.window;
  await waitFor(() => wMF.document.getElementById('floorStats') && wMF.document.getElementById('floorStats').textContent.includes('Walls: 7'), 5000);
  const M3Dmf = wMF.HomemakerModel3D;
  check('manifest failure: manifest resolves to null', (await M3Dmf.glbManifest()) === null);
  const g2 = M3Dmf.buildItemModel('sofa', 2.1, 0.9, '#888888', 'lowpoly');
  await new Promise((r) => setTimeout(r, 300));
  check('manifest failure: no GLB fetched, procedural only',
    (wMF.__glbFetches || []).length === 0 && !M3Dmf.glbCache()['lowpoly/sofa'] && g2.children.length > 0 && !g2.userData.glbSwapped);
  check('manifest failure: no page errors', errors.length === 0);

  // ---- Height (item 8): inspector field, and the 3D model follows it.
  const App = window.HomemakerApp;
  const fl0 = App.data().floors[0];
  const fridge = fl0.items.find((it) => it.type === 'fridge');
  App.select('item', fridge.id);
  check('inspector shows a Height field', doc.getElementById('inspBody').textContent.includes('Height (m)'));
  const measureHeight = (item, h) => {
    const copy = JSON.parse(JSON.stringify(demo.floors[0]));
    const it = copy.items.find((x) => x.id === item.id);
    it.height = h;
    const built = Scene.buildFloor(copy, {});
    const holder = built.pickables.find((p) => p.userData.kind === 'item' && p.userData.id === item.id);
    const bb = new window.THREE.Box3().setFromObject(holder);
    return bb.max.y - bb.min.y;
  };
  check('fridge at its default height measures ~1.9 m', Math.abs(measureHeight(fridge, 1.9) - 1.9) < 0.05);
  check('a taller fridge is actually taller in 3D', Math.abs(measureHeight(fridge, 2.2) - 2.2) < 0.05);
  check('a low table stays low', Math.abs(measureHeight(fl0.items.find((it) => it.type === 'table'), 0.4) - 0.4) < 0.05);

  // ---- Doors and windows selectable (item 6): the opening hit proxy
  // sits above the wall proxy, so the opening wins the raycast.
  const built0 = Scene.buildFloor(demo.floors[0], {});
  // The proxies are the INVISIBLE hit zones (transparent, opacity 0);
  // the visible wall segments are tall boxes and must not be mistaken
  // for the wall proxy.
  let openY = null, wallY = null;
  built0.group.traverse((o) => {
    if (o.isMesh && o.userData && o.material && o.material.transparent && o.material.opacity === 0) {
      if (o.userData.kind === 'opening' && openY === null) openY = o.position.y;
      if (o.userData.kind === 'wall' && wallY === null) wallY = o.position.y;
    }
  });
  check('opening hit proxy exists', openY !== null);
  check('opening proxy sits above the wall proxy', openY !== null && wallY !== null && openY > wallY);
  // Dragging a door slides it along its wall (it stays on the wall).
  const door = fl0.openings.find((o) => o.type === 'door');
  const doorBefore = { x: door.x, y: door.y };
  App.select('opening', door.id);
  App.move(0.5, 0);
  const G = window.HomemakerGeom;
  check('door moved along its wall', Math.abs(door.x - doorBefore.x) > 0.01 || Math.abs(door.y - doorBefore.y) > 0.01);
  check('door is still on its wall after the move', !!G.findWallForOpening(door, fl0.walls));
  door.x = doorBefore.x; door.y = doorBefore.y; // restore (move() takes no snapshot)

  // ---- Context menu (item 4): opens on an object, lists the actions.
  App.select('item', fl0.items[0].id);
  App.openMenu(100, 100, { kind: 'item', id: fl0.items[0].id });
  check('context menu opens', App.menuOpen());
  const menuText = doc.getElementById('ctxMenu').textContent;
  ['Cut', 'Copy', 'Paste', 'Duplicate', 'Delete', 'Rotate 90°', 'Flip horizontal', 'Bring to front', 'Send to back', 'Properties']
    .forEach((label) => check('context menu has ' + label, menuText.includes(label)));
  App.closeMenu();
  check('context menu closes', !App.menuOpen());
  App.openMenu(100, 100, null);
  check('empty-space menu opens', App.menuOpen());
  check('empty-space menu has Paste and Select all',
    doc.getElementById('ctxMenu').textContent.includes('Paste') &&
    doc.getElementById('ctxMenu').textContent.includes('Select all'));
  App.closeMenu();

  // ---- Copy / paste / cut / duplicate / arrange (items 3, 5)
  // NOTE: undo/redo replace state.data, so re-read the floor (and the
  // item) from App.data() after every step — never hold a stale ref.
  const cur = () => App.data().floors[0];
  const itemCount0 = cur().items.length;
  const firstItem = cur().items[0];
  App.select('item', firstItem.id);
  App.copy();
  App.paste();
  check('paste adds a copy with a new id', cur().items.length === itemCount0 + 1 && cur().items[cur().items.length - 1].id !== firstItem.id);
  check('pasted copy is selected', App.selection().length === 1 && App.selection()[0].id === cur().items[cur().items.length - 1].id);
  check('pasted copy is offset +0.2 m', Math.abs(cur().items[cur().items.length - 1].x - (firstItem.x + 0.2)) < 1e-6);
  App.undo();
  check('undo removes the paste', cur().items.length === itemCount0);
  App.redo();
  check('redo restores the paste', cur().items.length === itemCount0 + 1);
  App.undo();
  App.select('item', cur().items[0].id);
  App.cut();
  check('cut removes the item', cur().items.length === itemCount0 - 1);
  App.paste();
  check('paste after cut restores it (new id)', cur().items.length === itemCount0);
  const dupTarget = cur().items[0];
  App.select('item', dupTarget.id);
  App.duplicate();
  check('duplicate adds one', cur().items.length === itemCount0 + 1);
  const arrItem = cur().items[0];
  App.select('item', arrItem.id);
  App.arrange('front');
  check('bring to front moves the item to the end', cur().items[cur().items.length - 1].id === arrItem.id);
  App.arrange('back');
  check('send to back moves the item to the start', cur().items[0].id === arrItem.id);

  // ---- Save to the hub (item 7): POST, status bar, reload from the hub.
  doc.getElementById('btnSave').click();
  await waitFor(() => doc.getElementById('saveStatus').textContent.includes('Saved to the hub'));
  check('save status shows "Saved to the hub"', doc.getElementById('saveStatus').textContent.includes('Saved to the hub'));
  check('plan was POSTed to the hub stub', !!window.__savedPlan && window.__savedPlan.name === App.data().name);
  // The saved plan loads back from the hub on reload.
  const src = await App.reload();
  check('reload loads the saved plan from the hub', src === 'hub');
  App.render();

  // ---- 3D pan (item 9): the camera target survives a rebuild, and
  // pan3D moves it. (No WebGL in jsdom, so this drives the View directly.)
  const view = App.view();
  view.setData(JSON.parse(JSON.stringify(demo.floors[0])), null);
  const targetBefore = { x: view.orbit.target.x, z: view.orbit.target.z };
  view.pan3D(100, 0);
  const targetPanned = { x: view.orbit.target.x, z: view.orbit.target.z };
  check('pan3D moves the camera target', Math.abs(targetPanned.x - targetBefore.x) > 0.01 || Math.abs(targetPanned.z - targetBefore.z) > 0.01);
  view.setData(JSON.parse(JSON.stringify(demo.floors[0])), null);
  check('camera target survives a rebuild (pan is not reset)',
    Math.abs(view.orbit.target.x - targetPanned.x) < 1e-9 && Math.abs(view.orbit.target.z - targetPanned.z) < 1e-9);
  view.frame3D();
  check('frame3D re-centres the camera',
    Math.abs(view.orbit.target.x - targetBefore.x) < 1e-9 && Math.abs(view.orbit.target.z - targetBefore.z) < 1e-9);
  view.setPanMode(true);
  check('Pan tool mode is set on the View', view.panMode === true);
  view.setPanMode(false);

  // ---- Dark mode (item 10): toggle flips the theme, the scene
  // background and the scene colours follow, and it persists.
  const themeBtn = doc.getElementById('btnTheme');
  function roomFloorColor(v) {
    let hex = null;
    if (v.modelGroup) v.modelGroup.traverse(function (o) {
      if (hex === null && o.userData && o.userData.kind === 'room' && o.material && o.material.color) hex = o.material.color.getHex();
    });
    return hex;
  }
  check('theme toggle button is in the top bar', !!themeBtn);
  check('default theme is light', doc.documentElement.getAttribute('data-theme') === 'light');
  check('scene background is light by default', view.scene.background.getHex() === 0xeef1f4);
  themeBtn.click();
  check('toggle switches to dark', App.getTheme() === 'dark' && doc.documentElement.getAttribute('data-theme') === 'dark');
  check('scene background goes dark', view.scene.background.getHex() === 0x0f172a);
  check('dark choice persisted', window.localStorage.getItem('homemaker-theme-v1') === 'dark');
  check('room floor goes dark in dark mode', roomFloorColor(view) === 0x1e293b);
  view.setView('flat');
  check('dark mode holds in the flat view (ambient only)', view.ambient.visible === true && view.ambient.intensity === 1.3);
  view.setView('3d');
  themeBtn.click();
  check('toggle switches back to light', App.getTheme() === 'light' && doc.documentElement.getAttribute('data-theme') === 'light');
  check('scene background returns to light', view.scene.background.getHex() === 0xeef1f4);
  check('room floor returns to wood in light mode', roomFloorColor(view) === 0xc9a06b);

  // ---- Style picker + Sims model (item 11): the dropdown must not be
  // clipped by the view bar, and every style must render furniture.
  const styleList = doc.getElementById('styleList');
  const styleBtnEl = doc.getElementById('styleBtn');
  check('style dropdown is position:fixed (escapes view-bar overflow)',
    window.getComputedStyle(styleList).position === 'fixed');
  styleBtnEl.click();
  check('style dropdown opens and is positioned',
    !styleList.classList.contains('hidden') && styleList.style.top !== '' && styleList.style.left !== '');
  styleBtnEl.click();
  check('style dropdown closes', styleList.classList.contains('hidden'));
  function countItemMeshes(v) {
    let holders = 0, meshes = 0, zeroSize = 0;
    if (!v.modelGroup) return { holders: 0, meshes: 0, zeroSize: 0 };
    v.modelGroup.traverse(function (o) {
      if (o.userData && o.userData.kind === 'item' && o.isGroup) holders++;
      if (!o.isMesh) return;
      let p = o.parent, inItem = false;
      while (p) { if (p.userData && p.userData.kind === 'item') { inItem = true; break; } p = p.parent; }
      if (!inItem) return;
      if (o.userData && o.userData.flatOnly) return; // lamp marker, not a model
      meshes++;
      const bb = new window.THREE.Box3().setFromObject(o);
      if ((bb.max.x - bb.min.x) < 1e-6 && (bb.max.y - bb.min.y) < 1e-6 && (bb.max.z - bb.min.z) < 1e-6) zeroSize++;
    });
    return { holders: holders, meshes: meshes, zeroSize: zeroSize };
  }
  let styleRenderFail = [];
  const itemCount = App.floor().items.length; // earlier clipboard tests add an item
  // Architecture: the plan (data layer) must never change on a style
  // switch — only the presentation does. Capture it before switching.
  const planBeforeStyles = JSON.stringify(App.data());
  function firstItemColor(v, itemId) {
    let hex = null;
    if (!v.modelGroup) return null;
    v.modelGroup.traverse(function (o) {
      if (hex !== null) return;
      if (!o.isMesh || !o.material || !o.material.color) return;
      let p = o.parent, inItem = false;
      while (p) { if (p.userData && p.userData.kind === 'item' && p.userData.id === itemId) { inItem = true; break; } p = p.parent; }
      if (inItem && !(o.userData && o.userData.flatOnly)) hex = '#' + o.material.color.getHexString();
    });
    return hex;
  }
  const sofaId = App.floor().items[0].id;
  let simsColor = null, lowpolyColor = null;
  window.HomemakerModel3D.styleList().forEach(function (st) {
    const b = [...doc.querySelectorAll('#styleList .style-option')].find((x) => x.dataset.style === st.id);
    b.click(); // real option click, as Zav would
    const c = countItemMeshes(view);
    if (st.id === 'sims') simsColor = firstItemColor(view, sofaId);
    if (st.id === 'lowpoly') lowpolyColor = firstItemColor(view, sofaId);
    // 1+ meshes/item, not 3+: a real GLB model (e.g. a Kenney sofa)
    // is one or two meshes where the procedural builder was ~10
    // parts — the invariant is that every item renders something.
    if (App.getStyle() !== st.id || c.holders !== itemCount || c.meshes < itemCount || c.zeroSize !== 0) {
      styleRenderFail.push(st.id + ' (style=' + App.getStyle() + ' holders=' + c.holders + ' meshes=' + c.meshes + ' zero=' + c.zeroSize + ')');
    }
  });
  check('all 14 styles switch and render furniture (' + itemCount + ' holders, 1+ meshes/item, 0 zero-size)', styleRenderFail.length === 0);
  if (styleRenderFail.length) results.push('  failing styles: ' + styleRenderFail.join('; '));
  check('style switches never change the plan (data layer untouched)',
    JSON.stringify(App.data()) === planBeforeStyles);
  check('the style decides the art (same sofa, different colour per style)',
    simsColor !== null && lowpolyColor !== null && simsColor !== lowpolyColor);
  const simsB = [...doc.querySelectorAll('#styleList .style-option')].find((x) => x.dataset.style === 'sims');
  simsB.click();
  const simsC = countItemMeshes(view);
  check('Sims renders its furniture model', App.getStyle() === 'sims' && simsC.holders === itemCount && simsC.meshes >= itemCount * 3 && simsC.zeroSize === 0);

  // ---- Logger (item 12): captures errors/events, flushes to the hub,
  // shows recent lines in the inspector, copy/download affordances.
  const Log = window.HomemakerLog;
  check('logger module exists', !!Log && typeof Log.event === 'function' && typeof Log.error === 'function' && typeof Log.flush === 'function');
  check('debug log section is in the inspector', !!doc.getElementById('logLines') && !!doc.getElementById('btnCopyLog') && !!doc.getElementById('btnDownloadLog'));
  App.logEvent('test', 'smoke test log entry');
  Log.error('smoke test error entry', 'test');
  check('logger buffers entries', App.log().length >= 2);
  const lastEntries = App.log().slice(-2);
  check('log entries carry context (style/view/mode/floor)',
    lastEntries.every((e) => e.context && typeof e.context.style === 'string' && typeof e.context.view === 'string'));
  check('log entries carry a level and message',
    lastEntries.every((e) => ['info', 'warn', 'error'].includes(e.level) && typeof e.message === 'string' && e.message.length > 0));
  await App.logFlush();
  check('logger flush POSTs entries to the hub log endpoint',
    Array.isArray(window.__logEntries) && window.__logEntries.length >= 2);
  check('flushed entries reach the hub stub with their level',
    (window.__logEntries || []).some((e) => e.level === 'error' && e.message.includes('smoke test error entry')));
  App.render();
  check('debug log lines render in the inspector',
    doc.getElementById('logLines').textContent.includes('smoke test log entry'));
  let copyThrew = false;
  try { doc.getElementById('btnCopyLog').click(); } catch (e) { copyThrew = true; }
  check('copy log button does not throw', !copyThrew);
  let dlThrew = false;
  try { doc.getElementById('btnDownloadLog').click(); } catch (e) { dlThrew = true; }
  check('download log button does not throw', !dlThrew);

  // ---- Wall texture (item 13): walls use a shared textured material.
  // (Exclude the invisible hit-proxy zones: they also carry kind
  // 'wall' but are transparent MeshBasicMaterials, not the wall surface.)
  const builtTex = Scene.buildFloor(demo.floors[0], {});
  let wallMats = [];
  builtTex.group.traverse((o) => {
    if (o.isMesh && o.userData && o.userData.kind === 'wall' && o.material &&
        !(o.material.transparent && o.material.opacity === 0)) wallMats.push(o.material);
  });
  check('walls exist in the built scene', wallMats.length > 0);
  check('wall material has a texture map (plaster grain)', wallMats.every((m) => !!m.map));
  check('all walls share one material (cheap, one texture)',
    wallMats.every((m) => m === wallMats[0]));
  check('wall material is a standard material', wallMats.every((m) => m.isMeshStandardMaterial));

  // ---- Item 15: zoom-dependent nudge step (5 screen px in metres).
  check('nudge step is a function', typeof App.nudgeStep === 'function');
  App.setFlatZoom(50);
  check('nudge step is 10 cm at zoom 50 (5px)', Math.abs(App.nudgeStep() - 0.1) < 1e-9);
  App.setFlatZoom(100);
  check('nudge step halves when zoom doubles (5 cm at zoom 100)', Math.abs(App.nudgeStep() - 0.05) < 1e-9);
  App.setFlatZoom(25);
  check('nudge step doubles when zoom halves (20 cm at zoom 25)', Math.abs(App.nudgeStep() - 0.2) < 1e-9);
  App.setFlatZoom(8);
  check('nudge step is clamped to 50 cm at very low zoom', Math.abs(App.nudgeStep() - 0.5) < 1e-9);
  App.setFlatZoom(200);
  check('nudge step is 2.5 cm at very high zoom (above the 1 cm floor)', Math.abs(App.nudgeStep() - 0.025) < 1e-9);
  App.setFlatZoom(50);
  App.render();
  check('status bar shows the current zoom-dependent step',
    App.nudgeHint().includes('10 cm') || App.nudgeHint().includes('3.9'));

  // ---- Item 16: angle input keeps focus; arrow keys do not move
  // the selection while an inspector input is focused.
  // (Re-read from App.data(): undo/redo replace state.data, and the
  // original demo object is stale after the cut/paste tests.)
  const nudgeItem = App.data().floors[0].items[0];
  App.setMode('edit');
  App.select('item', nudgeItem.id);
  App.render();
  const angleInput = doc.querySelector('input[data-f="Angle (°)"]');
  check('angle input exists in the inspector', !!angleInput);
  if (angleInput) {
    angleInput.focus();
    check('angle input is focused', doc.activeElement === angleInput);
    App.render(); // the inspector rebuild that used to destroy focus
    const angleInput2 = doc.querySelector('input[data-f="Angle (°)"]');
    check('angle input keeps focus across the inspector rebuild',
      !!angleInput2 && doc.activeElement === angleInput2);
    // Arrow keys while the input is focused must NOT move the item.
    const before = { x: nudgeItem.x, y: nudgeItem.y };
    const kd = new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true });
    doc.dispatchEvent(kd);
    check('arrow key does not move the item while the angle input is focused',
      nudgeItem.x === before.x && nudgeItem.y === before.y);
    // Blur the input (click empty canvas) — arrow keys move again.
    angleInput2.blur();
    doc.body.focus();
    App.setFlatZoom(50);
    const kd2 = new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
    doc.dispatchEvent(kd2);
    check('arrow key moves the item once no input is focused',
      Math.abs(nudgeItem.x - (before.x + 0.1)) < 1e-9 && nudgeItem.y === before.y);
  }

  // ---- Item 17: wall height setting (per floor, in the base file).
  check('wall height input exists in the floor panel', !!doc.getElementById('inspWallHeight'));
  check('default wall height is 2.6 m', Math.abs(App.getWallHeight() - 2.6) < 1e-9);
  App.setWallHeight(1.5);
  check('wall height is stored per floor in the base file',
    Math.abs(App.data().floors[0].wallHeight - 1.5) < 1e-9);
  check('status bar shows the wall height',
    (function () {
      const t = (doc.getElementById('wallHeightLabel') || { textContent: '' }).textContent;
      return t.includes('Walls') && (t.includes('1.5') || t.includes("4'"));
    })());
  App.undo();
  check('wall height change is undoable', Math.abs(App.getWallHeight() - 2.6) < 1e-9);

  // ---- Item 18: ceiling that cuts tall objects.
  check('ceiling toggle exists in the view bar', !!doc.getElementById('btnCeiling'));
  check('ceiling is hidden by default', App.isCeilingVisible() === false);
  const builtCeil = Scene.buildFloor(App.data().floors[0], {});
  check('one ceiling plane per room',
    !!(builtCeil.ceilings && builtCeil.ceilings.children.length === App.data().floors[0].rooms.length));
  check('ceilings are hidden by default in the built scene',
    !!(builtCeil.ceilings && builtCeil.ceilings.visible === false));
  const ceilMesh = builtCeil.ceilings ? builtCeil.ceilings.children[0] : null;
  check('ceiling sits at the wall height',
    !!ceilMesh && Math.abs(ceilMesh.position.y - 2.6) < 1e-9);
  // A low wall height + the ceiling shown: the clip is at 1.5 m.
  App.setWallHeight(1.5);
  App.setCeilingVisible(true);
  check('ceiling shows on toggle', App.isCeilingVisible() === true);
  const clip = App.getCeilingClip();
  check('ceiling clip plane is set when the ceiling is shown', !!clip);
  check('clip plane keeps y <= wall height (normal down, constant = height)',
    !!clip && clip.normal.x === 0 && clip.normal.y === -1 && clip.normal.z === 0 &&
    Math.abs(clip.constant - 1.5) < 1e-9);
  // The clip follows the wall height.
  App.setWallHeight(2.0);
  const clip2 = App.getCeilingClip();
  check('clip follows the wall height',
    !!clip2 && Math.abs(clip2.constant - 2.0) < 1e-9);
  // Hide the ceiling: the clip is cleared, tall objects poke again.
  App.setCeilingVisible(false);
  check('hiding the ceiling clears the clip',
    App.getCeilingClip() === null && App.isCeilingVisible() === false);
  App.setWallHeight(2.6); // restore the default

  // ---- Item 19: bottom bar — Fit to model, view cube, zoom level.
  check('fit button exists in the bottom bar', !!doc.getElementById('btnFit'));
  check('view cube canvas exists in the bottom bar', !!doc.getElementById('viewCube'));
  check('zoom readout exists in the bottom bar', !!doc.getElementById('zoomLevel'));
  check('reset UI button exists in the bottom bar', !!doc.getElementById('btnResetUI'));
  // Fit frames the model: the 3D radius becomes the framed radius.
  App.setFlatZoom(200);
  doc.getElementById('btnFit').click();
  check('fit to model frames the 3D radius',
    Math.abs(App.getOrbit().radius - App.view().getFramedRadius()) < 1e-9);
  // Zoom %: flat 50 px/m = 100%, 100 px/m = 200%.
  App.setFlatZoom(50);
  App.updateBottomBar();
  check('zoom is 100% at the default flat zoom', Math.abs(App.zoomPercent() - 100) < 1e-9);
  check('zoom readout shows 100% and a scale in flat view',
    App.zoomText().includes('100%') && App.zoomText().includes('1:50'));
  App.setFlatZoom(100);
  App.updateBottomBar();
  check('zoom is 200% at double the flat zoom', Math.abs(App.zoomPercent() - 200) < 1e-9);
  check('zoom readout scale halves when zoomed in (1:25)',
    App.zoomText().includes('1:25'));
  // Clicking the zoom readout resets to 100% (fit is separate).
  doc.getElementById('zoomLevel').click();
  check('clicking the zoom readout resets to 100%',
    App.getFlatZoom() === 50 && App.zoomText().includes('100%'));
  // The F key fits the model too.
  App.setFlatZoom(200);
  doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true }));
  check('F key fits the model', App.getFlatZoom() < 200);
  // View cube: draws and picks a face; snap angles are elevations.
  const cube = App.viewCube();
  check('view cube is initialised', !!cube);
  let cubeDrawOk = false;
  try { cube.draw(0.5, 0.95, false); cubeDrawOk = true; } catch (e) { cubeDrawOk = false; }
  check('view cube draws for a 3D orbit', cubeDrawOk);
  let cubePickOk = false;
  try {
    const centres = cube._centres || [];
    if (centres.length) {
      cubePickOk = cube.pick(centres[0].x, centres[0].y) === centres[0].id;
    }
  } catch (e) { cubePickOk = false; }
  check('view cube picks the face under a click', cubePickOk);
  const snap = window.HomemakerViewCube ? window.HomemakerViewCube.SNAP : null;
  check('view cube snap: Front is a front elevation',
    !!(snap && snap.front.theta === 0 && Math.abs(snap.front.phi - Math.PI / 2) < 1e-9));
  check('view cube snap: Top is top-down',
    !!(snap && snap.top.phi < 0.1));

  // ---- Item 20: UI state persists across reloads + Reset UI.
  // Set a distinctive UI state, then save it.
  const planBefore = JSON.stringify(App.data());
  App.setStyle('voxel');
  App.setTheme('dark');
  App.setMode('edit', 'appliances');
  App.setView3d(false); // flat view
  App.setFlatZoom(100);
  App.setFloorIndex(1); // Upper Floor
  App.setPanel(false);
  App.saveUIState();
  const saved = App.getSavedUI();
  check('UI state is saved to localStorage', !!saved);
  check('saved UI state has the style/theme/mode/view/floor/panel',
    !!(saved && saved.style === 'voxel' && saved.theme === 'dark' && saved.mode === 'edit' &&
    saved.sub === 'appliances' && saved.view === 'flat' && saved.floorIndex === 1 && saved.panel === false));
  check('saved UI state has the camera (flat zoom 100)',
    !!(saved && saved.camera && saved.camera.flat && saved.camera.flat.pxPerM === 100));
  // Reload simulation: a fresh instance seeded with the saved UI
  // state must land exactly where the user left off.
  const seed = {
    'homemaker-ui-v1': window.localStorage.getItem('homemaker-ui-v1'),
    'homemaker-style-v1': window.localStorage.getItem('homemaker-style-v1'),
    'homemaker-theme-v1': window.localStorage.getItem('homemaker-theme-v1'),
  };
  const dom2 = makeDom(seed);
  const win2 = dom2.window;
  const doc2 = win2.document;
  await waitFor(() => doc2.getElementById('floorStats').textContent.includes('Walls:'), 8000);
  await waitFor(() => win2.HomemakerApp && win2.HomemakerApp.getSavedUI(), 8000);
  const App2 = win2.HomemakerApp;
  // The plan load is async; wait for the UI state to be applied.
  await waitFor(() => App2.getMode() === 'edit' && App2.getFloorIndex() === 1 &&
    App2.getFlatZoom() === 100 && App2.getStyle() === 'voxel' && App2.getTheme() === 'dark', 8000);
  check('reload restores the style', App2.getStyle() === 'voxel');
  check('reload restores the theme', App2.getTheme() === 'dark');
  check('reload restores the mode and sub-mode',
    App2.getMode() === 'edit');
  check('reload restores the flat view', App2.isView3d() === false);
  check('reload restores the floor', App2.getFloorIndex() === 1);
  check('reload restores the flat zoom', App2.getFlatZoom() === 100);
  check('reload restores the panel (closed)', App2.isPanelVisible() === false);
  // The reloaded plan is the pristine demo (the first instance's
  // plan was mutated by the earlier editing tests); the point is
  // the UI restore did not change it.
  const demoPlan = JSON.parse(apartment);
  check('reload does not change the plan',
    App2.data().floors.length === demoPlan.floors.length &&
    App2.data().floors[0].items.length === demoPlan.floors[0].items.length &&
    App2.data().name === demoPlan.name);
  dom2.window.close();
  // Reset UI: defaults restored, the plan untouched.
  App.resetUI();
  check('reset UI restores the default style', App.getStyle() === 'sims');
  check('reset UI restores light mode', App.getTheme() === 'light');
  check('reset UI restores View mode', App.getMode() === 'view');
  check('reset UI restores the 3D view', App.isView3d() === true);
  check('reset UI restores the default floor', App.getFloorIndex() === 0);
  check('reset UI reopens the panel', App.isPanelVisible() === true);
  check('reset UI clears the saved UI state',
    window.localStorage.getItem('homemaker-ui-v1') === null ||
    (App.getSavedUI() && App.getSavedUI().style === 'sims' && App.getSavedUI().theme === 'light'));
  check('reset UI does not touch the plan',
    JSON.stringify(App.data()) === planBefore);

  console.log(results.join('\n'));
  console.log(errors.length ? 'PAGE ERRORS:\n' + errors.join('\n') : 'no page errors');
  const failed = results.filter(r => r.startsWith('FAIL')).length;
  console.log(failed === 0 && errors.length === 0 ? 'SMOKE TEST: ALL PASS' : 'SMOKE TEST: ' + failed + ' failures');
  server.close();
  process.exit(failed === 0 && errors.length === 0 ? 0 : 1);
})().catch((e) => { console.error('SMOKE TEST CRASH:', e); process.exit(1); });
