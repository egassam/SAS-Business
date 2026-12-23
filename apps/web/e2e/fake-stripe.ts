// Fake data only. A stand-in for Stripe.js: a card number box; the token says it's a credit card.
export const FAKE_STRIPE_JS = `
window.Stripe = function () {
  var options = {};
  return {
    elements: function () {
      return {
        create: function (_type, o) {
          options = o || {};
          var el = {
            handler: null,
            on: function (_e, h) { el.handler = h; },
            mount: function (target) {
              target.innerHTML = '<div class="field"><label for="fake-card">Card number</label><input id="fake-card" inputmode="numeric" autocomplete="off"></div>';
              target.querySelector("input").addEventListener("input", function (e) {
                if (el.handler) el.handler({ complete: e.target.value.replace(/\\s/g, "").length >= 16 });
              });
            },
            unmount: function () {},
          };
          return el;
        },
        update: function () {},
        submit: function () { return Promise.resolve({}); },
      };
    },
    createConfirmationToken: function () {
      if (!options.wallets || options.wallets.link !== "never") return Promise.resolve({ error: { message: "Link should be off." } });
      return Promise.resolve({ confirmationToken: { id: "ctoken_credit" + Date.now() + Math.floor(Math.random() * 1e6) } });
    },
    handleNextAction: function () { return Promise.resolve({}); },
  };
};`;
