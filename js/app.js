// Homemaker — the app.
//
// Single-page app, no build step: index.html + style.css + js/*.js.
// State is the base file (floors -> rooms -> openings -> items, metres,
// stable string ids). All views render from ONE Three.js scene
// (js/scene.js): the 3D dollhouse and the flat top-down plan are two
// cameras on the same model, so they can never disagree. Editing
// happens on the flat view — raycast picking and dragging on the floor
// plane, with the overlays (grid, selection, door swings, drafts,
// ghost floor) drawn as scene objects.
// Edit mode has two sub-modes (Floorplan structure, Appliances
// furnishing); View mode is the default and is interactive with Home
// Assistant when a hass object is connected (see js/ha.js).
(function (global) {
  'use strict';

  var G = global.HomemakerGeom;
  var Catalog = global.HomemakerCatalog;
  var HA = global.HomemakerHA;
  var Scene = global.HomemakerScene;
  var M3D = global.HomemakerModel3D;
  // The client logger (js/logger.js). If it failed to load, a no-op
  // stand-in keeps the app working — logging must never break editing.
  var Log = global.HomemakerLog || {
    info: function () {}, warn: function () {}, error: function () {},
    event: function () {}, setContext: function () {},
    entries: function () { return []; }, flush: function () { return Promise.resolve(false); },
    download: function () { return false; }, copy: function () { return Promise.resolve(false); },
  };

  var LS_KEY = 'homemaker-base-v1';
  var LS_META_KEY = 'homemaker-base-v1-meta';
  var STYLE_KEY = 'homemaker-style-v1';
  // Item 15: the arrow-key nudge step is zoom-dependent — a fixed
  // number of screen pixels (5) converted to metres at the current
  // flat-view zoom, so the step feels the same on screen at any
  // zoom. Clamped to 1 cm..50 cm so it never becomes invisible or
  // huge. Arrow keys never snap to grid.
  function nudgeStep() {
    var pxPerM = (view && view.flat && view.flat.pxPerM) || 50;
    return Math.max(0.01, Math.min(0.5, 5 / pxPerM));
  }

  // The nudge step in a friendly unit: cm (metric) or inches
  // (imperial) — the step is small, so metres read badly.
  function fmtNudge(m) {
    if (state.units === 'imperial') {
      return (Math.round((m / 0.0254) * 10) / 10) + '″';
    }
    return Math.round(m * 100) + ' cm';
  }

  // Item 17: wall height, stored per floor in the base file
  // (floor.wallHeight, metres). The input shows it in the current
  // units (m or ft); the status bar always shows it too.
  function wallHeightM() {
    return floor().wallHeight || 2.6;
  }

  function setWallHeight(m) {
    m = Math.max(0.5, Math.min(6, m || 2.6));
    snapshot();
    floor().wallHeight = Math.round(m * 100) / 100;
    saveLocal();
    renderAll();
    Log.event('floor', 'Wall height set to ' + floor().wallHeight + ' m');
  }

  function updateWallHeightUI() {
    var input = $('inspWallHeight');
    var label = $('wallHeightFieldLabel');
    var bar = $('wallHeightLabel');
    var h = wallHeightM();
    if (input && document.activeElement !== input) {
      if (state.units === 'imperial') {
        input.value = Math.round((h / 0.3048) * 100) / 100;
        input.step = '0.25';
      } else {
        input.value = h;
        input.step = '0.1';
      }
    }
    if (label) label.textContent = state.units === 'imperial' ? 'Wall height (ft)' : 'Wall height (m)';
    if (bar) bar.textContent = 'Walls ' + fmtLen(h);
  }
  var SNAP_DEFAULT = 0.5;

  // ---------------------------------------------------------------- state

  var state = {
    data: null,               // the base file
    floorIndex: 0,
    mode: 'view',             // 'view' | 'edit'
    editSub: 'floorplan',     // 'floorplan' | 'appliances'
    tool: 'select',           // select | pan | wall | room | door | window | stairs | erase
    selection: [],            // [{kind, id}] — kind: wall|opening|room|item|stairs
    placing: null,            // catalog type id being placed, or null
    placingCategory: null,
    wallChain: null,          // {points: [{x,y}], preview} while the wall pencil runs
    roomDraft: null,          // {points: [{x,y}], preview} while a room polygon is drawn
    grid: SNAP_DEFAULT,
    units: 'metric',
    view3dOn: true,           // in View mode: 3D shown (false = flat plan)
    lowWalls: false,
    dark: false,              // dark mode (theme)
  };

  var undoStack = [];
  var redoStack = [];
  var nudgeCoalesce = false; // one undo step per burst of arrow keys
  var clipboard = null; // copied objects [{kind, obj}] for copy / paste

  // Inspector panel visibility (module scope so the context menu's
  // "Properties" action can open it).
  var panelVisible = true;
  function setPanel(v) {
    panelVisible = v;
    $('inspector').classList.toggle('hidden', !v);
    $('edgeTab').classList.toggle('hidden', v);
    $('btnPanel').setAttribute('aria-pressed', v ? 'true' : 'false');
    if (view) view.resize();
    saveUIState(); // item 20: remember the panel state
  }

  var floor = function () { return state.data.floors[state.floorIndex]; };

  // ------------------------------------------------------------ utilities

  function $(id) { return document.getElementById(id); }

  function toast(msg, ms) {
    var el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.classList.add('hidden'); }, ms || 2600);
  }

  function fmtLen(m) { return G.formatLength(m, state.units); }

  function snapshot() {
    undoStack.push(G.deepClone(state.data));
    if (undoStack.length > 100) undoStack.shift();
    redoStack.length = 0;
    updateUndoButtons();
  }

  function restore(data) {
    state.data = data;
    state.selection = [];
    state.wallChain = null;
    state.roomDraft = null;
    state.placing = null;
    renderAll();
  }

  function undo() {
    if (!undoStack.length) return;
    redoStack.push(G.deepClone(state.data));
    restore(undoStack.pop());
    updateUndoButtons();
    toast('Undid');
  }

  function redo() {
    if (!redoStack.length) return;
    undoStack.push(G.deepClone(state.data));
    restore(redoStack.pop());
    updateUndoButtons();
    toast('Redid');
  }

  function updateUndoButtons() {
    $('btnUndo').disabled = !undoStack.length;
    $('btnRedo').disabled = !redoStack.length;
  }

  function saveLocal() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(state.data));
      localStorage.setItem(LS_META_KEY, JSON.stringify({ savedAt: new Date().toISOString() }));
    } catch (e) { /* private mode */ }
  }

  function loadLocal() {
    try {
      var raw = localStorage.getItem(LS_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  /** When a plan was saved (localStorage), as an ISO timestamp or null. */
  function loadLocalSavedAt() {
    try {
      var raw = localStorage.getItem(LS_META_KEY);
      var meta = raw ? JSON.parse(raw) : null;
      return meta && meta.savedAt ? meta.savedAt : null;
    } catch (e) { return null; }
  }

  /** Fill in missing item heights (old files predate the height field). */
  function normalizeData(d) {
    if (!d || !Array.isArray(d.floors)) return d;
    d.floors.forEach(function (f) {
      (f.items || []).forEach(function (it) {
        if (typeof it.height !== 'number' || it.height <= 0) {
          it.height = Scene ? Scene.effectiveHeight(it) : 0.6;
        }
      });
    });
    return d;
  }

  function newEmptyFloor(name, level) {
    return {
      id: G.uid('floor'), name: name || 'Floor ' + (level + 1), level: level || 0,
      wallHeight: 2.6, rooms: [], walls: [], openings: [], items: [], stairs: [],
    };
  }

  // ------------------------------------------------------- style picker

  /** The style picker in the view bar: a thumbnail + name per style. */
  function initStylePicker() {
    var btn = $('styleBtn'), list = $('styleList');
    if (!btn || !list || !M3D) return;
    var saved = null;
    try { saved = localStorage.getItem(STYLE_KEY); } catch (e) {}
    // Item 20: the saved UI state is the primary source for the
    // style (it also carries the theme, view, mode, floor, camera).
    if (savedUI && savedUI.style) saved = savedUI.style;
    var current = M3D.setStyle(saved || 'sims');
    list.innerHTML = '';
    M3D.styleList().forEach(function (st) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'style-option' + (st.id === current ? ' active' : '');
      b.setAttribute('role', 'menuitem');
      b.dataset.style = st.id;
      b.innerHTML = '<img src="assets/styles/' + st.id + '.webp" alt="" width="32" height="32">' +
        '<span class="sname">' + st.name + '</span>' +
        (st.id === current ? '<span class="scheck">✓</span>' : '');
      b.addEventListener('click', function () {
        applyStyle(st.id);
        closeStyleList();
      });
      list.appendChild(b);
    });
    updateStyleButton(current);
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      var hidden = list.classList.toggle('hidden');
      btn.setAttribute('aria-expanded', hidden ? 'false' : 'true');
      if (!hidden) positionStyleList();
    });
    // The list is position: fixed, so a resize (or a scroll of the
    // view bar) would leave it in the wrong place — close it instead.
    window.addEventListener('resize', closeStyleList);
    $('viewbar').addEventListener('scroll', closeStyleList, { passive: true });
    document.addEventListener('pointerdown', function (e) {
      if (!list.classList.contains('hidden') && !$('stylePicker').contains(e.target)) closeStyleList();
    });
  }

  /** Place the (fixed-position) style dropdown under the picker
   * button, right-aligned to it; flip it above the button if it
   * would run off the bottom of the viewport. */
  function positionStyleList() {
    var btn = $('styleBtn'), list = $('styleList');
    if (!btn || !list) return;
    var r = btn.getBoundingClientRect();
    var h = list.offsetHeight || 320;
    var top = r.bottom + 6;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - 6 - h);
    list.style.top = top + 'px';
    list.style.left = Math.max(8, r.right - 220) + 'px';
  }

  function updateStyleButton(id) {
    var st = M3D ? M3D.styleById(id) : { id: 'sims', name: 'Sims' };
    var icon = $('styleIcon'), name = $('styleName');
    if (icon) icon.src = 'assets/styles/' + st.id + '.webp';
    if (name) name.textContent = st.name;
    var list = $('styleList');
    if (list) {
      list.querySelectorAll('.style-option').forEach(function (b) {
        var active = b.dataset.style === st.id;
        b.classList.toggle('active', active);
        var check = b.querySelector('.scheck');
        if (check) check.remove();
        if (active) {
          var c = document.createElement('span');
          c.className = 'scheck'; c.textContent = '✓';
          b.appendChild(c);
        }
      });
    }
  }

  function closeStyleList() {
    var list = $('styleList');
    if (list) list.classList.add('hidden');
    var btn = $('styleBtn');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  function isStyleListOpen() {
    var list = $('styleList');
    return !!(list && !list.classList.contains('hidden'));
  }

  /** Switch the furniture style and rebuild the scene (both views). */
  function applyStyle(id) {
    if (!M3D) return;
    var current = M3D.setStyle(id);
    try { localStorage.setItem(STYLE_KEY, current); } catch (e) {}
    updateStyleButton(current);
    Log.event('style', 'style switched to ' + current);
    renderAll();
    saveUIState(); // item 20: remember the style
  }

  var THEME_KEY = 'homemaker-theme-v1';

  /** Apply the theme: dark (or light) chrome via the data-theme
   * attribute on <html>, and the dark scene via the View. Persists
   * the choice in localStorage. Works in both views and both modes. */
  function applyTheme(dark) {
    var d = !!dark;
    state.dark = d;
    document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light');
    var btn = $('btnTheme');
    if (btn) btn.textContent = d ? '☀️ Light' : '🌙 Dark';
    try { localStorage.setItem(THEME_KEY, d ? 'dark' : 'light'); } catch (e) {}
    Log.event('theme', 'theme -> ' + (d ? 'dark' : 'light'));
    if (view && view.setTheme) view.setTheme(d);
    saveUIState(); // item 20: remember the theme
  }

  function initTheme() {
    var saved = null;
    try { saved = localStorage.getItem(THEME_KEY); } catch (e) {}
    // Item 20: the saved UI state is the primary source for the theme.
    if (savedUI && savedUI.theme) saved = savedUI.theme;
    applyTheme(saved === 'dark');
  }

  // ------------------------------------------------------- data loading

  var HUB_API = 'api/plan'; // same origin, proxied to the hub save service

  function validateBase(d) {
    return d && d.version === 1 && Array.isArray(d.floors) && d.floors.length > 0;
  }

  function loadData() {
    var local = loadLocal();
    var localOk = local && validateBase(local);
    var localAt = loadLocalSavedAt();
    // The hub holds the server-side save. If it exists and is at least
    // as new as the browser copy, it wins; otherwise the browser copy
    // (newer local edits) wins. Offline, the browser copy wins.
    return fetch(HUB_API)
      .then(function (r) {
        if (!r.ok) throw new Error('no hub plan');
        return r.json().then(function (d) {
          return { plan: d, savedAt: r.headers.get('X-Saved-At') };
        });
      })
      .then(function (hub) {
        if (!validateBase(hub.plan)) throw new Error('bad hub plan');
        var hubNewer = !localOk || !localAt || !hub.savedAt || hub.savedAt >= localAt;
        if (hubNewer) {
          state.data = normalizeData(hub.plan);
          saveLocal(); // keep the browser cache in sync
          return 'hub';
        }
        state.data = normalizeData(local);
        return 'local';
      })
      .catch(function () {
        if (localOk) {
          state.data = normalizeData(local);
          return 'local';
        }
        return fetch('data/apartment.json')
          .then(function (r) { if (!r.ok) throw new Error('no base file'); return r.json(); })
          .then(function (d) {
            if (!validateBase(d)) throw new Error('bad base file');
            state.data = normalizeData(d);
            return 'default';
          })
          .catch(function () {
            state.data = { version: 1, name: 'New Home', units: 'm', floors: [newEmptyFloor('Ground Floor', 0)] };
            return 'empty';
          });
      });
  }

  /** Where the plan was saved, shown in the status bar. */
  function setSaveStatus(text) {
    var el = $('saveStatus');
    if (el) el.textContent = text;
  }

  /** Save the plan to the hub (server-side) and to this browser. */
  function saveToHub() {
    setSaveStatus('Saving to the hub…');
    Log.event('save', 'save to hub started');
    return fetch(HUB_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(state.data),
    })
      .then(function (r) {
        if (!r.ok) throw new Error('server said ' + r.status);
        return r.json();
      })
      .then(function (res) {
        saveLocal();
        var when = res && res.savedAt ? new Date(res.savedAt) : new Date();
        var label = 'Saved to the hub · ' + when.toTimeString().slice(0, 5);
        setSaveStatus(label);
        toast(label);
        Log.event('save', 'saved to the hub');
      })
      .catch(function (e) {
        saveLocal();
        setSaveStatus('Save to the hub failed — kept in this browser');
        toast('Could not save to the hub (' + e.message + '). Your plan is still saved in this browser.', 5000);
        Log.error('save to hub failed: ' + e.message, 'save');
      });
  }

  function exportData() {
    var blob = new Blob([JSON.stringify(state.data, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (state.data.name || 'homemaker').replace(/\s+/g, '-').toLowerCase() + '.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    toast('Exported the base file');
  }

  function importData(file) {
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var d = JSON.parse(reader.result);
        if (!validateBase(d)) throw new Error('not a Homemaker base file (version 1)');
        snapshot();
        state.data = d;
        state.floorIndex = 0;
        state.selection = [];
        saveLocal();
        fitView();
        renderAll();
        toast('Imported ' + (d.name || 'plan'));
      } catch (e) {
        toast('Import failed: ' + e.message, 4000);
      }
    };
    reader.readAsText(file);
  }

  // ------------------------------------------------------- the one view

  var view = null; // HomemakerView3D — the single renderer + scene
  var viewEl = null;

  /** The ghost floor: the floor below, shown faintly in Floorplan edit mode. */
  function currentGhost() {
    return (state.mode === 'edit' && state.editSub === 'floorplan' && state.floorIndex > 0)
      ? state.data.floors[state.floorIndex - 1] : null;
  }

  /** Frame the flat camera on the current floor. */
  function fitView() {
    if (view) { view.fitFlat(); view.frame3D(); }
  }

  // ------------------------------------------------------- bottom bar (item 19)
  // Fit to model, the orientation cube, and the zoom readout live
  // in the status bar. They update on a short interval so the cube
  // and the zoom track the camera while it moves.
  var viewCube = null;

  function isFlatView() {
    return !(state.mode === 'view' && state.view3dOn && view && view.available);
  }

  // Current zoom as a percentage of the 100% reference:
  // flat = pxPerM / 50; 3D = framed radius / orbit radius.
  function zoomPercent() {
    if (!view) return 100;
    if (isFlatView()) return (view.flat.pxPerM / 50) * 100;
    var framed = view.getFramedRadius ? view.getFramedRadius() : 10;
    var r = view.orbit && view.orbit.radius ? view.orbit.radius : framed;
    return (framed / r) * 100;
  }

  // Clicking the zoom readout resets to 100% (fit is separate).
  function resetZoom() {
    if (!view) return;
    if (isFlatView()) {
      view.flat.pxPerM = 50;
      view._updateOrtho();
    } else {
      view.orbit.radius = view.getFramedRadius ? view.getFramedRadius() : view.orbit.radius;
    }
    updateBottomBar();
    saveUIState();
  }

  function updateBottomBar() {
    var zl = $('zoomLevel');
    if (zl && view) {
      var pct = zoomPercent();
      if (isFlatView()) {
        // Flat: percentage + a CAD scale (100% = 1:50).
        var scale = Math.max(1, Math.round(2500 / view.flat.pxPerM));
        zl.textContent = Math.round(pct) + '% · 1:' + scale;
      } else {
        zl.textContent = Math.round(pct) + '%';
      }
    }
    if (viewCube && view) {
      var orbit = view.getOrbit ? view.getOrbit() : { theta: 0, phi: 0.95 };
      viewCube.draw(orbit.theta, orbit.phi, isFlatView());
    }
  }

  function initBottomBar() {
    $('btnFit').onclick = function () {
      fitView();
      updateBottomBar();
      saveUIState();
      Log.event('view', 'Fit to model');
    };
    $('zoomLevel').onclick = function () {
      resetZoom();
      Log.event('view', 'Zoom reset to 100%');
    };
    if (global.HomemakerViewCube) {
      viewCube = new global.HomemakerViewCube($('viewCube'), function (faceId) {
        // Clicking a face snaps the camera to that view.
        var snap = global.HomemakerViewCube.SNAP[faceId];
        if (!snap || !view) return;
        if (state.mode !== 'view') setMode('view');
        state.view3dOn = true;
        applyViewMode();
        view.setOrbit(snap.theta, snap.phi);
        updateBottomBar();
        saveUIState();
        Log.event('view', 'View cube -> ' + faceId);
      });
    }
    setInterval(updateBottomBar, 150);
  }

  // ------------------------------------------------------- UI state (item 20)
  // The UI state (view, mode, style, theme, floor, camera, panels)
  // is remembered across reloads in localStorage. This is UI only —
  // it never touches the plan (the plan is saved to the hub /
  // localStorage separately). The style and theme also keep their
  // existing keys (homemaker-style-v1 / homemaker-theme-v1) so
  // older saves still restore.
  var UI_KEY = 'homemaker-ui-v1';
  var savedUI = null; // the UI state read at startup, if any
  var _lastSavedUI = null;

  function collectUIState() {
    return {
      version: 1,
      view: state.view3dOn ? '3d' : 'flat',
      mode: state.mode,
      sub: state.editSub,
      floorIndex: state.floorIndex,
      style: M3D ? M3D.getStyle() : 'sims',
      theme: state.dark ? 'dark' : 'light',
      lowWalls: !!state.lowWalls,
      ceiling: !!(view && view.isCeilingVisible && view.isCeilingVisible()),
      panel: panelVisible,
      camera: view && view.getCameraState ? view.getCameraState() : null,
    };
  }

  // Write the UI state only when it changed (cheap: the camera
  // moves continuously, so this is also called on an interval).
  function saveUIState() {
    try {
      var json = JSON.stringify(collectUIState());
      if (json !== _lastSavedUI) {
        localStorage.setItem(UI_KEY, json);
        _lastSavedUI = json;
      }
    } catch (e) { /* private mode / quota — the app still works */ }
  }

  function loadUIState() {
    try {
      var raw = localStorage.getItem(UI_KEY);
      if (!raw) return null;
      var ui = JSON.parse(raw);
      if (!ui || typeof ui !== 'object') return null;
      return ui;
    } catch (e) { return null; }
  }

  // Restore the saved UI state after the plan loads. The camera is
  // applied instead of fitting (fit only happens with no saved
  // camera). The plan is never touched here.
  function applyUIState(ui) {
    if (!ui) return;
    if (typeof ui.floorIndex === 'number' && ui.floorIndex >= 0 &&
        ui.floorIndex < state.data.floors.length) {
      state.floorIndex = ui.floorIndex;
    }
    if (ui.view === '3d' || ui.view === 'flat') state.view3dOn = ui.view === '3d';
    if (ui.lowWalls) {
      state.lowWalls = true;
      $('btnLowWalls').classList.add('active');
      if (view) view.setLowWalls(true);
    }
    if (ui.ceiling && view) {
      view.setCeilingVisible(true);
      $('btnCeiling').classList.add('active');
    }
    if (typeof ui.panel === 'boolean') setPanel(ui.panel);
    if (ui.mode === 'view' || ui.mode === 'edit') setMode(ui.mode, ui.sub);
    if (ui.camera && view) view.setCameraState(ui.camera);
  }

  // Reset UI (item 20): restore the DEFAULT UI state and clear the
  // saved UI state. The plan is untouched — only the UI resets.
  function resetUI() {
    try { localStorage.removeItem(UI_KEY); } catch (e) {}
    _lastSavedUI = null;
    try { localStorage.setItem(STYLE_KEY, 'sims'); } catch (e) {}
    try { localStorage.setItem(THEME_KEY, 'light'); } catch (e) {}
    applyStyle('sims');
    applyTheme(false);
    state.floorIndex = 0;
    state.lowWalls = false;
    $('btnLowWalls').classList.remove('active');
    if (view) view.setLowWalls(false);
    if (view) view.setCeilingVisible(false);
    $('btnCeiling').classList.remove('active');
    state.view3dOn = true;
    setPanel(true);
    setMode('view', 'floorplan');
    fitView();
    renderAll();
    updateBottomBar();
    saveUIState();
    toast('UI reset to defaults — your plan is untouched');
    Log.event('ui', 'UI reset to defaults');
  }

  /** Rebuild the scene from the base file (model + overlays). */
  function refreshView() {
    if (view) view.refresh();
  }

  /** Apply the current mode to the view: which camera, edit overlays, ghost. */
  var lastLoggedView = null; // log a view switch only when it changes
  function applyViewMode() {
    if (!view) return;
    var want3d = state.mode === 'view' && state.view3dOn && view.available;
    var v = want3d ? '3d' : 'flat';
    if (v !== lastLoggedView) {
      lastLoggedView = v;
      Log.event('view', 'view -> ' + v);
    }
    view.setView(v);
    view.setEditMode(state.mode === 'edit');
    view.setPanMode(state.tool === 'pan');
    view.setGhostFloor(currentGhost());
    $('btnView3d').classList.toggle('active', want3d);
    $('btnView2d').classList.toggle('active', !want3d);
  }

  // ------------------------------------------------- picking & selection

  function isSelected(kind, id) {
    return state.selection.some(function (s) { return s.kind === kind && s.id === id; });
  }

  /**
   * Pick the thing under the cursor (raycast). In View mode and in
   * Appliances mode only items are selectable — the structure is
   * locked / read-only there.
   */
  function pickAt(clientX, clientY) {
    if (!view) return null;
    var hit = view.pick(clientX, clientY);
    if (!hit) return null;
    var itemsOnly = state.mode === 'view' ||
      (state.mode === 'edit' && state.editSub === 'appliances');
    if (itemsOnly && hit.kind !== 'item') return null;
    return hit;
  }

  function findSelected(kind, id) {
    var f = floor();
    var list = kind === 'wall' ? f.walls : kind === 'opening' ? f.openings :
      kind === 'room' ? f.rooms : kind === 'stairs' ? (f.stairs || []) : f.items;
    return list.find(function (o) { return o.id === id; }) || null;
  }

  function selectOnly(hit) {
    state.selection = hit ? [hit] : [];
    if (view) view.setSelection(state.selection);
    renderInspector();
  }

  function toggleSelect(hit) {
    var idx = state.selection.findIndex(function (s) { return s.kind === hit.kind && s.id === hit.id; });
    if (idx >= 0) state.selection.splice(idx, 1);
    else state.selection.push(hit);
    if (view) view.setSelection(state.selection);
    renderInspector();
  }

  function selectInRect(p1, p2) {
    var f = floor();
    var minX = Math.min(p1.x, p2.x), maxX = Math.max(p1.x, p2.x);
    var minY = Math.min(p1.y, p2.y), maxY = Math.max(p1.y, p2.y);
    var inside = function (x, y) { return x >= minX && x <= maxX && y >= minY && y <= maxY; };
    var sel = [];
    f.items.forEach(function (it) {
      if (state.mode === 'edit' && state.editSub === 'floorplan') return;
      if (inside(it.x + it.w / 2, it.y + it.h / 2)) sel.push({ kind: 'item', id: it.id });
    });
    if (state.mode === 'edit' && state.editSub === 'floorplan') {
      f.walls.forEach(function (w) {
        if (inside(w.x1, w.y1) && inside(w.x2, w.y2)) sel.push({ kind: 'wall', id: w.id });
      });
      f.rooms.forEach(function (r) {
        if (r.points.every(function (p) { return inside(p[0], p[1]); })) sel.push({ kind: 'room', id: r.id });
      });
    }
    state.selection = sel;
    if (view) view.setSelection(state.selection);
    renderInspector();
  }

  function deleteSelection() {
    if (!state.selection.length) return;
    snapshot();
    var f = floor();
    state.selection.forEach(function (sel) {
      var list = sel.kind === 'wall' ? f.walls : sel.kind === 'opening' ? f.openings :
        sel.kind === 'room' ? f.rooms : sel.kind === 'stairs' ? (f.stairs || []) : f.items;
      var idx = list.findIndex(function (o) { return o.id === sel.id; });
      if (idx >= 0) list.splice(idx, 1);
    });
    state.selection = [];
    saveLocal();
    renderAll();
    toast('Deleted');
  }

  // ------------------------------------------------------- clipboard

  /** Copy the current selection to the clipboard (a deep clone). */
  function copySelection() {
    if (!state.selection.length) return false;
    clipboard = [];
    state.selection.forEach(function (sel) {
      var obj = findSelected(sel.kind, sel.id);
      if (obj) clipboard.push({ kind: sel.kind, obj: G.deepClone(obj) });
    });
    if (clipboard.length) toast('Copied ' + clipboard.length + (clipboard.length === 1 ? ' object' : ' objects'));
    return clipboard.length > 0;
  }

  /** Paste the clipboard: new ids, offset +0.2 m, selects the copies. */
  function pasteClipboard() {
    if (!clipboard || !clipboard.length) return;
    if (state.mode !== 'edit') return;
    var f = floor();
    var copies = [];
    snapshot();
    clipboard.forEach(function (entry) {
      var copy = G.deepClone(entry.obj);
      copy.id = G.uid();
      if (copy.name) copy.name += ' copy';
      if (entry.kind === 'item' || entry.kind === 'stairs' || entry.kind === 'opening') {
        copy.x += 0.2; copy.y += 0.2;
      } else if (entry.kind === 'wall') {
        copy.x1 += 0.2; copy.y1 += 0.2; copy.x2 += 0.2; copy.y2 += 0.2;
      } else if (entry.kind === 'room') {
        copy.points = copy.points.map(function (p) { return [p[0] + 0.2, p[1] + 0.2]; });
      }
      if (entry.kind === 'opening') snapOpeningToWall(copy, f);
      if (entry.kind === 'item') f.items.push(copy);
      else if (entry.kind === 'wall') f.walls.push(copy);
      else if (entry.kind === 'room') f.rooms.push(copy);
      else if (entry.kind === 'stairs') f.stairs.push(copy);
      else if (entry.kind === 'opening') f.openings.push(copy);
      copies.push({ kind: entry.kind, id: copy.id });
    });
    state.selection = copies;
    saveLocal(); renderAll();
    toast('Pasted');
  }

  function cutSelection() {
    if (state.mode !== 'edit') return;
    if (copySelection()) deleteSelection();
  }

  function duplicateSelection() {
    if (state.mode !== 'edit') return;
    if (copySelection()) pasteClipboard();
  }

  /** Snap an opening onto its nearest wall (used when pasting one). */
  function snapOpeningToWall(o, f) {
    var rad = (o.angle || 0) * Math.PI / 180;
    var cx = o.x + Math.cos(rad) * o.length / 2;
    var cy = o.y + Math.sin(rad) * o.length / 2;
    var best = null, bestD = Infinity, bestT = 0;
    (f.walls || []).forEach(function (w) {
      var len = G.wallLength(w);
      if (len <= 0) return;
      var t = G.clamp(((cx - w.x1) * (w.x2 - w.x1) + (cy - w.y1) * (w.y2 - w.y1)) / (len * len), 0, 1);
      var px = w.x1 + (w.x2 - w.x1) * t, py = w.y1 + (w.y2 - w.y1) * t;
      var d = G.dist(cx, cy, px, py);
      if (d < bestD) { bestD = d; best = w; bestT = t; }
    });
    if (!best || bestD > 0.5) return false;
    var ang = G.wallAngleDeg(best);
    var len = G.wallLength(best);
    var ux = Math.cos(ang * Math.PI / 180), uy = Math.sin(ang * Math.PI / 180);
    var tc = G.clamp(bestT * len, o.length / 2, Math.max(o.length / 2, len - o.length / 2));
    var ncx = best.x1 + ux * tc, ncy = best.y1 + uy * tc;
    o.angle = Math.round(ang);
    o.x = Math.round((ncx - ux * o.length / 2) * 1000) / 1000;
    o.y = Math.round((ncy - uy * o.length / 2) * 1000) / 1000;
    return true;
  }

  /** Select everything selectable in the current mode. */
  function selectAll() {
    var f = floor();
    state.selection = [];
    if (state.mode === 'edit' && state.editSub === 'floorplan') {
      f.walls.forEach(function (w) { state.selection.push({ kind: 'wall', id: w.id }); });
      f.rooms.forEach(function (r) { state.selection.push({ kind: 'room', id: r.id }); });
      f.openings.forEach(function (o) { state.selection.push({ kind: 'opening', id: o.id }); });
      f.items.forEach(function (it) { state.selection.push({ kind: 'item', id: it.id }); });
      f.stairs.forEach(function (s) { state.selection.push({ kind: 'stairs', id: s.id }); });
    } else {
      f.items.forEach(function (it) { state.selection.push({ kind: 'item', id: it.id }); });
    }
    renderAll();
  }

  // ------------------------------------------------------- arrangement (z-order)

  /** Move the selected items in the items array (later = on top). */
  function arrangeSelection(action) {
    if (state.mode !== 'edit') return;
    var f = floor();
    var ids = {};
    state.selection.forEach(function (sel) { if (sel.kind === 'item') ids[sel.id] = true; });
    if (!Object.keys(ids).length) return;
    snapshot();
    var items = f.items;
    if (action === 'front') {
      f.items = items.filter(function (it) { return !ids[it.id]; })
        .concat(items.filter(function (it) { return ids[it.id]; }));
    } else if (action === 'back') {
      f.items = items.filter(function (it) { return ids[it.id]; })
        .concat(items.filter(function (it) { return !ids[it.id]; }));
    } else if (action === 'forward') {
      for (var i = items.length - 2; i >= 0; i--) {
        if (ids[items[i].id] && !ids[items[i + 1].id]) {
          var t = items[i]; items[i] = items[i + 1]; items[i + 1] = t;
        }
      }
    } else if (action === 'backward') {
      for (var j = 1; j < items.length; j++) {
        if (ids[items[j].id] && !ids[items[j - 1].id]) {
          var u = items[j]; items[j] = items[j - 1]; items[j - 1] = u;
        }
      }
    }
    saveLocal(); renderAll();
  }

  // ------------------------------------------------------- rotate / flip

  function roomCentroid(room) {
    var sx = 0, sy = 0;
    room.points.forEach(function (p) { sx += p[0]; sy += p[1]; });
    return { x: sx / room.points.length, y: sy / room.points.length };
  }

  function rotateSelectionBy(deg) {
    if (!state.selection.length) return;
    snapshot();
    state.selection.forEach(function (sel) {
      var obj = findSelected(sel.kind, sel.id);
      if (!obj) return;
      if (sel.kind === 'item' || sel.kind === 'stairs') {
        obj.angle = (((obj.angle || 0) + deg) % 360 + 360) % 360;
      } else if (sel.kind === 'opening') {
        obj.swing = obj.swing === 'cw' ? 'ccw' : 'cw';
      } else if (sel.kind === 'wall') {
        var cx = (obj.x1 + obj.x2) / 2, cy = (obj.y1 + obj.y2) / 2;
        var p1 = G.rotatePoint(obj.x1, obj.y1, cx, cy, deg);
        var p2 = G.rotatePoint(obj.x2, obj.y2, cx, cy, deg);
        obj.x1 = p1.x; obj.y1 = p1.y; obj.x2 = p2.x; obj.y2 = p2.y;
      } else if (sel.kind === 'room') {
        var c = roomCentroid(obj);
        obj.points = obj.points.map(function (p) {
          var q = G.rotatePoint(p[0], p[1], c.x, c.y, deg);
          return [q.x, q.y];
        });
      }
    });
    saveLocal(); renderAll();
  }

  function rotateSelection() { rotateSelectionBy(90); }

  /** Mirror the selection. Horizontal = across a vertical axis. */
  function flipSelection(horizontal) {
    if (!state.selection.length) return;
    snapshot();
    state.selection.forEach(function (sel) {
      var obj = findSelected(sel.kind, sel.id);
      if (!obj) return;
      if (sel.kind === 'item' || sel.kind === 'stairs') {
        var a = obj.angle || 0;
        obj.angle = horizontal ? ((-a) % 360 + 360) % 360 : ((180 - a) % 360 + 360) % 360;
      } else if (sel.kind === 'opening') {
        obj.swing = obj.swing === 'cw' ? 'ccw' : 'cw';
      } else if (sel.kind === 'wall') {
        var cx = (obj.x1 + obj.x2) / 2, cy = (obj.y1 + obj.y2) / 2;
        if (horizontal) { obj.x1 = 2 * cx - obj.x1; obj.x2 = 2 * cx - obj.x2; }
        else { obj.y1 = 2 * cy - obj.y1; obj.y2 = 2 * cy - obj.y2; }
      } else if (sel.kind === 'room') {
        var c = roomCentroid(obj);
        obj.points = obj.points.map(function (p) {
          return horizontal ? [2 * c.x - p[0], p[1]] : [p[0], 2 * c.y - p[1]];
        });
      }
    });
    saveLocal(); renderAll();
  }

  /** Move the selection by (dx, dy) metres. snap=true snaps to the grid. */
  function moveSelection(dx, dy, snap) {
    var f = floor();
    state.selection.forEach(function (sel) {
      var obj = findSelected(sel.kind, sel.id);
      if (!obj) return;
      if (sel.kind === 'wall') {
        obj.x1 += dx; obj.y1 += dy; obj.x2 += dx; obj.y2 += dy;
      } else if (sel.kind === 'opening') {
        // Doors and windows slide ALONG their wall, never off it.
        var info = G.findWallForOpening(obj, f.walls);
        if (info) {
          var w = info.wall;
          var ux = (w.x2 - w.x1) / info.len, uy = (w.y2 - w.y1) / info.len;
          var along = dx * ux + dy * uy;
          if (info.t0 + along < 0) along = -info.t0;
          if (info.t1 + along > info.len) along = info.len - info.t1;
          obj.x += ux * along; obj.y += uy * along;
        } else {
          obj.x += dx; obj.y += dy;
        }
      } else if (sel.kind === 'room') {
        obj.points.forEach(function (p) { p[0] += dx; p[1] += dy; });
      } else {
        obj.x += dx; obj.y += dy;
      }
    });
    if (snap) {
      state.selection.forEach(function (sel) {
        var obj = findSelected(sel.kind, sel.id);
        if (!obj || sel.kind === 'room') return;
        if (sel.kind === 'wall') {
          obj.x1 = G.snap(obj.x1, state.grid); obj.y1 = G.snap(obj.y1, state.grid);
          obj.x2 = G.snap(obj.x2, state.grid); obj.y2 = G.snap(obj.y2, state.grid);
        } else {
          obj.x = G.snap(obj.x, state.grid); obj.y = G.snap(obj.y, state.grid);
        }
      });
    }
    refreshView();
    renderInspector();
  }

  function nudgeSelection(dx, dy) {
    if (!state.selection.length) return;
    if (!nudgeCoalesce) { snapshot(); nudgeCoalesce = true; }
    clearTimeout(nudgeSelection._t);
    nudgeSelection._t = setTimeout(function () { nudgeCoalesce = false; saveLocal(); }, 800);
    moveSelection(dx, dy, false); // never snaps to grid
  }

  // ------------------------------------------------------- context menu

  var rdown = null; // right-button down state {x, y, moved} for click-vs-drag

  function isContextMenuOpen() {
    var m = $('ctxMenu');
    return !!(m && !m.classList.contains('hidden'));
  }

  function closeContextMenu() {
    var m = $('ctxMenu');
    if (m) m.classList.add('hidden');
  }

  function openContextMenu(clientX, clientY, hit) {
    var m = $('ctxMenu');
    if (!m) return;
    // Right-clicking an object selects it (unless it is already in a
    // multi-selection); right-clicking empty space clears the selection.
    if (hit) {
      if (!isSelected(hit.kind, hit.id)) selectOnly(hit);
    } else {
      selectOnly(null);
    }
    var canEdit = state.mode === 'edit';
    var hasSel = state.selection.length > 0;
    var items = [];
    if (hit) {
      items.push({ label: 'Cut', hint: 'Ctrl+X', run: cutSelection, disabled: !canEdit || !hasSel });
      items.push({ label: 'Copy', hint: 'Ctrl+C', run: copySelection, disabled: !hasSel });
      items.push({ label: 'Paste', hint: 'Ctrl+V', run: pasteClipboard, disabled: !canEdit || !clipboard });
      items.push({ label: 'Duplicate', hint: 'Ctrl+D', run: duplicateSelection, disabled: !canEdit || !hasSel });
      items.push({ label: 'Delete', hint: 'Del', run: deleteSelection, disabled: !canEdit || !hasSel });
      items.push({ sep: true });
      items.push({ label: 'Rotate 90°', hint: 'R', run: function () { rotateSelectionBy(90); }, disabled: !canEdit || !hasSel });
      items.push({ label: 'Rotate −90°', run: function () { rotateSelectionBy(-90); }, disabled: !canEdit || !hasSel });
      items.push({ label: 'Flip horizontal', run: function () { flipSelection(true); }, disabled: !canEdit || !hasSel });
      items.push({ label: 'Flip vertical', run: function () { flipSelection(false); }, disabled: !canEdit || !hasSel });
      items.push({ sep: true });
      items.push({ label: 'Bring to front', run: function () { arrangeSelection('front'); }, disabled: !canEdit || !hasSel });
      items.push({ label: 'Send to back', run: function () { arrangeSelection('back'); }, disabled: !canEdit || !hasSel });
      items.push({ label: 'Bring forward', run: function () { arrangeSelection('forward'); }, disabled: !canEdit || !hasSel });
      items.push({ label: 'Send backward', run: function () { arrangeSelection('backward'); }, disabled: !canEdit || !hasSel });
      items.push({ sep: true });
      items.push({ label: 'Properties', run: function () {
        setPanel(true);
        var inp = $('inspBody').querySelector('input, select');
        if (inp) inp.focus();
      }, disabled: !hasSel });
    } else {
      items.push({ label: 'Paste', hint: 'Ctrl+V', run: pasteClipboard, disabled: !canEdit || !clipboard });
      items.push({ label: 'Select all', hint: 'Ctrl+A', run: selectAll });
      if (canEdit) {
        items.push({ sep: true });
        if (state.editSub === 'floorplan') {
          items.push({ label: 'Add wall', run: function () { setTool('wall'); } });
          items.push({ label: 'Add room', run: function () { setTool('room'); } });
          items.push({ label: 'Add door', run: function () { setTool('door'); } });
          items.push({ label: 'Add window', run: function () { setTool('window'); } });
          items.push({ label: 'Add stairs', run: function () { setTool('stairs'); } });
        } else {
          items.push({ label: 'Add item…', run: function () { openFloatPanel(state.placingCategory || 'seating'); } });
        }
      }
    }
    m.innerHTML = '';
    items.forEach(function (it) {
      if (it.sep) {
        var hr = document.createElement('div');
        hr.className = 'ctx-sep';
        m.appendChild(hr);
        return;
      }
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'ctx-item' + (it.disabled ? ' disabled' : '');
      b.textContent = it.label;
      if (it.hint) {
        var h = document.createElement('span');
        h.className = 'ctx-hint';
        h.textContent = it.hint;
        b.appendChild(h);
      }
      if (!it.disabled) {
        b.addEventListener('click', function () {
          closeContextMenu();
          it.run();
        });
      }
      m.appendChild(b);
    });
    // Keep the menu on screen.
    m.classList.remove('hidden');
    var w = m.offsetWidth, hgt = m.offsetHeight;
    var x = clientX, y = clientY;
    if (x + w > window.innerWidth - 8) x = Math.max(8, window.innerWidth - w - 8);
    if (y + hgt > window.innerHeight - 8) y = Math.max(8, window.innerHeight - hgt - 8);
    m.style.left = x + 'px';
    m.style.top = y + 'px';
  }

  // ------------------------------------------------------- pointer input
  // All editing happens on the flat view: the pointer is raycast onto
  // the floor plane, and the tools edit the base file. The 3D view has
  // its own orbit controls inside the View and ignores these handlers.

  var drag = null; // {mode, startPlan, moved, ...}

  function viewDom() {
    return view ? view.getDomElement() : null;
  }

  function bindViewInput() {
    var el = viewDom();
    if (!el) return;
    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerup', onPointerUp);
    el.addEventListener('pointercancel', function () {
      drag = null;
      if (view) view.setRubberRect(null, null);
    });
    el.addEventListener('wheel', function (e) {
      if (!view || view.view !== 'flat') return; // 3D view: the orbit handler zooms
      e.preventDefault();
      view.zoomFlatAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.1 : 0.9);
    }, { passive: false });
    el.addEventListener('contextmenu', function (e) {
      e.preventDefault();
      if (!view || view.view !== 'flat') return;
      // A right click without a drag opens the menu; a right drag
      // pans (handled in onPointerDown/onPointerMove) and does not.
      if (rdown && !rdown.moved) {
        openContextMenu(e.clientX, e.clientY, pickAt(e.clientX, e.clientY));
      }
      rdown = null;
    });
    // Clicking anywhere outside the menu closes it.
    document.addEventListener('pointerdown', function (e) {
      var m = $('ctxMenu');
      if (m && !m.classList.contains('hidden') && !m.contains(e.target)) closeContextMenu();
    });
    el.addEventListener('dblclick', function () {
      if (state.wallChain) finishWallChain();
      else if (state.roomDraft) finishRoomDraft();
    });
  }

  /** Cancel a wall chain, room draft, or placement. */
  function cancelTransient() {
    state.wallChain = null;
    state.roomDraft = null;
    if (state.placing) { state.placing = null; renderFloatPanel(); }
    if (view) {
      view.setWallChain(null);
      view.setRoomDraft(null);
    }
    updateHint();
  }

  function onPointerDown(e) {
    if (!view || view.view !== 'flat') return;
    var el = viewDom();
    if (el) el.setPointerCapture(e.pointerId);
    var plan = view.screenToPlan(e.clientX, e.clientY);
    if (!plan) return;
    var alt = e.altKey;

    // Right button: a drag pans, a click (no drag) opens the menu.
    if (e.button === 2) {
      rdown = { x: e.clientX, y: e.clientY, moved: false };
      drag = { mode: 'rpan', last: { x: e.clientX, y: e.clientY } };
      if (el) el.style.cursor = 'grabbing';
      return;
    }

    // Alt + drag with Select and nothing selected = pan.
    if (alt && state.tool === 'select' && !state.selection.length) {
      drag = { mode: 'pan', last: { x: e.clientX, y: e.clientY } };
      if (el) el.style.cursor = 'grabbing';
      return;
    }
    if (state.tool === 'pan' || e.button === 1) {
      drag = { mode: 'pan', last: { x: e.clientX, y: e.clientY } };
      if (el) el.style.cursor = 'grabbing';
      return;
    }

    // Placement mode: click places a catalog item, tool stays armed.
    if (state.placing) {
      placeItemAt(plan);
      return;
    }

    if (state.tool === 'wall') {
      wallPointerDown(plan, e);
      return;
    }
    if (state.tool === 'room') {
      roomPointerDown(plan);
      return;
    }
    if (state.tool === 'door' || state.tool === 'window') {
      placeOpeningAt(plan, state.tool);
      return;
    }
    if (state.tool === 'stairs') {
      drag = { mode: 'stairs', start: plan, current: plan };
      return;
    }
    if (state.tool === 'erase') {
      var hit = pickAt(e.clientX, e.clientY);
      if (hit) { state.selection = [hit]; deleteSelection(); }
      return;
    }

    // Select tool (also the only tool in View mode).
    var hit2 = pickAt(e.clientX, e.clientY);
    if (e.shiftKey && hit2) {
      toggleSelect(hit2);
      return;
    }
    if (hit2) {
      var already = isSelected(hit2.kind, hit2.id);
      if (!already) selectOnly(hit2);
      // View mode: a tap on a device toggles it in Home Assistant.
      if (state.mode === 'view' && hit2.kind === 'item') {
        var item = findSelected('item', hit2.id);
        if (item && item.entity_id) { deviceTap(item); return; }
      }
      if (state.mode === 'edit') {
        drag = { mode: 'move', start: plan, last: plan, moved: false };
      }
    } else {
      selectOnly(null);
      drag = { mode: 'marquee', start: plan, current: plan };
    }
  }

  function onPointerMove(e) {
    if (!view || view.view !== 'flat') return;
    var plan = view.screenToPlan(e.clientX, e.clientY);
    updateCursorPos(plan);
    var el = viewDom();

    // Wall pencil preview (free angle; Shift constrains to 45°).
    if (state.wallChain) {
      var last = state.wallChain.points[state.wallChain.points.length - 1];
      state.wallChain.preview = wallSnapPoint(last, plan, e.shiftKey);
      view.setWallChain(state.wallChain);
      updateHint();
      return;
    }
    if (state.roomDraft) {
      state.roomDraft.preview = { x: G.snap(plan.x, state.grid), y: G.snap(plan.y, state.grid) };
      view.setRoomDraft(state.roomDraft);
      return;
    }

    if (!drag) {
      // Hover cursor: grab hand when Alt is held over empty space.
      if (el) {
        if (e.altKey && state.tool === 'select' && !state.selection.length) {
          el.style.cursor = 'grab';
        } else {
          el.style.cursor = state.tool === 'select' ? 'default' : 'crosshair';
        }
      }
      return;
    }

    if (drag.mode === 'pan') {
      view.panFlat(e.clientX - drag.last.x, e.clientY - drag.last.y);
      drag.last = { x: e.clientX, y: e.clientY };
      return;
    }
    if (drag.mode === 'rpan') {
      view.panFlat(e.clientX - drag.last.x, e.clientY - drag.last.y);
      drag.last = { x: e.clientX, y: e.clientY };
      if (rdown && Math.hypot(e.clientX - rdown.x, e.clientY - rdown.y) > 5) rdown.moved = true;
      return;
    }
    if (drag.mode === 'move') {
      if (!drag.moved) { snapshot(); drag.moved = true; }
      // Dragging snaps to the grid; arrow keys do not.
      var sx = G.snap(plan.x, state.grid) - G.snap(drag.last.x, state.grid);
      var sy = G.snap(plan.y, state.grid) - G.snap(drag.last.y, state.grid);
      if (sx !== 0 || sy !== 0) moveSelection(sx, sy, false);
      drag.last = plan;
      return;
    }
    if (drag.mode === 'marquee') {
      drag.current = plan;
      view.setRubberRect(drag.start, plan);
      return;
    }
    if (drag.mode === 'stairs') {
      drag.current = plan;
      view.setRubberRect(drag.start, plan);
      return;
    }
  }

  function onPointerUp(e) {
    if (!view || view.view !== 'flat') return;
    var plan = view.screenToPlan(e.clientX, e.clientY);
    var el = viewDom();
    if (el) el.style.cursor = 'default';
    // Wall pencil: a drag also places a segment (click places a point).
    if (state.wallChain && plan) {
      var last = state.wallChain.points[state.wallChain.points.length - 1];
      if (G.dist(plan.x, plan.y, last.x, last.y) > 0.05) wallPointerDown(plan, e);
    }
    if (!drag) return;

    if (drag.mode === 'rpan') {
      // Right-drag pan: clear the drag, but keep rdown so the
      // contextmenu event (which fires next) can tell a click from a drag.
      drag = null;
      return;
    }
    if (drag.mode === 'marquee') {
      view.setRubberRect(null, null);
      if (plan && Math.hypot(plan.x - drag.start.x, plan.y - drag.start.y) > 0.05) {
        selectInRect(drag.start, plan);
      }
      drag = null;
      return;
    }
    if (drag.mode === 'move') {
      if (drag.moved) saveLocal();
      drag = null;
      renderInspector();
      return;
    }
    if (drag.mode === 'stairs') {
      view.setRubberRect(null, null);
      if (plan) {
        var w = Math.abs(plan.x - drag.start.x), h = Math.abs(plan.y - drag.start.y);
        if (w > 0.3 && h > 0.3) {
          snapshot();
          var f = floor();
          f.stairs = f.stairs || [];
          f.stairs.push({
            id: G.uid('stairs'), name: 'Stairs',
            x: Math.min(drag.start.x, plan.x), y: Math.min(drag.start.y, plan.y),
            w: w, h: h, angle: 0, steps: Math.max(4, Math.round(h / 0.25)),
          });
          saveLocal();
          renderAll();
          toast('Stairs added');
        }
      }
      drag = null;
      return;
    }
    drag = null;
  }

  // ------------------------------------------------------------ wall pencil

  /** Snap a wall endpoint: grid snap, free angle, Shift -> 45° steps. */
  function wallSnapPoint(from, to, shift) {
    var p = { x: G.snap(to.x, state.grid), y: G.snap(to.y, state.grid) };
    if (shift) {
      var ang = Math.atan2(p.y - from.y, p.x - from.x) * 180 / Math.PI;
      var snapped = G.snapAngle(ang, 45);
      var len = G.dist(from.x, from.y, p.x, p.y);
      var a = snapped * Math.PI / 180;
      p = {
        x: G.snap(from.x + Math.cos(a) * len, state.grid),
        y: G.snap(from.y + Math.sin(a) * len, state.grid),
      };
    }
    return p;
  }

  function wallPointerDown(plan, e) {
    var p = { x: G.snap(plan.x, state.grid), y: G.snap(plan.y, state.grid) };
    if (!state.wallChain) {
      state.wallChain = { points: [p], preview: null };
      updateHint();
      if (view) view.setWallChain(state.wallChain);
      return;
    }
    var last = state.wallChain.points[state.wallChain.points.length - 1];
    var next = wallSnapPoint(last, plan, e.shiftKey);
    if (G.dist(last.x, last.y, next.x, next.y) < 0.05) return; // too short
    snapshot();
    floor().walls.push({
      id: G.uid('wall'), x1: last.x, y1: last.y, x2: next.x, y2: next.y,
      thickness: 0.09, exterior: false,
    });
    state.wallChain.points.push(next);
    saveLocal();
    renderAll();
  }

  /** Finish the wall chain (double-click or Esc). */
  function finishWallChain() {
    state.wallChain = null;
    updateHint();
    if (view) view.setWallChain(null);
  }

  function roomPointerDown(plan) {
    var p = { x: G.snap(plan.x, state.grid), y: G.snap(plan.y, state.grid) };
    if (!state.roomDraft) {
      state.roomDraft = { points: [p], preview: null };
      if (view) view.setRoomDraft(state.roomDraft);
      return;
    }
    var pts = state.roomDraft.points;
    var first = pts[0];
    if (pts.length >= 3 && G.dist(p.x, p.y, first.x, first.y) < 0.15) {
      finishRoomDraft();
      return;
    }
    pts.push(p);
    if (view) view.setRoomDraft(state.roomDraft);
  }

  function finishRoomDraft() {
    var pts = state.roomDraft.points;
    state.roomDraft = null;
    if (view) view.setRoomDraft(null);
    if (pts.length < 3) return;
    snapshot();
    var f = floor();
    var room = {
      id: G.uid('room'),
      name: 'Room ' + (f.rooms.length + 1),
      points: pts.map(function (p) { return [p[0], p[1]]; }),
    };
    f.rooms.push(room);
    state.selection = [{ kind: 'room', id: room.id }];
    saveLocal();
    renderAll();
    toast('Room added — rename it in the inspector');
  }

  function placeOpeningAt(plan, type) {
    var f = floor();
    // Find the nearest wall within tolerance.
    var best = null, bestD = Infinity;
    f.walls.forEach(function (w) {
      var d = G.distToSegment(plan.x, plan.y, w.x1, w.y1, w.x2, w.y2);
      if (d < bestD) { bestD = d; best = w; }
    });
    if (!best || bestD > 0.3) {
      toast('Click on a wall to place a ' + type);
      return;
    }
    var len = G.wallLength(best);
    var t = G.clamp(((plan.x - best.x1) * (best.x2 - best.x1) + (plan.y - best.y1) * (best.y2 - best.y1)) / (len * len), 0, 1);
    var ol = type === 'door' ? 0.9 : 1.2;
    var cx = best.x1 + (best.x2 - best.x1) * t;
    var cy = best.y1 + (best.y2 - best.y1) * t;
    var ang = G.wallAngleDeg(best);
    var ux = Math.cos(ang * Math.PI / 180), uy = Math.sin(ang * Math.PI / 180);
    var sx = cx - ux * ol / 2, sy = cy - uy * ol / 2;
    // Clamp inside the wall.
    var t0 = ((sx - best.x1) * ux + (sy - best.y1) * uy);
    if (t0 < 0) { sx = best.x1; sy = best.y1; }
    if (t0 + ol > len) { sx = best.x2 - ux * ol; sy = best.y2 - uy * ol; }
    snapshot();
    var opening = {
      id: G.uid(type), type: type,
      x: Math.round(sx * 1000) / 1000, y: Math.round(sy * 1000) / 1000,
      length: ol, angle: Math.round(ang), swing: 'cw',
    };
    f.openings.push(opening);
    state.selection = [{ kind: 'opening', id: opening.id }];
    saveLocal();
    renderAll();
    toast((type === 'door' ? 'Door' : 'Window') + ' added');
  }

  function placeItemAt(plan) {
    var type = Catalog.getType(state.placing);
    if (!type) { state.placing = null; return; }
    snapshot();
    var item = {
      id: G.uid('item'), type: type.id, name: type.name,
      category: type.category,
      x: G.snap(plan.x - type.w / 2, state.grid),
      y: G.snap(plan.y - type.h / 2, state.grid),
      w: type.w, h: type.h, angle: 0,
      height: type.height != null ? type.height : 0.6,
    };
    floor().items.push(item);
    state.selection = [{ kind: 'item', id: item.id }];
    saveLocal();
    renderAll();
    // Tool stays armed: click again to place another of the same type.
  }

  /** A device item was tapped in View mode (flat view or 3D). */
  function deviceTap(item) {
    if (HA.connected()) {
      HA.toggle(item.entity_id);
      toast(item.name + ': toggling…');
      setTimeout(function () { if (view) view.refreshDevices(); }, 900);
    } else {
      var st = HA.entityLabel(item.entity_id);
      toast(item.name + ' — not connected to Home Assistant. Open this in HA to control it.' +
        (st ? ' (last known: ' + st + ')' : ''), 4000);
    }
  }

  // ------------------------------------------------------------ inspector

  // Item 16: keep the inspector input focused across rebuilds.
  // renderInspector rebuilds the DOM (innerHTML), which destroys
  // the focused input — so an angle change via the spinner would
  // drop focus and the next arrow key would move the object
  // instead of changing the angle. Capture the focused field
  // (by id or data-f label) and cursor, rebuild, then restore it.
  function renderInspector() {
    var body = $('inspBody');
    var ae = document.activeElement;
    var focusKey = null, selStart = null, selEnd = null;
    if (ae && body && body.contains(ae)) {
      focusKey = ae.id || ae.getAttribute('data-f');
      try {
        if (ae.selectionStart != null) { selStart = ae.selectionStart; selEnd = ae.selectionEnd; }
      } catch (e) { /* number inputs have no text selection */ }
    }
    renderInspectorInner();
    if (focusKey && body) {
      var els = body.querySelectorAll('input, select, textarea');
      for (var i = 0; i < els.length; i++) {
        if (els[i].id === focusKey || els[i].getAttribute('data-f') === focusKey) {
          els[i].focus();
          if (selStart != null && els[i].setSelectionRange) {
            try { els[i].setSelectionRange(selStart, selEnd); } catch (e) { /* number inputs */ }
          }
          break;
        }
      }
    }
  }

  function renderInspectorInner() {
    var body = $('inspBody');
    var f = floor();
    // Floor section (with Delete floor) shows only when nothing is selected.
    $('floorSection').classList.toggle('hidden', state.selection.length > 0);
    $('floorStats').innerHTML =
      'Walls: ' + f.walls.length + '<br>Rooms: ' + f.rooms.length +
      '<br>Openings: ' + f.openings.length + '<br>Items: ' + f.items.length;
    $('btnDeleteFloor').disabled = state.data.floors.length <= 1;
    updateWallHeightUI(); // item 17: floor panel input + status bar
    $('jsonPre').textContent = JSON.stringify(state.data, null, 1).slice(0, 6000);

    if (!state.selection.length) {
      body.innerHTML = '<div class="empty-note">Nothing selected.<br>Click a wall, room, door, window or item to see its options here. ' +
        'The floor itself is selected — its details are below.</div>';
      return;
    }
    if (state.selection.length > 1) {
      body.innerHTML =
        '<div class="insp-title">' + state.selection.length + ' things selected</div>' +
        '<div class="insp-sub">' + state.selection.map(function (s) { return s.kind; }).join(', ') + '</div>' +
        '<div class="field-row">' +
        '<button class="btn" id="inspRotate">Rotate 90°</button>' +
        '<button class="btn" id="inspDup">Duplicate</button>' +
        '<button class="btn danger" id="inspDel">Delete</button>' +
        '</div>';
      $('inspRotate').onclick = rotateSelection;
      $('inspDup').onclick = duplicateSelection;
      $('inspDel').onclick = deleteSelection;
      return;
    }
    var sel = state.selection[0];
    var obj = findSelected(sel.kind, sel.id);
    if (!obj) { body.innerHTML = ''; return; }
    renderSingleInspector(body, sel, obj);
  }

  function numField(label, value, step, onChange) {
    return '<div class="field"><label>' + label + '</label>' +
      '<input type="number" step="' + (step || 0.05) + '" value="' + value + '" data-f="' + label + '"></div>';
  }

  function renderSingleInspector(body, sel, obj) {
    var html = '';
    if (sel.kind === 'item') {
      var type = Catalog.getType(obj.type);
      html += '<div class="insp-title">' + escapeHtml(obj.name) + '</div>' +
        '<div class="insp-sub">' + (type ? type.name : obj.type) + ' · ' + escapeHtml(obj.category || '') +
        (obj.entity_id ? ' · <span title="Home Assistant entity">' + escapeHtml(obj.entity_id) + '</span>' : '') + '</div>' +
        '<div class="field"><label>Name</label><input type="text" id="inspName" value="' + escapeHtml(obj.name) + '"></div>' +
        numField('Width (m)', obj.w) + numField('Depth (m)', obj.h) +
        numField('Height (m)', Scene ? Scene.effectiveHeight(obj) : (obj.height || 0.6)) +
        numField('Angle (°)', obj.angle || 0, 1) +
        numField('X (m)', Math.round(obj.x * 100) / 100) + numField('Y (m)', Math.round(obj.y * 100) / 100);
      if (obj.entity_id) {
        html += '<div class="field"><label>HA state</label><input type="text" value="' +
          escapeHtml(HA.entityLabel(obj.entity_id) || 'unknown') + '" disabled></div>';
      }
    } else if (sel.kind === 'wall') {
      var len = G.wallLength(obj);
      html += '<div class="insp-title">Wall</div>' +
        '<div class="insp-sub">Length ' + fmtLen(len) + ' · angle ' + G.formatAngle(G.wallAngleDeg(obj)) + '</div>' +
        numField('Length (m)', Math.round(len * 100) / 100) +
        numField('Thickness (m)', obj.thickness, 0.01) +
        '<div class="field"><label>Exterior</label><input type="checkbox" id="inspExterior"' +
        (obj.exterior ? ' checked' : '') + '></div>';
    } else if (sel.kind === 'opening') {
      html += '<div class="insp-title">' + (obj.type === 'door' ? 'Door' : 'Window') + '</div>' +
        '<div class="insp-sub">On a wall · length ' + fmtLen(obj.length) + '</div>' +
        numField('Length (m)', obj.length) +
        numField('Angle (°)', obj.angle, 1);
      if (obj.type === 'door') {
        html += '<div class="field"><label>Swing</label><select id="inspSwing">' +
          '<option value="cw"' + (obj.swing !== 'ccw' ? ' selected' : '') + '>Clockwise</option>' +
          '<option value="ccw"' + (obj.swing === 'ccw' ? ' selected' : '') + '>Counter-clockwise</option>' +
          '</select></div>';
      }
    } else if (sel.kind === 'room') {
      html += '<div class="insp-title">' + escapeHtml(obj.name) + '</div>' +
        '<div class="insp-sub">Room · ' + obj.points.length + ' corners</div>' +
        '<div class="field"><label>Name</label><input type="text" id="inspName" value="' + escapeHtml(obj.name) + '"></div>' +
        '<div class="field"><label>HA area</label><input type="text" id="inspArea" value="' +
        escapeHtml(obj.area_id || '') + '" placeholder="e.g. living_room"></div>';
    } else if (sel.kind === 'stairs') {
      html += '<div class="insp-title">Stairs</div>' +
        '<div class="insp-sub">' + (obj.steps || 10) + ' steps</div>' +
        numField('Width (m)', obj.w) + numField('Depth (m)', obj.h) +
        numField('Steps', obj.steps || 10, 1) + numField('Angle (°)', obj.angle || 0, 1);
    }
    html += '<div class="field-row">' +
      '<button class="btn" id="inspRotate">Rotate 90°</button>' +
      '<button class="btn" id="inspDup">Duplicate</button>' +
      '<button class="btn danger" id="inspDel">Delete</button>' +
      '</div>';
    body.innerHTML = html;

    $('inspRotate').onclick = rotateSelection;
    $('inspDup').onclick = duplicateSelection;
    $('inspDel').onclick = deleteSelection;

    var nameEl = $('inspName');
    if (nameEl) nameEl.onchange = function () { snapshot(); obj.name = nameEl.value; saveLocal(); renderAll(); };
    var areaEl = $('inspArea');
    if (areaEl) areaEl.onchange = function () { snapshot(); obj.area_id = areaEl.value || undefined; saveLocal(); renderAll(); };
    var extEl = $('inspExterior');
    if (extEl) extEl.onchange = function () { snapshot(); obj.exterior = extEl.checked; saveLocal(); renderAll(); };
    var swingEl = $('inspSwing');
    if (swingEl) swingEl.onchange = function () { snapshot(); obj.swing = swingEl.value; saveLocal(); renderAll(); };

    // Number fields: label text is the key ("Width (m)" etc.).
    body.querySelectorAll('input[type="number"]').forEach(function (input) {
      input.onchange = function () {
        var v = parseFloat(input.value);
        if (isNaN(v)) return;
        snapshot();
        applyNumberField(sel, obj, input.getAttribute('data-f'), v);
        saveLocal();
        renderAll();
      };
    });
  }

  function applyNumberField(sel, obj, label, v) {
    if (label === 'Width (m)') obj.w = Math.max(0.05, v);
    else if (label === 'Depth (m)') obj.h = Math.max(0.05, v);
    else if (label === 'Angle (°)') obj.angle = ((v % 360) + 360) % 360;
    else if (label === 'X (m)') obj.x = v;
    else if (label === 'Y (m)') obj.y = v;
    else if (label === 'Length (m)') {
      if (sel.kind === 'wall') {
        // Scale the wall to the new length, keeping its start point.
        var ang = G.wallAngleDeg(obj) * Math.PI / 180;
        obj.x2 = obj.x1 + Math.cos(ang) * v;
        obj.y2 = obj.y1 + Math.sin(ang) * v;
      } else if (sel.kind === 'opening') {
        // Keep the opening on its wall: clamp to the wall's length.
        var info = G.findWallForOpening(obj, floor().walls);
        var maxLen = info ? Math.max(0.2, info.len - info.t0) : v;
        obj.length = Math.max(0.2, Math.min(v, maxLen));
      }
    }
    else if (label === 'Height (m)') obj.height = Math.max(0.05, v);
    else if (label === 'Thickness (m)') obj.thickness = Math.max(0.03, v);
    else if (label === 'Steps') obj.steps = Math.max(2, Math.round(v));
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // ------------------------------------------------------- debug log

  /** Render the recent log lines in the inspector's Debug log section
   * (newest first). Called on every render and on a short interval,
   * so new entries appear while the app runs. */
  function renderLog() {
    var el = $('logLines');
    if (!el) return;
    var entries = Log.entries();
    if (!entries.length) {
      el.textContent = 'No log entries yet.';
      return;
    }
    var lines = entries.slice(-20).reverse().map(function (e) {
      var t = (e.ts || '').slice(11, 19);
      var name = e.name ? ' [' + e.name + ']' : '';
      return t + ' ' + e.level.toUpperCase() + name + ' ' + e.message;
    });
    el.textContent = lines.join('\n');
  }

  // ------------------------------------------------------- rail & float panel

  var ICONS = {
    select: '<svg viewBox="0 0 24 24"><path d="M6 3l12 9-5 1-2 5z"/></svg>',
    pan: '<svg viewBox="0 0 24 24"><path d="M8 12V6a1.5 1.5 0 013 0v5V4.5a1.5 1.5 0 013 0V11v-.5a1.5 1.5 0 013 0V13a6 6 0 01-6 6h-1a6 6 0 01-5-2.7L3.6 13a1.4 1.4 0 012.3-1.6L8 13.5z"/></svg>',
    wall: '<svg viewBox="0 0 24 24"><path d="M4 18h16M7 18V8m10 10V8M7 8h10"/></svg>',
    room: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="1"/></svg>',
    door: '<svg viewBox="0 0 24 24"><path d="M6 20V6a2 2 0 012-2h8a2 2 0 012 2v14M6 20h12M14 12h.01"/></svg>',
    window: '<svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="14" rx="1"/><path d="M12 5v14M4 12h16"/></svg>',
    stairs: '<svg viewBox="0 0 24 24"><path d="M4 20h4v-4h4v-4h4V8h4"/></svg>',
    erase: '<svg viewBox="0 0 24 24"><path d="M5 15l8-8 4 4-5 5H9l-4 3zM8 20h12"/></svg>',
    category: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/></svg>',
  };

  function railButton(id, icon, label, onClick) {
    var b = document.createElement('button');
    b.className = 'rail-btn';
    b.dataset.tool = id;
    b.title = label;
    b.innerHTML = icon + '<span>' + label + '</span>';
    b.onclick = onClick;
    return b;
  }

  function renderRail() {
    var rail = $('rail');
    rail.innerHTML = '';
    // Select + Pan are always available.
    rail.appendChild(railButton('select', ICONS.select, 'Select', function () { setTool('select'); }));
    rail.appendChild(railButton('pan', ICONS.pan, 'Pan', function () { setTool('pan'); }));
    rail.appendChild(Object.assign(document.createElement('div'), { className: 'rail-sep' }));

    if (state.mode === 'edit' && state.editSub === 'floorplan') {
      rail.appendChild(Object.assign(document.createElement('div'), { className: 'rail-label', textContent: 'Structure' }));
      rail.appendChild(railButton('wall', ICONS.wall, 'Wall', function () { setTool('wall'); }));
      rail.appendChild(railButton('room', ICONS.room, 'Room', function () { setTool('room'); }));
      rail.appendChild(railButton('door', ICONS.door, 'Door', function () { setTool('door'); }));
      rail.appendChild(railButton('window', ICONS.window, 'Window', function () { setTool('window'); }));
      rail.appendChild(railButton('stairs', ICONS.stairs, 'Stairs', function () { setTool('stairs'); }));
      rail.appendChild(Object.assign(document.createElement('div'), { className: 'rail-sep' }));
      rail.appendChild(railButton('erase', ICONS.erase, 'Erase', function () { setTool('erase'); }));
    } else if (state.mode === 'edit' && state.editSub === 'appliances') {
      rail.appendChild(Object.assign(document.createElement('div'), { className: 'rail-label', textContent: 'Add' }));
      Catalog.CATEGORIES.forEach(function (cat) {
        rail.appendChild(railButton('cat:' + cat.id, ICONS.category, cat.name, function () { openFloatPanel(cat.id); }));
      });
      rail.appendChild(Object.assign(document.createElement('div'), { className: 'rail-sep' }));
      rail.appendChild(railButton('erase', ICONS.erase, 'Erase', function () { setTool('erase'); }));
    }
    // View mode: Select + Pan only (the plan is read-only, devices tappable).
    updateRailActive();
  }

  function updateRailActive() {
    document.querySelectorAll('#rail .rail-btn').forEach(function (b) {
      var active = false;
      if (state.placing && b.dataset.tool === 'cat:' + state.placingCategory) active = true;
      else if (!state.placing && b.dataset.tool === state.tool) active = true;
      b.classList.toggle('active', active);
    });
  }

  function setTool(tool) {
    state.tool = tool;
    state.placing = null;
    state.wallChain = null;
    state.roomDraft = null;
    $('floatPanel').classList.add('hidden');
    if (view) {
      view.setWallChain(null);
      view.setRoomDraft(null);
      view.setPanMode(tool === 'pan');
    }
    updateRailActive();
    updateHint();
  }

  // Floating type panel: 5-wide grid, opens right of the rail.
  function openFloatPanel(categoryId) {
    var cat = Catalog.getCategory(categoryId);
    if (!cat) return;
    state.placingCategory = categoryId;
    $('floatTitle').textContent = cat.name;
    var body = $('floatBody');
    body.innerHTML = '';
    cat.types.forEach(function (t) {
      var cell = document.createElement('button');
      cell.className = 'type-cell';
      cell.title = t.name + ' — ' + t.w + ' × ' + t.h + ' m';
      cell.innerHTML = '<span class="glyph"><svg viewBox="0 0 24 24">' +
        '<rect x="3" y="5" width="18" height="14" rx="2" fill="' + t.color + '" stroke="#1f2937" stroke-opacity="0.4"/></svg></span>' +
        '<span class="tname">' + t.name + '</span>';
      cell.onclick = function () {
        state.placing = t.id;
        state.tool = 'select';
        document.querySelectorAll('.type-cell').forEach(function (c) { c.classList.remove('active'); });
        cell.classList.add('active');
        updateRailActive();
        updateHint();
        showHintPill('Click the plan to place a ' + t.name + ' — click again for another. Esc to stop.');
      };
      body.appendChild(cell);
    });
    $('floatPanel').classList.remove('hidden');
    updateRailActive();
  }

  function renderFloatPanel() {
    if (state.placingCategory && !state.placing) {
      // Keep the panel open on the last category.
    } else if (!state.placing) {
      $('floatPanel').classList.add('hidden');
    }
  }

  // ------------------------------------------------------- floor tabs & modes

  function renderFloorTabs() {
    var tabs = $('floorTabs');
    tabs.innerHTML = '';
    state.data.floors.forEach(function (f, i) {
      var b = document.createElement('button');
      b.className = 'floor-tab' + (i === state.floorIndex ? ' active' : '');
      b.textContent = f.name;
      b.onclick = function () {
        state.floorIndex = i;
        state.selection = [];
        fitView();
        renderAll();
      };
      tabs.appendChild(b);
    });
    $('btnAddFloor').disabled = state.mode === 'edit' && state.editSub === 'appliances';
    $('btnRenameFloor').disabled = state.mode === 'edit' && state.editSub === 'appliances';
  }

  function setMode(mode, sub) {
    state.mode = mode;
    if (sub) state.editSub = sub;
    state.selection = [];
    state.placing = null;
    state.wallChain = null;
    state.roomDraft = null;
    $('modeView').classList.toggle('active', mode === 'view');
    $('modeView').setAttribute('aria-selected', mode === 'view' ? 'true' : 'false');
    $('modeEdit').classList.toggle('active', mode === 'edit');
    $('modeEdit').setAttribute('aria-selected', mode === 'edit' ? 'true' : 'false');
    $('editSubs').classList.toggle('hidden', mode !== 'edit');
    $('subFloorplan').classList.toggle('active', state.editSub === 'floorplan');
    $('subAppliances').classList.toggle('active', state.editSub === 'appliances');
    $('lockBadge').classList.toggle('hidden', !(mode === 'edit' && state.editSub === 'appliances'));
    $('view3dControls').classList.toggle('hidden', mode !== 'view');
    $('modeLabel').textContent = mode === 'view' ? 'View' : (state.editSub === 'floorplan' ? 'Edit · Floorplan' : 'Edit · Appliances');
    setTool('select');
    applyViewMode();
    renderFloorTabs();
    renderRail();
    renderInspector();
    updateHint();
    renderAll();
    saveUIState(); // item 20: remember the mode/sub-mode
  }

  // ------------------------------------------------------------- hints

  function showHintPill(text) {
    var el = $('hintPill');
    el.textContent = text;
    el.classList.remove('hidden');
    clearTimeout(showHintPill._t);
    showHintPill._t = setTimeout(function () { el.classList.add('hidden'); }, 3500);
  }

  function updateHint() {
    var h = '';
    if (state.mode === 'view') {
      h = 'View mode — drag to orbit in 3D, click a device to control it. Switch to Edit to change the plan.';
    } else if (state.placing) {
      var t = Catalog.getType(state.placing);
      h = 'Placing ' + (t ? t.name : '') + ' — click the plan to place. Esc or right-click to stop.';
    } else if (state.wallChain) {
      h = 'Wall pencil — click to place the next point. Free angle — hold Shift for 45°. Esc or double-click to finish.';
    } else if (state.tool === 'wall') {
      h = 'Wall — click to start, then click each next point. Free angle — hold Shift for 45°.';
    } else if (state.tool === 'room') {
      h = 'Room — click each corner, double-click to close the polygon.';
    } else if (state.tool === 'door' || state.tool === 'window') {
      h = 'Click on a wall to place a ' + state.tool + '.';
    } else if (state.tool === 'stairs') {
      h = 'Stairs — drag a rectangle on the plan.';
    } else if (state.tool === 'erase') {
      h = 'Erase — click a wall, room, item or opening to delete it.';
    } else if (state.tool === 'pan') {
      h = 'Pan — drag to move the plan. Wheel zooms.';
    } else {
      h = 'Select — click to select, drag to move, Shift-click or drag a box to select several. Hold Alt + drag to pan.';
    }
    $('hint').textContent = h;
    $('nudgeHint').textContent = '←↑↓→ nudge ' + fmtNudge(nudgeStep()) + ' · no snap';
  }

  function updateCursorPos(plan) {
    if (!plan) { $('cursorPos').textContent = ''; return; }
    $('cursorPos').textContent = fmtLen(plan.x) + ' × ' + fmtLen(plan.y);
  }

  // ------------------------------------------------------------- keyboard

  function bindKeyboard() {
    document.addEventListener('keydown', function (e) {
      var tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
      // Item 16: also guard on the actually-focused element. When an
      // inspector input has focus, arrow keys belong to that input
      // (changing its value) — they must never move the selection.
      var ae = document.activeElement;
      if (ae) {
        var aTag = (ae.tagName || '').toLowerCase();
        if (aTag === 'input' || aTag === 'select' || aTag === 'textarea' || ae.isContentEditable) return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo(); else undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
        e.preventDefault(); copySelection(); return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'x') {
        e.preventDefault(); cutSelection(); return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
        e.preventDefault(); pasteClipboard(); return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault(); duplicateSelection(); return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault(); selectAll(); return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === ']') {
        e.preventDefault(); arrangeSelection(e.shiftKey ? 'front' : 'forward'); return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === '[') {
        e.preventDefault(); arrangeSelection(e.shiftKey ? 'back' : 'backward'); return;
      }
      if (e.key === 'Escape') {
        if (isContextMenuOpen()) { closeContextMenu(); return; }
        if (isStyleListOpen()) { closeStyleList(); return; }
        if (state.wallChain || state.roomDraft || state.placing) { cancelTransient(); return; }
        selectOnly(null);
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (state.selection.length && state.mode === 'edit') { e.preventDefault(); deleteSelection(); }
        return;
      }
      if (e.key.toLowerCase() === 'r' && state.selection.length && state.mode === 'edit') {
        rotateSelection();
        return;
      }
      // Item 19: F or Home fits the whole model in view.
      if ((e.key.toLowerCase() === 'f' || e.key === 'Home') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        fitView();
        updateBottomBar();
        saveUIState();
        return;
      }
      var step = nudgeStep();
      var dx = 0, dy = 0;
      if (e.key === 'ArrowLeft') dx = -step;
      else if (e.key === 'ArrowRight') dx = step;
      else if (e.key === 'ArrowUp') dy = -step;
      else if (e.key === 'ArrowDown') dy = step;
      else return;
      e.preventDefault();
      if (state.mode === 'edit') nudgeSelection(dx, dy);
    });
  }

  // ------------------------------------------------------------- render all

  function renderAll() {
    renderFloorTabs();
    renderRail();
    renderInspector();
    renderLog();
    updateHint();
    updateUndoButtons();
    if (view) {
      view.setData(floor(), currentGhost());
      view.setSelection(state.selection);
      view.setWallChain(state.wallChain);
      view.setRoomDraft(state.roomDraft);
    }
  }

  // ------------------------------------------------------------------ init

  function init() {
    viewEl = $('view3d');

    // The single view: one renderer, one scene, two cameras. If
    // Three.js or WebGL is unavailable the View degrades to a flat
    // logical fallback (no rendering) and the app keeps working.
    if (global.THREE && global.HomemakerView3D) {
      try {
        view = new global.HomemakerView3D(viewEl, {
          onDeviceTap: function (entityId) {
            var item = floor().items.find(function (i) { return i.entity_id === entityId; });
            if (item) deviceTap(item);
          },
        });
      } catch (err) {
        view = null;
      }
    }
    if (view && !view.available) {
      // No WebGL: the flat view is the fallback.
      state.view3dOn = false;
    }
    if (!view) {
      viewEl.innerHTML = '<div class="empty-note" style="padding:24px">The 3D view needs Three.js (vendor/three.min.js) and WebGL. ' +
        'It may have failed to load — check the file is present.</div>';
    }
    bindViewInput();
    bindKeyboard();
    // Item 20: read the saved UI state before anything applies it
    // (style/theme read it in initStylePicker/initTheme; the rest
    // is applied after the plan loads).
    savedUI = loadUIState();
    initStylePicker(); // sets the saved style before the first scene build
    initTheme(); // restores the saved theme (light by default)
    initBottomBar(); // item 19: Fit, view cube, zoom readout
    // Item 20: Reset UI restores the defaults; the plan is untouched.
    $('btnResetUI').onclick = resetUI;
    // Item 20: persist the UI state — on a 1s interval (the camera
    // moves continuously) and when leaving the page.
    setInterval(saveUIState, 1000);
    window.addEventListener('pagehide', saveUIState);
    window.addEventListener('beforeunload', saveUIState);

    // The logger's context: every entry carries the current style,
    // view, mode and floor, so a log line is debuggable on its own.
    Log.setContext(function () {
      var f = null;
      try { f = state.data ? state.data.floors[state.floorIndex] : null; } catch (e) {}
      return {
        style: M3D ? M3D.getStyle() : 'sims',
        view: view ? view.view : 'flat',
        mode: state.mode,
        floor: f ? f.name : '',
      };
    });
    // Refresh the Debug log section while the app runs.
    setInterval(renderLog, 2000);
    $('btnCopyLog').onclick = function () {
      Log.copy().then(function (ok) { toast(ok ? 'Log copied' : 'Could not copy the log'); });
    };
    $('btnDownloadLog').onclick = function () {
      toast(Log.download() ? 'Log downloaded' : 'Could not download the log');
    };

    $('modeView').onclick = function () { setMode('view'); };
    $('modeEdit').onclick = function () { setMode('edit'); };
    $('subFloorplan').onclick = function () { setMode('edit', 'floorplan'); };
    $('subAppliances').onclick = function () { setMode('edit', 'appliances'); };

    $('btnUndo').onclick = undo;
    $('btnRedo').onclick = redo;
    $('btnUnits').onclick = function () {
      state.units = state.units === 'metric' ? 'imperial' : 'metric';
      $('btnUnits').textContent = state.units === 'metric' ? 'm' : 'ft';
      updateHint();
      renderInspector();
    };
    $('gridSelect').onchange = function () {
      state.grid = parseFloat($('gridSelect').value);
      if (view) view.setGridStep(state.grid);
    };

    $('btnAddFloor').onclick = function () {
      snapshot();
      var f = newEmptyFloor('Floor ' + (state.data.floors.length + 1), state.data.floors.length);
      state.data.floors.push(f);
      state.floorIndex = state.data.floors.length - 1;
      saveLocal();
      renderAll();
    };
    $('btnRenameFloor').onclick = function () {
      var f = floor();
      var name = window.prompt('Floor name', f.name);
      if (name) { snapshot(); f.name = name; saveLocal(); renderAll(); }
    };
    $('btnDeleteFloor').onclick = function () {
      if (state.data.floors.length <= 1) return;
      snapshot();
      state.data.floors.splice(state.floorIndex, 1);
      state.floorIndex = Math.max(0, state.floorIndex - 1);
      saveLocal();
      fitView();
      renderAll();
      toast('Floor deleted');
    };

    $('btnExport').onclick = exportData;
    $('btnSave').onclick = saveToHub;
    $('btnImport').onclick = function () { $('fileImport').click(); };
    $('fileImport').onchange = function () {
      if ($('fileImport').files[0]) importData($('fileImport').files[0]);
      $('fileImport').value = '';
    };

    $('btnView2d').onclick = function () { state.view3dOn = false; applyViewMode(); saveUIState(); };
    $('btnView3d').onclick = function () { state.view3dOn = true; applyViewMode(); saveUIState(); };
    $('btnLowWalls').onclick = function () {
      state.lowWalls = !state.lowWalls;
      $('btnLowWalls').classList.toggle('active', state.lowWalls);
      if (view) view.setLowWalls(state.lowWalls);
      saveUIState();
    };

    // Item 18: ceiling toggle (view bar). Default hidden; when
    // shown, tall furniture is cut at the ceiling plane.
    $('btnCeiling').onclick = function () {
      var on = !(view && view.isCeilingVisible());
      if (view) view.setCeilingVisible(on);
      $('btnCeiling').classList.toggle('active', on);
      Log.event('view', 'Ceiling ' + (on ? 'shown' : 'hidden'));
      saveUIState();
    };

    // Item 17: wall height input (floor panel). Metric/imperial
    // aware; undoable; the walls (and the ceiling, item 18)
    // rebuild immediately from the stored wallHeight.
    $('inspWallHeight').onchange = function () {
      var v = parseFloat($('inspWallHeight').value);
      if (isNaN(v)) { updateWallHeightUI(); return; }
      setWallHeight(state.units === 'imperial' ? v * 0.3048 : v);
    };

    $('btnPanel').onclick = function () { setPanel(!panelVisible); };
    $('btnTheme').onclick = function () { applyTheme(!state.dark); };
    $('btnClosePanel').onclick = function () { setPanel(false); };
    $('edgeTab').onclick = function () { setPanel(true); };
    $('floatClose').onclick = function () {
      $('floatPanel').classList.add('hidden');
      state.placing = null;
      updateRailActive();
      updateHint();
    };

    HA.onChange(function (connected) {
      if (connected) toast('Connected to Home Assistant');
      if (view) view.refreshDevices();
      renderInspector();
    });
    // A card wrapper may hand us hass later; poll gently for it.
    var hassPoll = setInterval(function () {
      if (global.hass && !HA.connected()) HA.connect(global.hass);
      else if (HA.connected()) clearInterval(hassPoll);
    }, 2000);

    global.addEventListener('resize', function () { if (view) view.resize(); });

    loadData().then(function (source) {
      if (view) view.resize();
      // Item 20: restore the saved UI state (view, mode, floor,
      // camera, panels) so Zav lands where he left off. With no
      // saved UI state, fit the model and start in View mode.
      if (savedUI) {
        applyUIState(savedUI);
        if (!savedUI.camera) fitView();
      } else {
        fitView();
        setMode('view'); // View is the default.
      }
      renderAll();
      updateBottomBar();
      Log.event('load', 'loaded from ' + source);
      if (source === 'hub') { toast('Loaded your saved plan from the hub'); setSaveStatus('Saved to the hub'); }
      else if (source === 'local') toast('Loaded your saved plan from this browser');
    });
  }

  // Public API: a Lovelace card wrapper calls Homemaker.connect(hass).
  global.Homemaker = {
    connect: HA.connect,
    version: 1,
  };

  // Test hook for the headless smoke test: jsdom has no WebGL, so
  // pointer picking cannot run there. The smoke test drives editing
  // through these instead of synthetic pointer events.
  global.HomemakerApp = {
    data: function () { return state.data; },
    floor: floor,
    view: function () { return view; },
    selection: function () { return state.selection; },
    select: function (kind, id) { selectOnly({ kind: kind, id: id }); },
    selectAll: selectAll,
    copy: copySelection,
    paste: pasteClipboard,
    cut: cutSelection,
    duplicate: duplicateSelection,
    arrange: arrangeSelection,
    rotate: rotateSelectionBy,
    flip: flipSelection,
    del: deleteSelection,
    move: moveSelection,
    undo: undo,
    redo: redo,
    setStyle: function (id) { applyStyle(id); },
    getStyle: function () { return M3D ? M3D.getStyle() : 'sims'; },
    setTheme: applyTheme,
    getTheme: function () { return state.dark ? 'dark' : 'light'; },
    openMenu: function (x, y, hit) { openContextMenu(x, y, hit); },
    closeMenu: closeContextMenu,
    menuOpen: isContextMenuOpen,
    reload: loadData,
    render: renderAll,
    log: function () { return Log.entries(); },
    logEvent: function (name, msg) { Log.event(name, msg); },
    logFlush: function () { return Log.flush(); },
    nudgeStep: nudgeStep,
    setFlatZoom: function (px) { if (view) view.flat.pxPerM = px; },
    getFlatZoom: function () { return view ? view.flat.pxPerM : 50; },
    nudgeHint: function () { var el = document.getElementById('nudgeHint'); return el ? el.textContent : ''; },
    setMode: setMode,
    getMode: function () { return state.mode; },
    setWallHeight: setWallHeight,
    getWallHeight: wallHeightM,
    setCeilingVisible: function (v) { if (view) view.setCeilingVisible(v); },
    isCeilingVisible: function () { return view ? view.isCeilingVisible() : false; },
    getCeilingClip: function () {
      if (!view || !view.getCeilingClipPlane) return null;
      var p = view.getCeilingClipPlane();
      return p ? { normal: { x: p.normal.x, y: p.normal.y, z: p.normal.z }, constant: p.constant } : null;
    },
    fitView: fitView,
    zoomPercent: zoomPercent,
    resetZoom: resetZoom,
    zoomText: function () { var el = document.getElementById('zoomLevel'); return el ? el.textContent : ''; },
    getOrbit: function () { return view && view.getOrbit ? view.getOrbit() : null; },
    setOrbit: function (t, p) { if (view) view.setOrbit(t, p); },
    getUIState: collectUIState,
    saveUIState: saveUIState,
    resetUI: resetUI,
    getSavedUI: loadUIState,
    setFloorIndex: function (i) { state.floorIndex = i; renderAll(); saveUIState(); },
    getFloorIndex: function () { return state.floorIndex; },
    isPanelVisible: function () { return panelVisible; },
    setPanel: setPanel,
    setView3d: function (v) { state.view3dOn = !!v; applyViewMode(); saveUIState(); },
    isView3d: function () { return state.view3dOn; },
    viewCube: function () { return viewCube; },
    updateBottomBar: updateBottomBar,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof window !== 'undefined' ? window : globalThis);
