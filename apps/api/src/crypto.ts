import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";

/** The keys derived from one root data key. */
interface KeySet {
  /** Names the key in what it encrypts (8 base64url characters, from the key itself; not secret). */
  id: string;
  rawId: Buffer;
  enc: Buffer;
  lookup: Buffer;
  archive: Buffer;
}

function keySet(rootKeyBase64: string): KeySet {
  const root = Buffer.from(rootKeyBase64, "base64");
  if (root.length !== 32) throw new Error("root key must be 32 bytes");
  const derive = (info: string) => Buffer.from(hkdfSync("sha256", root, Buffer.alloc(0), info, 32));
  const rawId = derive("sas-business key-id v1").subarray(0, 6);
  return {
    id: rawId.toString("base64url"),
    rawId,
    enc: derive("sas-business field-encryption v1"),
    lookup: derive("sas-business lookup-hash v1"),
    archive: derive("sas-business archive-file v1"),
  };
}

/**
 * Field-level encryption (HIPAA 164.312(a)(2)(iv), 164.312(e)(2)(ii)).
 * AES-256-GCM with a random 96-bit IV; output "v2.<key id>.<iv>.<tag>.<ciphertext>"
 * (older values "v1.<iv>.<tag>.<ciphertext>" carry no key id). Separate subkeys are
 * derived for encryption, lookup hashes and files. In production the root key is a
 * data key kept in AWS Secrets Manager.
 *
 * Changing the data key (rekey.ts): the new key encrypts; the earlier keys
 * (DATA_KEY_PREVIOUS) still read what they encrypted, until the rekey job has
 * encrypted everything again with the new key. Keep earlier keys for old backups and
 * activity log archives made with them.
 */
export class FieldCrypto {
  private readonly current: KeySet;
  private readonly keys: KeySet[];

  constructor(rootKeyBase64: string, previousKeysBase64: readonly string[] = []) {
    this.current = keySet(rootKeyBase64);
    const prev = previousKeysBase64.map(keySet).filter((k) => k.id !== this.current.id);
    this.keys = [this.current, ...prev.filter((k, i) => prev.findIndex((x) => x.id === k.id) === i)];
  }

  /** The current key's id (it starts every value it encrypts: "v2.<id>."). */
  get keyId(): string {
    return this.current.id;
  }

  /** Whether earlier keys are loaded (a key change may still be under way). */
  get hasPreviousKeys(): boolean {
    return this.keys.length > 1;
  }

  /** The start of every value encrypted with the current key. */
  get currentPrefix(): string {
    return `v2.${this.current.id}.`;
  }

  /** The start of every file sealed with the current key. */
  get currentFilePrefix(): Buffer {
    return Buffer.concat([ARCHIVE_MAGIC_V2, this.current.rawId]);
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.current.enc, iv);
    const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return ["v2", this.current.id, iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
  }

  decrypt(payload: string): string {
    const parts = payload.split(".");
    if (parts[0] === "v2" && parts.length === 5) {
      const key = this.keys.find((k) => k.id === parts[1]);
      if (!key) throw new Error("encrypted with a data key that isn't loaded");
      return open(key.enc, parts[2]!, parts[3]!, parts[4]!);
    }
    if (parts[0] === "v1" && parts.length === 4) {
      // No key id: try each key (GCM's tag tells the right one).
      let last: unknown;
      for (const k of this.keys) {
        try {
          return open(k.enc, parts[1]!, parts[2]!, parts[3]!);
        } catch (err) {
          last = err;
        }
      }
      throw last;
    }
    throw new Error("unrecognized ciphertext");
  }

  /** Whether a value is encrypted with the current key. */
  isCurrent(payload: string): boolean {
    return payload.startsWith(this.currentPrefix);
  }

  /** Encrypts a whole file (receipts, activity log archives): "SASARC2" + key id + IV + tag + ciphertext, AES-256-GCM. */
  sealFile(data: Buffer): Buffer {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.current.archive, iv);
    const ct = Buffer.concat([cipher.update(data), cipher.final()]);
    return Buffer.concat([ARCHIVE_MAGIC_V2, this.current.rawId, iv, cipher.getAuthTag(), ct]);
  }

  /** Decrypts a file made by sealFile; throws if it was changed or its key isn't loaded. */
  openFile(sealed: Buffer): Buffer {
    const m = ARCHIVE_MAGIC_V2.length;
    if (sealed.length >= m + 6 + 28 && sealed.subarray(0, m).equals(ARCHIVE_MAGIC_V2)) {
      const id = sealed.subarray(m, m + 6);
      const key = this.keys.find((k) => k.rawId.equals(id));
      if (!key) throw new Error("sealed with a data key that isn't loaded");
      return openFileWith(key.archive, sealed.subarray(m + 6));
    }
    if (sealed.length >= m + 28 && sealed.subarray(0, m).equals(ARCHIVE_MAGIC_V1)) {
      let last: unknown;
      for (const k of this.keys) {
        try {
          return openFileWith(k.archive, sealed.subarray(m));
        } catch (err) {
          last = err;
        }
      }
      throw last;
    }
    throw new Error("not an archive file");
  }

  /** Whether a sealed file uses the current key. */
  isCurrentFile(sealed: Buffer): boolean {
    const p = this.currentFilePrefix;
    return sealed.length >= p.length && sealed.subarray(0, p.length).equals(p);
  }

  /** Deterministic keyed hash for exact-match lookups (e.g. email at login), with the current key: for storing. */
  lookup(value: string): string {
    return lookupWith(this.current.lookup, value);
  }

  /**
   * The value's lookup hash under every loaded key, current first: for finding a row
   * (`= ANY($1)`), so it is found even before the rekey job has redone its hash.
   */
  lookups(value: string): string[] {
    return this.keys.map((k) => lookupWith(k.lookup, value));
  }
}

function open(key: Buffer, iv: string, tag: string, ct: string): string {
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
}

/** iv (12) + tag (16) + ciphertext. */
function openFileWith(key: Buffer, rest: Buffer): Buffer {
  const decipher = createDecipheriv("aes-256-gcm", key, rest.subarray(0, 12));
  decipher.setAuthTag(rest.subarray(12, 28));
  return Buffer.concat([decipher.update(rest.subarray(28)), decipher.final()]);
}

function lookupWith(key: Buffer, value: string): string {
  return createHmac("sha256", key).update(value.trim().toLowerCase()).digest("base64url");
}

const ARCHIVE_MAGIC_V1 = Buffer.from("SASARC1\0", "latin1");
const ARCHIVE_MAGIC_V2 = Buffer.from("SASARC2\0", "latin1");

/** The app's FieldCrypto from its settings: DATA_KEY, and DATA_KEY_PREVIOUS while a key change is under way. */
export function cryptoFromConfig(config: { DATA_KEY: string; DATA_KEY_PREVIOUS: string[] }): FieldCrypto {
  return new FieldCrypto(config.DATA_KEY, config.DATA_KEY_PREVIOUS);
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}
