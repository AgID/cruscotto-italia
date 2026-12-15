/**
 * Lettura limitata del corpo HTTP delle richieste MCP.
 *
 * Il limite viene applicato ai byte effettivamente ricevuti,
 * indipendentemente dalla presenza di Content-Length.
 */

export const MAX_MCP_BODY_BYTES = 64 * 1024;

export class BodyTooLargeError extends Error {
  constructor() {
    super("Request body too large");
    this.name = "BodyTooLargeError";
  }
}

export async function readMcpJson(
  req: Request
): Promise<unknown> {
  const declaredLength = req.headers.get("content-length");

  // Content-Length permette un rifiuto anticipato,
  // ma non sostituisce il controllo dello stream.
  if (
    declaredLength !== null &&
    /^[0-9]+$/.test(declaredLength) &&
    Number(declaredLength) > MAX_MCP_BODY_BYTES
  ) {
    throw new BodyTooLargeError();
  }

  if (req.body === null) {
    return JSON.parse("");
  }

  const reader = req.body.getReader();
  const decoder = new TextDecoder("utf-8");
  const parts: string[] = [];

  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      if (value.byteLength > MAX_MCP_BODY_BYTES - totalBytes) {
        // La cancellazione non deve ritardare la risposta HTTP.
        void reader.cancel().catch(() => undefined);

        throw new BodyTooLargeError();
      }

      totalBytes += value.byteLength;

      // Mantiene lo stato del decoder tra chunk consecutivi.
      parts.push(decoder.decode(value, { stream: true }));
    }

    parts.push(decoder.decode());

    return JSON.parse(parts.join(""));
  } finally {
    reader.releaseLock();
  }
}
