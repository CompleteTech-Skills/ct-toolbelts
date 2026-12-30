import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  chooseContextSize,
  freeSpaceText,
  openContextSizes,
  shouldAskContextSize,
} from "../packages/core/src/context-size-setting.ts";
import { nodeSettingsFiles } from "../packages/core/src/settings-file.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createSharedFixture(initial) {
  let text = initial;
  let lockQueue = Promise.resolve();
  let nextHandleId = 1;
  let lockEvents = [];
  let failNextReplace = null;
  const readGates = [];
  const replaceGates = [];

  function openHandle({ withLock = true } = {}) {
    const id = nextHandleId++;
    const handle = {
      async read() {
        const snapshot = text;
        const gate = readGates.shift();
        if (gate) {
          gate.entered.resolve({ id, snapshot });
          await gate.release.promise;
        }
        return snapshot;
      },
      async replace(nextText) {
        const gate = replaceGates.shift();
        if (gate) {
          gate.entered.resolve({ id, nextText });
          await gate.release.promise;
        }
        if (failNextReplace) {
          const error = failNextReplace;
          failNextReplace = null;
          throw error;
        }
        text = nextText;
      },
    };
    if (withLock) {
      handle.withLock = async (operation) => {
        const previous = lockQueue;
        let releaseLock;
        lockQueue = new Promise((resolve) => {
          releaseLock = resolve;
        });
        await previous;
        lockEvents.push(`enter:${id}`);
        try {
          return await operation();
        } finally {
          lockEvents.push(`exit:${id}`);
          releaseLock();
        }
      };
    }
    return handle;
  }

  return {
    get text() {
      return text;
    },
    get lockEvents() {
      return lockEvents;
    },
    setFailNextReplace(error) {
      failNextReplace = error;
    },
    pauseNextRead() {
      const gate = { entered: deferred(), release: deferred() };
      readGates.push(gate);
      return gate;
    },
    pauseNextReplace() {
      const gate = { entered: deferred(), release: deferred() };
      replaceGates.push(gate);
      return gate;
    },
    openHandle,
  };
}

test("two locked handles with interleaved skip and set preserve both answers and suppress repeat prompts on reopen", async () => {
  const fixture = createSharedFixture(undefined);
  const storeA = openContextSizes(fixture.openHandle({ withLock: true }));
  const storeB = openContextSizes(fixture.openHandle({ withLock: true }));

  const keyA = { agent: "codex", model: "model-alpha" };
  const keyB = { agent: "claude", model: "model-beta" };

  const firstRead = fixture.pauseNextRead();
  const saveA = storeA.set(keyA, 64_000);
  await firstRead.entered.promise;

  // Start storeB while storeA is paused between read and replace.
  const saveB = storeB.skip(keyB);
  await Promise.resolve();
  await Promise.resolve();

  // Only handle 1 should have entered the lock; handle 2 waits for exit:1.
  assert.deepEqual(fixture.lockEvents, ["enter:1"]);

  firstRead.release.resolve();
  await Promise.all([saveA, saveB]);

  assert.deepEqual(fixture.lockEvents, [
    "enter:1",
    "exit:1",
    "enter:2",
    "exit:2",
  ]);

  // Reopen a fresh store over the shared fixture and check both pairs.
  const reopened = openContextSizes(fixture.openHandle({ withLock: true }));
  const savedA = await reopened.get(keyA);
  const savedB = await reopened.get(keyB);

  assert.deepEqual(savedA, { state: "set", tokens: 64_000 });
  assert.deepEqual(savedB, { state: "skipped" });
  assert.equal(shouldAskContextSize(null, savedA, true), false);
  assert.equal(shouldAskContextSize(null, savedB, true), false);
  assert.equal(
    shouldAskContextSize(
      null,
      await reopened.get({ agent: "codex", model: "unasked-model" }),
      true,
    ),
    true,
  );
  assert.deepEqual(chooseContextSize(null, savedA), {
    tokens: 64_000,
    estimate: true,
  });
  assert.equal(
    freeSpaceText(64_000, true),
    "Free space: 64000 tokens (estimate)",
  );

  // Explicit edits still work after reopening.
  await reopened.set(keyA, 128_000);
  await reopened.set(keyB, 32_000);
  const afterEdit = openContextSizes(fixture.openHandle({ withLock: true }));
  assert.deepEqual(await afterEdit.get(keyA), {
    state: "set",
    tokens: 128_000,
  });
  assert.deepEqual(await afterEdit.get(keyB), { state: "set", tokens: 32_000 });
});

