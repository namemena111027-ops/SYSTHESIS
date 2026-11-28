import type { MemoryDTO, MemoryType } from "@synthesis/schemas";
import type { Db } from "../db/index.js";
import { newId } from "../lib/util.js";
import { bm25, tokenSet } from "../core/text.js";
import { detectSensitive } from "../core/privacy.js";
import { Embedder, toPgVector } from "./embeddings.js";

interface MemoryRow {
  id: string;
  type: MemoryType;
  content: string;
  scope: "global" | "project";
  project_id: string | null;
  sensitivity: "normal" | "sensitive";
  consent: MemoryDTO["consent"];
  allow_external: boolean;
  source: string;
  source_conversation_id: string | null;
  expires_at: Date | null;
  created_at: Date;
  updated_at: Date;
  last_used_at: Date | null;
  use_count: number;
}

const toDTO = (r: MemoryRow): MemoryDTO => ({
  id: r.id,
  type: r.type,
  content: r.content,
  scope: r.scope,
  projectId: r.project_id,
  sensitivity: r.sensitivity,
  consent: r.consent,
  allowExternal: r.allow_external,
  source: r.source,
  sourceConversationId: r.source_conversation_id,
  expiresAt: r.expires_at?.toISOString() ?? null,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
  lastUsedAt: r.last_used_at?.toISOString() ?? null,
  useCount: r.use_count,
});

/**
 * SYNTHESIS Memory — provider-independent long-term memory.
 * Retrieval is hybrid (BM25 over CJK bigrams + local-embedding cosine similarity,
 * merged with reciprocal-rank fusion), scoped (global vs project) and filtered by
 * consent, expiry and data policy (sensitive memories only go to local models).
 */
export class MemoryService {
  constructor(
    private db: Db,
    private embedder: Embedder,
  ) {}

  guessType(content: string): MemoryType {
    if (/喜歡|喜欢|偏好|不喜歡|討厭|prefer|like|dislike|請用|always|never|習慣/i.test(content)) return "preference";
    if (/步驟|流程|每次|workflow|process|when i ask/i.test(content)) return "procedural";
    return "semantic";
  }

