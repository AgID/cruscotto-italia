/**
 * SEC-02: offline JSON-RPC / MCP regression tests.
 *
 * No production requests, real Cloudflare bindings or external data.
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
import { handleMcp } from "../../worker/src/mcp.js";
import { tools } from "../../worker/src/tools/index.js";
import type { Env } from "../../worker/src/index.js";

const networkMock = vi.fn(async () => {
  throw new Error("Unexpected network access in offline test");
});

const cacheGet = vi.fn(async () => null);

const env = {
  DATA_BASE_URL: "https://example.invalid/data",
  LOG_LEVEL: "error",
  CACHE_TTL_SECONDS: "0",
  RATE_LIMIT_RPM: "60",
  MCP_ANALYTICS: {
    writeDataPoint: vi.fn(),
  },
  MCP_RATE_LIMITER: {
    limit: async () => ({ success: true }),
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

async function rawRequest(body: string) {
  const request = new Request("https://mcp.test/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Accept": "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-11-25",
    },
    body,
  });

  const response = await handleMcp(request, env, ctx);

  return {
    status: response.status,
    headers: response.headers,
    json: await response.json() as any,
  };
}

async function rpc(body: unknown) {
  return rawRequest(JSON.stringify(body));
}

function request(overrides: Record<string, unknown> = {}) {
  return {
    jsonrpc: "2.0",
    id: 1,
    method: "ping",
    ...overrides,
  };
}

describe("SEC-02: JSON-RPC envelope", () => {
  it("RPC-01: rejects malformed JSON", async () => {
    const result = await rawRequest("{");

    expect(result.json.error.code).toBe(-32700);
    expect(result.json.id).toBeNull();
  });

  it.each([
    null,
    true,
    42,
    "invalid",
    [],
  ].map((value) => [value]))("RPC-02: rejects invalid envelope %j", async (body) => {
    const result = await rpc(body);

    expect(result.json.error.code).toBe(-32600);
    expect(result.json.id).toBeNull();
  });

  it("RPC-03: rejects invalid JSON-RPC version", async () => {
    const result = await rpc(request({ jsonrpc: "1.0" }));

    expect(result.json.error.code).toBe(-32600);
  });

  it.each([
    42,
    true,
    {},
    [],
    null,
  ].map((value) => [value]))("RPC-04: rejects invalid method type %j", async (method) => {
    const result = await rpc(request({ method }));

    expect(result.json.error.code).toBe(-32600);
  });

  it.each([
    null,
    true,
    {},
    [],
    1.5,
  ].map((value) => [value]))("RPC-05: rejects invalid request ID %j", async (id) => {
    const result = await rpc(request({ id }));

    expect(result.json.error.code).toBe(-32600);
    expect(result.json.id).toBeNull();
  });

  it.each([
    null,
    false,
    42,
    "invalid",
    [],
  ].map((value) => [value]))("RPC-06: rejects invalid params %j", async (params) => {
    const result = await rpc(request({ params }));

    expect(result.json.error.code).toBe(-32600);
  });

  it("RPC-07: rejects an unknown method", async () => {
    const result = await rpc(
      request({ method: "unknown_method" })
    );

    expect(result.json.error.code).toBe(-32601);
    expect(result.json.id).toBe(1);
  });

  it.each([
    0,
    1,
    -1,
    "request-123",
    "",
  ])("RPC-10: preserves valid request ID %j", async (id) => {
    const result = await rpc(request({ id }));

    expect(result.status).toBe(200);
    expect(result.json.id).toBe(id);
    expect(result.json.result).toEqual({});
    expect(result.json.error).toBeUndefined();
  });

  it("RPC-11: preserves tools/list", async () => {
    const result = await rpc(
      request({ method: "tools/list" })
    );

    expect(result.status).toBe(200);
    expect(result.json.result.tools).toHaveLength(8);
    expect(result.json.error).toBeUndefined();
  });
});

describe("SEC-02: tool dispatch boundary", () => {
  it.each([
    {},
    { name: 42 },
    { name: true },
    { name: null },
    { name: "unknown_tool" },
  ])("RPC-08: rejects invalid tool parameters %j", async (params) => {
    const result = await rpc(request({
      method: "tools/call",
      params,
    }));

    expect(result.json.error.code).toBe(-32602);
  });

  it.each([
    null,
    false,
    42,
    "invalid",
    [],
  ].map((value) => [value]))("RPC-09: rejects invalid argument type %j", async (args) => {
    const handler = vi.spyOn(tools.search, "handler")
      .mockResolvedValue({ results: [] });

    const result = await rpc(request({
      method: "tools/call",
      params: {
        name: "search",
        arguments: args,
      },
    }));

    expect(handler).not.toHaveBeenCalled();
    expect(result.json.error.code).toBe(-32602);
  });


  it("RPC-12: rejects inherited registry properties", async () => {
    const names = Object.getOwnPropertyNames(Object.prototype)
      .filter((name) =>
        !Object.prototype.hasOwnProperty.call(tools, name)
      );

    expect(names.length).toBeGreaterThan(0);

    for (const name of names) {
      const result = await rpc(request({
        method: "tools/call",
        params: {
          name,
          arguments: {},
        },
      }));

      expect(result.json.error.code).toBe(-32602);
    }
  });

  it("RPC-13: rejects inherited schema properties", async () => {
    const handler = vi.spyOn(tools.search, "handler")
      .mockResolvedValue({ results: [] });

    const inherited = Object.getOwnPropertyNames(
      Object.prototype
    )[0];

    const result = await rpc(request({
      method: "tools/call",
      params: {
        name: "search",
        arguments: {
          query: "Lecce",
          [inherited]: "test",
        },
      },
    }));

    expect(handler).not.toHaveBeenCalled();
    expect(result.json.error.code).toBe(-32602);
  });

  it("RPC-11: preserves valid tool dispatch", async () => {
    const handler = vi.spyOn(tools.search, "handler")
      .mockResolvedValue({ results: [] });

    const result = await rpc(request({
      method: "tools/call",
      params: {
        name: "search",
        arguments: { query: "Lecce" },
      },
    }));

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(
      { query: "Lecce" },
      env
    );

    expect(result.status).toBe(200);
    expect(result.json.error).toBeUndefined();
    expect(result.json.result.structuredContent)
      .toEqual({ results: [] });
  });
});


describe("SEC-02: HTTP integration", () => {
  const versions = [
    "2024-11-05",
    "2025-03-26",
    "2025-06-18",
    "2025-11-25",
  ];

  async function httpRpc(body: unknown, version: string) {
    const response = await worker.fetch(
      new Request("https://mcp.test/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json, text/event-stream",
          "MCP-Protocol-Version": version,
        },
        body: JSON.stringify(body),
      }),
      env,
      ctx
    );

    return {
      status: response.status,
      headers: response.headers,
      json: await response.json() as any,
    };
  }

  it.each(versions)(
    "preserves valid ping for MCP %s",
    async (version) => {
      const result = await httpRpc(request(), version);

      expect(result.status).toBe(200);
      expect(result.json.id).toBe(1);
      expect(result.json.result).toEqual({});
      expect(result.json.error).toBeUndefined();
    }
  );

  it.each(versions)(
    "rejects malformed envelope for MCP %s",
    async (version) => {
      const result = await httpRpc(null, version);

      expect(result.status).toBe(200);
      expect(result.json.id).toBeNull();
      expect(result.json.error.code).toBe(-32600);
      expect(result.headers.get("x-content-type-options"))
        .toBe("nosniff");
    }
  );

  it("preserves omitted optional tool arguments", async () => {
    const handler = vi.spyOn(tools.mcp_info, "handler")
      .mockResolvedValue({});

    const result = await httpRpc(
      request({
        method: "tools/call",
        params: {
          name: "mcp_info",
        },
      }),
      "2025-11-25"
    );

    expect(result.status).toBe(200);
    expect(result.json.error).toBeUndefined();
    expect(handler).toHaveBeenCalledExactlyOnceWith({}, env);
  });
});
