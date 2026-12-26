import { privacyNotice, priceFeedbackForm, feedbackScript, feedbackStyles } from "./price-feedback";
import { CLEARINVOICE_CANONICAL_ORIGIN } from "../distribution";
import { SAMPLE_CLOCKIFY_GERMAN_AGENCY_INVOICE } from "../integrations/clockify";
import { escapeHtml } from "./html";

export function renderClockifySidebarPage(origin: string): string {
  const safeOrigin = escapeHtml(origin || CLEARINVOICE_CANONICAL_ORIGIN);
  const sampleJsonLiteral = JSON.stringify(SAMPLE_CLOCKIFY_GERMAN_AGENCY_INVOICE).replace(/</g, "\\u003c");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>ClearInvoice EU — Clockify XRechnung &amp; ZUGFeRD Add-on</title>
  <link rel="icon" type="image/svg+xml" href="/clockify/icon.svg">
  <meta name="description" content="Check a Clockify invoice and download XRechnung XML or ZUGFeRD PDF.">
  <style>
    [hidden] { display: none !important; }
    :root {
      --bg: #f6f8fb;
      --surface: #ffffff;
      --ink: #102a43;
      --muted: #486581;
      --border: #d9e2ec;
      --accent: #1456c2;
      --accent-hover: #1046a0;
      --accent-soft: #eef4ff;
      --ok: #067647;
      --ok-bg: #ecfdf3;
      --ok-border: #abefc6;
      --err: #b42318;
      --err-bg: #fef3f2;
      --err-border: #fecdca;
      --radius: 10px;
    }
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
      background: var(--bg);
      color: var(--ink);
      line-height: 1.5;
      font-size: 14px;
    }
    a { color: var(--accent); text-decoration: none; }
    a:hover { text-decoration: underline; }
    :focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    .shell {
      max-inline-size: 56rem;
      margin: 0 auto;
      padding: 1rem 1rem 2rem;
    }
    header.topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      flex-wrap: wrap;
      padding: 0.75rem 1rem;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      margin-block-end: 1rem;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 0.65rem;
    }
    .brand img {
      width: 32px;
      height: 32px;
      border-radius: 7px;
      flex-shrink: 0;
    }
    .brand h1 {
      margin: 0;
      font-size: 1rem;
      font-weight: 700;
      line-height: 1.25;
      color: var(--ink);
    }
    .brand p {
      margin: 0;
      font-size: 0.82rem;
      color: var(--muted);
    }
    .conn-badge {
      display: inline-flex;
      align-items: center;
      gap: 0.4rem;
      font-size: 0.78rem;
      font-weight: 600;
      padding: 0.25rem 0.65rem;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--muted);
    }
    .conn-badge.connected {
      background: var(--ok-bg);
      border-color: var(--ok-border);
      color: var(--ok);
    }
    .conn-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: currentColor;
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 1.1rem 1.2rem;
      margin-block-end: 1rem;
    }
    .card h2 {
      margin: 0 0 0.35rem;
      font-size: 0.98rem;
      font-weight: 700;
    }
    .card-lead {
      margin: 0 0 0.9rem;
      color: var(--muted);
      font-size: 0.88rem;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.6rem;
      align-items: center;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 0.4rem;
      min-block-size: 38px;
      padding: 0.45rem 0.9rem;
      border-radius: 8px;
      border: 1px solid transparent;
      font: inherit;
      font-size: 0.86rem;
      font-weight: 600;
      cursor: pointer;
      transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
    }
    .btn:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    .btn-primary {
      background: var(--accent);
      color: #ffffff;
    }
    .btn-primary:hover:not(:disabled) { background: var(--accent-hover); }
    .btn-secondary {
      background: var(--surface);
      border-color: var(--border);
      color: var(--ink);
    }
    .btn-secondary:hover:not(:disabled) {
      background: var(--accent-soft);
      border-color: #b2ccff;
      color: var(--accent);
    }
    .btn-ok {
      background: var(--ok);
      color: #ffffff;
    }
    .btn-ok:hover:not(:disabled) { background: #055e39; }
    .notice {
      padding: 0.75rem 0.95rem;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--accent-soft);
      color: var(--ink);
      margin-block-end: 0.9rem;
      font-size: 0.86rem;
    }
    .notice-ok {
      background: var(--ok-bg);
      border-color: var(--ok-border);
      color: var(--ok);
    }
    .notice-error {
      background: var(--err-bg);
      border-color: var(--err-border);
      color: var(--err);
    }
    .dropzone {
      margin-block-start: 0.9rem;
      border: 1.5px dashed #9fb3c8;
      border-radius: 8px;
      padding: 0.9rem 1rem;
      background: #fafcff;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      transition: border-color 120ms ease, background-color 120ms ease;
    }
    .dropzone.dragover {
      border-color: var(--accent);
      background: var(--accent-soft);
    }
    .dropzone-copy {
      font-size: 0.85rem;
      color: var(--muted);
    }
    .dropzone-copy strong {
      display: block;
      color: var(--ink);
      font-size: 0.88rem;
    }
    .visually-hidden {
      position: absolute !important;
      clip-path: inset(50%) !important;
      overflow: hidden !important;
      width: 1px !important;
      height: 1px !important;
      margin: -1px !important;
      padding: 0 !important;
      border: 0 !important;
      white-space: nowrap !important;
    }
    details.disclosure {
      margin-block-start: 0.85rem;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 0.65rem 0.85rem;
      background: var(--surface);
    }
    details.disclosure summary {
      cursor: pointer;
      font-weight: 600;
      font-size: 0.86rem;
      color: var(--ink);
    }
    .paste-wrap {
      margin-block-start: 0.75rem;
      display: flex;
      flex-direction: column;
      gap: 0.55rem;
    }
    textarea.json-input {
      width: 100%;
      min-block-size: 112px;
      padding: 0.6rem 0.75rem;
      border: 1px solid var(--border);
      border-radius: 8px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 0.8rem;
      color: var(--ink);
      background: #fcfdff;
      resize: vertical;
    }
    .table-wrap {
      margin-block-start: 0.9rem;
      overflow-x: auto;
      border: 1px solid var(--border);
      border-radius: 8px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.85rem;
    }
    th, td {
      padding: 0.6rem 0.7rem;
      text-align: left;
      border-block-end: 1px solid var(--border);
    }
    th {
      background: #f8fafc;
      font-weight: 600;
      color: var(--muted);
      font-size: 0.78rem;
      text-transform: uppercase;
      letter-spacing: 0.02em;
    }
    tr:last-child td { border-block-end: 0; }
    tr.selected-row { background: var(--accent-soft); }
    .num {
      text-align: right;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .summary-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(9.5rem, 1fr));
      gap: 0.65rem;
      margin-block-end: 0.9rem;
    }
    .summary-cell {
      padding: 0.6rem 0.75rem;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: #fafcff;
    }
    .summary-label {
      display: block;
      font-size: 0.74rem;
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    .summary-value {
      display: block;
      margin-block-start: 0.15rem;
      font-weight: 700;
      font-size: 0.92rem;
      font-variant-numeric: tabular-nums;
      overflow-wrap: anywhere;
    }
    .form-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
      gap: 0.75rem;
      margin-block-start: 0.75rem;
    }
    .field {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      font-size: 0.82rem;
      font-weight: 600;
      color: var(--ink);
    }
    .field input {
      min-block-size: 36px;
      padding: 0.4rem 0.6rem;
      border: 1px solid var(--border);
      border-radius: 7px;
      font: inherit;
      font-weight: 400;
      color: var(--ink);
      background: var(--surface);
    }
    .gaps-list {
      margin: 0.65rem 0 0;
      padding-inline-start: 1.2rem;
      font-size: 0.84rem;
    }
    .gaps-list li { margin-block-end: 0.3rem; }
    .upgrade-bar {
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
      padding: 0.9rem 1.1rem;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      margin-block-end: 1rem;
    }
    .upgrade-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      gap: 0.6rem;
    }
    .upgrade-primary {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
    }
    .upgrade-copy strong {
      display: block;
      font-size: 0.9rem;
    }
    .upgrade-copy span {
      font-size: 0.82rem;
      color: var(--muted);
    }
    footer {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 0.5rem;
      font-size: 0.78rem;
      color: var(--muted);
      padding-inline: 0.25rem;
    }
    ${feedbackStyles}
  </style>
