/**
 * SEC-02: validazione server-side degli inputSchema MCP.
 *
 * Test offline del dispatcher con handler simulati.
 * Nessun accesso ai servizi esterni o ai dati di produzione.
 */

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { handleMcp } from "../../worker/src/mcp.js";
import {
  tools,
  type ToolName,
} from "../../worker/src/tools/index.js";
import type { Env } from "../../worker/src/index.js";

const networkMock = vi.fn(async () => {
  throw new Error("Accesso alla rete non previsto");
});

const cacheGet = vi.fn(async () => null);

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
    get: cacheGet,
    put: vi.fn(async () => undefined),
    list: async () => ({ keys: [] }),
    delete: async () => undefined,
  },
} as unknown as Env;

const ctx = {
  waitUntil: () => undefined,
  passThroughOnException: () => undefined,
} as unknown as ExecutionContext;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", networkMock);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();

  expect(networkMock).not.toHaveBeenCalled();
  expect(cacheGet).not.toHaveBeenCalled();
});

async function callTool(
  name: ToolName,
  args?: Record<string, unknown>
) {
  const request = new Request("https://mcp.test/mcp", {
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
  });

  const response = await handleMcp(request, env, ctx);

  return {
    status: response.status,
    json: await response.json() as any,
  };
}

type SchemaCase = [
  string,
  ToolName,
  Record<string, unknown>
];

const invalidCases: SchemaCase[] = [
  // mcp_info
  ["argomento non dichiarato", "mcp_info", {
    extra: true,
  }],

  // search_comune
  ["query mancante", "search_comune", {}],
  ["query numerica", "search_comune", {
    query: 123,
  }],
  ["query nulla", "search_comune", {
    query: null,
  }],
  ["query troppo breve", "search_comune", {
    query: "ab",
  }],
  ["limite come stringa", "search_comune", {
    query: "Lecce", limit: "10",
  }],
  ["limite booleano", "search_comune", {
    query: "Lecce", limit: true,
  }],
  ["limite nullo", "search_comune", {
    query: "Lecce", limit: null,
  }],
  ["limite frazionario", "search_comune", {
    query: "Lecce", limit: 1.5,
  }],
  ["limite inferiore al minimo", "search_comune", {
    query: "Lecce", limit: 0,
  }],
  ["limite superiore al massimo", "search_comune", {
    query: "Lecce", limit: 51,
  }],
  ["limite come array", "search_comune", {
    query: "Lecce", limit: [10],
  }],

  // comune_kpi
  ["ISTAT numerico", "comune_kpi", {
    istat_code: 75035,
  }],
  ["ISTAT troppo breve", "comune_kpi", {
    istat_code: "75035",
  }],
  ["ISTAT non numerico", "comune_kpi", {
    istat_code: "ABCDEF",
  }],
  ["denominazione troppo breve", "comune_kpi", {
    denominazione: "A",
  }],
  ["denominazione nulla", "comune_kpi", {
    denominazione: null,
  }],

  // comune_dashboard
  ["ISTAT numerico", "comune_dashboard", {
    istat_code: 75035,
  }],
  ["ISTAT non conforme", "comune_dashboard", {
    istat_code: "1234567",
  }],
  ["denominazione troppo breve", "comune_dashboard", {
    denominazione: "A",
  }],
  ["denominazione non testuale", "comune_dashboard", {
    denominazione: [],
  }],

  // anncsu_civico_search
  ["ISTAT mancante", "anncsu_civico_search", {}],
  ["ISTAT non conforme", "anncsu_civico_search", {
    istat_code: "123",
  }],
  ["odonimo numerico", "anncsu_civico_search", {
    istat_code: "075035", odonimo: 123,
  }],
  ["civico numerico", "anncsu_civico_search", {
    istat_code: "075035", civico: 12,
  }],
  ["limite nullo", "anncsu_civico_search", {
    istat_code: "075035", limit: null,
  }],
  ["limite inferiore al minimo", "anncsu_civico_search", {
    istat_code: "075035", limit: 0,
  }],
  ["limite superiore al massimo", "anncsu_civico_search", {
    istat_code: "075035", limit: 501,
  }],

  // censimento_sezione_search
  ["ISTAT mancante", "censimento_sezione_search", {
    var_name: "P1",
  }],
  ["ISTAT non conforme", "censimento_sezione_search", {
    istat_code: "ABCDEF", var_name: "P1",
  }],
  ["sezione numerica", "censimento_sezione_search", {
    istat_code: "075035", sez_id: 123,
  }],
  ["variabile non testuale", "censimento_sezione_search", {
    istat_code: "075035", var_name: true,
  }],
  ["denominatore nullo", "censimento_sezione_search", {
    istat_code: "075035",
    var_name: "P1",
    denominator_var: null,
  }],
  ["ordine non ammesso", "censimento_sezione_search", {
    istat_code: "075035",
    var_name: "P1",
    order: "invalid",
  }],
  ["top come stringa", "censimento_sezione_search", {
    istat_code: "075035", var_name: "P1", top: "10",
  }],
  ["top inferiore al minimo", "censimento_sezione_search", {
    istat_code: "075035", var_name: "P1", top: 0,
  }],
  ["top superiore al massimo", "censimento_sezione_search", {
    istat_code: "075035", var_name: "P1", top: 51,
  }],
  ["popolazione negativa", "censimento_sezione_search", {
    istat_code: "075035", var_name: "P1", min_pop: -1,
  }],
  ["popolazione frazionaria", "censimento_sezione_search", {
    istat_code: "075035", var_name: "P1", min_pop: 1.5,
  }],

  // Compatibilita OpenAI
  ["query mancante", "search", {}],
  ["query numerica", "search", { query: 123 }],
  ["query nulla", "search", { query: null }],
  ["ID mancante", "fetch", {}],
  ["ID numerico", "fetch", { id: 75035 }],
  ["ID nullo", "fetch", { id: null }],
];

