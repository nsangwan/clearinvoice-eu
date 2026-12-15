import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { mapMessyInputToEn16931, SAMPLE_STRIPE_INVOICE_JSON } from "../src/ai";
import { handleMcpPostJsonRpc, MCP_TOOLS_CATALOG } from "../src/mcp/server";
import type { OpsEventPayload } from "../src/opsTelemetry";

async function call(name: string, args: object) {
  const events: OpsEventPayload[] = [];
  const request = new Request("https://clearinvoice.example/mcp", {
    method: "POST",
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const response = await handleMcpPostJsonRpc(request, {
    env,
    meterOperation: async () => ({
      authenticated: true, allowed: true, allowAi: false,
      snapshot: {
        workspaceId: "test", plan: "free", periodMonth: "2026-12",
        quotaLimit: 25, quotaUsed: 1, quotaRemaining: 24,
        aiTokenCap: 0, aiTokensUsed: 0, aiTokensRemaining: 0,
        billingProvider: null, externalSubscriptionId: null,
      },
    }),
    recordAiTokens: async () => {},
    onOpsEvent: event => events.push(event),
  });
  const { result } = await response.json() as any;
  const stages = events.flatMap(event => event.kind === "funnel" ? [event.stage] : []);
  return { result, data: result.structuredContent, events, stages };
}

const validate = "validate_en16931_invoice";
const map = "map_and_compile_einvoice";

describe.each([validate, map])("%s", name => {
  it("advertises an optional sample flag", () => {
    const schema = MCP_TOOLS_CATALOG.find(tool => tool.name === name)!.inputSchema;
    expect(schema.properties.isSample).toMatchObject({ type: "boolean", default: false });
    expect(schema.required).not.toContain("isSample");
  });

  it.each([undefined, false, true])("classifies a valid run with isSample=%s", async isSample => {
    const args = name === validate
      ? { invoice: (await mapMessyInputToEn16931(SAMPLE_STRIPE_INVOICE_JSON, { allowAi: false })).invoice }
      : { input: SAMPLE_STRIPE_INVOICE_JSON, outputFormat: "ubl" };
    const { data, stages } = await call(name, { ...args, isSample });
    expect((data.report ?? data.validation).valid).toBe(true);
    expect(data.repairHint).toBeUndefined();
    expect(stages.sort()).toEqual(["mcp_call", isSample ? "sample_run" : "own_data_success"]);
  });

  it.each([false, true])("returns repair guidance without success for invalid data with isSample=%s", async isSample => {
    const input = { invoiceNumber: "", currencyCode: "", seller: { name: "" } };
    const args = name === validate ? { invoice: input } : { input, outputFormat: "ubl" };
    const { data, stages, events } = await call(name, { ...args, isSample });
    expect(stages.sort()).toEqual(isSample ? ["mcp_call", "sample_run"] : ["mcp_call"]);
    const report = data.report ?? data.validation;
    expect(report.valid).toBe(false);
    expect(events).toContainEqual(expect.objectContaining({ kind: "friction", rule: report.errors[0].ruleId }));
    const { missingOrInvalidFields, recommendedAction } = data.repairHint;
    expect(missingOrInvalidFields).toHaveLength(5);
    expect(missingOrInvalidFields).toContainEqual({ ruleId: "BR-02", btCode: "BT-1", message: expect.any(String) });
    expect(missingOrInvalidFields).toContainEqual({ ruleId: "BR-06", btCode: "BT-27", message: expect.any(String) });
    expect(recommendedAction).toContain(map);
    expect(recommendedAction).toContain("humanInputGaps");
  });
});

it.each(["test", "<broken", "null"])("explains invalid invoice syntax for %s", async invoice => {
  const { result, events, stages } = await call(validate, { invoice });
  expect(stages).toEqual([]);
  expect(events).toContainEqual(expect.objectContaining({ rule: "XML_OR_JSON_PARSE_ERROR" }));
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain("EN 16931 JSON object");
  expect(result.content[0].text).toContain("UBL/CII XML");
  expect(result.content[0].text).toContain(map);
});

it("only counts the dispatch for rule explanations", async () => {
  const { stages } = await call("explain_schematron_error", { ruleOrError: "BR-02", isSample: true });
  expect(stages).toEqual(["mcp_call"]);
});

it("summarizes a repeated rule and business term once while preserving both line errors", async () => {
  const { invoice } = await mapMessyInputToEn16931(SAMPLE_STRIPE_INVOICE_JSON, { allowAi: false });
  for (const line of invoice.lines) line.name = "";
  const { data } = await call(validate, { invoice });
  expect(data.report.errors.filter((e: { ruleId: string }) => e.ruleId === "BR-25")).toHaveLength(2);
  expect(data.repairHint.missingOrInvalidFields).toEqual([
    { ruleId: "BR-25", btCode: "BT-153", message: data.report.errors[0].message },
  ]);
});
