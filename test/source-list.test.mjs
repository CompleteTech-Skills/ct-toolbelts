import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  acceptSource,
  applySourceUpdate,
  BUILT_IN_SOURCES,
  loadSources,
  parseSourceList,
  SOURCE_LIST_URL,
} from "../packages/connectors/src/source-list.ts";

const base = BUILT_IN_SOURCES.sources[0];
const list = (sources, revision = 2) => ({ format: 1, revision, sources });
const source = (overrides = {}) => ({ ...base, ...overrides });
const state = (sources = [source()], revision = 1, waiting = []) => ({
  list: list(sources, revision),
  waiting,
});

test("built-in sources match sources.json and use required defaults", async () => {
  const raw = await readFile(
    new URL("../packages/connectors/src/sources.json", import.meta.url),
    "utf8",
  );
  assert.deepEqual(JSON.parse(raw), BUILT_IN_SOURCES);
  assert.equal(
    BUILT_IN_SOURCES.sources.find((item) => item.id === "lobehub").enabled,
    false,
  );
  assert.deepEqual(
    BUILT_IN_SOURCES.sources
      .filter((item) => item.saveResults)
      .map((item) => item.id),
    ["skills.sh"],
  );
  assert.equal(
    BUILT_IN_SOURCES.sources.find((item) => item.id === "skillsmp").dailyLimit,
    50,
  );
});

test("parseSourceList validates shape, size, keys, connectors, ids, and origins", () => {
  assert.deepEqual(
    parseSourceList(JSON.stringify(BUILT_IN_SOURCES)),
    BUILT_IN_SOURCES,
  );
  assert.throws(() => parseSourceList("x".repeat(65 * 1024)), /64 KiB/);
  const malformed = [
    { ...BUILT_IN_SOURCES, surprise: true },
    list([source({ unexpected: true })]),
    list([source({ connector: "unknown" })]),
    list([source(), source()]),
    list([source({ baseUrl: "http://skillsmp.com" })]),
    list([source({ baseUrl: "https://skillsmp.com/path" })]),
    list([source({ baseUrl: "https://user:pass@skillsmp.com" })]),
    list([source({ baseUrl: "https://skillsmp.com:8443" })]),
    list([source({ baseUrl: "https://127.0.0.1" })]),
    list([source({ baseUrl: "https://[::1]" })]),
    list([source({ baseUrl: "https://localhost" })]),
    list([source({ baseUrl: "https://test.localhost" })]),
    list([source({ baseUrl: "https://localhost." })]),
    list([source({ baseUrl: "https://test.localhost." })]),
    list([source({ baseUrl: "https://printer" })]),
    list([source({ baseUrl: "https://printer.local" })]),
    list([source({ baseUrl: "https://sub.printer.local." })]),
    list([source({ baseUrl: "https://127.0.0.1." })]),
  ];
  for (const invalid of malformed)
    assert.throws(() => parseSourceList(JSON.stringify(invalid)));
});

test("legacy built-in list supports offline opt-in without overriding remote disables", async () => {
  const raw = await readFile(
    new URL("../packages/connectors/src/sources.json", import.meta.url),
    "utf8",
  );
  const optIns = new Set(["lobehub"]);
  const load = (saved, lobehubOptIns) =>
    loadSources({
      readSaved: async () => saved,
      save: async () => {},
      lobehubOptIns,
    });
  for (const [saved, optIn, expected] of [
    [raw, optIns, true],
    [raw, new Set(), false],
    [JSON.stringify({ ...BUILT_IN_SOURCES, revision: 2 }), optIns, false],
    [
      JSON.stringify({
        ...BUILT_IN_SOURCES,
        sources: BUILT_IN_SOURCES.sources.map((s) =>
          s.id === "lobehub" ? { ...s, name: "Changed" } : s,
        ),
      }),
      optIns,
      false,
    ],
  ]) {
    const result = await load(saved, optIn);
    assert.equal(
      result.state.list.sources.find((s) => s.id === "lobehub").enabled,
      expected,
    );
  }
});

test("applies only newer revisions and queues new or changed sources", () => {
  const before = state();
  const stale = applySourceUpdate(
    before,
    list([source({ enabled: false })], 1),
  );
  assert.deepEqual(stale.state, before);
  assert.equal(stale.notices.length, 0);
  const changed = source({
    baseUrl: "https://new-skillsmp.example",
    enabled: false,
    saveResults: true,
  });
  const added = source({
    id: "extra",
    name: "Extra",
    baseUrl: "https://extra.example",
  });
  const result = applySourceUpdate(before, list([changed, added]));
  assert.equal(result.state.list.sources[0].baseUrl, base.baseUrl);
  assert.equal(result.state.list.sources[0].enabled, false);
  assert.deepEqual(result.state.waiting, [changed, added]);
  assert.deepEqual(
    result.notices.map((notice) => notice.kind),
    ["address-changed", "new-source"],
  );
  const repeat = applySourceUpdate(result.state, list([changed, added], 3));
  assert.equal(repeat.notices.length, 0);
  assert.deepEqual(repeat.state.waiting, [changed, added]);
});

