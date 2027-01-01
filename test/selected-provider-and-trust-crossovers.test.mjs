import assert from "node:assert/strict";
import test from "node:test";
import {
  compareSelectionProviderHandoff,
  pickerSelectionProviderHandoffView,
} from "../packages/picker/src/picker-selection-provider-handoff.ts";
import {
  compareSelectionTrustChanges,
  pickerSelectionTrustChangesView,
} from "../packages/picker/src/picker-selection-trust-changes.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function row(id, provider, trust, sources) {
  return {
    id,
    kind: "skill",
    name: "Check links",
    provider,
    trust,
    sources,
    scores: [],
  };
}

const providerPick = row("links-a", "Oak", "Community reviewed", [
  "West",
  "East",
]);
const returning = row("links-b", "Elm", "Listed", ["East"]);
const trustPick = row("links-c", "Pine", "Verified publisher", ["West"]);
const unselected = row("links-d", "Ash", "Local only", ["West"]);
const previous = {
  state: "results",
  text: "links",
  rows: [providerPick, returning, trustPick, unselected],
  selectedIds: [providerPick.id, returning.id, trustPick.id],
  skipped: [],
};
const moved = { ...providerPick, provider: "Cedar" };
const relabelled = { ...trustPick, trust: "Review pending" };

function checkGroup(items, status, ...rows) {
  assert.deepEqual(
    items.map((item) => [item.id, item.status]),
    rows.map((row) => [row.id, status]),
  );
}

function checkTrustRow(section, group, row, currentTrust) {
  const list = section.children
    .flatMap((node) => node.children)
    .find((node) => node.attrs?.id === `trust-changes-${group}`);
  assert.ok(list, `Missing trust group ${group}`);
  assert.equal(list.children.length, 1);
  const html = renderNodes(list.children);
  for (const [label, value] of Object.entries({
    "Result ID": row.id,
    Provider: row.provider,
    Sources: row.sources.join(", "),
    "Previous trust label": row.trust,
    "Current trust label": currentTrust,
  })) {
    assert.ok(
      html.includes(`<dt>${label}</dt><dd>${value}</dd>`),
      `${row.id} — ${label}`,
    );
  }
}

