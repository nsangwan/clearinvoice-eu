import { CLEARINVOICE_CANONICAL_ORIGIN, PISTACK_ORIGIN } from "../distribution";
import {
  FRESHBOOKS_SCOPES,
  FreshBooksConfig,
  FreshBooksSession,
} from "../integrations/freshbooks";
import { escapeHtml } from "./html";

export interface FreshBooksPageState {
  origin: string;
  config: FreshBooksConfig;
  session: FreshBooksSession | null;
  connectedNotice?: boolean;
  errorNotice?: string;
}

export function renderFreshBooksIntegrationPage(state: FreshBooksPageState): string {
  const canonicalUrl = `${CLEARINVOICE_CANONICAL_ORIGIN}/integrations/freshbooks`;
  const { config, session } = state;

  let bannerHtml = "";
  if (state.errorNotice) {
    const friendly =
      state.errorNotice === "not_configured"
        ? "FreshBooks OAuth credentials are not configured on this environment yet. Add the required secrets in Cloudflare before connecting an account."
        : state.errorNotice;
    bannerHtml = `<div class="notice notice-error" role="alert"><strong>Connection notice:</strong> ${escapeHtml(friendly)}</div>`;
  } else if (state.connectedNotice && session) {
    bannerHtml = `<div class="notice notice-ok" role="status"><strong>Connected to FreshBooks:</strong> ${escapeHtml(session.businessName)} (${escapeHtml(session.accountId)}).</div>`;
  }

  const primaryActionHtml = !config.configured
    ? `<div class="setup-box" role="status">
        <h2>OAuth setup required before live sign-in</h2>
        <p>This deployment does not have FreshBooks OAuth credentials configured yet. Missing environment variables: ${config.missing.map((k) => `<code>${escapeHtml(k)}</code>`).join(", ")}.</p>
        <p>Register an application in the <a href="https://my.freshbooks.com/#/developer" target="_blank" rel="noopener noreferrer">FreshBooks Developer Portal</a> with these settings, then set the secrets in Cloudflare Workers:</p>
        <dl class="kv-list">
          <dt>Redirect URI</dt>
          <dd><code>${escapeHtml(config.redirectUri)}</code></dd>
          <dt>Scopes</dt>
          <dd><code>${escapeHtml(FRESHBOOKS_SCOPES.join(" "))}</code></dd>
          <dt>Direct OAuth URL</dt>
          <dd><code>${escapeHtml(state.origin)}/api/integrations/freshbooks/authorize</code></dd>
        </dl>
        <div class="actions">
          <a class="btn btn-primary" href="/samples/freshbooks">Inspect verified FreshBooks sample</a>
          <a class="btn btn-secondary" href="/">Open EN 16931 workbench</a>
        </div>
      </div>`
    : !session
      ? `<div class="connect-box">
          <p>Sign in with your FreshBooks account to read your invoices and convert them to EN 16931 compliant EU e-invoices. ClearInvoice EU requests read-only access to your profile and invoices.</p>
          <div class="actions">
            <a class="btn btn-primary" href="/api/integrations/freshbooks/authorize">Connect FreshBooks account</a>
            <a class="btn btn-secondary" href="/samples/freshbooks">Inspect verified FreshBooks sample</a>
          </div>
          <p class="hint">Scopes requested: <code>${escapeHtml(FRESHBOOKS_SCOPES.join(" "))}</code>. Tokens are stored only in an encrypted HttpOnly browser session cookie and cleared on disconnect.</p>
        </div>`
      : `<div class="connected-bar">
          <div>
            <span class="status-pill">Connected</span>
            <strong>${escapeHtml(session.businessName)}</strong>
            <span class="muted">Account ${escapeHtml(session.accountId)}${session.userEmail ? ` · ${escapeHtml(session.userEmail)}` : ""}</span>
          </div>
          <div class="actions">
            <button type="button" class="btn btn-secondary" id="fb-refresh-btn">Refresh invoices</button>
            <button type="button" class="btn btn-secondary" id="fb-disconnect-btn">Disconnect</button>
          </div>
        </div>`;

  const workspaceHtml =
    config.configured && session
      ? `<section class="card" aria-labelledby="fb-invoices-heading">
          <div class="section-head">
            <div>
              <h2 id="fb-invoices-heading">FreshBooks invoices</h2>
              <p class="muted">Select an invoice to check EN 16931 rules or export XRechnung 3.0, Peppol BIS 3.0, or Factur-X PDF/A-3.</p>
            </div>
            <label class="field inline-field">
              <span>Target EU profile</span>
              <select id="fb-profile">
                <option value="XRECHNUNG">XRechnung 3.0 (Germany B2B / B2G)</option>
                <option value="FACTUR-X">Factur-X / ZUGFeRD 2.3 (Hybrid PDF/A-3)</option>
                <option value="PEPPOL-BIS-3">Peppol BIS Billing 3.0 (UBL 2.1)</option>
              </select>
            </label>
          </div>

          <details class="supplement-panel">
            <summary>Optional EU seller &amp; routing fields (used when absent in FreshBooks)</summary>
            <div class="form-grid">
              <label class="field">
                <span>Seller VAT ID (BT-31)</span>
                <input id="fb-seller-vat" type="text" placeholder="e.g. DE123456789" autocomplete="off">
              </label>
              <label class="field">
                <span>Beneficiary SEPA IBAN (BT-84)</span>
                <input id="fb-seller-iban" type="text" placeholder="e.g. DE89370400440532013000" autocomplete="off">
              </label>
              <label class="field">
                <span>Seller contact phone (BT-42)</span>
                <input id="fb-seller-phone" type="tel" placeholder="e.g. +49 30 123456" autocomplete="off">
              </label>
              <label class="field">
                <span>Buyer Reference / Leitweg-ID (BT-10)</span>
                <input id="fb-buyer-ref" type="text" placeholder="e.g. 991-12345-67" autocomplete="off">
              </label>
            </div>
          </details>

          <div id="fb-status" class="notice" role="status" hidden></div>
          <div id="fb-error" class="notice notice-error" role="alert" hidden></div>

          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Invoice #</th>
                  <th>Client</th>
                  <th>Issue date</th>
                  <th>Due date</th>
                  <th class="num">Amount</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody id="fb-invoices-body">
                <tr><td colspan="7" class="muted">Loading invoices from FreshBooks…</td></tr>
              </tbody>
            </table>
          </div>

          <div id="fb-result" class="result-panel" hidden>
            <h3 id="fb-result-title">Validation result</h3>
            <p id="fb-result-summary"></p>
            <ul id="fb-result-gaps"></ul>
          </div>
        </section>`
      : "";

  const clientScript =
    config.configured && session
      ? `<script>
(function () {
  var tbody = document.getElementById("fb-invoices-body");
  var statusBox = document.getElementById("fb-status");
  var errorBox = document.getElementById("fb-error");
  var resultBox = document.getElementById("fb-result");
  var resultTitle = document.getElementById("fb-result-title");
  var resultSummary = document.getElementById("fb-result-summary");
  var resultGaps = document.getElementById("fb-result-gaps");
  var refreshBtn = document.getElementById("fb-refresh-btn");
  var disconnectBtn = document.getElementById("fb-disconnect-btn");
  var profileSelect = document.getElementById("fb-profile");

  function showError(msg) {
    errorBox.textContent = msg;
    errorBox.hidden = false;
    statusBox.hidden = true;
  }
  function showStatus(msg) {
    statusBox.textContent = msg;
    statusBox.hidden = false;
    errorBox.hidden = true;
  }
  function clearNotices() {
    errorBox.hidden = true;
    statusBox.hidden = true;
  }
  function getOverrides() {
    var seller = {};
    var vat = document.getElementById("fb-seller-vat").value.trim();
    var phone = document.getElementById("fb-seller-phone").value.trim();
    var iban = document.getElementById("fb-seller-iban").value.trim();
    var buyerRef = document.getElementById("fb-buyer-ref").value.trim();
    if (vat) seller.vatId = vat;
    if (phone) seller.phone = phone;
    var out = {};
    if (Object.keys(seller).length) out.seller = seller;
    if (iban) out.iban = iban;
    if (buyerRef) out.buyerReference = buyerRef;
    return out;
  }

  function renderResult(invoiceNumber, data) {
    resultBox.hidden = false;
    var valid = data.validation && data.validation.valid;
    var errors = (data.validation && data.validation.errors) || [];
    var gaps = data.humanInputGaps || [];
    resultTitle.textContent = "Invoice " + invoiceNumber + (valid ? " passed EN 16931 validation" : " needs " + errors.length + " field(s) before export");
    resultSummary.textContent = data.message || (valid ? "Ready to download as XRechnung UBL, CII XML, or Factur-X PDF/A-3." : "Add the missing seller or routing details above and try again.");
    resultGaps.innerHTML = "";
    gaps.forEach(function (g) {
      var li = document.createElement("li");
      li.textContent = "[" + (g.btCode || g.ruleId) + "] " + g.reason + " " + (g.howToProvide || "");
      resultGaps.appendChild(li);
    });
  }

  async function convertInvoice(invoiceId, invoiceNumber, format) {
    clearNotices();
    showStatus("Converting invoice " + invoiceNumber + "…");
    try {
      var payload = Object.assign(
        { invoiceId: invoiceId, profile: profileSelect.value, format: format },
        getOverrides()
      );
      var res = await fetch("/api/integrations/freshbooks/convert", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      var ct = res.headers.get("Content-Type") || "";
      if (ct.includes("application/json")) {
        var data = await res.json();
        clearNotices();
        if (!res.ok) {
          if (data.validation) {
            renderResult(invoiceNumber, data);
          } else {
            showError(data.message || "Could not convert invoice.");
          }
          return;
        }
        renderResult(invoiceNumber, data);
        return;
      }
      if (!res.ok) {
        showError("Export failed with HTTP " + res.status + ".");
        return;
      }
      var blob = await res.blob();
      var disp = res.headers.get("Content-Disposition") || "";
      var match = /filename="([^"]+)"/.exec(disp);
      var filename = match ? match[1] : "freshbooks-" + invoiceId + "." + (format === "facturx-pdf" ? "pdf" : "xml");
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showStatus("Downloaded " + filename + ".");
    } catch (err) {
      showError(err && err.message ? err.message : "Network error while converting invoice.");
    }
  }

  async function loadInvoices() {
    clearNotices();
    tbody.innerHTML = '<tr><td colspan="7" class="muted">Loading invoices from FreshBooks…</td></tr>';
    try {
      var res = await fetch("/api/integrations/freshbooks/invoices");
      var data = await res.json();
      if (!res.ok) {
        tbody.innerHTML = '<tr><td colspan="7" class="muted">Unable to load invoices.</td></tr>';
        showError(data.message || "Could not fetch FreshBooks invoices.");
        return;
      }
      var invoices = data.invoices || [];
      if (!invoices.length) {
        tbody.innerHTML = '<tr><td colspan="7" class="muted">No invoices found in this FreshBooks account.</td></tr>';
        return;
      }
      tbody.innerHTML = "";
      invoices.forEach(function (inv) {
        var tr = document.createElement("tr");
        var cells = [
          inv.invoiceNumber || String(inv.invoiceid),
          inv.organization || "—",
          inv.createDate || "—",
          inv.dueDate || "—",
          inv.currencyCode + " " + inv.amount,
          inv.status || "—"
        ];
        cells.forEach(function (text, idx) {
          var td = document.createElement("td");
          if (idx === 4) td.className = "num";
          td.textContent = text;
          tr.appendChild(td);
        });
        var act = document.createElement("td");
        act.className = "row-actions";
        [
          ["Validate", "json"],
          ["UBL XML", "ubl"],
          ["Factur-X PDF", "facturx-pdf"]
        ].forEach(function (pair) {
          var btn = document.createElement("button");
          btn.type = "button";
          btn.className = "btn btn-sm";
          btn.textContent = pair[0];
          btn.addEventListener("click", function () {
            convertInvoice(inv.invoiceid, inv.invoiceNumber || String(inv.invoiceid), pair[1]);
          });
          act.appendChild(btn);
        });
        tr.appendChild(act);
        tbody.appendChild(tr);
      });
    } catch (err) {
      tbody.innerHTML = '<tr><td colspan="7" class="muted">Unable to load invoices.</td></tr>';
      showError(err && err.message ? err.message : "Network error while loading invoices.");
    }
  }

  refreshBtn.addEventListener("click", loadInvoices);
  disconnectBtn.addEventListener("click", async function () {
    await fetch("/api/integrations/freshbooks/disconnect", { method: "POST" });
    window.location.href = "/integrations/freshbooks";
  });
  loadInvoices();
})();
</script>`
      : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>FreshBooks EU E-Invoicing Integration — ClearInvoice EU</title>
  <meta name="description" content="Connect your FreshBooks account to ClearInvoice EU to validate invoices against EN 16931 and export XRechnung 3.0 XML, Peppol BIS 3.0 UBL, and Factur-X PDF/A-3 files.">
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}">
  <style>
    :root {
      --bg: #f6f8fb;
      --surface: #ffffff;
      --ink: #0b192c;
      --muted: #475467;
      --border: #d0d7e2;
      --accent: #1456c2;
      --accent-soft: #eef4ff;
      --ok: #067647;
      --ok-bg: #ecfdf3;
      --err: #b42318;
      --err-bg: #fef3f2;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
      background: var(--bg);
      color: var(--ink);
      line-height: 1.6;
      -webkit-font-smoothing: antialiased;
    }
    .topbar {
      background: var(--surface);
      border-block-end: 1px solid var(--border);
      padding: 0.85rem 1.5rem;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      text-decoration: none;
      color: var(--ink);
    }
    .brand-mark {
      inline-size: 2.25rem;
      block-size: 2.25rem;
      border-radius: 0.5rem;
      background: var(--ink);
      color: #fff;
      display: grid;
      place-items: center;
      font-weight: 800;
      font-size: 0.9rem;
    }
    .brand-title { font-weight: 700; font-size: 1.05rem; display: block; line-height: 1.2; }
    .brand-sub { font-size: 0.78rem; color: var(--muted); display: block; }
    nav { display: flex; flex-wrap: wrap; gap: 0.5rem; }
    .nav-link {
      text-decoration: none;
      color: var(--ink);
      padding: 0.5rem 0.85rem;
      border-radius: 0.5rem;
      font-size: 0.85rem;
      font-weight: 600;
      min-block-size: 44px;
      display: inline-flex;
      align-items: center;
    }
    .nav-link:hover { background: var(--accent-soft); color: var(--accent); }
    .nav-link:focus-visible, .btn:focus-visible, input:focus-visible, select:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
    main { max-inline-size: 62rem; margin: 2rem auto; padding: 0 1.25rem 3rem; }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 0.75rem;
      padding: 1.75rem;
      margin-block-end: 1.5rem;
    }
    h1 { margin: 0 0 0.75rem; font-size: 1.85rem; line-height: 1.25; }
    h2 { margin: 0 0 0.75rem; font-size: 1.2rem; }
    h3 { margin: 0 0 0.5rem; font-size: 1.02rem; }
    p { margin: 0 0 1rem; color: #1d2939; }
    .muted { color: var(--muted); font-size: 0.92rem; }
    .hint { color: var(--muted); font-size: 0.85rem; margin-block-start: 0.75rem; }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 0.86em;
      background: #eef2f7;
      padding: 0.12rem 0.35rem;
      border-radius: 0.25rem;
      word-break: break-all;
    }
    .actions { display: flex; flex-wrap: wrap; gap: 0.75rem; margin-block-start: 1rem; }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-block-size: 44px;
      padding: 0.6rem 1.1rem;
      border-radius: 0.5rem;
      font-size: 0.92rem;
      font-weight: 600;
      text-decoration: none;
      cursor: pointer;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--ink);
    }
    .btn-primary { background: var(--accent); border-color: var(--accent); color: #ffffff; }
    .btn-primary:hover { background: #1046a0; }
    .btn-secondary:hover { background: var(--accent-soft); color: var(--accent); }
    .btn-sm { min-block-size: 36px; padding: 0.35rem 0.65rem; font-size: 0.82rem; }
    .notice {
      padding: 0.85rem 1rem;
      border-radius: 0.5rem;
      border: 1px solid var(--border);
      background: var(--accent-soft);
      color: var(--ink);
      margin-block-end: 1rem;
      font-size: 0.92rem;
    }
    .notice-ok { background: var(--ok-bg); border-color: #abefc6; color: var(--ok); }
    .notice-error { background: var(--err-bg); border-color: #fecdca; color: var(--err); }
    .status-pill {
      display: inline-block;
      background: var(--ok-bg);
      color: var(--ok);
      border: 1px solid #abefc6;
      border-radius: 999px;
      font-size: 0.78rem;
      font-weight: 700;
      padding: 0.15rem 0.6rem;
      margin-inline-end: 0.5rem;
    }
    .connected-bar, .section-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
    }
    .kv-list {
      display: grid;
      grid-template-columns: minmax(8rem, auto) 1fr;
      gap: 0.45rem 1rem;
      margin: 0.75rem 0 1rem;
      font-size: 0.9rem;
    }
    .kv-list dt { font-weight: 600; color: var(--muted); }
    .kv-list dd { margin: 0; }
    .supplement-panel {
      border: 1px solid var(--border);
      border-radius: 0.5rem;
      padding: 0.75rem 1rem;
      margin: 1rem 0;
    }
    .supplement-panel summary { cursor: pointer; font-weight: 600; font-size: 0.92rem; }
    .form-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr));
      gap: 0.85rem;
      margin-block-start: 0.85rem;
    }
    .field { display: flex; flex-direction: column; gap: 0.3rem; font-size: 0.86rem; font-weight: 600; }
    .field input, .field select {
      min-block-size: 40px;
      padding: 0.45rem 0.65rem;
      border: 1px solid var(--border);
      border-radius: 0.45rem;
      font: inherit;
      font-weight: 400;
      color: var(--ink);
      background: var(--surface);
    }
    .table-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: 0.5rem; }
    table { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
    th, td { padding: 0.7rem 0.8rem; text-align: left; border-block-end: 1px solid var(--border); }
    th { background: #f8fafc; font-weight: 600; color: var(--muted); }
    .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .row-actions { display: flex; flex-wrap: wrap; gap: 0.4rem; }
    .result-panel {
      margin-block-start: 1rem;
      padding: 1rem;
      border: 1px solid var(--border);
      border-radius: 0.5rem;
      background: #f8fafc;
    }
    .result-panel ul { margin: 0.5rem 0 0; padding-inline-start: 1.25rem; }
    .steps { padding-inline-start: 1.25rem; margin: 0; }
    .steps li { margin-block-end: 0.5rem; }
    footer {
      max-inline-size: 62rem;
      margin: 0 auto 2rem;
      padding: 1rem 1.25rem 0;
      border-block-start: 1px solid var(--border);
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 0.75rem;
      font-size: 0.85rem;
      color: var(--muted);
    }
    footer a { color: var(--accent); text-decoration: none; }
    footer a:hover { text-decoration: underline; }
    @media (max-width: 600px) {
      .kv-list { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <header class="topbar">
    <a class="brand" href="/">
      <span class="brand-mark" aria-hidden="true">CI</span>
      <span>
        <span class="brand-title">ClearInvoice EU</span>
        <span class="brand-sub">EN 16931, XRechnung 3.0 &amp; Factur-X</span>
      </span>
    </a>
    <nav aria-label="Primary site navigation">
      <a class="nav-link" href="/">Workbench</a>
      <a class="nav-link" href="/samples/freshbooks">FreshBooks Sample</a>
      <a class="nav-link" href="/pricing">Pricing</a>
      <a class="nav-link" href="/docs">API Docs</a>
      <a class="nav-link" href="/support">Support</a>
    </nav>
  </header>

  <main>
    ${bannerHtml}
    <section class="card">
      <h1>Connect FreshBooks to ClearInvoice EU</h1>
      <p>Pull invoices directly from <a href="https://www.freshbooks.com" target="_blank" rel="noopener noreferrer">FreshBooks</a>, validate every line item and VAT breakdown against EN 16931 rules, and export compliant XRechnung 3.0 XML, Peppol BIS 3.0 UBL, or Factur-X PDF/A-3 files for European B2B and public-sector buyers.</p>
      ${primaryActionHtml}
    </section>

    ${workspaceHtml}

    <section class="card">
      <h2>How the FreshBooks integration works</h2>
      <ol class="steps">
        <li>Authorize ClearInvoice EU through FreshBooks OAuth 2.0 with read-only invoice and profile scopes (<code>user:profile:read</code>, <code>user:invoices:read</code>).</li>
        <li>Select any invoice from your FreshBooks account. Line items, quantities, unit prices, mixed VAT rates, currency, PO numbers, and client billing details are mapped deterministically to EN 16931.</li>
        <li>Review any missing European e-invoicing fields (such as Seller VAT ID, SEPA IBAN, or German Leitweg-ID), supply them once, and download validated XRechnung UBL XML, Factur-X CII XML, or hybrid Factur-X PDF/A-3.</li>
      </ol>
      <p class="hint">FreshBooks is a cloud accounting and invoicing platform for small businesses and agencies. ClearInvoice EU is an independent integration built by <a href="${escapeHtml(PISTACK_ORIGIN)}" target="_blank" rel="noopener noreferrer">PiStack</a>.</p>
    </section>
  </main>

  <footer>
    <span>ClearInvoice EU by <a href="${escapeHtml(PISTACK_ORIGIN)}" target="_blank" rel="noopener noreferrer">PiStack</a></span>
    <span>
      <a href="/privacy">Privacy Policy</a> ·
      <a href="/terms">Terms</a> ·
      <a href="/support">Support</a> ·
      <a href="/docs">Documentation</a>
    </span>
  </footer>
  ${clientScript}
</body>
</html>`;
}
