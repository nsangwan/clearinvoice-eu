import { offers, DODO_URL, WISE_URL } from "../checkout";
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
 * 2. Direct hex/base64 HMAC header (`x-dodo-signature` only) over rawBody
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
    if (!/^[1-9]\d*$/.test(whTs) || !Number.isSafeInteger(tsNum)) return false;
    const nowSec = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSec - tsNum) > 300) return false;

    const signedContent = `${whId}.${whTs}.${rawBody}`;
    const expectedMac = new Uint8Array(
      await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(signedContent))
    );

    const candidates = whSigHeader.split(/\s+/);
    for (const part of candidates) {
      const [version, b64, extra] = part.split(",");
      if (version === "v1" && b64 && extra === undefined) {
        const provided = base64ToBytes(b64);
        if (provided && (await timingSafeBytesEqual(provided, expectedMac))) {
          return true;
        }
      }
    }
    return false;
  }

  // Case 2: Direct HMAC-SHA256 header (`x-dodo-signature` only)
  if (directHeaderName !== "x-dodo-signature" || whId || whTs || whSigHeader) return false;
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

  if (provider === "polar" && !metadata.workspace_id && !metadata.workspaceId && !metadata.reference_id) return null;
  const reference = String(
    metadata.reference_id ?? metadata.workspace_id ??
      metadata.workspaceId ??
      data.customer_external_id ??
      data.external_customer_id ??
      ""
  )
    .trim()
    .toLowerCase();

  // Only Polar browser references have a per-click suffix. Legacy IDs pass through.
  const workspaceId = provider === "polar" && metadata.reference_id
    ? reference.replace(/^(ws_anon_[a-z0-9]{8,24})_[a-f0-9]{32}$/, "$1")
    : reference;
  if (!/^ws_(?:anon_)?[a-z0-9]{8,24}$/.test(workspaceId)) {
    throw new Error(
      "Webhook payload missing valid metadata.workspace_id (expected 'ws_<id>')."
    );
  }

  const eventType = String(body.type ?? body.event_type ?? "subscription.active");
  const eventId = String(body.id ?? body.event_id ?? fallbackEventId);
  const tierRaw = String(
    metadata.plan ?? data.product?.name ?? data.plan_name ?? "pro"
  ).toLowerCase();

  const isRevocation = /cancelled|canceled|revoked|expired|refunded/i.test(eventType) || eventType === "refund.succeeded";
  if (isRevocation) {
    return {
      workspaceId,
      eventId,
      eventType,
      plan: "free",
      quotaLimit: 3,
      aiTokenCap: 150000,
      subscriptionId: String(data.subscription_id ?? data.id ?? ""),
    };
  }

  const isEnterprise = provider === "dodo" && (tierRaw.includes("enterprise") || tierRaw.includes("scale"));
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
  const query = "?workspace_id=" + encodeURIComponent(snapshot.workspaceId);
  const dodoCheckout = DODO_URL + query;

  const links = offers(query);
  const payload = {
    error: "PAYMENT_REQUIRED",
    code: "FREE_QUOTA_EXHAUSTED",
    message: "No exports left. Validation and preview remain free. Buy 25 exports for $19, Starter for $19/mo or Pro for $49/mo.",
    repairHint: links,
    quota: snapshot,
    _meta: { upgrade: { ...links, wiseUrl: WISE_URL } },
    x402: {
      x402Version: 1,
      scheme: "subscription-checkout",
      currency: "USD",
      activation: "Use your workspace checkout link. Return to the same browser or continue with your existing bearer key.",
      plans: [
        { id: "pack19", priceUsd: 19, includedInvoices: 25, checkoutUrls: { polar: links.packUrl } },
        { id: "starter", priceUsdMonthly: 19, includedInvoicesMonthly: 100, checkoutUrls: { polar: links.starterUrl } },
        {
          id: "pro-monthly",
          name: "ClearInvoice EU Pro",
          priceUsdMonthly: 49,
          includedInvoicesMonthly: 10000,
          checkoutUrls: {
            polar: links.proUrl,
            wise: WISE_URL,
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
      "X-Upgrade-Checkout-Polar": links.checkoutUrl,
      "X-Upgrade-Checkout-Dodo": dodoCheckout,
    },
  });
}
