import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import {
  BUILT_IN_SOURCES,
  loadSources,
  SOURCE_LIST_URL,
} from "../packages/connectors/src/source-list.ts";

const base = BUILT_IN_SOURCES.sources[0];
const list = (sources, revision = 2) => ({ format: 1, revision, sources });
const source = (overrides = {}) => ({ ...base, ...overrides });

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createMemoryStore(initial) {
  let saved = initial;
  const writes = [];
  return {
    get value() {
      return saved;
    },
    writes,
    readSaved: async () => saved,
    save: async (text) => {
      writes.push(text);
      saved = text;
    },
  };
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function updatePayload(revision = 2) {
  return JSON.stringify(
    list(
      [
        ...BUILT_IN_SOURCES.sources,
        source({
          id: "extra",
          name: "Extra",
          baseUrl: "https://extra.example",
        }),
      ],
      revision,
    ),
  );
}

test("first load cancellation matches ordinary unreachable-update fallback", async () => {
  const unreachableStore = createMemoryStore(undefined);
  const expected = await loadSources({
    readSaved: unreachableStore.readSaved,
    save: unreachableStore.save,
    fetchText: async () => {
      throw new Error("offline");
    },
  });

  const cancelledStore = createMemoryStore(undefined);
  const controller = new AbortController();
  const pending = deferred();
  let seenUrl;
  let seenSignal;

  const loading = loadSources({
    readSaved: cancelledStore.readSaved,
    save: cancelledStore.save,
    signal: controller.signal,
    fetchText: (url, signal) => {
      seenUrl = url;
      seenSignal = signal;
      return pending.promise;
    },
  });

  await flushMicrotasks();
  assert.equal(seenUrl, SOURCE_LIST_URL);
  assert.equal(seenSignal, controller.signal);

  controller.abort();
  const actual = await loading;

  assert.deepEqual(actual, expected);
  assert.equal(actual.notices.length, 1);
  assert.equal(actual.notices[0].kind, "update-failed");
  assert.deepEqual(actual.state.list, BUILT_IN_SOURCES);
  assert.deepEqual(actual.state.waiting, []);
  assert.deepEqual(cancelledStore.writes, unreachableStore.writes);
  assert.equal(cancelledStore.value, unreachableStore.value);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);

  // Late success must not alter state, notices, or trigger any write.
  const snapshotState = structuredClone(actual.state);
  const snapshotNotices = structuredClone(actual.notices);
  pending.resolve(updatePayload(3));
  await flushMicrotasks();
  assert.deepEqual(actual.state, snapshotState);
  assert.deepEqual(actual.notices, snapshotNotices);
  assert.deepEqual(cancelledStore.writes, unreachableStore.writes);
});

test("pre-cancelled refresh skips fetchText and attaches no abort listener", async () => {
  const store = createMemoryStore(undefined);
  const controller = new AbortController();
  controller.abort(new Error("already cancelled"));
  let fetchCalls = 0;

  const result = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
    signal: controller.signal,
    fetchText: async () => {
      fetchCalls += 1;
      return updatePayload(2);
    },
  });

  assert.equal(fetchCalls, 0);
  assert.deepEqual(result.state.list, BUILT_IN_SOURCES);
  assert.deepEqual(result.state.waiting, []);
  assert.equal(result.notices.length, 1);
  assert.equal(result.notices[0].kind, "update-failed");
  assert.equal(store.writes.length, 0);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("saved list with waiting proposal and opt-in stays intact on cancellation and late rejection", async () => {
  const pendingProposal = source({
    id: "waiting-source",
    name: "Waiting Source",
    baseUrl: "https://waiting.example",
  });
  const savedState = {
    list: list(BUILT_IN_SOURCES.sources, 2),
    waiting: [pendingProposal],
    lobehubAvailability: { lobehub: true },
  };
  const optIns = new Set(["lobehub"]);

  const unreachableStore = createMemoryStore(JSON.stringify(savedState));
  const expected = await loadSources({
    readSaved: unreachableStore.readSaved,
    save: unreachableStore.save,
    lobehubOptIns: optIns,
    fetchText: async () => {
      throw new Error("unreachable");
    },
  });

  const cancelledStore = createMemoryStore(JSON.stringify(savedState));
  const controller = new AbortController();
  const pending = deferred();

  const loading = loadSources({
    readSaved: cancelledStore.readSaved,
    save: cancelledStore.save,
    lobehubOptIns: optIns,
    signal: controller.signal,
    fetchText: () => pending.promise,
  });

  await flushMicrotasks();
  controller.abort();
  const actual = await loading;

  assert.deepEqual(actual, expected);
  assert.equal(actual.state.list.revision, 2);
  assert.deepEqual(actual.state.waiting, [pendingProposal]);
  assert.equal(
    actual.state.list.sources.find((entry) => entry.id === "lobehub").enabled,
    true,
  );
  assert.equal(actual.notices.length, 1);
  assert.equal(actual.notices[0].kind, "update-failed");
  assert.deepEqual(cancelledStore.writes, unreachableStore.writes);
  assert.equal(cancelledStore.value, unreachableStore.value);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);

  // Late rejection must not add notices, mutate state, write, or crash.
  const snapshotState = structuredClone(actual.state);
  const snapshotNotices = structuredClone(actual.notices);
  pending.reject(new Error("late failure"));
  await flushMicrotasks();
  assert.deepEqual(actual.state, snapshotState);
  assert.deepEqual(actual.notices, snapshotNotices);
  assert.deepEqual(cancelledStore.writes, unreachableStore.writes);
});

