/**
 * SEC-02: limite dimensionale delle richieste HTTP MCP.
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

const MAX_BODY_BYTES = 64 * 1024;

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

function pingBody(size?: number): string {
  const base = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "ping",
  });

  if (size === undefined) {
    return base;
  }

  return base + " ".repeat(size - base.length);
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

async function expectTooLarge(
  response: Response
): Promise<void> {
  expect(response.status).toBe(413);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(
    response.headers.get("access-control-allow-origin")
  ).toBe("*");

  expect(analytics).not.toHaveBeenCalled();
  expect(waitUntil).not.toHaveBeenCalled();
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

describe("SEC-02: limite dimensionale HTTP", () => {
  it.each([
    MAX_BODY_BYTES - 1,
    MAX_BODY_BYTES,
  ])("accetta un body di %i byte", async (size) => {
    const body = pingBody(size);

    expect(
      new TextEncoder().encode(body).byteLength
    ).toBe(size);

    await expectPing(
      await handleMcp(request(body), env, ctx)
    );
  });

  it("rifiuta un body oltre il limite", async () => {
    await expectTooLarge(
      await handleMcp(
        request(pingBody(MAX_BODY_BYTES + 1)),
        env,
        ctx
      )
    );
  });

  it("rifiuta un Content-Length oltre il limite", async () => {
    const req = request(pingBody(), {
      "Content-Length": String(MAX_BODY_BYTES + 1),
    });

    await expectTooLarge(
      await handleMcp(req, env, ctx)
    );

    expect(req.bodyUsed).toBe(false);
  });

  it("accetta Content-Length esattamente al limite", async () => {
    const body = pingBody(MAX_BODY_BYTES);

    await expectPing(
      await handleMcp(
        request(body, {
          "Content-Length": String(MAX_BODY_BYTES),
        }),
        env,
        ctx
      )
    );
  });

  it("applica il limite anche senza Content-Length", async () => {
    const req = request(pingBody(MAX_BODY_BYTES + 1));

    expect(req.headers.has("content-length")).toBe(false);

    await expectTooLarge(
      await handleMcp(req, env, ctx)
    );
  });

  it("conta i byte UTF-8 e non le unita UTF-16", async () => {
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "ping",
      params: {
        text: "\u00e8".repeat(MAX_BODY_BYTES / 2),
      },
    });

    expect(body.length).toBeLessThan(MAX_BODY_BYTES);

    expect(
      new TextEncoder().encode(body).byteLength
    ).toBeGreaterThan(MAX_BODY_BYTES);

    await expectTooLarge(
      await handleMcp(request(body), env, ctx)
    );
  });

  it("non invoca il tool per un body oltre il limite", async () => {
    const handler = vi.spyOn(tools.search, "handler")
      .mockResolvedValue({ results: [] });

    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "search",
        arguments: { query: "Lecce" },
      },
    });

    const oversized =
      body + " ".repeat(MAX_BODY_BYTES);

    const response = await handleMcp(
      request(oversized),
      env,
      ctx
    );

    expect(handler).not.toHaveBeenCalled();
    expect(rateLimit).not.toHaveBeenCalled();

    await expectTooLarge(response);
  });
});

describe("SEC-02: compatibilita del parsing", () => {
  it("preserva le richieste ordinarie", async () => {
    await expectPing(
      await handleMcp(
        request(pingBody()),
        env,
        ctx
      )
    );
  });

  it("preserva Parse error per JSON malformato", async () => {
    const response = await handleMcp(
      request("{"),
      env,
      ctx
    );

    const json = await response.json() as any;

    expect(json.error.code).toBe(-32700);
    expect(json.id).toBeNull();
  });

  it("preserva Parse error per body vuoto", async () => {
    const response = await handleMcp(
      request(""),
      env,
      ctx
    );

    const json = await response.json() as any;

    expect(json.error.code).toBe(-32700);
  });

  it("preserva Invalid Request per JSON non valido", async () => {
    const response = await handleMcp(
      request("null"),
      env,
      ctx
    );

    const json = await response.json() as any;

    expect(json.error.code).toBe(-32600);
  });

  it("preserva le notifiche valide", async () => {
    const response = await handleMcp(
      request(JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/initialized",
      })),
      env,
      ctx
    );

    expect(response.status).toBe(202);
    expect(response.body).toBeNull();
  });
});

describe("SEC-02: routing HTTP e rate limiting", () => {
  it("applica il limite attraverso il routing /mcp", async () => {
    const response = await worker.fetch(
      request(pingBody(MAX_BODY_BYTES + 1)),
      env,
      ctx
    );

    await expectTooLarge(response);

    expect(rateLimit).toHaveBeenCalledTimes(1);
  });

  it("preserva il rate limiting generale", async () => {
    rateLimit.mockResolvedValueOnce({
      success: false,
    });

    const response = await worker.fetch(
      request(pingBody()),
      env,
      ctx
    );

    expect(response.status).toBe(429);
    expect(rateLimit).toHaveBeenCalledTimes(1);
  });

  it("preserva GET /mcp", async () => {
    const response = await worker.fetch(
      new Request("https://mcp.test/mcp"),
      env,
      ctx
    );

    expect(response.status).toBe(200);
  });

  it("preserva HEAD /mcp", async () => {
    const response = await worker.fetch(
      new Request("https://mcp.test/mcp", {
        method: "HEAD",
      }),
      env,
      ctx
    );

    expect(response.status).toBe(200);
    expect(response.body).toBeNull();
  });

  it("preserva OPTIONS /mcp", async () => {
    const response = await worker.fetch(
      new Request("https://mcp.test/mcp", {
        method: "OPTIONS",
      }),
      env,
      ctx
    );

    expect(response.status).toBe(204);
    expect(rateLimit).not.toHaveBeenCalled();
  });
});
