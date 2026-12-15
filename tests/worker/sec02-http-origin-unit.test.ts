/**
 * SEC-02: qualificazione unitaria della politica Origin/CORS.
 */

import { describe, expect, it } from "vitest";

import {
  isAllowedMcpOrigin,
  applyMcpCors,
  rejectMcpOrigin,
} from "../../worker/src/lib/http-origin.js";

const official = "https://cruscotto-italia.dati.gov.it";
const target = "https://mcp.test/mcp";

function request(
  origin: string | null,
  url = target
): Request {
  const headers = new Headers();

  if (origin !== null) {
    headers.set("Origin", origin);
  }

  return new Request(url, { headers });
}

describe("SEC-02: configurazione delle origini", () => {
  it.each([undefined, "", " ", "invalid", "*"])(
    "preserva i client senza Origin con configurazione %j",
    (configuration) => {
      expect(
        isAllowedMcpOrigin(request(null), configuration)
      ).toBe(true);
    }
  );

  it.each([undefined, "", " ", "invalid", "*"])(
    "non autorizza origini esterne con configurazione %j",
    (configuration) => {
      expect(
        isAllowedMcpOrigin(request(official), configuration)
      ).toBe(false);
    }
  );

  it.each([
    official,
    ` ${official} `,
    `invalid, ${official}`,
    `${official}, invalid`,
    `${official}, ${official}`,
    `,${official},`,
  ])("interpreta la configurazione %j", (configuration) => {
    expect(
      isAllowedMcpOrigin(request(official), configuration)
    ).toBe(true);
  });

  it.each([
    `${official}/`,
    `${official}/path`,
    `${official}?query=1`,
    `${official}#fragment`,
    "https://*.dati.gov.it",
    "null",
  ])("non autorizza configurazioni non canoniche %j", (configuration) => {
    expect(
      isAllowedMcpOrigin(request(official), configuration)
    ).toBe(false);
  });

  it("preserva same-origin senza configurazione", () => {
    expect(
      isAllowedMcpOrigin(request("https://mcp.test"))
    ).toBe(true);
  });
});

describe("SEC-02: sviluppo locale", () => {
  it.each([
    "http://localhost:8000",
    "http://127.0.0.1:8000",
    "http://[::1]:8000",
  ])("consente loopback locale %s", (origin) => {
    expect(
      isAllowedMcpOrigin(
        request(origin, "http://localhost:8787/mcp"), undefined, true
      )
    ).toBe(true);
  });

  it.each([
    "http://localhost:8000",
    "http://127.0.0.1:8000",
    "http://[::1]:8000",
  ])("non consente automaticamente loopback remoto %s", (origin) => {
    expect(
      isAllowedMcpOrigin(request(origin))
    ).toBe(false);
  });

  it.each([
    "http://localhost.example.invalid:8000",
    "http://127.0.0.1.example.invalid:8000",
    "http://192.168.1.10:8000",
  ])("non estende il loopback a %s", (origin) => {
    expect(
      isAllowedMcpOrigin(
        request(origin, "http://localhost:8787/mcp"), undefined, true
      )
    ).toBe(false);
  });
});

describe("SEC-02: normalizzazione CORS", () => {
  it("preserva status, statusText e body", async () => {
    const original = new Response("payload", {
      status: 429,
      statusText: "Too Many Requests",
      headers: {
        "Content-Type": "text/plain",
        "Retry-After": "60",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });

    const response = applyMcpCors(original, official);

    expect(response.status).toBe(429);
    expect(response.statusText).toBe("Too Many Requests");
    expect(await response.text()).toBe("payload");

    expect(response.headers.get("Retry-After")).toBe("60");
    expect(response.headers.get("Content-Type")).toBe("text/plain");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Access-Control-Allow-Origin"))
      .toBe(official);
  });

  it.each([
    [null, "Origin"],
    ["Accept", "Accept, Origin"],
    ["Accept-Encoding", "Accept-Encoding, Origin"],
    ["Origin", "Origin"],
    ["origin", "origin"],
    ["Accept, Origin", "Accept, Origin"],
    ["*", "*"],
  ])("preserva Vary %j", (previous, expected) => {
    const headers = new Headers();

    if (previous !== null) {
      headers.set("Vary", previous);
    }

    const response = applyMcpCors(
      new Response("payload", { headers }),
      official
    );

    expect(response.headers.get("Vary")).toBe(expected);
  });

  it("sostituisce un wildcard preesistente", () => {
    const response = applyMcpCors(
      new Response(null, {
        headers: {
          "Access-Control-Allow-Origin": "*",
        },
      }),
      official
    );

    expect(response.headers.get("Access-Control-Allow-Origin"))
      .toBe(official);
  });

  it("preserva il wildcard senza Origin", () => {
    const response = applyMcpCors(
      new Response(null),
      null
    );

    expect(response.headers.get("Access-Control-Allow-Origin"))
      .toBe("*");

    expect(response.headers.get("Vary")).toBe("Origin");
  });

  it("non abilita credenziali CORS", () => {
    const response = applyMcpCors(
      new Response(null, {
        headers: {
          "Access-Control-Allow-Credentials": "true",
        },
      }),
      official
    );

    expect(response.headers.get("Access-Control-Allow-Credentials"))
      .toBeNull();
  });

  it.each([202, 204, 304])(
    "preserva una risposta senza body con status %i",
    async (status) => {
      const response = applyMcpCors(
        new Response(null, { status }),
        official
      );

      expect(response.status).toBe(status);
      expect(response.body).toBeNull();
      expect(await response.text()).toBe("");
    }
  );

  it("non modifica gli header della risposta originale", () => {
    const original = new Response(null, {
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Vary": "Accept",
      },
    });

    applyMcpCors(original, official);

    expect(original.headers.get("Access-Control-Allow-Origin"))
      .toBe("*");

    expect(original.headers.get("Vary")).toBe("Accept");
  });

  it("genera un rifiuto senza autorizzazione CORS", async () => {
    const response = rejectMcpOrigin();

    expect(response.status).toBe(403);
    expect(await response.text()).toBe("Forbidden origin");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Vary")).toBe("Origin");
    expect(response.headers.get("Access-Control-Allow-Origin"))
      .toBeNull();
  });
});
