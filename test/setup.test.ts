import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleIntake } from "../src/setup";

const inquiry = {
  company: "Agency\r\n<Demo>", email: "agency@example.org", billingSystem: "ERP & CSV",
  targetFormats: "UBL", packageInterest: "multi-format", sample: "<script>test</script>",
};

async function submit(send?: ReturnType<typeof vi.fn>, internal = false, fields = {}, save = vi.fn().mockResolvedValue("ref-15")) {
  const ctx = createExecutionContext();
  const ledger = { allowIntake: async () => true, saveIntake: save };
  const env = {
    BILLING_LEDGER: { getByName: () => ledger },
    INTAKE_EMAIL: send && { send },
  } as unknown as Env;
  const response = await handleIntake(new Request("https://example.org/api/v1/setup-intake", {
    method: "POST", body: JSON.stringify({ ...inquiry, ...fields }),
    headers: { "x-ops-telemetry-test": "1", ...(internal ? { "X-PiStack-Internal": "1" } : {}) },
  }), env, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

describe("setup intake alerts", () => {
  const capture = () => vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  afterEach(() => { vi.restoreAllMocks(); });

  it.each([{}, { checkoutId: "PO-15" }])("sends a replyable alert after persistence %j", async fields => {
    const telemetry = capture();
    const send = vi.fn().mockResolvedValue({});
    const save = vi.fn().mockResolvedValue("ref-15");
    const response = await submit(send, false, fields, save);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      ok: true, referenceId: "ref-15", delivered: true, mailtoHref: expect.any(String),
      nextSteps: "Details received. Save your reference ID ref-15. We’ll follow up by email.",
    });
    expect(telemetry).toHaveBeenCalledTimes("checkoutId" in fields ? 0 : 1);
    if (!("checkoutId" in fields)) {
      expect(JSON.parse(String(telemetry.mock.calls[0][1]?.body))).toMatchObject({ kind: "funnel", stage: "lead_intent" });
    }
    expect(save).toHaveBeenCalledBefore(send);
    expect(send).toHaveBeenCalledOnce();
    const [message] = send.mock.calls[0];
    expect(message).toMatchObject({
      from: "intake@pistacks.com", to: "nitin.sngwn@gmail.com", replyTo: inquiry.email,
    });
    expect(message.subject).not.toMatch(/[\r\n]/);
    for (const value of [...Object.values(inquiry), ...Object.values(fields), "ref-15"]) expect(message.text).toContain(value);
    expect(message.html).toContain("&lt;script&gt;");
    expect(message.html).not.toContain("<script>");
  });

  it("persists the free pilot and identifies it in the intake email", async () => {
    const send = vi.fn().mockResolvedValue({});
    capture();
    const save = vi.fn().mockResolvedValue("ref-pilot");
    const response = await submit(send, false, { packageInterest: "white-label-pilot" }, save);
    expect(await response.json()).toMatchObject({ ok: true, referenceId: "ref-pilot", delivered: true });
    expect(save).toHaveBeenCalledWith({ ...inquiry, packageInterest: "white-label-pilot" });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      text: expect.stringContaining("Package: white-label-pilot"),
    }));
  });

  it("skips internal, rejected and unsaved submissions", async () => {
    const telemetry = capture();
    const send = vi.fn();
    expect((await submit(send, true)).status).toBe(200);
    expect((await submit(send, false, { email: "a@example.com\r\nBcc: b@example.org" })).status).toBe(400);
    await expect(submit(send, false, {}, vi.fn().mockRejectedValue(new Error()))).rejects.toThrow("Could not save");
    expect(send).not.toHaveBeenCalled();
    expect(telemetry).not.toHaveBeenCalled();
  });

  it.each(["missing", "throws", "rejects"])("saves and reports only the reference when email %s", async mode => {
    const telemetry = capture();
    const error = new Error(JSON.stringify(inquiry));
    const send = mode === "missing" ? undefined : mode === "throws"
      ? vi.fn(() => { throw error; }) : vi.fn().mockRejectedValue(error);
    const save = vi.fn().mockResolvedValue("ref-15");
    const fields = mode === "throws" ? { checkoutId: "private-po" } : {};
    const response = await submit(send, false, fields, save);
    expect(save).toHaveBeenCalledWith({ ...inquiry, ...fields });
    if (send) expect(send).toHaveBeenCalledOnce();
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const result = await response.json() as { mailtoHref: string };
    expect(result).toMatchObject({
      ok: true, referenceId: "ref-15", delivered: false,
      nextSteps: "Your details were saved (reference ref-15), but instant email notification wasn’t confirmed. Click below to send your prepared email to nitin@pistacks.com so we see it right away.",
    });
    expect(result.mailtoHref).toMatch(/^mailto:nitin@pistacks\.com\?subject=ClearInvoice%20/);
    expect(result.mailtoHref).not.toContain("+");
    const params = new URL(result.mailtoHref).searchParams;
    expect(params.get("subject")).toContain("ref-15");
    expect(params.get("body")).toBe([
      "Intake reference: ref-15", "Company: " + inquiry.company, "Reply-to: " + inquiry.email,
      "Package: multi-format", "Billing system: ERP & CSV", "Target formats: UBL",
    ].join("\r\n"));

    const message = "Setup intake email delivery failed (ref-15) — saved in BILLING_LEDGER";
    expect(telemetry).toHaveBeenCalledTimes(2);
    const [ops, sentry] = telemetry.mock.calls.map(([, init]) => String(init?.body));
    expect(JSON.parse(ops)).toEqual({
      app: "clearinvoice-eu", kind: "error", route: "/api/v1/setup-intake",
      errorName: "IntakeEmailDeliveryError", message,
    });
    expect(JSON.parse(sentry.split("\n")[2]).exception.values).toEqual([
      { type: "IntakeEmailDeliveryError", value: message },
    ]);
  });
});
