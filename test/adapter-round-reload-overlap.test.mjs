import assert from "node:assert/strict";
import test from "node:test";
import { checkRoundReloadOverlap } from "../packages/adapters/src/adapter-round-reload-overlap.ts";

const unsupported = {
  supported: false,
  reason: "synthetic unsupported capability",
};

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function makeAdapter({
  duplicate = false,
  rounds = undefined,
  reload = undefined,
} = {}) {
  const listeners = new Set();
  const gate = deferred();
  const adapter = {
    agent: "claude-code",
    openPicker: unsupported,
    contextSize: unsupported,
    rounds: rounds ?? {
      supported: true,
      use(onEnd) {
        listeners.add(onEnd);
        if (duplicate) listeners.add((event) => onEnd(event));
        return () => listeners.clear();
      },
    },
    pinning: unsupported,
    reload: reload ?? { supported: true, use: () => gate.promise },
    presence: unsupported,
  };
  return {
    adapter,
    listeners,
    reloadGate: gate,
    emitRound(sessionId) {
      for (const listener of listeners) listener({ sessionId });
    },
  };
}

async function run(adapterFixture, outcome) {
  return checkRoundReloadOverlap(adapterFixture.adapter, {
    emitRound: adapterFixture.emitRound,
    reloadGate: adapterFixture.reloadGate,
    beforeSessionId: "independent-session-before",
    afterSessionId: "independent-session-after",
    outcome,
  });
}

test("round ends are delivered once around each successful reload outcome", async () => {
  for (const outcome of ["reloaded", "new-session-needed"]) {
    const fixture = makeAdapter();
    assert.deepEqual(await run(fixture, outcome), { problems: [], skips: [] });
    assert.equal(fixture.listeners.size, 0);
  }
});

test("a rejected reload still checks both ends and removes the listener", async () => {
  const fixture = makeAdapter();
  assert.deepEqual(await run(fixture, "rejected"), {
    problems: [],
    skips: [],
  });
  assert.equal(fixture.listeners.size, 0);
});

test("unsupported round and reload capabilities are reported as explicit skips", async () => {
  for (const [rounds, reload, expected] of [
    [
      unsupported,
      { supported: true, use: async () => "reloaded" },
      ["rounds skipped"],
    ],
    [{ supported: true, use: () => () => {} }, unsupported, ["reload skipped"]],
  ]) {
    const fixture = makeAdapter({ rounds, reload });
    const result = await run(fixture, "reloaded");
    assert.deepEqual(result.problems, []);
    assert.equal(result.skips.length, 1);
    assert.match(result.skips[0], new RegExp(expected[0]));
    assert.match(result.skips[0], /synthetic unsupported capability/);
    assert.equal(fixture.listeners.size, 0);
  }
});

test("a duplicated round callback is detected and cleaned up", async () => {
  const fixture = makeAdapter({ duplicate: true });
  const result = await run(fixture, "reloaded");
  assert.deepEqual(result.skips, []);
  assert.equal(result.problems.length, 2);
  assert.ok(
    result.problems.every((problem) => problem.includes("incorrect ends")),
  );
  assert.equal(fixture.listeners.size, 0);
});

test("listener is removed when the supplied emitter fails", async () => {
  const fixture = makeAdapter();
  const result = await checkRoundReloadOverlap(fixture.adapter, {
    emitRound() {
      throw new Error("synthetic emitter failure");
    },
    beforeSessionId: "independent-session-before",
    afterSessionId: "independent-session-after",
    outcome: "reloaded",
  });
  assert.ok(
    result.problems.includes("round/reload overlap scenario threw an error"),
  );
  assert.equal(fixture.listeners.size, 0);
});
