import { exports } from "cloudflare:workers";
import { expect, it } from "vitest";
import type { partnerSpec } from "../src/ui/partners";

const origin = "https://clearinvoice.pistacks.com";

it("offers the same integration, vendor and onboarding details on both partner routes", async () => {
  const page = await exports.default.fetch(origin + "/partners");
  expect(page.status).toBe(200);
  expect(page.headers.get("content-type")).toContain("text/html");
  const html = await page.text();
  expect(html).toContain('href="/partners/async-spec.json"');
  expect(html).toContain("mailto:nitin@pistacks.com");
  for (const term of ["20%", "flat wholesale", "No upfront fee", "14 days", "Async-first"]) {
    expect(html).toContain(term);
  }

  const response = await exports.default.fetch(origin + "/partners/async-spec.json");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("application/json");
  const spec = await response.json<typeof partnerSpec>();
  expect(spec.onboarding).toMatchObject({ asyncFirst: true, email: "nitin@pistacks.com" });
  expect(spec.commercial).toMatchObject({
    recurringRevenueSharePercent: 20, upfrontFee: 0, cancellationNoticeDays: 14,
    wholesale: expect.stringContaining("per active organization"),
  });
  for (const term of ["iframe", "marketplace", "W-8BEN-E", "Wise Business India", "Polar"]) {
    expect(html.toLowerCase()).toContain(term.toLowerCase());
    expect(JSON.stringify(spec)).toContain(term);
  }
});

it("reproduces the published validation test without an API key", async () => {
  const response = await exports.default.fetch(origin + "/partners/async-spec.json");
  const { sandbox: { samples, validate } } = await response.json<typeof partnerSpec>();
  const fixtures = await exports.default.fetch(samples.url, { method: samples.method });
  const sample = await fixtures.json<Record<string, string>>();
  const result = await exports.default.fetch(validate.url, {
    method: validate.method,
    headers: { "Content-Type": validate.contentType },
    body: JSON.stringify({ ...validate.body, xml: sample[samples.field] }),
  });
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({
    validation: {
      valid: false,
      errors: expect.arrayContaining([expect.objectContaining({ ruleId: "BR-CO-15" })]),
    },
  });
});
