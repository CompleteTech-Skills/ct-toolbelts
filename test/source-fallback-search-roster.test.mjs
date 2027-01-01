import assert from "node:assert/strict";
import test from "node:test";
import {
  BUILT_IN_SOURCES,
  loadSources,
  SOURCE_LIST_URL,
} from "../packages/connectors/src/source-list.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

function createMemoryStore(initialText) {
  let bytes = initialText;
  let saveAttempts = 0;
  return {
    readSaved: async () => bytes,
    save: async (text) => {
      saveAttempts += 1;
      bytes = text;
    },
    failSave: async () => {
      saveAttempts += 1;
      throw new Error("simulated durable save failure");
    },
    getBytes: () => bytes,
    getSaveAttempts: () => saveAttempts,
    resetSaveAttempts: () => {
      saveAttempts = 0;
    },
  };
}

async function runSyntheticSearch(state) {
  const called = [];
  const enabledSources = state.list.sources.filter((entry) => entry.enabled);
  const adapters = enabledSources.map((entry) => ({
    source: entry.id,
    async search(input) {
      called.push({ id: entry.id, baseUrl: entry.baseUrl });
      return {
        ok: true,
        results: [{ id: `${entry.id}:hit`, query: input.text }],
        more: false,
      };
    },
  }));

  const result = await searchAllSources(
    adapters,
    { text: "checklinks" },
    { timeLimitMs: 1000 },
  );

  return { called, result };
}

function assertDestinationsUnchanged(state) {
  const builtInById = new Map(
    BUILT_IN_SOURCES.sources.map((entry) => [entry.id, entry.baseUrl]),
  );
  for (const entry of state.list.sources) {
    assert.equal(
      entry.baseUrl,
      builtInById.get(entry.id),
      `destination must stay unchanged for ${entry.id}`,
    );
  }
  const lobehub = state.list.sources.find((entry) => entry.id === "lobehub");
  assert.equal(lobehub?.enabled, false, "lobehub must stay disabled");
}

