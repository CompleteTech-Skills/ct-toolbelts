import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { searchView } from "../packages/picker/src/search-view.ts";
import { el } from "../packages/picker/src/picker-view.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { createWarningConfirmationReview } from "../packages/picker/src/warning-confirmation-review.ts";

const view = (...body) => ({ title: "Picker", body, announcement: null });
const headingProblems = (candidate) =>
  accessibilityProblems(candidate).filter(({ rule }) => rule === "heading");

test("headings at multiple levels need readable names", () => {
  assert.deepEqual(
    headingProblems(
      view(
        el("h2", {}, "Overview"),
        el("h3", {}, el("strong", {}, "Details")),
        el("h3", {}, el("span", {}, el("em", {}))),
        el("h4", {}, "   ", el("span", {}, "\t")),
        el("h2", {}, "12 results"),
      ),
    ).map(({ message }) => message),
    [
      "View heading h3 needs a readable name.",
      "View heading h4 needs a readable name.",
    ],
  );
});

test("headings accept explicit labels and references to readable view text", () => {
  assert.deepEqual(
    headingProblems(
      view(
        el("p", { id: "heading-copy" }, el("em", {}, "Referenced section")),
        el("h2", { "aria-label": "Explicit section" }, "  "),
        el("h3", { "aria-labelledby": "heading-copy" }, el("span", {})),
      ),
    ),
    [],
  );
});

test("empty referenced labels remain unnamed and missing references name their ids", () => {
  const problems = accessibilityProblems(
    view(
      el("p", { id: "blank" }, el("em", {}, " \n ")),
      el("h2", { "aria-labelledby": "blank missing-label" }),
    ),
  );
  assert.deepEqual(
    problems.map(({ rule, message }) => [rule, message]),
    [
      ["heading", "View heading h2 needs a readable name."],
      ["reference", 'aria-labelledby refers to missing id "missing-label".'],
    ],
  );
});

test("real search results and empty result sections have named headings", () => {
  const results = searchView({
    state: "results",
    text: "tools",
    rows: [
      {
        id: "item-1",
        kind: "skill",
        name: "A useful skill",
        provider: null,
        sources: ["local"],
        trust: "unknown",
        scores: [],
      },
    ],
    skipped: [{ source: "remote", reason: "offline" }],
  });
  const empty = searchView({
    state: "results",
    text: "not found",
    rows: [],
    skipped: [{ source: "remote", reason: "offline" }],
  });
  const warning = createWarningConfirmationReview({
    proposal: {
      proposalId: "proposal-1",
      items: [{ id: "skill-1", kind: "skill", name: "A useful skill" }],
    },
    score: calculateLoadScore({
      items: [{ kind: "skill", tokens: 100, loaded: true }],
      totalContext: 1000,
    }),
    options: { estimate: false, personPresent: true },
  }).view;
  assert.deepEqual(headingProblems(results), []);
  assert.deepEqual(headingProblems(empty), []);
  assert.deepEqual(headingProblems(warning), []);
});
