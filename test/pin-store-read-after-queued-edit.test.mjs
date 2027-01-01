import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { openPinStore } from "../packages/core/src/pin-store.ts";

const PROJECT = resolve("/synthetic/project");
const OTHER_PROJECT = resolve("/synthetic/other-project");

function deferred() {
  let resolvePromise;
  const promise = new Promise((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

function memoryFile(initial = []) {
  let content = JSON.stringify({ format: 1, pins: initial });
  let replaceHook;
  const file = {
    async read() {
      return content;
    },
    async replace(next) {
      const hook = replaceHook;
      replaceHook = undefined;
      if (hook) await hook(next);
      content = next;
    },
  };
  return {
    file,
    readRaw: () => content,
    pauseNextReplace() {
      const entered = deferred();
      const release = deferred();
      replaceHook = async () => {
        entered.resolve();
        await release.promise;
      };
      return { entered: entered.promise, release: release.resolve };
    },
    failNextReplace(error) {
      replaceHook = async () => {
        throw error;
      };
    },
  };
}

function pin(belt, project = PROJECT, alsoIn = []) {
  return { belt, project, madeIn: "codex", alsoIn };
}

test("reads wait for edits already queued on their handle, but not later edits", async () => {
  const backing = memoryFile();
  const store = openPinStore(backing.file);
  const firstWrite = backing.pauseNextReplace();
  const firstEdit = store.pin(pin("first"));
  await firstWrite.entered;

  const read = store.list();
  const sessionRead = store.forSession("codex", PROJECT);
  const secondEdit = store.pin(pin("later"));
  firstWrite.release();

  assert.deepEqual(await firstEdit, [
    { belt: "first", agent: "codex", project: PROJECT },
  ]);
  assert.deepEqual(await read, [
    { belt: "first", agent: "codex", project: PROJECT },
  ]);
  assert.deepEqual(await sessionRead, ["first"]);
  await secondEdit;
  assert.deepEqual(
    (await store.list()).map(({ belt }) => belt),
    ["first", "later"],
  );
});

test("a read after a failed replacement observes the previous complete state", async () => {
  const backing = memoryFile([
    { belt: "existing", agent: "codex", project: PROJECT },
  ]);
  const store = openPinStore(backing.file);
  backing.failNextReplace(new Error("replace failed"));
  const edit = store.pin(pin("rejected"));
  const read = store.list();
  await assert.rejects(edit, /replace failed/);
  assert.deepEqual(await read, [
    { belt: "existing", agent: "codex", project: PROJECT },
  ]);
});

test("unpin then repin reads preserve queued order across project and every-session pins", async () => {
  const backing = memoryFile([
    { belt: "shared", agent: "codex", project: PROJECT },
    { belt: "shared", agent: "codex", project: null },
    { belt: "other", agent: "codex", project: OTHER_PROJECT },
  ]);
  const store = openPinStore(backing.file);
  const unpin = store.unpin({
    belt: "shared",
    agent: "codex",
    project: PROJECT,
  });
  const afterUnpin = store.list();
  const repin = store.pin(pin("shared", PROJECT, ["pi"]));
  const afterRepin = store.list();

  assert.equal(await unpin, true);
  assert.deepEqual(await afterUnpin, [
    { belt: "shared", agent: "codex", project: null },
    { belt: "other", agent: "codex", project: OTHER_PROJECT },
  ]);
  await repin;
  assert.deepEqual(await afterRepin, [
    { belt: "shared", agent: "codex", project: null },
    { belt: "other", agent: "codex", project: OTHER_PROJECT },
    { belt: "shared", agent: "codex", project: PROJECT },
    { belt: "shared", agent: "pi", project: PROJECT },
  ]);
});

test("another handle can read the old complete state during replacement", async () => {
  const backing = memoryFile([
    { belt: "existing", agent: "codex", project: PROJECT },
  ]);
  const writer = openPinStore(backing.file);
  const independentReader = openPinStore(backing.file);
  const replacement = backing.pauseNextReplace();
  const edit = writer.pin(pin("new"));
  await replacement.entered;

  assert.deepEqual(await independentReader.list(), [
    { belt: "existing", agent: "codex", project: PROJECT },
  ]);
  replacement.release();
  await edit;
});
