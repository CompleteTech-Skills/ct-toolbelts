import test from "node:test";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { comparePinnedBeltScopes } from "../packages/core/src/pin-scope-comparison.ts";

const projectA = resolve("/work/project-a");
const projectB = resolve("/work/project-b");

test("compares effective scopes and preserves overlapping reasons once per belt", () => {
  const pins = [
    { belt: "both-projects", agent: "codex", project: projectA },
    { belt: "both-projects", agent: "codex", project: projectB },
    { belt: "both-global", agent: "codex", project: null },
    { belt: "both-global", agent: "codex", project: projectA },
    { belt: "both-global", agent: "codex", project: projectB },
    { belt: "only-a", agent: "codex", project: projectA },
    { belt: "only-other-agent", agent: "claude-code", project: projectA },
    {
      belt: "only-other-project",
      agent: "codex",
      project: resolve("/work/elsewhere"),
    },
  ];

  assert.deepEqual(comparePinnedBeltScopes(pins, "codex", projectA, projectB), {
    common: [
      {
        belt: "both-projects",
        leftScopes: [{ project: projectA }],
        rightScopes: [{ project: projectB }],
      },
      {
        belt: "both-global",
        leftScopes: [{ project: null }, { project: projectA }],
        rightScopes: [{ project: null }, { project: projectB }],
      },
    ],
    leftOnly: [{ belt: "only-a", scopes: [{ project: projectA }] }],
    rightOnly: [],
  });
});

test("returns empty selections for projects with no pins", () => {
  assert.deepEqual(
    comparePinnedBeltScopes(
      [
        {
          belt: "elsewhere",
          agent: "codex",
          project: resolve("/work/elsewhere"),
        },
      ],
      "codex",
      projectA,
      projectB,
    ),
    { common: [], leftOnly: [], rightOnly: [] },
  );
});

test("every-session scope is shared once, and agent names remain isolated", () => {
  const pins = [
    { belt: "shared", agent: "codex", project: null },
    { belt: "shared", agent: "claude-code", project: null },
  ];
  assert.deepEqual(comparePinnedBeltScopes(pins, "codex", projectA, projectB), {
    common: [
      {
        belt: "shared",
        leftScopes: [{ project: null }],
        rightScopes: [{ project: null }],
      },
    ],
    leftOnly: [],
    rightOnly: [],
  });
  assert.deepEqual(
    comparePinnedBeltScopes(pins, "antigravity", projectA, projectB),
    { common: [], leftOnly: [], rightOnly: [] },
  );
});

test("removing one contributing scope keeps the belt through its remaining scope", () => {
  const pins = [
    { belt: "overlap", agent: "pi", project: null },
    { belt: "overlap", agent: "pi", project: projectA },
  ];
  const afterRemoval = pins.filter((pin) => pin.project !== projectA);
  assert.deepEqual(
    comparePinnedBeltScopes(afterRemoval, "pi", projectA, projectB),
    {
      common: [
        {
          belt: "overlap",
          leftScopes: [{ project: null }],
          rightScopes: [{ project: null }],
        },
      ],
      leftOnly: [],
      rightOnly: [],
    },
  );
});
