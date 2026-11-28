import { mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import type { AttachmentDTO, Citation } from "@synthesis/schemas";
import type { Db } from "../db/index.js";
import { newId, sha256Hex, truncate } from "../lib/util.js";
import { bm25, chunkText, tokenSet } from "../core/text.js";
import { Embedder, toPgVector } from "../memory/embeddings.js";

export type FileKind = AttachmentDTO["kind"];

export interface FileRow {
  id: string;
  user_id: string;
  project_id: string | null;
  conversation_id: string | null;
  name: string;
  media_type: string;
  size_bytes: string | number;
  sha256: string;
  storage_path: string;
  kind: FileKind;
  extracted_text: string | null;
  meta: Record<string, unknown>;
  created_at: Date;
}

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|xml|html?|css|js|jsx|ts|tsx|py|java|go|rs|c|cc|cpp|h|hpp|cs|rb|php|swift|kt|sql|yaml|yml|toml|ini|sh|log|tex)$/i;

export function kindOf(name: string, mediaType: string): FileKind {
  if (mediaType.startsWith("image/")) return "image";
  if (mediaType.startsWith("video/")) return "video";
  if (mediaType.startsWith("audio/")) return "audio";
  if (mediaType === "application/pdf" || mediaType.includes("wordprocessingml") || mediaType.startsWith("text/") || mediaType.includes("json") || TEXT_EXT.test(name)) return "document";
  return "other";
}

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const ALLOWED_IMAGE = /^image\/(png|jpeg|gif|webp)$/;

async function extract(buf: Buffer, name: string, mediaType: string): Promise<{ text: string | null; pages: string[] | null; error?: string }> {
  try {
    if (mediaType === "application/pdf" || /\.pdf$/i.test(name)) {
      const { extractText, getDocumentProxy } = await import("unpdf");
      const pdf = await getDocumentProxy(new Uint8Array(buf));
      const { text } = await extractText(pdf, { mergePages: false });
      const pages = (Array.isArray(text) ? text : [text]).map((p) => String(p));
      return { text: pages.join("\n\n"), pages };
    }
    if (mediaType.includes("wordprocessingml") || /\.docx$/i.test(name)) {
      const mammoth = await import("mammoth");
      const r = await mammoth.extractRawText({ buffer: buf });
      return { text: r.value, pages: null };
    }
    if (mediaType.startsWith("text/") || mediaType.includes("json") || TEXT_EXT.test(name)) {
      return { text: buf.toString("utf8").replace(/\u0000/g, ""), pages: null };
    }
  } catch (e) {
    return { text: null, pages: null, error: (e as Error).message };
  }
  return { text: null, pages: null };
}

export class FileService {
  constructor(
    private db: Db,
    private embedder: Embedder,
    private dataDir: string,
  ) {}

  toDTO(r: FileRow & { chunks?: string | number }): AttachmentDTO {
    return {
      id: r.id,
      name: r.name,
      mediaType: r.media_type,
      size: Number(r.size_bytes),
      kind: r.kind,
      extractedChars: r.extracted_text?.length ?? 0,
      indexedChunks: Number(r.chunks ?? 0),
      projectId: r.project_id,
      createdAt: r.created_at.toISOString(),
    };
  }