test("failed write leaves the other answer intact and unlocks subsequent writes", async () => {
  const fixture = createSharedFixture(undefined);
  const storeA = openContextSizes(fixture.openHandle({ withLock: true }));
  const storeB = openContextSizes(fixture.openHandle({ withLock: true }));

  const keyA = { agent: "codex", model: "model-alpha" };
  const keyB = { agent: "claude", model: "model-beta" };

  await storeA.set(keyA, 64_000);

  fixture.setFailNextReplace(new Error("EIO: disk full"));
  await assert.rejects(storeB.skip(keyB), /disk full/);

  const reopened = openContextSizes(fixture.openHandle({ withLock: true }));
  assert.deepEqual(await reopened.get(keyA), { state: "set", tokens: 64_000 });
  assert.deepEqual(await reopened.get(keyB), { state: "unasked" });

  // Later save on the same pair succeeds because the lock was released.
  await storeB.skip(keyB);
  assert.deepEqual(await reopened.get(keyB), { state: "skipped" });
  assert.deepEqual(await reopened.get(keyA), { state: "set", tokens: 64_000 });
});

test("simple injected file without withLock preserves interleaved answers across two handles", async () => {
  const fixture = createSharedFixture(undefined);
  const simpleFile = fixture.openHandle({ withLock: false });
  const storeA = openContextSizes(simpleFile);
  const storeB = openContextSizes(simpleFile);

  const keyA = { agent: "codex", model: "model-alpha" };
  const keyB = { agent: "claude", model: "model-beta" };

  const firstRead = fixture.pauseNextRead();
  const saveA = storeA.skip(keyA);
  await firstRead.entered.promise;

  // Trigger a concurrent save on storeB while storeA is mid-read.
  const saveB = storeB.set(keyB, 48_000);
  await Promise.resolve();
  await Promise.resolve();

  firstRead.release.resolve();
  await Promise.all([saveA, saveB]);

  const reopened = openContextSizes(simpleFile);
  assert.deepEqual(await reopened.get(keyA), { state: "skipped" });
  assert.deepEqual(await reopened.get(keyB), { state: "set", tokens: 48_000 });
  assert.equal(
    shouldAskContextSize(null, await reopened.get(keyA), true),
    false,
  );
  assert.equal(
    shouldAskContextSize(null, await reopened.get(keyB), true),
    false,
  );
});

test("two stores over a shared real temp file using nodeSettingsFiles.withLock preserve both answers", async () => {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "ct-context-answers-")),
  );
  const filePath = join(dir, "context-sizes.json");
  const files = nodeSettingsFiles();

  function makeHandle() {
    return {
      async read() {
        const text = await files.read(filePath);
        return text === null ? undefined : text;
      },
      async replace(text) {
        await files.replace(filePath, text);
      },
      withLock(operation) {
        return files.withLock(filePath, operation);
      },
    };
  }

  try {
    const storeA = openContextSizes(makeHandle());
    const storeB = openContextSizes(makeHandle());
    const keyA = { agent: "codex", model: "m1" };
    const keyB = { agent: "claude", model: "m2" };

    await Promise.all([storeA.skip(keyA), storeB.set(keyB, 96_000)]);

    const reopened = openContextSizes(makeHandle());
    assert.deepEqual(await reopened.get(keyA), { state: "skipped" });
    assert.deepEqual(await reopened.get(keyB), {
      state: "set",
      tokens: 96_000,
    });
    assert.equal(
      shouldAskContextSize(null, await reopened.get(keyA), true),
      false,
    );
    assert.equal(
      shouldAskContextSize(null, await reopened.get(keyB), true),
      false,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
