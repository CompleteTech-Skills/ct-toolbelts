import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { createPinManagementScreen } from "../packages/picker/src/pin-management-screen.ts";

function deferred() {
  let resolvePromise;
  const promise = new Promise((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

function memoryStore(initial, firstRemovalGate = null) {
  const pins = initial.map((pin) => ({ ...pin }));
  let firstRemoval = true;
  return {
    pins,
    releaseFirstRemoval: () => firstRemovalGate?.resolve(),
    async list() {
      return pins.map((pin) => ({ ...pin }));
    },
    async pin() {
      throw new Error("pin is not used by this test");
    },
    async unpin(target) {
      if (firstRemoval && firstRemovalGate !== null) {
        firstRemoval = false;
        await firstRemovalGate.promise;
      }
      const index = pins.findIndex(
        (pin) =>
          pin.belt === target.belt &&
          pin.agent === target.agent &&
          pin.project === target.project,
      );
      if (index < 0) return false;
      pins.splice(index, 1);
      return true;
    },
    async forSession() {
      return [];
    },
  };
}

function screen(store, project) {
  return createPinManagementScreen(store, {
    belt: "review-kit",
    madeIn: "codex",
    project,
  });
}

function remove(screenToUse, pin) {
  return screenToUse.actions["pin-remove"]({
    pin: [JSON.stringify([pin.belt, pin.agent, pin.project])],
  });
}

test("interleaved removal reports an already-gone pin and refreshes the visible list", async () => {
  const project = resolve("/workspace/project-a");
  const otherProject = resolve("/workspace/project-b");
  const target = { belt: "review-kit", agent: "codex", project };
  const store = memoryStore(
    [
      target,
      { belt: "review-kit", agent: "pi", project },
      { belt: "review-kit", agent: "codex", project: otherProject },
      { belt: "review-kit", agent: "codex", project: null },
    ],
    deferred(),
  );
  const delayedScreen = screen(store, project);
  const otherScreen = screen(store, project);

  const delayedRemoval = remove(delayedScreen, target);
  await Promise.resolve();
  await Promise.resolve();
  const winningRemoval = await remove(otherScreen, target);
  assert.match(
    winningRemoval.main,
    /Unpinned review-kit — codex — this project/,
  );
  assert.match(
    winningRemoval.announcement,
    /Unpinned review-kit — codex — this project/,
  );
  store.releaseFirstRemoval();
  const staleRemoval = await delayedRemoval;

  assert.match(staleRemoval.main, /pin was already gone/i);
  assert.match(staleRemoval.announcement, /pin was already gone/i);
  assert.doesNotMatch(
    staleRemoval.main,
    /Unpinned review-kit — codex — this project/,
  );
  assert.match(staleRemoval.main, /review-kit — pi — this project/);
  assert.match(staleRemoval.main, /review-kit — codex — other project/);
  assert.match(staleRemoval.main, /review-kit — codex — every session/);
  assert.deepEqual(store.pins, [
    { belt: "review-kit", agent: "pi", project },
    { belt: "review-kit", agent: "codex", project: otherProject },
    { belt: "review-kit", agent: "codex", project: null },
  ]);
});

test("normal removal reports success and keeps the overlapping every-session pin", async () => {
  const project = resolve("/workspace/project-a");
  const target = { belt: "review-kit", agent: "codex", project };
  const everySession = { belt: "review-kit", agent: "codex", project: null };
  const store = memoryStore([target, everySession]);
  const result = await remove(screen(store, project), target);

  assert.match(result.main, /Unpinned review-kit — codex — this project/);
  assert.match(
    result.announcement,
    /Unpinned review-kit — codex — this project/,
  );
  assert.match(result.main, /review-kit — codex — every session/);
  assert.doesNotMatch(result.main, /<span>review-kit — codex — this project/);
  assert.deepEqual(store.pins, [everySession]);
});
