import assert from "node:assert/strict";
import test from "node:test";
import { reviewOutstandingContextModels } from "../packages/picker/src/context-prompt-outstanding-models.ts";

function memoryStore(initial = {}) {
  const saved = new Map(Object.entries(initial));
  let writes = 0;
  return {
    async get(key) {
      return (
        saved.get(JSON.stringify([key.agent, key.model])) ?? {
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
    writes: () => writes,
  };
}

const report = (totalWindow = null) => ({ totalWindow, freeSpace: null });
const observation = (agent, model, totalWindow = null) => ({
  key: { agent, model },
  report: report(totalWindow),
});

test("deduplicates pairs, keeps agents separate, and classifies prompt states", async () => {
  const store = memoryStore({
    '["codex","shared"]': { state: "set", tokens: 64_000 },
    '["pi","shared"]': { state: "skipped" },
  });
  const rows = await reviewOutstandingContextModels({
    observations: [
      observation("codex", "shared"),
      observation("codex", "shared"),
      observation("claude", "shared"),
      observation("pi", "shared"),
      observation("reported", "model", 200_000),
    ],
    store,
  });

  assert.deepEqual(
    rows.map((row) => [row.key.agent, row.key.model, row.status]),
    [
      ["codex", "shared", "saved"],
      ["claude", "shared", "unanswered"],
      ["pi", "shared", "skipped"],
      ["reported", "model", "reported"],
    ],
  );
  assert.equal(rows[0].saved.state, "set");
  assert.equal(rows[0].effectiveEstimate, true);
  assert.match(rows[0].sizeLabel, /estimate/);
  assert.equal(rows[0].editRequest.report.totalWindow, null);
  assert.equal(rows[2].editRequest, null);
  assert.equal(rows[3].reportedSize, 200_000);
  assert.equal(store.writes(), 0);
});

test("latest report masks and unmasks saved answers; refresh never writes", async () => {
  const store = memoryStore({
    '["codex","m"]': { state: "set", tokens: 32_000 },
    '["pi","m"]': { state: "skipped" },
  });
  const observations = [observation("codex", "m")];
  const first = await reviewOutstandingContextModels({ observations, store });
  assert.equal(first[0].status, "saved");
  assert.deepEqual(first[0].saved, { state: "set", tokens: 32_000 });
  assert.ok(first[0].editRequest);

  observations.push(observation("codex", "m", 128_000));
  const masked = await reviewOutstandingContextModels({ observations, store });
  assert.equal(masked[0].status, "saved-masked");
  assert.equal(masked[0].reportedSize, 128_000);
  assert.equal(masked[0].saved.tokens, 32_000);
  assert.ok(masked[0].editRequest);

  observations.push(observation("codex", "m"));
  const unmasked = await reviewOutstandingContextModels({
    observations,
    store,
  });
  assert.equal(unmasked[0].status, "saved");
  assert.equal(unmasked[0].editRequest.report.totalWindow, null);

  observations.push(observation("codex", "m", 256_000));
  const returned = await reviewOutstandingContextModels({
    observations,
    store,
  });
  assert.equal(returned[0].status, "saved-masked");
  assert.equal(returned[0].reportedSize, 256_000);

  observations.push(observation("pi", "m"));
  const skipped = await reviewOutstandingContextModels({ observations, store });
  assert.equal(skipped.find((row) => row.key.agent === "pi").status, "skipped");
  assert.equal(skipped.find((row) => row.key.agent === "pi").editRequest, null);
  assert.equal(store.writes(), 0);
});

test("a corrected saved answer appears on refresh while a report masks it", async () => {
  let answer = { state: "set", tokens: 32_000 };
  let writes = 0;
  const store = {
    async get() {
      return { ...answer };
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
  const observations = [observation("codex", "m", 128_000)];
  const before = await reviewOutstandingContextModels({ observations, store });
  assert.equal(before[0].status, "saved-masked");
  assert.equal(before[0].saved.tokens, 32_000);

  answer = { state: "set", tokens: 64_000 };
  const after = await reviewOutstandingContextModels({ observations, store });
  assert.equal(after[0].status, "saved-masked");
  assert.equal(after[0].saved.tokens, 64_000);
  assert.equal(after[0].reportedSize, 128_000);
  assert.equal(writes, 0);
});
