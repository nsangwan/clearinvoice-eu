# Connect ClearInvoice EU to Cline

The hosted server needs no local build or credentials to start. Open Cline’s MCP settings and edit `cline_mcp_settings.json`. Merge only the `clearinvoice-eu` entry into the existing `mcpServers` object. Preserve all other servers and settings. Save the file and connect to ClearInvoice EU in Cline.

```json
{
  "mcpServers": {
    "clearinvoice-eu": {
      "type": "streamableHttp",
      "url": "https://clearinvoice.pistacks.com/mcp",
      "disabled": false,
      "autoApprove": []
    }
  }
}
```

## Verify without spending a unit

Confirm that Cline lists all three tools.

- `validate_en16931_invoice` checks invoice structure and rules.
- `map_and_compile_einvoice` maps invoice data and generates output files.
- `explain_schematron_error` explains a rule and costs zero units.

Call `explain_schematron_error` with `{"ruleOrError":"BR-02"}`. Expect `result.isError=false`, `result.structuredContent.ruleId="BR-02"` and `result.structuredContent.btCode="BT-1"`.

## Limits and private workspaces

The anonymous workspace is shared by IP address and includes 3 lifetime free exports. Validation is unlimited. Each map_and_compile_einvoice call exports one invoice.

For a provisioned workspace, add `"headers":{"Authorization":"Bearer <private-api-key>"}` alongside `"url"` in the server entry. Replace the placeholder only in your private settings. Never paste real keys in docs, chat or Git.

Do not use `X-Client-Key` (ClearSheet only) or `X-Polar-License-Key` (triggers license activation).

ClearInvoice EU provides technical conversion and structural validation for EN 16931, XRechnung, Factur-X and Peppol. It does not execute payments, give tax advice or guarantee legal compliance.
