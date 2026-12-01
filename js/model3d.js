// Homemaker — 3D models: procedural builders + real GLB files.
//
// Every catalog type has a procedural builder (boxes, capsules,
// spheres) so the app works with zero downloads. A style can ALSO
// ship real GLB files under models/<style>/<type>.glb (e.g.
// models/lowpoly/sofa.glb, Kenney Furniture Kit, CC0) — see
// models/README.md. When a GLB exists for the (type, style) pair,
// buildItemModel returns the procedural model as an immediate
// placeholder and swaps the GLB in when it arrives; when the file
// is missing or fails to parse, the placeholder simply stays.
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

  // Rounded helpers (item 14). In the voxel style they degrade to
  // chunky boxes, mirroring how cyl() already handles voxel.
  function ball(group, material, cx, cy, cz, r) {
    if (activeStyle && activeStyle.voxel) {
      return box(group, material, cx, cy, cz, r * 2, r * 2, r * 2);
    }
    var m = new global.THREE.Mesh(new global.THREE.SphereGeometry(r, 16, 12), material);
    m.position.set(cx, cy, cz);
    m.castShadow = true;
    group.add(m);
    return m;
  }

  // A capsule along Y (a cylinder with hemispherical ends).
  function capsule(group, material, cx, cy, cz, r, len) {
    if (activeStyle && activeStyle.voxel) {
      return box(group, material, cx, cy, cz, r * 2, len + r * 2, r * 2);
    }
    var m = new global.THREE.Mesh(
      new global.THREE.CapsuleGeometry(r, Math.max(0.01, len), 6, 12), material);
    m.position.set(cx, cy, cz);
    m.castShadow = true;
    group.add(m);
    return m;
  }

  // A hemisphere (dome), flat side down, standing on cy.
  function dome(group, material, cx, cy, cz, r) {
    if (activeStyle && activeStyle.voxel) {
      return box(group, material, cx, cy + r / 2, cz, r * 2, r, r * 2);
    }
    var geo = new global.THREE.SphereGeometry(r, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2);
    var m = new global.THREE.Mesh(geo, material);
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

  // Item 14: builders are rounded, multi-part models (soft sofa with
  // cushions and throw pillows, proper coffee table, rug, dome-shade
  // lamp, leafy monstera, TV console with a TV) — the shape the Sims
  // preview showed — not plain boxes. The helpers ball/capsule/dome
  // give the rounded forms; style only changes palette/material.
  var BUILDERS = {
    sofa: function (g, w, h, color) {
      var f = mat(color), d = mat(shade(color, -18)), cushion = mat('#e8e2d4');
      // Soft, rounded seat base: a capsule squashed flat, plus a box core.
      capsule(g, f, w / 2, 0.3, h / 2, 0.2, Math.max(0.05, w - 0.6)).rotation.z = Math.PI / 2;
      box(g, f, w / 2, 0.2, h / 2, w - 0.1, 0.4, h - 0.1);
      // Two seat cushions, slightly rounded.
      ball(g, cushion, w / 2 - w * 0.24, 0.42, h / 2, 0.16);
      ball(g, cushion, w / 2 + w * 0.24, 0.42, h / 2, 0.16);
      box(g, cushion, w / 2 - w * 0.24, 0.42, h / 2, w * 0.4, 0.12, h - 0.3);
      box(g, cushion, w / 2 + w * 0.24, 0.42, h / 2, w * 0.4, 0.12, h - 0.3);
      // Rounded backrest and arms.
      capsule(g, d, w / 2, 0.6, 0.08, 0.16, Math.max(0.05, w - 0.5)).rotation.z = Math.PI / 2;
      box(g, d, w / 2, 0.55, 0.09, w, 0.5, 0.18);
      capsule(g, d, 0.1, 0.55, h / 2, 0.14, Math.max(0.05, h - 0.4)).rotation.x = Math.PI / 2;
      capsule(g, d, w - 0.1, 0.55, h / 2, 0.14, Math.max(0.05, h - 0.4)).rotation.x = Math.PI / 2;
      // Throw pillows, tipped back against the arms.
      var p1 = ball(g, mat('#e8b4b8'), w * 0.2, 0.52, h / 2, 0.11);
      p1.scale.set(1, 1.15, 0.55); p1.rotation.z = 0.35;
      var p2 = ball(g, mat('#7ba05b'), w * 0.8, 0.52, h / 2, 0.11);
      p2.scale.set(1, 1.15, 0.55); p2.rotation.z = -0.35;
      // Short wooden feet.
      [[0.12, 0.12], [w - 0.12, 0.12], [0.12, h - 0.12], [w - 0.12, h - 0.12]].forEach(function (p) {
        box(g, mat('#5b4636'), p[0], 0.03, p[1], 0.06, 0.06, 0.06);
      });
    },
    loveseat: 'sofa',
    armchair: 'sofa',
    chair: function (g, w, h, color) {
      var f = mat(color);
      // Rounded seat and a curved backrest.
      ball(g, f, w / 2, 0.26, h / 2, Math.min(w, h) * 0.42).scale.y = 0.35;
      box(g, f, w / 2, 0.24, h / 2, w, 0.08, h);
      var back = capsule(g, f, w / 2, 0.52, 0.06, Math.min(w, h) * 0.22, 0.18);
      back.rotation.x = -0.18;
      [[0.06, 0.06], [w - 0.06, 0.06], [0.06, h - 0.06], [w - 0.06, h - 0.06]].forEach(function (p) {
        box(g, mat('#5b4636'), p[0], 0.12, p[1], 0.05, 0.24, 0.05);
      });
    },
    bench: function (g, w, h, color) {
      capsule(g, mat(color), w / 2, 0.28, h / 2, 0.12, Math.max(0.05, w - 0.4)).rotation.z = Math.PI / 2;
      box(g, mat(color), w / 2, 0.24, h / 2, w, 0.08, h);
      box(g, mat('#5b4636'), 0.08, 0.12, h / 2, 0.06, 0.24, h - 0.1);
      box(g, mat('#5b4636'), w - 0.08, 0.12, h / 2, 0.06, 0.24, h - 0.1);
    },
    stool: function (g, w, h, color) {
      dome(g, mat(color), w / 2, 0.3, h / 2, w * 0.45);
      cyl(g, mat(color), w / 2, 0.3, h / 2, w * 0.45, w * 0.4, 0.08, 16);
      cyl(g, mat('#5b4636'), w / 2, 0.16, h / 2, 0.04, 0.04, 0.28, 10);
      ball(g, mat('#5b4636'), w / 2, 0.02, h / 2, 0.05);
    },
    table: function (g, w, h, color) {
      // Rounded slab top on four turned legs.
      capsule(g, mat(color), w / 2, 0.74, h / 2, 0.04, Math.max(0.05, w - 0.2)).rotation.z = Math.PI / 2;
      box(g, mat(color), w / 2, 0.74, h / 2, w, 0.05, h);
      [[0.07, 0.07], [w - 0.07, 0.07], [0.07, h - 0.07], [w - 0.07, h - 0.07]].forEach(function (p) {
        cyl(g, mat('#5b4636'), p[0], 0.36, p[1], 0.045, 0.035, 0.72, 10);
        ball(g, mat('#5b4636'), p[0], 0.03, p[1], 0.045);
      });
    },
    coffee_table: function (g, w, h, color) {
      // Low rounded top, a lower shelf, a book and a mug on top.
      capsule(g, mat(color), w / 2, 0.34, h / 2, 0.045, Math.max(0.05, w - 0.2)).rotation.z = Math.PI / 2;
      box(g, mat(color), w / 2, 0.34, h / 2, w, 0.05, h);
      box(g, mat(shade(color, -25)), w / 2, 0.12, h / 2, w - 0.15, 0.04, h - 0.15);
      [[0.08, 0.08], [w - 0.08, 0.08], [0.08, h - 0.08], [w - 0.08, h - 0.08]].forEach(function (p) {
        cyl(g, mat('#5b4636'), p[0], 0.17, p[1], 0.03, 0.025, 0.3, 8);
      });
      box(g, mat('#a6341f'), w * 0.3, 0.39, h / 2, 0.28, 0.03, 0.2);
      box(g, mat('#e8e2d4'), w * 0.3, 0.41, h / 2, 0.26, 0.02, 0.18);
      cyl(g, mat('#f4f4f4'), w * 0.68, 0.42, h / 2, 0.045, 0.04, 0.09, 12);
    },
    side_table: 'table',
    desk: 'table',
    console_table: 'table',
    bed: function (g, w, h, color) {
      // Wooden frame, rounded mattress, blanket, two pillows, headboard.
      box(g, mat('#6f5b43'), w / 2, 0.18, h / 2, w, 0.36, h);
      ball(g, mat('#f1efe8'), w / 2, 0.42, h / 2 + 0.06, Math.min(w, h) * 0.3).scale.set(1.4, 0.35, 2.4);
      box(g, mat('#f1efe8'), w / 2, 0.42, h / 2 + 0.06, w - 0.08, 0.18, h - 0.14);
      capsule(g, mat(color), w / 2, 0.5, h / 2 + 0.25, 0.1, Math.max(0.05, w - 0.5)).rotation.z = Math.PI / 2;
      box(g, mat(color), w / 2, 0.5, h / 2 + 0.2, w - 0.08, 0.08, h * 0.55);
      ball(g, mat('#ffffff'), w / 2 - w * 0.22, 0.55, 0.14, 0.12).scale.set(1.3, 0.45, 1);
      ball(g, mat('#ffffff'), w / 2 + w * 0.22, 0.55, 0.14, 0.12).scale.set(1.3, 0.45, 1);
      box(g, mat('#ffffff'), w / 2, 0.55, 0.14, w - 0.3, 0.1, 0.22);
      capsule(g, mat('#6f5b43'), w / 2, 0.62, 0.03, 0.09, Math.max(0.05, w - 0.4)).rotation.z = Math.PI / 2;
      box(g, mat('#6f5b43'), w / 2, 0.55, 0.03, w, 0.75, 0.08);
    },
    bed_single: 'bed',
    nightstand: function (g, w, h, color) {
      box(g, mat(color), w / 2, 0.28, h / 2, w, 0.56, h);
      box(g, mat('#d8cfc0'), w / 2, 0.4, h / 2 + 0.02, w - 0.1, 0.02, 0.05);
      ball(g, mat('#8a6f4d'), w / 2, 0.4, h / 2 + 0.03, 0.03);
      cyl(g, mat('#f4f4f4'), w * 0.3, 0.6, h * 0.3, 0.05, 0.04, 0.08, 10);
    },
    wardrobe: function (g, w, h, color) {
      // Rounded top edge, two doors with knobs, a plinth.
      box(g, mat(color), w / 2, 1.0, h / 2, w, 2.0, h);
      capsule(g, mat(shade(color, -8)), w / 2, 1.98, h / 2, 0.06, Math.max(0.05, w - 0.3)).rotation.z = Math.PI / 2;
      box(g, mat(shade(color, -12)), w / 2, 1.0, h / 2 + 0.01, w - 0.08, 1.8, 0.02);
      box(g, mat(shade(color, -20)), w / 2, 1.0, 0.02, 0.03, 1.8, 0.02);
      ball(g, mat('#d8cfc0'), w / 2 - 0.06, 1.0, h / 2 + 0.04, 0.03);
      ball(g, mat('#d8cfc0'), w / 2 + 0.06, 1.0, h / 2 + 0.04, 0.03);
      box(g, mat(shade(color, -30)), w / 2, 0.05, h / 2, w - 0.04, 0.1, h - 0.04);
    },
    dresser: function (g, w, h, color) {
      box(g, mat(color), w / 2, 0.45, h / 2, w, 0.9, h);
      capsule(g, mat(shade(color, 8)), w / 2, 0.88, h / 2, 0.04, Math.max(0.05, w - 0.2)).rotation.z = Math.PI / 2;
      for (var i = 0; i < 3; i++) {
        box(g, mat(shade(color, 12)), w / 2, 0.2 + i * 0.28, 0.02, w - 0.1, 0.02, 0.04);
        ball(g, mat('#8a6f4d'), w / 2, 0.2 + i * 0.28, h / 2 + 0.03, 0.025);
      }
    },
    bookshelf: function (g, w, h, color) {
      var f = mat(color);
      box(g, f, w / 2, 0.9, h / 2, w, 1.8, h);
      capsule(g, mat(shade(color, -15)), w / 2, 1.78, h / 2, 0.05, Math.max(0.05, w - 0.2)).rotation.z = Math.PI / 2;
      for (var s = 0; s < 3; s++) {
        // A row of books, varied heights and colours.
        var n = 5;
        for (var b = 0; b < n; b++) {
          var bh = 0.2 + ((b * 7 + s * 3) % 4) * 0.02;
          var bc = ['#a6341f', '#2e5e8c', '#7ba05b', '#d9a441', '#6b4f8a'][(b + s) % 5];
          box(g, mat(bc), 0.12 + (b + 0.5) * (w - 0.24) / n, 0.38 + s * 0.5 + bh / 2, h / 2,
            (w - 0.24) / n - 0.02, bh, h - 0.2);
        }
      }
      // A small plant on the top shelf.
      ball(g, mat('#3f7d3a'), w * 0.8, 1.62, h / 2, 0.08);
    },
    cabinet: 'dresser',
    chest: 'dresser',
    counter: function (g, w, h, color) {
      box(g, mat(color), w / 2, 0.45, h / 2, w, 0.9, h);
      capsule(g, mat('#e8e6e1'), w / 2, 0.93, h / 2, 0.03, Math.max(0.05, w - 0.1)).rotation.z = Math.PI / 2;
      box(g, mat('#e8e6e1'), w / 2, 0.93, h / 2, w + 0.04, 0.06, h + 0.04);
      ball(g, mat('#8a6f4d'), w / 2, 0.48, h / 2 + 0.02, 0.025);
    },
    island: 'counter',
    stove: function (g, w, h, color) {
      box(g, mat('#3f4750'), w / 2, 0.45, h / 2, w, 0.9, h);
      box(g, mat('#1f2937'), w / 2, 0.91, h / 2, w - 0.06, 0.02, h - 0.06);
      [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(function (s) {
        cyl(g, mat('#111827'), w / 2 + s[0] * w * 0.28, 0.93, h / 2 + s[1] * h * 0.28, 0.09, 0.09, 0.02, 16);
        cyl(g, mat('#4b5563'), w / 2 + s[0] * w * 0.28, 0.94, h / 2 + s[1] * h * 0.28, 0.06, 0.06, 0.01, 16);
      });
      box(g, mat('#1f2937'), w / 2, 0.45, h / 2 + 0.01, w - 0.1, 0.35, 0.02);
    },
    fridge: function (g, w, h, color) {
      box(g, mat(color), w / 2, 0.95, h / 2, w, 1.9, h);
      capsule(g, mat(shade(color, 10)), w / 2, 1.86, h / 2, 0.05, Math.max(0.05, w - 0.2)).rotation.z = Math.PI / 2;
      box(g, mat('#9ca3af'), w / 2, 1.05, 0.02, 0.04, 0.7, 0.02);
      ball(g, mat('#4b5563'), w / 2 - 0.08, 1.05, h / 2 + 0.03, 0.03);
      ball(g, mat('#4b5563'), w / 2 + 0.08, 1.05, h / 2 + 0.03, 0.03);
    },
    sink: function (g, w, h, color) {
      box(g, mat('#8a929c'), w / 2, 0.45, h / 2, w, 0.9, h);
      box(g, mat(color), w / 2, 0.9, h / 2, w - 0.1, 0.04, h - 0.1);
      cyl(g, mat('#6b7280'), w / 2, 1.1, 0.05, 0.03, 0.03, 0.35, 8);
      ball(g, mat('#6b7280'), w / 2, 1.28, 0.05, 0.035);
      cyl(g, mat('#9ca3af'), w / 2, 0.92, h / 2, w * 0.3, w * 0.26, 0.04, 14);
    },
    bathtub: function (g, w, h, color) {
      // Rounded rim, inner basin, a tap.
      ball(g, mat('#ffffff'), w / 2, 0.28, h / 2, Math.min(w, h) * 0.32).scale.set(1.6, 0.5, 2.6);
      box(g, mat('#ffffff'), w / 2, 0.28, h / 2, w, 0.56, h);
      box(g, mat(color), w / 2, 0.5, h / 2, w - 0.14, 0.1, h - 0.14);
      cyl(g, mat('#9ca3af'), w / 2, 0.75, 0.06, 0.03, 0.03, 0.3, 8);
      ball(g, mat('#9ca3af'), w / 2, 0.9, 0.06, 0.04);
    },
    toilet: function (g, w, h, color) {
      box(g, mat('#ffffff'), w / 2, 0.35, 0.12, w, 0.7, 0.22);
      cyl(g, mat('#ffffff'), w / 2, 0.22, h / 2 + 0.1, w * 0.42, w * 0.34, 0.44, 16);
      ball(g, mat('#ffffff'), w / 2, 0.42, h / 2 + 0.1, w * 0.3).scale.y = 0.4;
      cyl(g, mat('#9ca3af'), w / 2, 0.78, 0.06, 0.025, 0.025, 0.1, 8);
    },
    vanity: 'counter',
    floor_lamp: function (g, w, h, color) {
      // Dome shade on a slim pole, round base, a warm bulb glow.
      dome(g, mat(color), w / 2, 1.55, h / 2, 0.2);
      cyl(g, mat(color), w / 2, 1.55, h / 2, 0.2, 0.14, 0.3, 16);
      cyl(g, mat('#4b5563'), w / 2, 0.8, h / 2, 0.025, 0.025, 1.6, 8);
      cyl(g, mat('#4b5563'), w / 2, 0.02, h / 2, 0.16, 0.18, 0.04, 16);
      ball(g, mat('#ffd9a0'), w / 2, 1.62, h / 2, 0.07);
    },
    table_lamp: function (g, w, h, color) {
      dome(g, mat(color), w / 2, 0.2, h / 2, 0.12);
      cyl(g, mat(color), w / 2, 0.2, h / 2, 0.12, 0.09, 0.22, 14);
      cyl(g, mat('#4b5563'), w / 2, 0.08, h / 2, 0.02, 0.02, 0.16, 8);
      ball(g, mat('#ffd9a0'), w / 2, 0.26, h / 2, 0.05);
    },
    pendant: function (g, w, h, color) {
      cyl(g, mat('#4b5563'), w / 2, 2.2, h / 2, 0.015, 0.015, 0.8, 6);
      dome(g, mat(color), w / 2, 1.55, h / 2, 0.18);
      cyl(g, mat(color), w / 2, 1.55, h / 2, 0.18, 0.1, 0.25, 16);
      ball(g, mat('#ffd9a0'), w / 2, 1.62, h / 2, 0.06);
    },
    plant: function (g, w, h, color) {
      // Terracotta pot, a cluster of round leaves (monstera-ish).
      cyl(g, mat('#a16207'), w / 2, 0.16, h / 2, w * 0.32, w * 0.26, 0.32, 14);
      cyl(g, mat(shade('#a16207', 20)), w / 2, 0.3, h / 2, w * 0.32, w * 0.32, 0.04, 14);
      var leaf = mat(color);
      var r = Math.min(w, h) * 0.42;
      if (activeStyle && activeStyle.voxel) {
        box(g, leaf, w / 2, 0.62, h / 2, r * 2, r * 2 * 1.25, r * 2);
        box(g, leaf, w / 2 - r * 0.4, 0.5, h / 2, r, r, r);
        box(g, leaf, w / 2 + r * 0.4, 0.5, h / 2, r, r, r);
      } else {
        var s = new global.THREE.Mesh(new global.THREE.SphereGeometry(r, 12, 10), leaf);
        s.position.set(w / 2, 0.62, h / 2);
        s.scale.y = 1.25;
        s.castShadow = true;
        g.add(s);
        // Leafy blobs around the main one.
        [[-0.35, 0.5, -0.2], [0.35, 0.48, 0.15], [0, 0.78, -0.25], [-0.2, 0.45, 0.35], [0.25, 0.55, -0.35]].forEach(function (p) {
          var b = ball(g, leaf, w / 2 + p[0] * r, p[1] * r + 0.3, h / 2 + p[2] * r, r * 0.45);
          b.scale.y = 1.3;
        });
        // A few thin stems.
        cyl(g, mat('#3f7d3a'), w / 2 - 0.05, 0.45, h / 2, 0.015, 0.015, 0.35, 6);
        cyl(g, mat('#3f7d3a'), w / 2 + 0.05, 0.42, h / 2 + 0.04, 0.015, 0.015, 0.3, 6);
      }
    },
    floor_plant: 'plant',
    hanging_plant: 'plant',
    tv: function (g, w, h, color) {
      // Slim TV on a stand: dark bezel, glowing screen, two feet.
      box(g, mat(color), w / 2, 0.75, h / 2, w, 0.75, 0.06);
      capsule(g, mat(color), w / 2, 1.1, h / 2, 0.03, Math.max(0.05, w - 0.2)).rotation.z = Math.PI / 2;
      box(g, mat('#0e7490'), w / 2, 0.75, h / 2 + 0.04, w - 0.1, 0.6, 0.02);
      ball(g, mat('#7dd3fc'), w / 2 - w * 0.2, 0.75, h / 2 + 0.05, 0.04);
      box(g, mat('#1f2937'), w / 2 - w * 0.3, 0.32, h / 2, 0.25, 0.08, 0.04);
      box(g, mat('#1f2937'), w / 2 + w * 0.3, 0.32, h / 2, 0.25, 0.08, 0.04);
    },
    tv_console: function (g, w, h, color) {
      // Low console with doors, a TV on top, and a soundbar.
      box(g, mat(color), w / 2, 0.32, h / 2, w, 0.64, h);
      capsule(g, mat(shade(color, 8)), w / 2, 0.62, h / 2, 0.04, Math.max(0.05, w - 0.2)).rotation.z = Math.PI / 2;
      box(g, mat(shade(color, -15)), w / 2, 0.32, h / 2 + 0.01, w - 0.08, 0.5, 0.02);
      box(g, mat(shade(color, -20)), w / 2, 0.32, 0.02, 0.03, 0.5, 0.02);
      ball(g, mat('#8a6f4d'), w / 2 - 0.06, 0.32, h / 2 + 0.03, 0.025);
      ball(g, mat('#8a6f4d'), w / 2 + 0.06, 0.32, h / 2 + 0.03, 0.025);
      // The TV itself, standing on the console.
      box(g, mat('#1f2937'), w / 2, 0.78, h / 2, w * 0.85, 0.5, 0.05);
      box(g, mat('#0e7490'), w / 2, 0.78, h / 2 + 0.03, w * 0.8, 0.42, 0.02);
      ball(g, mat('#7dd3fc'), w / 2 - w * 0.2, 0.78, h / 2 + 0.04, 0.03);
      // A slim soundbar under the TV.
      capsule(g, mat('#111827'), w / 2, 0.68, h / 2 + 0.08, 0.02, Math.max(0.05, w * 0.7)).rotation.z = Math.PI / 2;
    },
    speaker: function (g, w, h, color) {
      box(g, mat(color), w / 2, 0.35, h / 2, w, 0.7, h);
      cyl(g, mat('#111827'), w / 2, 0.45, 0.02, 0.09, 0.09, 0.02, 14);
      cyl(g, mat('#111827'), w / 2, 0.25, 0.02, 0.06, 0.06, 0.02, 14);
      ball(g, mat('#4b5563'), w / 2, 0.68, h / 2, 0.04);
    },
    printer: function (g, w, h, color) {
      box(g, mat(color), w / 2, 0.22, h / 2, w, 0.44, h);
      capsule(g, mat(shade(color, 10)), w / 2, 0.44, h / 2, 0.03, Math.max(0.05, w - 0.2)).rotation.z = Math.PI / 2;
      box(g, mat('#e5e7eb'), w / 2, 0.46, h / 2, w - 0.1, 0.04, h - 0.1);
      box(g, mat('#f4f4f4'), w * 0.3, 0.48, h / 2, 0.2, 0.02, 0.12);
    },
    rug: function (g, w, h, color) {
      // A round patterned rug: a flat cylinder (disc) with a border
      // ring and a centre medallion, like the Sims preview's rug.
      cyl(g, mat(color), w / 2, 0.015, h / 2, Math.min(w, h) / 2, Math.min(w, h) / 2, 0.03, 24);
      cyl(g, mat(shade(color, -15)), w / 2, 0.017, h / 2, Math.min(w, h) / 2 - 0.1, Math.min(w, h) / 2 - 0.1, 0.032, 24);
      cyl(g, mat(shade(color, 12)), w / 2, 0.019, h / 2, Math.min(w, h) * 0.28, Math.min(w, h) * 0.28, 0.034, 24);
      ball(g, mat(shade(color, -20)), w / 2, 0.02, h / 2, Math.min(w, h) * 0.12).scale.y = 0.15;
    },
    mirror: function (g, w, h, color) {
      box(g, mat('#9ca3af'), w / 2, 0.9, h / 2, w, 1.6, 0.06);
      dome(g, mat(color), w / 2, 0.5, h / 2 + 0.05, w * 0.4);
      box(g, mat(color), w / 2, 0.9, h / 2 + 0.04, w - 0.08, 1.45, 0.02);
      ball(g, mat('#dbeafe'), w / 2, 1.1, h / 2 + 0.05, 0.08);
    },
    artwork: function (g, w, h, color) {
      box(g, mat('#6b543a'), w / 2, 0.9, h / 2, w, 1.0, 0.06);
      box(g, mat(color), w / 2, 0.9, h / 2 + 0.04, w - 0.1, 0.85, 0.02);
      ball(g, mat(shade(color, 25)), w / 2 - 0.1, 0.95, h / 2 + 0.05, 0.07);
      ball(g, mat(shade(color, -25)), w / 2 + 0.12, 0.8, h / 2 + 0.05, 0.06);
    },
    dog_bed: function (g, w, h, color) {
      // Round cushion with a raised bolster rim.
      cyl(g, mat(color), w / 2, 0.1, h / 2, Math.min(w, h) * 0.42, Math.min(w, h) * 0.46, 0.2, 18);
      ball(g, mat(shade(color, -20)), w / 2, 0.18, h / 2, Math.min(w, h) * 0.3).scale.y = 0.4;
      capsule(g, mat(shade(color, -20)), w / 2, 0.2, h / 2, 0.06, Math.max(0.05, Math.min(w, h) - 0.3)).rotation.z = Math.PI / 2;
    },
    cat_tree: function (g, w, h, color) {
      box(g, mat(color), w / 2, 0.05, h / 2, w, 0.1, h);
      cyl(g, mat('#8a6f4d'), w / 2, 0.6, h / 2, 0.05, 0.05, 1.1, 8);
      box(g, mat(color), w / 2, 1.2, h / 2, w * 0.8, 0.08, h * 0.8);
      dome(g, mat(color), w / 2, 1.26, h / 2, w * 0.3);
      ball(g, mat('#d8cfc0'), w / 2, 0.8, h / 2 + 0.1, 0.06);
    },
    laundry: function (g, w, h, color) {
      box(g, mat(color), w / 2, 0.3, h / 2, w, 0.6, h);
      capsule(g, mat(shade(color, 10)), w / 2, 0.58, h / 2, 0.03, Math.max(0.05, w - 0.2)).rotation.z = Math.PI / 2;
      box(g, mat(shade(color, -15)), w / 2, 0.6, h / 2, w - 0.08, 0.04, h - 0.08);
      ball(g, mat('#8a6f4d'), w / 2, 0.6, h / 2 + 0.03, 0.03);
    },
    media_player: function (g, w, h, color) {
      // Small speaker puck (Google Mini / Sonos Amp as a dark box).
      cyl(g, mat(color), w / 2, 0.09, h / 2, w * 0.42, w * 0.46, 0.18, 18);
      cyl(g, mat('#9ca3af'), w / 2, 0.185, h / 2, w * 0.3, w * 0.3, 0.02, 18);
      ball(g, mat('#4b5563'), w / 2, 0.2, h / 2, 0.04);
    },
    sensor: function (g, w, h, color) {
      box(g, mat(color), w / 2, 0.2, h / 2, w, 0.4, h);
      box(g, mat('#e5e7eb'), w / 2, 0.42, h / 2, w - 0.12, 0.03, h - 0.12);
      ball(g, mat('#10b981'), w / 2, 0.44, h / 2, 0.03);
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


  // ------------------------------------------------------------ GLB models
  // REAL MODELS — a style can ship real GLB files instead of the
  // procedural builders. Layout: models/<style>/<type>.glb, e.g.
  // models/lowpoly/sofa.glb (Kenney Furniture Kit, CC0). The plan
  // still stores only the name (type) + position/size/height; the
  // lookup below is name -> style -> file, and a style switch
  // re-runs buildItemModel, which re-runs this lookup for the new
  // style. A GLB's own colours are its art: applyStyle() is NOT
  // run on it (the file replaces the styled procedural shape).
  //
  // Loading is asynchronous: buildItemModel always returns a group
  // immediately (the procedural model as a placeholder) and the GLB
  // swaps in when it arrives, inside the SAME group — so the scene's
  // position, rotation, scale and selection are untouched. If the
  // file is missing or fails to parse, the placeholder stays and the
  // failure is cached for the session, so the scene never breaks and
  // never re-requests a missing file.
  //
  // A fetch for a missing file is NOT silent in the browser: the
  // 404 still logs a failed request in the console/network tab,
  // which reads as "the app has errors". So the loader never fetches
  // blindly — it consults models/manifest.json first (see
  // glbManifest below) and only fetches pairs the manifest lists.
  var GLB_CACHE = {}; // key 'style/type' -> { status, scene, promise }

  // ------------------------------------------------------------ GLB manifest
  // models/manifest.json lists, per style, the types that actually
  // have a GLB file (generated from the files on disk — see
  // models/README.md). The loader consults it BEFORE fetching
  // anything: a style with no files makes zero GLB requests, and a
  // type with no file in this style makes none either. HA device
  // types (media_player, sensor, light, switch) are procedural by
  // design and are never fetched, whatever the manifest says. If
  // the manifest itself cannot be loaded, NO GLB is fetched at all
  // (procedural only) — the loader never falls back to blind
  // fetching. Fetched once per page load and shared by every item.
  var GLB_MANIFEST_URL = 'models/manifest.json';
  var GLB_NEVER = { media_player: true, sensor: true, light: true, switch: true };
  var glbManifestPromise = null;

  // Fetch the manifest once; resolves to the parsed object, or null
  // when it cannot be loaded (missing, bad JSON, no fetch). Never
  // rejects.
  function glbManifest() {
    if (glbManifestPromise) return glbManifestPromise;
    if (typeof fetch !== 'function') {
      glbManifestPromise = Promise.resolve(null);
    } else {
      glbManifestPromise = fetch(GLB_MANIFEST_URL)
        .then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.json();
        })
        .catch(function () { return null; });
    }
    return glbManifestPromise;
  }

  // True when this (type, style) pair has a GLB file according to
  // the manifest. False for HA device types, always.
  function glbListed(manifest, type, styleId) {
    if (!manifest || GLB_NEVER[type]) return false;
    var list = manifest[styleId];
    return Array.isArray(list) && list.indexOf(type) !== -1;
  }

  function glbUrl(type, styleId) {
    return 'models/' + styleId + '/' + type + '.glb';
  }

  function glbAvailable() {
    return !!(global.THREE && typeof global.THREE.GLTFLoader === 'function');
  }

  // Fetch + parse one GLB, cached per (style, type). Resolves to the
  // parsed scene (a template — never added to the scene directly) or
  // null when the file is missing/unparseable. Never rejects. Only
  // called for pairs the manifest lists (see maybeSwapGLB), so in
  // practice this fetch should always succeed.
  // fetch + arrayBuffer + GLTFLoader.parse is deliberate: it does not
  // depend on the server sending the right MIME type for .glb.
  function loadGLB(type, styleId) {
    var key = styleId + '/' + type;
    var entry = GLB_CACHE[key];
    if (entry) return entry.promise;
    var promise;
    if (!glbAvailable() || typeof fetch !== 'function') {
      promise = Promise.resolve(null);
    } else {
      promise = fetch(glbUrl(type, styleId))
        .then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.arrayBuffer();
        })
        .then(function (buf) {
          return new Promise(function (resolve) {
            try {
              new global.THREE.GLTFLoader().parse(buf, '', function (gltf) {
                resolve(gltf && gltf.scene ? gltf.scene : null);
              }, function () { resolve(null); });
            } catch (e) { resolve(null); }
          });
        })
        .catch(function () { return null; });
    }
    entry = { status: 'loading', scene: null, promise: promise };
    GLB_CACHE[key] = entry;
    promise.then(function (scene) {
      entry.status = scene ? 'ready' : 'failed';
      entry.scene = scene || null;
    });
    return promise;
  }

  // Swap a loaded GLB into a group built by buildItemModel, replacing
  // the procedural placeholder. The GLB is normalised to the
  // placeholder's box — same footprint (w,h) and same natural height
  // — so the scene's vertical scaling (targetH / naturalH) stays
  // correct whether the swap happens before or after the scene
  // measures the group. Only the children are replaced: the group's
  // position/rotation/scale and userData (selection, flatHidden,
  // entity) are untouched.
  function swapGLBInto(group, template, w, h) {
    if (!group || !group.children.length) return;
    var ph = group.userData.placeholderH;
    if (!(ph > 0.001)) return;
    var clone = template.clone(true);
    var cb;
    try {
      cb = new global.THREE.Box3().setFromObject(clone);
    } catch (e) { return; }
    var cw = cb.max.x - cb.min.x, ch = cb.max.y - cb.min.y, cd = cb.max.z - cb.min.z;
    if (cw < 0.001 || cd < 0.001 || ch < 0.001) return;
    var s = Math.min(w / cw, h / cd); // uniform fit inside the footprint
    var sy = ph / ch; // match the placeholder's natural height exactly
    clone.scale.set(s, sy, s);
    clone.position.set(
      w / 2 - ((cb.min.x + cb.max.x) / 2) * s,
      -cb.min.y * sy,
      h / 2 - ((cb.min.z + cb.max.z) / 2) * s);
    clone.traverse(function (o) {
      if (!o.isMesh) return;
      o.castShadow = true;
      o.receiveShadow = true;
      // Kenney files use KHR_materials_unlit (MeshBasicMaterial),
      // which ignores the scene lighting and would look flat next to
      // the lit procedural models. Keep the colour, make it lit.
      if (o.material && o.material.isMeshBasicMaterial) {
        o.material = new global.THREE.MeshStandardMaterial({
          color: o.material.color, roughness: 0.9, metalness: 0.0,
        });
      }
    });
    while (group.children.length) group.remove(group.children[0]);
    group.add(clone);
    group.userData.glbSwapped = true;
  }

  // Kick off (or reuse) the GLB load for this (type, style) and swap
  // it into the group when it arrives. No-ops when the loader is
  // absent, when this is an HA device type, or when the manifest
  // does not list this (type, style) pair — so styles with no files
  // make no requests at all. A group discarded by a rebuild before
  // its load finishes is harmless: the swap lands in a detached
  // group nobody sees.
  function maybeSwapGLB(group, type, w, h, styleId) {
    if (!glbAvailable()) return;
    if (GLB_NEVER[type]) return; // HA device types: procedural by design
    var key = styleId + '/' + type;
    var entry = GLB_CACHE[key];
    if (entry && entry.status === 'failed') return; // known missing
    if (entry && entry.status === 'ready' && entry.scene) {
      swapGLBInto(group, entry.scene, w, h);
      return;
    }
    // Consult the manifest first: only fetch a listed pair. A
    // missing/unloadable manifest means procedural only — never
    // fall back to blind fetching.
    glbManifest().then(function (manifest) {
      if (!glbListed(manifest, type, styleId)) return;
      loadGLB(type, styleId).then(function (scene) {
        if (!scene) return; // missing/unparseable: keep the placeholder
        swapGLBInto(group, scene, w, h);
      }).catch(function () { /* keep the placeholder */ });
    }).catch(function () { /* manifest failed: procedural only */ });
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
    // The placeholder's natural height, so a GLB swapped in later can
    // be normalised to exactly this box (see swapGLBInto). Measured
    // here, before the scene sets the group's scale/position.
    try {
      var pb = new global.THREE.Box3().setFromObject(g);
      g.userData.placeholderH = pb.max.y - pb.min.y;
    } catch (e) {
      g.userData.placeholderH = 0;
    }
    g.userData.glbType = type;
    g.userData.glbStyle = style.id;
    maybeSwapGLB(g, type, w, h, style.id);
    return g;
  }

  global.HomemakerModel3D = {
    buildItemModel: buildItemModel,
    shade: shade,
    styleList: styleList,
    styleById: styleById,
    setStyle: setStyle,
    getStyle: getStyle,
    // GLB loading (tests / debugging): the lookup URL, the
    // per-(style,type) cache, the loader itself, and the manifest
    // (which pairs are listed for a style).
    glbUrl: glbUrl,
    glbCache: function () { return GLB_CACHE; },
    loadGLB: loadGLB,
    glbManifest: glbManifest,
    glbListed: glbListed,
  };
})(typeof window !== 'undefined' ? window : globalThis);
