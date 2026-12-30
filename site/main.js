// The Pages site's download buttons: window.TamiasDownloads, which the install
// page uses to ring the button(s) for this computer once. With
// prefers-reduced-motion: reduce, the ring appears without fading in. Nothing is
// loaded from another host.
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
})();
