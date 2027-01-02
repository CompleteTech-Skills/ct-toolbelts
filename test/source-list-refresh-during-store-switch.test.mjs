import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import {
  loadSources,
  SOURCE_LIST_URL,
} from "../packages/connectors/src/source-list.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSource(id, connector, host, overrides = {}) {
  return {
    id,
    name: `Source ${id}`,
    connector,
    baseUrl: `https://${host}`,
    enabled: connector !== "lobehub",
    saveResults: false,
    ...overrides,
  };
}

function makeList(sources, revision) {
  return { format: 1, revision, sources };
}

function makeState(sources, revision, waiting = []) {
  return { list: makeList(sources, revision), waiting };
}

function createStore(initialState) {
  const initialRaw = JSON.stringify(initialState);
  return {
    raw: initialRaw,
    initialRaw,
    writes: [],
    saveCalls: 0,
  };
}

function createFixtures() {
  const alpha = makeSource("alpha", "skillsmp", "alpha.example");
  const pendingA = makeSource("pending-a", "skills.sh", "pending-a.example");
  const newA = makeSource("new-a", "skillsmp", "new-a.example");
  const beta = makeSource("beta", "agentskill.sh", "beta.example");
  const pendingB = makeSource(
    "pending-b",
    "skills-directory",
    "pending-b.example",
  );
  const newB = makeSource("new-b", "agentskill.sh", "new-b.example");
  return {
    alpha,
    pendingA,
    newA,
    beta,
    pendingB,
    newB,
    storeA: createStore(makeState([alpha], 2, [pendingA])),
    storeB: createStore(makeState([beta], 4, [pendingB])),
  };
}

async function reopenStore(store) {
  return loadSources({
    readSaved: async () => store.raw,
    save: async () => {
      assert.fail("reopen must not write");
    },
  });
}

test("binds readSaved, fetchText, and save at entry and preserves receiver across options switch", async () => {
  const { alpha, pendingA, newA, beta, pendingB, newB, storeA, storeB } =
    createFixtures();
  const readA = deferred();
  const readB = deferred();
  const fetchA = deferred();
  const fetchB = deferred();
  let fetchACalls = 0;
  let fetchBCalls = 0;
  const receivers = [];

  const options = {
    readSaved() {
      receivers.push(["readA", this === options]);
      return readA.promise;
    },
    fetchText(url) {
      assert.equal(url, SOURCE_LIST_URL);
      receivers.push(["fetchA", this === options]);
      fetchACalls += 1;
      return fetchA.promise;
    },
    async save(text) {
      receivers.push(["saveA", this === options]);
      storeA.saveCalls += 1;
      storeA.writes.push(text);
      storeA.raw = text;
    },
  };

  const firstPromise = loadSources(options);

  options.readSaved = function () {
    receivers.push(["readB", this === options]);
    return readB.promise;
  };
  options.fetchText = function (url) {
    assert.equal(url, SOURCE_LIST_URL);
    receivers.push(["fetchB", this === options]);
    fetchBCalls += 1;
    return fetchB.promise;
  };
  options.save = async function (text) {
    receivers.push(["saveB", this === options]);
    storeB.saveCalls += 1;
    storeB.writes.push(text);
    storeB.raw = text;
  };

  const secondPromise = loadSources(options);

  // Resolve reads in opposite order: B before A.
  readB.resolve(storeB.raw);
  await nextTurn();
  assert.equal(fetchBCalls, 1);
  readA.resolve(storeA.raw);
  await nextTurn();
  assert.equal(fetchACalls, 1);
  assert.equal(fetchBCalls, 1);

  // Resolve updates in opposite order from reads: A before B.
  fetchA.resolve(JSON.stringify(makeList([alpha, pendingA, newA], 3)));
  fetchB.resolve(JSON.stringify(makeList([beta, pendingB, newB], 5)));

  const [first, second] = await Promise.all([firstPromise, secondPromise]);

  assert.equal(first.state.list.revision, 3);
  assert.deepEqual(
    first.state.list.sources.map((s) => s.id),
    ["alpha"],
  );
  assert.deepEqual(
    first.state.waiting.map((s) => s.id),
    ["pending-a", "new-a"],
  );
  assert.deepEqual(
    first.notices.map((n) => [n.kind, n.id]),
    [["new-source", "new-a"]],
  );

  assert.equal(second.state.list.revision, 5);
  assert.deepEqual(
    second.state.list.sources.map((s) => s.id),
    ["beta"],
  );
  assert.deepEqual(
    second.state.waiting.map((s) => s.id),
    ["pending-b", "new-b"],
  );
  assert.deepEqual(
    second.notices.map((n) => [n.kind, n.id]),
    [["new-source", "new-b"]],
  );

  assert.equal(storeA.saveCalls, 1);
  assert.equal(storeB.saveCalls, 1);
  assert.deepEqual(storeA.writes, [JSON.stringify(first.state)]);
  assert.deepEqual(storeB.writes, [JSON.stringify(second.state)]);
  assert.deepEqual(receivers, [
    ["readA", true],
    ["readB", true],
    ["fetchB", true],
    ["fetchA", true],
    ["saveA", true],
    ["saveB", true],
  ]);

  const reopenedA = await reopenStore(storeA);
  const reopenedB = await reopenStore(storeB);
  assert.deepEqual(reopenedA.state, first.state);
  assert.deepEqual(reopenedB.state, second.state);
  assert.deepEqual(
    reopenedA.state.waiting.map((s) => s.id),
    ["pending-a", "new-a"],
  );
  assert.deepEqual(
    reopenedB.state.waiting.map((s) => s.id),
    ["pending-b", "new-b"],
  );
});

