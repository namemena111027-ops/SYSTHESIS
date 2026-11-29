import { spawn } from "node:child_process";

/**
 * Ω Live speech-to-text, entirely on this server: ffmpeg decodes the browser recording to
 * 16 kHz mono float PCM and Whisper (transformers.js / ONNX Runtime, multilingual) turns
 * it into text. Audio is never sent to a third party. Turn-based (push-to-talk), not a
 * full-duplex realtime session.
 */
type Asr = (audio: Float32Array, opts: Record<string, unknown>) => Promise<{ text: string } | { text: string }[]>;

export class SpeechToText {
  status: "disabled" | "idle" | "loading" | "ready" | "failed";
  error: string | null = null;
  private asr: Promise<Asr> | null = null;

  constructor(private opts: { enabled: boolean; model: string; cacheDir: string }) {
    this.status = opts.enabled ? "idle" : "disabled";
  }

  private load(): Promise<Asr> {
    this.asr ??= (async () => {
      this.status = "loading";
      try {
        const t = await import("@huggingface/transformers");
        t.env.cacheDir = this.opts.cacheDir;
        const p = (await t.pipeline("automatic-speech-recognition", this.opts.model, { dtype: "q8" })) as unknown as Asr;
        this.status = "ready";
        return p;
      } catch (e) {
        this.status = "failed";
        this.error = (e as Error).message;
        this.asr = null;
        throw e;
      }
    })();
    return this.asr;
  }

  /** Decode any ffmpeg-readable audio (webm/opus, ogg, mp4, wav) to 16 kHz mono f32. */
  static decode(input: Buffer, maxSeconds = 120): Promise<Float32Array> {
    return new Promise((resolve, reject) => {
      const ff = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-t", String(maxSeconds), "-ac", "1", "-ar", "16000", "-f", "f32le", "pipe:1"]);
      const chunks: Buffer[] = [];
      let err = "";
      ff.stdout.on("data", (d: Buffer) => chunks.push(d));
      ff.stderr.on("data", (d: Buffer) => (err += d.toString()));
      ff.on("error", reject);
      ff.on("close", (code) => {
        if (code !== 0) return reject(new Error(`無法解碼音訊：${err.slice(0, 200)}`));
        const buf = Buffer.concat(chunks);
        resolve(new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4)));
      });
      ff.stdin.on("error", () => undefined);
      ff.stdin.end(input);
    });
  }

  async transcribe(input: Buffer, language?: string): Promise<{ text: string; seconds: number; model: string }> {
    if (this.status === "disabled") throw new Error("語音辨識未啟用（STT_ENABLED=false）");
    const pcm = await SpeechToText.decode(input);
    const seconds = pcm.length / 16000;
    if (seconds < 0.3) return { text: "", seconds, model: this.opts.model };
    const asr = await this.load();
    const out = await asr(pcm, { chunk_length_s: 30, stride_length_s: 5, task: "transcribe", ...(language ? { language } : {}) });
    const text = (Array.isArray(out) ? out.map((o) => o.text).join(" ") : out.text).trim();
    return { text, seconds: Math.round(seconds * 10) / 10, model: this.opts.model };
  }
}
