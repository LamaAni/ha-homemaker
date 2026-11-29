// Homemaker — 3D view (Three.js, vendored in vendor/three.min.js).
//
// Builds a dollhouse model from a floor of the base file: floor slab,
// room floors, walls (cut at doors and windows), glass panes, door
// frames, and procedural furniture. Custom orbit controls — drag to
// orbit, wheel to zoom, right-drag to pan — so there is no extra
// dependency beyond Three.js itself. Clicking a device item calls back
// to the app (onDeviceTap) for the Home Assistant toggle.
(function (global) {
  'use strict';

  var G = global.HomemakerGeom;
  var M3D = global.HomemakerModel3D;

  var WALL_COLOR = 0xf5f4ef;
  var FLOOR_COLOR = 0xc9a06b;
  var SLAB_COLOR = 0x8a7a63;
  var GLASS_COLOR = 0x9fc8e8;

  function View3D(container, callbacks) {
    this.container = container;
    this.callbacks = callbacks || {};
    this.lowWalls = false;
    this.floor = null;
    this.built = false;

    var w = container.clientWidth || 800;
    var h = container.clientHeight || 600;
    this.renderer = new global.THREE.WebGLRenderer({ antialias: true });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(global.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = global.THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new global.THREE.Scene();
    this.scene.background = new global.THREE.Color(0xeef1f4);
    this.camera = new global.THREE.PerspectiveCamera(45, w / h, 0.1, 500);

    // Orbit state: spherical coordinates around a target.
    this.orbit = { theta: -0.7, phi: 0.95, radius: 22, target: null };
    this._bindControls();
    this._animate = this._animate.bind(this);
    this._raf = requestAnimationFrame(this._animate);
  }

  View3D.prototype._bindControls = function () {
    var self = this;
    var el = this.renderer.domElement;
    var dragging = false, panning = false, lastX = 0, lastY = 0, downX = 0, downY = 0;

    el.addEventListener('pointerdown', function (e) {
      dragging = true;
      panning = e.button === 2 || e.button === 1;
      lastX = e.clientX; lastY = e.clientY;
      downX = e.clientX; downY = e.clientY;
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      var dx = e.clientX - lastX, dy = e.clientY - lastY;
      lastX = e.clientX; lastY = e.clientY;
      if (panning) {
        var s = self.orbit.radius * 0.0016;
        var right = { x: Math.cos(self.orbit.theta), z: -Math.sin(self.orbit.theta) };
        var fwd = { x: Math.sin(self.orbit.theta), z: Math.cos(self.orbit.theta) };
        self.orbit.target.x -= dx * s * right.x;
        self.orbit.target.z -= dx * s * right.z;
        self.orbit.target.x += dy * s * fwd.x;
        self.orbit.target.z += dy * s * fwd.z;
      } else {
        self.orbit.theta -= dx * 0.006;
        self.orbit.phi = Math.max(0.15, Math.min(1.5, self.orbit.phi - dy * 0.005));
      }
    });
    function endDrag(e) {
      // A click (no real drag) picks the object under the pointer.
      if (dragging && Math.abs(e.clientX - downX) < 5 && Math.abs(e.clientY - downY) < 5) {
        self._pick(e);
      }
      dragging = false;
      panning = false;
    }
    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', function () { dragging = false; });
    el.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    el.addEventListener('wheel', function (e) {
      e.preventDefault();
      self.orbit.radius = Math.max(4, Math.min(60, self.orbit.radius * (1 + Math.sign(e.deltaY) * 0.09)));
    }, { passive: false });
  };

  View3D.prototype._pick = function (e) {
    if (!this.callbacks.onDeviceTap) return;
    var rect = this.renderer.domElement.getBoundingClientRect();
    var mouse = new global.THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1);
    var ray = new global.THREE.Raycaster();
    ray.setFromCamera(mouse, this.camera);
    var hits = ray.intersectObjects(this.scene.children, true);
    for (var i = 0; i < hits.length; i++) {
      var o = hits[i].object, node = o;
      while (node) {
        if (node.userData && node.userData.entityId) {
          this.callbacks.onDeviceTap(node.userData.entityId, node.userData.itemId);
          return;
        }
        node = node.parent;
      }
    }
  };

  View3D.prototype._lights = function () {
    var hemi = new global.THREE.HemisphereLight(0xffffff, 0x8a7a63, 0.85);
    this.scene.add(hemi);
    var sun = new global.THREE.DirectionalLight(0xfff2dd, 1.1);
    sun.position.set(12, 18, 6);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -16; sun.shadow.camera.right = 16;
    sun.shadow.camera.top = 16; sun.shadow.camera.bottom = -16;
    this.scene.add(sun);
  };

  View3D.prototype._clear = function () {
    while (this.scene.children.length) {
      var child = this.scene.children.pop();
      child.traverse(function (o) {
        if (o.geometry) o.geometry.dispose();
        if (o.material) {
          (Array.isArray(o.material) ? o.material : [o.material]).forEach(function (m) { m.dispose(); });
        }
      });
    }
  };

  View3D.prototype._box = function (group, color, cx, cy, cz, sx, sy, sz, opts) {
    var m = new global.THREE.Mesh(
      new global.THREE.BoxGeometry(sx, sy, sz),
      new global.THREE.MeshStandardMaterial(Object.assign(
        { color: color, roughness: 0.9, metalness: 0.02 }, opts || {})));
    m.position.set(cx, cy, cz);
    m.castShadow = true;
    m.receiveShadow = true;
    group.add(m);
    return m;
  };

  /** Plan (x, y-down) -> 3D (x, z = y). */
  View3D.prototype._roomFloor = function (group, room) {
    // Build the shape with y negated: after rotateX(-90°) a shape
    // point (x, -y) lands at 3D (x, 0, y), matching plan space.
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
    group.add(mesh);
  };

  View3D.prototype.setData = function (floor) {
    this.floor = floor;
    this._clear();
    this._lights();
    var group = new global.THREE.Group();
    this.scene.add(group);
    if (!floor) return;

    var height = this.lowWalls ? 1.1 : (floor.wallHeight || 2.6);
    var bounds = this._bounds(floor);

    // Base slab under the whole plan.
    this._box(group, SLAB_COLOR,
      (bounds.minX + bounds.maxX) / 2, -0.03, (bounds.minY + bounds.maxY) / 2,
      bounds.maxX - bounds.minX + 0.6, 0.06, bounds.maxY - bounds.minY + 0.6);

    // Room floors.
    var self = this;
    floor.rooms.forEach(function (room) { self._roomFloor(group, room); });

    // Walls, cut at openings.
    floor.walls.forEach(function (wall) {
      var segs = G.splitWallAtOpenings(wall, floor.openings);
      segs.forEach(function (s) {
        var len = G.dist(s.x1, s.y1, s.x2, s.y2);
        var ang = Math.atan2(s.y2 - s.y1, s.x2 - s.x1);
        var m = self._box(group, WALL_COLOR,
          (s.x1 + s.x2) / 2, height / 2, (s.y1 + s.y2) / 2,
          len, height, wall.thickness);
        m.rotation.y = -ang; // box x-axis along the wall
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
        group.add(pane);
        // Sill + header, rotated to the wall direction.
        var sill = self._box(group, WALL_COLOR, cx, 0.42, cz, o.length + 0.1, 0.08, 0.2);
        sill.rotation.y = -ang;
        var head = self._box(group, WALL_COLOR, cx, 1.95, cz, o.length + 0.1, 0.08, 0.2);
        head.rotation.y = -ang;
      } else {
        // Door frame posts (no slab — see-through passage).
        [[e.x1, e.y1], [e.x2, e.y2]].forEach(function (p) {
          self._box(group, WALL_COLOR, p[0], height / 2, p[1], 0.08, height, 0.08);
        });
      }
    });

    // Items (furniture + devices).
    floor.items.forEach(function (item) {
      var type = global.HomemakerCatalog.getType(item.type);
      var color = type ? type.color : '#9aa5b1';
      var model = M3D.buildItemModel(item.type, item.w, item.h, color);
      // Models are built from their top-left corner, spanning (0,0)-(w,h).
      // Centre each one on its item (holder at the item centre, model
      // offset by -w/2,-h/2) so position AND rotation match the 2D view,
      // which rotates around the item centre. Placing the model origin at
      // the item centre instead shifts every item by half its size and
      // swings rotated items around the wrong pivot.
      var holder = new global.THREE.Group();
      model.position.set(-item.w / 2, 0, -item.h / 2);
      holder.add(model);
      holder.position.set(item.x + item.w / 2, 0, item.y + item.h / 2);
      holder.rotation.y = -((item.angle || 0) * Math.PI) / 180;
      if (item.entity_id) {
        holder.userData.entityId = item.entity_id;
        holder.userData.itemId = item.id;
        // Status dot: green when the entity is active (HA connected).
        var active = global.HomemakerHA.entityActive(item.entity_id);
        var dot = new global.THREE.Mesh(
          new global.THREE.SphereGeometry(0.09, 12, 10),
          new global.THREE.MeshStandardMaterial({
            color: active ? 0x22c55e : 0x9ca3af, emissive: active ? 0x16a34a : 0x000000,
          }));
        dot.position.set(0, 0.55, 0);
        holder.add(dot);
      }
      group.add(holder);
    });

    // Frame the camera on the plan.
    var cx = (bounds.minX + bounds.maxX) / 2;
    var cz = (bounds.minY + bounds.maxY) / 2;
    this.orbit.target = new global.THREE.Vector3(cx, 0, cz);
    var span = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);
    this.orbit.radius = Math.max(10, span * 1.35);
    this.built = true;
  };

  View3D.prototype._bounds = function (floor) {
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    floor.walls.forEach(function (w) {
      minX = Math.min(minX, w.x1, w.x2); maxX = Math.max(maxX, w.x1, w.x2);
      minY = Math.min(minY, w.y1, w.y2); maxY = Math.max(maxY, w.y1, w.y2);
    });
    if (!isFinite(minX)) { minX = 0; minY = 0; maxX = 10; maxY = 6; }
    return { minX: minX, minY: minY, maxX: maxX, maxY: maxY };
  };

  View3D.prototype.setLowWalls = function (low) {
    this.lowWalls = !!low;
    if (this.floor) this.setData(this.floor);
  };

  /** Refresh device status dots (call after HA state changes). */
  View3D.prototype.refreshDevices = function () {
    if (this.floor) this.setData(this.floor);
  };

  View3D.prototype.resize = function () {
    var w = this.container.clientWidth || 800;
    var h = this.container.clientHeight || 600;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  View3D.prototype._animate = function () {
    this._raf = requestAnimationFrame(this._animate);
    var o = this.orbit;
    if (!o.target) return;
    var x = o.target.x + o.radius * Math.sin(o.phi) * Math.sin(o.theta);
    var y = o.target.y + o.radius * Math.cos(o.phi);
    var z = o.target.z + o.radius * Math.sin(o.phi) * Math.cos(o.theta);
    this.camera.position.set(x, y, z);
    this.camera.lookAt(o.target);
    this.renderer.render(this.scene, this.camera);
  };

  View3D.prototype.dispose = function () {
    cancelAnimationFrame(this._raf);
    this._clear();
    this.renderer.dispose();
  };

  global.HomemakerView3D = View3D;
})(typeof window !== 'undefined' ? window : globalThis);
