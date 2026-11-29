// Homemaker — the view manager.
//
// Owns ONE renderer and ONE scene (built by js/scene.js) and provides
// two cameras on that same scene:
//   - '3d': perspective dollhouse with orbit controls (drag to orbit,
//     wheel to zoom, right-drag to pan).
//   - 'flat': orthographic top-down plan, north up — a flat view of the
//     SAME 3D model, never a separate drawing.
// Switching views changes the camera only; the scene is never rebuilt
// for a view switch. Editing happens on the flat view: the app drives
// picking and dragging through the methods here, and the overlays
// (grid, selection, door swings, drafts, ghost floor) live in this
// scene, visible only in the flat view.
(function (global) {
  'use strict';

  var G = global.HomemakerGeom;
  var Scene = global.HomemakerScene;

  function View(container, callbacks) {
    this.container = container;
    this.callbacks = callbacks || {};
    this.available = true; // false when WebGL cannot be created
    this.view = '3d'; // '3d' | 'flat'
    this.dark = false; // dark mode for the scene (see setTheme)
    this.lowWalls = false;
    this.ceilingVisible = false; // item 18: ceiling hidden by default
    this.ceilingGroup = null;
    this.editMode = false;
    this.floor = null;
    this.ghostFloor = null;
    this.gridStep = 0.5;

    // Editor overlay state (stored here, rebuilt by refreshOverlays).
    this.selection = [];
    this.wallChain = null;
    this.roomDraft = null;
    this.rubberRect = null; // {p1, p2} in plan metres, or null

    this.scene = new global.THREE.Scene();
    this.scene.background = new global.THREE.Color(0xeef1f4);
    this.modelGroup = null;
    this.pickables = [];
    this.bounds = null;

    // Overlay groups. flatGroup shows in the flat view (grid, door
    // swings); editGroup shows in the flat view while editing
    // (selection, drafts, ghost floor). Each overlay has its own
    // sub-group so a drag preview never rebuilds the grid.
    this.flatGroup = new global.THREE.Group();
    this.editGroup = new global.THREE.Group();
    this.gridGroup = new global.THREE.Group();
    this.doorGroup = new global.THREE.Group();
    this.ghostGroup = new global.THREE.Group();
    this.selectionGroup = new global.THREE.Group();
    this.chainGroup = new global.THREE.Group();
    this.draftGroup = new global.THREE.Group();
    this.rubberGroup = new global.THREE.Group();
    this.flatGroup.add(this.gridGroup);
    this.flatGroup.add(this.doorGroup);
    this.editGroup.add(this.ghostGroup);
    this.editGroup.add(this.selectionGroup);
    this.editGroup.add(this.chainGroup);
    this.editGroup.add(this.draftGroup);
    this.editGroup.add(this.rubberGroup);
    this.scene.add(this.flatGroup);
    this.scene.add(this.editGroup);

    var w = container.clientWidth || 800;
    var h = container.clientHeight || 600;
    this.persp = new global.THREE.PerspectiveCamera(45, w / h, 0.1, 500);
    this.ortho = new global.THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 200);
    this.ortho.up.set(0, 0, -1); // north (-z) is up on screen
    this.activeCamera = this.persp;

    // Orbit state (3D view): spherical coordinates around a target.
    this.orbit = { theta: -0.7, phi: 0.95, radius: 22, target: null };
    // When true (the app's Pan tool), a left-drag pans instead of orbiting.
    this.panMode = false;
    // Flat view state: plan centre (metres) + pixels per metre.
    this.flat = { cx: 5, cz: 3.5, pxPerM: 50 };

    try {
      this.renderer = new global.THREE.WebGLRenderer({ antialias: true });
      this.renderer.setSize(w, h);
      this.renderer.setPixelRatio(Math.min(global.devicePixelRatio || 1, 2));
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = global.THREE.PCFSoftShadowMap;
      container.appendChild(this.renderer.domElement);
    } catch (err) {
      // No WebGL (headless test, old browser): the app keeps working
      // in the flat view as a logical fallback; nothing is rendered.
      this.available = false;
      this.renderer = null;
      this.view = 'flat';
      this.activeCamera = this.ortho;
    }

    this._lights();
    this._bindControls();
    this._animate = this._animate.bind(this);
    if (this.available) this._raf = global.requestAnimationFrame(this._animate);
  }

  // ------------------------------------------------------------ controls
  // The orbit handlers only act in the 3D view; in the flat view the
  // app owns the pointer (editing), so these return immediately.
  // Mouse: left-drag orbits (or pans when the Pan tool is on),
  // right/middle-drag pans, wheel zooms. Touch: one finger orbits,
  // two-finger drag pans, pinch zooms. A click (no real drag) picks.

  /** Pan the 3D camera target by a screen drag (dx, dy in pixels). */
  View.prototype.pan3D = function (dx, dy) {
    if (!this.orbit.target) return;
    var s = this.orbit.radius * 0.0016;
    var right = { x: Math.cos(this.orbit.theta), z: -Math.sin(this.orbit.theta) };
    var fwd = { x: Math.sin(this.orbit.theta), z: Math.cos(this.orbit.theta) };
    this.orbit.target.x -= dx * s * right.x;
    this.orbit.target.z -= dx * s * right.z;
    this.orbit.target.x += dy * s * fwd.x;
    this.orbit.target.z += dy * s * fwd.z;
  };

  /** Orbit the 3D camera by a screen drag (dx, dy in pixels). */
  View.prototype.orbit3D = function (dx, dy) {
    this.orbit.theta -= dx * 0.006;
    this.orbit.phi = Math.max(0.15, Math.min(1.5, this.orbit.phi - dy * 0.005));
  };

  /** Frame the 3D camera on the plan (target = plan centre, radius to fit). */
  View.prototype.frame3D = function () {
    if (!this.bounds) return;
    var cx = (this.bounds.minX + this.bounds.maxX) / 2;
    var cz = (this.bounds.minY + this.bounds.maxY) / 2;
    this.orbit.target = new global.THREE.Vector3(cx, 0, cz);
    var span = Math.max(this.bounds.maxX - this.bounds.minX, this.bounds.maxY - this.bounds.minY);
    this.orbit.radius = Math.max(10, span * 1.35);
  };

  // The radius frame3D would use for the current plan (item 19):
  // the 100% zoom reference for the 3D zoom readout.
  View.prototype.getFramedRadius = function () {
    if (!this.bounds) return 10;
    var span = Math.max(this.bounds.maxX - this.bounds.minX, this.bounds.maxY - this.bounds.minY);
    return Math.max(10, span * 1.35);
  };

  // Orbit accessors (item 19): the view cube reads the camera
  // orientation and snaps it by setting theta/phi.
  View.prototype.getOrbit = function () {
    return {
      theta: this.orbit.theta,
      phi: this.orbit.phi,
      radius: this.orbit.radius,
      target: this.orbit.target ? { x: this.orbit.target.x, y: this.orbit.target.y, z: this.orbit.target.z } : null,
    };
  };

  View.prototype.setOrbit = function (theta, phi) {
    if (typeof theta === 'number') this.orbit.theta = theta;
    if (typeof phi === 'number') this.orbit.phi = Math.max(0.05, Math.min(Math.PI - 0.05, phi));
  };

  // Camera state for UI persistence (item 20): the 3D orbit and
  // the flat pan/zoom, as plain JSON.
  View.prototype.getCameraState = function () {
    return {
      orbit: {
        theta: this.orbit.theta,
        phi: this.orbit.phi,
        radius: this.orbit.radius,
        target: this.orbit.target ? { x: this.orbit.target.x, y: this.orbit.target.y, z: this.orbit.target.z } : null,
      },
      flat: { cx: this.flat.cx, cz: this.flat.cz, pxPerM: this.flat.pxPerM },
    };
  };

  View.prototype.setCameraState = function (cam) {
    if (!cam) return;
    if (cam.orbit) {
      if (typeof cam.orbit.theta === 'number') this.orbit.theta = cam.orbit.theta;
      if (typeof cam.orbit.phi === 'number') this.orbit.phi = Math.max(0.05, Math.min(Math.PI - 0.05, cam.orbit.phi));
      if (typeof cam.orbit.radius === 'number') this.orbit.radius = cam.orbit.radius;
      if (cam.orbit.target) {
        this.orbit.target = new global.THREE.Vector3(
          cam.orbit.target.x || 0, cam.orbit.target.y || 0, cam.orbit.target.z || 0);
      }
    }
    if (cam.flat) {
      if (typeof cam.flat.cx === 'number') this.flat.cx = cam.flat.cx;
      if (typeof cam.flat.cz === 'number') this.flat.cz = cam.flat.cz;
      if (typeof cam.flat.pxPerM === 'number') {
        this.flat.pxPerM = Math.max(8, Math.min(200, cam.flat.pxPerM));
      }
      this._updateOrtho();
    }
  };

  /** Whether a left-drag in the 3D view pans (Pan tool) or orbits. */
  View.prototype.setPanMode = function (pan) {
    this.panMode = !!pan;
  };

  View.prototype._bindControls = function () {
    var self = this;
    if (!this.renderer) return;
    var el = this.renderer.domElement;
    // Active pointers: pointerId -> {x, y, button}. Mouse has one;
    // touch can have two (pan + pinch).
    var pointers = new Map();
    var downX = 0, downY = 0, downButton = 0;
    var lastMid = null, lastDist = 0;

    function twoFingerState() {
      var pts = Array.from(pointers.values());
      if (pts.length < 2) return null;
      return {
        mid: { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 },
        dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y),
      };
    }

    el.addEventListener('pointerdown', function (e) {
      if (self.view !== '3d') return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, button: e.button });
      if (pointers.size === 1) {
        downX = e.clientX; downY = e.clientY; downButton = e.button;
        lastMid = null; lastDist = 0;
        // A pan gesture starts (right/middle button, or the Pan tool):
        // log it once per gesture, not per move, so the log stays readable.
        if (e.button === 2 || e.button === 1 || self.panMode) {
          var L = global.HomemakerLog;
          if (L) L.event('pan3d', '3D pan started');
        }
      } else if (pointers.size === 2) {
        var s = twoFingerState();
        lastMid = s.mid; lastDist = s.dist;
        var L2 = global.HomemakerLog;
        if (L2) L2.event('pan3d', '3D pan started (two-finger)');
      }
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener('pointermove', function (e) {
      if (self.view !== '3d') return;
      var p = pointers.get(e.pointerId);
      if (!p) return;
      var dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX; p.y = e.clientY;
      if (pointers.size >= 2) {
        // Two-finger drag pans by the midpoint; pinch zooms.
        var s = twoFingerState();
        if (lastMid) self.pan3D(s.mid.x - lastMid.x, s.mid.y - lastMid.y);
        if (lastDist > 0 && s.dist > 0) {
          self.orbit.radius = Math.max(4, Math.min(60, self.orbit.radius * (lastDist / s.dist)));
        }
        lastMid = s.mid; lastDist = s.dist;
        return;
      }
      // Single pointer: right/middle-drag pans, left-drag orbits
      // (or pans when the Pan tool is on).
      if (p.button === 2 || p.button === 1 || self.panMode) {
        self.pan3D(dx, dy);
      } else {
        self.orbit3D(dx, dy);
      }
    });
    function endPointer(e) {
      if (!pointers.has(e.pointerId)) return;
      var wasSingle = pointers.size === 1;
      pointers.delete(e.pointerId);
      if (pointers.size < 2) { lastMid = null; lastDist = 0; }
      if (self.view !== '3d') return;
      // A left click (no real drag) picks the object under the pointer.
      // Right-clicks do not pick (they open the context menu in the
      // flat view, and do nothing here).
      if (wasSingle && downButton === 0 &&
          Math.abs(e.clientX - downX) < 5 && Math.abs(e.clientY - downY) < 5) {
        self._pickDevice(e);
      }
    }
    el.addEventListener('pointerup', endPointer);
    el.addEventListener('pointercancel', function (e) {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) { lastMid = null; lastDist = 0; }
    });
    el.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    el.addEventListener('wheel', function (e) {
      if (self.view !== '3d') return;
      e.preventDefault();
      self.orbit.radius = Math.max(4, Math.min(60, self.orbit.radius * (1 + Math.sign(e.deltaY) * 0.09)));
    }, { passive: false });
  };

  /** Click in the 3D view: tap a device item to toggle it in HA. */
  View.prototype._pickDevice = function (e) {
    if (!this.callbacks.onDeviceTap) return;
    var hit = this.pick(e.clientX, e.clientY);
    if (!hit) return;
    var node = hit.object, entityId = null;
    while (node) {
      if (node.userData && node.userData.entityId) { entityId = node.userData.entityId; break; }
      node = node.parent;
    }
    if (entityId) this.callbacks.onDeviceTap(entityId);
  };

  // ------------------------------------------------------------ scene

  View.prototype._lights = function () {
    this.hemi = new global.THREE.HemisphereLight(0xffffff, 0x8a7a63, 0.85);
    this.scene.add(this.hemi);
    this.sun = new global.THREE.DirectionalLight(0xfff2dd, 1.1);
    this.sun.position.set(12, 18, 6);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.left = -16; this.sun.shadow.camera.right = 16;
    this.sun.shadow.camera.top = 16; this.sun.shadow.camera.bottom = -16;
    this.scene.add(this.sun);
    // Flat view: ambient light only — flat, even illumination, no sun,
    // no shadows, so the plan reads as a clean drawing.
    this.ambient = new global.THREE.AmbientLight(0xffffff, 1.15);
    this.ambient.visible = false;
    this.scene.add(this.ambient);
    this._applyLights();
  };

  /** Which lights are on depends on the view (flat = ambient only). */
  View.prototype._applyLights = function () {
    var flat = this.view === 'flat';
    var dark = !!this.dark;
    if (this.hemi) {
      this.hemi.visible = !flat;
      // Dark mode: a little more fill light so the model still reads
      // against the dark background.
      this.hemi.intensity = dark ? 1.0 : 0.85;
    }
    if (this.sun) this.sun.visible = !flat;
    if (this.ambient) {
      this.ambient.visible = flat;
      // Dark mode flat view: a touch more ambient so the light walls
      // read clearly as lines on the dark background.
      this.ambient.intensity = dark ? 1.3 : 1.15;
    }
  };

  /** Dark mode for the scene: dark background, dark-aware light levels
   * and scene colours (Scene.setTheme), then rebuild so the new
   * colours take effect. Safe to call before any floor is loaded
   * (refresh() is a no-op without a floor). */
  View.prototype.setTheme = function (dark) {
    this.dark = !!dark;
    if (Scene && Scene.setTheme) Scene.setTheme(this.dark);
    this.scene.background = new global.THREE.Color(
      this.dark ? 0x0f172a : 0xeef1f4);
    this._applyLights();
    this.refresh();
  };

  /** Show/hide per-view objects: flat-only markers in the flat view,
   * 3D-only models (e.g. lamps) everywhere else. */
  View.prototype._applyViewVisibility = function () {
    var flat = this.view === 'flat';
    if (!this.modelGroup) return;
    this.modelGroup.traverse(function (o) {
      if (!o.userData) return;
      if (o.userData.flatOnly) o.visible = flat;
      else if (o.userData.flatHidden) o.visible = !flat;
    });
  };

  function disposeGroup(group) {
    if (!group) return;
    group.traverse(function (o) {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        (Array.isArray(o.material) ? o.material : [o.material]).forEach(function (m) {
          if (m.map) m.map.dispose();
          m.dispose();
        });
      }
    });
  }

  /** Rebuild the house from the current floor. */
  View.prototype.refreshModel = function () {
    if (!this.floor) return;
    if (this.modelGroup) {
      this.scene.remove(this.modelGroup);
      disposeGroup(this.modelGroup);
    }
    var built = Scene.buildFloor(this.floor, { lowWalls: this.lowWalls });
    this.modelGroup = built.group;
    this.pickables = built.pickables;
    this.bounds = built.bounds;
    this.ceilingGroup = built.ceilings || null;
    this.scene.add(this.modelGroup);
    // The ceiling (and its clip) must survive rebuilds: re-apply
    // the toggle and the clipping plane at the current wall height.
    this._applyCeiling();
    // Make world matrices current now, so picking (which raycasts
    // against them) is correct immediately, not only after the next
    // render frame refreshes them.
    this.scene.updateMatrixWorld(true);
    this._applyLights();
    this._applyViewVisibility();
    // Frame the 3D camera on the plan the FIRST time only. After that
    // the user's pan/zoom is theirs — a rebuild (every data change
    // calls refreshModel) must not reset it, or panning "does not work".
    if (!this.orbit.target) this.frame3D();
  };

  function clearGroup(group) {
    while (group.children.length) {
      var c = group.children.pop();
      disposeGroup(c);
    }
  }

  /** Rebuild the flat-view overlays from the stored editor state. */
  View.prototype.refreshOverlays = function () {
    if (!this.floor) return;
    clearGroup(this.gridGroup);
    clearGroup(this.doorGroup);
    clearGroup(this.ghostGroup);
    clearGroup(this.selectionGroup);
    clearGroup(this.chainGroup);
    clearGroup(this.draftGroup);
    clearGroup(this.rubberGroup);
    // Grid + door swings: flat view, both modes.
    this.gridGroup.add(Scene.buildGrid(this.bounds || Scene.floorBounds(this.floor), this.gridStep));
    this.doorGroup.add(Scene.buildDoorOverlays(this.floor));
    // Edit-only overlays.
    if (this.editMode) {
      if (this.ghostFloor) this.ghostGroup.add(Scene.buildGhostFloor(this.ghostFloor));
      this._rebuildSelection();
      this._rebuildChain();
      this._rebuildDraft();
      this._rebuildRubber();
    }
    this.flatGroup.visible = this.view === 'flat';
    this.editGroup.visible = this.view === 'flat' && this.editMode;
  };

  View.prototype._rebuildSelection = function () {
    var self = this;
    clearGroup(this.selectionGroup);
    if (!this.floor) return;
    this.selection.forEach(function (sel) {
      self.selectionGroup.add(Scene.buildSelectionOutline(sel, self.floor));
    });
  };

  View.prototype._rebuildChain = function () {
    clearGroup(this.chainGroup);
    if (this.wallChain) this.chainGroup.add(Scene.buildWallChain(this.wallChain));
  };

  View.prototype._rebuildDraft = function () {
    clearGroup(this.draftGroup);
    if (this.roomDraft) this.draftGroup.add(Scene.buildRoomDraft(this.roomDraft));
  };

  View.prototype._rebuildRubber = function () {
    clearGroup(this.rubberGroup);
    var r = this.rubberRect;
    if (!r) return;
    var pts = [
      { x: r.p1.x, y: r.p1.y }, { x: r.p2.x, y: r.p1.y },
      { x: r.p2.x, y: r.p2.y }, { x: r.p1.x, y: r.p2.y },
    ];
    var loop = new global.THREE.LineLoop(
      new global.THREE.BufferGeometry().setFromPoints(pts.map(function (p) {
        return new global.THREE.Vector3(p.x, 0.05, p.y);
      })),
      new global.THREE.LineBasicMaterial({ color: 0x0f766e }));
    this.rubberGroup.add(loop);
    var fill = new global.THREE.Mesh(
      new global.THREE.PlaneGeometry(Math.abs(r.p2.x - r.p1.x), Math.abs(r.p2.y - r.p1.y)),
      new global.THREE.MeshBasicMaterial({
        color: 0x0f766e, transparent: true, opacity: 0.08, side: global.THREE.DoubleSide,
      }));
    fill.rotation.x = -Math.PI / 2;
    fill.position.set((r.p1.x + r.p2.x) / 2, 0.04, (r.p1.y + r.p2.y) / 2);
    this.rubberGroup.add(fill);
  };

  View.prototype.refresh = function () {
    this.refreshModel();
    this.refreshOverlays();
  };

  View.prototype.setData = function (floor, ghostFloor) {
    this.floor = floor || null;
    this.ghostFloor = ghostFloor || null;
    this.refresh();
  };

  View.prototype.setGhostFloor = function (ghostFloor) {
    this.ghostFloor = ghostFloor || null;
    clearGroup(this.ghostGroup);
    if (this.ghostFloor && this.editMode) {
      this.ghostGroup.add(Scene.buildGhostFloor(this.ghostFloor));
    }
  };

  View.prototype.setEditMode = function (edit) {
    this.editMode = !!edit;
    this.refreshOverlays();
  };

  View.prototype.setGridStep = function (step) {
    this.gridStep = step;
    clearGroup(this.gridGroup);
    if (this.floor) {
      this.gridGroup.add(Scene.buildGrid(this.bounds || Scene.floorBounds(this.floor), this.gridStep));
    }
  };

  View.prototype.setSelection = function (selection) {
    this.selection = selection || [];
    this._rebuildSelection();
  };

  View.prototype.setWallChain = function (chain) {
    this.wallChain = chain || null;
    this._rebuildChain();
  };

  View.prototype.setRoomDraft = function (draft) {
    this.roomDraft = draft || null;
    this._rebuildDraft();
  };

  View.prototype.setRubberRect = function (p1, p2) {
    this.rubberRect = (p1 && p2) ? { p1: p1, p2: p2 } : null;
    this._rebuildRubber();
  };

  View.prototype.setLowWalls = function (low) {
    this.lowWalls = !!low;
    if (this.floor) this.refreshModel();
  };

  // ---------------------------------------------------------- ceiling (item 18)
  // A ceiling plane per room at the wall height, with a clipping
  // plane at the same height so tall furniture is cut at the
  // ceiling instead of poking through it. Default hidden (the
  // dollhouse view). The clip is a global renderer clipping plane:
  // Plane(normal (0,-1,0), constant = height) keeps y <= height,
  // because distanceToPoint = -y + height >= 0 there. Walls end
  // at the wall height and labels sit at y=0.25, so only furniture
  // poking above the ceiling is cut. The plane follows the wall
  // height (item 17): it is recomputed on every rebuild.
  View.prototype.setCeilingVisible = function (visible) {
    this.ceilingVisible = !!visible;
    this._applyCeiling();
  };

  View.prototype.isCeilingVisible = function () {
    return !!this.ceilingVisible;
  };

  View.prototype._ceilingHeight = function () {
    if (!this.floor) return 2.6;
    return this.lowWalls ? 1.1 : (this.floor.wallHeight || 2.6);
  };

  View.prototype._applyCeiling = function () {
    var h = this._ceilingHeight();
    if (this.ceilingGroup) this.ceilingGroup.visible = !!this.ceilingVisible;
    // Keep the plane on the View too, so it is testable without a
    // WebGL renderer (jsdom has none) as well as applied to it.
    if (this.ceilingVisible) {
      this.ceilingClipPlane = new global.THREE.Plane(new global.THREE.Vector3(0, -1, 0), h);
    } else {
      this.ceilingClipPlane = null;
    }
    if (this.renderer) {
      this.renderer.clippingPlanes = this.ceilingVisible ? [this.ceilingClipPlane] : [];
    }
  };

  View.prototype.getCeilingClipPlane = function () {
    return this.ceilingClipPlane || null;
  };

  /** Refresh device status dots (call after HA state changes). */
  View.prototype.refreshDevices = function () {
    if (this.floor) this.refreshModel();
  };

  // ------------------------------------------------------------ cameras

  View.prototype.setView = function (v) {
    this.view = (v === 'flat') ? 'flat' : '3d';
    this.activeCamera = this.view === 'flat' ? this.ortho : this.persp;
    this._updateOrtho();
    this._applyLights();
    this._applyViewVisibility();
    this.refreshOverlays();
  };

  /** Frame the flat camera on the current floor (with padding). */
  View.prototype.fitFlat = function () {
    if (!this.bounds) return;
    var pad = 1.2;
    var spanX = this.bounds.maxX - this.bounds.minX + pad * 2;
    var spanY = this.bounds.maxY - this.bounds.minY + pad * 2;
    var w = this.container.clientWidth || 800;
    var h = this.container.clientHeight || 600;
    this.flat.pxPerM = Math.max(8, Math.min(200, Math.min(w / spanX, h / spanY)));
    this.flat.cx = (this.bounds.minX + this.bounds.maxX) / 2;
    this.flat.cz = (this.bounds.minY + this.bounds.maxY) / 2;
    this._updateOrtho();
  };

  View.prototype._updateOrtho = function () {
    var w = this.container.clientWidth || 800;
    var h = this.container.clientHeight || 600;
    var halfW = w / 2 / this.flat.pxPerM;
    var halfH = h / 2 / this.flat.pxPerM;
    this.ortho.left = -halfW;
    this.ortho.right = halfW;
    this.ortho.top = halfH;
    this.ortho.bottom = -halfH;
    this.ortho.position.set(this.flat.cx, 20, this.flat.cz);
    this.ortho.lookAt(this.flat.cx, 0, this.flat.cz);
    this.ortho.updateProjectionMatrix();
    // Make the camera matrices current now, so screenToPlan/pick are
    // correct even before the first render frame refreshes them.
    this.ortho.updateMatrixWorld();
  };

  /** Pan the flat camera by screen pixels (drag right = plan moves right). */
  View.prototype.panFlat = function (dxPx, dyPx) {
    this.flat.cx -= dxPx / this.flat.pxPerM;
    this.flat.cz -= dyPx / this.flat.pxPerM;
    this._updateOrtho();
  };

  /** Zoom the flat camera around the cursor (factor > 1 zooms in). */
  View.prototype.zoomFlatAt = function (clientX, clientY, factor) {
    var before = this.screenToPlan(clientX, clientY);
    if (!before) return;
    this.flat.pxPerM = Math.max(8, Math.min(200, this.flat.pxPerM * factor));
    this._updateOrtho();
    var after = this.screenToPlan(clientX, clientY);
    if (!after) return;
    this.flat.cx += before.x - after.x;
    this.flat.cz += before.y - after.y;
    this._updateOrtho();
  };

  View.prototype.resize = function () {
    if (!this.available) return;
    var w = this.container.clientWidth || 800;
    var h = this.container.clientHeight || 600;
    this.persp.aspect = w / h;
    this.persp.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this._updateOrtho();
  };

  // ------------------------------------------------------------ picking

  View.prototype._ndc = function (clientX, clientY) {
    var rect = this.renderer.domElement.getBoundingClientRect();
    return new global.THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1);
  };

  View.prototype._ray = function (clientX, clientY) {
    var ray = new global.THREE.Raycaster();
    ray.setFromCamera(this._ndc(clientX, clientY), this.activeCamera);
    return ray;
  };

  /** Plan point under the cursor (raycast onto the y=0 floor plane). */
  View.prototype.screenToPlan = function (clientX, clientY) {
    if (!this.available) return null;
    var ray = this._ray(clientX, clientY);
    var plane = new global.THREE.Plane(new global.THREE.Vector3(0, 1, 0), 0);
    var p = new global.THREE.Vector3();
    if (!ray.ray.intersectPlane(plane, p)) return null;
    return { x: p.x, y: p.z };
  };

  /** The topmost pickable thing under the cursor, or null. */
  View.prototype.pick = function (clientX, clientY) {
    if (!this.available || !this.pickables.length) return null;
    var ray = this._ray(clientX, clientY);
    var hits = ray.intersectObjects(this.pickables, true);
    for (var i = 0; i < hits.length; i++) {
      var node = hits[i].object;
      while (node) {
        if (node.userData && node.userData.kind) {
          return { kind: node.userData.kind, id: node.userData.id };
        }
        node = node.parent;
      }
    }
    return null;
  };

  View.prototype.getDomElement = function () {
    return this.renderer ? this.renderer.domElement : null;
  };

  // ------------------------------------------------------------ loop

  View.prototype._animate = function () {
    this._raf = global.requestAnimationFrame(this._animate);
    if (!this.available) return;
    if (this.view === '3d') {
      var o = this.orbit;
      if (!o.target) return;
      var x = o.target.x + o.radius * Math.sin(o.phi) * Math.sin(o.theta);
      var y = o.target.y + o.radius * Math.cos(o.phi);
      var z = o.target.z + o.radius * Math.sin(o.phi) * Math.cos(o.theta);
      this.persp.position.set(x, y, z);
      this.persp.lookAt(o.target);
    }
    this.renderer.render(this.scene, this.activeCamera);
  };

  View.prototype.dispose = function () {
    if (this._raf) global.cancelAnimationFrame(this._raf);
    if (this.modelGroup) disposeGroup(this.modelGroup);
    if (this.renderer) this.renderer.dispose();
  };

  global.HomemakerView3D = View;
})(typeof window !== 'undefined' ? window : globalThis);