</head>
<body>
  <div class="shell">
    <header class="topbar">
      <div class="brand">
        <img src="/clockify/icon.svg" alt="" width="32" height="32">
        <div>
          <h1>ClearInvoice EU</h1>
          <p>Convert Clockify invoices into XRechnung 3.0.2 XML or ZUGFeRD PDF/A-3</p>
        </div>
      </div>
      <span id="conn-badge" class="conn-badge" role="status">
        <span class="conn-dot" aria-hidden="true"></span>
        <span id="conn-label">Standalone mode</span>
      </span>
    </header>

    <main>
      <div id="status-banner" class="notice" role="status" hidden></div>
      <div id="error-banner" class="notice notice-error" role="alert" hidden></div>

      <section class="card" aria-labelledby="step-source-heading">
        <h2 id="step-source-heading">1. Select a Clockify invoice</h2>
        <p class="card-lead" id="source-lead">Load invoices from your connected Clockify workspace, test immediately with a German agency sample, or upload a Clockify invoice JSON export.</p>

        <div class="actions">
          <button type="button" id="load-clockify-btn" class="btn btn-primary" hidden>Load Clockify Workspace Invoices</button>
          <button type="button" id="sample-btn" class="btn btn-primary">Try German Agency Sample Invoice</button>
        </div>

        <div id="clockify-list-wrap" class="table-wrap" hidden>
          <table>
            <caption class="visually-hidden">Clockify workspace invoices</caption>
            <thead>
              <tr>
                <th scope="col">Invoice</th>
                <th scope="col">Client</th>
                <th scope="col">Date</th>
                <th scope="col" class="num">Amount</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody id="clockify-tbody"></tbody>
          </table>
        </div>

        <div id="dropzone" class="dropzone">
          <div class="dropzone-copy">
            <strong>Upload Clockify invoice JSON</strong>
            <span>Drop a .json file here or choose a file from your computer.</span>
          </div>
          <div>
            <input id="file-input" type="file" accept=".json,application/json" class="visually-hidden">
            <label for="file-input" class="btn btn-secondary">Choose JSON file</label>
          </div>
        </div>

        <details class="disclosure">
          <summary>Or paste invoice JSON</summary>
          <div class="paste-wrap">
            <label for="paste-json" class="visually-hidden">Invoice JSON payload</label>
            <textarea id="paste-json" class="json-input" placeholder='{"invoiceNumber":"CLK-2026-0148","currency":"EUR",...}'></textarea>
            <div class="actions">
              <button type="button" id="parse-paste-btn" class="btn btn-secondary">Use pasted JSON</button>
            </div>
          </div>
        </details>
      </section>

      <section id="convert-card" class="card" aria-labelledby="step-convert-heading" hidden>
        <h2 id="step-convert-heading">2. Export EN 16931 e-invoice</h2>
        <div class="summary-grid" id="invoice-summary">
          <div class="summary-cell">
            <span class="summary-label">Invoice #</span>
            <span class="summary-value" id="sum-number">—</span>
          </div>
          <div class="summary-cell">
            <span class="summary-label">Buyer</span>
            <span class="summary-value" id="sum-buyer">—</span>
          </div>
          <div class="summary-cell">
            <span class="summary-label">Issue date</span>
            <span class="summary-value" id="sum-date">—</span>
          </div>
          <div class="summary-cell">
            <span class="summary-label">Total</span>
            <span class="summary-value" id="sum-total">—</span>
          </div>
        </div>

        <details id="eu-fields-panel" class="disclosure">
          <summary>EU seller &amp; routing fields (fill if missing from Clockify)</summary>
          <div class="form-grid">
            <label class="field" for="opt-seller-vat">
              <span>Seller VAT ID (USt-IdNr.)</span>
              <input id="opt-seller-vat" type="text" placeholder="DE298451203" autocomplete="off">
            </label>
            <label class="field" for="opt-seller-iban">
              <span>SEPA IBAN</span>
              <input id="opt-seller-iban" type="text" placeholder="DE89370400440532013000" autocomplete="off">
            </label>
            <label class="field" for="opt-seller-contact-name">
              <span>Seller contact name</span>
              <input id="opt-seller-contact-name" type="text" placeholder="Lena Brandt" autocomplete="off">
            </label>
            <label class="field" for="opt-seller-email">
              <span>Seller billing email</span>
              <input id="opt-seller-email" type="email" placeholder="billing@agency.de" autocomplete="off">
            </label>
            <label class="field" for="opt-seller-phone">
              <span>Seller phone</span>
              <input id="opt-seller-phone" type="tel" placeholder="+49 30 55578910" autocomplete="off">
            </label>
            <label class="field" for="opt-seller-city">
              <span>Seller city</span>
              <input id="opt-seller-city" type="text" placeholder="Berlin" autocomplete="off">
            </label>
            <label class="field" for="opt-seller-postal">
              <span>Seller postal code</span>
              <input id="opt-seller-postal" type="text" placeholder="10119" autocomplete="off">
            </label>
            <label class="field" for="opt-buyer-city">
              <span>Buyer city</span>
              <input id="opt-buyer-city" type="text" placeholder="Muenchen" autocomplete="off">
            </label>
            <label class="field" for="opt-buyer-postal">
              <span>Buyer postal code</span>
              <input id="opt-buyer-postal" type="text" placeholder="80539" autocomplete="off">
            </label>
            <label class="field" for="opt-buyer-email">
              <span>Buyer email / Endpoint ID</span>
              <input id="opt-buyer-email" type="email" placeholder="ap@client.de" autocomplete="off">
            </label>
            <label class="field" for="opt-buyer-ref">
              <span>Buyer Reference / Leitweg-ID</span>
              <input id="opt-buyer-ref" type="text" placeholder="991-12345-73" autocomplete="off">
            </label>
          </div>
        </details>

        <div class="actions" style="margin-block-start: 0.95rem;">
          <button type="button" id="gen-xrechnung-btn" class="btn btn-primary">Generate XRechnung XML</button>
          <button type="button" id="gen-zugferd-btn" class="btn btn-ok">Generate ZUGFeRD PDF/A-3</button>
        </div>

        <div id="validation-box" class="notice notice-error" role="alert" style="margin-block-start: 0.9rem; margin-block-end: 0;" hidden>
          <strong id="validation-title">Missing required EN 16931 fields</strong>
          <ul id="validation-gaps" class="gaps-list"></ul>
        </div>
      </section>

      <aside class="upgrade-bar" aria-label="Plan and setup options">
        <div class="upgrade-copy">
          <strong>Start with 3 free exports, then pick your plan</strong>
          <span>Pay once for 25 exports or choose a monthly plan for 100 (Starter) or 10,000 (Pro).</span>
        </div>
        <div class="upgrade-actions">
          <div class="upgrade-primary">
            <a id="pack19-checkout-link" class="btn btn-primary" href="/checkout/pack19" target="_blank" rel="noopener noreferrer">Buy 25-Invoice Pack ($19 one-time)</a>
            ${priceFeedbackForm}
          </div>
          <a class="btn btn-secondary" href="/billing/wise" target="_blank" rel="noopener noreferrer">Request a Wise B2B invoice for Pro</a>
          <a id="starter-checkout-link" class="btn btn-secondary" href="/checkout/starter" target="_blank" rel="noopener noreferrer">Starter ($19/mo)</a>
          <a id="pro-checkout-link" class="btn btn-secondary" href="/checkout/pro" target="_blank" rel="noopener noreferrer">Pro ($49/mo)</a>
          <a class="btn btn-secondary" href="/setup" target="_blank" rel="noopener noreferrer">Request setup help</a>
        </div>
        <a href="/clockify/sidebar" target="_blank" rel="noopener noreferrer" id="paid-tab" hidden>Already paid? Open in a new tab and upload your invoice to use your exports.</a>
      </aside>
    </main>

    <footer>
      <span>ClearInvoice EU · EN 16931 / XRechnung 3.0.2 / ZUGFeRD 2.3</span>
      <span>
        <a href="${safeOrigin}/docs" target="_blank" rel="noopener noreferrer">API Docs</a> ·
        <a href="${safeOrigin}/privacy" target="_blank" rel="noopener noreferrer">Privacy</a> ·
        <a href="${safeOrigin}/support" target="_blank" rel="noopener noreferrer">Support</a>
      </span>
      <div>${privacyNotice}</div>
    </footer>
    ${feedbackScript}
  </div>

  <script>
  (function () {
    var SAMPLE_INVOICE = ${sampleJsonLiteral};
    var params = new URLSearchParams(window.location.search);
    var authToken = (params.get("auth_token") || params.get("addon_token") || "").trim();
    if (authToken && window.history && typeof window.history.replaceState === "function") {
      try {
        var cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete("auth_token");
        cleanUrl.searchParams.delete("addon_token");
        window.history.replaceState({}, document.title, cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
      } catch (_) {}
    }

    var connBadge = document.getElementById("conn-badge");
    var connLabel = document.getElementById("conn-label");
    var loadClockifyBtn = document.getElementById("load-clockify-btn");
    var sampleBtn = document.getElementById("sample-btn");
    var statusBanner = document.getElementById("status-banner");
    var errorBanner = document.getElementById("error-banner");
    var listWrap = document.getElementById("clockify-list-wrap");
    var tbody = document.getElementById("clockify-tbody");
    var dropzone = document.getElementById("dropzone");
    var fileInput = document.getElementById("file-input");
    var pasteJson = document.getElementById("paste-json");
    var parsePasteBtn = document.getElementById("parse-paste-btn");
    var convertCard = document.getElementById("convert-card");
    var sumNumber = document.getElementById("sum-number");
    var sumBuyer = document.getElementById("sum-buyer");
    var sumDate = document.getElementById("sum-date");
    var sumTotal = document.getElementById("sum-total");
    var euFieldsPanel = document.getElementById("eu-fields-panel");
    var optSellerVat = document.getElementById("opt-seller-vat");
    var optSellerIban = document.getElementById("opt-seller-iban");
    var optSellerContactName = document.getElementById("opt-seller-contact-name");
    var optSellerEmail = document.getElementById("opt-seller-email");
    var optSellerPhone = document.getElementById("opt-seller-phone");
    var optSellerCity = document.getElementById("opt-seller-city");
    var optSellerPostal = document.getElementById("opt-seller-postal");
    var optBuyerCity = document.getElementById("opt-buyer-city");
    var optBuyerPostal = document.getElementById("opt-buyer-postal");
    var optBuyerEmail = document.getElementById("opt-buyer-email");
    var optBuyerRef = document.getElementById("opt-buyer-ref");
    var genXrechnungBtn = document.getElementById("gen-xrechnung-btn");
    var genZugferdBtn = document.getElementById("gen-zugferd-btn");
    var validationBox = document.getElementById("validation-box");
    var validationTitle = document.getElementById("validation-title");
    var validationGaps = document.getElementById("validation-gaps");
    var pack19Link = document.getElementById("pack19-checkout-link");
    var starterLink = document.getElementById("starter-checkout-link");
    var proLink = document.getElementById("pro-checkout-link");

    var activePayload = null;
    var activeIsSample = false;
    var activeLabel = "invoice";

    document.getElementById("paid-tab").hidden = window.self === window.top;
    if (authToken) {
      connBadge.classList.add("connected");
      connLabel.textContent = "Clockify workspace connected";
      loadClockifyBtn.hidden = false;
      sampleBtn.classList.remove("btn-primary");
      sampleBtn.classList.add("btn-secondary");
    }

    fetch("/api/v1/config")
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (cfg) {
        if (!cfg || !cfg.checkout) return;
        if (pack19Link && typeof cfg.checkout.pack19 === "string" && cfg.checkout.pack19) {
          pack19Link.href = cfg.checkout.pack19;
        }
        if (starterLink && typeof cfg.checkout.starter === "string" && cfg.checkout.starter) {
          starterLink.href = cfg.checkout.starter;
        }
        if (proLink && typeof cfg.checkout.pro === "string" && cfg.checkout.pro) {
          proLink.href = cfg.checkout.pro;
        }
      })
      .catch(function () {});

    function showStatus(msg, isOk) {
      statusBanner.textContent = msg;
      statusBanner.className = isOk ? "notice notice-ok" : "notice";
      statusBanner.hidden = false;
      errorBanner.hidden = true;
    }

    function showError(msg) {
      errorBanner.textContent = msg;
      errorBanner.hidden = false;
      statusBanner.hidden = true;
      errorBanner.scrollIntoView({ block: "nearest" });
    }

    function clearMessages() {
      convertCard.before(statusBanner, errorBanner);
      statusBanner.hidden = true;
      errorBanner.hidden = true;
      validationBox.hidden = true;
      validationGaps.textContent = "";
    }

    function formatMoney(amount, currency) {
      var num = typeof amount === "number" && isFinite(amount) ? amount : 0;
      var cur = currency || "EUR";
      try {
        return new Intl.NumberFormat("de-DE", { style: "currency", currency: cur }).format(num);
      } catch (_) {
        return num.toFixed(2) + " " + cur;
      }
    }

    function computeApproxTotal(payload) {
      if (!payload || typeof payload !== "object") return 0;
      if (typeof payload.total === "number") return payload.total;
      if (Array.isArray(payload.lines)) {
        var total = 0;
        for (var i = 0; i < payload.lines.length; i++) {
          var ln = payload.lines[i] || {};
          var qty = Number(ln.quantity) || 1;
          var price = Number(ln.unitPrice) || 0;
          var rate = Number(ln.taxPercent !== undefined ? ln.taxPercent : ln.taxRate) || 0;
          total += qty * price * (1 + rate / 100);
        }
        return total;
      }
      return 0;
    }

    function selectInvoice(payload, isSample, summaryMeta) {
      clearMessages();
      activePayload = JSON.parse(JSON.stringify(payload));
      activeIsSample = Boolean(isSample);

      var invNo = (summaryMeta && summaryMeta.invoiceNumber) || payload.invoiceNumber || payload.number || "Invoice";
      var buyerName = (summaryMeta && summaryMeta.clientName) || (payload.buyer && payload.buyer.name) || payload.clientName || "—";
      var issueDate = (summaryMeta && summaryMeta.issueDate) || payload.issueDate || "—";
      var currency = (summaryMeta && summaryMeta.currency) || payload.currency || "EUR";
      var total = summaryMeta && typeof summaryMeta.totalAmount === "number"
        ? summaryMeta.totalAmount
        : computeApproxTotal(payload);

      activeLabel = String(invNo).replace(/[^A-Za-z0-9_-]+/g, "_") || "invoice";
      sumNumber.textContent = String(invNo);
      sumBuyer.textContent = String(buyerName);
      sumDate.textContent = String(issueDate);
      sumTotal.textContent = formatMoney(total, currency);

      optSellerVat.value = (payload.seller && payload.seller.vatId) || "";
      optSellerIban.value = (payload.payment && payload.payment.iban) || "";
      optSellerContactName.value = (payload.seller && payload.seller.contact && payload.seller.contact.name) || "";
      optSellerEmail.value = (payload.seller && payload.seller.contact && payload.seller.contact.email) || "";
      optSellerPhone.value = (payload.seller && payload.seller.contact && payload.seller.contact.phone) || "";
      optSellerCity.value = (payload.seller && payload.seller.address && payload.seller.address.city) || "";
      optSellerPostal.value = (payload.seller && payload.seller.address && payload.seller.address.postalCode) || "";
      optBuyerCity.value = (payload.buyer && payload.buyer.address && payload.buyer.address.city) || "";
      optBuyerPostal.value = (payload.buyer && payload.buyer.address && payload.buyer.address.postalCode) || "";
      optBuyerEmail.value = (payload.buyer && (payload.buyer.endpointId || (payload.buyer.contact && payload.buyer.contact.email))) || "";
      optBuyerRef.value = payload.buyerReference || "";

      convertCard.hidden = false;
      convertCard.scrollIntoView({ block: "nearest" });
      showStatus("Invoice " + invNo + " ready. Choose XRechnung XML or ZUGFeRD PDF/A-3 below.", false);
    }

    function mergeOverrides(base) {
      var clone = JSON.parse(JSON.stringify(base));
      var vat = optSellerVat.value.trim();
      var iban = optSellerIban.value.trim();
      var contactName = optSellerContactName.value.trim();
      var email = optSellerEmail.value.trim();
      var phone = optSellerPhone.value.trim();
      var sellerCity = optSellerCity.value.trim();
      var sellerPostal = optSellerPostal.value.trim();
      var buyerCity = optBuyerCity.value.trim();
      var buyerPostal = optBuyerPostal.value.trim();
      var buyerEmail = optBuyerEmail.value.trim();
      var ref = optBuyerRef.value.trim();
      var changed = false;

      if (vat && (!clone.seller || clone.seller.vatId !== vat)) {
        clone.seller = clone.seller || {};
        clone.seller.vatId = vat;
        changed = true;
      }
      if (contactName && (!clone.seller || !clone.seller.contact || clone.seller.contact.name !== contactName)) {
        clone.seller = clone.seller || {};
        clone.seller.contact = clone.seller.contact || {};
        clone.seller.contact.name = contactName;
        changed = true;
      }
      if (email && (!clone.seller || !clone.seller.contact || clone.seller.contact.email !== email)) {
        clone.seller = clone.seller || {};
        clone.seller.contact = clone.seller.contact || {};
        clone.seller.contact.email = email;
        if (!clone.seller.endpointId) {
          clone.seller.endpointId = email;
          clone.seller.endpointScheme = "EM";
        }
        changed = true;
      }
      if (phone && (!clone.seller || !clone.seller.contact || clone.seller.contact.phone !== phone)) {
        clone.seller = clone.seller || {};
        clone.seller.contact = clone.seller.contact || {};
        clone.seller.contact.phone = phone;
        changed = true;
      }
      if (sellerCity && (!clone.seller || !clone.seller.address || clone.seller.address.city !== sellerCity)) {
        clone.seller = clone.seller || {};
        clone.seller.address = clone.seller.address || { countryCode: "DE" };
        clone.seller.address.city = sellerCity;
        changed = true;
      }
      if (sellerPostal && (!clone.seller || !clone.seller.address || clone.seller.address.postalCode !== sellerPostal)) {
        clone.seller = clone.seller || {};
        clone.seller.address = clone.seller.address || { countryCode: "DE" };
        clone.seller.address.postalCode = sellerPostal;
        changed = true;
      }
      if (buyerCity && (!clone.buyer || !clone.buyer.address || clone.buyer.address.city !== buyerCity)) {
        clone.buyer = clone.buyer || {};
        clone.buyer.address = clone.buyer.address || { countryCode: "DE" };
        clone.buyer.address.city = buyerCity;
        changed = true;
      }
      if (buyerPostal && (!clone.buyer || !clone.buyer.address || clone.buyer.address.postalCode !== buyerPostal)) {
        clone.buyer = clone.buyer || {};
        clone.buyer.address = clone.buyer.address || { countryCode: "DE" };
        clone.buyer.address.postalCode = buyerPostal;
        changed = true;
      }
      if (buyerEmail && (!clone.buyer || clone.buyer.endpointId !== buyerEmail)) {
        clone.buyer = clone.buyer || {};
        clone.buyer.endpointId = buyerEmail;
        clone.buyer.endpointScheme = "EM";
        changed = true;
      }
      if (iban && (!clone.payment || clone.payment.iban !== iban)) {
        clone.payment = clone.payment || { meansCode: "58" };
        clone.payment.iban = iban;
        changed = true;
      }
      if (ref && clone.buyerReference !== ref) {
        clone.buyerReference = ref;
        changed = true;
      }
      return { payload: clone, modified: changed };
    }

    function setExportBusy(busy) {
      genXrechnungBtn.disabled = busy;
      genZugferdBtn.disabled = busy;
    }

    function triggerDownload(blob, filename) {
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    }

    function renderValidationGaps(errors) {
      validationGaps.textContent = "";
      if (!Array.isArray(errors) || !errors.length) {
        validationBox.hidden = true;
        return;
      }
      validationTitle.textContent = errors.length + " EN 16931 field(s) needed before export";
      for (var i = 0; i < errors.length; i++) {
        var e = errors[i] || {};
        var li = document.createElement("li");
        var code = e.ruleId ? "[" + e.ruleId + "] " : "";
        li.textContent = code + (e.message || "Missing required e-invoice field.");
        validationGaps.appendChild(li);
      }
      validationBox.hidden = false;
      euFieldsPanel.open = true;
    }

    async function runExport(profile, format, ext) {
      if (!activePayload) {
        showError("Select an invoice or load the German agency sample first.");
        return;
      }
      clearMessages();
      convertCard.after(statusBanner, errorBanner);
      setExportBusy(true);
      showStatus("Validating EN 16931 rules and compiling " + (format === "facturx-pdf" ? "ZUGFeRD PDF/A-3" : "XRechnung XML") + "...", false);

      try {
        var merged = mergeOverrides(activePayload);
        var useSampleFlag = activeIsSample && !merged.modified;

        var runHeaders = { "Content-Type": "application/json" };
        if (new URLSearchParams(location.search).get("internal") === "1") runHeaders["X-PiStack-Internal"] = "1";
        var mapRes = await fetch("/api/v1/map", {
          method: "POST",
          headers: runHeaders,
          body: JSON.stringify({
            input: merged.payload,
            profile: profile,
            isSample: useSampleFlag
          })
        });
        var mapData = await mapRes.json().catch(function () { return null; });
        if (!mapRes.ok || !mapData || !mapData.invoice) {
          showError((mapData && mapData.message) || "Could not map invoice to EN 16931 (HTTP " + mapRes.status + ").");
          return;
        }

        if (mapData.validation && !mapData.validation.valid) {
          renderValidationGaps(mapData.validation.errors);
          showError("Fill the missing EU seller or routing fields above, then try exporting again.");
          return;
        }

        var compileRes = await fetch("/api/v1/compile", {
          method: "POST",
          headers: runHeaders,
          body: JSON.stringify({
            invoice: mapData.invoice,
            profile: profile,
            format: format,
            isSample: useSampleFlag
          })
        });

        if (compileRes.status === 402) {
          showError("Your exports are used up. Choose the $19 pack below or request a Wise B2B invoice for Pro.");
          document.getElementById("pack19-checkout-link").focus();
          return;
        }
        if (!compileRes.ok) {
          var errData = await compileRes.json().catch(function () { return null; });
          if (errData && errData.validation && Array.isArray(errData.validation.errors)) {
            renderValidationGaps(errData.validation.errors);
          }
          showError((errData && errData.message) || "Compilation failed (HTTP " + compileRes.status + ").");
          return;
        }

        var blob = await compileRes.blob();
        var prefix = format === "facturx-pdf" ? "zugferd-" : "xrechnung-";
        triggerDownload(blob, prefix + activeLabel + "." + ext);
        showStatus("Downloaded " + prefix + activeLabel + "." + ext + " (EN 16931 verified).", true);
        statusBanner.scrollIntoView({ block: "center" });
      } catch (_) {
        showError("Network error while generating the e-invoice. Please try again.");
      } finally {
        setExportBusy(false);
      }
    }

    loadClockifyBtn.addEventListener("click", async function () {
      if (!authToken) {
        showError("Open this sidebar inside Clockify to load workspace invoices directly.");
        return;
      }
      clearMessages();
      loadClockifyBtn.disabled = true;
      showStatus("Loading invoices from Clockify workspace...", false);

      try {
        var res = await fetch("/api/v1/clockify/invoices", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ authToken: authToken })
        });
        var data = await res.json().catch(function () { return null; });
        if (!res.ok || !data || !data.ok) {
          showError((data && data.message) || "Failed to fetch Clockify invoices (HTTP " + res.status + ").");
          return;
        }

        tbody.textContent = "";
        var list = Array.isArray(data.invoices) ? data.invoices : [];
        if (!list.length) {
          listWrap.hidden = true;
          showStatus("No invoices found in this Clockify workspace yet. Try the German agency sample below.", false);
          return;
        }

        list.forEach(function (inv) {
          var tr = document.createElement("tr");
          var tdNum = document.createElement("td");
          tdNum.textContent = inv.invoiceNumber;
          var tdClient = document.createElement("td");
          tdClient.textContent = inv.clientName;
          var tdDate = document.createElement("td");
          tdDate.textContent = inv.issueDate;
          var tdAmt = document.createElement("td");
          tdAmt.className = "num";
          tdAmt.textContent = formatMoney(inv.totalAmount, inv.currency);
          var tdAct = document.createElement("td");
          var btn = document.createElement("button");
          btn.type = "button";
          btn.className = "btn btn-secondary";
          btn.textContent = "Select";
          btn.addEventListener("click", function () {
            tbody.querySelectorAll("tr").forEach(function (row) { row.classList.remove("selected-row"); });
            tr.classList.add("selected-row");
            selectInvoice(inv.mapperPayload, false, inv);
          });
          tdAct.appendChild(btn);
          tr.appendChild(tdNum);
          tr.appendChild(tdClient);
          tr.appendChild(tdDate);
          tr.appendChild(tdAmt);
          tr.appendChild(tdAct);
          tbody.appendChild(tr);
        });

        listWrap.hidden = false;
        showStatus("Loaded " + list.length + " Clockify invoice(s). Select one to export.", true);
      } catch (_) {
        showError("Could not reach ClearInvoice EU to load Clockify invoices.");
      } finally {
        loadClockifyBtn.disabled = false;
      }
    });

    sampleBtn.addEventListener("click", function () {
      selectInvoice(SAMPLE_INVOICE, true, {
        invoiceNumber: SAMPLE_INVOICE.invoiceNumber,
        clientName: SAMPLE_INVOICE.buyer.name,
        issueDate: SAMPLE_INVOICE.issueDate,
        currency: SAMPLE_INVOICE.currency
      });
    });

    function loadJsonText(rawText) {
      try {
        var parsed = JSON.parse(rawText);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          showError("Expected a JSON object representing a single invoice.");
          return;
        }
        selectInvoice(parsed, false, null);
      } catch (_) {
        showError("The provided text is not valid JSON.");
      }
    }

    parsePasteBtn.addEventListener("click", function () {
      var raw = pasteJson.value.trim();
      if (!raw) {
        showError("Paste an invoice JSON object first.");
        return;
      }
      loadJsonText(raw);
    });

    fileInput.addEventListener("change", function () {
      var file = fileInput.files && fileInput.files[0];
      if (!file) return;
      file.text().then(loadJsonText).catch(function () {
        showError("Could not read the selected file.");
      });
    });

    dropzone.addEventListener("dragover", function (ev) {
      ev.preventDefault();
      dropzone.classList.add("dragover");
    });
    dropzone.addEventListener("dragleave", function () {
      dropzone.classList.remove("dragover");
    });
    dropzone.addEventListener("drop", function (ev) {
      ev.preventDefault();
      dropzone.classList.remove("dragover");
      var file = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
      if (!file) return;
      file.text().then(loadJsonText).catch(function () {
        showError("Could not read the dropped file.");
      });
    });

    genXrechnungBtn.addEventListener("click", function () {
      runExport("XRECHNUNG", "ubl", "xml");
    });
    genZugferdBtn.addEventListener("click", function () {
      runExport("FACTUR-X", "facturx-pdf", "pdf");
    });
  })();
  </script>
</body>
</html>`;
}
