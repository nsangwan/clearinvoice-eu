import { privacyNotice, priceFeedbackForm, feedbackScript, feedbackStyles } from "./price-feedback";
import { specificationIds } from "../engine/model";
import { packages } from "../setup";
import { handoffFixes } from "./handoff";
import {
  SAMPLE_BROKEN_XRECHNUNG_XML,
  SAMPLE_SHOPIFY_B2B_ORDER_JSON,
  SAMPLE_STRIPE_INVOICE_JSON,
} from "../ai/samples";
import { CLEARINVOICE_CANONICAL_ORIGIN, GLAMA_CONNECTOR_URL, PISTACK_ORIGIN } from "../distribution";
import { escapeHtml } from "./html";

export function renderWorkbenchPage(origin: string, polarCheckoutUrl: string): string {
  const exportOffers = (context: "quota-exhausted-inline" | "post-run-result", includePriceFeedback = false) => `
    <div class="export-offers">
      <div data-plan="pack19">
        <a href="/checkout/pack19" data-checkout="pack19">Buy 25 exports · $19 one time</a>
        ${includePriceFeedback ? priceFeedbackForm : ""}
      </div>
      <div data-plan="starter">
        <a href="/checkout/starter" data-checkout="starter">Starter · 100 exports · $19/mo</a>
      </div>
      <div data-plan="pro">
        <a href="${escapeHtml(polarCheckoutUrl)}" data-checkout="pro" data-ops-context="${context}">Pro · 10,000 API or MCP exports · $49/mo</a>
      </div>
    </div>`;

  const prices = packages.map(p => "$" + p.usd);
  const localPreview = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(origin).hostname);
  const initialSamplesJson = JSON.stringify({
    stripe: SAMPLE_STRIPE_INVOICE_JSON,
    shopify: SAMPLE_SHOPIFY_B2B_ORDER_JSON,
    brokenXrechnungXml: SAMPLE_BROKEN_XRECHNUNG_XML,
  }).replace(/</g, "\\u003c");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>ClearInvoice EU | Check EN 16931 invoices and download XML or PDF/A-3</title>
  <meta name="description" content="Check invoice fields, VAT and totals for XRechnung, Peppol or Factur-X. Download verified XML or PDF/A-3 and compare one-time setup packages.">
  <link rel="canonical" href="${CLEARINVOICE_CANONICAL_ORIGIN}/">
  <link rel="alternate" hreflang="en" href="${CLEARINVOICE_CANONICAL_ORIGIN}/">
  <link rel="alternate" hreflang="de" href="${CLEARINVOICE_CANONICAL_ORIGIN}/de/e-rechnung-generator">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="ClearInvoice EU">
  <meta property="og:title" content="ClearInvoice EU | Check EN 16931 invoices and download XML or PDF/A-3">
  <meta property="og:description" content="Check fields, VAT and totals in Stripe, Shopify or ERP exports. Download XRechnung or Peppol XML or a Factur-X PDF/A-3.">
  <meta property="og:url" content="${CLEARINVOICE_CANONICAL_ORIGIN}/">
  <style>
    :root {
      --bg: #f6f4ed;
      --surface: #ffffff;
      --surface-alt: #fbfaf6;
      --surface-muted: #efeae0;
      --ink: #131a24;
      --ink-secondary: #2e3846;
      --muted: #4b5563;
      --border: #d8d1c2;
      --border-strong: #b7ae9b;
      --accent: #0f2942;
      --accent-hover: #091b2d;
      --accent-soft: #e7eef5;
      --brass: #8a6518;
      --brass-bg: #faf2df;
      --ok: #165b33;
      --ok-bg: #eaf5ee;
      --ok-border: #96cfa9;
      --err: #b42318;
      --err-bg: #fef2f2;
      --err-border: #f2b8b3;
      --warn: #8a6518;
      --warn-bg: #faf2df;
      --warn-border: #dec792;
      --code-bg: #091b2d;
      --code-ink: #f6f4ed;
      --serif: "Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--ink);
      line-height: 1.55;
      -webkit-font-smoothing: antialiased;
    }
    .visually-hidden {
      position: absolute !important;
      clip-path: inset(50%) !important;
      overflow: hidden !important;
      inline-size: 1px !important;
      block-size: 1px !important;
      margin: -1px !important;
      padding: 0 !important;
      border: 0 !important;
      white-space: nowrap !important;
    }
    /* Top Prussian-Navy Statutory Header */
    .topbar {
      background: var(--accent);
      border-block-end: 3px solid var(--brass);
      padding: 0.7rem 1.5rem;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.85rem;
      color: #f6f4ed;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      text-decoration: none;
      color: #ffffff;
    }
    .brand-copy { display: flex; flex-direction: column; gap: 1px; }
    .brand-title { font-family: var(--serif); font-weight: 700; font-size: 1.2rem; display: block; line-height: 1.15; color: #ffffff; }
    .brand-sub { font-family: var(--mono); font-size: 0.67rem; letter-spacing: 0.05em; text-transform: uppercase; color: #d6c59e; }
    .topbar-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem;
    }
    .quota { font-family: var(--mono); font-size:.78rem; color:var(--muted); font-variant-numeric:tabular-nums; }
    #open-api-modal-btn { font-family:inherit; background:rgba(255,255,255,0.09); border:1px solid rgba(214,197,158,0.45); cursor:pointer; color:#ffffff; }
    @media (width < 680px) {
      .topbar { gap:.25rem; padding:.65rem 1rem; }
      .topbar-actions { gap:0.2rem; }
      .topbar-actions .nav-btn { padding-inline:.45rem; }
      .brand-sub { display: none; }
    }
    .nav-btn {
      text-decoration: none;
      font-size: 0.83rem;
      font-weight: 600;
      color: #e6e2d6;
      padding: 0.45rem 0.75rem;
      border-radius: 0.3rem;
      min-block-size: 40px;
      display: inline-flex;
      align-items: center;
    }
    .nav-btn:hover { background: rgba(255,255,255,0.14); color: #ffffff; }
    /* Actionable descriptive buttons */
    .btn {
      appearance: none;
      border: 1px solid var(--border-strong);
      background: var(--surface-alt);
      color: var(--ink);
      border-radius: 0.35rem;
      padding: 0.6rem 0.85rem;
      font: inherit;
      cursor: pointer;
      text-align: start;
      min-block-size: 48px;
      transition: background 0.14s ease, border-color 0.14s ease;
      display: inline-flex;
      flex-direction: column;
      justify-content: center;
      gap: 0.12rem;
    }
    .btn:hover:not(:disabled) {
      border-color: var(--accent);
      background: var(--surface-muted);
    }
    .btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .btn:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible, a:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    .btn-title { font-weight: 700; font-size: 0.85rem; line-height: 1.25; }
    .btn-desc { font-size: 0.74rem; color: var(--muted); font-weight: 400; line-height: 1.3; }
    .btn-primary {
      background: var(--accent);
      border-color: var(--accent);
      color: #ffffff;
    }
    .btn-primary .btn-desc { color: #d6e2f0; }
    .btn-primary:hover:not(:disabled) {
      background: var(--accent-hover);
      border-color: var(--accent-hover);
    }
    .btn-dark {
      background: var(--ink);
      border-color: var(--ink);
      color: #ffffff;
    }
    .btn-dark .btn-desc { color: #cbd5e1; }
    .btn-dark:hover:not(:disabled) {
      background: var(--accent);
      border-color: var(--accent);
    }

    .workbench {
      max-inline-size: 73rem;
      margin: 0 auto;
      padding: 1.75rem 1.25rem;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 1.25rem;
    }
    .pane {
      min-width: 0;
      overflow-wrap: anywhere;
      background: var(--surface);
      border: 1px solid var(--border);
      border-block-start: 4px solid var(--accent);
      border-radius: 0.45rem;
      padding: 1.5rem;
      box-shadow: 0 2px 6px rgba(15, 41, 66, 0.05);
    }
    .hero-dossier-grid {
      display: grid;
      grid-template-columns: minmax(0, 1.08fr) minmax(0, 0.94fr);
      gap: 1.6rem;
      align-items: start;
    }
    @media (width < 940px) {
      .hero-dossier-grid { grid-template-columns: 1fr; }
    }
    .eyebrow {
      font-family: var(--mono);
      font-size: 0.72rem;
      font-weight: 700;
      letter-spacing: 0.07em;
      text-transform: uppercase;
      color: var(--brass);
      margin: 0 0 0.45rem;
    }
    .pane-header {
      margin-block-end: 1rem;
      padding-block-end: 0.85rem;
      border-block-end: 1px solid var(--border);
    }
    .pane-header h1, .pane-header h2 {
      font-family: var(--serif);
      margin: 0 0 0.45rem;
      line-height: 1.16;
      letter-spacing: -0.02em;
      color: var(--ink);
    }
    #input-pane-heading { font-size: clamp(1.65rem, 2.7vw, 2.15rem); }
    #output-pane-heading { font-size: 1.35rem; scroll-margin-block-start: 1rem; }
    .pane-header p {
      margin: 0;
      font-size: 0.93rem;
      line-height: 1.55;
      color: var(--muted);
    }
    .steps { display:flex; justify-content:space-between; gap:.5rem; padding:0; margin:0.9rem 0 0; list-style:none; }
    .steps li { display:flex; align-items:center; gap:.4rem; font-family:var(--mono); font-size:.76rem; text-transform:uppercase; letter-spacing:0.04em; font-weight:700; color:var(--ink-secondary); }
    .steps b { background:var(--accent); color:#ffffff; border-radius:50%; padding:.12rem .5rem; font-size:0.72rem; }
    @media (width < 520px) {
      .steps li { flex:1; flex-direction:column; text-align:center; font-size:.7rem; }
    }
    .workbench summary { cursor:pointer; color:var(--accent); font-weight:600; padding:.55rem 0; }
    .workbench details:not(.price-feedback) { margin-block:.4rem; }
    .workbench .quota { display:block; margin:.45rem 0; }
    .workbench .upload-action {
      inline-size: 100%;
      flex-direction: row;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      text-align: start;
      border: 1.5px dashed var(--border-strong);
      border-inline-start: 4px solid var(--brass);
      background: var(--surface-alt);
      padding: 0.85rem 1rem;
      color: var(--ink);
      gap: 0.65rem;
      font-weight: 700;
    }
    .workbench .upload-action:is(:hover,.dropzone-active) { background: var(--accent-soft); border-color: var(--accent); }
    .upload-copy { display: flex; flex-direction: column; gap: 2px; flex: 1 1 200px; }
    .upload-action strong { padding:.48rem .9rem; border-radius:.3rem; background:var(--accent); color:#ffffff; font-size:0.83rem; white-space:nowrap; }
    .upload-action small { font-weight:400; color:var(--muted); font-size:0.76rem; }
    #file-upload-input:focus-visible + .upload-action {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    #sample-heading { margin: 0.85rem 0 0.45rem; font-family: var(--mono); font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--brass); font-weight: 700; }
    /* Statutory Schematron Rejection Specimen */
    .specimen {
      background: var(--surface-alt);
      border: 1px solid var(--border-strong);
      border-radius: 0.4rem;
      overflow: hidden;
      box-shadow: 0 4px 14px rgba(15, 41, 66, 0.07);
    }
    .specimen-bar {
      background: var(--accent);
      color: #f6f4ed;
      padding: 0.55rem 0.85rem;
      border-block-end: 2px solid var(--brass);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      flex-wrap: wrap;
      font-family: var(--mono);
      font-size: 0.68rem;
      font-weight: 700;
      letter-spacing: 0.05em;
    }
    .specimen-stamp {
      background: var(--err);
      color: #ffffff;
      padding: 0.12rem 0.45rem;
      border-radius: 3px;
    }
    .specimen-rows {
      padding: 0.75rem;
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
    }
    .spec-item {
      padding: 0.55rem 0.7rem;
      border-radius: 4px;
      border: 1px solid var(--err-border);
      border-inline-start: 3px solid var(--err);
      background: var(--err-bg);
    }
    .spec-item-brass {
      border-color: var(--warn-border);
      border-inline-start-color: var(--brass);
      background: var(--brass-bg);
    }
    .spec-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      flex-wrap: wrap;
      margin-block-end: 0.2rem;
    }
    .spec-rule {
      font-family: var(--mono);
      font-size: 0.74rem;
      font-weight: 700;
      color: var(--ink);
    }
    .spec-badge {
      font-family: var(--mono);
      font-size: 0.65rem;
      font-weight: 700;
      letter-spacing: 0.04em;
      padding: 0.1rem 0.4rem;
      border-radius: 3px;
      background: #fde2e0;
      color: var(--err);
    }
    .spec-item-brass .spec-badge {
      background: #f3e3bc;
      color: #6f4f10;
    }
    .spec-item p {
      margin: 0;
      font-size: 0.76rem;
      line-height: 1.42;
      color: var(--ink-secondary);
    }
    .spec-item code {
      font-family: var(--mono);
      font-size: 0.92em;
    }
    .specimen-foot {
      background: var(--surface-muted);
      border-block-start: 1px solid var(--border);
      padding: 0.48rem 0.85rem;
      display: flex;
      justify-content: space-between;
      gap: 0.5rem;
      flex-wrap: wrap;
      font-family: var(--mono);
      font-size: 0.69rem;
      color: var(--muted);
    }

    .sample-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 0.6rem;
      margin-block-end: 1rem;
    }
    @media (width < 680px) {
      .sample-grid { grid-template-columns: 1fr; }
    }

    /* Profile Radio Group (2-5 options -> visible radio buttons per Modern Web Guidance) */
    fieldset.profile-group {
      border: 1px solid var(--border);
      border-radius: 0.6rem;
      padding: 0.75rem 0.9rem;
      margin: 0 0 1rem;
      background: var(--surface-alt);
    }
    fieldset.profile-group legend {
      font-weight: 700;
      font-size: 0.83rem;
      padding: 0 0.35rem;
      color: var(--ink);
    }
    .profile-options {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 0.5rem;
      margin-block-start: 0.35rem;
    }
    @media (width < 560px) {
      .profile-options { grid-template-columns: 1fr; }
    }
    .radio-card {
      display: flex;
      align-items: flex-start;
      gap: 0.5rem;
      padding: 0.5rem 0.65rem;
      border: 1px solid var(--border);
      border-radius: 0.45rem;
      background: var(--surface);
      min-block-size: 48px;
    }
    .radio-card input[type="radio"] {
      accent-color: var(--accent);
      margin-block-start: 0.22rem;
      inline-size: 1.05rem;
      block-size: 1.05rem;
      flex: none;
    }
    .radio-card label {
      cursor: pointer;
      font-size: 0.8rem;
      line-height: 1.3;
    }
    .radio-card label strong { display: block; color: var(--ink); }
    .radio-card label span { color: var(--muted); font-size: 0.73rem; }

    /* Form Controls */
    .field {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      margin-block-end: 0.9rem;
    }
    .field label {
      font-weight: 700;
      font-size: 0.82rem;
      color: var(--ink);
    }
    .hint {
      font-size: 0.76rem;
      color: var(--muted);
    }
    input[type="text"], input[type="email"], input[type="date"], input[type="number"], textarea, select {
      font: inherit;
      font-size: max(1rem, 0.92rem);
      padding: 0.62rem 0.75rem;
      border: 1px solid #767676;
      border-radius: 0.45rem;
      background: var(--surface);
      color: var(--ink);
      min-block-size: 48px;
      inline-size: 100%;
    }
    textarea.code-input {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 0.82rem;
      line-height: 1.45;
      min-block-size: 6rem;
      resize: vertical;
    }
    :is(:user-invalid, .user-invalid-fallback) {
      border-color: var(--err);
      background-color: var(--err-bg);
    }
    .dropzone-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      margin-block-end: 0.35rem;
    }
    .dropzone-active {
      outline: 3px dashed var(--accent);
      background: var(--accent-soft);
    }

    /* Steering Bar */
    .steering-box {
      margin-block-start: 1.15rem;
      padding: 1rem;
      border-radius: 0.65rem;
      background: var(--accent-soft);
      border: 1px solid #bfd4fe;
    }
    .preset-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 0.45rem;
      margin-block: 0.5rem 0.75rem;
    }
    .btn[hidden], .chip-btn[hidden] { display: none; }
    .chip-btn, .jump-field-btn {
      appearance: none;
      background: var(--surface);
      border: 1px solid #93b4f8;
      color: #103f91;
      border-radius: 0.45rem;
      padding: 0.45rem 0.65rem;
      font-size: 0.76rem;
      font-weight: 600;
      cursor: pointer;
      min-block-size: 44px;
      text-align: start;
    }
    .jump-field-btn { margin-block-start: 0.5rem; }
    .field-highlight { box-shadow: 0 0 0 5px #fbbf24; }
    .chip-btn:hover, .jump-field-btn:hover { background: #dbe8ff; }

    #billing {
      background: var(--surface);
      padding: .65rem 1.25rem;
      border-bottom: 1px solid var(--border);
    }
    #billing summary { cursor: pointer; color: var(--muted); font-size:.875rem; }
    #billing p { margin: .5rem 0; }
    #license-form { display: flex; flex-wrap: wrap; gap: .65rem; align-items: center; }
    #license-key {
      flex: 1 1 16rem; min-width: 0; max-width: 30rem; padding: .75rem;
      font: inherit; border: 1px solid var(--border-strong); border-radius: .55rem;
    }
    #license-status:empty { display: none; }
    .result-offer {
      font-size:.92rem; line-height:1.5; overflow-wrap:anywhere;
      padding-block-end:1rem; margin-block-end:1rem;
      border-block-end:1px solid var(--border);
      font-variant-numeric:tabular-nums;
    }
    .result-offer p { margin:.25rem 0; color:var(--ink-secondary); max-width:70ch; }
    .result-offer a, .pane-header a { color:var(--accent); font-weight:600; text-underline-offset:3px; }
    .result-offer a:hover, .pane-header a:hover { color:var(--accent-hover); }
    .offer-links { display:flex; flex-wrap:wrap; gap:.4rem 1rem; }
    .export-offers { display:grid; gap:.65rem; width:100%; margin-top:.75rem; }
    .export-offers a { display:block; }
    .export-offers [data-plan=pack19] a { padding:.65rem .85rem; background:var(--accent); color:white; border-radius:.5rem; text-decoration:none; }
    .export-offers [data-plan=pack19] a:hover { background:var(--accent-hover); }
    #action-error-banner strong { color:var(--err); }
    #action-error-cta:not([hidden]) { display:flex; flex-wrap:wrap; gap:.75rem; align-items:center; }
    .pane-header .compact-setup { margin-top:.65rem; font-variant-numeric:tabular-nums; }
    @media (width >= 1060px) { .compact-setup { display:none; } }
    @media (width < 680px) {
      .workbench { padding:.75rem; }
      .pane { padding:1rem; }
    }

    /* Live Verification Badge */
    .verification-banner {
      border-radius: 0.65rem;
      padding: 0.95rem 1.1rem;
      margin-block-end: 1rem;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      font-variant-numeric: tabular-nums;
    }
    .verification-banner.is-valid {
      background: var(--ok-bg);
      border: 1px solid var(--ok-border);
      color: var(--ok);
    }
    .verification-banner.is-invalid {
      background: var(--err-bg);
      border: 1px solid var(--err-border);
      color: var(--err);
    }
    .badge-headline {
      font-weight: 800;
      font-size: 1rem;
      display: block;
    }
    .badge-sub {
      font-size: 0.8rem;
      color: var(--ink-secondary);
      display: block;
    }

    /* Rule Error & Gap Cards */
    .rule-list {
      display: flex;
      flex-direction: column;
      gap: 0.6rem;
      margin-block-end: 1rem;
    }
    .rule-card {
      border: 1px solid var(--err-border);
      background: var(--surface);
      overflow-wrap: anywhere;
      border-radius: 0.5rem;
      padding: 0.75rem 0.9rem;
      font-size: 0.82rem;
    }
    .rule-card { font-variant-numeric:tabular-nums; }
    .rule-card.is-warning {
      border-color: var(--warn-border);
      background: var(--warn-bg);
    }
    .rule-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 0.45rem;
      align-items: center;
      margin-block-end: 0.25rem;
      font-variant-numeric: tabular-nums;
    }
    .rule-tag {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-weight: 700;
      font-size: 0.75rem;
      padding: 0.1rem 0.4rem;
      border-radius: 0.25rem;
      background: var(--err-bg);
      color: var(--err);
    }
    .rule-card.is-warning .rule-tag {
      background: #fef0c7;
      color: var(--warn);
    }
    .rule-fix {
      margin-block-start: 0.3rem;
      color: #1d2939;
      font-weight: 600;
    }

    /* Accessible Tabs (Modern Web Guidance 'tabs') */
    .tablist {
      display: flex;
      flex-wrap: wrap;
      border-block-end: 1px solid var(--border);
      margin-block-end: 1rem;
      gap: 0.25rem;
    }
    [role="tab"] {
      flex: 1 1 5rem;
      text-wrap: balance;
      position: relative;
      appearance: none;
      background: transparent;
      border: 0;
      padding: 0.5rem 0.25rem;
      font: inherit;
      font-size: 0.84rem;
      font-weight: 600;
      color: var(--muted);
      cursor: pointer;
      min-block-size: 48px;
    }
    [role="tab"]:hover { color: var(--ink); }
    [role="tab"][aria-selected="true"] {
      color: var(--accent);
    }
    [role="tab"][aria-selected="true"]::after {
      content: "";
      position: absolute;
      inset: auto 0 0;
      border-block-end: 3px solid var(--accent);
    }
    .tabpanel-inner {
      padding-block: 0.25rem;
    }

    /* Editor Grid */
    .editor-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 0.75rem;
    }
    @media (width < 640px) {
      .editor-grid { grid-template-columns: 1fr; }
    }
    .term {
      color: var(--muted);
      font-size: 0.72rem;
      font-weight: 400;
      white-space: nowrap;
    }
    .section-label {
      font-size: 0.95rem;
      font-weight: 700;
      color: var(--accent);
      margin: 0.9rem 0 0.5rem;
      border-block-end: 1px solid var(--border);
      padding-block-end: 0.25rem;
    }

    /* Responsive Data Table (Modern Web Guidance 'responsive-table' with @container) */
    #field-editor-form { container-type: inline-size; }
    .table-wrapper {
      overflow: auto;
      max-inline-size: 100%;
      max-block-size: min(420px, 75vh);
      border: 1px solid var(--border);
      border-radius: 0.5rem;
      margin-block-end: 0.9rem;
    }
    table.data-table {
      inline-size: 100%;
      table-layout: fixed;
      border-collapse: separate;
      border-spacing: 0;
      font-size: 0.82rem;
      font-variant-numeric: tabular-nums;
    }
    table.data-table caption {
      caption-side: top;
      color: var(--muted);
      text-align: start;
      padding: 0.6rem 0.85rem;
      font-weight: 400;
      background: var(--surface-alt);
      border-block-end: 1px solid var(--border);
    }
    table.data-table thead {
      position: sticky;
      inset-block-start: 0;
      z-index: 1;
    }
    table.data-table thead th:first-child { width: 3rem; }
    table.data-table thead th:nth-child(3),
    table.data-table thead th:nth-child(4),
    table.data-table thead th:nth-child(6) { width: 4.5rem; }
    table.data-table thead th:nth-child(5),
    table.data-table thead th:nth-child(7) { width: 5.75rem; }
    table.data-table .term { display: block; }
    table.data-table thead th {
      background: #f1f5f9;
      padding: 0.6rem 0.35rem;
      text-align: start;
      font-weight: 700;
      border-block-end: 1px solid var(--border);
    }
    table.data-table tbody th,
    table.data-table tbody td {
      padding: 0.55rem 0.35rem;
      border-block-end: 1px solid #eaecf0;
      background: var(--surface);
      vertical-align: middle;
      overflow-wrap: anywhere;
    }
    table.data-table tbody th {
      position: sticky;
      inset-inline-start: 0;
      font-weight: 700;
    }
    table.data-table .cell-input {
      display: block;
      width: 100%;
      box-sizing: border-box;
      min-block-size: 38px;
      padding: 0.3rem 0.4rem;
      font-size: 0.84rem;
      font-variant-numeric: tabular-nums;
    }
    table.data-table textarea {
      field-sizing: content;
      resize: vertical;
    }
    @container (width < 43rem) {
      .table-wrapper {
        overflow-x: visible;
        overflow-y: visible;
        max-block-size: none;
        max-height: none;
      }
      table.data-table caption {
        display: block;
        inline-size: 100%;
        width: 100%;
        text-align: left;
        margin-bottom: 10px;
      }
      table.data-table .cell-input {
        min-block-size: 44px;
        font-size: 1rem;
      }
      table.data-table, table.data-table thead, table.data-table tbody, table.data-table tr, table.data-table th, table.data-table td {
        display: block;
      }
      table.data-table thead { display: none; }
      table.data-table tr {
        margin: 0.65rem;
        border: 1px solid var(--border);
        border-radius: 0.45rem;
      }
      table.data-table tbody th {
        position: static;
        background: #f1f5f9;
      }
      table.data-table tbody th::before { content: "Line "; }
      table.data-table tbody td { padding: 0.5rem 0.75rem; }
      table.data-table td::before {
        content: attr(data-label);
        display: block;
        margin-bottom: 0.25rem;
        font-weight: 600;
      }
    }

    /* Totals Card & Compiler Download Grid */
    .totals-box {
      background: var(--surface-alt);
      border: 1px solid var(--border);
      border-radius: 0.6rem;
      padding: 0.85rem 1rem;
      margin-block-end: 1rem;
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 0.75rem;
      font-variant-numeric: tabular-nums;
    }
    @media (width < 680px) {
      .totals-box { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    .totals-box:has(#line-net-summary[hidden]) { grid-template-columns: repeat(auto-fit, minmax(min(7rem,100%), 1fr)); }
    .tot-metric { overflow-wrap:anywhere; }
    .tot-metric span { display: block; font-size: 0.73rem; color: var(--muted); }
    .tot-metric strong { font-size: 1.02rem; color: var(--ink); }

    #checkout-success {
      margin: 0.6rem 0;
      padding: 0.7rem 0.9rem;
      border-radius: 0.5rem;
      border: 1px solid #a6f4c5;
      background: var(--ok-bg);
      color: var(--ok);
      font-size: 0.88rem;
    }
    #wise-invoice-box {
      margin-block-start: 0.75rem;
      padding-block-start: 0.65rem;
      border-block-start: 1px solid var(--border);
    }
    #wise-invoice-box summary {
      cursor: pointer;
      font-weight: 600;
      font-size: 0.86rem;
      color: var(--accent);
    }
    .wise-form-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 0.6rem;
      margin-block-start: 0.65rem;
    }
    @media (width < 560px) {
      .wise-form-grid { grid-template-columns: 1fr; }
    }
    .wise-form-grid .wide { grid-column: 1 / -1; }
    .wise-form-grid label {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      font-size: 0.8rem;
      font-weight: 600;
      color: var(--ink);
    }
    .wise-form-grid input,
    .wise-form-grid select,
    .wise-form-grid textarea {
      width: 100%;
      box-sizing: border-box;
      border: 1px solid var(--border);
      border-radius: 0.45rem;
      padding: 0.45rem 0.6rem;
      font: inherit;
      font-size: 0.86rem;
      background: var(--surface);
      color: var(--ink);
    }
    #wise-lead-status {
      margin: 0.5rem 0 0;
      font-size: 0.83rem;
      font-weight: 600;
    }
    #wise-lead-status:empty { display: none; }

    .download-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 0.65rem;
      margin-block-top: 1rem;
    }
    @media (width < 720px) {
      .download-grid { grid-template-columns: 1fr; }
    }

    pre.xml-preview {
      background: var(--code-bg);
      color: var(--code-ink);
      padding: 0.9rem 1rem;
      border-radius: 0.5rem;
      overflow-x: auto;
      max-block-size: 22rem;
      font-size: 0.78rem;
      line-height: 1.45;
      margin: 0.5rem 0 1rem;
    }

    /* Native Modal Dialog (Modern Web Guidance 'dialog' & 'light-dismiss-a-dialog') */
    dialog {
      border: 1px solid var(--border);
      border-radius: 0.8rem;
      padding: 0;
      max-inline-size: min(42rem, 94vw);
      inline-size: 100%;
      color: var(--ink);
      box-shadow: 0 20px 45px rgba(11, 25, 44, 0.25);
    }
    dialog:modal {
      overscroll-behavior: contain;
    }
    dialog::backdrop {
      background-color: rgba(11, 25, 44, 0.55);
      backdrop-filter: blur(2px);
      overflow: hidden;
      overscroll-behavior: contain;
    }
    .dialog-body {
      padding: 1.5rem;
    }
    .dialog-body h1 {
      margin: 0 0 0.4rem;
      font-size: 1.3rem;
    }
    .dialog-footer {
      padding: 0.9rem 1.5rem;
      background: var(--surface-alt);
      border-block-start: 1px solid var(--border);
      display: flex;
      justify-content: flex-end;
      gap: 0.6rem;
    }
    footer.site-footer {
      text-align: center;
      padding: 1.5rem 1rem;
      background: var(--surface);
      border-block-start: 1px solid var(--border);
      font-size: 0.82rem;
      color: var(--muted);
    }
    footer.site-footer a { display: inline-block; color: var(--accent); text-decoration: none; font-weight: 600; margin: 0 0.45rem; }
    /* Streaming Invoice Repair Assistant */
    .ci-chat-shell { margin-block: 1rem; border: 1px solid var(--border-strong); border-radius: 0.55rem; background: var(--surface-alt); overflow: hidden; }
    .ci-chat-header { background: var(--accent); color: #f6f4ed; padding: 0.65rem 0.95rem; display: flex; align-items: center; justify-content: space-between; gap: 0.65rem; flex-wrap: wrap; border-block-end: 2px solid var(--brass); }
    .ci-chat-title { display: block; font-size: 0.95rem; color: #fff; }
    .ci-chat-sub { display: block; font-size: 0.74rem; color: #d6e2f0; }
    .ci-chat-clear-btn { appearance: none; background: rgba(255,255,255,0.12); color: #fff; border: 1px solid rgba(255,255,255,0.3); border-radius: 0.35rem; padding: 0.35rem 0.65rem; font-size: 0.76rem; font-weight: 600; cursor: pointer; min-block-size: 36px; }
    .ci-chat-clear-btn:hover { background: rgba(255,255,255,0.22); }
    .ci-chat-messages { max-block-size: 20rem; overflow-y: auto; padding: 0.85rem; display: flex; flex-direction: column; gap: 0.65rem; }
    .ci-chat-empty { font-size: 0.84rem; color: var(--muted); padding: 0.5rem 0.25rem; }
    .ci-chat-msg { display: flex; flex-direction: column; gap: 0.2rem; }
    .ci-chat-msg-user { align-items: flex-end; }
    .ci-chat-role { font-size: 0.7rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
    .ci-chat-bubble { max-inline-size: 90%; padding: 0.65rem 0.85rem; border-radius: 0.5rem; font-size: 0.86rem; line-height: 1.48; background: var(--surface); border: 1px solid var(--border); }
    .ci-chat-msg-user .ci-chat-bubble { background: var(--accent-soft); border-color: #bfd4fe; }
    .ci-chat-p { margin: 0 0 0.4rem; }
    .ci-chat-p:last-child { margin-block-end: 0; }
    .ci-chat-list { margin: 0.25rem 0 0.4rem 1.2rem; padding: 0; }
    .ci-chat-bubble code { font-family: var(--mono); font-size: 0.84em; background: var(--surface-muted); padding: 0.05rem 0.3rem; border-radius: 3px; }
    .ci-tool-card { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; padding: 0.4rem 0.6rem; margin-block: 0.3rem; border-radius: 0.35rem; background: var(--surface-muted); border: 1px solid var(--border); font-size: 0.78rem; }
    .ci-tool-name { font-weight: 600; color: var(--ink); }
    .ci-tool-badge { font-family: var(--mono); font-size: 0.68rem; font-weight: 700; padding: 0.12rem 0.42rem; border-radius: 3px; background: var(--accent-soft); color: var(--accent); }
    .ci-chat-thinking { display: flex; align-items: center; gap: 0.35rem; font-size: 0.8rem; color: var(--muted); padding: 0.3rem 0.2rem; }
    .ci-dot { inline-size: 6px; block-size: 6px; border-radius: 50%; background: var(--accent); animation: ciPulse 1.1s infinite ease-in-out; }
    .ci-dot:nth-child(2) { animation-delay: 0.18s; }
    .ci-dot:nth-child(3) { animation-delay: 0.36s; }
    @keyframes ciPulse { 0%, 80%, 100% { opacity: 0.25; } 40% { opacity: 1; } }
    .ci-pending-stack { padding: 0 0.85rem 0.75rem; display: flex; flex-direction: column; gap: 0.55rem; }
    .ci-pending-card { background: var(--warn-bg); border: 1px solid var(--warn-border); border-radius: 0.45rem; padding: 0.75rem; font-size: 0.82rem; }
    .ci-pending-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; margin-block-end: 0.45rem; flex-wrap: wrap; }
    .ci-diff-table { inline-size: 100%; border-collapse: collapse; margin-block-end: 0.6rem; font-size: 0.78rem; background: var(--surface); }
    .ci-diff-table th, .ci-diff-table td { border: 1px solid var(--border); padding: 0.3rem 0.45rem; text-align: start; overflow-wrap: anywhere; }
    .ci-pending-actions { display: flex; gap: 0.5rem; flex-wrap: wrap; }
    .ci-pending-actions .btn { min-block-size: 38px; padding: 0.35rem 0.75rem; }
    .ci-chat-notice { margin: 0 0.85rem 0.5rem; font-size: 0.8rem; font-weight: 600; color: var(--ok); }
    .ci-chat-chips { padding: 0 0.85rem 0.55rem; display: flex; flex-wrap: wrap; gap: 0.4rem; }
    .ci-chat-form { display: flex; gap: 0.5rem; padding: 0.65rem 0.85rem; background: var(--surface); border-block-start: 1px solid var(--border); }
    .ci-chat-input { flex: 1 1 auto; min-inline-size: 0; min-block-size: 44px; }
    .ci-chat-send { flex: none; min-block-size: 44px; padding: 0.45rem 1rem; align-items: center; }
    .batch-bar { margin-block-end: 1rem; padding: 0.8rem 0.95rem; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--surface-alt); }
    .batch-list { display: flex; flex-wrap: wrap; gap: 0.45rem; margin-block-start: 0.5rem; }
    .batch-totals { font-family: var(--mono); font-size: 0.78rem; color: var(--muted); margin-block-start: 0.45rem; }
    .report-grid { display: flex; flex-wrap: wrap; gap: 0.55rem; margin-block-start: 0.75rem; }
    ${feedbackStyles}
  </style>
</head>
<body>
  <div id="live-announcer" aria-live="polite" class="visually-hidden"></div>

  <header class="topbar">
    <a class="brand" href="/"><img src="/icon.svg" width="32" height="32" alt=""><span class="brand-copy"><span class="brand-title">ClearInvoice EU</span><span class="brand-sub">CEN EN 16931 · KoSIT XRechnung 3.0 · Factur-X PDF/A-3</span></span></a>
    <nav class="topbar-actions" aria-label="Main">
      <a class="nav-btn" href="/setup">Setup packages</a>
      <a class="nav-btn" href="/pricing">Pricing</a>
      <a class="nav-btn" href="/docs">Docs</a>
      <button type="button" id="open-api-modal-btn" class="nav-btn">API key</button>
    </nav>
  </header>

  <main class="workbench">
    <section class="pane" aria-labelledby="input-pane-heading">
      <div class="hero-dossier-grid">
        <div>
          <div class="pane-header">
            <p class="eyebrow">41 EN 16931 &amp; National Schematron Rules · ZRE · Chorus Pro · Peppol</p>
            <h1 id="input-pane-heading">Catch Schematron rejections before ZRE, Chorus Pro, or Peppol bounces your invoice.</h1>
            <p>A 4-cent VAT rounding drift, a mistyped SEPA IBAN digit, or an omitted seller contact phone triggers an automated portal rejection under Germany’s Jan 1, 2027 and France’s Sept 2026 B2B mandates. Check any XML, Factur-X PDF, JSON, or CSV free before sending.</p>
            <ol class="steps" aria-label="How it works">
              <li><b>1</b> Upload invoice</li>
              <li><b>2</b> Review &amp; fix</li>
              <li><b>3</b> Export XML / PDF</li>
            </ol>
          </div>

          <form id="mapper-form" action="/api/v1/map" method="POST" aria-labelledby="input-pane-heading">
            <input type="file" id="file-upload-input" name="payload_file" accept=".pdf,.json,.xml,.csv,.txt" class="visually-hidden">
            <label for="file-upload-input" class="btn upload-action">
              <span class="upload-copy">
                <span id="file-name">Drop your invoice here</span>
                <small>XML, JSON, CSV or PDF/A-3 with embedded invoice XML (up to 5 MB)</small>
              </span>
              <strong>Choose file</strong>
            </label>
            <span id="quota-indicator" class="quota" role="status">Unlimited free checks and previews · 3 free lifetime exports</span>
            <p id="checkout-success" role="status" hidden>Back from checkout. Your export balance updates after payment. <a href="/">Refresh balance</a></p>
            <span class="quota"><a href="/pricing">25 exports for $19 once · Starter from $19/mo</a></span>
            <p id="sample-heading">Sample downloads are free</p>
            <div class="sample-grid" role="group" aria-labelledby="sample-heading">
              <button type="button" class="btn" id="sample-broken-xml-btn">
                <span class="btn-title">Try a sample invoice</span>
                <span class="btn-desc">Find a €0.04 VAT error in an XRechnung</span>
              </button>
              <button type="button" class="btn" id="sample-stripe-btn">
                <span class="btn-title">Stripe invoice</span>
                <span class="btn-desc">Services billed by the hour</span>
              </button>
              <button type="button" class="btn" id="sample-shopify-btn">
                <span class="btn-title">Shopify order</span>
                <span class="btn-desc">Cross-border sale with shipping</span>
              </button>
            </div>
        <details id="advanced">
          <summary>Advanced JSON / Manual fields</summary>
        <div class="field">
          <div class="dropzone-bar">
            <label for="raw-payload-input">Paste invoice text, XML or JSON</label>
            <button type="button" class="chip-btn" id="clear-sample-btn" hidden>Clear sample</button>
          </div>
          <span id="raw-payload-hint" class="hint">${privacyNotice}</span>
          <textarea
            id="raw-payload-input"
            name="raw_payload"
            class="code-input"
            required
            spellcheck="false"
            autocorrect="off"
            autocapitalize="none"
            aria-describedby="raw-payload-hint"
          ></textarea>
        </div>

        <fieldset class="profile-group">
          <legend>Invoice format</legend>
          <div class="profile-options">
            <div class="radio-card">
              <input type="radio" id="prof-facturx" name="profile" value="FACTUR-X" checked>
              <label for="prof-facturx">
                <strong>France Factur-X 1.0.07</strong>
                <span>Checks EN 16931 + SIREN/SIRET for PDF/A-3 &amp; Chorus Pro</span>
              </label>
            </div>
            <div class="radio-card">
              <input type="radio" id="prof-xrechnung" name="profile" value="XRECHNUNG">
              <label for="prof-xrechnung">
                <strong>Germany XRechnung 3.0</strong>
                <span>Checks seller contact details and Leitweg-ID</span>
              </label>
            </div>
            <div class="radio-card">
              <input type="radio" id="prof-peppol" name="profile" value="PEPPOL-BIS-3">
              <label for="prof-peppol">
                <strong>Peppol BIS Billing 3.0</strong>
                <span>Checks buyer references and electronic addresses</span>
              </label>
            </div>
            <div class="radio-card">
              <input type="radio" id="prof-en16931" name="profile" value="EN16931">
              <label for="prof-en16931">
                <strong>Core CEN EN 16931-1</strong>
                <span>Checks required fields, VAT and totals</span>
              </label>
            </div>
          </div>
        </fieldset>

        <button type="submit" id="run-map-btn" class="btn btn-primary" style="inline-size:100%;">
          <span class="btn-title">Check invoice against EN 16931</span>
          <span class="btn-desc">Standardize units and codes, then check VAT and totals.</span>
        </button>
        </details>
      </form>
        </div>

        <aside class="specimen" aria-label="KoSIT XRechnung 3.0 Schematron Rejection Specimen">
          <div class="specimen-bar">
            <span>SPECIMEN · XR-2026-BROKEN-07 (HAMBURG FINANZBEHÖRDE)</span>
            <span class="specimen-stamp">3 SCHEMATRON REJECTIONS</span>
          </div>
          <div class="specimen-rows">
            <div class="spec-item">
              <div class="spec-head">
                <span class="spec-rule">BR-CO-15 / BR-S-09 · VAT &amp; Gross Summation</span>
                <span class="spec-badge">€0.04 / €0.09 DRIFT</span>
              </div>
              <p><code>€1,000.00</code> @ 19% declared <code>€190.04</code> VAT and <code>€1,190.09</code> due instead of <code>€190.00</code> / <code>€1,190.00</code>.</p>
            </div>
            <div class="spec-item">
              <div class="spec-head">
                <span class="spec-rule">BR-IBAN-MOD97 · Payee SEPA Account (BT-84)</span>
                <span class="spec-badge">MOD-97 FAIL</span>
              </div>
              <p><code>DE99 3704 0044 0532 0130 00</code> fails ISO 13616 checksum — valid digits are <code>DE89…</code>.</p>
            </div>
            <div class="spec-item spec-item-brass">
              <div class="spec-head">
                <span class="spec-rule">BR-DE-6 · Seller Contact Phone (BT-42)</span>
                <span class="spec-badge">KOSIT MANDATORY</span>
              </div>
              <p>Core EN 16931 passes, but German KoSIT XRechnung 3.0 rejects <code>&lt;cac:Contact&gt;</code> blocks omitting <code>&lt;cbc:Telephone&gt;</code>.</p>
            </div>
          </div>
          <div class="specimen-foot">
            <span>Leitweg-ID <code>04011000-1234512345-06</code></span>
            <span>UBL 2.1 · CII D16B · PDF/A-3b</span>
          </div>
        </aside>
      </div>
    </section>

    <section class="pane" id="review" aria-labelledby="output-pane-heading" hidden>
      <div class="pane-header">
        <h2 id="output-pane-heading" tabindex="-1">2 · Review and fix your invoice</h2>
      </div>

      <!-- Live Verification Banner -->
      <div id="verification-banner" class="verification-banner" role="region" aria-label="EN 16931 validation status">
        <div>
          <span id="badge-headline" class="badge-headline">Checking invoice…</span>
          <span id="badge-sub" class="badge-sub">Sample downloads are free.</span>
        </div>
        <button type="button" id="quick-repair-btn" class="btn" hidden>
          <span class="btn-title">Recalculate totals and check codes</span>
          <span class="btn-desc">Updates VAT and totals using the line items</span>
        </button>
      </div>

      <aside class="result-offer" id="recalc-confirm-banner" role="alert" hidden aria-live="assertive">
        <strong id="recalc-confirm-title">Confirm material total change</strong>
        <p id="recalc-confirm-msg"></p>
        <div class="offer-links" style="margin-top:0.65rem;">
          <button type="button" class="btn btn-primary" id="recalc-confirm-apply">Apply recalculated totals</button>
          <button type="button" class="chip-btn" id="recalc-confirm-cancel">Keep original totals</button>
        </div>
      </aside>

      <aside class="result-offer" id="action-error-banner" role="alert" hidden aria-live="assertive">
        <strong id="action-error-title">Request could not be completed</strong>
        <p id="action-error-msg"></p>
        <div id="action-error-cta" hidden>
          ${exportOffers("quota-exhausted-inline")}
          <button type="button" class="chip-btn" id="action-error-activate-btn">Activate Polar License Key</button>
        </div>
      </aside>

      <!-- Multi-invoice Batch Selector (shown only for multi-invoice CSV uploads) -->
      <div id="batch-bar" class="batch-bar" hidden>
        <strong id="batch-heading">Batch invoices</strong>
        <div id="batch-totals" class="batch-totals"></div>
        <div id="batch-list" class="batch-list" role="group" aria-label="Invoices in uploaded batch"></div>
      </div>

      <!-- Rule Error / Warning Cards -->
      <div id="rule-cards-container" class="rule-list" aria-live="polite"></div>

      <!-- Streaming Multi-Turn Invoice Repair Assistant (lazy-loaded React island) -->
      <div id="chat-assistant-root"></div>

      <div id="checked-invoice" hidden>
      <!-- Totals Summary Strip -->
      <div class="totals-box" aria-label="Canonical BG-22 Monetary Summation">
        <div class="tot-metric" id="line-net-summary">
          <span>Line subtotal</span>
          <strong id="tot-line-net">0.00 EUR</strong>
        </div>
        <div class="tot-metric">
          <span>Before VAT</span>
          <strong id="tot-tax-excl">0.00 EUR</strong>
        </div>
        <div class="tot-metric">
          <span>VAT</span>
          <strong id="tot-vat">0.00 EUR</strong>
        </div>
        <div class="tot-metric">
          <span>Amount due</span>
          <strong id="tot-payable">0.00 EUR</strong>
        </div>
      </div>

      <details id="manual">
        <summary>Manual fields and XML preview</summary>
      <div class="tablist" role="tablist" aria-label="Canonical EN 16931 invoice inspector views">
        <button type="button" role="tab" id="tab-editor" aria-selected="true">Fields &amp; Lines</button>
        <button type="button" role="tab" id="tab-turns" aria-selected="false" tabindex="-1">Verifier &amp; Gaps</button>
        <button type="button" role="tab" id="tab-xml" aria-selected="false" tabindex="-1">XML Preview</button>
      </div>

      <!-- Panel 1: Interactive BT Field Editor -->
      <div role="tabpanel" id="panel-editor" aria-labelledby="tab-editor">
        <div class="tabpanel-inner">
          <form id="field-editor-form" action="/api/v1/validate" method="POST" aria-label="Canonical EN 16931 Business Term Field Editor">
            <div class="section-label">Invoice Details <small class="term">BG-1 / BT-1..BT-10</small></div>
            <div class="editor-grid">
              <div class="field">
                <label for="ed-invoice-number">Invoice Number <small class="term">BT-1</small> *</label>
                <span class="hint">Unique sequential seller identifier required by BR-02</span>
                <input type="text" id="ed-invoice-number" name="invoiceNumber" required autocorrect="off" autocapitalize="none" spellcheck="false">
              </div>
              <div class="field">
                <label for="ed-issue-date">Issue Date YYYY-MM-DD <small class="term">BT-2</small> *</label>
                <span class="hint">ISO 8601 tax point date required by BR-03</span>
                <input type="text" id="ed-issue-date" name="issueDate" required pattern="\\d{4}-\\d{2}-\\d{2}" autocorrect="off" spellcheck="false">
              </div>
              <div class="field">
                <label for="ed-currency">Currency ISO 4217 <small class="term">BT-5</small> *</label>
                <span class="hint">3-letter settlement currency (e.g. EUR, SEK, PLN)</span>
                <input type="text" id="ed-currency" name="currencyCode" placeholder="EUR" required maxlength="3" autocorrect="off" autocapitalize="characters" spellcheck="false">
              </div>
              <div class="field">
                <label for="ed-buyer-ref">Buyer Reference / German Leitweg-ID <small class="term">BT-10</small></label>
                <span class="hint">Routes invoice to buyer department; Mod-97 checked in XRechnung</span>
                <input type="text" id="ed-buyer-ref" name="buyerReference" autocorrect="off" autocapitalize="none" spellcheck="false">
              </div>
            </div>

            <div class="section-label">Seller &amp; Contact <small class="term">BG-4 / BG-6</small></div>
            <div class="editor-grid">
              <div class="field">
                <label for="ed-seller-name">Seller Legal Name <small class="term">BT-27</small> *</label>
                <span class="hint">Official supplier name registered for VAT</span>
                <input type="text" id="ed-seller-name" name="sellerName" required>
              </div>
              <div class="field">
                <label for="ed-seller-country">Seller Country Code <small class="term">BT-40</small> *</label>
                <span class="hint">Two-letter ISO code, e.g. DE or FR</span>
                <input type="text" id="ed-seller-country" name="sellerCountry" required maxlength="2" autocapitalize="characters" spellcheck="false">
              </div>
              <div class="field">
                <label for="ed-seller-vat">Seller EU VAT ID <small class="term">BT-31</small></label>
                <span class="hint">ISO-2 country prefix + VAT number (e.g. FR40303265045)</span>
                <input type="text" id="ed-seller-vat" name="sellerVat" autocorrect="off" autocapitalize="characters" spellcheck="false">
              </div>
              <div class="field">
                <label for="ed-seller-phone">Seller Contact Telephone <small class="term">BT-42</small></label>
                <span class="hint">Mandatory for German KoSIT XRechnung rule BR-DE-6</span>
                <input type="text" id="ed-seller-phone" name="sellerPhone" autocomplete="tel">
              </div>
              <div class="field">
                <label for="ed-seller-email">Seller Contact Email <small class="term">BT-43</small></label>
                <span class="hint">Mandatory for German KoSIT XRechnung rule BR-DE-7</span>
                <input type="email" id="ed-seller-email" name="sellerEmail" autocomplete="email" autocorrect="off" autocapitalize="none" spellcheck="false">
              </div>
            </div>

            <div class="section-label">Buyer &amp; Payment <small class="term">BG-7 / BG-16</small></div>
            <div class="editor-grid">
              <div class="field">
                <label for="ed-buyer-name">Buyer Legal Name <small class="term">BT-44</small> *</label>
                <span class="hint">Customer legal entity billed on the invoice</span>
                <input type="text" id="ed-buyer-name" name="buyerName" required>
              </div>
              <div class="field">
                <label for="ed-buyer-country">Buyer Country Code <small class="term">BT-55</small> *</label>
                <span class="hint">Two-letter ISO code, e.g. DE or FR</span>
                <input type="text" id="ed-buyer-country" name="buyerCountry" required maxlength="2" autocapitalize="characters" spellcheck="false">
              </div>
              <div class="field">
                <label for="ed-buyer-vat">Buyer EU VAT ID <small class="term">BT-48</small></label>
                <span class="hint">Buyer VAT registration for B2B Reverse Charge / Intra-EU</span>
                <input type="text" id="ed-buyer-vat" name="buyerVat" autocorrect="off" autocapitalize="characters" spellcheck="false">
              </div>
              <div class="field">
                <label for="ed-address">Buyer electronic address</label>
                <input type="text" id="ed-address" placeholder="Email or Peppol participant ID">
              </div>
              <div class="field">
                <label for="ed-scheme">Address scheme</label>
                <input type="text" id="ed-scheme" placeholder="EM for email">
              </div>
              <div class="field">
                <label for="ed-buyer-siret">Buyer Legal Reg / Chorus Pro SIRET <small class="term">BT-47</small></label>
                <span class="hint">14-digit French SIRET or company register ID</span>
                <input type="text" id="ed-buyer-siret" name="buyerSiret" autocorrect="off" autocapitalize="none" spellcheck="false">
              </div>
              <div class="field">
                <label for="ed-iban">Beneficiary SEPA IBAN <small class="term">BT-84</small></label>
                <span class="hint">Verified live against ISO 13616 country length &amp; Mod-97</span>
                <input type="text" id="ed-iban" name="iban" autocorrect="off" autocapitalize="characters" spellcheck="false">
              </div>
            </div>

            <div class="section-label">Invoice Line Items <small class="term">BG-25</small></div>
            <div id="ed-lines" tabindex="0" role="region" aria-labelledby="lines-table-caption" class="table-wrapper">
              <table class="data-table">
                <caption id="lines-table-caption">Edit line items, then recalculate totals.</caption>
                <thead>
                  <tr>
                    <th>Line</th>
                    <th>Item Name <small class="term">BT-153</small></th>
                    <th>Qty <small class="term">BT-129</small></th>
                    <th>Unit <small class="term">BT-130</small></th>
                    <th>Net Price</th>
                    <th>VAT %</th>
                    <th>Line Net <small class="term">BT-131</small></th>
                  </tr>
                </thead>
                <tbody id="lines-tbody"></tbody>
              </table>
            </div>

            <div style="display:flex;flex-wrap:wrap;gap:0.65rem;">
              <button type="submit" class="btn btn-primary" style="flex:1 1 15rem;">
                <span class="btn-title">Recalculate totals &amp; verify edits</span>
                <span class="btn-desc">Recalculate VAT and totals, then check all rules again</span>
              </button>
              <button type="button" id="validate-raw-edits-btn" class="btn" style="flex:1 1 13rem;">
                <span class="btn-title">Verify Without Recalculating Totals</span>
                <span class="btn-desc">Tests current totals strictly as-is to inspect BR-CO errors</span>
              </button>
            </div>
          </form>
        </div>
      </div>

      <!-- Panel 2: Verifier Turns & Human Input Gaps -->
      <div role="tabpanel" id="panel-turns" aria-labelledby="tab-turns" hidden="until-found">
        <div class="tabpanel-inner">
          <div id="turns-trace-container"></div>
          <div id="gaps-container"></div>
        </div>
      </div>

      <!-- Panel 3: Live XML Preview -->
      <div role="tabpanel" id="panel-xml" aria-labelledby="tab-xml" hidden="until-found">
        <div class="tabpanel-inner">
          <div style="display:flex;gap:0.5rem;margin-block-end:0.5rem;flex-wrap:wrap;">
            <button type="button" id="preview-ubl-btn" class="btn">
              <span class="btn-title">Preview Peppol / XRechnung UBL 2.1 XML</span>
              <span class="btn-desc">Renders live OASIS UBL 2.1 XML below</span>
            </button>
            <button type="button" id="preview-cii-btn" class="btn">
              <span class="btn-title">Preview Factur-X UN/CEFACT CII XML</span>
              <span class="btn-desc">Renders live D16B CrossIndustryInvoice XML below</span>
            </button>
          </div>
          <pre id="xml-preview-box" class="xml-preview"><code>Choose UBL or CII to preview part of the XML for free, even if the invoice has errors.</code></pre>
        </div>
      </div>

      </details>
      <h2>3 · Export or upgrade</h2>
      <div class="section-label" id="downloads" style="margin-block-start:1.25rem;">Downloads are available after the invoice passes validation</div>
      <div class="download-grid" role="group" aria-labelledby="downloads">
        <button type="button" id="dl-facturx-btn" class="btn btn-primary" disabled>
          <span class="btn-title">Download Factur-X PDF+XML</span>
          <span class="btn-desc">PDF/A-3 invoice with embedded factur-x.xml &amp; XMP EN 16931 metadata</span>
        </button>
        <button type="button" id="dl-ubl-btn" class="btn btn-dark" disabled>
          <span class="btn-title">Download Peppol UBL 2.1 XML</span>
          <span class="btn-desc">OASIS UBL 2.1 XML for Peppol BIS 3.0 &amp; XRechnung</span>
        </button>
        <button type="button" id="dl-cii-btn" class="btn btn-dark" disabled>
          <span class="btn-title">Download XRechnung CII XML</span>
          <span class="btn-desc">UN/CEFACT D16B CrossIndustryInvoice XML for Factur-X &amp; ZRE</span>
        </button>
      </div>
      <div class="report-grid" role="group" aria-label="Validation and repair reports">
        <button type="button" id="dl-report-html-btn" class="btn">
          <span class="btn-title">Download Validation &amp; Repair Report (HTML)</span>
          <span class="btn-desc">Printable dossier with rule status, SHA-256 digest &amp; before/after diff</span>
        </button>
        <button type="button" id="dl-report-json-btn" class="btn">
          <span class="btn-title">Download Repair Report (JSON)</span>
          <span class="btn-desc">Machine-readable audit record for archival</span>
        </button>
      </div>
      <aside class="result-offer" id="post-run-pro" hidden aria-labelledby="pro-title">
        <strong id="pro-title">Need more exports?</strong>
        <div id="pro-next"></div>
        <p>Prepare for Germany’s January 1, 2027 B2B e-invoicing mandate with a 25-Invoice Compliance Pack. Credits never expire and there’s no automatic renewal.</p>
        ${exportOffers("post-run-result", true)}
        <a href="/billing/wise">Pay by Wise invoice</a>
        <details id="wise-invoice-box">
          <summary id="wise-invoice-trigger">Pay by Wise B2B invoice (EUR, GBP, USD, CAD)</summary>
          <form id="wise-lead-form" class="wise-form-grid" action="/api/v1/lead" method="POST">
            <label>Work email
              <input type="email" name="email" required autocomplete="email" maxlength="254" placeholder="finance@company.eu">
            </label>
            <label>Company name
              <input type="text" name="company" required autocomplete="organization" maxlength="120" placeholder="Acme GmbH">
            </label>
            <label>Plan
              <select name="plan">
                <option value="pro">ClearInvoice EU Pro ($49/mo)</option>
                <option value="starter">Starter Implementation ($329)</option>
                <option value="multi-format">Multi-Format Implementation ($649)</option>
                <option value="automated">Automated Integration ($1,089)</option>
                <option value="b2b_invoice">Custom B2B Invoice</option>
              </select>
            </label>
            <label>Invoice currency
              <select name="currency" id="wise-currency-select">
                <option value="EUR">EUR</option>
                <option value="GBP">GBP</option>
                <option value="USD">USD</option>
                <option value="CAD">CAD</option>
              </select>
            </label>
            <label class="wide">Notes (optional)
              <textarea name="notes" rows="2" maxlength="1000" placeholder="Billing entity, VAT ID, or target invoice volume"></textarea>
            </label>
            <input type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true" class="visually-hidden">
            <button type="submit" id="wise-lead-submit" class="btn btn-dark wide">Request Wise B2B invoice</button>
            <output id="wise-lead-status" class="wide" role="status"></output>
          </form>
        </details>
      </aside>

      <aside class="result-offer" id="setup-offer" hidden>
        <strong>One-time setup for your billing system</strong>
        <p>For recurring invoices, we map one export for ${prices[0]}, cover multiple formats for ${prices[1]} or automate your workflow for ${prices[2]}. We confirm the scope by email before sending a B2B invoice.</p>
        <div id="sample-offer" hidden>
          <a href="/setup" data-ops-stage="lead_intent" data-ops-context="workbench_sample_to_setup">Compare setup packages</a>
        </div>
        <div id="error-offer" hidden>
          <a id="error-setup" href="/setup" data-ops-stage="lead_intent" data-ops-context="workbench_own_data_error_to_setup">Compare packages for this export</a>
          <span class="hint">Only the format and error codes carry over.</span>
        </div>
        <div id="pass-offer" hidden>
          <div class="offer-links">
            <a id="pass-setup" href="/setup" data-ops-stage="lead_intent" data-ops-context="workbench_own_data_pass_to_setup">Compare setup packages</a>
            <div>
              <a href="/checkout/pack19" data-checkout="pack19">Buy 25 exports · $19 one time</a>
              ${priceFeedbackForm}
            </div>
          </div>
        </div>
      </aside>

      <div id="handoff" hidden>
        <button type="button" class="chip-btn" id="copy-handoff" data-ops-stage="proof_click" data-ops-context="workbench_client_handoff">Copy client handoff summary</button>
        <span class="hint" id="handoff-status" role="status"></span>
      </div>

      </div>
    </section>
  </main>

  <details id="billing">
    <summary>Activate Polar License Key</summary>
    <form id="license-form" method="post">
      <label for="license-key">ClearInvoice EU Pro license key</label>
      <input id="license-key" type="password" placeholder="CLEU-…" autocomplete="off" spellcheck="false" required aria-describedby="license-status">
      <button class="btn btn-dark" type="submit">Activate Pro</button>
    </form>
    <p id="license-status" role="status"></p>
  </details>

  <footer class="site-footer">
    <span>ClearInvoice EU by <a href="${PISTACK_ORIGIN}">PiStack</a></span>
    <nav aria-label="Footer legal and developer links" style="margin-block-start:0.4rem;">
      <a href="/white-label">White-label</a> ·
      <a href="/stripe-to-xrechnung">Stripe to XRechnung 3.0</a> ·
      <a href="/shopify-to-zugferd">Shopify to ZUGFeRD PDF/A-3</a> ·
      <a href="/factur-x-validator">41-Rule Factur-X Validator</a> ·
      <a href="/de/e-rechnung-generator">E-Rechnung Generator (DE)</a> ·
      <a href="/pricing">Pricing</a> ·
      <a href="/docs">REST &amp; MCP API Reference</a> ·
      <a href="${GLAMA_CONNECTOR_URL}" target="_blank" rel="noopener noreferrer">Glama MCP connector listing</a> ·
      <a href="/llms.txt">llms.txt</a> ·
      <a href="/privacy">GDPR Privacy Policy</a> ·
      <a href="/terms">B2B Terms of Service</a> ·
      <a href="/support">Compliance &amp; Billing Support</a>
    </nav>
    <div>${privacyNotice}</div>
  </footer>
  ${feedbackScript}

  <!-- Native Modal Dialog for Sandbox API Key & MCP Configuration -->
  <dialog id="api-key-dialog" closedby="any" aria-labelledby="api-key-dialog-title">
    <div class="dialog-body">
      <h1 id="api-key-dialog-title">Create an API key</h1>
      <p>Connect your billing system, Claude Desktop or Cursor. Validation and previews are free. Each download uses one export.</p>

      <form id="create-key-form" action="/api/v1/keys" method="POST">
        <div class="field">
          <label for="key-label-input">Key name</label>
          <span id="key-label-hint" class="hint">Identifies this key in your workspace audit trail (for example "Stripe EU Billing Worker")</span>
          <input type="text" id="key-label-input" name="label" value="Sandbox MCP &amp; ERP Key" required maxlength="80" aria-describedby="key-label-hint" autofocus>
        </div>
        <button type="submit" id="generate-key-submit-btn" class="btn btn-primary" style="inline-size:100%;">
          <span class="btn-title">Create API key</span>
          <span class="btn-desc">Copy the key when it appears. We show it only once.</span>
        </button>
        <p id="key-error-msg" class="hint" role="alert" hidden style="color:#b91c1c;margin-block-start:0.5rem;"></p>
      </form>

      <div id="provisioned-key-output" hidden style="margin-block-start:1rem;">
        <div class="field">
          <label for="revealed-api-key">Your API key</label>
          <input type="text" id="revealed-api-key" readonly autocorrect="off" spellcheck="false" style="font-family:ui-monospace,monospace;font-size:0.84rem;background:#ecfdf3;border-color:#067647;">
        </div>
        <button type="button" id="copy-mcp-btn" class="btn" style="inline-size:100%;margin-block-end:0.65rem;">
          <span class="btn-title">Copy Ready-to-Paste Claude / Cursor MCP JSON Snippet</span>
          <span class="btn-desc">Copies the mcpServers configuration block with your live Bearer token</span>
        </button>
        <pre id="mcp-snippet-box" class="xml-preview" style="max-block-size:13rem;"></pre>
      </div>
    </div>
    <form method="dialog" class="dialog-footer">
      <button type="submit" class="btn">
        <span class="btn-title">Close API Key &amp; MCP Dialog</span>
        <span class="btn-desc">Returns focus to the invoice editor (or press Esc)</span>
      </button>
    </form>
  </dialog>

  <script type="module">
    const ORIGIN = location.origin;
    const localPreview = ${localPreview};
    const SAMPLES = ${initialSamplesJson};

    let currentInvoice = null;
    let currentOriginalInvoice = null;
    let currentValidation = null;
    let currentReceiptId = null;
    let currentApiKey = localStorage.getItem("clearinvoice_api_key") || "";
    let chatConversationId = localStorage.getItem("clearinvoice_conv_id") || "";
    let chatController = null;
    let chatBootPromise = null;
    let activeAgentInvoiceId = null;
    let activeAgentRevision = 0;
    let batchItems = [];

    const announcer = document.getElementById("live-announcer");
    const announce = (msg) => {
      if (!announcer) return;
      announcer.textContent = "";
      setTimeout(() => { announcer.textContent = msg; }, 80);
    };

    const authHeaders = (extra = {}) => {
      const h = { "Content-Type": "application/json", ...extra };
      if (new URLSearchParams(location.search).get("internal") === "1") h["X-PiStack-Internal"] = "1";
      if (currentApiKey) h["Authorization"] = "Bearer " + currentApiKey;
      return h;
    };

    const billing = document.getElementById("billing");
    const confirmation = document.getElementById("checkout-success");
    if (new URLSearchParams(location.search).get("checkout") === "success") {
      confirmation.hidden = false;
      announce(confirmation.textContent);
    }
    fetch("/api/v1/config")
      .then(res => res.ok ? res.json() : null)
      .then(cfg => {
        if (!cfg) return;
        const currencySelect = document.getElementById("wise-currency-select");
        if (currencySelect && Array.isArray(cfg.currencies) && cfg.currencies.length > 0) {
          const prev = currencySelect.value;
          currencySelect.innerHTML = "";
          for (const code of cfg.currencies) {
            const opt = document.createElement("option");
            opt.value = code;
            opt.textContent = code;
            currencySelect.appendChild(opt);
          }
          if (cfg.currencies.includes(prev)) currencySelect.value = prev;
        }
      })
      .catch(() => {});
    let quotaUpdated = false;
    fetch("/api/v1/quota", { headers: authHeaders(), cache:"no-store" })
      .then(res => res.ok ? res.json() : null)
      .then(data => { if (!quotaUpdated) updateQuotaBadge(data?.quota); })
      .catch(() => {});
    document.getElementById("license-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const input = document.getElementById("license-key");
      const button = event.currentTarget.querySelector("button");
      const status = document.getElementById("license-status");
      button.disabled = true;
      status.textContent = "Verifying your key with Polar…";
      try {
        const response = await fetch("/api/v1/billing/activate-license", {
          method: "POST", headers: authHeaders(), body: JSON.stringify({ licenseKey: input.value.trim() }),
        });
        const data = await response.json();
        if (!response.ok) {
          status.textContent = data.message || "Activation failed. Please try again.";
          input.focus();
          return;
        }
        input.value = "";
        confirmation.hidden = true;
        updateQuotaBadge(data.quota);
        status.textContent = "Pro is active. You have " + data.quota.quotaRemaining + " compiles left this month.";
      } catch {
        status.textContent = "Could not reach the billing service. Please try again.";
      } finally {
        button.disabled = false;
      }
    });

    // Mandatory Safari light-dismiss fallback for <dialog closedby="any"> (Modern Web Guidance)
    const apiDialog = document.getElementById("api-key-dialog");
    if (apiDialog && !("closedBy" in HTMLDialogElement.prototype)) {
      apiDialog.addEventListener("click", (event) => {
        if (event.target !== apiDialog) return;
        const rect = apiDialog.getBoundingClientRect();
        const inside =
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width;
        if (!inside) apiDialog.close();
      });
    }

    document.getElementById("open-api-modal-btn").addEventListener("click", () => {
      if (currentApiKey) {
        renderMcpSnippet(currentApiKey);
      }
      apiDialog.showModal();
    });

    function updateQuotaBadge(quota) {
      if (!quota) return;
      quotaUpdated = true;
      if (currentApiKey && /^ws_[a-z0-9]{8,24}$/.test(quota.workspaceId)) {
        for (const link of document.querySelectorAll("a[data-checkout]")) {
          const target = new URL(link.href);
          target.searchParams.set("workspace_id", quota.workspaceId);
          link.href = target.href;
        }
      }
      const el = document.getElementById("quota-indicator");
      el.textContent = "Unlimited free checks and previews · " + quota.quotaRemaining +
        (quota.plan === "free" && !quota.packRemaining ? " of 3 free lifetime exports left" : " exports left");
    }

    function getSelectedProfile() {
      const checked = document.querySelector('input[name="profile"]:checked');
      return checked ? checked.value : "FACTUR-X";
    }

    function setSelectedProfile(profile) {
      const radio = document.querySelector(\`input[name="profile"][value="\${profile}"]\`);
      if (radio) radio.checked = true;
    }

    // Accessible Tabs Controller
    const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
    const panels = [
      document.getElementById("panel-editor"),
      document.getElementById("panel-turns"),
      document.getElementById("panel-xml"),
    ];
    function selectTab(selectedTab) {
      tabs.forEach((tab, idx) => {
        const isSelected = tab === selectedTab;
        tab.tabIndex = isSelected ? 0 : -1;
        tab.setAttribute("aria-selected", isSelected ? "true" : "false");
        if (isSelected) {
          panels[idx].removeAttribute("hidden");
        } else {
          panels[idx].setAttribute("hidden", "until-found");
        }
      });
      selectedTab.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    tabs.forEach((tab, idx) => {
      tab.addEventListener("click", () => selectTab(tab));
      tab.addEventListener("keydown", (e) => {
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          const dir = e.key === "ArrowRight" ? 1 : -1;
          const next = tabs[(idx + dir + tabs.length) % tabs.length];
          next.focus();
          selectTab(next);
        }
      });
      panels[idx].addEventListener("beforematch", () => selectTab(tab));
    });

    function fmtMoney(val, ccy = "EUR") {
      const n = Number(val);
      return (Number.isFinite(n) ? n.toFixed(2) : "0.00") + " " + (ccy || "EUR");
    }

    function fireIntent(tier, source, currency) {
      const payload = { action: "upgrade_click" };
      if (tier) payload.tier = tier;
      if (source) payload.source = source;
      if (currency) payload.currency = currency;
      fetch("/api/v1/intent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        keepalive: true,
      }).catch(() => {});
    }

    function trackAction(event) {
      // Skip beacon.js delegation when tracking directly with a fallback.
      const stage = event.currentTarget.dataset.opsStage;
      event.stopPropagation();
      const context = event.currentTarget.dataset.opsContext;
      if (typeof window.PiStackOps?.track === "function") {
        window.PiStackOps.track(stage, context);
        return;
      }
      if (localPreview) return;
      const body = JSON.stringify({ app: "clearinvoice-eu", kind: "funnel", stage, route: location.pathname, context });
      const endpoint = "https://ops.pistacks.com/v1/beacon";
      if (!navigator.sendBeacon?.(endpoint, body)) {
        fetch(endpoint, { method: "POST", body, keepalive: true }).catch(() => {});
      }
    }

    document.querySelectorAll('[data-ops-stage="lead_intent"]').forEach(link => link.addEventListener("click", trackAction));

    const wiseBox = document.getElementById("wise-invoice-box");
    const wiseForm = document.getElementById("wise-lead-form");
    const wiseStatus = document.getElementById("wise-lead-status");
    const wiseSubmit = document.getElementById("wise-lead-submit");
    document.getElementById("wise-invoice-trigger")?.addEventListener("click", () => {
      if (wiseBox && !wiseBox.open) {
        const ccy = document.getElementById("wise-currency-select")?.value || "EUR";
        fireIntent("wise_b2b_invoice", "post-run-wise-cta", ccy);
      }
    });
    wiseForm?.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!wiseForm || !wiseStatus || !wiseSubmit) return;
      wiseSubmit.disabled = true;
      wiseStatus.textContent = "Sending your Wise B2B invoice request…";
      const fd = new FormData(wiseForm);
      const payload = {
        email: String(fd.get("email") || "").trim(),
        company: String(fd.get("company") || "").trim(),
        plan: String(fd.get("plan") || "pro"),
        currency: String(fd.get("currency") || "EUR"),
        notes: String(fd.get("notes") || "").trim() || undefined,
        website: String(fd.get("website") || ""),
      };
      try {
        const res = await fetch("/api/v1/lead", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          wiseStatus.textContent = data.error || "Could not send request. Email nitin@pistacks.com directly.";
          return;
        }
        wiseStatus.textContent = data.nextSteps || "Request received.";
        if (data.delivered === false && typeof data.mailtoHref === "string" && data.mailtoHref.startsWith("mailto:")) {
          const fallback = document.createElement("a");
          fallback.href = data.mailtoHref;
          fallback.textContent = " Open prepared email →";
          wiseStatus.appendChild(fallback);
        } else {
          wiseForm.reset();
        }
        announce(wiseStatus.textContent);
      } catch {
        wiseStatus.textContent = "Network error. Email nitin@pistacks.com directly.";
      } finally {
        wiseSubmit.disabled = false;
      }
    });

    const handoff = document.getElementById("handoff");
    const copyHandoff = document.getElementById("copy-handoff");
    const handoffStatus = document.getElementById("handoff-status");
    const fixes = ${JSON.stringify(handoffFixes)};
    copyHandoff.addEventListener("click", trackAction);
    copyHandoff.addEventListener("click", async () => {
      const report = currentValidation;
      if (!report) return;
      const profile = ["FACTUR-X", "XRECHNUNG", "PEPPOL-BIS-3", "EN16931"].includes(report.profile)
        ? report.profile : "Unknown profile";
      const summary = ["ClearInvoice EU · " + profile + " · " + (report.valid ? "PASS" : "FAIL")];
      for (const code of new Set(report.errors.map(error => error.ruleId))) {
        if (Object.hasOwn(fixes, code)) summary.push(code + " — " + fixes[code]);
      }
      summary.push("Get setup help at ${CLEARINVOICE_CANONICAL_ORIGIN}/setup");
      try {
        await navigator.clipboard.writeText(summary.join("\\n"));
        handoffStatus.textContent = "Summary copied without invoice details.";
      } catch {
        handoffStatus.textContent = "Allow clipboard access and try again.";
      }
    });

    function showPro(valid, subject) {
      if (currentIsSample) return;
      document.getElementById("pro-next").textContent = valid
        ? subject + " passed."
        : "Fix the flagged fields in " + subject + " before sending.";
      document.getElementById("post-run-pro").hidden = false;
    }

    const ruleFields = {
      "BR-02": "ed-invoice-number", "BR-03": "ed-issue-date", "BR-05": "ed-currency",
      "BR-06": "ed-seller-name", "BR-07": "ed-buyer-name",
      "BR-08": "ed-seller-country", "BR-09": "ed-seller-country",
      "BR-10": "ed-buyer-country", "BR-11": "ed-buyer-country",
      "BR-DE-2": "ed-seller-phone", "BR-DE-6": "ed-seller-phone",
      "BR-DE-7": "ed-seller-email", "BR-DE-15": "ed-buyer-ref",
      "BR-DE-17": "ed-iban", "BR-61": "ed-iban", "BR-IBAN-MOD97": "ed-iban",
      "BR-16": "ed-lines", "BR-21": "ed-lines", "BR-22": "ed-lines",
      "BR-23": "ed-lines", "BR-24": "ed-lines", "BR-25": "ed-lines",
      "BR-26": "ed-lines", "BR-27": "ed-lines",
    };

    const labels = {
      "totals.taxInclusiveAmount": "Invoice total (incl. VAT)",
      "totals.taxExclusiveAmount": "Invoice total (excl. VAT)",
      "totals.taxTotalAmount": "Total VAT", "totals.payableAmount": "Amount due",
      "totals.sumOfLineNetAmounts": "Line subtotal", "totals.chargesTotal": "Total charges",
      "totals.allowancesTotal": "Total discounts", "payment.iban": "Beneficiary IBAN",
      "seller.contact.phone": "Seller phone number", "seller.contact.email": "Seller email",
      "buyer.endpointId": "Buyer electronic address", "buyer.endpointScheme": "Buyer address scheme",
      "seller.endpointId": "Seller electronic address", buyerReference: "Buyer reference",
      invoiceNumber: "Invoice number", issueDate: "Invoice date", currencyCode: "Currency",
      "seller.vatId": "Seller VAT number", "buyer.vatId": "Buyer VAT number",
      "seller.name": "Seller name", "buyer.name": "Buyer name", taxBreakdown: "VAT breakdown",
    };

    function describeFinding(error, invoice) {
      const { fieldPath: path, ruleId, expectedValue, actualValue } = error;
      const vat = /^taxBreakdown\\[(\\d+)\\]\\.taxAmount$/.exec(path);
      const line = /^lines\\[(\\d+)\\]/.exec(path);
      const title = vat ? "VAT line amount" : line ? "Invoice line " + (Number(line[1]) + 1)
        : Object.hasOwn(labels, path) ? labels[path] : "Invoice details";
      const action = Object.hasOwn(fixes, ruleId) ? fixes[ruleId] : "Check this detail in your source invoice and upload it again.";
      if (vat && ruleId === "BR-S-09" && !(invoice.taxBreakdown?.[Number(vat[1])]?.taxPercent > 0)) {
        return { title: "Standard VAT rate", detail: "", action: "Enter a rate above 0% for standard VAT." };
      }
      let detail = "";
      if (Number.isFinite(expectedValue) && (vat || path.startsWith("totals.") || path.endsWith(".lineNetAmount"))) {
        const currency = invoice.currencyCode;
        const money = value => /^[A-Z]{3}$/.test(currency)
          ? value.toLocaleString("en-IE", { style:"currency", currency, minimumFractionDigits:2, maximumFractionDigits:2 })
          : value.toFixed(2);
        detail = (Number.isFinite(actualValue) ? "Entered " + money(actualValue) + ". " : "") + "Expected " + money(expectedValue);
        const row = vat && invoice.taxBreakdown?.[Number(vat[1])];
        if (Number.isFinite(row?.taxableAmount)) detail += " (" + row.taxPercent + "% of " + money(row.taxableAmount) + ")";
        detail += ".";
      }
      return { title, detail, action };
    }

    function editorField(err) {
      if (err.fieldPath === "buyer.endpointId") return "ed-address";
      if (err.fieldPath === "buyer.endpointScheme") return "ed-scheme";
      // The local validator also uses BR-DE-17 for Leitweg-ID checks.
      if (err.fieldPath === "buyerReference") return "ed-buyer-ref";
      if (err.fieldPath === "payment.iban") return "ed-iban";
      return Object.hasOwn(ruleFields, err.ruleId) ? ruleFields[err.ruleId] : null;
    }

    document.getElementById("rule-cards-container").addEventListener("click", async (event) => {
      const resolveBtn = event.target.closest(".resolve-review-btn");
      if (resolveBtn && currentInvoice) {
        const reviewKey = resolveBtn.dataset.reviewKey;
        if (chatController && activeAgentInvoiceId && reviewKey) {
          resolveBtn.disabled = true;
          const synced = await chatController.applyManualEdit({
            invoiceId: activeAgentInvoiceId,
            expectedRevision: activeAgentRevision,
            invoice: currentInvoice,
            recalculateTotals: false,
            resolvedReviewCodes: [reviewKey],
          });
          if (synced && synced.ok) {
            activeAgentRevision = synced.revision;
            renderState({ invoice: synced.invoice, validation: synced.validation });
            announce("Review item confirmed and invoice re-validated.");
          } else {
            resolveBtn.disabled = false;
          }
        }
        return;
      }
      const button = event.target.closest(".jump-field-btn");
      if (!button) return;
      const target = document.getElementById(button.dataset.targetField);
      document.getElementById("manual").open = true;
      selectTab(document.getElementById("tab-editor"));
      target.focus({ preventScroll: true });
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      target.classList.add("field-highlight");
      setTimeout(() => target.classList.remove("field-highlight"), 1600);
    });

    const actionErrorBanner = document.getElementById("action-error-banner");
    const actionErrorTitle = document.getElementById("action-error-title");
    const actionErrorMsg = document.getElementById("action-error-msg");
    const actionErrorCta = document.getElementById("action-error-cta");
    document.getElementById("action-error-activate-btn")?.addEventListener("click", () => {
      const billing = document.getElementById("billing");
      if (billing) {
        billing.open = true;
        billing.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      document.getElementById("license-key")?.focus();
    });

    function hideActionError() {
      if (actionErrorBanner) actionErrorBanner.hidden = true;
      if (actionErrorCta) actionErrorCta.hidden = true;
    }

    function showActionError(data, fallbackMsg, status = 0) {
      const isQuota = status === 402 || (data && data.error === "QUOTA_EXCEEDED");
      const msg = isQuota
        ? "Checks and previews are still free. Buy a pack or subscribe to download this invoice."
        : (data && data.message) || fallbackMsg;
      if (data && data.quota) updateQuotaBadge(data.quota);
      if (actionErrorTitle) {
        actionErrorTitle.textContent = isQuota
          ? "You’ve used all your exports"
          : "Request could not be completed";
      }
      if (actionErrorMsg) actionErrorMsg.textContent = msg;
      if (actionErrorCta) actionErrorCta.hidden = !isQuota;
      if (isQuota) document.getElementById("post-run-pro").hidden = true;
      if (actionErrorBanner) actionErrorBanner.hidden = false;
      if (!currentValidation) {
        const banner = document.getElementById("verification-banner");
        if (banner) banner.className = "verification-banner is-invalid";
        document.getElementById("badge-headline").textContent = isQuota
          ? "Export limit reached"
          : "Verification paused";
        document.getElementById("badge-sub").textContent = msg;
      }
      if (actionErrorBanner) {
        actionErrorBanner.scrollIntoView({block:"center"});
      }
      announce(msg);
    }

    function hideOffers() {
      hideActionError();
      handoff.hidden = true;
      document.getElementById("setup-offer").hidden = true;
      document.getElementById("sample-offer").hidden = true;
      document.getElementById("error-offer").hidden = true;
      document.getElementById("pass-offer").hidden = true;
      document.getElementById("post-run-pro").hidden = true;
    }

    function renderOffers(rep) {
      hideOffers();
      document.getElementById("setup-offer").hidden = false;
      document.getElementById("post-run-pro").hidden = false;
      document.getElementById("pro-next").textContent = "";
      if (currentIsSample) {
        document.getElementById("sample-offer").hidden = false;
        return;
      }
      const profile = encodeURIComponent(rep.profile);
      const count = rep.errors.length;
      if (count > 0) {
        const rules = [...new Set(rep.errors.map(error => error.ruleId))].slice(0, 5);
        document.getElementById("error-setup").href =
          "/setup?source=workbench&profile=" + profile + "&errors=" + rules.map(encodeURIComponent).join(",");
        document.getElementById("error-offer").hidden = false;
      } else if (rep.valid === true) {
        document.getElementById("pass-setup").href = "/setup?source=workbench_pass&profile=" + profile;
        document.getElementById("pass-offer").hidden = false;
        showPro(true, rep.profile + " invoice");
      }
    }

    const PROFILE_COMPAT = {
      "FACTUR-X": ["cii", "facturx-pdf"],
      "PEPPOL-BIS-3": ["ubl"],
      "XRECHNUNG": ["ubl", "cii"],
      "EN16931": ["ubl", "cii", "facturx-pdf"],
    };
    const downloadLabel = document.getElementById("downloads");
    const lockedLabel = downloadLabel.textContent;
    function setDownloadsEnabled(enabled, profile) {
      downloadLabel.textContent = enabled ? "Download your invoice" : lockedLabel;
      const activeProfile = profile || currentValidation?.profile || getSelectedProfile();
      const allowed = PROFILE_COMPAT[activeProfile] || ["ubl", "cii", "facturx-pdf"];
      const btnMap = [
        { id: "dl-facturx-btn", fmt: "facturx-pdf" },
        { id: "dl-ubl-btn", fmt: "ubl" },
        { id: "dl-cii-btn", fmt: "cii" },
      ];
      const ublTitle = document.querySelector("#dl-ubl-btn .btn-title");
      if (ublTitle) ublTitle.textContent = activeProfile === "XRECHNUNG" ? "Download XRechnung 3.0 UBL XML" : "Download Peppol UBL 2.1 XML";
      const ciiTitle = document.querySelector("#dl-cii-btn .btn-title");
      if (ciiTitle) ciiTitle.textContent = activeProfile === "XRECHNUNG" ? "Download XRechnung 3.0 CII XML" : "Download Factur-X / EN 16931 CII XML";
      for (const { id, fmt } of btnMap) {
        const button = document.getElementById(id);
        if (!button) continue;
        const compat = allowed.includes(fmt);
        button.disabled = !enabled || !compat;
        if (!compat) {
          button.title = \`Not valid for \${activeProfile}. Switch profile to export \${fmt.toUpperCase()}.\`;
        } else {
          button.title = "";
        }
      }
      const hasInv = Boolean(currentInvoice);
      const repHtmlBtn = document.getElementById("dl-report-html-btn");
      const repJsonBtn = document.getElementById("dl-report-json-btn");
      if (repHtmlBtn) repHtmlBtn.disabled = !hasInv;
      if (repJsonBtn) repJsonBtn.disabled = !hasInv;
    }

    function renderState(data) {
      if (data.invoice) currentInvoice = data.invoice;
      if (data.validation) currentValidation = data.validation;
      if (data.quota) updateQuotaBadge(data.quota);
      if (!currentInvoice || !currentValidation) return;
      document.getElementById("checked-invoice").hidden = false;

      const inv = currentInvoice;
      const rep = currentValidation;
      const ccy = inv.currencyCode ?? "";

      // Banner
      const banner = document.getElementById("verification-banner");
      const headline = document.getElementById("badge-headline");
      const sub = document.getElementById("badge-sub");
      const repairBtn = document.getElementById("quick-repair-btn");

      const subject = currentIsSample ? "Sample" : "Invoice";
      const format = { "XRECHNUNG":"XRechnung", "FACTUR-X":"ZUGFeRD / Factur-X", "PEPPOL-BIS-3":"Peppol", EN16931:"EN 16931" }[rep.profile] || "EN 16931";
      const idParts = [
        inv.invoiceNumber ? ("#" + inv.invoiceNumber) : null,
        inv.seller?.name || null,
        Number.isFinite(inv.totals?.payableAmount) ? (ccy + " " + inv.totals.payableAmount.toFixed(2)) : null,
      ].filter(Boolean);
      const idPrefix = idParts.length ? (idParts.join(" · ") + " — ") : "";
      const readyForExport = rep.valid === true && rep.status !== "REVIEW_REQUIRED";
      if (readyForExport) {
        banner.className = "verification-banner is-valid";
        headline.textContent = subject + " passed all " + rep.rulesChecked + " checks";
        sub.textContent = idPrefix + format + " · 0 errors. You can download the verified invoice.";
        repairBtn.hidden = true;
      } else if (rep.status === "REVIEW_REQUIRED") {
        banner.className = "verification-banner is-invalid";
        const reviewCount = (rep.reviewItems || []).length;
        headline.textContent = subject + " needs review before export (" + reviewCount + " item" + (reviewCount === 1 ? "" : "s") + ")";
        sub.textContent = idPrefix + format + " · Resolve the flagged review items before downloading.";
        repairBtn.hidden = false;
      } else {
        banner.className = "verification-banner is-invalid";
        headline.textContent = subject + " has " + rep.errors.length + (rep.errors.length === 1 ? " error" : " errors");
        sub.textContent = idPrefix + format + " · " + rep.rulesChecked + " checks. Correct the fields below and check again.";
        repairBtn.hidden = false;
      }

      setDownloadsEnabled(readyForExport, rep.profile);
      refreshBatchBarItem(inv, rep);
      renderOffers(rep);
      handoff.hidden = false;
      handoffStatus.textContent = "Share the result, fixes and setup link without invoice details.";

      // Render unresolved review items with explicit per-finding confirmation buttons
      const cardsEl = document.getElementById("rule-cards-container");
      cardsEl.innerHTML = "";
      for (const rItem of (rep.reviewItems || [])) {
        const rKey = \`\${rItem.code}:\${rItem.fieldPath}\`;
        const card = document.createElement("div");
        card.className = "rule-card is-warning";
        card.innerHTML = \`
          <div class="rule-meta">
            <strong>Review required</strong>
            <span class="rule-tag">\${escapeClient(rItem.code)}</span>
            <button type="button" class="chip-btn resolve-review-btn" style="margin-inline-start:auto;min-block-size:32px;padding:0.25rem 0.55rem;" data-review-key="\${escapeAttr(rKey)}">Confirm &amp; resolve</button>
          </div>
          <div>\${escapeClient(rItem.message)}</div>
        \`;
        cardsEl.appendChild(card);
      }

      // Rule Cards
      for (const finding of [...rep.errors, ...(rep.warnings || [])]) {
        const warning = !rep.errors.includes(finding);
        const field = editorField(finding);
        const { title, detail, action } = describeFinding(finding, inv);
        const card = document.createElement("div");
        card.className = warning ? "rule-card is-warning" : "rule-card";
        card.innerHTML = \`
          <div class="rule-meta">
            <strong>\${escapeClient(title)}</strong>
            <span class="rule-tag">\${warning ? "Advisory · " : ""}\${escapeClient(finding.ruleId)}</span>
            <button type="button" class="chip-btn" style="margin-inline-start:auto;min-block-size:32px;padding:0.25rem 0.55rem;" data-ops-report data-ops-rule="\${escapeAttr(finding.ruleId)}" data-ops-detail="\${escapeAttr(action)}">Report finding</button>
          </div>
          <div>\${escapeClient(detail)}</div>
          <div class="rule-fix">\${escapeClient(action)}</div>
          \${field ? \`<button type="button" class="jump-field-btn" data-target-field="\${field}">Fix field →</button>\` : ""}
        \`;
        cardsEl.appendChild(card);
      }

      // Show the line subtotal separately when discounts or charges change the taxable amount.
      document.getElementById("line-net-summary").hidden =
        inv.totals?.sumOfLineNetAmounts === inv.totals?.taxExclusiveAmount;
      document.getElementById("tot-line-net").textContent = fmtMoney(inv.totals?.sumOfLineNetAmounts, ccy);
      document.getElementById("tot-tax-excl").textContent = fmtMoney(inv.totals?.taxExclusiveAmount, ccy);
      document.getElementById("tot-vat").textContent = fmtMoney(inv.totals?.taxTotalAmount, ccy);
      document.getElementById("tot-payable").textContent = fmtMoney(inv.totals?.payableAmount, ccy);

      // Field Editor
      document.getElementById("ed-invoice-number").value = inv.invoiceNumber || "";
      document.getElementById("ed-issue-date").value = inv.issueDate || "";
      document.getElementById("ed-currency").value = inv.currencyCode ?? "";
      document.getElementById("ed-buyer-ref").value = inv.buyerReference || "";
      document.getElementById("ed-seller-name").value = inv.seller?.name || "";
      document.getElementById("ed-seller-country").value = inv.seller?.address?.countryCode ?? "";
      document.getElementById("ed-seller-vat").value = inv.seller?.vatId || "";
      document.getElementById("ed-seller-phone").value = inv.seller?.contact?.phone || "";
      document.getElementById("ed-seller-email").value = inv.seller?.contact?.email || "";
      document.getElementById("ed-address").value = inv.buyer?.electronicAddress ?? inv.buyer?.endpointId ?? "";
      document.getElementById("ed-scheme").value = inv.buyer?.electronicAddressScheme ?? inv.buyer?.endpointScheme ?? "";
      document.getElementById("ed-buyer-name").value = inv.buyer?.name || "";
      document.getElementById("ed-buyer-country").value = inv.buyer?.address?.countryCode ?? "";
      document.getElementById("ed-buyer-vat").value = inv.buyer?.vatId || "";
      document.getElementById("ed-buyer-siret").value = inv.buyer?.legalRegistrationId || "";
      document.getElementById("ed-iban").value = inv.payment?.iban || "";

      // Lines Table
      const tbody = document.getElementById("lines-tbody");
      tbody.innerHTML = "";
      (inv.lines || []).forEach((ln, idx) => {
        const tr = document.createElement("tr");
        tr.innerHTML = \`
          <th scope="row">\${escapeClient(ln.id || String(idx + 1))}</th>
          <td data-label="Item Name"><textarea class="cell-input" rows="3" data-line="\${idx}" data-key="name" aria-label="Line \${idx + 1} item name">\${escapeClient(ln.name || "")}</textarea></td>
          <td data-label="Qty"><input class="cell-input" type="text" inputmode="decimal" data-line="\${idx}" data-key="quantity" aria-label="Line \${idx + 1} quantity" value="\${escapeAttr(String(ln.quantity ?? 1))}"></td>
          <td data-label="Unit"><input class="cell-input" type="text" data-line="\${idx}" data-key="unitCode" aria-label="Line \${idx + 1} UN/ECE unit code" value="\${escapeAttr(ln.unitCode || "C62")}"></td>
          <td data-label="Net Price"><input class="cell-input" type="text" inputmode="decimal" data-line="\${idx}" data-key="unitPrice" aria-label="Line \${idx + 1} net unit price" value="\${escapeAttr(String(ln.unitPrice ?? 0))}"></td>
          <td data-label="VAT %"><input class="cell-input" type="text" inputmode="decimal" data-line="\${idx}" data-key="taxPercent" aria-label="Line \${idx + 1} VAT percentage" value="\${escapeAttr(ln.taxPercent === undefined ? "" : String(ln.taxPercent))}"></td>
          <td data-label="Line Net" style="font-weight:700;">\${Number(ln.lineNetAmount || 0).toFixed(2)}</td>
        \`;
        tbody.appendChild(tr);
      });

      // Verifier Turns & Gaps
      if (data.verificationTurns) {
        const tc = document.getElementById("turns-trace-container");
        tc.innerHTML = '<div class="section-label">Validation history</div>' +
          data.verificationTurns.map((t) => \`
            <div class="rule-card \${t.valid ? "is-warning" : ""}" style="border-inline-start-color:\${t.valid ? "var(--ok)" : "var(--accent)"};background:var(--surface-alt);border-color:var(--border);margin-block-end:0.5rem;">
              <strong>Turn \${t.turn} (\${escapeClient(t.strategy)})</strong> — \${t.errorCount} error(s) remaining
              <div style="font-size:0.8rem;color:var(--muted);">\${escapeClient(t.notes)}</div>
            </div>
          \`).join("");
      }
      if (data.humanInputGaps) {
        const gc = document.getElementById("gaps-container");
        gc.innerHTML = '<div class="section-label">Details to provide</div>' +
          (data.humanInputGaps.length === 0
            ? '<p style="font-size:0.84rem;color:var(--ok);font-weight:600;">The party, IBAN and routing fields are complete.</p>'
            : data.humanInputGaps.map((g) => \`
                <div class="rule-card is-warning" style="margin-block-end:0.5rem;">
                  <div class="rule-meta"><span class="rule-tag">\${escapeClient(g.ruleId)}</span><span class="rule-tag">\${escapeClient(g.btCode)}</span></div>
                  <div class="rule-fix">\${escapeClient(Object.hasOwn(fixes, g.ruleId) ? fixes[g.ruleId] : "Check the source invoice and upload it again.")}</div>
                </div>
              \`).join(""));
      }
    }

    function escapeClient(s) {
      return String(s ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
    }
    function escapeAttr(s) {
      return escapeClient(s).replace(/"/g, "&quot;");
    }

    function syncFormEditsIntoInvoice() {
      if (!currentInvoice) return null;
      const next = structuredClone(currentInvoice);
      next.profile = getSelectedProfile();
      next.invoiceNumber = document.getElementById("ed-invoice-number").value.trim();
      next.issueDate = document.getElementById("ed-issue-date").value.trim();
      next.currencyCode = document.getElementById("ed-currency").value.trim().toUpperCase();
      const bref = document.getElementById("ed-buyer-ref").value.trim();
      if (bref) next.buyerReference = bref; else delete next.buyerReference;

      next.seller ??= {};
      next.seller.address ??= {};
      next.seller.address.countryCode = document.getElementById("ed-seller-country").value.trim().toUpperCase();
      next.seller.name = document.getElementById("ed-seller-name").value.trim();
      const svat = document.getElementById("ed-seller-vat").value.trim();
      if (svat) next.seller.vatId = svat; else delete next.seller.vatId;

      const sphone = document.getElementById("ed-seller-phone").value.trim();
      const semail = document.getElementById("ed-seller-email").value.trim();
      if (sphone || semail || next.seller.contact) {
        next.seller.contact = next.seller.contact || {};
        if (!next.seller.contact.name) next.seller.contact.name = next.seller.name || "Billing Desk";
        if (sphone) next.seller.contact.phone = sphone; else delete next.seller.contact.phone;
        if (semail) next.seller.contact.email = semail; else delete next.seller.contact.email;
      }

      next.buyer ??= {};
      next.buyer.address ??= {};
      next.buyer.address.countryCode = document.getElementById("ed-buyer-country").value.trim().toUpperCase();
      const address = document.getElementById("ed-address").value.trim();
      const scheme = document.getElementById("ed-scheme").value.trim();
      if (next.buyer.electronicAddress !== undefined) {
        next.buyer.electronicAddress = address;
        next.buyer.electronicAddressScheme = scheme;
      }
      next.buyer.endpointId = address;
      next.buyer.endpointScheme = scheme;
      next.buyer.name = document.getElementById("ed-buyer-name").value.trim();
      const bvat = document.getElementById("ed-buyer-vat").value.trim();
      if (bvat) next.buyer.vatId = bvat; else delete next.buyer.vatId;
      const bsiret = document.getElementById("ed-buyer-siret").value.trim();
      if (bsiret) {
        next.buyer.legalRegistrationId = bsiret;
        if (!next.buyer.legalRegistrationScheme) next.buyer.legalRegistrationScheme = "0002";
      } else {
        delete next.buyer.legalRegistrationId;
      }

      const iban = document.getElementById("ed-iban").value.trim();
      if (iban || next.payment) {
        next.payment = next.payment || { meansCode: "58" };
        if (iban) {
          next.payment.iban = iban;
          if (!next.payment.meansCode) next.payment.meansCode = "58";
        } else {
          delete next.payment.iban;
        }
      }

      document.querySelectorAll("#lines-tbody .cell-input").forEach((inp) => {
        const idx = Number(inp.dataset.line);
        const key = inp.dataset.key;
        if (!next.lines[idx]) return;
        if (key === "quantity" || key === "unitPrice" || key === "taxPercent") {
          const rawVal = inp.value.trim();
          if (key === "taxPercent" && rawVal === "") {
            delete next.lines[idx].taxPercent;
          } else {
            next.lines[idx][key] = Number(rawVal);
            // Never silently rewrite taxCategory to Z when VAT % becomes 0; only set S when rate > 0.
            if (key === "taxPercent" && Number(rawVal) > 0) {
              next.lines[idx].taxCategory = "S";
            }
          }
        } else {
          next.lines[idx][key] = inp.value.trim();
        }
      });

      return next;
    }

    let currentIsSample = false;
    const editorForm = document.getElementById("field-editor-form");
    // Input and change bubble from dynamically rendered line items too.
    function invalidateResult(headline, hint, canRecalculate) {
      currentValidation = null;
      setDownloadsEnabled(false);
      document.getElementById("verification-banner").className = "verification-banner";
      document.getElementById("badge-headline").textContent = headline;
      document.getElementById("badge-sub").textContent = hint;
      document.getElementById("quick-repair-btn").hidden = !canRecalculate;
      hideOffers();
    }
    function markEdited() {
      currentIsSample = false;
      sourceRevision++;
      invalidateResult("Invoice edited", "Check your changes before downloading.", true);
    }
    editorForm.addEventListener("input", markEdited);
    editorForm.addEventListener("change", markEdited);

    let activeMap;
    let activeBatchController;
    window.addEventListener("pagehide", () => {
      activeMap?.abort();
      activeBatchController?.abort();
    });
    const presets = [JSON.stringify(SAMPLES.stripe, null, 2), JSON.stringify(SAMPLES.shopify, null, 2), SAMPLES.brokenXrechnungXml.trim()];
    function canonicalJson(value) {
      return JSON.stringify(value, (_, item) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) return item;
        return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]));
      });
    }
    const jsonPresets = [SAMPLES.stripe, SAMPLES.shopify].map(canonicalJson);
    function matchesSample(rawText) {
      if (presets.includes(rawText.trim())) return true;
      try {
        return jsonPresets.includes(canonicalJson(JSON.parse(rawText)));
      } catch {
        return false;
      }
    }

    async function ensureChatMounted() {
      if (chatBootPromise) return chatBootPromise;
      chatBootPromise = (async () => {
        try {
          const res = await fetch("/api/v1/chat/session", {
            method: "POST",
            headers: authHeaders(),
            body: JSON.stringify(chatConversationId ? { conversationId: chatConversationId } : {}),
          });
          if (!res.ok) return null;
          const sess = await res.json();
          chatConversationId = sess.conversationId;
          localStorage.setItem("clearinvoice_conv_id", chatConversationId);
          const mod = await import("/assets/chat-app.js");
          const mountEl = document.getElementById("chat-assistant-root");
          if (!mountEl || typeof mod.mountInvoiceChat !== "function") return null;
          await new Promise((resolve) => {
            mod.mountInvoiceChat(mountEl, {
              conversationId: chatConversationId,
              onControllerReady: (ctrl) => {
                chatController = ctrl;
                resolve(ctrl);
              },
              onAgentState: (st) => {
                if (!st || !st.invoice || !st.validation) return;
                // Never hydrate a cached prior-session DO invoice over an idle or newly uploaded/failed document
                if (!activeAgentInvoiceId || st.activeInvoiceId !== activeAgentInvoiceId) return;
                if (st.revision < activeAgentRevision) return;
                activeAgentInvoiceId = st.activeInvoiceId;
                activeAgentRevision = st.revision;
                if (st.invoice.profile) setSelectedProfile(st.invoice.profile);
                renderState({ invoice: st.invoice, validation: st.validation });
              },
              onSessionCleared: () => {
                sourceRevision++;
                activeMap?.abort();
                activeBatchController?.abort();
                activeAgentInvoiceId = null;
                activeAgentRevision = 0;
                currentReceiptId = null;
                currentInvoice = null;
                currentOriginalInvoice = null;
                currentValidation = null;
                renderBatchBar(null);
                payloadInput.value = "";
                document.getElementById("file-name").textContent = "Drop your invoice here";
                document.getElementById("xml-preview-box").textContent = "";
                document.getElementById("review").hidden = true;
                document.getElementById("checked-invoice").hidden = true;
                document.getElementById("rule-cards-container").replaceChildren();
                // Complete DOM & form control erasure so no customer financial data survives in hidden fields
                const edForm = document.getElementById("field-editor-form");
                if (edForm) {
                  edForm.reset();
                  edForm.querySelectorAll("input, textarea").forEach((el) => { el.value = ""; });
                }
                document.getElementById("lines-tbody")?.replaceChildren();
                for (const tid of ["tot-line-net", "tot-tax-excl", "tot-vat", "tot-payable"]) {
                  const el = document.getElementById(tid);
                  if (el) el.textContent = "—";
                }
                document.getElementById("turns-trace-container")?.replaceChildren();
                document.getElementById("gaps-container")?.replaceChildren();
                clearSample.hidden = true;
                invalidateResult("Session deleted", "Upload or load an invoice to start a new check.", false);
              },
            });
          });
          return chatController;
        } catch {
          chatBootPromise = null;
          return null;
        }
      })();
      return chatBootPromise;
    }

    async function syncInvoiceToAgent(invoice, profile, sourceFileName, intakeToken, invoiceId) {
      const ctrl = await ensureChatMounted();
      if (!ctrl || !invoice) return null;
      const loaded = await ctrl.loadInvoice({
        invoiceId,
        rawInvoice: invoice,
        profile,
        sourceFileName,
        intakeToken,
      });
      if (loaded) {
        activeAgentInvoiceId = loaded.invoiceId;
        activeAgentRevision = loaded.revision;
      }
      return loaded;
    }

    let batchUploadNonce = "";
    let activeBatchIndex = -1;
    function refreshBatchBarItem(invoice, validation) {
      if (activeBatchIndex < 0 || !batchItems[activeBatchIndex]) return;
      batchItems[activeBatchIndex] = {
        ...batchItems[activeBatchIndex],
        invoice: structuredClone(invoice),
        validation: structuredClone(validation),
      };
      let passed = 0, review = 0, failed = 0;
      const totalsByCcy = {};
      batchItems.forEach((it) => {
        const st = it.validation.status || (it.validation.valid ? "INTERNAL_CHECKS_PASSED" : "FAILED");
        if (st === "INTERNAL_CHECKS_PASSED") passed++;
        else if (st === "REVIEW_REQUIRED") review++;
        else failed++;
        const ccy = it.invoice.currencyCode || "EUR";
        totalsByCcy[ccy] = totalsByCcy[ccy] || { gross: 0, count: 0 };
        totalsByCcy[ccy].gross += Number(it.invoice.totals?.taxInclusiveAmount || 0);
        totalsByCcy[ccy].count += 1;
      });
      const head = document.getElementById("batch-heading");
      const tot = document.getElementById("batch-totals");
      if (head) head.textContent = \`Batch CSV · \${batchItems.length} invoices (\${passed} passed · \${review} review · \${failed} failed)\`;
      if (tot) {
        tot.textContent = Object.entries(totalsByCcy)
          .map(([ccy, t]) => \`\${ccy}: \${Number(t.gross).toFixed(2)} gross (\${t.count} inv)\`)
          .join(" · ");
      }
      const btn = document.querySelector(\`#batch-list button[data-batch-idx="\${activeBatchIndex}"]\`);
      if (btn) {
        const num = invoice.invoiceNumber || ("Invoice " + (activeBatchIndex + 1));
        const stLabel = validation.valid && validation.status !== "REVIEW_REQUIRED"
          ? "PASS"
          : (validation.status === "REVIEW_REQUIRED" ? "REVIEW" : (validation.errors.length + " err"));
        btn.textContent = \`\${num} · \${stLabel}\`;
      }
    }

    function renderBatchBar(batch) {
      const bar = document.getElementById("batch-bar");
      const list = document.getElementById("batch-list");
      const tot = document.getElementById("batch-totals");
      const head = document.getElementById("batch-heading");
      if (!batch || !Array.isArray(batch.items) || batch.items.length <= 1) {
        batchItems = [];
        activeBatchIndex = -1;
        if (list) list.replaceChildren();
        if (tot) tot.textContent = "";
        if (bar) bar.hidden = true;
        return;
      }
      const thisBatchNonce = (typeof crypto !== "undefined" && crypto.randomUUID)
        ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
        : String(Date.now());
      batchUploadNonce = thisBatchNonce;
      batchItems = batch.items;
      activeBatchIndex = 0;
      bar.hidden = false;
      head.textContent = \`Batch CSV · \${batch.totalInvoices} invoices (\${batch.passedCount} passed · \${batch.reviewRequiredCount} review · \${batch.failedCount} failed)\`;
      const ccyParts = Object.entries(batch.totalsByCurrency || {}).map(
        ([ccy, t]) => \`\${ccy}: \${Number(t.gross).toFixed(2)} gross (\${t.count} inv)\`
      );
      tot.textContent = ccyParts.join(" · ");
      list.innerHTML = "";
      batch.items.forEach((item, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "chip-btn";
        btn.dataset.batchIdx = String(idx);
        const num = item.invoice.invoiceNumber || ("Invoice " + (idx + 1));
        const st = item.validation.valid && item.validation.status !== "REVIEW_REQUIRED"
          ? "PASS"
          : (item.validation.status === "REVIEW_REQUIRED" ? "REVIEW" : (item.validation.errors.length + " err"));
        btn.textContent = \`\${num} · \${st}\`;
        btn.addEventListener("click", async () => {
          const switchRev = ++sourceRevision;
          activeBatchIndex = idx;
          const currentBatchItem = batchItems[idx] || item;
          currentIsSample = false;
          currentOriginalInvoice = structuredClone(currentBatchItem.invoice);
          currentReceiptId = null;
          activeAgentInvoiceId = null;
          activeAgentRevision = 0;
          const batchInvId = \`batch_\${thisBatchNonce}_\${idx}\`;
          const loaded = await syncInvoiceToAgent(currentBatchItem.invoice, currentBatchItem.validation.profile, num, undefined, batchInvId);
          if (switchRev !== sourceRevision) {
            activeAgentInvoiceId = null;
            activeAgentRevision = 0;
            return;
          }
          if (loaded && loaded.invoice && loaded.validation) {
            renderState({ invoice: loaded.invoice, validation: loaded.validation });
          } else {
            activeAgentInvoiceId = null;
            activeAgentRevision = 0;
            renderState({ invoice: currentBatchItem.invoice, validation: currentBatchItem.validation });
          }
        });
        list.appendChild(btn);
      });
    }

    async function runMapPayload(rawText, preserveXmlErrors = false, isSample = matchesSample(rawText), initialPreview = false) {
      const mapRevision = ++sourceRevision;
      currentInvoice = null;
      currentOriginalInvoice = null;
      currentReceiptId = null;
      activeAgentInvoiceId = null;
      activeAgentRevision = 0;
      renderBatchBar(null);
      document.getElementById("review").hidden = false;
      document.getElementById("checked-invoice").hidden = true;
      document.getElementById("manual").open = false;
      document.getElementById("rule-cards-container").replaceChildren();
      invalidateResult("Checking invoice…", "Waiting for validation results.", false);
      clearSample.hidden = !isSample;
      activeMap?.abort();
      const controller = activeMap = new AbortController();
      const btn = document.getElementById("run-map-btn");
      btn.disabled = true;
      try {
        const profile = getSelectedProfile();
        // Ensure chat session cookie exists before mapping so /api/v1/map can sign an owner-bound intakeToken
        await ensureChatMounted();
        const extraHeaders = chatConversationId ? { "X-CI-Conversation-Id": chatConversationId } : {};
        const res = await fetch("/api/v1/map", {
          signal: controller.signal,
          method: "POST",
          headers: rawText instanceof File
            ? authHeaders({ "Content-Type": "application/pdf", ...extraHeaders })
            : authHeaders(extraHeaders),
          body: rawText instanceof File ? rawText : JSON.stringify({
            isSample, initialPreview, input: rawText,
            profile,
            autoRepairXmlMath: !preserveXmlErrors,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          showActionError(data, "Mapping request failed.", res.status);
          return;
        }
        if (controller.signal.aborted || mapRevision !== sourceRevision) return;
        currentIsSample = isSample;
        currentOriginalInvoice = data.originalInvoice || structuredClone(data.invoice);
        renderState(data);
        const fName = rawText instanceof File ? rawText.name : undefined;
        await syncInvoiceToAgent(data.invoice, data.validation?.profile || profile, fName, data.intakeToken);
        if (mapRevision !== sourceRevision) {
          activeAgentInvoiceId = null;
          activeAgentRevision = 0;
          return;
        }
        if (!initialPreview) {
          const results = document.getElementById("output-pane-heading");
          results.focus({preventScroll:true});
          results.scrollIntoView({block:"start"});
        }
        announce(
          data.validation.valid
            ? \`Verified 0 errors across \${data.validation.rulesChecked} rules.\`
            : \`Detected \${data.validation.errors.length} EN 16931 rule violations.\`
        );
      } catch {
        if (!controller.signal.aborted) showActionError(null, "Mapping failed. Check your connection and try again.");
      } finally {
        if (activeMap === controller) btn.disabled = false;
      }
    }

    // Sample Loaders
    const payloadInput = document.getElementById("raw-payload-input");
    const clearSample = document.getElementById("clear-sample-btn");
    let sourceRevision = 0;
    function markSourceChanged() {
      sourceRevision++;
      activeMap?.abort();
      activeBatchController?.abort();
      activeAgentInvoiceId = null;
      activeAgentRevision = 0;
      document.getElementById("run-map-btn").disabled = false;
      document.getElementById("file-name").textContent = "Drop your invoice here";
      document.getElementById("review").hidden = true;
      currentInvoice = null;
      clearSample.hidden = true;
      invalidateResult("Input changed", "Check the new input to update the results below.", false);
    }
    clearSample.addEventListener("click", () => {
      if (matchesSample(payloadInput.value)) payloadInput.value = "";
      markSourceChanged();
      payloadInput.focus();
    });
    payloadInput.addEventListener("input", markSourceChanged);
    document.getElementById("sample-stripe-btn").addEventListener("click", () => {
      markSourceChanged();
      setSelectedProfile("FACTUR-X");
      payloadInput.value = JSON.stringify(SAMPLES.stripe, null, 2);
      runMapPayload(payloadInput.value, false, true);
    });

    document.getElementById("sample-shopify-btn").addEventListener("click", () => {
      markSourceChanged();
      setSelectedProfile("PEPPOL-BIS-3");
      payloadInput.value = JSON.stringify(SAMPLES.shopify, null, 2);
      runMapPayload(payloadInput.value, false, true);
    });

    document.getElementById("sample-broken-xml-btn").addEventListener("click", () => {
      markSourceChanged();
      setSelectedProfile("XRECHNUNG");
      payloadInput.value = SAMPLES.brokenXrechnungXml;
      runMapPayload(payloadInput.value, true, true);
    });

    // Drag & drop + File Upload
    const fileInput = document.getElementById("file-upload-input");
    const dropzone = document.querySelector(".upload-action");
    async function loadFile(file) {
      if (!file) return;
      markSourceChanged();
      activeAgentInvoiceId = null;
      activeAgentRevision = 0;
      currentInvoice = null;
      currentOriginalInvoice = null;
      currentValidation = null;
      const recalcConfirm = document.getElementById("recalc-confirm-banner");
      if (recalcConfirm) recalcConfirm.hidden = true;
      setDownloadsEnabled(false);
      payloadInput.value = "";
      document.getElementById("file-name").textContent = file.name;
      try {
        if (!/\\.(xml|json|csv|txt|pdf)$/i.test(file.name) || !file.size || file.size > 5 * 1024 * 1024) {
          throw new Error();
        }
        if (/\\.pdf$/i.test(file.name)) {
          setSelectedProfile("FACTUR-X");
          return runMapPayload(file, true, false);
        }
        const revision = sourceRevision;
        const text = await file.text();
        if (revision !== sourceRevision) return;
        if (!text.trim()) throw new Error();
        payloadInput.value = text;
        if (!document.getElementById("advanced").open && !requestedProfile) {
          let profile = "FACTUR-X";
          if (text.trimStart().startsWith("<")) {
            // BT-24 specifies the invoice format. The routing profile can separately mention Peppol.
            const doc = new DOMParser().parseFromString(text, "application/xml");
            const ids = ${JSON.stringify(specificationIds)};
            const ubl = doc.getElementsByTagNameNS("*", "CustomizationID")[0];
            const guideline = doc.getElementsByTagNameNS("*", "GuidelineSpecifiedDocumentContextParameter")[0];
            const spec = (ubl || guideline)?.textContent.trim();
            if (spec === ids.XRECHNUNG) profile = "XRECHNUNG";
            else if (spec === ids["PEPPOL-BIS-3"]) profile = "PEPPOL-BIS-3";
            else if (ubl && spec === ids.EN16931) profile = "EN16931";
          }
          setSelectedProfile(profile);
        }
        if (/\\.csv$/i.test(file.name)) {
          const batchRev = sourceRevision;
          activeBatchController?.abort();
          const batchCtrl = activeBatchController = new AbortController();
          await ensureChatMounted();
          if (batchRev !== sourceRevision || batchCtrl.signal.aborted) return;
          const bRes = await fetch("/api/v1/batch-map", {
            signal: batchCtrl.signal,
            method: "POST",
            headers: authHeaders(),
            body: JSON.stringify({ csv: text, profile: getSelectedProfile() }),
          });
          if (batchRev !== sourceRevision || batchCtrl.signal.aborted) return;
          const bData = await bRes.json();
          if (batchRev !== sourceRevision || batchCtrl.signal.aborted) return;
          if (bRes.ok && bData.totalInvoices > 1) {
            document.getElementById("review").hidden = false;
            currentIsSample = false;
            renderBatchBar(bData);
            const first = bData.items[0];
            activeAgentInvoiceId = null;
            activeAgentRevision = 0;
            currentOriginalInvoice = structuredClone(first.invoice);
            renderState({ invoice: first.invoice, validation: first.validation, quota: bData.quota });
            const firstLoaded = await syncInvoiceToAgent(first.invoice, first.validation.profile, file.name, undefined, \`batch_\${batchUploadNonce}_0\`);
            if (batchRev !== sourceRevision || batchCtrl.signal.aborted || !firstLoaded) {
              activeAgentInvoiceId = null;
              activeAgentRevision = 0;
            }
            return;
          }
        }
        runMapPayload(text, true);
      } catch {
        document.getElementById("review").hidden = false;
        document.getElementById("checked-invoice").hidden = true;
        document.getElementById("rule-cards-container").replaceChildren();
        showActionError(null, "Choose a readable XML, JSON, CSV, text or e-invoice PDF file up to 5 MB.");
      }
    }
    fileInput.addEventListener("change", () => {
      loadFile(fileInput.files?.[0]);
      fileInput.value = "";
    });
    for (const zone of [dropzone, payloadInput]) {
      zone.addEventListener("dragover", (event) => {
        event.preventDefault();
        zone.classList.add("dropzone-active");
      });
      zone.addEventListener("dragleave", () => zone.classList.remove("dropzone-active"));
      zone.addEventListener("drop", (event) => {
        event.preventDefault();
        zone.classList.remove("dropzone-active");
        loadFile(event.dataTransfer?.files?.[0]);
      });
    }

    // Form Submits
    document.getElementById("mapper-form").addEventListener("submit", (e) => {
      e.preventDefault();
      runMapPayload(payloadInput.value, true);
    });

    // Field Editor Submit (Recalculate + Validate) & Raw Validate
    async function submitValidation(recalculate) {
      const revision = sourceRevision;
      const edited = syncFormEditsIntoInvoice();
      if (!edited) return;
      setDownloadsEnabled(false);
      // Keep durable agent state synced when an agent session is active
      if (chatController && activeAgentInvoiceId) {
        const synced = await chatController.applyManualEdit({
          invoiceId: activeAgentInvoiceId,
          expectedRevision: activeAgentRevision,
          invoice: edited,
          recalculateTotals: recalculate,
        });
        if (revision !== sourceRevision) return;
        if (synced && synced.ok) {
          activeAgentRevision = synced.revision;
          renderState({ invoice: synced.invoice, validation: synced.validation });
          announce(
            synced.validation.valid
              ? "All edited fields passed the EN 16931 checks."
              : \`\${synced.validation.errors.length} rule errors found in edited fields.\`
          );
          return;
        }
        // Clear stale managed identity before falling back to stateless validation
        activeAgentInvoiceId = null;
        activeAgentRevision = 0;
      }
      const res = await fetch("/api/v1/validate", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          isSample: currentIsSample, invoice: edited,
          profile: getSelectedProfile(),
          recalculateTotals: recalculate,
        }),
      });
      const data = await res.json();
      if (revision !== sourceRevision) return;
      if (!res.ok) {
        showActionError(data, "Validation failed.", res.status);
        return;
      }
      renderState(data);
      announce(
        data.validation.valid
          ? "All edited fields passed the EN 16931 checks."
          : \`\${data.validation.errors.length} rule errors found in edited fields.\`
      );
    }

    editorForm.addEventListener("submit", (e) => {
      e.preventDefault();
      submitValidation(true);
    });
    document.getElementById("validate-raw-edits-btn").addEventListener("click", () => {
      submitValidation(false);
    });
    let pendingRecalcConfirmed = false;
    document.getElementById("recalc-confirm-apply")?.addEventListener("click", () => {
      const box = document.getElementById("recalc-confirm-banner");
      if (box) box.hidden = true;
      pendingRecalcConfirmed = true;
      submitValidation(true).finally(() => { pendingRecalcConfirmed = false; });
    });
    document.getElementById("recalc-confirm-cancel")?.addEventListener("click", () => {
      const box = document.getElementById("recalc-confirm-banner");
      if (box) box.hidden = true;
    });
    document.getElementById("quick-repair-btn").addEventListener("click", async () => {
      if (pendingRecalcConfirmed || !currentInvoice) {
        submitValidation(true);
        return;
      }
      // Dry-preview recalculation first so material total swings (> 1.00) or sign reversals require explicit confirmation
      try {
        const edited = syncFormEditsIntoInvoice() || currentInvoice;
        const prevPayable = Number(edited?.totals?.payableAmount ?? NaN);
        const res = await fetch("/api/v1/validate", {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify({ invoice: edited, isSample: currentIsSample, profile: getSelectedProfile(), recalculateTotals: true }),
        });
        if (res.ok) {
          const preview = await res.json();
          const nextPayable = Number(preview?.invoice?.totals?.payableAmount ?? NaN);
          const ccy = edited?.currencyCode || "EUR";
          const delta = Number.isFinite(prevPayable) && Number.isFinite(nextPayable) ? Math.abs(nextPayable - prevPayable) : 0;
          const signFlip = Number.isFinite(prevPayable) && Number.isFinite(nextPayable) && ((prevPayable > 0 && nextPayable <= 0) || (prevPayable < 0 && nextPayable >= 0));
          if (delta > 1.0 || signFlip) {
            const box = document.getElementById("recalc-confirm-banner");
            const msg = document.getElementById("recalc-confirm-msg");
            if (box && msg) {
              msg.textContent = \`Recalculating from line quantities and price bases will change Amount due from \${ccy} \${prevPayable.toFixed(2)} to \${ccy} \${nextPayable.toFixed(2)} (\${signFlip ? "WARNING: reverses payable sign; " : ""}difference of \${ccy} \${delta.toFixed(2)}). Review the line items before applying.\`;
              box.hidden = false;
              box.scrollIntoView({ behavior: "smooth", block: "nearest" });
              return;
            }
          }
        }
      } catch {}
      submitValidation(true);
    });

    // Profile Radio Change -> Re-verify immediately against chosen mandate
    document.querySelectorAll('input[name="profile"]').forEach((r) => {
      r.addEventListener("change", () => {
        if (currentInvoice) submitValidation(false);
      });
    });

    // XML Preview & 1-Click Downloads
    async function compileArtifact(format, download = true) {
      const edited = download ? currentInvoice : syncFormEditsIntoInvoice();
      if (!edited) return;
      if (download && exportInProgress) return;
      if (download) exportInProgress = true;
      try {
        await requestArtifact(edited, format, download);
      } catch {
        showActionError(null, "Couldn’t load the file. Check your connection and try again.");
      } finally {
        if (download) exportInProgress = false;
      }
    }

    let exportInProgress = false;
    async function requestArtifact(edited, format, download) {
      const res = await fetch("/api/v1/compile", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          isSample: currentIsSample, invoice: edited,
          profile: getSelectedProfile(),
          format,
          preview: !download,
          allowInvalidDraft: !download,
          ...(download && chatConversationId && activeAgentInvoiceId
            ? {
                conversationId: chatConversationId,
                invoiceId: activeAgentInvoiceId,
                revision: activeAgentRevision,
              }
            : {}),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showActionError(err, "Compilation failed.", res.status);
        return;
      }
      const valid = res.headers.get("X-Invoice-Valid") === "true";
      if (download && !valid) {
        showActionError(null, "Check your invoice again before downloading.");
        return;
      }
      const rcptId = res.headers.get("X-Export-Receipt-Id");
      if (rcptId) currentReceiptId = rcptId;
      showPro(valid, format === "facturx-pdf" ? "Factur-X PDF" : format.toUpperCase() + " XML");
      const remaining = res.headers.get("X-Quota-Remaining");
      const limit = res.headers.get("X-Quota-Limit");
      if (remaining !== null && limit !== null) {
        updateQuotaBadge({ quotaRemaining: remaining, quotaLimit: limit });
      }

      if (!download) {
        const xmlText = await res.text();
        document.getElementById("xml-preview-box").textContent = xmlText;
        return;
      }

      const blob = await res.blob();
      const disp = res.headers.get("Content-Disposition") || "";
      const fnMatch = /filename="?([^";]+)"?/.exec(disp);
      const fileName = fnMatch ? fnMatch[1] : \`clearinvoice-\${format}.\${format === "facturx-pdf" ? "pdf" : "xml"}\`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      announce(\`Compiled and downloaded \${fileName}\`);
    }

    document.getElementById("preview-ubl-btn").addEventListener("click", () => compileArtifact("ubl", false));
    document.getElementById("preview-cii-btn").addEventListener("click", () => compileArtifact("cii", false));
    document.getElementById("dl-facturx-btn").addEventListener("click", () => compileArtifact("facturx-pdf", true));
    document.getElementById("dl-ubl-btn").addEventListener("click", () => compileArtifact("ubl", true));
    document.getElementById("dl-cii-btn").addEventListener("click", () => compileArtifact("cii", true));

    async function downloadValidationReport(format) {
      if (!currentInvoice) return;
      try {
        const res = await fetch("/api/v1/report", {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify({
            invoice: currentInvoice,
            originalInvoice: currentOriginalInvoice,
            profile: getSelectedProfile(),
            format,
            conversationId: chatConversationId || undefined,
            invoiceId: activeAgentInvoiceId || undefined,
            receiptId: currentReceiptId || undefined,
          }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          showActionError(err, "Could not generate validation report.", res.status);
          return;
        }
        const blob = await res.blob();
        const safeId = (currentInvoice.invoiceNumber || "invoice").replace(/[^A-Za-z0-9_-]+/g, "_");
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = \`validation-report-\${safeId}.\${format}\`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        announce(\`Downloaded validation report (\${format.toUpperCase()}).\`);
      } catch {
        showActionError(null, "Could not download validation report.");
      }
    }
    document.getElementById("dl-report-html-btn").addEventListener("click", () => downloadValidationReport("html"));
    document.getElementById("dl-report-json-btn").addEventListener("click", () => downloadValidationReport("json"));

    // Sandbox API Key Provisioning
    function renderMcpSnippet(apiKey) {
      const box = document.getElementById("provisioned-key-output");
      box.hidden = false;
      document.getElementById("revealed-api-key").value = apiKey;
      const snippet = JSON.stringify(
        {
          mcpServers: {
            "clearinvoice-eu": {
              type: "http",
              url: ORIGIN + "/mcp",
              headers: {
                Authorization: "Bearer " + apiKey,
              },
            },
          },
        },
        null,
        2
      );
      document.getElementById("mcp-snippet-box").textContent = snippet;
    }

    document.getElementById("create-key-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = document.getElementById("generate-key-submit-btn");
      btn.disabled = true;
      try {
        const label = document.getElementById("key-label-input").value.trim();
        const res = await fetch("/api/v1/keys", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ label }),
        });
        const data = await res.json();
        const keyErr = document.getElementById("key-error-msg");
        if (!res.ok) {
          if (keyErr) {
            keyErr.textContent = data.message || "Could not provision API key.";
            keyErr.hidden = false;
          }
          announce(data.message || "Could not provision API key.");
          return;
        }
        if (keyErr) keyErr.hidden = true;
        currentApiKey = data.apiKey;
        localStorage.setItem("clearinvoice_api_key", currentApiKey);
        chatBootPromise = null;
        ensureChatMounted();
        updateQuotaBadge(data.snapshot);
        renderMcpSnippet(currentApiKey);
        announce("Provisioned new live Sandbox API key and updated MCP configuration.");
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById("copy-mcp-btn").addEventListener("click", async () => {
      const txt = document.getElementById("mcp-snippet-box").textContent;
      await navigator.clipboard.writeText(txt);
      announce("Copied MCP server JSON configuration to clipboard.");
    });

    // Boot with URL query params (?sample=stripe|shopify|broken-xml&profile=XRECHNUNG|FACTUR-X|PEPPOL-BIS-3|EN16931)
    const bootParams = new URLSearchParams(window.location.search);
    const requestedProfile = (bootParams.get("profile") || "").toUpperCase();
    if (["FACTUR-X", "XRECHNUNG", "PEPPOL-BIS-3", "EN16931"].includes(requestedProfile)) {
      setSelectedProfile(requestedProfile);
    }
    const requestedSample = bootParams.get("sample")?.toLowerCase();
    if (["stripe", "shopify", "broken", "broken-xml"].includes(requestedSample)) {
      const broken = requestedSample.startsWith("broken");
      if (!requestedProfile && broken) setSelectedProfile("XRECHNUNG");
      payloadInput.value = broken ? SAMPLES.brokenXrechnungXml : JSON.stringify(SAMPLES[requestedSample], null, 2);
      runMapPayload(payloadInput.value, broken, true, true);
    }
  </script>
  ${localPreview ? "" : '<script defer src="https://ops.pistacks.com/beacon.js" data-app="clearinvoice-eu"></script>'}
</body>
</html>`;
}
