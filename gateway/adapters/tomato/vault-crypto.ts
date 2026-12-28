import type { Env } from "../../env";
import { TomatoError } from "../../../servers/tomato-novel/errors";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function toB64u(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 8192)
    bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function fromB64u(s: string): Uint8Array {
  const b64 = s.replaceAll("-", "+").replaceAll("_", "/");
  const pad = (4 - (b64.length % 4)) % 4;
  const bin = atob(b64 + "=".repeat(pad));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function vaultFail(): TomatoError {
  return new TomatoError("MAINTENANCE", "Credential vault unavailable", {
    retryable: false,
  });
}

export function vaultConfigured(env: Env) {
  return !!env.CREDENTIAL_ENC_KEY;
}

export class CredentialVault {
  private keyPromise: Promise<CryptoKey> | null = null;

  constructor(private readonly secretBase64: string | undefined) {
    if (!secretBase64 || typeof secretBase64 !== "string") throw vaultFail();
    let raw: Uint8Array;
    try {
      const bin = atob(secretBase64.trim());
      raw = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    } catch {
      throw vaultFail();
    }
    if (raw.byteLength !== 32) throw vaultFail();
    this.keyBytes = raw;
  }

  private keyBytes: Uint8Array;

  private key(): Promise<CryptoKey> {
    if (!this.keyPromise) {
      this.keyPromise = crypto.subtle
        .importKey(
          "raw",
          this.keyBytes as Uint8Array<ArrayBuffer>,
          "HKDF",
          false,
          ["deriveKey"],
        )
        .then((base) =>
          crypto.subtle.deriveKey(
            {
              name: "HKDF",
              hash: "SHA-256",
              salt: encoder.encode("mcp-hub-tomato-credential-v1"),
              info: encoder.encode("aes-256-gcm-v1"),
            },
            base,
            { name: "AES-GCM", length: 256 },
            false,
            ["encrypt", "decrypt"],
          ),
        )
        .catch(() => {
          throw vaultFail();
        });
    }
    return this.keyPromise;
  }

  async encryptText(plain: string, aad: string): Promise<string> {
    try {
      const key = await this.key();
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt(
        {
          name: "AES-GCM",
          iv: iv as Uint8Array<ArrayBuffer>,
          additionalData: encoder.encode(aad),
          tagLength: 128,
        },
        key,
        encoder.encode(plain),
      );
      return `v1.${toB64u(iv)}.${toB64u(new Uint8Array(ct))}`;
    } catch {
      throw vaultFail();
    }
  }

  async decryptText(cipher: string, aad: string): Promise<string> {
    try {
      if (!cipher.startsWith("v1.")) throw vaultFail();
      const parts = cipher.split(".");
      if (parts.length !== 3 || parts[0] !== "v1" || !parts[1] || !parts[2])
        throw vaultFail();
      const iv = fromB64u(parts[1]);
      const ct = fromB64u(parts[2]);
      if (iv.byteLength !== 12 || ct.byteLength < 17) throw vaultFail();
      const key = await this.key();
      const pt = await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: iv as Uint8Array<ArrayBuffer>,
          additionalData: encoder.encode(aad),
          tagLength: 128,
        },
        key,
        ct as Uint8Array<ArrayBuffer>,
      );
      return decoder.decode(pt);
    } catch {
      throw vaultFail();
    }
  }

  async encryptJson(value: unknown, aad: string): Promise<string> {
    return this.encryptText(JSON.stringify(value), aad);
  }

  async decryptJson<T>(cipher: string, aad: string): Promise<T> {
    try {
      return JSON.parse(await this.decryptText(cipher, aad)) as T;
    } catch (e) {
      if (e instanceof TomatoError) throw e;
      throw vaultFail();
    }
  }
}
