// Homemaker — pure geometry helpers (no DOM, no Three.js).
// Shared by the 2D editor and the 3D view. All coordinates are in
// metres, origin top-left, y pointing down (plan space).
(function (global) {
  'use strict';

  var EPS = 1e-9;

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  function dist(x1, y1, x2, y2) { return Math.hypot(x2 - x1, y2 - y1); }

  /** Distance from a point to a line segment. */
  function distToSegment(px, py, x1, y1, x2, y2) {
    var dx = x2 - x1, dy = y2 - y1;
    var len2 = dx * dx + dy * dy;
    var t = len2 === 0 ? 0 : clamp(((px - x1) * dx + (py - y1) * dy) / len2, 0, 1);
    return dist(px, py, x1 + t * dx, y1 + t * dy);
  }

  /** True when the point is inside the polygon (ray casting). */
  function pointInPolygon(x, y, points) {
    var inside = false;
    for (var i = 0, j = points.length - 1; i < points.length; j = i++) {
      var xi = points[i][0], yi = points[i][1];
      var xj = points[j][0], yj = points[j][1];
      if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) {
        inside = !inside;
      }
    }
    return inside;
  }

  /** True when the point is inside a (possibly rotated) rectangle. */
  function pointInRect(px, py, item) {
    var cx = item.x + item.w / 2, cy = item.y + item.h / 2;
    var a = -((item.angle || 0) * Math.PI) / 180;
    var dx = px - cx, dy = py - cy;
    var rx = dx * Math.cos(a) - dy * Math.sin(a);
    var ry = dx * Math.sin(a) + dy * Math.cos(a);
    return Math.abs(rx) <= item.w / 2 && Math.abs(ry) <= item.h / 2;
  }

  function wallLength(wall) { return dist(wall.x1, wall.y1, wall.x2, wall.y2); }

  function wallAngleDeg(wall) {
    return (Math.atan2(wall.y2 - wall.y1, wall.x2 - wall.x1) * 180) / Math.PI;
  }

  /** Unit direction of an opening: angle 0 = +x, 90 = +y. */
  function openingDir(opening) {
    var a = (opening.angle * Math.PI) / 180;
    return { x: Math.cos(a), y: Math.sin(a) };
  }

  /** Opening start/end points. */
  function openingEnds(opening) {
    var d = openingDir(opening);
    return {
      x1: opening.x, y1: opening.y,
      x2: opening.x + d.x * opening.length,
      y2: opening.y + d.y * opening.length,
    };
  }

  /**
   * Split a wall into the solid sub-segments that remain after cutting
   * out every opening that lies on it. Openings are matched by
   * collinearity (within 2 cm) and overlap along the wall.
   * Returns [{x1,y1,x2,y2}, ...] in wall order.
   */
  function splitWallAtOpenings(wall, openings) {
    var len = wallLength(wall);
    if (len < EPS) return [];
    var ux = (wall.x2 - wall.x1) / len, uy = (wall.y2 - wall.y1) / len;
    var cut = [];
    openings.forEach(function (o) {
      var e = openingEnds(o);
      // Opening must be collinear with the wall: both ends near the line.
      var d1 = Math.abs((e.x1 - wall.x1) * uy - (e.y1 - wall.y1) * ux);
      var d2 = Math.abs((e.x2 - wall.x1) * uy - (e.y2 - wall.y1) * ux);
      if (d1 > 0.02 || d2 > 0.02) return;
      var t1 = (e.x1 - wall.x1) * ux + (e.y1 - wall.y1) * uy;
      var t2 = (e.x2 - wall.x1) * ux + (e.y2 - wall.y1) * uy;
      var a = clamp(Math.min(t1, t2), 0, len), b = clamp(Math.max(t1, t2), 0, len);
      if (b - a > 0.01) cut.push([a, b]);
    });
    cut.sort(function (p, q) { return p[0] - q[0]; });
    var segs = [], cur = 0;
    cut.forEach(function (c) {
      if (c[0] - cur > 0.01) segs.push([cur, c[0]]);
      cur = Math.max(cur, c[1]);
    });
    if (len - cur > 0.01) segs.push([cur, len]);
    return segs.map(function (s) {
      return {
        x1: wall.x1 + ux * s[0], y1: wall.y1 + uy * s[0],
        x2: wall.x1 + ux * s[1], y2: wall.y1 + uy * s[1],
      };
    });
  }

  function snap(v, grid) { return Math.round(v / grid) * grid; }

  /** Constrain an angle (degrees) to the nearest multiple of step. */
  function snapAngle(deg, step) {
    var s = ((deg % 360) + 360) % 360;
    return Math.round(s / step) * step % 360;
  }

  /** Rotate a point around a centre by degrees (screen coords, y down). */
  function rotatePoint(x, y, cx, cy, deg) {
    var a = (deg * Math.PI) / 180;
    var dx = x - cx, dy = y - cy;
    return {
      x: cx + dx * Math.cos(a) - dy * Math.sin(a),
      y: cy + dx * Math.sin(a) + dy * Math.cos(a),
    };
  }

  /** Format a length in metres, or feet+inches when imperial. */
  function formatLength(m, units) {
    if (units === 'imperial') {
      var totalIn = m / 0.0254;
      var ft = Math.floor(totalIn / 12);
      var inch = totalIn - ft * 12;
      return ft + "'" + (Math.round(inch * 10) / 10) + '"';
    }
    return (Math.round(m * 100) / 100) + ' m';
  }

  function formatAngle(deg) {
    var a = ((deg % 360) + 360) % 360;
    return (Math.round(a * 10) / 10) + '°';
  }

  function uid(prefix) {
    return prefix + '_' + Math.random().toString(36).slice(2, 9);
  }

  function deepClone(obj) { return JSON.parse(JSON.stringify(obj)); }

  /** The wall an opening lies on (collinear, overlapping), or null.
   * Returns {wall, t0, t1, len} with t0/t1 the opening's extent along
   * the wall in metres. */
  function findWallForOpening(opening, walls) {
    var e = openingEnds(opening);
    for (var i = 0; i < walls.length; i++) {
      var w = walls[i];
      var len = wallLength(w);
      if (len <= 0) continue;
      var ux = (w.x2 - w.x1) / len, uy = (w.y2 - w.y1) / len;
      var d1 = Math.abs((e.x1 - w.x1) * uy - (e.y1 - w.y1) * ux);
      var d2 = Math.abs((e.x2 - w.x1) * uy - (e.y2 - w.y1) * ux);
      if (d1 > 0.02 || d2 > 0.02) continue;
      var a1 = (e.x1 - w.x1) * ux + (e.y1 - w.y1) * uy;
      var a2 = (e.x2 - w.x1) * ux + (e.y2 - w.y1) * uy;
      var t0 = Math.min(a1, a2), t1 = Math.max(a1, a2);
      if (t1 < -0.02 || t0 > len + 0.02) continue;
      return { wall: w, t0: t0, t1: t1, len: len };
    }
    return null;
  }

  global.HomemakerGeom = {
    clamp: clamp, dist: dist, distToSegment: distToSegment,
    pointInPolygon: pointInPolygon, pointInRect: pointInRect,
    wallLength: wallLength, wallAngleDeg: wallAngleDeg,
    openingDir: openingDir, openingEnds: openingEnds,
    splitWallAtOpenings: splitWallAtOpenings,
    findWallForOpening: findWallForOpening,
    snap: snap, snapAngle: snapAngle, rotatePoint: rotatePoint,
    formatLength: formatLength, formatAngle: formatAngle,
    uid: uid, deepClone: deepClone,
  };
})(typeof window !== 'undefined' ? window : globalThis);
