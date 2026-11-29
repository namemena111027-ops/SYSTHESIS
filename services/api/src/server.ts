import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import { existsSync } from "node:fs";
import path from "node:path";
import { ZodError } from "zod";
import type { App } from "./app.js";
import { SESSION_COOKIE, SESSION_TTL_DAYS, type SessionUser } from "./auth/auth.js";
import { HttpError } from "./lib/util.js";
import { registerApiRoutes } from "./routes/api.js";
import { searchRoutes } from "./routes/search.js";

declare module "fastify" {
  interface FastifyRequest {
    user: SessionUser | null;
  }
}

/** Custom header required on state-changing API calls: browsers cannot send it cross-site without a CORS preflight, which this server never grants. */
export const CSRF_HEADER = "x-synthesis-request";

export async function buildServer(app: App): Promise<FastifyInstance> {
  const f = Fastify({
    logger: app.config.env === "test" ? false : { level: process.env.LOG_LEVEL ?? "info", redact: ["req.headers.cookie", "req.headers.authorization"] },
    bodyLimit: 4 * 1024 * 1024,
    trustProxy: process.env.TRUST_PROXY === "1",
  });
  f.decorateRequest("user", null);

  await f.register(cookie);
  await f.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:", "blob:"],
        mediaSrc: ["'self'", "blob:"],
        fontSrc: ["'self'", "data:"],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        upgradeInsecureRequests: app.config.cookieSecure ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
  });
  await f.register(rateLimit, { global: true, max: 600, timeWindow: "1 minute" });
  await f.register(multipart, { limits: { fileSize: 50 * 1024 * 1024, files: 1 } });

  f.addHook("onRequest", async (req, reply) => {
    if (!req.url.startsWith("/api/")) return;
    const token = req.cookies[SESSION_COOKIE];
    req.user = await app.auth.userForToken(token);
    const open = req.url.startsWith("/api/auth/") || req.url === "/api/health";
    if (!open && !req.user) return reply.code(401).send({ error: "需要登入", code: "unauthenticated" });
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      if (req.headers[CSRF_HEADER] !== "1") return reply.code(403).send({ error: "缺少請求驗證標頭", code: "csrf" });
      const origin = req.headers.origin;
      if (origin && app.config.publicOrigin && origin !== app.config.publicOrigin) return reply.code(403).send({ error: "來源不符", code: "origin" });
    }
  });

  f.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) return reply.code(400).send({ error: "請求格式錯誤", issues: err.issues.slice(0, 5) });
    const e = err as Error & { statusCode?: number; code?: string };
    const status = e instanceof HttpError ? e.statusCode : (e.statusCode ?? 500);
    if (status >= 500) req.log.error(err);
    reply.code(status).send({ error: status >= 500 && app.config.env === "production" ? "伺服器錯誤" : e.message, code: e.code ?? "error" });
  });

  await registerApiRoutes(f, app);
  searchRoutes(f, app);

  if (app.config.webDist && existsSync(path.join(app.config.webDist, "index.html"))) {
    // Files are resolved per request (wildcard), so a rebuilt bundle with new hashed names is served without a restart.
    await f.register(fastifyStatic, {
      root: app.config.webDist,
      prefix: "/",
      wildcard: true,
      index: "index.html",
      setHeaders: (res, filePath) => {
        res.header("cache-control", /[\\/]assets[\\/]/.test(filePath) ? "public, max-age=31536000, immutable" : "no-cache");
      },
    });
    f.setNotFoundHandler((req, reply) => {
      // Never answer a missing asset or API route with the HTML shell (MIME confusion).
      if (req.url.startsWith("/api/") || req.url.startsWith("/assets/") || /\.[a-z0-9]{2,5}(\?|$)/i.test(req.url)) return reply.code(404).send({ error: "not found" });
      return reply.header("cache-control", "no-cache").type("text/html").sendFile("index.html");
    });
  }
  return f;
}

export function setSessionCookie(reply: FastifyReply, token: string, secure: boolean) {
  reply.setCookie(SESSION_COOKIE, token, { httpOnly: true, secure, sameSite: "lax", path: "/", maxAge: SESSION_TTL_DAYS * 86400 });
}

export function requireUser(req: FastifyRequest): SessionUser {
  if (!req.user) throw new HttpError(401, "需要登入");
  return req.user;
}
