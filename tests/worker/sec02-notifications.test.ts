/**
 * SEC-02: gestione delle notifiche JSON-RPC e MCP.
 *
 * Test offline del dispatcher e del trasporto HTTP.
 * Nessun accesso ai servizi esterni.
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

const versions = [
  "2024-11-05",
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
];

const networkMock = vi.fn(async () => {
  throw new Error("Accesso alla rete non previsto");
});

const cacheGet = vi.fn(async () => null);

const rateLimit = vi.fn(async () => ({
  success: true,
}));

const analytics = vi.fn();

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

const waitUntil = vi.fn();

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

function makeRequest(
  body: string,
  version: string | null = "2025-11-25"
): Request {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Accept": "application/json, text/event-stream",
  });

  if (version !== null) {
    headers.set("MCP-Protocol-Version", version);
  }

  return new Request("https://mcp.test/mcp", {
    method: "POST",
    headers,
    body,
  });
}

async function rpc(
  body: unknown,
  version: string | null = "2025-11-25"
): Promise<Response> {
  return handleMcp(
    makeRequest(JSON.stringify(body), version),
    env,
    ctx
  );
}

function notification(
  method: string,
  params?: Record<string, unknown>
) {
  return {
    jsonrpc: "2.0",
    method,
    params,
  };
}

async function expectAccepted(
  response: Response
): Promise<void> {
  expect(response.status).toBe(202);
  expect(response.body).toBeNull();
  expect(await response.text()).toBe("");
  expect(response.headers.get("content-type")).toBeNull();
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(
    response.headers.get("access-control-allow-origin")
  ).toBe("*");
}

describe("SEC-02: notifiche MCP", () => {
  it.each(versions)(
    "accetta initialized senza risposta JSON-RPC: %s",
    async (version) => {
      const response = await rpc(
        notification("notifications/initialized"),
        version
      );

      await expectAccepted(response);

      expect(rateLimit).not.toHaveBeenCalled();
      expect(analytics).not.toHaveBeenCalled();
    }
  );

  it.each(versions)(
    "accetta cancelled senza risposta JSON-RPC: %s",
    async (version) => {
      const response = await rpc(
        notification("notifications/cancelled", {
          requestId: 123,
          reason: "Annullamento del test",
        }),
        version
      );

      await expectAccepted(response);
    }
  );

  it("accetta initialized senza header di versione", async () => {
    const response = await rpc(
      notification("notifications/initialized"),
      null
    );

    await expectAccepted(response);
  });

  it("accetta initialized con parametri vuoti", async () => {
    const response = await rpc(
      notification("notifications/initialized", {})
    );

    await expectAccepted(response);
  });

  it.each([
    "notifications/unknown",
    "notifications/progress",
    "unknown_method",
  ])("ignora la notifica %s", async (method) => {
    const response = await rpc(notification(method));

    await expectAccepted(response);

    expect(rateLimit).not.toHaveBeenCalled();
    expect(analytics).not.toHaveBeenCalled();
    expect(waitUntil).not.toHaveBeenCalled();
  });
});

describe("SEC-02: separazione tra notifiche e richieste", () => {
  it.each([
    "initialize",
    "tools/list",
    "ping",
  ])("non esegue il metodo senza ID: %s", async (method) => {
    const response = await rpc(notification(method));

    await expectAccepted(response);
  });

  it.each(Object.keys(tools) as Array<keyof typeof tools>)(
    "non esegue il tool senza ID: %s",
    async (name) => {
      const handler = vi.spyOn(tools[name], "handler")
        .mockResolvedValue({});

      const response = await rpc(
        notification("tools/call", {
          name,
          arguments: {},
        })
      );

      await expectAccepted(response);

      expect(handler).not.toHaveBeenCalled();
      expect(rateLimit).not.toHaveBeenCalled();
      expect(analytics).not.toHaveBeenCalled();
      expect(waitUntil).not.toHaveBeenCalled();
    }
  );

  it("non esegue un tool con argomenti validi ma senza ID", async () => {
    const handler = vi.spyOn(tools.search, "handler")
      .mockResolvedValue({ results: [] });

    const response = await rpc(
      notification("tools/call", {
        name: "search",
        arguments: { query: "Lecce" },
      })
    );

    await expectAccepted(response);

    expect(handler).not.toHaveBeenCalled();
    expect(rateLimit).not.toHaveBeenCalled();
    expect(analytics).not.toHaveBeenCalled();
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it("ignora una notifica tools/call con parametri non validi", async () => {
    const handler = vi.spyOn(tools.search, "handler")
      .mockResolvedValue({});

    const response = await rpc(
      notification("tools/call", {
        name: "search",
        arguments: { query: 123 },
      })
    );

    await expectAccepted(response);

    expect(handler).not.toHaveBeenCalled();
    expect(analytics).not.toHaveBeenCalled();
  });
});

describe("SEC-02: richieste ordinarie preservate", () => {
  it.each([0, 1, -1, "", "request-123"])(
    "preserva la richiesta ping con ID %j",
    async (id) => {
      const response = await rpc({
        jsonrpc: "2.0",
        id,
        method: "ping",
      });

      expect(response.status).toBe(200);

      expect(await response.json()).toEqual({
        jsonrpc: "2.0",
        id,
        result: {},
      });
    }
  );

  it.each(versions)(
    "preserva initialize per la versione %s",
    async (version) => {
      const response = await rpc({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: version,
        },
      }, version);

      expect(response.status).toBe(200);

      const json = await response.json() as any;

      expect(json.id).toBe(1);
      expect(json.error).toBeUndefined();
      expect(json.result.protocolVersion).toBe(version);
    }
  );

  it("preserva tools/list con ID", async () => {
    const response = await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });

    expect(response.status).toBe(200);

    const json = await response.json() as any;

    expect(json.id).toBe(1);
    expect(json.result.tools).toHaveLength(8);
  });

  it("preserva tools/call con ID valido", async () => {
    const handler = vi.spyOn(tools.search, "handler")
      .mockResolvedValue({ results: [] });

    const response = await rpc({
      jsonrpc: "2.0",
      id: 0,
      method: "tools/call",
      params: {
        name: "search",
        arguments: { query: "Lecce" },
      },
    });

    expect(response.status).toBe(200);

    const json = await response.json() as any;

    expect(json.id).toBe(0);
    expect(json.error).toBeUndefined();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("preserva Method not found per richieste sconosciute", async () => {
    const response = await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "unknown_method",
    });

    const json = await response.json() as any;

    expect(json.id).toBe(1);
    expect(json.error.code).toBe(-32601);
  });
});

describe("SEC-02: messaggi non validi", () => {
  it.each([null, true, [], {}, 1.5])(
    "non interpreta un ID non valido come notifica: %j",
    async (id) => {
      const response = await rpc({
        jsonrpc: "2.0",
        id,
        method: "notifications/initialized",
      });

      const json = await response.json() as any;

      expect(json.id).toBeNull();
      expect(json.error.code).toBe(-32600);
    }
  );

  it.each([
    {},
    { jsonrpc: "1.0", method: "ping" },
    { jsonrpc: "2.0", method: 123 },
    { jsonrpc: "2.0", method: "" },
    { jsonrpc: "2.0", method: "ping", params: [] },
  ])("preserva Invalid Request: %j", async (body) => {
    const response = await rpc(body);

    const json = await response.json() as any;

    expect(json.error.code).toBe(-32600);
    expect(json.id).toBeNull();
  });

  it("preserva Parse error per JSON malformato", async () => {
    const response = await handleMcp(
      makeRequest("{"),
      env,
      ctx
    );

    const json = await response.json() as any;

    expect(json.error.code).toBe(-32700);
    expect(json.id).toBeNull();
  });

  it("rifiuta una notifica con versione HTTP non supportata", async () => {
    const response = await rpc(
      notification("notifications/initialized"),
      "unsupported"
    );

    expect(response.status).toBe(400);
  });
});

describe("SEC-02: routing HTTP del Worker", () => {
  it.each(versions)(
    "restituisce HTTP 202 senza corpo attraverso /mcp: %s",
    async (version) => {
      const response = await worker.fetch(
        makeRequest(
          JSON.stringify(
            notification("notifications/initialized")
          ),
          version
        ),
        env,
        ctx
      );

      await expectAccepted(response);

      expect(analytics).not.toHaveBeenCalled();
    }
  );
});
