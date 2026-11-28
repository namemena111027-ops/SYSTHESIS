import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ArtifactRef } from "@synthesis/schemas";
import type { Db } from "../db/index.js";
import { newId } from "../lib/util.js";

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/svg+xml": "svg", "text/csv": "csv", "text/markdown": "md", "application/json": "json", "video/mp4": "mp4" };

/** Persists generated files (images, charts, reports, handoff packages) as user-owned artifacts. */
export class ArtifactStore {
  constructor(
    private db: Db,
    private dataDir: string,
  ) {}

  async save(
    userId: string,
    a: { conversationId: string | null; requestId: string; kind: ArtifactRef["kind"]; name: string; mediaType: string; data?: Buffer | string; fromPath?: string; meta?: Record<string, unknown> },
  ): Promise<ArtifactRef> {
    const id = newId("art");
    const dir = path.join(this.dataDir, "artifacts", userId);
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${id}.${EXT[a.mediaType] ?? "bin"}`);
    if (a.fromPath) copyFileSync(a.fromPath, file);
    else writeFileSync(file, a.data ?? "");
    await this.db.query(
      `INSERT INTO artifacts (id, user_id, conversation_id, request_id, kind, name, media_type, storage_path, meta) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id, userId, a.conversationId, a.requestId, a.kind, a.name, a.mediaType, file, JSON.stringify(a.meta ?? {})],
    );
    return { id, kind: a.kind, name: a.name, mediaType: a.mediaType, url: `/api/artifacts/${id}`, meta: a.meta };
  }

  async get(userId: string, id: string) {
    const r = await this.db.query<{ storage_path: string; media_type: string; name: string }>(`SELECT storage_path, media_type, name FROM artifacts WHERE id=$1 AND user_id=$2`, [id, userId]);
    return r.rows[0] ?? null;
  }
}
