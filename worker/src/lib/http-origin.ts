/**
 * Politica Origin/CORS circoscritta al trasporto MCP.
 *
 * Non costituisce autenticazione: i client server-to-server
 * possono continuare a operare senza header Origin.
 */

function parseOrigin(value: string): URL | null {
  try {
    const url = new URL(value);

    if (
      url.protocol !== "https:" &&
      url.protocol !== "http:"
    ) {
      return null;
    }

    // Accetta esclusivamente origini serializzate,
    // senza path, credenziali, query o frammenti.
    if (url.origin !== value) {
      return null;
    }

    return url;
  } catch {
    return null;
  }
}

function isLoopback(url: URL): boolean {
  return (
    url.hostname === "localhost" ||
    url.hostname === "127.0.0.1" ||
    url.hostname === "[::1]"
  );
}

export function isAllowedMcpOrigin(
  req: Request,
  configuredOrigins?: string,
  allowLocalOrigins = false
): boolean {
  const origin = req.headers.get("origin");

  if (origin === null) {
    return true;
  }

  const parsed = parseOrigin(origin);

  if (parsed === null) {
    return false;
  }

  const target = new URL(req.url);

  if (origin === target.origin) {
    return true;
  }

  // Consente lo sviluppo locale soltanto quando
  // anche il Worker viene raggiunto via loopback.
  if (
    allowLocalOrigins &&
    isLoopback(target) &&
    isLoopback(parsed)
  ) {
    return true;
  }

  const allowed = (configuredOrigins ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => parseOrigin(entry) !== null);

  return allowed.includes(origin);
}

function appendVaryOrigin(headers: Headers): void {
  const vary = headers.get("Vary");

  const fields = (vary ?? "")
    .split(",")
    .map((field) => field.trim().toLowerCase());

  if (fields.includes("*") || fields.includes("origin")) {
    return;
  }

  headers.set(
    "Vary",
    vary ? `${vary}, Origin` : "Origin"
  );
}

export function rejectMcpOrigin(): Response {
  return new Response("Forbidden origin", {
    status: 403,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "Vary": "Origin",
    },
  });
}

export function applyMcpCors(
  response: Response,
  origin: string | null
): Response {
  const headers = new Headers(response.headers);

  appendVaryOrigin(headers);

  if (origin !== null) {
    headers.set("Access-Control-Allow-Origin", origin);
  } else {
    headers.set("Access-Control-Allow-Origin", "*");
  }

  // Il servizio MCP pubblico non usa credenziali CORS.
  headers.delete("Access-Control-Allow-Credentials");

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
