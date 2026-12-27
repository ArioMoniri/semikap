// Lottie on the Pages site: the hero outline, and each download button's
// platform mark lifting a little on hover or keyboard focus.
// With prefers-reduced-motion: reduce, the hero shows a still frame and the
// marks stay put. Everything is loaded from this site; nothing from another host.
(function () {
  'use strict';
  var lottie = window.lottie;
  if (!lottie) return; // the still picture and the inline marks stay as they are

  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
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
