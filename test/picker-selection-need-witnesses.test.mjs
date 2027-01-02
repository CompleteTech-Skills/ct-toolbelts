import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  analyzeSelectionNeedWitnesses,
  pickerSelectionNeedWitnesses,
  pickerSelectionNeedWitnessesView,
} from "../packages/picker/src/picker-selection-need-witnesses.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

function makeBelt(id, name, beltMatch, extra = {}) {
  return {
    id,
    kind: "belt",
    name,
    provider: extra.provider ?? "Ash",
    sources: extra.sources ?? ["Local"],
    trust: extra.trust ?? "Review belt",
    scores: [],
    ...(extra.description === undefined
      ? {}
      : { description: extra.description }),
    ...(beltMatch === undefined ? {} : { beltMatch }),
  };
}

function makeSkill(id, name, description, extra = {}) {
  return {
    id,
    kind: "skill",
    name,
    description,
    provider: extra.provider ?? "Birch",
    sources: extra.sources ?? ["Local"],
    trust: extra.trust ?? "Ask first",
    scores: [],
    ...(extra.beltMatch === undefined ? {} : { beltMatch: extra.beltMatch }),
  };
}

function results(rows, selectedIds, state = "results") {
  return {
    state,
    text: "checks",
    rows,
    selectedIds,
    skipped: [],
  };
}

function render(state) {
  return renderNodes([pickerSelectionNeedWitnesses(state)]);
}

test("two overlapping partial belts identify sole witnesses and removal impact", () => {
  const state = results(
    [
      makeBelt("belt-a", "Link Kit", {
        covers: false,
        matched: ["Check links", "Check assets"],
        missing: ["Check accessibility"],
      }),
      makeBelt("belt-b", "Audit Kit", {
        covers: false,
        matched: ["Check assets", "Check accessibility"],
        missing: ["Check links"],
      }),
    ],
    ["belt-a", "belt-b"],
  );
  const before = structuredClone(state);

  const summary = analyzeSelectionNeedWitnesses(state);
  assert.ok(summary !== null);
  assert.equal(summary.hasIncompleteData, false);
  assert.deepEqual(
    summary.uniqueNeeds.map((entry) => [entry.need, entry.soleWitness?.id]),
    [
      ["Check links", "belt-a"],
      ["Check accessibility", "belt-b"],
    ],
  );

  const shared = summary.needs.find((entry) => entry.need === "Check assets");
  assert.equal(shared?.status, "shared");
  assert.deepEqual(
    shared?.matchedBy.map((p) => p.id),
    ["belt-a", "belt-b"],
  );

  const byId = new Map(summary.selections.map((s) => [s.id, s]));
  assert.deepEqual(byId.get("belt-a")?.uniqueMatchedNeeds, ["Check links"]);
  assert.deepEqual(byId.get("belt-a")?.sharedMatchedNeeds, ["Check assets"]);
  assert.deepEqual(byId.get("belt-b")?.uniqueMatchedNeeds, [
    "Check accessibility",
  ]);
  assert.deepEqual(byId.get("belt-b")?.sharedMatchedNeeds, ["Check assets"]);

  const html = render(state);
  assert.match(html, /2 stated needs appear in only one selected result/);
  assert.match(html, /Only reported by Link Kit \(belt, belt-a\)/);
  assert.match(html, /Only reported by Audit Kit \(belt, belt-b\)/);
  assert.match(html, /Reported by 2 selected results/);
  assert.doesNotMatch(html, /<form|<button|<input/);
  assert.deepEqual(state, before);
});

test("complete match reports all matched needs and tracks sole witnesses", () => {
  const soloState = results(
    [
      makeBelt("belt-full", "Full Kit", {
        covers: true,
        matched: ["Check links", "Check images"],
        missing: [],
      }),
    ],
    ["belt-full"],
  );
  const soloSummary = analyzeSelectionNeedWitnesses(soloState);
  assert.equal(soloSummary?.hasIncompleteData, false);
  assert.equal(soloSummary?.selections[0]?.coverageStatus, "complete");
  assert.deepEqual(soloSummary?.selections[0]?.uniqueMatchedNeeds, [
    "Check links",
    "Check images",
  ]);
  assert.match(render(soloState), /Complete match reported/);

  const pairedState = results(
    [
      makeBelt("belt-full", "Full Kit", {
        covers: true,
        matched: ["Check links", "Check images"],
        missing: [],
      }),
      makeBelt("belt-part", "Image Helper", {
        covers: false,
        matched: ["Check images"],
        missing: ["Check links"],
      }),
    ],
    ["belt-full", "belt-part"],
  );
  const pairedSummary = analyzeSelectionNeedWitnesses(pairedState);
  assert.deepEqual(
    pairedSummary?.uniqueNeeds.map((entry) => [
      entry.need,
      entry.soleWitness?.id,
    ]),
    [["Check links", "belt-full"]],
  );
});

