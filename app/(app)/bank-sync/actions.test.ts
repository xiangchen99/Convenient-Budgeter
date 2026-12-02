import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  connectSimpleFin,
  disconnectSimpleFin,
  syncBankTransactions,
  toggleBankAccountSync,
} from "@/app/(app)/bank-sync/actions";

const {
  getDb,
  requireUser,
  revalidatePath,
  cookies,
  claimSimpleFinToken,
  syncSimpleFinForUser,
  mockRun,
  mockBind,
  mockPrepare,
} = vi.hoisted(() => {
  const mockRun = vi.fn().mockResolvedValue({ success: true, results: [] });
  const mockBind = vi.fn();
  const mockPrepare = vi.fn();

  return {
    getDb: vi.fn(),
    requireUser: vi.fn(),
    revalidatePath: vi.fn(),
    cookies: vi.fn(),
    claimSimpleFinToken: vi.fn(),
    syncSimpleFinForUser: vi.fn(),
    mockRun,
    mockBind,
    mockPrepare,
  };
});

vi.mock("@/lib/db", () => ({
  getDb,
}));

vi.mock("@/lib/db/auth", () => ({
  requireUser,
}));

vi.mock("next/cache", () => ({
  revalidatePath,
}));

vi.mock("next/headers", () => ({
  cookies,
}));

vi.mock("@/lib/simplefin", () => ({
  claimSimpleFinToken,
}));

vi.mock("@/lib/bank-sync", () => ({
  syncSimpleFinForUser,
}));

describe("bank-sync server actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const stmt = {
      bind: mockBind.mockImplementation(() => stmt),
      run: mockRun,
    };
    mockPrepare.mockReturnValue(stmt);
    getDb.mockResolvedValue({ prepare: mockPrepare });
    requireUser.mockResolvedValue({
      id: "user-1",
      email: "user@example.com",
      created_at: "2026-01-01",
    });
    cookies.mockResolvedValue({
      get: () => ({ value: "America/New_York" }),
    });
  });

  it("rejects empty setup tokens without calling SimpleFIN", async () => {
    const formData = new FormData();
    formData.set("setup_token", "   ");

    const res = await connectSimpleFin(
      { ok: false, error: null, message: null },
      formData
    );

    expect(res.ok).toBe(false);
    expect(res.error).toContain("setup token");
    expect(claimSimpleFinToken).not.toHaveBeenCalled();
  });

  it("claims token, saves connection, and runs initial sync", async () => {
    claimSimpleFinToken.mockResolvedValue(
      "https://u:p@beta-bridge.simplefin.org/simplefin"
    );
    syncSimpleFinForUser.mockResolvedValue({
      importedCount: 4,
      autoCategorizedCount: 2,
      skippedExisting: 0,
      accountCount: 2,
      warnings: [],
    });

    const formData = new FormData();
    formData.set("setup_token", "abc123");

    const res = await connectSimpleFin(
      { ok: false, error: null, message: null },
      formData
    );

    expect(res).toEqual({
      ok: true,
      error: null,
      message: "Imported 4 new expenses across 2 accounts (2 auto-categorized).",
    });
    expect(mockPrepare).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO bank_connections")
    );
    expect(syncSimpleFinForUser).toHaveBeenCalledWith("user-1", {
      timeZone: "America/New_York",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/bank-sync");
    expect(revalidatePath).toHaveBeenCalledWith("/transactions");
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard");
  });

  it("returns summary on manual sync", async () => {
    syncSimpleFinForUser.mockResolvedValue({
      importedCount: 0,
      autoCategorizedCount: 0,
      skippedExisting: 5,
      accountCount: 1,
      warnings: [],
    });

    const res = await syncBankTransactions({
      ok: false,
      error: null,
      message: null,
    });

    expect(res).toEqual({
      ok: true,
      error: null,
      message: "Up to date across 1 account. No new expenses.",
    });
  });

  it("toggles sync_enabled for a user's bank account", async () => {
    const formData = new FormData();
    formData.set("id", "acct-1");
    formData.set("sync_enabled", "0");

    await toggleBankAccountSync(formData);

    expect(mockPrepare).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE bank_accounts")
    );
    expect(mockBind).toHaveBeenCalledWith(0, "acct-1", "user-1");
    expect(revalidatePath).toHaveBeenCalledWith("/bank-sync");
  });

  it("deletes bank_connections on disconnect", async () => {
    await disconnectSimpleFin();

    expect(mockPrepare).toHaveBeenCalledWith(
      "DELETE FROM bank_connections WHERE user_id = ?"
    );
    expect(mockBind).toHaveBeenCalledWith("user-1");
    expect(revalidatePath).toHaveBeenCalledWith("/bank-sync");
  });
});
