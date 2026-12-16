/**
 * Institutional Legal, Compliance, Support & Developer Documentation Pages
 * (/docs, /privacy, /terms, /support)
 */

import { CLEARINVOICE_CANONICAL_ORIGIN, GLAMA_CONNECTOR_URL, PISTACK_ORIGIN } from "../distribution";
import { validationExample } from "../mcp/example";
import { GENERIC_JSON_EXAMPLE } from "../ai/samples";
import { escapeHtml, setupCheckLink } from "./html";

function renderShell(params: {
  title: string;
  description: string;
  currentPath: string;
  bodyHtml: string;
}): string {
  const canonicalUrl = `${CLEARINVOICE_CANONICAL_ORIGIN}${params.currentPath}`;
  const navItems = [
    {
      href: "/",
      label: "Open Live EN 16931 Workbench",
      sub: "Map, verify & compile invoices",
    },
    {
      href: "/stripe-to-xrechnung",
      label: "Stripe → XRechnung 3.0",
      sub: "Jan 2027 German B2B converter",
    },
    {
      href: "/shopify-to-zugferd",
      label: "Shopify → ZUGFeRD",
      sub: "Hybrid PDF/A-3 + factur-x.xml",
    },
    {
      href: "/factur-x-validator",
      label: "41-Rule Validator",
      sub: "Validate CII, UBL & JSON",
    },
    {
      href: "/white-label",
      label: "White-label",
      sub: "Vendor licensing & live samples",
    },
    {
      href: "/pricing",
      label: "Pricing ($49/mo Pro)",
      sub: "25 free/mo & 10,000 Pro quota",
    },
    {
      href: "/docs",
      label: "REST & MCP API",
      sub: "Integrate endpoints & schemas",
    },
  ];

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(params.title)} — ClearInvoice EU</title>
  <meta name="description" content="${escapeHtml(params.description)}">
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="ClearInvoice EU">
  <meta property="og:title" content="${escapeHtml(params.title)} — ClearInvoice EU">
  <meta property="og:description" content="${escapeHtml(params.description)}">
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}">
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
      letter-spacing: 0.03em;
    }
    .brand-title { font-weight: 700; font-size: 1.05rem; display: block; line-height: 1.2; }
    .brand-sub { font-size: 0.78rem; color: var(--muted); display: block; }
    nav[aria-label="Primary site navigation"] {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
    }
    .nav-link {
      text-decoration: none;
      color: var(--ink);
      padding: 0.5rem 0.85rem;
      border-radius: 0.5rem;
      border: 1px solid transparent;
      font-size: 0.85rem;
      font-weight: 600;
      min-block-size: 44px;
      display: inline-flex;
      align-items: center;
    }
    .nav-link:hover { background: var(--accent-soft); color: var(--accent); }
    .nav-link[aria-current="page"] {
      background: var(--accent-soft);
      color: var(--accent);
      border-color: #b9d0fa;
    }
    .nav-link:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
    main {
      max-inline-size: 62rem;
      margin: 2rem auto;
      padding: 0 1.25rem 3rem;
    }
    .setup-check { display: block; padding: 1rem; background: var(--accent-soft); color: var(--accent); border-radius: 0.6rem; text-decoration: none; }
    .setup-check strong { display: block; text-decoration: underline; }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 0.75rem;
      padding: 2rem;
      margin-block-end: 1.5rem;
      box-shadow: 0 1px 3px rgba(11, 25, 44, 0.04);
    }
    h1 { margin-block-start: 0; font-size: 1.85rem; line-height: 1.25; }
    h2 { font-size: 1.25rem; margin-block-start: 1.75rem; border-block-end: 1px solid var(--border); padding-block-end: 0.4rem; }
    h3 { font-size: 1.05rem; margin-block-start: 1.25rem; }
    p, li { color: #1d2939; }
    pre {
      background: var(--code-bg);
      color: var(--code-ink);
      padding: 1rem 1.25rem;
      border-radius: 0.5rem;
      overflow-x: auto;
      font-size: 0.85rem;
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
    .pill {
      display: inline-block;
      background: var(--ok-bg);
      color: var(--ok);
      font-weight: 700;
      font-size: 0.78rem;
      padding: 0.2rem 0.6rem;
      border-radius: 999px;
      border: 1px solid #abefc6;
      margin-block-end: 0.75rem;
    }
    .table-wrapper {
      overflow-x: auto;
      container-type: inline-size;
      border: 1px solid var(--border);
      border-radius: 0.5rem;
      margin-block: 1rem;
    }
    table { width: 100%; border-collapse: collapse; font-size: 0.9rem; font-variant-numeric: tabular-nums; }
    th, td { text-align: start; padding: 0.75rem 1rem; border-block-end: 1px solid var(--border); }
    thead th { background: #f8fafc; font-weight: 700; position: sticky; inset-block-start: 0; }
    footer {
      text-align: center;
      padding: 2rem 1rem;
      color: var(--muted);
      font-size: 0.85rem;
      border-block-start: 1px solid var(--border);
      background: var(--surface);
    }
  </style>
</head>
<body>
  <header class="topbar">
    <a class="brand" href="/" aria-label="Return to ClearInvoice EU interactive workbench">
      <span class="brand-mark" aria-hidden="true">CI</span>
      <span>
        <span class="brand-title">ClearInvoice EU</span>
        <span class="brand-sub">Deterministic EN 16931 · Factur-X · XRechnung · Peppol Compiler &amp; MCP API</span>
      </span>
    </a>
    <nav aria-label="Primary site navigation">
      ${navItems
        .map(
          (item) =>
            `<a class="nav-link" href="${item.href}"${
              params.currentPath === item.href ? ' aria-current="page"' : ""
            } title="${escapeHtml(item.sub)}">${escapeHtml(item.label)}</a>`
        )
        .join("\n      ")}
    </nav>
  </header>
  <main>
    ${params.bodyHtml}
  </main>
  <footer>
    <div>ClearInvoice EU by <a href="${PISTACK_ORIGIN}">PiStack</a> — Deterministic European E-Invoicing Engine (EN 16931-1 · Factur-X 1.0.07 · KoSIT XRechnung 3.0 · Peppol BIS Billing 3.0).</div>
    <div style="margin-block-start:0.45rem;">
      <a href="/stripe-to-xrechnung">Stripe to XRechnung</a> ·
      <a href="/shopify-to-zugferd">Shopify to ZUGFeRD</a> ·
      <a href="/factur-x-validator">Factur-X Validator</a> ·
      <a href="/de/e-rechnung-generator">E-Rechnung Generator (DE)</a> ·
      <a href="/pricing">Pricing</a> ·
      <a href="/privacy">Privacy</a> ·
      <a href="/terms">Terms</a> ·
      <a href="/support">Support</a> ·
      <a href="/llms.txt">llms.txt</a>
    </div>
  </footer>
  <script defer src="https://ops.pistacks.com/beacon.js" data-app="clearinvoice-eu"></script>
</body>
</html>`;
}

export function renderDocsPage(origin: string): string {
  const bodyHtml = `
    <article class="card">
      <span class="pill">REST v1 + Streamable HTTP MCP 2025-03-26</span>
      <h1>ClearInvoice EU Developer &amp; Agent API Reference</h1>
      <p>ClearInvoice EU separates fuzzy schema mapping from statutory compliance: Cloudflare Workers AI (plus deterministic ERP heuristics) maps arbitrary Stripe, Shopify, CSV, or ERP payloads into canonical EN 16931 JSON, and a <strong>100% deterministic TypeScript compiler</strong> verifies penny-exact <code>BR-CO-*</code> arithmetic, ISO 13616 Mod-97 IBAN checksums, and German KoSIT <code>Leitweg-ID</code> routing before emitting OASIS UBL 2.1 XML, UN/CEFACT CII XML, and Factur-X 1.0.07 PDF/A-3.</p>

      ${setupCheckLink()}

      <h2>1. Provision a Self-Serve Sandbox API Key</h2>
      <p>Provision a free workspace key (25 validations/compilations per month, isolated in your own SQLite Durable Object ledger):</p>
      <pre><code>curl -X POST ${escapeHtml(origin)}/api/v1/keys \\
  -H "Content-Type: application/json" \\
  -d '{"label":"ERP Staging Pipeline"}'</code></pre>

      <h2>2. Auto-Map Messy ERP / Stripe / Shopify Payloads (3-Turn Verifier)</h2>
      <p><code>POST /api/v1/map</code> normalizes human units (<code>"hours"</code> → <code>"HUR"</code>, <code>"pieces"</code> → <code>"C62"</code>), converts Stripe integer cents, runs up to 3 self-correction turns against <code>validateInvoice</code>, and returns remaining human-input gaps without hallucinating VAT IDs or IBANs.</p>
      <p>For generic JSON, pass an object like this as <code>input</code> to REST or <code>map_and_compile_einvoice</code>. Quote invoice IDs to preserve leading zeros. Add the remaining fields required by your profile before compiling.</p>
      <pre><code>${escapeHtml(JSON.stringify(GENERIC_JSON_EXAMPLE, null, 2))}</code></pre>
      <pre><code>curl -X POST ${escapeHtml(origin)}/api/v1/map \\
  -H "Authorization: Bearer ci_live_&lt;workspace&gt;_&lt;secret&gt;" \\
  -H "Content-Type: application/json" \\
  -d '{
    "profile": "FACTUR-X",
    "input": {
      "object": "invoice",
      "number": "FA-2026-901",
      "currency": "eur",
      "account_name": "Lumiere SaaS SAS",
      "account_country": "France",
      "account_tax_ids": [{"value": "FR40303265045"}],
      "customer_name": "Client Lyon SARL",
      "customer_address": {"country": "France", "city": "Lyon", "postal_code": "69002"},
      "default_tax_rates": [{"percentage": 20}],
      "lines": {"data": [{"description": "Cloud Platform", "quantity": 10, "unit_amount": 12500, "unit": "hours"}]}
    }
  }'</code></pre>

      <h2>3. Compile Factur-X PDF/A-3, Peppol UBL 2.1 XML &amp; XRechnung CII XML</h2>
      <p><code>POST /api/v1/compile</code> accepts a canonical <code>invoice</code> object and <code>format</code> (<code>"facturx-pdf"</code>, <code>"ubl"</code>, <code>"cii"</code>, or <code>"all"</code>). Compilation fails closed with HTTP 422 if deterministic EN 16931 rules fail unless <code>allowInvalidDraft: true</code> is explicitly passed.</p>
      <pre><code>curl -X POST ${escapeHtml(origin)}/api/v1/compile \\
  -H "Authorization: Bearer ci_live_&lt;workspace&gt;_&lt;secret&gt;" \\
  -H "Content-Type: application/json" \\
  -d '{"format": "facturx-pdf", "invoice": { ... }}' \\
  --output factur-x-invoice.pdf</code></pre>

      <h2>4. Connect Claude Desktop, Cursor, or Enterprise MCP Agents</h2>
      <p>Point any Streamable HTTP MCP client directly at <code>${escapeHtml(origin)}/mcp</code> to expose <code>validate_en16931_invoice</code>, <code>map_and_compile_einvoice</code>, and <code>explain_schematron_error</code>:</p>
      <pre><code>{
  "mcpServers": {
    "clearinvoice-eu": {
      "type": "http",
      "url": "${escapeHtml(origin)}/mcp",
      "headers": {
        "Authorization": "Bearer ci_live_&lt;workspace&gt;_&lt;secret&gt;"
      }
    }
  }
}</code></pre>
      <p><a href="${GLAMA_CONNECTOR_URL}" target="_blank" rel="noopener noreferrer">View the ClearInvoice EU MCP connector listing and live verification score on Glama</a></p>

      <h3>Validate a sample invoice</h3>
      <p>Use these arguments for <code>validate_en16931_invoice</code>. For XML, replace the <code>invoice</code> object with the full UBL 2.1 or CII XML string starting with <code>&lt;</code>. Omit <code>isSample</code> for your own data.</p>
      <pre><code>${escapeHtml(JSON.stringify(validationExample, null, 2))}</code></pre>

      <h2>5. Deterministic EN 16931 Rule Families Verified</h2>
      <div tabindex="0" role="region" aria-labelledby="rule-matrix-caption" class="table-wrapper">
        <table>
          <caption id="rule-matrix-caption" style="text-align:start;padding:0.75rem 1rem;font-weight:700;">EN 16931, KoSIT XRechnung 3.0 &amp; Peppol BIS 3.0 Rule Coverage</caption>
          <thead>
            <tr>
              <th>Rule Family</th>
              <th>Business Terms</th>
              <th>Deterministic Verification Performed</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><code>BR-01</code>..<code>BR-16</code>, <code>BR-21</code>..<code>BR-27</code></td>
              <td><code>BT-1</code>..<code>BT-153</code></td>
              <td>Mandatory structural fields, ISO 8601 dates, ISO 4217 currencies, ISO 3166-1 countries, UN/ECE Rec 20 units, non-negative unit prices, and line net math.</td>
            </tr>
            <tr>
              <td><code>BR-CO-10</code>..<code>BR-CO-17</code></td>
              <td><code>BG-22</code> / <code>BG-23</code></td>
              <td>Half-up 2-decimal penny-exact reconciliation across line extensions, allowances/charges, taxable basis × rate, gross total, and payable amount.</td>
            </tr>
            <tr>
              <td><code>BR-S-01</code>..<code>BR-S-10</code></td>
              <td><code>BT-116</code>..<code>BT-120</code></td>
              <td>Standard-rated VAT category grouping, rate &gt; 0 invariant, seller VAT presence, and prohibition of exemption text on standard-rated buckets.</td>
            </tr>
            <tr>
              <td><code>BR-IBAN-MOD97</code></td>
              <td><code>BT-81</code> / <code>BT-84</code></td>
              <td>Country-specific IBAN character length (75+ countries) plus ISO 13616 / ISO 7064 Mod 97-10 check-digit verification.</td>
            </tr>
            <tr>
              <td><code>BR-DE-2</code>..<code>BR-DE-17</code></td>
              <td><code>BG-6</code> / <code>BT-10</code></td>
              <td>German KoSIT XRechnung 3.0 mandatory Seller contact (name, phone, email), mandatory postal codes/cities, and Mod 97-10 Leitweg-ID check digits.</td>
            </tr>
          </tbody>
        </table>
      </div>
    </article>
  `;

  return renderShell({
    title: "API & MCP Reference Documentation",
    description:
      "Developer reference for ClearInvoice EU REST v1 endpoints, Streamable HTTP MCP tools, Factur-X PDF/A-3 generation, and EN 16931 business rules.",
    currentPath: "/docs",
    bodyHtml,
  });
}

export function renderPrivacyPage(): string {
  const bodyHtml = `
    <article class="card">
      <span class="pill">GDPR &amp; European B2B Data Minimization</span>
      <h1>Privacy Policy</h1>
      <p><strong>Effective Date:</strong> December 12, 2026</p>
      <p>ClearInvoice EU processes commercial B2B invoice payloads solely to validate, map, and compile machine-readable European e-invoices (EN 16931, Factur-X 1.0.07, XRechnung 3.0, and Peppol BIS Billing 3.0) at your explicit request.</p>

      <h2>1. Workbench and API Processing &amp; Zero AI Model Training</h2>
      <ul>
        <li><strong>Ephemeral Invoice Processing:</strong> Invoice JSON, CSV, XML, and generated Factur-X PDF documents are processed ephemerally in Cloudflare Workers memory during your HTTP or MCP request and are <strong>never</strong> persisted to disk or object storage after the response completes.</li>
        <li><strong>No Training on Customer Data:</strong> Neither ClearInvoice EU nor Cloudflare Workers AI uses your commercial invoice payloads, party names, IBANs, or VAT identifiers to train or fine-tune foundation models.</li>
      </ul>

      <p>Implementation inquiries are stored separately in Cloudflare Durable Object storage for follow-up, including your contact and project details, optional checkout reference and redacted snippet. Send only fictitious sample values.</p>
      <h2>2. Isolated Per-Workspace Billing Ledger</h2>
      <p>To enforce free-tier quotas and paid subscription entitlements, ClearInvoice EU stores minimal operational metadata inside an isolated per-workspace SQLite Durable Object (<code>BillingLedgerDO</code>):</p>
      <ul>
        <li>SHA-256 cryptographic hashes of API keys (raw bearer secrets are never stored).</li>
        <li>Aggregate monthly validation/compilation counters and token consumption counts.</li>
        <li>Subscription status and external subscription IDs received via signed Polar.sh or Dodo Payments webhooks.</li>
      </ul>

      <h2>3. Subprocessors &amp; Infrastructure</h2>
      <ul>
        <li><strong>Cloudflare, Inc.</strong> — Edge compute (Workers, Durable Objects, Workers AI).</li>
        <li><strong>Polar.sh / Dodo Payments</strong> — Merchant-of-Record subscription checkout and tax invoicing (only when upgrading to a paid plan).</li>
      </ul>

      <h2>4. Your GDPR Rights &amp; Data Deletion</h2>
      <p>To request immediate revocation and deletion of a workspace ledger or exercise GDPR Articles 15–22 rights, email <a href="mailto:hello@pistacks.com">hello@pistacks.com</a> with your workspace identifier (<code>ws_...</code>).</p>
    </article>
  `;

  return renderShell({
    title: "Privacy Policy",
    description: "ClearInvoice EU GDPR Privacy Policy — ephemeral B2B invoice compilation and zero AI training.",
    currentPath: "/privacy",
    bodyHtml,
  });
}

export function renderTermsPage(): string {
  const bodyHtml = `
    <article class="card">
      <span class="pill">B2B SaaS &amp; API Terms</span>
      <h1>Terms of Service</h1>
      <p><strong>Effective Date:</strong> December 12, 2026</p>
      <p>These Terms of Service govern access to ClearInvoice EU's web workbench, REST v1 endpoints, and Model Context Protocol (MCP) server.</p>

      <h2>1. Service Scope &amp; Technical Compliance Verification</h2>
      <p>ClearInvoice EU provides deterministic syntactic and semantic verification against published CEN EN 16931-1, FNFE-MPE Factur-X 1.0.07, KoSIT XRechnung 3.0, and OpenPeppol BIS Billing 3.0 specifications. ClearInvoice EU is technical developer infrastructure—not a chartered tax advisor, accredited French Plateforme de Dématérialisation Partenaire (PDP), or legal representative. You remain responsible for the factual accuracy of tax rates, exemption grounds, and beneficiary bank accounts on issued invoices.</p>

      <h2>2. Metered Quotas, Margin Guardrails &amp; Subscriptions</h2>
      <ul>
        <li><strong>Free Sandbox Tier:</strong> Includes 25 validations or compilations per workspace per calendar month at no charge.</li>
        <li><strong>Paid Tiers (Pro &amp; Enterprise):</strong> Billed monthly via Polar.sh or Dodo Payments as Merchant of Record. Once a workspace reaches its monthly quota, API endpoints return a structured <code>HTTP 402 Payment Required</code> response containing upgrade URLs.</li>
        <li><strong>Fair Use &amp; Security:</strong> Automated credential stuffing, scraping, or attempts to bypass workspace metering are prohibited and result in key revocation.</li>
      </ul>

      <h2>3. Limitation of Liability</h2>
      <p>To the maximum extent permitted by applicable law, ClearInvoice EU is provided "as is", and total aggregate liability for any claim arising out of the service shall not exceed the fees paid by Customer during the three (3) months preceding the event giving rise to liability.</p>
    </article>
  `;

  return renderShell({
    title: "Terms of Service",
    description: "ClearInvoice EU B2B Terms of Service, quota metering, and compliance scope.",
    currentPath: "/terms",
    bodyHtml,
  });
}

export function renderSupportPage(supportEmail: string): string {
  const bodyHtml = `
    <article class="card">
      <span class="pill">B2B Engineering &amp; Compliance Support</span>
      <h1>Support &amp; Troubleshooting Center</h1>
      <p>Need help resolving a stubborn Chorus Pro, German ZRE/OZG-RE XRechnung, or Peppol Schematron rejection, or upgrading a production workspace quota?</p>

      <h2>Direct Engineering Contact</h2>
      <ul>
        <li><strong>Email Support:</strong> <a href="mailto:${escapeHtml(supportEmail)}">${escapeHtml(
    supportEmail
  )}</a> (include your <code>ws_...</code> workspace ID and the failing <code>BR-*</code> rule code—never paste live API keys or sensitive customer PII).</li>
        <li><strong>Response Target:</strong> Within 1 business day for Free Sandbox workspaces; within 4 business hours for Pro &amp; Enterprise subscribers.</li>
      </ul>

      <h2>Fast Self-Service Diagnostics</h2>
      <ul>
        <li><strong>1-Cent Gross/VAT Mismatches (<code>BR-CO-15</code> / <code>BR-CO-17</code>):</strong> Ensure VAT is computed per <code>BG-23</code> rate bucket on the summed 2-decimal net line amounts rather than summing per-line rounded VAT. Paste your broken XML into the <a href="/">Live Workbench</a> and click <em>Repair Penny Arithmetic &amp; Normalize Units</em>.</li>
        <li><strong>XRechnung Rejections (<code>BR-DE-2</code> / <code>BR-DE-15</code> / <code>BR-DE-17</code>):</strong> German gateways require Seller contact name, phone, and email (<code>BG-6</code>) plus a Mod-97 valid <code>Leitweg-ID</code> in <code>BT-10</code>.</li>
        <li><strong>MCP Agent Troubleshooting:</strong> Run <code>curl ${escapeHtml(
          `${CLEARINVOICE_CANONICAL_ORIGIN}/mcp`
        )}</code> or inspect <code>${escapeHtml(
          `${CLEARINVOICE_CANONICAL_ORIGIN}/.well-known/mcp.json`
        )}</code> to confirm Streamable HTTP discovery and tool schemas.</li>
      </ul>
    </article>
  `;

  return renderShell({
    title: "Compliance & Engineering Support",
    description: "Support contact and Schematron troubleshooting for ClearInvoice EU.",
    currentPath: "/support",
    bodyHtml,
  });
}
