"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { getDb } from "@/lib/db";
import { requireUser } from "@/lib/db/auth";
import { LOCAL_TIME_ZONE_COOKIE } from "@/lib/dates";
import { claimSimpleFinToken } from "@/lib/simplefin";
import {
  encryptSecret,
  getSimpleFinEncryptionKey,
} from "@/lib/simplefin-crypto";
import { syncSimpleFinForUser, type BankSyncSummary } from "@/lib/bank-sync";

export type BankSyncActionResult = {
  ok: boolean;
  error: string | null;
  message: string | null;
};

async function getUserTimeZone(): Promise<string | undefined> {
  try {
    const cookieStore = await cookies();
    const tz = cookieStore.get(LOCAL_TIME_ZONE_COOKIE)?.value?.trim();
    return tz || undefined;
  } catch {
    return undefined;
  }
}

function formatSyncMessage(summary: BankSyncSummary): string {
  const acctLabel = `${summary.accountCount} account${summary.accountCount === 1 ? "" : "s"}`;
  let base: string;
  if (summary.importedCount === 0) {
    base = `Up to date across ${acctLabel}. No new expenses.`;
  } else {
    const expLabel = `${summary.importedCount} new expense${summary.importedCount === 1 ? "" : "s"}`;
    const autoPart =
      summary.autoCategorizedCount > 0
        ? ` (${summary.autoCategorizedCount} auto-categorized)`
        : "";
    base = `Imported ${expLabel} across ${acctLabel}${autoPart}.`;
  }

  if (summary.warnings.length > 0) {
    return `${base} Warnings: ${summary.warnings.join("; ")}`;
  }
  return base;
}

export async function connectSimpleFin(
  _prev: BankSyncActionResult,
  formData: FormData
): Promise<BankSyncActionResult> {
  const user = await requireUser();
  const setupToken = String(formData.get("setup_token") ?? "").trim();

  if (!setupToken) {
    return {
      ok: false,
      error: "Paste your SimpleFIN setup token.",
      message: null,
    };
  }

  let accessUrl: string;
  try {
    accessUrl = await claimSimpleFinToken(setupToken);
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : "Failed to claim SimpleFIN setup token.",
      message: null,
    };
  }

  try {
    const encryptionKey = await getSimpleFinEncryptionKey();
    const encryptedAccessUrl = await encryptSecret(accessUrl, encryptionKey);
    const db = await getDb();

    await db
      .prepare(
        `INSERT INTO bank_connections (id, user_id, access_url, last_sync_status, last_sync_error)
         VALUES (?, ?, ?, NULL, NULL)
         ON CONFLICT(user_id) DO UPDATE SET
           access_url = excluded.access_url,
           last_sync_status = NULL,
           last_sync_error = NULL,
           updated_at = datetime('now')`
      )
      .bind(crypto.randomUUID(), user.id, encryptedAccessUrl)
      .run();
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : "Failed to save SimpleFIN connection.",
      message: null,
    };
  }

  try {
    const timeZone = await getUserTimeZone();
    const summary = await syncSimpleFinForUser(user.id, { timeZone });
    revalidatePath("/bank-sync");
    revalidatePath("/transactions");
    revalidatePath("/dashboard");
    return {
      ok: true,
      error: null,
      message: formatSyncMessage(summary),
    };
  } catch (err) {
    revalidatePath("/bank-sync");
    const msg = err instanceof Error ? err.message : "Initial sync failed.";
    return {
      ok: false,
      error: `Connected to SimpleFIN, but initial sync failed: ${msg}`,
      message: null,
    };
  }
}

export async function syncBankTransactions(
  _prev: BankSyncActionResult
): Promise<BankSyncActionResult> {
  const user = await requireUser();

  try {
    const timeZone = await getUserTimeZone();
    const summary = await syncSimpleFinForUser(user.id, { timeZone });
    revalidatePath("/bank-sync");
    revalidatePath("/transactions");
    revalidatePath("/dashboard");
    return {
      ok: true,
      error: null,
      message: formatSyncMessage(summary),
    };
  } catch (err) {
    revalidatePath("/bank-sync");
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Bank sync failed.",
      message: null,
    };
  }
}

export async function toggleBankAccountSync(formData: FormData): Promise<void> {
  const user = await requireUser();
  const id = String(formData.get("id") ?? "");
  const enabledRaw = String(formData.get("sync_enabled") ?? "");
  if (!id) return;

  const nextEnabled = enabledRaw === "1" || enabledRaw === "true" ? 1 : 0;
  const db = await getDb();
  await db
    .prepare(
      `UPDATE bank_accounts
       SET sync_enabled = ?, updated_at = datetime('now')
       WHERE id = ? AND user_id = ?`
    )
    .bind(nextEnabled, id, user.id)
    .run();

  revalidatePath("/bank-sync");
}

export async function disconnectSimpleFin(): Promise<void> {
  const user = await requireUser();
  const db = await getDb();
  await db
    .prepare("DELETE FROM bank_connections WHERE user_id = ?")
    .bind(user.id)
    .run();

  revalidatePath("/bank-sync");
  revalidatePath("/transactions");
  revalidatePath("/dashboard");
}
