/**
 * Fuel by BuZah — tidies the top of the order page (drawn by order.js):
 *  - moves the "meals served / ISSA-certified" line under the headline
 *  - adds a "How it works" card beside the headline (under it on phones) and moves
 *    the "Order by … for Sunday" banner and countdown into it
 *  - clears the loading state once the placeholder cards in order.html are replaced
 *  - adds a "Questions" link to the top bar that jumps to the FAQ
 * Dates, delivery fee and pickup discount come from Manager → Settings (via the page
 * order.js draws), so nothing here needs editing when those change.
 */
(function () {
  "use strict";
  var AREA = "Richmond & Greater Houston"; // also in the FAQ answer in js/order.js

  function faqData() {
    // order.js writes the delivery wording from your settings onto the FAQ section.
    var faq = document.querySelector(".faq");
    return (faq && faq.dataset) || {};
  }

  function feesLine() {
    var d = faqData();
    var parts = [];
    if (d.delivery) parts.push(d.delivery);
    if (Number(d.min) > 0) parts.push(d.min + "-meal minimum");
    return parts.join(" · ");
  }

  function tidy() {
    var shop = document.getElementById("shop");
    if (shop && shop.hasAttribute("aria-busy") && !shop.querySelector(".menu-skeleton")) shop.removeAttribute("aria-busy");
    var hero = document.querySelector(".hero:not([data-tidy])");
    if (!hero) return;
    var brand = hero.querySelector(".hero-brand");
    var text = hero.querySelector(".hero-brand > div");
    var banner = hero.querySelector("#window-banner");
    if (!brand || !text || !banner) return;
    hero.setAttribute("data-tidy", "1");

    var proof = hero.querySelector(".hero > .proof");
    if (proof) text.appendChild(proof);

    var top = document.createElement("div");
    top.className = "hero-top";
    brand.parentNode.insertBefore(top, brand);
    top.appendChild(brand);

    var card = document.createElement("aside");
    card.className = "how-card";
    card.setAttribute("aria-label", "How ordering works");
    card.innerHTML =
      '<h2 class="how-title">How it works</h2>' +
      '<ol class="how-steps">' +
      "<li><b>Pick your meals</b><span>Macros and allergens on every one</span></li>" +
      "<li><b>Order by Thursday night</b><span>We text you to confirm</span></li>" +
      "<li><b>Cooked fresh, ready Sunday</b><span>" + (faqData().window ? "Delivered " + faqData().window : faqData().pickup === "0" ? "Delivered to your door" : "Delivered or picked up") + "</span></li>" +
      "</ol>" +
      '<div class="how-when"></div>' +
      '<p class="how-fees"></p>' +
      '<a class="btn how-start" href="#menu-grid">Start your order</a>';
    card.querySelector(".how-when").appendChild(banner);
    var fees = card.querySelector(".how-fees");
    fees.textContent = feesLine();
    var area = document.createElement("span");
    area.textContent = AREA;
    fees.appendChild(area);
    card.querySelector(".how-start").addEventListener("click", function (e) {
      var grid = document.getElementById("menu-grid");
      if (!grid) return;
      e.preventDefault();
      grid.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    top.appendChild(card);

    addQuestionsLink();
  }

  function addQuestionsLink() {
    var track = document.getElementById("track-link");
    if (!track || document.getElementById("faq-link") || !document.getElementById("faq")) return;
    var a = document.createElement("a");
    a.id = "faq-link";
    a.className = "btn btn-ghost btn-sm";
    a.href = "#faq";
    a.textContent = "Questions";
    var wrap = document.createElement("div");
    wrap.className = "topbar-links";
    track.parentNode.insertBefore(wrap, track);
    wrap.appendChild(a);
    wrap.appendChild(track);
  }

  new MutationObserver(tidy).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener("DOMContentLoaded", tidy);
})();
