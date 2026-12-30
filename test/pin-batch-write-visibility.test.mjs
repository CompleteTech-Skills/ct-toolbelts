import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openPinStore } from "../packages/core/src/pin-store.ts";

const project = resolve(join(tmpdir(), "pin-batch-visibility-project"));
const batchBelt = "team/new-batch";
const initialPins = [
  { belt: "team/global", agent: "codex", project: null },
  { belt: "team/project", agent: "claude-code", project },
];

function deferred() {
  let resolvePromise;
  const promise = new Promise((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

function controlledMemoryFile(initial) {
  let content = JSON.stringify({ format: 1, pins: initial });
  let pendingReplacement;
  let replacementCount = 0;
  let lock = Promise.resolve();

  function handle() {
    return {
      withLock(operation) {
        const result = lock.then(operation);
        lock = result.then(
          () => undefined,
          () => undefined,
        );
        return result;
      },
      async read() {
        return content;
      },
      async replace(text) {
        replacementCount += 1;
        const replacement = pendingReplacement;
        pendingReplacement = undefined;
        if (replacement) {
          replacement.started.resolve();
          await replacement.gate.promise;
          if (replacement.reject) throw new Error("replacement rejected");
        }
        content = text;
      },
    };
  }

  return {
    handle,
    raw() {
      return content;
    },
    replacementCount() {
      return replacementCount;
    },
    pauseNextReplacement() {
      const started = deferred();
      const gate = deferred();
      const replacement = { started, gate, reject: false };
      pendingReplacement = replacement;
      return {
        started: started.promise,
        finish({ reject = false } = {}) {
          replacement.reject = reject;
          gate.resolve();
        },
      };
    },
  };
}

function stores(file) {
  return Array.from({ length: 4 }, () => openPinStore(file.handle()));
}

async function assertSessions(store, expectedByAgent) {
  for (const [agent, expected] of Object.entries(expectedByAgent)) {
    assert.deepEqual(await store.forSession(agent, project), expected, agent);
  }
}

const beforeBatch = {
  "claude-code": ["team/project"],
  codex: ["team/global"],
  antigravity: [],
  pi: [],
};

const afterBatch = {
  "claude-code": ["team/project"],
  codex: ["team/global"],
  antigravity: [batchBelt],
  pi: [batchBelt],
};

function requestBatch(writer) {
  return writer.pin({
    belt: batchBelt,
    project,
    madeIn: "pi",
    alsoIn: ["antigravity"],
  });
}

test("a multi-agent pin becomes visible as one replacement to independent readers", async () => {
  const file = controlledMemoryFile(initialPins);
  const [writer, ...readers] = stores(file);
  const replacement = file.pauseNextReplacement();
  const write = requestBatch(writer);
  await replacement.started;

  for (const reader of readers) await assertSessions(reader, beforeBatch);

  replacement.finish();
  assert.deepEqual(await write, [
    { belt: batchBelt, agent: "pi", project },
    { belt: batchBelt, agent: "antigravity", project },
  ]);
  assert.equal(file.replacementCount(), 1);

  const reopened = stores(file)[0];
  await assertSessions(reopened, afterBatch);
  assert.deepEqual(await reopened.list(), [
    ...initialPins,
    { belt: batchBelt, agent: "pi", project },
    { belt: batchBelt, agent: "antigravity", project },
  ]);
});

test("a rejected multi-agent replacement leaves no partial set and an explicit retry saves all agents", async () => {
  const file = controlledMemoryFile(initialPins);
  const [writer, ...readers] = stores(file);
  const original = file.raw();
  const replacement = file.pauseNextReplacement();
  const write = requestBatch(writer);
  await replacement.started;

  for (const reader of readers) await assertSessions(reader, beforeBatch);

  replacement.finish({ reject: true });
  await assert.rejects(write, /replacement rejected/);
  assert.equal(file.replacementCount(), 1);
  assert.equal(file.raw(), original);
  for (const reader of readers) await assertSessions(reader, beforeBatch);

  assert.deepEqual(await requestBatch(writer), [
    { belt: batchBelt, agent: "pi", project },
    { belt: batchBelt, agent: "antigravity", project },
  ]);
  assert.equal(file.replacementCount(), 2);
  const reopened = stores(file)[0];
  await assertSessions(reopened, afterBatch);
  assert.deepEqual(await reopened.list(), [
    ...initialPins,
    { belt: batchBelt, agent: "pi", project },
    { belt: batchBelt, agent: "antigravity", project },
  ]);
});
