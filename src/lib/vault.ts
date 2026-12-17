import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";

/**
 * AES-256-GCM vault for provider secrets and recoverable gateway keys.
 * The key is derived from OMNI_ENCRYPTION_KEY (set it in production); the
 * ciphertext format is: v1.<iv>.<ciphertext>.<tag>  (all base64url).
 */
function vaultKey(): Buffer {
  const secret =
    process.env.OMNI_ENCRYPTION_KEY || "omnifree-dev-vault-key-rotate-in-production";
  return createHash("sha256").update(secret).digest();
}

export function encrypt(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", vaultKey(), iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return `v1.${iv.toString("base64url")}.${enc.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}`;
}

export function decrypt(payload: string | null): string {
  if (!payload) return "";
  try {
    const [, iv, data, tag] = payload.split(".");
    const decipher = createDecipheriv("aes-256-gcm", vaultKey(), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(data, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return "";
  }
}

export const keyHint = (k: string) => (k.length <= 4 ? "····" : `...${k.slice(-4)}`);
