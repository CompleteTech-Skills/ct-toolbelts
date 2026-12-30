import assert from "node:assert/strict";
import test from "node:test";
import {
  observeAdapterUsageContext,
  startAdapterUsageContext,
} from "../packages/adapters/src/adapter-context-observations.ts";

const unsupported = { supported: false, reason: "not available" };

function fakeAdapter(reports) {
  const queue = [...reports];
  let calls = 0;
  return {
    adapter: {
      agent: "claude-code",
      openPicker: unsupported,
      contextSize: {
        supported: true,
        async use() {
          calls += 1;
          const next = queue.shift();
          if (next instanceof Error) throw next;
          return next;
        },
      },
      rounds: unsupported,
      pinning: unsupported,
      reload: unsupported,
      presence: unsupported,
    },
    calls: () => calls,
  };
}

const item = (loaded, inContext = true, resident = loaded) => ({
  kind: "skill",
  name: "guide",
  tokens: 100,
  loaded,
  inContext,
  resident,
});

const observe = (state, adapter, observation) =>
  observeAdapterUsageContext({
    state,
    adapter,
    phase: "mid-session",
    observation: { basis: "reported", items: [observation] },
  });

test("retained reload remeasures capacity once; chat and repeated snapshots do not", async () => {
  const fake = fakeAdapter([
    { totalWindow: 1_000, freeSpace: null },
    { totalWindow: 1_000, freeSpace: 800 },
    { totalWindow: 1_000, freeSpace: 700 },
    { totalWindow: 1_000, freeSpace: 600 },
  ]);
  const started = await startAdapterUsageContext({ adapter: fake.adapter });
  const loaded = await observe(started.state, fake.adapter, item(true));
  const retained = await observe(
    loaded.state,
    fake.adapter,
    item(false, true, true),
  );
  const chat = await observe(
    retained.state,
    fake.adapter,
    item(false, true, true),
  );

  assert.equal(chat.measured, false);
  assert.equal(chat.score.input.items.length, 1);
  assert.equal(chat.score.input.items[0].tokens, 100);
  assert.equal(chat.score.input.freeContext, retained.score.input.freeContext);
  assert.equal(fake.calls(), 3);

  const reloaded = await observe(chat.state, fake.adapter, item(true));
  assert.equal(reloaded.measured, true);
  assert.equal(reloaded.report.freeSpace, 600);
  assert.equal(reloaded.state.context.available.tokens, 700);
  assert.equal(reloaded.score.input.freeContext, 600);
  assert.equal(reloaded.score.input.items.length, 1);
  assert.equal(reloaded.score.input.items[0].tokens, 100);
  assert.equal(fake.calls(), 4);

  const repeated = await observe(reloaded.state, fake.adapter, item(true));
  assert.equal(repeated.measured, false);
  assert.equal(
    repeated.score.input.freeContext,
    reloaded.score.input.freeContext,
  );
  assert.equal(repeated.score.input.items.length, 1);
  assert.equal(repeated.score.display, reloaded.score.display);
  assert.equal(fake.calls(), 4);
});

test("reload uses the configured estimate when free space is unavailable", async () => {
  const fake = fakeAdapter([
    { totalWindow: null, freeSpace: null },
    { totalWindow: null, freeSpace: null },
    { totalWindow: null, freeSpace: null },
    { totalWindow: null, freeSpace: null },
  ]);
  const started = await startAdapterUsageContext({
    adapter: fake.adapter,
    userSetting: 1_000,
  });
  const loaded = await observe(started.state, fake.adapter, item(true));
  const retained = await observe(loaded.state, fake.adapter, item(false));
  const reloaded = await observe(retained.state, fake.adapter, item(true));

  assert.equal(reloaded.measured, true);
  assert.equal(reloaded.state.context.available.tokens, 1_000);
  assert.equal(reloaded.estimates.capacityEstimate, true);
  assert.equal(reloaded.score.input.items.length, 1);
  assert.equal(fake.calls(), 4);
});

test("failed reload measurement leaves the prior state and projection intact", async () => {
  const fake = fakeAdapter([
    { totalWindow: 1_000, freeSpace: null },
    { totalWindow: 1_000, freeSpace: 800 },
    { totalWindow: 1_000, freeSpace: 700 },
    new Error("measurement failed"),
  ]);
  const started = await startAdapterUsageContext({ adapter: fake.adapter });
  const loaded = await observe(started.state, fake.adapter, item(true));
  const retained = await observe(loaded.state, fake.adapter, item(false));
  const scoreBefore = structuredClone(retained.score);

  await assert.rejects(
    observe(retained.state, fake.adapter, item(true)),
    /measurement failed/,
  );
  assert.deepEqual(retained.score, scoreBefore);
  assert.equal(retained.state.items[0].loaded, false);
  assert.equal(fake.calls(), 4);
});
