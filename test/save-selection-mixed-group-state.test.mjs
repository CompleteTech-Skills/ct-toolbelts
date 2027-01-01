import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import {
  applySaveSelectionMixedGroupState,
  saveSelectionMixedGroupStateView,
  summarizeSaveSelectionMixedGroups,
} from "../packages/picker/src/save-selection-mixed-group-state.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const time = "2026-12-30T10:00:00.000Z";
const skill = (name, path) => ({
  kind: "skill",
  name,
  repo: "github.com/example/skills",
  path,
  commit: "a".repeat(40),
});
const tool = (server, packageName, digit) => ({
  kind: "tool",
  server,
  package: `npm:@example/${packageName}@1.0.0`,
  tools: [{ name: "lookup", fingerprint: `sha256:${digit.repeat(64)}` }],
});

function question() {
  const candidates = [
    {
      ref: { kind: "skill", id: "skill:used" },
      item: skill("used", "skills/used"),
    },
    {
      ref: { kind: "skill", id: "skill:unused" },
      item: skill("unused", "skills/unused"),
    },
    {
      ref: { kind: "tool", id: "tool:alpha:used" },
      item: tool("alpha", "alpha", "1"),
    },
    {
      ref: { kind: "tool", id: "tool:alpha:unused" },
      item: tool("alpha", "alpha", "2"),
    },
    {
      ref: { kind: "tool", id: "tool:beta:used" },
      item: tool("beta", "beta", "3"),
    },
  ];
  return buildSaveQuestion({
    candidates,
    events: [
      { type: "use", item: candidates[0].ref, time, round: 1 },
      { type: "use", item: candidates[2].ref, time, round: 1 },
      { type: "use", item: candidates[4].ref, time, round: 1 },
    ],
    job: "proposed name",
    takenNames: [],
  });
}

test("shows draft counts and unchecked used members by skill and distinct server", () => {
  const q = question();
  const state = { selected: [q.items[0].ref, q.items[3].ref, q.items[4].ref] };
  assert.deepEqual(summarizeSaveSelectionMixedGroups(q, state), {
    selectedCount: 3,
    totalCount: 5,
    groups: [
      {
        id: "skills",
        label: "Skills",
        selectedCount: 1,
        totalCount: 2,
        usedUncheckedCount: 0,
      },
      {
        id: "server:alpha",
        label: "alpha tools",
        selectedCount: 1,
        totalCount: 2,
        usedUncheckedCount: 1,
      },
      {
        id: "server:beta",
        label: "beta tools",
        selectedCount: 1,
        totalCount: 1,
        usedUncheckedCount: 0,
      },
    ],
  });
  const html = renderPage(saveSelectionMixedGroupStateView(q, state));
  assert.match(
    html,
    /alpha tools: 1 of 2 selected; 1 used member is unchecked/,
  );
  assert.match(
    html,
    /beta tools: 1 of 1 selected; 0 used members are unchecked/,
  );
  assert.match(html, /name="choice" value="save"/);
  assert.match(html, /name="choice" value="not-now"/);
  assert.match(html, /name="choice" value="never-in-project"/);
  assert.match(html, /name="name" value="proposed-name"/);
});

test("group clearing and restoring one used member recomputes the same draft and announces both counts", () => {
  const q = question();
  const initial = {
    selected: [q.items[0].ref, q.items[2].ref, q.items[4].ref],
  };
  const cleared = applySaveSelectionMixedGroupState(
    q,
    { "save-selection-group": ["server:alpha:clear"] },
    initial,
  );
  assert.ok(cleared);
  assert.equal(
    cleared.announcement,
    "alpha tools: 0 of 2 selected. 1 used member is unchecked. 2 of 5 items selected overall.",
  );
  assert.equal(cleared.state.name, undefined);
  assert.deepEqual(cleared.state.selected, [q.items[0].ref, q.items[4].ref]);

  const restored = summarizeSaveSelectionMixedGroups(q, {
    ...cleared.state,
    selected: [...cleared.state.selected, q.items[2].ref],
  });
  assert.deepEqual(
    restored.groups.find((group) => group.id === "server:alpha"),
    {
      id: "server:alpha",
      label: "alpha tools",
      selectedCount: 1,
      totalCount: 2,
      usedUncheckedCount: 0,
    },
  );
  assert.equal(restored.selectedCount, 3);
});

test("group selection preserves a submitted proposed name and reports remaining used omissions", () => {
  const q = question();
  const changed = applySaveSelectionMixedGroupState(q, {
    "save-selection-group": ["skills:select"],
    selected: ["3", "4"],
    name: ["keep-this-name"],
  });
  assert.ok(changed);
  assert.equal(changed.state.name, "keep-this-name");
  assert.equal(
    changed.announcement,
    "Skills: 2 of 2 selected. 0 used members are unchecked. 4 of 5 items selected overall.",
  );
  assert.deepEqual(changed.state.selected, [
    q.items[3].ref,
    q.items[4].ref,
    q.items[0].ref,
    q.items[1].ref,
  ]);
});
