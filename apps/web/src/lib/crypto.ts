/**
 * Encrypts OAuth tokens before they are stored (AES-256-GCM, Web Crypto).
 * The key lives only in the server environment (TOKEN_ENCRYPTION_KEY, 32
 * random bytes in base64), never in the database. Stored form:
 * "v1.<iv base64url>.<ciphertext+tag base64url>".
 */

const VERSION = "v1";

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(text, "base64url"));
}

export async function importKey(base64Key: string): Promise<CryptoKey> {
  const raw = new Uint8Array(Buffer.from(base64Key, "base64"));
  if (raw.length !== 32) {
    throw new Error("TOKEN_ENCRYPTION_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32).");
  }
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encrypt(key: CryptoKey, plaintext: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(plaintext);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, data));
  return `${VERSION}.${toBase64Url(iv)}.${toBase64Url(sealed)}`;
}

export async function decrypt(key: CryptoKey, stored: string): Promise<string> {
  const [version, iv, sealed] = stored.split(".");
  if (version !== VERSION || !iv || !sealed) throw new Error("Unrecognized encrypted token format.");
  const data = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64Url(iv) }, key, fromBase64Url(sealed));
  return new TextDecoder().decode(data);
}

let cached: Promise<CryptoKey> | undefined;

/** The app's token key, from the environment. Throws if it is missing. */
export function tokenKey(): Promise<CryptoKey> {
  const value = process.env.TOKEN_ENCRYPTION_KEY;
  if (!value) throw new Error("Missing TOKEN_ENCRYPTION_KEY.");
  cached ??= importKey(value);
  return cached;
}
