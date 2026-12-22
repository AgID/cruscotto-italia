/**
 * Tolleranze verso i client MCP, apertura CORS e confine degli errori.
 * Test offline: handler simulati, nessun accesso alla rete.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import worker from "../../worker/src/index.js";
import type { Env } from "../../worker/src/index.js";
import { normalizeArgs } from "../../worker/src/lib/input-schema.js";
import { tools, type ToolName } from "../../worker/src/tools/index.js";

const env = {
  DATA_BASE_URL: "https://example.invalid/data",
  LOG_LEVEL: "error",
  CACHE_TTL_SECONDS: "0",
  RATE_LIMIT_RPM: "60",
  MCP_ANALYTICS: { writeDataPoint: () => undefined },
  MCP_RATE_LIMITER: { limit: async () => ({ success: true }) },
  CACHE: {
    get: async () => null,
    put: async () => undefined,
    list: async () => ({ keys: [] }),
    delete: async () => undefined,
  },
} as unknown as Env;

const ctx = {
  waitUntil: () => undefined,
  passThroughOnException: () => undefined,
} as unknown as ExecutionContext;

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => {
    throw new Error("Accesso alla rete non previsto");
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function post(body: string, headers: Record<string, string> = {}) {
  return worker.fetch(
    new Request("https://mcp.test/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body,
    }),
    env,
    ctx
  );
}

async function callTool(name: ToolName, args: Record<string, unknown>) {
  const handler = vi.spyOn(tools[name], "handler").mockResolvedValue({});
  const res = await post(JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
  }));
  return { handler, json: (await res.json()) as any };
}

type Caso = [string, ToolName, Record<string, unknown>, Record<string, unknown>];

const accettati: Caso[] = [
  ["limite testuale", "search_comune", { query: "Lecce", limit: "10" }, { query: "Lecce", limit: 10 }],
  ["limite testuale con spazi", "search_comune", { query: "Lecce", limit: " 10 " }, { query: "Lecce", limit: 10 }],
  ["limite nullo", "search_comune", { query: "Lecce", limit: null }, { query: "Lecce" }],
  ["facoltativi nulli", "anncsu_civico_search",
    { istat_code: "075035", odonimo: null, civico: null, limit: null }, { istat_code: "075035" }],
  ["denominazione nulla", "comune_kpi",
    { istat_code: "075035", denominazione: null }, { istat_code: "075035" }],
  ["ranking con interi testuali", "censimento_sezione_search",
    { istat_code: "075035", var_name: "P1", denominator_var: null, top: "10", min_pop: "0" },
    { istat_code: "075035", var_name: "P1", top: 10, min_pop: 0 }],
];

describe("tolleranze sugli argomenti", () => {
  it.each(accettati)("accetta: %s (%s)", async (_d, name, args, attesi) => {
    const { handler, json } = await callTool(name, args);
    expect(json.error).toBeUndefined();
    expect(handler).toHaveBeenCalledExactlyOnceWith(attesi, env);
  });

  it.each([
    ["obbligatorio nullo", "search_comune", { query: null }],
    ["testo sotto il minimo", "search_comune", { query: "Lecce", limit: "0" }],
    ["testo sopra il massimo", "search_comune", { query: "Lecce", limit: "51" }],
    ["testo frazionario", "search_comune", { query: "Lecce", limit: "1.5" }],
    ["testo non numerico", "search_comune", { query: "Lecce", limit: "dieci" }],
    ["testo vuoto", "search_comune", { query: "Lecce", limit: "" }],
    ["sconosciuto nullo", "search_comune", { query: "Lecce", extra: null }],
  ] as Array<[string, ToolName, Record<string, unknown>]>)(
    "rifiuta: %s (%s)",
    async (_d, name, args) => {
      const { handler, json } = await callTool(name, args);
      expect(json.error?.code).toBe(-32602);
      expect(handler).not.toHaveBeenCalled();
    }
  );

  it("non modifica l'oggetto ricevuto e conserva la chiave __proto__", () => {
    const args = JSON.parse('{"limit":"10","__proto__":{"x":1}}') as Record<string, unknown>;
    const out = normalizeArgs(args, tools.search_comune.inputSchema);
    expect(args.limit).toBe("10");
    expect(out.limit).toBe(10);
    expect(Object.keys(out)).toContain("__proto__");
  });
});

describe("CORS aperto su /mcp", () => {
  it.each(["https://terzi.example", "null", "vscode-file://vscode-app"])(
    "risponde all'origine %s",
    async (origin) => {
      const res = await post(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        { Origin: origin }
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
    }
  );
});

describe("errori non gestiti", () => {
  it("restituisce un 500 generico senza dettagli interni", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    // waitUntil fallisce nel ramo degli argomenti non validi, fuori dal
    // try del tool: l'errore arriva al catch del routing.
    const rotto = {
      ...ctx,
      waitUntil: () => { throw new Error("DETTAGLIO_INTERNO"); },
    } as unknown as ExecutionContext;
    const res = await worker.fetch(
      new Request("https://mcp.test/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0", id: 1, method: "tools/call",
          params: { name: "search_comune", arguments: { query: "Lecce", extra: 1 } },
        }),
      }),
      env,
      rotto
    );
    expect(res.status).toBe(500);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const testo = await res.text();
    expect(testo).not.toContain("DETTAGLIO_INTERNO");
    expect(JSON.parse(testo)).toEqual({ error: "internal_error" });
  });
});
