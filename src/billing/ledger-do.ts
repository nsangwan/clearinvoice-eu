import { sendPaidEvent, validPaymentEvidence, type PaidEvent } from "../opsTelemetry";
import type { SetupIntake } from "../setup";
import { DurableObject } from "cloudflare:workers";

export type BillingPlan = "free" | "starter" | "pro" | "enterprise";

export interface WorkspaceQuotaSnapshot {
  workspaceId: string;
  plan: BillingPlan;
  periodMonth: string;
  quotaLimit: number;
  quotaUsed: number;
  packRemaining?: number;
  quotaRemaining: number;
  aiTokenCap: number;
  aiTokensUsed: number;
  aiTokensRemaining: number;
  billingProvider: string | null;
  externalSubscriptionId: string | null;
}

export interface ProvisionedApiKeyResult {
  apiKey: string;
  keyId: string;
  keyPrefix: string;
  workspaceId: string;
  label: string;
  createdAt: string;
  snapshot: WorkspaceQuotaSnapshot;
}

export interface QuotaCheckResult {
  authenticated: boolean;
  allowed: boolean;
  allowAi: boolean;
  reason?: "INVALID_API_KEY" | "QUOTA_EXCEEDED";
  snapshot: WorkspaceQuotaSnapshot;
}

export interface EntitlementPayload {
  workspaceId: string;
  eventId: string;
  provider: "polar" | "dodo";
  eventType: string;
  plan: BillingPlan;
  quotaLimit: number;
  aiTokenCap: number;
  subscriptionId?: string;
  occurredAt?: number;
  packOrder?: string;
  license?: { subscriptionStatus: "active"; providerEventId: string; expiresAt: string | null };
}

