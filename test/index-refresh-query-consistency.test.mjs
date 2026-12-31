import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const marked = (value) => ({ value, origin: "stated" });

function makeEntry({
  id,
  name,
  version,
  category,
  task,
  source,
  private: isPrivate,
}) {
  return {
    id,
    name,
    version,
    kind: marked("skill"),
    category: marked(category),
    tasks: marked([task]),
    sources: marked([source]),
    private: isPrivate,
    mayBeSaved: true,
  };
}

const SCOPE_ALPHA = "scope:alpha";
const SCOPE_BETA = "scope:beta";
const ID_FIRST = "skill:pair-first";
const ID_SECOND = "skill:pair-second";
const TASK_AUDIT = { verb: "audit", object: "invoice" };
const TASK_ROTATE = { verb: "rotate", object: "keychain" };

const OLD_ALPHA_ENTRY = makeEntry({
  id: ID_FIRST,
  name: "Pair First",
  version: "1.0.0",
  category: "testing-and-quality",
  task: TASK_AUDIT,
  source: "synthetic-alpha",
  private: false,
});

const OLD_BETA_ENTRY = makeEntry({
  id: ID_SECOND,
  name: "Pair Second",
  version: "1.0.0",
  category: "security",
  task: TASK_ROTATE,
  source: "synthetic-beta",
  private: true,
});

const NEW_ALPHA_ENTRY = makeEntry({
  id: ID_SECOND,
  name: "Pair Second",
  version: "2.0.0",
  category: "security",
  task: TASK_AUDIT,
  source: "synthetic-alpha",
  private: false,
});

const NEW_BETA_ENTRY = makeEntry({
  id: ID_FIRST,
  name: "Pair First",
  version: "2.0.0",
  category: "testing-and-quality",
  task: TASK_ROTATE,
  source: "synthetic-beta",
  private: true,
});

const OLD_REPLACEMENTS = [
  { scope: SCOPE_ALPHA, entries: [OLD_ALPHA_ENTRY] },
  { scope: SCOPE_BETA, entries: [OLD_BETA_ENTRY] },
];

const NEW_REPLACEMENTS = [
  { scope: SCOPE_ALPHA, entries: [NEW_ALPHA_ENTRY] },
  { scope: SCOPE_BETA, entries: [NEW_BETA_ENTRY] },
];

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function createMemoryIndexFile() {
  let text;
  let replaceCalls = 0;
  let nextReplaceGate;
  let nextReplaceError;

  const file = {
    async read() {
      return text;
    },
    async replace(nextText) {
      replaceCalls += 1;
      const gate = nextReplaceGate;
      nextReplaceGate = undefined;
      if (gate) {
        gate.started.resolve();
        await gate.release.promise;
      }
      const error = nextReplaceError;
      nextReplaceError = undefined;
      if (error) {
        throw error;
      }
      text = nextText;
    },
  };

  return {
    file,
    replaceCalls: () => replaceCalls,
    holdNextReplace() {
      const gate = { started: deferred(), release: deferred() };
      nextReplaceGate = gate;
      return gate;
    },
    failNextReplace(error) {
      nextReplaceError = error;
    },
  };
}

function hitIds(result) {
  return result.hits.map((hit) => hit.id);
}

const OLD_EXPECTATION = {
  all: [OLD_ALPHA_ENTRY, OLD_BETA_ENTRY],
  shareable: [OLD_ALPHA_ENTRY],
  byId: {
    [ID_FIRST]: OLD_ALPHA_ENTRY,
    [ID_SECOND]: OLD_BETA_ENTRY,
  },
  outside: [
    [SCOPE_ALPHA, ID_FIRST, undefined],
    [SCOPE_BETA, ID_FIRST, OLD_ALPHA_ENTRY],
    [SCOPE_ALPHA, ID_SECOND, OLD_BETA_ENTRY],
    [SCOPE_BETA, ID_SECOND, undefined],
  ],
  queries: [
    {
      name: "audit task",
      query: {
        text: "audit invoice",
        filters: { kind: "skill", task: "audit invoice" },
      },
      allHits: [ID_FIRST],
      allHidden: [],
      shareableHits: [ID_FIRST],
      shareableHidden: [],
    },
    {
      name: "rotate task",
      query: {
        text: "rotate keychain",
        filters: { kind: "skill", task: "rotate keychain" },
      },
      allHits: [ID_SECOND],
      allHidden: [],
      shareableHits: [],
      shareableHidden: [],
    },
    {
      name: "audit in testing-and-quality",
      query: {
        text: "audit",
        filters: { category: "testing-and-quality" },
      },
      allHits: [ID_FIRST],
      allHidden: [],
      shareableHits: [ID_FIRST],
      shareableHidden: [],
    },
    {
      name: "audit in security",
      query: {
        text: "audit",
        filters: { category: "security" },
      },
      allHits: [],
      allHidden: [ID_FIRST],
      shareableHits: [],
      shareableHidden: [ID_FIRST],
    },
  ],
};

