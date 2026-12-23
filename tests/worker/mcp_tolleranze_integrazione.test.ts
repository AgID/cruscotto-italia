/**
 * Qualificazione funzionale delle tolleranze MCP.
 *
 * Dispatcher e handler reali.
 * Dataset sintetici deterministici.
 * Nessun accesso alla rete.
 * Cache in memoria disabilitata per evitare falsi positivi.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { ToolName } from "../../worker/src/tools/index.js";
import { createHarness, type Args } from "./helpers/mcp_tolleranze.js";

vi.mock("../../worker/src/lib/memcache.js", () => ({
  memGet: vi.fn(() => null),
  memPut: vi.fn(),
}));

const ISTAT = "075035";
const { call, result, networkMock, rateLimit, setup, teardown } = createHarness(ISTAT);

beforeEach(setup);
afterEach(teardown);

async function equivalent(
  name: ToolName,
  canonical: Args,
  compatible: Args
) {
  networkMock.mockClear();

  const first = await call(name, canonical);

  expect(networkMock).toHaveBeenCalled();

  const firstRequests = networkMock.mock.calls.map(
    ([input]) => new URL(String(input)).pathname
  );

  networkMock.mockClear();

  const second = await call(name, compatible);

  expect(networkMock).toHaveBeenCalled();

  const secondRequests = networkMock.mock.calls.map(
    ([input]) => new URL(String(input)).pathname
  );

  expect(secondRequests).toStrictEqual(firstRequests);
  expect(second).toStrictEqual(first);

  return result(second);
}

describe("Compatibilita' funzionale dei parametri nulli", () => {
  it("search_comune: limite nullo applica il default", async () => {
    const r = await equivalent(
      "search_comune",
      { query: "Lecce" },
      { query: "Lecce", limit: null }
    );

    expect(r.count).toBe(10);
    expect(r.results).toHaveLength(10);
    expect(r.results[0].istat_code).toBe("000001");
  });

  for (const name of [
    "comune_kpi",
    "comune_dashboard",
  ] as const) {
    it(`${name}: ISTAT nullo consente la ricerca per nome`, async () => {
      const r = await equivalent(
        name,
        { denominazione: "Lecce" },
        {
          denominazione: "Lecce",
          istat_code: null,
        }
      );

      expect(r.anagrafica.istat_code).toBe(ISTAT);
      expect(r.demografia.popolazione).toBe(1000);
    });

    it(`${name}: denominazione nulla conserva ISTAT`, async () => {
      const r = await equivalent(
        name,
        { istat_code: ISTAT },
        {
          istat_code: ISTAT,
          denominazione: null,
        }
      );

      expect(r.anagrafica.istat_code).toBe(ISTAT);
    });

    it(`${name}: entrambi nulli non aggirano il vincolo semantico`, async () => {
      const omitted = await call(name, {});

      const nullable = await call(name, {
        istat_code: null,
        denominazione: null,
      });

      expect(nullable).toStrictEqual(omitted);
      expect(nullable.error.code).toBe(-32602);
      expect(networkMock).not.toHaveBeenCalled();
    });
  }

  it("ANNCSU: odonimo nullo conserva il filtro civico", async () => {
    const r = await equivalent(
      "anncsu_civico_search",
      { istat_code: ISTAT, civico: "5" },
      {
        istat_code: ISTAT,
        civico: "5",
        odonimo: null,
      }
    );

    expect(r.count).toBe(1);
    expect(r.results[0].civico).toBe("5");
  });

  it("ANNCSU: civico nullo conserva il filtro odonimo", async () => {
    const r = await equivalent(
      "anncsu_civico_search",
      { istat_code: ISTAT, odonimo: "Roma" },
      {
        istat_code: ISTAT,
        odonimo: "Roma",
        civico: null,
      }
    );

    expect(r.count).toBe(300);
    expect(r.results).toHaveLength(50);
    expect(r._truncated).toBe(true);
  });

  it("ANNCSU: tutti i facoltativi nulli", async () => {
    const r = await equivalent(
      "anncsu_civico_search",
      { istat_code: ISTAT },
      {
        istat_code: ISTAT,
        odonimo: null,
        civico: null,
        limit: null,
      }
    );

    expect(r.query.limit).toBe(50);
    expect(r.results).toHaveLength(50);
    expect(r._truncated).toBe(true);
  });

  it("Censimento: sez_id nullo mantiene il ranking", async () => {
    const r = await equivalent(
      "censimento_sezione_search",
      { istat_code: ISTAT, var_name: "P1" },
      {
        istat_code: ISTAT,
        var_name: "P1",
        sez_id: null,
      }
    );

    expect(r.mode).toBe("ranking");
    expect(r.risultati[0].sez_id).toBe("1004");
  });

  it("Censimento: var_name nullo mantiene il lookup", async () => {
    const r = await equivalent(
      "censimento_sezione_search",
      { istat_code: ISTAT, sez_id: "1003" },
      {
        istat_code: ISTAT,
        sez_id: "1003",
        var_name: null,
      }
    );

    expect(r.mode).toBe("lookup");
    expect(r.risultato.vars.P1).toBe(100);
  });

  it("Censimento: tutti i default del ranking", async () => {
    const r = await equivalent(
      "censimento_sezione_search",
      { istat_code: ISTAT, var_name: "P1" },
      {
        istat_code: ISTAT,
        var_name: "P1",
        sez_id: null,
        denominator_var: null,
        order: null,
        top: null,
        min_pop: null,
      }
    );

    expect(r.query).toStrictEqual({
      var_name: "P1",
      denominator_var: null,
      order: "desc",
      top: 10,
      min_pop: 0,
    });

    expect(r.risultati.map((x: any) => x.vars.P1))
      .toEqual([200, 100, 10, 0]);
  });

  it("Censimento: var_name nullo senza lookup rimane un errore", async () => {
    const omitted = await call(
      "censimento_sezione_search",
      { istat_code: ISTAT }
    );

    const nullable = await call(
      "censimento_sezione_search",
      {
        istat_code: ISTAT,
        var_name: null,
      }
    );

    expect(nullable).toStrictEqual(omitted);
    expect(nullable.error).toBeDefined();
    expect(networkMock).not.toHaveBeenCalled();
  });
});

describe("Compatibilita' funzionale degli interi testuali", () => {
  it.each([1, 10, 50])(
    "search_comune: limite %s",
    async (limit) => {
      const r = await equivalent(
        "search_comune",
        { query: "Lecce", limit },
        { query: "Lecce", limit: String(limit) }
      );

      expect(r.count).toBe(limit);
      expect(r.results).toHaveLength(limit);
    }
  );

  it.each([1, 50, 500])(
    "ANNCSU: limite %s",
    async (limit) => {
      const r = await equivalent(
        "anncsu_civico_search",
        { istat_code: ISTAT, limit },
        { istat_code: ISTAT, limit: String(limit) }
      );

      expect(r.query.limit).toBe(limit);
      expect(r.results).toHaveLength(limit);
      expect(r._truncated).toBe(true);
    }
  );

  it.each([1, 2, 50])(
    "Censimento: top %s",
    async (top) => {
      const base = {
        istat_code: ISTAT,
        var_name: "P1",
      };

      const r = await equivalent(
        "censimento_sezione_search",
        { ...base, top },
        { ...base, top: String(top) }
      );

      expect(r.query.top).toBe(top);
      expect(r.risultati).toHaveLength(Math.min(top, 4));
      expect(r.risultati[0].vars.P1).toBe(200);
    }
  );

  const filters: Array<[number, number[]]> = [
    [0, [200, 100, 10, 0]],
    [10, [200, 100, 10]],
    [100, [200, 100]],
    [200, [200]],
    [201, []],
    [999999999999999, []],
  ];

  it.each(filters)(
    "Censimento: min_pop %s",
    async (minPop, expected) => {
      const base = {
        istat_code: ISTAT,
        var_name: "P1",
      };

      const r = await equivalent(
        "censimento_sezione_search",
        { ...base, min_pop: minPop },
        { ...base, min_pop: String(minPop) }
      );

      expect(r.query.min_pop).toBe(minPop);
      expect(r.n_sezioni_qualificate).toBe(expected.length);

      expect(r.risultati.map((x: any) => x.vars.P1))
        .toEqual(expected);
    }
  );

  it("Censimento: ranking percentuale e ordinamento", async () => {
    const base = {
      istat_code: ISTAT,
      var_name: "ST19",
      denominator_var: "ST1",
      order: "asc",
    };

    const r = await equivalent(
      "censimento_sezione_search",
      {
        ...base,
        top: 2,
        min_pop: 10,
      },
      {
        ...base,
        top: "+02",
        min_pop: " 10 ",
        sez_id: null,
      }
    );

    expect(r.query.top).toBe(2);
    expect(r.query.min_pop).toBe(10);
    expect(r.query.order).toBe("asc");
    expect(r.n_sezioni_qualificate).toBe(3);

    expect(r.risultati.map((x: any) => x.sez_id))
      .toEqual(["1004", "1003"]);
  });
});

describe("Rifiuto prima dell'accesso ai dati", () => {
  const invalidCases: Array<[ToolName, Args]> = [
    ["search_comune", {
      query: "Lecce", limit: "51",
    }],
    ["search_comune", {
      query: "Lecce", limit: "1e1",
    }],
    ["anncsu_civico_search", {
      istat_code: ISTAT, limit: "501",
    }],
    ["anncsu_civico_search", {
      istat_code: ISTAT, limit: "0x10",
    }],
    ["censimento_sezione_search", {
      istat_code: ISTAT, var_name: "P1", top: "51",
    }],
    ["censimento_sezione_search", {
      istat_code: ISTAT, var_name: "P1", min_pop: "-1",
    }],
    ["censimento_sezione_search", {
      istat_code: ISTAT, var_name: "P1", min_pop: "1.5",
    }],
    ["censimento_sezione_search", {
      istat_code: ISTAT,
      var_name: "P1",
      min_pop: "9007199254740993",
    }],
    ["anncsu_civico_search", {
      istat_code: null,
    }],
    ["censimento_sezione_search", {
      istat_code: null, var_name: "P1",
    }],
  ];

  it.each(invalidCases)(
    "%s: rifiuta %j senza accesso ai dati",
    async (name, args) => {
      const r = await call(name, args);

      expect(r.error.code).toBe(-32602);
      expect(r.result).toBeUndefined();
      expect(networkMock).not.toHaveBeenCalled();
      expect(rateLimit).not.toHaveBeenCalled();
    }
  );
});
