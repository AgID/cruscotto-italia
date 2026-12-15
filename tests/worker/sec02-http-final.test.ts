/**
 * SEC-02: politica Origin e CORS del trasporto MCP.
 *
 * Test esclusivamente offline con richieste sintetiche,
 * binding simulati e nessun accesso ai servizi esterni.
 */

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import worker from "../../worker/src/index.js";
import type { Env } from "../../worker/src/index.js";
import { handleMcp } from "../../worker/src/mcp.js";
import { tools } from "../../worker/src/tools/index.js";


const networkMock = vi.fn(async () => {
  throw new Error("Accesso alla rete non previsto");
});

const cacheGet = vi.fn(async () => null);

const rateLimit = vi.fn(async () => ({
  success: true,
}));

const analytics = vi.fn();
const waitUntil = vi.fn();

const env = {
  DATA_BASE_URL: "https://example.invalid/data",
  LOG_LEVEL: "error",
  CACHE_TTL_SECONDS: "0",
  RATE_LIMIT_RPM: "60",
  MCP_ANALYTICS: {
    writeDataPoint: analytics,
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
  waitUntil,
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

function pingBody(): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "ping",
  });
}

function request(
  body: string,
  headers: Record<string, string> = {}
): Request {
  return new Request("https://mcp.test/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Accept": "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-11-25",
      ...headers,
    },
    body,
  });
}

async function expectPing(
  response: Response
): Promise<void> {
  expect(response.status).toBe(200);

  expect(await response.json()).toEqual({
    jsonrpc: "2.0",
    id: 1,
    result: {},
  });
}



const officialOrigin =
  "https://cruscotto-italia.dati.gov.it";

const additionalOrigin =
  "https://client.example.invalid";

const configuredEnv = {
  ...env,
  MCP_ALLOWED_ORIGINS:
    `${officialOrigin}, ${additionalOrigin}`,
} as Env;

function originRequest(
  origin: string | null,
  method = "POST",
  url = "https://mcp.test/mcp"
): Request {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Accept": "application/json, text/event-stream",
  });

  if (origin !== null) {
    headers.set("Origin", origin);
  }

  if (method === "OPTIONS") {
    headers.set(
      "Access-Control-Request-Method",
      "POST"
    );

    headers.set(
      "Access-Control-Request-Headers",
      "content-type"
    );
  }

  return new Request(url, {
    method,
    headers,
    ...(method === "POST"
      ? { body: pingBody() }
      : {}),
  });
}


describe("SEC-02: qualificazione finale del trasporto", () => {
  it.each([undefined, "false", "TRUE", "1"])(
    "non abilita implicitamente loopback: %j",
    async (setting) => {
      const response = await worker.fetch(
        originRequest(
          "http://localhost:8000",
          "POST",
          "http://localhost:8787/mcp"
        ),
        {
          ...configuredEnv,
          MCP_ALLOW_LOCAL_ORIGINS: setting,
        },
        ctx
      );

      expect(response.status).toBe(403);
      expect(response.headers.get(
        "Access-Control-Allow-Origin"
      )).toBeNull();
    }
  );

  it("abilita esplicitamente lo sviluppo locale", async () => {
    const response = await worker.fetch(
      originRequest(
        "http://localhost:8000",
        "POST",
        "http://localhost:8787/mcp"
      ),
      {
        ...configuredEnv,
        MCP_ALLOW_LOCAL_ORIGINS: "true",
      },
      ctx
    );

    await expectPing(response);

    expect(response.headers.get(
      "Access-Control-Allow-Origin"
    )).toBe("http://localhost:8000");
  });

  it("non estende l'eccezione locale al Worker remoto", async () => {
    const response = await worker.fetch(
      originRequest("http://localhost:8000"),
      {
        ...configuredEnv,
        MCP_ALLOW_LOCAL_ORIGINS: "true",
      },
      ctx
    );

    expect(response.status).toBe(403);
  });

  it("limita la cache del preflight MCP a 600 secondi", async () => {
    const response = await worker.fetch(
      originRequest(officialOrigin, "OPTIONS"),
      configuredEnv,
      ctx
    );

    expect(response.status).toBe(204);
    expect(response.headers.get(
      "Access-Control-Max-Age"
    )).toBe("600");

    expect(response.headers.get(
      "Access-Control-Allow-Origin"
    )).toBe(officialOrigin);

    expect(rateLimit).not.toHaveBeenCalled();
  });

  it("preserva la cache preflight degli altri endpoint", async () => {
    const response = await worker.fetch(
      originRequest(
        officialOrigin,
        "OPTIONS",
        "https://mcp.test/data/example.json"
      ),
      configuredEnv,
      ctx
    );

    expect(response.status).toBe(204);
    expect(response.headers.get(
      "Access-Control-Max-Age"
    )).toBe("86400");

    expect(response.headers.get(
      "Access-Control-Allow-Origin"
    )).toBe("*");
  });

  it("non riproduce una versione MCP non supportata", async () => {
    const marker = "SEC02_PRIVATE_MARKER";

    const req = originRequest(officialOrigin);

    req.headers.set("MCP-Protocol-Version", marker);

    const response = await worker.fetch(
      req,
      configuredEnv,
      ctx
    );

    expect(response.status).toBe(400);

    const json = await response.json() as any;

    expect(json.id).toBe(1);
    expect(json.error.code).toBe(-32600);
    expect(json.error.message)
      .toBe("Unsupported MCP-Protocol-Version");

    expect(json.error.data.supported).toEqual([
      "2025-11-25",
      "2025-06-18",
      "2025-03-26",
      "2024-11-05",
    ]);

    expect(JSON.stringify(json)).not.toContain(marker);

    expect(response.headers.get(
      "Access-Control-Allow-Origin"
    )).toBe(officialOrigin);
  });

  it("rifiuta una notifica con versione non supportata senza body", async () => {
    const req = request(JSON.stringify({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    }), {
      Origin: officialOrigin,
      "MCP-Protocol-Version": "unsupported",
    });

    const response = await worker.fetch(
      req,
      configuredEnv,
      ctx
    );

    expect(response.status).toBe(400);
    expect(response.body).toBeNull();
    expect(await response.text()).toBe("");

    expect(response.headers.get(
      "Access-Control-Allow-Origin"
    )).toBe(officialOrigin);

    expect(analytics).not.toHaveBeenCalled();
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it("preserva initialize e la negoziazione della versione", async () => {
    const req = request(JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
      },
    }), {
      Origin: officialOrigin,
      "MCP-Protocol-Version": "unsupported",
    });

    const response = await worker.fetch(
      req,
      configuredEnv,
      ctx
    );

    expect(response.status).toBe(200);

    const json = await response.json() as any;

    expect(json.result.protocolVersion)
      .toBe("2025-06-18");
  });

  it("preserva il limite effettivo con Content-Length malformato", async () => {
    const req = request(
      pingBody() + " ".repeat(65536),
      {
        Origin: officialOrigin,
        "Content-Length": "invalid",
      }
    );

    const response = await worker.fetch(
      req,
      configuredEnv,
      ctx
    );

    expect(response.status).toBe(413);

    expect(response.headers.get(
      "Access-Control-Allow-Origin"
    )).toBe(officialOrigin);

    expect(analytics).not.toHaveBeenCalled();
  });

  it("non modifica il comportamento di un client senza Origin", async () => {
    const response = await worker.fetch(
      originRequest(null),
      configuredEnv,
      ctx
    );

    await expectPing(response);

    expect(response.headers.get(
      "Access-Control-Allow-Origin"
    )).toBe("*");

    expect(response.headers.get("Vary"))
      .toContain("Origin");
  });
});
