/**
 * Local embeddings (multilingual-e5-small, 384-d, via transformers.js / ONNX Runtime).
 * Embeddings for memories and documents are computed on this server, so private data
 * is never sent to a third party merely to be indexed. If the model cannot be loaded
 * (offline, disabled), retrieval degrades to lexical BM25 and the status says so.
 */
export type EmbedderStatus = "disabled" | "idle" | "loading" | "ready" | "failed";

type Extractor = (texts: string[], opts: { pooling: "mean"; normalize: boolean }) => Promise<{ tolist(): number[][] }>;

export class Embedder {
  status: EmbedderStatus;
  error: string | null = null;
  readonly dims = 384;
  private extractor: Promise<Extractor> | null = null;

  constructor(
    private opts: { enabled: boolean; model: string; cacheDir: string },
  ) {
    this.status = opts.enabled ? "idle" : "disabled";
  }

  private load(): Promise<Extractor> {
    this.extractor ??= (async () => {
      this.status = "loading";
      try {
        const t = await import("@huggingface/transformers");
        t.env.cacheDir = this.opts.cacheDir;
        const ex = (await t.pipeline("feature-extraction", this.opts.model, { dtype: "q8" })) as unknown as Extractor;
        this.status = "ready";
        return ex;
      } catch (e) {
        this.status = "failed";
        this.error = (e as Error).message;
        this.extractor = null;
        throw e;
      }
    })();
    return this.extractor;
  }

  /** Start loading in the background (non-blocking). */
  warm() {
    if (this.status === "idle") void this.load().catch(() => undefined);
  }

  async embed(texts: string[], kind: "query" | "passage"): Promise<number[][] | null> {
    if (this.status === "disabled" || this.status === "failed" || !texts.length) return null;
    try {
      const ex = await this.load();
      const out = await ex(texts.map((t) => `${kind}: ${t.slice(0, 2000)}`), { pooling: "mean", normalize: true });
      return out.tolist();
    } catch {
      return null;
    }
  }
}

export const toPgVector = (v: number[] | null | undefined) => (v ? `[${v.map((x) => x.toFixed(6)).join(",")}]` : null);
