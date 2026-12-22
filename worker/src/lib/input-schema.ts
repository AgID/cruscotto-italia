/**
 * Validazione del sottoinsieme JSON Schema utilizzato dagli inputSchema MCP.
 *
 * Non costituisce un'implementazione completa di JSON Schema.
 * I costrutti non supportati vengono rifiutati esplicitamente.
 * Non modifica gli argomenti e non applica valori di default.
 * Le tolleranze per i client sono in normalizeArgs, da applicare prima.
 */

type Schema = Record<string, unknown>;

type ValidationResult =
  | { kind: "valid" }
  | { kind: "invalid"; message: string }
  | { kind: "unsupported" };

type PropertyValidator = (value: unknown) => boolean;
type InputValidator = (args: Schema) => ValidationResult;

const ROOT_KEYS = new Set([
  "type",
  "properties",
  "required",
  "additionalProperties",
  "description",
  "title",
]);

const ANNOTATION_KEYS = [
  "type",
  "description",
  "title",
  "default",
  "enum",
];

const STRING_KEYS = new Set([
  ...ANNOTATION_KEYS,
  "minLength",
  "maxLength",
  "pattern",
]);

const INTEGER_KEYS = new Set([
  ...ANNOTATION_KEYS,
  "minimum",
  "maximum",
]);

function isObject(value: unknown): value is Schema {
  return typeof value === "object" &&
    value !== null &&
    !Array.isArray(value);
}

