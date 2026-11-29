// Homemaker — Home Assistant connector.
//
// The app never talks to Home Assistant on its own and never stores a
// URL or a token. When it runs inside Home Assistant (as a Lovelace
// card), the card wrapper hands it the `hass` object via
// `Homemaker.connect(hass)` (see app.js). Standalone, `hass` stays null
// and entity taps show a "not connected" note instead of failing.
(function (global) {
  'use strict';

  var hass = null;
  var listeners = [];

  function connect(h) {
    hass = h || null;
    updateStatus();
    listeners.forEach(function (fn) { fn(!!hass); });
    return !!hass;
  }

  function connected() { return !!hass; }

  function onChange(fn) { listeners.push(fn); }

  /** Current state object for an entity id, or null. */
  function entityState(entityId) {
    if (!hass || !hass.states) return null;
    for (var i = 0; i < hass.states.length; i++) {
      if (hass.states[i].entity_id === entityId) return hass.states[i];
    }
    return null;
  }

  /** Human state label ("on", "playing", "idle", …) or null. */
  function entityLabel(entityId) {
    var st = entityState(entityId);
    return st ? st.state : null;
  }

  /** Is the entity in an "active" state (on / playing / home …)? */
  function entityActive(entityId) {
    var st = entityLabel(entityId);
    return st === 'on' || st === 'playing' || st === 'home' || st === 'heat';
  }

  /**
   * Toggle an entity. Uses homeassistant.toggle, which works for most
   * domains; media players get the domain service so play/pause works.
   * Returns true when the call was sent.
   */
  function toggle(entityId) {
    if (!hass) return false;
    var domain = entityId.split('.')[0];
    if (domain === 'media_player') {
      var st = entityLabel(entityId);
      var service = (st === 'playing') ? 'media_pause' : 'media_play';
      hass.callService('media_player', service, { entity_id: entityId });
    } else {
      hass.callService('homeassistant', 'toggle', { entity_id: entityId });
    }
    return true;
  }

  /** Turn an entity on/off explicitly. Returns true when sent. */
  function turn(entityId, on) {
    if (!hass) return false;
    var domain = entityId.split('.')[0];
    hass.callService(domain, on ? 'turn_on' : 'turn_off', { entity_id: entityId });
    return true;
  }

  function updateStatus() {
    var el = document.getElementById('haStatus');
    if (!el) return;
    if (hass) {
      el.textContent = 'HA: connected';
      el.classList.add('connected');
    } else {
      el.textContent = 'HA: not connected';
      el.classList.remove('connected');
    }
  }

  // A card wrapper may set window.hass before this script runs, or
  // later. Check once at load and expose connect() for the wrapper.
  if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', function () {
      if (global.hass) connect(global.hass);
      updateStatus();
    });
  }

  global.HomemakerHA = {
    connect: connect,
    connected: connected,
    onChange: onChange,
    entityState: entityState,
    entityLabel: entityLabel,
    entityActive: entityActive,
    toggle: toggle,
    turn: turn,
  };
})(typeof window !== 'undefined' ? window : globalThis);
