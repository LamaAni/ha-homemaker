// Homemaker — furniture catalog.
//
// Every type has a footprint (default w/h in metres), a colour used in
// both the 2D plan and the procedural 3D model, and a `detail` key that
// tells the 2D renderer which inner lines to draw. Real GLB models can
// replace the procedural ones later (see models/README.md) — the type
// ids here are the stable keys a model file would be named after
// (e.g. models/sofa.glb).
(function (global) {
  'use strict';

  // detail: bed | sofa | table | chair | counter | appliance | plant |
  //         lamp | rug | storage | bath | device | generic
  var CATEGORIES = [
    { id: 'seating', name: 'Seating', types: [
      { id: 'sofa', name: 'Sofa', w: 2.1, h: 0.9, height: 0.86, color: '#5b7fa6', detail: 'sofa' },
      { id: 'loveseat', name: 'Loveseat', w: 1.5, h: 0.9, height: 0.86, color: '#7a9cc6', detail: 'sofa' },
      { id: 'armchair', name: 'Armchair', w: 0.9, h: 0.9, height: 0.86, color: '#8fa8c8', detail: 'sofa' },
      { id: 'chair', name: 'Chair', w: 0.5, h: 0.5, height: 0.78, color: '#a8b8d0', detail: 'chair' },
      { id: 'bench', name: 'Bench', w: 1.2, h: 0.4, height: 0.28, color: '#9c8b70', detail: 'table' },
      { id: 'stool', name: 'Stool', w: 0.4, h: 0.4, height: 0.36, color: '#b09a7a', detail: 'chair' },
    ]},
    { id: 'tables', name: 'Tables', types: [
      { id: 'table', name: 'Dining table', w: 1.8, h: 1.0, height: 0.77, color: '#a9805b', detail: 'table' },
      { id: 'coffee_table', name: 'Coffee table', w: 1.2, h: 0.6, height: 0.77, color: '#b08d68', detail: 'table' },
      { id: 'side_table', name: 'Side table', w: 0.5, h: 0.5, height: 0.77, color: '#b89a78', detail: 'table' },
      { id: 'desk', name: 'Desk', w: 1.4, h: 0.7, height: 0.77, color: '#8a6f4d', detail: 'table' },
      { id: 'console_table', name: 'Console table', w: 1.2, h: 0.4, height: 0.77, color: '#a08060', detail: 'table' },
    ]},
    { id: 'bedroom', name: 'Bedroom', types: [
      { id: 'bed', name: 'Bed (queen)', w: 1.6, h: 2.1, height: 0.93, color: '#7d8fb3', detail: 'bed' },
      { id: 'bed_single', name: 'Bed (single)', w: 1.0, h: 2.0, height: 0.93, color: '#93a5c4', detail: 'bed' },
      { id: 'nightstand', name: 'Nightstand', w: 0.5, h: 0.45, height: 0.56, color: '#8a6f4d', detail: 'storage' },
      { id: 'wardrobe', name: 'Wardrobe', w: 1.8, h: 0.6, height: 2.0, color: '#6f5b43', detail: 'storage' },
    ]},
    { id: 'storage', name: 'Storage', types: [
      { id: 'dresser', name: 'Dresser', w: 1.5, h: 0.5, height: 0.9, color: '#7d6a52', detail: 'storage' },
      { id: 'bookshelf', name: 'Bookshelf', w: 1.0, h: 0.35, height: 1.8, color: '#6b543a', detail: 'storage' },
      { id: 'cabinet', name: 'Cabinet', w: 1.0, h: 0.5, height: 0.9, color: '#8a6f4d', detail: 'storage' },
      { id: 'chest', name: 'Chest', w: 0.9, h: 0.5, height: 0.9, color: '#97795a', detail: 'storage' },
    ]},
    { id: 'kitchen', name: 'Kitchen & dining', types: [
      { id: 'counter', name: 'Counter', w: 0.6, h: 1.8, height: 0.96, color: '#b9c0c8', detail: 'counter' },
      { id: 'stove', name: 'Stove', w: 0.6, h: 0.7, height: 0.94, color: '#4b5563', detail: 'appliance' },
      { id: 'fridge', name: 'Fridge', w: 0.7, h: 0.7, height: 1.9, color: '#d1d5db', detail: 'appliance' },
      { id: 'sink', name: 'Sink', w: 0.6, h: 0.5, height: 1.28, color: '#9fc3d8', detail: 'counter' },
      { id: 'island', name: 'Kitchen island', w: 1.8, h: 0.9, height: 0.96, color: '#a8b0b8', detail: 'counter' },
    ]},
    { id: 'bathroom', name: 'Bathroom', types: [
      { id: 'bathtub', name: 'Bathtub', w: 0.7, h: 1.7, height: 0.56, color: '#cfe3ea', detail: 'bath' },
      { id: 'toilet', name: 'Toilet', w: 0.45, h: 0.65, height: 0.7, color: '#e5e7eb', detail: 'bath' },
      { id: 'vanity', name: 'Vanity', w: 0.8, h: 0.5, height: 0.96, color: '#b9c0c8', detail: 'counter' },
    ]},
    { id: 'lighting', name: 'Lighting', types: [
      { id: 'floor_lamp', name: 'Floor lamp', w: 0.4, h: 0.4, height: 1.85, color: '#f2c94c', detail: 'lamp' },
      { id: 'table_lamp', name: 'Table lamp', w: 0.25, h: 0.25, height: 0.41, color: '#f5d76e', detail: 'lamp' },
      { id: 'pendant', name: 'Pendant', w: 0.35, h: 0.35, height: 2.6, color: '#f2c94c', detail: 'lamp' },
    ]},
    { id: 'plants', name: 'Plants', types: [
      { id: 'plant', name: 'Potted plant', w: 0.4, h: 0.4, height: 0.83, color: '#5da271', detail: 'plant' },
      { id: 'floor_plant', name: 'Floor plant', w: 0.6, h: 0.6, height: 0.94, color: '#4c8a5f', detail: 'plant' },
      { id: 'hanging_plant', name: 'Hanging plant', w: 0.35, h: 0.35, height: 0.8, color: '#6fb184', detail: 'plant' },
    ]},
    { id: 'electronics', name: 'Electronics', types: [
      { id: 'tv', name: 'TV', w: 1.3, h: 0.12, height: 1.13, color: '#1f2937', detail: 'generic' },
      { id: 'tv_console', name: 'TV console', w: 1.5, h: 0.45, height: 0.9, color: '#4b3f31', detail: 'storage' },
      { id: 'speaker', name: 'Speaker', w: 0.3, h: 0.3, height: 0.7, color: '#374151', detail: 'generic' },
      { id: 'printer', name: 'Printer', w: 0.45, h: 0.4, height: 0.48, color: '#6b7280', detail: 'generic' },
    ]},
    { id: 'decor', name: 'Floor & decor', types: [
      { id: 'rug', name: 'Rug', w: 2.0, h: 1.4, height: 0.03, color: '#c9a227', detail: 'rug' },
      { id: 'mirror', name: 'Mirror', w: 0.9, h: 0.08, height: 1.7, color: '#bcd6e2', detail: 'generic' },
      { id: 'artwork', name: 'Artwork', w: 0.8, h: 0.08, height: 1.4, color: '#d97706', detail: 'generic' },
    ]},
    { id: 'pets', name: 'Pets & household', types: [
      { id: 'dog_bed', name: 'Dog bed', w: 0.9, h: 0.7, height: 0.25, color: '#a78bfa', detail: 'generic' },
      { id: 'cat_tree', name: 'Cat tree', w: 0.6, h: 0.6, height: 1.24, color: '#b45309', detail: 'generic' },
      { id: 'laundry', name: 'Laundry basket', w: 0.5, h: 0.4, height: 0.62, color: '#9ca3af', detail: 'generic' },
    ]},
  ];

  // Device kinds that come from Home Assistant (not placeable from the
  // catalog — they arrive with the plan or are added from HA).
  var DEVICE_TYPES = {
    media_player: { name: 'Media player', color: '#f59e0b' },
    sensor: { name: 'Sensor', color: '#0ea5e9' },
    light: { name: 'Light', color: '#fbbf24' },
    switch: { name: 'Switch', color: '#a78bfa' },
  };

  var byId = {};
  CATEGORIES.forEach(function (cat) {
    cat.types.forEach(function (t) {
      t.category = cat.id;
      byId[t.id] = t;
    });
  });

  function getType(id) { return byId[id] || null; }
  function getCategory(id) {
    for (var i = 0; i < CATEGORIES.length; i++) {
      if (CATEGORIES[i].id === id) return CATEGORIES[i];
    }
    return null;
  }
  function deviceType(kind) { return DEVICE_TYPES[kind] || null; }

  /**
   * Draw the inner detail of a furniture footprint on the 2D canvas.
   * ctx is already translated to the item centre and rotated by its
   * angle; w/h are in screen pixels.
   */
  function drawDetail(ctx, detail, w, h) {
    var x = -w / 2, y = -h / 2;
    ctx.strokeStyle = 'rgba(31,41,55,0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (detail === 'bed') {
      // Pillows at the head (top edge).
      ctx.rect(x + 3, y + 3, w / 2 - 5, Math.min(16, h * 0.25));
      ctx.rect(x + w / 2 + 2, y + 3, w / 2 - 5, Math.min(16, h * 0.25));
    } else if (detail === 'sofa') {
      // Backrest bar + seat split.
      ctx.rect(x + 2, y + 2, w - 4, Math.max(6, h * 0.28));
      ctx.moveTo(x + w / 2, y + Math.max(6, h * 0.28));
      ctx.lineTo(x + w / 2, y + h - 2);
    } else if (detail === 'table') {
      ctx.rect(x + 4, y + 4, w - 8, h - 8);
    } else if (detail === 'chair') {
      ctx.moveTo(x + 3, y + 3); ctx.lineTo(x + w - 3, y + h - 3);
      ctx.moveTo(x + w - 3, y + 3); ctx.lineTo(x + 3, y + h - 3);
    } else if (detail === 'counter') {
      ctx.moveTo(x + 4, y + h / 2); ctx.lineTo(x + w - 4, y + h / 2);
    } else if (detail === 'appliance') {
      ctx.arc(0, 0, Math.min(w, h) * 0.22, 0, Math.PI * 2);
    } else if (detail === 'plant') {
      ctx.arc(0, 0, Math.min(w, h) * 0.3, 0, Math.PI * 2);
      ctx.moveTo(0, -Math.min(w, h) * 0.3); ctx.lineTo(0, Math.min(w, h) * 0.3);
      ctx.moveTo(-Math.min(w, h) * 0.3, 0); ctx.lineTo(Math.min(w, h) * 0.3, 0);
    } else if (detail === 'lamp') {
      ctx.arc(0, 0, Math.min(w, h) * 0.32, 0, Math.PI * 2);
    } else if (detail === 'rug') {
      ctx.rect(x + 4, y + 4, w - 8, h - 8);
    } else if (detail === 'storage') {
      var n = Math.max(1, Math.round(w / 22));
      for (var i = 1; i < n; i++) {
        ctx.moveTo(x + (w / n) * i, y + 2);
        ctx.lineTo(x + (w / n) * i, y + h - 2);
      }
    } else if (detail === 'bath') {
      ctx.ellipse(0, 0, w * 0.32, h * 0.32, 0, 0, Math.PI * 2);
    } else {
      return; // generic: no inner detail
    }
    ctx.stroke();
  }

  global.HomemakerCatalog = {
    CATEGORIES: CATEGORIES,
    getType: getType,
    getCategory: getCategory,
    deviceType: deviceType,
    drawDetail: drawDetail,
  };
})(typeof window !== 'undefined' ? window : globalThis);
