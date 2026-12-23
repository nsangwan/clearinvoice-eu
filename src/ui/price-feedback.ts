export const privacyNotice = "We may retain uploaded inputs and outputs for up to 30 days to improve accuracy and troubleshoot issues. We scrub sensitive payment details first.";

export const priceFeedbackForm = `<details class="price-feedback">
  <summary>Need a lower price? Tell us what's fair.</summary>
  <form method="post" action="/api/price-feedback">
    <label>Email<input type="email" name="email" autocomplete="email" maxlength="254" required></label>
    <label>What would you pay / quick note? <small>(optional)</small><input name="note" maxlength="1000"></label>
    <button type="submit">Send feedback</button>
  </form>
  <div role="status"></div>
</details>`;

export const feedbackStyles = `
  a.btn:has(+ details.price-feedback) { vertical-align:top; }
  a:not(.cta-btn):not(.btn):has(+ details.price-feedback) { display:inline-block; vertical-align:top; }
  details.price-feedback { max-width:100%; min-width:0; margin:14px 0 0; font-size:14px; text-align:left; }
  details.price-feedback > summary { cursor:pointer; padding:0 0 10px; color:inherit; font-weight:500; text-decoration:underline; text-underline-offset:3px; }
  .price-feedback form { display:grid; gap:12px; padding:14px; background:#f5f8fc; color:#162d46; border:1px solid #c8d5e2; border-radius:9px; }
  .price-feedback form[hidden] { display:none; }
  .price-feedback label { display:block; min-width:0; font:500 14px/1.5 system-ui; }
  .price-feedback input { display:block; box-sizing:border-box; width:100%; min-width:0; margin-top:4px; background:white; color:#162d46; border:1px solid #899cb2; border-radius:5px; padding:9px; font:16px system-ui; }
  .price-feedback button { cursor:pointer; background:#144c90; color:white; font:600 14px system-ui; padding:12px; border:0; border-radius:6px; }
  .price-feedback button:disabled { opacity:.65; cursor:wait; }
  .price-feedback [role=status]:not(:empty) { padding:8px 0; }
`;

export const feedbackScript = `<script>
  document.querySelectorAll(".price-feedback form").forEach(form => {
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const button = form.querySelector("button");
      if (button.disabled) return;
      button.disabled = true;
      const status = form.nextElementSibling;
      status.textContent = "Sending…";
      const fields = new FormData(form);
      const note = fields.get("note").trim();
      try {
        const response = await fetch(form.action, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: fields.get("email"), note, plan: form.closest("[data-plan]")?.dataset.plan || "pro",
            targetPrice: /[0-9]/.test(note) ? note.slice(0, 120) : "" }),
        });
        if (!response.ok || !(await response.json()).ok) throw new Error();
        form.reset();
        form.hidden = true;
        status.textContent = "Thanks — Nitin will follow up directly.";
      } catch {
        status.textContent = "We couldn’t send your feedback. Check your email address and try again.";
      } finally {
        button.disabled = false;
      }
    });
  });
</script>`;

export const canceledBanner = `
  <aside class="cancel-note" aria-label="Checkout feedback">
    <div><strong>Checkout canceled.</strong> What held you back?</div>
    <form action="/api/price-feedback" method="post">
      <button>Too expensive</button>
      <button>Need one-time pack</button>
      <button>Missing format</button>
    </form>
    <div role="status"></div>
  </aside>`;

export const canceledScript = `
  const form = document.querySelector(".cancel-note form");
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (!event.submitter || event.submitter.disabled || form.hidden) return;
    const status = form.nextElementSibling;
    const reason = event.submitter.textContent.trim();
    for (const button of form.elements) button.disabled = true;
    status.textContent = "Sending…";
    try {
      const response = await fetch(form.action, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      });
      if (!response.ok || !(await response.json()).ok) throw new Error();
      form.hidden = true;
      status.textContent = "Thanks for your feedback.";
    } catch {
      status.textContent = "We couldn’t send your answer. Please try again.";
      for (const button of form.elements) button.disabled = false;
    }
  });
`;