function checkRenderedResults(result, { rows, skipped, selectedIds }) {
  const html = renderNodes(result.view.body);
  const sectionHtml = renderNodes([result.section]);
  assert.ok(html.includes(sectionHtml));
  assert.doesNotMatch(sectionHtml, /<form|<input|<button/);
  assert.doesNotMatch(html, /name="action" value="load/);
  if (skipped.length) {
    assert.match(html, /Partial results/);
    assert.match(html, /East: Timed out/);
    assert.match(html, /North: Offline/);
  } else {
    assert.doesNotMatch(
      html,
      /Partial results|Skipped sources|Disappeared from current results/,
    );
  }
  const results = result.view.body.find(
    (node) => node.attrs?.id === "search-results",
  );
  assert.ok(results);
  assert.equal(results.children.length, rows.length);
  for (const [index, row] of rows.entries()) {
    const entry = renderNodes([results.children[index]]);
    assert.ok(entry.includes(`<dt>Provider</dt><dd>${row.provider}</dd>`));
    assert.ok(entry.includes(`<dt>Trust</dt><dd>${row.trust}</dd>`));
    assert.ok(entry.includes(`value="${row.id}"`));
    assert.equal(entry.includes(" checked"), selectedIds.includes(row.id));
  }
}

function checkRefresh(rows, skipped = []) {
  // Keep the original picks as the baseline even while one row is missing.
  const current = { ...previous, rows, skipped };
  const input = { previous, current };
  const before = structuredClone(input);
  const provider = compareSelectionProviderHandoff(input);
  const trust = compareSelectionTrustChanges(input);
  const providerView = pickerSelectionProviderHandoffView(input);
  const trustView = pickerSelectionTrustChangesView(input);

  assert.deepEqual(input, before);
  assert.equal(trust.trustInferred, false);
  checkGroup(provider.changed, "changed", providerPick);
  checkGroup(trust.changed, "changed", trustPick);

  for (const [summary, result] of [
    [provider, providerView],
    [trust, trustView],
  ]) {
    assert.deepEqual(result.summary, summary);
    assert.equal(summary.hasChanges, true);
    assert.equal(summary.selectionChanged, false);
    assert.equal(summary.loadInvoked, false);
    assert.deepEqual(
      summary.items.map((item) => item.id),
      previous.selectedIds,
    );
    assert.deepEqual(summary.unavailable, []);

    for (const item of summary.items) {
      const prior = previous.rows.find((row) => row.id === item.id);
      const now = rows.find((row) => row.id === item.id);
      assert.equal(item.previousProvider, prior.provider);
      assert.equal(item.currentProvider, now?.provider ?? null);
      assert.equal(item.previousTrust, prior.trust);
      assert.equal(item.currentTrust, now?.trust ?? null);
      assert.deepEqual(item.previousSources, prior.sources);
      assert.deepEqual(item.currentSources, now?.sources ?? []);
      assert.equal(item.deletionConfirmed, false);
    }

    checkRenderedResults(result, current);
  }

  const providerHtml = renderNodes([providerView.section]);
  assert.ok(
    providerHtml.includes(
      `${providerPick.name} (skill, id: ${providerPick.id}) — Previous provider: ${providerPick.provider}; current provider: ${moved.provider}.`,
    ),
  );
  assert.ok(
    providerHtml.includes(
      `${trustPick.name} (skill, id: ${trustPick.id}) — Provider unchanged: ${trustPick.provider}.`,
    ),
  );
  checkTrustRow(trustView.section, "changed", trustPick, relabelled.trust);
  return { provider, trust, providerHtml, trustSection: trustView.section };
}

test("a partial refresh attributes only the missing selection's skipped source", () => {
  const timeout = {
    source: "East",
    reason: "timeout",
    message: "Search timed out.",
  };
  const unrelated = { source: "North", reason: "offline", message: "Offline." };
  const { provider, trust, providerHtml, trustSection } = checkRefresh(
    [{ ...moved, sources: ["West"] }, unselected, relabelled],
    [unrelated, timeout],
  );

  checkGroup(provider.unchanged, "unchanged", trustPick);
  checkGroup(trust.unchanged, "unchanged", providerPick);
  assert.deepEqual(provider.disappeared, []);
  checkGroup(provider.sourceSkipped, "source-skipped", returning);
  assert.deepEqual(provider.sourceSkipped[0].skippedSources, [timeout]);
  assert.deepEqual(provider.changed[0].skippedSources, []);
  checkGroup(trust.disappeared, "disappeared", returning);
  assert.ok(
    providerHtml.includes(
      `id: ${returning.id}) — Provider could not be checked because source was skipped: ${timeout.source} (${timeout.reason}).`,
    ),
  );
  assert.doesNotMatch(providerHtml, /North/);
  checkTrustRow(
    trustSection,
    "disappeared",
    returning,
    "Unavailable (not in current results; deletion is not confirmed)",
  );
});

test("restoring identically named picks in reverse order keeps provider and trust changes independent", () => {
  const { provider, trust, providerHtml } = checkRefresh([
    relabelled,
    returning,
    moved,
    unselected,
  ]);
  checkGroup(provider.unchanged, "unchanged", returning, trustPick);
  checkGroup(trust.unchanged, "unchanged", providerPick, returning);
  assert.deepEqual(provider.sourceSkipped, []);
  assert.deepEqual(provider.disappeared, []);
  assert.deepEqual(trust.disappeared, []);
  assert.ok(
    providerHtml.includes(
      `id: ${returning.id}) — Provider unchanged: ${returning.provider}.`,
    ),
  );
  assert.doesNotMatch(providerHtml, /could not be checked/);
});
