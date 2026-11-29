import { useCallback, useEffect, useRef, useState } from "react";
import type { AttachmentDTO, ConversationDetail, MessageDTO, ModeId, UserSettings } from "@synthesis/schemas";
import { api, streamChat } from "../api";
import { Icon, Mark } from "../icons";
import { applyEvent, emptyLive, type LiveRun } from "../live";
import { speak } from "../voice";
import { Composer } from "../components/Composer";
import { Markdown } from "../components/Markdown";
import { ApprovalCard, Progress, RunDetails, STRATEGY_LABEL } from "../components/RunDetails";
import { toast, useApp } from "../state";

const SUGGESTIONS: { mode: ModeId; label: string; text: string }[] = [
  { mode: "council", label: "多模型議會", text: "計算 (1234 + 5678) × 3，並說明每一步。" },
  { mode: "research", label: "深度研究", text: "整理近年關於大型語言模型幻覺問題的學術研究，並附上來源。" },
  { mode: "adaptive", label: "即時資訊", text: "臺北現在的天氣如何？" },
  { mode: "engineer", label: "工程模式", text: "用 Python 計算 1 到 100 之間所有質數的和，並實際執行驗證。" },
];

function greeting(name: string) {
  const h = new Date().getHours();
  const g = h < 5 ? "夜深了" : h < 11 ? "早安" : h < 14 ? "午安" : h < 18 ? "下午好" : "晚安";
  return `${g}，${name}`;
}

const fileUrl = (id: string) => `/api/files/${id}/content`;

