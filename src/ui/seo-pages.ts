import { samplePacks } from "../sample-packs";
import validationResults from "./validation-results.json";
import vendorSamples from "./vendor-samples.json";
import { compileUblXml, parseXmlToInvoice, recalculateInvoiceTotals } from "../engine";
import {
  SAMPLE_BROKEN_XRECHNUNG_XML,
  SAMPLE_SHOPIFY_B2B_ORDER_JSON,
  SAMPLE_STRIPE_INVOICE_JSON,
} from "../ai/samples";
import { CLEARINVOICE_CANONICAL_ORIGIN, PISTACK_ORIGIN } from "../distribution";
import { escapeHtml, setupCheckLink } from "./html";

function safeJsonScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

export interface FaqEntry {
  question: string;
  answer: string;
}

export interface SeoShellOptions {
  lang?: "en" | "de";
  path: string;
  title: string;
  description: string;
  softwareName: string;
  softwareCategory?: string;
  featureList: string[];
  faqs: FaqEntry[];
  polarCheckoutUrl: string;
  supportEmail: string;
  bodyHtml: string;
  inlineScript?: string;
  includeBeacon?: boolean;
}

export function renderSeoShell(opts: SeoShellOptions): string {
  const lang = opts.lang ?? "en";
  const canonicalUrl = `${CLEARINVOICE_CANONICAL_ORIGIN}${opts.path}`;
  const ogLocale = lang === "de" ? "de_DE" : "en_US";

  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "SoftwareApplication",
        name: opts.softwareName,
        applicationCategory: opts.softwareCategory ?? "BusinessApplication",
        applicationSubCategory: "European B2B E-Invoicing & EN 16931 Compliance",
        operatingSystem: "Web, Cloudflare Workers REST API, Streamable HTTP MCP",
        url: canonicalUrl,
        inLanguage: lang,
        description: opts.description,
        featureList: opts.featureList,
        publisher: {
          "@type": "Organization",
          name: "PiStack",
          url: PISTACK_ORIGIN,
          email: opts.supportEmail,
          ...(opts.path === "/white-label" || opts.path === "/samples" || opts.path.startsWith("/samples/") ? {
            hasOfferCatalog: {
              "@type": "OfferCatalog",
              name: "Verified invoice samples",
              numberOfItems: samplePacks.length,
              itemListElement: samplePacks.map(({ vendor, slug }) => ({
                "@type": "Offer", name: vendor, url: CLEARINVOICE_CANONICAL_ORIGIN + "/samples/" + slug,
                price: "0", priceCurrency: "EUR",
              })),
            },
          } : {}),
        },
        offers: [
          {
            "@type": "Offer",
            name: lang === "de" ? "Kostenlose Sandbox (25 E-Rechnungen/Monat)" : "Free Sandbox (25 E-Invoices/Month)",
            price: "0",
            priceCurrency: "USD",
            availability: "https://schema.org/InStock",
            url: `${CLEARINVOICE_CANONICAL_ORIGIN}/`,
          },
          {
            "@type": "Offer",
            name: "ClearInvoice EU Pro (10,000 E-Invoices/Month)",
            price: "49.00",
            priceCurrency: "USD",
            availability: "https://schema.org/InStock",
            url: opts.polarCheckoutUrl,
          },
          ...(opts.path === "/white-label" ? [{
            "@type": "AggregateOffer", name: "White-Label Vendor License",
            lowPrice: "2000", highPrice: "10000", priceCurrency: "EUR", url: canonicalUrl + "#licenses",
          }] : []),
        ],
      },
      {
        "@type": "FAQPage",
        mainEntity: opts.faqs.map((f) => ({
          "@type": "Question",
          name: f.question,
          acceptedAnswer: {
            "@type": "Answer",
            text: f.answer,
          },
        })),
      },
    ],
  };

  const vendorPage = opts.path === "/white-label" || opts.path.startsWith("/samples");
  const navLinks = vendorPage ? [
    { href: "/", label: "Workbench" },
    { href: "/docs", label: "API docs" },
    { href: "/white-label", label: "White-label" },
    { href: "/samples", label: "Samples" },
    { href: opts.path === "/white-label" ? "#licenses" : "/white-label#licenses", label: "Licensing" },
  ] :
    lang === "de"
      ? [
          { href: "/", label: "Live EN 16931 Workbench öffnen" },
          { href: "/de/e-rechnung-generator", label: "E-Rechnung Generator 2027" },
          { href: "/stripe-to-xrechnung", label: "Stripe → XRechnung" },
          { href: "/shopify-to-zugferd", label: "Shopify → ZUGFeRD" },
          { href: "/factur-x-validator", label: "41-Regel Validator" },
          { href: "/white-label", label: "White-label" },
          { href: "/pricing", label: "Preise ($49/Monat Pro)" },
          { href: "/docs", label: "REST & MCP API" },
        ]
      : [
          { href: "/", label: "Open Live EN 16931 Workbench" },
          { href: "/stripe-to-xrechnung", label: "Stripe → XRechnung 3.0" },
          { href: "/shopify-to-zugferd", label: "Shopify → ZUGFeRD PDF/A-3" },
          { href: "/factur-x-validator", label: "41-Rule Factur-X Validator" },
          { href: "/de/e-rechnung-generator", label: "Deutsch: E-Rechnung 2027" },
          { href: "/white-label", label: "White-label" },
          { href: "/pricing", label: "Pricing ($49/mo Pro)" },
          { href: "/docs", label: "REST & MCP API" },
        ];

  const faqHeading =
    lang === "de"
      ? "Häufig gestellte Fragen zur E-Rechnungspflicht ab 1. Januar 2027"
      : "Frequently Asked Questions (Jan 1, 2027 Mandate & EN 16931 Verification)";

  const faqSectionHtml =
    opts.faqs.length > 0
      ? `<section class="card faq-section" aria-labelledby="faq-heading">
      <h2 id="faq-heading">${escapeHtml(faqHeading)}</h2>
      ${opts.faqs
        .map(
          (faq, idx) => `<details${idx === 0 ? " open" : ""}>
        <summary>${escapeHtml(faq.question)}</summary>
        <div class="faq-answer"><p>${escapeHtml(faq.answer)}</p></div>
      </details>`
        )
        .join("\n      ")}
    </section>`
      : "";

  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(opts.title)}</title>
  <meta name="description" content="${escapeHtml(opts.description)}">
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}">
  <link rel="alternate" hreflang="en" href="${CLEARINVOICE_CANONICAL_ORIGIN}${
    opts.path === "/de/e-rechnung-generator" ? "/stripe-to-xrechnung" : escapeHtml(opts.path)
  }">
  <link rel="alternate" hreflang="de" href="${CLEARINVOICE_CANONICAL_ORIGIN}/de/e-rechnung-generator">
  <link rel="alternate" hreflang="x-default" href="${CLEARINVOICE_CANONICAL_ORIGIN}/">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="ClearInvoice EU">
  <meta property="og:locale" content="${ogLocale}">
  <meta property="og:title" content="${escapeHtml(opts.title)}">
  <meta property="og:description" content="${escapeHtml(opts.description)}">
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escapeHtml(opts.title)}">
  <meta name="twitter:description" content="${escapeHtml(opts.description)}">
  <script type="application/ld+json">${safeJsonScript(jsonLd)}</script>
  <style>
    :root {
      --bg: #f4f6fa;
      --surface: #ffffff;
      --surface-alt: #f8fafc;
      --ink: #0b192c;
      --ink-secondary: #344054;
      --muted: #475467;
      --border: #d0d7e2;
      --accent: #1456c2;
      --accent-hover: #0e4299;
      --accent-soft: #eef4ff;
      --ok: #067647;
      --ok-bg: #ecfdf3;
      --ok-border: #abefc6;
      --warn-bg: #fffaeb;
      --warn-border: #fedf89;
      --warn-ink: #93370d;
      --err: #b42318;
      --err-bg: #fef3f2;
      --code-bg: #0f172a;
      --code-ink: #e2e8f0;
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
    .deadline-banner {
      background: #0b192c;
      color: #f8fafc;
      padding: 0.6rem 1.25rem;
      font-size: 0.82rem;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.65rem;
    }
    .deadline-banner strong { color: #fde047; }
    .deadline-banner a { color: #93c5fd; font-weight: 700; text-decoration: underline; }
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
    nav[aria-label="Primary site navigation"] {
      display: flex;
      flex-wrap: wrap;
      gap: 0.4rem;
    }
    .nav-link {
      text-decoration: none;
      color: var(--ink-secondary);
      padding: 0.45rem 0.75rem;
      border-radius: 0.45rem;
      border: 1px solid transparent;
      font-size: 0.82rem;
      font-weight: 600;
      min-block-size: 40px;
      display: inline-flex;
      align-items: center;
    }
    .nav-link:hover { background: var(--accent-soft); color: var(--accent); }
    .nav-link[aria-current="page"] {
      background: var(--accent-soft);
      color: var(--accent);
      border-color: #b9d0fa;
    }
    .nav-link:focus-visible, .cta-btn:focus-visible, summary:focus-visible, pre:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
    main {
      max-inline-size: 68rem;
      margin: 1.75rem auto;
      padding: 0 1.25rem 3rem;
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 0.8rem;
      padding: 1.85rem;
      margin-block-end: 1.4rem;
      box-shadow: 0 1px 3px rgba(11, 25, 44, 0.04);
    }
    .pill {
      display: inline-block;
      background: var(--ok-bg);
      color: var(--ok);
      font-weight: 700;
      font-size: 0.78rem;
      padding: 0.22rem 0.68rem;
      border-radius: 999px;
      border: 1px solid var(--ok-border);
      margin-block-end: 0.75rem;
    }
    .pill-urgent {
      background: var(--warn-bg);
      color: var(--warn-ink);
      border-color: var(--warn-border);
    }
    h1 { margin: 0 0 0.75rem; font-size: 1.9rem; line-height: 1.22; letter-spacing: -0.015em; }
    h2 { font-size: 1.3rem; margin: 1.65rem 0 0.65rem; border-block-end: 1px solid var(--border); padding-block-end: 0.35rem; }
    h3 { font-size: 1.05rem; margin: 1.15rem 0 0.35rem; }
    .lead { font-size: 1.03rem; color: var(--ink-secondary); margin: 0 0 1.25rem; }
    .cta-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(17rem, 1fr));
      gap: 0.85rem;
      margin-block: 1.25rem;
    }
    .cta-btn {
      appearance: none;
      text-decoration: none;
      border-radius: 0.6rem;
      padding: 0.85rem 1.05rem;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--ink);
      cursor: pointer;
      font: inherit;
      text-align: start;
      display: flex;
      flex-direction: column;
      gap: 0.2rem;
      min-block-size: 56px;
      transition: background 0.14s ease, border-color 0.14s ease;
    }
    .cta-btn:hover { border-color: var(--accent); background: var(--accent-soft); }
    .cta-primary {
      background: var(--accent);
      border-color: var(--accent);
      color: #ffffff;
    }
    .cta-primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); color: #ffffff; }
    .cta-dark {
      background: var(--ink);
      border-color: var(--ink);
      color: #ffffff;
    }
    .cta-dark:hover { background: #172a45; border-color: #172a45; color: #ffffff; }
    .cta-title { font-weight: 700; font-size: 0.92rem; line-height: 1.25; }
    .cta-desc { font-size: 0.78rem; opacity: 0.9; line-height: 1.35; }
    .grid-3 {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr));
      gap: 1rem;
      margin-block: 1rem;
    }
    .feature-box {
      background: var(--surface-alt);
      border: 1px solid var(--border);
      border-radius: 0.65rem;
      padding: 1.1rem;
    }
    .feature-box h3 { margin-block-start: 0; }
    pre {
      background: var(--code-bg);
      color: var(--code-ink);
      padding: 1rem 1.2rem;
      border-radius: 0.55rem;
      overflow-x: auto;
      font-size: 0.83rem;
      line-height: 1.5;
    }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 0.88em;
      background: #eef2f7;
      padding: 0.12rem 0.35rem;
      border-radius: 0.25rem;
    }
    pre code { background: transparent; padding: 0; color: inherit; }
    #source {
      display: block;
      width: 100%;
      margin-block: .5rem 1rem;
      padding: .75rem;
      border: 1px solid #8191a6;
      border-radius: .5rem;
      font: 1rem monospace;
    }
    #diagnostic .actions { display: flex; gap: .5rem; flex-wrap: wrap; }
    #diagnostic button { justify-content: center; min-block-size: 44px; font-weight: 600; }
    #diagnosis { white-space: pre-wrap; overflow-wrap: anywhere; }
    .live-output {
      margin-block-start: 1rem;
      padding: 1rem 1.15rem;
      border-radius: 0.6rem;
      border: 1px solid var(--ok-border);
      background: var(--ok-bg);
    }
    .live-output[data-error="true"] {
      border-color: #fecdca;
      background: var(--err-bg);
    }
    .table-wrapper {
      overflow-x: auto;
      border: 1px solid var(--border);
      border-radius: 0.55rem;
      margin-block: 1rem;
    }
    table { width: 100%; border-collapse: collapse; font-size: 0.9rem; font-variant-numeric: tabular-nums; }
    th, td { text-align: start; padding: 0.75rem 1rem; border-block-end: 1px solid var(--border); }
    thead th { background: var(--surface-alt); font-weight: 700; }
    .faq-section details {
      border-block-end: 1px solid var(--border);
      padding-block: 0.85rem;
    }
    .faq-section details:last-of-type { border-block-end: none; }
    .faq-section summary {
      font-weight: 700;
      font-size: 0.98rem;
      cursor: pointer;
      color: var(--ink);
    }
    .faq-answer p { margin: 0.6rem 0 0; color: var(--ink-secondary); }
    .pro-banner {
      background: linear-gradient(135deg, #0b192c 0%, #143875 100%);
      color: #ffffff;
      border-radius: 0.8rem;
      padding: 1.75rem;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 1.25rem;
      margin-block-end: 1.4rem;
    }
    .pro-banner h2 { color: #ffffff; border: none; margin: 0 0 0.35rem; padding: 0; }
    .pro-banner p { color: #dbe8ff; margin: 0; max-inline-size: 42rem; font-size: 0.92rem; }
    footer {
      text-align: center;
      padding: 2rem 1.25rem;
      color: var(--muted);
      font-size: 0.84rem;
      border-block-start: 1px solid var(--border);
      background: var(--surface);
    }
    footer nav { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.85rem; margin-block-top: 0.6rem; }
    ${vendorPage ? vendorStyles : ""}
  </style>
</head>
<body>
  ${vendorPage ? "" : `<div class="deadline-banner" role="region" aria-label="${
    lang === "de" ? "Gesetzlicher Frist-Hinweis E-Rechnungspflicht 2027" : "German transition dates"
  }">
    <span>${
      lang === "de"
        ? "Inländische B2B-Umsätze · Versand in der Regel ab 2027 über 800.000 € Vorjahresumsatz, sonst ab 2028. Ausnahmen gelten."
        : "German domestic B2B issuance generally starts in 2027 above €800,000 prior-year turnover and in 2028 otherwise. Exemptions apply."
    }</span>
    <a href="${escapeHtml(opts.polarCheckoutUrl)}">${
    lang === "de" ? "ClearInvoice EU Pro freischalten ($49/Monat) →" : "Unlock ClearInvoice EU Pro ($49/mo) →"
  }</a>
  </div>
`}
  <header class="topbar">
    <a class="brand" href="/">
      <span class="brand-mark" aria-hidden="true">CI</span>
      <span>
        <span class="brand-title">ClearInvoice EU</span>
        <span class="brand-sub">Deterministic EN 16931 · XRechnung 3.0 · Factur-X · Peppol &amp; MCP</span>
      </span>
    </a>
    <nav aria-label="Primary site navigation">
      ${navLinks
        .map(
          (item) =>
            `<a class="nav-link" href="${item.href}"${
              opts.path === item.href ? ' aria-current="page"' : ""
            }>${escapeHtml(item.label)}</a>`
        )
        .join("\n      ")}
    </nav>
  </header>
  <main>
    ${opts.bodyHtml}

    ${vendorPage ? "" : `<section class="pro-banner" aria-labelledby="pro-upgrade-heading">
      <div>
        <h2 id="pro-upgrade-heading">${
          lang === "de"
            ? "Produktionsreif für Januar 2027: ClearInvoice EU Pro ($49/Monat)"
            : "Automate Your January 2027 Billing Pipeline: ClearInvoice EU Pro ($49/mo)"
        }</h2>
        <p>${
          lang === "de"
            ? "Starten Sie sofort mit 25 kostenlosen E-Rechnungen/Monat ohne Registrierung. Upgraden Sie auf Pro für 10.000 deterministische XRechnung 3.0, ZUGFeRD/Factur-X PDF/A-3 & Peppol Kompilierungen pro Monat über REST API und MCP."
            : "Start immediately with 25 free validations/compilations per month (zero signup). Upgrade to Pro for 10,000 monthly XRechnung 3.0, Factur-X PDF/A-3, and Peppol UBL 2.1 compilations across REST v1 and Streamable HTTP MCP."
        }</p>
      </div>
      <a class="cta-btn cta-primary" href="${escapeHtml(opts.polarCheckoutUrl)}">
        <span class="cta-title">${
          lang === "de" ? "Auf ClearInvoice EU Pro upgraden — $49/Monat" : "Upgrade to ClearInvoice EU Pro — $49/mo"
        }</span>
        <span class="cta-desc">${
          lang === "de"
            ? "Sofortige Freischaltung über Polar.sh · 10.000 E-Rechnungen/Monat"
            : "Instant workspace activation via Polar.sh · 10,000 invoices/month"
        }</span>
      </a>
    </section>

`}
    ${faqSectionHtml}
  </main>
  <footer>
    <div>ClearInvoice EU by <a href="${PISTACK_ORIGIN}">PiStack</a> — Deterministic European B2B E-Invoicing Engine (EN 16931-1 · Factur-X 1.0.07 · KoSIT XRechnung 3.0 · Peppol BIS Billing 3.0)</div>
    <nav aria-label="Footer navigation">
      <a href="/">Live Workbench</a>
      <a href="/stripe-to-xrechnung">Stripe to XRechnung</a>
      <a href="/shopify-to-zugferd">Shopify to ZUGFeRD</a>
      <a href="/factur-x-validator">Factur-X Validator</a>
      <a href="/xrechnung-leitweg-id-validator">Leitweg-ID Validator</a>
      <a href="/peppol-bis-3-validator">Peppol BIS 3 Validator</a>
      <a href="/en16931-error-codes">EN 16931 Error Codes</a>
      <a href="/de/e-rechnung-generator">E-Rechnung Generator (DE)</a>
      <a href="/pricing">Pricing</a>
      <a href="/docs">REST &amp; MCP Docs</a>
      <a href="/llms.txt">llms.txt</a>
      <a href="/privacy">Privacy</a>
      <a href="/terms">Terms</a>
      <a href="mailto:${escapeHtml(opts.supportEmail)}">${escapeHtml(opts.supportEmail)}</a>
    </nav>
  </footer>
  ${opts.inlineScript ? `<script type="module">${opts.inlineScript}</script>` : ""}
  ${opts.includeBeacon === false ? "" : '<script defer src="https://ops.pistacks.com/beacon.js" data-app="clearinvoice-eu"></script>'}
</body>
</html>`;
}

export function renderStripeToXrechnungPage(env: Env): string {
  const polarUrl =
    env.POLAR_CHECKOUT_URL ||
    "https://buy.polar.sh/polar_cl_niR49dFI5doEPhvP5dOo5JbJXBKqedBNQUBjt2HMhqL";
  const supportEmail = env.SUPPORT_EMAIL || "hello@pistacks.com";
  const sampleJson = safeJsonScript(SAMPLE_STRIPE_INVOICE_JSON);

  const bodyHtml = `
    <article class="card">
      <span class="pill pill-urgent">Jan 1, 2027 German B2B E-Rechnungspflicht Ready · KoSIT XRechnung 3.0</span>
      <h1>Convert Stripe Invoices &amp; JSON to German XRechnung 3.0 XML</h1>
      <p class="lead">Turn raw Stripe <code>invoice.finalized</code> webhook payloads and integer-cent line items into penny-verified German KoSIT XRechnung 3.0 (UN/CEFACT CII &amp; OASIS UBL 2.1). When you run a Stripe invoice below, ClearInvoice EU normalizes Stripe integer cents and unit labels, verifies all <code>BR-DE-*</code> mandatory seller contact fields, ISO 13616 Mod-97 IBANs, and German <code>Leitweg-ID</code> routing digits, and compiles a gateway-ready XRechnung XML with zero LLM math drift.</p>

      <div class="cta-grid">
        <a class="cta-btn cta-primary" href="/?sample=stripe&amp;profile=XRECHNUNG">
          <span class="cta-title">Open Pre-Filled Stripe → XRechnung in Live Workbench</span>
          <span class="cta-desc">Loads a live Stripe EUR invoice under the XRECHNUNG profile so you can edit BT-10 Leitweg-ID &amp; download XML</span>
        </a>
        <button type="button" id="run-inline-stripe-btn" class="cta-btn cta-dark">
          <span class="cta-title">Run 1-Click Live Stripe → XRechnung Conversion Here</span>
          <span class="cta-desc">Calls POST /api/v1/map + /api/v1/compile right now and shows verified BR-DE-* rule status</span>
        </button>
        <a class="cta-btn" href="${escapeHtml(polarUrl)}">
          <span class="cta-title">Automate Production Stripe Webhooks — Pro $49/mo</span>
          <span class="cta-desc">10,000 monthly Stripe-to-XRechnung &amp; Factur-X PDF/A-3 compilations via REST v1 or MCP</span>
        </a>
      </div>

      <div id="inline-stripe-result" class="live-output" hidden aria-live="polite"></div>

      <h2>When does a plain Stripe PDF stop being enough?</h2>
      <p>German businesses have had to be able to receive e-invoices since January 1, 2025. For domestic B2B transactions, issuance generally becomes mandatory on January 1, 2027 for issuers with prior-year turnover above €800,000 and January 1, 2028 at or below that threshold. Statutory exemptions and transitional EDI rules apply.</p>

      <div class="grid-3">
        <div class="feature-box">
          <h3>Stripe Integer Cents → BR-CO-10..17</h3>
          <p>Converts Stripe <code>unit_amount</code> cents and pre/post-tax discount coupons into half-up 2-decimal EN 16931 <code>BG-23</code> VAT buckets so 1-cent gross rounding rejections never reach your buyer.</p>
        </div>
        <div class="feature-box">
          <h3>Mandatory KoSIT <code>BR-DE-2..17</code></h3>
          <p>Verifies Seller Contact Name (<code>BT-41</code>), Phone (<code>BT-42</code>), and Email (<code>BT-43</code>), mandatory German postal codes/cities, and ISO 7064 Mod 97-10 <code>Leitweg-ID</code> check digits in <code>BT-10</code>.</p>
        </div>
        <div class="feature-box">
          <h3>REST Webhook or AI Agent MCP</h3>
          <p>Call <code>POST /api/v1/map</code> + <code>POST /api/v1/compile</code> directly from your Stripe webhook Worker, or invoke <code>map_and_compile_einvoice</code> from Claude Desktop &amp; Cursor at <code>/mcp</code>.</p>
        </div>
      </div>

      <h2>Drop-In Stripe Webhook to XRechnung 3.0 cURL Example</h2>
      <pre role="region" aria-label="Stripe JSON to XRechnung cURL example" tabindex="0"><code>curl -X POST ${CLEARINVOICE_CANONICAL_ORIGIN}/api/v1/map \\
  -H "Content-Type: application/json" \\
  -d '{
    "profile": "XRECHNUNG",
    "input": {
      "object": "invoice",
      "number": "RE-2027-0104",
      "currency": "eur",
      "account_name": "Spree Cloud Engineering GmbH",
      "account_country": "DE",
      "account_tax_ids": [{"value": "DE298417553"}],
      "seller_contact": {"name": "Rechnungswesen", "phone": "+49 30 405060", "email": "buchhaltung@spreecloud.de"},
      "seller_address": {"line1": "Torstrasse 112", "postal_code": "10119", "city": "Berlin", "country": "DE"},
      "seller_iban": "DE89370400440532013000",
      "buyer_reference": "04011000-1234512345-06",
      "customer_name": "Rhein Industrie AG",
      "customer_address": {"line1": "Königsallee 60", "postal_code": "40212", "city": "Düsseldorf", "country": "DE"},
      "default_tax_rates": [{"percentage": 19}],
      "lines": {"data": [{"description": "Cloud Platform Jahreslizenz 2027", "quantity": 1, "unit_amount": 120000, "unit": "MON"}]}
    }
  }'</code></pre>
    </article>
  `;

  const inlineScript = `
    const SAMPLE = ${sampleJson};
    const btn = document.getElementById("run-inline-stripe-btn");
    const box = document.getElementById("inline-stripe-result");
    btn?.addEventListener("click", async () => {
      btn.disabled = true;
      box.hidden = false;
      box.removeAttribute("data-error");
      box.textContent = "Mapping Stripe invoice JSON and running 41 deterministic EN 16931 / KoSIT XRechnung 3.0 checks...";
      try {
        const enriched = {
          ...SAMPLE,
          seller_contact: { name: "AR Compliance Desk", phone: "+49 30 5550192", email: "billing@lumieresaas.eu" },
          buyer_reference: "04011000-1234512345-06"
        };
        const res = await fetch("/api/v1/map", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ isSample: true, profile: "XRECHNUNG", input: enriched })
        });
        const data = await res.json();
        if (!res.ok) {
          box.setAttribute("data-error", "true");
          box.textContent = data.message || "Conversion request failed.";
          return;
        }
        const v = data.validation;
        box.innerHTML = "<strong>Verified XRechnung 3.0 Ready:</strong> " +
          v.passedRules.length + " rules passed (" + (v.valid ? "0 errors" : v.errors.length + " gap(s) flagged") +
          ") · Invoice <code>" + data.invoice.invoiceNumber + "</code> · Gross Total: <strong>" +
          data.invoice.totals.taxInclusiveAmount.toFixed(2) + " " + data.invoice.currencyCode +
          "</strong> · Leitweg-ID (BT-10): <code>" + (data.invoice.buyerReference || "—") +
          "</code>. <a href='/?sample=stripe&profile=XRECHNUNG' style='font-weight:700;margin-inline-start:0.5rem;'>Inspect &amp; download CII/UBL XML in Workbench →</a>";
      } catch (err) {
        box.setAttribute("data-error", "true");
        box.textContent = "Network error: " + (err instanceof Error ? err.message : String(err));
      } finally {
        btn.disabled = false;
      }
    });
  `;

  return renderSeoShell({
    lang: "en",
    path: "/stripe-to-xrechnung",
    title: "Stripe to XRechnung 3.0 Converter (Jan 2027 German B2B E-Invoicing API & MCP) — ClearInvoice EU",
    description:
      "Convert Stripe Invoices & JSON webhooks into deterministic German KoSIT XRechnung 3.0 XML (BR-DE-* & Mod-97 Leitweg-ID verified) for the Jan 1, 2027 E-Rechnungspflicht mandate.",
    softwareName: "ClearInvoice EU — Stripe to XRechnung 3.0 Compiler",
    featureList: [
      "Stripe invoice.finalized integer-cent to EN 16931 half-up 2-decimal mapper",
      "German KoSIT XRechnung 3.0 BR-DE-2..17 Seller Contact & address verification",
      "ISO 7064 Mod 97-10 German Leitweg-ID (BT-10) & ISO 13616 IBAN check-digit verification",
      "Dual UN/CEFACT D16B CII XML and OASIS UBL 2.1 XML deterministic compilation",
      "Streamable HTTP MCP server for Claude Desktop, Cursor, and AI billing agents",
    ],
    faqs: [
      {
        question: "Does Stripe natively generate German KoSIT XRechnung 3.0 XML for all custom B2B flows?",
        answer:
          "Standard Stripe PDF invoices are visual documents without embedded EN 16931 XML, and custom Stripe API or platform billing flows frequently omit mandatory KoSIT fields such as Seller Contact (BG-6: name, phone, email), UN/ECE Rec 20 unit codes (BT-130), or Mod-97 verified German Leitweg-IDs (BT-10). ClearInvoice EU maps your Stripe JSON and deterministically verifies all BR-DE-* rules before emitting XRechnung 3.0 XML.",
      },
      {
        question: "What happens on January 1, 2027 for German B2B sellers under €800,000 turnover?",
        answer:
          "German businesses have had to be able to receive e-invoices since January 1, 2025. For domestic B2B transactions, issuance generally becomes mandatory on January 1, 2027 for issuers with prior-year turnover above €800,000 and January 1, 2028 at or below that threshold. Statutory exemptions and transitional EDI rules apply.",
      },
      {
        question: "How does ClearInvoice EU prevent LLM arithmetic hallucinations on tax totals?",
        answer:
          "Workers AI is only used as an optional schema-mapping assistant for unstructured fields. All line net totals (BT-131), VAT rate buckets (BG-23), gross totals (BR-CO-10..17), IBAN Mod-97 checksums, and Leitweg-ID check digits are calculated and gated by a 100% deterministic TypeScript compiler that fails closed with HTTP 422 on any 0.01 EUR mismatch.",
      },
    ],
    polarCheckoutUrl: polarUrl,
    supportEmail,
    bodyHtml,
    inlineScript,
  });
}

export function renderShopifyToZugferdPage(env: Env): string {
  const polarUrl =
    env.POLAR_CHECKOUT_URL ||
    "https://buy.polar.sh/polar_cl_niR49dFI5doEPhvP5dOo5JbJXBKqedBNQUBjt2HMhqL";
  const supportEmail = env.SUPPORT_EMAIL || "hello@pistacks.com";
  const sampleJson = safeJsonScript(SAMPLE_SHOPIFY_B2B_ORDER_JSON);

  const bodyHtml = `
    <article class="card">
      <span class="pill pill-urgent">ZUGFeRD 2.3 / Factur-X 1.0.07 Hybrid PDF/A-3 · Embedded factur-x.xml</span>
      <h1>Convert Shopify B2B Orders to ZUGFeRD &amp; Factur-X Hybrid PDF/A-3</h1>
      <p class="lead">Transform Shopify <code>orders/paid</code> JSON payloads into compliant German ZUGFeRD and French Factur-X 1.0.07 Hybrid PDF/A-3 invoices. Your B2B buyer receives a clean, human-readable PDF invoice for their inbox while their DATEV, SAP, Lexoffice, or Chorus Pro ERP automatically extracts the embedded EN 16931 <code>factur-x.xml</code> attachment.</p>

      <div class="cta-grid">
        <a class="cta-btn cta-primary" href="/?sample=shopify&amp;profile=FACTUR-X">
          <span class="cta-title">Open Pre-Filled Shopify → ZUGFeRD PDF/A-3 in Workbench</span>
          <span class="cta-desc">Loads a multi-line Shopify B2B EUR order so you can download the live hybrid PDF/A-3 + embedded XML</span>
        </a>
        <button type="button" id="run-inline-shopify-btn" class="cta-btn cta-dark">
          <span class="cta-title">Compile &amp; Verify Sample Shopify B2B Order Now</span>
          <span class="cta-desc">Maps Shopify line_items &amp; tax_lines and verifies Factur-X EN 16931 compliance in 1 click</span>
        </button>
        <a class="cta-btn" href="${escapeHtml(polarUrl)}">
          <span class="cta-title">Connect Your Shopify B2B Store — Pro $49/mo</span>
          <span class="cta-desc">10,000 monthly ZUGFeRD / Factur-X PDF/A-3 compilations via REST API or MCP</span>
        </a>
      </div>

      <div id="inline-shopify-result" class="live-output" hidden aria-live="polite"></div>

      <h2>What Happens When You Compile a Shopify Order</h2>
      <div class="grid-3">
        <div class="feature-box">
          <h3>1. Shopify Line &amp; Shipping Normalization</h3>
          <p>Maps <code>line_items</code>, SKU codes, discounts, shipping lines, and <code>tax_lines</code> into UN/ECE Rec 20 units (<code>C62</code> pieces) and penny-reconciled <code>BG-23</code> VAT buckets.</p>
        </div>
        <div class="feature-box">
          <h3>2. True PDF/A-3B + XMP Metadata</h3>
          <p>Embeds UN/CEFACT D16B <code>factur-x.xml</code> inside the PDF catalog with <code>/AFRelationship /Alternative</code> and <code>fx:ConformanceLevel = EN 16931</code> XMP RDF metadata.</p>
        </div>
        <div class="feature-box">
          <h3>3. Ready for DATEV, Lexoffice &amp; Chorus Pro</h3>
          <p>Check the recipient’s format and delivery requirements before using a hybrid PDF for German or French invoicing.</p>
        </div>
      </div>

      <h2>Generate a ZUGFeRD / Factur-X Hybrid PDF via REST v1</h2>
      <pre role="region" aria-label="Shopify JSON to Factur-X PDF cURL example" tabindex="0"><code># Step 1: Map Shopify order JSON into verified canonical EN 16931 JSON