test("damaged saved copy repairs identically on cancellation and accepts a later refresh", async () => {
  const unreachableStore = createMemoryStore("{not valid json");
  const expected = await loadSources({
    readSaved: unreachableStore.readSaved,
    save: unreachableStore.save,
    fetchText: async () => {
      throw new Error("offline");
    },
  });

  const cancelledStore = createMemoryStore("{not valid json");
  const controller = new AbortController();
  const pending = deferred();

  const loading = loadSources({
    readSaved: cancelledStore.readSaved,
    save: cancelledStore.save,
    signal: controller.signal,
    fetchText: () => pending.promise,
  });

  await flushMicrotasks();
  controller.abort();
  const actual = await loading;

  assert.deepEqual(actual, expected);
  assert.deepEqual(actual.state.list, BUILT_IN_SOURCES);
  assert.deepEqual(actual.state.waiting, []);
  assert.equal(actual.notices.length, 1);
  assert.equal(actual.notices[0].kind, "update-failed");
  assert.equal(cancelledStore.writes.length, 1);
  assert.deepEqual(cancelledStore.writes, unreachableStore.writes);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);

  // Late success from the cancelled attempt is ignored.
  pending.resolve(updatePayload(9));
  await flushMicrotasks();
  assert.equal(cancelledStore.writes.length, 1);
  assert.deepEqual(JSON.parse(cancelledStore.value).list, BUILT_IN_SOURCES);

  // A subsequent refresh succeeds and saves the newer update.
  const refreshed = await loadSources({
    readSaved: cancelledStore.readSaved,
    save: cancelledStore.save,
    fetchText: async () => updatePayload(2),
  });
  assert.equal(refreshed.state.list.revision, 2);
  assert.equal(refreshed.state.waiting.length, 1);
  assert.equal(refreshed.state.waiting[0].id, "extra");
  assert.deepEqual(
    refreshed.notices.map((notice) => notice.kind),
    ["new-source"],
  );
  assert.equal(cancelledStore.writes.length, 2);
  assert.deepEqual(JSON.parse(cancelledStore.value), refreshed.state);
});

test("abort listener is removed on resolve, reject, synchronous throw, and abort", async () => {
  const cases = [
    {
      name: "resolve",
      fetchText: async () => updatePayload(2),
    },
    {
      name: "reject",
      fetchText: async () => {
        throw new Error("boom");
      },
    },
    {
      name: "sync throw",
      fetchText: () => {
        throw new Error("sync boom");
      },
    },
  ];

  for (const item of cases) {
    const store = createMemoryStore(undefined);
    const controller = new AbortController();
    await loadSources({
      readSaved: store.readSaved,
      save: store.save,
      signal: controller.signal,
      fetchText: item.fetchText,
    });
    assert.equal(
      getEventListeners(controller.signal, "abort").length,
      0,
      `listener leaked on ${item.name}`,
    );
  }
});

test("existing callers without signal continue to work with single-arg fetchText", async () => {
  const store = createMemoryStore(undefined);
  const result = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      return updatePayload(2);
    },
  });
  assert.equal(result.state.list.revision, 2);
  assert.equal(result.state.waiting.length, 1);
  assert.equal(result.state.waiting[0].id, "extra");
});