test("originally absent fetchText stays absent after options switch", async () => {
  const { beta, pendingB, newB, storeA, storeB } = createFixtures();
  const readA = deferred();
  const readB = deferred();
  const fetchB = deferred();
  const fetchStartedB = deferred();
  let fetchBCalls = 0;

  const options = {
    readSaved() {
      return readA.promise;
    },
    async save(text) {
      storeA.saveCalls += 1;
      storeA.writes.push(text);
      storeA.raw = text;
    },
  };

  const firstPromise = loadSources(options);

  options.readSaved = function () {
    return readB.promise;
  };
  options.fetchText = function (url) {
    assert.equal(url, SOURCE_LIST_URL);
    fetchBCalls += 1;
    fetchStartedB.resolve();
    return fetchB.promise;
  };
  options.save = async function (text) {
    storeB.saveCalls += 1;
    storeB.writes.push(text);
    storeB.raw = text;
  };

  const secondPromise = loadSources(options);

  readB.resolve(storeB.raw);
  await fetchStartedB.promise;
  readA.resolve(storeA.raw);
  fetchB.resolve(JSON.stringify(makeList([beta, pendingB, newB], 5)));

  const [first, second] = await Promise.all([firstPromise, secondPromise]);

  assert.equal(fetchBCalls, 1);
  assert.equal(first.state.list.revision, 2);
  assert.deepEqual(
    first.state.list.sources.map((s) => s.id),
    ["alpha"],
  );
  assert.deepEqual(
    first.state.waiting.map((s) => s.id),
    ["pending-a"],
  );
  assert.deepEqual(first.notices, []);
  assert.equal(storeA.saveCalls, 0);
  assert.deepEqual(storeA.writes, []);

  assert.equal(second.state.list.revision, 5);
  assert.deepEqual(
    second.state.waiting.map((s) => s.id),
    ["pending-b", "new-b"],
  );
  assert.deepEqual(
    second.notices.map((n) => [n.kind, n.id]),
    [["new-source", "new-b"]],
  );
  assert.equal(storeB.saveCalls, 1);
  assert.deepEqual(storeB.writes, [JSON.stringify(second.state)]);

  const reopenedA = await reopenStore(storeA);
  const reopenedB = await reopenStore(storeB);
  assert.equal(reopenedA.state.list.revision, 2);
  assert.deepEqual(
    reopenedA.state.waiting.map((s) => s.id),
    ["pending-a"],
  );
  assert.equal(reopenedB.state.list.revision, 5);
  assert.deepEqual(
    reopenedB.state.waiting.map((s) => s.id),
    ["pending-b", "new-b"],
  );
});

