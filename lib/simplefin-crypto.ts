import { getCloudflareContext } from "@opennextjs/cloudflare";

const ENC_PREFIX = "enc:v1:";
const RAW_PREFIX = "raw:";

function bytesToHex(bytes: Uint8Array | ArrayBuffer): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return Array.from(arr)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    throw new Error("Invalid hex encoding in encrypted secret.");
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

async function deriveAesKey(secret: string): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(secret));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function getSimpleFinEncryptionKey(): Promise<string | undefined> {
  if (process.env.SIMPLEFIN_ENCRYPTION_KEY) {
    return process.env.SIMPLEFIN_ENCRYPTION_KEY;
  }

  try {
    const cfContext = await getCloudflareContext({ async: true });
    const env = cfContext?.env as
      | { SIMPLEFIN_ENCRYPTION_KEY?: string }
      | undefined;
    if (env?.SIMPLEFIN_ENCRYPTION_KEY) {
      return env.SIMPLEFIN_ENCRYPTION_KEY;
    }
  } catch {
    // Outside Cloudflare runtime
  }

  return undefined;
}

export async function encryptSecret(
  plaintext: string,
  key?: string
): Promise<string> {
  const trimmedKey = key?.trim();
  if (!trimmedKey) {
    return `${RAW_PREFIX}${plaintext}`;
  }

  const aesKey = await deriveAesKey(trimmedKey);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);

  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv as unknown as BufferSource },
    aesKey,
    encoded
  );

  return `${ENC_PREFIX}${bytesToHex(iv)}:${bytesToHex(encrypted)}`;
}

export async function decryptSecret(
  stored: string,
  key?: string
): Promise<string> {
  if (stored.startsWith(RAW_PREFIX)) {
    return stored.slice(RAW_PREFIX.length);
  }

  if (!stored.startsWith(ENC_PREFIX)) {
    throw new Error("Unsupported secret format.");
  }

  const trimmedKey = key?.trim();
  if (!trimmedKey) {
    throw new Error(
      "SIMPLEFIN_ENCRYPTION_KEY is required to decrypt the stored bank connection."
    );
  }

  const payload = stored.slice(ENC_PREFIX.length);
  const colonIdx = payload.indexOf(":");
  if (colonIdx === -1) {
    throw new Error("Malformed encrypted secret.");
  }

  const ivHex = payload.slice(0, colonIdx);
  const cipherHex = payload.slice(colonIdx + 1);
  if (!ivHex || !cipherHex) {
    throw new Error("Malformed encrypted secret.");
  }

  const aesKey = await deriveAesKey(trimmedKey);
  const iv = hexToBytes(ivHex);
  const ciphertext = hexToBytes(cipherHex);

  try {
    const decrypted = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv as unknown as BufferSource },
      aesKey,
      ciphertext as unknown as BufferSource
    );
    return new TextDecoder().decode(decrypted);
  } catch {
    throw new Error(
      "Failed to decrypt stored SimpleFIN access URL. Check SIMPLEFIN_ENCRYPTION_KEY."
    );
  }
}