describe("SEC-02: applicazione degli inputSchema", () => {
  it.each(invalidCases)(
    "%s (%s)",
    async (_description, name, args) => {
      const handler = vi.spyOn(tools[name], "handler")
        .mockResolvedValue({});

      const result = await callTool(name, args);

      expect(handler).not.toHaveBeenCalled();
      expect(rateLimit).not.toHaveBeenCalled();
      expect(result.json.error?.code).toBe(-32602);
      expect(result.json.id).toBe(1);
      expect(result.json.result).toBeUndefined();
    }
  );

  it.each(Object.keys(tools) as ToolName[])(
    "rifiuta argomenti sconosciuti per %s",
    async (name) => {
      const handler = vi.spyOn(tools[name], "handler")
        .mockResolvedValue({});

      const result = await callTool(name, {
        extra: true,
      });

      expect(handler).not.toHaveBeenCalled();
      expect(result.json.error?.code).toBe(-32602);
    }
  );
});

const validCases: SchemaCase[] = [
  ["oggetto vuoto", "mcp_info", {}],

  ["limite omesso", "search_comune", {
    query: "Lecce",
  }],
  ["limite minimo", "search_comune", {
    query: "Lecce", limit: 1,
  }],
  ["limite massimo", "search_comune", {
    query: "Lecce", limit: 50,
  }],
  ["lunghezza minima", "search_comune", {
    query: "Lec",
  }],

  ["ricerca per ISTAT", "comune_kpi", {
    istat_code: "075035",
  }],
  ["ricerca per nome", "comune_kpi", {
    denominazione: "Lecce",
  }],
  ["ricerca per ISTAT", "comune_dashboard", {
    istat_code: "075035",
  }],
  ["ricerca per nome", "comune_dashboard", {
    denominazione: "Lecce",
  }],

  ["filtri omessi", "anncsu_civico_search", {
    istat_code: "075035",
  }],
  ["filtri vuoti", "anncsu_civico_search", {
    istat_code: "075035",
    odonimo: "",
    civico: "",
  }],
  ["limite minimo", "anncsu_civico_search", {
    istat_code: "075035", limit: 1,
  }],
  ["limite massimo", "anncsu_civico_search", {
    istat_code: "075035", limit: 500,
  }],

  ["lookup", "censimento_sezione_search", {
    istat_code: "075035", sez_id: "123",
  }],
  ["ranking", "censimento_sezione_search", {
    istat_code: "075035", var_name: "P1",
  }],
  ["ranking ascendente", "censimento_sezione_search", {
    istat_code: "075035",
    var_name: "P1",
    order: "asc",
    top: 1,
    min_pop: 0,
  }],
  ["ranking discendente", "censimento_sezione_search", {
    istat_code: "075035",
    var_name: "P1",
    order: "desc",
    top: 50,
  }],

  ["ricerca progressiva vuota", "search", {
    query: "",
  }],
  ["ricerca progressiva breve", "search", {
    query: "L",
  }],
  ["ricerca ordinaria", "search", {
    query: "Lecce",
  }],
  ["identificativo valido", "fetch", {
    id: "075035",
  }],
];

