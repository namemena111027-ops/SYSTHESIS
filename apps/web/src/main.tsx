import { lazy, startTransition, StrictMode, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { AppProvider, Toasts, useApp } from "./state";
import { Shell } from "./components/Shell";
import { Chat } from "./pages/Chat";
import { Auth } from "./pages/Auth";
const loaders = {
  settings: () => import("./pages/Settings"),
  memory: () => import("./pages/Memory"),
  models: () => import("./pages/Models"),
  evals: () => import("./pages/Evals"),
  projects: () => import("./pages/Projects"),
  search: () => import("./pages/Search"),
};
const Settings = lazy(() => loaders.settings().then((m) => ({ default: m.Settings })));
const Memory = lazy(() => loaders.memory().then((m) => ({ default: m.Memory })));
const Models = lazy(() => loaders.models().then((m) => ({ default: m.Models })));
const Evals = lazy(() => loaders.evals().then((m) => ({ default: m.Evals })));
const Projects = lazy(() => loaders.projects().then((m) => ({ default: m.Projects })));
const Search = lazy(() => loaders.search().then((m) => ({ default: m.Search })));

/** Frame-by-frame review showed a blank page flash on first navigation: prefetch page chunks when idle. */
function usePrefetchPages(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const run = () => Object.values(loaders).forEach((l) => void l().catch(() => undefined));
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    if (ric) ric(run, { timeout: 3000 });
    else setTimeout(run, 1500);
  }, [enabled]);
}

/** Show a spinner only if loading is actually slow (avoids a flash of loading UI). */
function DelayedFallback() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShow(true), 300);
    return () => clearTimeout(t);
  }, []);
  return <div className="page" aria-busy="true">{show && <div className="empty"><span className="spinner" /></div>}</div>;
}
import { Mark } from "./icons";

function usePath() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    // A transition keeps the current page visible until the next (lazy) page is ready.
    const on = () => startTransition(() => setPath(location.pathname));
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  return path;
}

function Routes() {
  const { user, ready } = useApp();
  const path = usePath();
  usePrefetchPages(!!user);
  if (!ready)
    return (
      <div className="auth" aria-busy="true">
        <Mark size={44} />
      </div>
    );
  if (!user) return <Auth />;
  const conv = path.match(/^\/c\/([\w-]+)/)?.[1] ?? null;
  const project = path.match(/^\/projects\/([\w-]+)/)?.[1] ?? null;
  let page;
  if (path === "/" || conv) page = <Chat key={conv ?? "home"} conversationId={conv} />;
  else if (path.startsWith("/settings")) page = <Settings />;
  else if (path.startsWith("/search")) page = <Search />;
  else if (path.startsWith("/memory")) page = <Memory />;
  else if (path.startsWith("/models")) page = <Models />;
  else if (path.startsWith("/evals")) page = <Evals />;
  else if (path.startsWith("/projects")) page = <Projects id={project} />;
  else page = <div className="page"><div className="empty">找不到頁面</div></div>;
  return (
    <Shell path={path}>
      <Suspense fallback={<DelayedFallback />}>{page}</Suspense>
    </Shell>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppProvider>
      <Routes />
      <Toasts />
    </AppProvider>
  </StrictMode>,
);
