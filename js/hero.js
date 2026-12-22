/**
 * Fuel by BuZah — tidies the top of the order page (drawn by order.js):
 * moves the "meals served / ISSA-certified" line under the headline so the
 * headline, subtitle and badge read as one block beside the lion logo.
 */
(function () {
  "use strict";
  function tidy() {
    var hero = document.querySelector(".hero:not([data-tidy])");
    if (!hero) return;
    var text = hero.querySelector(".hero-brand > div");
    var proof = hero.querySelector(".hero > .proof");
    if (!text || !proof) return;
    hero.setAttribute("data-tidy", "1");
    text.appendChild(proof);
  }
  new MutationObserver(tidy).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener("DOMContentLoaded", tidy);
})();
