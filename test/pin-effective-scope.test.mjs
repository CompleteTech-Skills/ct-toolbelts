import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { previewPinEffectiveScope } from "../packages/picker/src/pin-effective-scope.ts";

const project = resolve("/workspace/app");
const otherProject = resolve("/workspace/other");

test("preview shows duplicate coverage once and reports the surviving every-session scope", async () => {
  const pins = [
    { belt: "shared", agent: "codex", project: null },
    { belt: "shared", agent: "codex", project },
    { belt: "other", agent: "codex", project },
  ];

  const preview = await previewPinEffectiveScope({
    pins,
    agent: "codex",
    project,
    removing: pins[1],
  });

  assert.deepEqual(preview.currentBelts, ["shared", "other"]);
  assert.deepEqual(preview.nextSessionBelts, ["shared", "other"]);
  assert.deepEqual(preview.belts, [
    {
      belt: "shared",
      remainsPinned: true,
      remainingScopes: [{ kind: "every-session", project: null }],
    },
    {
      belt: "other",
      remainsPinned: true,
      remainingScopes: [{ kind: "project", project }],
    },
  ]);
});

test("unrelated projects do not cover the supplied project", async () => {
  const preview = await previewPinEffectiveScope({
    pins: [{ belt: "elsewhere", agent: "codex", project: otherProject }],
    agent: "codex",
    project,
    removing: { belt: "missing", agent: "codex", project },
  });

  assert.deepEqual(preview.currentBelts, []);
  assert.deepEqual(preview.nextSessionBelts, []);
  assert.deepEqual(preview.belts, []);
});

test("different-agent pins are listed separately and do not affect this session", async () => {
  const pins = [
    { belt: "codex-belt", agent: "codex", project },
    { belt: "pi-belt", agent: "pi", project: null },
  ];

  const preview = await previewPinEffectiveScope({
    pins,
    agent: "codex",
    project,
    removing: pins[0],
  });

  assert.deepEqual(preview.currentBelts, ["codex-belt"]);
  assert.deepEqual(preview.nextSessionBelts, []);
  assert.deepEqual(preview.unaffectedAgents, [pins[1]]);
  assert.deepEqual(preview.belts, [
    { belt: "codex-belt", remainsPinned: false, remainingScopes: [] },
  ]);
});

test("removing another agent's pin excludes it from unaffected agents", async () => {
  const pins = [
    { belt: "codex-belt", agent: "codex", project },
    { belt: "pi-belt", agent: "pi", project: null },
  ];

  const preview = await previewPinEffectiveScope({
    pins,
    agent: "codex",
    project,
    removing: pins[1],
  });

  assert.deepEqual(preview.unaffectedAgents, []);
});

test("a project scope survives removal of the broader every-session scope", async () => {
  const pins = [
    { belt: "kit", agent: "codex", project: null },
    { belt: "kit", agent: "codex", project },
  ];

  const preview = await previewPinEffectiveScope({
    pins,
    agent: "codex",
    project,
    removing: pins[0],
  });

  assert.deepEqual(preview.currentBelts, ["kit"]);
  assert.deepEqual(preview.nextSessionBelts, ["kit"]);
  assert.deepEqual(preview.belts, [
    {
      belt: "kit",
      remainsPinned: true,
      remainingScopes: [{ kind: "project", project }],
    },
  ]);
});

test("removing the final applicable scope reports that the belt will not apply", async () => {
  const pin = { belt: "last", agent: "codex", project };
  const preview = await previewPinEffectiveScope({
    pins: [pin],
    agent: "codex",
    project,
    removing: pin,
  });

  assert.deepEqual(preview.currentBelts, ["last"]);
  assert.deepEqual(preview.nextSessionBelts, []);
  assert.deepEqual(preview.belts, [
    { belt: "last", remainsPinned: false, remainingScopes: [] },
  ]);
});
