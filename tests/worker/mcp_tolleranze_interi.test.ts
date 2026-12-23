/**
 * Qualificazione della compatibilita' con interi testuali.
 * Test offline della normalizzazione e dei vincoli inputSchema.
 */
import { describe, expect, it } from "vitest";

import {
  normalizeArgs,
  validateInputSchema,
} from "../../worker/src/lib/input-schema.js";

import {
  tools,
  type ToolName,
} from "../../worker/src/tools/index.js";

type Args = Record<string, unknown>;

type IntegerCase = {
  name: ToolName;
  key: string;
  baseline: Args;
  minimum: number;
  maximum?: number;
};

const integerCases: IntegerCase[] = [
  {
    name: "search_comune",
    key: "limit",
    baseline: { query: "Lecce" },
    minimum: 1,
    maximum: 50,
  },
  {
    name: "anncsu_civico_search",
    key: "limit",
    baseline: { istat_code: "075035" },
    minimum: 1,
    maximum: 500,
  },
  {
    name: "censimento_sezione_search",
    key: "top",
    baseline: {
      istat_code: "075035",
      var_name: "P1",
    },
    minimum: 1,
    maximum: 50,
  },
  {
    name: "censimento_sezione_search",
    key: "min_pop",
    baseline: {
      istat_code: "075035",
      var_name: "P1",
    },
    minimum: 0,
  },
];

describe("Inventario dei parametri interi", () => {
  it("copre tutti i parametri interi del registro", () => {
    const actual: string[] = [];

    for (const [name, tool] of Object.entries(tools)) {
      const properties =
        tool.inputSchema.properties as Record<string, Args>;

      for (const [key, property] of Object.entries(properties)) {
        if (property.type === "integer") {
          actual.push(`${name}.${key}`);
        }
      }
    }

    expect(
      integerCases.map(
        ({ name, key }) => `${name}.${key}`
      ).sort()
    ).toEqual(actual.sort());
  });
});

for (const spec of integerCases) {
  const {
    name,
    key,
    baseline,
    minimum,
    maximum,
  } = spec;

  const schema = tools[name].inputSchema;

  describe(`${name}.${key}`, () => {
    const validValues = Array.from(new Set([
      minimum,
      minimum + 1,
      10,
      ...(maximum === undefined
        ? [100, 999999999999999]
        : [maximum - 1, maximum]),
    ]));

    it.each(validValues)(
      "equivalenza numerica e testuale: %s",
      (value) => {
        const numeric = {
          ...baseline,
          [key]: value,
        };

        const textual = Object.freeze({
          ...baseline,
          [key]: String(value),
        });

        const schemaBefore = JSON.stringify(schema);

        const normalized = normalizeArgs(textual, schema);

        expect(normalized).toStrictEqual(numeric);

        expect(
          normalizeArgs(numeric, schema)
        ).toStrictEqual(numeric);

        expect(
          normalizeArgs(normalized, schema)
        ).toStrictEqual(normalized);

        expect(
          validateInputSchema(normalized, schema).kind
        ).toBe("valid");

        expect(
          validateInputSchema(numeric, schema).kind
        ).toBe("valid");

        expect(textual[key]).toBe(String(value));

        expect(JSON.stringify(schema)).toBe(schemaBefore);
      }
    );

    it.each([
      "0010",
      "+10",
      " 10 ",
      "\t10\n",
      "\u00a010\u00a0",
    ])(
      "normalizza la rappresentazione decimale %j",
      (value) => {
        const normalized = normalizeArgs({
          ...baseline,
          [key]: value,
        }, schema);

        expect(normalized[key]).toBe(10);

        expect(
          validateInputSchema(normalized, schema).kind
        ).toBe("valid");
      }
    );

    const invalidValues: unknown[] = [
      "",
      " ",
      "+",
      "-",
      "10.0",
      "10.5",
      "1e1",
      "0x0a",
      "0b1010",
      "0o12",
      "10abc",
      "abc10",
      "1 0",
      "1_0",
      "++10",
      "--10",
      "Infinity",
      "-Infinity",
      "NaN",
      "\u221210",
      "\uff11\uff10",
      "1\u200b0",
      "1000000000000000",
      "9007199254740993",
      "0000000000000010",
      true,
      false,
      [10],
      { value: 10 },
    ];

    it.each(invalidValues.map(value => [value]))(
      "non converte il valore non ammesso %j",
      (value) => {
        const input = {
          ...baseline,
          [key]: value,
        };

        const normalized = normalizeArgs(input, schema);

        expect(normalized).toStrictEqual(input);

        expect(
          validateInputSchema(normalized, schema).kind
        ).toBe("invalid");
      }
    );

    const outsideBounds = [
      minimum - 1,
      ...(maximum === undefined ? [] : [maximum + 1]),
    ];

    it.each(outsideBounds)(
      "mantiene i vincoli dopo la conversione: %s",
      (value) => {
        const normalized = normalizeArgs({
          ...baseline,
          [key]: String(value),
        }, schema);

        expect(normalized[key]).toBe(value);

        expect(
          validateInputSchema(normalized, schema).kind
        ).toBe("invalid");
      }
    );
  });
}

describe("Identificativi testuali", () => {
  const cases: Array<[ToolName, Args]> = [
    ["search_comune", {
      query: "123",
    }],
    ["comune_kpi", {
      istat_code: "075035",
    }],
    ["comune_dashboard", {
      istat_code: "075035",
    }],
    ["anncsu_civico_search", {
      istat_code: "075035",
      civico: "0010",
      odonimo: "123",
    }],
    ["censimento_sezione_search", {
      istat_code: "075035",
      sez_id: "000123",
    }],
    ["search", {
      query: "123",
    }],
    ["fetch", {
      id: "075035",
    }],
  ];

  it.each(cases)(
    "%s: non converte gli argomenti dichiarati stringa",
    (name, input) => {
      const schema = tools[name].inputSchema;

      expect(
        normalizeArgs(input, schema)
      ).toStrictEqual(input);

      expect(
        validateInputSchema(input, schema).kind
      ).toBe("valid");
    }
  );
});

describe("Interazione tra le due tolleranze", () => {
  it("elimina null e converte interi senza alterare gli altri valori", () => {
    const schema =
      tools.censimento_sezione_search.inputSchema;

    const input = Object.freeze({
      istat_code: "075035",
      var_name: "P1",
      denominator_var: null,
      order: "asc",
      top: "+10",
      min_pop: "0",
    });

    const normalized = normalizeArgs(input, schema);

    expect(normalized).toStrictEqual({
      istat_code: "075035",
      var_name: "P1",
      order: "asc",
      top: 10,
      min_pop: 0,
    });

    expect(
      validateInputSchema(normalized, schema).kind
    ).toBe("valid");

    expect(
      normalizeArgs(normalized, schema)
    ).toStrictEqual(normalized);
  });
});
