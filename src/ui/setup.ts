import { privacyNotice } from "./price-feedback";
import { samplePacks } from "../sample-packs";
import { escapeHtml } from "./html";
import { packages, whiteLabelPilot } from "../setup";

export function renderSetup(url: URL): string {
  const slug = url.searchParams.get("vendor");
  const pack = samplePacks.find(item => item.slug === slug);
  const billingSystem = pack?.slug === "lightspeed" ? "Lightspeed" : pack?.vendor ?? "";
  const selectedPackage = url.searchParams.get("package");
  const source = url.searchParams.get("source");
  const requestedProfile = url.searchParams.get("profile") ?? "";
  const profile = ["XRECHNUNG", "FACTUR-X", "PEPPOL-BIS-3", "EN16931"].includes(requestedProfile) ? requestedProfile : "";
  const rules = [...new Set((url.searchParams.get("errors") ?? "").split(",")
    .filter(code => /^[A-Z0-9-]{2,24}$/.test(code)))].slice(0, 5);
  const context = rules.length ? "Workbench • EN 16931 errors: " + rules.join(", ")
    : source === "workbench_pass" ? "Workbench • 0 EN 16931 errors"
    : source === "workbench" ? "Workbench • Mapping help requested" : "";
  const intake = `
    <section id="intake">
      <div>
        <h2>Tell us about your export</h2>
        <p>Choose a package or ask for a free review. You can paste a redacted CSV or JSON sample below. The 50-invoice white-label pilot is free.</p>
        <p>We store this inquiry for follow-up. Replace names, addresses, tax IDs and bank details with fictitious values. Never include keys or passwords. <a href="/privacy">Privacy</a></p>
      </div>
      <form action="/api/v1/setup-intake" method="post">
        <label>Company or agency<input required name="company" autocomplete="organization" maxlength="160"></label>
        <label>Contact email<input required type="email" name="email" autocomplete="email" maxlength="254"></label>
        <label>Billing system<input required name="billingSystem" value="${escapeHtml(billingSystem)}" placeholder="e.g. Stripe" maxlength="160"></label>
        <label>Target formats<input required name="targetFormats" value="${escapeHtml(profile)}" placeholder="e.g. UBL, Factur-X" maxlength="160"></label>
        <label>Package<select name="packageInterest">
          <option value="unsure">Help me choose</option>
          ${[...packages, whiteLabelPilot].map(p => `<option value="${p.slug}"${p.slug === selectedPackage ? " selected" : ""}>${p.name}</option>`).join("")}
        </select></label>
        <label>PO or reference number (optional)<input name="checkoutId" maxlength="160"></label>
        <label class="wide">Notes or redacted JSON/CSV (optional)<textarea name="sample" maxlength="4000" rows="4" spellcheck="false" placeholder="invoice_id,currency,total&#10;DEMO-01,EUR,120.00">${escapeHtml(context)}</textarea></label>
        <button class="wide">Send project details →</button>
        <output class="wide" role="status"></output>
      </form>
    </section>`;
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>E-invoicing implementation from $329 | ClearInvoice EU</title>
<meta name="description" content="Get your billing export mapped and verified for XRechnung, Factur-X and Peppol. Choose a one-time setup or an automated integration.">
<link rel="canonical" href="https://clearinvoice.pistacks.com/setup"><link rel="icon" href="/icon.svg">
<style>
*{box-sizing:border-box}body{margin:0;background:#f6f8f6;color:#122e30;font:16px/1.5 system-ui,sans-serif}
main,nav,footer{width:min(1140px,92%);margin:auto}nav,footer,.brand{display:flex;align-items:center;gap:22px;flex-wrap:wrap}
nav,footer{padding:20px 0;font-size:14px;border-bottom:1px solid #d6e0db}
a{color:#006955;text-underline-offset:4px}nav a,.btn{text-decoration:none;font-weight:650}nav a:hover{text-decoration:underline}
.brand{margin-right:auto;gap:9px;color:#122e30;font-size:18px}
header{padding:32px 0 22px}h1,h2{letter-spacing:-.025em;line-height:1.2;margin:0}
h1{font-size:2rem}h2{font-size:1.25rem}p{color:#455d60;margin:.6rem 0;max-width:78ch}
article{display:grid;grid-template-columns:1fr 1.2fr 8rem 12rem;align-items:center;gap:16px;border-top:1px solid #cad9d4;padding:16px 0}
article h2{font-size:1.05rem}article p{margin:0;font-size:.95rem}
.price{font-variant-numeric:tabular-nums;font-size:.85rem;color:#455d60}
.price b{font-size:1.2rem;color:#122e30;display:block}
summary{cursor:pointer;color:#006955;font-size:.9rem;text-decoration:underline;text-underline-offset:3px}
ul{font-size:.9rem;padding-left:1.1rem;margin-bottom:0}
.btn,button{display:block;text-align:center;border:1px solid #006852;color:#006852;border-radius:7px;padding:11px;font:600 15px system-ui;cursor:pointer}
button,.btn:hover{background:#006852;color:white}button:hover{background:#104a43}
button[hidden]{display:none}button:disabled{opacity:.65;cursor:wait}summary:hover,a:hover{color:#104a43}
:focus-visible{outline:3px solid #006955;outline-offset:3px}
#intake,form{display:grid;gap:16px}
#intake{grid-template-columns:1fr 2fr;gap:32px;background:white;margin:18px 0;scroll-margin:16px;border:1px solid #cad9d4;border-radius:14px;padding:24px}
form{grid-template-columns:repeat(2,minmax(0,1fr))}label{font-weight:600;font-size:14px}
input,select,textarea{margin-top:6px;width:100%;border:1px solid #94afaa;padding:10px;border-radius:6px;font:16px system-ui;background:white;color:inherit}
.wide{grid-column:1/-1}output{overflow-wrap:anywhere;font-weight:600}output:empty{display:none}
aside{max-width:900px;margin:45px 0;font-size:15px}footer{border-top:1px solid #cad9d4}
@media(max-width:900px){
  #intake{grid-template-columns:1fr;gap:12px;padding:18px}
  article{grid-template-columns:1fr auto;gap:4px 10px}
  .price{grid-area:1/2;text-align:right}.btn{grid-area:2/2}
  header{padding:22px 0 12px}h1{font-size:1.55rem}
}
@media(max-width:620px){
  form{grid-template-columns:minmax(0,1fr)}nav{gap:12px}.brand{width:100%}
  article{padding:12px 0}article h2{font-size:1rem}.btn{font-size:.875rem}
  article p,header p{font-size:.92rem}#intake>*{min-width:0}
}
</style></head><body>
<nav><a class="brand" href="/"><img src="/icon.svg" width="30" height="30" alt="">ClearInvoice EU</a>
<a href="/samples" data-ops-stage="proof_click" data-ops-context="setup:sample_pack">View samples</a><a href="#intake">Send project details</a></nav>
<main>
<header>
<h1>Set up EU e-invoicing for your billing system</h1>
<p>We map your export and check fields, VAT and totals against EN 16931. You receive XML for XRechnung or Peppol, or a Factur-X PDF/A-3. <a href="/">Check a CSV, JSON or XML file</a> to see the exact findings first.</p>
<p>Each package is a one-time fee. After you send your details, we confirm the scope by email and issue a fixed-price B2B invoice (ACH / SEPA / wire) before work begins.</p>
</header>
<section id="packages" class="offers" aria-label="Implementation packages">
${packages.map((p,i) => `<article>
<h2>${p.name}</h2>
<div><p>${p.goal}</p>
<details><summary>What’s included</summary><ul>${p.scope.map(s => `<li>${s}</li>`).join("")}</ul></details></div>
<div class="price"><b>$${p.usd}</b> ≈ €${p.eur}</div>
<a class="btn" data-select-package="${p.slug}" data-ops-stage="lead_intent" data-ops-context="setup:${p.slug}" href="#intake">Choose ${["Starter","Multi-Format","Integration"][i]}</a>
</article>`).join("")}
</section>
${intake}
<aside><h2>Check the output before you buy</h2>
<p><a href="/samples" data-ops-stage="proof_click" data-ops-context="setup:sample_pack">Download example invoices and validation reports</a>. Public demo samples use fictitious company identifiers for reproducibility.</p>
<details><summary>German and French e-invoicing requirements</summary>
<p><strong>German domestic B2B transactions</strong> · Businesses have had to be able to receive e-invoices since January 1, 2025. Mandatory issuance generally begins January 1, 2027 for issuers with prior-year turnover above €800,000 and January 1, 2028 for those at or below that threshold. Statutory exemptions apply, and qualifying EDI arrangements have transitional relief through 2027. <a href="https://www.bundesfinanzministerium.de/Content/DE/FAQ/e-rechnung.html">Read the BMF guidance</a>.</p>
<p><strong>French domestic B2B transactions (Factur-X / EN 16931)</strong> · Under the DGFiP reform, all VAT-registered businesses established in France must be able to receive electronic invoices from September 1, 2026. For covered transactions, large and mid-sized companies (GE/ETI) must issue electronic invoices from September 1, 2026, and SMEs and micro-enterprises (PME/TPE) from September 1, 2027. Invoices must pass through a registered <em>plateforme agréée</em> (PA, formerly PDP). ClearInvoice EU maps and verifies Factur-X (EN 16931) hybrid PDF/A-3 invoices and their embedded XML payloads for handover to your chosen PA. PiStack provides mapping and verification and is not a registered <em>plateforme agréée</em>. <a href="https://www.impots.gouv.fr/je-passe-la-facturation-electronique">Read the DGFiP guidance</a>.</p>
</details></aside>
</main><footer><a href="/support">Support</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a><div>${privacyNotice}</div>
  </footer>
<script>
const form = document.querySelector("form");
document.querySelectorAll("[data-select-package]").forEach(link => link.addEventListener("click", event => {
  event.preventDefault();
  event.stopPropagation(); // Avoid a second event from the document-level beacon.
  form.elements.packageInterest.value = link.dataset.selectPackage;
  form.elements.company.focus({ preventScroll: true });
  document.getElementById("intake").scrollIntoView({
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth"
  });
  window.PiStackOps?.track?.(link.dataset.opsStage, link.dataset.opsContext);
}));
form.addEventListener("submit", async event => {
  event.preventDefault();
  const button = form.querySelector("button");
  const output = form.querySelector("output");
  button.disabled = true;
  output.textContent = "Sending…";
  try {
    const response = await fetch(form.action, {
      method: "POST", headers: {"Content-Type":"application/json"},
      body: JSON.stringify(Object.fromEntries(new FormData(form)))
    });
    const result = await response.json();
    if (!response.ok || !result.ok) {
      output.textContent = result.error || "Please check your details.";
      button.disabled = false;
      return;
    }
    form.reset();
    button.hidden = true;
    output.textContent = result.nextSteps;
    if (result.delivered === false && result.mailtoHref?.startsWith("mailto:nitin@pistacks.com?")) {
      const link = document.createElement("a");
      link.href = result.mailtoHref;
      link.textContent = "Open prepared email to nitin@pistacks.com →";
      output.append(document.createElement("br"), link);
    }
  } catch {
    output.textContent = "Could not confirm delivery. Check your connection and try again.";
    button.disabled = false;
  }
});
</script>
${url.origin === "https://clearinvoice.pistacks.com" ? '<script defer src="https://ops.pistacks.com/beacon.js" data-app="clearinvoice-eu"></script>' : ""}
</body></html>`;
}
