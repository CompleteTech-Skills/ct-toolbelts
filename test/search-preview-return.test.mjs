import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  returnToSearchResults,
  startSearchPreviewReturn,
  updateSearchPreviewReturn,
} from "../packages/picker/src/search-preview-return.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

function snapshot(text, rows, skipped = []) {
  return {
    text,
    rows,
    skipped,
    state: {
      state: "results",
      text,
      rows,
      skipped,
    },
  };
}

const skill = {
  id: "skill-1",
  kind: "skill",
  name: "Lint helper",
  provider: "Example",
  sources: ["skills.sh"],
  trust: "Trust not known",
  scores: [],
};
const tool = {
  ...skill,
  id: "tool-1",
  kind: "tool",
  name: "JSON formatter",
};
const belt = {
  ...skill,
  id: "belt-1",
  kind: "belt",
  name: "Web belt",
};

test("individual skill and tool picks return checked after preview and cancel", () => {
  const current = snapshot("lint", [skill, tool, belt]);
  let saved = startSearchPreviewReturn(current);
  saved = updateSearchPreviewReturn(saved, current, {
    action: ["pick-items"],
    item: [skill.id, tool.id],
  });

  // A separate View belt action does not replace the item picks.
  saved = updateSearchPreviewReturn(saved, current, {
    action: ["view-belt"],
    belt: [belt.id],
  });
  const returned = returnToSearchResults(current, saved);
  assert.deepEqual(returned.selectedIds, [skill.id, tool.id]);
  const html = renderNodes(searchView(returned).body);
  assert.match(html, new RegExp(`value="${skill.id}"[^>]* checked`));
  assert.match(html, new RegExp(`value="${tool.id}"[^>]* checked`));
  assert.doesNotMatch(html, new RegExp(`value="${belt.id}"[^>]* checked`));

  // Cancellation returns to the same saved picker state.
  assert.deepEqual(returnToSearchResults(current, saved).selectedIds, [
    skill.id,
    tool.id,
  ]);
});

test("repeated preview keeps current partial picks and permits deselection", () => {
  const partial = [
    { source: "skillsmp", reason: "limit-reached", message: "Try later." },
  ];
  const current = snapshot("lint", [skill, tool], partial);
  let saved = updateSearchPreviewReturn(
    startSearchPreviewReturn(current),
    current,
    { action: ["pick-items"], item: [skill.id, tool.id] },
  );
  saved = updateSearchPreviewReturn(saved, current, {
    action: ["pick-items"],
    item: [tool.id],
  });
  saved = updateSearchPreviewReturn(saved, current, {
    action: ["pick-items"],
    item: [tool.id],
  });

  const returned = returnToSearchResults(current, saved);
  assert.deepEqual(returned.selectedIds, [tool.id]);
  assert.deepEqual(returned.skipped, partial);
  const html = renderNodes(searchView(returned).body);
  assert.match(html, /Partial results/);
  assert.match(html, /skillsmp: Rate limit reached/);
  assert.doesNotMatch(html, new RegExp(`value="${skill.id}"[^>]* checked`));
  assert.match(html, new RegExp(`value="${tool.id}"[^>]* checked`));
});

test("submitting no item field clears every saved pick", () => {
  const current = snapshot("lint", [skill, tool]);
  const saved = updateSearchPreviewReturn(
    startSearchPreviewReturn(current),
    current,
    { action: ["pick-items"], item: [skill.id, tool.id] },
  );

  const cleared = updateSearchPreviewReturn(saved, current, {
    action: ["pick-items"],
  });

  assert.deepEqual(returnToSearchResults(current, cleared).selectedIds, []);
});

test("return drops changed result identities and clears picks for a new query", () => {
  const original = snapshot("lint", [skill, tool]);
  let saved = updateSearchPreviewReturn(
    startSearchPreviewReturn(original),
    original,
    { action: ["pick-items"], item: [skill.id, tool.id] },
  );

  const changed = snapshot("lint", [{ ...skill, name: "Replaced identity" }]);
  assert.deepEqual(returnToSearchResults(changed, saved).selectedIds, []);

  const differentQuery = snapshot("formatter", [skill, tool]);
  saved = updateSearchPreviewReturn(saved, differentQuery, {
    action: ["view-belt"],
    belt: [belt.id],
  });
  assert.deepEqual(
    returnToSearchResults(differentQuery, saved).selectedIds,
    [],
  );
});