const NEW_EXPECTATION = {
  all: [NEW_BETA_ENTRY, NEW_ALPHA_ENTRY],
  shareable: [NEW_ALPHA_ENTRY],
  byId: {
    [ID_FIRST]: NEW_BETA_ENTRY,
    [ID_SECOND]: NEW_ALPHA_ENTRY,
  },
  outside: [
    [SCOPE_ALPHA, ID_FIRST, NEW_BETA_ENTRY],
    [SCOPE_BETA, ID_FIRST, undefined],
    [SCOPE_ALPHA, ID_SECOND, undefined],
    [SCOPE_BETA, ID_SECOND, NEW_ALPHA_ENTRY],
  ],
  queries: [
    {
      name: "audit task",
      query: {
        text: "audit invoice",
        filters: { kind: "skill", task: "audit invoice" },
      },
      allHits: [ID_SECOND],
      allHidden: [],
      shareableHits: [ID_SECOND],
      shareableHidden: [],
    },
    {
      name: "rotate task",
      query: {
        text: "rotate keychain",
        filters: { kind: "skill", task: "rotate keychain" },
      },
      allHits: [ID_FIRST],
      allHidden: [],
      shareableHits: [],
      shareableHidden: [],
    },
    {
      name: "audit in testing-and-quality",
      query: {
        text: "audit",
        filters: { category: "testing-and-quality" },
      },
      allHits: [],
      allHidden: [ID_SECOND],
      shareableHits: [],
      shareableHidden: [ID_SECOND],
    },
    {
      name: "audit in security",
      query: {
        text: "audit",
        filters: { category: "security" },
      },
      allHits: [ID_SECOND],
      allHidden: [],
      shareableHits: [ID_SECOND],
      shareableHidden: [],
    },
  ],
};

function assertMatchesExpectation(index, expected, label) {
  const allEntries = index.all();
  const shareableEntries = index.shareable();

  assert.deepEqual(allEntries, expected.all, `${label}: all`);
  assert.deepEqual(shareableEntries, expected.shareable, `${label}: shareable`);
  for (const entry of shareableEntries) {
    assert.equal(entry.private, false, `${label}: private entry leaked`);
  }

  for (const [id, entry] of Object.entries(expected.byId)) {
    assert.deepEqual(index.get(id), entry, `${label}: get(${id})`);
  }

  for (const [scope, id, entry] of expected.outside) {
    assert.deepEqual(
      index.getOutsideScope(scope, id),
      entry,
      `${label}: getOutsideScope(${scope}, ${id})`,
    );
  }

  for (const item of expected.queries) {
    const allResult = searchIndex(allEntries, item.query);
    assert.deepEqual(
      hitIds(allResult),
      item.allHits,
      `${label}: all query (${item.name}) hits`,
    );
    assert.deepEqual(
      allResult.hidden.best.map((hit) => hit.id),
      item.allHidden,
      `${label}: all query (${item.name}) hidden`,
    );

    const shareableResult = searchIndex(shareableEntries, item.query);
    assert.deepEqual(
      hitIds(shareableResult),
      item.shareableHits,
      `${label}: shareable query (${item.name}) hits`,
    );
    assert.deepEqual(
      shareableResult.hidden.best.map((hit) => hit.id),
      item.shareableHidden,
      `${label}: shareable query (${item.name}) hidden`,
    );
  }
}

test("atomic multi-scope swap publishes both entries together across a replacement barrier", async () => {
  const memory = createMemoryIndexFile();
  const writer = await openLocalIndex(memory.file);
  await writer.replaceScopes(OLD_REPLACEMENTS);
  assert.equal(memory.replaceCalls(), 1);

  const readerBeforeStart = await openLocalIndex(memory.file);
  assertMatchesExpectation(
    readerBeforeStart,
    OLD_EXPECTATION,
    "reader opened before replace",
  );

  const gate = memory.holdNextReplace();
  const pendingSwap = writer.replaceScopes(NEW_REPLACEMENTS);
  await gate.started.promise;

  // Before the barrier releases, both the existing reader and a newly opened
  // independent reader must see the complete old state.
  assertMatchesExpectation(
    readerBeforeStart,
    OLD_EXPECTATION,
    "existing reader during barrier",
  );
  const readerDuringBarrier = await openLocalIndex(memory.file);
  assertMatchesExpectation(
    readerDuringBarrier,
    OLD_EXPECTATION,
    "independent reader during barrier",
  );

  gate.release.resolve();
  await pendingSwap;
  assert.equal(memory.replaceCalls(), 2);

  // After publication, the writer and a newly opened independent reader must
  // see the complete new state, while pre-publication snapshots stay intact.
  assertMatchesExpectation(writer, NEW_EXPECTATION, "writer after publish");
  const readerAfterPublish = await openLocalIndex(memory.file);
  assertMatchesExpectation(
    readerAfterPublish,
    NEW_EXPECTATION,
    "independent reader after publish",
  );
  assertMatchesExpectation(
    readerBeforeStart,
    OLD_EXPECTATION,
    "pre-publish reader snapshot remains old",
  );
  assertMatchesExpectation(
    readerDuringBarrier,
    OLD_EXPECTATION,
    "barrier reader snapshot remains old",
  );
});

