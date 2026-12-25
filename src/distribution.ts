import { wiseInvoiceRequest } from "./repair";
import { samplePacks } from "./sample-packs";
import registry from "../server.json";
import { offers, PRO_URL } from "./checkout";
import { MCP_PROTOCOL_VERSION, MCP_TOOLS_CATALOG } from "./mcp/server";
import { CLEARINVOICE_ICON_PATH } from "./ui/icon";

export const CLEARINVOICE_CANONICAL_ORIGIN = registry.websiteUrl;
export const GLAMA_CONNECTOR_URL = "https://glama.ai/mcp/connectors/io.github.nsangwan/clearinvoice-eu";
export const PISTACK_ORIGIN = "https://hub.pistacks.com";
export const CLEARINVOICE_INDEXNOW_KEY = "c1ea41a701ce2027e16931f4c704e9a1";

export interface SitemapEntry {
  path: string;
  changefreq: "daily" | "weekly" | "monthly";
  priority: string;
  lastmod: string;
}

const diagnosticLinks = `- [XRechnung Leitweg-ID validator](${CLEARINVOICE_CANONICAL_ORIGIN}/xrechnung-leitweg-id-validator): Check BT-10 Mod-97 and BR-DE-* rules.
- [Peppol BIS Billing 3.0 validator](${CLEARINVOICE_CANONICAL_ORIGIN}/peppol-bis-3-validator): Test UBL 2.1 XML and EAS endpoint IDs.
- [EN 16931 error codes](${CLEARINVOICE_CANONICAL_ORIGIN}/en16931-error-codes): Explain BR-CO-15, BR-DE-17, BR-S-08 and BR-IBAN-MOD97.`;

export const CLEARINVOICE_SITEMAP_ENTRIES: ReadonlyArray<SitemapEntry> = [
  { path: "/", changefreq: "daily", priority: "1.0", lastmod: "2026-12-13" },
  { path: "/stripe-to-xrechnung", changefreq: "weekly", priority: "0.95", lastmod: "2026-12-13" },
  { path: "/shopify-to-zugferd", changefreq: "weekly", priority: "0.95", lastmod: "2026-12-13" },
  { path: "/factur-x-validator", changefreq: "weekly", priority: "0.95", lastmod: "2026-12-13" },
  { path: "/de/e-rechnung-generator", changefreq: "weekly", priority: "0.95", lastmod: "2026-12-13" },
  { path: "/xrechnung-leitweg-id-validator", changefreq: "weekly", priority: "0.95", lastmod: "2026-12-14" },
  { path: "/peppol-bis-3-validator", changefreq: "weekly", priority: "0.95", lastmod: "2026-12-14" },
  { path: "/en16931-error-codes", changefreq: "weekly", priority: "0.95", lastmod: "2026-12-14" },
  { path: "/setup", changefreq: "weekly", priority: "0.90", lastmod: "2026-12-15" },
  { path: "/integrations/freshbooks", changefreq: "weekly", priority: "0.90", lastmod: "2026-12-18" },
  { path: "/white-label", changefreq: "weekly", priority: "0.90", lastmod: "2026-12-15" },
  { path: "/samples", changefreq: "weekly", priority: "0.85", lastmod: "2026-12-15" },
  ...samplePacks.map((pack): SitemapEntry => ({
    path: `/samples/${pack.slug}`, changefreq: "monthly", priority: "0.75", lastmod: pack.generatedAt.slice(0, 10),
  })),
  { path: "/pricing", changefreq: "weekly", priority: "0.90", lastmod: "2026-12-13" },
  { path: "/docs", changefreq: "weekly", priority: "0.85", lastmod: "2026-12-13" },
  { path: "/support", changefreq: "monthly", priority: "0.70", lastmod: "2026-12-13" },
  { path: "/privacy", changefreq: "monthly", priority: "0.60", lastmod: "2026-12-13" },
  { path: "/terms", changefreq: "monthly", priority: "0.60", lastmod: "2026-12-13" },
  { path: "/llms.txt", changefreq: "weekly", priority: "0.80", lastmod: "2026-12-13" },
  { path: "/llms-full.txt", changefreq: "weekly", priority: "0.80", lastmod: "2026-12-13" },
];

