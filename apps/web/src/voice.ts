/**
 * Ω Live helpers. Recording uses MediaRecorder and always stops the microphone tracks when
 * a turn ends. Read-aloud uses the browser's speechSynthesis (voices are provided by the
 * operating system/browser; some browsers use online voices — the UI says so).
 */
export function speechSupported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

export function stopSpeaking() {
  if (speechSupported()) window.speechSynthesis.cancel();
}

/** Strip markdown/code so the reply reads naturally. */
export function speakable(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " （程式碼略） ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_|~-]{1,}/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 4000);
}

export function speak(text: string, lang = "zh-TW") {
  if (!speechSupported() || !text.trim()) return;
  stopSpeaking();
  const u = new SpeechSynthesisUtterance(speakable(text));
  const hasCjk = /[㐀-鿿]/.test(text);
  u.lang = hasCjk ? lang : "en-US";
  const voice = window.speechSynthesis.getVoices().find((v) => v.lang.toLowerCase().startsWith(u.lang.toLowerCase().slice(0, 2)));
  if (voice) u.voice = voice;
  window.speechSynthesis.speak(u);
}

export class Recorder {
  private rec: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private chunks: Blob[] = [];

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const type = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t)) ?? "";
    this.rec = new MediaRecorder(this.stream, type ? { mimeType: type } : undefined);
    this.chunks = [];
    this.rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.rec.start(250);
  }

  /** Stop recording and release the microphone. */
  stop(): Promise<Blob> {
    return new Promise((resolve) => {
      const done = () => {
        this.stream?.getTracks().forEach((t) => t.stop());
        this.stream = null;
        resolve(new Blob(this.chunks, { type: this.rec?.mimeType || "audio/webm" }));
      };
      if (!this.rec || this.rec.state === "inactive") return done();
      this.rec.onstop = done;
      this.rec.stop();
    });
  }

  cancel() {
    try {
      this.rec?.stop();
    } catch {
      /* already stopped */
    }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }
}
