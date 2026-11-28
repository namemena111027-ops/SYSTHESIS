import { lazy, StrictMode, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { AppProvider, Toasts, useApp } from "./state";
import { Shell } from "./components/Shell";
import { Chat } from "./pages/Chat";
import { Auth } from "./pages/Auth";
const Settings = lazy(() => import("./pages/Settings").then((m) => ({ default: m.Settings })));
const Memory = lazy(() => import("./pages/Memory").then((m) => ({ default: m.Memory })));
const Models = lazy(() => import("./pages/Models").then((m) => ({ default: m.Models })));
const Evals = lazy(() => import("./pages/Evals").then((m) => ({ default: m.Evals })));
const Projects = lazy(() => import("./pages/Projects").then((m) => ({ default: m.Projects })));
import { Mark } from "./icons";

function usePath() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const on = () => setPath(location.pathname);
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  return path;
}

function Routes() {
  const { user, ready } = useApp();
  const path = usePath();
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
  else if (path.startsWith("/memory")) page = <Memory />;
  else if (path.startsWith("/models")) page = <Models />;
  else if (path.startsWith("/evals")) page = <Evals />;
  else if (path.startsWith("/projects")) page = <Projects id={project} />;
  else page = <div className="page"><div className="empty">找不到頁面</div></div>;
  return (
    <Shell path={path}>
      <Suspense fallback={<div className="page"><div className="empty"><span className="spinner" /></div></div>}>{page}</Suspense>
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
