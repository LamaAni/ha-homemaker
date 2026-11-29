// Homemaker — the app.
//
// Single-page app, no build step: index.html + style.css + js/*.js.
// State is the base file (floors -> rooms -> openings -> items, metres,
// stable string ids). Edit mode has two sub-modes (Floorplan structure,
// Appliances furnishing); View mode is the default and is interactive
// with Home Assistant when a hass object is connected (see js/ha.js).
(function (global) {
  'use strict';

  var G = global.HomemakerGeom;
  var Catalog = global.HomemakerCatalog;
  var HA = global.HomemakerHA;

  var LS_KEY = 'homemaker-base-v1';
  var NUDGE = 0.05; // arrow-key nudge, metres — never snaps to grid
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
    wallChain: null,          // {points: [{x,y}]} while the wall pencil runs
    roomDraft: null,          // {points: [{x,y}]} while a room polygon is drawn
    view: { scale: 50, ox: 60, oy: 60 },
    grid: SNAP_DEFAULT,
    units: 'metric',
    view3dOn: true,           // in View mode: 3D shown (false = 2D plan)
    lowWalls: false,
  };

  var undoStack = [];
  var redoStack = [];
  var nudgeCoalesce = false; // one undo step per burst of arrow keys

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
    try { localStorage.setItem(LS_KEY, JSON.stringify(state.data)); } catch (e) { /* private mode */ }
  }

  function loadLocal() {
    try {
      var raw = localStorage.getItem(LS_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  function newEmptyFloor(name, level) {
    return {
      id: G.uid('floor'), name: name || 'Floor ' + (level + 1), level: level || 0,
      wallHeight: 2.6, rooms: [], walls: [], openings: [], items: [], stairs: [],
    };
  }

  // ------------------------------------------------------- data loading

  function validateBase(d) {
    return d && d.version === 1 && Array.isArray(d.floors) && d.floors.length > 0;
  }

  function loadData() {
    var local = loadLocal();
    if (local && validateBase(local)) {
      state.data = local;
      return Promise.resolve('local');
    }
    return fetch('data/apartment.json')
      .then(function (r) { if (!r.ok) throw new Error('no base file'); return r.json(); })
      .then(function (d) {
        if (!validateBase(d)) throw new Error('bad base file');
        state.data = d;
        return 'default';
      })
      .catch(function () {
        state.data = { version: 1, name: 'New Home', units: 'm', floors: [newEmptyFloor('Ground Floor', 0)] };
        return 'empty';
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

  // -------------------------------------------------- view (pan / zoom)

  var canvas, ctx, view3d = null, view3dEl;
  var canvasW = 800, canvasH = 600;

  function toScreen(px, py) { return { x: px * state.view.scale + state.view.ox, y: py * state.view.scale + state.view.oy }; }
  function toPlan(sx, sy) { return { x: (sx - state.view.ox) / state.view.scale, y: (sy - state.view.oy) / state.view.scale }; }

  function fitView() {
    var f = floor();
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    function grow(x, y) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    f.walls.forEach(function (w) { grow(w.x1, w.y1); grow(w.x2, w.y2); });
    f.rooms.forEach(function (r) { r.points.forEach(function (p) { grow(p[0], p[1]); }); });
    f.items.forEach(function (it) { grow(it.x, it.y); grow(it.x + it.w, it.y + it.h); });
    if (!isFinite(minX)) { minX = 0; minY = 0; maxX = 10; maxY = 6; }
    var pad = 1.2;
    var scale = Math.min(
      (canvasW - 80) / (maxX - minX + pad * 2),
      (canvasH - 80) / (maxY - minY + pad * 2));
    scale = Math.max(8, Math.min(scale, 140));
    state.view.scale = scale;
    state.view.ox = (canvasW - (maxX - minX) * scale) / 2 - minX * scale;
    state.view.oy = (canvasH - (maxY - minY) * scale) / 2 - minY * scale;
  }

  function resizeCanvas() {
    var stage = $('stage');
    var rect = stage.getBoundingClientRect();
    var dpr = global.devicePixelRatio || 1;
    canvasW = Math.max(50, rect.width);
    canvasH = Math.max(50, rect.height);
    canvas.width = Math.round(canvasW * dpr);
    canvas.height = Math.round(canvasH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (view3d) view3d.resize();
    drawPlan();
  }

  // ------------------------------------------------------- 2D rendering

  var WALL_COLOR = '#374151';
  var DOOR_COLOR = '#d97706';
  var WINDOW_COLOR = '#0284c7';
  var SELECT_COLOR = '#0f766e';

  function isSelected(kind, id) {
    return state.selection.some(function (s) { return s.kind === kind && s.id === id; });
  }

  function drawPlan() {
    var f = floor();
    ctx.clearRect(0, 0, canvasW, canvasH);
    ctx.fillStyle = '#f4f4f1';
    ctx.fillRect(0, 0, canvasW, canvasH);

    drawGrid();
    if (state.data.floors.length > 1 && state.floorIndex > 0 && state.mode === 'edit' && state.editSub === 'floorplan') {
      drawGhostFloor(state.data.floors[state.floorIndex - 1]);
    }
    f.rooms.forEach(function (r) { drawRoom(r); });
    f.walls.forEach(function (w) { drawWall(w, f.openings); });
    f.openings.forEach(function (o) { drawOpening(o); });
    (f.stairs || []).forEach(function (s) { drawStairs(s); });
    f.items.forEach(function (it) { drawItem(it); });
    if (state.wallChain) drawWallChain();
    if (state.roomDraft) drawRoomDraft();
    if (marquee) drawMarquee();
    drawSelectionHandles();
  }

  function drawGrid() {
    var step = state.grid;
    var s = state.view.scale;
    if (s * step < 6) return; // grid too dense to draw
    var topLeft = toPlan(0, 0), botRight = toPlan(canvasW, canvasH);
    ctx.strokeStyle = 'rgba(31,41,55,0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (var x = Math.floor(topLeft.x / step) * step; x <= botRight.x; x += step) {
      var sx = toScreen(x, 0).x;
      ctx.moveTo(sx, 0); ctx.lineTo(sx, canvasH);
    }
    for (var y = Math.floor(topLeft.y / step) * step; y <= botRight.y; y += step) {
      var sy = toScreen(0, y).y;
      ctx.moveTo(0, sy); ctx.lineTo(canvasW, sy);
    }
    ctx.stroke();
    // 1 m major lines
    if (step < 1) {
      ctx.strokeStyle = 'rgba(31,41,55,0.12)';
      ctx.beginPath();
      for (var mx = Math.floor(topLeft.x); mx <= botRight.x; mx += 1) {
        var mxp = toScreen(mx, 0).x;
        ctx.moveTo(mxp, 0); ctx.lineTo(mxp, canvasH);
      }
      for (var my = Math.floor(topLeft.y); my <= botRight.y; my += 1) {
        var myp = toScreen(0, my).y;
        ctx.moveTo(0, myp); ctx.lineTo(canvasW, myp);
      }
      ctx.stroke();
    }
  }

  function drawGhostFloor(prev) {
    ctx.save();
    ctx.globalAlpha = 0.18;
    ctx.strokeStyle = WALL_COLOR;
    ctx.lineWidth = 2;
    prev.walls.forEach(function (w) {
      var a = toScreen(w.x1, w.y1), b = toScreen(w.x2, w.y2);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    });
    ctx.restore();
  }

  function drawRoom(room) {
    var pts = room.points.map(function (p) { return toScreen(p[0], p[1]); });
    ctx.beginPath();
    pts.forEach(function (p, i) { if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y); });
    ctx.closePath();
    ctx.fillStyle = isSelected('room', room.id) ? 'rgba(15,118,110,0.12)' : 'rgba(15,118,110,0.045)';
    ctx.fill();
    if (isSelected('room', room.id)) {
      ctx.strokeStyle = SELECT_COLOR; ctx.lineWidth = 1.5; ctx.stroke();
    }
    // Label at the polygon centroid.
    var cx = 0, cy = 0;
    room.points.forEach(function (p) { cx += p[0]; cy += p[1]; });
    cx /= room.points.length; cy /= room.points.length;
    var s = toScreen(cx, cy);
    ctx.fillStyle = '#4b5563';
    ctx.font = '12px -apple-system, "Segoe UI", Roboto, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(room.name, s.x, s.y);
  }

  function drawWall(wall, openings) {
    var segs = G.splitWallAtOpenings(wall, openings);
    var thick = Math.max(3, wall.thickness * state.view.scale);
    ctx.strokeStyle = isSelected('wall', wall.id) ? SELECT_COLOR : WALL_COLOR;
    ctx.lineWidth = thick;
    ctx.lineCap = 'round';
    segs.forEach(function (s) {
      var a = toScreen(s.x1, s.y1), b = toScreen(s.x2, s.y2);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    });
  }

  function drawOpening(o) {
    var e = G.openingEnds(o);
    var a = toScreen(e.x1, e.y1), b = toScreen(e.x2, e.y2);
    var hinge = toScreen(o.x, o.y);
    var lenPx = G.dist(e.x1, e.y1, e.x2, e.y2) * state.view.scale;
    var sel = isSelected('opening', o.id);
    if (o.type === 'door') {
      // Closed leaf: dotted line along the wall.
      ctx.strokeStyle = sel ? SELECT_COLOR : DOOR_COLOR;
      ctx.lineWidth = 2;
      ctx.setLineDash([0.1, 6]);
      ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      // Swing arc: dotted quarter circle from the closed leaf to open.
      var dir = G.openingDir(o);
      var perp = o.swing === 'ccw'
        ? { x: dir.y, y: -dir.x }
        : { x: -dir.y, y: dir.x };
      var end = toScreen(o.x + perp.x * o.length, o.y + perp.y * o.length);
      var startAngle = Math.atan2(a.y - hinge.y, a.x - hinge.x);
      var endAngle = Math.atan2(end.y - hinge.y, end.x - hinge.x);
      ctx.beginPath();
      ctx.arc(hinge.x, hinge.y, lenPx, startAngle, endAngle, o.swing === 'ccw');
      ctx.stroke();
      // Open leaf: dotted line from the hinge, perpendicular to the wall.
      ctx.beginPath(); ctx.moveTo(hinge.x, hinge.y); ctx.lineTo(end.x, end.y); ctx.stroke();
      ctx.setLineDash([]);
      // Hinge dot.
      ctx.fillStyle = sel ? SELECT_COLOR : DOOR_COLOR;
      ctx.beginPath(); ctx.arc(hinge.x, hinge.y, 3, 0, Math.PI * 2); ctx.fill();
    } else {
      // Window: light blue glass bar with frame ticks.
      ctx.strokeStyle = sel ? SELECT_COLOR : WINDOW_COLOR;
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      ctx.lineWidth = 1;
      var dir2 = G.openingDir(o);
      var nx = -dir2.y, ny = dir2.x;
      [0.25, 0.75].forEach(function (t) {
        var px = toScreen(o.x + dir2.x * o.length * t, o.y + dir2.y * o.length * t);
        ctx.beginPath();
        ctx.moveTo(px.x - nx * 4, px.y - ny * 4);
        ctx.lineTo(px.x + nx * 4, px.y + ny * 4);
        ctx.stroke();
      });
    }
  }

  function drawStairs(s) {
    var a = toScreen(s.x, s.y);
    var wPx = s.w * state.view.scale, hPx = s.h * state.view.scale;
    ctx.save();
    ctx.translate(a.x + wPx / 2, a.y + hPx / 2);
    ctx.rotate((s.angle || 0) * Math.PI / 180);
    ctx.strokeStyle = isSelected('stairs', s.id) ? SELECT_COLOR : WALL_COLOR;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(-wPx / 2, -hPx / 2, wPx, hPx);
    var steps = s.steps || 10;
    ctx.beginPath();
    for (var i = 1; i < steps; i++) {
      var yy = -hPx / 2 + (hPx / steps) * i;
      ctx.moveTo(-wPx / 2, yy); ctx.lineTo(wPx / 2, yy);
    }
    ctx.stroke();
    // Up arrow.
    ctx.beginPath();
    ctx.moveTo(0, hPx / 2 - 6); ctx.lineTo(0, -hPx / 2 + 6);
    ctx.moveTo(-5, -hPx / 2 + 12); ctx.lineTo(0, -hPx / 2 + 6); ctx.lineTo(5, -hPx / 2 + 12);
    ctx.stroke();
    ctx.restore();
  }

  function drawItem(it) {
    var type = Catalog.getType(it.type);
    var a = toScreen(it.x, it.y);
    var wPx = it.w * state.view.scale, hPx = it.h * state.view.scale;
    var sel = isSelected('item', it.id);
    var isDevice = !!it.entity_id;
    ctx.save();
    ctx.translate(a.x + wPx / 2, a.y + hPx / 2);
    ctx.rotate((it.angle || 0) * Math.PI / 180);
    var color = type ? type.color : '#9aa5b1';
    if (it.shape === 'polygon' && it.points) {
      // Custom polygon (e.g. the diagonal kitchen counter).
      ctx.beginPath();
      it.points.forEach(function (p, i) {
        var px = -wPx / 2 + p[0] * wPx, py = -hPx / 2 + p[1] * hPx;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.75;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = sel ? SELECT_COLOR : 'rgba(31,41,55,0.6)';
      ctx.lineWidth = sel ? 2 : 1;
      ctx.stroke();
    } else {
      ctx.fillStyle = color;
      ctx.globalAlpha = isDevice ? 0.85 : 0.7;
      ctx.fillRect(-wPx / 2, -hPx / 2, wPx, hPx);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = sel ? SELECT_COLOR : (isDevice ? '#d97706' : 'rgba(31,41,55,0.55)');
      ctx.lineWidth = sel ? 2 : 1;
      ctx.strokeRect(-wPx / 2, -hPx / 2, wPx, hPx);
      if (type) Catalog.drawDetail(ctx, type.detail, wPx, hPx);
      if (isDevice) {
        // Status dot: green when the entity is active in HA.
        ctx.fillStyle = HA.entityActive(it.entity_id) ? '#22c55e' : '#9ca3af';
        ctx.beginPath(); ctx.arc(wPx / 2 - 7, -hPx / 2 + 7, 4, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.restore();
    // Name label under larger items.
    if (wPx > 55 && state.view.scale > 28) {
      ctx.fillStyle = '#4b5563';
      ctx.font = '11px -apple-system, "Segoe UI", Roboto, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(it.name, a.x + wPx / 2, a.y + hPx + 3);
    }
  }

  function drawWallChain() {
    var pts = state.wallChain.points;
    if (pts.length < 1) return;
    var last = pts[pts.length - 1];
    var cur = state.wallChain.preview || last;
    ctx.strokeStyle = SELECT_COLOR;
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    pts.forEach(function (p, i) {
      var s = toScreen(p.x, p.y);
      if (i === 0) ctx.moveTo(s.x, s.y); else ctx.lineTo(s.x, s.y);
    });
    var c = toScreen(cur.x, cur.y);
    ctx.lineTo(c.x, c.y);
    ctx.stroke();
    ctx.setLineDash([]);
    // Live length + angle label on the current segment.
    var len = G.dist(last.x, last.y, cur.x, cur.y);
    var ang = Math.atan2(cur.y - last.y, cur.x - last.x) * 180 / Math.PI;
    var label = fmtLen(len) + ' · ' + G.formatAngle(ang);
    var mid = toScreen((last.x + cur.x) / 2, (last.y + cur.y) / 2);
    ctx.font = '12px -apple-system, "Segoe UI", Roboto, sans-serif';
    var tw = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(31,41,55,0.85)';
    ctx.fillRect(mid.x - tw / 2 - 6, mid.y - 20, tw + 12, 18);
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, mid.x, mid.y - 11);
  }

  function drawRoomDraft() {
    var pts = state.roomDraft.points;
    ctx.strokeStyle = SELECT_COLOR;
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    pts.forEach(function (p, i) {
      var s = toScreen(p.x, p.y);
      if (i === 0) ctx.moveTo(s.x, s.y); else ctx.lineTo(s.x, s.y);
    });
    if (state.roomDraft.preview) {
      var c = toScreen(state.roomDraft.preview.x, state.roomDraft.preview.y);
      ctx.lineTo(c.x, c.y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  var marquee = null;
  function drawMarquee() {
    ctx.strokeStyle = SELECT_COLOR;
    ctx.fillStyle = 'rgba(15,118,110,0.08)';
    ctx.lineWidth = 1;
    var x = Math.min(marquee.x1, marquee.x2), y = Math.min(marquee.y1, marquee.y2);
    var w = Math.abs(marquee.x2 - marquee.x1), h = Math.abs(marquee.y2 - marquee.y1);
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
  }

  function drawSelectionHandles() {
    state.selection.forEach(function (sel) {
      var f = floor();
      if (sel.kind === 'item') {
        var it = f.items.find(function (i) { return i.id === sel.id; });
        if (!it) return;
        var c = { x: it.x + it.w / 2, y: it.y + it.h / 2 };
        var ang = (it.angle || 0) * Math.PI / 180;
        [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(function (corner) {
          var dx = corner[0] * it.w / 2, dy = corner[1] * it.h / 2;
          var rx = c.x + dx * Math.cos(ang) - dy * Math.sin(ang);
          var ry = c.y + dx * Math.sin(ang) + dy * Math.cos(ang);
          var s = toScreen(rx, ry);
          ctx.fillStyle = '#fff';
          ctx.strokeStyle = SELECT_COLOR;
          ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.arc(s.x, s.y, 4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        });
      } else if (sel.kind === 'wall') {
        var w = f.walls.find(function (ww) { return ww.id === sel.id; });
        if (!w) return;
        [[w.x1, w.y1], [w.x2, w.y2]].forEach(function (p) {
          var s = toScreen(p[0], p[1]);
          ctx.fillStyle = '#fff';
          ctx.strokeStyle = SELECT_COLOR;
          ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.arc(s.x, s.y, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        });
      }
    });
  }

  // ------------------------------------------------- hit testing & selection

  function hitTest(px, py) {
    var f = floor();
    var tol = 8 / state.view.scale; // 8 screen px in plan units
    var i, it;
    // Items first (topmost). In Appliances mode and in View mode only
    // items are selectable — the structure is locked / read-only there.
    var itemsOnly = state.mode === 'view' ||
      (state.mode === 'edit' && state.editSub === 'appliances');
    for (i = f.items.length - 1; i >= 0; i--) {
      it = f.items[i];
      if (G.pointInRect(px, py, it)) return { kind: 'item', id: it.id };
    }
    if (itemsOnly) return null;
    // Structure below (Floorplan mode only).
    for (i = f.openings.length - 1; i >= 0; i--) {
      var o = f.openings[i];
      var e = G.openingEnds(o);
      if (G.distToSegment(px, py, e.x1, e.y1, e.x2, e.y2) < tol) return { kind: 'opening', id: o.id };
    }
    for (i = f.walls.length - 1; i >= 0; i--) {
      var w = f.walls[i];
      if (G.distToSegment(px, py, w.x1, w.y1, w.x2, w.y2) < tol + w.thickness / 2) {
        return { kind: 'wall', id: w.id };
      }
    }
    for (i = (f.stairs || []).length - 1; i >= 0; i--) {
      var s = f.stairs[i];
      if (G.pointInRect(px, py, s)) return { kind: 'stairs', id: s.id };
    }
    for (i = f.rooms.length - 1; i >= 0; i--) {
      if (G.pointInPolygon(px, py, f.rooms[i].points)) return { kind: 'room', id: f.rooms[i].id };
    }
    return null;
  }

  function findSelected(kind, id) {
    var f = floor();
    var list = kind === 'wall' ? f.walls : kind === 'opening' ? f.openings :
      kind === 'room' ? f.rooms : kind === 'stairs' ? (f.stairs || []) : f.items;
    return list.find(function (o) { return o.id === id; }) || null;
  }

  function selectOnly(hit) {
    state.selection = hit ? [hit] : [];
    renderInspector();
    drawPlan();
  }

  function toggleSelect(hit) {
    var idx = state.selection.findIndex(function (s) { return s.kind === hit.kind && s.id === hit.id; });
    if (idx >= 0) state.selection.splice(idx, 1);
    else state.selection.push(hit);
    renderInspector();
    drawPlan();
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
    renderInspector();
    drawPlan();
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

  function duplicateSelection() {
    if (!state.selection.length) return;
    snapshot();
    var f = floor();
    var copies = [];
    state.selection.forEach(function (sel) {
      if (sel.kind !== 'item') return; // v1: duplicate items only
      var it = findSelected('item', sel.id);
      if (!it) return;
      var copy = G.deepClone(it);
      copy.id = G.uid('item');
      copy.name = it.name + ' copy';
      copy.x += 0.25; copy.y += 0.25;
      f.items.push(copy);
      copies.push({ kind: 'item', id: copy.id });
    });
    if (copies.length) {
      state.selection = copies;
      saveLocal();
      renderAll();
      toast('Duplicated');
    } else {
      undoStack.pop(); // nothing duplicated — drop the snapshot
      updateUndoButtons();
    }
  }

  function rotateSelection() {
    if (!state.selection.length) return;
    snapshot();
    state.selection.forEach(function (sel) {
      var obj = findSelected(sel.kind, sel.id);
      if (!obj) return;
      if (sel.kind === 'item' || sel.kind === 'stairs') {
        obj.angle = ((obj.angle || 0) + 90) % 360;
      } else if (sel.kind === 'opening') {
        obj.swing = obj.swing === 'cw' ? 'ccw' : 'cw';
      }
    });
    saveLocal();
    renderAll();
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
        obj.x += dx; obj.y += dy;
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
    drawPlan();
    renderInspector();
  }

  function nudgeSelection(dx, dy) {
    if (!state.selection.length) return;
    if (!nudgeCoalesce) { snapshot(); nudgeCoalesce = true; }
    clearTimeout(nudgeSelection._t);
    nudgeSelection._t = setTimeout(function () { nudgeCoalesce = false; saveLocal(); }, 800);
    moveSelection(dx, dy, false); // never snaps to grid
  }

  // ------------------------------------------------------- pointer input

  var drag = null; // {mode, startPlan, moved, snapshotTaken, ...}

  function canvasPos(e) {
    var rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function bindCanvas() {
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', function () { drag = null; marquee = null; drawPlan(); });
    canvas.addEventListener('wheel', function (e) {
      e.preventDefault();
      var pos = canvasPos(e);
      var before = toPlan(pos.x, pos.y);
      state.view.scale = Math.max(8, Math.min(200, state.view.scale * (e.deltaY < 0 ? 1.1 : 0.9)));
      var after = toPlan(pos.x, pos.y);
      state.view.ox += (after.x - before.x) * state.view.scale;
      state.view.oy += (after.y - before.y) * state.view.scale;
      drawPlan();
    }, { passive: false });
    canvas.addEventListener('contextmenu', function (e) {
      e.preventDefault();
      cancelTransient();
    });
  }

  /** Cancel a wall chain, room draft, or placement. */
  function cancelTransient() {
    state.wallChain = null;
    state.roomDraft = null;
    if (state.placing) { state.placing = null; renderFloatPanel(); }
    updateHint();
    drawPlan();
  }

  function onPointerDown(e) {
    canvas.setPointerCapture(e.pointerId);
    var pos = canvasPos(e);
    var plan = toPlan(pos.x, pos.y);
    var alt = e.altKey;

    // Alt + drag with Select and nothing selected = pan.
    if (alt && state.tool === 'select' && !state.selection.length) {
      drag = { mode: 'pan', last: pos };
      canvas.style.cursor = 'grabbing';
      return;
    }
    if (state.tool === 'pan' || e.button === 1) {
      drag = { mode: 'pan', last: pos };
      canvas.style.cursor = 'grabbing';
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
      var hit = hitTest(plan.x, plan.y);
      if (hit) { state.selection = [hit]; deleteSelection(); }
      return;
    }

    // Select tool (also the only tool in View mode).
    var hit2 = hitTest(plan.x, plan.y);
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
    var pos = canvasPos(e);
    var plan = toPlan(pos.x, pos.y);
    updateCursorPos(plan);

    // Wall pencil preview (free angle; Shift constrains to 45°).
    if (state.wallChain) {
      var last = state.wallChain.points[state.wallChain.points.length - 1];
      state.wallChain.preview = wallSnapPoint(last, plan, e.shiftKey);
      updateHint();
      drawPlan();
      return;
    }
    if (state.roomDraft) {
      state.roomDraft.preview = { x: G.snap(plan.x, state.grid), y: G.snap(plan.y, state.grid) };
      drawPlan();
      return;
    }

    if (!drag) {
      // Hover cursor: grab hand when Alt is held over empty space.
      if (e.altKey && state.tool === 'select' && !state.selection.length) {
        canvas.style.cursor = 'grab';
      } else {
        canvas.style.cursor = state.tool === 'select' ? 'default' : 'crosshair';
      }
      return;
    }

    if (drag.mode === 'pan') {
      state.view.ox += pos.x - drag.last.x;
      state.view.oy += pos.y - drag.last.y;
      drag.last = pos;
      drawPlan();
      return;
    }
    if (drag.mode === 'move') {
      var dx = plan.x - drag.last.x, dy = plan.y - drag.last.y;
      if (!drag.moved) { snapshot(); drag.moved = true; }
      // Dragging snaps to the grid; arrow keys do not.
      var sx = G.snap(plan.x, state.grid) - G.snap(drag.last.x, state.grid);
      var sy = G.snap(plan.y, state.grid) - G.snap(drag.last.y, state.grid);
      if (sx !== 0 || sy !== 0) moveSelection(sx, sy, false);
      drag.last = plan;
      void dx; void dy;
      return;
    }
    if (drag.mode === 'marquee') {
      drag.current = plan;
      marquee = { x1: drag.start.x, y1: drag.start.y, x2: plan.x, y2: plan.y };
      // Convert to screen coords for drawing.
      var a = toScreen(drag.start.x, drag.start.y), b = toScreen(plan.x, plan.y);
      marquee = { x1: a.x, y1: a.y, x2: b.x, y2: b.y };
      drawPlan();
      return;
    }
    if (drag.mode === 'stairs') {
      drag.current = plan;
      drawPlan();
      // Preview rect.
      var s1 = toScreen(drag.start.x, drag.start.y), s2 = toScreen(plan.x, plan.y);
      ctx.strokeStyle = SELECT_COLOR;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(Math.min(s1.x, s2.x), Math.min(s1.y, s2.y), Math.abs(s2.x - s1.x), Math.abs(s2.y - s1.y));
      ctx.setLineDash([]);
      return;
    }
  }

  function onPointerUp(e) {
    var pos = canvasPos(e);
    var plan = toPlan(pos.x, pos.y);
    canvas.style.cursor = 'default';
    // Wall pencil: a drag also places a segment (click places a point).
    if (state.wallChain) {
      var last = state.wallChain.points[state.wallChain.points.length - 1];
      if (G.dist(plan.x, plan.y, last.x, last.y) > 0.05) wallPointerDown(plan, e);
    }
    if (!drag) return;

    if (drag.mode === 'marquee') {
      marquee = null;
      if (Math.hypot(plan.x - drag.start.x, plan.y - drag.start.y) > 0.05) {
        selectInRect(drag.start, plan);
      }
      drag = null;
      drawPlan();
      return;
    }
    if (drag.mode === 'move') {
      if (drag.moved) saveLocal();
      drag = null;
      renderInspector();
      drawPlan();
      return;
    }
    if (drag.mode === 'stairs') {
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
      drag = null;
      drawPlan();
      return;
    }
    drag = null;
    drawPlan();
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
      drawPlan();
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
    drawPlan();
  }

  function roomPointerDown(plan) {
    var p = { x: G.snap(plan.x, state.grid), y: G.snap(plan.y, state.grid) };
    if (!state.roomDraft) {
      state.roomDraft = { points: [p], preview: null };
      drawPlan();
      return;
    }
    var pts = state.roomDraft.points;
    var first = pts[0];
    if (pts.length >= 3 && G.dist(p.x, p.y, first.x, first.y) < 0.15) {
      finishRoomDraft();
      return;
    }
    pts.push(p);
    drawPlan();
  }

  function finishRoomDraft() {
    var pts = state.roomDraft.points;
    state.roomDraft = null;
    if (pts.length < 3) { drawPlan(); return; }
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
    };
    floor().items.push(item);
    state.selection = [{ kind: 'item', id: item.id }];
    saveLocal();
    renderAll();
    // Tool stays armed: click again to place another of the same type.
  }

  /** A device item was tapped in View mode (2D or 3D). */
  function deviceTap(item) {
    if (HA.connected()) {
      HA.toggle(item.entity_id);
      toast(item.name + ': toggling…');
      setTimeout(function () { if (view3d) view3d.refreshDevices(); drawPlan(); }, 900);
    } else {
      var st = HA.entityLabel(item.entity_id);
      toast(item.name + ' — not connected to Home Assistant. Open this in HA to control it.' +
        (st ? ' (last known: ' + st + ')' : ''), 4000);
    }
  }

  // ------------------------------------------------------------ inspector

  function renderInspector() {
    var body = $('inspBody');
    var f = floor();
    // Floor section (with Delete floor) shows only when nothing is selected.
    $('floorSection').classList.toggle('hidden', state.selection.length > 0);
    $('floorStats').innerHTML =
      'Walls: ' + f.walls.length + '<br>Rooms: ' + f.rooms.length +
      '<br>Openings: ' + f.openings.length + '<br>Items: ' + f.items.length;
    $('btnDeleteFloor').disabled = state.data.floors.length <= 1;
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
        obj.length = Math.max(0.2, v);
      }
    }
    else if (label === 'Thickness (m)') obj.thickness = Math.max(0.03, v);
    else if (label === 'Steps') obj.steps = Math.max(2, Math.round(v));
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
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
    updateRailActive();
    updateHint();
    drawPlan();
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
    if (mode === 'view') {
      showView3d(state.view3dOn);
    } else {
      showView3d(false);
    }
    renderFloorTabs();
    renderRail();
    renderInspector();
    updateHint();
    drawPlan();
  }

  function showView3d(on) {
    state.view3dOn = on;
    $('btnView3d').classList.toggle('active', on);
    $('btnView2d').classList.toggle('active', !on);
    $('planCanvas').classList.toggle('hidden', on);
    $('view3d').classList.toggle('hidden', !on);
    if (on) {
      if (!view3d) {
        if (!global.THREE) {
          $('view3d').innerHTML = '<div class="empty-note" style="padding:24px">3D view needs Three.js (vendor/three.min.js). ' +
            'It may have failed to load — check the file is present.</div>';
          return;
        }
        try {
          view3d = new global.HomemakerView3D(view3dEl, {
            onDeviceTap: function (entityId) {
              var item = floor().items.find(function (i) { return i.entity_id === entityId; });
              if (item) deviceTap(item);
            },
          });
        } catch (err) {
          // No WebGL (or another renderer problem): fall back to the 2D plan.
          state.view3dOn = false;
          $('btnView3d').classList.remove('active');
          $('btnView2d').classList.add('active');
          $('planCanvas').classList.remove('hidden');
          $('view3d').classList.add('hidden');
          toast('3D view is not available here — showing the 2D plan.', 4000);
          return;
        }
      }
      view3d.setData(floor());
      view3d.setLowWalls(state.lowWalls);
      view3d.resize();
    }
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
    $('nudgeHint').textContent = '←↑↓→ nudge ' + (state.units === 'metric' ? '5 cm' : '2″') + ' · no snap';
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
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo(); else undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
      if (e.key === 'Escape') {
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
      var step = NUDGE;
      var dx = 0, dy = 0;
      if (e.key === 'ArrowLeft') dx = -step;
      else if (e.key === 'ArrowRight') dx = step;
      else if (e.key === 'ArrowUp') dy = -step;
      else if (e.key === 'ArrowDown') dy = step;
      else return;
      e.preventDefault();
      if (state.mode === 'edit') nudgeSelection(dx, dy);
    });
    canvas.addEventListener('dblclick', function () {
      if (state.wallChain) finishWallChain();
      else if (state.roomDraft) finishRoomDraft();
    });
  }

  // ------------------------------------------------------------- render all

  function renderAll() {
    renderFloorTabs();
    renderRail();
    renderInspector();
    updateHint();
    updateUndoButtons();
    drawPlan();
    if (state.mode === 'view' && state.view3dOn && view3d) view3d.setData(floor());
  }

  // ------------------------------------------------------------------ init

  function init() {
    canvas = $('planCanvas');
    ctx = canvas.getContext('2d');
    view3dEl = $('view3d');

    bindCanvas();
    bindKeyboard();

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
      drawPlan();
      renderInspector();
    };
    $('gridSelect').onchange = function () { state.grid = parseFloat($('gridSelect').value); drawPlan(); };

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
    $('btnSave').onclick = function () { saveLocal(); toast('Saved in this browser'); };
    $('btnImport').onclick = function () { $('fileImport').click(); };
    $('fileImport').onchange = function () {
      if ($('fileImport').files[0]) importData($('fileImport').files[0]);
      $('fileImport').value = '';
    };

    $('btnView2d').onclick = function () { showView3d(false); };
    $('btnView3d').onclick = function () { showView3d(true); };
    $('btnLowWalls').onclick = function () {
      state.lowWalls = !state.lowWalls;
      $('btnLowWalls').classList.toggle('active', state.lowWalls);
      if (view3d) view3d.setLowWalls(state.lowWalls);
    };

    var panelVisible = true;
    function setPanel(v) {
      panelVisible = v;
      $('inspector').classList.toggle('hidden', !v);
      $('edgeTab').classList.toggle('hidden', v);
      $('btnPanel').setAttribute('aria-pressed', v ? 'true' : 'false');
      resizeCanvas();
    }
    $('btnPanel').onclick = function () { setPanel(!panelVisible); };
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
      if (view3d) view3d.refreshDevices();
      drawPlan();
      renderInspector();
    });
    // A card wrapper may hand us hass later; poll gently for it.
    var hassPoll = setInterval(function () {
      if (global.hass && !HA.connected()) HA.connect(global.hass);
      else if (HA.connected()) clearInterval(hassPoll);
    }, 2000);

    global.addEventListener('resize', resizeCanvas);

    loadData().then(function (source) {
      resizeCanvas();
      fitView();
      setMode('view'); // View is the default.
      renderAll();
      if (source === 'local') toast('Loaded your saved plan from this browser');
    });
  }

  // Public API: a Lovelace card wrapper calls Homemaker.connect(hass).
  global.Homemaker = {
    connect: HA.connect,
    version: 1,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof window !== 'undefined' ? window : globalThis);
