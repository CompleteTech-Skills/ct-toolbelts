import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { openPinStore } from "../packages/core/src/pin-store.ts";
import { previewPinScopeTransfer } from "../packages/picker/src/pin-scope-transfer-preview.ts";

const sourceProject = resolve("/workspace/source");
const destinationProject = resolve("/workspace/destination");
const unrelatedProject = resolve("/workspace/unrelated");

function memoryStore(pins) {
  let contents = JSON.stringify({ format: 1, pins });
  return openPinStore({
    async read() {
      return contents;
    },
    async replace(next) {
      contents = next;
    },
  });
}

test("transfer preview agrees with actual source and destination session listings", async () => {
  const pins = [
    { belt: "move-me", agent: "codex", project: sourceProject },
    { belt: "global", agent: "codex", project: null },
    { belt: "destination-only", agent: "codex", project: destinationProject },
    { belt: "unrelated", agent: "codex", project: unrelatedProject },
    { belt: "other-agent", agent: "pi", project: sourceProject },
  ];
  const preview = await previewPinScopeTransfer({
    pins,
    agent: "codex",
    belt: "move-me",
    sourceProject,
    destinationProject,
  });

  assert.equal(preview.sourcePinFound, true);
  assert.equal(preview.destinationPinAlreadyExists, false);
  assert.equal(preview.remainsAtSourceViaEverySession, false);
  assert.deepEqual(preview.sourceBefore, ["move-me", "global"]);
  assert.deepEqual(preview.destinationBefore, ["global", "destination-only"]);

  const actual = memoryStore(pins);
  assert.equal(
    await actual.unpin({
      belt: "move-me",
      agent: "codex",
      project: sourceProject,
    }),
    true,
  );
  await actual.pin({
    belt: "move-me",
    madeIn: "codex",
    project: destinationProject,
  });
  assert.deepEqual(
    preview.sourceAfter,
    await actual.forSession("codex", sourceProject),
  );
  assert.deepEqual(
    preview.destinationAfter,
    await actual.forSession("codex", destinationProject),
  );
  assert.deepEqual(await actual.forSession("codex", unrelatedProject), [
    "global",
    "unrelated",
  ]);
  assert.deepEqual(await actual.forSession("pi", sourceProject), [
    "other-agent",
  ]);
  assert.deepEqual(pins[0], {
    belt: "move-me",
    agent: "codex",
    project: sourceProject,
  });
});

test("every-session coverage remains at source and an existing destination is reported", async () => {
  const pins = [
    { belt: "shared", agent: "claude-code", project: null },
    { belt: "shared", agent: "claude-code", project: sourceProject },
    { belt: "shared", agent: "claude-code", project: destinationProject },
  ];
  const preview = await previewPinScopeTransfer({
    pins,
    agent: "claude-code",
    belt: "shared",
    sourceProject,
    destinationProject,
  });

  assert.equal(preview.sourcePinFound, true);
  assert.equal(preview.destinationPinAlreadyExists, true);
  assert.equal(preview.remainsAtSourceViaEverySession, true);
  assert.deepEqual(preview.sourceAfter, ["shared"]);
  assert.deepEqual(preview.destinationAfter, ["shared"]);
});

test("equivalent project spellings identify source and destination pins", async () => {
  const sourceAlias = resolve(sourceProject, "nested", "..");
  const destinationAlias = resolve(destinationProject, ".");
  const preview = await previewPinScopeTransfer({
    pins: [
      { belt: "alias", agent: "codex", project: sourceProject },
      { belt: "alias", agent: "codex", project: destinationProject },
    ],
    agent: "codex",
    belt: "alias",
    sourceProject: sourceAlias,
    destinationProject: destinationAlias,
  });

  assert.equal(preview.sourcePinFound, true);
  assert.equal(preview.destinationPinAlreadyExists, true);
  assert.deepEqual(preview.sourceAfter, []);
  assert.deepEqual(preview.destinationAfter, ["alias"]);
});

test("an already removed source pin leaves the preview unchanged", async () => {
  const pins = [{ belt: "other", agent: "codex", project: sourceProject }];
  const preview = await previewPinScopeTransfer({
    pins,
    agent: "codex",
    belt: "missing",
    sourceProject,
    destinationProject,
  });

  assert.equal(preview.sourcePinFound, false);
  assert.equal(preview.destinationPinAlreadyExists, false);
  assert.deepEqual(preview.sourceAfter, preview.sourceBefore);
  assert.deepEqual(preview.destinationAfter, preview.destinationBefore);
});
