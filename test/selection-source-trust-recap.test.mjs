import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { selectionSourceTrustRecapView } from "../packages/picker/src/selection-source-trust-recap.ts";

function row(id, name, sources, provider, trust) {
  return { id, kind: "skill", name, sources, provider, trust, scores: [] };
}

function results(rows, selectedIds = [], skipped = [], state = "results") {
  return { state, text: "format", rows, selectedIds, skipped };
}

test("groups coincident, independent, and incomparable trust and source changes", () => {
  const before = results(
    [
      row("both", "Both", ["alpha"], "Provider A", "Listed"),
      row("trust", "Trust only", ["gamma"], "Provider A", "Reviewed"),
      row("source", "Source only", ["alpha"], "Provider A", "Listed"),
      row("same-label", "Source only", ["gamma"], "Old Provider", "Listed"),
      row("unresolved", "Unresolved", ["alpha"], "Provider A", "Listed"),
    ],
    ["both", "trust", "source", "same-label", "unresolved"],
  );
  const after = results(
    [
      row("both", "Both", ["beta"], "Provider B", "Community"),
      row("trust", "Trust only", ["gamma"], "Provider A", "Verified"),
      row("source", "Source only", ["beta"], "Provider A", "Listed"),
      row(
        "same-label",
        "Source only",
        ["gamma"],
        "Replacement Provider",
        "Listed",
      ),
    ],
    ["both", "trust", "source", "same-label", "unresolved"],
    [{ source: "alpha", reason: "offline" }],
  );

  const result = selectionSourceTrustRecapView({
    previous: before,
    current: after,
  });
  const byId = new Map(result.summary.items.map((item) => [item.id, item]));
  assert.equal(byId.get("both").relationship, "coincided");
  assert.equal(byId.get("trust").relationship, "trust-only");
  assert.equal(byId.get("source").relationship, "source-only");
  assert.equal(byId.get("same-label").relationship, "unchanged");
  assert.equal(byId.get("same-label").previousProvider, "Old Provider");
  assert.equal(byId.get("same-label").currentProvider, "Replacement Provider");
  assert.equal(byId.get("same-label").trustStatus, "unchanged");
  assert.equal(byId.get("unresolved").relationship, "not-comparable");
  assert.equal(result.summary.trustInferred, false);
  assert.equal(result.summary.selectionChanged, false);
  assert.equal(result.summary.loadInvoked, false);
  assert.deepEqual(before.selectedIds, [
    "both",
    "trust",
    "source",
    "same-label",
    "unresolved",
  ]);
  const text = renderNodes(result.view.body);
  assert.match(text, /Selected item trust and source changes/);
  assert.match(text, /Provider/);
  assert.match(text, /Discovery sites before/);
  assert.match(text, /alpha: Offline/);
  assert.doesNotMatch(text, /Trust changed because a source returned/);
});

test("compares supplied offline results without loading and preserves picker actions", () => {
  const before = results(
    [
      row("recover", "Recovered", ["alpha"], "Provider", "Known"),
      row("recover", "Recovered duplicate", ["beta"], "Provider", "Known"),
    ],
    ["recover", "recover"],
  );
  const current = results(
    [row("recover", "Recovered", ["beta"], "Provider", "Known")],
    ["recover"],
    [{ source: "alpha", reason: "offline" }],
    "offline",
  );
  const { summary, view } = selectionSourceTrustRecapView({
    previous: before,
    current,
  });
  assert.equal(summary.isOffline, true);
  assert.equal(summary.items.length, 1);
  assert.equal(summary.items[0].trustStatus, "unchanged");
  assert.equal(summary.items[0].coverageStatus, "still-found");
  assert.equal(summary.items[0].relationship, "source-only");
  const text = renderNodes(view.body);
  assert.match(text, /Compared against saved offline results/);
  assert.match(text, /name="action" value="search"/);
  assert.match(text, /name="action" value="pick-items"/);
  assert.equal(summary.selectionChanged, false);
  assert.equal(summary.loadInvoked, false);
  const recovered = results(
    [row("recover", "Recovered", ["alpha", "beta"], "Provider", "Known")],
    ["recover"],
  );
  const recovery = selectionSourceTrustRecapView({
    previous: current,
    current: recovered,
  });
  assert.equal(recovery.summary.items[0].trustStatus, "unchanged");
  assert.equal(recovery.summary.items[0].relationship, "source-only");
});
