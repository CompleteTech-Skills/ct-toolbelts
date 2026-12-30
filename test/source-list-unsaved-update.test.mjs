import assert from "node:assert/strict";
import test from "node:test";
import {
  BUILT_IN_SOURCES,
  loadSources,
  SOURCE_LIST_URL,
} from "../packages/connectors/src/source-list.ts";

function memoryStorage(initial) {
  let text = initial;
  return {
    readSaved: async () => text,
    save: async (next) => {
      text = next;
    },
    read: () => text,
  };
}

const extra = {
  id: "fixture-extra",
  name: "Fixture Extra",
  connector: "skillsmp",
  baseUrl: "https://fixture-extra.example",
  enabled: true,
  saveResults: false,
};

const later = {
  id: "fixture-later",
  name: "Fixture Later",
  connector: "skills.sh",
  baseUrl: "https://fixture-later.example",
  enabled: true,
  saveResults: true,
};

const fixture = (revision, sources) =>
  JSON.stringify({ format: 1, revision, sources });

test("notifies on an unsaved update and retains it through offline reopen and retry", async () => {
  const storage = memoryStorage(
    JSON.stringify({ list: BUILT_IN_SOURCES, waiting: [] }),
  );
  const firstFixture = fixture(2, [...BUILT_IN_SOURCES.sources, extra]);
  const first = await loadSources({
    ...storage,
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      return firstFixture;
    },
  });
  assert.equal(first.state.list.revision, 2);
  assert.deepEqual(first.state.waiting, [extra]);
  assert.deepEqual(
    first.notices.map(({ kind }) => kind),
    ["new-source"],
  );
  const savedRevisionTwo = storage.read();
  assert.equal(JSON.parse(savedRevisionTwo).list.revision, 2);

  const secondFixture = fixture(3, [
    ...BUILT_IN_SOURCES.sources.map((source) =>
      source.id === "skillsmp" ? { ...source, enabled: false } : source,
    ),
    extra,
    later,
  ]);
  const unsaved = await loadSources({
    readSaved: storage.readSaved,
    save: async () => {
      throw new Error("synthetic write rejection");
    },
    fetchText: async () => secondFixture,
  });
  assert.equal(unsaved.state.list.revision, 3);
  assert.equal(unsaved.state.list.sources[0].enabled, false);
  assert.deepEqual(unsaved.state.waiting, [extra, later]);
  assert.deepEqual(
    unsaved.notices.map(({ kind }) => kind),
    ["new-source", "update-failed"],
  );
  assert.match(
    unsaved.notices.at(-1).message,
    /updated for this session but could not be saved for next time/,
  );
  assert.equal(storage.read(), savedRevisionTwo);

  const offline = await loadSources({ ...storage });
  assert.equal(offline.state.list.revision, 2);
  assert.equal(offline.state.list.sources[0].enabled, true);
  assert.deepEqual(offline.state.waiting, [extra]);
  assert.deepEqual(offline.notices, []);

  const retried = await loadSources({
    ...storage,
    fetchText: async () => secondFixture,
  });
  assert.equal(retried.state.list.revision, 3);
  assert.deepEqual(retried.state.waiting, [extra, later]);
  assert.equal(JSON.parse(storage.read()).list.revision, 3);
  const reopened = await loadSources({ ...storage });
  assert.deepEqual(reopened.state, retried.state);
  assert.deepEqual(reopened.notices, []);
});

test("reports failed repair of damaged saved data and does not warn for an unchanged list", async () => {
  const damagedStorage = memoryStorage("damaged fixture text");
  const repair = await loadSources({
    readSaved: damagedStorage.readSaved,
    save: async () => {
      throw new Error("synthetic repair rejection");
    },
  });
  assert.deepEqual(repair.state.list, BUILT_IN_SOURCES);
  assert.deepEqual(
    repair.notices.map(({ kind }) => kind),
    ["update-failed"],
  );
  assert.match(repair.notices[0].message, /could not be saved for next time/);

  const unchangedStorage = memoryStorage(
    JSON.stringify({ list: BUILT_IN_SOURCES, waiting: [] }),
  );
  let writes = 0;
  const unchanged = await loadSources({
    readSaved: unchangedStorage.readSaved,
    save: async () => {
      writes += 1;
      throw new Error("must not be called");
    },
  });
  assert.deepEqual(unchanged.state.list, BUILT_IN_SOURCES);
  assert.deepEqual(unchanged.notices, []);
  assert.equal(writes, 0);
});
