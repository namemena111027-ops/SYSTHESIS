import { useRef, useState } from "react";
import type { AttachmentDTO, ConversationSummary, ProjectDTO } from "@synthesis/schemas";
import { api, navigate, upload } from "../api";
import { Icon } from "../icons";
import { toast, useData } from "../state";

export function Projects({ id }: { id: string | null }) {
  return id ? <ProjectDetail id={id} /> : <ProjectList />;
}

function ProjectList() {
  const { data, reload } = useData<ProjectDTO[]>("/api/projects");
  const [name, setName] = useState("");
  return (
    <div className="page">
      <div className="page-inner" style={{ maxWidth: 860 }}>
        <h1>專案與知識庫</h1>
        <p className="lede">專案擁有自己的指示、檔案與對話。專案內的檔案會被索引（本地嵌入向量＋關鍵字），在該專案的對話中自動檢索並附上來源。</p>
        <div className="card row">
          <input className="input grow" placeholder="新專案名稱" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          <button className="btn primary" disabled={!name.trim()} onClick={async () => {
            const p = await api<ProjectDTO>("/api/projects", { body: { name } });
            setName("");
            navigate(`/projects/${p.id}`);
          }}><Icon.plus size={16} />建立</button>
        </div>
        <div className="grid-2" style={{ marginTop: 16 }}>
          {data?.map((p) => (
            <a key={p.id} className="card" href={`/projects/${p.id}`} onClick={(e) => { e.preventDefault(); navigate(`/projects/${p.id}`); }} style={{ color: "inherit", textDecoration: "none" }}>
              <div className="row"><Icon.folder size={18} /><strong>{p.name}</strong></div>
              <div className="small muted" style={{ marginTop: 6 }}>{p.fileCount} 個檔案 · {p.conversationCount} 個對話</div>
              {p.instructions && <div className="small ellipsis" style={{ marginTop: 6 }}>{p.instructions}</div>}
            </a>
          ))}
        </div>
        {data && !data.length && <div className="empty">還沒有專案</div>}
        <div className="tiny muted" style={{ marginTop: 12 }}>{data ? "" : "載入中…"}</div>
        <button className="btn ghost sm" style={{ display: "none" }} onClick={reload} />
      </div>
    </div>
  );
}

function ProjectDetail({ id }: { id: string }) {
  const { data: projects, reload: reloadP } = useData<ProjectDTO[]>("/api/projects");
  const { data: files, reload } = useData<AttachmentDTO[]>(`/api/files?projectId=${id}`);
  const { data: convs } = useData<ConversationSummary[]>(`/api/conversations?projectId=${id}`);
  const p = projects?.find((x) => x.id === id);
  const [instr, setInstr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  if (!projects) return <div className="page"><div className="empty">載入中…</div></div>;
  if (!p) return <div className="page"><div className="empty">找不到專案</div></div>;
  return (
    <div className="page">
      <div className="page-inner" style={{ maxWidth: 860 }}>
        <button className="btn ghost sm" onClick={() => navigate("/projects")}><Icon.chevronLeft size={15} />所有專案</button>
        <h1 style={{ marginTop: 8 }}>{p.name}</h1>
        <div className="row wrap" style={{ marginBottom: 16 }}>
          <button className="btn primary" onClick={async () => {
            const c = await api<{ id: string }>("/api/conversations", { body: { projectId: id } });
            window.dispatchEvent(new Event("synthesis:conversations-changed"));
            navigate(`/c/${c.id}`);
          }}><Icon.plus size={16} />在此專案開始對話</button>
          <button className="btn danger" onClick={async () => {
            if (!confirm(`刪除專案「${p.name}」及其檔案？對話會保留但不再屬於此專案。`)) return;
            await api(`/api/projects/${id}`, { method: "DELETE" });
            navigate("/projects");
          }}><Icon.trash size={15} />刪除專案</button>
        </div>
        <div className="card" style={{ display: "grid", gap: 8 }}>
          <strong>專案指示</strong>
          <textarea className="textarea" value={instr ?? p.instructions} maxLength={8000} onChange={(e) => setInstr(e.target.value)} placeholder="例如：這是我的畢業專題，回答時請以學術寫作風格並使用 APA 引用格式。" />
          <div><button className="btn sm primary" disabled={instr === null} onClick={async () => { await api(`/api/projects/${id}`, { method: "PATCH", body: { instructions: instr } }); setInstr(null); await reloadP(); toast("已儲存"); }}>儲存</button></div>
        </div>
        <h2>知識庫檔案</h2>
        <div className="card" style={{ display: "grid", gap: 10 }}>
          <div className="row">
            <input ref={input} type="file" hidden multiple accept=".pdf,.docx,.txt,.md,.csv,.json,.html,.py,.js,.ts" onChange={async (e) => {
              const list = [...(e.target.files ?? [])];
              e.target.value = "";
              setBusy(true);
              for (const f of list) {
                try {
                  const r = await upload(f, { projectId: id });
                  toast(`已索引 ${r.name}：${r.indexedChunks} 段`);
                } catch (err) {
                  toast(`${f.name}：${(err as Error).message}`, "error");
                }
              }
              setBusy(false);
              await reload();
            }} />
            <button className="btn" disabled={busy} onClick={() => input.current?.click()}>{busy ? <><span className="spinner" />處理中…</> : <><Icon.clip size={16} />上傳檔案</>}</button>
            <span className="small muted">支援 PDF（逐頁定位）、Word、純文字、Markdown、CSV、程式碼。</span>
          </div>
          <div className="list">
            {files?.map((f) => (
              <div key={f.id} className="row">
                <Icon.file size={16} />
                <div className="grow">
                  <div className="ellipsis">{f.name}</div>
                  <div className="tiny muted">{(f.size / 1024).toFixed(0)} KB · 擷取 {f.extractedChars.toLocaleString()} 字 · 索引 {f.indexedChunks} 段</div>
                </div>
                <button className="icon-btn sm" aria-label={`刪除 ${f.name}`} onClick={async () => { await api(`/api/files/${f.id}`, { method: "DELETE" }); await reload(); }}><Icon.trash size={15} /></button>
              </div>
            ))}
            {files && !files.length && <div className="muted small">尚無檔案</div>}
          </div>
        </div>
        <h2>專案對話</h2>
        <div className="list">
          {convs?.map((c) => (
            <a key={c.id} href={`/c/${c.id}`} onClick={(e) => { e.preventDefault(); navigate(`/c/${c.id}`); }} className="row" style={{ color: "inherit" }}>
              <span className="grow ellipsis">{c.title}</span>
              <span className="tiny muted">{new Date(c.updatedAt).toLocaleDateString()}</span>
            </a>
          ))}
          {convs && !convs.length && <div className="muted small">尚無對話</div>}
        </div>
      </div>
    </div>
  );
}
