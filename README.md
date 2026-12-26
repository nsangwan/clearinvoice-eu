# ClearInvoice EU
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-nsangwan-clearinvoice-eu-54225469/badge.svg)](https://www.tensorblock.co/mcp/servers/github-nsangwan-clearinvoice-eu-54225469)


ClearInvoice EU checks invoices against EN 16931 and generates Factur-X PDF/A-3, XRechnung or Peppol XML. You can use the web workbench, REST API or hosted MCP server.

Live Production Workbench & API:
- Primary Custom Domain: `https://clearinvoice.pistacks.com`
- Hosted MCP endpoint: `https://clearinvoice.pistacks.com/mcp`
- [Install in Cline and verify the connection](llms-install.md)

## Why ClearInvoice EU

A buyer may reject an invoice for a one-cent VAT difference (`BR-CO-15`, `BR-CO-17`), an invalid unit code, missing seller contact details (`BR-DE-2`) or incorrect IBAN or `Leitweg-ID` check digits.

## How it works

1. **Invoice mapping** (`src/ai/`) converts Stripe invoices, Shopify orders, CSV rows and invoice text into EN 16931 JSON. It uses field rules and Cloudflare Workers AI for up to three mapping attempts and flags missing details such as VAT IDs and IBANs.
2. **Validation and file generation** (`src/engine/`)
   - Verifies `BR-01`..`BR-27` mandatory fields & code lists, `BR-CO-09`..`BR-CO-26` arithmetic with half-up rounding to two decimal places, `BR-S-01`..`BR-S-10` standard-rated VAT invariants, **ISO 13616 Mod-97 IBAN checksums** across 75+ countries, and **KoSIT XRechnung 3.0 `BR-DE-*` + `Leitweg-ID` Mod-97** rules.
   - Compiles **Factur-X 1.0.07 Hybrid PDF/A-3** (visual A4 invoice with embedded `factur-x.xml` Associated File & uncompressed XMP `<fx:ConformanceLevel>EN 16931</fx:ConformanceLevel>` metadata), **Peppol / XRechnung OASIS UBL 2.1 XML**, and **UN/CEFACT CII D16B XML**.
3. **Per-Tenant SQLite Durable Object Metering & Streamable HTTP MCP (`src/billing/`, `src/mcp/`):**
   - Isolated per-workspace SQLite `BillingLedgerDO` enforcing 3 lifetime free exports with unlimited validation, hard monthly AI token margin guardrails, Web Crypto HMAC-SHA256 verified **Polar.sh** & **Dodo Payments** entitlement webhooks, and structured `HTTP 402` (`x402`) upgrade responses.
   - Native Streamable HTTP / JSON-RPC 2.0 MCP server at `/mcp` exposing `validate_en16931_invoice`, `map_and_compile_einvoice`, and `explain_schematron_error`.

---

## Quick Start

```bash
npm install
npm run dev -- --local --port 8792  # Preserves the local origin for MCP, REST and workbench telemetry
npm run types      # Generates worker-configuration.d.ts from wrangler.jsonc
npm test           # Runs Vitest tests inside the Cloudflare Workers runtime
npm run build      # Strict tsc --noEmit + wrangler deploy --dry-run
npm run deploy     # Deploys to Cloudflare Workers
```

Use `npm run dev` for previews. Running `wrangler dev` directly can infer the production hostname from the first configured route.

## REST API & Streamable HTTP MCP Endpoints

| Endpoint | Method | Description |
| --- | --- | --- |
| `/` | `GET` | Interactive Split-Pane EN 16931 Compliance Workbench |
| `/docs` | `GET` | Developer REST v1 & MCP Integration Reference |
| `/api/v1/keys` | `POST` | Self-serve instant Sandbox Bearer API key generator (3 free lifetime exports) |
| `/api/v1/map` | `POST` | Messy Stripe/Shopify/ERP/CSV/text → Verified EN 16931 JSON (3-turn verifier) |
| `/api/v1/steer` | `POST` | Plain-English conversational mutations + immediate deterministic re-validation |
| `/api/v1/validate` | `POST` | Deterministic EN 16931 / Factur-X / XRechnung / Peppol verifier (JSON or UBL/CII XML) |
| `/api/v1/compile` | `POST` | Compiles `facturx-pdf` (PDF/A-3 + embedded XML), `ubl` (UBL 2.1), `cii` (CII D16B), or `all` |
| `/mcp` | `GET` / `POST` | Streamable HTTP / JSON-RPC 2.0 MCP Server for Claude, Cursor & enterprise agents |
| `/api/webhooks/polar` | `POST` | HMAC-SHA256 verified Polar.sh order and subscription entitlement webhook |
| `/api/webhooks/dodo` | `POST` | HMAC-SHA256 verified Dodo Payments subscription entitlement webhook |

## MCP client configuration

### Generic HTTP

Use this entry for clients that expect `"type": "http"`. For Cline, use the [`streamableHttp` configuration](llms-install.md).

```json
{
  "mcpServers": {
    "clearinvoice-eu": {
      "type": "http",
      "url": "https://clearinvoice.pistacks.com/mcp"
    }
  }
}
```

## License

MIT
