import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  openContextSizes,
  shouldAskContextSize,
} from "../packages/core/src/context-size-setting.ts";
import { nodeCacheFile } from "../packages/core/src/search-cache.ts";

function openHandle(path, replace = undefined) {
  const file = nodeCacheFile(path);
  return {
    read: () => file.read(),
    replace: replace ?? ((text) => file.replace(text)),
    withLock: (operation) => file.withLock(operation),
  };
}

test("independent nodeCacheFile handles preserve interleaved context answers", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ct-context-size-")));
  const path = join(dir, "context-sizes.json");
  const keyA = { agent: "codex", model: "model-alpha" };
  const keyB = { agent: "claude", model: "model-beta" };

  try {
    const storeA = openContextSizes(openHandle(path));
    const storeB = openContextSizes(openHandle(path));

    await Promise.all([storeA.set(keyA, 64_000), storeB.skip(keyB)]);

    const reopened = openContextSizes(openHandle(path));
    const answerA = await reopened.get(keyA);
    const answerB = await reopened.get(keyB);
    assert.deepEqual(answerA, { state: "set", tokens: 64_000 });
    assert.deepEqual(answerB, { state: "skipped" });
    assert.equal(shouldAskContextSize(null, answerA, true), false);
    assert.equal(shouldAskContextSize(null, answerB, true), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("failed replacement releases the shared lock and keeps earlier answers", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ct-context-size-")));
  const path = join(dir, "context-sizes.json");
  const keyA = { agent: "codex", model: "model-alpha" };
  const keyB = { agent: "claude", model: "model-beta" };
  let failReplace = true;

  try {
    const storeA = openContextSizes(openHandle(path));
    const failingHandle = openHandle(path, async (text) => {
      if (failReplace) {
        failReplace = false;
        throw new Error("replacement failed");
      }
      await nodeCacheFile(path).replace(text);
    });
    const storeB = openContextSizes(failingHandle);

    await storeA.set(keyA, 64_000);
    await assert.rejects(storeB.skip(keyB), /replacement failed/);

    const reopened = openContextSizes(openHandle(path));
    assert.deepEqual(await reopened.get(keyA), {
      state: "set",
      tokens: 64_000,
    });
    assert.deepEqual(await reopened.get(keyB), { state: "unasked" });

    await storeB.skip(keyB);
    assert.deepEqual(await reopened.get(keyA), {
      state: "set",
      tokens: 64_000,
    });
    assert.deepEqual(await reopened.get(keyB), { state: "skipped" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
