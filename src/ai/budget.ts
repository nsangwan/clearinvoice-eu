import type { InvoiceProfile } from "../engine/model";

const utf8Encoder = new TextEncoder();

/** Hard UTF-8 byte ceiling for any single user message sent to Workers AI. */
export const AI_USER_MESSAGE_MAX_BYTES = 2000;

/** Hard per-call token budget (system UTF-8 bytes + user UTF-8 bytes + max_tokens). */
export const AI_PER_CALL_BUDGET = 4096;

const ALLOWED_PROFILES = new Set<InvoiceProfile>(["EN16931", "FACTUR-X", "XRECHNUNG", "PEPPOL-BIS-3"]);

export function sanitizeInvoiceProfile(raw: unknown, fallback: InvoiceProfile = "FACTUR-X"): InvoiceProfile {
  if (typeof raw === "string") {
    const upper = raw.trim().toUpperCase() as InvoiceProfile;
    if (ALLOWED_PROFILES.has(upper)) return upper;
  }
  return fallback;
}

export function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

/**
 * Truncates a string so its UTF-8 byte length is guaranteed <= maxBytes
 * without splitting multi-byte UTF-8 sequences or UTF-16 surrogate pairs.
 */
export function truncateUtf8Bytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || !text) return "";
  if (utf8ByteLength(text) <= maxBytes) return text;
  let bytes = 0;
  let endIndex = 0;
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    const charLen = cp > 0xffff ? 2 : 1;
    const cpBytes = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    if (bytes + cpBytes > maxBytes) break;
    bytes += cpBytes;
    i += charLen;
    endIndex = i;
  }
  return text.slice(0, endIndex);
}
