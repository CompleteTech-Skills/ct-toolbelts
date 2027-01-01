import test from "node:test";
import assert from "node:assert/strict";
import { join, resolve, sep } from "node:path";
import { previewPinScopeTransfer } from "../packages/picker/src/pin-scope-transfer-preview.ts";

const projectA = resolve("/workspace/alpha");
const projectB = resolve("/workspace/beta");
const projectASourceSpelling = join(projectA, "nested", "..");
const projectADestSpelling = `${projectA}${sep}.`;

test("equivalent project spellings preserve middle pin order after caller mutation", async () => {
  const pins = [
    { belt: "first", agent: "codex", project: projectA },
    { belt: "middle", agent: "codex", project: projectA },
    { belt: "last", agent: "codex", project: projectA },
  ];
  const request = {
    pins,
    agent: "codex",
    belt: "middle",
    sourceProject: projectASourceSpelling,
    destinationProject: projectADestSpelling,
  };

  assert.notEqual(request.sourceProject, request.destinationProject);

  const pending = previewPinScopeTransfer(request);
  request.agent = "pi";
  request.belt = "mutated";
  request.sourceProject = projectB;
  request.destinationProject = projectB;
  request.pins[1].belt = "changed-in-place";
  request.pins.push({ belt: "added-later", agent: "codex", project: projectA });

  const preview = await pending;

  assert.equal(preview.sourcePinFound, true);
  assert.equal(preview.destinationPinAlreadyExists, true);
  assert.equal(preview.remainsAtSourceViaEverySession, false);
  assert.deepEqual(preview.sourceBefore, ["first", "middle", "last"]);
  assert.deepEqual(preview.destinationBefore, ["first", "middle", "last"]);
  assert.deepEqual(preview.sourceAfter, ["first", "middle", "last"]);
  assert.deepEqual(preview.destinationAfter, ["first", "middle", "last"]);
});

test("equivalent project preview ignores pins belonging to another agent", async () => {
  const pins = [
    { belt: "first", agent: "codex", project: projectA },
    { belt: "middle", agent: "pi", project: projectA },
    { belt: "last", agent: "codex", project: projectA },
  ];
  const preview = await previewPinScopeTransfer({
    pins,
    agent: "codex",
    belt: "middle",
    sourceProject: projectASourceSpelling,
    destinationProject: projectADestSpelling,
  });

  assert.equal(preview.sourcePinFound, false);
  assert.equal(preview.destinationPinAlreadyExists, false);
  assert.equal(preview.remainsAtSourceViaEverySession, false);
  assert.deepEqual(preview.sourceBefore, ["first", "last"]);
  assert.deepEqual(preview.destinationBefore, ["first", "last"]);
  assert.deepEqual(preview.sourceAfter, ["first", "last"]);
  assert.deepEqual(preview.destinationAfter, ["first", "last"]);
});

test("equivalent project preview leaves lists unchanged when the pin is missing", async () => {
  const pins = [
    { belt: "first", agent: "codex", project: projectA },
    { belt: "last", agent: "codex", project: projectA },
  ];
  const preview = await previewPinScopeTransfer({
    pins,
    agent: "codex",
    belt: "missing",
    sourceProject: projectASourceSpelling,
    destinationProject: projectADestSpelling,
  });

  assert.equal(preview.sourcePinFound, false);
  assert.equal(preview.destinationPinAlreadyExists, false);
  assert.equal(preview.remainsAtSourceViaEverySession, false);
  assert.deepEqual(preview.sourceBefore, ["first", "last"]);
  assert.deepEqual(preview.destinationBefore, ["first", "last"]);
  assert.deepEqual(preview.sourceAfter, ["first", "last"]);
  assert.deepEqual(preview.destinationAfter, ["first", "last"]);
});

test("equivalent project preview preserves order and reports every-session overlap", async () => {
  const pins = [
    { belt: "first", agent: "claude-code", project: projectA },
    { belt: "shared", agent: "claude-code", project: projectA },
    { belt: "last", agent: "claude-code", project: projectA },
    { belt: "shared", agent: "claude-code", project: null },
  ];
  const preview = await previewPinScopeTransfer({
    pins,
    agent: "claude-code",
    belt: "shared",
    sourceProject: projectASourceSpelling,
    destinationProject: projectADestSpelling,
  });

  assert.equal(preview.sourcePinFound, true);
  assert.equal(preview.destinationPinAlreadyExists, true);
  assert.equal(preview.remainsAtSourceViaEverySession, true);
  assert.deepEqual(preview.sourceBefore, ["first", "shared", "last"]);
  assert.deepEqual(preview.destinationBefore, ["first", "shared", "last"]);
  assert.deepEqual(preview.sourceAfter, ["first", "shared", "last"]);
  assert.deepEqual(preview.destinationAfter, ["first", "shared", "last"]);
});

test("real move to a different project removes from source and appends to destination", async () => {
  const pins = [
    { belt: "first", agent: "codex", project: projectA },
    { belt: "move-me", agent: "codex", project: projectA },
    { belt: "last", agent: "codex", project: projectA },
    { belt: "dest-first", agent: "codex", project: projectB },
    { belt: "other-agent", agent: "pi", project: projectA },
  ];
  const request = {
    pins,
    agent: "codex",
    belt: "move-me",
    sourceProject: projectASourceSpelling,
    destinationProject: join(projectB, "sub", ".."),
  };

  const pending = previewPinScopeTransfer(request);
  request.belt = "mutated";
  request.agent = "pi";
  request.sourceProject = projectB;
  request.destinationProject = projectA;

  const preview = await pending;

  assert.equal(preview.sourcePinFound, true);
  assert.equal(preview.destinationPinAlreadyExists, false);
  assert.equal(preview.remainsAtSourceViaEverySession, false);
  assert.deepEqual(preview.sourceBefore, ["first", "move-me", "last"]);
  assert.deepEqual(preview.destinationBefore, ["dest-first"]);
  assert.deepEqual(preview.sourceAfter, ["first", "last"]);
  assert.deepEqual(preview.destinationAfter, ["dest-first", "move-me"]);
});
