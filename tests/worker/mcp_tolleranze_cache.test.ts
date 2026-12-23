/**
 * Qualificazione delle cache reali con le tolleranze MCP.
 * Dispatcher e handler originali, dataset sintetici offline.
 * Orologio controllato per isolare i casi tramite scadenza TTL.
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

const ISTAT = "990001";
let testClock = Date.UTC(2026, 0, 1);
const { call, result, networkMock, rateLimit, setup, teardown } = createHarness(ISTAT);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(testClock);
  setup();
});

afterEach(() => {
  testClock = Date.now() + 2 * 24 * 60 * 60 * 1000;
  try {
    teardown();
  } finally {
    vi.useRealTimers();
  }
});

function shardReads(key: string): number {
  return networkMock.mock.calls.filter(([input]) => {
    return new URL(String(input)).pathname === `/data/${key}`;
  }).length;
}

const ANNCSU_SHARD = `anncsu_full/${ISTAT}.json`;
const CENSIMENTO_SHARD = `censimento_full/${ISTAT}.geojson`;

const anncsuBase = {
  istat_code: ISTAT,
};

const rankingBase = {
  istat_code: ISTAT,
  var_name: "P1",
};

async function sameCacheEntry(
  name: ToolName,
  shard: string,
  firstArgs: Args,
  secondArgs: Args
) {
  expect(shardReads(shard)).toBe(0);

  const first = await call(name, firstArgs);
  result(first);

  expect(shardReads(shard)).toBe(1);

  const second = await call(name, secondArgs);
  result(second);

  expect(second).toStrictEqual(first);

  // L'anagrafica puo' essere riletta.
  // Lo shard applicativo deve provenire dalla cache.
  expect(shardReads(shard)).toBe(1);

  return result(second);
}

describe("Cache ANNCSU: equivalenza delle tolleranze", () => {
  it("omissione e null condividono la cache", async () => {
    const r = await sameCacheEntry(
      "anncsu_civico_search",
      ANNCSU_SHARD,
      anncsuBase,
      {
        ...anncsuBase,
        odonimo: null,
        civico: null,
        limit: null,
      }
    );

    expect(r.query.limit).toBe(50);
    expect(r.results).toHaveLength(50);
  });

  it("null e omissione condividono la cache", async () => {
    await sameCacheEntry(
      "anncsu_civico_search",
      ANNCSU_SHARD,
      {
        ...anncsuBase,
        limit: null,
      },
      anncsuBase
    );
  });

  it("intero nativo e testuale condividono la cache", async () => {
    const r = await sameCacheEntry(
      "anncsu_civico_search",
      ANNCSU_SHARD,
      { ...anncsuBase, limit: 10 },
      { ...anncsuBase, limit: "10" }
    );

    expect(r.results).toHaveLength(10);
  });

  it("intero testuale e nativo condividono la cache", async () => {
    await sameCacheEntry(
      "anncsu_civico_search",
      ANNCSU_SHARD,
      { ...anncsuBase, limit: "10" },
      { ...anncsuBase, limit: 10 }
    );
  });

  it("rappresentazioni testuali equivalenti", async () => {
    await sameCacheEntry(
      "anncsu_civico_search",
      ANNCSU_SHARD,
      { ...anncsuBase, limit: "+0010" },
      { ...anncsuBase, limit: " 10 " }
    );
  });

  it("limiti differenti mantengono risultati distinti", async () => {
    const a = result(await call(
      "anncsu_civico_search",
      { ...anncsuBase, limit: "10" }
    ));

    const b = result(await call(
      "anncsu_civico_search",
      { ...anncsuBase, limit: "20" }
    ));

    expect(a.results).toHaveLength(10);
    expect(b.results).toHaveLength(20);
    expect(shardReads(ANNCSU_SHARD)).toBe(2);

    const again = result(await call(
      "anncsu_civico_search",
      { ...anncsuBase, limit: 10 }
    ));

    expect(again).toStrictEqual(a);
    expect(shardReads(ANNCSU_SHARD)).toBe(2);
  });

  it("filtri differenti non condividono la cache", async () => {
    const a = result(await call(
      "anncsu_civico_search",
      {
        ...anncsuBase,
        odonimo: "Roma",
        civico: null,
      }
    ));

    const b = result(await call(
      "anncsu_civico_search",
      {
        ...anncsuBase,
        odonimo: "Milano",
        civico: null,
      }
    ));

    expect(a.count).toBe(300);
    expect(b.count).toBe(210);
    expect(shardReads(ANNCSU_SHARD)).toBe(2);
  });
});

describe("Cache censimento: equivalenza delle tolleranze", () => {
  it("default omessi e nulli condividono la cache", async () => {
    const r = await sameCacheEntry(
      "censimento_sezione_search",
      CENSIMENTO_SHARD,
      rankingBase,
      {
        ...rankingBase,
        sez_id: null,
        denominator_var: null,
        order: null,
        top: null,
        min_pop: null,
      }
    );

    expect(r.query.top).toBe(10);
    expect(r.query.min_pop).toBe(0);
    expect(r.risultati).toHaveLength(4);
  });

  it("top e min_pop testuali condividono la cache", async () => {
    const r = await sameCacheEntry(
      "censimento_sezione_search",
      CENSIMENTO_SHARD,
      {
        ...rankingBase,
        top: 2,
        min_pop: 100,
      },
      {
        ...rankingBase,
        top: "2",
        min_pop: "100",
      }
    );

    expect(r.risultati).toHaveLength(2);
    expect(r.query.min_pop).toBe(100);
  });

  it("conversione inversa con segni e spazi", async () => {
    await sameCacheEntry(
      "censimento_sezione_search",
      CENSIMENTO_SHARD,
      {
        ...rankingBase,
        top: "+02",
        min_pop: " 100 ",
      },
      {
        ...rankingBase,
        top: 2,
        min_pop: 100,
      }
    );
  });

  it("zero testuale e filtro omesso condividono la cache", async () => {
    await sameCacheEntry(
      "censimento_sezione_search",
      CENSIMENTO_SHARD,
      rankingBase,
      {
        ...rankingBase,
        min_pop: "0",
      }
    );
  });

  it("top differenti mantengono cache distinte", async () => {
    const a = result(await call(
      "censimento_sezione_search",
      { ...rankingBase, top: "1" }
    ));

    const b = result(await call(
      "censimento_sezione_search",
      { ...rankingBase, top: "2" }
    ));

    expect(a.risultati).toHaveLength(1);
    expect(b.risultati).toHaveLength(2);
    expect(shardReads(CENSIMENTO_SHARD)).toBe(2);
  });

  it("min_pop differenti mantengono cache distinte", async () => {
    const a = result(await call(
      "censimento_sezione_search",
      { ...rankingBase, min_pop: "0" }
    ));

    const b = result(await call(
      "censimento_sezione_search",
      { ...rankingBase, min_pop: "100" }
    ));

    expect(a.n_sezioni_qualificate).toBe(4);
    expect(b.n_sezioni_qualificate).toBe(2);
    expect(shardReads(CENSIMENTO_SHARD)).toBe(2);

    const again = result(await call(
      "censimento_sezione_search",
      { ...rankingBase, min_pop: 0 }
    ));

    expect(again).toStrictEqual(a);
    expect(shardReads(CENSIMENTO_SHARD)).toBe(2);
  });

  it("lookup e ranking mantengono cache distinte", async () => {
    const a = result(await call(
      "censimento_sezione_search",
      {
        istat_code: ISTAT,
        sez_id: "1003",
        var_name: null,
      }
    ));

    const b = result(await call(
      "censimento_sezione_search",
      {
        ...rankingBase,
        sez_id: null,
      }
    ));

    expect(a.mode).toBe("lookup");
    expect(a.risultato.vars.P1).toBe(100);
    expect(b.mode).toBe("ranking");
    expect(b.risultati).toHaveLength(4);
    expect(shardReads(CENSIMENTO_SHARD)).toBe(2);
  });

  it("ranking assoluto e percentuale restano distinti", async () => {
    const base = {
      istat_code: ISTAT,
      var_name: "ST19",
    };

    const a = result(await call(
      "censimento_sezione_search",
      {
        ...base,
        denominator_var: null,
      }
    ));

    const b = result(await call(
      "censimento_sezione_search",
      {
        ...base,
        denominator_var: "ST1",
      }
    ));

    expect(a.query.denominator_var).toBeNull();
    expect(b.query.denominator_var).toBe("ST1");
    expect(a._computed_label).not.toBe(b._computed_label);
    expect(shardReads(CENSIMENTO_SHARD)).toBe(2);
  });
});

describe("Validazione con cache gia' popolata", () => {
  it("ANNCSU: la cache non aggira i vincoli numerici", async () => {
    result(await call(
      "anncsu_civico_search",
      { ...anncsuBase, limit: 10 }
    ));

    networkMock.mockClear();
    rateLimit.mockClear();

    const invalid = await call(
      "anncsu_civico_search",
      { ...anncsuBase, limit: "1e1" }
    );

    expect(invalid.error.code).toBe(-32602);
    expect(invalid.result).toBeUndefined();
    expect(networkMock).not.toHaveBeenCalled();
    expect(rateLimit).not.toHaveBeenCalled();
  });

  it("Censimento: la cache non aggira i vincoli numerici", async () => {
    result(await call(
      "censimento_sezione_search",
      {
        ...rankingBase,
        top: 10,
        min_pop: 0,
      }
    ));

    networkMock.mockClear();
    rateLimit.mockClear();

    const invalid = await call(
      "censimento_sezione_search",
      {
        ...rankingBase,
        top: "10.0",
        min_pop: "0",
      }
    );

    expect(invalid.error.code).toBe(-32602);
    expect(invalid.result).toBeUndefined();
    expect(networkMock).not.toHaveBeenCalled();
    expect(rateLimit).not.toHaveBeenCalled();
  });
});

describe("Scadenza della cache", () => {
  it("ricarica lo shard dopo la scadenza TTL", async () => {
    const args = {
      ...anncsuBase,
      limit: "10",
    };

    const first = await call(
      "anncsu_civico_search",
      args
    );

    result(first);
    expect(shardReads(ANNCSU_SHARD)).toBe(1);

    vi.setSystemTime(
      Date.now() + 25 * 60 * 60 * 1000
    );

    const second = await call(
      "anncsu_civico_search",
      { ...anncsuBase, limit: 10 }
    );

    result(second);

    expect(second).toStrictEqual(first);
    expect(shardReads(ANNCSU_SHARD)).toBe(2);
  });
});
