import { describe, expect, it, vi } from "vitest";
import {
  claimSimpleFinToken,
  decodeSetupToken,
  fetchSimpleFinAccounts,
  formatSimpleFinDate,
  normalizeSimpleFinExpense,
  parseAccessUrl,
} from "@/lib/simplefin";

describe("simplefin client", () => {
  it("decodes a valid base64 HTTPS setup token", () => {
    const claimUrl = "https://beta-bridge.simplefin.org/simplefin/claim/abc123";
    const token = btoa(claimUrl);
    expect(decodeSetupToken(token)).toBe(claimUrl);
  });

  it("rejects non-HTTPS and private/local URLs in setup tokens", () => {
    expect(() =>
      decodeSetupToken(btoa("http://beta-bridge.simplefin.org/claim/1"))
    ).toThrow("HTTPS");

    expect(() =>
      decodeSetupToken(btoa("https://localhost:8080/claim/1"))
    ).toThrow("not allowed");

    expect(() =>
      decodeSetupToken(btoa("https://192.168.1.5/claim/1"))
    ).toThrow("not allowed");

    expect(() =>
      decodeSetupToken(btoa("https://169.254.169.254/latest/meta-data"))
    ).toThrow("not allowed");
  });

  it("strips embedded credentials from access URLs into a Basic auth header", () => {
    const parsed = parseAccessUrl(
      "https://user123:pass%3Aword@beta-bridge.simplefin.org/simplefin/"
    );

    expect(parsed.endpointBase).toBe(
      "https://beta-bridge.simplefin.org/simplefin"
    );
    expect(parsed.authHeader).toBe(`Basic ${btoa("user123:pass:word")}`);
  });

  it("claims a setup token via POST and validates the returned access URL", async () => {
    const claimUrl = "https://beta-bridge.simplefin.org/simplefin/claim/abc";
    const accessUrl =
      "https://myuser:mypass@beta-bridge.simplefin.org/simplefin";

    const mockFetch = vi.fn().mockResolvedValue(
      new Response(accessUrl, { status: 200 })
    );

    const result = await claimSimpleFinToken(
      btoa(claimUrl),
      mockFetch as unknown as typeof fetch
    );

    expect(result).toBe(accessUrl);
    expect(mockFetch).toHaveBeenCalledWith(claimUrl, {
      method: "POST",
      headers: { "Content-Length": "0" },
    });
  });

  it("surfaces clear errors when claiming an already-used token", async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValue(new Response("Forbidden", { status: 403 }));

    await expect(
      claimSimpleFinToken(
        btoa("https://beta-bridge.simplefin.org/simplefin/claim/used"),
        mockFetch as unknown as typeof fetch
      )
    ).rejects.toThrow("already been claimed or expired");
  });

  it("fetches accounts with version=2, start-date, and Basic auth header", async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ errors: [], accounts: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );

    const startDate = new Date("2026-11-01T00:00:00.000Z");
    const result = await fetchSimpleFinAccounts(
      "https://u:p@beta-bridge.simplefin.org/simplefin",
      { startDate },
      mockFetch as unknown as typeof fetch
    );

    expect(result.accounts).toEqual([]);
    const [calledUrl, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(calledUrl).toContain(
      "https://beta-bridge.simplefin.org/simplefin/accounts?"
    );
    expect(calledUrl).not.toContain("u:p@");
    expect(calledUrl).toContain("version=2");
    expect(calledUrl).toContain(
      `start-date=${Math.floor(startDate.getTime() / 1000)}`
    );
    expect((init.headers as Record<string, string>).Authorization).toBe(
      `Basic ${btoa("u:p")}`
    );
  });

  it("throws descriptive errors for 402 and 403 account responses", async () => {
    const fetch402 = vi
      .fn()
      .mockResolvedValue(new Response("Payment Required", { status: 402 }));
    await expect(
      fetchSimpleFinAccounts(
        "https://u:p@beta-bridge.simplefin.org/simplefin",
        undefined,
        fetch402 as unknown as typeof fetch
      )
    ).rejects.toThrow("subscription is inactive");

    const fetch403 = vi
      .fn()
      .mockResolvedValue(new Response("Forbidden", { status: 403 }));
    await expect(
      fetchSimpleFinAccounts(
        "https://u:p@beta-bridge.simplefin.org/simplefin",
        undefined,
        fetch403 as unknown as typeof fetch
      )
    ).rejects.toThrow("revoked or invalid");
  });

  it("preserves exact UTC midnight dates when formatting in US timezones", () => {
    const midnightUtc = Date.UTC(2026, 5, 27, 0, 0, 0) / 1000;
    expect(formatSimpleFinDate(midnightUtc, "America/New_York")).toBe(
      "2026-06-27"
    );

    // Non-midnight timestamp respects user timezone (2026-06-27 02:30 UTC = 2026-06-26 22:30 EDT)
    const lateEveningEdt = Date.UTC(2026, 5, 27, 2, 30, 0) / 1000;
    expect(formatSimpleFinDate(lateEveningEdt, "America/New_York")).toBe(
      "2026-06-26"
    );
  });

  it("normalizes posted negative outflows and skips inflows and pending items", () => {
    expect(
      normalizeSimpleFinExpense("acct-1", {
        id: "tx-pending",
        posted: 1782518400,
        amount: "-14.25",
        description: "Coffee",
        pending: true,
      })
    ).toBeNull();

    expect(
      normalizeSimpleFinExpense("acct-1", {
        id: "tx-credit",
        posted: 1782518400,
        amount: "250.00",
        description: "Payment Thank You",
      })
    ).toBeNull();

    const expense = normalizeSimpleFinExpense(
      "acct-1",
      {
        id: "tx-1",
        posted: Date.UTC(2026, 5, 27, 0, 0, 0) / 1000,
        amount: "-18.456",
        description: "TRADER JOE'S #123",
        payee: "Trader Joe's",
      },
      "America/New_York"
    );

    expect(expense).toEqual({
      externalId: "simplefin:acct-1:tx-1",
      amount: 18.46,
      occurredOn: "2026-06-27",
      note: "Trader Joe's",
    });
  });
});
