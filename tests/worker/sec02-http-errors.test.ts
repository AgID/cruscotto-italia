/**
 * SEC-02: qualificazione del confine asincrono
 * di gestione degli errori del trasporto MCP.
 *
 * Tutti gli errori sono sintetici e generati offline.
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

import {
  rateLimit,
} from "../../worker/src/lib/ratelimit.js";

import {
  handleMcp,
} from "../../worker/src/mcp.js";

vi.mock("../../worker/src/lib/ratelimit.js", async (importOriginal) => {
  const original = await importOriginal<
    typeof import("../../worker/src/lib/ratelimit.js")
  >();

  return {
    ...original,
    rateLimit: vi.fn(),
  };
});

vi.mock("../../worker/src/mcp.js", async (importOriginal) => {
  const original = await importOriginal<
    typeof import("../../worker/src/mcp.js")
  >();

  return {
    ...original,
    handleMcp: vi.fn(),
  };
});

const officialOrigin =
  "https://cruscotto-italia.dati.gov.it";

const marker = "SEC02_SYNTHETIC_INTERNAL_ERROR";

const env = {
  MCP_ALLOWED_ORIGINS: officialOrigin,
  MCP_ALLOW_LOCAL_ORIGINS: "false",
} as unknown as Env;

const ctx = {
  waitUntil: vi.fn(),
  passThroughOnException: vi.fn(),
} as unknown as ExecutionContext;

const networkMock = vi.fn(async () => {
  throw new Error("Accesso alla rete non previsto");
});

const mockedRateLimit = vi.mocked(rateLimit);
const mockedHandleMcp = vi.mocked(handleMcp);

function request(origin: string | null): Request {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Accept": "application/json",
  });

  if (origin !== null) {
    headers.set("Origin", origin);
  }

  return new Request("https://mcp.test/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "ping",
    }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();

  vi.stubGlobal("fetch", networkMock);

  vi.spyOn(console, "error")
    .mockImplementation(() => undefined);

  mockedRateLimit.mockResolvedValue(
    null as Awaited<ReturnType<typeof rateLimit>>
  );

  mockedHandleMcp.mockImplementation(async () => {
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: {},
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
        },
      }
    );
  });
});

afterEach(() => {
  expect(networkMock).not.toHaveBeenCalled();

  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function expectControlledError(
  response: Response,
  origin: string | null
): Promise<void> {
  expect(response.status).toBe(500);

  expect(response.headers.get("Content-Type"))
    .toBe("application/json");

  expect(response.headers.get("Cache-Control"))
    .toBe("no-store");

  expect(response.headers.get("X-Content-Type-Options"))
    .toBe("nosniff");

  expect(response.headers.get("Access-Control-Allow-Origin"))
    .toBe(origin ?? "*");

  expect(response.headers.get("Vary"))
    .toContain("Origin");

  const text = await response.text();

  expect(text).not.toContain(marker);

  expect(JSON.parse(text)).toEqual({
    error: "internal_error",
  });
}

describe("SEC-02: errori asincroni del trasporto MCP", () => {
  it.each([officialOrigin, null])(
    "intercetta il rigetto del rate limiter: %j",
    async (origin) => {
      mockedRateLimit.mockRejectedValueOnce(
        new Error(marker)
      );

      const response = await worker.fetch(
        request(origin),
        env,
        ctx
      );

      await expectControlledError(response, origin);

      expect(mockedRateLimit).toHaveBeenCalledTimes(1);
      expect(mockedHandleMcp).not.toHaveBeenCalled();
    }
  );

  it.each([officialOrigin, null])(
    "intercetta il rigetto del dispatcher: %j",
    async (origin) => {
      mockedHandleMcp.mockRejectedValueOnce(
        new Error(marker)
      );

      const response = await worker.fetch(
        request(origin),
        env,
        ctx
      );

      await expectControlledError(response, origin);

      expect(mockedRateLimit).toHaveBeenCalledTimes(1);
      expect(mockedHandleMcp).toHaveBeenCalledTimes(1);
    }
  );

  it("rifiuta Origin prima di invocare il routing", async () => {
    const response = await worker.fetch(
      request("https://untrusted.example.invalid"),
      env,
      ctx
    );

    expect(response.status).toBe(403);

    expect(mockedRateLimit).not.toHaveBeenCalled();
    expect(mockedHandleMcp).not.toHaveBeenCalled();

    expect(response.headers.get("Access-Control-Allow-Origin"))
      .toBeNull();
  });

  it("preserva il normale dispatch dopo un errore", async () => {
    mockedHandleMcp.mockRejectedValueOnce(
      new Error(marker)
    );

    const failed = await worker.fetch(
      request(officialOrigin),
      env,
      ctx
    );

    await expectControlledError(failed, officialOrigin);

    const recovered = await worker.fetch(
      request(officialOrigin),
      env,
      ctx
    );

    expect(recovered.status).toBe(200);

    expect(await recovered.json()).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: {},
    });

    expect(recovered.headers.get("Access-Control-Allow-Origin"))
      .toBe(officialOrigin);

    expect(mockedHandleMcp).toHaveBeenCalledTimes(2);
  });
});