export function Chat({ conversationId: routeId }: { conversationId: string | null }) {
  const { user, settings } = useApp();
  const [convId, setConvId] = useState<string | null>(routeId);
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [mode, setMode] = useState<ModeId>((settings as UserSettings | null)?.defaultMode ?? "adaptive");
  const [live, setLive] = useState<LiveRun | null>(null);
  const [pendingUser, setPendingUser] = useState<{ text: string; attachments: AttachmentDTO[]; parentId?: string | null } | null>(null);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const streaming = !!live && live.status === "running";

  useEffect(() => setConvId(routeId), [routeId]);

  const load = useCallback(async (id: string) => {
    try {
      const d = await api<ConversationDetail>(`/api/conversations/${id}`);
      setDetail(d);
      setMode(d.mode);
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    if (convId && !streaming) void load(convId);
    if (!convId) {
      setDetail(null);
      setMode((settings as UserSettings | null)?.defaultMode ?? "adaptive");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convId]);

  // Keep the newest content in view while the user is at the bottom.
  useEffect(() => {
    const el = threadRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [detail, live?.text, live?.steps.length, live?.tools.length, pendingUser]);

  const ensureConversation = async (): Promise<string> => {
    if (convId) return convId;
    const c = await api<{ id: string }>("/api/conversations", { body: { mode } });
    setConvId(c.id);
    history.replaceState(null, "", `/c/${c.id}`);
    window.dispatchEvent(new Event("synthesis:conversations-changed"));
    return c.id;
  };

  const run = async (body: { content: string; attachmentIds?: string[]; parentId?: string | null; regenerate?: boolean }, optimistic?: { text: string; attachments: AttachmentDTO[]; parentId?: string | null }) => {
    const id = await ensureConversation();
    stick.current = true;
    const ac = new AbortController();
    abortRef.current = ac;
    if (optimistic) setPendingUser(optimistic);
    let state = emptyLive();
    setLive(state);
    try {
      for await (const ev of streamChat(id, { ...body, mode }, ac.signal)) {
        state = applyEvent(state, ev);
        setLive(state);
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") {
        state = { ...state, status: "error", error: (e as Error).message };
        setLive(state);
        toast((e as Error).message, "error");
      }
    } finally {
      // Ω Live: read the finished answer aloud.
      if (mode === "live" && state.status === "complete" && state.text) speak(state.text);
      abortRef.current = null;
      await load(id);
      setPendingUser(null);
      setLive(null);
      window.dispatchEvent(new Event("synthesis:conversations-changed"));
    }
  };

  // Hand-off from Ω Search ("深度研究 →"): send the query once the new conversation has loaded.
  useEffect(() => {
    if (!convId || !detail || detail.id !== convId || detail.messages.length || streaming) return;
    let text: string | null = null;
    try {
      text = sessionStorage.getItem(`autosend:${convId}`);
      if (text) sessionStorage.removeItem(`autosend:${convId}`);
    } catch {
      text = null;
    }
    if (text) void run({ content: text }, { text, attachments: [] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail]);

  const stop = () => {
    const rid = live?.requestId;
    abortRef.current?.abort();
    if (rid) void api(`/api/runs/${rid}/cancel`, { body: {} }).catch(() => undefined);
  };

  const switchBranch = async (m: MessageDTO, dir: -1 | 1) => {
    const i = m.siblingIds.indexOf(m.id);
    const target = m.siblingIds[i + dir];
    if (!target || !convId) return;
    await api(`/api/conversations/${convId}/active`, { body: { messageId: target } });
    await load(convId);
  };

  const messages = detail?.messages ?? [];
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
  const home = !convId && !pendingUser && !live;

  if (home) {
    return (
      <div className="home">
        <div className="home-hero">
          <Mark className="mark" size={52} />
          <h1>{greeting(user?.displayName ?? "")}</h1>
          <p>說出目標就好——SYNTHESIS 會自行判斷該用哪個模型、工具與驗證方式。</p>
        </div>
        <Composer scopeKey="home" mode={mode} onModeChange={setMode} streaming={false} onStop={stop} autoFocus ensureConversation={ensureConversation} onSend={(text, attachments) => void run({ content: text, attachmentIds: attachments.map((a) => a.id) }, { text, attachments })} />
        <div className="suggestions">
          {SUGGESTIONS.map((s) => (
            <button
              key={s.text}
              className="suggestion"
              onClick={() => {
                setMode(s.mode);
                setTimeout(() => void run({ content: s.text }, { text: s.text, attachments: [] }), 0);
              }}
            >
              <small>{s.label}</small>
              {s.text}
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="chat">
      <div className="thread" ref={threadRef} onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }} role="log" aria-live="polite" aria-label="對話內容">
        <div className="thread-inner">
          {loadError && <div className="notice danger">{loadError}</div>}
          {messages.map((m) =>
            m.role === "user" ? (
              <div className="msg user" key={m.id}>
                <Attachments parts={m.content} onImage={setLightbox} />
                {editing?.id === m.id ? (
                  <div className="card" style={{ width: "min(620px, 100%)", padding: 10 }}>
                    <textarea className="textarea" value={editing.text} onChange={(e) => setEditing({ id: m.id, text: e.target.value })} autoFocus />
                    <div className="row" style={{ justifyContent: "flex-end", marginTop: 8 }}>
                      <button className="btn sm" onClick={() => setEditing(null)}>取消</button>
                      <button
                        className="btn sm primary"
                        disabled={!editing.text.trim() || streaming}
                        onClick={() => {
                          const text = editing.text.trim();
                          setEditing(null);
                          void run({ content: text, parentId: m.parentId, attachmentIds: m.content.flatMap((p) => (p.type === "file" || p.type === "image") && p.attachmentId ? [p.attachmentId] : []) }, { text, attachments: [], parentId: m.parentId });
                        }}
                      >
                        送出（建立新分支）
                      </button>
                    </div>
                  </div>
                ) : (
                  m.content.some((p) => p.type === "text" && p.text) && <div className="bubble">{m.content.map((p) => (p.type === "text" ? p.text : "")).join("")}</div>
                )}
                <div className="msg-actions">
                  <BranchNav m={m} onSwitch={switchBranch} disabled={streaming} />
                  <button className="icon-btn sm" aria-label="編輯" title="編輯並建立新分支" disabled={streaming} onClick={() => setEditing({ id: m.id, text: m.content.map((p) => (p.type === "text" ? p.text : "")).join("") })}>
                    <Icon.edit size={15} />
                  </button>
                  <CopyBtn text={m.content.map((p) => (p.type === "text" ? p.text : "")).join("")} />
                </div>
              </div>
            ) : (
              <AssistantMessage key={m.id} m={m} last={m === lastAssistant && !live} streaming={streaming} onRegenerate={() => m.parentId && void run({ content: "", parentId: m.parentId, regenerate: true })} onSwitch={switchBranch} onImage={setLightbox} />
            ),
          )}
          {pendingUser && (
            <div className="msg user">
              {pendingUser.attachments.length > 0 && (
                <div className="attach-row">
                  {pendingUser.attachments.map((a) => (a.kind === "image" ? <img key={a.id} className="attach-thumb" src={fileUrl(a.id)} alt={a.name} /> : <span key={a.id} className="chip"><Icon.file size={13} />{a.name}</span>))}
                </div>
              )}
              {pendingUser.text && <div className="bubble">{pendingUser.text}</div>}
            </div>
          )}
          {live && <LiveAssistant live={live} onImage={setLightbox} />}
        </div>
      </div>
      <div className="composer-dock">
        <Composer scopeKey={convId ?? "home"} conversationId={convId ?? undefined} mode={mode} onModeChange={(m) => {
          setMode(m);
          if (convId) void api(`/api/conversations/${convId}`, { method: "PATCH", body: { mode: m } });
        }} streaming={streaming} onStop={stop} autoFocus onSend={(text, attachments) => void run({ content: text, attachmentIds: attachments.map((a) => a.id) }, { text, attachments })} />
        <div className="tiny muted" style={{ textAlign: "center", marginTop: 6 }}>SYNTHESIS 可能出錯；重要資訊請查證。執行詳情會列出實際使用的模型與工具。</div>
      </div>
      {lightbox && (
        <div className="modal-backdrop lightbox" onClick={() => setLightbox(null)} role="dialog" aria-label="圖片預覽">
          <img src={lightbox} alt="" />
        </div>
      )}
    </div>
  );
}

function BranchNav({ m, onSwitch, disabled }: { m: MessageDTO; onSwitch: (m: MessageDTO, d: -1 | 1) => void; disabled: boolean }) {
  if (m.siblingIds.length < 2) return null;
  const i = m.siblingIds.indexOf(m.id);
  return (
    <span className="branch-nav" aria-label="分支">
      <button className="icon-btn sm" aria-label="上一個分支" disabled={disabled || i === 0} onClick={() => onSwitch(m, -1)}><Icon.chevronLeft size={14} /></button>
      <span className="num">{i + 1}/{m.siblingIds.length}</span>
      <button className="icon-btn sm" aria-label="下一個分支" disabled={disabled || i === m.siblingIds.length - 1} onClick={() => onSwitch(m, 1)}><Icon.chevron size={14} /></button>
    </span>
  );
}

function CopyBtn({ text }: { text: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button className="icon-btn sm" aria-label="複製" title="複製" onClick={() => {
      void navigator.clipboard.writeText(text);
      setOk(true);
      setTimeout(() => setOk(false), 1200);
    }}>
      {ok ? <Icon.check size={15} /> : <Icon.copy size={15} />}
    </button>
  );
}

function Attachments({ parts, onImage }: { parts: MessageDTO["content"]; onImage: (s: string) => void }) {
  const items = parts.filter((p) => (p.type === "image" || p.type === "file") && p.attachmentId);
  if (!items.length) return null;
  return (
    <div className="attach-row">
      {items.map((p) =>
        p.type === "image" ? (
          <img key={p.attachmentId} className="attach-thumb" src={fileUrl(p.attachmentId!)} alt="附加圖片" onClick={() => onImage(fileUrl(p.attachmentId!))} style={{ cursor: "zoom-in" }} />
        ) : p.type === "file" ? (
          <a key={p.attachmentId} className="chip" href={fileUrl(p.attachmentId)} target="_blank" rel="noopener noreferrer"><Icon.file size={13} />{p.name}</a>
        ) : null,
      )}
    </div>
  );
}

function Artifacts({ items, onImage }: { items: { id: string; kind: string; name: string; mediaType: string; url: string }[]; onImage: (s: string) => void }) {
  if (!items.length) return null;
  const imgs = items.filter((a) => a.mediaType.startsWith("image/") && a.mediaType !== "image/svg+xml");
  const others = items.filter((a) => !imgs.includes(a));
  return (
    <>
      {imgs.length > 0 && (
        <div className="artifacts">
          {imgs.slice(0, 12).map((a) => <img key={a.id} className="artifact-img" src={a.url} alt={a.name} loading="lazy" onClick={() => onImage(a.url)} />)}
        </div>
      )}
      {others.length > 0 && (
        <div className="artifacts">
          {others.map((a) => (
            <a key={a.id} className="chip" href={a.url} target="_blank" rel="noopener noreferrer"><Icon.download size={13} />{a.name}</a>
          ))}
        </div>
      )}
    </>
  );
}

function modelsLine(m: MessageDTO) {
  const s = m.run?.steps.filter((x) => x.status === "succeeded" && x.modelId).map((x) => x.modelId!) ?? [];
  return [...new Set(s)].join(" · ");
}

function AssistantMessage({ m, last, streaming, onRegenerate, onSwitch, onImage }: { m: MessageDTO; last: boolean; streaming: boolean; onRegenerate: () => void; onSwitch: (m: MessageDTO, d: -1 | 1) => void; onImage: (s: string) => void }) {
  const text = m.content.map((p) => (p.type === "text" ? p.text : "")).join("");
  const inlineArtifactUrls = new Set([...text.matchAll(/\]\((\/api\/artifacts\/[\w]+)\)/g)].map((x) => x[1]));
  return (
    <div className={`msg assistant${last ? " last" : ""}`}>
      <div className="assistant-head">
        <Mark className="mark" size={22} />
        <span>SYNTHESIS Ω</span>
        {m.run?.plan && <span className="tiny muted">{STRATEGY_LABEL[m.run.plan.strategy]} · {modelsLine(m)}</span>}
      </div>
      {text ? <Markdown text={text} onImage={onImage} /> : m.status === "complete" ? <div className="muted small">（沒有文字回應）</div> : null}
      <Artifacts items={(m.run?.artifacts ?? []).filter((a) => !inlineArtifactUrls.has(a.url))} onImage={onImage} />
      {m.status === "cancelled" && <div className="notice small"><Icon.info size={16} />已停止產生；以上為停止前的部分內容。已發生的用量仍會記錄。</div>}
      {m.status === "error" && <div className="notice danger small"><Icon.alert size={16} />這次執行沒有完成。{!text && "可以重新產生，或在執行詳情查看原因。"}</div>}
      {m.run && <RunDetails run={m.run} />}
      <div className="msg-actions">
        <BranchNav m={m} onSwitch={onSwitch} disabled={streaming} />
        <CopyBtn text={text} />
        <button className="icon-btn sm" aria-label="重新產生" title="重新產生（建立新分支）" disabled={streaming} onClick={onRegenerate}>
          <Icon.refresh size={15} />
        </button>
      </div>
    </div>
  );
}

function LiveAssistant({ live, onImage }: { live: LiveRun; onImage: (s: string) => void }) {
  const inline = new Set([...live.text.matchAll(/\]\((\/api\/artifacts\/[\w]+)\)/g)].map((x) => x[1]));
  return (
    <div className="msg assistant last">
      <div className="assistant-head">
        <Mark className="mark" size={22} />
        <span>SYNTHESIS Ω</span>
      </div>
      {live.status === "running" && <Progress run={live} />}
      {Object.entries(live.queue).map(([id, d]) => (
        <div key={id} className="notice small" role="status"><span className="spinner" />{d}</div>
      ))}
      {live.notices.map((n, i) => (
        <div key={i} className="notice small"><Icon.info size={16} />{n}</div>
      ))}
      {live.approvals.map((a) => <ApprovalCard key={a.id} a={a} />)}
      {live.text ? <Markdown text={live.text} streaming={live.status === "running"} onImage={onImage} /> : null}
      <Artifacts items={live.artifacts.filter((a) => !inline.has(a.url))} onImage={onImage} />
      {live.error && (
        <div className="notice danger">
          <Icon.alert size={18} />
          <div style={{ whiteSpace: "pre-wrap" }}>{live.error}</div>
        </div>
      )}
      {live.plan && <RunDetails run={live} live />}
    </div>
  );
}
