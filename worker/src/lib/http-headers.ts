/**
 * Validazione degli header HTTP delle richieste MCP.
 *
 * Il trasporto corrente produce risposte JSON, non SSE.
 * Accept assente viene mantenuto per compatibilita'.
 */

const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

const QUALITY = /^(?:0(?:\.[0-9]{0,3})?|1(?:\.0{0,3})?)$/;

export function isJsonContentType(
  value: string | null
): boolean {
  if (value === null) {
    return false;
  }

  // Supporta application/json e il parametro charset UTF-8.
  // Non accetta liste di media type o parametri ambigui.
  return /^application\/json(?:[ \t]*;[ \t]*charset[ \t]*=[ \t]*(?:utf-8|"utf-8"))?$/i
    .test(value.trim());
}

export function acceptsJson(
  value: string | null
): boolean {
  if (value === null) {
    return true;
  }

  let bestSpecificity = -1;
  let bestQuality = 0;

  for (const entry of value.split(",")) {
    const [rawType, ...parameters] = entry.split(";");

    const mediaType = rawType.trim().toLowerCase();

    let specificity: number;

    switch (mediaType) {
      case "application/json":
        specificity = 2;
        break;

      case "application/*":
        specificity = 1;
        break;

      case "*/*":
        specificity = 0;
        break;

      default:
        continue;
    }

    let quality = 1;
    let qualitySeen = false;
    let valid = true;

    for (const parameter of parameters) {
      const separator = parameter.indexOf("=");

      if (separator < 0) {
        valid = false;
        break;
      }

      const name = parameter
        .slice(0, separator)
        .trim()
        .toLowerCase();

      const parameterValue = parameter
        .slice(separator + 1)
        .trim();

      if (!TOKEN.test(name)) {
        valid = false;
        break;
      }

      if (name === "q") {
        if (qualitySeen || !QUALITY.test(parameterValue)) {
          valid = false;
          break;
        }

        qualitySeen = true;
        quality = Number(parameterValue);
      } else {
        // Il sottoinsieme supportato non interpreta
        // parametri aggiuntivi delle media range.
        valid = false;
        break;
      }
    }

    if (!valid) {
      // Una media range pertinente ma non valida
      // non deve consentire un fallback permissivo.
      return false;
    }

    if (specificity > bestSpecificity) {
      bestSpecificity = specificity;
      bestQuality = quality;
    } else if (specificity === bestSpecificity) {
      // In presenza di dichiarazioni contrastanti
      // della stessa specificita', prevale la piu'
      // restrittiva.
      bestQuality = Math.min(bestQuality, quality);
    }
  }

  return bestSpecificity >= 0 && bestQuality > 0;
}