  async create(
    userId: string,
    input: { content: string; type?: MemoryType; projectId?: string | null; source: string; consent: MemoryDTO["consent"]; conversationId?: string | null; messageId?: string | null; allowExternal?: boolean; expiresAt?: string | null },
  ): Promise<MemoryDTO> {
    const content = input.content.trim().slice(0, 2000);
    const sensitive = detectSensitive(content).some((f) => f.severity === "high");
    const [vec] = (await this.embedder.embed([content], "passage")) ?? [null];
    const id = newId("mem");
    // Possible conflicts: same-type memories with high lexical overlap (flagged, not auto-deleted).
    const existing = await this.list(userId, { projectId: input.projectId ?? null });
    const scores = bm25(content, existing.map((m) => ({ id: m.id, text: m.content })));
    const conflicts = [...scores.entries()].filter(([, s]) => s > 4).map(([mid]) => mid).slice(0, 5);
    const r = await this.db.query<MemoryRow>(
      `INSERT INTO memories (id, user_id, project_id, type, content, scope, sensitivity, consent, allow_external, source,
         source_conversation_id, source_message_id, tokens, embedding, expires_at, conflicts_with)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
      [
        id,
        userId,
        input.projectId ?? null,
        input.type ?? this.guessType(content),
        content,
        input.projectId ? "project" : "global",
        sensitive ? "sensitive" : "normal",
        input.consent,
        sensitive ? false : (input.allowExternal ?? true),
        input.source,
        input.conversationId ?? null,
        input.messageId ?? null,
        tokenSet(content, 200),
        toPgVector(vec),
        input.expiresAt ?? null,
        conflicts,
      ],
    );
    return toDTO(r.rows[0]!);
  }

  async list(userId: string, opts: { projectId?: string | null; includeExpired?: boolean } = {}): Promise<MemoryDTO[]> {
    const r = await this.db.query<MemoryRow>(
      `SELECT * FROM memories WHERE user_id=$1 AND deleted_at IS NULL
         AND ($2::text IS NULL OR project_id IS NULL OR project_id=$2)
         AND ($3 OR expires_at IS NULL OR expires_at > now())
       ORDER BY updated_at DESC LIMIT 1000`,
      [userId, opts.projectId ?? null, opts.includeExpired ?? false],
    );
    return r.rows.map(toDTO);
  }

  async update(userId: string, id: string, patch: Partial<Pick<MemoryDTO, "content" | "type" | "allowExternal" | "expiresAt">>): Promise<MemoryDTO | null> {
    const cur = await this.db.query<MemoryRow>(`SELECT * FROM memories WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL`, [id, userId]);
    if (!cur.rows[0]) return null;
    const content = patch.content?.trim().slice(0, 2000) ?? cur.rows[0].content;
    const vec = patch.content ? ((await this.embedder.embed([content], "passage")) ?? [null])[0] : undefined;
    const sensitive = detectSensitive(content).some((f) => f.severity === "high");
    const r = await this.db.query<MemoryRow>(
      `UPDATE memories SET content=$3, type=$4, allow_external=$5, expires_at=$6, tokens=$7,
         embedding=COALESCE($8::vector, embedding), sensitivity=$9, consent=CASE WHEN consent='suggested' THEN 'confirmed' ELSE consent END, updated_at=now()
       WHERE id=$1 AND user_id=$2 RETURNING *`,
      [
        id,
        userId,
        content,
        patch.type ?? cur.rows[0].type,
        sensitive ? false : (patch.allowExternal ?? cur.rows[0].allow_external),
        patch.expiresAt === undefined ? cur.rows[0].expires_at : patch.expiresAt,
        tokenSet(content, 200),
        vec === undefined ? null : toPgVector(vec),
        sensitive ? "sensitive" : "normal",
      ],
    );
    return r.rows[0] ? toDTO(r.rows[0]) : null;
  }

  /** Hard delete: the content and its embedding are removed, not just hidden. */
  async remove(userId: string, id: string): Promise<boolean> {
    const r = await this.db.query(`DELETE FROM memories WHERE id=$1 AND user_id=$2 RETURNING id`, [id, userId]);
    return r.rows.length > 0;
  }

  async removeAll(userId: string): Promise<number> {
    const r = await this.db.query(`DELETE FROM memories WHERE user_id=$1 RETURNING id`, [userId]);
    return r.rows.length;
  }

  /**
   * Retrieve memories relevant to `query`. Only memories with explicit/confirmed consent
   * are used. `externalTarget` = the model is a cloud provider → sensitive memories and
   * memories marked "local only" are excluded.
   */
  async retrieve(userId: string, query: string, opts: { projectId?: string | null; k?: number; externalTarget: boolean; minScore?: number }): Promise<MemoryDTO[]> {
    const k = opts.k ?? 5;
    const all = (await this.list(userId, { projectId: opts.projectId ?? null })).filter(
      (m) => m.consent !== "suggested" && (!opts.externalTarget || (m.allowExternal && m.sensitivity === "normal")),
    );
    if (!all.length) return [];
    const lex = bm25(query, all.map((m) => ({ id: m.id, text: m.content })));
    const lexRank = [...lex.entries()].filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1]).map(([id]) => id);
    let vecRank: string[] = [];
    let vecScore = new Map<string, number>();
    const [qv] = (await this.embedder.embed([query], "query")) ?? [null];
    if (qv) {
      const r = await this.db.query<{ id: string; sim: number }>(
        `SELECT id, 1 - (embedding <=> $2::vector) AS sim FROM memories
         WHERE user_id=$1 AND deleted_at IS NULL AND embedding IS NOT NULL AND id = ANY($3) ORDER BY embedding <=> $2::vector LIMIT 20`,
        [userId, toPgVector(qv), all.map((m) => m.id)],
      );
      vecScore = new Map(r.rows.map((x) => [x.id, Number(x.sim)]));
      vecRank = r.rows.filter((x) => Number(x.sim) >= (opts.minScore ?? 0.82)).map((x) => x.id);
    }
    // Reciprocal-rank fusion of the lexical and semantic rankings.
    const rrf = new Map<string, number>();
    lexRank.forEach((id, i) => rrf.set(id, (rrf.get(id) ?? 0) + 1 / (60 + i)));
    vecRank.forEach((id, i) => rrf.set(id, (rrf.get(id) ?? 0) + 1 / (60 + i)));
    // Preferences are always somewhat relevant to how to answer; include the strongest few.
    const ids = [...rrf.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
    for (const m of all) if (m.type === "preference" && !ids.includes(m.id) && ids.length < k && (vecScore.get(m.id) ?? 0) >= 0.78) ids.push(m.id);
    const picked = ids.slice(0, k).map((id) => all.find((m) => m.id === id)!).filter(Boolean);
    if (picked.length) {
      await this.db.query(`UPDATE memories SET use_count = use_count + 1, last_used_at = now() WHERE id = ANY($1)`, [picked.map((m) => m.id)]);
    }
    return picked;
  }
}
