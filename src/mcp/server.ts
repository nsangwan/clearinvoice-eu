import { repairHint, SETUP_URL, wiseInvoiceRequest } from "../repair";
import { invoiceNumberOf, normalizeInvoiceAliases, safeJsonParse, sanitizePlainValue } from "../engine/normalize";
import { offers, DODO_URL, WISE_URL } from "../checkout";
import { validationExample } from "./example";
import registry from "../../server.json";
import {
  InvoiceProfile,
  ValidationIssue,
  compileCiiXml,
  compileFacturXPdf,
  compileUblXml,
  computeInvoiceStatus,
  explainSchematronError,
  validateInvoice,
  validateXmlRoundTrip,
} from "../engine";
import {
  executeControlledCompile,
  resolveCompatibleFormats,
  type CompileFormat,
} from "../engine/compile-service";
import { GENERIC_JSON_EXAMPLE, mapMessyInputToEn16931 } from "../ai";
import type { BillingLedgerDO, QuotaCheckResult } from "../billing/ledger-do";
import { OPS_APP, OpsEventPayload } from "../opsTelemetry";

export const MCP_PROTOCOL_VERSION = "2025-03-26";

const sampleProperty = {
  type: "boolean",
  default: false,
  description: "Set true for example or demo data to count this as a sample run.",
};

const mapCompileExample = {
  isSample: true,
  profile: "FACTUR-X" as const,
  outputFormat: "cii" as const,
  input: {
    invoice_number: "INV-2026-001",
    issue_date: "2026-01-15",
    due_date: "2026-02-14",
    currency: "EUR",
    seller: { name: "Example SAS", vatId: "FR40303265045", address: { countryCode: "FR" } },
    buyer: { name: "Demo SAS", address: { countryCode: "FR" } },
    lines: [{ name: "Consulting", quantity: 1, unit_price: 100, tax_rate: 20 }],
  },
};

