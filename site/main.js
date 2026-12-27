// The Pages site's download buttons and Lottie: the hero outline, each button's
// platform mark lifting a little on hover or keyboard focus, and
// window.TamiasDownloads, which the install page uses to ring the button(s) for
// this computer once. With prefers-reduced-motion: reduce, the hero shows a still
// frame, the marks stay put and the ring appears without fading in. Everything is
// loaded from this site; nothing from another host.
(function () {
  'use strict';
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)');

  // Which download fits this computer, from the platform and, where the browser
  // offers it, userAgentData's architecture. Nothing else is read (no graphics
  // card probe). Resolves to { targets: [data-target, ...], note }.
  function detect() {
    var ua = navigator.userAgent;
    var uad = navigator.userAgentData;
    var p = (uad && uad.platform) || navigator.platform || '';
    var unknownMac = { targets: ['mac-arm', 'mac-x64'], note: 'Most Macs from 2020 on use Apple silicon.' };
    var one = function (t, note) { return { targets: [t], note: note }; };
    if (/Win/i.test(p) || /Windows/.test(ua)) return Promise.resolve(one('windows', 'This one matches your computer.'));
    if (/Linux/i.test(p) && !/Android/.test(ua)) return Promise.resolve(one('linux', 'This one matches your computer.'));
    if ((/Mac/i.test(p) || /Macintosh/.test(ua)) && uad && uad.getHighEntropyValues) {
      return uad.getHighEntropyValues(['architecture']).then(function (v) {
        if (v.architecture === 'arm') return one('mac-arm', 'This one matches your Mac.');
        if (v.architecture === 'x86') return one('mac-x64', 'This one matches your Mac.');
        return unknownMac;
      }, function () { return unknownMac; });
    }
    // Some browsers do not say which chip; they, phones and the rest get both Mac buttons.
    return Promise.resolve(unknownMac);
  }

  // A one-time accent ring on each button named, with the timings of motion.css
  // when the page loads it (--m-ring-in, --m-ring-hold).
  function ms(name, fallback) {
    var v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--m-' + name));
    return isNaN(v) ? fallback : v;
  }
  function ringOne(target) {
    var el = document.querySelector('.dl[data-target="' + target + '"]');
    if (!el || !el.animate) return;
    var ring = el.querySelector('.dl-ring');
    if (!ring) {
      ring = document.createElement('span');
      ring.className = 'dl-ring';
      ring.setAttribute('aria-hidden', 'true');
      el.appendChild(ring);
    }
    var inMs = reduce.matches ? 0 : ms('ring-in', 200);
    var hold = ms('ring-hold', 1600);
    var total = inMs * 2 + hold;
    ring.getAnimations().forEach(function (a) { a.cancel(); });
    ring.animate(
      [{ opacity: 0 }, { opacity: 1, offset: inMs / total }, { opacity: 1, offset: (inMs + hold) / total }, { opacity: 0 }],
      { duration: total, easing: 'linear' }
    );
  }
  function pulse(targets) {
    [].concat(targets).forEach(ringOne);
  }
  window.TamiasDownloads = { detect: detect, pulse: pulse };

  var lottie = window.lottie;
  if (!lottie) return; // the still picture and the inline marks stay as they are

  // The hero's last fully drawn frame: both outlines traced and filled.
  var HERO_STILL = 150;
  // icon-*.json: frames 0 to LIFT_END lift the mark; played back to 0 on leave.
  var LIFT_END = 14;

  var hero = document.getElementById('hero-anim');
  if (hero) {
    var anim = lottie.loadAnimation({
      container: hero,
      renderer: 'svg',
      loop: true,
      autoplay: false,
      path: 'anim/hero.json',
      rendererSettings: { preserveAspectRatio: 'xMidYMid meet' },
    });
    var visible = true;
    var sync = function () {
      if (reduce.matches) anim.goToAndStop(HERO_STILL, true);
      else if (visible && !document.hidden) anim.play();
      else anim.pause();
    };
    anim.addEventListener('DOMLoaded', sync);
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        visible = entries[0].isIntersecting;
        sync();
      }).observe(hero);
    }
    document.addEventListener('visibilitychange', sync);
    if (reduce.addEventListener) reduce.addEventListener('change', sync);
  }

  var cache = {};
  var load = function (icon) {
    if (!cache[icon]) {
      cache[icon] = fetch('anim/icon-' + icon + '.json').then(function (r) {
        return r.ok ? r.text() : Promise.reject(r.status);
      });
    }
    return cache[icon];
  };

  document.querySelectorAll('.dl[data-icon]').forEach(function (button) {
    var icon = button.querySelector('.dl-icon');
    load(button.getAttribute('data-icon'))
      .then(function (text) {
        var holder = document.createElement('span');
        holder.setAttribute('data-anim', '');
        icon.appendChild(holder);
        var a = lottie.loadAnimation({
          container: holder,
          renderer: 'svg',
          loop: false,
          autoplay: false,
          animationData: JSON.parse(text),
        });
        var up = false;
        var lift = function () {
          if (up || reduce.matches) return;
          up = true;
          a.playSegments([Math.round(a.currentFrame), LIFT_END], true);
        };
        var settle = function () {
          if (!up) return;
          up = false;
          if (reduce.matches) a.goToAndStop(0, true);
          else a.playSegments([Math.round(a.currentFrame), 0], true);
        };
        a.addEventListener('DOMLoaded', function () {
          a.goToAndStop(0, true);
          // Paint the mark in the button's text colour, as the inline mark is.
          holder.querySelectorAll('path').forEach(function (p) {
            if (p.getAttribute('fill') && p.getAttribute('fill') !== 'none') p.setAttribute('fill', 'currentColor');
            if (p.getAttribute('stroke') && p.getAttribute('stroke') !== 'none') p.setAttribute('stroke', 'currentColor');
          });
          icon.classList.add('is-live');
        });
        button.addEventListener('mouseenter', lift);
        button.addEventListener('focus', lift);
        button.addEventListener('mouseleave', function () { if (document.activeElement !== button) settle(); });
        button.addEventListener('blur', settle);
      })
      .catch(function () { /* keep the inline mark */ });
  });
})();
