// Lottie on the Pages site: the hero outline and the download-arrow hover.
// With prefers-reduced-motion: reduce, both show a still frame and never play.
// Everything is loaded from this site; nothing comes from another host.
(function () {
  'use strict';
  var lottie = window.lottie;
  if (!lottie) return; // the still picture and the inline icons stay as they are

  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  // The hero's last fully drawn frame: both outlines traced and filled.
  var HERO_STILL = 150;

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

  var icons = document.querySelectorAll('.dl-icon');
  if (!icons.length) return;
  fetch('anim/arrow.json')
    .then(function (r) { return r.ok ? r.text() : Promise.reject(r.status); })
    .then(function (text) {
      icons.forEach(function (icon) {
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
        a.addEventListener('DOMLoaded', function () {
          a.goToAndStop(0, true);
          // Draw the arrow in the button's text colour, as the inline icon is.
          holder.querySelectorAll('path').forEach(function (p) { p.setAttribute('stroke', 'currentColor'); });
          icon.classList.add('is-live');
        });
        var button = icon.closest('.dl');
        var play = function () { if (!reduce.matches) a.goToAndPlay(0, true); };
        button.addEventListener('mouseenter', play);
        button.addEventListener('focus', play);
      });
    })
    .catch(function () { /* keep the inline icons */ });
})();
