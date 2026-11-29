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
const dom = new JSDOM(html, {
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
    window.fetch = (url) => {
      if (String(url).includes('apartment.json')) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(JSON.parse(apartment)) });
      }
      return Promise.reject(new Error('fetch stub: ' + url));
    };
    // WebGL is unavailable in jsdom — the app must fall back to 2D.
    window.HTMLCanvasElement.prototype.getContext = function (kind) {
      if (kind && kind !== '2d') return null;
      return fakeCtx();
    };
  },
});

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

  console.log(results.join('\n'));
  console.log(errors.length ? 'PAGE ERRORS:\n' + errors.join('\n') : 'no page errors');
  const failed = results.filter(r => r.startsWith('FAIL')).length;
  console.log(failed === 0 && errors.length === 0 ? 'SMOKE TEST: ALL PASS' : 'SMOKE TEST: ' + failed + ' failures');
  server.close();
  process.exit(failed === 0 && errors.length === 0 ? 0 : 1);
})().catch((e) => { console.error('SMOKE TEST CRASH:', e); process.exit(1); });
