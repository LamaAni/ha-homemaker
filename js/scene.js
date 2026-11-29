// Homemaker — the single scene builder.
//
// This is the ONLY place base-file data becomes geometry. Every view
// (the 3D dollhouse, the flat top-down plan) renders the scene built
// here, so the views can never disagree: same floor in, same house out.
// Plan space is metres, origin top-left, y pointing down (south);
// 3D space is x = east, z = south, y = up, so plan (x, y) -> 3D (x, 0, y).
(function (global) {
  'use strict';

  var G = global.HomemakerGeom;
  var M3D = global.HomemakerModel3D;
  var Catalog = global.HomemakerCatalog;
  var HA = global.HomemakerHA;

  var WALL_COLOR = 0xf5f4ef;
  var FLOOR_COLOR = 0xc9a06b;
  var SLAB_COLOR = 0x8a7a63;
  var GLASS_COLOR = 0x9fc8e8;
  var STAIR_COLOR = 0xb9a684;
  var OVERLAY_ACCENT = 0x0f766e;
  var DOOR_COLOR = 0xd97706;
  var GHOST_COLOR = 0x374151;
  var LAMP_MARKER_COLOR = 0x6b7280;
  var GRID_CENTER_COLOR = 0x9ca3af;
  var GRID_COLOR = 0xd9d9d4;
  var LABEL_BG = 'rgba(255,255,255,0.88)';
  var LABEL_TEXT = '#4b5563';
  var darkTheme = false;

  /** Dark mode: re-pick the scene colours so the model reads on a dark
   * background. Walls stay near-white (light lines in the flat view),
   * room floors and the slab go dark so the flat plan reads as a line
   * drawing, and labels flip to dark pills with light text. The scene
   * is rebuilt after this (View.setTheme), so the new colours take
   * effect on the next buildFloor / buildGrid / makeLabel. */
  function setTheme(dark) {
    darkTheme = !!dark;
    WALL_COLOR = darkTheme ? 0xf1f5f9 : 0xf5f4ef;
    FLOOR_COLOR = darkTheme ? 0x1e293b : 0xc9a06b;
    SLAB_COLOR = darkTheme ? 0x1e293b : 0x8a7a63;
    GLASS_COLOR = darkTheme ? 0x38bdf8 : 0x9fc8e8;
    STAIR_COLOR = darkTheme ? 0x64748b : 0xb9a684;
    DOOR_COLOR = darkTheme ? 0xfb923c : 0xd97706;
    GHOST_COLOR = darkTheme ? 0x94a3b8 : 0x374151;
    LAMP_MARKER_COLOR = darkTheme ? 0x94a3b8 : 0x6b7280;
    GRID_CENTER_COLOR = darkTheme ? 0x475569 : 0x9ca3af;
    GRID_COLOR = darkTheme ? 0x1e293b : 0xd9d9d4;
    LABEL_BG = darkTheme ? 'rgba(15,23,42,0.88)' : 'rgba(255,255,255,0.88)';
    LABEL_TEXT = darkTheme ? '#e2e8f0' : '#4b5563';
    CEILING_COLOR = darkTheme ? 0x1e293b : 0xf5f3ee;
    // The shared wall material tints the plaster texture with the
    // wall colour — re-pick it so the texture follows the theme.
    if (_wallMaterial) _wallMaterial.color.setHex(WALL_COLOR);
  }

  // ------------------------------------------------- wall texture (item 13)
  // A subtle procedural plaster grain for the walls, so they read as
  // a real surface instead of a flat slab. One shared texture and one
  // shared material, reused for every wall (no per-wall images).
  // The texture is a light neutral grain; the wall colour tints it,
  // so the same texture works in light and dark mode (the material
  // colour is re-picked in setTheme).
  var _wallTexture = null;
  var _wallMaterial = null;

  function makeWallTexture() {
    if (_wallTexture) return _wallTexture;
    var tex = null;
    try {
      if (typeof document === 'undefined') return null;
      var c = document.createElement('canvas');
      c.width = 256; c.height = 256;
      var ctx = c.getContext('2d');
      if (!ctx) return null;
      // Light base so the wall colour shows through.
      ctx.fillStyle = '#f2f1ee';
      ctx.fillRect(0, 0, 256, 256);
      // Fine grain: thousands of 1px speckles, barely darker/lighter.
      var i;
      for (i = 0; i < 3200; i++) {
        var v = Math.random();
        ctx.fillStyle = v < 0.5
          ? 'rgba(120,118,110,' + (0.03 + Math.random() * 0.05).toFixed(3) + ')'
          : 'rgba(255,255,255,' + (0.04 + Math.random() * 0.06).toFixed(3) + ')';
        ctx.fillRect(Math.floor(Math.random() * 256), Math.floor(Math.random() * 256), 1, 1);
      }
      // Medium grain: a few hundred 2–4px specks, even fainter.
      for (i = 0; i < 700; i++) {
        var s = 2 + Math.floor(Math.random() * 3);
        ctx.fillStyle = Math.random() < 0.5
          ? 'rgba(120,118,110,' + (0.02 + Math.random() * 0.03).toFixed(3) + ')'
          : 'rgba(255,255,255,' + (0.02 + Math.random() * 0.04).toFixed(3) + ')';
        ctx.fillRect(Math.floor(Math.random() * 256), Math.floor(Math.random() * 256), s, s);
      }
      tex = new global.THREE.CanvasTexture(c);
      tex.wrapS = tex.wrapT = global.THREE.RepeatWrapping;
      tex.repeat.set(2, 1);
    } catch (e) { return null; }
    _wallTexture = tex;
    return tex;
  }

  /** The shared wall material: the plaster texture tinted by the
   * current wall colour. Falls back to a plain material when there
   * is no canvas (headless test). */
  function getWallMaterial() {
    if (_wallMaterial) return _wallMaterial;
    var tex = makeWallTexture();
    var opts = { color: WALL_COLOR, roughness: 0.95, metalness: 0.02 };
    if (tex) opts.map = tex;
    _wallMaterial = new global.THREE.MeshStandardMaterial(opts);
    return _wallMaterial;
  }

  /** A wall box using the shared textured material (same geometry
   * and shadows as box(), one material for all walls). */
  function wallBox(group, cx, cy, cz, sx, sy, sz) {
    var m = new global.THREE.Mesh(new global.THREE.BoxGeometry(sx, sy, sz), getWallMaterial());
    m.position.set(cx, cy, cz);
    m.castShadow = true;
    m.receiveShadow = true;
    group.add(m);
    return m;
  }

  function box(group, color, cx, cy, cz, sx, sy, sz, opts) {
    var m = new global.THREE.Mesh(
      new global.THREE.BoxGeometry(sx, sy, sz),
      new global.THREE.MeshStandardMaterial(Object.assign(
        { color: color, roughness: 0.9, metalness: 0.02 }, opts || {})));
    m.position.set(cx, cy, cz);
    m.castShadow = true;
    m.receiveShadow = true;
    group.add(m);
    return m;
  }

  /** Room floor: shape (x, -y), rotateX(-90°) lands at 3D (x, 0, y). */
  function roomFloor(group, room) {
    var shape = new global.THREE.Shape();
    room.points.forEach(function (p, i) {
      if (i === 0) shape.moveTo(p[0], -p[1]); else shape.lineTo(p[0], -p[1]);
    });
    shape.closePath();
    var geo = new global.THREE.ShapeGeometry(shape);
    geo.rotateX(-Math.PI / 2);
    var mesh = new global.THREE.Mesh(geo, new global.THREE.MeshStandardMaterial({
      color: FLOOR_COLOR, roughness: 0.95, side: global.THREE.DoubleSide,
    }));
    mesh.position.set(0, 0.012, 0);
    mesh.receiveShadow = true;
    mesh.userData = { kind: 'room', id: room.id };
    group.add(mesh);
    return mesh;
  }

  /** A ceiling plane for one room, at the given height (item 18).
   * Same polygon as the room floor (negated plan y, rotateX -90°),
   * DoubleSide so it reads from inside the room looking up.
   * Hidden by default; the View toggles it. */
  var CEILING_COLOR = 0xf5f3ee;
  function roomCeiling(group, room, height) {
    var shape = new global.THREE.Shape();
    room.points.forEach(function (p, i) {
      if (i === 0) shape.moveTo(p[0], -p[1]); else shape.lineTo(p[0], -p[1]);
    });
    shape.closePath();
    var geo = new global.THREE.ShapeGeometry(shape);
    geo.rotateX(-Math.PI / 2);
    var mesh = new global.THREE.Mesh(geo, new global.THREE.MeshStandardMaterial({
      color: CEILING_COLOR, roughness: 0.95, side: global.THREE.DoubleSide,
    }));
    mesh.position.set(0, height, 0);
    mesh.receiveShadow = true;
    mesh.userData = { kind: 'ceiling', id: room.id };
    group.add(mesh);
    return mesh;
  }

  /** A text label that always faces the camera (a CAD-style room tag). */
  function makeLabel(text) {
    var font = '600 44px -apple-system, "Segoe UI", Roboto, sans-serif';
    var probe = document.createElement('canvas').getContext('2d');
    probe.font = font;
    var tw = Math.ceil(probe.measureText(text).width);
    var canvas = document.createElement('canvas');
    canvas.width = Math.max(8, tw + 32);
    canvas.height = 64;
    var ctx = canvas.getContext('2d');
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = LABEL_BG;
    roundRect(ctx, 2, 6, canvas.width - 4, 52, 14);
    ctx.fill();
    ctx.fillStyle = LABEL_TEXT;
    ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 2);
    var tex = new global.THREE.CanvasTexture(canvas);
    var spr = new global.THREE.Sprite(new global.THREE.SpriteMaterial({
      map: tex, transparent: true, depthTest: false,
    }));
    var h = 0.5; // label height on the plan, in metres
    spr.scale.set(h * canvas.width / canvas.height, h, 1);
    spr.renderOrder = 10;
    return spr;
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  /**
   * Real 3D steps for a stairs item. The stair ascends toward -y
   * (north, the top edge of its rect, where the 2D up-arrow points):
   * the lowest step is at the south end, the highest at the north end,
   * climbing one floor height over `steps` treads.
   */
  function buildStairs(stairs, rise) {
    var g = new global.THREE.Group();
    var n = stairs.steps || 10;
    var tread = stairs.h / n;
    var stepH = rise / n;
    for (var j = 0; j < n; j++) {
      // j = 0 is the lowest step (south end); j = n-1 the highest (north).
      var yCentre = stairs.y + stairs.h - (j + 0.5) * tread;
      var h = (j + 1) * stepH;
      box(g, STAIR_COLOR,
        stairs.x + stairs.w / 2, h / 2, yCentre,
        stairs.w, h, tread * 0.98);
    }
    if (stairs.angle) {
      g.rotation.y = -((stairs.angle || 0) * Math.PI) / 180;
      // Rotate around the rect centre: shift the group so its origin is
      // the centre, then place it. (Built from the top-left corner, so
      // offset the children by -w/2,-h/2 and put the group at the centre.)
      g.children.forEach(function (c) {
        c.position.x -= stairs.w / 2;
        c.position.z -= stairs.h / 2;
      });
      g.position.set(stairs.x + stairs.w / 2, 0, stairs.y + stairs.h / 2);
    }
    g.userData = { kind: 'stairs', id: stairs.id };
    return g;
  }

  /** A polygon item (shape 'polygon', points are fractions of the footprint). */
  function buildPolygonItem(item, color) {
    var shape = new global.THREE.Shape();
    item.points.forEach(function (p, i) {
      var px = p[0] * item.w, py = p[1] * item.h;
      if (i === 0) shape.moveTo(px, -py); else shape.lineTo(px, -py);
    });
    shape.closePath();
    var geo = new global.THREE.ExtrudeGeometry(shape, { depth: 0.9, bevelEnabled: false });
    geo.rotateX(-Math.PI / 2);
    var mesh = new global.THREE.Mesh(geo, new global.THREE.MeshStandardMaterial({
      color: color, roughness: 0.85, metalness: 0.05,
    }));
    mesh.position.set(item.x, 0, item.y);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    var g = new global.THREE.Group();
    g.add(mesh);
    return g;
  }

  // Light types: in the flat view these must NOT render as bright
  // yellow lamps — they become small neutral markers instead (the 3D
  // lamp model is hidden there). See buildItem.
  var LIGHT_TYPES = { floor_lamp: true, table_lamp: true, pendant: true, light: true };

  // Default heights (metres) for HA device kinds, which are not in the
  // furniture catalog. Catalog types carry their own `height`.
  var DEVICE_HEIGHTS = { media_player: 0.2, sensor: 0.44, light: 0.41, switch: 0.6 };

  /** The height (metres) an item should stand: its own field, else its catalog default. */
  function effectiveHeight(item) {
    if (typeof item.height === 'number' && item.height > 0) return item.height;
    var type = Catalog.getType(item.type);
    if (type && typeof type.height === 'number') return type.height;
    if (DEVICE_HEIGHTS[item.type]) return DEVICE_HEIGHTS[item.type];
    return 0.6;
  }

  function buildItem(item, index) {
    var type = Catalog.getType(item.type);
    var color = type ? type.color : '#9aa5b1';
    var model;
    if (item.shape === 'polygon' && item.points) {
      model = buildPolygonItem(item, color);
    } else {
      // The art lookup is name -> style -> art: the base file stores
      // only the named model (item.type) + position/size/height, and
      // the style registry decides which 3D art to show for that
      // name. The style is passed explicitly (never taken from
      // module-level state), so a style switch rebuilds the scene
      // with the new style's art and the plan itself never changes.
      model = M3D.buildItemModel(item.type, item.w, item.h, color, M3D.getStyle());
    }
    // Height: scale the model vertically so its total height equals the
    // item's effective height. The builders' natural heights are the
    // catalog defaults, so at the default the scale is 1.0 and nothing
    // looks different — a taller wardrobe is actually taller in 3D.
    var targetH = effectiveHeight(item);
    var bb = new global.THREE.Box3().setFromObject(model);
    var naturalH = bb.max.y - bb.min.y;
    if (naturalH > 0.01) model.scale.y = targetH / naturalH;
    // Models are built from their top-left corner, spanning (0,0)-(w,h).
    // Centre each one on its item (holder at the item centre, model
    // offset by -w/2,-h/2) so position AND rotation match the plan,
    // which rotates around the item centre.
    var holder = new global.THREE.Group();
    model.position.set(-item.w / 2, 0, -item.h / 2);
    holder.add(model);
    if (LIGHT_TYPES[item.type]) {
      // Flat view: the 3D lamp is hidden there and this small neutral
      // marker shows instead, so the plan reads as a clean drawing
      // (no bright yellow lamp). In 3D the lamp model shows as usual.
      model.userData.flatHidden = true;
      var marker = new global.THREE.Mesh(
        new global.THREE.CircleGeometry(0.14, 20),
        new global.THREE.MeshBasicMaterial({ color: LAMP_MARKER_COLOR, side: global.THREE.DoubleSide }));
      marker.rotation.x = -Math.PI / 2;
      marker.position.set(0, 0.03, 0);
      marker.userData = { kind: 'item', id: item.id, flatOnly: true };
      holder.add(marker);
    }
    holder.position.set(item.x + item.w / 2, (index || 0) * 0.001, item.y + item.h / 2);
    // Z-order: the items array order is the stacking order (later =
    // on top in the flat view). Each item sits 1 mm higher than the
    // one before it — invisible in 3D, but it settles the depth test
    // where footprints overlap in the flat view.
    holder.rotation.y = -((item.angle || 0) * Math.PI) / 180;
    holder.userData = { kind: 'item', id: item.id };
    if (item.entity_id) {
      holder.userData.entityId = item.entity_id;
      holder.userData.itemId = item.id;
      // Status dot: green when the entity is active (HA connected).
      var active = HA.entityActive(item.entity_id);
      var dot = new global.THREE.Mesh(
        new global.THREE.SphereGeometry(0.09, 12, 10),
        new global.THREE.MeshStandardMaterial({
          color: active ? 0x22c55e : 0x9ca3af, emissive: active ? 0x16a34a : 0x000000,
        }));
      dot.position.set(0, 0.55, 0);
      holder.add(dot);
    }
    return holder;
  }

  /**
   * Invisible hit zones for walls and openings. From directly above, a
   * wall top is a 9–15 cm strip and a glass pane is edge-on, so the
   * visible geometry is a fiddly target. These flat zones on the floor
   * (a little wider than the wall) make walls and openings selectable
   * in the flat view, like the old 2D editor's click tolerance.
   * They never render (opacity 0, no depth write, no shadow).
   */
  function buildHitProxies(floor) {
    var g = new global.THREE.Group();
    var mat = new global.THREE.MeshBasicMaterial({
      transparent: true, opacity: 0, depthWrite: false,
    });
    function zone(cx, cz, len, width, angle, kind, id, y) {
      var m = new global.THREE.Mesh(new global.THREE.BoxGeometry(len, 0.06, width), mat);
      m.position.set(cx, y == null ? 0.03 : y, cz);
      m.rotation.y = -angle;
      m.userData = { kind: kind, id: id };
      g.add(m);
      return m;
    }
    var proxies = [];
    floor.walls.forEach(function (w) {
      var len = G.dist(w.x1, w.y1, w.x2, w.y2);
      var ang = Math.atan2(w.y2 - w.y1, w.x2 - w.x1);
      proxies.push(zone((w.x1 + w.x2) / 2, (w.y1 + w.y2) / 2,
        len, w.thickness + 0.3, ang, 'wall', w.id));
    });
    floor.openings.forEach(function (o) {
      var e = G.openingEnds(o);
      var ang = Math.atan2(e.y2 - e.y1, e.x2 - e.x1);
      // The opening zone sits HIGHER than the wall zone (top 0.10 vs
      // 0.06), so from directly above the ray hits the opening first
      // and doors/windows are selectable instead of the wall behind.
      proxies.push(zone((e.x1 + e.x2) / 2, (e.y1 + e.y2) / 2,
        o.length, 0.3, ang, 'opening', o.id, 0.07));
    });
    return { group: g, proxies: proxies };
  }

  /**
   * Build the whole house for one floor. Returns
   * { group, pickables, bounds, labels }.
   * pickables are the tagged objects a raycast can hit (walls, items,
   * rooms, stairs, openings); labels are the room-name sprites.
   */
  function buildFloor(floor, opts) {
    opts = opts || {};
    var group = new global.THREE.Group();
    var pickables = [];
    var labels = [];
    var height = opts.lowWalls ? 1.1 : (floor.wallHeight || 2.6);
    var bounds = floorBounds(floor);

    // Base slab under the whole plan.
    box(group, SLAB_COLOR,
      (bounds.minX + bounds.maxX) / 2, -0.03, (bounds.minY + bounds.maxY) / 2,
      bounds.maxX - bounds.minX + 0.6, 0.06, bounds.maxY - bounds.minY + 0.6);

    // Room floors + labels.
    floor.rooms.forEach(function (room) {
      var mesh = roomFloor(group, room);
      pickables.push(mesh);
      var label = makeLabel(room.name);
      var cx = 0, cy = 0;
      room.points.forEach(function (p) { cx += p[0]; cy += p[1]; });
      label.position.set(cx / room.points.length, 0.25, cy / room.points.length);
      group.add(label);
      labels.push(label);
    });

    // Ceilings (item 18): one plane per room at the wall height.
    // They live in their own group, hidden by default (dollhouse
    // view) — the View toggles them. The height is the same
    // effective height as the walls, so the ceiling always sits
    // on top of the walls as rendered (and follows the stored
    // wallHeight from item 17, or the 1.1 m dollhouse drop).
    var ceilings = new global.THREE.Group();
    ceilings.visible = false;
    floor.rooms.forEach(function (room) {
      roomCeiling(ceilings, room, height);
    });
    group.add(ceilings);

    // Walls, cut at openings. The shared textured wall material
    // (item 13) makes them read as plaster, not flat slabs.
    floor.walls.forEach(function (wall) {
      var segs = G.splitWallAtOpenings(wall, floor.openings);
      segs.forEach(function (s) {
        var len = G.dist(s.x1, s.y1, s.x2, s.y2);
        var ang = Math.atan2(s.y2 - s.y1, s.x2 - s.x1);
        var m = wallBox(group,
          (s.x1 + s.x2) / 2, height / 2, (s.y1 + s.y2) / 2,
          len, height, wall.thickness);
        m.rotation.y = -ang; // box x-axis along the wall
        m.userData = { kind: 'wall', id: wall.id };
        pickables.push(m);
      });
    });

    // Openings: glass for windows, frames for doors.
    floor.openings.forEach(function (o) {
      var e = G.openingEnds(o);
      var cx = (e.x1 + e.x2) / 2, cz = (e.y1 + e.y2) / 2;
      var ang = Math.atan2(e.y2 - e.y1, e.x2 - e.x1);
      if (o.type === 'window') {
        var pane = new global.THREE.Mesh(
          new global.THREE.PlaneGeometry(o.length, 1.4),
          new global.THREE.MeshStandardMaterial({
            color: GLASS_COLOR, transparent: true, opacity: 0.45,
            roughness: 0.15, metalness: 0.4, side: global.THREE.DoubleSide,
          }));
        pane.position.set(cx, 1.15, cz);
        pane.rotation.y = -ang;
        pane.userData = { kind: 'opening', id: o.id };
        group.add(pane);
        pickables.push(pane);
        var sill = wallBox(group, cx, 0.42, cz, o.length + 0.1, 0.08, 0.2);
        sill.rotation.y = -ang;
        var head = wallBox(group, cx, 1.95, cz, o.length + 0.1, 0.08, 0.2);
        head.rotation.y = -ang;
      } else {
        // Door frame posts (no slab — see-through passage).
        [[e.x1, e.y1], [e.x2, e.y2]].forEach(function (p) {
          var post = wallBox(group, p[0], height / 2, p[1], 0.08, height, 0.08);
          post.userData = { kind: 'opening', id: o.id };
          pickables.push(post);
        });
      }
    });

    // Items (furniture + devices).
    floor.items.forEach(function (item, idx) {
      var holder = buildItem(item, idx);
      group.add(holder);
      pickables.push(holder);
    });

    // Stairs as real steps.
    (floor.stairs || []).forEach(function (s) {
      var st = buildStairs(s, floor.wallHeight || 2.6);
      group.add(st);
      pickables.push(st);
    });

    // Invisible hit zones so walls and openings stay selectable.
    var proxies = buildHitProxies(floor);
    group.add(proxies.group);
    proxies.proxies.forEach(function (p) { pickables.push(p); });

    return { group: group, pickables: pickables, bounds: bounds, labels: labels, ceilings: ceilings };
  }

  function floorBounds(floor) {
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    function grow(x, y) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    floor.walls.forEach(function (w) { grow(w.x1, w.y1); grow(w.x2, w.y2); });
    floor.rooms.forEach(function (r) { r.points.forEach(function (p) { grow(p[0], p[1]); }); });
    floor.items.forEach(function (it) { grow(it.x, it.y); grow(it.x + it.w, it.y + it.h); });
    if (!isFinite(minX)) { minX = 0; minY = 0; maxX = 10; maxY = 6; }
    return { minX: minX, minY: minY, maxX: maxX, maxY: maxY };
  }

  // ------------------------------------------------------- overlay helpers
  // Flat-view-only objects (grid, selection, door swings, drafts, ghost).
  // All lie on the floor plane (y ~ 0.05) in plan coordinates.

  function flatLine(points, color, dashed) {
    var geo = new global.THREE.BufferGeometry().setFromPoints(
      points.map(function (p) { return new global.THREE.Vector3(p.x, 0.05, p.y); }));
    var mat = dashed
      ? new global.THREE.LineDashedMaterial({ color: color, dashSize: 0.12, gapSize: 0.08 })
      : new global.THREE.LineBasicMaterial({ color: color });
    var line = new global.THREE.Line(geo, mat);
    if (dashed) line.computeLineDistances();
    return line;
  }

  function flatLoop(points, color, dashed) {
    var pts = points.concat([points[0]]);
    return flatLine(pts, color, dashed);
  }

  function flatDot(x, y, r, color) {
    var dot = new global.THREE.Mesh(
      new global.THREE.CircleGeometry(r, 20),
      new global.THREE.MeshBasicMaterial({ color: color, side: global.THREE.DoubleSide }));
    dot.rotation.x = -Math.PI / 2;
    dot.position.set(x, 0.06, y);
    return dot;
  }

  /** Grid covering the plan bounds, lines on the grid step, centred on a grid multiple. */
  function buildGrid(bounds, step) {
    var g = new global.THREE.Group();
    var span = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);
    var size = Math.ceil((span + 4) / step) * step;
    var divs = Math.max(1, Math.round(size / step));
    var grid = new global.THREE.GridHelper(size, divs, GRID_CENTER_COLOR, GRID_COLOR);
    var cx = G.snap((bounds.minX + bounds.maxX) / 2, step);
    var cz = G.snap((bounds.minY + bounds.maxY) / 2, step);
    grid.position.set(cx, 0.02, cz);
    g.add(grid);
    return g;
  }

  /** Door swing overlays for the flat view: closed leaf, swing arc, open leaf, hinge dot. */
  function buildDoorOverlays(floor) {
    var g = new global.THREE.Group();
    floor.openings.forEach(function (o) {
      if (o.type !== 'door') return;
      var e = G.openingEnds(o);
      var dir = G.openingDir(o);
      var perp = o.swing === 'ccw'
        ? { x: dir.y, y: -dir.x }
        : { x: -dir.y, y: dir.x };
      // Closed leaf: dotted line along the wall.
      g.add(flatLine([{ x: e.x1, y: e.y1 }, { x: e.x2, y: e.y2 }], DOOR_COLOR, true));
      // Swing arc: quarter circle from the closed leaf to the open leaf.
      var start = Math.atan2(dir.y, dir.x);
      var end = Math.atan2(perp.y, perp.x);
      if (o.swing === 'cw' && end < start) end += Math.PI * 2;
      if (o.swing === 'ccw' && end > start) end -= Math.PI * 2;
      var arc = [];
      for (var i = 0; i <= 16; i++) {
        var a = start + (end - start) * (i / 16);
        arc.push({ x: o.x + Math.cos(a) * o.length, y: o.y + Math.sin(a) * o.length });
      }
      g.add(flatLine(arc, DOOR_COLOR, true));
      // Open leaf: dotted line from the hinge, perpendicular to the wall.
      g.add(flatLine([
        { x: o.x, y: o.y },
        { x: o.x + perp.x * o.length, y: o.y + perp.y * o.length },
      ], DOOR_COLOR, true));
      g.add(flatDot(o.x, o.y, 0.05, DOOR_COLOR));
    });
    return g;
  }

  /** Faint wall centrelines of another floor (the ghost floor below). */
  function buildGhostFloor(floor) {
    var g = new global.THREE.Group();
    var mat = new global.THREE.LineBasicMaterial({
      color: GHOST_COLOR, transparent: true, opacity: 0.25,
    });
    floor.walls.forEach(function (w) {
      var geo = new global.THREE.BufferGeometry().setFromPoints([
        new global.THREE.Vector3(w.x1, 0.04, w.y1),
        new global.THREE.Vector3(w.x2, 0.04, w.y2),
      ]);
      g.add(new global.THREE.Line(geo, mat));
    });
    return g;
  }

  /** Selection outline for one selected thing, in plan coordinates. */
  function buildSelectionOutline(sel, floor) {
    var g = new global.THREE.Group();
    function outline(points) {
      g.add(flatLoop(points, OVERLAY_ACCENT, false));
    }
    function dots(points) {
      points.forEach(function (p) {
        g.add(flatDot(p.x, p.y, 0.11, OVERLAY_ACCENT));
        g.add(flatDot(p.x, p.y, 0.07, 0xffffff));
      });
    }
    if (sel.kind === 'item' || sel.kind === 'stairs') {
      var list = sel.kind === 'item' ? floor.items : (floor.stairs || []);
      var obj = list.find(function (o) { return o.id === sel.id; });
      if (!obj) return g;
      var cx = obj.x + obj.w / 2, cy = obj.y + obj.h / 2;
      var ang = (obj.angle || 0) * Math.PI / 180;
      var corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(function (c) {
        var dx = c[0] * obj.w / 2, dy = c[1] * obj.h / 2;
        return {
          x: cx + dx * Math.cos(ang) - dy * Math.sin(ang),
          y: cy + dx * Math.sin(ang) + dy * Math.cos(ang),
        };
      });
      outline(corners);
      dots(corners);
    } else if (sel.kind === 'wall') {
      var w = floor.walls.find(function (ww) { return ww.id === sel.id; });
      if (!w) return g;
      g.add(flatLine([{ x: w.x1, y: w.y1 }, { x: w.x2, y: w.y2 }], OVERLAY_ACCENT, false));
      dots([{ x: w.x1, y: w.y1 }, { x: w.x2, y: w.y2 }]);
    } else if (sel.kind === 'room') {
      var r = floor.rooms.find(function (rr) { return rr.id === sel.id; });
      if (!r) return g;
      outline(r.points.map(function (p) { return { x: p[0], y: p[1] }; }));
      dots(r.points.map(function (p) { return { x: p[0], y: p[1] }; }));
    } else if (sel.kind === 'opening') {
      var o = floor.openings.find(function (oo) { return oo.id === sel.id; });
      if (!o) return g;
      var e = G.openingEnds(o);
      g.add(flatLine([{ x: e.x1, y: e.y1 }, { x: e.x2, y: e.y2 }], OVERLAY_ACCENT, false));
      dots([{ x: o.x, y: o.y }]);
    }
    return g;
  }

  /** Dashed preview line for the wall pencil, with a live length/angle label. */
  function buildWallChain(chain) {
    var g = new global.THREE.Group();
    if (!chain || !chain.points.length) return g;
    var pts = chain.points.map(function (p) { return { x: p.x, y: p.y }; });
    if (chain.preview) pts.push({ x: chain.preview.x, y: chain.preview.y });
    g.add(flatLine(pts, OVERLAY_ACCENT, true));
    if (chain.preview && chain.points.length) {
      var last = chain.points[chain.points.length - 1];
      var label = makeLabel(
        G.formatLength(G.dist(last.x, last.y, chain.preview.x, chain.preview.y), 'metric') +
        ' · ' + G.formatAngle(Math.atan2(chain.preview.y - last.y, chain.preview.x - last.x) * 180 / Math.PI));
      label.position.set(
        (last.x + chain.preview.x) / 2, 0.3, (last.y + chain.preview.y) / 2);
      g.add(label);
    }
    return g;
  }

  /** Dashed polygon preview for the room tool. */
  function buildRoomDraft(draft) {
    var g = new global.THREE.Group();
    if (!draft || !draft.points.length) return g;
    var pts = draft.points.map(function (p) { return { x: p.x, y: p.y }; });
    if (draft.preview) pts.push({ x: draft.preview.x, y: draft.preview.y });
    g.add(flatLine(pts, OVERLAY_ACCENT, true));
    return g;
  }

  global.HomemakerScene = {
    buildFloor: buildFloor,
    buildGhostFloor: buildGhostFloor,
    buildGrid: buildGrid,
    buildDoorOverlays: buildDoorOverlays,
    buildSelectionOutline: buildSelectionOutline,
    buildWallChain: buildWallChain,
    buildRoomDraft: buildRoomDraft,
    makeLabel: makeLabel,
    floorBounds: floorBounds,
    effectiveHeight: effectiveHeight,
    setTheme: setTheme,
    isDarkTheme: function () { return darkTheme; },
  };
})(typeof window !== 'undefined' ? window : globalThis);
