import { beforeEach, describe, expect, it, vi } from "vitest";
import { syncSimpleFinForUser } from "@/lib/bank-sync";

const { getDb } = vi.hoisted(() => ({
  getDb: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDb,
}));

type MockDbState = {
  connection: {
    id: string;
    access_url: string;
    last_synced_at: string | null;
  } | null;
  storedAccounts: Array<{
    id: string;
    simplefin_account_id: string;
    sync_enabled: number;
  }>;
  existingExternalIds: string[];
  dismissedExternalIds: string[];
  categorizedNotes: Array<{ note: string; category_id: string }>;
  insertedTransactions: unknown[][];
  connectionUpdates: unknown[][];
};

function createMockDb(state: MockDbState) {
  return {
    prepare(query: string) {
      let boundArgs: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          boundArgs = args;
          return stmt;
        },
        async first() {
          if (query.includes("FROM bank_connections")) {
            return state.connection;
          }
          return null;
        },
        async all() {
          if (query.includes("FROM bank_accounts")) {
            return { success: true, results: state.storedAccounts };
          }
          if (
            query.includes("SELECT external_id FROM transactions")
          ) {
            return {
              success: true,
              results: state.existingExternalIds.map((external_id) => ({
                external_id,
              })),
            };
          }
          if (query.includes("FROM dismissed_bank_transactions")) {
            return {
              success: true,
              results: state.dismissedExternalIds.map((external_id) => ({
                external_id,
              })),
            };
          }
          if (query.includes("SELECT note, category_id")) {
            return { success: true, results: state.categorizedNotes };
          }
          return { success: true, results: [] };
        },
        async run() {
          if (query.includes("UPDATE bank_connections")) {
            state.connectionUpdates.push(boundArgs);
          }
          return { success: true, results: [] };
        },
        _query: query,
        _getArgs: () => boundArgs,
      };
      return stmt;
    },
    async batch(statements: Array<{ _query: string; _getArgs: () => unknown[] }>) {
      for (const s of statements) {
        if (s._query.includes("INSERT OR IGNORE INTO transactions")) {
          state.insertedTransactions.push(s._getArgs());
        }
      }
      return statements.map(() => ({ success: true, results: [] }));
    },
  };
}

describe("bank-sync engine", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("imports new expenses, auto-categorizes repeat merchants, and skips existing/dismissed/disabled", async () => {
    const state: MockDbState = {
      connection: {
        id: "conn-1",
        access_url: "raw:https://u:p@beta-bridge.simplefin.org/simplefin",
        last_synced_at: null,
      },
      storedAccounts: [
        {
          id: "db-acct-1",
          simplefin_account_id: "sf-cap1",
          sync_enabled: 1,
        },
        {
          id: "db-acct-2",
          simplefin_account_id: "sf-savings",
          sync_enabled: 0,
        },
      ],
      existingExternalIds: ["simplefin:sf-cap1:tx-existing"],
      dismissedExternalIds: ["simplefin:sf-cap1:tx-dismissed"],
      categorizedNotes: [{ note: "Trader Joe's", category_id: "cat-groceries" }],
      insertedTransactions: [],
      connectionUpdates: [],
    };

    getDb.mockResolvedValue(createMockDb(state));

    const payload = {
      errors: [],
      accounts: [
        {
          id: "sf-cap1",
          name: "Venture X",
          currency: "USD",
          balance: "-342.10",
          org: { name: "Capital One" },
          transactions: [
            {
              id: "tx-existing",
              posted: Date.UTC(2026, 10, 28, 0, 0, 0) / 1000,
              amount: "-10.00",
              description: "Already imported",
            },
            {
              id: "tx-dismissed",
              posted: Date.UTC(2026, 10, 28, 0, 0, 0) / 1000,
              amount: "-25.00",
              description: "Deleted by user",
            },
            {
              id: "tx-payment",
              posted: Date.UTC(2026, 10, 29, 0, 0, 0) / 1000,
              amount: "500.00",
              description: "CAPITAL ONE AUTOPAY",
            },
            {
              id: "tx-pending",
              posted: Date.UTC(2026, 10, 30, 0, 0, 0) / 1000,
              amount: "-12.00",
              description: "Pending Cafe",
              pending: true,
            },
            {
              id: "tx-groceries",
              posted: Date.UTC(2026, 10, 29, 0, 0, 0) / 1000,
              amount: "-54.32",
              description: "TRADER JOE'S #123",
              payee: "Trader Joe's",
            },
            {
              id: "tx-new-merchant",
              posted: Date.UTC(2026, 10, 30, 0, 0, 0) / 1000,
              amount: "-9.50",
              description: "CORNER BAKERY",
            },
          ],
        },
        {
          id: "sf-savings",
          name: "360 Savings",
          currency: "USD",
          balance: "5000.00",
          org: { name: "Capital One" },
          transactions: [
            {
              id: "tx-ignored-acct",
              posted: Date.UTC(2026, 10, 29, 0, 0, 0) / 1000,
              amount: "-100.00",
              description: "Transfer",
            },
          ],
        },
      ],
    };

    const mockFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );

    const summary = await syncSimpleFinForUser("user-1", {
      timeZone: "America/New_York",
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(summary).toEqual({
      importedCount: 2,
      autoCategorizedCount: 1,
      skippedExisting: 2,
      accountCount: 2,
      warnings: [],
    });

    expect(state.insertedTransactions).toHaveLength(2);
    // First inserted: Trader Joe's matched to cat-groceries
    expect(state.insertedTransactions[0]).toEqual([
      expect.any(String),
      "user-1",
      "cat-groceries",
      54.32,
      "2026-11-29",
      "Trader Joe's",
      "simplefin:sf-cap1:tx-groceries",
      "db-acct-1",
    ]);
    // Second inserted: Corner Bakery uncategorized
    expect(state.insertedTransactions[1]).toEqual([
      expect.any(String),
      "user-1",
      null,
      9.5,
      "2026-11-30",
      "CORNER BAKERY",
      "simplefin:sf-cap1:tx-new-merchant",
      "db-acct-1",
    ]);
    expect(state.connectionUpdates).toHaveLength(1);
    expect(state.connectionUpdates[0][1]).toBe("ok");
  });

  it("records error status when SimpleFIN fetch fails", async () => {
    const state: MockDbState = {
      connection: {
        id: "conn-1",
        access_url: "raw:https://u:p@beta-bridge.simplefin.org/simplefin",
        last_synced_at: null,
      },
      storedAccounts: [],
      existingExternalIds: [],
      dismissedExternalIds: [],
      categorizedNotes: [],
      insertedTransactions: [],
      connectionUpdates: [],
    };
    getDb.mockResolvedValue(createMockDb(state));

    const mockFetch = vi
      .fn()
      .mockResolvedValue(new Response("Forbidden", { status: 403 }));

    await expect(
      syncSimpleFinForUser("user-1", {
        fetchImpl: mockFetch as unknown as typeof fetch,
      })
    ).rejects.toThrow("revoked or invalid");

    expect(state.connectionUpdates).toHaveLength(1);
    expect(state.connectionUpdates[0][0]).toContain("revoked or invalid");
  });
});
