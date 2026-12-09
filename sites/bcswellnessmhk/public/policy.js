// Keeps the cancellation policy on this site in step with the business's settings in
// No SAS Business (the same words clients see when booking). If the app can't be
// reached, the policy written in the page stays as it is.
(function () {
  var boxes = document.querySelectorAll("[data-cancel-policy]");
  if (!boxes.length || !window.fetch) return;
  fetch("https://app.nosasbusiness.com/api/book/bcs-wellness/policy", { credentials: "omit" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      if (!d || !Array.isArray(d.lines) || !d.lines.length) return;
      boxes.forEach(function (box) {
        box.textContent = "";
        d.lines.forEach(function (line) {
          var p = document.createElement("p");
          p.textContent = String(line);
          box.appendChild(p);
        });
      });
    })
    .catch(function () {});
})();
