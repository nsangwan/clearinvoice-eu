import { afterEach, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import worker from "../src/index";

const base = "https://ops.pistacks.com/v1/evals/";
const token = crypto.randomUUID();
const bindings = { ...env, OPS_EVAL_INGEST_TOKEN: token };
const post = async (path: string, body: object, headers = {}, workerEnv: Env = bindings) => {
  const pending: Promise<unknown>[] = [];
  const response = await worker.fetch(new Request("https://clearinvoice.pistacks.com" + path, {
    method: "POST", body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", "x-ops-telemetry-test": "1", ...headers },
  }), workerEnv, { waitUntil: (p: Promise<unknown>) => pending.push(p) } as unknown as ExecutionContext);
  await Promise.all(pending);
  return response;
};
afterEach(() => { vi.restoreAllMocks(); });

it("validates feedback locally and forwards only the expected fields", async () => {
  const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ ok: true }));
  const route = "/api/price-feedback";
  for (const email of ["", "bad@", "a@b", null]) {
    expect((await post(route, { email })).status).toBe(400);
  }
  expect(mock).not.toHaveBeenCalled();
  const fields = { email: "buyer@example.org", targetPrice: "€20", note: "monthly" };
  expect((await post(route, { ...fields, app: "other", token: "drop" })).status).toBe(200);
  expect(mock).toHaveBeenCalledTimes(1);
  const [url, init] = mock.mock.calls[0];
  expect(url).toBe(base + "price-feedback");
  expect(init?.method).toBe("POST");
  expect(JSON.parse(String(init?.body))).toEqual({
    ...fields, app: "clearinvoice-eu", plan: "pro", timestamp: expect.any(String),
  });
  mock.mockResolvedValueOnce(new Response("private", { status: 503 }));
  expect((await post(route, fields)).status).toBe(502);
  mock.mockRejectedValueOnce(new Error("offline"));
  expect((await post(route, fields)).status).toBe(502);
});

const route = "/api/v1/validate";
const invoice = { invoiceNumber: "user-123", seller: { name: "Test" } };
it("captures scrubbed validation output without changing the response on Ops failure", async () => {
  const mock = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
  const response = await post(route, { invoice, api_key: "hidden", extra: {
    contact: "buyer@example.org", accessToken: "hidden", iban: "hidden", pan: "hidden", password: "hidden",
    raw: JSON.stringify({ secret: "hidden", text: "Bearer hidden DE89 3704 0044 0532 0130 00" }),
    card: "4242-4242-4242-4242",
  } });
  expect(response.status).toBe(200);
  const result = await response.json() as any;
  const captures = mock.mock.calls.filter(([url]) => url === base + "real-runs");
  expect(captures).toHaveLength(1);
  const init = captures[0][1];
  const headers = new Headers(init?.headers);
  expect(headers.get("Authorization")).toBe(`Bearer ${token}`);
  expect(headers.has("X-PiStack-Internal")).toBe(false);
  const body = String(init?.body);
  expect(body).not.toContain(token);
  expect(body).not.toMatch(/hidden|DE89|4242-4242|buyer@example/);
  expect(JSON.parse(body)).toMatchObject({
    app: "clearinvoice-eu", route, inputPayload: { invoice }, outputPayload: { validation: { valid: false } },
    runId: expect.any(String), isInternal: false, isSample: false, ts: expect.any(String),
    durationMs: expect.any(Number), errors: result.validation.errors, warnings: result.validation.warnings,
  });
});

it("returns validation results without ingest when the secret is absent", async () => {
  const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  const response = await post(route, { invoice }, {}, { ...env, OPS_EVAL_INGEST_TOKEN: undefined });
  expect(response.status).toBe(200);
  expect(mock.mock.calls.some(([url]) => url === base + "real-runs")).toBe(false);
});

