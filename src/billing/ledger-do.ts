import { sendPaidEvent, type PaidEvent } from "../opsTelemetry";
import type { SetupIntake } from "../setup";
import { DurableObject } from "cloudflare:workers";

export type BillingPlan = "free" | "pro" | "enterprise";

export interface WorkspaceQuotaSnapshot {
  workspaceId: string;
  plan: BillingPlan;
  periodMonth: string;
  quotaLimit: number;
  quotaUsed: number;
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

        CREATE TABLE IF NOT EXISTS webhook_events (
          event_id TEXT PRIMARY KEY,
          provider TEXT NOT NULL,
          event_type TEXT NOT NULL,
          processed_at TEXT NOT NULL
        );
      `);
    });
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
    const sql = this.ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS rate_limits (bucket_key TEXT PRIMARY KEY, expires INTEGER, attempts INTEGER)");
    const now = Date.now();
    sql.exec("DELETE FROM rate_limits WHERE expires <= ?", now);
    const { attempts } = sql.exec<{ attempts: number }>(
      `INSERT INTO rate_limits VALUES (?, ?, 1)
       ON CONFLICT(bucket_key) DO UPDATE SET attempts = attempts + 1 RETURNING attempts`,
      bucketKey, now + windowMs
    ).one();
    return attempts <= maxAttempts;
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
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 25;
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

    return {
      workspaceId: row.workspace_id,
      plan: row.plan,
      periodMonth: row.period_month,
      quotaLimit: row.quota_limit,
      quotaUsed: row.quota_used,
      quotaRemaining: Math.max(0, row.quota_limit - row.quota_used),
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
  async provisionApiKey(workspaceId: string, label = "Default Sandbox Key"): Promise<ProvisionedApiKeyResult> {
    const snapshot = this.ensureWorkspaceState(workspaceId);
    const secretBytes = new Uint8Array(20);
    crypto.getRandomValues(secretBytes);
    const secretHex = bytesToHex(secretBytes);
    const apiKey = `ci_live_${workspaceId}_${secretHex}`;
    const keyHash = await sha256Hex(apiKey);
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
   * Validates optional API key, enforces monthly request quota, and atomically meters usage.
   */
  async verifyAndConsume(params: {
    workspaceId: string;
    rawApiKey?: string;
    operation: string;
    units: number;
  }): Promise<QuotaCheckResult> {
    const snapshot = this.ensureWorkspaceState(params.workspaceId);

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
          snapshot,
        };
      }
    }

    const units = Math.max(0, Math.floor(params.units));
    if (units > 0 && snapshot.quotaUsed + units > snapshot.quotaLimit) {
      return {
        authenticated: true,
        allowed: false,
        allowAi: false,
        reason: "QUOTA_EXCEEDED",
        snapshot,
      };
    }

    const now = new Date().toISOString();
    if (units > 0) {
      this.ctx.storage.sql.exec(
        `UPDATE workspace_state
         SET quota_used = quota_used + ?, updated_at = ?
         WHERE workspace_id = ?`,
        units,
        now,
        params.workspaceId
      );
      this.ctx.storage.sql.exec(
        `INSERT INTO usage_events (operation, units, ai_tokens, created_at)
         VALUES (?, ?, 0, ?)`,
        params.operation,
        units,
        now
      );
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
   * Idempotently activates or updates paid entitlement from Polar.sh or Dodo Payments webhook.
   */
  async activateEntitlement(payload: EntitlementPayload): Promise<{
    alreadyProcessed: boolean;
    snapshot: WorkspaceQuotaSnapshot;
  }> {
    const current = this.ensureWorkspaceState(payload.workspaceId);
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