test("failed save affects only its own store and does not leak across switched options", async () => {
  const { alpha, pendingA, newA, beta, pendingB, newB, storeA, storeB } =
    createFixtures();
  const readA = deferred();
  const readB = deferred();
  const fetchA = deferred();
  const fetchB = deferred();
  let fetchACalls = 0;
  let fetchBCalls = 0;

  const options = {
    readSaved() {
      return readA.promise;
    },
    fetchText() {
      fetchACalls += 1;
      return fetchA.promise;
    },
    async save() {
      storeA.saveCalls += 1;
      throw new Error("store A disk full");
    },
  };

  const firstPromise = loadSources(options);

  options.readSaved = function () {
    return readB.promise;
  };
  options.fetchText = function () {
    fetchBCalls += 1;
    return fetchB.promise;
  };
  options.save = async function (text) {
    storeB.saveCalls += 1;
    storeB.writes.push(text);
    storeB.raw = text;
  };

  const secondPromise = loadSources(options);

  readB.resolve(storeB.raw);
  await nextTurn();
  assert.equal(fetchBCalls, 1);
  readA.resolve(storeA.raw);
  await nextTurn();
  assert.equal(fetchACalls, 1);
  assert.equal(fetchBCalls, 1);

  fetchA.resolve(JSON.stringify(makeList([alpha, pendingA, newA], 3)));
  fetchB.resolve(JSON.stringify(makeList([beta, pendingB, newB], 5)));

  const [first, second] = await Promise.all([firstPromise, secondPromise]);

  assert.equal(first.state.list.revision, 3);
  assert.deepEqual(
    first.state.waiting.map((s) => s.id),
    ["pending-a", "new-a"],
  );
  assert.deepEqual(
    first.notices.map((n) => [n.kind, n.id]),
    [
      ["new-source", "new-a"],
      ["save-failed", undefined],
    ],
  );
  assert.equal(storeA.saveCalls, 1);
  assert.deepEqual(storeA.writes, []);
  assert.equal(storeA.raw, storeA.initialRaw);

  assert.equal(second.state.list.revision, 5);
  assert.deepEqual(
    second.state.waiting.map((s) => s.id),
    ["pending-b", "new-b"],
  );
  assert.deepEqual(
    second.notices.map((n) => [n.kind, n.id]),
    [["new-source", "new-b"]],
  );
  assert.equal(storeB.saveCalls, 1);
  assert.deepEqual(storeB.writes, [JSON.stringify(second.state)]);

  const reopenedA = await reopenStore(storeA);
  const reopenedB = await reopenStore(storeB);
  assert.equal(reopenedA.state.list.revision, 2);
  assert.deepEqual(
    reopenedA.state.waiting.map((s) => s.id),
    ["pending-a"],
  );
  assert.equal(reopenedB.state.list.revision, 5);
  assert.deepEqual(
    reopenedB.state.waiting.map((s) => s.id),
    ["pending-b", "new-b"],
  );
});

test("failed read never writes to either store even when a newer update arrives", async () => {
  const { alpha, pendingA, newA, beta, pendingB, newB, storeA, storeB } =
    createFixtures();
  const readA = deferred();
  const readB = deferred();
  const fetchA = deferred();
  const fetchB = deferred();
  let fetchACalls = 0;
  let fetchBCalls = 0;

  const options = {
    readSaved() {
      return readA.promise;
    },
    fetchText() {
      fetchACalls += 1;
      return fetchA.promise;
    },
    async save(text) {
      storeA.saveCalls += 1;
      storeA.writes.push(text);
      storeA.raw = text;
    },
  };

  const firstPromise = loadSources(options);

  options.readSaved = function () {
    return readB.promise;
  };
  options.fetchText = function () {
    fetchBCalls += 1;
    return fetchB.promise;
  };
  options.save = async function (text) {
    storeB.saveCalls += 1;
    storeB.writes.push(text);
    storeB.raw = text;
  };

  const secondPromise = loadSources(options);

  readB.resolve(storeB.raw);
  await nextTurn();
  assert.equal(fetchBCalls, 1);
  readA.reject(new Error("store A read error"));
  await nextTurn();
  assert.equal(fetchACalls, 1);
  assert.equal(fetchBCalls, 1);

  fetchA.resolve(JSON.stringify(makeList([alpha, pendingA, newA], 6)));
  fetchB.resolve(JSON.stringify(makeList([beta, pendingB, newB], 5)));

  const [first, second] = await Promise.all([firstPromise, secondPromise]);

  assert.equal(first.state.list.revision, 6);
  assert.deepEqual(
    first.state.waiting.map((s) => s.id),
    ["alpha", "pending-a", "new-a"],
  );
  assert.equal(first.notices[0].kind, "update-failed");
  assert.deepEqual(
    first.notices.filter((n) => n.kind === "new-source").map((n) => n.id),
    ["alpha", "pending-a", "new-a"],
  );
  assert.equal(storeA.saveCalls, 0);
  assert.deepEqual(storeA.writes, []);
  assert.equal(storeA.raw, storeA.initialRaw);

  assert.equal(second.state.list.revision, 5);
  assert.deepEqual(
    second.state.waiting.map((s) => s.id),
    ["pending-b", "new-b"],
  );
  assert.deepEqual(
    second.notices.map((n) => [n.kind, n.id]),
    [["new-source", "new-b"]],
  );
  assert.equal(storeB.saveCalls, 1);
  assert.deepEqual(storeB.writes, [JSON.stringify(second.state)]);

  const reopenedA = await reopenStore(storeA);
  const reopenedB = await reopenStore(storeB);
  assert.equal(reopenedA.state.list.revision, 2);
  assert.deepEqual(
    reopenedA.state.waiting.map((s) => s.id),
    ["pending-a"],
  );
  assert.equal(reopenedB.state.list.revision, 5);
  assert.deepEqual(
    reopenedB.state.waiting.map((s) => s.id),
    ["pending-b", "new-b"],
  );
});