it("skips samples, internal traffic and probes", async () => {
  const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  await post(route, { invoice, isSample: true });
  await post(route, { invoice, sample_run: true });
  await post(route, { invoice, stage: "sample_run" });
  await post(route, { invoice, initialPreview: true });
  await post(route + "?preview=1", { invoice });
  await post(route + "?qa=1", { invoice });
  await post(route, { invoice }, { "X-PiStack-Sample": "1" });
  await post(route, { invoice }, { "X-PiStack-Internal": "1" });
  await post(route + "?internal=1", { invoice });
  await post(route, { invoice }, { "User-Agent": "PiStack-Probe" });
  expect(mock.mock.calls.some(([url]) => url === base + "real-runs")).toBe(false);
});

it("bounds UTF-8 captures and omits PDF bytes", async () => {
  const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  await post(route, { invoice, text: "€".repeat(30000), facturXPdfBase64: "private" });
  const call = mock.mock.calls.find(([url]) => url === base + "real-runs");
  expect(call).toBeDefined();
  const body = String(call?.[1]?.body);
  expect(new TextEncoder().encode(body).length).toBeLessThan(65536);
  expect(body).not.toContain("private");
});

it("captures the MCP tool and scrubbed output only for own data", async () => {
  const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  const name = "explain_schematron_error";
  for (const isSample of [true, false]) {
    await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name, arguments: { ruleOrError: "BR-CO-15", isSample } } });
  }
  const calls = mock.mock.calls.filter(([url]) => url === base + "real-runs");
  expect(calls).toHaveLength(1);
  expect(JSON.parse(String(calls[0][1]?.body))).toMatchObject({
    route: "/mcp", inputPayload: { toolName: name }, outputPayload: { ruleId: "BR-CO-15" },
  });
});

it("returns while the eval POST is still pending", async () => {
  let finish!: (r: Response) => void;
  const upstream = new Promise<Response>(resolve => { finish = resolve; });
  const pending: Promise<unknown>[] = [];
  const mock = vi.spyOn(globalThis, "fetch").mockImplementation(url =>
    url === base + "real-runs" ? upstream : Promise.resolve(new Response()));
  try {
    const response = await worker.fetch(new Request("https://clearinvoice.pistacks.com/api/v1/map", {
      method: "POST", headers: { "x-ops-telemetry-test": "1" },
      body: JSON.stringify({ input: invoice, allowAi: false }),
    }), bindings, { waitUntil: (p: Promise<unknown>) => pending.push(p) } as unknown as ExecutionContext);
    expect(response.status).toBe(200);
    expect(mock.mock.calls.some(([url]) => url === base + "real-runs")).toBe(true);
    expect(pending.length).toBeGreaterThan(0);
  } finally {
    finish(new Response(null, { status: 500 }));
    await Promise.all(pending);
  }
});

it("renders collapsed price feedback without upgrade tracking on expand or submit", async () => {
  const { priceFeedbackForm, feedbackScript, feedbackStyles } = await import("../src/ui/price-feedback");
  expect(priceFeedbackForm).toContain(`<details class="price-feedback">
  <summary>Need a lower price? Tell us what's fair.</summary>`);
  expect(priceFeedbackForm).toContain(`action="/api/price-feedback"`);
  expect(feedbackStyles).toContain("margin:14px 0 0");
  expect(priceFeedbackForm + feedbackScript).not.toMatch(/upgrade_click|data-ops-upgrade|data-checkout|intent|sendBeacon/);
  expect(feedbackScript.match(/fetch\(/g)).toHaveLength(1);
  expect(feedbackScript).toContain("fetch(form.action,");
});

it.each(["Too expensive", "Need one-time pack", "Missing format"])("reports a canceled checkout reason: %s", async reason => {
  const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ ok: true }));
  expect((await post("/api/price-feedback", { reason })).status).toBe(200);
  const [url, init] = mock.mock.calls[0];
  expect(url).toBe(base + "price-feedback");
  expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer " + token);
  expect(JSON.parse(String(init?.body))).toMatchObject({
    plan: "checkout-canceled", note: reason, email: "anonymous@checkout.invalid",
  });
  expect((await post("/api/price-feedback", { reason: "other" })).status).toBe(400);
  expect(mock).toHaveBeenCalledTimes(1);
});
