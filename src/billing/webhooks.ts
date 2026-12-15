import { BillingPlan, WorkspaceQuotaSnapshot } from "./ledger-do";

function hexToBytes(hex: string): Uint8Array | null {
  const clean = hex.trim().replace(/^sha256=/i, "");
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) return null;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function base64ToBytes(b64: string): Uint8Array | null {
  try {
    const bin = atob(b64.trim());
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function decodeWebhookSecret(secret: string): Uint8Array {
  const trimmed = secret.trim();
  // Standard Webhooks secrets often carry `whsec_<base64>` or `polar_whs_<...>`
  if (trimmed.startsWith("whsec_")) {
    const rawB64 = trimmed.slice(6);
    const decoded = base64ToBytes(rawB64);
    if (decoded && decoded.length > 0) return decoded;
  }
  return new TextEncoder().encode(trimmed);
}

async function timingSafeBytesEqual(a: Uint8Array, b: Uint8Array): Promise<boolean> {
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", a),
    crypto.subtle.digest("SHA-256", b),
  ]);
  return crypto.subtle.timingSafeEqual(hashA, hashB) && a.byteLength === b.byteLength;
}

/**
 * Verifies HMAC-SHA256 webhook signatures using Web Crypto (`crypto.subtle.timingSafeEqual`).
 * Supports:
 * 1. Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<base64>`) used by Polar.sh & Dodo Payments
 * 2. Direct hex/base64 HMAC header (`x-polar-signature` or `x-dodo-signature`) over rawBody
 */
export async function verifyWebhookHmac(params: {
  rawBody: string;
  secret: string;
  headers: Headers;
  directHeaderName: string;
}): Promise<boolean> {
  const { rawBody, secret, headers, directHeaderName } = params;
  if (!secret || !secret.trim()) return false;

  const decoded = decodeWebhookSecret(secret);
  if (await verifyWithKey(decoded, rawBody, headers, directHeaderName)) return true;
  return secret.trim().startsWith("whsec_") &&
    verifyWithKey(new TextEncoder().encode(secret.trim()), rawBody, headers, directHeaderName);
}

async function verifyWithKey(
  keyBytes: Uint8Array, rawBody: string, headers: Headers, directHeaderName: string
): Promise<boolean> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  // Case 1: Standard Webhooks headers (`webhook-id`, `webhook-timestamp`, `webhook-signature`)
  const whId = headers.get("webhook-id");
  const whTs = headers.get("webhook-timestamp");
  const whSigHeader = headers.get("webhook-signature");

  if (whId && whTs && whSigHeader) {
    // Reject replay attacks older than 5 minutes when timestamp is unix seconds
    const tsNum = Number(whTs);
    if (!Number.isFinite(tsNum)) return false;
    const nowSec = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSec - tsNum) > 300) return false;

    const signedContent = `${whId}.${whTs}.${rawBody}`;
    const expectedMac = new Uint8Array(
      await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(signedContent))
    );

    const candidates = whSigHeader.split(/\s+/);
    for (const part of candidates) {
      const [version, b64] = part.split(",");
      if (version === "v1" && b64) {
        const provided = base64ToBytes(b64);
        if (provided && (await timingSafeBytesEqual(provided, expectedMac))) {
          return true;
        }
      }
    }
    return false;
  }

  // Case 2: Direct HMAC-SHA256 header (`x-polar-signature` or `x-dodo-signature`)
  const directSig = headers.get(directHeaderName);
  if (!directSig) return false;

  const expectedDirect = new Uint8Array(
    await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(rawBody))
  );

  const hexCandidate = hexToBytes(directSig);
  if (hexCandidate && (await timingSafeBytesEqual(hexCandidate, expectedDirect))) {
    return true;
  }

  const b64Candidate = base64ToBytes(directSig.replace(/^v1,/i, ""));
  if (b64Candidate && (await timingSafeBytesEqual(b64Candidate, expectedDirect))) {
    return true;
  }

  return false;
}

/**
 * Extracts target workspaceId & entitlement tier from a Polar.sh or Dodo Payments webhook event JSON.
 */