test("failed multi-scope swap leaves old state intact until retry succeeds", async () => {
  const memory = createMemoryIndexFile();
  const writer = await openLocalIndex(memory.file);
  await writer.replaceScopes(OLD_REPLACEMENTS);
  assert.equal(memory.replaceCalls(), 1);

  const readerBeforeFailure = await openLocalIndex(memory.file);
  const gate = memory.holdNextReplace();
  memory.failNextReplace(new Error("simulated replace failure"));

  const failingSwap = writer.replaceScopes(NEW_REPLACEMENTS);
  await gate.started.promise;

  const readerDuringFailedBarrier = await openLocalIndex(memory.file);
  assertMatchesExpectation(
    readerDuringFailedBarrier,
    OLD_EXPECTATION,
    "independent reader during failing barrier",
  );

  gate.release.resolve();
  await assert.rejects(failingSwap, /simulated replace failure/);
  assert.equal(memory.replaceCalls(), 2);

  assertMatchesExpectation(writer, OLD_EXPECTATION, "writer after failure");
  assertMatchesExpectation(
    readerBeforeFailure,
    OLD_EXPECTATION,
    "existing reader after failure",
  );
  const readerAfterFailure = await openLocalIndex(memory.file);
  assertMatchesExpectation(
    readerAfterFailure,
    OLD_EXPECTATION,
    "independent reader after failure",
  );

  await writer.replaceScopes(NEW_REPLACEMENTS);
  assert.equal(memory.replaceCalls(), 3);
  assertMatchesExpectation(writer, NEW_EXPECTATION, "writer after retry");
  const readerAfterRetry = await openLocalIndex(memory.file);
  assertMatchesExpectation(
    readerAfterRetry,
    NEW_EXPECTATION,
    "independent reader after retry",
  );
});

test("empty replacement scope clears atomically across failure and retry", async () => {
  const memory = createMemoryIndexFile();
  const writer = await openLocalIndex(memory.file);
  await writer.replaceScopes(OLD_REPLACEMENTS);
  assert.equal(memory.replaceCalls(), 1);

  const clearedReplacements = [
    { scope: SCOPE_ALPHA, entries: [] },
    { scope: SCOPE_BETA, entries: [NEW_ALPHA_ENTRY] },
  ];

  const clearedExpectation = {
    all: [NEW_ALPHA_ENTRY],
    shareable: [NEW_ALPHA_ENTRY],
    byId: {
      [ID_FIRST]: undefined,
      [ID_SECOND]: NEW_ALPHA_ENTRY,
    },
    outside: [
      [SCOPE_ALPHA, ID_FIRST, undefined],
      [SCOPE_BETA, ID_FIRST, undefined],
      [SCOPE_ALPHA, ID_SECOND, NEW_ALPHA_ENTRY],
      [SCOPE_BETA, ID_SECOND, undefined],
    ],
    queries: [
      {
        name: "audit task",
        query: {
          text: "audit invoice",
          filters: { kind: "skill", task: "audit invoice" },
        },
        allHits: [ID_SECOND],
        allHidden: [],
        shareableHits: [ID_SECOND],
        shareableHidden: [],
      },
      {
        name: "rotate task",
        query: {
          text: "rotate keychain",
          filters: { kind: "skill", task: "rotate keychain" },
        },
        allHits: [],
        allHidden: [],
        shareableHits: [],
        shareableHidden: [],
      },
      {
        name: "audit in testing-and-quality",
        query: {
          text: "audit",
          filters: { category: "testing-and-quality" },
        },
        allHits: [],
        allHidden: [ID_SECOND],
        shareableHits: [],
        shareableHidden: [ID_SECOND],
      },
      {
        name: "audit in security",
        query: {
          text: "audit",
          filters: { category: "security" },
        },
        allHits: [ID_SECOND],
        allHidden: [],
        shareableHits: [ID_SECOND],
        shareableHidden: [],
      },
    ],
  };

  const gate = memory.holdNextReplace();
  memory.failNextReplace(new Error("simulated empty-scope replace failure"));
  const failingClear = writer.replaceScopes(clearedReplacements);
  await gate.started.promise;

  const readerDuringBarrier = await openLocalIndex(memory.file);
  assertMatchesExpectation(
    readerDuringBarrier,
    OLD_EXPECTATION,
    "independent reader during empty-scope barrier",
  );

  gate.release.resolve();
  await assert.rejects(failingClear, /simulated empty-scope replace failure/);
  assert.equal(memory.replaceCalls(), 2);

  const readerAfterFailure = await openLocalIndex(memory.file);
  assertMatchesExpectation(
    readerAfterFailure,
    OLD_EXPECTATION,
    "independent reader after empty-scope failure",
  );
  assertMatchesExpectation(
    writer,
    OLD_EXPECTATION,
    "writer after empty-scope failure",
  );

  await writer.replaceScopes(clearedReplacements);
  assert.equal(memory.replaceCalls(), 3);
  assertMatchesExpectation(writer, clearedExpectation, "writer after clear");
  const readerAfterClear = await openLocalIndex(memory.file);
  assertMatchesExpectation(
    readerAfterClear,
    clearedExpectation,
    "independent reader after clear",
  );
});
