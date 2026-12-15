/**
 * SEC-02: qualificazione del lettore incrementale HTTP.
 *
 * Verifica dei limiti, della decodifica UTF-8 e del
 * rilascio delle risorse mediante stream sintetici.
 */

import { describe, expect, it, vi } from "vitest";

import {
  BodyTooLargeError,
  MAX_MCP_BODY_BYTES,
  readMcpJson,
} from "../../worker/src/lib/http-body.js";

const encoder = new TextEncoder();

function makeRequest(
  stream: ReadableStream<Uint8Array>,
  headers: Record<string, string> = {}
): Request {
  return new Request("https://mcp.test/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
    body: stream,
    duplex: "half",
  } as RequestInit);
}

function chunks(
  values: Uint8Array[]
): ReadableStream<Uint8Array> {
  let index = 0;

  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index === values.length) {
        controller.close();
        return;
      }

      controller.enqueue(values[index++]);
    },
  });
}

function paddedJson(size: number): Uint8Array {
  const base = '{"ok":true}';

  return encoder.encode(
    base + " ".repeat(size - base.length)
  );
}

describe("SEC-02: lettura incrementale HTTP", () => {
  it("mantiene il limite applicativo di 64 KiB", () => {
    expect(MAX_MCP_BODY_BYTES).toBe(65536);
  });

  it("legge correttamente piu chunk", async () => {
    const req = makeRequest(chunks([
      encoder.encode('{"query":'),
      encoder.encode('"Lecce"'),
      encoder.encode('}'),
    ]));

    expect(await readMcpJson(req)).toEqual({
      query: "Lecce",
    });

    expect(req.body?.locked).toBe(false);
  });

  it.each([
    MAX_MCP_BODY_BYTES - 1,
    MAX_MCP_BODY_BYTES,
  ])("accetta %i byte distribuiti su piu chunk", async (size) => {
    const body = paddedJson(size);

    const req = makeRequest(chunks([
      body.slice(0, 16384),
      body.slice(16384, 32768),
      body.slice(32768, 49152),
      body.slice(49152),
    ]));

    expect(await readMcpJson(req)).toEqual({
      ok: true,
    });

    expect(req.body?.locked).toBe(false);
  });

  it("rifiuta il superamento cumulativo del limite", async () => {
    const body = paddedJson(MAX_MCP_BODY_BYTES + 1);

    const req = makeRequest(chunks([
      body.slice(0, 32768),
      body.slice(32768),
    ]));

    await expect(readMcpJson(req))
      .rejects.toBeInstanceOf(BodyTooLargeError);

    expect(req.body?.locked).toBe(false);
  });

  it("non si fida di un Content-Length sottostimato", async () => {
    const req = makeRequest(
      chunks([
        paddedJson(MAX_MCP_BODY_BYTES),
        encoder.encode(" "),
      ]),
      { "Content-Length": "10" }
    );

    await expect(readMcpJson(req))
      .rejects.toBeInstanceOf(BodyTooLargeError);
  });

  it("rifiuta Content-Length eccessivo senza leggere il body", async () => {
    const req = makeRequest(
      chunks([encoder.encode("{}")]),
      {
        "Content-Length": String(MAX_MCP_BODY_BYTES + 1),
      }
    );

    await expect(readMcpJson(req))
      .rejects.toBeInstanceOf(BodyTooLargeError);

    expect(req.bodyUsed).toBe(false);
    expect(req.body?.locked).toBe(false);
  });

  it("mantiene il limite con Content-Length non numerico", async () => {
    const req = makeRequest(
      chunks([paddedJson(MAX_MCP_BODY_BYTES + 1)]),
      { "Content-Length": "invalid" }
    );

    await expect(readMcpJson(req))
      .rejects.toBeInstanceOf(BodyTooLargeError);
  });
});

