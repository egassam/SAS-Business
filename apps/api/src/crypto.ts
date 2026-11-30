import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";

/**
 * Field-level encryption (HIPAA 164.312(a)(2)(iv), 164.312(e)(2)(ii)).
 * AES-256-GCM with a random 96-bit IV; output "v1.<iv>.<tag>.<ciphertext>".
 * Separate subkeys are derived for encryption and for lookup hashes.
 * In production the root key is a data key issued by AWS KMS.
 */
export class FieldCrypto {
  private readonly encKey: Buffer;
  private readonly lookupKey: Buffer;
  private readonly archiveKey: Buffer;

  constructor(rootKeyBase64: string) {
    const root = Buffer.from(rootKeyBase64, "base64");
    if (root.length !== 32) throw new Error("root key must be 32 bytes");
    this.encKey = Buffer.from(hkdfSync("sha256", root, Buffer.alloc(0), "sas-business field-encryption v1", 32));
    this.lookupKey = Buffer.from(hkdfSync("sha256", root, Buffer.alloc(0), "sas-business lookup-hash v1", 32));
    this.archiveKey = Buffer.from(hkdfSync("sha256", root, Buffer.alloc(0), "sas-business archive-file v1", 32));
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.encKey, iv);
    const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
  }

  decrypt(payload: string): string {
    const [version, iv, tag, ct] = payload.split(".");
    if (version !== "v1" || !iv || !tag || ct === undefined) throw new Error("unrecognized ciphertext");
    const decipher = createDecipheriv("aes-256-gcm", this.encKey, Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
  }

  /** Encrypts a whole file (activity log archives): "SASARC1" + IV + tag + ciphertext, AES-256-GCM. */
  sealFile(data: Buffer): Buffer {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.archiveKey, iv);
    const ct = Buffer.concat([cipher.update(data), cipher.final()]);
    return Buffer.concat([ARCHIVE_MAGIC, iv, cipher.getAuthTag(), ct]);
  }

  /** Decrypts a file made by sealFile; throws if it was changed or the key is wrong. */
  openFile(sealed: Buffer): Buffer {
    if (sealed.length < ARCHIVE_MAGIC.length + 28 || !sealed.subarray(0, ARCHIVE_MAGIC.length).equals(ARCHIVE_MAGIC)) throw new Error("not an archive file");
    const at = ARCHIVE_MAGIC.length;
    const decipher = createDecipheriv("aes-256-gcm", this.archiveKey, sealed.subarray(at, at + 12));
    decipher.setAuthTag(sealed.subarray(at + 12, at + 28));
    return Buffer.concat([decipher.update(sealed.subarray(at + 28)), decipher.final()]);
  }

  /** Deterministic keyed hash for exact-match lookups (e.g. email at login). */
  lookup(value: string): string {
    return createHmac("sha256", this.lookupKey).update(value.trim().toLowerCase()).digest("base64url");
  }
}

const ARCHIVE_MAGIC = Buffer.from("SASARC1\0", "latin1");

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}
