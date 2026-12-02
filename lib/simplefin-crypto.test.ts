import { describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret } from "@/lib/simplefin-crypto";

describe("simplefin-crypto", () => {
  it("encrypts and decrypts a secret round-trip with AES-GCM", async () => {
    const secret = "https://user:pass@beta-bridge.simplefin.org/simplefin";
    const key = "super-secret-encryption-key";

    const stored = await encryptSecret(secret, key);
    expect(stored.startsWith("enc:v1:")).toBe(true);
    expect(stored).not.toContain("user:pass");

    const restored = await decryptSecret(stored, key);
    expect(restored).toBe(secret);
  });

  it("falls back to raw prefix when no encryption key is provided", async () => {
    const secret = "https://user:pass@beta-bridge.simplefin.org/simplefin";

    const stored = await encryptSecret(secret);
    expect(stored).toBe(`raw:${secret}`);

    const restored = await decryptSecret(stored);
    expect(restored).toBe(secret);
  });

  it("throws when decrypting an enc:v1 payload without a key", async () => {
    const stored = await encryptSecret("https://example.com", "key-1");

    await expect(decryptSecret(stored)).rejects.toThrow(
      "SIMPLEFIN_ENCRYPTION_KEY is required"
    );
  });

  it("throws when decrypting with the wrong key or tampered ciphertext", async () => {
    const stored = await encryptSecret("https://example.com", "key-1");

    await expect(decryptSecret(stored, "wrong-key")).rejects.toThrow(
      "Failed to decrypt"
    );

    const tampered = stored.slice(0, -2) + (stored.endsWith("00") ? "ff" : "00");
    await expect(decryptSecret(tampered, "key-1")).rejects.toThrow(
      "Failed to decrypt"
    );
  });
});