test("applies safe field changes and reports removals", () => {
  const result = applySourceUpdate(
    state([source(), source({ id: "gone", name: "Gone" })]),
    list([source({ enabled: false })]),
  );
  assert.equal(result.state.list.sources[0].enabled, false);
  assert.deepEqual(
    result.notices.map((notice) => [notice.kind, notice.id]),
    [["removed", "gone"]],
  );
});

test("connector changes wait for acceptance and do not mutate caller data", () => {
  const original = state();
  const update = list([
    source({ connector: "skills.sh", name: "Changed connector" }),
  ]);
  const result = applySourceUpdate(original, update);
  assert.equal(result.state.list.sources[0].connector, "skillsmp");
  assert.equal(result.state.waiting[0].connector, "skills.sh");
  assert.equal(result.notices[0].kind, "address-changed");
  assert.equal(original.list.sources[0].connector, "skillsmp");
  assert.equal(update.sources[0].connector, "skills.sh");
});

test("acceptSource moves a pending entry into the active list without mutating input", () => {
  const pending = source({ baseUrl: "https://new.example" });
  const before = state([source()], 4, [pending]);
  const accepted = acceptSource(before, pending.id);
  assert.equal(accepted.list.sources[0].baseUrl, pending.baseUrl);
  assert.deepEqual(accepted.waiting, []);
  assert.equal(before.list.sources[0].baseUrl, base.baseUrl);
  assert.equal(acceptSource(before, "missing").waiting.length, 1);
});

test("loads offline from built-in and recovers damaged saved state", async () => {
  for (const saved of [
    undefined,
    "bad json",
    JSON.stringify({ list: "bad", waiting: [] }),
  ]) {
    let saves = 0;
    const result = await loadSources({
      readSaved: async () => saved,
      save: async () => {
        saves += 1;
      },
    });
    assert.deepEqual(result.state.list, BUILT_IN_SOURCES);
    assert.deepEqual(result.state.waiting, []);
    assert.equal(saves, saved === undefined ? 0 : 1);
  }
});

test("loads newer fetched data, saves changes, and preserves state on fetch or save failure", async () => {
  let saved;
  const remote = list(
    [
      ...BUILT_IN_SOURCES.sources,
      source({ id: "new", name: "New", baseUrl: "https://new.example" }),
    ],
    2,
  );
  const result = await loadSources({
    readSaved: async () => undefined,
    save: async (text) => {
      saved = JSON.parse(text);
    },
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(remote);
    },
  });
  assert.equal(result.state.list.revision, 2);
  assert.equal(result.state.waiting.at(-1).id, "new");
  assert.deepEqual(saved, result.state);
  const failed = await loadSources({
    readSaved: async () => JSON.stringify(state()),
    save: async () => {
      throw new Error("disk full");
    },
    fetchText: async () => "invalid",
  });
  assert.equal(failed.state.list.revision, 1);
  assert.equal(failed.notices[0].kind, "update-failed");
});

test("rejects local hostnames in fetched and saved source states", async () => {
  const unsafe = source({ baseUrl: "https://printer.local" });
  const saved = JSON.stringify(state([source()], 3));
  const fetched = await loadSources({
    readSaved: async () => saved,
    save: async () => assert.fail("invalid update must not be saved"),
    fetchText: async () => JSON.stringify(list([unsafe], 4)),
  });
  assert.equal(fetched.state.list.revision, 3);
  assert.equal(fetched.notices[0].kind, "update-failed");

  const recovered = await loadSources({
    readSaved: async () => JSON.stringify(state([unsafe], 3)),
    save: async () => {},
  });
  assert.deepEqual(recovered.state.list, BUILT_IN_SOURCES);
});

test("a transient read failure never overwrites unread saved data", async () => {
  const original = state([source({ enabled: false })], 5, [
    source({ id: "pending" }),
  ]);
  let saved = JSON.stringify(original);
  for (const fetchText of [
    undefined,
    async () => JSON.stringify(list([source()], 6)),
  ]) {
    const result = await loadSources({
      readSaved: async () => {
        throw new Error("temporary");
      },
      save: async (text) => {
        saved = text;
      },
      fetchText,
    });
    assert.equal(saved, JSON.stringify(original));
    assert.equal(result.notices[0].kind, "update-failed");
  }
  const restored = await loadSources({
    readSaved: async () => saved,
    save: async () => {},
  });
  assert.equal(restored.state.list.revision, 5);
  assert.equal(restored.state.list.sources[0].enabled, false);
  assert.equal(restored.state.waiting[0].id, "pending");
});

