/**
 * Qualificazione della compatibilita' con parametri facoltativi nulli.
 * Test offline del normalizzatore e del validatore inputSchema.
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

type NullCase = [
  ToolName,
  string,
  Args
];

const optionalCases: NullCase[] = [
  ["search_comune", "limit", {
    query: "Lecce",
  }],
  ["comune_kpi", "istat_code", {
    denominazione: "Lecce",
  }],
  ["comune_kpi", "denominazione", {
    istat_code: "075035",
  }],
  ["comune_dashboard", "istat_code", {
    denominazione: "Lecce",
  }],
  ["comune_dashboard", "denominazione", {
    istat_code: "075035",
  }],
  ["anncsu_civico_search", "odonimo", {
    istat_code: "075035",
    civico: "5",
  }],
  ["anncsu_civico_search", "civico", {
    istat_code: "075035",
    odonimo: "Roma",
  }],
  ["anncsu_civico_search", "limit", {
    istat_code: "075035",
  }],
  ["censimento_sezione_search", "sez_id", {
    istat_code: "075035",
    var_name: "P1",
  }],
  ["censimento_sezione_search", "var_name", {
    istat_code: "075035",
    sez_id: "123",
  }],
  ["censimento_sezione_search", "denominator_var", {
    istat_code: "075035",
    var_name: "P1",
  }],
  ["censimento_sezione_search", "order", {
    istat_code: "075035",
    var_name: "P1",
  }],
  ["censimento_sezione_search", "top", {
    istat_code: "075035",
    var_name: "P1",
  }],
  ["censimento_sezione_search", "min_pop", {
    istat_code: "075035",
    var_name: "P1",
  }],
];

describe("Parametri facoltativi nulli", () => {
  it("copre tutti i parametri facoltativi del registro", () => {
    const actual: string[] = [];

    for (const [name, tool] of Object.entries(tools)) {
      const schema = tool.inputSchema;
      const properties = schema.properties as Args;
      const required = Array.isArray(schema.required)
        ? schema.required
        : [];

      for (const key of Object.keys(properties)) {
        if (!required.includes(key)) {
          actual.push(`${name}.${key}`);
        }
      }
    }

    const covered = optionalCases.map(
      ([name, key]) => `${name}.${key}`
    );

    expect(covered.sort()).toEqual(actual.sort());
  });

  it.each(optionalCases)(
    "%s: %s nullo equivale al parametro assente",
    (name, key, baseline) => {
      const schema = tools[name].inputSchema;

      const input = Object.freeze({
        ...baseline,
        [key]: null,
      });

      const schemaBefore = JSON.stringify(schema);

      const normalized = normalizeArgs(input, schema);

      expect(normalized).toStrictEqual(baseline);

      expect(
        Object.prototype.hasOwnProperty.call(
          normalized,
          key
        )
      ).toBe(false);

      expect(normalized).not.toBe(input);

      expect(input[key]).toBeNull();

      expect(JSON.stringify(schema)).toBe(schemaBefore);

      expect(
        validateInputSchema(normalized, schema).kind
      ).toBe("valid");

      expect(
        validateInputSchema(baseline, schema).kind
      ).toBe("valid");

      expect(
        normalizeArgs(normalized, schema)
      ).toStrictEqual(normalized);
    }
  );
});

const requiredCases: Array<[ToolName, string, Args]> = [
  ["search_comune", "query", {}],
  ["anncsu_civico_search", "istat_code", {}],
  ["censimento_sezione_search", "istat_code", {
    var_name: "P1",
  }],
  ["search", "query", {}],
  ["fetch", "id", {}],
];

describe("Conservazione dei vincoli obbligatori", () => {
  it.each(requiredCases)(
    "%s: non elimina il parametro obbligatorio %s",
    (name, key, baseline) => {
      const schema = tools[name].inputSchema;
      const input = { ...baseline, [key]: null };

      const normalized = normalizeArgs(input, schema);

      expect(normalized).toStrictEqual(input);

      expect(
        validateInputSchema(normalized, schema).kind
      ).toBe("invalid");
    }
  );
});

describe("Conservazione delle proprieta' non dichiarate", () => {
  it.each(Object.keys(tools) as ToolName[])(
    "%s: non elimina una proprieta' sconosciuta nulla",
    (name) => {
      const schema = tools[name].inputSchema;
      const input = { extra: null };

      const normalized = normalizeArgs(input, schema);

      expect(normalized).toStrictEqual(input);

      expect(
        validateInputSchema(normalized, schema).kind
      ).toBe("invalid");
    }
  );
});

describe("Valori falsy distinti da null", () => {
  const cases: Array<[
    ToolName,
    Args,
    "valid" | "invalid"
  ]> = [
    ["search_comune", {
      query: "Lecce",
      limit: false,
    }, "invalid"],
    ["search_comune", {
      query: "Lecce",
      limit: 0,
    }, "invalid"],
    ["search_comune", {
      query: "Lecce",
      limit: "",
    }, "invalid"],
    ["anncsu_civico_search", {
      istat_code: "075035",
      odonimo: "",
      civico: "",
    }, "valid"],
    ["censimento_sezione_search", {
      istat_code: "075035",
      var_name: "P1",
      min_pop: 0,
    }, "valid"],
    ["censimento_sezione_search", {
      istat_code: "075035",
      var_name: "P1",
      order: "",
    }, "invalid"],
  ];

  it.each(cases)(
    "%s: conserva %j",
    (name, input, expected) => {
      const schema = tools[name].inputSchema;

      const normalized = normalizeArgs(input, schema);

      expect(normalized).toStrictEqual(input);

      expect(
        validateInputSchema(normalized, schema).kind
      ).toBe(expected);
    }
  );
});

describe("Combinazioni di parametri facoltativi", () => {
  it.each([
    "comune_kpi",
    "comune_dashboard",
  ] as const)(
    "%s: entrambi gli identificativi nulli",
    (name) => {
      const schema = tools[name].inputSchema;

      const normalized = normalizeArgs({
        istat_code: null,
        denominazione: null,
      }, schema);

      expect(normalized).toStrictEqual({});

      // La presenza di almeno un identificativo
      // e' un vincolo semantico dell'handler.
      expect(
        validateInputSchema(normalized, schema).kind
      ).toBe("valid");
    }
  );

  it("normalizza tutti i facoltativi del ranking", () => {
    const schema =
      tools.censimento_sezione_search.inputSchema;

    const input = Object.freeze({
      istat_code: "075035",
      sez_id: null,
      var_name: "P1",
      denominator_var: null,
      order: null,
      top: null,
      min_pop: null,
    });

    const normalized = normalizeArgs(input, schema);

    expect(normalized).toStrictEqual({
      istat_code: "075035",
      var_name: "P1",
    });

    expect(
      validateInputSchema(normalized, schema).kind
    ).toBe("valid");
  });

  it("non introduce automaticamente i default", () => {
    const schema = tools.search_comune.inputSchema;

    const normalized = normalizeArgs({
      query: "Lecce",
      limit: null,
    }, schema);

    expect(normalized).toStrictEqual({
      query: "Lecce",
    });
  });
});
