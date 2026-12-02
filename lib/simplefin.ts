export type SimpleFinOrganization = {
  domain?: string;
  name?: string;
  "sfin-url"?: string;
  url?: string;
  id?: string;
};

export type SimpleFinTransaction = {
  id: string;
  posted: number;
  amount: string;
  description: string;
  payee?: string;
  memo?: string;
  transacted_at?: number;
  pending?: boolean;
};

export type SimpleFinAccount = {
  id: string;
  name: string;
  currency?: string;
  balance?: string;
  "available-balance"?: string;
  "balance-date"?: number;
  org?: SimpleFinOrganization;
  institution?: string;
  transactions?: SimpleFinTransaction[];
};

export type SimpleFinErrorItem = {
  code?: string;
  msg?: string;
};

export type SimpleFinAccountSet = {
  errors?: string[];
  errlist?: SimpleFinErrorItem[];
  accounts: SimpleFinAccount[];
};

export type NormalizedBankExpense = {
  externalId: string;
  amount: number;
  occurredOn: string;
  note: string;
};

function isPrivateOrLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");

  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host === "0.0.0.0" ||
    host === "::1"
  ) {
    return true;
  }

  // IPv6 unique local (fc00::/7) or link-local (fe80::/10)
  if (
    host.includes(":") &&
    (host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("fe80"))
  ) {
    return true;
  }

  // IPv4 dotted quad checks
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const [, a, b] = ipv4Match.map(Number);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }

  return false;
}

function assertSafeHttpsUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("Invalid SimpleFIN URL.");
  }

  if (url.protocol !== "https:") {
    throw new Error("SimpleFIN URLs must use HTTPS.");
  }

  if (!url.hostname || isPrivateOrLocalHost(url.hostname)) {
    throw new Error("SimpleFIN URL host is not allowed.");
  }

  return url;
}

function toBase64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

export function decodeSetupToken(setupToken: string): string {
  const cleaned = setupToken.replace(/\s+/g, "");
  if (!cleaned) {
    throw new Error("Enter a SimpleFIN setup token.");
  }

  let decoded: string;
  try {
    // Support standard and URL-safe base64
    const normalized = cleaned.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(normalized);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    decoded = new TextDecoder().decode(bytes).trim();
  } catch {
    throw new Error("Invalid SimpleFIN setup token.");
  }

  const url = assertSafeHttpsUrl(decoded);
  return url.toString();
}

export function parseAccessUrl(accessUrl: string): {
  endpointBase: string;
  authHeader: string | null;
} {
  const url = assertSafeHttpsUrl(accessUrl.trim());
  const username = url.username ? decodeURIComponent(url.username) : "";
  const password = url.password ? decodeURIComponent(url.password) : "";

  const authHeader =
    username || password
      ? `Basic ${toBase64Utf8(`${username}:${password}`)}`
      : null;

  url.username = "";
  url.password = "";

  const endpointBase = url.toString().replace(/\/+$/, "");
  return { endpointBase, authHeader };
}

export async function claimSimpleFinToken(
  setupToken: string,
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  const claimUrl = decodeSetupToken(setupToken);

  const response = await fetchImpl(claimUrl, {
    method: "POST",
    headers: {
      "Content-Length": "0",
    },
  });

  if (response.status === 403) {
    throw new Error(
      "This SimpleFIN setup token has already been claimed or expired. Create a new token in SimpleFIN Bridge."
    );
  }

  if (!response.ok) {
    throw new Error(
      `SimpleFIN rejected the setup token (HTTP ${response.status}).`
    );
  }

  const accessUrl = (await response.text()).trim();
  if (!accessUrl) {
    throw new Error("SimpleFIN returned an empty access URL.");
  }

  // Validate returned access URL structure and safety
  parseAccessUrl(accessUrl);
  return accessUrl;
}

export async function fetchSimpleFinAccounts(
  accessUrl: string,
  options?: {
    startDate?: Date;
    endDate?: Date;
    pending?: boolean;
    balancesOnly?: boolean;
  },
  fetchImpl: typeof fetch = fetch
): Promise<SimpleFinAccountSet> {
  const { endpointBase, authHeader } = parseAccessUrl(accessUrl);
  const url = new URL(`${endpointBase}/accounts`);
  url.searchParams.set("version", "2");

  if (options?.startDate) {
    url.searchParams.set(
      "start-date",
      String(Math.floor(options.startDate.getTime() / 1000))
    );
  }
  if (options?.endDate) {
    url.searchParams.set(
      "end-date",
      String(Math.floor(options.endDate.getTime() / 1000))
    );
  }
  if (options?.pending) {
    url.searchParams.set("pending", "1");
  }
  if (options?.balancesOnly) {
    url.searchParams.set("balances-only", "1");
  }

  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (authHeader) {
    headers.Authorization = authHeader;
  }

  const response = await fetchImpl(url.toString(), {
    method: "GET",
    headers,
  });

  if (response.status === 402) {
    throw new Error(
      "SimpleFIN Bridge subscription is inactive or payment is required."
    );
  }
  if (response.status === 403) {
    throw new Error(
      "SimpleFIN access was revoked or invalid. Reconnect with a new setup token."
    );
  }
  if (!response.ok) {
    throw new Error(`SimpleFIN sync failed (HTTP ${response.status}).`);
  }

  const payload = (await response.json()) as SimpleFinAccountSet;
  if (!payload || !Array.isArray(payload.accounts)) {
    throw new Error("Unexpected response format from SimpleFIN.");
  }

  return payload;
}

export function formatSimpleFinDate(
  unixSeconds: number,
  timeZone?: string
): string {
  const ts =
    Number.isFinite(unixSeconds) && unixSeconds > 0
      ? unixSeconds
      : Math.floor(Date.now() / 1000);
  const date = new Date(ts * 1000);

  // SimpleFIN posted dates are often exact UTC midnights (00:00:00Z).
  // Formatting those in a western timezone shifts them to the previous day.
  const effectiveTz = ts % 86400 === 0 ? "UTC" : timeZone || "UTC";

  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: effectiveTz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  }
}

export function normalizeSimpleFinExpense(
  accountId: string,
  txn: SimpleFinTransaction,
  timeZone?: string
): NormalizedBankExpense | null {
  if (txn.pending === true) {
    return null;
  }

  const parsedAmount = Number.parseFloat(String(txn.amount ?? ""));
  if (!Number.isFinite(parsedAmount) || parsedAmount >= 0) {
    return null;
  }

  const positiveAmount = Math.round(Math.abs(parsedAmount) * 100) / 100;
  if (positiveAmount <= 0) {
    return null;
  }

  const timestamp =
    typeof txn.transacted_at === "number" &&
    Number.isFinite(txn.transacted_at) &&
    txn.transacted_at > 0
      ? txn.transacted_at
      : txn.posted;

  const occurredOn = formatSimpleFinDate(timestamp, timeZone);
  const note = (
    txn.payee?.trim() ||
    txn.description?.trim() ||
    txn.memo?.trim() ||
    "Bank expense"
  ).slice(0, 200);

  return {
    externalId: `simplefin:${accountId}:${txn.id}`,
    amount: positiveAmount,
    occurredOn,
    note,
  };
}