function hasOwn(object: Schema, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function assertSchema(condition: unknown): asserts condition {
  if (!condition) {
    throw new Error("Unsupported input schema");
  }
}

function checkKeys(schema: Schema, allowed: Set<string>): void {
  assertSchema(
    Object.keys(schema).every((key) => allowed.has(key))
  );
}

function isLength(value: unknown): value is number {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" &&
    Number.isFinite(value);
}

function compileProperty(schema: Schema): PropertyValidator {
  const type = schema.type;

  assertSchema(type === "string" || type === "integer");

  checkKeys(
    schema,
    type === "string" ? STRING_KEYS : INTEGER_KEYS
  );

  const matchesType = (value: unknown): boolean =>
    type === "string"
      ? typeof value === "string"
      : typeof value === "number" && Number.isInteger(value);

  let enumValues: unknown[] | undefined;

  if (hasOwn(schema, "enum")) {
    assertSchema(
      Array.isArray(schema.enum) &&
      schema.enum.length > 0 &&
      schema.enum.every(matchesType)
    );

    enumValues = [...schema.enum];

    assertSchema(
      new Set(enumValues).size === enumValues.length
    );
  }

  const matchesEnum = (value: unknown): boolean =>
    enumValues === undefined || enumValues.includes(value);

  if (type === "string") {
    const minLength = schema.minLength;
    const maxLength = schema.maxLength;

    assertSchema(
      !hasOwn(schema, "minLength") || isLength(minLength)
    );

    assertSchema(
      !hasOwn(schema, "maxLength") || isLength(maxLength)
    );

    assertSchema(
      minLength === undefined ||
      maxLength === undefined ||
      (minLength as number) <= (maxLength as number)
    );

    let pattern: RegExp | undefined;

    if (hasOwn(schema, "pattern")) {
      assertSchema(typeof schema.pattern === "string");
      pattern = new RegExp(schema.pattern, "u");
    }

    return (value: unknown): boolean => {
      if (typeof value !== "string" || !matchesEnum(value)) {
        return false;
      }

      // JSON Schema misura i code point Unicode,
      // non le unita' UTF-16 di String.length.
      if (minLength !== undefined || maxLength !== undefined) {
        let length = 0;

        for (const _character of value) {
          length++;

          if (
            maxLength !== undefined &&
            length > (maxLength as number)
          ) {
            return false;
          }
        }

        if (
          minLength !== undefined &&
          length < (minLength as number)
        ) {
          return false;
        }
      }

      return pattern === undefined || pattern.test(value);
    };
  }

  const minimum = schema.minimum;
  const maximum = schema.maximum;

  assertSchema(
    !hasOwn(schema, "minimum") || isFiniteNumber(minimum)
  );

  assertSchema(
    !hasOwn(schema, "maximum") || isFiniteNumber(maximum)
  );

  assertSchema(
    minimum === undefined ||
    maximum === undefined ||
    (minimum as number) <= (maximum as number)
  );

  return (value: unknown): boolean =>
    typeof value === "number" &&
    Number.isInteger(value) &&
    matchesEnum(value) &&
    (minimum === undefined || value >= (minimum as number)) &&
    (maximum === undefined || value <= (maximum as number));
}

function compileInputSchema(schema: Schema): InputValidator {
  checkKeys(schema, ROOT_KEYS);

  assertSchema(schema.type === "object");
  assertSchema(schema.additionalProperties === false);
  assertSchema(isObject(schema.properties));

  const validators = new Map<string, PropertyValidator>();

  for (const [name, property] of Object.entries(schema.properties)) {
    assertSchema(isObject(property));
    validators.set(name, compileProperty(property));
  }

  const required = schema.required;

  assertSchema(
    !hasOwn(schema, "required") ||
    (
      Array.isArray(required) &&
      required.every(
        (name) =>
          typeof name === "string" &&
          validators.has(name)
      ) &&
      new Set(required).size === required.length
    )
  );

  const requiredNames = required === undefined
    ? []
    : [...required as string[]];

  return (args: Schema): ValidationResult => {
    if (!isObject(args)) {
      return {
        kind: "invalid",
        message: "arguments must be an object",
      };
    }

    const unknownArgs = Object.keys(args)
      .filter((name) => !validators.has(name))
      .slice(0, 5)
      .map((name) => `'${name.slice(0, 40)}'`);

    if (unknownArgs.length > 0) {
      return {
        kind: "invalid",
        message: `unknown argument(s) ${unknownArgs.join(", ")}`,
      };
    }

    for (const name of requiredNames) {
      if (!hasOwn(args, name)) {
        return {
          kind: "invalid",
          message: `missing required argument '${name}'`,
        };
      }
    }

    for (const [name, validator] of validators) {
      if (hasOwn(args, name) && !validator(args[name])) {
        return {
          kind: "invalid",
          message: `invalid argument '${name}'`,
        };
      }
    }

    return { kind: "valid" };
  };
}

export function validateInputSchema(
  args: Schema,
  schema: Schema
): ValidationResult {
  try {
    return compileInputSchema(schema)(args);
  } catch {
    // Uno schema non supportato e' un errore interno,
    // non un errore imputabile al client.
    return { kind: "unsupported" };
  }
}

/** Intero decimale in formato testo, entro la precisione di Number. */
const INTEGER_TEXT = /^[+-]?[0-9]{1,15}$/;

/**
 * Tolleranze per client che serializzano gli argomenti in modo lasco:
 * - parametro facoltativo a null: trattato come assente;
 * - intero in formato testo ("10"): convertito in numero.
 *
 * Restituisce una copia e tocca solo i parametri dichiarati nello schema.
 * Tutto il resto arriva invariato a validateInputSchema, che lo rifiuta.
 */
export function normalizeArgs(args: Schema, schema: Schema): Schema {
  // Lo spread conserva come proprieta' ordinaria anche una chiave "__proto__".
  const normalized: Schema = { ...args };

  if (!isObject(schema.properties)) {
    return normalized;
  }

  const required = Array.isArray(schema.required) ? schema.required : [];

  for (const [name, property] of Object.entries(schema.properties)) {
    if (!hasOwn(normalized, name)) {
      continue;
    }

    const value = normalized[name];

    if (value === null && !required.includes(name)) {
      delete normalized[name];
    } else if (
      typeof value === "string" &&
      isObject(property) &&
      property.type === "integer" &&
      INTEGER_TEXT.test(value.trim())
    ) {
      normalized[name] = Number(value);
    }
  }

  return normalized;
}