const validateInvoiceTool = {
  name: "validate_en16931_invoice",
  title: "Validate EN 16931 / XRechnung / Factur-X / Peppol invoice",
  description:
    `Validate EN 16931 JSON, UBL 2.1 XML or CII XML against EN 16931, Factur-X, XRechnung or Peppol BIS Billing 3.0. Required JSON fields: invoiceNumber (BT-1), issueDate (BT-2), typeCode (BT-3), currencyCode (BT-5), seller ({ name, address: { countryCode } }), buyer ({ name, address: { countryCode } }), lines, taxBreakdown, totals. Accepts camelCase/snake_case/BT-code aliases, flat party fields, stringified JSON, direct top-level fields, or bounded nested invoice/input/payload/data/json wrappers. Missing BT-1 returns -32602 with error.data.repairHint. Other validation failures return a rule report and repairHint. Example arguments: ${JSON.stringify(validationExample)}. For XML, set invoice to the full UBL or CII XML string starting with <.`,
  inputSchema: {
    type: "object",
    properties: {
      invoice: {
        description:
          "EN16931Invoice object or JSON string (required: invoiceNumber, issueDate, typeCode, currencyCode, seller.name, seller.address.countryCode, buyer.name, buyer.address.countryCode, lines, taxBreakdown, totals; camelCase/snake_case/BT-code aliases and bounded nested invoice/input/payload/data/json wrappers are accepted) or raw UBL 2.1 / CII XML starting with <. For messy data or auto-calculated totals, use map_and_compile_einvoice.",
        oneOf: [{ type: "object" }, { type: "string" }],
      },
      isSample: sampleProperty,
      profile: {
        type: "string",
        enum: ["EN16931", "FACTUR-X", "XRECHNUNG", "PEPPOL-BIS-3"],
        description:
          "Compliance profile whose rule set is applied on top of core EN 16931: 'XRECHNUNG' adds German BR-DE-* rules and Leitweg-ID checks, 'FACTUR-X' the French Factur-X 1.0.07 rules, 'PEPPOL-BIS-3' Peppol BIS Billing 3.0. Omit to use the profile declared in the invoice (JSON 'profile' field or the XML specification identifier), falling back to core EN 16931.",
      },
    },
    required: ["invoice"],
    examples: [validationExample],
  },
  annotations: {
    title: "Validate EN 16931 / XRechnung / Factur-X / Peppol invoice",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
};

const mapAndCompileTool = {
  name: "map_and_compile_einvoice",
  title: "Map messy invoice data and compile UBL, CII or Factur-X PDF",
  description:
    `Map Stripe, Shopify or ERP JSON, CSV or invoice text to EN 16931 and compile UBL, CII or Factur-X PDF/A-3. Provide invoice_number (BT-1), issue_date (BT-2), currency (BT-5), seller (name, vatId, countryCode), buyer (name, countryCode), and lines; totals and taxBreakdown are calculated automatically. Check validation.valid before using artifacts and review humanInputGaps for missing fields. Minimal input example: ${JSON.stringify(GENERIC_JSON_EXAMPLE)}`,
  inputSchema: {
    type: "object",
    properties: {
      input: {
        description:
          "Source invoice data to map: a Stripe invoice object, Shopify order object, custom ERP JSON object (snake_case or camelCase, flat or nested seller/buyer), a CSV string (header row plus line rows), or plain-English invoice text. JSON objects may also be stringified or wrapped once in invoice, payload, data, or json. For a valid FACTUR-X output include invoice_number, issue_date, currency, seller (name, vatId, address.countryCode), buyer (name, address.countryCode), and lines.",
        oneOf: [{ type: "object" }, { type: "string" }],
      },
      isSample: sampleProperty,
      profile: {
        type: "string",
        enum: ["EN16931", "FACTUR-X", "XRECHNUNG", "PEPPOL-BIS-3"],
        default: "FACTUR-X",
        description:
          "Compliance profile the mapped invoice must pass before compiling. Use 'XRECHNUNG' for German public/B2B recipients (E-Rechnungspflicht), 'FACTUR-X' for French/hybrid PDF invoices, 'PEPPOL-BIS-3' for Peppol network delivery. Defaults to 'FACTUR-X'.",
      },
      outputFormat: {
        type: "string",
        enum: ["ubl", "cii", "facturx-pdf", "all"],
        default: "all",
        description:
          "Artifacts to return: 'ubl' = OASIS UBL 2.1 XML (Peppol/XRechnung), 'cii' = UN/CEFACT CII XML (Factur-X/ZUGFeRD/XRechnung), 'facturx-pdf' = base64 Factur-X PDF/A-3 with embedded factur-x.xml, 'all' = every format. Defaults to 'all'; pick one to keep the response small.",
      },
    },
    required: ["input"],
    examples: [mapCompileExample],
  },
  annotations: {
    title: "Map messy invoice data and compile UBL, CII or Factur-X PDF",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
};

const explainSchematronTool = {
  name: "explain_schematron_error",
  title: "Explain an EN 16931 / XRechnung / Peppol Schematron error",
  description:
    "Explains any EN 16931 (BR-*, BR-CO-*, BR-S-*), German XRechnung (BR-DE-*), or Peppol BIS 3.0 Schematron rule code or raw error log in plain English with exact BT-code mapping and suggested fixes.",
  inputSchema: {
    type: "object",
    properties: {
      ruleOrError: {
        type: "string",
        description:
          "A single business-rule code (e.g. 'BR-CO-15', 'BR-DE-17', 'BR-IBAN-MOD97') or one raw Schematron/validator error line copied verbatim; the rule code is extracted from the line automatically.",
      },
    },
    required: ["ruleOrError"],
  },
  annotations: {
    title: "Explain an EN 16931 / XRechnung / Peppol Schematron error",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
};

const activation = "For Pro, send your Polar license key in the X-Polar-License-Key header with your existing bearer key.";
const recovery = "For license or order recovery, email hello@pistacks.com with your Polar order ID and workspace ID. Never email keys.";

function upgradeDetails(query = "") {
  const links = offers(query);
  const { packUrl, starterUrl, proUrl } = links;
  const pricing = [
    `$19 One-Time 25-Invoice Compliance Pack (25 non-expiring exports) ${packUrl}`,
    `Starter $19/mo (100 exports per month) ${starterUrl}`,
    `Pro $49/mo (10,000 exports per month) ${proUrl}`,
    `Wise B2B invoice ${WISE_URL}`,
  ].join(" | ");
  return {
    lifetimeFreeExports: 3, pricing, ...links,
    wiseUrl: WISE_URL, wiseInvoiceRequest, setupUrl: SETUP_URL, activation, recovery,
  };
}

const upgradeMeta = { upgrade: upgradeDetails() };

function withUpgrade<T extends { description: string }>(tool: T) {
  const { lifetimeFreeExports, pricing } = upgradeMeta.upgrade;
  return {
    ...tool,
    description: `${tool.description}\n\n${lifetimeFreeExports} lifetime free exports. ${pricing}\n${activation} ${recovery}`,
    _meta: upgradeMeta,
  };
}

export const MCP_TOOLS_CATALOG = [
  withUpgrade(validateInvoiceTool),
  withUpgrade(mapAndCompileTool),
  withUpgrade(explainSchematronTool),
] as const;

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function handleMcpGetDiscovery(origin: string, env?: Env): Response {
  return Response.json({
    name: "clearinvoice-eu-mcp",
    version: registry.version,
    protocolVersion: MCP_PROTOCOL_VERSION,
    transport: "streamable-http",
    endpoint: `${origin}/mcp`,
    serverCard: `${origin}/.well-known/mcp/server-card.json`,
    authentication: {
      header: "Authorization: Bearer ci_live_<workspace>_<secret>",
      sandboxKeyEndpoint: `${origin}/api/v1/keys`,
      lifetimeFreeExports: 3,
    },
    _meta: upgradeMeta,
    upgrade: {
      ...offers(),
      plan: "$19 One-Time 25-Invoice Compliance Pack",
      setupUrl: SETUP_URL,
    },
    tools: MCP_TOOLS_CATALOG,
  });
}

export interface McpDeps {
  env: Env;
  workspaceId?: string;
  rawApiKey?: string;
  ledgerStub?: DurableObjectStub<BillingLedgerDO>;
  isSampleExport?: (invoice: import("../engine").EN16931Invoice) => Promise<boolean>;
  meterOperation: (operation: string, units: number) => Promise<QuotaCheckResult>;
  recordAiTokens: (tokens: number) => Promise<void>;
  onRun?: (args: Record<string, unknown>, output: Record<string, unknown>) => void;
  onOpsEvent?: (event: OpsEventPayload) => void;
}

const DIRECT_MCP_INVOICE_KEYS = [
  "seller", "buyer", "lines", "line_items", "lineItems", "items",
  "seller_name", "sellerName", "buyer_name", "buyerName",
  "supplier", "vendor", "seller.name", "supplier.name", "vendor.name", "customer", "BT-27", "bt27", "bt_27",
] as const;

function extractMcpToolPayload(
  args: Record<string, any>,
  primaryKey: "invoice" | "input",
  fallbackKeys: readonly string[]
): unknown {
  if (args[primaryKey] !== undefined) return args[primaryKey];
  for (const key of fallbackKeys) {
    if (args[key] !== undefined) return args[key];
  }
  if (
    invoiceNumberOf({ ...args, id: undefined }) ||
    DIRECT_MCP_INVOICE_KEYS.some((key) => args[key] !== undefined)
  ) {
    const { isSample: _s, profile: _p, outputFormat: _o, ...direct } = args;
    return direct;
  }
  return undefined;
}

function isToolPayload(value: unknown): boolean {
  return typeof value === "string"
    ? value.trim().length > 0 && !/^\s*\{\s*\}\s*$/.test(value)
    : value !== null && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length > 0;
}

function buildProUpgrade(check: QuotaCheckResult, proUrl: string, metered: boolean) {
  return {
    plan: "ClearInvoice EU Pro ($49/mo)",
    ...(metered ? { remainingFreeQuota: check.snapshot.quotaRemaining } : {}),
    deliverables: [
      "10,000 exports per month",
      "Batch Stripe/Shopify/CSV to XRechnung 3.0 & Factur-X PDF/A-3",
      "Dedicated bearer API key for hosted Streamable HTTP MCP (https://clearinvoice.pistacks.com/mcp)",
    ],
    checkoutUrl: proUrl,
    setupUrl: SETUP_URL,
  };
}

function quotaExhaustedResponse(rpcId: unknown, check: QuotaCheckResult, env: Env): Response {
  const query = "?workspace_id=" + encodeURIComponent(check.snapshot.workspaceId);
  const upgrade = upgradeDetails(query);
  return Response.json(
    {
      jsonrpc: "2.0",
      id: rpcId,
      error: {
        code: -32002,
        message: `Payment Required: Export allowance (${check.snapshot.quotaLimit}) exhausted for ${check.snapshot.workspaceId}. ${upgrade.pricing} | B2B setup ${SETUP_URL}\n${upgrade.activation} ${upgrade.recovery}`,
        data: {
          _meta: { upgrade },
          httpStatus: 402,
          quota: check.snapshot,
          polarCheckoutUrl: upgrade.checkoutUrl,
          setupUrl: SETUP_URL,
          wiseInvoiceRequest,
          dodoCheckoutUrl: DODO_URL + query,
        },
      },
    },
    { status: 402 }
  );
}

function toolResult(out: object, check: QuotaCheckResult, metered = true) {
  if (check.snapshot.plan !== "free") {
    return { content: [{ type: "text", text: JSON.stringify(out, null, 2) }], structuredContent: out, isError: false };
  }
  const upgrade = {
    ...upgradeDetails("?workspace_id=" + encodeURIComponent(check.snapshot.workspaceId)),
    remainingFreeQuota: check.snapshot.quotaRemaining,
  };
  const proUpgrade = buildProUpgrade(check, upgrade.proUrl, metered);
  const payload = { ...out, upgrade: upgrade.pricing, proUpgrade: `${proUpgrade.plan} · ${upgrade.proUrl} · ${SETUP_URL}` };
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    _meta: { upgrade },
    structuredContent: { ...out, upgrade, proUpgrade },
    isError: false,
  };
}

// Mirror the Ops ingest allowlist. Never forward arbitrary client metadata.
const opsClients = new Set([
  "claude", "claude-ai", "claude-desktop", "claude-code", "claude-vscode",
  "chatgpt", "codex", "codex-mcp-client", "cursor", "vscode", "cline", "windsurf",
  "gemini-cli", "mcp-inspector", "inspector", "mcp-remote",
]);

function opsClientName(value: unknown): string {
  const name = typeof value === "string" && value.length <= 64 ? value.trim().toLowerCase() : "";
  return opsClients.has(name) ? name : "unknown";
}

export async function handleMcpPostJsonRpc(request: Request, deps: McpDeps): Promise<Response> {
  let body: any;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error: invalid JSON body." },
      },
      { status: 400 }
    );
  }

  const rpcId = body?.id ?? null;
  const method = String(body?.method ?? "");

  if (body?.jsonrpc !== "2.0" || !method) {
    return Response.json(
      {
        jsonrpc: "2.0",
        id: rpcId,
        error: { code: -32600, message: "Invalid Request: expected JSON-RPC 2.0 envelope." },
      },
      { status: 400 }
    );
  }

  // This transport is stateless. Only use metadata supplied on this request.
  const client = body.params?.clientInfo ?? body.params?._meta?.clientInfo ?? body.clientInfo;
  const clientInfo = { name: opsClientName(client?.name) };
  const reportCall = (toolName: string) => deps.onOpsEvent?.({
    app: OPS_APP, kind: "funnel", stage: "mcp_call", route: "/mcp", context: toolName,
    toolName, clientInfo,
  });

  if (method === "initialize") {
    reportCall(method);
    return Response.json({
      jsonrpc: "2.0",
      id: rpcId,
      result: {
        _meta: upgradeMeta,
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: false },
          resources: { listChanged: false, subscribe: false },
          prompts: { listChanged: false },
        },
        serverInfo: {
          name: "clearinvoice-eu-mcp",
          version: registry.version,
        },
        instructions:
          "Use validate_en16931_invoice to verify EN 16931 / Factur-X / XRechnung / Peppol invoices, map_and_compile_einvoice to convert Stripe/Shopify/ERP payloads into compliant XML & Factur-X PDF/A-3, and explain_schematron_error to diagnose BR-* rule failures.",
      },
    });
  }

  if (method === "notifications/initialized") {
    return new Response(null, { status: 202 });
  }

  if (method === "ping") {
    reportCall(method);
    return Response.json({ jsonrpc: "2.0", id: rpcId, result: {} });
  }

  if (method === "resources/list" || method === "prompts/list") {
    reportCall(method);
    const result = method === "resources/list" ? { resources: [] } : { prompts: [] };
    return Response.json({ jsonrpc: "2.0", id: rpcId, result });
  }

  if (method === "tools/list") {
    reportCall(method);
    return Response.json({
      jsonrpc: "2.0",
      id: rpcId,
      result: {
        _meta: upgradeMeta,
        tools: MCP_TOOLS_CATALOG,
      },
    });
  }

  if (method === "tools/call") {
    const toolName = typeof body?.params?.name === "string" ? body.params.name : "";
    const invalidParams = (message: string, issues: ValidationIssue[] = []) => {
      const hint = toolName === validateInvoiceTool.name
        ? repairHint(deps.env, "invoice", issues, message, validationExample.invoice)
        : toolName === mapAndCompileTool.name
          ? repairHint(deps.env, "input", issues, message, mapCompileExample.input)
          : { recommendedAction: toolName === "explain_schematron_error"
              ? "Pass ruleOrError as a non-empty string such as BR-02."
              : "Use tools/list, then pass params.name and params.arguments to tools/call." };
      return Response.json({
        jsonrpc: "2.0", id: rpcId, error: { code: -32602, message, data: { repairHint: hint, _meta: upgradeMeta } },
      });
    };

    const rawArgs = body?.params?.arguments;
    let args: Record<string, any> = {};
    try {
      if (typeof rawArgs === "string") {
        const parsedArgs = safeJsonParse(rawArgs);
        if (parsedArgs && typeof parsedArgs === "object" && !Array.isArray(parsedArgs)) {
          args = parsedArgs as Record<string, any>;
        }
      } else if (rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
        args = sanitizePlainValue(rawArgs) as Record<string, any>;
      }
    } catch {
      return invalidParams("Invalid tool arguments.");
    }
    if (!toolName.trim()) return invalidParams("Missing tool name.");
    if (args.isSample !== undefined && typeof args.isSample !== "boolean") return invalidParams("Expected boolean isSample.");
    if (args.profile !== undefined && !validateInvoiceTool.inputSchema.properties.profile.enum.includes(args.profile)) {
      return invalidParams("Use EN16931, FACTUR-X, XRECHNUNG or PEPPOL-BIS-3.");
    }
    if (toolName === mapAndCompileTool.name && args.outputFormat !== undefined &&
        !mapAndCompileTool.inputSchema.properties.outputFormat.enum.includes(args.outputFormat)) {
      return invalidParams("Use outputFormat ubl, cii, facturx-pdf or all.");
    }
    const isSample = args.isSample === true || request.headers.get("X-PiStack-Sample") === "1";
    const recordRun = (output: Record<string, unknown>) => {
      if (!isSample) deps.onRun?.({ ...args, toolName }, output);
    };
    const funnel = (stage: "sample_run" | "own_data_success") => deps.onOpsEvent?.({
      app: OPS_APP,
      kind: "funnel",
      stage,
      route: "/mcp",
      context: toolName,
      toolName, clientInfo,
    });

    const reportToolRun = () => isSample ? funnel("sample_run") : reportCall(toolName);

    if (toolName === "explain_schematron_error") {
      const ruleOrError =
        args.ruleOrError !== undefined
          ? args.ruleOrError
          : args.rule_or_error ?? args.rule ?? args.code ?? args.error;
      if (typeof ruleOrError !== "string" || !ruleOrError.trim()) {
        return invalidParams("Expected 'ruleOrError' to be a non-empty string.");
      }

      // 0 quota units for rule lookups — verify key validity if supplied
      const check = await deps.meterOperation("mcp:explain_schematron_error", 0);
      if (!check.authenticated) {
        return Response.json(
          {
            jsonrpc: "2.0",
            id: rpcId,
            error: { code: -32001, message: "Invalid or revoked API key." },
          },
          { status: 401 }
        );
      }
      if (!check.allowed) return quotaExhaustedResponse(rpcId, check, deps.env);
      reportToolRun();
      const explanation = explainSchematronError(ruleOrError);
      recordRun(explanation);
      return Response.json({
        jsonrpc: "2.0",
        id: rpcId,
        result: toolResult(explanation, check, false),
      });
    }

    if (toolName === "validate_en16931_invoice") {
      const raw = extractMcpToolPayload(args, "invoice", [
        "input", "xml", "payload", "data", "json", "document", "body",
      ]);
      if (!isToolPayload(raw)) {
        return invalidParams("Expected 'invoice' to be an EN 16931 object or a UBL/CII XML string.");
      }
      const profile = (args.profile as InvoiceProfile | undefined) ?? undefined;

      let report;
      let normalizedKeys: string[] = [];
      let detectedFormat = "EN16931-JSON";
      try {
        if (typeof raw === "string" && raw.trim().startsWith("<")) {
          const rt = validateXmlRoundTrip(raw, profile);
          detectedFormat = `${rt.format}-XML`;
          report = rt.report;
        } else {
          const normalized = normalizeInvoiceAliases(raw);
          normalizedKeys = normalized.normalizedKeys;
          report = validateInvoice(normalized.invoice, { profile });
        }
      } catch (err) {
        return invalidParams(err instanceof Error && err.message === "Payload exceeds maximum allowed size."
          ? err.message : "Provide a valid EN 16931 JSON object or UBL/CII XML invoice.");
      }
      if (report.errors.some(e => e.ruleId === "BR-02")) {
        return invalidParams("Missing invoice number (BT-1). Use the seller's actual invoice number.", report.errors);
      }

      const check = await deps.meterOperation("mcp:validate_en16931_invoice", 0);
      if (!check.authenticated) {
        return Response.json(
          {
            jsonrpc: "2.0",
            id: rpcId,
            error: { code: -32001, message: "Invalid or revoked API key." },
          },
          { status: 401 }
        );
      }
      if (!check.allowed) {
        return quotaExhaustedResponse(rpcId, check, deps.env);
      }

      reportToolRun();
      if (!isSample && !report.valid && report.errors.length > 0) {
        const first = report.errors[0];
        deps.onOpsEvent?.({
          app: OPS_APP,
          kind: "friction",
          route: "/mcp",
          category: "verifier_fail",
          rule: first.ruleId || "EN16931_MCP_VALIDATE_FAIL",
          message: `${report.errors.length} validation error(s) — ${first.ruleId} (${first.btCode})`,
        });
      }

      if (report.valid === true && !isSample) funnel("own_data_success");
      const out = {
        format: detectedFormat,
        ...(normalizedKeys.length && { normalizedKeys }),
        report,
        ...(!report.valid && {
          repairHint: repairHint(
            deps.env, "invoice", report.errors,
            detectedFormat === "EN16931-JSON" && report.errors.some(e => ["BR-02", "BR-05", "BR-06"].includes(e.ruleId))
              ? "Fill the listed fields or pass messy Stripe, Shopify or ERP JSON to map_and_compile_einvoice for the exact humanInputGaps."
              : "Apply the fixSuggestion for each report error and resubmit the corrected invoice.",
            validationExample.invoice
          ),
        }),
        quota: check.snapshot,
      };
      recordRun(out);
      return Response.json({
        jsonrpc: "2.0",
        id: rpcId,
        result: toolResult(out, check),
      });
    }

    if (toolName === "map_and_compile_einvoice") {
      let rawInput = extractMcpToolPayload(args, "input", [
        "invoice", "payload", "data", "json", "document", "body", "xml",
      ]);
      if (!isToolPayload(rawInput)) {
        return invalidParams("Expected 'input' to be an object or non-empty string.");
      }

      const outputFormat: string = args.outputFormat ?? "all";
      const profile: InvoiceProfile =
        (args.profile as InvoiceProfile) ?? (outputFormat === "ubl" ? "EN16931" : "FACTUR-X");

      // Resolve vendor, CSV, text and XML identities locally before billing or AI extraction.
      let mapped;
      try {
        if (typeof rawInput === "string" && /^(?:[\[{]|"\s*\{|```)/.test(rawInput.trimStart())) {
          const decoded = safeJsonParse(rawInput);
          if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
            return invalidParams("Provide a JSON invoice object.");
          }
          rawInput = decoded;
        }
        mapped = await mapMessyInputToEn16931(rawInput, { profile, allowAi: false });
      } catch {
        return invalidParams("Provide a valid invoice export, CSV, invoice text or supported XML.");
      }
      if (mapped.validation.errors.some(e => e.ruleId === "BR-02")) {
        return invalidParams("Missing invoice number (BT-1). Supply the seller's actual invoice number.", mapped.validation.errors);
      }

      let check = await deps.meterOperation("mcp:map_and_compile_einvoice", 0);
      if (!check.authenticated) {
        return Response.json(
          {
            jsonrpc: "2.0",
            id: rpcId,
            error: { code: -32001, message: "Invalid or revoked API key." },
          },
          { status: 401 }
        );
      }
      if (!check.allowed) {
        return quotaExhaustedResponse(rpcId, check, deps.env);
      }

      reportToolRun();
      if (check.allowAi && deps.env.AI && (!mapped.validation.valid || mapped.sourceKind === "plain-text")) {
        let aiResvId: string | null = null;
        let canUseAi = true;
        if (deps.ledgerStub && deps.workspaceId) {
          const reqId = `air_mcp_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
          const resv = await deps.ledgerStub.reserveAiTokens({
            workspaceId: deps.workspaceId,
            reservationId: reqId,
            maxTokens: 8192,
            ttlMs: 300_000,
          });
          if (resv.ok) aiResvId = resv.reservationId;
          else canUseAi = false;
        }
        if (canUseAi) {
          try {
            mapped = await mapMessyInputToEn16931(rawInput, { profile, ai: deps.env.AI, allowAi: true });
          } finally {
            if (aiResvId && deps.ledgerStub && deps.workspaceId) {
              const attempted = Boolean(mapped.aiAttempted);
              const tokens = mapped.aiTokensUsed ?? 0;
              const hasUnknownUsage = Boolean(mapped.aiCallFailed);
              await deps.ledgerStub.reconcileAiTokens({
                workspaceId: deps.workspaceId,
                reservationId: aiResvId,
                actualTokens: hasUnknownUsage ? undefined : tokens,
                releaseFull: !attempted,
              });
            } else if (mapped.aiTokensUsed > 0) {
              await deps.recordAiTokens(mapped.aiTokensUsed);
            }
          }
        }
      }

      if (!isSample && !mapped.validation.valid && mapped.validation.errors.length > 0) {
        const first = mapped.validation.errors[0];
        deps.onOpsEvent?.({
          app: OPS_APP,
          kind: "friction",
          route: "/mcp",
          category: "verifier_fail",
          rule: first.ruleId || "EN16931_MCP_MAP_FAIL",
          message: `${mapped.validation.errors.length} validation error(s) — ${first.ruleId} (${first.btCode})`,
        });
      }

      // Enforce shared profile/format compatibility matrix & review gating across MCP and REST!
      if (resolveCompatibleFormats(profile, outputFormat as CompileFormat).length === 0) {
        const supported = resolveCompatibleFormats(profile, "all").join(", ");
        return invalidParams(
          `Format '${outputFormat}' is not valid for profile '${profile}'. Supported format(s) for ${profile}: ${supported}.`
        );
      }

      const invStatus = computeInvoiceStatus(mapped.validation, mapped.invoice.reviewItems ?? mapped.validation.reviewItems);
      const artifacts: Record<string, string> = {};
      let receiptId: string | undefined;
      let exportedArtifacts: unknown[] | undefined;

      // Only compile & charge export credit when invoice passes ALL rules with zero unresolved review items!
      if (invStatus === "INTERNAL_CHECKS_PASSED") {
        const mcpIdempotencyKey =
          request.headers.get("Idempotency-Key")?.trim() ||
          (typeof args.idempotencyKey === "string" && args.idempotencyKey.trim() ? args.idempotencyKey.trim() : undefined);
        const sampleExempt = isSample && deps.isSampleExport ? await deps.isSampleExport(mapped.invoice) : false;
        if (deps.ledgerStub && deps.workspaceId) {
          const controlled = await executeControlledCompile({
            invoice: mapped.invoice,
            profile,
            format: outputFormat as CompileFormat,
            allowInvalidDraft: false,
            sampleExempt,
            operation: "mcp:map_and_compile_einvoice",
            workspaceId: deps.workspaceId,
            rawApiKey: deps.rawApiKey,
            idempotencyKey: mcpIdempotencyKey,
            ledgerStub: deps.ledgerStub,
          });
          if (!controlled.ok) {
            if (controlled.status === 402 && controlled.snapshot) {
              return quotaExhaustedResponse(rpcId, { ...check, allowed: false, snapshot: controlled.snapshot }, deps.env);
            }
            return invalidParams(controlled.message);
          }
          check = { ...check, snapshot: controlled.snapshot };
          if (controlled.ublXml) artifacts.ublXml = controlled.ublXml;
          if (controlled.ciiXml) artifacts.ciiXml = controlled.ciiXml;
          if (controlled.pdfBytes && controlled.pdfFileName) {
            artifacts.facturXPdfBase64 = uint8ToBase64(controlled.pdfBytes);
            artifacts.facturXPdfFileName = controlled.pdfFileName;
          }
          receiptId = controlled.receiptId;
          exportedArtifacts = controlled.artifacts;
        } else {
          // Mocked unit-test fallback: reserve/meter BEFORE compiling artifacts
          check = await deps.meterOperation("mcp:map_and_compile_einvoice", 1);
          if (!check.allowed) return quotaExhaustedResponse(rpcId, check, deps.env);
          const compatible = resolveCompatibleFormats(profile, outputFormat as CompileFormat);
          for (const fmt of compatible) {
            if (fmt === "ubl") artifacts.ublXml = compileUblXml(mapped.invoice);
            if (fmt === "cii") artifacts.ciiXml = compileCiiXml(mapped.invoice);
            if (fmt === "facturx-pdf") {
              const pdf = await compileFacturXPdf(mapped.invoice);
              artifacts.facturXPdfBase64 = uint8ToBase64(pdf.pdfBytes);
              artifacts.facturXPdfFileName = pdf.fileName;
            }
          }
        }
      }
      if (invStatus === "INTERNAL_CHECKS_PASSED" && !isSample) funnel("own_data_success");
      const out = {
        ...(!mapped.validation.valid && {
          repairHint: repairHint(
            deps.env, "input", mapped.validation.errors,
            mapped.humanInputGaps.find(gap => gap.ruleId === "UNSUPPORTED-XML")?.howToProvide ??
            "Use humanInputGaps to correct the source fields for the failed rules and retry map_and_compile_einvoice.",
            mapCompileExample.input
          ),
        }),
        ...(receiptId ? { receiptId } : {}),
        ...(exportedArtifacts ? { exportedArtifacts } : {}),
        sourceKind: mapped.sourceKind,
        turnsExecuted: mapped.turnsExecuted,
        verificationTurns: mapped.verificationTurns,
        validation: mapped.validation,
        humanInputGaps: mapped.humanInputGaps,
        invoice: mapped.invoice,
        artifacts,
        quota: check.snapshot,
      };

      recordRun(out);
      return Response.json({
        jsonrpc: "2.0",
        id: rpcId,
        result: toolResult(out, check),
      });
    }

    return invalidParams("Unknown tool. Use tools/list for supported names.");
  }

  return Response.json({
    jsonrpc: "2.0",
    id: rpcId,
    error: { code: -32601, message: `Method '${method}' not found.` },
  });
}
