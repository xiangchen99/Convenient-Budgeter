import { getDb, type D1PreparedStatement } from "@/lib/db";
import {
  fetchSimpleFinAccounts,
  normalizeSimpleFinExpense,
  type SimpleFinAccountSet,
} from "@/lib/simplefin";
import {
  decryptSecret,
  getSimpleFinEncryptionKey,
} from "@/lib/simplefin-crypto";

export type BankSyncSummary = {
  importedCount: number;
  autoCategorizedCount: number;
  skippedExisting: number;
  accountCount: number;
  warnings: string[];
};

const DEFAULT_LOOKBACK_DAYS = 30;
const OVERLAP_DAYS = 7;
const BATCH_SIZE = 50;

function collectWarnings(accountSet: SimpleFinAccountSet): string[] {
  const warnings: string[] = [];
  if (Array.isArray(accountSet.errors)) {
    for (const msg of accountSet.errors) {
      if (typeof msg === "string" && msg.trim()) {
        warnings.push(msg.trim());
      }
    }
  }
  if (Array.isArray(accountSet.errlist)) {
    for (const item of accountSet.errlist) {
      const msg = item?.msg?.trim() || item?.code?.trim();
      if (msg) warnings.push(msg);
    }
  }
  return Array.from(new Set(warnings));
}

function computeStartDate(
  lastSyncedAt: string | null,
  lookbackDays: number
): Date {
  const nowMs = Date.now();
  const maxLookbackMs = nowMs - lookbackDays * 86400 * 1000;

  if (!lastSyncedAt) {
    return new Date(maxLookbackMs);
  }

  const lastMs = Date.parse(lastSyncedAt);
  if (!Number.isFinite(lastMs)) {
    return new Date(maxLookbackMs);
  }

  const overlapMs = lastMs - OVERLAP_DAYS * 86400 * 1000;
  return new Date(Math.max(overlapMs, maxLookbackMs));
}

