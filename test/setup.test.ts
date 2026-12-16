import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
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
    headers: internal ? { "X-PiStack-Internal": "1" } : {},
  }), env, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

describe("setup intake alerts", () => {
  it.each([{}, { checkoutId: "PO-15" }])("sends a replyable alert after persistence %j", async fields => {
    const send = vi.fn().mockResolvedValue({});
    const save = vi.fn().mockResolvedValue("ref-15");
    const response = await submit(send, false, fields, save);
    expect(await response.json()).toEqual({ ok: true, referenceId: "ref-15" });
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
    const save = vi.fn().mockResolvedValue("ref-pilot");
    const response = await submit(send, false, { packageInterest: "white-label-pilot" }, save);
    expect(await response.json()).toEqual({ ok: true, referenceId: "ref-pilot" });
    expect(save).toHaveBeenCalledWith({ ...inquiry, packageInterest: "white-label-pilot" });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      text: expect.stringContaining("Package: white-label-pilot"),
    }));
  });

  it("skips internal, rejected and unsaved submissions", async () => {
    const send = vi.fn();
    expect((await submit(send, true)).status).toBe(200);
    expect((await submit(send, false, { email: "a@example.com\r\nBcc: b@example.org" })).status).toBe(400);
    await expect(submit(send, false, {}, vi.fn().mockRejectedValue(new Error()))).rejects.toThrow("Could not save");
    expect(send).not.toHaveBeenCalled();
  });

  it("returns the saved reference without a binding or on synchronous and asynchronous failures", async () => {
    for (const send of [undefined, vi.fn(() => { throw new Error(); }), vi.fn().mockRejectedValue(new Error())]) {
      const response = await submit(send);
      expect(await response.json()).toEqual({ ok: true, referenceId: "ref-15" });
      if (send) expect(send).toHaveBeenCalledOnce();
    }
  });
});
