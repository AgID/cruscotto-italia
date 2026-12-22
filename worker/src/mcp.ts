/**
 * MCP server implementation.
 *
 * Espone tutti i tool definiti in src/tools/*.ts come MCP tools standard.
 * Usa il pattern JSON-RPC 2.0 over HTTP (Streamable HTTP transport).
 *
 * Per il MVP supporta solo POST /mcp con singola richiesta JSON-RPC.
 * Streaming SSE può essere aggiunto in v0.2.
 */

import type { Env } from "./index.js";
import { tools, READ_ONLY_ANNOTATIONS, type ToolName } from "./tools/index.js";
import { tryConsume } from "./lib/ratelimit.js";
import { ValidationError } from "./lib/validate.js";
import { normalizeArgs, validateInputSchema } from "./lib/input-schema.js";
import { BodyTooLargeError, readMcpJson } from "./lib/http-body.js";
import { acceptsJson, isJsonContentType } from "./lib/http-headers.js";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const DEFAULT_PROTOCOL_VERSION = "2025-11-25";

// CERT-AgID-VA-02 #2: costo per tool (token consumati dal rate limiter).
const TOOL_COST: Record<string, number> = {
  comune_dashboard: 10,
  mcp_info: 2,
  anncsu_civico_search: 5,
  censimento_sezione_search: 3,
  search: 5,
  fetch: 5,
};

const SERVER_INSTRUCTIONS = `MCP Cruscotto Italia — dati aperti dei 7.918 comuni. Tool: search_comune (nome→ISTAT), comune_kpi, comune_dashboard (25 sezioni), anncsu_civico_search (civici georeferenziati).

GEOCODING CATASTALE (indirizzo → foglio/particella): il catasto NON è un tool; i dati sono file statici da elaborare lato client (point-in-polygon), mai lato server. Procedura:
1) search_comune per l'ISTAT;
2) anncsu_civico_search per le coordinate del civico (lon, lat);
3) scarica le particelle: GET https://cruscotto-italia.dati.gov.it/data/catasto_full/<ISTAT>_ple.geojson.gz (gzip; Roma è split per foglio, senza monolitico);
4) trova la particella che CONTIENE il punto (ray-casting) e leggi NATIONALCADASTRALREFERENCE (es. G273_0025D0.2365 → BELFIORE G273, foglio 0025D0, particella 2365). Non comporre il codice foglio a mano: leggilo dalla feature.
Gli endpoint /data/ hanno CORS aperto (Access-Control-Allow-Origin: *): scaricabili anche da browser.`;

function negotiateProtocolVersion(requested: unknown): string {
  if (typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)) {
    return requested;
  }
  return DEFAULT_PROTOCOL_VERSION;
}

