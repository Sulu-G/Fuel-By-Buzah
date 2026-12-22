/**
 * Fuel by BuZah — makes the meal photo strip at the top of the order page scroll on its own.
 * The strip is drawn by order.js; this finds it, doubles its photos into one long track, and
 * CSS slides the track left forever (css/marquee.css). Hover or keyboard focus pauses it.
 * People who ask their device to reduce motion keep the normal swipeable strip.
 */
(function () {
  "use strict";
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)");

  function setup(strip) {
    if (strip.getAttribute("data-marquee")) return;
    strip.setAttribute("data-marquee", "1");
    if (reduce && reduce.matches) return;
    var items = Array.prototype.slice.call(strip.children);
    if (items.length < 2) return;
    var track = document.createElement("div");
    track.className = "photo-strip-track";
    items.forEach(function (el) { track.appendChild(el); });
    items.forEach(function (el) {
      var copy = el.cloneNode(true);
      copy.setAttribute("aria-hidden", "true");
      copy.setAttribute("tabindex", "-1");
      track.appendChild(copy);
    });
    track.style.setProperty("--marquee-duration", Math.max(18, items.length * 5) + "s");
    strip.appendChild(track);
    strip.classList.add("is-marquee");
  }

  function scan() {
    var strips = document.querySelectorAll(".photo-strip:not([data-marquee])");
    for (var i = 0; i < strips.length; i++) setup(strips[i]);
  }

  new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener("DOMContentLoaded", scan);
})();