export function parseWebhookEntitlement(
  provider: "polar" | "dodo",
  body: Record<string, any>,
  fallbackEventId: string
): {
  workspaceId: string;
  eventId: string;
  eventType: string;
  plan: BillingPlan;
  quotaLimit: number;
  aiTokenCap: number;
  subscriptionId?: string;
} | null {
  const data = body.data ?? body.payload ?? body;
  const metadata =
    data.metadata ??
    data.custom_field_data ??
    data.customer_metadata ??
    body.metadata ??
    {};

  if (provider === "polar" && !metadata.workspace_id && !metadata.workspaceId) return null;
  const workspaceId = String(
    metadata.workspace_id ??
      metadata.workspaceId ??
      data.customer_external_id ??
      data.external_customer_id ??
      ""
  )
    .trim()
    .toLowerCase();

  if (!workspaceId || !workspaceId.startsWith("ws_")) {
    throw new Error(
      "Webhook payload missing valid metadata.workspace_id (expected 'ws_<id>')."
    );
  }

  const eventType = String(body.type ?? body.event_type ?? "subscription.active");
  const eventId = String(body.id ?? body.event_id ?? fallbackEventId);
  const tierRaw = String(
    metadata.plan ?? data.product?.name ?? data.plan_name ?? "pro"
  ).toLowerCase();

  const isRevocation = /canceled|revoked|expired|refunded/i.test(eventType);
  if (isRevocation) {
    return {
      workspaceId,
      eventId,
      eventType,
      plan: "free",
      quotaLimit: 25,
      aiTokenCap: 150000,
      subscriptionId: String(data.subscription_id ?? data.id ?? ""),
    };
  }

  const isEnterprise = tierRaw.includes("enterprise") || tierRaw.includes("scale");
  return {
    workspaceId,
    eventId,
    eventType,
    plan: isEnterprise ? "enterprise" : "pro",
    quotaLimit: isEnterprise ? 100000 : 10000,
    aiTokenCap: isEnterprise ? 10000000 : 2000000,
    subscriptionId: String(data.subscription_id ?? data.id ?? ""),
  };
}

/**
 * Builds structured HTTP 402 Payment Required response with x402 upgrade metadata & Polar/Dodo checkout links.
 */
export function buildPaymentRequiredResponse(
  snapshot: WorkspaceQuotaSnapshot,
  env: Env
): Response {
  const polarBase = env.POLAR_CHECKOUT_URL || "https://polar.sh/checkout/clearinvoice-eu-pro";
  const dodoBase =
    env.DODO_CHECKOUT_URL || "https://checkout.dodopayments.com/buy/clearinvoice-eu-pro";

  const sepPolar = polarBase.includes("?") ? "&" : "?";
  const sepDodo = dodoBase.includes("?") ? "&" : "?";

  const polarCheckout = `${polarBase}${sepPolar}metadata[workspace_id]=${encodeURIComponent(
    snapshot.workspaceId
  )}`;
  const dodoCheckout = `${dodoBase}${sepDodo}metadata_workspace_id=${encodeURIComponent(
    snapshot.workspaceId
  )}`;

  const payload = {
    error: "PAYMENT_REQUIRED",
    code: "FREE_QUOTA_EXHAUSTED",
    message: `Workspace '${snapshot.workspaceId}' has used all ${snapshot.quotaLimit} free EN 16931 validations/compilations for ${snapshot.periodMonth}. Upgrade to ClearInvoice EU Pro (10,000 invoices/month) to continue immediately.`,
    quota: snapshot,
    x402: {
      x402Version: 1,
      scheme: "subscription-checkout",
      currency: "EUR",
      plans: [
        {
          id: "pro-monthly",
          name: "ClearInvoice EU Pro",
          priceEurMonthly: 29,
          includedInvoicesMonthly: 10000,
          checkoutUrls: {
            polar: polarCheckout,
            dodo: dodoCheckout,
          },
        },
        {
          id: "enterprise-monthly",
          name: "ClearInvoice EU Enterprise",
          priceEurMonthly: 149,
          includedInvoicesMonthly: 100000,
          checkoutUrls: {
            polar: polarCheckout,
            dodo: dodoCheckout,
          },
        },
      ],
    },
  };

  return Response.json(payload, {
    status: 402,
    headers: {
      "X-Quota-Limit": String(snapshot.quotaLimit),
      "X-Quota-Remaining": "0",
      "X-Upgrade-Checkout-Polar": polarCheckout,
      "X-Upgrade-Checkout-Dodo": dodoCheckout,
    },
  });
}
