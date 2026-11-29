import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { MODES, type AttachmentDTO, type ModeId } from "@synthesis/schemas";
import { upload } from "../api";
import { Icon, ModeIcon } from "../icons";
import { toast } from "../state";
import { Recorder, stopSpeaking } from "../voice";

type Pending = { key: string; name: string; status: "uploading" | "ready" | "error"; dto?: AttachmentDTO; error?: string };

const store = {
  get(k: string) {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k: string, v: string) {
    try {
      if (v) localStorage.setItem(k, v);
      else localStorage.removeItem(k);
    } catch {
      /* storage unavailable: drafts just aren't persisted */
    }
  },
};

export function ModePicker({ mode, onChange }: { mode: ModeId; onChange: (m: ModeId) => void }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [place, setPlace] = useState<{ up: boolean; max: number; left: number }>({ up: true, max: 480, left: 0 });
  const ref = useRef<HTMLDivElement>(null);
  const toggle = () => {
    if (!open && ref.current) {
      // Open toward whichever side has more room; cap height to the space available.
      const r = ref.current.getBoundingClientRect();
      // The mobile top bar overlays the page: space above ends at its bottom edge, not at 0.
      const bar = document.querySelector(".topbar")?.getBoundingClientRect();
      const ceiling = bar && bar.height > 0 && getComputedStyle(document.querySelector(".topbar")!).display !== "none" ? bar.bottom : 0;
      const above = r.top - ceiling - 16;
      const below = window.innerHeight - r.bottom - 16;
      const up = above >= Math.min(480, below) || above > below;
      // Keep the menu (300px, or narrower on tiny screens) inside the viewport horizontally.
      const width = Math.min(300, window.innerWidth - 32);
      const left = Math.min(0, window.innerWidth - 16 - width - r.left);
      setPlace({ up, max: Math.max(220, Math.min(560, (up ? above : below) - 8)), left: Math.max(left, 16 - r.left) });
    }
    setOpen((o) => !o);
  };
  const cur = MODES.find((m) => m.id === mode) ?? MODES[1]!;
  useEffect(() => {
    if (!open) return;
    setActive(Math.max(0, MODES.findIndex((m) => m.id === mode)));
    const onDoc = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open, mode]);
  const onKey = (e: KeyboardEvent) => {
    if (!open) return;
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => (a + (e.key === "ArrowDown" ? 1 : MODES.length - 1)) % MODES.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      onChange(MODES[active]!.id);
      setOpen(false);
    }
  };
  return (
    <div ref={ref} style={{ position: "relative" }} onKeyDown={onKey}>
      <button type="button" className="mode-btn" aria-haspopup="listbox" aria-expanded={open} onClick={toggle} title={cur.description}>
        <ModeIcon name={cur.icon} size={16} />
        <span>{cur.zhName}</span>
        <Icon.chevronDown size={14} />
      </button>
      {open && (
        <div className="menu" role="listbox" aria-label="選擇工作模式" style={{ ...(place.up ? { bottom: "calc(100% + 8px)" } : { top: "calc(100% + 8px)", transformOrigin: "top left" }), left: place.left, maxHeight: place.max, width: "min(300px, calc(100vw - 32px))" }}>
          {MODES.map((m, i) => (
            <button
              key={m.id}
              role="option"
              aria-selected={m.id === mode}
              data-active={i === active}
              className="menu-item"
              onMouseEnter={() => setActive(i)}
              onClick={() => {
                onChange(m.id);
                setOpen(false);
              }}
            >
              <span className="ico"><ModeIcon name={m.icon} size={18} /></span>
              <span className="grow">
                <span className="row" style={{ gap: 6 }}>
                  <span className="t">{m.name}</span>
                  <span className="muted small">{m.zhName}</span>
                  {m.id === mode && <Icon.check size={15} />}
                </span>
                <span className="d">{m.description}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function Composer({
  scopeKey,
  conversationId,
  mode,
  onModeChange,
  onSend,
  streaming,
  onStop,
  autoFocus,
  placeholder = "向 SYNTHESIS 提問，或描述你想完成的事…",
  ensureConversation,
}: {
  scopeKey: string;
  conversationId?: string;
  mode: ModeId;
  onModeChange: (m: ModeId) => void;
  onSend: (text: string, attachments: AttachmentDTO[]) => void;
  streaming: boolean;
  onStop: () => void;
  autoFocus?: boolean;
  placeholder?: string;
  ensureConversation?: () => Promise<string>;
}) {
  const [text, setText] = useState(() => store.get(`synthesis:draft:${scopeKey}`) ?? "");
  const [files, setFiles] = useState<Pending[]>([]);
  const [drag, setDrag] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const composing = useRef(false);

  useEffect(() => setText(store.get(`synthesis:draft:${scopeKey}`) ?? ""), [scopeKey]);
  useEffect(() => store.set(`synthesis:draft:${scopeKey}`, text), [scopeKey, text]);
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, window.innerHeight * 0.4)}px`;
  }, [text]);
  useEffect(() => {
    if (autoFocus && window.matchMedia("(hover: hover)").matches) ta.current?.focus();
  }, [autoFocus, scopeKey]);

  const addFiles = async (list: FileList | File[]) => {
    const arr = [...list].slice(0, 10);
    const convId = conversationId ?? (ensureConversation ? await ensureConversation() : undefined);
    for (const f of arr) {
      const key = `${f.name}-${f.size}-${Math.random()}`;
      setFiles((p) => [...p, { key, name: f.name, status: "uploading" }]);
      upload(f, { conversationId: convId })
        .then((dto) => setFiles((p) => p.map((x) => (x.key === key ? { ...x, status: "ready", dto } : x))))
        .catch((e: Error) => setFiles((p) => p.map((x) => (x.key === key ? { ...x, status: "error", error: e.message } : x))));
    }
  };

  const ready = files.filter((f) => f.status === "ready" && f.dto).map((f) => f.dto!);
  const uploading = files.some((f) => f.status === "uploading");
  const canSend = !streaming && !uploading && (text.trim().length > 0 || ready.length > 0);
  const send = () => {
    if (!canSend) return;
    onSend(text.trim(), ready);
    setText("");
    setFiles([]);
    store.set(`synthesis:draft:${scopeKey}`, "");
  };

  return (
    <div
      className="composer"
      data-drag={drag}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDrag(true);
        }
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        if (e.dataTransfer.files.length) void addFiles(e.dataTransfer.files);
      }}
    >
      {files.length > 0 && (
        <div className="attachments">
          {files.map((f) => (
            <span key={f.key} className="attachment" title={f.error ?? f.name} style={f.status === "error" ? { background: "var(--danger-soft)" } : undefined}>
              {f.status === "uploading" ? <span className="spinner" /> : f.dto?.kind === "image" ? <Icon.image size={15} /> : f.dto?.kind === "video" ? <Icon.video size={15} /> : <Icon.file size={15} />}
              <span className="ellipsis">{f.name}</span>
              {f.status === "error" && <span className="tiny" style={{ color: "var(--danger)" }}>失敗</span>}
              <button className="icon-btn sm" aria-label={`移除 ${f.name}`} onClick={() => setFiles((p) => p.filter((x) => x.key !== f.key))}>
                <Icon.x size={14} />
              </button>
            </span>
          ))}
        </div>
      )}
      <label className="sr-only" htmlFor={`composer-${scopeKey}`}>訊息</label>
      <textarea
        id={`composer-${scopeKey}`}
        ref={ta}
        rows={1}
        value={text}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        onCompositionStart={() => (composing.current = true)}
        onCompositionEnd={() => (composing.current = false)}
        onKeyDown={(e) => {
          // Never send while an IME (e.g. 注音/倉頡/拼音) is composing.
          if (e.key === "Enter" && !e.shiftKey && !composing.current && !e.nativeEvent.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            send();
          }
        }}
        onPaste={(e) => {
          const imgs = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
          if (imgs.length) {
            e.preventDefault();
            void addFiles(imgs);
          }
        }}
      />
      <div className="composer-bar">
        <input ref={fileInput} type="file" hidden multiple onChange={(e) => e.target.files && void addFiles(e.target.files).then(() => (e.target.value = ""))} accept="image/png,image/jpeg,image/gif,image/webp,video/*,.pdf,.docx,.txt,.md,.csv,.json,.py,.js,.ts,.tsx,.html,.css,.sql,.yaml,.yml,.log" />
        <button className="icon-btn" type="button" aria-label="附加檔案" title="附加檔案（圖片、影片、PDF、Word、文字、程式碼）" onClick={() => fileInput.current?.click()}>
          <Icon.clip size={19} />
        </button>
        <ModePicker mode={mode} onChange={onModeChange} />
        <span className="spacer" />
        {mode === "live" && !streaming && <VoiceButton onText={(t) => onSend(t, [])} />}
        {streaming ? (
          <button className="send-btn stop" type="button" aria-label="停止產生" title="停止產生" onClick={onStop}>
            <Icon.stop size={16} />
          </button>
        ) : (
          <button className="send-btn" type="button" aria-label="送出" title="送出（Enter）" disabled={!canSend} onClick={send}>
            <Icon.send size={18} />
          </button>
        )}
      </div>
    </div>
  );
}

/** Ω Live push-to-talk: record → transcribe on the server with local Whisper → send. */
function VoiceButton({ onText }: { onText: (text: string) => void }) {
  const [state, setState] = useState<"idle" | "recording" | "transcribing">("idle");
  const rec = useRef<Recorder | null>(null);
  useEffect(() => () => rec.current?.cancel(), []);
  const toggle = async () => {
    if (state === "recording") {
      setState("transcribing");
      try {
        const blob = await rec.current!.stop();
        const fd = new FormData();
        fd.append("audio", blob, "speech.webm");
        const res = await fetch("/api/live/transcribe", { method: "POST", body: fd, headers: { "x-synthesis-request": "1" }, credentials: "same-origin" });
        const body = (await res.json()) as { text?: string; message?: string };
        if (!res.ok) throw new Error(body.message ?? `HTTP ${res.status}`);
        if (body.text?.trim()) onText(body.text.trim());
        else toast("沒有辨識到語音", "error");
      } catch (e) {
        toast(`語音辨識失敗：${(e as Error).message}`, "error");
      } finally {
        setState("idle");
      }
      return;
    }
    try {
      stopSpeaking();
      rec.current = new Recorder();
      await rec.current.start();
      setState("recording");
    } catch (e) {
      toast(`無法使用麥克風：${(e as Error).message}`, "error");
      setState("idle");
    }
  };
  return (
    <button
      type="button"
      className={`voice-btn ${state}`}
      aria-label={state === "recording" ? "停止錄音並送出" : "按一下開始說話"}
      title={state === "recording" ? "停止錄音並送出（語音在本伺服器以 Whisper 辨識，不傳給第三方）" : "按一下開始說話"}
      disabled={state === "transcribing"}
      onClick={() => void toggle()}
    >
      {state === "transcribing" ? <span className="spinner" /> : <Icon.wave size={18} />}
      <span className="small">{state === "recording" ? "錄音中，按一下送出" : state === "transcribing" ? "辨識中" : "說話"}</span>
    </button>
  );
}
