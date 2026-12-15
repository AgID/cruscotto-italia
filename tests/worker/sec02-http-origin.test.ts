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

describe("SEC-02: origini MCP consentite", () => {
  it("preserva i client server-to-server", async () => {
    const response = await worker.fetch(
      originRequest(null),
      configuredEnv,
      ctx
    );

    await expectPing(response);
  });

  it.each([
    officialOrigin,
    additionalOrigin,
    "https://mcp.test",
  ])("consente l'origine %s", async (origin) => {
    const response = await worker.fetch(
      originRequest(origin),
      configuredEnv,
      ctx
    );

    await expectPing(response);

    expect(
      response.headers.get("access-control-allow-origin")
    ).toBe(origin);

    expect(
      response.headers.get("vary")?.toLowerCase()
    ).toContain("origin");
  });
});

describe("SEC-02: origini MCP rifiutate", () => {
  it.each([
    "https://untrusted.example.invalid",
    "null",
    "",
    "not-an-origin",
    "https://cruscotto-italia.dati.gov.it.example.invalid",
    "http://cruscotto-italia.dati.gov.it",
    "https://cruscotto-italia.dati.gov.it:8443",
    "https://cruscotto-italia.dati.gov.it/path",
    "https://cruscotto-italia.dati.gov.it?query=1",
    "https://cruscotto-italia.dati.gov.it#fragment",
    "https://user@cruscotto-italia.dati.gov.it",
    "https://cruscotto-italia.dati.gov.it, https://other.example.invalid",
    "http://localhost:3000",
  ])("rifiuta l'origine %j", async (origin) => {
    const req = originRequest(origin);

    const response = await worker.fetch(
      req,
      configuredEnv,
      ctx
    );

    expect(response.status).toBe(403);
    expect(req.bodyUsed).toBe(false);

    expect(
      response.headers.get("access-control-allow-origin")
    ).toBeNull();

    expect(
      response.headers.get("cache-control")
    ).toBe("no-store");

    expect(analytics).not.toHaveBeenCalled();
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it("non invoca il tool da un'origine non autorizzata", async () => {
    const handler = vi.spyOn(tools.search, "handler")
      .mockResolvedValue({ results: [] });

    const req = request(JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "search",
        arguments: { query: "Lecce" },
      },
    }), {
      Origin: "https://untrusted.example.invalid",
    });

    const response = await worker.fetch(
      req,
      configuredEnv,
      ctx
    );

    expect(handler).not.toHaveBeenCalled();
    expect(response.status).toBe(403);
    expect(req.bodyUsed).toBe(false);
  });
});

describe("SEC-02: preflight MCP", () => {
  it.each([
    officialOrigin,
    additionalOrigin,
    "https://mcp.test",
  ])("consente il preflight di %s", async (origin) => {
    const response = await worker.fetch(
      originRequest(origin, "OPTIONS"),
      configuredEnv,
      ctx
    );

    expect(response.status).toBe(204);
    expect(response.body).toBeNull();

    expect(
      response.headers.get("access-control-allow-origin")
    ).toBe(origin);

    expect(
      response.headers.get("access-control-allow-methods")
    ).toContain("POST");

    expect(
      response.headers.get("vary")?.toLowerCase()
    ).toContain("origin");

    expect(rateLimit).not.toHaveBeenCalled();
  });

  it.each([
    "https://untrusted.example.invalid",
    "null",
    "not-an-origin",
  ])("rifiuta il preflight di %s", async (origin) => {
    const response = await worker.fetch(
      originRequest(origin, "OPTIONS"),
      configuredEnv,
      ctx
    );

    expect(response.status).toBe(403);

    expect(
      response.headers.get("access-control-allow-origin")
    ).toBeNull();
  });

  it("preserva OPTIONS senza Origin", async () => {
    const response = await worker.fetch(
      originRequest(null, "OPTIONS"),
      configuredEnv,
      ctx
    );

    expect(response.status).toBe(204);
    expect(rateLimit).not.toHaveBeenCalled();
  });
});

describe("SEC-02: sviluppo locale", () => {
  it("consente localhost verso il Worker locale", async () => {
    const response = await worker.fetch(
      originRequest(
        "http://localhost:8000",
        "POST",
        "http://localhost:8787/mcp"
      ),
      { ...configuredEnv, MCP_ALLOW_LOCAL_ORIGINS: "true" },
      ctx
    );

    await expectPing(response);

    expect(
      response.headers.get("access-control-allow-origin")
    ).toBe("http://localhost:8000");
  });

  it("consente un'origine locale configurata esplicitamente", async () => {
    const localEnv = {
      ...configuredEnv,
      MCP_ALLOWED_ORIGINS:
        `${officialOrigin}, http://localhost:8000`,
    } as Env;

    const response = await worker.fetch(
      originRequest("http://localhost:8000"),
      localEnv,
      ctx
    );

    await expectPing(response);
  });
});

describe("SEC-02: isolamento della politica MCP", () => {
  it("non modifica il preflight degli altri endpoint", async () => {
    const response = await worker.fetch(
      originRequest(
        "https://untrusted.example.invalid",
        "OPTIONS",
        "https://mcp.test/data/example.json"
      ),
      configuredEnv,
      ctx
    );

    expect(response.status).toBe(204);

    expect(
      response.headers.get("access-control-allow-origin")
    ).toBe("*");
  });

  it("preserva il rate limiting delle origini consentite", async () => {
    rateLimit.mockResolvedValueOnce({
      success: false,
    });

    const response = await worker.fetch(
      originRequest(officialOrigin),
      configuredEnv,
      ctx
    );

    expect(response.status).toBe(429);

    expect(
      response.headers.get("access-control-allow-origin")
    ).toBe(officialOrigin);

    expect(rateLimit).toHaveBeenCalledTimes(1);
  });

  it("applica CORS anche agli errori del trasporto", async () => {
    const req = originRequest(officialOrigin);

    req.headers.set("Content-Type", "text/plain");

    const response = await worker.fetch(
      req,
      configuredEnv,
      ctx
    );

    expect(response.status).toBe(415);

    expect(
      response.headers.get("access-control-allow-origin")
    ).toBe(officialOrigin);
  });
});