export function buildMcpRegistryManifest(env: Env) {
  const origin = CLEARINVOICE_CANONICAL_ORIGIN;
  const supportEmail = env.SUPPORT_EMAIL || "hello@pistacks.com";
  const freeQuota = Number.parseInt(env.FREE_TIER_QUOTA || "3", 10) || 3;

  return {
    schemaVersion: "1.0",
    name: "clearinvoice-eu",
    displayName: "ClearInvoice EU — EN 16931, XRechnung 3.0, Factur-X & Peppol MCP Server",
    description: registry.description,
    version: registry.version,
    protocolVersion: MCP_PROTOCOL_VERSION,
    publisher: {
      name: "PiStack",
      url: PISTACK_ORIGIN,
      supportEmail,
    },
    homepage: origin,
    icons: [{ src: `${origin}${CLEARINVOICE_ICON_PATH}`, mimeType: "image/svg+xml", sizes: ["any"] }],
    documentationUrl: `${origin}/docs`,
    pricingUrl: `${origin}/pricing`,
    setupUrl: `${origin}/setup`,
    serverCardUrl: `${origin}/.well-known/mcp/server-card.json`,
    llmsTxtUrl: `${origin}/llms.txt`,
    llmsFullTxtUrl: `${origin}/llms-full.txt`,
    transport: {
      type: "streamable-http",
      url: `${origin}/mcp`,
      methods: ["GET", "POST", "OPTIONS"],
      cors: "*",
    },
    endpoints: {
      mcp: `${origin}/mcp`,
      sandboxKeyProvisioning: `${origin}/api/v1/keys`,
      validate: `${origin}/api/v1/validate`,
      map: `${origin}/api/v1/map`,
      compile: `${origin}/api/v1/compile`,
      explain: `${origin}/api/v1/explain`,
    },
    authentication: {
      type: "bearer",
      optionalForFreeTier: true,
      header: "Authorization: Bearer ci_live_<workspace>_<secret>",
      alternateHeader: "X-API-Key: ci_live_<workspace>_<secret>",
      sandboxKeyEndpoint: `${origin}/api/v1/keys`,
      freeTier: {
        lifetimeExports: freeQuota,
        priceUsd: 0,
        signupRequired: false,
        notes:
          "Anonymous callers get unlimited validation and 3 lifetime exports, or can provision an isolated workspace key via POST /api/v1/keys without signup.",
      },
      pack: { exports: 25, priceUsd: 19, checkoutUrl: offers().packUrl },
      starter: { monthlyQuota: 100, priceMonthlyUsd: 19, checkoutUrl: offers().starterUrl },
      proTier: {
        name: "ClearInvoice EU Pro",
        monthlyQuota: 10000,
        priceMonthlyUsd: 49,
        checkoutUrl: PRO_URL,
        setupUrl: `${origin}/setup`,
      },
    },
    capabilities: {
      tools: {
        listChanged: false,
      },
    },
    tools: MCP_TOOLS_CATALOG,
    clientConfig: {
      mcpServers: {
        "clearinvoice-eu": {
          type: "http",
          url: `${origin}/mcp`,
        },
      },
    },
  };
}

export function buildMcpServerCard(env: Env) {
  const origin = CLEARINVOICE_CANONICAL_ORIGIN;
  const freeQuota = Number.parseInt(env.FREE_TIER_QUOTA || "3", 10) || 3;
  const remote = registry.remotes[0];

  return {
    serverInfo: {
      name: registry.name,
      title: registry.title,
      version: registry.version,
      description: registry.description,
      websiteUrl: registry.websiteUrl,
      icons: registry.icons,
    },
    mcpEndpoint: remote.url,
    protocolVersion: MCP_PROTOCOL_VERSION,
    transport: {
      type: remote.type,
      endpoint: remote.url,
    },
    capabilities: {
      tools: {
        listChanged: false,
      },
    },
    authentication: {
      type: "bearer",
      optionalForFreeTier: true,
      header: "Authorization: Bearer ci_live_<workspace>_<secret>",
      sandboxKeyEndpoint: `${origin}/api/v1/keys`,
    },
    pricing: {
      freeTier: {
        lifetimeExports: freeQuota,
        priceUsd: 0,
        signupRequired: false,
      },
      pack: { exports: 25, priceUsd: 19, checkoutUrl: offers().packUrl },
      starter: { monthlyQuota: 100, priceMonthlyUsd: 19, checkoutUrl: offers().starterUrl },
      proTier: {
        name: "ClearInvoice EU Pro",
        monthlyQuota: 10000,
        priceMonthlyUsd: 49,
        checkoutUrl: PRO_URL,
      },
      setupUrl: `${origin}/setup`,
      setupNotes: "One-time setup packages. Use wiseInvoiceRequest for Wise B2B billing.",
      wiseInvoiceRequest,
    },
    tools: MCP_TOOLS_CATALOG,
  };
}