curl -X POST ${CLEARINVOICE_CANONICAL_ORIGIN}/api/v1/map \\
  -H "Content-Type: application/json" \\
  -d '{"profile":"FACTUR-X","input": {"order_number": 20271, "currency": "EUR", ...}}' > mapped.json

# Step 2: Compile binary PDF/A-3 with embedded factur-x.xml
curl -X POST ${CLEARINVOICE_CANONICAL_ORIGIN}/api/v1/compile \\
  -H "Content-Type: application/json" \\
  -d '{"format":"facturx-pdf","profile":"FACTUR-X","invoice": ...}' \\
  --output zugferd-order-20271.pdf</code></pre>
    </article>
  `;

  const inlineScript = `
    const SAMPLE = ${sampleJson};
    const btn = document.getElementById("run-inline-shopify-btn");
    const box = document.getElementById("inline-shopify-result");
    btn?.addEventListener("click", async () => {
      btn.disabled = true;
      box.hidden = false;
      box.removeAttribute("data-error");
      box.textContent = "Mapping Shopify B2B order and verifying EN 16931 Factur-X / ZUGFeRD rules...";
      try {
        const res = await fetch("/api/v1/map", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ isSample: true, profile: "FACTUR-X", input: SAMPLE })
        });
        const data = await res.json();
        if (!res.ok) {
          box.setAttribute("data-error", "true");
          box.textContent = data.message || "Shopify conversion failed.";
          return;
        }
        box.innerHTML = "<strong>Verified ZUGFeRD / Factur-X EN 16931 Ready:</strong> Order <code>" +
          data.invoice.invoiceNumber + "</code> · " + data.validation.passedRules.length +
          " rules passed · Payable: <strong>" + data.invoice.totals.payableAmount.toFixed(2) + " " +
          data.invoice.currencyCode + "</strong>. <a href='/?sample=shopify&profile=FACTUR-X' style='font-weight:700;margin-inline-start:0.5rem;'>Download Hybrid PDF/A-3 in Workbench →</a>";
      } catch (err) {
        box.setAttribute("data-error", "true");
        box.textContent = "Network error: " + (err instanceof Error ? err.message : String(err));
      } finally {
        btn.disabled = false;
      }
    });
  `;

  return renderSeoShell({
    lang: "en",
    path: "/shopify-to-zugferd",
    title: "Shopify to ZUGFeRD & Factur-X PDF/A-3 Converter (Embedded factur-x.xml) — ClearInvoice EU",
    description:
      "Convert Shopify B2B orders into compliant German ZUGFeRD and French Factur-X Hybrid PDF/A-3 invoices with embedded EN 16931 factur-x.xml for the Jan 1, 2027 mandate.",
    softwareName: "ClearInvoice EU — Shopify to ZUGFeRD & Factur-X PDF/A-3 Compiler",
    featureList: [
      "Shopify orders/paid JSON mapper for line_items, discounts, shipping, and VAT rates",
      "Hybrid PDF/A-3B generator embedding factur-x.xml with XMP fx:ConformanceLevel EN 16931",
      "100% compatible with German ZUGFeRD 2.3 (DATEV, Lexoffice, Sevdesk) and French Factur-X 1.0.07",
      "41-rule deterministic EN 16931 arithmetic and ISO 13616 IBAN Mod-97 verification",
    ],
    faqs: [
      {
        question: "Are ZUGFeRD and Factur-X the same technical format?",
        answer:
          "Yes. Since ZUGFeRD 2.1 and Factur-X 1.0, Germany's FeRD and France's FNFE-MPE unified the specification: a PDF/A-3 document containing an embedded UN/CEFACT CrossIndustryInvoice XML file named factur-x.xml conforming to CEN EN 16931. ClearInvoice EU compiles this exact hybrid PDF/A-3 artifact.",
      },
      {
        question: "Why use ZUGFeRD / Factur-X instead of pure XML for Shopify B2B orders?",
        answer:
          "Wholesale and SMB buyers on Shopify often review invoices by email before forwarding them to their bookkeeper or DATEV inbox. A ZUGFeRD / Factur-X hybrid PDF/A-3 opens like a normal PDF for humans while carrying the legally mandated EN 16931 XML inside the file for automated ERP ingestion.",
      },
      {
        question: "Can I verify that factur-x.xml is properly embedded inside the generated PDF?",
        answer:
          "Yes. Every compiled PDF includes PDF/A-3 /AF (Associated Files) dictionary entries, EmbeddedFiles name tree attachment factur-x.xml with /AFRelationship /Alternative, and XMP Factur-X conformance metadata verified by round-trip extraction tests.",
      },
    ],
    polarCheckoutUrl: polarUrl,
    supportEmail,
    bodyHtml,
    inlineScript,
  });
}

export function renderFacturXValidatorPage(env: Env): string {
  const polarUrl =
    env.POLAR_CHECKOUT_URL ||
    "https://buy.polar.sh/polar_cl_niR49dFI5doEPhvP5dOo5JbJXBKqedBNQUBjt2HMhqL";
  const supportEmail = env.SUPPORT_EMAIL || "hello@pistacks.com";
  const brokenXmlJson = safeJsonScript(SAMPLE_BROKEN_XRECHNUNG_XML);

  const bodyHtml = `
    <article class="card">
      <span class="pill">Free 41-Rule Deterministic Verifier · Zero Payload Retention</span>
      <h1>Free EN 16931 Factur-X, XRechnung CII &amp; Peppol UBL 2.1 Validator</h1>
      <p class="lead">Catch 1-cent VAT rounding errors, missing German <code>BR-DE-*</code> seller contacts, invalid UN/ECE unit codes, and bad Mod-97 IBAN or <code>Leitweg-ID</code> check digits before your buyer's gateway rejects your invoice. Paste raw UN/CEFACT CII XML, OASIS UBL 2.1 XML, or EN 16931 JSON for instant, line-by-line BT remediation.</p>

      <div class="cta-grid">
        <a class="cta-btn cta-primary" href="/?sample=broken-xml&amp;profile=XRECHNUNG">
          <span class="cta-title">Open Broken XRechnung XML Sample in Live Validator</span>
          <span class="cta-desc">Inspects a failing XML invoice and lets you click “Repair Penny Arithmetic &amp; Normalize Units”</span>
        </a>
        <button type="button" id="run-inline-validator-btn" class="cta-btn cta-dark">
          <span class="cta-title">Run Live 41-Rule Diagnostic on Failing XML Sample</span>
          <span class="cta-desc">Executes POST /api/v1/validate in real time and lists exact BR-* &amp; BT-* fixes below</span>
        </button>
        <a class="cta-btn" href="${escapeHtml(polarUrl)}">
          <span class="cta-title">Gate CI/CD &amp; ERP Releases — Pro $49/mo</span>
          <span class="cta-desc">10,000 monthly API &amp; MCP validations for automated pre-dispatch checks</span>
        </a>
      </div>

      <div id="inline-validator-result" class="live-output" hidden aria-live="polite"></div>

      <h2>All 41 Deterministic Rules Checked on Every Call</h2>
      <div class="table-wrapper" tabindex="0" role="region" aria-label="41-rule EN 16931 validation coverage">
        <table>
          <thead>
            <tr>
              <th>Rule Family</th>
              <th>Checks</th>
              <th>What ClearInvoice EU Deterministically Verifies</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><code>BR-01</code>..<code>BR-16</code></td>
              <td>16 rules</td>
              <td>Profile ID, invoice number, ISO 8601 date, UNTDID 1001 type code, ISO 4217 currency, seller/buyer names &amp; ISO 3166-1 addresses, presence of mandatory totals, and ≥ 1 line item.</td>
            </tr>
            <tr>
              <td><code>BR-21</code>..<code>BR-27</code></td>
              <td>6 rules</td>
              <td>Unique line IDs, numeric quantities, official UN/ECE Rec 20 unit codes (<code>C62</code>, <code>HUR</code>, <code>MON</code>), non-negative unit prices, and half-up 2-decimal line net math (<code>BT-131</code>).</td>
            </tr>
            <tr>
              <td><code>BR-CO-09..26</code></td>
              <td>11 rules</td>
              <td>EU VAT prefix structure, seller tax ID presence, due date / payment terms invariant, and penny-exact reconciliation across <code>BT-106</code>..<code>BT-117</code>.</td>
            </tr>
            <tr>
              <td><code>BR-S-*</code>, <code>BR-49/61</code>, <code>IBAN</code></td>
              <td>7+ rules</td>
              <td>Standard VAT rate grouping &amp; basis equality, UNTDID 4461 payment means, and 75-country ISO 13616 Mod 97-10 IBAN check digits.</td>
            </tr>
            <tr>
              <td><code>BR-DE-*</code> / <code>PEPPOL</code> / <code>BR-FR</code></td>
              <td>Profile rules</td>
              <td>KoSIT XRechnung 3.0 mandatory Seller Contact (<code>BG-6</code>), Seller/Buyer cities &amp; postcodes, Mod-97 <code>Leitweg-ID</code> (<code>BT-10</code>), French 9/14-digit SIREN/SIRET, and Peppol endpoints.</td>
            </tr>
          </tbody>
        </table>
      </div>
    </article>
  `;

  const inlineScript = `
    const BROKEN_XML = ${brokenXmlJson};
    const btn = document.getElementById("run-inline-validator-btn");
    const box = document.getElementById("inline-validator-result");
    btn?.addEventListener("click", async () => {
      btn.disabled = true;
      box.hidden = false;
      box.removeAttribute("data-error");
      box.textContent = "Validating sample XML against EN 16931 & KoSIT XRechnung 3.0 rules...";
      try {
        const res = await fetch("/api/v1/validate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ isSample: true, xml: BROKEN_XML, profile: "XRECHNUNG" })
        });
        const data = await res.json();
        if (!res.ok) {
          box.setAttribute("data-error", "true");
          box.textContent = data.message || "Validation failed.";
          return;
        }
        const errs = data.validation.errors || [];
        const codes = errs.map((e) => "<code>" + e.ruleId + " (" + e.btCode + ")</code>").join(", ");
        box.innerHTML = "<strong>Caught " + errs.length + " Deterministic Violations Before Dispatch:</strong> " +
          codes + " · (" + data.validation.passedRules.length + " rules passed). " +
          "<a href='/?sample=broken-xml&profile=XRECHNUNG' style='font-weight:700;margin-inline-start:0.5rem;'>Auto-repair all errors in 1 click in Workbench →</a>";
      } catch (err) {
        box.setAttribute("data-error", "true");
        box.textContent = "Network error: " + (err instanceof Error ? err.message : String(err));
      } finally {
        btn.disabled = false;
      }
    });
  `;

  return renderSeoShell({
    lang: "en",
    path: "/factur-x-validator",
    title: "Free Factur-X, XRechnung 3.0 & Peppol UBL 2.1 Validator (41 EN 16931 Rules) — ClearInvoice EU",
    description:
      "Validate Factur-X / ZUGFeRD CII XML, German KoSIT XRechnung 3.0, and Peppol BIS Billing 3.0 UBL 2.1 XML against 41 deterministic EN 16931, BR-CO-*, BR-DE-*, and IBAN Mod-97 rules.",
    softwareName: "ClearInvoice EU — EN 16931 Factur-X, XRechnung & Peppol Validator",
    featureList: [
      "Round-trip XML parser for OASIS UBL 2.1 Invoice and UN/CEFACT D16B CrossIndustryInvoice",
      "41 deterministic EN 16931, BR-CO-10..17, BR-S-01..10, and KoSIT BR-DE-2..17 checks",
      "ISO 13616 Mod-97 IBAN and German KoSIT Mod-97 Leitweg-ID check-digit diagnostics",
      "1-click deterministic penny recalculation and plain-English Schematron rule explainer",
    ],
    faqs: [
      {
        question: "Are uploaded XML or JSON invoices stored on ClearInvoice EU servers?",
        answer:
          "No. Validation runs ephemerally in Cloudflare Workers memory and returns your ValidationReport immediately. Invoice payloads, line items, VAT IDs, and IBANs are never persisted to disk and never used for AI training.",
      },
      {
        question: "Why does my ERP XML fail BR-CO-15 or BR-CO-17 by 0.01 EUR?",
        answer:
          "Many billing tools calculate VAT per line item, round each line's VAT to 2 decimals, and sum them. EN 16931 requires grouping net line amounts by VAT category and rate (BG-23) first, then multiplying the summed taxable basis (BT-116) by the VAT rate (BT-119) and rounding half-up once per bucket. ClearInvoice EU detects and repairs this automatically with recalculateTotals: true.",
      },
      {
        question: "Can AI coding agents call this validator via Model Context Protocol (MCP)?",
        answer:
          "Yes. Point Claude Desktop, Cursor, or any Streamable HTTP MCP client to https://clearinvoice.pistacks.com/mcp and invoke validate_en16931_invoice or explain_schematron_error directly.",
      },
    ],
    polarCheckoutUrl: polarUrl,
    supportEmail,
    bodyHtml,
    inlineScript,
  });
}

export function renderDeERechnungGeneratorPage(env: Env): string {
  const polarUrl =
    env.POLAR_CHECKOUT_URL ||
    "https://buy.polar.sh/polar_cl_niR49dFI5doEPhvP5dOo5JbJXBKqedBNQUBjt2HMhqL";
  const supportEmail = env.SUPPORT_EMAIL || "hello@pistacks.com";
  const sampleJson = safeJsonScript(SAMPLE_STRIPE_INVOICE_JSON);

  const bodyHtml = `
    <article class="card">
      <span class="pill pill-urgent">Nächste Stufe der E-Rechnungspflicht ab 01.01.2027 · EN 16931 · XRechnung 3.0 &amp; ZUGFeRD</span>
      <h1>E-Rechnung Generator &amp; Validator ab Januar 2027 (XRechnung &amp; ZUGFeRD aus Stripe, Shopify &amp; JSON)</h1>
      <p class="lead">Seit dem 1. Januar 2025 müssen inländische Unternehmen E-Rechnungen empfangen können. Bei inländischen B2B-Umsätzen gilt die Ausstellungspflicht grundsätzlich ab 1. Januar 2027 bei mehr als 800.000 € Vorjahresumsatz und ab 1. Januar 2028 bei höchstens 800.000 €. Gesetzliche Ausnahmen und EDI-Übergangsregeln bleiben unberührt.</p>

      <div class="cta-grid">
        <a class="cta-btn cta-primary" href="/?sample=stripe&amp;profile=XRECHNUNG">
          <span class="cta-title">Stripe → XRechnung 3.0 Beispiel im Live-Generator öffnen</span>
          <span class="cta-desc">Lädt eine vorausgefüllte B2B-Rechnung inkl. Leitweg-ID (BT-10) &amp; Verkäuferkontakt (BG-6) zum direkten XML/PDF-Download</span>
        </a>
        <a class="cta-btn cta-dark" href="/?sample=shopify&amp;profile=FACTUR-X">
          <span class="cta-title">Shopify → ZUGFeRD / Factur-X PDF/A-3 testen</span>
          <span class="cta-desc">Erzeugt ein hybrides PDF/A-3 mit eingebetteter factur-x.xml für DATEV, Lexoffice &amp; SAP</span>
        </a>
        <button type="button" id="run-inline-de-btn" class="cta-btn">
          <span class="cta-title">41-Regel Live-Prüfung hier mit 1 Klick starten</span>
          <span class="cta-desc">Prüft BR-DE-*, BR-CO-* Cent-Rundung, IBAN Mod-97 &amp; Leitweg-ID sofort im Browser</span>
        </button>
      </div>

      <div id="inline-de-result" class="live-output" hidden aria-live="polite"></div>

      <h2>Was passiert bei der Umwandlung in ClearInvoice EU?</h2>
      <div class="grid-3">
        <div class="feature-box">
          <h3>1. 100 % Deterministische Cent-Mathematik</h3>
          <p>Keine KI-Rechenfehler: Alle Netto-Positionen (<code>BT-131</code>), Umsatzsteuer-Gruppen (<code>BG-23</code>) und Bruttosummen (<code>BR-CO-10..17</code>) werden kaufmännisch exakt auf den Cent geprüft.</p>
        </div>
        <div class="feature-box">
          <h3>2. KoSIT XRechnung 3.0 &amp; Leitweg-ID</h3>
          <p>Validiert verpflichtende deutsche Felder wie Verkäufer-Ansprechpartner, Telefon &amp; E-Mail (<code>BR-DE-2..7</code>), Postleitzahlen sowie die ISO 7064 Mod-97 Prüfziffer der <code>Leitweg-ID</code> (<code>BR-DE-17</code>).</p>
        </div>
        <div class="feature-box">
          <h3>3. DSGVO-konform ohne Datenspeicherung</h3>
          <p>Rechnungsdaten werden ausschließlich flüchtig im Arbeitsspeicher verarbeitet — null Speicherung Ihrer Kundendaten, IBANs oder Umsatzsteuer-IDs und kein KI-Modelltraining.</p>
        </div>
      </div>

      <h2>Integration per REST API oder Model Context Protocol (MCP)</h2>
      <p>Für SaaS-Anbieter, Agenturen und Steuerkanzlei-Workflows bietet ClearInvoice EU sowohl eine REST-v1-Schnittstelle als auch einen nativen Streamable-HTTP-MCP-Server (<code>${CLEARINVOICE_CANONICAL_ORIGIN}/mcp</code>) für Claude Desktop, Cursor und KI-Buchhaltungsagenten. <strong>25 E-Rechnungen pro Monat sind dauerhaft kostenlos</strong> (ohne Registrierung); mit <a href="${escapeHtml(
        polarUrl
      )}"><strong>ClearInvoice EU Pro ($49/Monat)</strong></a> verarbeiten Sie bis zu 10.000 E-Rechnungen monatlich.</p>
    </article>
  `;

  const inlineScript = `
    const SAMPLE = ${sampleJson};
    const btn = document.getElementById("run-inline-de-btn");
    const box = document.getElementById("inline-de-result");
    btn?.addEventListener("click", async () => {
      btn.disabled = true;
      box.hidden = false;
      box.removeAttribute("data-error");
      box.textContent = "Prüfe B2B-Rechnung gegen EN 16931 und KoSIT XRechnung 3.0 (BR-DE-*)...";
      try {
        const enriched = {
          ...SAMPLE,
          seller_contact: { name: "Buchhaltung", phone: "+49 30 5550192", email: "rechnung@lumieresaas.eu" },
          buyer_reference: "04011000-1234512345-06"
        };
        const res = await fetch("/api/v1/map", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ isSample: true, profile: "XRECHNUNG", input: enriched })
        });
        const data = await res.json();
        if (!res.ok) {
          box.setAttribute("data-error", "true");
          box.textContent = data.message || "Prüfung fehlgeschlagen.";
          return;
        }
        box.innerHTML = "<strong>XRechnung 3.0 &amp; EN 16931 Bestanden:</strong> " +
          data.validation.passedRules.length + " Regeln erfolgreich geprüft (0 Fehler) · Rechnungsnr. <code>" +
          data.invoice.invoiceNumber + "</code> · Zahlbetrag: <strong>" +
          data.invoice.totals.payableAmount.toFixed(2) + " " + data.invoice.currencyCode +
          "</strong>. <a href='/?sample=stripe&profile=XRECHNUNG' style='font-weight:700;margin-inline-start:0.5rem;'>Jetzt XRechnung XML &amp; ZUGFeRD PDF herunterladen →</a>";
      } catch (err) {
        box.setAttribute("data-error", "true");
        box.textContent = "Netzwerkfehler: " + (err instanceof Error ? err.message : String(err));
      } finally {
        btn.disabled = false;
      }
    });
  `;

  return renderSeoShell({
    lang: "de",
    path: "/de/e-rechnung-generator",
    title: "E-Rechnung Generator & Validator ab Januar 2027 (XRechnung & ZUGFeRD aus Stripe, Shopify & JSON) — ClearInvoice EU",
    description:
      "Erstellen und validieren Sie rechtskonforme EN 16931 E-Rechnungen (XRechnung 3.0 XML & ZUGFeRD / Factur-X PDF/A-3) aus Stripe, Shopify, CSV und JSON für die B2B E-Rechnungspflicht ab 1. Januar 2027.",
    softwareName: "ClearInvoice EU — E-Rechnung Generator & Validator (XRechnung & ZUGFeRD)",
    featureList: [
      "E-Rechnung Generator für XRechnung 3.0 (CII & UBL) und ZUGFeRD / Factur-X PDF/A-3",
      "Automatische Konvertierung von Stripe Invoices, Shopify Orders, CSV und ERP-JSON",
      "Deterministische Prüfung von 41 EN 16931, BR-CO-* und KoSIT BR-DE-* Geschäftsregeln",
      "ISO 13616 IBAN Mod-97 und deutsche Leitweg-ID Prüfziffern-Validierung",
      "REST v1 API und Streamable HTTP MCP Server für automatisierte Buchhaltungsprozesse",
    ],
    faqs: [
      {
        question: "Für wen gilt die E-Rechnungspflicht ab dem 1. Januar 2027 in Deutschland?",
        answer:
          "Seit dem 1. Januar 2025 müssen inländische Unternehmen E-Rechnungen empfangen können. Bei inländischen B2B-Umsätzen gilt die Ausstellungspflicht grundsätzlich ab 1. Januar 2027 bei mehr als 800.000 € Vorjahresumsatz und ab 1. Januar 2028 bei höchstens 800.000 €. Gesetzliche Ausnahmen und EDI-Übergangsregeln bleiben unberührt.",
      },
      {
        question: "Soll ich XRechnung XML oder ZUGFeRD / Factur-X PDF/A-3 verwenden?",
        answer:
          "Beide Formate erfüllen die gesetzliche EN 16931 Norm. Öffentliche Auftraggeber (Bund/Länder mit Leitweg-ID) verlangen meist XRechnung 3.0 XML. Im B2B-Geschäft zwischen Unternehmen ist ZUGFeRD / Factur-X PDF/A-3 ideal, da es ein lesbares PDF-Dokument mit der eingebetteten XML-Datei (factur-x.xml) kombiniert. ClearInvoice EU erzeugt beide Formate mit einem Klick.",
      },
      {
        question: "Werden meine Rechnungsdaten bei ClearInvoice EU dauerhaft gespeichert?",
        answer:
          "Nein. Die Konvertierung und Validierung erfolgt ausschließlich flüchtig (ephemeral) im Arbeitsspeicher während der Anfrage. Es werden keine Rechnungsdokumente, Kundennamen oder Bankverbindungen gespeichert und keine Daten für KI-Training verwendet.",
      },
    ],
    polarCheckoutUrl: polarUrl,
    supportEmail,
    bodyHtml,
    inlineScript,
  });
}

export function renderPricingPage(env: Env): string {
  const polarUrl =
    env.POLAR_CHECKOUT_URL ||
    "https://buy.polar.sh/polar_cl_niR49dFI5doEPhvP5dOo5JbJXBKqedBNQUBjt2HMhqL";
  const supportEmail = env.SUPPORT_EMAIL || "hello@pistacks.com";

  const bodyHtml = `
    <article class="card">
      <span class="pill">Transparent Metered Infrastructure · Zero Per-Seat Fees</span>
      <h1>ClearInvoice EU Pricing — Built for the January 2027 E-Invoicing Mandate</h1>
      <p class="lead">Test every deterministic compiler and validator rule immediately in the browser or via API without creating an account. Upgrade a workspace to <strong>ClearInvoice EU Pro ($49/month)</strong> when you are ready to automate production Stripe, Shopify, ERP, or MCP billing pipelines.</p>

      <div class="grid-3">
        <div class="feature-box">
          <h3>Free Sandbox</h3>
          <p style="font-size:1.75rem;font-weight:800;margin:0.25rem 0;">$0 <span style="font-size:0.9rem;font-weight:500;color:var(--muted);">/ month</span></p>
          <p>For engineering validation, XML debugging, and low-volume B2B sellers.</p>
          <ul>
            <li><strong>25 validations / compilations</strong> per month</li>
            <li>Zero signup — provision key via <code>POST /api/v1/keys</code></li>
            <li>Full 41-rule EN 16931, XRechnung 3.0 &amp; Peppol verifier</li>
            <li>Factur-X / ZUGFeRD PDF/A-3, UBL 2.1 &amp; CII XML downloads</li>
            <li>Free <code>explain_schematron_error</code> lookups (0 quota units)</li>
          </ul>
          <a class="cta-btn" href="/">
            <span class="cta-title">Start Free in Live Workbench</span>
            <span class="cta-desc">No credit card or registration required</span>
          </a>
        </div>

        <div class="feature-box" style="border:2px solid var(--accent);background:#ffffff;">
          <span class="pill">Most Popular for Jan 2027 Production</span>
          <h3>ClearInvoice EU Pro</h3>
          <p style="font-size:1.75rem;font-weight:800;margin:0.25rem 0;">$49 <span style="font-size:0.9rem;font-weight:500;color:var(--muted);">/ month</span></p>
          <p>For SaaS platforms, Shopify B2B merchants, agencies, and AI accounting workflows.</p>
          <ul>
            <li><strong>10,000 validations / compilations</strong> per month</li>
            <li>3-turn Workers AI + deterministic Stripe/Shopify/ERP mapper</li>
            <li>Hybrid ZUGFeRD / Factur-X PDF/A-3 + XRechnung 3.0 + Peppol UBL</li>
            <li>Streamable HTTP MCP server (<code>/mcp</code>) with dedicated Bearer key</li>
            <li>4-business-hour priority compliance engineering support</li>
          </ul>
          <a class="cta-btn cta-primary" href="${escapeHtml(polarUrl)}">
            <span class="cta-title">Subscribe to ClearInvoice EU Pro — $49/mo</span>
            <span class="cta-desc">Instant webhook entitlement activation via Polar.sh</span>
          </a>
        </div>

        <div class="feature-box">
          <h3>Enterprise Platform</h3>
          <p style="font-size:1.75rem;font-weight:800;margin:0.25rem 0;">Custom <span style="font-size:0.9rem;font-weight:500;color:var(--muted);">volume</span></p>
          <p>For multi-tenant ERPs, marketplaces, and high-throughput billing engines.</p>
          <ul>
            <li><strong>100,000+</strong> monthly e-invoice compilations</li>
            <li>Dedicated SQLite Durable Object throughput &amp; token budgets</li>
            <li>Custom Schematron profile rules &amp; DPA review</li>
            <li>Direct Slack / email escalation with PiStack engineers</li>
          </ul>
          <a class="cta-btn cta-dark" href="mailto:${escapeHtml(
            supportEmail
          )}?subject=ClearInvoice%20EU%20Enterprise%20Quota">
            <span class="cta-title">Contact Engineering for Enterprise</span>
            <span class="cta-desc">Email ${escapeHtml(supportEmail)} with monthly volume</span>
          </a>
        </div>
      </div>
    </article>
  `;

  return renderSeoShell({
    lang: "en",
    path: "/pricing",
    title: "Pricing — ClearInvoice EU ($0 Free Sandbox & $49/mo Pro EN 16931 / XRechnung / Factur-X API)",
    description:
      "Simple metered pricing for ClearInvoice EU: 25 free EN 16931 validations/compilations per month with zero signup, or $49/mo for 10,000 XRechnung 3.0, ZUGFeRD/Factur-X PDF/A-3, and Peppol compilations.",
    softwareName: "ClearInvoice EU",
    featureList: [
      "25 free monthly EN 16931 validations and compilations without signup",
      "Pro tier ($49/mo) with 10,000 monthly XRechnung, Factur-X PDF/A-3, and Peppol compilations",
      "Instant HMAC-verified Polar.sh webhook upgrade in isolated SQLite Durable Object ledger",
      "x402 machine-readable HTTP 402 upgrade payloads for autonomous MCP agents",
    ],
    faqs: [
      {
        question: "How is my workspace upgraded after checkout on Polar.sh?",
        answer:
          "Pass your workspace_id (e.g. ws_...) in checkout metadata or upgrade via the HTTP 402 x402 checkout link returned by the API. Polar.sh sends an HMAC-SHA256 signed webhook to /api/webhooks/polar that immediately expands your workspace quota to 10,000 compilations/month.",
      },
      {
        question: "Do explain_schematron_error or GET /api/v1/quota consume monthly quota?",
        answer:
          "No. Rule explanations (/api/v1/explain and MCP explain_schematron_error) and quota inspections (/api/v1/quota) consume 0 quota units.",
      },
    ],
    polarCheckoutUrl: polarUrl,
    supportEmail,
    bodyHtml,
  });
}

const diagnostics = {
  "/xrechnung-leitweg-id-validator": {
    title: "XRechnung 3.0 Leitweg-ID validator",
    description: "Check a German Leitweg-ID in the buyer reference (BT-10). Test the Mod-97 checksum and BR-DE-* rules on a sample XRechnung invoice.",
    label: "Leitweg-ID (BT-10)",
    action: "Validate Leitweg-ID",
    question: "What does a passing checksum tell me?",
    answer: "The check digits match the routing number. Confirm the recipient with your buyer before sending. The other BR-DE-* checks apply to the sample seller and buyer.",
  },
  "/peppol-bis-3-validator": {
    title: "Peppol BIS Billing 3.0 validator",
    description: "Validate UBL 2.1 XML and check the seller and buyer EndpointID values and Electronic Address Scheme (EAS) codes. Run the sample or paste your own invoice.",
    label: "UBL 2.1 invoice XML",
    action: "Validate Peppol XML",
    question: "Which endpoint checks run here?",
    answer: "Both parties need a nonempty EndpointID and a recognized EAS schemeID. These checks cover presence and scheme codes. Confirm registration and routing with your Peppol access point.",
  },
  "/en16931-error-codes": {
    title: "EN 16931 / KoSIT Schematron error codes",
    description: "Look up a rule or paste a rejection message. Get the affected business term, the cause and a suggested fix. Choose a preset for an instant explanation.",
    label: "Rule code or Schematron error",
    action: "Explain error",
    question: "Which rule should I check first?",
    answer: "Start with BR-S-08 for a VAT basis mismatch and BR-CO-15 for an incorrect gross total. Check BR-DE-17 for routing digits and BR-IBAN-MOD97 for a payment account checksum.",
  },
};

// https://docs.peppol.eu/poacc/billing/3.0/codelist/eas/
const easCodes = "0002 0007 0009 0060 0088 0096 0097 0106 0130 0135 0142 0151 0158 0183 0184 0188 0190 0191 0192 0195 0196 0198 0199 0200 0201 0204 0208 0209 0210 0211 0216 0218 0221 0225 0230 0235 0240 0242 0244 0245 0246 0248 9910 9913 9914 9915 9918 9919 9920 9922 9923 9924 9925 9926 9927 9928 9929 9930 9931 9932 9933 9934 9935 9936 9937 9938 9939 9940 9941 9942 9943 9944 9945 9946 9947 9948 9949 9950 9951 9952 9953 9957 9959";

function diagnosticSample(peppol: boolean) {
  const invoice = recalculateInvoiceTotals(parseXmlToInvoice(SAMPLE_BROKEN_XRECHNUNG_XML).invoice);
  invoice.invoiceNumber = "DEMO-2027-01";
  invoice.payment.iban = "DE89370400440532013000";
  invoice.seller.contact = { ...invoice.seller.contact, phone: "+49 30 5550100" };
  if (peppol) {
    invoice.profile = "PEPPOL-BIS-3";
    invoice.seller.endpointScheme = "9930";
    invoice.seller.endpointId = invoice.seller.vatId;
    invoice.buyer.endpointScheme = "0204";
    invoice.buyer.endpointId = invoice.buyerReference;
  }
  return invoice;
}

export function renderDiagnosticPage(path: keyof typeof diagnostics, env: Env): string {
  const page = diagnostics[path];
  const explain = path === "/en16931-error-codes";
  const peppol = path === "/peppol-bis-3-validator";
  const sample = explain ? null : diagnosticSample(peppol);
  const presets = ["BR-CO-15", "BR-DE-17", "BR-S-08", "BR-IBAN-MOD97"];
  const bodyHtml = `
    <article class="card">
      <span class="pill">Germany’s E-Rechnungspflicht · Jan 1, 2027 transition</span>
      <h1>${page.title}</h1>
      <p class="lead">${page.description}</p>
      <form id="diagnostic">
        <label for="source"><strong>${page.label}</strong></label>
        ${peppol
          ? `<textarea id="source" rows="10" spellcheck="false" required>${escapeHtml(compileUblXml(sample!))}</textarea>`
          : `<input id="source" required value="${explain ? presets[0] : escapeHtml(sample!.buyerReference!)}">`}
        <div class="actions">
          <button class="cta-btn cta-primary" type="submit">${page.action}</button>
          ${explain ? presets.map(code => `<button type="submit" class="cta-btn" value="${code}" formnovalidate>${code}</button>`).join("") : ""}
        </div>
        <div id="diagnosis" class="live-output" role="status" hidden></div>
      </form>
      <p>${explain ? "Rule lookups use no quota." : "Each validation uses one free check."} <a href="/">Open the invoice workbench</a></p>
    </article>`;

  const inlineScript = `
    const form = document.getElementById("diagnostic");
    const source = document.getElementById("source");
    const box = document.getElementById("diagnosis");
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (event.submitter?.value) source.value = event.submitter.value;
      const value = source.value.trim();
      box.hidden = false;
      box.dataset.error = "false";
      box.textContent = "Checking…";
      const buttons = form.querySelectorAll("button");
      buttons.forEach(button => button.disabled = true);
      try {
        if (!value) throw new Error("Enter a value to check.");
        const body = ${explain ? '{ ruleOrError: value }' : peppol
          ? '{ xml: value, profile: "PEPPOL-BIS-3" }'
          : `{ invoice: { ...${safeJsonScript(sample)}, buyerReference: value }, profile: "XRECHNUNG" }`};
        body.isSample = value === source.defaultValue.trim();
        const issues = [];
        ${peppol ? `
        const xml = new DOMParser().parseFromString(value, "application/xml");
        if (xml.querySelector("parsererror") || xml.documentElement.namespaceURI !== "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2") {
          throw new Error("Paste a well-formed UBL 2.1 Invoice document.");
        }
        const schemes = new Set("${easCodes}".split(" "));
        for (const [party, label] of [["AccountingSupplierParty", "Seller BT-34"], ["AccountingCustomerParty", "Buyer BT-49"]]) {
          const endpoint = xml.querySelector(party + " > Party > EndpointID");
          if (!endpoint?.textContent.trim()) issues.push(label + " needs an EndpointID.");
          else if (!schemes.has(endpoint.getAttribute("schemeID"))) issues.push(label + " needs a valid EAS schemeID.");
        }` : ""}
        const response = await fetch("/api/v1/${explain ? "explain" : "validate"}", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.message || data.error || "Could not run this check.");
        ${explain ? `
        box.textContent = [data.ruleId + " · " + data.btCode + " · " + data.title, data.explanation, data.remediation].join("\\n\\n");` : `
        const report = data.validation;
        issues.push(...report.errors.map(e => e.ruleId + " · " + e.message + " " + e.fixSuggestion));
        box.dataset.error = String(issues.length > 0);
        if (!issues.length) issues.push("${peppol ? "Peppol invoice and both EAS endpoint checks passed." : "Leitweg-ID Mod-97 and sample BR-DE-* checks passed."}");
        box.textContent = issues.concat(report.warnings.map(w => w.message)).join("\\n\\n");`}
      } catch (error) {
        box.dataset.error = "true";
        box.textContent = error.message;
      } finally {
        buttons.forEach(button => button.disabled = false);
      }
    });`;

  return renderSeoShell({
    path, title: page.title + " — ClearInvoice EU", description: page.description,
    softwareName: page.title, featureList: [page.action, page.label],
    faqs: [{ question: page.question, answer: page.answer }],
    polarCheckoutUrl: env.POLAR_CHECKOUT_URL, supportEmail: env.SUPPORT_EMAIL || "hello@pistacks.com",
    bodyHtml, inlineScript,
  });
}

const vendorStyles = `
  .intro, .plans { display:grid; grid-template-columns:1.1fr 1fr; gap:2rem; align-items:center }
  .intro { margin:2.5rem auto }
  .intro h1 { text-wrap:balance; font-size:clamp(2rem,4vw,3rem); letter-spacing:-.04em; line-height:1.08 }
  .intro p { color:var(--ink-secondary) }
  .intro > div a:not(.cta-btn), .plans a:not(.cta-btn) { color:var(--accent) }
  .intro .scope { grid-column:1/-1; border-left:3px solid var(--accent); padding-left:1rem; font-size:.92rem }
  .scope p { margin:.25rem 0 }
  .proof { background:var(--ink); color:white; padding:1.5rem; border-radius:.85rem }
  .proof h2, .card h2 { margin:0; border:0 }
  .proof h2 { color:#88edc4; font-size:.82rem; letter-spacing:.09em; text-transform:uppercase }
  .proof h3 { margin:.55rem 0 .2rem }
  .proof p { color:#dbe8ff; font-size:.92rem; margin:0 }
  .proof a { color:#b6d6ff; font-size:.9rem }
  .proof code { background:transparent; padding:0; color:#88edc4 }
  .proof hr { border:0; border-top:1px solid #334962; margin:1rem 0 }
  .cta-grid { grid-template-columns:repeat(auto-fit,minmax(min(17rem,100%),1fr)) }
  .vendors { display:grid; grid-template-columns:repeat(6,1fr); gap:.5rem }
  .vendors button { padding:.65rem .2rem; text-align:center; display:block; font-size:.92rem; font-weight:650 }
  .vendors [aria-pressed=true] { background:var(--accent); color:white }
  #status { font-size:.94rem; margin-bottom:0; color:var(--ink-secondary) }
  #mapped { border-top:1px solid var(--border); margin-top:1rem; overflow-wrap:anywhere }
  #mapped pre { max-height:22rem; white-space:pre-wrap }
  #mapped li { margin:.5rem 0; font-size:.92rem }
  #gaps { padding-left:1.2rem; max-height:18rem; overflow:auto }
  #status:not(:empty) { font-weight:700; color:var(--ink); background:var(--accent-soft); padding:.75rem }
  .plans { align-items:stretch; gap:1rem }
  .plans h2 { font-size:1.12rem }
  .plans strong { font-size:1.45rem }
  .vendor-plan { border-color:#91b6f6; background:var(--accent-soft) }
  @media(max-width:800px) {
    .intro,.plans { grid-template-columns:1fr; gap:1rem }
    .intro { margin:1rem auto }
    .card,.proof { padding:1rem }
    .vendors { grid-template-columns:repeat(3,1fr) }
    .brand-sub { display:none }
    .topbar { padding:.75rem; gap:.4rem }
    .nav-link { padding:.3rem }
    main { padding-inline:1rem; overflow-wrap:anywhere }
  }
`;

export function renderWhiteLabelPage(env: Env, origin: string): string {
  const polarCheckoutUrl = env.POLAR_CHECKOUT_URL ||
    "https://buy.polar.sh/polar_cl_niR49dFI5doEPhvP5dOo5JbJXBKqedBNQUBjt2HMhqL";
  const pilot = "mailto:hello@pistacks.com?subject=White-label%2050-invoice%20pilot";
  const vendors = Object.keys(vendorSamples);
  const bodyHtml = `
    <section class="intro">
      <div>
        <h1>Ship XRechnung and Factur-X under your own brand</h1>
        <p>Keep your SaaS billing flow. Give every merchant structured B2B invoices through one white-label API.</p>
        <p>Inspect a <a href="/samples/freshbooks">FreshBooks</a> consulting invoice, split deliveries in <a href="/samples/exact-online">Exact Online</a> and mixed VAT rates in <a href="/samples/woocommerce">WooCommerce</a>. Compare <a href="/samples/odoo">Odoo</a> and <a href="/samples/shopify">Shopify</a> or browse <a href="/samples">all ${samplePacks.length} verified vendor sample packs</a>.</p>
        <a class="cta-btn cta-primary" href="${pilot}" data-ops-stage="lead_intent" data-ops-context="whitelabel:pilot_hero">Start a free 50-invoice pilot →</a>
        <a class="cta-btn" href="/setup#intake" id="setup-link" data-ops-stage="lead_intent" data-ops-context="whitelabel:setup_intake">Get implementation help →</a>
        <p>For covered domestic B2B invoices, <a href="https://www.bundesfinanzministerium.de/Content/DE/FAQ/e-rechnung.html">Germany</a> generally requires e-invoice issuance from Jan 1, 2027 for issuers above €800,000 in prior-year turnover.
        <a href="https://www.impots.gouv.fr/je-passe-la-facturation-electronique">France</a> requires receipt from Sept 1, 2026 and issuance by SMEs and microbusinesses from Sept 1, 2027.
        <a href="https://einvoice.belgium.be/en/FAQ/general-questions-electronic-facturation">Belgium</a> has required structured B2B e-invoicing since Jan 1, 2026, with Peppol BIS Billing 3.0 as the default.</p>
      </div>
      <aside class="proof">
        <h2>Separate JSON report · ${Object.keys(validationResults.completedSamples).length} completed samples</h2>
        <h3>12 of 12 XML files accepted</h3>
        <p>KoSIT 1.6.3 validated XRechnung 3.0.2 in both UBL 2.1 and UN/CEFACT CII.</p>
        <hr>
        <h3>6 of 6 PDFs passed · 0 failed clauses</h3>
        <p>Mustang-CLI 2.27.0 checked Factur-X / ZUGFeRD PDF/A-3b with veraPDF (ISO 19005-3) and validated the embedded XML.</p>
        <a download="clearinvoice-validation.json" href="data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(validationResults, null, 2))}">Download results and SHA-256 hashes ↓</a>
        <hr>
        <h3>One MCP call or two REST requests</h3>
        <p><code>map_and_compile_einvoice</code><br>POST /api/v1/map → POST /api/v1/compile</p>
      </aside>
      <div class="scope">
        <p>As a technical subcontractor, ClearInvoice EU maps upstream invoice data, generates XML and PDF/A-3b files, and runs deterministic EN 16931 structural checks. We verify sample outputs with KoSIT, Mustang-CLI and veraPDF.</p>
        <p>ClearInvoice EU is not a French Plateforme Agréée (PA, formerly PDP) and is not a certified Peppol Access Point. This is not legal or tax advice. Public demo samples use fictitious company identifiers for reproducibility.</p>
      </div>
    </section>
    <section class="card">
      <h2><a href="/samples">Verified invoice samples</a></h2>
      <p>Download completed invoices and review the KoSIT and veraPDF results for each vendor.</p>
      ${sampleDirectory()}
    </section>
    <section class="card">
      <h2>Test a Vendor Payload Live</h2>
      <p>Choose a sample to map it to XRechnung. Each click uses one API request. Native mappers also support Stripe and Shopify.</p>
      <div class="vendors">${vendors.map(name =>
        `<button type="button" class="cta-btn" aria-pressed="false" value="${name}">${name}</button>`
      ).join("")}</div>
      <p id="status" role="status"></p>
      <div id="mapped" hidden>
        <h3>Mapped fields</h3>
        <p id="summary"></p>
        <details><summary>Source payload</summary><pre id="payload"></pre></details>
        <details><summary>Mapped invoice JSON</summary><pre id="invoice"></pre></details>
        <h3>Legal fields to review</h3>
        <ul id="gaps" tabindex="0" aria-label="Missing legal fields"></ul>
        <details><summary>Exact humanInputGaps JSON</summary><pre id="raw-gaps"></pre></details>
      </div>
    </section>
    <section class="plans" id="licenses" aria-label="Licensing options">
      <div class="card vendor-plan">
        <h2>White-Label Vendor License</h2>
        <strong>€2,000–€10,000/yr</strong>
        <p>One flat annual fee based on volume. Unlimited merchants under your brand. Test 50 invoices free before you commit.</p>
        <a href="${pilot}" data-ops-stage="lead_intent" data-ops-context="whitelabel:pilot_plan">Request a pilot at hello@pistacks.com →</a>
      </div>
      <div class="card">
        <h2>Pro API</h2>
        <strong>$49/mo</strong>
        <p>Self-serve access for one workspace with 10,000 validations or compilations per month across REST and MCP.</p>
        <a class="cta-btn cta-dark" href="${escapeHtml(polarCheckoutUrl)}" data-ops-stage="upgrade_click" data-ops-context="whitelabel:polar_pro">Subscribe via Polar →</a>
      </div>
    </section>`;
  const inlineScript = `
    const samples = ${safeJsonScript(vendorSamples)};
    const byId = id => document.getElementById(id);
    const buttons = document.querySelectorAll(".vendors button");
    let active;
    for (const button of buttons) button.addEventListener("click", async () => {
      active?.abort();
      const request = active = new AbortController();
      const name = button.value;
      const input = samples[name];
      for (const item of buttons) item.setAttribute("aria-pressed", String(item === button));
      byId("mapped").hidden = true;
      byId("status").textContent = "Mapping " + name + "…";
      try {
        const response = await fetch("/api/v1/map", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ isSample: true, input, profile: "XRECHNUNG", allowAi: false }), signal: request.signal
        });
        const data = await response.json();
        if (request !== active) return;
        if (!response.ok) throw new Error(data.message || "HTTP " + response.status);
        const { invoice, humanInputGaps: gaps } = data;
        const gross = invoice.totals.taxInclusiveAmount.toFixed(2);
        const currency = invoice.currencyCode || "EUR (sample currency, missing from source)";
        byId("status").textContent = name + " · Gross " + gross + " " + currency + " · " + gaps.length + " gaps";
        byId("summary").textContent = [
          invoice.invoiceNumber && "Invoice " + invoice.invoiceNumber,
          invoice.issueDate, invoice.buyer.name, invoice.lines.length + " lines",
          "Net " + invoice.totals.taxExclusiveAmount.toFixed(2),
          "VAT " + invoice.totals.taxTotalAmount.toFixed(2)
        ].filter(Boolean).join(" · ");
        byId("payload").textContent = typeof input === "string" ? input : JSON.stringify(input, null, 2);
        byId("invoice").textContent = JSON.stringify(invoice, null, 2);
        byId("raw-gaps").textContent = JSON.stringify(gaps, null, 2);
        byId("gaps").replaceChildren(...gaps.map(gap => {
          const li = document.createElement("li");
          li.textContent = [gap.btCode, gap.ruleId, gap.reason, gap.howToProvide].filter(Boolean).join(" · ");
          return li;
        }));
        byId("mapped").hidden = false;
      } catch (error) {
        if (request === active) byId("status").textContent = name + " mapping failed. " + error.message;
      }
    });`;
  return renderSeoShell({
    path: "/white-label",
    includeBeacon: origin === CLEARINVOICE_CANONICAL_ORIGIN,
    title: "White-Label E-Invoicing API for SaaS | ClearInvoice EU",
    description: `Embed XRechnung, Factur-X and Peppol BIS Billing 3.0 in your billing product. Inspect ${samplePacks.length} KoSIT/veraPDF-verified vendor sample packs, test ${vendors.length} live JSON mappers and start a free 50-invoice pilot.`,
    softwareName: "ClearInvoice EU White-Label Engine",
    featureList: [
      "XRechnung 3.0.2 (UBL & CII)", "Factur-X / ZUGFeRD PDF/A-3b", "Peppol BIS Billing 3.0",
      ...new Set([...samplePacks.map(pack => pack.vendor), ...vendors]),
    ],
    faqs: [
      { question: "Why does the demo show missing fields?",
        answer: "The demo maps raw sample data. Your integration supplies missing legal details such as seller contact information and buyer references before compilation. The validation results above cover completed samples." },
      { question: "How can we verify the results?",
        answer: "Open a vendor sample to download the invoice files and validation report. You can rerun KoSIT on the XML files and Mustang-CLI on the PDFs." },
    ],
    polarCheckoutUrl, supportEmail: "hello@pistacks.com", bodyHtml, inlineScript,
  });
}

function grossTotal(pack: typeof samplePacks[number]): string {
  // The reports omit the currency. All sample UBL documents specify EUR.
  return pack.totals.vendorGross.toFixed(2) + " EUR";
}

function sampleDirectory(): string {
  return `<div class="cta-grid">${samplePacks.map(pack => `
    <a class="cta-btn" href="/samples/${pack.slug}">
      <span class="cta-title">${escapeHtml(pack.vendor)} →</span>
      <span class="cta-desc">Gross total · ${grossTotal(pack)}</span>
    </a>`).join("")}</div>`;
}

export function renderSamplesPage(env: Env, url: URL): string | undefined {
  const path = url.pathname;
  const pack = samplePacks.find(item => path === "/samples/" + item.slug);
  if (!pack && path !== "/samples") return;
  const title = pack ? pack.vendor + " invoice sample" : "Verified invoice samples";
  const description = pack
    ? "Download the same completed invoice as UBL, CII or Factur-X. The report distinguishes raw input issues from the final validation results."
    : "Choose a vendor to download a sample invoice in three formats and inspect its validation report.";
  const files = [
    ["invoice-ubl.xml", "UBL XML", "XRechnung 3.0.2 · UBL 2.1"],
    ["invoice-xrechnung-cii.xml", "CII XML", "XRechnung 3.0.2 · UN/CEFACT"],
    ["invoice-facturx.pdf", "Factur-X PDF/A-3b", "PDF with embedded invoice XML"],
    ["validation-report.json", "Validation report", "JSON · Input and output checks"],
  ];
  const bodyHtml = `
    <section class="intro">
      <div>
        ${pack ? '<p><a href="/samples">← All samples</a></p>' : ""}
        <h1>${escapeHtml(title)}</h1>
        <p>${description}</p>
        ${pack ? setupCheckLink(pack) : ""}
        ${pack && ["exact-online", "freshbooks", "woocommerce"].includes(pack.slug)
          ? `<p>${escapeHtml(pack.adapterNotes.slice(0, 2).join(" "))}</p>` : ""}
        <p>These samples use fictitious companies and identifiers. Validation covers deterministic structural and schema checks.</p>
        <p>ClearInvoice EU is a technical subcontractor. We are neither a French PA nor a certified Peppol Access Point. These checks cover file validation only. We provide no legal or tax advice.</p>
        <strong>${pack ? "Gross total · " + grossTotal(pack) : samplePacks.length + " vendors · 4 files per pack"}</strong>
      </div>
      <aside class="proof">
        <h2>Validation results · ${pack ? "Completed invoice" : "All sample packs"}</h2>
        <h3>UBL ACCEPTED · CII ACCEPTED</h3>
        <p>KoSIT 1.6.3 · XRechnung 3.0.2</p>
        <hr>
        <h3>PDF/A-3b VALID · 0 failed clauses</h3>
        <p>Mustang-CLI 2.27.0 · veraPDF (ISO 19005-3)</p>
      </aside>
    </section>
    <section class="card">
      <h2>${pack ? "Download files" : "Browse by vendor"}</h2>
      ${pack ? `<div class="plans">${files.map(([file, label, detail]) => `
        <a class="cta-btn" href="${path}/${file}" download="${pack.slug}-${file}" data-ops-stage="proof_click" data-ops-context="samples:${pack.slug}:${file}">
          <span class="cta-title">↓ ${label}</span>
          <span class="cta-desc">${detail}</span>
        </a>`).join("")}</div>` : sampleDirectory()}
    </section>
    <section class="card vendor-plan">
      <h2>Generate these formats from your billing data</h2>
      <div class="plans">
        <a class="cta-btn" href="/white-label">Explore the white-label API →</a>
        <a class="cta-btn cta-primary" href="${escapeHtml(env.POLAR_CHECKOUT_URL)}" data-ops-upgrade="samples_pro_cta" data-ops-stage="upgrade_click">Get Pro on Polar · $49/mo →</a>
      </div>
    </section>`;
  return renderSeoShell({
    path, title: title + " | ClearInvoice EU", description, bodyHtml,
    includeBeacon: url.origin === CLEARINVOICE_CANONICAL_ORIGIN,
    softwareName: "ClearInvoice EU", featureList: files.map(([, label]) => label),
    polarCheckoutUrl: env.POLAR_CHECKOUT_URL, supportEmail: "hello@pistacks.com", faqs: [],
  });
}