test("active search roster falls back after save failure, reopens from last good copy, then handles saved and damaged updates", async () => {
  const initialBytes = JSON.stringify(BUILT_IN_SOURCES);
  const store = createMemoryStore(initialBytes);

  const waitingEntry = {
    id: "extra-registry",
    name: "Extra Registry",
    connector: "skills-directory",
    baseUrl: "https://extra-registry.example",
    enabled: true,
    saveResults: false,
    dailyLimit: 25,
  };

  const disabledId = "skills-directory";
  const revision2 = {
    format: 1,
    revision: 2,
    sources: [
      ...BUILT_IN_SOURCES.sources.map((entry) =>
        entry.id === disabledId ? { ...entry, enabled: false } : { ...entry },
      ),
      waitingEntry,
    ],
  };

  // Baseline: built-in first-release set loaded offline.
  const baseline = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
  });
  assert.equal(store.getSaveAttempts(), 0);
  assert.deepEqual(baseline.state.list, BUILT_IN_SOURCES);
  assert.deepEqual(baseline.state.waiting, []);
  assert.deepEqual(baseline.notices, []);
  assertDestinationsUnchanged(baseline.state);

  const baselineSearch = await runSyntheticSearch(baseline.state);
  assert.deepEqual(
    baselineSearch.called.map((item) => item.id),
    ["skillsmp", "skills.sh", "skills-directory", "agentskill.sh"],
  );
  assert.deepEqual(baselineSearch.result.skipped, []);

  // Step 1: revision 2 update with a new waiting entry and one disabled source, save fails.
  const failedSave = await loadSources({
    readSaved: store.readSaved,
    save: store.failSave,
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(revision2);
    },
  });

  assert.equal(store.getSaveAttempts(), 1);
  assert.equal(store.getBytes(), initialBytes);
  assert.equal(failedSave.state.list.revision, 2);
  assert.equal(
    failedSave.state.list.sources.find((entry) => entry.id === disabledId)
      ?.enabled,
    false,
  );
  assert.equal(
    failedSave.state.list.sources.some((entry) => entry.id === waitingEntry.id),
    false,
  );
  assert.deepEqual(failedSave.state.waiting, [waitingEntry]);
  assert.deepEqual(failedSave.notices, [
    {
      kind: "new-source",
      id: waitingEntry.id,
      message: `New source ${waitingEntry.name} is waiting for approval.`,
    },
    {
      kind: "save-failed",
      message:
        "The updated source list could not be saved; the in-memory list and any pending changes are in use for this session only and were not saved.",
    },
  ]);
  assertDestinationsUnchanged(failedSave.state);

  const failedSaveSearch = await runSyntheticSearch(failedSave.state);
  assert.deepEqual(
    failedSaveSearch.called.map((item) => item.id),
    ["skillsmp", "skills.sh", "agentskill.sh"],
  );
  assert.deepEqual(failedSaveSearch.result.skipped, []);

  // Step 2: reopen offline from the last successful copy (built-in revision 1).
  store.resetSaveAttempts();
  const reopened = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
  });

  assert.equal(store.getSaveAttempts(), 0);
  assert.equal(store.getBytes(), initialBytes);
  assert.deepEqual(reopened.state.list, BUILT_IN_SOURCES);
  assert.deepEqual(reopened.state.waiting, []);
  assert.deepEqual(reopened.notices, []);
  assertDestinationsUnchanged(reopened.state);

  const reopenedSearch = await runSyntheticSearch(reopened.state);
  assert.deepEqual(
    reopenedSearch.called.map((item) => item.id),
    ["skillsmp", "skills.sh", "skills-directory", "agentskill.sh"],
  );
  assert.deepEqual(reopenedSearch.result.skipped, []);

  // Step 3: apply the same update with a successful save.
  store.resetSaveAttempts();
  const savedUpdate = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(revision2);
    },
  });

  assert.equal(store.getSaveAttempts(), 1);
  assert.equal(savedUpdate.state.list.revision, 2);
  assert.equal(
    savedUpdate.state.list.sources.find((entry) => entry.id === disabledId)
      ?.enabled,
    false,
  );
  assert.equal(
    savedUpdate.state.list.sources.some(
      (entry) => entry.id === waitingEntry.id,
    ),
    false,
  );
  assert.deepEqual(savedUpdate.state.waiting, [waitingEntry]);
  assert.deepEqual(savedUpdate.notices, [
    {
      kind: "new-source",
      id: waitingEntry.id,
      message: `New source ${waitingEntry.name} is waiting for approval.`,
    },
  ]);
  assertDestinationsUnchanged(savedUpdate.state);

  const savedUpdateSearch = await runSyntheticSearch(savedUpdate.state);
  assert.deepEqual(
    savedUpdateSearch.called.map((item) => item.id),
    ["skillsmp", "skills.sh", "agentskill.sh"],
  );
  assert.deepEqual(savedUpdateSearch.result.skipped, []);

  // Step 4: apply damaged updates after the successful save; last good revision 2 stays in use.
  const revision2Bytes = store.getBytes();
  const damagedPayloads = [
    ["truncated json", '{"format":1,"revision":3'],
    [
      "unknown connector",
      JSON.stringify({
        format: 1,
        revision: 3,
        sources: [
          ...revision2.sources,
          {
            id: "unknown-connector",
            name: "Unknown Connector",
            connector: "unregistered",
            baseUrl: "https://unknown-connector.example",
            enabled: true,
            saveResults: false,
          },
        ],
      }),
    ],
  ];

  for (const [label, payload] of damagedPayloads) {
    store.resetSaveAttempts();
    const afterDamaged = await loadSources({
      readSaved: store.readSaved,
      save: store.save,
      fetchText: async (url) => {
        assert.equal(url, SOURCE_LIST_URL);
        return payload;
      },
    });

    assert.equal(store.getSaveAttempts(), 0, `${label}: must not save`);
    assert.equal(store.getBytes(), revision2Bytes, `${label}: bytes unchanged`);
    assert.deepEqual(
      afterDamaged.state,
      savedUpdate.state,
      `${label}: state unchanged`,
    );
    assert.deepEqual(
      afterDamaged.notices,
      [
        {
          kind: "update-failed",
          message:
            "The source update could not be loaded; the last good list is in use.",
        },
      ],
      `${label}: update-failed notice`,
    );
    assertDestinationsUnchanged(afterDamaged.state);

    const damagedSearch = await runSyntheticSearch(afterDamaged.state);
    assert.deepEqual(
      damagedSearch.called.map((item) => item.id),
      ["skillsmp", "skills.sh", "agentskill.sh"],
      `${label}: exact enabled roster`,
    );
    assert.deepEqual(damagedSearch.result.skipped, [], label);
  }
});
