import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import {
  applySaveSelectionKeyboardGroup,
  SAVE_SELECTION_GROUP_FIELD,
  saveSelectionKeyboardGroupsView,
} from "../packages/picker/src/save-selection-keyboard-groups.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { submitSaveQuestion } from "../packages/picker/src/save-belt-screen.ts";

const time = "2026-12-30T10:00:00.000Z";
const skill = (name, path) => ({
  kind: "skill",
  name,
  repo: "github.com/example/skills",
  path,
  commit: "a".repeat(40),
});
const tool = (server, packageName, name, digit) => ({
  kind: "tool",
  server,
  package: `npm:@example/${packageName}@1.0.0`,
  tools: [{ name, fingerprint: `sha256:${digit.repeat(64)}` }],
});

function question() {
  const candidates = [
    {
      ref: { kind: "skill", id: "skill:used" },
      item: skill("used-skill", "skills/used"),
    },
    {
      ref: { kind: "skill", id: "skill:manual" },
      item: skill("manual-skill", "skills/manual"),
    },
    {
      ref: { kind: "tool", id: "tool:alpha:one" },
      item: tool("alpha", "alpha-tools", "lookup", "1"),
    },
    {
      ref: { kind: "tool", id: "tool:alpha:two" },
      item: tool("alpha", "alpha-tools", "alpha_extra", "2"),
    },
    {
      ref: { kind: "tool", id: "tool:beta:one" },
      item: tool("beta", "beta-tools", "lookup", "3"),
    },
  ];
  return buildSaveQuestion({
    candidates,
    events: [
      { type: "use", item: candidates[0].ref, time, round: 1 },
      { type: "use", item: candidates[2].ref, time, round: 1 },
    ],
    job: "group selection",
    takenNames: [],
  });
}

function groupChange(q, id, mode, state) {
  return applySaveSelectionKeyboardGroup(
    q,
    { [SAVE_SELECTION_GROUP_FIELD]: [`${id}:${mode}`] },
    state,
  );
}

test("renders keyboard group controls and announces group counts", () => {
  const q = question();
  const html = renderPage(saveSelectionKeyboardGroupsView(q));
  assert.match(html, /Select all skills/);
  assert.match(html, /Clear alpha tools/);
  assert.match(html, /Clear beta tools/);
  assert.match(html, /name="selected" value="0" checked/);
  assert.match(html, /name="selected" value="2" checked/);
  assert.match(html, /name="selected" value="1"/);
  assert.match(html, /name="selected" value="3"/);
  const firstSubmit = html.match(/<button\b[^>]*type="submit"[^>]*>/)?.[0];
  assert.equal(
    firstSubmit,
    '<button type="submit" name="choice" value="save">',
  );

  const result = groupChange(q, "server:alpha", "select", {
    selected: [q.items[1].ref, q.items[4].ref],
  });
  assert.ok(result);
  assert.equal(result.selectedCount, 2);
  assert.equal(result.totalCount, 2);
  assert.equal(
    result.announcement,
    "alpha tools: 2 of 2 selected. 4 of 5 items selected overall.",
  );
  assert.deepEqual(result.state.selected, [
    q.items[1].ref,
    q.items[4].ref,
    q.items[2].ref,
    q.items[3].ref,
  ]);
});

test("applies group changes to submitted checkbox and name values", () => {
  const q = question();
  const result = applySaveSelectionKeyboardGroup(q, {
    [SAVE_SELECTION_GROUP_FIELD]: ["server:alpha:select"],
    selected: ["1", "4", "invalid", "99"],
    name: ["my-name"],
  });
  assert.ok(result);
  assert.deepEqual(result.state.selected, [
    q.items[1].ref,
    q.items[4].ref,
    q.items[2].ref,
    q.items[3].ref,
  ]);
  assert.equal(result.state.name, "my-name");

  const omitted = applySaveSelectionKeyboardGroup(
    q,
    {
      [SAVE_SELECTION_GROUP_FIELD]: ["server:alpha:select"],
      name: ["renamed"],
    },
    { selected: [q.items[0].ref, q.items[4].ref], name: "old-name" },
  );
  assert.ok(omitted);
  assert.deepEqual(omitted.state.selected, [q.items[2].ref, q.items[3].ref]);
  assert.equal(omitted.state.name, "renamed");
});

test("clears and restores one server without changing manual choices on other groups", () => {
  const q = question();
  const edited = {
    selected: [q.items[0].ref, q.items[1].ref, q.items[2].ref, q.items[4].ref],
  };
  const cleared = groupChange(q, "server:alpha", "clear", edited);
  assert.ok(cleared);
  assert.deepEqual(cleared.state.selected, [
    q.items[0].ref,
    q.items[1].ref,
    q.items[4].ref,
  ]);
  assert.equal(
    cleared.announcement,
    "alpha tools: 0 of 2 selected. 3 of 5 items selected overall.",
  );

  const restored = groupChange(q, "server:alpha", "select", cleared.state);
  assert.ok(restored);
  assert.deepEqual(
    new Set(restored.state.selected.map((ref) => `${ref.kind}:${ref.id}`)),
    new Set([
      "skill:skill:used",
      "skill:skill:manual",
      "tool:tool:beta:one",
      "tool:tool:alpha:one",
      "tool:tool:alpha:two",
    ]),
  );
  assert.equal(restored.state.name, undefined);
});

test("supports empty selection, rejects unknown group requests, and cancellation never writes", async () => {
  const q = question();
  let state = {};
  for (const id of ["skills", "server:alpha", "server:beta"]) {
    const result = groupChange(q, id, "clear", state);
    assert.ok(result);
    state = result.state;
  }
  assert.deepEqual(state.selected, []);
  assert.equal(groupChange(q, "server:missing", "clear", state), null);
  assert.equal(
    groupChange(q, "server:alpha", "select", { selected: [q.items[4].ref] })
      ?.state.selected.length,
    3,
  );

  let writes = 0;
  const cancelled = await submitSaveQuestion(
    q,
    { action: ["save-question-answer"], choice: ["not-now"], selected: [] },
    async () => {
      writes++;
      throw new Error("cancel must not write");
    },
  );
  assert.equal(cancelled.result.status, "not-saved");
  assert.equal(writes, 0);
});
