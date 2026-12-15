/**
 * SEC-02: qualificazione del validatore degli inputSchema.
 *
 * Verifica del sottoinsieme JSON Schema supportato,
 * dei casi limite e della gestione degli schemi non supportati.
 */

import { describe, expect, it } from "vitest";

import {
  validateInputSchema,
} from "../../worker/src/lib/input-schema.js";

import { tools } from "../../worker/src/tools/index.js";

type Schema = Record<string, unknown>;

function objectSchema(
  properties: Schema = {},
  required: string[] = []
): Schema {
  return {
    type: "object",
    properties,
    required,
    additionalProperties: false,
  };
}

function propertySchema(property: Schema): Schema {
  return objectSchema({ value: property }, ["value"]);
}

describe("SEC-02: tipi e limiti", () => {
  it.each([
    "",
    "Lecce",
    "Chioggia",
    "123",
  ])("accetta la stringa %j", (value) => {
    expect(
      validateInputSchema(
        { value },
        propertySchema({ type: "string" })
      ).kind
    ).toBe("valid");
  });

  it.each([
    null,
    true,
    false,
    123,
    [],
    {},
  ])("rifiuta il tipo non testuale %j", (value) => {
    expect(
      validateInputSchema(
        { value },
        propertySchema({ type: "string" })
      ).kind
    ).toBe("invalid");
  });

  it.each([
    -1,
    0,
    1,
    50,
  ])("accetta l'intero %j", (value) => {
    expect(
      validateInputSchema(
        { value },
        propertySchema({ type: "integer" })
      ).kind
    ).toBe("valid");
  });

  it.each([
    "10",
    true,
    null,
    1.5,
    NaN,
    Infinity,
    -Infinity,
    [],
    {},
  ])("rifiuta il valore non intero %j", (value) => {
    expect(
      validateInputSchema(
        { value },
        propertySchema({ type: "integer" })
      ).kind
    ).toBe("invalid");
  });

  it.each([
    [0, "invalid"],
    [1, "valid"],
    [25, "valid"],
    [50, "valid"],
    [51, "invalid"],
  ])("applica i limiti numerici: %j", (value, expected) => {
    expect(
      validateInputSchema(
        { value },
        propertySchema({
          type: "integer",
          minimum: 1,
          maximum: 50,
        })
      ).kind
    ).toBe(expected);
  });

  it.each([
    ["", "invalid"],
    ["a", "invalid"],
    ["ab", "valid"],
    ["abc", "valid"],
    ["abcd", "invalid"],
  ])("applica i limiti testuali: %j", (value, expected) => {
    expect(
      validateInputSchema(
        { value },
        propertySchema({
          type: "string",
          minLength: 2,
          maxLength: 3,
        })
      ).kind
    ).toBe(expected);
  });

  it.each([
    ["075035", "valid"],
    ["75035", "invalid"],
    ["0750350", "invalid"],
    ["ABCDEF", "invalid"],
  ])("applica il pattern: %j", (value, expected) => {
    expect(
      validateInputSchema(
        { value },
        propertySchema({
          type: "string",
          pattern: "^[0-9]{6}$",
        })
      ).kind
    ).toBe(expected);
  });

  it.each([
    ["asc", "valid"],
    ["desc", "valid"],
    ["ASC", "invalid"],
    ["", "invalid"],
    [1, "invalid"],
  ])("applica enum: %j", (value, expected) => {
    expect(
      validateInputSchema(
        { value },
        propertySchema({
          type: "string",
          enum: ["asc", "desc"],
        })
      ).kind
    ).toBe(expected);
  });
});

describe("SEC-02: Unicode", () => {
  const schema = propertySchema({
    type: "string",
    minLength: 1,
    maxLength: 1,
  });

  it.each([
    "a",
    "\u00e8",
    "\u{1F600}",
    "\u{1F680}",
  ])("conta un singolo code point: %j", (value) => {
    expect(
      validateInputSchema({ value }, schema).kind
    ).toBe("valid");
  });

  it.each([
    "",
    "ab",
    "\u{1F600}\u{1F680}",
    "e\u0301",
  ])("applica il limite Unicode: %j", (value) => {
    expect(
      validateInputSchema({ value }, schema).kind
    ).toBe("invalid");
  });
});

