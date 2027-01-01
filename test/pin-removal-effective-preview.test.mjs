import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { previewPinRemovalEffective } from "../packages/picker/src/pin-removal-effective-preview.ts";

const projectA = resolve("/workspace/project-a");
const projectB = resolve("/workspace/project-b");
const contexts = [
  { agent: "codex", project: projectA },
  { agent: "codex", project: projectB },
  { agent: "pi", project: projectA },
];

test("shows a twice-covered belt staying in one project and globally in another", () => {
  const pins = [
    { belt: "shared", agent: "codex", project: null },
    { belt: "shared", agent: "codex", project: projectA },
  ];
  const before = structuredClone(pins);

  const preview = previewPinRemovalEffective({
    pins,
    removing: pins[1],
    contexts,
  });

  assert.deepEqual(pins, before);
  assert.deepEqual(preview.remainingPins, [pins[0]]);
  assert.deepEqual(preview.contexts, [
    {
      agent: "codex",
      project: projectA,
      currentBelts: ["shared"],
      nextSessionBelts: ["shared"],
      noLongerStarts: [],
    },
    {
      agent: "codex",
      project: projectB,
      currentBelts: ["shared"],
      nextSessionBelts: ["shared"],
      noLongerStarts: [],
    },
    {
      agent: "pi",
      project: projectA,
      currentBelts: [],
      nextSessionBelts: [],
      noLongerStarts: [],
    },
  ]);
  assert.deepEqual(preview.unaffectedAgentPins, []);
});

test("shows a project-only belt no longer starting in that project and leaves another agent visible", () => {
  const pins = [
    { belt: "local", agent: "codex", project: projectA },
    { belt: "pi-global", agent: "pi", project: null },
  ];
  const preview = previewPinRemovalEffective({
    pins,
    removing: pins[0],
    contexts,
  });

  assert.deepEqual(preview.contexts[0], {
    agent: "codex",
    project: projectA,
    currentBelts: ["local"],
    nextSessionBelts: [],
    noLongerStarts: ["local"],
  });
  assert.deepEqual(preview.contexts[1], {
    agent: "codex",
    project: projectB,
    currentBelts: [],
    nextSessionBelts: [],
    noLongerStarts: [],
  });
  assert.deepEqual(preview.contexts[2].nextSessionBelts, ["pi-global"]);
  assert.deepEqual(preview.unaffectedAgentPins, [pins[1]]);
  assert.deepEqual(preview.remainingPins, [pins[1]]);
});

test("equivalent normalized project paths identify the row to remove", () => {
  const pins = [
    { belt: "global", agent: "codex", project: null },
    { belt: "local", agent: "codex", project: projectA },
  ];
  const preview = previewPinRemovalEffective({
    pins,
    removing: {
      belt: "local",
      agent: "codex",
      project: resolve(projectA, "."),
    },
    contexts: [{ agent: "codex", project: projectA }],
  });

  assert.deepEqual(preview.remainingPins, [pins[0]]);
  assert.deepEqual(preview.contexts[0].noLongerStarts, ["local"]);
  assert.deepEqual(preview.contexts[0].nextSessionBelts, ["global"]);
});

test("an already removed row is a no-op", () => {
  const pins = [{ belt: "global", agent: "codex", project: null }];
  const preview = previewPinRemovalEffective({
    pins,
    removing: { belt: "gone", agent: "codex", project: projectA },
    contexts: [{ agent: "codex", project: projectA }],
  });

  assert.deepEqual(preview.remainingPins, pins);
  assert.deepEqual(preview.contexts[0].currentBelts, ["global"]);
  assert.deepEqual(preview.contexts[0].nextSessionBelts, ["global"]);
  assert.deepEqual(preview.contexts[0].noLongerStarts, []);
});
