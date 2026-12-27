// The macOS install guide on the Pages site (anim/install-mac.json, made by
// scripts/make-install-animation.py): the TAMIAS icon is dragged into the
// Applications folder, the folder bounces, "TAMIAS is installed" appears.
// It plays only while on screen. With prefers-reduced-motion: reduce it shows
// frame 0, the installer window before anything moves, and never plays.
// Needs lottie-web's light build (vendor/lottie_light.min.js) loaded first;
// without it the container's still picture stays. Nothing comes from another host.
(function () {
  'use strict';
  var holder = document.getElementById('install-anim');
  var lottie = window.lottie;
  if (!holder || !lottie) return;

  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  var STILL = 0;
  var visible = false;
  var anim = lottie.loadAnimation({
    container: holder,
    renderer: 'svg',
    loop: true,
    autoplay: false,
    path: 'anim/install-mac.json',
    rendererSettings: { preserveAspectRatio: 'xMidYMid meet' },
  });
  var sync = function () {
    if (reduce.matches) anim.goToAndStop(STILL, true);
    else if (visible && !document.hidden) anim.play();
    else anim.pause();
  };
  anim.addEventListener('DOMLoaded', function () {
    // The animation draws the same picture as the still: drop the still under it.
    holder.setAttribute('data-anim', '');
    sync();
  });
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) {
      visible = entries[0].isIntersecting;
      sync();
    }).observe(holder);
  } else {
    visible = true;
  }
  document.addEventListener('visibilitychange', sync);
  if (reduce.addEventListener) reduce.addEventListener('change', sync);
})();