describe("SEC-02: obbligatorieta e immutabilita", () => {
  it("rifiuta una proprieta obbligatoria assente", () => {
    expect(
      validateInputSchema(
        {},
        propertySchema({ type: "string" })
      ).kind
    ).toBe("invalid");
  });

  it("ammette una proprieta opzionale assente", () => {
    expect(
      validateInputSchema(
        {},
        objectSchema({
          value: { type: "string" },
        })
      ).kind
    ).toBe("valid");
  });

  it("non applica automaticamente il default", () => {
    const args = Object.freeze({});

    const schema = objectSchema({
      limit: {
        type: "integer",
        default: 10,
      },
    });

    expect(
      validateInputSchema(args, schema).kind
    ).toBe("valid");

    expect(args).toEqual({});
  });

  it("non sostituisce un argomento obbligatorio con il default", () => {
    expect(
      validateInputSchema(
        {},
        propertySchema({
          type: "integer",
          default: 10,
        })
      ).kind
    ).toBe("invalid");
  });

  it("non modifica gli argomenti validi", () => {
    const args = Object.freeze({
      query: "  Lecce  ",
      limit: 10,
    });

    const schema = objectSchema({
      query: { type: "string" },
      limit: { type: "integer" },
    });

    expect(
      validateInputSchema(args, schema).kind
    ).toBe("valid");

    expect(args).toEqual({
      query: "  Lecce  ",
      limit: 10,
    });
  });

  it("non modifica lo schema", () => {
    const schema = objectSchema({
      value: {
        type: "string",
        enum: ["asc", "desc"],
      },
    });

    const original = JSON.stringify(schema);

    validateInputSchema({ value: "asc" }, schema);

    expect(JSON.stringify(schema)).toBe(original);
  });
});

describe("SEC-02: schemi non supportati", () => {
  const unsupportedProperties: Schema[] = [
    {},
    { type: "boolean" },
    { type: "number" },
    { type: "array" },
    { type: "object" },
    { type: ["string", "null"] },
    { type: "string", format: "uri" },
    { type: "string", const: "test" },
    { type: "string", minLength: -1 },
    { type: "string", maxLength: 1.5 },
    { type: "string", minLength: "2" },
    { type: "string", minLength: 5, maxLength: 2 },
    { type: "string", pattern: "[" },
    { type: "string", pattern: 123 },
    { type: "string", enum: [] },
    { type: "string", enum: ["a", "a"] },
    { type: "string", enum: ["a", 1] },
    { type: "integer", minimum: "1" },
    { type: "integer", maximum: Infinity },
    { type: "integer", minimum: 10, maximum: 1 },
    { type: "integer", multipleOf: 2 },
    { type: "integer", exclusiveMinimum: 0 },
    { type: "integer", minLength: 2 },
    { type: "string", minimum: 2 },
  ];

  it.each(unsupportedProperties)(
    "rifiuta lo schema di proprieta %j",
    (property) => {
      expect(
        validateInputSchema(
          { value: "test" },
          propertySchema(property)
        ).kind
      ).toBe("unsupported");
    }
  );

  it.each(unsupportedProperties)(
    "rifiuta anche la proprieta opzionale non supportata %j",
    (property) => {
      expect(
        validateInputSchema(
          {},
          objectSchema({ value: property })
        ).kind
      ).toBe("unsupported");
    }
  );

  const unsupportedRoots: Schema[] = [
    {},
    { type: "array" },
    { ...objectSchema(), additionalProperties: true },
    { ...objectSchema(), properties: null },
    { ...objectSchema(), properties: [] },
    { ...objectSchema(), required: "value" },
    { ...objectSchema(), required: ["missing"] },
    { ...objectSchema(), required: [123] },
    {
      ...propertySchema({ type: "string" }),
      required: ["value", "value"],
    },
    { ...objectSchema(), anyOf: [] },
    { ...objectSchema(), allOf: [] },
    { ...objectSchema(), oneOf: [] },
    { ...objectSchema(), if: {} },
    { ...objectSchema(), "$ref": "#/definitions/test" },
  ];

  it.each(unsupportedRoots)(
    "rifiuta lo schema radice %j",
    (schema) => {
      expect(
        validateInputSchema({}, schema).kind
      ).toBe("unsupported");
    }
  );
});

describe("SEC-02: copertura del registro MCP", () => {
  it.each(Object.entries(tools))(
    "supporta integralmente lo schema di %s",
    (_name, tool) => {
      expect(
        validateInputSchema({}, tool.inputSchema).kind
      ).not.toBe("unsupported");
    }
  );
});