test("duplicate display names remain distinct by result ID", () => {
  const state = results(
    [
      makeBelt("kit-1", "Shared Name", {
        covers: false,
        matched: ["Check links", "Check forms"],
        missing: ["Check contrast"],
      }),
      makeBelt("kit-2", "Shared Name", {
        covers: false,
        matched: ["Check forms", "Check contrast"],
        missing: ["Check links"],
      }),
    ],
    ["kit-1", "kit-2"],
  );

  const summary = analyzeSelectionNeedWitnesses(state);
  assert.equal(summary?.selections.length, 2);
  assert.deepEqual(
    summary?.uniqueNeeds.map((entry) => [entry.need, entry.soleWitness?.id]),
    [
      ["Check links", "kit-1"],
      ["Check contrast", "kit-2"],
    ],
  );

  const html = render(state);
  assert.match(html, /Shared Name \(belt, kit-1\)/);
  assert.match(html, /Shared Name \(belt, kit-2\)/);
});

test("selected skill with no coverage facts stays explicit and never infers from description", () => {
  const state = results(
    [
      makeBelt("belt-a", "Link Kit", {
        covers: false,
        matched: ["Check links"],
        missing: ["Check contrast"],
      }),
      makeSkill(
        "skill-1",
        "Contrast Helper",
        "Automatically handles Check contrast and Check links.",
      ),
    ],
    ["belt-a", "skill-1"],
  );

  const summary = analyzeSelectionNeedWitnesses(state);
  assert.equal(summary?.hasIncompleteData, true);
  assert.deepEqual(summary?.noCoverageIds, ["skill-1"]);
  assert.deepEqual(
    summary?.uniqueNeeds.map((entry) => [entry.need, entry.soleWitness?.id]),
    [["Check links", "belt-a"]],
  );

  const skillImpact = summary?.selections.find((s) => s.id === "skill-1");
  assert.equal(skillImpact?.coverageStatus, "no-coverage-facts");
  assert.equal(skillImpact?.covers, null);
  assert.deepEqual(skillImpact?.matchedNeeds, []);
  assert.deepEqual(skillImpact?.uniqueMatchedNeeds, []);

  const html = render(state);
  assert.match(html, /No coverage facts recorded/);
  assert.match(html, /Match data is missing or incomplete/);
  assert.doesNotMatch(html, /Automatically handles/);
});

test("refresh that changes one matched list updates sole witnesses and removal impact", () => {
  const beforeRefresh = results(
    [
      makeBelt("belt-a", "Alpha Belt", {
        covers: false,
        matched: ["Check links", "Check assets"],
        missing: [],
      }),
      makeBelt("belt-b", "Beta Belt", {
        covers: false,
        matched: ["Check assets"],
        missing: ["Check links"],
      }),
    ],
    ["belt-a", "belt-b"],
  );
  const s1 = analyzeSelectionNeedWitnesses(beforeRefresh);
  assert.deepEqual(
    s1?.uniqueNeeds.map((entry) => [entry.need, entry.soleWitness?.id]),
    [["Check links", "belt-a"]],
  );

  const afterRefresh = results(
    [
      makeBelt("belt-a", "Alpha Belt", {
        covers: false,
        matched: ["Check links", "Check assets"],
        missing: [],
      }),
      makeBelt("belt-b", "Beta Belt", {
        covers: true,
        matched: ["Check links", "Check assets"],
        missing: [],
      }),
    ],
    ["belt-a", "belt-b"],
  );
  const s2 = analyzeSelectionNeedWitnesses(afterRefresh);
  assert.deepEqual(s2?.uniqueNeeds, []);
  assert.match(
    render(afterRefresh),
    /0 stated needs appear in only one selected result/,
  );

  const afterDrop = results(
    [
      makeBelt("belt-a", "Alpha Belt", {
        covers: false,
        matched: ["Check links", "Check assets"],
        missing: [],
      }),
      makeBelt("belt-b", "Beta Belt", {
        covers: false,
        matched: [],
        missing: ["Check links", "Check assets"],
      }),
    ],
    ["belt-a", "belt-b"],
  );
  const s3 = analyzeSelectionNeedWitnesses(afterDrop);
  assert.deepEqual(
    s3?.uniqueNeeds.map((entry) => [entry.need, entry.soleWitness?.id]),
    [
      ["Check links", "belt-a"],
      ["Check assets", "belt-a"],
    ],
  );
});

