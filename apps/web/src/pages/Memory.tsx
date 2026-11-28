import { useState } from "react";
import type { MemoryDTO, MemoryType } from "@synthesis/schemas";
import { api } from "../api";
import { Icon } from "../icons";
import { toast, useApp, useData } from "../state";

const TYPE: Record<MemoryType, string> = { semantic: "事實", preference: "偏好", episodic: "事件", procedural: "流程", project: "專案", creative: "創作" };

export function Memory() {
  const { settings } = useApp();
  const { data, reload } = useData<MemoryDTO[]>("/api/memories");
  const [content, setContent] = useState("");
  const [type, setType] = useState<MemoryType>("preference");
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [filter, setFilter] = useState("");
  const list = (data ?? []).filter((m) => !filter || m.content.toLowerCase().includes(filter.toLowerCase()));
  const save = async () => {
    try {
      await api("/api/memories", { body: { content, type } });
      setContent("");
      await reload();
      toast("已新增記憶");
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };
  return (
    <div className="page">
      <div className="page-inner" style={{ maxWidth: 860 }}>
        <h1>記憶</h1>
        <p className="lede">SYNTHESIS 的長期記憶獨立於任何模型提供者。只有你明確同意的內容會被保存；每筆記憶都可檢視、修改、限制外送或永久刪除。</p>
        {settings && !settings.memoryEnabled && <div className="notice warn" style={{ marginBottom: 12 }}><Icon.alert size={16} />記憶目前已停用（設定 → 隱私與記憶）。</div>}
        <div className="card" style={{ display: "grid", gap: 10 }}>
          <div className="row wrap">
            <select className="select" style={{ width: 120 }} value={type} onChange={(e) => setType(e.target.value as MemoryType)} aria-label="記憶類型">
              {Object.entries(TYPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <input className="input grow" placeholder="新增一筆記憶，例如：我偏好以公制單位表示" value={content} maxLength={2000} onChange={(e) => setContent(e.target.value)} onKeyDown={(e) => e.key === "Enter" && content.trim() && !e.nativeEvent.isComposing && void save()} />
            <button className="btn primary" disabled={!content.trim()} onClick={() => void save()}>新增</button>
          </div>
          <div className="tiny muted">在對話中說「請記住：…」也會儲存（需在設定中開啟）。包含身分證字號、金鑰等敏感內容的記憶會自動標記為敏感，且永遠不會傳給雲端模型。</div>
        </div>
        <div className="row wrap" style={{ margin: "20px 0 10px" }}>
          <div className="search grow" style={{ maxWidth: 320 }}>
            <Icon.search size={16} />
            <input className="input" placeholder="篩選記憶" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </div>
          <span className="spacer" />
          <a className="btn sm" href="/api/memories/export"><Icon.download size={15} />匯出 JSON</a>
          <button className="btn sm danger" disabled={!data?.length} onClick={async () => {
            if (!confirm("永久刪除全部記憶？此操作無法復原。")) return;
            const r = await api<{ deleted: number }>("/api/memories", { method: "DELETE" });
            toast(`已刪除 ${r.deleted} 筆記憶`);
            await reload();
          }}><Icon.trash size={15} />全部刪除</button>
        </div>
        {list.length === 0 ? (
          <div className="empty card">{data ? "沒有記憶" : "載入中…"}</div>
        ) : (
          <div className="list">
            {list.map((m) => (
              <div key={m.id} style={{ display: "grid", gap: 6 }}>
                <div className="row wrap">
                  <span className="chip accent">{TYPE[m.type]}</span>
                  {m.sensitivity === "sensitive" && <span className="chip danger"><Icon.shield size={12} />敏感・僅本地</span>}
                  {m.sensitivity !== "sensitive" && !m.allowExternal && <span className="chip"><Icon.shield size={12} />僅本地</span>}
                  <span className="chip">{m.consent === "explicit" ? "明確同意" : m.consent === "confirmed" ? "已確認" : "建議（未啟用）"}</span>
                  <span className="tiny muted">{m.source === "manual" ? "手動新增" : "對話中要求"} · 使用 {m.useCount} 次{m.lastUsedAt ? ` · 最近 ${new Date(m.lastUsedAt).toLocaleDateString()}` : ""}</span>
                </div>
                {editing?.id === m.id ? (
                  <div className="row">
                    <input className="input grow" value={editing.text} onChange={(e) => setEditing({ id: m.id, text: e.target.value })} autoFocus />
                    <button className="btn sm primary" onClick={async () => { await api(`/api/memories/${m.id}`, { method: "PATCH", body: { content: editing.text } }); setEditing(null); await reload(); }}>儲存</button>
                    <button className="btn sm" onClick={() => setEditing(null)}>取消</button>
                  </div>
                ) : (
                  <div>{m.content}</div>
                )}
                <div className="row">
                  <button className="btn sm ghost" onClick={() => setEditing({ id: m.id, text: m.content })}><Icon.edit size={14} />編輯</button>
                  {m.sensitivity !== "sensitive" && (
                    <button className="btn sm ghost" onClick={async () => { await api(`/api/memories/${m.id}`, { method: "PATCH", body: { allowExternal: !m.allowExternal } }); await reload(); }}>
                      <Icon.shield size={14} />{m.allowExternal ? "設為僅本地" : "允許雲端模型使用"}
                    </button>
                  )}
                  <button className="btn sm ghost danger" onClick={async () => { await api(`/api/memories/${m.id}`, { method: "DELETE" }); await reload(); }}><Icon.trash size={14} />刪除</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
