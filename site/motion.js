// Reads motion.css into a small API for script-driven motion: M.ms('travel'), M.num('tilt-max'),
// M.curve('ease-out') -> function t -> eased t (the same cubic-bezier as CSS), M.css('ease-out') -> the string.
(function () {
  'use strict';
  var cs = getComputedStyle(document.documentElement);
  var raw = function (k) { return cs.getPropertyValue('--m-' + k).trim(); };
  // Cubic-bezier solver (Newton steps, then bisection), as browsers do.
  function bezier(x1, y1, x2, y2) {
    var cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
    var cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
    var sx = function (t) { return ((ax * t + bx) * t + cx) * t; };
    var sy = function (t) { return ((ay * t + by) * t + cy) * t; };
    var dx = function (t) { return (3 * ax * t + 2 * bx) * t + cx; };
    return function (x) {
      if (x <= 0) return 0; if (x >= 1) return 1;
      var t = x, i;
      for (i = 0; i < 6; i++) { var e = sx(t) - x, d = dx(t); if (Math.abs(e) < 1e-5) return sy(t); if (Math.abs(d) < 1e-6) break; t -= e / d; }
      var lo = 0, hi = 1; t = x;
      for (i = 0; i < 30; i++) { var v = sx(t); if (Math.abs(v - x) < 1e-5) break; if (v < x) lo = t; else hi = t; t = (lo + hi) / 2; }
      return sy(t);
    };
  }
  var cache = {};
  window.M = {
    css: raw,
    ms: function (k) { return parseFloat(raw(k)) || 0; },
    num: function (k) { return parseFloat(raw(k)); },
    curve: function (k) {
      if (cache[k]) return cache[k];
      var v = raw(k), m = /cubic-bezier\(([^)]+)\)/.exec(v);
      var f = m ? bezier.apply(null, m[1].split(',').map(Number)) : function (t) { return t; };
      return (cache[k] = f);
    },
    reduce: window.matchMedia('(prefers-reduced-motion: reduce)')
  };
})();
