// Homemaker — client-side logger.
//
// Captures console errors/warnings, uncaught exceptions, unhandled
// promise rejections, and key app events (style switch, save, load,
// theme, view, 3D pan), and sends them to the hub so Aida can debug
// from the log file instead of guessing from screenshots.
//
// - In-memory ring buffer (last 200 entries) for the inspector.
// - Batched POST to /homemaker/api/log every 5 s, at most ~1
//   request/sec, max 50 entries per request — it cannot spam.
// - Log entries carry a timestamp, a level, a message, and context
//   (style, view, mode, floor) supplied by the app. No personal
//   data, no tokens, no plan contents — only errors, warnings and
//   event names + outcomes.
// - Never throws: if fetch is unavailable or the POST fails, entries
//   stay in the buffer (oldest dropped past the cap) and retry later.
(function (global) {
  'use strict';

  var LOG_URL = 'api/log'; // same origin, proxied to the hub log service
  var BUFFER_CAP = 200;    // entries kept in memory for the inspector
  var BATCH_MAX = 50;      // entries per POST
  var FLUSH_MS = 5000;     // batch interval
  var RETRY_CAP = 500;     // entries kept while the hub is unreachable

  var buffer = [];         // all recent entries, oldest first
  var pending = [];        // entries not yet sent
  var flushing = false;
  var contextProvider = null;
  var flushTimer = null;

  function nowIso() {
    try { return new Date().toISOString(); } catch (e) { return ''; }
  }

  function context() {
    if (typeof contextProvider === 'function') {
      try {
        var c = contextProvider() || {};
        return {
          style: c.style != null ? String(c.style) : '',
          view: c.view != null ? String(c.view) : '',
          mode: c.mode != null ? String(c.mode) : '',
          floor: c.floor != null ? String(c.floor) : '',
        };
      } catch (e) { return {}; }
    }
    return {};
  }

  function push(level, message, name) {
    var entry = {
      ts: nowIso(),
      level: level,
      message: String(message == null ? '' : message).slice(0, 2000),
      context: context(),
    };
    if (name) entry.name = String(name).slice(0, 100);
    buffer.push(entry);
    if (buffer.length > BUFFER_CAP) buffer.splice(0, buffer.length - BUFFER_CAP);
    pending.push(entry);
    if (pending.length > RETRY_CAP) pending.splice(0, pending.length - RETRY_CAP);
    scheduleFlush();
    return entry;
  }

  function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(function () {
      flushTimer = null;
      flush();
    }, FLUSH_MS);
  }

  /** Send the pending entries to the hub. Returns a promise that
   * resolves when the POST finishes (or immediately if there is
   * nothing to send). Failed sends keep the entries for the next flush. */
  function flush() {
    if (flushing || !pending.length) return Promise.resolve(false);
    if (typeof fetch !== 'function') return Promise.resolve(false);
    flushing = true;
    var batch = pending.slice(0, BATCH_MAX);
    return fetch(LOG_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entries: batch }),
    })
      .then(function (r) {
        if (!r.ok) throw new Error('log server said ' + r.status);
        // Drop exactly the entries that were sent.
        pending.splice(0, batch.length);
        return true;
      })
      .catch(function () {
        // Keep the entries; the next flush retries them.
        return false;
      })
      .then(function (ok) {
        flushing = false;
        if (pending.length) scheduleFlush();
        return ok;
      });
  }

  // Wrap console.error / console.warn so app errors are captured too
  // (the originals still run, so nothing is hidden from the console).
  var _error = null, _warn = null, _inLog = false;
  try {
    if (global.console) {
      _error = global.console.error;
      _warn = global.console.warn;
      global.console.error = function () {
        if (!_inLog) {
          _inLog = true;
          try { push('error', Array.prototype.map.call(arguments, String).join(' ')); } catch (e) {}
          _inLog = false;
        }
        if (_error) _error.apply(global.console, arguments);
      };
      global.console.warn = function () {
        if (!_inLog) {
          _inLog = true;
          try { push('warn', Array.prototype.map.call(arguments, String).join(' ')); } catch (e) {}
          _inLog = false;
        }
        if (_warn) _warn.apply(global.console, arguments);
      };
    }
  } catch (e) { /* console unavailable */ }

  // Uncaught exceptions and unhandled rejections (chain any existing handler).
  var _onerror = global.onerror;
  global.onerror = function (msg, src, line, col, err) {
    try {
      push('error', 'uncaught: ' + msg + (src ? ' @ ' + src + ':' + line + ':' + col : '') +
        (err && err.stack ? ' — ' + String(err.stack).slice(0, 500) : ''));
    } catch (e) {}
    if (typeof _onerror === 'function') return _onerror.apply(this, arguments);
    return false;
  };
  if (typeof global.addEventListener === 'function') {
    global.addEventListener('unhandledrejection', function (e) {
      try {
        var reason = e && e.reason;
        push('error', 'unhandled rejection: ' + (reason && reason.message ? reason.message : String(reason)));
      } catch (err) {}
    });
  }

  /** The buffered log as a plain-text file (one JSON line per entry). */
  function logText() {
    return buffer.map(function (e) { return JSON.stringify(e); }).join('\n') + (buffer.length ? '\n' : '');
  }

  /** Download the buffered log as a file. */
  function download() {
    try {
      var blob = new Blob([logText()], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'homemaker-log.txt';
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
      return true;
    } catch (e) { return false; }
  }

  /** Copy the buffered log to the clipboard. Returns a promise. */
  function copy() {
    var text = logText();
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(text).then(function () { return true; });
      }
    } catch (e) {}
    return Promise.resolve(false);
  }

  global.HomemakerLog = {
    info: function (msg, name) { return push('info', msg, name); },
    warn: function (msg, name) { return push('warn', msg, name); },
    error: function (msg, name) { return push('error', msg, name); },
    /** A key app event: info-level, with a short name. */
    event: function (name, msg) { return push('info', msg == null ? name : msg, name); },
    setContext: function (fn) { contextProvider = fn; },
    entries: function () { return buffer.slice(); },
    flush: flush,
    download: download,
    copy: copy,
  };
})(typeof window !== 'undefined' ? window : globalThis);
