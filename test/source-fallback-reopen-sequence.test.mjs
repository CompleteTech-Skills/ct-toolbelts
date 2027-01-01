import assert from "node:assert/strict";
import test from "node:test";
import {
  loadSources,
  SOURCE_LIST_URL,
} from "../packages/connectors/src/source-list.ts";

const alpha = {
  id: "alpha",
  name: "Alpha Source",
  connector: "skillsmp",
  baseUrl: "https://alpha.example",
  enabled: true,
  saveResults: true,
  dailyLimit: 40,
};

const beta = {
  id: "beta",
  name: "Beta Source",
  connector: "skills.sh",
  baseUrl: "https://beta.example",
  enabled: true,
  saveResults: false,
};

const priorProposal = {
  id: "prior-proposal",
  name: "Prior Proposal",
  connector: "skills-directory",
  baseUrl: "https://prior.example",
  enabled: true,
  saveResults: false,
  dailyLimit: 20,
};

const revisedAlpha = {
  ...alpha,
  baseUrl: "https://alpha-v2.example",
  enabled: false,
  saveResults: false,
  dailyLimit: 15,
};

const addedSource = {
  id: "new-proposal",
  name: "New Proposal",
  connector: "agentskill.sh",
  baseUrl: "https://new-proposal.example",
  enabled: true,
  saveResults: false,
  dailyLimit: 30,
};

const update = {
  format: 1,
  revision: 8,
  sources: [revisedAlpha, beta, priorProposal, addedSource],
};

function createDurableStore(initialText) {
  let bytes = initialText;
  let writes = 0;
  return {
    readSaved: async () => bytes,
    getBytes: () => bytes,
    getWrites: () => writes,
    resetWrites: () => {
      writes = 0;
    },
    save: async (text) => {
      writes += 1;
      bytes = text;
    },
    failSave: async () => {
      writes += 1;
      throw new Error("simulated durable write failure");
    },
  };
}

test("failed source update reopens from durable bytes, retries, and retains state after a damaged replay", async () => {
  const initialState = {
    list: { format: 1, revision: 7, sources: [alpha, beta] },
    waiting: [priorProposal],
  };
  const initialBytes = JSON.stringify(initialState);
  const store = createDurableStore(initialBytes);

  const failed = await loadSources({
    readSaved: store.readSaved,
    save: store.failSave,
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(update);
    },
  });

  assert.equal(store.getWrites(), 1);
  assert.equal(store.getBytes(), initialBytes);
  assert.equal(failed.state.list.revision, 8);
  assert.deepEqual(failed.state.list.sources, [
    { ...alpha, enabled: false, saveResults: false, dailyLimit: 15 },
    beta,
  ]);
  assert.deepEqual(failed.state.waiting, [
    revisedAlpha,
    priorProposal,
    addedSource,
  ]);
  assert.deepEqual(
    failed.notices.map(({ kind, id }) => [kind, id]),
    [
      ["address-changed", "alpha"],
      ["new-source", "new-proposal"],
      ["save-failed", undefined],
    ],
  );

  store.resetWrites();
  const offlineReopen = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
  });
  const cleanRestart = await loadSources({
    readSaved: async () => initialBytes,
    save: async () => assert.fail("clean restart must not write"),
  });
  assert.equal(store.getWrites(), 0);
  assert.equal(store.getBytes(), initialBytes);
  assert.deepEqual(offlineReopen, cleanRestart);
  assert.deepEqual(offlineReopen.state, initialState);
  assert.deepEqual(offlineReopen.notices, []);
  assert.equal(
    offlineReopen.state.list.sources.some(
      (source) => source.id === "new-proposal",
    ),
    false,
  );
  assert.ok(
    offlineReopen.state.waiting.some(
      (source) => source.id === "prior-proposal",
    ),
  );

  store.resetWrites();
  const retried = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
    fetchText: async () => JSON.stringify(update),
  });
  assert.equal(store.getWrites(), 1);
  assert.equal(retried.state.list.revision, 8);
  assert.deepEqual(retried.state.list.sources, failed.state.list.sources);
  assert.deepEqual(retried.state.waiting, failed.state.waiting);
  assert.deepEqual(
    retried.notices.map(({ kind, id }) => [kind, id]),
    [
      ["address-changed", "alpha"],
      ["new-source", "new-proposal"],
    ],
  );

  const savedAfterRetry = store.getBytes();
  store.resetWrites();
  const damagedReplay = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
    fetchText: async () => '{"format":1,"revision":9',
  });
  assert.equal(store.getWrites(), 0);
  assert.equal(store.getBytes(), savedAfterRetry);
  assert.deepEqual(damagedReplay.state, retried.state);
  assert.deepEqual(
    damagedReplay.notices.map((notice) => notice.kind),
    ["update-failed"],
  );
  assert.equal(
    damagedReplay.state.list.sources.some(
      (source) => source.id === "new-proposal",
    ),
    false,
  );
  assert.deepEqual(
    damagedReplay.state.waiting.map((source) => source.id),
    ["alpha", "prior-proposal", "new-proposal"],
  );
});