test("keeps incomplete match data, missing IDs, and ambiguous IDs explicit", () => {
  const state = results(
    [
      makeBelt("inconsistent", "Contradictory Kit", {
        covers: true,
        matched: ["Check links", "Check links", "   "],
        missing: ["Check links", "Check contrast"],
      }),
      makeBelt("partial-empty", "Vague Kit", {
        covers: false,
        matched: [],
        missing: [],
      }),
      makeBelt("dup", "First Dup", {
        covers: true,
        matched: ["Check forms"],
        missing: [],
      }),
      makeBelt("dup", "Second Dup", {
        covers: true,
        matched: ["Check forms"],
        missing: [],
      }),
    ],
    ["inconsistent", "partial-empty", "gone", "dup"],
  );

  const summary = analyzeSelectionNeedWitnesses(state);
  assert.equal(summary?.hasIncompleteData, true);
  assert.deepEqual(summary?.missingIds, ["gone"]);
  assert.deepEqual(summary?.ambiguousIds, ["dup"]);
  assert.deepEqual(summary?.incompleteIds, ["inconsistent", "partial-empty"]);
  // Duplicate matched entries within a single row are counted once.
  assert.equal(
    summary?.needs.find((e) => e.need === "Check links")?.matchedBy.length,
    1,
  );

  const html = render(state);
  assert.match(html, /Incomplete match data/);
  assert.match(html, /No longer in current results.*<li>gone<\/li>/);
  assert.match(html, /Ambiguous result IDs.*<li>dup<\/li>/);
});

test("renders names, IDs, and needs as plain text", () => {
  const state = results(
    [
      makeBelt("<id-1>", "<script>alert(1)</script> & Belt", {
        covers: false,
        matched: ["<b>Need & check</b>"],
        missing: ["<i>Missing</i>"],
      }),
    ],
    ["<id-1>"],
  );
  const html = render(state);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; Belt/);
  assert.match(html, /&lt;id-1&gt;/);
  assert.match(html, /&lt;b&gt;Need &amp; check&lt;\/b&gt;/);
  assert.match(html, /&lt;i&gt;Missing&lt;\/i&gt;/);
  assert.doesNotMatch(html, /<script>|<b>Need|<i>Missing/);
});

test("preserves selection, handles offline and non-results states, and passes accessibility", () => {
  const baseState = results(
    [
      makeSkill("s1", "Alpha", "Helper"),
      makeBelt("b1", "Kit", {
        covers: true,
        matched: ["Check links"],
        missing: [],
      }),
    ],
    ["s1", "b1"],
    "offline",
  );
  const before = structuredClone(baseState);
  const baseView = searchView(baseState);
  const wrappedView = pickerSelectionNeedWitnessesView(baseState);
  const html = renderNodes(wrappedView.body);

  assert.match(html, /Offline\. Comparing saved match data/);
  assert.match(html, /checked/);
  assert.equal(wrappedView.announcement, baseView.announcement);
  assert.equal(html.replace(render(baseState), ""), renderNodes(baseView.body));
  assert.deepEqual(accessibilityProblems(wrappedView), []);
  assert.deepEqual(baseState, before);

  for (const emptyState of [
    { state: "empty" },
    { state: "loading", text: "links" },
    { state: "error", text: "links", message: "Unavailable" },
  ]) {
    assert.equal(analyzeSelectionNeedWitnesses(emptyState), null);
    assert.equal(pickerSelectionNeedWitnesses(emptyState), null);
    assert.deepEqual(
      pickerSelectionNeedWitnessesView(emptyState),
      searchView(emptyState),
    );
  }
});
