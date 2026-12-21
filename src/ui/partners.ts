import { CLEARINVOICE_CANONICAL_ORIGIN as origin } from "../distribution";
import { escapeHtml } from "./html";

const samples = "/api/v1/samples";
const validate = "/api/v1/validate";
const example = `curl -fsS ${origin}${samples} |
  jq '{xml: .brokenXrechnungXml, isSample: true}' |
  curl -fsS -H 'Content-Type: application/json' \\
    --data-binary @- ${origin}${validate}`;

export const partnerSpec = {
  product: "ClearInvoice EU",
  sandbox: {
    authentication: "No API key required for the built-in sample.",
    samples: { method: "GET", url: origin + samples, field: "brokenXrechnungXml" },
    validate: {
      method: "POST", url: origin + validate, contentType: "application/json",
      body: { xml: "Use the unchanged brokenXrechnungXml value from samples", isSample: true },
      expected: { status: 200, validation: { valid: false } },
      errors: "validation.errors",
    },
    example,
    docs: origin + "/docs",
  },
  integrations: {
    API: "Send invoices from your server and show validation results in your own interface.",
    iframe: "Request an embedded validator by email. Include the domain that will host it.",
    marketplace: "Offer an add-on in your marketplace. Send the listing requirements and installation flow for review.",
  },
  commercial: {
    recurringRevenueSharePercent: 20,
    wholesale: "Flat wholesale rate per active organization",
    upfrontFee: 0,
    cancellationNoticeDays: 14,
  },
  vendor: {
    taxForm: "W-8BEN-E available on request",
    payout: "Wise Business India",
    merchantOfRecord: "Polar",
  },
  onboarding: {
    asyncFirst: true,
    email: "nitin@pistacks.com",
    instructions: "Email your product URL, preferred integration and estimated number of active organizations. No call required.",
  },
};

