import type { ContentPart, ConversationDetail, ConversationSummary, MessageDTO, ModeId, RunRecord } from "@synthesis/schemas";
import type { Db } from "../db/index.js";
import { HttpError, newId } from "../lib/util.js";

interface ConvRow {
  id: string;
  title: string;
  mode: ModeId;
  pinned: boolean;
  archived: boolean;
  temporary: boolean;
  project_id: string | null;
  active_leaf_id: string | null;
  updated_at: Date;
  created_at: Date;
}
interface MsgRow {
  id: string;
  parent_id: string | null;
  role: "user" | "assistant";
  content: ContentPart[];
  mode: ModeId | null;
  status: MessageDTO["status"];
  run: RunRecord | null;
  created_at: Date;
}

const summary = (r: ConvRow): ConversationSummary => ({
  id: r.id,
  title: r.title,
  mode: r.mode,
  pinned: r.pinned,
  archived: r.archived,
  temporary: r.temporary,
  projectId: r.project_id,
  updatedAt: r.updated_at.toISOString(),
  createdAt: r.created_at.toISOString(),
});

/** Strip bulky data (image bytes, extracted text) before persisting message content. */
export function storableContent(parts: ContentPart[]): ContentPart[] {
  return parts.map((p) => (p.type === "image" ? { ...p, data: "" } : p.type === "file" ? { ...p, text: undefined } : p));
}

export class ConversationStore {
  constructor(private db: Db) {}

  async create(userId: string, o: { mode: ModeId; projectId?: string | null; temporary?: boolean; title?: string }): Promise<ConversationSummary> {
    const r = await this.db.query<ConvRow>(
      `INSERT INTO conversations (id, user_id, project_id, mode, temporary, title) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [newId("conv"), userId, o.projectId ?? null, o.mode, o.temporary ?? false, o.title ?? "新對話"],
    );
    return summary(r.rows[0]!);
  }

  async list(userId: string, o: { archived?: boolean; q?: string; projectId?: string } = {}): Promise<ConversationSummary[]> {
    const r = await this.db.query<ConvRow>(
      `SELECT c.* FROM conversations c WHERE c.user_id=$1 AND c.archived=$2 AND c.temporary=false
         AND ($3::text IS NULL OR c.project_id=$3)
         AND ($4::text IS NULL OR c.title ILIKE '%'||$4||'%' OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id=c.id AND m.search_text ILIKE '%'||$4||'%'))
       ORDER BY c.pinned DESC, c.updated_at DESC LIMIT 200`,
      [userId, o.archived ?? false, o.projectId ?? null, o.q?.trim() || null],
    );
    return r.rows.map(summary);
  }

  async owned(userId: string, id: string): Promise<ConvRow> {
    const r = await this.db.query<ConvRow>(`SELECT * FROM conversations WHERE id=$1 AND user_id=$2`, [id, userId]);
    if (!r.rows[0]) throw new HttpError(404, "找不到對話");
    return r.rows[0];
  }

  async messageRows(conversationId: string): Promise<MsgRow[]> {
    return (await this.db.query<MsgRow>(`SELECT id, parent_id, role, content, mode, status, run, created_at FROM messages WHERE conversation_id=$1 ORDER BY created_at, id`, [conversationId])).rows;
  }

  /** The path from the root to `leafId` (inclusive). */
  pathTo(rows: MsgRow[], leafId: string | null): MsgRow[] {
    if (!leafId) return [];
    const byId = new Map(rows.map((r) => [r.id, r]));
    const path: MsgRow[] = [];
    let cur = byId.get(leafId);
    while (cur) {
      path.unshift(cur);
      cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
    }
    return path;
  }

  /** Follow the newest child from `fromId` down to a leaf. */
  deepestLeaf(rows: MsgRow[], fromId: string): string {
    let id = fromId;
    for (;;) {
      const kids = rows.filter((r) => r.parent_id === id);
      if (!kids.length) return id;
      id = kids[kids.length - 1]!.id;
    }
  }

  async detail(userId: string, id: string): Promise<ConversationDetail> {
    const c = await this.owned(userId, id);
    const rows = await this.messageRows(id);
    const path = this.pathTo(rows, c.active_leaf_id);
    return {
      ...summary(c),
      activeLeafId: c.active_leaf_id,
      messages: path.map((m) => ({
        id: m.id,
        parentId: m.parent_id,
        role: m.role,
        content: m.content,
        mode: m.mode,
        status: m.status,
        run: m.run,
        createdAt: m.created_at.toISOString(),
        siblingIds: rows.filter((r) => r.parent_id === m.parent_id).map((r) => r.id),
      })),
    };
  }

  async addMessage(conversationId: string, m: { parentId: string | null; role: "user" | "assistant"; content: ContentPart[]; mode: ModeId | null; status?: MessageDTO["status"]; run?: RunRecord | null }): Promise<string> {
    const id = newId("msg");
    const text = m.content.map((p) => (p.type === "text" ? p.text : p.type === "file" ? p.name : "")).join(" ").slice(0, 20_000);
    await this.db.query(
      `INSERT INTO messages (id, conversation_id, parent_id, role, content, mode, status, run, search_text) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id, conversationId, m.parentId, m.role, JSON.stringify(storableContent(m.content)), m.mode, m.status ?? "complete", m.run ? JSON.stringify(m.run) : null, text],
    );
    await this.db.query(`UPDATE conversations SET active_leaf_id=$2, updated_at=now() WHERE id=$1`, [conversationId, id]);
    return id;
  }

  async finishMessage(id: string, content: ContentPart[], status: MessageDTO["status"], run: RunRecord) {
    const text = content.map((p) => (p.type === "text" ? p.text : "")).join(" ").slice(0, 20_000);
    await this.db.query(`UPDATE messages SET content=$2, status=$3, run=$4, search_text=$5 WHERE id=$1`, [id, JSON.stringify(storableContent(content)), status, JSON.stringify(run), text]);
  }

  async setActiveLeaf(userId: string, conversationId: string, messageId: string) {
    await this.owned(userId, conversationId);
    const rows = await this.messageRows(conversationId);
    if (!rows.some((r) => r.id === messageId)) throw new HttpError(404, "找不到訊息");
    const leaf = this.deepestLeaf(rows, messageId);
    await this.db.query(`UPDATE conversations SET active_leaf_id=$2 WHERE id=$1`, [conversationId, leaf]);
    return leaf;
  }

  async update(userId: string, id: string, patch: { title?: string; pinned?: boolean; archived?: boolean; mode?: ModeId; projectId?: string | null }) {
    await this.owned(userId, id);
    await this.db.query(
      `UPDATE conversations SET title=COALESCE($3,title), pinned=COALESCE($4,pinned), archived=COALESCE($5,archived), mode=COALESCE($6,mode),
         project_id=CASE WHEN $7::boolean THEN $8 ELSE project_id END, updated_at=now() WHERE id=$1 AND user_id=$2`,
      [id, userId, patch.title?.slice(0, 120) ?? null, patch.pinned ?? null, patch.archived ?? null, patch.mode ?? null, patch.projectId !== undefined, patch.projectId ?? null],
    );
  }

  async remove(userId: string, id: string) {
    await this.owned(userId, id);
    await this.db.query(`DELETE FROM conversations WHERE id=$1 AND user_id=$2`, [id, userId]);
  }
}

export function titleFrom(text: string): string {
  const line = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#>*_`]/g, "")
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean) ?? "新對話";
  return [...line].slice(0, 28).join("") + ([...line].length > 28 ? "…" : "");
}
