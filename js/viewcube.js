// Homemaker — the orientation (view) cube for the bottom bar.
//
// A small CAD-style cube that shows the current camera orientation
// and snaps the camera when a face is clicked. It is drawn on a 2D
// canvas (no WebGL needed): the cube's vertices are projected with
// the camera's orbit basis (theta = azimuth, phi = polar), the
// visible faces (normal pointing at the camera) are filled, and
// each face is labelled. Clicking a face snaps the camera to that
// view: Top -> top-down, Front -> front elevation, Right/Left ->
// side elevations, North -> back elevation.
//
// Faces (world axes, plan space: x = east, z = south, y = up):
//   Top (+Y), Front (+Z, south), Right (+X, east),
//   Left (-X, west), North (-Z, back), Bottom (-Y).
(function (global) {
  'use strict';

  var FACES = [
    { id: 'top', label: 'Top', normal: [0, 1, 0],
      corners: [[-1, 1, -1], [1, 1, -1], [1, 1, 1], [-1, 1, 1]] },
    { id: 'front', label: 'Front', normal: [0, 0, 1],
      corners: [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]] },
    { id: 'right', label: 'Right', normal: [1, 0, 0],
      corners: [[1, -1, -1], [1, -1, 1], [1, 1, 1], [1, 1, -1]] },
    { id: 'left', label: 'Left', normal: [-1, 0, 0],
      corners: [[-1, -1, 1], [-1, -1, -1], [-1, 1, -1], [-1, 1, 1]] },
    { id: 'north', label: 'North', normal: [0, 0, -1],
      corners: [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]] },
    { id: 'bottom', label: 'Bottom', normal: [0, -1, 0],
      corners: [[-1, -1, 1], [1, -1, 1], [1, -1, -1], [-1, -1, -1]] },
  ];

  // The orbit angles (theta, phi) the camera snaps to for each face.
  var SNAP = {
    top: { theta: 0, phi: 0.05 },
    front: { theta: 0, phi: Math.PI / 2 },
    right: { theta: Math.PI / 2, phi: Math.PI / 2 },
    left: { theta: -Math.PI / 2, phi: Math.PI / 2 },
    north: { theta: Math.PI, phi: Math.PI / 2 },
    bottom: { theta: 0, phi: Math.PI - 0.05 },
  };

  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function cross(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }
  function norm(a) {
    var l = Math.sqrt(dot(a, a)) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  }

  // Camera basis from the orbit angles: eye is the direction from
  // the target to the camera; forward looks back at the target.
  function cameraBasis(theta, phi) {
    var eye = [
      Math.sin(phi) * Math.sin(theta),
      Math.cos(phi),
      Math.sin(phi) * Math.cos(theta),
    ];
    var forward = norm([-eye[0], -eye[1], -eye[2]]);
    // Straight down (or up): the usual world-up reference is
    // degenerate, so use North as the screen-up reference.
    var refUp = Math.abs(forward[1]) > 0.99 ? [0, 0, -1] : [0, 1, 0];
    var right = norm(cross(forward, refUp));
    var up = cross(right, forward);
    return { eye: eye, right: right, up: up };
  }

  function ViewCube(canvas, onFaceClick) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onFaceClick = onFaceClick || function () {};
    this._centres = []; // {id, x, y} of the visible faces, for picking
    this._theta = 0;
    this._phi = 0.95;
    var self = this;
    canvas.addEventListener('click', function (ev) {
      var rect = canvas.getBoundingClientRect();
      var x = ev.clientX - rect.left, y = ev.clientY - rect.top;
      var face = self.pick(x, y);
      if (face) self.onFaceClick(face);
    });
  }

  // Draw the cube for the given orbit angles. In the flat view the
  // camera is top-down, so the cube shows the top-down orientation
  // (phi near 0, North up).
  ViewCube.prototype.draw = function (theta, phi, isFlat) {
    if (!this.ctx) return;
    this._theta = theta;
    this._phi = phi;
    var ctx = this.ctx;
    var size = this.canvas.width;
    var cx = size / 2, cy = size / 2;
    var s = size * 0.32; // cube half-size on screen
    ctx.clearRect(0, 0, size, size);
    var basis = cameraBasis(isFlat ? 0 : theta, isFlat ? 0.001 : phi);
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    var faceFill = dark ? '#334155' : '#e2e8f0';
    var faceEdge = dark ? '#94a3b8' : '#64748b';
    var textCol = dark ? '#e2e8f0' : '#334155';
    // Painter's order: farthest face first (smallest normal.eye).
    var visible = [];
    FACES.forEach(function (f) {
      var facing = dot(f.normal, basis.eye);
      if (facing <= 0.02) return; // turned away from the camera
      var pts = f.corners.map(function (c) {
        return [cx + dot(c, basis.right) * s, cy - dot(c, basis.up) * s];
      });
      var cc = [0, 0];
      pts.forEach(function (p) { cc[0] += p[0] / 4; cc[1] += p[1] / 4; });
      visible.push({ face: f, pts: pts, centre: cc, depth: facing });
    });
    visible.sort(function (a, b) { return a.depth - b.depth; });
    this._centres = visible.map(function (v) {
      return { id: v.face.id, x: v.centre[0], y: v.centre[1] };
    });
    visible.forEach(function (v) {
      ctx.beginPath();
      v.pts.forEach(function (p, i) {
        if (i === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]);
      });
      ctx.closePath();
      ctx.fillStyle = faceFill;
      ctx.fill();
      ctx.strokeStyle = faceEdge;
      ctx.lineWidth = 1;
      ctx.stroke();
      // The label, centred on the face.
      ctx.fillStyle = textCol;
      ctx.font = '600 7px -apple-system, "Segoe UI", Roboto, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(v.face.label, v.centre[0], v.centre[1]);
    });
  };

  // Which face (if any) is under the given canvas point: the
  // nearest visible face centre within a small radius.
  ViewCube.prototype.pick = function (x, y) {
    var best = null, bestD = 12;
    this._centres.forEach(function (c) {
      var d = Math.hypot(c.x - x, c.y - y);
      if (d < bestD) { bestD = d; best = c.id; }
    });
    return best;
  };

  ViewCube.SNAP = SNAP;
  ViewCube.FACES = FACES;

  global.HomemakerViewCube = ViewCube;
})(typeof window !== 'undefined' ? window : globalThis);