  async ingest(userId: string, f: { name: string; mediaType: string; data: Buffer; projectId?: string | null; conversationId?: string | null }): Promise<AttachmentDTO> {
    if (f.data.length > MAX_UPLOAD_BYTES) throw Object.assign(new Error("檔案超過 50 MB 上限"), { statusCode: 413 });
    const name = path.basename(f.name).slice(0, 200) || "file";
    const kind = kindOf(name, f.mediaType);
    if (kind === "image" && !ALLOWED_IMAGE.test(f.mediaType)) throw Object.assign(new Error("僅支援 PNG / JPEG / GIF / WebP 圖片"), { statusCode: 415 });
    const id = newId("file");
    const dir = path.join(this.dataDir, "files", userId);
    mkdirSync(dir, { recursive: true });
    const storage = path.join(dir, id);
    writeFileSync(storage, f.data);
    const { text, pages, error } = kind === "document" ? await extract(f.data, name, f.mediaType) : { text: null, pages: null };
    const r = await this.db.query<FileRow>(
      `INSERT INTO files (id, user_id, project_id, conversation_id, name, media_type, size_bytes, sha256, storage_path, kind, extracted_text, meta)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [id, userId, f.projectId ?? null, f.conversationId ?? null, name, f.mediaType, f.data.length, sha256Hex(f.data), storage, kind, text, JSON.stringify({ pages: pages?.length ?? null, extractError: error ?? null })],
    );
    const chunks = text ? await this.index(userId, r.rows[0]!, text, pages) : 0;
    return this.toDTO({ ...r.rows[0]!, chunks });
  }

  private async index(userId: string, file: FileRow, text: string, pages: string[] | null): Promise<number> {
    const pieces: { content: string; location: string }[] = [];
    if (pages) pages.forEach((p, i) => chunkText(p).forEach((c, j) => pieces.push({ content: c, location: `第 ${i + 1} 頁${j ? `（段 ${j + 1}）` : ""}` })));
    else chunkText(text).forEach((c, i) => pieces.push({ content: c, location: `段 ${i + 1}` }));
    const capped = pieces.slice(0, 2000);
    const vectors: (number[] | null)[] = [];
    for (let i = 0; i < capped.length; i += 32) {
      const v = await this.embedder.embed(capped.slice(i, i + 32).map((p) => p.content), "passage");
      vectors.push(...(v ?? capped.slice(i, i + 32).map(() => null)));
    }
    for (let i = 0; i < capped.length; i++) {
      await this.db.query(
        `INSERT INTO document_chunks (id, file_id, user_id, project_id, chunk_index, content, location, tokens, embedding) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [newId("chk"), file.id, userId, file.project_id, i, capped[i]!.content, capped[i]!.location, tokenSet(capped[i]!.content), toPgVector(vectors[i])],
      );
    }
    return capped.length;
  }

  async get(userId: string, id: string): Promise<FileRow | null> {
    const r = await this.db.query<FileRow>(`SELECT * FROM files WHERE id=$1 AND user_id=$2`, [id, userId]);
    return r.rows[0] ?? null;
  }

  async getMany(userId: string, ids: string[]): Promise<FileRow[]> {
    if (!ids.length) return [];
    const r = await this.db.query<FileRow>(`SELECT * FROM files WHERE user_id=$1 AND id = ANY($2)`, [userId, ids]);
    return ids.map((id) => r.rows.find((x) => x.id === id)).filter((x): x is FileRow => !!x);
  }

  async list(userId: string, opts: { projectId?: string | null } = {}): Promise<AttachmentDTO[]> {
    const r = await this.db.query<FileRow & { chunks: string }>(
      `SELECT f.*, (SELECT count(*) FROM document_chunks c WHERE c.file_id=f.id) AS chunks FROM files f
       WHERE f.user_id=$1 AND ($2::text IS NULL OR f.project_id=$2) ORDER BY f.created_at DESC LIMIT 500`,
      [userId, opts.projectId ?? null],
    );
    return r.rows.map((x) => this.toDTO(x));
  }

  async remove(userId: string, id: string): Promise<boolean> {
    const f = await this.get(userId, id);
    if (!f) return false;
    await this.db.query(`DELETE FROM files WHERE id=$1 AND user_id=$2`, [id, userId]);
    if (existsSync(f.storage_path)) rmSync(f.storage_path, { force: true });
    return true;
  }

  /** Hybrid retrieval over chunks of the given files and/or project. */
  async search(userId: string, query: string, scope: { fileIds?: string[]; projectId?: string | null }, k = 6) {
    const r = await this.db.query<{ id: string; file_id: string; content: string; location: string; name: string }>(
      `SELECT c.id, c.file_id, c.content, c.location, f.name FROM document_chunks c JOIN files f ON f.id=c.file_id
       WHERE c.user_id=$1 AND (c.file_id = ANY($2) OR ($3::text IS NOT NULL AND c.project_id=$3)) AND c.tokens && $4
       LIMIT 400`,
      [userId, scope.fileIds ?? [], scope.projectId ?? null, tokenSet(query, 60)],
    );
    const lex = bm25(query, r.rows.map((x) => ({ id: x.id, text: x.content })));
    const lexRank = [...lex.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
    const [qv] = (await this.embedder.embed([query], "query")) ?? [null];
    let vecRows: { id: string; file_id: string; content: string; location: string; name: string }[] = [];
    if (qv) {
      vecRows = (
        await this.db.query<{ id: string; file_id: string; content: string; location: string; name: string }>(
          `SELECT c.id, c.file_id, c.content, c.location, f.name FROM document_chunks c JOIN files f ON f.id=c.file_id
           WHERE c.user_id=$1 AND (c.file_id = ANY($2) OR ($3::text IS NOT NULL AND c.project_id=$3)) AND c.embedding IS NOT NULL
           ORDER BY c.embedding <=> $4::vector LIMIT 20`,
          [userId, scope.fileIds ?? [], scope.projectId ?? null, toPgVector(qv)],
        )
      ).rows;
    }
    const byId = new Map([...r.rows, ...vecRows].map((x) => [x.id, x]));
    const rrf = new Map<string, number>();
    lexRank.slice(0, 30).forEach((id, i) => rrf.set(id, (rrf.get(id) ?? 0) + 1 / (60 + i)));
    vecRows.forEach((x, i) => rrf.set(x.id, (rrf.get(x.id) ?? 0) + 1 / (60 + i)));
    return [...rrf.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, k)
      .map(([id]) => byId.get(id)!)
      .map((x) => {
        const label = `${x.name} ${x.location}`;
        const citation: Citation = { id: x.id, title: x.name, location: x.location, snippet: truncate(x.content, 220), sourceType: "document" };
        return { label, text: x.content, citation };
      });
  }
}