export function renderPartners(): string {
  const { commercial, vendor, onboarding, integrations } = partnerSpec;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Partner integrations | ClearInvoice EU</title>
<meta name="description" content="Test EU invoice validation, compare partner terms and set up an API, iframe or marketplace integration by email.">
<link rel="canonical" href="${origin}/partners">
<link rel="icon" href="/icon.svg">
<style>
*{box-sizing:border-box}
body{margin:0;color:#172940;background:#fff;font:1rem/1.55 system-ui,sans-serif;font-variant-numeric:tabular-nums}
header,main{width:min(940px,90%);margin:auto}
header,.brand,.actions{display:flex;align-items:center;gap:1.3rem;flex-wrap:wrap}
header{justify-content:space-between;padding:1.25rem 0;border-bottom:1px solid #dce4ef}
.brand{gap:.6rem;color:inherit;font-weight:700;text-decoration:none}
a{color:#1456b8;text-underline-offset:4px}
a:hover{color:#093877;text-decoration-thickness:2px}
:focus-visible{outline:3px solid #1456b8;outline-offset:4px}
section{padding:2.2rem 0;border-bottom:1px solid #dce4ef}
.hero{padding:clamp(2rem,6vw,4.5rem) 0}
h1,h2,p{margin:0}
h1,h2{letter-spacing:-.035em;line-height:1.12;text-wrap:balance}
h1{font-size:clamp(2rem,5vw,3.65rem);max-width:24ch;margin:.65rem 0 1.1rem}
h2{font-size:1.55rem;margin-bottom:1rem}
p,dd{color:#46596e;max-width:65ch}
.label{font-weight:650;color:#1456b8}
.hero>p:not(.label){font-size:1.125rem}
.actions{margin-top:1.6rem}
button{background:#1456b8;color:white;border:none;border-radius:.65rem;padding:.8rem 1.15rem;font:inherit;font-weight:600;cursor:pointer}
button:hover{background:#0b428f}
button:disabled{background:#475d79;cursor:progress}
#result:not(:empty),pre{background:#f1f6fc;padding:1rem;border-radius:.7rem;margin:1rem 0 0}
#result[role=alert]{color:#842619;background:#fff2ee}
summary{cursor:pointer;color:#1456b8;padding:1.1rem 0 0;width:fit-content}
summary:hover{text-decoration:underline}
pre{margin-bottom:.75rem;white-space:pre-wrap;overflow-wrap:anywhere;font-size:.9rem}
dl{margin:0;display:grid;grid-template-columns:1fr 3fr;gap:1rem}
dt{font-weight:650}
dd{margin:0}
section:last-child{border:0;padding-bottom:4rem}
@media(max-width:620px){
  dl{display:block}dt{margin-top:1rem}dd{margin-top:.25rem}
  header,.actions{gap:1rem}header{font-size:.92rem}
}
</style>
</head>
<body>
<header><a class="brand" href="/"><img src="/icon.svg" width="32" height="32" alt="">ClearInvoice EU</a><a href="/docs">API docs</a></header>
<main>
<section class="hero">
<p class="label">Partner integrations</p>
<h1>Check EU invoices inside your platform</h1>
<p>Run a sample invoice through the live validator, choose how customers will see the results, then finish setup by email.</p>
<div class="actions">
<button type="button" id="run">Test a sample invoice</button>
<a href="/partners/async-spec.json">Partner spec (JSON)</a>
</div>
<div id="result" role="status"></div>
<details><summary>Sandbox API example</summary>
<pre>${escapeHtml(example)}</pre>
<p>The sample contains deliberate errors. Expect HTTP 200 with <code>validation.valid</code> set to <code>false</code>. No API key or credits required.</p>
</details>
</section>
<section><h2>Choose an integration</h2>
<dl>
<dt>Direct API</dt><dd>${integrations.API}</dd>
<dt>Embedded iframe</dt><dd>${integrations.iframe}</dd>
<dt>Marketplace</dt><dd>${integrations.marketplace}</dd>
</dl></section>
<section><h2>Partner terms</h2>
<dl>
<dt>Revenue share</dt><dd>Earn ${commercial.recurringRevenueSharePercent}% of recurring revenue or choose a flat wholesale rate per active organization.</dd>
<dt>Commitment</dt><dd>No upfront fee. Cancel with ${commercial.cancellationNoticeDays} days’ notice.</dd>
<dt>Vendor details</dt><dd>${vendor.merchantOfRecord} is the merchant of record. We use ${vendor.payout} for payouts. ${vendor.taxForm}.</dd>
</dl></section>
<section><h2>Async-first onboarding</h2>
<p>${onboarding.instructions}</p>
<p><a href="mailto:${onboarding.email}?subject=ClearInvoice%20EU%20partner%20integration">${onboarding.email}</a></p>
</section>
</main>
<script>
const button = document.getElementById("run");
const result = document.getElementById("result");
button.addEventListener("click", async () => {
  button.disabled = true;
  result.setAttribute("role", "status");
  result.textContent = "Checking the sample invoice…";
  try {
    const signal = AbortSignal.timeout(15000);
    const response = await fetch("${samples}", { signal });
    if (!response.ok) throw new Error();
    const { brokenXrechnungXml: xml } = await response.json();
    if (!xml) throw new Error();
    const check = await fetch("${validate}", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ xml, isSample: true }), signal
    });
    if (!check.ok) throw new Error();
    const { validation } = await check.json();
    const mismatch = validation.errors.find(error => error.ruleId === "BR-CO-15");
    if (validation.valid !== false || !mismatch) throw new Error();
    result.textContent = "Test passed. The validator flagged an incorrect invoice total. The sample shows "
      + mismatch.actualValue + " but the subtotal plus VAT comes to " + mismatch.expectedValue + ".";
  } catch {
    result.setAttribute("role", "alert");
    result.textContent = "We couldn’t verify the sample. Try again or email ${onboarding.email} for help.";
  } finally {
    button.disabled = false;
  }
});
</script>
</body></html>`;
}
