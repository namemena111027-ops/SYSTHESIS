import { useState } from "react";
import { api } from "../api";
import { Mark } from "../icons";
import { useApp, type User } from "../state";

export function Auth() {
  const { setUser, allowRegistration } = useApp();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ user: User }>(`/api/auth/${mode}`, { body: mode === "login" ? { email, password } : { email, password, displayName: name } });
      setUser(r.user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="auth">
      <form className="card" onSubmit={submit} style={{ display: "grid", gap: 14 }}>
        <div>
          <Mark size={40} />
          <h1>{mode === "login" ? "登入 SYNTHESIS Ω" : "建立帳號"}</h1>
          <p className="muted small" style={{ margin: 0 }}>統一認知架構的多模型人工智慧系統</p>
        </div>
        {mode === "register" && (
          <label className="field">
            顯示名稱
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="nickname" maxLength={60} />
          </label>
        )}
        <label className="field">
          電子郵件
          <input className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
        </label>
        <label className="field">
          密碼
          <input className="input" type="password" required minLength={mode === "register" ? 10 : 1} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === "login" ? "current-password" : "new-password"} />
          {mode === "register" && <span className="tiny muted">至少 10 個字元</span>}
        </label>
        {error && <div className="notice danger small" role="alert">{error}</div>}
        <button className="btn primary" disabled={busy} type="submit">{busy ? "處理中…" : mode === "login" ? "登入" : "建立帳號"}</button>
        {allowRegistration && (
          <button type="button" className="btn ghost sm" onClick={() => setMode(mode === "login" ? "register" : "login")}>
            {mode === "login" ? "還沒有帳號？建立帳號" : "已有帳號？登入"}
          </button>
        )}
      </form>
    </div>
  );
}
