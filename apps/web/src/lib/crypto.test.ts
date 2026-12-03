import { describe, expect, it } from "vitest";
import { decrypt, encrypt, importKey } from "./crypto";

const keyB64 = Buffer.alloc(32, 7).toString("base64");

describe("token encryption", () => {
  it("round-trips and never stores the plaintext", async () => {
    const key = await importKey(keyB64);
    const sealed = await encrypt(key, "secret-access-token");
    expect(sealed).toMatch(/^v1\./);
    expect(sealed).not.toContain("secret-access-token");
    expect(await decrypt(key, sealed)).toBe("secret-access-token");
  });

  it("uses a fresh IV every time", async () => {
    const key = await importKey(keyB64);
    expect(await encrypt(key, "same")).not.toBe(await encrypt(key, "same"));
  });

  it("rejects tampered data and the wrong key", async () => {
    const key = await importKey(keyB64);
    const sealed = await encrypt(key, "token");
    const parts = sealed.split(".");
    const flipped = Buffer.from(parts[2]!, "base64url");
    flipped[0] = flipped[0]! ^ 1;
    await expect(decrypt(key, `${parts[0]}.${parts[1]}.${flipped.toString("base64url")}`)).rejects.toThrow();
    const other = await importKey(Buffer.alloc(32, 9).toString("base64"));
    await expect(decrypt(other, sealed)).rejects.toThrow();
  });

  it("refuses a key of the wrong length", async () => {
    await expect(importKey(Buffer.alloc(16).toString("base64"))).rejects.toThrow(/32 bytes/);
  });
});
