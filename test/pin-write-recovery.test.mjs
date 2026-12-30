import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import { openPinStore } from "../packages/core/src/pin-store.ts";

function failingCacheFile(initial) {
  let content = initial;
  let replacements = 0;
  let failAt = null;
  const proposed = [];
  return {
    get content() {
      return content;
    },
    get proposed() {
      return proposed;
    },
    failNextReplace() {
      failAt = replacements + 1;
    },
    async read() {
      return content;
    },
    async replace(value) {
      replacements += 1;
      proposed.push(value);
      if (replacements === failAt) {
        failAt = null;
        throw new Error("synthetic replace failure before publication");
      }
      content = value;
    },
  };
}

test("pin and exact-line removal recover after a failed storage replacement", async () => {
  const project = resolve(tmpdir(), "pin-write-recovery-project");
  const otherProject = resolve(tmpdir(), "pin-write-recovery-other-project");
  const initial = JSON.stringify({
    format: 1,
    pins: [{ belt: "existing", agent: "pi", project: otherProject }],
  });
  const file = failingCacheFile(initial);
  const store = openPinStore(file);
  const expectedInitial = [
    { belt: "existing", agent: "pi", project: otherProject },
  ];

  file.failNextReplace();
  const failedPin = store.pin({
    belt: "shared-belt",
    project,
    madeIn: "claude-code",
    alsoIn: ["codex", "antigravity"],
  });
  const independentPin = store.pin({
    belt: "independent-belt",
    project,
    madeIn: "pi",
  });
  await assert.rejects(failedPin, /synthetic replace failure/);
  assert.deepEqual(await independentPin, [
    { belt: "independent-belt", agent: "pi", project },
  ]);

  assert.deepEqual(JSON.parse(file.proposed[0]), {
    format: 1,
    pins: [
      ...expectedInitial,
      { belt: "shared-belt", agent: "claude-code", project },
      { belt: "shared-belt", agent: "codex", project },
      { belt: "shared-belt", agent: "antigravity", project },
    ],
  });
  assert.deepEqual(JSON.parse(file.proposed[1]), {
    format: 1,
    pins: [
      ...expectedInitial,
      { belt: "independent-belt", agent: "pi", project },
    ],
  });
  assert.deepEqual(await openPinStore(file).list(), [
    ...expectedInitial,
    { belt: "independent-belt", agent: "pi", project },
  ]);

  const created = await store.pin({
    belt: "shared-belt",
    project,
    madeIn: "claude-code",
    alsoIn: ["codex", "antigravity"],
  });
  assert.deepEqual(created, [
    { belt: "shared-belt", agent: "claude-code", project },
    { belt: "shared-belt", agent: "codex", project },
    { belt: "shared-belt", agent: "antigravity", project },
  ]);
  const afterPin = openPinStore(file);
  assert.deepEqual(await afterPin.list(), [
    ...expectedInitial,
    { belt: "independent-belt", agent: "pi", project },
    ...created,
  ]);
  for (const agent of ["claude-code", "codex", "antigravity"]) {
    assert.deepEqual(await afterPin.forSession(agent, project), [
      "shared-belt",
    ]);
  }
  assert.deepEqual(await afterPin.forSession("pi", project), [
    "independent-belt",
  ]);

  const exactLine = { belt: "shared-belt", agent: "codex", project };
  file.failNextReplace();
  const failedRemoval = store.unpin(exactLine);
  const queuedIndependentPin = store.pin({
    belt: "after-removal-failure",
    project,
    madeIn: "pi",
  });
  await assert.rejects(failedRemoval, /synthetic replace failure/);
  assert.deepEqual(await queuedIndependentPin, [
    { belt: "after-removal-failure", agent: "pi", project },
  ]);

  const afterRemovalFailure = openPinStore(file);
  assert.deepEqual(
    await afterRemovalFailure.forSession("claude-code", project),
    ["shared-belt"],
  );
  assert.deepEqual(await afterRemovalFailure.forSession("codex", project), [
    "shared-belt",
  ]);
  assert.deepEqual(
    await afterRemovalFailure.forSession("antigravity", project),
    ["shared-belt"],
  );
  assert.deepEqual(await afterRemovalFailure.forSession("pi", project), [
    "independent-belt",
    "after-removal-failure",
  ]);

  assert.equal(await store.unpin(exactLine), true);
  assert.equal(await store.unpin(exactLine), false);
  const finalStore = openPinStore(file);
  assert.deepEqual(await finalStore.list(), [
    ...expectedInitial,
    { belt: "independent-belt", agent: "pi", project },
    ...created.filter((pin) => pin.agent !== "codex"),
    { belt: "after-removal-failure", agent: "pi", project },
  ]);
  assert.deepEqual(await finalStore.forSession("codex", project), []);
  assert.deepEqual(await finalStore.forSession("claude-code", project), [
    "shared-belt",
  ]);
  assert.deepEqual(await finalStore.forSession("antigravity", project), [
    "shared-belt",
  ]);
  assert.deepEqual(await finalStore.forSession("pi", project), [
    "independent-belt",
    "after-removal-failure",
  ]);

  const proposals = file.proposed.map((value) => JSON.parse(value));
  assert.equal(proposals.length, 6);
  assert.deepEqual(proposals[2].pins.slice(-3), created);
  assert.deepEqual(proposals[3].pins.slice(-2), [
    { belt: "shared-belt", agent: "claude-code", project },
    { belt: "shared-belt", agent: "antigravity", project },
  ]);
  assert.deepEqual(proposals[4].pins.slice(-2), [
    { belt: "shared-belt", agent: "antigravity", project },
    { belt: "after-removal-failure", agent: "pi", project },
  ]);
  assert.deepEqual(proposals[5].pins.slice(-2), [
    { belt: "shared-belt", agent: "antigravity", project },
    { belt: "after-removal-failure", agent: "pi", project },
  ]);
});
