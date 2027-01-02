import assert from "node:assert/strict";
import test from "node:test";
import { reviewOutstandingContextModels } from "../packages/picker/src/context-prompt-outstanding-models.ts";
import { shouldAskContextSize } from "../packages/core/src/context-size-setting.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function pairKey(key) {
  return JSON.stringify([key.agent, key.model]);
}

function createMemoryStore(initial = {}) {
  const saved = new Map(Object.entries(initial));
  const gets = [];
  let writes = 0;

  return {
    store: {
      async get(key) {
        gets.push({ agent: key.agent, model: key.model, raw: key });
        return (
          saved.get(pairKey(key)) ?? {
            state: "unasked",
          }
        );
      },
      async set() {
        writes += 1;
      },
      async skip() {
        writes += 1;
      },
      async setIfSkipped() {
        writes += 1;
        return false;
      },
      async skipIfSkipped() {
        writes += 1;
        return false;
      },
      async setIfUnasked() {
        writes += 1;
        return false;
      },
      async skipIfUnasked() {
        writes += 1;
        return false;
      },
    },
    setSaved(key, answer) {
      saved.set(pairKey(key), answer);
    },
    gets: () => gets,
    writes: () => writes,
  };
}

test("captures personPresent and store when delayed reads resolve in reverse order and caller mutates input", async () => {
  const gates = new Map([
    ['["codex","shared"]', deferred()],
    ['["pi","shared"]', deferred()],
  ]);
  const calls = [];
  const otherStore = createMemoryStore({
    '["codex","shared"]': { state: "set", tokens: 999_000 },
    '["pi","shared"]': { state: "set", tokens: 999_000 },
  });
  let writes = 0;

  const originalStore = {
    async get(key) {
      calls.push(pairKey(key));
      const gate = gates.get(pairKey(key));
      assert.ok(gate, `unexpected read for ${pairKey(key)}`);
      return gate.promise;
    },
    async set() {
      writes += 1;
    },
    async skip() {
      writes += 1;
    },
    async setIfSkipped() {
      writes += 1;
      return false;
    },
    async skipIfSkipped() {
      writes += 1;
      return false;
    },
  };

  const firstObservation = {
    key: { agent: "codex", model: "shared", extraKey: "drop-me" },
    report: { totalWindow: null, freeSpace: 12_000, extraReport: "drop-me" },
  };
  const secondObservation = {
    key: { agent: "pi", model: "shared", extraKey: "drop-me-too" },
    report: { totalWindow: null, freeSpace: 8_000, extraReport: "drop-me-too" },
  };
  const input = {
    observations: [firstObservation, secondObservation],
    store: originalStore,
    personPresent: true,
  };

  const reviewPromise = reviewOutstandingContextModels(input);

  // Mutate the caller object, store reference, observations array, and nested fields before reads settle.
  input.personPresent = false;
  input.store = otherStore.store;
  input.observations.length = 0;
  firstObservation.key.agent = "mutated-agent";
  firstObservation.report.totalWindow = 500_000;
  secondObservation.key.model = "mutated-model";
  secondObservation.report.freeSpace = 1;

  // Resolve in reverse order.
  gates.get('["pi","shared"]').resolve({ state: "set", tokens: 64_000 });
  await Promise.resolve();
  gates.get('["codex","shared"]').resolve({ state: "set", tokens: 32_000 });

  const rows = await reviewPromise;
  assert.deepEqual(calls, ['["codex","shared"]', '["pi","shared"]']);
  assert.equal(otherStore.gets().length, 0);
  assert.equal(writes, 0);
  assert.equal(otherStore.writes(), 0);

  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.status, "saved");
    assert.equal(row.effectiveEstimate, true);
    assert.match(row.sizeLabel, /\(estimate\)$/);
    assert.equal(row.editRequest.personPresent, true);
    assert.deepEqual(Object.keys(row.key).sort(), ["agent", "model"]);
    assert.deepEqual(Object.keys(row.report).sort(), [
      "freeSpace",
      "totalWindow",
    ]);
    assert.deepEqual(Object.keys(row.editRequest.key).sort(), [
      "agent",
      "model",
    ]);
    assert.deepEqual(Object.keys(row.editRequest.report).sort(), [
      "freeSpace",
      "totalWindow",
    ]);
  }
  assert.deepEqual(
    rows.map((row) => [
      row.key.agent,
      row.key.model,
      row.report.freeSpace,
      row.effectiveSize,
    ]),
    [
      ["codex", "shared", 12_000, 32_000],
      ["pi", "shared", 8_000, 64_000],
    ],
  );
});