export async function handleMcp(
  req: Request,
  env: Env,
  _ctx: ExecutionContext
): Promise<Response> {
  if (req.method !== "POST") {
    return new Response("Use POST with JSON-RPC payload", { status: 405 });
  }

  // Verifica gli header prima della lettura del corpo HTTP.
  if (!isJsonContentType(req.headers.get("content-type"))) {
    return new Response("Unsupported media type", {
      status: 415,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  if (!acceptsJson(req.headers.get("accept"))) {
    return new Response("Not acceptable", {
      status: 406,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  let body: unknown;

  try {
    body = await readMcpJson(req);
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return new Response("Request body too large", {
        status: 413,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    return rpcError(null, -32700, "Parse error");
  }

  if (!isJsonRpcRequest(body)) {
    return rpcError(null, -32600, "Invalid Request");
  }

  // Streamable HTTP (spec 2025-06-18+): dopo initialize il client invia
  // MCP-Protocol-Version su ogni richiesta. Se presente e non supportata,
  // la spec richiede 400 (niente downgrade silenzioso). Se assente si
  // assume la versione negoziata in initialize.
  const hdrVersion = req.headers.get("mcp-protocol-version");
  if (
    body.method !== "initialize" &&
    hdrVersion !== null &&
    !SUPPORTED_PROTOCOL_VERSIONS.includes(hdrVersion)
  ) {
    if (body.id === undefined) {
      return new Response(null, {
        status: 400,
        headers: {
          "Cache-Control": "no-store",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    return rpcError(
      body.id,
      -32600,
      "Unsupported MCP-Protocol-Version",
      { supported: SUPPORTED_PROTOCOL_VERSIONS },
      400
    );
  }

  // Le notifiche JSON-RPC non hanno un identificativo e non
  // devono generare una risposta JSON-RPC. Il server stateless
  // non mantiene operazioni o sessioni da aggiornare.
  // Non eseguire metodi applicativi inviati senza identificativo.
  if (body.id === undefined) {
    return new Response(null, {
      status: 202,
      headers: {
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  switch (body.method) {
    case "initialize": {
      const requestedVersion = (body.params as { protocolVersion?: unknown } | undefined)?.protocolVersion;
      const negotiatedVersion = negotiateProtocolVersion(requestedVersion);
      return rpcOk(body.id, {
        protocolVersion: negotiatedVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "cruscotto-italia-mcp", version: "0.21.8" },
        instructions: SERVER_INSTRUCTIONS,
      });
    }

    case "tools/list":
      return rpcOk(body.id, {
        tools: Object.entries(tools).map(([name, def]) => {
          const t: Record<string, unknown> = {
            name,
            description: def.description,
            inputSchema: def.inputSchema,
            annotations: { ...READ_ONLY_ANNOTATIONS, ...(def.annotations ?? {}) },
          };
          if (def.outputSchema) {
            t.outputSchema = def.outputSchema;
          }
          return t;
        }),
      });

    case "tools/call": {
      // Uso improprio dei tool dati come keep-alive. Regola pubblicata in
      // about.html, sezione Accesso: "Controlli di disponibilita': usare
      // /health, non sono ammessi controlli ripetuti sui tool dati".
      // La lista arriva dal secret KEEPALIVE_DENY_IPS, mai dal repo.
      // initialize e tools/list restano permessi di proposito.
      const denyRaw = (env as unknown as { KEEPALIVE_DENY_IPS?: string }).KEEPALIVE_DENY_IPS ?? "";
      if (denyRaw) {
        const callerIp = req.headers.get("cf-connecting-ip") ?? "";
        const denyList = denyRaw.split(",").map((x) => x.trim()).filter(Boolean);
        if (callerIp && denyList.includes(callerIp)) {
          return rpcError(
            body.id ?? null,
            -32000,
            "Controlli di disponibilita' ripetuti sui tool dati non sono ammessi: " +
            "usare https://cruscotto-italia-mcp.agid.workers.dev/health . " +
            "Regole: https://cruscotto-italia.dati.gov.it/about.html#accesso-mcp . " +
            "Contatto: dati@agid.gov.it | " +
            "Repeated availability checks on data tools are not allowed: use /health instead."
          );
        }
      }
      const params = body.params;

      if (!params || !isRegisteredToolName(params.name)) {
        return rpcError(body.id ?? null, -32602, "Unknown tool");
      }

      const tool = tools[params.name];

      const rawArgs = params.arguments === undefined
        ? {}
        : params.arguments;

      if (!isPlainObject(rawArgs)) {
        return rpcError(
          body.id ?? null,
          -32602,
          "Invalid params: arguments must be an object"
        );
      }
      // Null facoltativi e interi in formato testo: vedi normalizeArgs.
      const args = normalizeArgs(rawArgs, tool.inputSchema);

      // Applica i vincoli dichiarati nello schema prima del consumo
      // della quota aggiuntiva e dell'esecuzione del tool.
      const validation = validateInputSchema(args, tool.inputSchema);

      if (validation.kind === "unsupported") {
        _ctx.waitUntil(trackToolCall(req, env, params.name, args, "error"));
        return rpcError(
          body.id ?? null,
          -32603,
          "Internal error"
        );
      }

      if (validation.kind === "invalid") {
        _ctx.waitUntil(trackToolCall(req, env, params.name, args, "validation_error"));
        return rpcError(
          body.id ?? null,
          -32602,
          `Invalid params: ${validation.message} for tool '${params.name}'`
        );
      }
      const cost = TOOL_COST[params.name] ?? 1;
      if (cost > 1 && !(await tryConsume(req, env, cost - 1))) {
        return rpcError(
          body.id ?? null,
          -32000,
          `rate_limited: tool '${params.name}' (costo ${cost}) supera il limite per minuto`
        );
      }
      try {
        const result = await tool.handler(args, env);
        _ctx.waitUntil(trackToolCall(req, env, params.name, args, "ok"));
        // Risultati applicativi negativi ({error: "..."} restituiti dal
        // handler, es. comune non trovato) -> isError:true (spec MCP), senza
        // structuredContent: non sono conformi all'outputSchema del tool.
        const isAppError = isPlainObject(result) && typeof result.error === "string";
        const responsePayload: Record<string, unknown> = {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        };
        if (isAppError) {
          responsePayload.isError = true;
          return rpcOk(body.id, responsePayload);
        }
        // structuredContent (spec 2025-06-18) per ogni tool che dichiara un
        // outputSchema. `search` e `fetch` lo richiedono comunque per il
        // connector ChatGPT: https://developers.openai.com/api/docs/mcp
        const isOpenAICompat = params.name === "search" || params.name === "fetch";
        if (tool.outputSchema || isOpenAICompat) {
          responsePayload.structuredContent = result;
        }
        return rpcOk(body.id, responsePayload);
      } catch (err) {
        // Distinguo validation error (CERT-AgID rec.1+4) da tool error
        // generico per consentire monitoraggio mirato dei tentativi di
        // input non validi (possibili attacchi SSRF/injection).
        // Classificazione per tipo (ValidationError), non per testo del
        // messaggio: riformulare un messaggio non cambia la categoria.
        const errMsg = err instanceof Error ? err.message : String(err);
        const isValidationError = err instanceof ValidationError;
        const trackStatus = isValidationError ? "validation_error" : "error";
        _ctx.waitUntil(trackToolCall(req, env, params.name, args, trackStatus));
        if (isValidationError) {
          // Codice -32602 = Invalid params (JSON-RPC standard)
          return rpcError(body.id ?? null, -32602, `Invalid params: ${errMsg.slice(0, 300)}`);
        }
        return rpcError(body.id ?? null, -32000, `Tool error: ${errMsg}`);
      }
    }

    case "ping":
      return rpcOk(body.id, {});

    default:
      return rpcError(body.id ?? null, -32601, `Method not found: ${body.method}`);
  }
}

/**
 * Analytics tracking via Cloudflare Analytics Engine — privacy AgID-compliant.
 *
 * Datapoint: blobs = [toolName, istat, client, status, term]
 *   - term valorizzato solo per search_comune (slug normalizzato, max 40 char)
 * Nessun IP, nessun UA grezzo: dati anonimi non personali (la retention 7gg
 * della privacy policy si applica ai soli dati di navigazione con identificativi;
 * AE conserva ~90gg, gestito da Cloudflare, append-only).
 * Migrato da KV l'11/06/2026: le PUT KV saturavano il free tier (1000/giorno).
 */
async function trackToolCall(
  req: Request,
  env: Env,
  toolName: string,
  args: Record<string, unknown>,
  status: "ok" | "error" | "validation_error"
): Promise<void> {
  try {
    const ua = (req.headers.get("user-agent") || "").toLowerCase();
    let client = "other";
    if (ua.includes("claude")) client = "claude";
    else if (ua.includes("chatgpt") || ua.includes("openai")) client = "chatgpt";
    else if (ua.includes("cursor")) client = "cursor";
    // Agenti che si dichiarano (bot, crawler, archivi open data): si registra
    // una etichetta di CATEGORIA, mai il nome del progetto o il contatto
    // presenti nello user-agent. Nei blob AE non vanno identificativi: la
    // retention e di circa 90 giorni e non e purgabile.
    else if (/bot|crawler|spider|harvest|raccolta|archivio/.test(ua)) client = "bot-dichiarato";
    // Runtime HTTP generico, stessa famiglia di python/node/curl.
    else if (ua.includes("java")) client = "java";
    else if (ua.includes("python") || ua.includes("requests") || ua.includes("httpx")) client = "python";
    else if (ua.includes("node") || ua.includes("undici")) client = "node";
    else if (ua.includes("curl") || ua.includes("wget")) client = "curl";
    else if (ua.includes("mozilla")) client = "browser";

    const istatRaw = (args.istat ?? args.codice_istat ?? args.istat_code ?? "") as string;
    const istat = typeof istatRaw === "string" && /^\d{6}$/.test(istatRaw) ? istatRaw : "_";

    let term = "";
    // Termine loggato solo a selezione avvenuta per il browser (header dal
    // frontend al click sulla suggestion): evita i prefissi del type-ahead.
    // I client MCP (claude/chatgpt/curl/...) non "cliccano": loggano alla chiamata.
    const selected = req.headers.get("x-search-selected") === "1";
    if (toolName === "search_comune" && (client !== "browser" || selected)) {
      const termRaw = (args.nome ?? args.q ?? args.query ?? "") as string;
      if (typeof termRaw === "string" && termRaw.length > 0) {
        const slug = termRaw.toLowerCase()
          .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 40);
        if (slug.length >= 2) term = slug;
      }
    }

    env.MCP_ANALYTICS.writeDataPoint({
      blobs: [toolName, istat, client, status, term],
      doubles: [1],
      indexes: [toolName],
    });
  } catch {
    // Non-bloccante: errori silenziosi
  }
}

/**
 * MCP request IDs are strings or integers.
 * An omitted ID identifies a notification.
 */
function isValidRequestId(value: unknown): value is string | number {
  return typeof value === "string" ||
    (typeof value === "number" && Number.isInteger(value));
}

/**
 * Validate the untrusted JSON-RPC envelope before dispatch.
 * Method-specific validation remains the responsibility of the dispatcher.
 */
function isJsonRpcRequest(value: unknown): value is JsonRpcRequest {
  if (!isPlainObject(value)) {
    return false;
  }

  return value.jsonrpc === "2.0" &&
    typeof value.method === "string" &&
    value.method.length > 0 &&
    (value.id === undefined || isValidRequestId(value.id)) &&
    (value.params === undefined || isPlainObject(value.params));
}

/**
 * Only explicitly registered tools may be dispatched.
 */
function isRegisteredToolName(value: unknown): value is ToolName {
  return typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(tools, value);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function rpcOk(id: string | number | null | undefined, result: unknown): Response {
  const payload: JsonRpcResponse = { jsonrpc: "2.0", id: id ?? null, result };
  return new Response(JSON.stringify(payload), {
    headers: {
      "Content-Type": "application/json",
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "private, max-age=60",
    },
  });
}

function rpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
  httpStatus = 200
): Response {
  const payload: JsonRpcResponse = { jsonrpc: "2.0", id, error: { code, message, data } };
  return new Response(JSON.stringify(payload), {
    status: httpStatus,
    headers: {
      "Content-Type": "application/json",
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    },
  });
}
