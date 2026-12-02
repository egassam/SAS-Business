// The early list form: checks it on the page, sends it, and shows a thank-you in its place.
// Without script, the form still works as a plain post that lands on /thanks.
{
  const form = document.getElementById("join-form");
  const error = document.getElementById("join-error");
  const fields = { name: "Enter your name.", email: "Enter your email address.", businessType: "Choose your kind of business." };
  const show = (msg, field) => {
    error.textContent = msg;
    for (const id of Object.keys(fields)) form.elements[id].removeAttribute("aria-invalid");
    if (field) {
      form.elements[field].setAttribute("aria-invalid", "true");
      form.elements[field].setAttribute("aria-describedby", "join-error");
      form.elements[field].focus();
    }
  };
  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    // Top to bottom, so the first problem is the one shown.
    for (const [id, msg] of Object.entries(fields)) {
      const value = String(data[id] ?? "").trim();
      if (!value) return show(msg, id);
      if (id === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return show("Enter an email address like name@example.com.", "email");
    }
    const button = form.querySelector("button");
    button.disabled = true;
    button.textContent = "Joining…";
    try {
      const res = await fetch(form.action, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Something went wrong. Please try again.");
      const box = document.getElementById("join-box");
      box.innerHTML = '<div class="thanks"><h3 tabindex="-1">You\'re on the list</h3><p>Thanks for joining. We\'ll email you when No SAS Business is ready for your business.</p></div>';
      box.querySelector("h3").focus();
    } catch (err) {
      show(err instanceof Error && err.message !== "Failed to fetch" ? err.message : "Couldn't reach the website. Check your connection and try again.");
      button.disabled = false;
      button.textContent = "Join the early list";
    }
  });
}