test("captures false presence when caller flips personPresent to true mid-review", async () => {
  const firstGate = deferred();
  const secondGate = deferred();
  const input = {
    observations: [
      {
        key: { agent: "codex", model: "m" },
        report: { totalWindow: null, freeSpace: null },
      },
      {
        key: { agent: "claude", model: "m" },
        report: { totalWindow: null, freeSpace: null },
      },
    ],
    store: {
      async get(key) {
        return key.agent === "codex" ? firstGate.promise : secondGate.promise;
      },
    },
    personPresent: false,
  };

  const reviewPromise = reviewOutstandingContextModels(input);

  secondGate.resolve({ state: "set", tokens: 40_000 });
  await Promise.resolve();
  input.personPresent = true;
  firstGate.resolve({ state: "set", tokens: 80_000 });

  const rows = await reviewPromise;
  assert.deepEqual(
    rows.map((row) => [row.key.agent, row.editRequest.personPresent]),
    [
      ["codex", false],
      ["claude", false],
    ],
  );
});

test("projects only key and measurement fields onto stored keys and output rows", async () => {
  const memory = createMemoryStore({
    '["codex","m"]': { state: "set", tokens: 50_000 },
  });
  const rows = await reviewOutstandingContextModels({
    observations: [
      {
        key: { agent: "codex", model: "m", secret: "nope" },
        report: { totalWindow: null, freeSpace: 5_000, rawPayload: "nope" },
      },
    ],
    store: memory.store,
  });

  assert.equal(memory.gets().length, 1);
  assert.deepEqual(Object.keys(memory.gets()[0].raw).sort(), [
    "agent",
    "model",
  ]);
  assert.deepEqual(Object.keys(rows[0].key).sort(), ["agent", "model"]);
  assert.deepEqual(Object.keys(rows[0].report).sort(), [
    "freeSpace",
    "totalWindow",
  ]);
  assert.deepEqual(Object.keys(rows[0].editRequest.key).sort(), [
    "agent",
    "model",
  ]);
  assert.deepEqual(Object.keys(rows[0].editRequest.report).sort(), [
    "freeSpace",
    "totalWindow",
  ]);
  assert.equal(memory.writes(), 0);
});

test("overlapping reviews with opposite presence stay isolated and fresh review picks up new state", async () => {
  const presentGates = new Map([
    ['["codex","shared"]', deferred()],
    ['["claude","shared"]', deferred()],
  ]);
  const absentGates = new Map([
    ['["codex","shared"]', deferred()],
    ['["claude","shared"]', deferred()],
  ]);
  let writes = 0;

  const presentStore = {
    async get(key) {
      return presentGates.get(pairKey(key)).promise;
    },
    async set() {
      writes += 1;
    },
  };
  const absentStore = {
    async get(key) {
      return absentGates.get(pairKey(key)).promise;
    },
    async set() {
      writes += 1;
    },
  };

  const observations = [
    {
      key: { agent: "codex", model: "shared" },
      report: { totalWindow: null, freeSpace: null },
    },
    {
      key: { agent: "claude", model: "shared" },
      report: { totalWindow: null, freeSpace: null },
    },
  ];

  const presentReview = reviewOutstandingContextModels({
    observations,
    store: presentStore,
    personPresent: true,
  });
  const absentReview = reviewOutstandingContextModels({
    observations,
    store: absentStore,
    personPresent: false,
  });

  // Interleave completions in mixed order across both reviews.
  absentGates.get('["claude","shared"]').resolve({
    state: "set",
    tokens: 48_000,
  });
  presentGates.get('["codex","shared"]').resolve({
    state: "set",
    tokens: 64_000,
  });
  presentGates.get('["claude","shared"]').resolve({
    state: "set",
    tokens: 32_000,
  });
  absentGates.get('["codex","shared"]').resolve({
    state: "set",
    tokens: 96_000,
  });

  const [presentRows, absentRows] = await Promise.all([
    presentReview,
    absentReview,
  ]);
  assert.deepEqual(
    presentRows.map((row) => [
      row.key.agent,
      row.effectiveSize,
      row.editRequest.personPresent,
    ]),
    [
      ["codex", 64_000, true],
      ["claude", 32_000, true],
    ],
  );
  assert.deepEqual(
    absentRows.map((row) => [
      row.key.agent,
      row.effectiveSize,
      row.editRequest.personPresent,
    ]),
    [
      ["codex", 96_000, false],
      ["claude", 48_000, false],
    ],
  );
  assert.equal(writes, 0);

  // Fresh review picks up new store state and new presence.
  const fresh = createMemoryStore({
    '["codex","shared"]': { state: "set", tokens: 128_000 },
    '["claude","shared"]': { state: "skipped" },
  });
  const freshRows = await reviewOutstandingContextModels({
    observations: [
      {
        key: { agent: "codex", model: "shared" },
        report: { totalWindow: null, freeSpace: null },
      },
      {
        key: { agent: "claude", model: "shared" },
        report: { totalWindow: null, freeSpace: null },
      },
    ],
    store: fresh.store,
    personPresent: true,
  });
  assert.equal(freshRows[0].effectiveSize, 128_000);
  assert.equal(freshRows[0].effectiveEstimate, true);
  assert.match(freshRows[0].sizeLabel, /\(estimate\)$/);
  assert.equal(freshRows[0].editRequest.personPresent, true);
  assert.equal(freshRows[1].status, "skipped");
  assert.equal(freshRows[1].editRequest, null);
  assert.equal(fresh.writes(), 0);
});

