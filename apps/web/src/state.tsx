import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { UserSettings } from "@synthesis/schemas";
import { api } from "./api";

export interface User {
  id: string;
  email: string;
  displayName: string;
}

interface AppState {
  user: User | null;
  ready: boolean;
  allowRegistration: boolean;
  settings: UserSettings | null;
  setUser: (u: User | null) => void;
  refreshSettings: () => Promise<void>;
  updateSettings: (patch: Record<string, unknown>) => Promise<void>;
  theme: "auto" | "light" | "dark";
  setTheme: (t: "auto" | "light" | "dark") => void;
}

const Ctx = createContext<AppState | null>(null);
export const useApp = () => useContext(Ctx)!;

const readTheme = (): "auto" | "light" | "dark" => {
  try {
    const t = localStorage.getItem("synthesis:theme");
    return t === "light" || t === "dark" ? t : "auto";
  } catch {
    return "auto";
  }
};

export function AppProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const [allowRegistration, setAllow] = useState(true);
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [theme, setThemeState] = useState(readTheme);

  useEffect(() => {
    api<{ user: User | null; allowRegistration: boolean }>("/api/auth/me")
      .then((r) => {
        setUser(r.user);
        setAllow(r.allowRegistration);
      })
      .catch(() => setUser(null))
      .finally(() => setReady(true));
    const onUnauth = () => setUser(null);
    window.addEventListener("synthesis:unauthenticated", onUnauth);
    return () => window.removeEventListener("synthesis:unauthenticated", onUnauth);
  }, []);

  const refreshSettings = useCallback(async () => {
    setSettings(await api<UserSettings>("/api/settings"));
  }, []);
  useEffect(() => {
    if (user) void refreshSettings().catch(() => undefined);
    else setSettings(null);
  }, [user, refreshSettings]);

  const updateSettings = useCallback(async (patch: Record<string, unknown>) => {
    setSettings(await api<UserSettings>("/api/settings", { method: "PATCH", body: patch }));
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "auto") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", theme);
    try {
      localStorage.setItem("synthesis:theme", theme);
    } catch {
      /* ignore */
    }
  }, [theme]);

  return <Ctx.Provider value={{ user, ready, allowRegistration, settings, setUser, refreshSettings, updateSettings, theme, setTheme: setThemeState }}>{children}</Ctx.Provider>;
}

/* ───────── toasts ───────── */
type ToastT = { id: number; text: string; kind: "info" | "error" };
let push: ((t: ToastT) => void) | null = null;
let seq = 0;
export function toast(text: string, kind: "info" | "error" = "info") {
  push?.({ id: ++seq, text, kind });
}
export function Toasts() {
  const [items, setItems] = useState<ToastT[]>([]);
  useEffect(() => {
    push = (t) => {
      setItems((p) => [...p.slice(-2), t]);
      setTimeout(() => setItems((p) => p.filter((x) => x.id !== t.id)), 4200);
    };
    return () => {
      push = null;
    };
  }, []);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`toast ${t.kind === "error" ? "error" : ""}`}>{t.text}</div>
      ))}
    </div>
  );
}

/** Simple data hook with reload. */
export function useData<T>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const reload = useCallback(async () => {
    if (!path) return;
    setLoading(true);
    try {
      setData(await api<T>(path));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ...deps]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, loading, reload, setData };
}
