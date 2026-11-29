// Homemaker — procedural 3D models.
//
// v1 uses simple box-built models with good colours (a clean Sims-like
// look) so the app works with zero downloads. Each type maps to a
// builder; a real GLB can replace a builder later by dropping a file
// named after the type id into models/ (see models/README.md).
// All models are built in plan space: x = east, z = south, y = up,
// origin at the item's top-left corner, footprint w (x) by h (z).
(function (global) {
  'use strict';

  var THREE = null; // set on first build

  function mat(color, opts) {
    return new global.THREE.MeshStandardMaterial(
      Object.assign({ color: color, roughness: 0.85, metalness: 0.05 }, opts || {}));
  }

  // Box centred at (cx, cy, cz) with size (sx, sy, sz).
  function box(group, material, cx, cy, cz, sx, sy, sz) {
    var m = new global.THREE.Mesh(new global.THREE.BoxGeometry(sx, sy, sz), material);
    m.position.set(cx, cy, cz);
    m.castShadow = true;
    m.receiveShadow = true;
    group.add(m);
    return m;
  }

  function cyl(group, material, cx, cy, cz, rTop, rBottom, height, segments) {
    var m = new global.THREE.Mesh(
      new global.THREE.CylinderGeometry(rTop, rBottom, height, segments || 20), material);
    m.position.set(cx, cy, cz);
    m.castShadow = true;
    group.add(m);
    return m;
  }

  var BUILDERS = {
    sofa: function (g, w, h, color) {
      var f = mat(color), d = mat(shade(color, -18));
      box(g, f, w / 2, 0.22, h / 2, w, 0.44, h);            // seat base
      box(g, d, w / 2, 0.55, 0.09, w, 0.62, 0.18);          // backrest
      box(g, d, 0.09, 0.5, h / 2, 0.18, 0.5, h);            // left arm
      box(g, d, w - 0.09, 0.5, h / 2, 0.18, 0.5, h);        // right arm
      box(g, mat('#e8e2d4'), w / 2, 0.45, h / 2, w - 0.5, 0.08, h - 0.3); // cushions
    },
    loveseat: 'sofa',
    armchair: 'sofa',
    chair: function (g, w, h, color) {
      var f = mat(color);
      box(g, f, w / 2, 0.24, h / 2, w, 0.08, h);
      box(g, f, w / 2, 0.5, 0.06, w, 0.55, 0.08);
      [[0.06, 0.06], [w - 0.06, 0.06], [0.06, h - 0.06], [w - 0.06, h - 0.06]].forEach(function (p) {
        box(g, mat('#5b4636'), p[0], 0.12, p[1], 0.05, 0.24, 0.05);
      });
    },
    bench: function (g, w, h, color) {
      box(g, mat(color), w / 2, 0.24, h / 2, w, 0.08, h);
      box(g, mat('#5b4636'), 0.08, 0.12, h / 2, 0.06, 0.24, h - 0.1);
      box(g, mat('#5b4636'), w - 0.08, 0.12, h / 2, 0.06, 0.24, h - 0.1);
    },
    stool: function (g, w, h, color) {
      cyl(g, mat(color), w / 2, 0.32, h / 2, w * 0.45, w * 0.45, 0.08, 16);
      cyl(g, mat('#5b4636'), w / 2, 0.16, h / 2, 0.04, 0.04, 0.28, 10);
    },
    table: function (g, w, h, color) {
      box(g, mat(color), w / 2, 0.74, h / 2, w, 0.06, h);
      [[0.07, 0.07], [w - 0.07, 0.07], [0.07, h - 0.07], [w - 0.07, h - 0.07]].forEach(function (p) {
        box(g, mat('#5b4636'), p[0], 0.36, p[1], 0.07, 0.72, 0.07);
      });
    },
    coffee_table: 'table',
    side_table: 'table',
    desk: 'table',
    console_table: 'table',
    bed: function (g, w, h, color) {
      box(g, mat('#6f5b43'), w / 2, 0.18, h / 2, w, 0.36, h);          // frame
      box(g, mat('#f1efe8'), w / 2, 0.42, h / 2 + 0.06, w - 0.08, 0.18, h - 0.14); // mattress
      box(g, mat(color), w / 2, 0.5, h / 2 + 0.2, w - 0.08, 0.08, h * 0.55);      // blanket
      box(g, mat('#ffffff'), w / 2, 0.55, 0.14, w - 0.3, 0.1, 0.22);   // pillow
      box(g, mat('#6f5b43'), w / 2, 0.55, 0.03, w, 0.75, 0.08);        // headboard
    },
    bed_single: 'bed',
    nightstand: function (g, w, h, color) {
      box(g, mat(color), w / 2, 0.28, h / 2, w, 0.56, h);
      box(g, mat('#d8cfc0'), w / 2, 0.4, h / 2 + 0.02, w - 0.1, 0.02, 0.05);
    },
    wardrobe: function (g, w, h, color) {
      box(g, mat(color), w / 2, 1.0, h / 2, w, 2.0, h);
      box(g, mat(shade(color, -20)), w / 2, 1.0, 0.02, 0.03, 1.8, 0.02);
    },
    dresser: function (g, w, h, color) {
      box(g, mat(color), w / 2, 0.45, h / 2, w, 0.9, h);
      for (var i = 0; i < 3; i++) {
        box(g, mat(shade(color, 12)), w / 2, 0.2 + i * 0.28, 0.02, w - 0.1, 0.02, 0.04);
      }
    },
    bookshelf: function (g, w, h, color) {
      var f = mat(color);
      box(g, f, w / 2, 0.9, h / 2, w, 1.8, h);
      for (var s = 0; s < 3; s++) {
        box(g, mat('#c9a86a'), w / 2, 0.5 + s * 0.5, h / 2, w - 0.14, 0.22, h - 0.14);
      }
    },
    cabinet: 'dresser',
    chest: 'dresser',
    counter: function (g, w, h, color) {
      box(g, mat(color), w / 2, 0.45, h / 2, w, 0.9, h);
      box(g, mat('#e8e6e1'), w / 2, 0.93, h / 2, w + 0.04, 0.06, h + 0.04);
    },
    island: 'counter',
    stove: function (g, w, h, color) {
      box(g, mat('#3f4750'), w / 2, 0.45, h / 2, w, 0.9, h);
      box(g, mat('#1f2937'), w / 2, 0.91, h / 2, w - 0.06, 0.02, h - 0.06);
      [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(function (s) {
        cyl(g, mat('#111827'), w / 2 + s[0] * w * 0.28, 0.93, h / 2 + s[1] * h * 0.28, 0.09, 0.09, 0.02, 16);
      });
    },
    fridge: function (g, w, h, color) {
      box(g, mat(color), w / 2, 0.95, h / 2, w, 1.9, h);
      box(g, mat('#9ca3af'), w / 2, 1.05, 0.02, 0.04, 0.7, 0.02);
    },
    sink: function (g, w, h, color) {
      box(g, mat('#8a929c'), w / 2, 0.45, h / 2, w, 0.9, h);
      box(g, mat(color), w / 2, 0.9, h / 2, w - 0.1, 0.04, h - 0.1);
      cyl(g, mat('#6b7280'), w / 2, 1.1, 0.05, 0.03, 0.03, 0.35, 8);
    },
    bathtub: function (g, w, h, color) {
      box(g, mat('#ffffff'), w / 2, 0.28, h / 2, w, 0.56, h);
      box(g, mat(color), w / 2, 0.5, h / 2, w - 0.14, 0.1, h - 0.14);
    },
    toilet: function (g, w, h, color) {
      box(g, mat('#ffffff'), w / 2, 0.35, 0.12, w, 0.7, 0.22);
      cyl(g, mat('#ffffff'), w / 2, 0.22, h / 2 + 0.1, w * 0.42, w * 0.34, 0.44, 16);
    },
    vanity: 'counter',
    floor_lamp: function (g, w, h, color) {
      cyl(g, mat('#4b5563'), w / 2, 0.02, h / 2, 0.16, 0.18, 0.04, 16);
      cyl(g, mat('#4b5563'), w / 2, 0.8, h / 2, 0.025, 0.025, 1.6, 8);
      cyl(g, mat(color), w / 2, 1.7, h / 2, 0.2, 0.14, 0.3, 16);
    },
    table_lamp: function (g, w, h, color) {
      cyl(g, mat(color), w / 2, 0.3, h / 2, 0.12, 0.09, 0.22, 14);
      cyl(g, mat('#4b5563'), w / 2, 0.12, h / 2, 0.02, 0.02, 0.2, 8);
    },
    pendant: function (g, w, h, color) {
      cyl(g, mat('#4b5563'), w / 2, 2.2, h / 2, 0.015, 0.015, 0.8, 6);
      cyl(g, mat(color), w / 2, 1.75, h / 2, 0.18, 0.1, 0.25, 16);
    },
    plant: function (g, w, h, color) {
      cyl(g, mat('#a16207'), w / 2, 0.16, h / 2, w * 0.32, w * 0.26, 0.32, 14);
      var leaf = mat(color);
      var s = new global.THREE.Mesh(new global.THREE.SphereGeometry(Math.min(w, h) * 0.42, 12, 10), leaf);
      s.position.set(w / 2, 0.62, h / 2);
      s.scale.y = 1.25;
      s.castShadow = true;
      g.add(s);
    },
    floor_plant: 'plant',
    hanging_plant: 'plant',
    tv: function (g, w, h, color) {
      box(g, mat(color), w / 2, 0.75, h / 2, w, 0.75, 0.06);
      box(g, mat('#0e7490'), w / 2, 0.75, h / 2 + 0.04, w - 0.1, 0.6, 0.02);
    },
    tv_console: 'dresser',
    speaker: function (g, w, h, color) {
      box(g, mat(color), w / 2, 0.35, h / 2, w, 0.7, h);
      cyl(g, mat('#111827'), w / 2, 0.45, 0.02, 0.09, 0.09, 0.02, 14);
    },
    printer: function (g, w, h, color) {
      box(g, mat(color), w / 2, 0.22, h / 2, w, 0.44, h);
      box(g, mat('#e5e7eb'), w / 2, 0.46, h / 2, w - 0.1, 0.04, h - 0.1);
    },
    rug: function (g, w, h, color) {
      box(g, mat(color), w / 2, 0.015, h / 2, w, 0.03, h);
      box(g, mat(shade(color, -15)), w / 2, 0.02, h / 2, w - 0.2, 0.032, h - 0.2);
    },
    mirror: function (g, w, h, color) {
      box(g, mat('#9ca3af'), w / 2, 0.9, h / 2, w, 1.6, 0.06);
      box(g, mat(color), w / 2, 0.9, h / 2 + 0.04, w - 0.08, 1.45, 0.02);
    },
    artwork: function (g, w, h, color) {
      box(g, mat('#6b543a'), w / 2, 0.9, h / 2, w, 1.0, 0.06);
      box(g, mat(color), w / 2, 0.9, h / 2 + 0.04, w - 0.1, 0.85, 0.02);
    },
    dog_bed: function (g, w, h, color) {
      box(g, mat(color), w / 2, 0.1, h / 2, w, 0.2, h);
      box(g, mat(shade(color, -20)), w / 2, 0.2, h / 2, w - 0.16, 0.1, h - 0.16);
    },
    cat_tree: function (g, w, h, color) {
      box(g, mat(color), w / 2, 0.05, h / 2, w, 0.1, h);
      cyl(g, mat('#8a6f4d'), w / 2, 0.6, h / 2, 0.05, 0.05, 1.1, 8);
      box(g, mat(color), w / 2, 1.2, h / 2, w * 0.8, 0.08, h * 0.8);
    },
    laundry: function (g, w, h, color) {
      box(g, mat(color), w / 2, 0.3, h / 2, w, 0.6, h);
      box(g, mat(shade(color, -15)), w / 2, 0.6, h / 2, w - 0.08, 0.04, h - 0.08);
    },
    media_player: function (g, w, h, color) {
      // Small speaker puck (Google Mini / Sonos Amp as a dark box).
      cyl(g, mat(color), w / 2, 0.09, h / 2, w * 0.42, w * 0.46, 0.18, 18);
      cyl(g, mat('#9ca3af'), w / 2, 0.185, h / 2, w * 0.3, w * 0.3, 0.02, 18);
    },
    sensor: function (g, w, h, color) {
      box(g, mat(color), w / 2, 0.2, h / 2, w, 0.4, h);
      box(g, mat('#e5e7eb'), w / 2, 0.42, h / 2, w - 0.12, 0.03, h - 0.12);
    },
    light: 'table_lamp',
    switch: 'generic',
  };

  function shade(hex, amt) {
    var n = parseInt(hex.slice(1), 16);
    var r = Math.max(0, Math.min(255, (n >> 16) + amt));
    var gg = Math.max(0, Math.min(255, ((n >> 8) & 0xff) + amt));
    var b = Math.max(0, Math.min(255, (n & 0xff) + amt));
    return '#' + ((r << 16) | (gg << 8) | b).toString(16).padStart(6, '0');
  }

  /**
   * Build a THREE.Group for a catalog item. Falls back to a plain box
   * for unknown types so the plan never fails to render.
   */
  function buildItemModel(type, w, h, color) {
    THREE = global.THREE;
    var g = new global.THREE.Group();
    var builder = BUILDERS[type];
    if (typeof builder === 'string') builder = BUILDERS[builder];
    if (typeof builder === 'function') {
      builder(g, w, h, color);
    } else {
      box(g, mat(color || '#9aa5b1'), w / 2, 0.3, h / 2, w, 0.6, h);
    }
    return g;
  }

  global.HomemakerModel3D = { buildItemModel: buildItemModel, shade: shade };
})(typeof window !== 'undefined' ? window : globalThis);
