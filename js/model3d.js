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
    if (activeStyle && activeStyle.voxel) {
      // Voxel: cylinders become chunky boxes.
      var r = Math.max(rTop, rBottom);
      return box(group, material, cx, cy, cz, r * 2, height, r * 2);
    }
    var m = new global.THREE.Mesh(
      new global.THREE.CylinderGeometry(rTop, rBottom, height, segments || 20), material);
    m.position.set(cx, cy, cz);
    m.castShadow = true;
    group.add(m);
    return m;
  }

  // ------------------------------------------------------------ styles
  // ARCHITECTURE — named models, style decides the art.
  //
  // The base file (the plan / data layer) stores only the NAME of a
  // model — the item's `type` (e.g. 'sofa', 'chair', 'lamp') — plus
  // its position, size and height. It never stores style or art.
  // The STYLE decides which 3D art to display for that name.
  //
  // The registry is keyed by the named model and by the style:
  //   - BUILDERS (below) is keyed by the model name. A builder makes
  //     the model's base geometry once, shared by every style.
  //   - STYLES is keyed by style id. Each style provides its own
  //     art for every name: a palette transform, a material
  //     treatment, and geometry tweaks (outlines, studs, lumps,
  //     voxel cubes, pixel texture) applied by applyStyle().
  //   - buildItemModel(type, w, h, color, styleId) is the canonical
  //     lookup: name -> style -> art. It builds the named model's
  //     geometry and restyles it with the given style's art.
  //
  // So a style switch never touches the plan — it only re-runs this
  // lookup with a different style, and the scene rebuilds with the
  // new art. Adding a style = one entry in STYLES. Adding a named
  // model = one entry in the catalog + one builder in BUILDERS,
  // and every style then provides its version of it.
  //
  // The voxel style is the exception — it needs blocky shapes at
  // build time, so cyl() and the plant builder check activeStyle.

  var currentStyleId = 'sims';
  var activeStyle = null; // the style being built right now (build time only)

  function hslOf(hex) {
    var c = new global.THREE.Color(hex);
    var o = {};
    c.getHSL(o);
    return o; // {h, s, l} in 0..1
  }

  function hexFromHSL(h, s, l) {
    return '#' + new global.THREE.Color().setHSL(
      ((h % 1) + 1) % 1,
      Math.max(0, Math.min(1, s)),
      Math.max(0, Math.min(1, l))).getHexString();
  }

  /** Move a hue toward a target hue by amt (0..1), shortest way round. */
  function shiftHue(h, target, amt) {
    var d = target - h;
    while (d > 0.5) d -= 1;
    while (d < -0.5) d += 1;
    return ((h + d * amt) % 1 + 1) % 1;
  }

  /** Build a palette function from an HSL transform. */
  function hslTransform(fn) {
    return function (hex) {
      var o = hslOf(hex);
      var r = fn(o.h, o.s, o.l) || {};
      return hexFromHSL(
        r.h != null ? r.h : o.h,
        r.s != null ? r.s : o.s,
        r.l != null ? r.l : o.l);
    };
  }

  function nearestPalette(hex, palette) {
    var n = parseInt(hex.slice(1), 16);
    var r = (n >> 16) & 0xff, g = (n >> 8) & 0xff, b = n & 0xff;
    var best = palette[0], bestD = Infinity;
    palette.forEach(function (p) {
      var m = parseInt(p.slice(1), 16);
      var dr = r - ((m >> 16) & 0xff), dg = g - ((m >> 8) & 0xff), db = b - (m & 0xff);
      var d = dr * dr + dg * dg + db * db;
      if (d < bestD) { bestD = d; best = p; }
    });
    return best;
  }

  // Limited retro palette (16-bit era) and toy-brick primaries.
  var PIXEL_PALETTE = [
    '#000000', '#ffffff', '#e8e8e8', '#808080', '#d82800', '#f83800',
    '#f8b800', '#00a800', '#0058f8', '#3cbcfc', '#fc746c', '#f878f8',
    '#7c3a00', '#8a5a2b', '#4a4a4a', '#a4e4fc',
  ];
  var LEGO_PALETTE = [
    '#d01012', '#0055bf', '#f2cd37', '#237841',
    '#f4f4f4', '#1b2a34', '#fe8a18', '#aa7d55',
  ];

  var STYLES = {
    sims: {
      id: 'sims', name: 'Sims',
      color: hslTransform(function (h, s, l) {
        return { s: s * 0.85, l: Math.min(1, l * 1.12 + 0.06) };
      }),
      rough: 0.75, metal: 0.05,
    },
    lowpoly: {
      id: 'lowpoly', name: 'Low-poly',
      color: hslTransform(function (h, s, l) {
        return { s: Math.min(1, s * 1.35 + 0.08), l: Math.max(0.35, Math.min(0.75, l)) };
      }),
      rough: 0.9, flat: true,
    },
    voxel: {
      id: 'voxel', name: 'Voxel',
      color: hslTransform(function (h, s, l) {
        return { s: Math.min(1, s * 1.25 + 0.05), l: Math.max(0.4, Math.min(0.8, l)) };
      }),
      rough: 0.95, flat: true, voxel: true,
    },
    toon: {
      id: 'toon', name: 'Toon',
      color: hslTransform(function (h, s, l) {
        return { s: Math.min(1, s * 1.2), l: Math.max(0.45, Math.min(0.72, l)) };
      }),
      rough: 0.6, outline: true,
    },
    clay: {
      id: 'clay', name: 'Clay',
      color: hslTransform(function (h, s, l) {
        return { h: shiftHue(h, 0.07, 0.5), s: s * 0.65, l: Math.min(1, l * 1.08) };
      }),
      rough: 1.0, lump: true,
    },
    papercraft: {
      id: 'papercraft', name: 'Papercraft',
      color: hslTransform(function (h, s, l) {
        return { s: s * 0.55, l: Math.min(1, l * 1.25 + 0.1) };
      }),
      rough: 0.95, flat: true,
    },
    pixel: {
      id: 'pixel', name: 'Pixel',
      color: function (hex) { return nearestPalette(hex, PIXEL_PALETTE); },
      rough: 0.9, flat: true, pixel: true,
    },
    scandi: {
      id: 'scandi', name: 'Scandi',
      color: hslTransform(function (h, s, l) {
        return { s: s * 0.4, l: Math.min(1, l * 1.3 + 0.12) };
      }),
      rough: 0.9,
    },
    retro70s: {
      id: 'retro70s', name: 'Retro 70s',
      color: hslTransform(function (h, s, l) {
        return { h: shiftHue(h, 0.08, 0.6), s: Math.min(1, s * 1.1), l: Math.max(0.35, Math.min(0.7, l)) };
      }),
      rough: 0.85,
    },
    cyberpunk: {
      id: 'cyberpunk', name: 'Cyberpunk',
      color: hslTransform(function (h, s, l) {
        return { s: Math.min(1, s * 1.15), l: l * 0.35 + 0.04 };
      }),
      rough: 0.35, metal: 0.6, neon: true,
    },
    zen: {
      id: 'zen', name: 'Zen',
      color: hslTransform(function (h, s, l) {
        return { h: shiftHue(h, 0.09, 0.4), s: s * 0.45, l: Math.min(1, l * 1.12 + 0.05) };
      }),
      rough: 0.85,
    },
    artdeco: {
      id: 'artdeco', name: 'Art Deco',
      color: function (hex) {
        var o = hslOf(hex);
        if (o.l < 0.35) return '#1a1a1a';
        if (o.l < 0.65) return '#c9a227';
        return '#f2e8c9';
      },
      rough: 0.4, metal: 0.5, outline: true,
    },
    cottagecore: {
      id: 'cottagecore', name: 'Cottagecore',
      color: hslTransform(function (h, s, l) {
        var target = (h > 0.2 && h < 0.45) ? 0.28 : 0.12; // sage or cream
        return { h: shiftHue(h, target, 0.4), s: s * 0.55, l: Math.min(1, l * 1.15 + 0.08) };
      }),
      rough: 0.95,
    },
    lego: {
      id: 'lego', name: 'Lego',
      color: function (hex) { return nearestPalette(hex, LEGO_PALETTE); },
      rough: 0.5, studs: true,
    },
  };

  function styleById(id) { return STYLES[id] || STYLES.sims; }

  function styleList() {
    return Object.keys(STYLES).map(function (id) {
      return { id: id, name: STYLES[id].name };
    });
  }

  function setStyle(id) {
    currentStyleId = styleById(id).id;
    return currentStyleId;
  }

  function getStyle() { return currentStyleId; }

  /** Slight low-frequency vertex wobble (handmade clay feel). */
  function lumpify(geometry, pos) {
    var attr = geometry.attributes && geometry.attributes.position;
    if (!attr) return;
    var seed = pos ? (pos.x * 12.9898 + pos.y * 78.233 + pos.z * 37.719) % 1 : 0;
    var amp = 0.012, f = 2.5;
    for (var i = 0; i < attr.count; i++) {
      var x = attr.getX(i), y = attr.getY(i), z = attr.getZ(i);
      var n = Math.sin(x * f + seed * 6.28) * Math.sin(y * f + seed * 12.56) * Math.sin(z * f + seed * 3.14);
      attr.setXYZ(i, x + n * amp, y + n * amp * 0.7, z + n * amp);
    }
    attr.needsUpdate = true;
  }

  /** Bold dark outlines (toon / art deco): EdgesGeometry on each mesh. */
  function addOutlines(group) {
    var lines = [];
    group.traverse(function (o) {
      if (!o.isMesh || !o.geometry) return;
      var edges = new global.THREE.EdgesGeometry(o.geometry, 30);
      var l = new global.THREE.LineSegments(edges,
        new global.THREE.LineBasicMaterial({ color: 0x1f2937 }));
      l.position.copy(o.position);
      l.rotation.copy(o.rotation);
      l.scale.copy(o.scale);
      lines.push({ parent: o.parent, line: l });
    });
    lines.forEach(function (item) { item.parent.add(item.line); });
  }

  /** Toy-brick studs on the top face (lego). */
  function addStuds(group) {
    var bb = new global.THREE.Box3().setFromObject(group);
    var w = bb.max.x - bb.min.x, d = bb.max.z - bb.min.z;
    var top = bb.max.y;
    if (w <= 0 || d <= 0) return;
    // Studs take the colour of the topmost part of the model.
    var topColor = 0xffffff, topY = -Infinity;
    group.traverse(function (o) {
      if (!o.isMesh || !o.geometry || !o.material || !o.material.color) return;
      var b = new global.THREE.Box3().setFromObject(o);
      if (b.max.y > topY) { topY = b.max.y; topColor = o.material.color.getHex(); }
    });
    var step = 0.14;
    var nx = Math.max(1, Math.floor(w / step));
    var nz = Math.max(1, Math.floor(d / step));
    if (nx > 6) nx = 6;
    if (nz > 6) nz = 6;
    var m = new global.THREE.MeshStandardMaterial({ color: topColor, roughness: 0.5 });
    for (var i = 0; i < nx; i++) {
      for (var j = 0; j < nz; j++) {
        var stud = new global.THREE.Mesh(
          new global.THREE.CylinderGeometry(0.035, 0.035, 0.025, 12), m);
        stud.position.set(
          bb.min.x + (i + 0.5) * (w / nx),
          top + 0.012,
          bb.min.z + (j + 0.5) * (d / nz));
        stud.castShadow = true;
        group.add(stud);
      }
    }
  }

  // A small deterministic pixel-noise texture (retro pixel style).
  // Created lazily; skipped when there is no 2D canvas (headless test).
  var _pixelTex = null;
  function pixelTexture() {
    if (_pixelTex) return _pixelTex;
    if (typeof document === 'undefined') return null;
    try {
      var c = document.createElement('canvas');
      c.width = 16; c.height = 16;
      var ctx = c.getContext('2d');
      if (!ctx) return null;
      for (var y = 0; y < 16; y++) {
        for (var x = 0; x < 16; x++) {
          var v = 225 + Math.floor(((x * 7 + y * 13) % 5) * 6);
          ctx.fillStyle = 'rgb(' + v + ',' + v + ',' + v + ')';
          ctx.fillRect(x, y, 1, 1);
        }
      }
      var tex = new global.THREE.CanvasTexture(c);
      tex.wrapS = tex.wrapT = global.THREE.RepeatWrapping;
      tex.repeat.set(3, 3);
      _pixelTex = tex;
      return tex;
    } catch (e) { return null; }
  }

  /** Restyle a built group: palette, material, outlines, studs, lumps. */
  function applyStyle(group, style) {
    if (!style) return;
    var done = new Set(); // a material may be shared by several meshes
    group.traverse(function (o) {
      if (!o.isMesh) return;
      var m = o.material;
      if (m && m.color && !done.has(m)) {
        done.add(m);
        if (style.color) m.color.set(style.color('#' + m.color.getHexString()));
        if (style.flat) m.flatShading = true;
        if (style.rough != null) m.roughness = style.rough;
        if (style.metal != null) m.metalness = style.metal;
        if (style.neon) {
          var hue = hslOf('#' + m.color.getHexString()).h;
          var neon = (hue < 0.15 || hue > 0.85) ? '#ff2ea6' : '#00e5ff';
          m.emissive = new global.THREE.Color(neon);
          m.emissiveIntensity = 0.25;
        }
        if (style.pixel) {
          var tex = pixelTexture();
          if (tex) m.map = tex;
        }
        m.needsUpdate = true;
      }
      if (style.lump && o.geometry) lumpify(o.geometry, o.position);
    });
    if (style.outline) addOutlines(group);
    if (style.studs) addStuds(group);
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
      var r = Math.min(w, h) * 0.42;
      if (activeStyle && activeStyle.voxel) {
        box(g, leaf, w / 2, 0.62, h / 2, r * 2, r * 2 * 1.25, r * 2);
      } else {
        var s = new global.THREE.Mesh(new global.THREE.SphereGeometry(r, 12, 10), leaf);
        s.position.set(w / 2, 0.62, h / 2);
        s.scale.y = 1.25;
        s.castShadow = true;
        g.add(s);
      }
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
   * Build a THREE.Group for a catalog item, in the given style
   * (or the current style). Falls back to a plain box for unknown
   * types so the plan never fails to render. Every style covers
   * every type: the shared builders define the shape, applyStyle
   * restyles it in that style's manner.
   */
  /**
   * The 3D art for a named model in a style: name -> style -> art.
   * `type` is the model's name from the catalog (e.g. 'sofa'); the
   * style is the art to show for that name. Callers pass the style
   * explicitly; when omitted it falls back to the current style
   * (setStyle). The base geometry comes from BUILDERS[type]; the
   * style's own art (palette, material, outlines, studs, lumps,
   * voxel, pixels) is applied by applyStyle(). A style switch only
   * re-runs this lookup — the plan is never modified.
   */
  function buildItemModel(type, w, h, color, styleId) {
    THREE = global.THREE;
    var style = styleById(styleId || currentStyleId);
    var g = new global.THREE.Group();
    var builder = BUILDERS[type];
    if (typeof builder === 'string') builder = BUILDERS[builder];
    activeStyle = style;
    try {
      if (typeof builder === 'function') {
        builder(g, w, h, color);
      } else {
        box(g, mat(color || '#9aa5b1'), w / 2, 0.3, h / 2, w, 0.6, h);
      }
    } finally {
      activeStyle = null;
    }
    applyStyle(g, style);
    return g;
  }

  global.HomemakerModel3D = {
    buildItemModel: buildItemModel,
    shade: shade,
    styleList: styleList,
    styleById: styleById,
    setStyle: setStyle,
    getStyle: getStyle,
  };
})(typeof window !== 'undefined' ? window : globalThis);