export async function syncSimpleFinForUser(
  userId: string,
  options?: {
    lookbackDays?: number;
    timeZone?: string;
    fetchImpl?: typeof fetch;
  }
): Promise<BankSyncSummary> {
  const db = await getDb();
  const connection = await db
    .prepare(
      "SELECT id, access_url, last_synced_at FROM bank_connections WHERE user_id = ?"
    )
    .bind(userId)
    .first<{
      id: string;
      access_url: string;
      last_synced_at: string | null;
    }>();

  if (!connection) {
    throw new Error("No SimpleFIN connection found. Connect your bank first.");
  }

  const encryptionKey = await getSimpleFinEncryptionKey();
  const accessUrl = await decryptSecret(connection.access_url, encryptionKey);

  const lookbackDays = options?.lookbackDays ?? DEFAULT_LOOKBACK_DAYS;
  const startDate = computeStartDate(connection.last_synced_at, lookbackDays);

  let accountSet: SimpleFinAccountSet;
  try {
    accountSet = await fetchSimpleFinAccounts(
      accessUrl,
      { startDate },
      options?.fetchImpl
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "SimpleFIN sync failed.";
    await db
      .prepare(
        `UPDATE bank_connections
         SET last_sync_status = 'error', last_sync_error = ?, updated_at = datetime('now')
         WHERE id = ? AND user_id = ?`
      )
      .bind(message.slice(0, 500), connection.id, userId)
      .run();
    throw err;
  }

  const warnings = collectWarnings(accountSet);

  // Upsert discovered accounts while preserving user's sync_enabled toggle
  if (accountSet.accounts.length > 0) {
    const upsertStmts: D1PreparedStatement[] = accountSet.accounts.map(
      (acct) => {
        const institution =
          acct.org?.name?.trim() ||
          acct.institution?.trim() ||
          acct.org?.domain?.trim() ||
          null;
        const parsedBalance =
          acct.balance !== undefined
            ? Number.parseFloat(String(acct.balance))
            : Number.NaN;
        const balance = Number.isFinite(parsedBalance) ? parsedBalance : null;
        const balanceDate =
          typeof acct["balance-date"] === "number" &&
          Number.isFinite(acct["balance-date"]) &&
          acct["balance-date"] > 0
            ? new Date(acct["balance-date"] * 1000).toISOString()
            : null;
        const currency = acct.currency?.trim() || "USD";

        return db
          .prepare(
            `INSERT INTO bank_accounts (
               id, user_id, connection_id, simplefin_account_id, name, institution, currency, balance, balance_date
             )
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(user_id, simplefin_account_id) DO UPDATE SET
               connection_id = excluded.connection_id,
               name = excluded.name,
               institution = excluded.institution,
               currency = excluded.currency,
               balance = excluded.balance,
               balance_date = excluded.balance_date,
               updated_at = datetime('now')`
          )
          .bind(
            crypto.randomUUID(),
            userId,
            connection.id,
            acct.id,
            acct.name || "Bank Account",
            institution,
            currency,
            balance,
            balanceDate
          );
      }
    );

    await db.batch(upsertStmts);
  }

  const [storedAccountsRes, existingTxnsRes, dismissedRes, categorizedNotesRes] =
    await Promise.all([
      db
        .prepare(
          "SELECT id, simplefin_account_id, sync_enabled FROM bank_accounts WHERE user_id = ?"
        )
        .bind(userId)
        .all<{
          id: string;
          simplefin_account_id: string;
          sync_enabled: number;
        }>(),
      db
        .prepare(
          "SELECT external_id FROM transactions WHERE user_id = ? AND external_id IS NOT NULL"
        )
        .bind(userId)
        .all<{ external_id: string }>(),
      db
        .prepare(
          "SELECT external_id FROM dismissed_bank_transactions WHERE user_id = ?"
        )
        .bind(userId)
        .all<{ external_id: string }>(),
      db
        .prepare(
          `SELECT note, category_id
           FROM transactions
           WHERE user_id = ? AND category_id IS NOT NULL AND note IS NOT NULL
           ORDER BY occurred_on DESC, created_at DESC
           LIMIT 500`
        )
        .bind(userId)
        .all<{ note: string; category_id: string }>(),
    ]);

  const accountBySimpleFinId = new Map<
    string,
    { id: string; syncEnabled: boolean }
  >();
  for (const row of storedAccountsRes.results ?? []) {
    accountBySimpleFinId.set(row.simplefin_account_id, {
      id: row.id,
      syncEnabled: Number(row.sync_enabled) === 1,
    });
  }

  const seenExternalIds = new Set<string>();
  for (const row of existingTxnsRes.results ?? []) {
    if (row.external_id) seenExternalIds.add(row.external_id);
  }
  for (const row of dismissedRes.results ?? []) {
    if (row.external_id) seenExternalIds.add(row.external_id);
  }

  const categoryByNote = new Map<string, string>();
  for (const row of categorizedNotesRes.results ?? []) {
    const key = row.note.trim().toLowerCase();
    if (key && !categoryByNote.has(key)) {
      categoryByNote.set(key, row.category_id);
    }
  }

  const insertStmts: D1PreparedStatement[] = [];
  let skippedExisting = 0;
  let autoCategorizedCount = 0;

  for (const acct of accountSet.accounts) {
    const storedAccount = accountBySimpleFinId.get(acct.id);
    if (!storedAccount || !storedAccount.syncEnabled) {
      continue;
    }

    for (const txn of acct.transactions ?? []) {
      const normalized = normalizeSimpleFinExpense(
        acct.id,
        txn,
        options?.timeZone
      );
      if (!normalized) {
        continue;
      }

      if (seenExternalIds.has(normalized.externalId)) {
        skippedExisting++;
        continue;
      }
      seenExternalIds.add(normalized.externalId);

      const matchedCategoryId =
        categoryByNote.get(normalized.note.trim().toLowerCase()) ?? null;
      if (matchedCategoryId) {
        autoCategorizedCount++;
      }

      insertStmts.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO transactions (
               id, user_id, category_id, amount, occurred_on, split_days, weekly_budget_start, note, external_id, bank_account_id
             )
             VALUES (?, ?, ?, ?, ?, 1, NULL, ?, ?, ?)`
          )
          .bind(
            crypto.randomUUID(),
            userId,
            matchedCategoryId,
            normalized.amount,
            normalized.occurredOn,
            normalized.note,
            normalized.externalId,
            storedAccount.id
          )
      );
    }
  }

  for (let i = 0; i < insertStmts.length; i += BATCH_SIZE) {
    await db.batch(insertStmts.slice(i, i + BATCH_SIZE));
  }

  const nowIso = new Date().toISOString();
  await db
    .prepare(
      `UPDATE bank_connections
       SET last_synced_at = ?, last_sync_status = ?, last_sync_error = ?, updated_at = datetime('now')
       WHERE id = ? AND user_id = ?`
    )
    .bind(
      nowIso,
      warnings.length > 0 ? "partial" : "ok",
      warnings.length > 0 ? warnings.join("; ").slice(0, 500) : null,
      connection.id,
      userId
    )
    .run();

  return {
    importedCount: insertStmts.length,
    autoCategorizedCount,
    skippedExisting,
    accountCount: accountSet.accounts.length,
    warnings,
  };
}
