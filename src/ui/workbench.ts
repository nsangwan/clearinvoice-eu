import { handoffFixes } from "./handoff";
import {
  SAMPLE_BROKEN_XRECHNUNG_XML,
  SAMPLE_SHOPIFY_B2B_ORDER_JSON,
  SAMPLE_STRIPE_INVOICE_JSON,
} from "../ai/samples";
import { CLEARINVOICE_CANONICAL_ORIGIN, GLAMA_CONNECTOR_URL, PISTACK_ORIGIN } from "../distribution";
import { escapeHtml } from "./html";

export function renderWorkbenchPage(origin: string, polarCheckoutUrl: string): string {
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
  <title>ClearInvoice EU — AI Mapper &amp; Deterministic EN 16931 / Factur-X / XRechnung / Peppol Compiler</title>
  <meta name="description" content="Convert messy Stripe, Shopify, CSV, or ERP invoices into 100% deterministic EN 16931 Factur-X PDF/A-3, KoSIT XRechnung 3.0, and Peppol BIS Billing 3.0 XML with penny-exact BR-CO verification and native MCP tools.">
  <link rel="canonical" href="${CLEARINVOICE_CANONICAL_ORIGIN}/">
  <link rel="alternate" hreflang="en" href="${CLEARINVOICE_CANONICAL_ORIGIN}/">
  <link rel="alternate" hreflang="de" href="${CLEARINVOICE_CANONICAL_ORIGIN}/de/e-rechnung-generator">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="ClearInvoice EU">
  <meta property="og:title" content="ClearInvoice EU — Deterministic EN 16931, XRechnung 3.0, Factur-X &amp; Peppol Compiler">
  <meta property="og:description" content="Convert Stripe, Shopify, CSV, or ERP payloads into 41-rule verified EN 16931 XRechnung 3.0 XML, ZUGFeRD / Factur-X PDF/A-3, and Peppol UBL 2.1 for the Jan 1, 2027 mandate.">
  <meta property="og:url" content="${CLEARINVOICE_CANONICAL_ORIGIN}/">
  <style>
    :root {
      --bg: #f4f6fa;
      --surface: #ffffff;
      --surface-alt: #f8fafc;
      --ink: #0b192c;
      --ink-secondary: #344054;
      --muted: #475467;
      --border: #cfd7e3;
      --border-strong: #98a2b3;
      --accent: #1456c2;
      --accent-hover: #0e4299;
      --accent-soft: #eef4ff;
      --ok: #067647;
      --ok-bg: #ecfdf3;
      --ok-border: #abefc6;
      --err: #b42318;
      --err-bg: #fef3f2;
      --err-border: #fecdca;
      --warn: #b54708;
      --warn-bg: #fffaeb;
      --warn-border: #fedf89;
      --code-bg: #0f172a;
      --code-ink: #e2e8f0;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
      background: var(--bg);
      color: var(--ink);
      line-height: 1.5;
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
    /* Top Institutional Header */
    .topbar {
      background: var(--surface);
      border-block-end: 1px solid var(--border);
      padding: 0.75rem 1.25rem;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.85rem;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      text-decoration: none;
      color: var(--ink);
    }
    .brand-mark {
      inline-size: 2.35rem;
      block-size: 2.35rem;
      border-radius: 0.5rem;
      background: var(--ink);
      color: #fff;
      display: grid;
      place-items: center;
      font-weight: 800;
      font-size: 0.92rem;
      letter-spacing: 0.04em;
    }
    .brand-title { font-weight: 700; font-size: 1.05rem; display: block; line-height: 1.2; }
    .brand-sub { font-size: 0.78rem; color: var(--muted); display: block; }
    .topbar-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.6rem;
    }
    .quota-pill {
      font-size: 0.78rem;
      font-weight: 600;
      padding: 0.38rem 0.75rem;
      border-radius: 999px;
      background: var(--surface-alt);
      border: 1px solid var(--border);
      color: var(--ink-secondary);
      font-variant-numeric: tabular-nums;
    }
    .nav-btn {
      text-decoration: none;
      font-size: 0.82rem;
      font-weight: 600;
      color: var(--ink-secondary);
      padding: 0.5rem 0.75rem;
      border-radius: 0.5rem;
      min-block-size: 44px;
      display: inline-flex;
      align-items: center;
    }
    .nav-btn:hover { background: var(--accent-soft); color: var(--accent); }
    /* Actionable descriptive buttons */
    .btn {
      appearance: none;
      border: 1px solid var(--border-strong);
      background: var(--surface);
      color: var(--ink);
      border-radius: 0.55rem;
      padding: 0.6rem 0.9rem;
      font: inherit;
      cursor: pointer;
      text-align: start;
      min-block-size: 48px;
      transition: background 0.14s ease, border-color 0.14s ease, transform 0.08s ease;
      display: inline-flex;
      flex-direction: column;
      justify-content: center;
      gap: 0.12rem;
    }
    .btn:hover:not(:disabled) {
      border-color: var(--accent);
      background: var(--accent-soft);
    }
    .btn:active:not(:disabled) { transform: translateY(1px); }
    .btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .btn:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible, a:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
    .btn-title { font-weight: 700; font-size: 0.86rem; line-height: 1.25; }
    .btn-desc { font-size: 0.74rem; color: var(--muted); font-weight: 400; line-height: 1.3; }
    .btn-primary {
      background: var(--accent);
      border-color: var(--accent);
      color: #ffffff;
    }
    .btn-primary .btn-desc { color: #dbe8ff; }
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
      background: #172a45;
      border-color: #172a45;
    }

    /* Value Banner */
    .mandate-strip {
      background: #0b192c;
      color: #e2e8f0;
      padding: 0.6rem 1.25rem;
      font-size: 0.8rem;
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 0.5rem;
      border-block-end: 1px solid #1e293b;
    }
    .mandate-strip strong { color: #ffffff; }

    /* Split-Pane Workbench Grid */
    .workbench {
      max-inline-size: 96rem;
      margin: 0 auto;
      padding: 1.1rem 1.25rem 2.5rem;
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1.18fr);
      gap: 1.25rem;
      align-items: start;
    }
    @media (width < 1060px) {
      .workbench { grid-template-columns: 1fr; }
    }
    .pane {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 0.8rem;
      padding: 1.25rem;
      box-shadow: 0 1px 3px rgba(11, 25, 44, 0.05);
    }
    .pane-header {
      margin-block-end: 1rem;
      padding-block-end: 0.75rem;
      border-block-end: 1px solid var(--border);
    }
    .pane-header h1, .pane-header h2 {
      margin: 0 0 0.25rem;
      font-size: 1.12rem;
      line-height: 1.3;
    }
    .pane-header p {
      margin: 0;
      font-size: 0.83rem;
      color: var(--muted);
    }

    .upload-action {
      inline-size: 100%;
      align-items: center;
      text-align: center;
      font-weight: 700;
    }
    #file-upload-input:focus-visible + .upload-action {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
    #sample-heading { margin: 1rem 0 0.5rem; font-size: 0.875rem; font-weight: 600; }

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
      padding: .85rem 1.25rem;
      border-bottom: 1px solid var(--border);
    }
    #billing summary { cursor: pointer; color: var(--accent); font-weight: 700; }
    #billing p { margin: .5rem 0; }
    #checkout-success { background: var(--accent-soft); padding: .75rem 1rem; border-radius: .5rem; }
    #license-form { display: flex; flex-wrap: wrap; gap: .65rem; align-items: center; }
    #license-key {
      flex: 1 1 16rem; min-width: 0; max-width: 30rem; padding: .75rem;
      font: inherit; border: 1px solid var(--border-strong); border-radius: .55rem;
    }
    #license-status:empty { display: none; }
    .result-offer {
      background: #10294a;
      color: #fff;
      padding: 1rem 1.1rem;
      margin-block-end: 1rem;
      border-radius: .65rem;
      overflow-wrap: anywhere;
    }
    .result-offer { font-size: .92rem; line-height: 1.5; }
    .result-offer p { margin: .3rem 0 .75rem; color: #e2eeff; }
    .offer-links { display: flex; flex-wrap: wrap; gap: .65rem; }
    #pass-offer { margin-block: 1rem 0; }
    .result-offer ul {
      font-size: .88rem;
      color: #e2eeff;
      padding-inline-start: 1.15rem;
      margin-block: .6rem .9rem;
    }
    .result-offer li + li { margin-block-start: .4rem; }
    .result-offer a {
      display: inline-block;
      padding: .75rem 1rem;
      background: #aeffdf;
      color: #093931;
      border-radius: .4rem;
      font-weight: 700;
      text-decoration: none;
    }
    .result-offer a:hover { text-decoration: underline; }
    .result-offer a:focus-visible { outline: 3px solid white; outline-offset: 3px; }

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
      background: #fffafa;
      border-inline-start: 4px solid var(--err);
      border-radius: 0.5rem;
      padding: 0.75rem 0.9rem;
      font-size: 0.82rem;
    }
    .rule-card.is-warning {
      border-color: var(--warn-border);
      background: var(--warn-bg);
      border-inline-start-color: var(--warn);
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
    .tot-metric span { display: block; font-size: 0.73rem; color: var(--muted); }
    .tot-metric strong { font-size: 1.02rem; color: var(--ink); }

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
  </style>
</head>
<body>
  <div id="live-announcer" aria-live="polite" class="visually-hidden"></div>

  <header class="topbar">
    <a class="brand" href="/" aria-label="ClearInvoice EU Live EN 16931 Compliance Workbench">
      <span class="brand-mark" aria-hidden="true">CI</span>
      <span>
        <span class="brand-title">ClearInvoice EU</span>
        <span class="brand-sub">AI Schema Mapper + 100% Deterministic EN 16931 · Factur-X · XRechnung · Peppol Compiler</span>
      </span>
    </a>
    <div class="topbar-actions">
      <span id="quota-indicator" class="quota-pill" role="status">Sandbox Ledger: 25 / 25 free compiles available</span>
      <a class="nav-btn" href="/de/e-rechnung-generator">DE: E-Rechnung 2027</a>
      <a class="nav-btn" href="/setup">Implementation</a>
      <a class="nav-btn" href="/white-label">White-label</a>
      <a class="nav-btn" href="/pricing">Pricing ($49/mo Pro)</a>
      <a class="nav-btn" href="/docs">Read REST &amp; MCP API Docs</a>
      <button type="button" id="open-api-modal-btn" class="btn btn-dark">
        <span class="btn-title">Provision Sandbox API Key &amp; MCP Config</span>
        <span class="btn-desc">Creates a 25/mo bearer key for Claude, Cursor, or CI</span>
      </button>
    </div>
  </header>

  <details id="billing">
    <summary>Activate Polar License Key</summary>
    <p id="checkout-success" role="status" hidden><strong>Checkout complete.</strong> Paste the CLEU-… key from your Polar receipt or customer portal below to unlock Pro.</p>
    <form id="license-form" method="post">
      <label for="license-key">ClearInvoice EU Pro license key</label>
      <input id="license-key" type="password" placeholder="CLEU-…" autocomplete="off" spellcheck="false" required aria-describedby="license-status">
      <button class="btn btn-dark" type="submit">Activate Pro</button>
    </form>
    <p id="license-status" role="status"></p>
  </details>

  <main class="workbench">
    <!-- LEFT PANE: Messy Input Loader, Dropzone & Conversational Steering -->
    <section class="pane" aria-labelledby="input-pane-heading">
      <div class="pane-header">
        <h1 id="input-pane-heading">1. Map your invoice</h1>
        <p>Paste or drop JSON, CSV, XML or plain text to check your invoice against EN 16931.</p>
      </div>

      <form id="mapper-form" action="/api/v1/map" method="POST" aria-labelledby="input-pane-heading">
        <input type="file" id="file-upload-input" name="payload_file" accept=".json,.xml,.csv,.txt" class="visually-hidden">
        <label for="file-upload-input" class="btn btn-primary upload-action">
          Upload invoice file (JSON / CSV / XML)
        </label>
        <p id="sample-heading">Try a sample without using your free checks</p>
        <div class="sample-grid" role="group" aria-labelledby="sample-heading">
          <button type="button" class="btn" id="sample-stripe-btn">
            <span class="btn-title">Stripe invoice</span>
            <span class="btn-desc">Services billed by the hour</span>
          </button>
          <button type="button" class="btn" id="sample-shopify-btn">
            <span class="btn-title">Shopify order</span>
            <span class="btn-desc">Cross-border sale with shipping</span>
          </button>
          <button type="button" class="btn" id="sample-broken-xml-btn">
            <span class="btn-title">Load sample with errors</span>
            <span class="btn-desc">Find a €0.04 VAT gap in XRechnung XML</span>
          </button>
        </div>
        <div class="field">
          <div class="dropzone-bar">
            <label for="raw-payload-input">Paste or edit invoice data</label>
            <button type="button" class="chip-btn" id="clear-sample-btn" hidden>Clear sample</button>
          </div>
          <span id="raw-payload-hint" class="hint">We process your invoice in memory and never store it.</span>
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
          <legend>Invoice format <small class="term">BT-24</small></legend>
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
                <span>Enforces BR-DE Seller contact &amp; Mod-97 Leitweg-ID</span>
              </label>
            </div>
            <div class="radio-card">
              <input type="radio" id="prof-peppol" name="profile" value="PEPPOL-BIS-3">
              <label for="prof-peppol">
                <strong>Peppol BIS Billing 3.0</strong>
                <span>Enforces Buyer/Order ref &amp; SMP electronic endpoints</span>
              </label>
            </div>
            <div class="radio-card">
              <input type="radio" id="prof-en16931" name="profile" value="EN16931">
              <label for="prof-en16931">
                <strong>Core CEN EN 16931-1</strong>
                <span>Verifies core EU B2B mandatory terms &amp; BR-CO math</span>
              </label>
            </div>
          </div>
        </fieldset>

        <button type="submit" id="run-map-btn" class="btn btn-primary" style="inline-size:100%;">
          <span class="btn-title">Check invoice against EN 16931</span>
          <span class="btn-desc">Standardize units and codes, then check VAT and totals.</span>
        </button>
      </form>

      <!-- Conversational AI Steering Bar -->
      <div class="steering-box">
        <form id="steer-form" action="/api/v1/steer" method="POST" aria-labelledby="steer-heading">
          <div class="field" style="margin-block-end:0.5rem;">
            <label id="steer-heading" for="steer-input">2. Describe an invoice change</label>
            <span id="steer-hint" class="hint">Type an instruction or choose an example to apply it and check the invoice again.</span>
            <div class="preset-chips" role="group" aria-label="One-click steering instruction presets">
              <button type="button" class="chip-btn" data-steer="Apply 20% French TVA, add Buyer Chorus Pro SIRET 73282932000074, and convert line 2 units to hours">
                Apply 20% French TVA + Buyer SIRET 73282932000074 + Line 2 Hours
              </button>
              <button type="button" class="chip-btn" data-steer="Switch to XRechnung, set Leitweg-ID 04011000-1234512345-06, phone +49 30 44019200, and IBAN DE89370400440532013000">
                Fix German XRechnung Contact Phone, Leitweg-ID &amp; Valid Mod-97 IBAN
              </button>
              <button type="button" class="chip-btn" data-steer="Apply VAT reverse charge 0% autoliquidation">
                Switch All Items to 0% Cross-Border VAT Reverse Charge (AE)
              </button>
            </div>
            <input
              type="text"
              id="steer-input"
              name="instruction"
              required
              enterkeyhint="send"
              aria-describedby="steer-hint"
              placeholder="e.g. Set VAT to 20%"
            >
          </div>
          <button type="submit" id="run-steer-btn" class="btn btn-dark" style="inline-size:100%;">
            <span class="btn-title">Apply change &amp; verify invoice</span>
          </button>
        </form>
      </div>
    </section>

    <!-- RIGHT PANE: Deterministic Verification Badge, Rule Cards, Interactive Field Editor & 1-Click Compilers -->
    <section class="pane" aria-labelledby="output-pane-heading">
      <div class="pane-header">
        <h2 id="output-pane-heading">3. Review and download your invoice</h2>
        <p>Review errors, edit invoice details and download Factur-X PDF/A-3, Peppol UBL 2.1, or XRechnung CII XML.</p>
      </div>

      <!-- Live Verification Banner -->
      <div id="verification-banner" class="verification-banner is-valid" role="region" aria-label="Deterministic EN 16931 compliance verification status">
        <div>
          <span id="badge-headline" class="badge-headline">Initializing deterministic EN 16931 engine…</span>
          <span id="badge-sub" class="badge-sub">Loading initial Stripe B2B sample invoice for live verification.</span>
        </div>
        <button type="button" id="quick-repair-btn" class="btn" hidden>
          <span class="btn-title">Repair Penny Arithmetic &amp; Normalize Codes</span>
          <span class="btn-desc">Recalculate VAT and invoice totals</span>
        </button>
      </div>

      <aside class="result-offer" id="action-error-banner" role="alert" hidden aria-live="assertive">
        <strong id="action-error-title">Request could not be completed</strong>
        <p id="action-error-msg"></p>
        <div id="action-error-cta" hidden style="display:flex;gap:0.75rem;flex-wrap:wrap;margin-block-start:0.5rem;">
          <a id="action-error-upgrade" href="${escapeHtml(polarCheckoutUrl)}" data-ops-stage="upgrade_click" data-ops-context="quota-exhausted-inline">Upgrade to ClearInvoice EU Pro ($49/mo) →</a>
          <button type="button" class="chip-btn" id="action-error-activate-btn">Activate Polar License Key</button>
        </div>
      </aside>

      <div id="handoff" hidden>
        <button type="button" class="chip-btn" id="copy-handoff" data-ops-stage="proof_click" data-ops-context="workbench_client_handoff">Copy client handoff summary</button>
        <span class="hint" id="handoff-status" role="status"></span>
      </div>

      <p class="hint" id="sample-offer" hidden>
        Want to check your team’s export? <a href="/setup#intake" data-ops-stage="lead_intent" data-ops-context="workbench_sample_to_setup">Send a redacted real export</a> for a fixed $329 setup check.
      </p>

      <aside class="result-offer" id="error-offer" hidden aria-labelledby="error-summary">
        <strong id="error-summary"></strong>
        <p>Fix the fields below and validate again, or ask us to map your export. The setup form carries over the rule IDs without sending your invoice.</p>
        <a id="error-setup" href="/setup#intake" data-ops-stage="lead_intent" data-ops-context="workbench_own_data_error_to_setup">Request a free setup check →</a>
      </aside>

      <!-- Rule Error / Warning Cards -->
      <div id="rule-cards-container" class="rule-list" aria-live="polite"></div>

      <aside class="result-offer" id="post-run-pro" hidden aria-labelledby="pro-title">
        <strong id="pro-title">ClearInvoice EU Pro ($49/mo)</strong>
        <div id="pro-next"></div>
        <ul>
          <li>Export CSV, Stripe and Shopify batches as a ZIP or automate delivery through a webhook or ERP pipeline.</li>
          <li>Run 10,000 checks or compilations per month across REST API and hosted Streamable HTTP MCP (https://clearinvoice.pistacks.com/mcp) with a dedicated bearer key.</li>
          <li>Compile KoSIT XRechnung 3.0, Factur-X 1.0.07 PDF/A-3 and Peppol BIS 3.0 ahead of Germany’s Jan 1, 2027 E-Rechnungspflicht phase.</li>
        </ul>
        <a href="${escapeHtml(polarCheckoutUrl)}" data-ops-stage="upgrade_click" data-ops-context="post-run-result">Open Polar checkout · $49/mo →</a>
      </aside>

      <!-- Totals Summary Strip -->
      <div class="totals-box" aria-label="Canonical BG-22 Monetary Summation">
        <div class="tot-metric">
          <span>Line Net Sum <small class="term">BT-106</small></span>
          <strong id="tot-line-net">0.00 EUR</strong>
        </div>
        <div class="tot-metric">
          <span>Tax Exclusive <small class="term">BT-109</small></span>
          <strong id="tot-tax-excl">0.00 EUR</strong>
        </div>
        <div class="tot-metric">
          <span>Total VAT <small class="term">BT-110</small></span>
          <strong id="tot-vat">0.00 EUR</strong>
        </div>
        <div class="tot-metric">
          <span>Amount Due <small class="term">BT-115</small></span>
          <strong id="tot-payable">0.00 EUR</strong>
        </div>
      </div>

      <!-- Accessible Tablist -->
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
          <pre id="xml-preview-box" class="xml-preview"><code>Select UBL 2.1 or UN/CEFACT CII above to inspect the deterministic XML output.</code></pre>
        </div>
      </div>

      <!-- 1-Click Deterministic Download Bar -->
      <div class="section-label" style="margin-block-start:1.25rem;">4. Compile &amp; Download Verified Mandate Artifacts</div>
      <div class="download-grid" role="group" aria-label="Deterministic e-invoice artifact compilers">
        <button type="button" id="dl-facturx-btn" class="btn btn-primary">
          <span class="btn-title">Download Factur-X PDF+XML</span>
          <span class="btn-desc">PDF/A-3 invoice with embedded factur-x.xml &amp; XMP EN 16931 metadata</span>
        </button>
        <button type="button" id="dl-ubl-btn" class="btn btn-dark">
          <span class="btn-title">Download Peppol UBL 2.1 XML</span>
          <span class="btn-desc">Zero-empty-tag OASIS UBL 2.1 XML for Peppol BIS 3.0 &amp; XRechnung</span>
        </button>
        <button type="button" id="dl-cii-btn" class="btn btn-dark">
          <span class="btn-title">Download XRechnung CII XML</span>
          <span class="btn-desc">UN/CEFACT D16B CrossIndustryInvoice XML for Factur-X &amp; ZRE</span>
        </button>
      </div>
      <aside class="result-offer" id="pass-offer" hidden aria-labelledby="pass-summary">
        <strong id="pass-summary">0 EN 16931 errors verified. Ready to automate this in production?</strong>
        <p>Request Starter mapping for one export or open Polar checkout for API access. Custom automation is priced separately.</p>
        <div class="offer-links">
          <a id="pass-setup" href="/setup#intake" data-ops-stage="lead_intent" data-ops-context="workbench_own_data_pass_to_setup">Fixed $329 DFY Integration →</a>
          <a href="${escapeHtml(polarCheckoutUrl)}" data-ops-stage="upgrade_click" data-ops-context="workbench_own_data_pass_to_api">Self-Serve API ($49/mo) →</a>
        </div>
      </aside>
    </section>
  </main>

  <div class="mandate-strip">
    <span><strong>2026–2027 EU Mandate Engine:</strong> France Factur-X 1.0.07 (PDF/A-3 + CII) · Germany KoSIT XRechnung 3.0 (BR-DE + Leitweg-ID) · Peppol BIS Billing 3.0 (UBL 2.1)</span>
    <span><strong>Zero LLM Math Hallucinations:</strong> AI maps messy schemas; deterministic TypeScript verifies penny-exact <code>BR-CO-*</code> &amp; ISO 13616 IBAN Mod-97.</span>
  </div>

  <footer class="site-footer">
    <span>ClearInvoice EU by <a href="${PISTACK_ORIGIN}">PiStack</a> — Deterministic EN 16931 Compliance Infrastructure on Cloudflare Workers</span>
    <nav aria-label="Footer legal and developer links" style="margin-block-start:0.4rem;">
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
  </footer>

  <!-- Native Modal Dialog for Sandbox API Key & MCP Configuration -->
  <dialog id="api-key-dialog" closedby="any" aria-labelledby="api-key-dialog-title">
    <div class="dialog-body">
      <h1 id="api-key-dialog-title">Instant Sandbox API Key &amp; Streamable HTTP MCP Setup</h1>
      <p style="font-size:0.86rem;color:var(--muted);margin-block-start:0;">Provision a dedicated SQLite Durable Object workspace ledger with <strong>25 free EN 16931 validations/compilations per month</strong>. Connect Claude Desktop, Cursor, or your ERP backend in 30 seconds.</p>

      <form id="create-key-form" action="/api/v1/keys" method="POST">
        <div class="field">
          <label for="key-label-input">Workspace / Pipeline Key Label</label>
          <span id="key-label-hint" class="hint">Identifies this key in your workspace audit trail (for example "Stripe EU Billing Worker")</span>
          <input type="text" id="key-label-input" name="label" value="Sandbox MCP &amp; ERP Key" required maxlength="80" aria-describedby="key-label-hint" autofocus>
        </div>
        <button type="submit" id="generate-key-submit-btn" class="btn btn-primary" style="inline-size:100%;">
          <span class="btn-title">Generate Live Bearer API Key Now</span>
          <span class="btn-desc">Creates a SHA-256 hashed key in your isolated BillingLedgerDO and reveals the secret once</span>
        </button>
        <p id="key-error-msg" class="hint" role="alert" hidden style="color:#b91c1c;margin-block-start:0.5rem;"></p>
      </form>

      <div id="provisioned-key-output" hidden style="margin-block-start:1rem;">
        <div class="field">
          <label for="revealed-api-key">Your Live Bearer API Key (Copy now — stored only as SHA-256 hash)</label>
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
        <span class="btn-desc">Returns focus to the EN 16931 Workbench (or press Esc)</span>
      </button>
    </form>
  </dialog>

  <script type="module">
    const ORIGIN = ${JSON.stringify(origin)};
    const SAMPLES = ${initialSamplesJson};

    let currentInvoice = null;
    let currentValidation = null;
    let currentApiKey = localStorage.getItem("clearinvoice_api_key") || "";

    const announcer = document.getElementById("live-announcer");
    const announce = (msg) => {
      if (!announcer) return;
      announcer.textContent = "";
      setTimeout(() => { announcer.textContent = msg; }, 80);
    };

    const authHeaders = (extra = {}) => {
      const h = { "Content-Type": "application/json", ...extra };
      if (currentApiKey) h["Authorization"] = "Bearer " + currentApiKey;
      return h;
    };

    const billing = document.getElementById("billing");
    const confirmation = document.getElementById("checkout-success");
    if (new URLSearchParams(location.search).get("checkout") === "success") {
      billing.open = true;
      confirmation.hidden = false;
    }
    fetch("/api/v1/quota", { headers: authHeaders() })
      .then(res => res.ok ? res.json() : null)
      .then(data => updateQuotaBadge(data?.quota))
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
      const el = document.getElementById("quota-indicator");
      el.textContent = \`Ledger (\${quota.plan.toUpperCase()}): \${quota.quotaRemaining} / \${quota.quotaLimit} compiles left\`;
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

    function trackAction(event) {
      // Skip beacon.js delegation when tracking directly with a fallback.
      const stage = event.currentTarget.dataset.opsStage;
      event.stopPropagation();
      const context = event.currentTarget.dataset.opsContext;
      if (typeof window.PiStackOps?.track === "function") {
        window.PiStackOps.track(stage, context);
        return;
      }
      const body = JSON.stringify({ app: "clearinvoice-eu", kind: "funnel", stage, route: location.pathname, context });
      const endpoint = "https://ops.pistacks.com/v1/beacon";
      if (!navigator.sendBeacon?.(endpoint, body)) {
        fetch(endpoint, { method: "POST", body, keepalive: true }).catch(() => {});
      }
    }

    document.querySelectorAll('[data-ops-stage="upgrade_click"], [data-ops-stage="lead_intent"]').forEach(link => link.addEventListener("click", trackAction));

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
        ? subject + " passed. Run the same checks on your next batch."
        : "Fix the flagged fields in " + subject + " before sending. Check every invoice in your next batch.";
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

    function editorField(err) {
      // The local validator also uses BR-DE-17 for Leitweg-ID checks.
      if (err.fieldPath === "buyerReference") return "ed-buyer-ref";
      if (err.fieldPath === "payment" || err.fieldPath?.startsWith("payment.")) return "ed-iban";
      return Object.hasOwn(ruleFields, err.ruleId) ? ruleFields[err.ruleId] : null;
    }

    document.getElementById("rule-cards-container").addEventListener("click", (event) => {
      const button = event.target.closest(".jump-field-btn");
      if (!button) return;
      const target = document.getElementById(button.dataset.targetField);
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
        ? "Upgrade or activate a license to check more invoices this month. Samples are still free."
        : (data && data.message) || fallbackMsg;
      if (data && data.quota) updateQuotaBadge(data.quota);
      if (actionErrorTitle) {
        actionErrorTitle.textContent = isQuota
          ? "Monthly free own-data quota reached (25 / 25 used)"
          : "Request could not be completed";
      }
      if (actionErrorMsg) actionErrorMsg.textContent = msg;
      if (actionErrorCta) actionErrorCta.hidden = !isQuota;
      if (actionErrorBanner) actionErrorBanner.hidden = false;
      if (!currentInvoice) {
        const banner = document.getElementById("verification-banner");
        if (banner) banner.className = "verification-banner is-invalid";
        document.getElementById("badge-headline").textContent = isQuota
          ? "Upgrade to verify more own-data invoices"
          : "Verification paused";
        document.getElementById("badge-sub").textContent = msg;
      }
      announce(msg);
    }

    function hideOffers() {
      hideActionError();
      handoff.hidden = true;
      document.getElementById("sample-offer").hidden = true;
      document.getElementById("error-offer").hidden = true;
      document.getElementById("pass-offer").hidden = true;
      document.getElementById("post-run-pro").hidden = true;
    }

    function renderOffers(rep) {
      hideOffers();
      if (currentIsSample) {
        document.getElementById("sample-offer").hidden = false;
        return;
      }
      const profile = encodeURIComponent(rep.profile);
      const count = rep.errors.length;
      if (count > 0) {
        const rules = [...new Set(rep.errors.map(error => error.ruleId))].slice(0, 5);
        document.getElementById("error-summary").textContent =
          "Your export hit " + count + " EN 16931 error" + (count === 1 ? "" : "s") + " (" + rules.join(", ") + ").";
        document.getElementById("error-setup").href =
          "/setup?source=workbench&profile=" + profile + "&errors=" + rules.map(encodeURIComponent).join(",") + "#intake";
        document.getElementById("error-offer").hidden = false;
      } else if (rep.valid === true) {
        document.getElementById("pass-setup").href = "/setup?source=workbench_pass&profile=" + profile + "#intake";
        document.getElementById("pass-offer").hidden = false;
      }
    }

    function renderState(data) {
      if (data.invoice) currentInvoice = data.invoice;
      if (data.validation) currentValidation = data.validation;
      if (data.quota) updateQuotaBadge(data.quota);
      if (!currentInvoice || !currentValidation) return;

      const inv = currentInvoice;
      const rep = currentValidation;
      const ccy = inv.currencyCode ?? "";

      // Banner
      const banner = document.getElementById("verification-banner");
      const headline = document.getElementById("badge-headline");
      const sub = document.getElementById("badge-sub");
      const repairBtn = document.getElementById("quick-repair-btn");

      if (rep.valid) {
        banner.className = "verification-banner is-valid";
        headline.textContent = \`✓ 0 Errors · \${rep.rulesChecked} Deterministic \${rep.profile} Rules Verified\`;
        sub.textContent = \`Invoice totals, VAT and codes verified at \${rep.checkedAt.slice(11, 19)} UTC. Ready for 1-click XML & Factur-X PDF/A-3 download.\`;
        repairBtn.hidden = true;
      } else {
        banner.className = "verification-banner is-invalid";
        headline.textContent = \`✕ \${rep.errors.length} Rule Violation\${rep.errors.length === 1 ? "" : "s"} Detected (\${rep.profile} · \${rep.rulesChecked} Rules Checked)\`;
        sub.textContent = "Inspect exact failing Business Terms below, repair arithmetic in 1 click, or steer in plain English.";
        repairBtn.hidden = false;
      }

      renderOffers(rep);
      handoff.hidden = false;
      handoffStatus.textContent = "Share the result, fixes and setup link without invoice details.";

      // Rule Cards
      const cardsEl = document.getElementById("rule-cards-container");
      cardsEl.innerHTML = "";
      for (const err of rep.errors) {
        const field = editorField(err);
        const card = document.createElement("div");
        card.className = "rule-card";
        card.innerHTML = \`
          <div class="rule-meta">
            <span class="rule-tag">\${escapeClient(err.ruleId)}</span>
            <span class="rule-tag">\${escapeClient(err.btCode)}</span>
            <span style="color:var(--muted);font-size:0.76rem;">Field: <code>\${escapeClient(err.fieldPath)}</code></span>
            <button type="button" class="chip-btn" style="margin-inline-start:auto;min-block-size:32px;padding:0.25rem 0.55rem;" data-ops-report data-ops-rule="\${escapeAttr(err.ruleId)}" data-ops-detail="\${escapeAttr(err.ruleId + ' (' + err.btCode + '): ' + err.message)}">Flag edge case for auto-fix — reports this rule rejection to PiStack engineering</button>
          </div>
          <div>\${escapeClient(err.message)}</div>
          <div class="rule-fix">Deterministic Fix: \${escapeClient(err.remediation || err.fixSuggestion)}</div>
          \${field ? \`<button type="button" class="jump-field-btn" data-target-field="\${field}">Fix field →</button>\` : ""}
        \`;
        cardsEl.appendChild(card);
      }
      for (const warn of rep.warnings || []) {
        const card = document.createElement("div");
        card.className = "rule-card is-warning";
        card.innerHTML = \`
          <div class="rule-meta">
            <span class="rule-tag">ADVISORY · \${escapeClient(warn.ruleId)}</span>
            <span class="rule-tag">\${escapeClient(warn.btCode)}</span>
          </div>
          <div>\${escapeClient(warn.message)}</div>
          <div class="rule-fix">Recommendation: \${escapeClient(warn.fixSuggestion)}</div>
        \`;
        cardsEl.appendChild(card);
      }

      // Totals Strip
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
          <td data-label="VAT %"><input class="cell-input" type="text" inputmode="decimal" data-line="\${idx}" data-key="taxPercent" aria-label="Line \${idx + 1} VAT percentage" value="\${escapeAttr(String(ln.taxPercent ?? 0))}"></td>
          <td data-label="Line Net" style="font-weight:700;">\${Number(ln.lineNetAmount || 0).toFixed(2)}</td>
        \`;
        tbody.appendChild(tr);
      });

      // Verifier Turns & Gaps
      if (data.verificationTurns) {
        const tc = document.getElementById("turns-trace-container");
        tc.innerHTML = '<div class="section-label">3-Turn Verifier Self-Correction Trace</div>' +
          data.verificationTurns.map((t) => \`
            <div class="rule-card \${t.valid ? "is-warning" : ""}" style="border-inline-start-color:\${t.valid ? "var(--ok)" : "var(--accent)"};background:var(--surface-alt);border-color:var(--border);margin-block-end:0.5rem;">
              <strong>Turn \${t.turn} (\${escapeClient(t.strategy)})</strong> — \${t.errorCount} error(s) remaining
              <div style="font-size:0.8rem;color:var(--muted);">\${escapeClient(t.notes)}</div>
            </div>
          \`).join("");
      }
      if (data.humanInputGaps) {
        const gc = document.getElementById("gaps-container");
        gc.innerHTML = '<div class="section-label">Non-Hallucinated Human-Input Gaps</div>' +
          (data.humanInputGaps.length === 0
            ? '<p style="font-size:0.84rem;color:var(--ok);font-weight:600;">Zero missing party, IBAN, or routing fields detected.</p>'
            : data.humanInputGaps.map((g) => \`
                <div class="rule-card is-warning" style="margin-block-end:0.5rem;">
                  <div class="rule-meta"><span class="rule-tag">\${escapeClient(g.ruleId)}</span><span class="rule-tag">\${escapeClient(g.btCode)}</span></div>
                  <div>\${escapeClient(g.reason)}</div>
                  <div class="rule-fix">How to supply: \${escapeClient(g.howToProvide)}</div>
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
      next.buyer.name = document.getElementById("ed-buyer-name").value.trim();
      const bvat = document.getElementById("ed-buyer-vat").value.trim();
      if (bvat) next.buyer.vatId = bvat; else delete next.buyer.vatId;
      const bsiret = document.getElementById("ed-buyer-siret").value.trim();
      if (bsiret) {
        next.buyer.legalRegistrationId = bsiret;
        next.buyer.legalRegistrationScheme = "0002";
      } else {
        delete next.buyer.legalRegistrationId;
      }

      const iban = document.getElementById("ed-iban").value.trim();
      next.payment = next.payment || { meansCode: "58", paymentTerms: "Net 30 days" };
      if (iban) {
        next.payment.iban = iban;
        next.payment.meansCode = "58";
      } else {
        delete next.payment.iban;
      }

      document.querySelectorAll("#lines-tbody .cell-input").forEach((inp) => {
        const idx = Number(inp.dataset.line);
        const key = inp.dataset.key;
        if (!next.lines[idx]) return;
        if (key === "quantity" || key === "unitPrice" || key === "taxPercent") {
          next.lines[idx][key] = Number(inp.value);
          if (key === "taxPercent") {
            next.lines[idx].taxCategory = Number(inp.value) > 0 ? "S" : (next.lines[idx].taxCategory === "S" ? "Z" : next.lines[idx].taxCategory);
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
    function markEdited() {
      currentIsSample = false;
      hideOffers();
    }
    editorForm.addEventListener("input", markEdited);
    editorForm.addEventListener("change", markEdited);

    let activeMap;
    window.addEventListener("pagehide", () => activeMap?.abort());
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

    async function runMapPayload(rawText, preserveXmlErrors = false, isSample = matchesSample(rawText), initialPreview = false) {
      hideOffers();
      clearSample.hidden = !isSample;
      activeMap?.abort();
      const controller = activeMap = new AbortController();
      const btn = document.getElementById("run-map-btn");
      btn.disabled = true;
      try {
        const profile = getSelectedProfile();
        const res = await fetch("/api/v1/map", {
          signal: controller.signal,
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify({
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
        if (controller.signal.aborted) return;
        currentIsSample = isSample;
        renderState(data);
        announce(
          data.validation.valid
            ? \`Verified 0 errors across \${data.validation.rulesChecked} rules.\`
            : \`Detected \${data.validation.errors.length} EN 16931 rule violations.\`
        );
      } catch {
        if (!controller.signal.aborted) announce("Mapping failed. Check your connection and try again.");
      } finally {
        if (activeMap === controller) btn.disabled = false;
      }
    }

    // Sample Loaders
    const payloadInput = document.getElementById("raw-payload-input");
    const clearSample = document.getElementById("clear-sample-btn");
    clearSample.addEventListener("click", () => {
      if (matchesSample(payloadInput.value)) payloadInput.value = "";
      clearSample.hidden = true;
      handoff.hidden = true;
      payloadInput.focus();
    });
    payloadInput.addEventListener("input", () => { clearSample.hidden = true; handoff.hidden = true; });
    document.getElementById("sample-stripe-btn").addEventListener("click", () => {
      setSelectedProfile("FACTUR-X");
      payloadInput.value = JSON.stringify(SAMPLES.stripe, null, 2);
      runMapPayload(payloadInput.value, false, true);
    });

    document.getElementById("sample-shopify-btn").addEventListener("click", () => {
      setSelectedProfile("PEPPOL-BIS-3");
      payloadInput.value = JSON.stringify(SAMPLES.shopify, null, 2);
      runMapPayload(payloadInput.value, false, true);
    });

    document.getElementById("sample-broken-xml-btn").addEventListener("click", () => {
      setSelectedProfile("XRECHNUNG");
      payloadInput.value = SAMPLES.brokenXrechnungXml;
      runMapPayload(payloadInput.value, true, true);
    });

    // Drag & drop + File Upload
    const fileInput = document.getElementById("file-upload-input");
    fileInput.addEventListener("change", async () => {
      const f = fileInput.files?.[0];
      if (!f) return;
      payloadInput.value = await f.text();
      runMapPayload(payloadInput.value, f.name.endsWith(".xml"));
    });
    payloadInput.addEventListener("dragover", (e) => {
      e.preventDefault();
      payloadInput.classList.add("dropzone-active");
    });
    payloadInput.addEventListener("dragleave", () => payloadInput.classList.remove("dropzone-active"));
    payloadInput.addEventListener("drop", async (e) => {
      e.preventDefault();
      payloadInput.classList.remove("dropzone-active");
      const f = e.dataTransfer?.files?.[0];
      if (f) {
        payloadInput.value = await f.text();
        runMapPayload(payloadInput.value, f.name.endsWith(".xml"));
      }
    });

    // Form Submits
    document.getElementById("mapper-form").addEventListener("submit", (e) => {
      e.preventDefault();
      runMapPayload(payloadInput.value, false);
    });

    // Steering Form (with IME isComposing check per Modern Web Guidance)
    const steerInput = document.getElementById("steer-input");
    steerInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.isComposing) {
        e.preventDefault();
      }
    });
    document.querySelectorAll("[data-steer]").forEach((chip) => {
      chip.addEventListener("click", () => {
        steerInput.value = chip.getAttribute("data-steer");
        document.getElementById("steer-form").requestSubmit();
      });
    });

    document.getElementById("steer-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!currentInvoice) return;
      const btn = document.getElementById("run-steer-btn");
      btn.disabled = true;
      try {
        const res = await fetch("/api/v1/steer", {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify({
            isSample: currentIsSample, invoice: currentInvoice,
            instruction: steerInput.value,
            profile: getSelectedProfile(),
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          showActionError(data, "Steering failed.", res.status);
          return;
        }
        if (data.invoice?.profile) setSelectedProfile(data.invoice.profile);
        renderState(data);
        announce((data.appliedActions || []).join(". "));
      } finally {
        btn.disabled = false;
      }
    });

    // Field Editor Submit (Recalculate + Validate) & Raw Validate
    async function submitValidation(recalculate) {
      const edited = syncFormEditsIntoInvoice();
      if (!edited) return;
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
      if (!res.ok) {
        showActionError(data, "Validation failed.", res.status);
        return;
      }
      renderState(data);
      announce(
        data.validation.valid
          ? "All edited fields passed deterministic EN 16931 verification."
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
    document.getElementById("quick-repair-btn").addEventListener("click", () => {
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
      const edited = syncFormEditsIntoInvoice() || currentInvoice;
      if (!edited) return;
      const res = await fetch("/api/v1/compile", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          isSample: currentIsSample, invoice: edited,
          profile: getSelectedProfile(),
          format,
          allowInvalidDraft: true,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showActionError(err, "Compilation failed.", res.status);
        return;
      }
      showPro(res.headers.get("X-Invoice-Valid") === "true", format === "facturx-pdf" ? "Factur-X PDF" : format.toUpperCase() + " XML");
      const remaining = res.headers.get("X-Quota-Remaining");
      const limit = res.headers.get("X-Quota-Limit");
      if (remaining !== null && limit !== null) {
        document.getElementById("quota-indicator").textContent =
          \`Ledger: \${remaining} / \${limit} compiles left\`;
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

    // Boot with URL query params (?sample=stripe|shopify|broken-xml&profile=XRECHNUNG|FACTUR-X|PEPPOL-BIS-3|EN16931) or default Stripe sample
    const bootParams = new URLSearchParams(window.location.search);
    const requestedProfile = (bootParams.get("profile") || "").toUpperCase();
    if (["FACTUR-X", "XRECHNUNG", "PEPPOL-BIS-3", "EN16931"].includes(requestedProfile)) {
      setSelectedProfile(requestedProfile);
    }
    const requestedSample = (bootParams.get("sample") || "stripe").toLowerCase();
    if (requestedSample === "shopify") {
      if (!requestedProfile) setSelectedProfile("FACTUR-X");
      payloadInput.value = JSON.stringify(SAMPLES.shopify, null, 2);
    } else if (requestedSample === "broken-xml" || requestedSample === "broken") {
      if (!requestedProfile) setSelectedProfile("XRECHNUNG");
      payloadInput.value = SAMPLES.brokenXrechnungXml;
    } else {
      payloadInput.value = JSON.stringify(SAMPLES.stripe, null, 2);
    }
    runMapPayload(payloadInput.value, requestedSample === "broken-xml" || requestedSample === "broken", true, true);
  </script>
  ${localPreview ? "" : '<script defer src="https://ops.pistacks.com/beacon.js" data-app="clearinvoice-eu"></script>'}
</body>
</html>`;
}
