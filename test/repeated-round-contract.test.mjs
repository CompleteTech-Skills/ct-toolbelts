import assert from "node:assert/strict";
import test from "node:test";
import { checkAdapter } from "../packages/adapters/src/adapter-test-kit.ts";

const inert = {
  supported: false,
  reason: "unused in repeated round contract tests",
};

function makeRoundAdapter(rounds) {
  return {
    agent: "codex",
    openPicker: inert,
    contextSize: inert,
    rounds,
    pinning: inert,
    reload: inert,
    presence: inert,
  };
}

test("healthy synthetic adapter handles two completed rounds and stops after unsubscribe", async () => {
  const listeners = new Set();
  let unsubscribes = 0;
  let triggers = 0;
  const adapter = makeRoundAdapter({
    supported: true,
    use: (onEnd) => {
      listeners.add(onEnd);
      return () => {
        unsubscribes++;
        listeners.delete(onEnd);
      };
    },
  });

  const problems = await checkAdapter(adapter, {
    endRound() {
      triggers++;
      for (const listener of listeners) {
        listener({ sessionId: `synthetic-round-${triggers}` });
      }
    },
  });

  assert.deepEqual(problems, []);
  assert.equal(triggers, 3);
  assert.equal(unsubscribes, 1);
  assert.equal(listeners.size, 0);
});

test("detects a round listener that disappears after the first notification", async () => {
  let listener;
  let unsubscribes = 0;
  let triggers = 0;
  const adapter = makeRoundAdapter({
    supported: true,
    use: (onEnd) => {
      listener = onEnd;
      return () => {
        unsubscribes++;
        listener = undefined;
      };
    },
  });

  const problems = await checkAdapter(adapter, {
    endRound() {
      triggers++;
      if (!listener) return;
      const current = listener;
      if (triggers === 1) listener = undefined;
      current({ sessionId: `synthetic-round-${triggers}` });
    },
  });

  assert.equal(triggers, 3);
  assert.equal(unsubscribes, 1);
  assert.ok(
    problems.some((problem) => problem.includes("round-2")),
    `expected round-2 failure, got: ${problems.join("; ")}`,
  );
  assert.ok(
    !problems.some((problem) => problem.includes("round-1")),
    `did not expect round-1 failure, got: ${problems.join("; ")}`,
  );
});

test("detects duplicate notifications on the second round separately from the first", async () => {
  let listener;
  let unsubscribes = 0;
  let triggers = 0;
  const adapter = makeRoundAdapter({
    supported: true,
    use: (onEnd) => {
      listener = onEnd;
      return () => {
        unsubscribes++;
        listener = undefined;
      };
    },
  });

  const problems = await checkAdapter(adapter, {
    endRound() {
      triggers++;
      if (!listener) return;
      listener({ sessionId: `synthetic-round-${triggers}` });
      if (triggers === 2) {
        listener({ sessionId: `synthetic-round-${triggers}-dup` });
      }
    },
  });

  assert.equal(triggers, 3);
  assert.equal(unsubscribes, 1);
  assert.ok(
    problems.some(
      (problem) => problem.includes("round-2") && problem.includes("got 2"),
    ),
    `expected duplicate round-2 failure, got: ${problems.join("; ")}`,
  );
  assert.ok(
    !problems.some((problem) => problem.includes("round-1")),
    `did not expect round-1 failure, got: ${problems.join("; ")}`,
  );
});

test("detects an invalid event on the second round", async () => {
  let listener;
  let triggers = 0;
  const adapter = makeRoundAdapter({
    supported: true,
    use: (onEnd) => {
      listener = onEnd;
      return () => {
        listener = undefined;
      };
    },
  });

  const problems = await checkAdapter(adapter, {
    endRound() {
      triggers++;
      if (!listener) return;
      listener(triggers === 2 ? { sessionId: "   " } : { sessionId: "ok" });
    },
  });

  assert.ok(
    problems.some(
      (problem) =>
        problem.includes("invalid event") && problem.includes("round-2"),
    ),
    `expected invalid round-2 event, got: ${problems.join("; ")}`,
  );
});

test("distinguishes premature callback during subscription from an actual round", async () => {
  let listener;
  let unsubscribes = 0;
  let triggers = 0;
  const adapter = makeRoundAdapter({
    supported: true,
    use: (onEnd) => {
      listener = onEnd;
      onEnd({ sessionId: "premature" });
      return () => {
        unsubscribes++;
        listener = undefined;
      };
    },
  });

  const problems = await checkAdapter(adapter, {
    endRound() {
      triggers++;
      if (triggers === 1) return;
      listener?.({ sessionId: `synthetic-round-${triggers}` });
    },
  });

  assert.equal(unsubscribes, 1);
  assert.ok(
    problems.some((problem) => problem.includes("during subscription")),
    `expected premature callback report, got: ${problems.join("; ")}`,
  );
  assert.ok(
    problems.some(
      (problem) => problem.includes("round-1") && problem.includes("got 0"),
    ),
    `expected missing round-1 report, got: ${problems.join("; ")}`,
  );
  assert.ok(
    !problems.some((problem) => problem.includes("round-2")),
    `did not expect round-2 failure, got: ${problems.join("; ")}`,
  );
});

test("continues checking silence after unsubscribe", async () => {
  let listener;
  let unsubscribes = 0;
  let triggers = 0;
  const adapter = makeRoundAdapter({
    supported: true,
    use: (onEnd) => {
      listener = onEnd;
      return () => {
        unsubscribes++;
      };
    },
  });

  const problems = await checkAdapter(adapter, {
    endRound() {
      triggers++;
      listener?.({ sessionId: `synthetic-round-${triggers}` });
    },
  });

  assert.equal(triggers, 3);
  assert.equal(unsubscribes, 1);
  assert.deepEqual(problems, ["round listener was called after unsubscribing"]);
});

test("cleans up the round subscription even when a trigger throws", async () => {
  for (const failingRound of [1, 2]) {
    let listener;
    let unsubscribes = 0;
    let triggers = 0;
    const adapter = makeRoundAdapter({
      supported: true,
      use: (onEnd) => {
        listener = onEnd;
        return () => {
          unsubscribes++;
          listener = undefined;
        };
      },
    });

    const problems = await checkAdapter(adapter, {
      endRound() {
        triggers++;
        if (triggers === failingRound) {
          throw new Error(`boom on round ${failingRound}`);
        }
        listener?.({ sessionId: `synthetic-round-${triggers}` });
      },
    });

    assert.equal(unsubscribes, 1);
    assert.equal(listener, undefined);
    assert.deepEqual(problems, ["rounds threw an error"]);
  }
});

test("unsupported rounds adapter passes without invoking endRound", async () => {
  let triggers = 0;
  const adapter = makeRoundAdapter(inert);

  const problems = await checkAdapter(adapter, {
    endRound() {
      triggers++;
    },
  });

  assert.deepEqual(problems, []);
  assert.equal(triggers, 0);
});