describe("SEC-02: decodifica UTF-8 incrementale", () => {
  it.each([
    "\u00e8",
    "\u20ac",
    "\u{1F600}",
    "Citt\u00e0 di Chioggia",
  ])("preserva UTF-8 frammentato: %j", async (text) => {
    const body = encoder.encode(
      JSON.stringify({ text })
    );

    const values = Array.from(
      body,
      (byte) => new Uint8Array([byte])
    );

    const req = makeRequest(chunks(values));

    expect(await readMcpJson(req)).toEqual({ text });
    expect(req.body?.locked).toBe(false);
  });

  it("preserva il comportamento del decoder con BOM UTF-8", async () => {
    const req = makeRequest(chunks([
      new Uint8Array([0xef]),
      new Uint8Array([0xbb]),
      new Uint8Array([0xbf]),
      encoder.encode('{"ok":true}'),
    ]));

    expect(await readMcpJson(req)).toEqual({
      ok: true,
    });
  });
});

describe("SEC-02: cancellazione e rilascio dello stream", () => {
  it("cancella lo stream al superamento del limite", async () => {
    const cancel = vi.fn();

    let reads = 0;

    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        reads++;

        controller.enqueue(
          new Uint8Array(32768)
        );
      },
      cancel,
    }, {
      highWaterMark: 0,
    });

    const req = makeRequest(stream);

    await expect(readMcpJson(req))
      .rejects.toBeInstanceOf(BodyTooLargeError);

    expect(reads).toBe(3);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(stream.locked).toBe(false);
  });

  it("non attende il completamento della cancellazione", async () => {
    let finishCancellation!: () => void;

    const pending = new Promise<void>((resolve) => {
      finishCancellation = resolve;
    });

    const cancel = vi.fn(() => pending);

    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(
          new Uint8Array(MAX_MCP_BODY_BYTES + 1)
        );
      },
      cancel,
    }, {
      highWaterMark: 0,
    });

    const req = makeRequest(stream);

    try {
      await expect(readMcpJson(req))
        .rejects.toBeInstanceOf(BodyTooLargeError);

      expect(cancel).toHaveBeenCalledTimes(1);
      expect(stream.locked).toBe(false);
    } finally {
      finishCancellation();
    }
  });

  it("gestisce il fallimento asincrono della cancellazione", async () => {
    const cancel = vi.fn(async () => {
      throw new Error("Errore sintetico di cancellazione");
    });

    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(
          new Uint8Array(MAX_MCP_BODY_BYTES + 1)
        );
      },
      cancel,
    }, {
      highWaterMark: 0,
    });

    const req = makeRequest(stream);

    await expect(readMcpJson(req))
      .rejects.toBeInstanceOf(BodyTooLargeError);

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(stream.locked).toBe(false);
  });

  it("rilascia il lock quando la lettura fallisce", async () => {
    const error = new Error("Errore sintetico di lettura");

    let reads = 0;

    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (reads++ === 0) {
          controller.enqueue(
            encoder.encode('{"query":')
          );
        } else {
          controller.error(error);
        }
      },
    }, {
      highWaterMark: 0,
    });

    const req = makeRequest(stream);

    await expect(readMcpJson(req))
      .rejects.toBe(error);

    expect(stream.locked).toBe(false);
  });

  it("rilascia il lock dopo un errore di parsing", async () => {
    const req = makeRequest(
      chunks([encoder.encode("{")])
    );

    await expect(readMcpJson(req))
      .rejects.toBeInstanceOf(SyntaxError);

    expect(req.body?.locked).toBe(false);
  });

  it("gestisce un body assente", async () => {
    const req = new Request("https://mcp.test/mcp", {
      method: "POST",
    });

    await expect(readMcpJson(req))
      .rejects.toBeInstanceOf(SyntaxError);
  });

  it("gestisce uno stream vuoto", async () => {
    const req = makeRequest(chunks([]));

    await expect(readMcpJson(req))
      .rejects.toBeInstanceOf(SyntaxError);

    expect(req.body?.locked).toBe(false);
  });
});