test("LobeHub requires local opt-in regardless of remote availability or acceptance", async () => {
  const lobe = BUILT_IN_SOURCES.sources.find(
    (item) => item.connector === "lobehub",
  );
  const available = { ...lobe, enabled: true };
  const optIns = new Set([lobe.id]);
  let updated = applySourceUpdate(state([lobe]), list([available])).state;
  assert.equal(updated.list.sources[0].enabled, false);
  assert.equal(
    applySourceUpdate(updated, list([available], 3), optIns).state.list
      .sources[0].enabled,
    true,
  );
  assert.equal(
    applySourceUpdate(updated, list([available], 3)).state.list.sources[0]
      .enabled,
    false,
  );
  const moved = { ...available, baseUrl: "https://new.example" };
  updated = applySourceUpdate(updated, list([moved], 3)).state;
  assert.equal(updated.list.sources[0].enabled, false);
  assert.equal(acceptSource(updated, lobe.id).list.sources[0].enabled, false);
  assert.equal(
    acceptSource(updated, lobe.id, optIns).list.sources[0].enabled,
    true,
  );
  const pending = applySourceUpdate(state([]), list([available])).state;
  assert.equal(acceptSource(pending, lobe.id).list.sources[0].enabled, false);
  let saved = JSON.stringify(updated);
  const loaded = await loadSources({
    readSaved: async () => saved,
    save: async (text) => {
      saved = text;
    },
    lobehubOptIns: optIns,
  });
  assert.equal(loaded.state.list.sources[0].enabled, true);
  const disabled = applySourceUpdate(
    loaded.state,
    list([{ ...moved, enabled: false }], 4),
    optIns,
  ).state;
  assert.equal(disabled.list.sources[0].enabled, false);
  const noConsent = await loadSources({
    readSaved: async () => saved,
    save: async () => {},
  });
  assert.equal(noConsent.state.list.sources[0].enabled, false);
});

test("pending address changes apply restrictions but not relaxations", () => {
  const old = source({ saveResults: true, dailyLimit: 50 });
  const moved = source({
    baseUrl: "https://new.example",
    saveResults: false,
    dailyLimit: 10,
  });
  const result = applySourceUpdate(state([old]), list([moved])).state;
  assert.equal(result.list.sources[0].saveResults, false);
  assert.equal(result.list.sources[0].dailyLimit, 10);
  const relaxed = applySourceUpdate(
    result,
    list([{ ...moved, saveResults: true, dailyLimit: 100 }], 3),
  ).state;
  assert.equal(relaxed.list.sources[0].saveResults, false);
  assert.equal(relaxed.list.sources[0].dailyLimit, 10);
});

test("merged saved state larger than the remote limit reloads offline", async () => {
  const old = source({ name: "a".repeat(34000) });
  const other = source({ id: "other", name: "Other" });
  const update = list([
    { ...old, name: "short", baseUrl: "https://new.example" },
    { ...other, name: "b".repeat(34000) },
  ]);
  parseSourceList(JSON.stringify(update));
  let saved = JSON.stringify(state([old, other]));
  const first = await loadSources({
    readSaved: async () => saved,
    save: async (text) => {
      saved = text;
    },
    fetchText: async () => JSON.stringify(update),
  });
  assert.ok(
    new TextEncoder().encode(JSON.stringify(first.state.list)).length > 65536,
  );
  const restored = await loadSources({
    readSaved: async () => saved,
    save: async () => {
      throw new Error("unexpected save");
    },
  });
  assert.deepEqual(restored.state, first.state);
});

test("fresh offline LobeHub consent works until a remote disable", async () => {
  const optIns = new Set(["lobehub"]);
  let saved;
  const options = {
    readSaved: async () => saved,
    save: async (text) => {
      saved = text;
    },
  };
  const withoutConsent = await loadSources(options);
  assert.equal(
    withoutConsent.state.list.sources.find((s) => s.id === "lobehub").enabled,
    false,
  );
  const offline = await loadSources({ ...options, lobehubOptIns: optIns });
  assert.equal(
    offline.state.list.sources.find((s) => s.id === "lobehub").enabled,
    true,
  );
  const older = await loadSources({
    readSaved: async () => JSON.stringify(state([], 0)),
    save: async () => {},
    lobehubOptIns: optIns,
  });
  assert.equal(
    acceptSource(older.state, "lobehub", optIns).list.sources.find(
      (s) => s.id === "lobehub",
    ).enabled,
    true,
  );
  const remote = list(BUILT_IN_SOURCES.sources, 2);
  const disabled = await loadSources({
    ...options,
    lobehubOptIns: optIns,
    fetchText: async () => JSON.stringify(remote),
  });
  assert.equal(
    disabled.state.list.sources.find((s) => s.id === "lobehub").enabled,
    false,
  );
  const restored = await loadSources({ ...options, lobehubOptIns: optIns });
  assert.equal(
    restored.state.list.sources.find((s) => s.id === "lobehub").enabled,
    false,
  );
});
