/**
 * Cruscotto Italia MCP Server
 *
 * Worker entrypoint. Esporta:
 *  - GET  /             → info banner (HTML)
 *  - GET  /mcp          → MCP server-sent events endpoint
 *  - POST /mcp          → MCP JSON-RPC endpoint
 *  - GET  /health       → health check (per CI/monitoring)
 *  - GET  /admin/*      → admin routes (cache purge, etc.) — auth required
 *
 * Architettura: vedi DESIGN.md § 1.2
 */

import { handleMcp } from "./mcp.js";
import {
  applyMcpCors,
  isAllowedMcpOrigin,
  rejectMcpOrigin,
} from "./lib/http-origin.js";
import { handleHealth, handleInfo, handleAdmin, handleDataAnncsuFull, handleDataSkill } from "./http.js";
import { rateLimit, tryConsume, http429 } from "./lib/ratelimit.js";

export interface Env {
  DATA_BASE_URL: string;
  CACHE: KVNamespace;
  MCP_ANALYTICS: AnalyticsEngineDataset;
  MCP_RATE_LIMITER: RateLimit;
  LOG_LEVEL: string;
  CACHE_TTL_SECONDS: string;
  RATE_LIMIT_RPM: string;
  /** Origini browser autorizzate per /mcp, separate da virgola. */
  MCP_ALLOWED_ORIGINS?: string;
  MCP_ALLOW_LOCAL_ORIGINS?: string;
  ADMIN_TOKEN?: string;
  DATA_BASIC_AUTH?: string;
  /** Iniettati da `npm run deploy` (--var): tree hash di worker/ e istante di build. */
  BUILD_TREE?: string;
  BUILD_TIME?: string;
}
async function routeRequest(
  req: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  const url = new URL(req.url);

  // CORS preflight (frontend statico chiamerà /mcp da altro dominio)
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version, X-Search-Selected",
        "Access-Control-Max-Age": url.pathname === "/mcp" ? "600" : "86400",
      },
    });
  }

  // Rate limit (escluso health)
  if (url.pathname !== "/health") {
    const limited = await rateLimit(req, env);
    if (limited) return limited;
  }

  // Routing
  try {
    if (url.pathname === "/" || url.pathname === "/info") {
      return handleInfo(req, env);
    }
    if (url.pathname === "/health") {
      return handleHealth(req, env);
    }
    if (url.pathname === "/mcp") {
      // HEAD e GET senza text/event-stream: stessa risposta della radice
      // (controlli di raggiungibilita, es. data.europa.eu). GET SSE e
      // gli altri metodi diversi da POST restano a handleMcp (405).
      const accept = req.headers.get("Accept") || "";
      if (req.method === "HEAD" || (req.method === "GET" && !accept.includes("text/event-stream"))) {
        const info = await handleInfo(req, env);
        if (req.method === "HEAD") {
          return new Response(null, { status: info.status, headers: info.headers });
        }
        return info;
      }
      return handleMcp(req, env, ctx);
    }
    if (url.pathname.startsWith("/admin/")) {
      return handleAdmin(req, env);
    }
    // Pass-through R2 per shard ANNCSU FULL (Opzione C):
    // /data/anncsu_full/<istat>.json → R2 anncsu_full/<istat>.json
    // Solo questo path è esposto, non l'intero bucket.
    const annFullMatch = url.pathname.match(/^\/data\/anncsu_full\/(\d{6})\.json$/);
    if (annFullMatch && req.method === "GET") {
      // CERT-AgID-VA-02 #2: passthrough pesante (shard fino a ~50MB) -> costo 10
      if (!(await tryConsume(req, env, 9))) return http429(env);
      return handleDataAnncsuFull(annFullMatch[1], env);
    }
    // Skills (file di documentazione zippati, R2 prefix 'skills/'):
    // /skills/<name>.zip → R2 skills/<name>.zip
    // Validazione: alfanumerico, '-', '.', con suffisso .zip (no path traversal).
    const skillMatch = url.pathname.match(/^\/skills\/([a-zA-Z0-9._-]+\.zip)$/);
    if (skillMatch && req.method === "GET") {
      return handleDataSkill(skillMatch[1], env);
    }
    return new Response("Not Found", { status: 404 });
  } catch (err) {
    console.error("Unhandled error:", err);
    return new Response(
      JSON.stringify({ error: "internal_error", message: String(err) }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}

export default {
  async fetch(
    req: Request,
    env: Env,
    ctx: ExecutionContext
  ): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname !== "/mcp") {
      return routeRequest(req, env, ctx);
    }

    if (!isAllowedMcpOrigin(
      req,
      env.MCP_ALLOWED_ORIGINS,
      env.MCP_ALLOW_LOCAL_ORIGINS === "true"
    )) {
      return rejectMcpOrigin();
    }

    let response: Response;

    try {
      response = await routeRequest(req, env, ctx);
    } catch (err) {
      console.error("Unhandled MCP transport error:", err);
      response = new Response(
        JSON.stringify({ error: "internal_error" }),
        {
          status: 500,
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          },
        }
      );
    }

    return applyMcpCors(
      response,
      req.headers.get("origin")
    );
  },
} satisfies ExportedHandler<Env>;