export function renderRobotsTxt(): string {
  return [
    "User-agent: *",
    "Allow: /",
    "",
    "User-agent: GPTBot",
    "Allow: /",
    "",
    "User-agent: OAI-SearchBot",
    "Allow: /",
    "",
    "User-agent: ChatGPT-User",
    "Allow: /",
    "",
    "User-agent: PerplexityBot",
    "Allow: /",
    "",
    "User-agent: ClaudeBot",
    "Allow: /",
    "",
    "User-agent: Bingbot",
    "Allow: /",
    "",
    "User-agent: Googlebot",
    "Allow: /",
    "",
    `Sitemap: ${CLEARINVOICE_CANONICAL_ORIGIN}/sitemap.xml`,
    "",
  ].join("\n");
}

export function renderSitemapXml(): string {
  const items = CLEARINVOICE_SITEMAP_ENTRIES.map(
    (entry) => `  <url>
    <loc>${CLEARINVOICE_CANONICAL_ORIGIN}${entry.path}</loc>
    <lastmod>${entry.lastmod}</lastmod>
    <changefreq>${entry.changefreq}</changefreq>
    <priority>${entry.priority}</priority>
  </url>`
  ).join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${items}
</urlset>
`;
}

export function renderLlmsTxt(env: Env): string {
  const origin = CLEARINVOICE_CANONICAL_ORIGIN;
  const supportEmail = env.SUPPORT_EMAIL || "hello@pistacks.com";
  const proPricingNote = `ClearInvoice EU Pro ($49/mo for 10,000 validations/compilations via ${PRO_URL})`;

  return `# ClearInvoice EU

> ClearInvoice EU (${origin}) is a deterministic European B2B e-invoicing validator, compiler, REST v1 API, and Streamable HTTP MCP server built by PiStack on Cloudflare Workers. It converts Stripe Invoices, Shopify B2B Orders, CSV rows, and custom ERP JSON into EN 16931 files: German KoSIT XRechnung 3.0.2 XML, French/German ZUGFeRD 2.3 & Factur-X 1.0.07 Hybrid PDF/A-3 (with embedded \`factur-x.xml\`), and Peppol BIS Billing 3.0 OASIS UBL 2.1 XML.

## Why This Matters Right Now (January 1, 2027 German Mandate)

- German businesses have had to be able to receive e-invoices since January 1, 2025. For domestic B2B transactions, issuance generally becomes mandatory on January 1, 2027 for issuers with prior-year turnover above €800,000 and January 1, 2028 at or below that threshold. Statutory exemptions and transitional EDI rules apply.
- ClearInvoice EU enforces **41 deterministic EN 16931, KoSIT \`BR-DE-*\`, \`BR-CO-*\`, \`BR-S-*\`, ISO 13616 IBAN Mod-97, and German \`Leitweg-ID\` Mod-97 rules** using TypeScript calculations.

## Interactive Tools & Mandate Guides

${diagnosticLinks}
- [Live EN 16931 Workbench](${origin}/): Map, repair, validate, and compile Stripe, Shopify, CSV, or XML invoices in browser.
- [Stripe to XRechnung 3.0 Converter](${origin}/stripe-to-xrechnung): Convert Stripe Invoice JSON & webhook payloads into German XRechnung 3.0 (\`BR-DE-*\` & \`Leitweg-ID\` verified).
- [Shopify to ZUGFeRD / Factur-X PDF/A-3](${origin}/shopify-to-zugferd): Convert Shopify B2B orders into hybrid ZUGFeRD / Factur-X PDF/A-3 files with embedded \`factur-x.xml\`.
- [Free Factur-X, XRechnung & Peppol 41-Rule Validator](${origin}/factur-x-validator): Validate UBL 2.1 XML, UN/CEFACT CII XML, and EN 16931 JSON against 41 deterministic rules.
- [E-Rechnung Generator & Validator ab Januar 2027 (Deutsch)](${origin}/de/e-rechnung-generator): Native German B2B XRechnung & ZUGFeRD generator and validator for the Jan 1, 2027 mandate.
- [Verified invoice samples](${origin}/samples) includes XRechnung UBL and CII, Factur-X PDFs and vendor validation reports. See the [FreshBooks sample](${origin}/samples/freshbooks) for a JSON invoice with supplemental billing details.
- [Setup packages](${origin}/setup) cover mapping, validation and automated integration for a one-time fee starting at $329.
- ${wiseInvoiceRequest.method} ${wiseInvoiceRequest.url} — ${wiseInvoiceRequest.description}
- [White-label engine licensing](${origin}/white-label) offers a free 50-invoice pilot and unlimited merchants for €2,000–€10,000/yr. Inspect ${samplePacks.length} verified vendor sample packs covering ${samplePacks.map(pack => pack.vendor).join(", ")}. Try six live JSON mappers. Native mapping also supports Stripe.
- [Pricing & Plans](${origin}/pricing): 3 free lifetime exports, [$19 for 25 exports](${offers().packUrl}), [$19/month Starter](${offers().starterUrl}) and ${proPricingNote}.
- [Developer REST & MCP API Reference](${origin}/docs): Full endpoint schemas and cURL examples.
- [Full Technical LLM & Agent Specification](${origin}/llms-full.txt): Complete schemas, 41-rule catalog, and JSON-RPC 2.0 MCP payloads.

## Streamable HTTP MCP Server (Claude Desktop, Cursor, Windsurf, AI Agents)

- **MCP Endpoint:** \`${origin}/mcp\` (Transport: \`streamable-http\`, Protocol: \`${MCP_PROTOCOL_VERSION}\`)
- **MCP Server Card:** \`${origin}/.well-known/mcp/server-card.json\`
- **MCP Registry Manifest:** \`${origin}/.well-known/mcp.json\` (also at \`${origin}/mcp.json\`)
- **Tools Exposed:**
  1. \`validate_en16931_invoice\` — Deterministically validates EN 16931 JSON, OASIS UBL 2.1 XML, or UN/CEFACT D16B CII XML against \`EN16931\`, \`FACTUR-X\`, \`XRECHNUNG\`, or \`PEPPOL-BIS-3\`.
  2. \`map_and_compile_einvoice\` — Auto-maps messy Stripe/Shopify/ERP JSON, CSV, or plain text via a 3-turn deterministic verifier loop and compiles \`ubl\`, \`cii\`, \`facturx-pdf\` (base64 PDF/A-3), or \`all\`.
  3. \`explain_schematron_error\` — Explains any \`BR-*\`, \`BR-CO-*\`, \`BR-S-*\`, \`BR-DE-*\`, \`BR-IBAN-MOD97\`, or \`PEPPOL-EN16931-*\` error code with exact \`BT-*\` field remediation (0 quota cost).

## REST v1 Endpoints

- \`POST ${origin}/api/v1/keys\` — Provision an isolated workspace Bearer key (3 free lifetime exports, no signup).
- \`POST ${origin}/api/v1/map\` — Map Stripe/Shopify/ERP/CSV/XML input to verified canonical \`EN16931Invoice\` JSON.
- \`POST ${origin}/api/v1/validate\` — Deterministically validate XML or canonical JSON (optional \`recalculateTotals: true\`).
- \`POST ${origin}/api/v1/steer\` — Apply plain-English edits (e.g. setting \`Leitweg-ID\`, seller contact, IBAN, or VAT category) with deterministic recalculation.
- \`POST ${origin}/api/v1/compile\` — Compile verified invoice to binary \`application/pdf\` (\`facturx-pdf\`), \`application/xml\` (\`ubl\` or \`cii\`), or JSON bundle (\`all\`).
- \`POST ${origin}/api/v1/explain\` — Deterministic Schematron rule lookup.
- \`GET ${origin}/api/v1/quota\` — Inspect workspace usage and entitlement status.

## Publisher & Support

- **Publisher:** PiStack
- **Support:** \`${supportEmail}\`
- **Privacy Policy:** ${origin}/privacy (up to 30 days of scrubbed input and output retention for accuracy and troubleshooting, no AI training)
- **Terms of Service:** ${origin}/terms
`;
}

export function renderLlmsFullTxt(env: Env): string {
  const origin = CLEARINVOICE_CANONICAL_ORIGIN;
  const supportEmail = env.SUPPORT_EMAIL || "hello@pistacks.com";

  return `# ClearInvoice EU — Complete LLM, Agent & Developer Technical Specification

> Production Endpoint: ${origin}
> Streamable HTTP MCP Endpoint: ${origin}/mcp
> MCP Server Card: ${origin}/.well-known/mcp/server-card.json
> MCP Registry Discovery: ${origin}/.well-known/mcp.json
> Publisher: PiStack (${supportEmail})

## Interactive diagnostics

${diagnosticLinks}

## 1. Architecture & Statutory Mandate Context (Jan 1, 2027 E-Rechnungspflicht)

ClearInvoice EU separates schema extraction from statutory tax & arithmetic compliance:
1. **Deterministic + Workers AI Ingestion (\`POST /api/v1/map\`):** Accepts raw Stripe \`invoice\` JSON (integer cents \`unit_amount\`, \`account_tax_ids\`, \`customer_tax_ids\`), Shopify \`order\` JSON (\`line_items\`, \`tax_lines\`, \`billing_address\`), CSV rows, messy ERP JSON, or raw UBL/CII XML. Runs up to 3 verification turns without ever fabricating missing VAT numbers or IBANs.
2. **TypeScript verifier (\`validateInvoice\`):** Checks half-up rounding to two decimal places for \`BR-CO-10..17\` totals, \`BG-23\` VAT rate bucket reconciliation, UN/ECE Rec 20 unit codes, ISO 3166-1 countries, ISO 4217 currencies, ISO 13616 Mod-97 IBAN check digits, and KoSIT XRechnung 3.0 \`BR-DE-*\` + Mod-97 \`Leitweg-ID\` rules.
3. **Deterministic Artifact Compilers (\`POST /api/v1/compile\`):**
   - **Factur-X 1.0.07 / ZUGFeRD 2.3 PDF/A-3 (\`format: "facturx-pdf"\`):** Generates a human-readable PDF/A-3B invoice with embedded \`factur-x.xml\` (\`AFRelationship: /Alternative\`) and XMP \`fx:ConformanceLevel = EN 16931\`.
   - **UN/CEFACT D16B CrossIndustryInvoice XML (\`format: "cii"\`):** Compliant with Factur-X EN 16931 and German KoSIT XRechnung 3.0 CII.
   - **OASIS UBL 2.1 Invoice XML (\`format: "ubl"\`):** Zero-empty-tag UBL 2.1 compliant with Peppol BIS Billing 3.0 and German KoSIT XRechnung 3.0 UBL.

## 2. Complete 41-Rule Deterministic Verification Catalog

### Core EN 16931 Structural & Line Rules (20 checks)
1. \`BR-01\` (\`BT-24\`): Specification / profile identifier present (\`EN16931\`, \`FACTUR-X\`, \`XRECHNUNG\`, \`PEPPOL-BIS-3\`).
2. \`BR-02\` (\`BT-1\`): Unique non-empty Seller Invoice number.
3. \`BR-03\` (\`BT-2\`): Valid ISO 8601 Invoice issue date (\`YYYY-MM-DD\`).
4. \`BR-04\` (\`BT-3\`): Valid UNTDID 1001 Invoice type code (\`380\`, \`381\`, \`384\`, \`389\`).
5. \`BR-05\` (\`BT-5\`): Valid ISO 4217 3-letter currency code (e.g. \`EUR\`).
6. \`BR-06\` (\`BT-27\`): Seller legal name present.
7. \`BR-07\` (\`BT-44\`): Buyer legal name present.
8. \`BR-08\` (\`BG-5\`): Seller postal address group present.
9. \`BR-09\` (\`BT-40\`): Valid ISO 3166-1 alpha-2 Seller country code.
10. \`BR-10\` (\`BG-8\`): Buyer postal address group present.
11. \`BR-11\` (\`BT-55\`): Valid ISO 3166-1 alpha-2 Buyer country code.
12. \`BR-12\` (\`BT-106\`): Sum of Invoice line net amounts present.
13. \`BR-13\` (\`BT-109\`): Invoice total amount without VAT present.
14. \`BR-14\` (\`BT-112\`): Invoice total amount with VAT present.
15. \`BR-15\` (\`BT-115\`): Amount due for payment present.
16. \`BR-16\` (\`BG-25\`): At least one Invoice line present.
17. \`BR-21\` (\`BT-126\`): Every Invoice line has a unique non-empty identifier.
18. \`BR-22\` (\`BT-129\`): Every Invoice line has a finite numeric quantity.
19. \`BR-23\` (\`BT-130\`): Every Invoice line uses an official UN/ECE Rec 20/21 unit code (\`C62\`, \`HUR\`, \`DAY\`, \`MON\`, \`KGM\`, \`LS\`, etc.).
20. \`BR-24\` (\`BT-131\`): Line net amount equals \`roundHalfUp(quantity * unitPrice - allowance + charge)\`.
21. \`BR-25\` (\`BT-153\`): Every Invoice line has an Item name.
22. \`BR-27\` (\`BT-146\`): Item net unit price is non-negative (\`>= 0\`).

### Invoice Totals, Tax & Payment Rules (19+ profile checks across EN 16931 / XRechnung / Factur-X / Peppol)
23. \`BR-CO-09\` (\`BT-31\`/\`BT-48\`): Seller and Buyer EU VAT IDs match ISO country prefix + alphanumeric structure.
24. \`BR-CO-10\` (\`BT-106\`): \`sumOfLineNetAmounts == sum(lines[i].lineNetAmount)\`.
25. \`BR-CO-11\` (\`BT-107\`): \`allowancesTotal == sum(document allowances)\`.
26. \`BR-CO-12\` (\`BT-108\`): \`chargesTotal == sum(document charges)\`.
27. \`BR-CO-13\` (\`BT-109\`): \`taxExclusiveAmount == BT-106 - BT-107 + BT-108\`.
28. \`BR-CO-14\` (\`BT-110\`): \`taxTotalAmount == sum(BG-23 taxBreakdown[j].taxAmount)\`.
29. \`BR-CO-15\` (\`BT-112\`): \`taxInclusiveAmount == taxExclusiveAmount + taxTotalAmount\`.
30. \`BR-CO-16\` (\`BT-115\`): \`payableAmount == taxInclusiveAmount - prepaidAmount + roundingAmount\`.
31. \`BR-CO-17\` (\`BT-117\`): Each \`BG-23\` VAT bucket satisfies \`taxAmount == roundHalfUp(taxableAmount * taxPercent / 100)\`.
32. \`BR-CO-25\` (\`BT-9\`/\`BT-20\`): Positive payable amount requires \`dueDate\` or \`paymentTerms\`.
33. \`BR-CO-26\` (\`BT-30\`/\`BT-31\`/\`BT-32\`): Seller VAT ID, legal registration ID, or tax registration ID present.
34. \`BR-S-01\` / \`BR-S-02\` / \`BR-S-05\` / \`BR-S-08\` / \`BR-S-09\` / \`BR-S-10\`: Standard-rated (\`S\`) VAT bucket grouping, \`rate > 0\`, Seller VAT presence, exact basis reconciliation, and prohibition of exemption text on \`S\` buckets (plus \`BR-Z-05\` and \`BR-E/AE/K/G/O-10\` exemption checks).
35. \`BR-49\` (\`BT-81\`): Valid UNTDID 4461 Payment means code (e.g. \`58\` SEPA credit transfer, \`30\` Credit transfer, \`48\` Card).
36. \`BR-61\` (\`BT-84\`): Credit transfer means (\`30\`/\`58\`) require Beneficiary IBAN.
37. \`BR-IBAN-MOD97\` (\`BT-84\`): Country-specific IBAN length + ISO 13616 / ISO 7064 Mod 97-10 check-digit verification.
38. \`BR-DE-2\`, \`BR-DE-5\`, \`BR-DE-6\`, \`BR-DE-7\` (\`BG-6\`): German KoSIT XRechnung 3.0 mandatory Seller contact group (name, phone >= 3 digits, email).
39. \`BR-DE-3\`, \`BR-DE-4\`, \`BR-DE-8\`, \`BR-DE-9\` (\`BT-37\`/\`BT-38\`/\`BT-52\`/\`BT-53\`): German XRechnung mandatory Seller & Buyer city and postal code.
40. \`BR-DE-15\` & \`BR-DE-17\` (\`BT-10\`): German XRechnung mandatory \`buyerReference\` (\`Leitweg-ID\`) + ISO 7064 Mod 97-10 routing check-digit verification.
41. Profile-specific routing & registration checks: \`BR-FR-01\` (French 9-digit SIREN / 14-digit SIRET in \`BT-30\`) and \`PEPPOL-EN16931-R003\` / \`R010\` / \`R020\` (Buyer reference or PO reference + Peppol SMP electronic endpoints \`BT-34\`/\`BT-49\`).

## 3. Streamable HTTP MCP Integration (\`POST ${origin}/mcp\`)

### Claude Desktop / Cursor / Windsurf Configuration
\`\`\`json
{
  "mcpServers": {
    "clearinvoice-eu": {
      "type": "http",
      "url": "${origin}/mcp"
    }
  }
}
\`\`\`
*(Optional: add \`"headers": { "Authorization": "Bearer ci_live_<workspace>_<secret>" }\` after calling \`POST ${origin}/api/v1/keys\` or upgrading to Pro).*

### Example JSON-RPC 2.0 Tool Call (\`map_and_compile_einvoice\`)
\`\`\`bash
curl -X POST ${origin}/mcp \\
  -H "Content-Type: application/json" \\
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/call",
    "params": {
      "name": "map_and_compile_einvoice",
      "arguments": {
        "profile": "XRECHNUNG",
        "outputFormat": "cii",
        "input": {
          "object": "invoice",
          "number": "RE-2027-001",
          "currency": "eur",
          "account_name": "Spree Cloud GmbH",
          "account_country": "DE",
          "account_tax_ids": [{"value": "DE123456789"}],
          "seller_contact": {"name": "Buchhaltung", "phone": "+49 30 5550199", "email": "rechnung@spreecloud.de"},
          "seller_address": {"line1": "Friedrichstr. 100", "postal_code": "10117", "city": "Berlin", "country": "DE"},
          "seller_iban": "DE89370400440532013000",
          "buyer_reference": "04011000-1234512345-06",
          "customer_name": "Mittelstand Maschinenbau GmbH",
          "customer_address": {"line1": "Industriestr. 42", "postal_code": "80331", "city": "Muenchen", "country": "DE"},
          "default_tax_rates": [{"percentage": 19}],
          "lines": {"data": [{"description": "Enterprise API Lizenz Januar 2027", "quantity": 1, "unit_amount": 49000, "unit": "MON"}]}
        }
      }
    }
  }'
\`\`\`

## 4. Quotas, Pricing & Billing

- **Free Sandbox:** Unlimited validation and 3 lifetime exports per workspace (anonymous IP or self-serve \`POST /api/v1/keys\`), \`$0/mo\`.
- **25-Invoice Pack:** $19 once for 25 exports: ${offers().packUrl}
- **Starter:** $19/month for 100 exports per month: ${offers().starterUrl}
- **ClearInvoice EU Pro:** \`10,000\` validations/compilations per month, full Factur-X PDF/A-3 + XRechnung 3.0.2 + Peppol UBL 2.1 + Workers AI Mapper, \`$49/mo\` via Polar.sh: ${PRO_URL}
- [One-time setup packages](${origin}/setup)
- ${wiseInvoiceRequest.method} ${wiseInvoiceRequest.url} — ${wiseInvoiceRequest.description}
- **HTTP 402 x402 Upgrade Contract:** When free quota is exhausted, REST and MCP endpoints return structured \`HTTP 402 Payment Required\` with workspace-tagged upgrade URLs; Polar webhook (\`POST /api/webhooks/polar\`) credits the purchased pack or activates the selected subscription.
`;
}