test("deduplicates observations, preserves status distinctions, labels estimates, lets reported windows win, and never records or re-asks", async () => {
  const memory = createMemoryStore({
    '["codex","shared"]': { state: "set", tokens: 64_000 },
    '["masked","model"]': { state: "set", tokens: 32_000 },
    '["pi","shared"]': { state: "skipped" },
  });
  const input = {
    observations: [
      {
        key: { agent: "codex", model: "shared" },
        report: { totalWindow: 128_000, freeSpace: null },
      },
      // Duplicate pair: latest observation (unreported) replaces earlier reported one.
      {
        key: { agent: "codex", model: "shared" },
        report: { totalWindow: null, freeSpace: 10_000 },
      },
      {
        key: { agent: "masked", model: "model" },
        report: { totalWindow: 200_000, freeSpace: null },
      },
      {
        key: { agent: "reported", model: "model" },
        report: { totalWindow: 100_000, freeSpace: null },
      },
      {
        key: { agent: "pi", model: "shared" },
        report: { totalWindow: null, freeSpace: null },
      },
      {
        key: { agent: "claude", model: "shared" },
        report: { totalWindow: null, freeSpace: null },
      },
    ],
    store: memory.store,
    personPresent: false,
  };

  const first = await reviewOutstandingContextModels(input);
  const retry = await reviewOutstandingContextModels(input);

  assert.deepEqual(retry, first);
  // One read per unique (agent, model) pair per review.
  assert.equal(memory.gets().length, 10);
  assert.equal(memory.writes(), 0);

  const byAgent = new Map(first.map((row) => [row.key.agent, row]));
  assert.equal(byAgent.get("codex").status, "saved");
  assert.equal(byAgent.get("codex").effectiveSize, 64_000);
  assert.equal(byAgent.get("codex").effectiveEstimate, true);
  assert.equal(
    byAgent.get("codex").sizeLabel,
    "Context size: 64000 tokens (estimate)",
  );
  assert.equal(byAgent.get("codex").editRequest.personPresent, false);
  assert.equal(
    shouldAskContextSize(
      byAgent.get("codex").reportedSize,
      byAgent.get("codex").saved,
      true,
    ),
    false,
  );

  assert.equal(byAgent.get("masked").status, "saved-masked");
  assert.equal(byAgent.get("masked").effectiveSize, 200_000);
  assert.equal(byAgent.get("masked").effectiveEstimate, false);
  assert.equal(byAgent.get("masked").sizeLabel, "Context size: 200000 tokens");
  assert.equal(byAgent.get("masked").editRequest.personPresent, false);
  assert.equal(
    shouldAskContextSize(
      byAgent.get("masked").reportedSize,
      byAgent.get("masked").saved,
      true,
    ),
    false,
  );

  assert.equal(byAgent.get("reported").status, "reported");
  assert.equal(byAgent.get("reported").effectiveSize, 100_000);
  assert.equal(byAgent.get("reported").effectiveEstimate, false);
  assert.equal(
    byAgent.get("reported").sizeLabel,
    "Context size: 100000 tokens",
  );
  assert.equal(byAgent.get("reported").editRequest, null);
  assert.equal(
    shouldAskContextSize(
      byAgent.get("reported").reportedSize,
      byAgent.get("reported").saved,
      true,
    ),
    false,
  );

  assert.equal(byAgent.get("pi").status, "skipped");
  assert.equal(byAgent.get("pi").effectiveSize, null);
  assert.equal(byAgent.get("pi").sizeLabel, "Context size not known");
  assert.equal(byAgent.get("pi").editRequest, null);
  assert.equal(
    shouldAskContextSize(
      byAgent.get("pi").reportedSize,
      byAgent.get("pi").saved,
      true,
    ),
    false,
  );

  assert.equal(byAgent.get("claude").status, "unanswered");
  assert.equal(byAgent.get("claude").effectiveSize, null);
  assert.equal(byAgent.get("claude").sizeLabel, "Context size not known");
  assert.equal(byAgent.get("claude").editRequest, null);
  assert.equal(
    shouldAskContextSize(
      byAgent.get("claude").reportedSize,
      byAgent.get("claude").saved,
      false,
    ),
    false,
  );
});
