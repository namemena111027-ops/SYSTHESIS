import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ConversationSummary } from "@synthesis/schemas";
import { api, navigate } from "../api";
import { Icon, Mark } from "../icons";
import { toast, useApp } from "../state";

const NAV = [
  { to: "/search", label: "Ω Search", icon: Icon.search },
  { to: "/projects", label: "專案與知識庫", icon: Icon.folder },
  { to: "/memory", label: "記憶", icon: Icon.memory },
  { to: "/models", label: "模型觀測台", icon: Icon.gauge },
  { to: "/evals", label: "評測實驗室", icon: Icon.flask },
  { to: "/settings", label: "設定", icon: Icon.settings },
];

function groupOf(c: ConversationSummary): string {
  if (c.pinned) return "已釘選";
  const d = (Date.now() - new Date(c.updatedAt).getTime()) / 86400000;
  return d < 1 ? "今天" : d < 7 ? "過去 7 天" : d < 30 ? "過去 30 天" : "更早";
}

export function Shell({ path: routePath, children }: { path: string; children: ReactNode }) {
  // The chat view may soft-replace the URL when it creates a conversation mid-stream
  // (no remount); track the real location so the sidebar highlight stays correct.
  const [path, setPath] = useState(routePath);
  useEffect(() => setPath(routePath), [routePath]);
  const { user, setUser, theme, setTheme } = useApp();
  const [convs, setConvs] = useState<ConversationSummary[]>([]);
  const [q, setQ] = useState("");
  const [drawer, setDrawer] = useState(false);
  const [menu, setMenu] = useState<string | null>(null);
  const searchTimer = useRef<number | undefined>(undefined);

  const load = async (query = q) => {
    try {
      setConvs(await api<ConversationSummary[]>(`/api/conversations${query.trim() ? `?q=${encodeURIComponent(query.trim())}` : ""}`));
    } catch {
      /* list is non-critical */
    }
  };
  useEffect(() => {
    void load();
    const on = () => {
      setPath(location.pathname);
      void load();
    };
    window.addEventListener("synthesis:conversations-changed", on);
    return () => window.removeEventListener("synthesis:conversations-changed", on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => setDrawer(false), [path]);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [menu]);

  const go = (to: string) => (e: React.MouseEvent) => {
    e.preventDefault();
    navigate(to);
  };
  const groups = convs.reduce<Record<string, ConversationSummary[]>>((acc, c) => {
    (acc[groupOf(c)] ??= []).push(c);
    return acc;
  }, {});
  const order = ["已釘選", "今天", "過去 7 天", "過去 30 天", "更早"];
  const act = async (c: ConversationSummary, action: "rename" | "pin" | "archive" | "delete") => {
    setMenu(null);
    try {
      if (action === "rename") {
        const title = prompt("重新命名對話", c.title);
        if (title?.trim()) await api(`/api/conversations/${c.id}`, { method: "PATCH", body: { title: title.trim() } });
      } else if (action === "pin") await api(`/api/conversations/${c.id}`, { method: "PATCH", body: { pinned: !c.pinned } });
      else if (action === "archive") {
        await api(`/api/conversations/${c.id}`, { method: "PATCH", body: { archived: true } });
        toast("已封存對話");
      } else if (action === "delete") {
        if (!confirm(`確定要永久刪除「${c.title}」？此操作無法復原。`)) return;
        await api(`/api/conversations/${c.id}`, { method: "DELETE" });
        toast("已刪除對話");
        if (path === `/c/${c.id}`) navigate("/");
      }
      await load();
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };

  return (
    <div className="app" data-drawer={drawer ? "open" : "closed"}>
      <aside className="sidebar" aria-label="側邊欄">
        <div className="brand">
          <Mark className="mark" />
          <span>SYNTHESIS Ω</span>
          <span className="spacer" />
          <button className="icon-btn sm" aria-label={theme === "dark" ? "切換為淺色" : "切換為深色"} title="切換外觀" onClick={() => setTheme(theme === "dark" ? "light" : theme === "light" ? "auto" : "dark")}>
            {theme === "dark" ? <Icon.moon size={16} /> : theme === "light" ? <Icon.sun size={16} /> : <Icon.sparkle size={16} />}
          </button>
        </div>
        <a href="/" className="nav-item" onClick={go("/")} aria-current={path === "/" ? "page" : undefined}>
          <Icon.plus size={18} /> 新對話
        </a>
        <div className="search">
          <Icon.search size={16} />
          <input
            className="input"
            placeholder="搜尋對話"
            aria-label="搜尋對話"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              window.clearTimeout(searchTimer.current);
              const v = e.target.value;
              searchTimer.current = window.setTimeout(() => void load(v), 250);
            }}
          />
        </div>
        {NAV.map((n) => (
          <a key={n.to} href={n.to} className="nav-item" onClick={go(n.to)} aria-current={path.startsWith(n.to) ? "page" : undefined}>
            <n.icon size={18} /> {n.label}
          </a>
        ))}
        <nav className="conv-list" aria-label="對話列表">
          {order
            .filter((g) => groups[g]?.length)
            .map((g) => (
              <div key={g}>
                <div className="conv-group">{g}</div>
                {groups[g]!.map((c) => (
                  <div key={c.id} className="conv-item" aria-current={path === `/c/${c.id}` ? "page" : undefined} onClick={() => navigate(`/c/${c.id}`)} role="link" tabIndex={0} onKeyDown={(e) => e.key === "Enter" && navigate(`/c/${c.id}`)}>
                    <span className="title">{c.title}</span>
                    <span style={{ position: "relative" }}>
                      <button
                        className="icon-btn sm more"
                        aria-label="對話選項"
                        aria-expanded={menu === c.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          setMenu(menu === c.id ? null : c.id);
                        }}
                      >
                        <Icon.more size={16} />
                      </button>
                      {menu === c.id && (
                        <div className="menu" style={{ right: 0, top: "calc(100% + 4px)", minWidth: 180, transformOrigin: "top right" }} onClick={(e) => e.stopPropagation()}>
                          <button className="menu-item" onClick={() => void act(c, "rename")}><Icon.edit size={16} />重新命名</button>
                          <button className="menu-item" onClick={() => void act(c, "pin")}><Icon.pin size={16} />{c.pinned ? "取消釘選" : "釘選"}</button>
                          <a className="menu-item" href={`/api/conversations/${c.id}/export`}><Icon.download size={16} />匯出 Markdown</a>
                          <button className="menu-item" onClick={() => void act(c, "archive")}><Icon.archive size={16} />封存</button>
                          <button className="menu-item" style={{ color: "var(--danger)" }} onClick={() => void act(c, "delete")}><Icon.trash size={16} />刪除</button>
                        </div>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            ))}
          {!convs.length && <div className="tiny muted" style={{ padding: "16px 10px" }}>{q ? "找不到符合的對話" : "還沒有對話"}</div>}
        </nav>
        <div className="row user-row">
          <span className="avatar">{(user?.displayName ?? "?").slice(0, 1).toUpperCase()}</span>
          <span className="grow small ellipsis">{user?.displayName}<br /><span className="tiny muted">{user?.email}</span></span>
          <button
            className="icon-btn sm"
            aria-label="登出"
            title="登出"
            onClick={async () => {
              await api("/api/auth/logout", { body: {} }).catch(() => undefined);
              setUser(null);
              navigate("/");
            }}
          >
            <Icon.logout size={16} />
          </button>
        </div>
      </aside>
      <div className="scrim" onClick={() => setDrawer(false)} aria-hidden="true" />
      <main className="main">
        <div className="topbar">
          <button className="icon-btn" aria-label="開啟側邊欄" onClick={() => setDrawer(true)}>
            <Icon.menu size={20} />
          </button>
          <span className="row grow" style={{ justifyContent: "center", fontWeight: 600, letterSpacing: "0.12em", fontSize: 13 }}>SYNTHESIS Ω</span>
          <button className="icon-btn" aria-label="新對話" onClick={() => navigate("/")}>
            <Icon.plus size={20} />
          </button>
        </div>
        {children}
      </main>
    </div>
  );
}
