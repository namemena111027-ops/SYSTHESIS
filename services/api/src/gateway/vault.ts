import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { Db } from "../db/index.js";
import { newId } from "../lib/util.js";

/**
 * BYOK credential vault. Keys are encrypted with AES-256-GCM under the server master
 * key; the additional authenticated data binds each ciphertext to its user and
 * provider so a row copied to another account fails to decrypt. Plaintext keys are
 * never returned by the API, never logged and never sent to the browser — only the
 * last four characters are shown.
 */
export class CredentialVault {
  constructor(
    private db: Db,
    private masterKey: Buffer,
  ) {}

  private aad(userId: string, providerId: string) {
    return Buffer.from(`synthesis:v1:${userId}:${providerId}`);
  }

  async put(userId: string, providerId: string, secret: string, baseUrl: string | null): Promise<void> {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.masterKey, iv);
    cipher.setAAD(this.aad(userId, providerId));
    const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    const last4 = secret.length >= 8 ? secret.slice(-4) : "••••";
    await this.db.query(
      `INSERT INTO credentials (id, user_id, provider_id, ciphertext, iv, auth_tag, last4, base_url)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (user_id, provider_id) DO UPDATE SET ciphertext=$4, iv=$5, auth_tag=$6, last4=$7, base_url=$8,
         updated_at=now(), last_tested_at=NULL, last_test_ok=NULL, last_test_message=NULL`,
      [newId("cred"), userId, providerId, ciphertext, iv, tag, last4, baseUrl],
    );
  }

  /** Update only the base URL (for providers that need no secret, e.g. a local endpoint). */
  async setBaseUrl(userId: string, providerId: string, baseUrl: string | null): Promise<void> {
    const existing = await this.meta(userId, providerId);
    if (existing) {
      await this.db.query(`UPDATE credentials SET base_url=$3, updated_at=now() WHERE user_id=$1 AND provider_id=$2`, [userId, providerId, baseUrl]);
    } else {
      await this.put(userId, providerId, "", baseUrl);
    }
  }

  async get(userId: string, providerId: string): Promise<{ secret: string; baseUrl: string | null } | null> {
    const r = await this.db.query<{ ciphertext: Uint8Array; iv: Uint8Array; auth_tag: Uint8Array; base_url: string | null }>(
      `SELECT ciphertext, iv, auth_tag, base_url FROM credentials WHERE user_id=$1 AND provider_id=$2`,
      [userId, providerId],
    );
    const row = r.rows[0];
    if (!row) return null;
    const decipher = createDecipheriv("aes-256-gcm", this.masterKey, Buffer.from(row.iv));
    decipher.setAAD(this.aad(userId, providerId));
    decipher.setAuthTag(Buffer.from(row.auth_tag));
    const secret = Buffer.concat([decipher.update(Buffer.from(row.ciphertext)), decipher.final()]).toString("utf8");
    return { secret, baseUrl: row.base_url };
  }

  async meta(userId: string, providerId: string) {
    const r = await this.db.query<{
      last4: string;
      base_url: string | null;
      last_tested_at: Date | null;
      last_test_ok: boolean | null;
      last_test_message: string | null;
      has_secret: boolean;
    }>(
      `SELECT last4, base_url, last_tested_at, last_test_ok, last_test_message, octet_length(ciphertext) > 0 AS has_secret
       FROM credentials WHERE user_id=$1 AND provider_id=$2`,
      [userId, providerId],
    );
    return r.rows[0] ?? null;
  }

  async recordTest(userId: string, providerId: string, ok: boolean, message: string) {
    await this.db.query(
      `UPDATE credentials SET last_tested_at=now(), last_test_ok=$3, last_test_message=$4 WHERE user_id=$1 AND provider_id=$2`,
      [userId, providerId, ok, message.slice(0, 500)],
    );
  }

  async remove(userId: string, providerId: string) {
    await this.db.query(`DELETE FROM credentials WHERE user_id=$1 AND provider_id=$2`, [userId, providerId]);
  }
}
