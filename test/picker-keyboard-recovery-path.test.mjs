import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { beltView } from "../packages/picker/src/belt-view.ts";
import { findKeyboardActionAmbiguities } from "../packages/picker/src/picker-keyboard-action-equivalence.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import {
  readPicks,
  searchStateFrom,
  searchView,
} from "../packages/picker/src/search-view.ts";

const rows = [
  {
    id: "org-a:lint-kit",
    kind: "skill",
    name: "Lint Kit",
    description: "Checks source formatting.",
    provider: "org-a",
    sources: ["skills.sh"],
    trust: "Trust not known",
    scores: [],
  },
  {
    id: "org-b:lint-kit",
    kind: "skill",
    name: "Lint Kit",
    description: "Checks repository rules.",
    provider: "org-b",
    sources: ["skills.sh"],
    trust: "Trust not known",
    scores: [],
  },
];

function inspect(view, step) {
  assert.deepEqual(accessibilityProblems(view), [], `${step}: accessibility`);
  assert.deepEqual(
    findKeyboardActionAmbiguities(view),
    [],
    `${step}: keyboard actions remain distinguishable in context`,
  );
  const update = renderUpdate(view);
  const controls = checkKeyboardReadingOrder(view).keyboardOrder;
  assert.ok(controls.length > 0, `${step}: keyboard focus targets exist`);
  return { update, controls };
}

function elements(nodes, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    found.push(node);
    elements(node.children, found);
  }
  return found;
}

function textOf(node) {
  return node.children
    .map((child) => (typeof child === "string" ? child : textOf(child)))
    .join("");
}

test("keyboard recovery keeps actions, focus and announcements clear across search, selection and warning changes", () => {
  const failed = searchView({
    state: "error",
    text: "lint",
    message: "skills.sh timed out.",
  });
  const failedInspection = inspect(failed, "failed search");
  assert.deepEqual(
    failedInspection.controls.map(({ label }) => label),
    ["Search", "Search"],
  );
  assert.match(
    failedInspection.update.announcement ?? "",
    /skills\.sh timed out/i,
  );

  const partial = searchView(
    searchStateFrom(
      "lint",
      rows,
      [
        {
          source: "skills.sh",
          reason: "timeout",
          message: "Request timed out.",
        },
      ],
      1,
    ),
  );
  const partialInspection = inspect(partial, "partial results");
  assert.match(partialInspection.update.main, /Search/);
  assert.match(partialInspection.update.main, /Select Lint Kit/);
  assert.match(partialInspection.update.main, /org-a/);
  assert.match(partialInspection.update.main, /org-b/);
  assert.match(
    partialInspection.update.announcement ?? "",
    /2 results, 1 skipped source/i,
  );
  const selectLabels = partialInspection.controls
    .map(({ label }) => label)
    .filter((label) => label.startsWith("Select Lint Kit"));
  assert.equal(selectLabels.length, 2);
  assert.equal(selectLabels[0], selectLabels[1]);
  const partialElements = elements(partial.body);
  const selections = partialElements.filter(
    (node) => node.tag === "input" && node.attrs.type === "checkbox",
  );
  assert.equal(selections.length, 2);
  for (const [index, selection] of selections.entries()) {
    const describedBy = String(selection.attrs["aria-describedby"]).split(" ");
    const context = describedBy
      .map((id) => partialElements.find((node) => node.attrs.id === id))
      .filter(Boolean)
      .map(textOf)
      .join(" ");
    assert.match(context, new RegExp(index === 0 ? "org-a" : "org-b"));
  }

  const repointedSkip = searchView(
    searchStateFrom(
      "lint",
      rows,
      [{ source: "SkillsMP", reason: "offline", message: "Unavailable." }],
      1,
    ),
  );
  const repointed = inspect(repointedSkip, "changed skipped source");
  assert.equal(
    partialInspection.update.announcement,
    repointed.update.announcement,
  );
  assert.match(repointed.update.main, /SkillsMP: Offline/);
  assert.doesNotMatch(repointed.update.main, /skills\.sh: Timed out/);

  const selection = readPicks({ item: [rows[1].id] }, rows);
  assert.deepEqual(selection, { ok: true, ids: ["org-b:lint-kit"] });
  const selectedState = searchView({
    state: "results",
    text: "lint",
    rows,
    skipped: [
      { source: "SkillsMP", reason: "offline", message: "Unavailable." },
    ],
    selectedIds: selection.ids,
  });
  const selected = inspect(selectedState, "selection");
  assert.match(selected.update.main, /1 selected result: 1 skill, 0 tools/i);
  assert.match(selected.update.main, /Lint Kit \(skill, org-b\)/);
  assert.match(selected.update.main, /Choose selected/);

  const score = calculateLoadScore({
    items: [{ kind: "skill", tokens: 8000, loaded: true }],
    totalContext: 10000,
  });
  const warning = describeScore(score, {
    estimate: false,
    personPresent: true,
  });
  const warningView = beltView({
    requestId: "recovery-1",
    name: "Lint Kit",
    items: [
      {
        id: rows[1].id,
        kind: "skill",
        name: "Lint Kit",
        provider: "org-b",
        trust: "Trust not known",
        tokens: 8000,
      },
    ],
    warning,
  });
  const warned = inspect(warningView, "score warning");
  assert.match(warned.update.main, /Strong warning/i);
  assert.match(warned.update.announcement ?? "", /Strong warning/);

  const changedWarning = beltView({
    requestId: "recovery-1",
    name: "Lint Kit",
    items: [
      {
        id: rows[1].id,
        kind: "skill",
        name: "Lint Kit",
        provider: "org-b",
        trust: "Trust not known",
        tokens: 8000,
      },
    ],
    warning: describeScore(
      calculateLoadScore({
        items: [{ kind: "skill", tokens: 100, loaded: true }],
        totalContext: 10000,
      }),
      { estimate: false, personPresent: true },
    ),
  });
  const changed = inspect(changedWarning, "changed warning");
  assert.match(warned.update.main, /Lint Kit/);
  assert.match(changed.update.main, /Lint Kit/);
  assert.notEqual(warned.update.announcement, changed.update.announcement);
  assert.match(changed.update.announcement ?? "", /Good/);

  const empty = searchView({ state: "empty" });
  const returned = inspect(empty, "return to empty search");
  assert.match(returned.update.main, /Enter a search term/);
  assert.equal(returned.update.announcement, null);
});
