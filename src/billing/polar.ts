import { offers, PRO_URL, WISE_URL } from "../checkout";

export const POLAR_ORG_ID = "2ac2e0b7-0186-4cc8-bf1c-108d1e3171ab";
export const POLAR_PRODUCT_ID = "6f6d9d82-5bec-4e2d-b5b3-7bb2595d72ae";
export const POLAR_BENEFIT_ID = "5361d343-95ca-4fbe-adb0-b99692c26c51";

export async function validatePolarLicense(key: string, env: Env) {
  const invalid = () => Response.json({
    ok: false, error: "INVALID_LICENSE_KEY",
    _meta: { upgrade: { ...offers(), checkoutUrl: PRO_URL, wiseUrl: WISE_URL } },
    message: "This license key is invalid, expired or revoked. Check your ClearInvoice EU key in Polar.",
  }, { status: 402 });
  if (!key) return invalid();

  const organization_id = env.POLAR_ORGANIZATION_ID || POLAR_ORG_ID;
  const benefit_id = env.POLAR_BENEFIT_ID || POLAR_BENEFIT_ID;
  try {
    const response = await fetch("https://api.polar.sh/v1/customer-portal/license-keys/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, organization_id, benefit_id }),
      signal: AbortSignal.timeout(10000),
    });
    if (response.status === 429 || response.status >= 500) throw new Error();
    if (!response.ok) return invalid();
    const license = await response.json<{
      status: string; benefit_id: string; organization_id?: string; expires_at?: string | null;
    }>();
    if (license?.status !== "granted" || license.benefit_id !== benefit_id ||
        (license.organization_id != null && license.organization_id !== organization_id) ||
        (license.expires_at != null && !(Date.parse(license.expires_at) > Date.now()))) {
      return invalid();
    }
    return { expiresAt: license.expires_at ?? null };
  } catch {
    return Response.json({
      ok: false, error: "POLAR_UNAVAILABLE", message: "Could not verify your key with Polar. Please try again.",
    }, { status: 503 });
  }
}
