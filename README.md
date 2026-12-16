# ClearInvoice EU
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-nsangwan-clearinvoice-eu-54225469/badge.svg)](https://www.tensorblock.co/mcp/servers/github-nsangwan-clearinvoice-eu-54225469)


**2027 AI Schema Mapper + 100% Deterministic EN 16931 / Factur-X 1.0.07 / KoSIT XRechnung 3.0 / Peppol BIS Billing 3.0 Compiler & Streamable HTTP MCP Server on Cloudflare Workers**

Live Production Workbench & API:
- Primary Custom Domain: `https://clearinvoice.pistacks.com`
- Hosted MCP endpoint: `https://clearinvoice.pistacks.com/mcp`
- [Install in Cline and verify the connection](llms-install.md)

## Why ClearInvoice EU

European B2B e-invoicing mandates—**France Factur-X** (Sept 2026–Sept 2027 DGFiP / Chorus Pro wave), **Germany XRechnung 3.0** (B2G + B2B Wachstumschancengesetz), and **Peppol BIS Billing 3.0**—reject invoices for single-cent VAT rounding drift (`BR-CO-15`, `BR-CO-17`), unnormalized human unit strings (`"hours"` instead of UN/ECE Rec 20 `"HUR"`), missing Seller contact fields (`BR-DE-2`), or mistyped IBAN / `Leitweg-ID` Mod-97 check digits.

Pure LLMs hallucinate XML namespaces and penny arithmetic. Rigid legacy XML converters choke on real-world Stripe, Shopify, CSV, and custom ERP exports.

**ClearInvoice EU combines both layers cleanly:**
1. **Fuzzy Ingestion & Conversational Steering (`src/ai/`):** Maps messy Stripe cent-based invoices, Shopify B2B orders, CSV rows, or plain-English invoice text into canonical EN 16931 JSON using Cloudflare Workers AI (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) + deterministic ERP field heuristics, running up to **3 self-correction verifier turns** without ever fabricating missing VAT IDs or IBANs.
2. **100% Deterministic EN 16931 Verifier & Compiler (`src/engine/`):**
   - Verifies `BR-01`..`BR-27` mandatory fields & code lists, `BR-CO-09`..`BR-CO-26` half-up 2-decimal penny-exact arithmetic, `BR-S-01`..`BR-S-10` standard-rated VAT invariants, **ISO 13616 Mod-97 IBAN checksums** across 75+ countries, and **KoSIT XRechnung 3.0 `BR-DE-*` + `Leitweg-ID` Mod-97** rules.
   - Compiles **Factur-X 1.0.07 Hybrid PDF/A-3** (visual A4 invoice with embedded `factur-x.xml` Associated File & uncompressed XMP `<fx:ConformanceLevel>EN 16931</fx:ConformanceLevel>` metadata), **Peppol / XRechnung OASIS UBL 2.1 XML**, and **UN/CEFACT CII D16B XML**.
3. **Per-Tenant SQLite Durable Object Metering & Streamable HTTP MCP (`src/billing/`, `src/mcp/`):**
   - Isolated per-workspace SQLite `BillingLedgerDO` enforcing 25 free validations/compilations per month, hard monthly AI token margin guardrails, Web Crypto HMAC-SHA256 verified **Polar.sh** & **Dodo Payments** entitlement webhooks, and structured `HTTP 402` (`x402`) upgrade responses.
   - Native Streamable HTTP / JSON-RPC 2.0 MCP server at `/mcp` exposing `validate_en16931_invoice`, `map_and_compile_einvoice`, and `explain_schematron_error`.

---

## Quick Start

```bash
npm install
npm run types      # Generates worker-configuration.d.ts from wrangler.jsonc
npm test           # Runs Vitest tests inside the Cloudflare Workers runtime
npm run build      # Strict tsc --noEmit + wrangler deploy --dry-run
npm run deploy     # Deploys to Cloudflare Workers
```

## REST API & Streamable HTTP MCP Endpoints

| Endpoint | Method | Description |
| --- | --- | --- |
| `/` | `GET` | Interactive Split-Pane EN 16931 Compliance Workbench |
| `/docs` | `GET` | Developer REST v1 & MCP Integration Reference |
| `/api/v1/keys` | `POST` | Self-serve instant Sandbox Bearer API key generator (`25/mo` free) |
| `/api/v1/map` | `POST` | Messy Stripe/Shopify/ERP/CSV/text → Verified EN 16931 JSON (3-turn verifier) |
| `/api/v1/steer` | `POST` | Plain-English conversational mutations + immediate deterministic re-validation |
| `/api/v1/validate` | `POST` | Deterministic EN 16931 / Factur-X / XRechnung / Peppol verifier (JSON or UBL/CII XML) |
| `/api/v1/compile` | `POST` | Compiles `facturx-pdf` (PDF/A-3 + embedded XML), `ubl` (UBL 2.1), `cii` (CII D16B), or `all` |
| `/mcp` | `GET` / `POST` | Streamable HTTP / JSON-RPC 2.0 MCP Server for Claude, Cursor & enterprise agents |
| `/api/webhooks/polar` | `POST` | HMAC-SHA256 verified Polar.sh subscription entitlement webhook |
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
