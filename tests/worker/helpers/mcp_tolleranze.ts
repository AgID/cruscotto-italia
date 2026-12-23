/** Infrastruttura offline condivisa per i test delle tolleranze MCP. */
import { expect, vi } from "vitest";
import { handleMcp } from "../../../worker/src/mcp.js";
import type { Env } from "../../../worker/src/index.js";
import type { ToolName } from "../../../worker/src/tools/index.js";

export type Args = Record<string, unknown>;

export function createHarness(ISTAT: string) {
  const anagrafica = {
    istat_code: ISTAT,
    denominazione: "Lecce",
    codice_fiscale: null,
  };

  const bundle = {
    comuni: {
      [ISTAT]: anagrafica,
    },
  };

  const index = Array.from({ length: 60 }, (_, i) => ({
    i: String(i + 1).padStart(6, "0"),
    n: `Lecce Test ${i + 1}`,
    p: "LE",
    r: "Puglia",
    ipa: null,
    cf: null,
  }));

  const punti = Array.from({ length: 510 }, (_, i) => ({
    lat: 40.35,
    lon: 18.17,
    odo: i < 300 ? "VIA ROMA" : "VIA MILANO",
    civ: String(i + 1),
    esp: "",
    quota: 10,
    met: 1,
  }));

  const anncsu = {
    _snapshot_date: "2026-01-01",
    punti,
  };

  const dashboard = {
    _generated_at: "2026-01-01T00:00:00Z",
    _etl_version: "test",
    _missing: [],
    anagrafica,
    demografia: {
      popolazione: 1000,
    },
    kpi_summary: {
      anagrafica,
      demografia: {
        popolazione: 1000,
      },
    },
  };

  const populations = [0, 10, 100, 200];

  const censimento = {
    type: "FeatureCollection",
    features: populations.map((population, i) => ({
      type: "Feature",
      properties: {
        id: 1001 + i,
        area_mq: 10000,
        vars: {
          P1: population,
          ST1: population + 10,
          ST19: i * 2,
        },
      },
      geometry: {
        type: "Polygon",
        coordinates: [[
          [18.1, 40.3],
          [18.2, 40.3],
          [18.2, 40.4],
          [18.1, 40.3],
        ]],
      },
    })),
  };

  const datasets = new Map<string, unknown>([
    ["lookup/comuni-bundle.json", bundle],
    ["lookup/comuni-index.json", index],
    [`dashboard/${ISTAT}.json`, dashboard],
    [`anncsu_full/${ISTAT}.json`, anncsu],
    [`censimento_full/${ISTAT}.geojson`, censimento],
  ]);

  const unexpectedRequests: string[] = [];

  const networkMock = vi.fn(async (input: unknown) => {
    const url = new URL(String(input));

    if (
      url.origin !== "https://example.invalid" ||
      !url.pathname.startsWith("/data/")
    ) {
      unexpectedRequests.push(String(input));
      throw new Error("Accesso esterno non previsto");
    }

    const key = url.pathname.slice("/data/".length);

    if (datasets.has(key)) {
      return new Response(
        JSON.stringify(datasets.get(key)),
        { status: 200 }
      );
    }

    // La dashboard consulta anche gli shard morfologici.
    // Il dataset sintetico non li contiene.
    if (
      key === `morfologia/${ISTAT}/${ISTAT}_stats.json` ||
      key === `morfologia/${ISTAT}/bounds.json`
    ) {
      return new Response("", { status: 404 });
    }

    unexpectedRequests.push(key);
    throw new Error(`Dataset non previsto: ${key}`);
  });

  const rateLimit = vi.fn(async () => ({
    success: true,
  }));

  const env = {
    DATA_BASE_URL: "https://example.invalid/data",
    LOG_LEVEL: "error",
    CACHE_TTL_SECONDS: "0",
    RATE_LIMIT_RPM: "60",
    MCP_ANALYTICS: {
      writeDataPoint: vi.fn(),
    },
    MCP_RATE_LIMITER: {
      limit: rateLimit,
    },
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

  async function call(name: ToolName, args: Args) {
    const response = await handleMcp(
      new Request("https://mcp.test/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json, text/event-stream",
          "MCP-Protocol-Version": "2025-11-25",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name,
            arguments: args,
          },
        }),
      }),
      env,
      ctx
    );

    expect(response.status).toBe(200);

    const json = await response.json() as any;

    expect(json.jsonrpc).toBe("2.0");
    expect(json.id).toBe(1);

    return json;
  }

  function result(json: any) {
    expect(json.error).toBeUndefined();
    expect(json.result).toBeDefined();
    expect(json.result.isError).toBeUndefined();
    expect(json.result.structuredContent).toBeDefined();

    expect(
      JSON.parse(json.result.content[0].text)
    ).toStrictEqual(json.result.structuredContent);

    return json.result.structuredContent;
  }

  function setup() {
    vi.clearAllMocks();
    unexpectedRequests.length = 0;
    vi.stubGlobal("fetch", networkMock);
  }

  function teardown() {
    vi.unstubAllGlobals();
    expect(unexpectedRequests).toEqual([]);
  }

  return { call, result, networkMock, rateLimit, setup, teardown };
}
