import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { groupPinReasons } from "../packages/picker/src/pin-reasons.ts";

const project = resolve("/workspace/app");
const unrelatedProject = resolve("/workspace/other");

test("groups overlapping applicable reasons by exact belt and agent", () => {
  const pins = [
    { belt: "same-kit", agent: "codex", project: null },
    { belt: "same-kit", agent: "codex", project },
    { belt: "same-kit-extra", agent: "codex", project },
    { belt: "same-kit", agent: "claude-code", project },
    { belt: "same-kit", agent: "codex", project: unrelatedProject },
  ];

  assert.deepEqual(groupPinReasons(pins, "codex", project), [
    {
      belt: "same-kit",
      agent: "codex",
      everySession: [{ project: null }],
      projects: [{ project }],
    },
    {
      belt: "same-kit-extra",
      agent: "codex",
      everySession: [],
      projects: [{ project }],
    },
  ]);
});

test("shows refreshed current reasons and drops scopes no longer present", () => {
  const refreshedPins = [
    { belt: "tool-kit", agent: "pi", project },
    { belt: "tool-kit", agent: "pi", project: null },
    { belt: "tool-kit", agent: "pi", project: unrelatedProject },
  ];
  const originalPins = structuredClone(refreshedPins);

  const reasons = groupPinReasons(refreshedPins, "pi", project);
  assert.deepEqual(reasons, [
    {
      belt: "tool-kit",
      agent: "pi",
      everySession: [{ project: null }],
      projects: [{ project }],
    },
  ]);
  assert.equal(
    reasons.some((group) => group.projects.length > 1),
    false,
  );
  assert.deepEqual(refreshedPins, originalPins);
});

test("returns no reasons when no pin matches the selection", () => {
  assert.deepEqual(
    groupPinReasons(
      [
        { belt: "other-agent", agent: "pi", project },
        { belt: "other-project", agent: "codex", project: unrelatedProject },
      ],
      "codex",
      project,
    ),
    [],
  );
});
