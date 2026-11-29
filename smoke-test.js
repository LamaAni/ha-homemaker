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
  check('2D fallback shown (no WebGL in jsdom)', !doc.getElementById('planCanvas').classList.contains('hidden'));
  check('Homemaker API exposed', !!window.Homemaker && typeof window.Homemaker.connect === 'function');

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
