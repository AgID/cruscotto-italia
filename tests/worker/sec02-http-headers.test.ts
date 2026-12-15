/**
 * SEC-02: validazione degli header HTTP MCP.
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


describe("SEC-02: Content-Type HTTP", () => {
  it.each([
    "application/json",
    "application/json; charset=utf-8",
    "application/json;charset=UTF-8",
    "Application/JSON",
    "APPLICATION/JSON; CHARSET=UTF-8",
  ])("accetta Content-Type %s", async (contentType) => {
    await expectPing(
      await handleMcp(
        request(pingBody(), {
          "Content-Type": contentType,
        }),
        env,
        ctx
      )
    );
  });

  it.each([
    "text/plain",
    "text/html",
    "application/xml",
    "application/octet-stream",
    "multipart/form-data",
    "application/jsonp",
    "application/json, text/plain",
    "",
  ])("rifiuta Content-Type %j", async (contentType) => {
    const req = request(pingBody(), {
      "Content-Type": contentType,
    });

    const response = await handleMcp(req, env, ctx);

    expect(response.status).toBe(415);
    expect(req.bodyUsed).toBe(false);
    expect(response.headers.get("cache-control"))
      .toBe("no-store");
  });

  it("rifiuta Content-Type assente", async () => {
    const req = request(pingBody());

    req.headers.delete("Content-Type");

    const response = await handleMcp(req, env, ctx);

    expect(response.status).toBe(415);
    expect(req.bodyUsed).toBe(false);
  });
});

describe("SEC-02: negoziazione Accept", () => {
  it.each([
    "application/json",
    "application/json, text/event-stream",
    "text/event-stream, application/json",
    "*/*",
    "application/*",
    "application/json;q=0.5",
    "Application/JSON",
    "text/html, application/json;q=0.1",
    "application/json;q=1, text/event-stream;q=0",
  ])("accetta Accept %s", async (accept) => {
    await expectPing(
      await handleMcp(
        request(pingBody(), {
          Accept: accept,
        }),
        env,
        ctx
      )
    );
  });

  it("preserva Accept assente", async () => {
    const req = request(pingBody());

    req.headers.delete("Accept");

    await expectPing(
      await handleMcp(req, env, ctx)
    );
  });

  it.each([
    "text/html",
    "text/event-stream",
    "application/xml",
    "application/json;q=0",
    "application/json;q=0, text/event-stream",
    "application/json;q=0, */*;q=1",
    "application/*;q=0, */*;q=1",
    "*/*;q=0",
  ])("rifiuta Accept %s", async (accept) => {
    const req = request(pingBody(), {
      Accept: accept,
    });

    const response = await handleMcp(req, env, ctx);

    expect(response.status).toBe(406);
    expect(req.bodyUsed).toBe(false);
    expect(response.headers.get("cache-control"))
      .toBe("no-store");
  });
});

describe("SEC-02: header non validi prima del dispatch", () => {
  it.each([
    ["Content-Type", "text/plain", 415],
    ["Accept", "text/html", 406],
  ] as const)(
    "rifiuta %s non valido prima del tool",
    async (header, value, status) => {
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
        [header]: value,
      });

      const response = await handleMcp(req, env, ctx);

      expect(response.status).toBe(status);
      expect(req.bodyUsed).toBe(false);
      expect(handler).not.toHaveBeenCalled();
      expect(rateLimit).not.toHaveBeenCalled();
      expect(analytics).not.toHaveBeenCalled();
      expect(waitUntil).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["Content-Type", "text/plain", 415],
    ["Accept", "text/html", 406],
  ] as const)(
    "applica il controllo %s attraverso /mcp",
    async (header, value, status) => {
      const response = await worker.fetch(
        request(pingBody(), {
          [header]: value,
        }),
        env,
        ctx
      );

      expect(response.status).toBe(status);
      expect(rateLimit).toHaveBeenCalledTimes(1);

      expect(response.headers.get(
        "access-control-allow-origin"
      )).toBe("*");
    }
  );
});
