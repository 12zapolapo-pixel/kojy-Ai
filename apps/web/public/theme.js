// Step 39: applies the saved theme (light, dark or the device's) before the page draws, so there's no flash.
(function () {
  try {
    var t = localStorage.getItem("kojy:theme");
    var dark = t === "dark" || (t !== "light" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
    if (dark) document.documentElement.classList.add("dark");
  } catch (e) { /* private mode: light */ }
})();