describe("SEC-02: compatibilita degli input validi", () => {
  it.each(validCases)(
    "%s (%s)",
    async (_description, name, args) => {
      const handler = vi.spyOn(tools[name], "handler")
        .mockResolvedValue({});

      const result = await callTool(name, args);

      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith(args, env);
      expect(result.status).toBe(200);
      expect(result.json.error).toBeUndefined();
      expect(result.json.id).toBe(1);
    }
  );

  it("ammette arguments omesso per mcp_info", async () => {
    const handler = vi.spyOn(tools.mcp_info, "handler")
      .mockResolvedValue({});

    const result = await callTool("mcp_info");

    expect(handler).toHaveBeenCalledWith({}, env);
    expect(result.json.error).toBeUndefined();
  });

  it("preserva la ricerca progressiva OpenAI reale", async () => {
    const result = await callTool("search", {
      query: "L",
    });

    expect(result.json.error).toBeUndefined();
    expect(result.json.result.structuredContent)
      .toEqual({ results: [] });
  });
});


describe("SEC-02: qualificazione finale del dispatcher", () => {
  it("rifiuta uno schema non supportato prima del dispatch", async () => {
    const tool = tools.search;
    const originalSchema = tool.inputSchema;

    const handler = vi.spyOn(tool, "handler")
      .mockResolvedValue({});

    try {
      tool.inputSchema = {
        ...originalSchema,
        allOf: [],
      } as typeof originalSchema;

      const result = await callTool("search", {
        query: "Lecce",
      });

      expect(handler).not.toHaveBeenCalled();
      expect(rateLimit).not.toHaveBeenCalled();
      expect(result.json.id).toBe(1);
      expect(result.json.error?.code).toBe(-32603);
      expect(result.json.error?.message).toBe("Internal error");
      expect(result.json.result).toBeUndefined();
    } finally {
      tool.inputSchema = originalSchema;
    }
  });

  it("rifiuta uno schema con proprieta opzionale non supportata", async () => {
    const tool = tools.search;
    const originalSchema = tool.inputSchema;

    const handler = vi.spyOn(tool, "handler")
      .mockResolvedValue({});

    try {
      tool.inputSchema = {
        ...originalSchema,
        properties: {
          ...originalSchema.properties,
          futureOption: {
            type: "boolean",
          },
        },
      } as typeof originalSchema;

      const result = await callTool("search", {
        query: "Lecce",
      });

      expect(handler).not.toHaveBeenCalled();
      expect(rateLimit).not.toHaveBeenCalled();
      expect(result.json.error?.code).toBe(-32603);
      expect(result.json.error?.message).toBe("Internal error");
    } finally {
      tool.inputSchema = originalSchema;
    }
  });

  it("non espone il valore di un argomento rifiutato", async () => {
    const handler = vi.spyOn(tools.search, "handler")
      .mockResolvedValue({});

    const marker = "SEC02_SYNTHETIC_PRIVATE_VALUE";

    const result = await callTool("search", {
      query: {
        value: marker,
      },
    });

    expect(handler).not.toHaveBeenCalled();
    expect(result.json.error?.code).toBe(-32602);
    expect(JSON.stringify(result.json)).not.toContain(marker);
  });

  it("non espone il valore di un argomento sconosciuto", async () => {
    const handler = vi.spyOn(tools.search, "handler")
      .mockResolvedValue({});

    const marker = "SEC02_SYNTHETIC_PRIVATE_VALUE";

    const result = await callTool("search", {
      query: "Lecce",
      extra: marker,
    });

    expect(handler).not.toHaveBeenCalled();
    expect(result.json.error?.code).toBe(-32602);
    expect(JSON.stringify(result.json)).not.toContain(marker);
  });

  it("ripristina il normale dispatch dopo uno schema non supportato", async () => {
    const handler = vi.spyOn(tools.search, "handler")
      .mockResolvedValue({ results: [] });

    const result = await callTool("search", {
      query: "Lecce",
    });

    expect(handler).toHaveBeenCalledTimes(1);
    expect(result.json.error).toBeUndefined();
    expect(result.json.result.structuredContent)
      .toEqual({ results: [] });
  });
});