function currentYearMonth(): string {
  return new Date().toISOString().slice(0, 7); // YYYY-MM
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function sha256Bytes(input: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
}

export async function sha256Hex(input: string): Promise<string> {
  const buf = await sha256Bytes(input);
  return bytesToHex(new Uint8Array(buf));
}

async function constantTimeHexMatch(candidateHex: string, storedHex: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(candidateHex)),
    crypto.subtle.digest("SHA-256", enc.encode(storedHex)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

/**
 * Generates a cryptographically secure workspace ID (`ws_<12hex>`).
 */
export function generateWorkspaceId(): string {
  const buf = new Uint8Array(6);
  crypto.getRandomValues(buf);
  return `ws_${bytesToHex(buf)}`;
}

/**
 * Extracts workspaceId from an API key formatted as `ci_live_<workspaceId>_<secretHex>`
 * or `ci_test_<workspaceId>_<secretHex>`.
 */
export function parseApiKeyWorkspace(rawApiKey: string): { workspaceId: string } | null {
  const trimmed = rawApiKey.trim();
  const m = /^ci_(?:live|test)_(ws_(?:anon_)?[a-z0-9]{8,24})_([a-f0-9]{24,64})$/i.exec(trimmed);
  if (!m) return null;
  return { workspaceId: m[1].toLowerCase() };
}

/**
 * Derives a deterministic anonymous sandbox workspace ID from request IP/fingerprint
 * without storing raw PII.
 */
export async function deriveAnonymousWorkspaceId(clientSignal: string): Promise<string> {
  const digest = await sha256Hex(`clearinvoice-anon-v1:${clientSignal || "local"}`);
  return `ws_anon_${digest.slice(0, 12)}`;
}

/**
 * Per-Workspace SQLite Durable Object (`BillingLedgerDO`).
 * Sharded 1-DO-per-workspace via `env.BILLING_LEDGER.getByName(workspaceId)` so there is zero global contention.
 */
export class BillingLedgerDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS workspace_state (
          workspace_id TEXT PRIMARY KEY,
          plan TEXT NOT NULL DEFAULT 'free',
          quota_limit INTEGER NOT NULL,
          quota_used INTEGER NOT NULL DEFAULT 0,
          ai_token_cap INTEGER NOT NULL,
          ai_tokens_used INTEGER NOT NULL DEFAULT 0,
          period_month TEXT NOT NULL,
          billing_provider TEXT,
          external_subscription_id TEXT,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS api_keys (
          key_id TEXT PRIMARY KEY,
          key_hash TEXT NOT NULL,
          key_prefix TEXT NOT NULL,
          label TEXT NOT NULL,
          created_at TEXT NOT NULL,
          revoked_at TEXT
        );

        CREATE TABLE IF NOT EXISTS usage_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          operation TEXT NOT NULL,
          units INTEGER NOT NULL,
          ai_tokens INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS packs (
          order_id TEXT PRIMARY KEY,
          remaining INTEGER NOT NULL CHECK (remaining BETWEEN 0 AND 25)
        );
        CREATE TABLE IF NOT EXISTS subscriptions (
          subscription_id TEXT PRIMARY KEY,
          plan TEXT NOT NULL,
          changed REAL NOT NULL,
          terminal INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS webhook_events (
          event_id TEXT PRIMARY KEY,
          provider TEXT NOT NULL,
          event_type TEXT NOT NULL,
          processed_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS ai_reservations (
          reservation_id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL,
          idempotency_key TEXT UNIQUE,
          reserved_tokens INTEGER NOT NULL,
          actual_tokens INTEGER,
          expires_at INTEGER NOT NULL,
          settled_at INTEGER
        );

        CREATE TABLE IF NOT EXISTS export_reservations (
          reservation_id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL,
          idempotency_key TEXT UNIQUE,
          request_fingerprint TEXT NOT NULL DEFAULT '',
          units INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'reserved',
          expires_at INTEGER NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS export_receipts (
          receipt_id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL,
          idempotency_key TEXT UNIQUE,
          request_fingerprint TEXT NOT NULL DEFAULT '',
          invoice_fingerprint TEXT NOT NULL DEFAULT '',
          invoice_id TEXT,
          invoice_number TEXT,
          revision INTEGER,
          profile TEXT NOT NULL,
          artifacts_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
      `);
      // Idempotent schema migration for existing DOs lacking invoice_fingerprint
      const cols = this.ctx.storage.sql
        .exec<{ name: string }>("PRAGMA table_info(export_receipts)")
        .toArray()
        .map((c) => c.name);
      if (!cols.includes("invoice_fingerprint")) {
        this.ctx.storage.sql.exec("ALTER TABLE export_receipts ADD COLUMN invoice_fingerprint TEXT NOT NULL DEFAULT ''");
      }
    });
  }

  // Resolve retries and refunds to the original workspace even if metadata changes.
  async purchaseWorkspace(workspaceId: string): Promise<string> {
    const bound = this.ctx.storage.kv.get<string>("workspace");
    if (bound) return bound;
    this.ctx.storage.kv.put("workspace", workspaceId);
    return workspaceId;
  }

  // Existing provider ledgers hold claims made before per-order delivery.
  async hasLegacyPayment(key: string): Promise<boolean> {
    const sql = this.ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS payments (payment_key TEXT PRIMARY KEY)");
    return sql.exec("SELECT 1 FROM payments WHERE payment_key = ?", key).toArray().length > 0;
  }

  // One named object per payment. Commit the first alarm and payload together.
  async queuePayment(event: PaidEvent): Promise<void> {
    await this.ctx.storage.transaction(async txn => {
      if (await txn.get("payment")) return;
      await txn.put("payment", { event, attempts: 0 });
      await txn.setAlarm(Date.now() + 1000);
    });
  }

  async alarm(): Promise<void> {
    const storage = this.ctx.storage;
    const payment = await storage.get<{ event: PaidEvent; attempts: number } | "sent">("payment");
    if (!payment || payment === "sent") return;

    // Pre-#261 alarms lack evidence. Drop them without claiming a successful
    // delivery so a signed redelivery can still supply the missing fields.
    if (payment.event?.provider !== "polar" || !validPaymentEvidence(payment.event.metadata)) {
      await storage.delete("payment");
      return;
    }

    // Arm the next attempt before network I/O so interruption cannot lose it.
    const delay = Math.min(3600, 30 * 2 ** Math.min(payment.attempts, 7));
    await storage.setAlarm(Date.now() + delay * 1000);
    if (await sendPaidEvent(payment.event).catch(() => false)) {
      await storage.put("payment", "sent");
      await storage.deleteAlarm();
    } else {
      await storage.put("payment", { ...payment, attempts: payment.attempts + 1 });
    }
  }

  async allowIntake(client: string): Promise<boolean> {
    const sql = this.ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS intake_limits (client TEXT PRIMARY KEY, expires INTEGER, attempts INTEGER)");
    const now = Date.now();
    sql.exec("DELETE FROM intake_limits WHERE expires <= ?", now);
    const { attempts } = sql.exec<{ attempts: number }>(
      `INSERT INTO intake_limits VALUES (?, ?, 1)
       ON CONFLICT(client) DO UPDATE SET attempts = attempts + 1 RETURNING attempts`,
      client, now + 600_000
    ).one();
    return attempts <= 5;
  }

  async allowRateLimit(bucketKey: string, maxAttempts: number, windowMs: number): Promise<boolean> {
    return this.allowRateLimitAll([bucketKey], maxAttempts, windowMs);
  }

  /**
   * Atomically enforces rate limits across multiple buckets (e.g. BOTH workspace-wide AND per-session)
   * inside one SQLite transaction so concurrent sessions in the same workspace cannot exceed the workspace cap.
   */
  async allowRateLimitAll(bucketKeys: string[], maxAttempts: number, windowMs: number): Promise<boolean> {
    const uniqueKeys = Array.from(new Set(bucketKeys.filter(Boolean)));
    if (uniqueKeys.length === 0) return true;
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    return this.ctx.storage.transactionSync(() => {
      sql.exec("CREATE TABLE IF NOT EXISTS rate_limits (bucket_key TEXT PRIMARY KEY, expires INTEGER, attempts INTEGER)");
      sql.exec("DELETE FROM rate_limits WHERE expires <= ?", now);
      for (const k of uniqueKeys) {
        const row = sql
          .exec<{ attempts: number }>("SELECT attempts FROM rate_limits WHERE bucket_key = ?", k)
          .toArray()[0];
        if (row && row.attempts >= maxAttempts) {
          return false;
        }
      }
      for (const k of uniqueKeys) {
        sql.exec(
          `INSERT INTO rate_limits VALUES (?, ?, 1)
           ON CONFLICT(bucket_key) DO UPDATE SET attempts = attempts + 1`,
          k,
          now + windowMs
        );
      }
      return true;
    });
  }

  async saveIntake(data: SetupIntake): Promise<string> {
    const reference = crypto.randomUUID();
    const sql = this.ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS setup_inquiries (reference_id TEXT PRIMARY KEY, created_at INTEGER, details TEXT)");
    sql.exec("INSERT INTO setup_inquiries VALUES (?, ?, ?)", reference, Date.now(), JSON.stringify(data));
    return reference;
  }

  private defaultFreeQuota(): number {
    const parsed = Number(this.env.FREE_TIER_QUOTA);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 3;
  }

  private defaultAiCap(): number {
    const parsed = Number(this.env.AI_MONTHLY_TOKEN_CAP);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 150000;
  }

  private ensureWorkspaceState(workspaceId: string): WorkspaceQuotaSnapshot {
    const month = currentYearMonth();
    const now = new Date().toISOString();
    const rows = this.ctx.storage.sql
      .exec<{
        workspace_id: string;
        plan: BillingPlan;
        quota_limit: number;
        quota_used: number;
        ai_token_cap: number;
        ai_tokens_used: number;
        period_month: string;
        billing_provider: string | null;
        external_subscription_id: string | null;
      }>("SELECT * FROM workspace_state WHERE workspace_id = ?", workspaceId)
      .toArray();

    if (rows.length === 0) {
      const freeLimit = this.defaultFreeQuota();
      const aiCap = this.defaultAiCap();
      this.ctx.storage.sql.exec(
        `INSERT INTO workspace_state (
          workspace_id, plan, quota_limit, quota_used, ai_token_cap, ai_tokens_used, period_month, updated_at
        ) VALUES (?, 'free', ?, 0, ?, 0, ?, ?)`,
        workspaceId,
        freeLimit,
        aiCap,
        month,
        now
      );
      return {
        workspaceId,
        plan: "free",
        periodMonth: month,
        quotaLimit: freeLimit,
        quotaUsed: 0,
        packRemaining: 0,
        quotaRemaining: freeLimit,
        aiTokenCap: aiCap,
        aiTokensUsed: 0,
        aiTokensRemaining: aiCap,
        billingProvider: null,
        externalSubscriptionId: null,
      };
    }

    const row = rows[0];
    const license = this.ctx.storage.kv.get<EntitlementPayload["license"]>("license");
    if (license?.expiresAt && Date.parse(license.expiresAt) <= Date.now()) {
      this.ctx.storage.sql.exec(
        "UPDATE workspace_state SET plan = 'free', quota_limit = ?, ai_token_cap = ?, billing_provider = NULL, updated_at = ? WHERE workspace_id = ?",
        this.defaultFreeQuota(), this.defaultAiCap(), now, workspaceId
      );
      this.ctx.storage.kv.delete("license");
      return this.ensureWorkspaceState(workspaceId);
    }
    if (row.period_month !== month) {
      this.ctx.storage.sql.exec(
        `UPDATE workspace_state
         SET quota_used = 0, ai_tokens_used = 0, period_month = ?, updated_at = ?
         WHERE workspace_id = ?`,
        month,
        now,
        workspaceId
      );
      row.quota_used = 0;
      row.ai_tokens_used = 0;
      row.period_month = month;
    }

    // Legacy quota_used includes checks and resets monthly. Track free exports separately.
    const packRemaining = this.ctx.storage.sql.exec<{ credits: number }>(
      "SELECT COALESCE(SUM(remaining), 0) credits FROM packs"
    ).one().credits;
    if (row.plan === "free") {
      // Anonymous browser balances contain only paid credits. Free requests use the IP ledger.
      row.quota_limit = this.ctx.storage.kv.get("browserPurchase") ? 0 : this.defaultFreeQuota();
      row.quota_used = this.ctx.storage.kv.get<number>("freeExports") ?? 0;
    }
    return {
      packRemaining,
      workspaceId: row.workspace_id,
      plan: row.plan,
      periodMonth: row.period_month,
      quotaLimit: row.quota_limit,
      quotaUsed: row.quota_used,
      quotaRemaining: Math.max(0, row.quota_limit - row.quota_used) + packRemaining,
      aiTokenCap: row.ai_token_cap,
      aiTokensUsed: row.ai_tokens_used,
      aiTokensRemaining: Math.max(0, row.ai_token_cap - row.ai_tokens_used),
      billingProvider: row.billing_provider,
      externalSubscriptionId: row.external_subscription_id,
    };
  }

  /**
   * Self-serve instant API key provisioning for a workspace.
   */
  async provisionApiKey(workspaceId: string, label = "Default Sandbox Key", newOnly = false): Promise<ProvisionedApiKeyResult | null> {
    const secretBytes = new Uint8Array(20);
    crypto.getRandomValues(secretBytes);
    const secretHex = bytesToHex(secretBytes);
    const apiKey = `ci_live_${workspaceId}_${secretHex}`;
    const keyHash = await sha256Hex(apiKey);
    // Caller-chosen IDs cannot add a key to an existing workspace by guessing its name.
    const snapshot = this.ensureWorkspaceState(workspaceId);
    if (newOnly && (snapshot.plan !== "free" || snapshot.packRemaining ||
        this.ctx.storage.sql.exec("SELECT 1 FROM api_keys LIMIT 1").toArray().length)) return null;
    const keyId = `key_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const keyPrefix = `ci_live_${workspaceId}_${secretHex.slice(0, 6)}...`;
    const createdAt = new Date().toISOString();

    this.ctx.storage.sql.exec(
      `INSERT INTO api_keys (key_id, key_hash, key_prefix, label, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      keyId,
      keyHash,
      keyPrefix,
      label.slice(0, 80),
      createdAt
    );

    return {
      apiKey,
      keyId,
      keyPrefix,
      workspaceId,
      label: label.slice(0, 80),
      createdAt,
      snapshot,
    };
  }

  async getQuotaSnapshot(workspaceId: string): Promise<WorkspaceQuotaSnapshot> {
    return this.ensureWorkspaceState(workspaceId);
  }

  /**
   * Validates optional API key, enforces export quota, and atomically meters usage.
   */
  async verifyAndConsume(params: {
    workspaceId: string;
    rawApiKey?: string;
    operation: string;
    units: number;
  }): Promise<QuotaCheckResult> {


    if (params.rawApiKey) {
      const candidateHash = await sha256Hex(params.rawApiKey.trim());
      const storedKeys = this.ctx.storage.sql
        .exec<{ key_hash: string }>(
          "SELECT key_hash FROM api_keys WHERE revoked_at IS NULL"
        )
        .toArray();

      let matched = false;
      for (const row of storedKeys) {
        if (await constantTimeHexMatch(candidateHash, row.key_hash)) {
          matched = true;
          break;
        }
      }
      if (!matched) {
        return {
          authenticated: false,
          allowed: false,
          allowAi: false,
          reason: "INVALID_API_KEY",
          snapshot: this.ensureWorkspaceState(params.workspaceId),
        };
      }
    }

    // All asynchronous authentication is complete. Re-read and debit without yielding.
    const snapshot = this.ensureWorkspaceState(params.workspaceId);
    const units = Math.max(0, Math.floor(params.units));
    if (units > snapshot.quotaRemaining) {
      return { authenticated: true, allowed: false, allowAi: false, reason: "QUOTA_EXCEEDED", snapshot };
    }
    if (units > 0) {
      const { sql, kv } = this.ctx.storage;
      const now = new Date().toISOString();
      const base = Math.min(units, Math.max(0, snapshot.quotaLimit - snapshot.quotaUsed));
      this.ctx.storage.transactionSync(() => {
        if (snapshot.plan === "free") kv.put("freeExports", snapshot.quotaUsed + base);
        else sql.exec("UPDATE workspace_state SET quota_used = quota_used + ?, updated_at = ? WHERE workspace_id = ?",
          base, now, params.workspaceId);
        for (let i = base; i < units; i++) {
          sql.exec(`UPDATE packs SET remaining = remaining - 1 WHERE rowid =
            (SELECT rowid FROM packs WHERE remaining > 0 ORDER BY rowid LIMIT 1) RETURNING remaining`).one();
        }
        sql.exec("INSERT INTO usage_events (operation, units, ai_tokens, created_at) VALUES (?, ?, 0, ?)",
          params.operation, units, now);
      });
    }

    const updated = this.ensureWorkspaceState(params.workspaceId);
    return {
      authenticated: true,
      allowed: true,
      allowAi: updated.aiTokensRemaining > 0,
      snapshot: updated,
    };
  }

  /**
   * Records Workers AI tokens consumed so hard monthly margin guardrails are strictly enforced.
   */
  async recordAiTokens(workspaceId: string, tokens: number): Promise<WorkspaceQuotaSnapshot> {
    this.ensureWorkspaceState(workspaceId);
    const delta = Math.max(0, Math.ceil(tokens));
    if (delta > 0) {
      const now = new Date().toISOString();
      this.ctx.storage.sql.exec(
        `UPDATE workspace_state
         SET ai_tokens_used = ai_tokens_used + ?, updated_at = ?
         WHERE workspace_id = ?`,
        delta,
        now,
        workspaceId
      );
    }
    return this.ensureWorkspaceState(workspaceId);
  }

  /**
   * Atomically reserves a conservative hard-maximum AI token ceiling across Chat, REST, and MCP.
   * Expired unsettled reservations are automatically reclaimed before checking capacity.
   */
  async reserveAiTokens(params: {
    workspaceId: string;
    reservationId: string;
    idempotencyKey?: string;
    maxTokens: number;
    ttlMs?: number;
  }): Promise<{ ok: boolean; reservationId: string; remainingAfterReserve: number; reason?: string }> {
    const now = Date.now();
    const ttlMs = Math.max(30_000, params.ttlMs ?? 300_000);
    const maxTokens = Math.max(1, Math.ceil(params.maxTokens));
    const sql = this.ctx.storage.sql;

    return this.ctx.storage.transactionSync(() => {
      const snap = this.ensureWorkspaceState(params.workspaceId);
      // Conservatively settle expired unsettled reservations instead of deleting them free
      const expired = sql
        .exec<{ reservation_id: string; reserved_tokens: number }>(
          "SELECT reservation_id, reserved_tokens FROM ai_reservations WHERE workspace_id = ? AND settled_at IS NULL AND expires_at <= ?",
          params.workspaceId,
          now
        )
        .toArray();
      if (expired.length > 0) {
        const expiredTokens = expired.reduce((s, r) => s + r.reserved_tokens, 0);
        const nowIso = new Date(now).toISOString();
        sql.exec(
          "UPDATE ai_reservations SET actual_tokens = reserved_tokens, settled_at = ? WHERE workspace_id = ? AND settled_at IS NULL AND expires_at <= ?",
          now,
          params.workspaceId,
          now
        );
        sql.exec(
          "UPDATE workspace_state SET ai_tokens_used = ai_tokens_used + ?, updated_at = ? WHERE workspace_id = ?",
          expiredTokens,
          nowIso,
          params.workspaceId
        );
      }

      const freshSnap = this.ensureWorkspaceState(params.workspaceId);

      if (params.idempotencyKey) {
        const existing = sql
          .exec<{ reservation_id: string; reserved_tokens: number; settled_at: number | null; expires_at: number }>(
            "SELECT reservation_id, reserved_tokens, settled_at, expires_at FROM ai_reservations WHERE idempotency_key = ?",
            params.idempotencyKey
          )
          .toArray()[0];
        if (existing) {
          if (existing.settled_at !== null) {
            return {
              ok: false,
              reservationId: existing.reservation_id,
              remainingAfterReserve: freshSnap.aiTokensRemaining,
              reason: "IDEMPOTENCY_ALREADY_SETTLED",
            };
          }
          return {
            ok: false,
            reservationId: existing.reservation_id,
            remainingAfterReserve: Math.max(0, freshSnap.aiTokensRemaining - existing.reserved_tokens),
            reason: "IDEMPOTENCY_IN_FLIGHT",
          };
        }
      }

      const activeReserved = sql
        .exec<{ total: number }>(
          "SELECT COALESCE(SUM(reserved_tokens), 0) AS total FROM ai_reservations WHERE workspace_id = ? AND settled_at IS NULL AND expires_at > ?",
          params.workspaceId,
          now
        )
        .one().total;

      const available = freshSnap.aiTokensRemaining - activeReserved;
      if (available < maxTokens) {
        return {
          ok: false,
          reservationId: params.reservationId,
          remainingAfterReserve: Math.max(0, available),
          reason: "AI_TOKEN_CAP_EXCEEDED",
        };
      }

      sql.exec(
        `INSERT INTO ai_reservations (reservation_id, workspace_id, idempotency_key, reserved_tokens, expires_at)
         VALUES (?, ?, ?, ?, ?)`,
        params.reservationId,
        params.workspaceId,
        params.idempotencyKey ?? null,
        maxTokens,
        now + ttlMs
      );

      return {
        ok: true,
        reservationId: params.reservationId,
        remainingAfterReserve: available - maxTokens,
      };
    });
  }

  /**
   * Idempotently settles an AI reservation once. If actualTokens is undefined (unknown usage on error/cancel),
   * settles conservatively at reserved_tokens unless `releaseFull` is true (e.g. deterministic fallback before model call).
   */
  async reconcileAiTokens(params: {
    workspaceId: string;
    reservationId: string;
    actualTokens?: number;
    releaseFull?: boolean;
  }): Promise<WorkspaceQuotaSnapshot> {
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const sql = this.ctx.storage.sql;

    this.ctx.storage.transactionSync(() => {
      this.ensureWorkspaceState(params.workspaceId);
      const row = sql
        .exec<{ reserved_tokens: number; settled_at: number | null }>(
          "SELECT reserved_tokens, settled_at FROM ai_reservations WHERE reservation_id = ? AND workspace_id = ?",
          params.reservationId,
          params.workspaceId
        )
        .toArray()[0];
      if (!row || row.settled_at !== null) return;

      const billed = params.releaseFull
        ? 0
        : params.actualTokens !== undefined && Number.isFinite(params.actualTokens)
        ? Math.max(0, Math.ceil(params.actualTokens))
        : row.reserved_tokens;

      sql.exec(
        "UPDATE ai_reservations SET actual_tokens = ?, settled_at = ? WHERE reservation_id = ?",
        billed,
        now,
        params.reservationId
      );
      if (billed > 0) {
        sql.exec(
          "UPDATE workspace_state SET ai_tokens_used = ai_tokens_used + ?, updated_at = ? WHERE workspace_id = ?",
          billed,
          nowIso,
          params.workspaceId
        );
      }
    });

    return this.ensureWorkspaceState(params.workspaceId);
  }

  /**
   * Pre-generation export credit reservation (checks entitlement BEFORE expensive PDF/XML compilation).
   * Binds idempotencyKey strictly to requestFingerprint (rejecting mismatched payloads with conflict: true).
   */
  async reserveExportCredit(params: {
    workspaceId: string;
    rawApiKey?: string;
    reservationId: string;
    idempotencyKey?: string;
    requestFingerprint: string;
    units?: number;
  }): Promise<{
    authenticated: boolean;
    allowed: boolean;
    conflict?: boolean;
    existingReceipt?: {
      receiptId: string;
      profile: string;
      requestFingerprint: string;
      artifacts: Array<{ format: string; profile: string; artifactDigest: string; generatedAt: string; validationStatus: string }>;
      createdAt: string;
    };
    reservationId: string;
    snapshot: WorkspaceQuotaSnapshot;
  }> {
    if (params.rawApiKey) {
      const auth = await this.verifyAndConsume({
        workspaceId: params.workspaceId,
        rawApiKey: params.rawApiKey,
        operation: "export:auth_check",
        units: 0,
      });
      if (!auth.authenticated) {
        return {
          authenticated: false,
          allowed: false,
          reservationId: params.reservationId,
          snapshot: auth.snapshot,
        };
      }
    }

    const now = Date.now();
    const units = Math.max(1, Math.floor(params.units ?? 1));
    const sql = this.ctx.storage.sql;

    return this.ctx.storage.transactionSync(() => {
      const snap = this.ensureWorkspaceState(params.workspaceId);
      sql.exec("DELETE FROM export_reservations WHERE status = 'reserved' AND expires_at <= ?", now);

      if (params.idempotencyKey) {
        const receipt = sql
          .exec<{ receipt_id: string; profile: string; request_fingerprint: string; artifacts_json: string; created_at: string }>(
            "SELECT receipt_id, profile, request_fingerprint, artifacts_json, created_at FROM export_receipts WHERE workspace_id = ? AND idempotency_key = ?",
            params.workspaceId,
            params.idempotencyKey
          )
          .toArray()[0];
        if (receipt) {
          if (receipt.request_fingerprint && receipt.request_fingerprint !== params.requestFingerprint) {
            return {
              authenticated: true,
              allowed: false,
              conflict: true,
              reservationId: params.reservationId,
              snapshot: snap,
            };
          }
          return {
            authenticated: true,
            allowed: true,
            existingReceipt: {
              receiptId: receipt.receipt_id,
              profile: receipt.profile,
              requestFingerprint: receipt.request_fingerprint,
              artifacts: JSON.parse(receipt.artifacts_json),
              createdAt: receipt.created_at,
            },
            reservationId: params.reservationId,
            snapshot: snap,
          };
        }

        // Reject concurrent in-flight duplicate for the same idempotencyKey
        const inflight = sql
          .exec<{ reservation_id: string; request_fingerprint: string }>(
            "SELECT reservation_id, request_fingerprint FROM export_reservations WHERE workspace_id = ? AND idempotency_key = ? AND status = 'reserved'",
            params.workspaceId,
            params.idempotencyKey
          )
          .toArray()[0];
        if (inflight) {
          return {
            authenticated: true,
            allowed: false,
            conflict: true,
            reservationId: params.reservationId,
            snapshot: snap,
          };
        }
      }

      const activeReserved = sql
        .exec<{ total: number }>(
          "SELECT COALESCE(SUM(units), 0) AS total FROM export_reservations WHERE workspace_id = ? AND status = 'reserved' AND expires_at > ?",
          params.workspaceId,
          now
        )
        .one().total;

      if (snap.quotaRemaining - activeReserved < units) {
        return {
          authenticated: true,
          allowed: false,
          reservationId: params.reservationId,
          snapshot: snap,
        };
      }

      sql.exec(
        `INSERT INTO export_reservations (reservation_id, workspace_id, idempotency_key, request_fingerprint, units, status, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, 'reserved', ?, ?)`,
        params.reservationId,
        params.workspaceId,
        params.idempotencyKey ?? null,
        params.requestFingerprint,
        units,
        now + 120_000,
        now
      );

      return {
        authenticated: true,
        allowed: true,
        reservationId: params.reservationId,
        snapshot: snap,
      };
    });
  }

  /**
   * Commits a live reserved export credit and stores an immutable multi-format Export Receipt.
   * Rejects commits without a live matching reservation (except valid same-fingerprint retry).
   */
  async commitExportReceipt(params: {
    workspaceId: string;
    reservationId: string;
    idempotencyKey?: string;
    requestFingerprint: string;
    invoiceFingerprint?: string;
    invoiceId?: string;
    invoiceNumber?: string;
    revision?: number;
    operation: string;
    profile: string;
    artifacts: Array<{ format: string; profile: string; artifactDigest: string; generatedAt: string; validationStatus: string }>;
    appendToReceiptId?: string;
  }): Promise<{ receiptId: string; snapshot: WorkspaceQuotaSnapshot }> {
    const sql = this.ctx.storage.sql;
    const kv = this.ctx.storage.kv;
    const nowIso = new Date().toISOString();

    return this.ctx.storage.transactionSync(() => {
      if (params.appendToReceiptId) {
        const existing = sql
          .exec<{ request_fingerprint: string; artifacts_json: string }>(
            "SELECT request_fingerprint, artifacts_json FROM export_receipts WHERE receipt_id = ? AND workspace_id = ?",
            params.appendToReceiptId,
            params.workspaceId
          )
          .toArray()[0];
        if (!existing || existing.request_fingerprint !== params.requestFingerprint) {
          throw new Error("Export receipt fingerprint mismatch on retry.");
        }
        const merged = [...JSON.parse(existing.artifacts_json), ...params.artifacts];
        sql.exec(
          "UPDATE export_receipts SET artifacts_json = ? WHERE receipt_id = ?",
          JSON.stringify(merged),
          params.appendToReceiptId
        );
        return { receiptId: params.appendToReceiptId, snapshot: this.ensureWorkspaceState(params.workspaceId) };
      }

      const now = Date.now();
      const res = sql
        .exec<{ units: number; status: string; request_fingerprint: string; expires_at: number }>(
          "SELECT units, status, request_fingerprint, expires_at FROM export_reservations WHERE reservation_id = ? AND workspace_id = ?",
          params.reservationId,
          params.workspaceId
        )
        .toArray()[0];
      if (!res || res.status !== "reserved" || res.request_fingerprint !== params.requestFingerprint) {
        throw new Error("Cannot commit export receipt without a live matching reservation.");
      }
      if (res.expires_at <= now) {
        sql.exec("DELETE FROM export_reservations WHERE reservation_id = ?", params.reservationId);
        throw new Error("Export reservation expired; please retry.");
      }

      const units = res.units;
      const snapshot = this.ensureWorkspaceState(params.workspaceId);
      sql.exec("UPDATE export_reservations SET status = 'committed' WHERE reservation_id = ?", params.reservationId);
      const base = Math.min(units, Math.max(0, snapshot.quotaLimit - snapshot.quotaUsed));
      if (snapshot.plan === "free") kv.put("freeExports", snapshot.quotaUsed + base);
      else {
        sql.exec(
          "UPDATE workspace_state SET quota_used = quota_used + ?, updated_at = ? WHERE workspace_id = ?",
          base,
          nowIso,
          params.workspaceId
        );
      }
      for (let i = base; i < units; i++) {
        sql
          .exec(
            `UPDATE packs SET remaining = remaining - 1 WHERE rowid =
            (SELECT rowid FROM packs WHERE remaining > 0 ORDER BY rowid LIMIT 1) RETURNING remaining`
          )
          .one();
      }
      sql.exec(
        "INSERT INTO usage_events (operation, units, ai_tokens, created_at) VALUES (?, ?, 0, ?)",
        params.operation,
        units,
        nowIso
      );

      const receiptId = `rcpt_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
      sql.exec(
        `INSERT INTO export_receipts (receipt_id, workspace_id, idempotency_key, request_fingerprint, invoice_fingerprint, invoice_id, invoice_number, revision, profile, artifacts_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        receiptId,
        params.workspaceId,
        params.idempotencyKey ?? null,
        params.requestFingerprint,
        params.invoiceFingerprint ?? "",
        params.invoiceId ?? null,
        params.invoiceNumber ?? null,
        params.revision ?? null,
        params.profile,
        JSON.stringify(params.artifacts),
        nowIso
      );

      return { receiptId, snapshot: this.ensureWorkspaceState(params.workspaceId) };
    });
  }

  async releaseExportReservation(workspaceId: string, reservationId: string): Promise<void> {
    this.ctx.storage.sql.exec(
      "DELETE FROM export_reservations WHERE reservation_id = ? AND workspace_id = ? AND status = 'reserved'",
      reservationId,
      workspaceId
    );
  }

  async getExportReceipt(workspaceId: string, receiptId: string): Promise<{
    receiptId: string;
    profile: string;
    invoiceId: string | null;
    invoiceNumber: string | null;
    invoiceFingerprint: string;
    revision: number | null;
    requestFingerprint: string;
    artifacts: Array<{ format: string; profile: string; artifactDigest: string; generatedAt: string; validationStatus: string }>;
    createdAt: string;
  } | null> {
    const row = this.ctx.storage.sql
      .exec<{
        receipt_id: string;
        profile: string;
        invoice_id: string | null;
        invoice_number: string | null;
        invoice_fingerprint: string;
        revision: number | null;
        request_fingerprint: string;
        artifacts_json: string;
        created_at: string;
      }>(
        "SELECT receipt_id, profile, invoice_id, invoice_number, invoice_fingerprint, revision, request_fingerprint, artifacts_json, created_at FROM export_receipts WHERE receipt_id = ? AND workspace_id = ?",
        receiptId,
        workspaceId
      )
      .toArray()[0];
    if (!row) return null;
    return {
      receiptId: row.receipt_id,
      profile: row.profile,
      invoiceId: row.invoice_id,
      invoiceNumber: row.invoice_number,
      invoiceFingerprint: row.invoice_fingerprint ?? "",
      revision: row.revision,
      requestFingerprint: row.request_fingerprint,
      artifacts: JSON.parse(row.artifacts_json),
      createdAt: row.created_at,
    };
  }

  /**
   * Idempotently activates or updates paid entitlement from Polar.sh or Dodo Payments webhook.
   */
  async activateEntitlement(payload: EntitlementPayload): Promise<{
    alreadyProcessed: boolean;
    snapshot: WorkspaceQuotaSnapshot;
  }> {
    if (payload.workspaceId.startsWith("ws_anon_")) this.ctx.storage.kv.put("browserPurchase", true);
    const current = this.ensureWorkspaceState(payload.workspaceId);
    const sql = this.ctx.storage.sql;
    if (payload.packOrder) {
      // A refund is a permanent tombstone, including when delivered before payment.
      const result = payload.eventType === "order.refunded"
        ? sql.exec(`INSERT INTO packs VALUES (?, 0) ON CONFLICT(order_id)
            DO UPDATE SET remaining = 0 WHERE remaining > 0`, payload.packOrder)
        : sql.exec("INSERT OR IGNORE INTO packs VALUES (?, 25)", payload.packOrder);
      return { alreadyProcessed: !result.rowsWritten, snapshot: this.ensureWorkspaceState(payload.workspaceId) };
    }
    const existing = this.ctx.storage.sql
      .exec<{ event_id: string }>(
        "SELECT event_id FROM webhook_events WHERE event_id = ?",
        payload.eventId
      )
      .toArray();

    if (payload.license) {
      const active = this.ctx.storage.kv.get<EntitlementPayload["license"]>("license");
      if (current.plan === "enterprise" ||
          (active?.providerEventId === payload.license.providerEventId && active.expiresAt === payload.license.expiresAt)) {
        return { alreadyProcessed: true, snapshot: current };
      }
    } else if (existing.length > 0) {
      return { alreadyProcessed: true, snapshot: current };
    }

    const now = new Date().toISOString();
    this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO webhook_events (event_id, provider, event_type, processed_at)
       VALUES (?, ?, ?, ?)`,
      payload.eventId,
      payload.provider,
      payload.eventType,
      now
    );

    if (payload.provider === "polar" && payload.subscriptionId && !payload.license) {
      const terminal = ["subscription.revoked", "order.refunded"].includes(payload.eventType);
      const changed = payload.occurredAt ?? 0;
      sql.exec(`INSERT INTO subscriptions VALUES (?, ?, ?, ?)
        ON CONFLICT(subscription_id) DO UPDATE SET
          plan = excluded.plan, changed = excluded.changed, terminal = excluded.terminal
        WHERE terminal = 0 AND (excluded.terminal = 1 OR excluded.changed > changed
          OR (excluded.changed = changed AND excluded.plan = 'free'))`,
        payload.subscriptionId, payload.plan, changed, Number(terminal));
      if (current.plan === "enterprise" || (current.plan === "pro" &&
          current.externalSubscriptionId !== payload.subscriptionId &&
          (!current.externalSubscriptionId || !sql.exec("SELECT 1 FROM subscriptions WHERE subscription_id = ?",
            current.externalSubscriptionId).toArray().length))) {
        return { alreadyProcessed: false, snapshot: current };
      }
      const best = sql.exec<{ plan: BillingPlan; subscription_id: string }>(
        "SELECT * FROM subscriptions WHERE plan != 'free' ORDER BY plan = 'pro' DESC, changed DESC LIMIT 1"
      ).toArray()[0];
      const plan = best?.plan ?? "free";
      payload = { ...payload, plan, subscriptionId: best?.subscription_id,
        quotaLimit: plan === "pro" ? 10000 : plan === "starter" ? 100 : this.defaultFreeQuota(),
        aiTokenCap: plan === "pro" ? 2000000 : this.defaultAiCap() };
    }
    if (payload.license) this.ctx.storage.kv.put("license", payload.license);
    else this.ctx.storage.kv.delete("license");
    this.ctx.storage.sql.exec(
      `UPDATE workspace_state
       SET plan = ?, quota_limit = ?, ai_token_cap = ?, billing_provider = ?, external_subscription_id = ?, updated_at = ?
       WHERE workspace_id = ?`,
      payload.plan,
      payload.quotaLimit,
      payload.aiTokenCap,
      payload.provider,
      payload.subscriptionId ?? null,
      now,
      payload.workspaceId
    );

    return {
      alreadyProcessed: false,
      snapshot: this.ensureWorkspaceState(payload.workspaceId),
    };
  }
}
