// TAMIAS install page (install.html): a practice run of the Mac install step.
// Drag the icon into the Applications folder, or press it (click, tap, Enter, Space) to play the same move.
// One requestAnimationFrame loop renders everything; the Web Animations API runs one-shot keyframes.
// Only transform and opacity change. Durations, curves and amounts come from motion.css via motion.js (M).
// With prefers-reduced-motion: reduce the CSS shows the still steps and none of this runs.
// main.js (window.TamiasDownloads) rings the download button for this computer at the end.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var reduce = M.reduce;
  var coarse = window.matchMedia('(pointer: coarse)').matches;

  // ---- geometry: desktop (720 x 320) and phone (342 x 264), in CSS px; nothing is scaled ----
  // Folder parts: one 144 x 120 viewBox, drawn at scale fs.
  var DESK = { w: 720, h: 320, I: 112, fs: 1, icx: 196, icy: 136, fcx: 524, fcy: 142, g: { x0: 196, x1: 524, y: 128, lift: 14 }, labelY: 200, hintB: 28, doneB: 20 };
  var PHONE = { w: 342, h: 264, I: 80, fs: 0.72, icx: 78, icy: 100, fcx: 258, fcy: 104, g: { x0: 78, x1: 258, y: 94, lift: 10 }, labelY: 148, hintB: 18, doneB: 12 };
  var FW = 144, FH = 120, HINGE = [72, 106], BADGE = [126, 30], FRONT = [26, 106];
  var CENTRE_DX = 0, G, f, HOME, FOLDER, OPENING, INSIDE, HIT, OPEN_FAR, OPEN_NEAR, SHRINK_FAR;
  var SEG_A = 0.2, SEG_B = 0.8, N = 26;
  var HELD = M.num('held-scale'), ENTER = M.num('enter-scale'), FLAP = M.num('flap-open');

  var stage = $('stage'), wrap = $('icon-wrap'), tiltEl = $('tilt'), icon = $('icon'), trailEl = $('shadow-lift');
  var back = $('f-back'), flap = $('f-flap'), front = $('f-front'), ring = $('f-ring'), ringTab = $('f-ring-tab'), badge = $('badge'), slot = $('slot');
  var pulseNote = $('pulse-note');
  var pRest = $('p-rest'), pHot = $('p-hot'), pDone = $('p-done');
  var hint = $('hint'), done = $('done'), replay = $('replay'), live = $('live');
  var labApp = $('lab-app'), labFolder = $('lab-folder');

  var clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };
  var lerp = function (a, b, t) { return a + (b - a) * t; };
  var smooth = function (e0, e1, v) { var t = clamp((v - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
  var ease = { out: M.curve('ease-out'), in: M.curve('ease-in'), inOut: M.curve('ease-in-out') };
  var px = function (v) { return v.toFixed(2) + 'px'; };

  // The icon travels the motion curve (icon centre to folder centre); the dotted guide is the curve g.
  function quad(c, s) {
    var u = 1 - s, cy = c.y - 2 * c.lift;
    return { x: u * u * c.x0 + 2 * u * s * (c.x0 + c.x1) / 2 + s * s * c.x1, y: u * u * c.y + 2 * u * s * cy + s * s * c.y };
  }
  var MC;
  var pathAt = function (s) { return quad(MC, s); };
  var guideAt = function (s) { return quad(G.g, s); };
  var sOf = function (x) { return (x - MC.x0) / (MC.x1 - MC.x0); };
  var gOf = function (x) { return (x - G.g.x0) / (G.g.x1 - G.g.x0); };

  // ---- layout ----
  var segs = [];
  function place(el, x, y, w, h) { el.style.left = px(x); el.style.top = px(y); el.style.width = px(w); el.style.height = px(h); }
  function layout() {
    G = window.innerWidth <= 480 ? PHONE : DESK;
    f = G.I / 112;
    var fs = G.fs, fl = G.fcx - FW * fs / 2, ft = G.fcy - FH * fs / 2;
    stage.classList.toggle('is-phone', G === PHONE);
    MC = { x0: G.icx, x1: G.fcx, y: G.icy, lift: G.g.lift };
    HOME = { x: G.icx, y: G.icy };
    FOLDER = { x: G.fcx, y: G.fcy };
    var frontTopOpen = ft + (FRONT[1] - (FRONT[1] - FRONT[0]) * (1 - FLAP)) * fs;
    // Over the folder the icon's visible bottom sits mouth-gap (6 px) above the open front, so the mouth shows.
    OPENING = { x: G.fcx, y: frontTopOpen - parseFloat(M.css('mouth-gap')) * fs - G.I * 0.4025 * ENTER };
    CENTRE_DX = G.w / 2 - G.fcx;
    INSIDE = { x: G.fcx, y: G.fcy + 10 * fs, s: 0.45 };
    HIT = { l: G.fcx - 116 * f, r: G.fcx + 116 * f, t: G.fcy - 98 * f, b: G.fcy + 98 * f }; // invisible, generous
    OPEN_FAR = 200 * f; OPEN_NEAR = 40 * f; SHRINK_FAR = 160 * f;
    place(wrap, G.icx - G.I / 2, G.icy - G.I / 2, G.I, G.I);
    var sl = G.I * 0.8;
    place(slot, G.icx - sl / 2, G.icy - sl / 2, sl, sl); slot.style.borderRadius = px(20 * f);
    [ring, ringTab, back, flap, front].forEach(function (el) {
      place(el, fl, ft, FW * fs, FH * fs);
      el.style.transformOrigin = px(HINGE[0] * fs) + ' ' + px(HINGE[1] * fs);
    });
    place(badge, fl + BADGE[0] * fs - 13, ft + BADGE[1] * fs - 13, 26, 26);
    labApp.style.left = px(G.icx - 70); labApp.style.top = px(G.labelY);
    labFolder.style.left = px(G.fcx - 70); labFolder.style.top = px(G.labelY);
    hint.style.top = px(G.h - G.hintB - 24); done.style.top = ''; done.style.bottom = px(G.doneB);
    // Guide: dotted rest and accent layers as one quadratic over SEG_A..SEG_B; the travelled part as N segments.
    var ns = 'http://www.w3.org/2000/svg', A = guideAt(SEG_A), B = guideAt(SEG_B), g = G.g;
    var Cy = g.y - 2 * g.lift * ((1 - SEG_A) * SEG_B + SEG_A * (1 - SEG_B));
    var d = 'M' + A.x.toFixed(1) + ' ' + A.y.toFixed(1) + 'Q' + ((g.x0 + g.x1) / 2) + ' ' + Cy.toFixed(1) + ' ' + B.x.toFixed(1) + ' ' + B.y.toFixed(1);
    [pRest, pHot].forEach(function (grp) {
      grp.innerHTML = '';
      var p = document.createElementNS(ns, 'path'), c = document.createElementNS(ns, 'circle');
      p.setAttribute('d', d); c.setAttribute('cx', B.x.toFixed(1)); c.setAttribute('cy', B.y.toFixed(1)); c.setAttribute('r', '3');
      grp.appendChild(p); grp.appendChild(c);
    });
    pDone.innerHTML = ''; segs = []; segOn = [];
    for (var i = 0; i < N; i++) {
      var a = guideAt(lerp(SEG_A, SEG_B, i / N)), b = guideAt(lerp(SEG_A, SEG_B, (i + 1) / N));
      var s = document.createElementNS(ns, 'path');
      s.setAttribute('d', 'M' + a.x.toFixed(2) + ' ' + a.y.toFixed(2) + 'L' + (b.x + 0.4).toFixed(2) + ' ' + b.y.toFixed(2));
      pDone.appendChild(s); segs.push(s);
    }
    var e = document.createElementNS(ns, 'circle');
    e.setAttribute('cx', B.x.toFixed(1)); e.setAttribute('cy', B.y.toFixed(1)); e.setAttribute('r', '3');
    pDone.appendChild(e); segs.push(e);
    document.querySelectorAll('.verb').forEach(function (v) { v.textContent = coarse ? 'tap' : 'click'; });
    st.x = HOME.x; st.y = HOME.y;
    render();
  }

  // ---- state and the one render ----
  var st = { mode: 'idle', x: 0, y: 0, s: 1, o: 1, open: null, prog: null, over: false, overT: 0, ry: 0, pick: 0, pickT: 0, vx: 0, tilt: 0, trail: 0 };
  var segOn = [];
  function heldScale() {
    if (st.pick < 0.001) return 1;
    var near = smooth(SHRINK_FAR, OPEN_NEAR, Math.hypot(st.x - FOLDER.x, st.y - FOLDER.y));
    return 1 + (lerp(HELD, ENTER, near) - 1) * st.pick;
  }
  function visualScale() { return st.s * heldScale(); }
  function drawProgress(p) {
    var lit = p * N;
    for (var i = 0; i <= N; i++) {
      var o = i < N ? clamp(lit - i, 0, 1) : (p >= 0.999 ? 1 : 0);
      o = Math.round(o * 20) / 20;
      if (segOn[i] !== o) { segs[i].style.opacity = o; segOn[i] = o; }
    }
  }
  var lastOpen = -1;
  function render() {
    wrap.style.transform = 'translate3d(' + px(st.x - HOME.x) + ',' + px(st.y - HOME.y) + ',0) scale(' + visualScale().toFixed(4) + ')';
    wrap.style.opacity = st.o;
    tiltEl.style.transform = 'rotate(' + st.tilt.toFixed(2) + 'deg)';
    trailEl.style.transform = 'translateX(' + st.trail.toFixed(2) + 'px)';
    // The solid stroke meets the dots under the icon's centre, so there is never a gap.
    drawProgress(st.prog != null ? st.prog : clamp((gOf(st.x) - SEG_A) / (SEG_B - SEG_A), 0, 1));
    var d = Math.hypot(st.x - FOLDER.x, st.y - FOLDER.y);
    var open = st.open != null ? st.open : smooth(OPEN_FAR, OPEN_NEAR, d);
    if (open !== lastOpen) {
      lastOpen = open;
      // The front tips forward on its bottom hinge: 26 % fully open. The flap rises 4 units.
      front.style.transform = 'scale(' + (1 + 0.03 * open).toFixed(4) + ',' + (1 - FLAP * open).toFixed(4) + ')';
      ring.style.transform = front.style.transform; // the outline follows the opening front (non-scaling stroke)
      flap.style.transform = 'translateY(' + px(-4 * open * G.fs) + ')';
    }
    stage.classList.toggle('is-over', st.over);
  }

  // ---- the loop: jobs (tweens, springs, drag) set state; filters for pick-up and tilt; then render ----
  var jobs = [], running = false, last = 0, lastX = 0, dragging = false;
  function kick() { if (!running) { running = true; last = performance.now(); lastX = st.x; requestAnimationFrame(loop); } }
  function run(fn) { jobs.push(fn); kick(); }
  function loop(now) {
    var dt = clamp(now - last, 1, 50); last = now;
    jobs = jobs.filter(function (fn) { return fn(now) !== false; });
    st.pick += (st.pickT - st.pick) * (1 - Math.exp(-dt / (M.ms('pickup') / 3)));
    // P2 while dragging: over the folder the icon rises (never sinks) to the mouth height, so the opening shows.
    st.overT += ((st.over && dragging ? 1 : 0) - st.overT) * (1 - Math.exp(-dt / (M.ms('target') / 3)));
    if (dragging && st.mode === 'drag') st.y = lerp(st.ry, Math.min(st.ry, OPENING.y), st.overT);
    // Velocity tilt and trailing shadow: the icon's own horizontal speed, low-passed (tau 90 ms).
    var raw = (st.x - lastX) / dt * 1000; lastX = st.x;
    st.vx += (raw - st.vx) * (1 - Math.exp(-dt / M.num('tilt-tau')));
    if (Math.abs(st.vx) < 0.5) st.vx = 0;
    st.tilt = clamp(st.vx * M.num('tilt-gain'), -M.num('tilt-max'), M.num('tilt-max'));
    st.trail = clamp(-st.vx * M.num('trail-gain'), -M.num('trail-max'), M.num('trail-max'));
    render();
    if (jobs.length || dragging || st.vx !== 0 || Math.abs(st.pick - st.pickT) > 0.002) requestAnimationFrame(loop);
    else { st.pick = st.pickT; running = false; render(); }
  }
  function tween(ms, step) {
    return new Promise(function (resolve) {
      var t0 = performance.now();
      run(function (now) { var t = clamp((now - t0) / ms, 0, 1); step(t); if (t >= 1) { resolve(); return false; } });
    });
  }
  var wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  // Freeze the held scale into st.s so a drop phase can take over the size without a jump.
  function freezeScale() { st.s = visualScale(); st.pick = st.pickT = 0; }

  // ---- words: the visible hint (crossfaded) and the live region ----
  var HINT = {
    idle: function () { return 'Drag the icon onto the folder, or ' + (coarse ? 'tap' : 'click') + ' it.'; },
    focus: function () { return 'Press Enter or Space to install.'; },
    drag: function () { return 'Drag onto the folder.'; },
    over: function () { return 'Let go over the folder to install.'; },
    moving: function () { return 'Moving TAMIAS to Applications…'; }
  };
  var hintKey = '';
  function setHint(key) {
    if (key === hintKey) return;
    hintKey = key;
    var spans = hint.querySelectorAll('.h'), on = hint.querySelector('.h.on'), off = on === spans[0] ? spans[1] : spans[0];
    off.textContent = HINT[key]();
    on.classList.remove('on'); off.classList.add('on');
    on.animate([{ opacity: 1 }, { opacity: 0 }], { duration: M.ms('swap-out'), easing: M.css('ease-in') });
    off.animate([{ opacity: 0 }, { opacity: 1 }], { duration: M.ms('swap-in'), delay: M.ms('swap-out'), easing: M.css('ease-out'), fill: 'backwards' });
  }
  var sayTimer = 0, lastSaid = '';
  function say(text, debounce) {
    clearTimeout(sayTimer);
    var go = function () { if (text === lastSaid) return; lastSaid = text; live.textContent = ''; setTimeout(function () { live.textContent = text; }, 40); };
    if (debounce) sayTimer = setTimeout(go, 400); else go();
  }

  function setMode(m) {
    st.mode = m;
    wrap.classList.toggle('can-lift', m === 'idle');
    stage.classList.toggle('is-hot', m !== 'idle' && m !== 'nudge' || wrap.classList.contains('is-focus'));
  }

  // ---- first view: a one-time 18 px nudge along the path ----
  var interacted = false;
  function nudge() {
    var key = 'tamias-install-nudge';
    try { if (sessionStorage.getItem(key)) return; sessionStorage.setItem(key, '1'); } catch (e) { /* private mode: nudge anyway */ }
    if (reduce.matches || interacted || st.mode !== 'idle') return;
    setMode('nudge');
    var sMax = 18 / (MC.x1 - MC.x0), ms = M.ms('nudge');
    var go = function (from, to) {
      return tween(ms, function (t) {
        var e = ease.inOut(t), s = lerp(from, to, e), p = pathAt(s * sMax);
        st.x = p.x; st.y = p.y; st.prog = 0.15 * s;
      });
    };
    go(0, 1).then(function () { return st.mode === 'nudge' ? go(1, 0) : null; }).then(function () {
      if (st.mode !== 'nudge') return;
      st.prog = null; st.x = HOME.x; st.y = HOME.y; render(); setMode('idle');
    });
  }
  function cancelNudge() {
    if (st.mode !== 'nudge') return;
    jobs = []; st.prog = null; st.x = HOME.x; st.y = HOME.y; render(); setMode('idle');
  }
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      if (!entries[0].isIntersecting) return;
      io.disconnect();
      setTimeout(nudge, M.ms('nudge-delay'));
    }, { threshold: 0.5 });
    io.observe(stage);
  }
  ['pointerenter', 'focus'].forEach(function (t) { icon.addEventListener(t, function () { interacted = true; cancelNudge(); }); });

  // Focus rings follow the keyboard: a pointer or a touch hides them until the next key press.
  document.addEventListener('pointerdown', function () { document.documentElement.classList.add('pointer-input'); }, true);
  document.addEventListener('keydown', function () { document.documentElement.classList.remove('pointer-input'); }, true);

  // ---- pointer and touch ----
  var press = null, swallowClick = false;
  function toStage(e) { var r = stage.getBoundingClientRect(); return { x: e.clientX - r.left - 1, y: e.clientY - r.top - 1 }; }

  icon.addEventListener('pointerdown', function (e) {
    interacted = true; cancelNudge();
    if (st.mode !== 'idle' || (e.pointerType === 'mouse' && e.button !== 0)) return;
    icon.setPointerCapture(e.pointerId);
    var p = toStage(e);
    press = { id: e.pointerId, start: p, moved: false, samples: [{ t: e.timeStamp, x: p.x, y: p.y }] };
    wrap.classList.add('is-held');
    stage.classList.add('is-hot');
    st.pickT = 1; dragging = true; kick();
  });

  icon.addEventListener('pointermove', function (e) {
    if (!press || e.pointerId !== press.id) return;
    var p = toStage(e), dx = p.x - press.start.x, dy = p.y - press.start.y;
    if (!press.moved) {
      if (Math.hypot(dx, dy) < 5) return;
      press.moved = true;
      setMode('drag');
      stage.classList.add('is-away');
      document.documentElement.classList.add('is-grabbing');
      setHint('drag');
      say('Moving TAMIAS. Drop it on Applications.');
    }
    st.x = clamp(HOME.x + dx, 24, G.w - 24);
    st.ry = clamp(HOME.y + dy, 24, G.h - 24); // the pointer's height; the loop lifts it over the folder
    press.samples.push({ t: e.timeStamp, x: p.x, y: p.y });
    while (press.samples.length > 2 && e.timeStamp - press.samples[0].t > 80) press.samples.shift();
    // The pointer decides the drop, as in Finder.
    var over = p.x >= HIT.l && p.x <= HIT.r && p.y >= HIT.t && p.y <= HIT.b;
    if (over !== st.over) {
      st.over = over;
      setHint(over ? 'over' : 'drag');
      if (over) say('Over Applications. Let go to install.', true); else clearTimeout(sayTimer);
    }
  });

  function endPress(e, cancelled) {
    if (!press || e.pointerId !== press.id) return;
    var pr = press;
    press = null; dragging = false;
    document.documentElement.classList.remove('is-grabbing');
    if (!pr.moved) { // a press without a drag: the click handler plays the move
      if (st.mode === 'idle') { wrap.classList.remove('is-held'); st.pickT = 0; if (!wrap.classList.contains('is-focus')) stage.classList.remove('is-hot'); }
      return;
    }
    swallowClick = true;
    setTimeout(function () { swallowClick = false; }, 0);
    if (st.over && !cancelled) { drop(); return; }
    wrap.classList.remove('is-held');
    st.pickT = 0;
    var a = pr.samples[0], b = pr.samples[pr.samples.length - 1], dt = Math.max(16, b.t - a.t) / 1000;
    springBack((b.x - a.x) / dt, (b.y - a.y) / dt);
  }
  icon.addEventListener('pointerup', function (e) { endPress(e, false); });
  icon.addEventListener('pointercancel', function (e) { endPress(e, true); });
  icon.addEventListener('lostpointercapture', function (e) { endPress(e, true); });

  icon.addEventListener('click', function () {
    if (swallowClick) return;
    cancelNudge();
    if (st.mode === 'idle') autoplay();
  });
  icon.addEventListener('focus', function () {
    if (icon.matches(':focus-visible') && !document.documentElement.classList.contains('pointer-input')) { wrap.classList.add('is-focus'); stage.classList.add('is-hot'); if (st.mode === 'idle') setHint('focus'); }
  });
  icon.addEventListener('blur', function () {
    wrap.classList.remove('is-focus');
    if (st.mode === 'idle') { stage.classList.remove('is-hot'); setHint('idle'); }
  });

  // ---- release outside: home along the path on critically damped springs, no overshoot ----
  function springBack(vx, vy) {
    setMode('return');
    st.over = false;
    setHint('idle');
    say('Not dropped. TAMIAS goes back.');
    var wA = M.num('spring-along'), wC = M.num('spring-across');
    var s0 = sOf(st.x), on = pathAt(s0), off0 = st.y - on.y;
    var vs = vx / (MC.x1 - MC.x0), slope = 2 * (-2 * MC.lift) * (1 - 2 * s0);
    var voff = vy - slope * vs;
    function axis(x0, v0, w) {
      if ((v0 + w * x0) * x0 < 0) v0 = -w * x0; // never carried past home
      return function (t) { return (x0 + (v0 + w * x0) * t) * Math.exp(-w * t); };
    }
    var fs = axis(s0, vs, wA), fo = axis(off0, voff, wC), t0 = performance.now();
    run(function (now) {
      var t = (now - t0) / 1000, p = pathAt(fs(t)), off = fo(t);
      st.x = p.x; st.y = p.y + off;
      if (Math.abs(st.x - HOME.x) < 0.2 && Math.abs(st.y - HOME.y) < 0.2) {
        st.x = HOME.x; st.y = HOME.y;
        stage.classList.remove('is-away');
        setMode('idle');
        say('TAMIAS is back. Drag it onto Applications, or press Enter.');
        return false;
      }
    });
  }

  // ---- autoplay: the same move, driven by time ----
  function autoplay() {
    setMode('auto');
    interacted = true;
    setHint('moving');
    say('Moving TAMIAS to Applications.');
    wrap.classList.add('is-held');
    stage.classList.add('is-away');
    st.pickT = 1; kick();
    wait(M.ms('pickup')).then(function () {
      return tween(M.ms('travel'), function (t) {
        var p = pathAt(ease.inOut(t)), b = smooth(0.62, 1, t);
        st.x = lerp(p.x, OPENING.x, b); st.y = lerp(p.y, OPENING.y, b);
        st.over = t > 0.7;
      });
    }).then(sink);
  }

  // ---- drop ----
  function drop() {
    setMode('drop');
    freezeScale();
    var x0 = st.x, y0 = st.y, s0 = st.s;
    tween(M.ms('settle'), function (t) {
      var e = ease.out(t);
      st.x = lerp(x0, OPENING.x, e); st.y = lerp(y0, OPENING.y, e); st.s = lerp(s0, ENTER, e);
    }).then(sink);
  }

  function sink() {
    setMode('drop');
    freezeScale();
    wrap.classList.remove('is-held');
    wrap.classList.add('is-inside');
    stage.classList.add('is-cleared'); // the empty slot and the "TAMIAS" label go
    hint.classList.add('is-out');
    var y0 = st.y, s0 = st.s;
    // Going in: ease-in. It hides fully behind the front; the folder stays open until it is in.
    tween(M.ms('sink'), function (t) {
      var e = ease.in(t);
      st.y = lerp(y0, INSIDE.y, e); st.s = lerp(s0, INSIDE.s, e); st.o = 1 - smooth(0.45, 1, t); st.open = 1;
    }).then(function () {
      squash();
      return tween(M.ms('flap-close'), function (t) { st.open = 1 - ease.inOut(t); st.over = t < 0.6; });
    }).then(function () {
      st.over = false;
      return wait(Math.max(0, M.ms('squash') - M.ms('flap-close')));
    }).then(showDone);
  }

  // The folder takes the weight once: squash (1.08, 0.92), one 1 % rebound, settle. All parts share the hinge.
  function squash() {
    var sx = M.num('squash-x'), sy = M.num('squash-y');
    var frames = [
      { transform: 'scale(1, 1)', easing: M.css('ease-in') },
      { transform: 'scale(' + sx + ', ' + sy + ')', offset: 0.3, easing: M.css('ease-out') },
      { transform: 'scale(0.99, 1.01)', offset: 0.66, easing: M.css('ease-in-out') },
      { transform: 'scale(1, 1)' }
    ];
    [back, flap, front].forEach(function (el) { el.animate(frames, { duration: M.ms('squash'), composite: 'add' }); });
  }

  // ---- the finish: badge on the folder, the path dissolves from the home end, the line, the download ring ----
  var check = window.lottie ? lottie.loadAnimation({ container: $('badge-anim'), renderer: 'svg', loop: false, autoplay: false, path: 'anim/check.json' }) : null;
  var clearing = [], centred = [], centreTimer = 0;
  // P1: the folder, its badge and its label glide to the stage centre once the badge has settled; Replay reverses it.
  var glideEls = function () { return [ring, ringTab, back, flap, front, badge, labFolder]; };
  function glide(from, to, ms) {
    centred.forEach(function (a) { a.cancel(); });
    centred = glideEls().map(function (el) {
      return el.animate([{ transform: 'translateX(' + from + 'px)' }, { transform: 'translateX(' + to + 'px)' }],
        { duration: ms, easing: M.css('ease-in-out'), composite: 'add', fill: 'forwards' });
    });
    return centred[0].finished;
  }
  function showDone() {
    setMode('done');
    icon.setAttribute('tabindex', '-1');
    icon.setAttribute('aria-hidden', 'true');
    badge.style.opacity = 1;
    badge.animate([{ opacity: 0, transform: 'scale(0.8)' }, { opacity: 1, transform: 'none' }], { duration: 150, easing: M.css('ease-out') });
    if (check) check.goToAndPlay(0, true);
    var cl = M.ms('clear'), each = cl / 2;
    clearing = segs.map(function (s, i) {
      return s.animate([{ opacity: s.style.opacity || 0 }, { opacity: 0 }], { duration: each, delay: i * (cl - each) / N, easing: M.css('ease-in'), fill: 'forwards' });
    });
    clearing.push(pRest.animate([{ opacity: 1 }, { opacity: 0 }], { duration: cl, easing: M.css('ease-in'), fill: 'forwards' }));
    clearing.push(pHot.animate([{ opacity: 0.75 }, { opacity: 0 }], { duration: cl, easing: M.css('ease-in'), fill: 'forwards' }));
    setTimeout(function () {
      done.hidden = false;
      done.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: M.ms('line'), easing: M.css('ease-out'), fill: 'backwards' });
      replay.focus({ preventScroll: true });
      TamiasDownloads.detect().then(function (target) {
        setTimeout(function () {
          TamiasDownloads.pulse(target.targets);
          pulseNote.textContent = target.note;
          var inMs = M.ms('ring-in'), hold = M.ms('ring-hold'), tot = inMs * 2 + hold;
          pulseNote.animate([{ opacity: 0 }, { opacity: 1, offset: inMs / tot }, { opacity: 1, offset: (inMs + hold) / tot }, { opacity: 0 }], { duration: tot });
        }, M.ms('line'));
      });
    }, M.ms('line-delay'));
    centreTimer = setTimeout(function () { if (st.mode === 'done') glide(0, CENTRE_DX, M.ms('centre')); }, M.ms('badge') + M.ms('centre-delay'));
    say('TAMIAS is installed. That was the practice run. Download the real one below.');
  }

  replay.addEventListener('click', function () {
    var outFx = { duration: M.ms('close'), easing: M.css('ease-in'), fill: 'forwards' };
    var a = done.animate([{ opacity: 1 }, { opacity: 0 }], outFx), b = badge.animate([{ opacity: 1 }, { opacity: 0 }], outFx);
    setMode('replay');
    // The folder glides back while the icon fades in at home. If it is still on its way (or has not left),
    // the same animation runs backwards from where it is, so nothing jumps.
    clearTimeout(centreTimer);
    if (centred.length) {
      var rate = -M.ms('centre') / M.ms('uncentre');
      centred.forEach(function (x) { x.updatePlaybackRate(rate); if (x.playState === 'finished') x.play(); });
      centred[0].finished.then(function () { centred.forEach(function (x) { x.cancel(); }); centred = []; });
    }
    Promise.all([a.finished, b.finished]).then(function () {
      done.hidden = true; a.cancel(); b.cancel();
      badge.style.opacity = 0; if (check) check.goToAndStop(0, true);
      wrap.classList.remove('is-inside');
      icon.removeAttribute('tabindex'); icon.removeAttribute('aria-hidden');
      stage.classList.remove('is-away', 'is-cleared');
      // The hint was hidden: set it straight to the idle words, with no crossfade from stale text.
      hint.querySelectorAll('.h').forEach(function (h) { h.getAnimations().forEach(function (a) { a.cancel(); }); h.textContent = ''; h.classList.remove('on'); });
      var h0 = hint.querySelector('.h'); h0.textContent = HINT.idle(); h0.classList.add('on'); hintKey = 'idle';
      hint.classList.remove('is-out');
      st.open = null; st.prog = 0; st.x = HOME.x; st.y = HOME.y; st.s = 0.96; st.o = 0;
      render();
      clearing.forEach(function (c) { c.cancel(); }); clearing = [];
      // The path comes back once the folder is home again.
      pRest.animate([{ opacity: 0 }, { opacity: 1 }], { duration: M.ms('clear'), delay: Math.max(0, M.ms('uncentre') - M.ms('close')), easing: M.css('ease-out'), fill: 'backwards' });
      return tween(260, function (t) { var e = ease.out(t); st.s = lerp(0.96, 1, e); st.o = e; });
    }).then(function () {
      st.prog = null; render();
      setMode('idle');
      icon.focus({ preventScroll: true });
      say('Reset. Drag TAMIAS onto Applications, or press Enter.');
    });
  });

  // ---- start ----
  layout();
  hintKey = 'idle'; hint.querySelector('.h.on').textContent = HINT.idle();
  var lastPhone = G === PHONE;
  window.addEventListener('resize', function () {
    if ((window.innerWidth <= 480) !== lastPhone && st.mode === 'idle') { lastPhone = !lastPhone; layout(); }
  });
  setMode('idle');
})();
