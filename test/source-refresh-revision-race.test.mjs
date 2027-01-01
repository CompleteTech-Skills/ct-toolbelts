import assert from "node:assert/strict";
import test from "node:test";
import {
  BUILT_IN_SOURCES,
  loadSources,
} from "../packages/connectors/src/source-list.ts";

function revision(number, extra) {
  return {
    format: 1,
    revision: number,
    sources: [
      ...structuredClone(BUILT_IN_SOURCES.sources),
      {
        id: extra,
        name: extra,
        connector: "skills.sh",
        baseUrl: `https://${extra}.example`,
        enabled: true,
        saveResults: true,
      },
    ],
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function sharedStore(initial) {
  let text = initial;
  let tail = Promise.resolve();
  let failNextSave = false;
  const store = {
    readSaved: async () => text,
    save: async (next) => {
      if (failNextSave) {
        failNextSave = false;
        throw new Error("synthetic save failure");
      }
      text = next;
    },
    serialize: async (operation) => {
      const previous = tail;
      let release;
      tail = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await operation();
      } finally {
        release();
      }
    },
    failNextSave: () => {
      failNextSave = true;
    },
    reopen: () => JSON.parse(text),
  };
  return store;
}

test("shared source refresh serialization keeps the latest revision and pending proposals", async () => {
  const store = sharedStore(JSON.stringify(BUILT_IN_SOURCES));
  const oldResponse = deferred();
  const older = loadSources({
    ...store,
    fetchText: () => oldResponse.promise,
  });
  const newer = await loadSources({
    ...store,
    fetchText: async () => JSON.stringify(revision(3, "new-source")),
  });
  assert.equal(newer.state.list.revision, 3);
  assert.deepEqual(
    newer.state.waiting.map(({ id }) => id),
    ["new-source"],
  );

  oldResponse.resolve(JSON.stringify(revision(2, "old-source")));
  const stale = await older;
  assert.equal(stale.state.list.revision, 3);
  assert.deepEqual(stale.notices, []);
  assert.deepEqual(
    stale.state.waiting.map(({ id }) => id),
    ["new-source"],
  );

  const sameRevisionRetry = await loadSources({
    ...store,
    fetchText: async () => JSON.stringify(revision(3, "new-source")),
  });
  assert.deepEqual(sameRevisionRetry.notices, []);
  assert.deepEqual(
    store.reopen().waiting.map(({ id }) => id),
    ["new-source"],
  );

  store.failNextSave();
  const failed = await loadSources({
    ...store,
    fetchText: async () => JSON.stringify(revision(4, "new-source")),
  });
  assert.equal(failed.state.list.revision, 4);
  assert.equal(failed.notices.at(-1).kind, "save-failed");
  assert.equal(store.reopen().list.revision, 3);

  const refreshed = await loadSources({
    ...store,
    fetchText: async () => JSON.stringify(revision(4, "new-source")),
  });
  assert.equal(refreshed.state.list.revision, 4);
  assert.deepEqual(
    refreshed.state.waiting.map(({ id }) => id),
    ["new-source"],
  );
  const reopened = await loadSources({ ...store });
  assert.equal(reopened.state.list.revision, 4);
  assert.deepEqual(
    reopened.state.waiting.map(({ id }) => id),
    ["new-source"],
  );
  assert.equal(
    reopened.state.list.sources.some(({ id }) => id === "new-source"),
    false,
  );
});
