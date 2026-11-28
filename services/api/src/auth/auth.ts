import { randomBytes, scrypt as _scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Db } from "../db/index.js";
import { HttpError, newId, sha256Hex } from "../lib/util.js";

const scrypt = promisify(_scrypt) as (pw: string, salt: Buffer, keylen: number, opts: { N: number; r: number; p: number; maxmem: number }) => Promise<Buffer>;
const PARAMS = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const SESSION_COOKIE = "synthesis_session";
export const SESSION_TTL_DAYS = 30;

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(pw.normalize("NFKC"), salt, 64, PARAMS);
  return `scrypt$${PARAMS.N}$${PARAMS.r}$${PARAMS.p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, N, r, p, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const key = await scrypt(pw.normalize("NFKC"), Buffer.from(salt, "base64"), expected.length, { N: Number(N), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

export interface SessionUser {
  id: string;
  email: string;
  displayName: string;
}

export class AuthService {
  constructor(private db: Db) {}

  async register(email: string, password: string, displayName: string): Promise<SessionUser> {
    const e = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new HttpError(400, "電子郵件格式不正確");
    if (password.length < 10) throw new HttpError(400, "密碼至少需要 10 個字元");
    const exists = await this.db.query(`SELECT 1 FROM users WHERE email=$1`, [e]);
    if (exists.rows.length) throw new HttpError(409, "此電子郵件已註冊");
    const id = newId("usr");
    await this.db.query(`INSERT INTO users (id, email, password_hash, display_name) VALUES ($1,$2,$3,$4)`, [id, e, await hashPassword(password), displayName.trim().slice(0, 60) || e.split("@")[0]!]);
    return { id, email: e, displayName: displayName.trim() || e.split("@")[0]! };
  }

  async login(email: string, password: string): Promise<SessionUser> {
    const r = await this.db.query<{ id: string; email: string; password_hash: string; display_name: string }>(`SELECT * FROM users WHERE email=$1`, [email.trim().toLowerCase()]);
    const u = r.rows[0];
    // Always run a hash to avoid a timing oracle on unknown emails.
    const ok = await verifyPassword(password, u?.password_hash ?? "scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAA");
    if (!u || !ok) throw new HttpError(401, "電子郵件或密碼錯誤");
    return { id: u.id, email: u.email, displayName: u.display_name };
  }

  async createSession(userId: string, meta: { ua?: string; ip?: string }): Promise<string> {
    const token = randomBytes(32).toString("base64url");
    await this.db.query(`INSERT INTO sessions (id, user_id, expires_at, user_agent, ip) VALUES ($1,$2, now() + ($3 || ' days')::interval, $4, $5)`, [
      sha256Hex(token),
      userId,
      String(SESSION_TTL_DAYS),
      meta.ua?.slice(0, 300) ?? null,
      meta.ip ?? null,
    ]);
    return token;
  }

  async userForToken(token: string | undefined): Promise<SessionUser | null> {
    if (!token) return null;
    const r = await this.db.query<{ id: string; email: string; display_name: string }>(
      `SELECT u.id, u.email, u.display_name FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=$1 AND s.expires_at > now()`,
      [sha256Hex(token)],
    );
    const u = r.rows[0];
    return u ? { id: u.id, email: u.email, displayName: u.display_name } : null;
  }

  async destroySession(token: string | undefined) {
    if (token) await this.db.query(`DELETE FROM sessions WHERE id=$1`, [sha256Hex(token)]);
  }

  async audit(userId: string | null, action: string, target: string | null, details: Record<string, unknown>, ip?: string) {
    await this.db.query(`INSERT INTO audit_logs (user_id, action, target, details, ip) VALUES ($1,$2,$3,$4,$5)`, [userId, action, target, JSON.stringify(details), ip ?? null]);
  }
}
