import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  compareSelectionSourceCoverage,
  pickerSelectionSourceCoverageView,
} from "../packages/picker/src/picker-selection-source-coverage.ts";
import {
  compareSelectionTrustChanges,
  pickerSelectionTrustChangesView,
} from "../packages/picker/src/picker-selection-trust-changes.ts";

function row(id, name, sources, provider, trust) {
  return {
    id,
    kind: "skill",
    name,
    provider,
    sources,
    trust,
    scores: [],
  };
}

function results(rows, selectedIds, skipped = [], state = "results") {
  return { state, text: "format", rows, selectedIds, skipped };
}

test("reconciles selected IDs and rendered source and trust labels through outage, recovery, and offline states", () => {
  const original = row(
    "format-original",
    "Format helper",
    ["catalog-a"],
    "publisher-a",
    "Verified publisher",
  );
  const missing = row(
    "format-missing",
    "Format helper",
    ["catalog-a"],
    "publisher-old",
    "Community reviewed",
  );
  const replacement = row(
    "format-replacement",
    "Format helper",
    ["catalog-b"],
    "publisher-new",
    "Trust not known",
  );
  const first = results([original, missing], [original.id, missing.id]);

  const handedOff = row(
    original.id,
    original.name,
    ["catalog-b"],
    "publisher-b",
    "Community listed",
  );
  const partial = results(
    [handedOff, replacement],
    [original.id, missing.id],
    [{ source: "catalog-a", reason: "offline", message: "offline detail" }],
  );

  const recovered = row(
    original.id,
    original.name,
    ["catalog-a", "catalog-b"],
    "publisher-b",
    "Community listed",
  );
  const recovery = results(
    [recovered, replacement],
    [original.id, missing.id],
    [{ source: "catalog-c", reason: "timeout", message: "timeout detail" }],
  );

  const cached = row(
    original.id,
    original.name,
    ["catalog-a", "catalog-b"],
    "publisher-b",
    "Community listed",
  );
  const offline = results(
    [cached, replacement],
    [original.id, missing.id],
    [{ source: "catalog-a", reason: "offline", message: "offline detail" }],
    "offline",
  );

  const selectedBefore = [original.id, missing.id];
  const previousSelection = [original, missing].map((item) => ({
    id: item.id,
    name: item.name,
    kind: item.kind,
    sources: item.sources,
  }));
  const transitions = [
    { before: first, after: partial },
    { before: partial, after: recovery },
    { before: recovery, after: offline },
  ];

  for (const { before, after } of transitions) {
    const priorSelection = before.rows
      .filter((item) => before.selectedIds.includes(item.id))
      .map((item) => ({
        id: item.id,
        name: item.name,
        kind: item.kind,
        sources: item.sources,
      }));
    const coverage = compareSelectionSourceCoverage({
      previousText: "format",
      previousSelection: priorSelection,
      currentState: after,
    });
    const trust = compareSelectionTrustChanges({
      previous: before,
      current: after,
    });
    const coverageView = pickerSelectionSourceCoverageView({
      previousText: "format",
      previousSelection: priorSelection,
      currentState: after,
    });
    const trustView = pickerSelectionTrustChangesView({
      previous: before,
      current: after,
    });
    const coverageText = renderNodes([coverageView.section]);
    const trustText = renderNodes(trustView.view.body);

    assert.deepEqual(
      coverage.items.map((item) => item.id),
      trust.items.map((item) => item.id),
    );
    assert.deepEqual(
      coverage.safeSelectedIds,
      after.rows.some((item) => item.id === original.id) ? [original.id] : [],
    );
    assert.deepEqual(
      coverage.sanitizedState.selectedIds,
      after.selectedIds.filter((id) =>
        after.rows.some((item) => item.id === id),
      ),
    );
    const missingCoverage = coverage.items.find(
      (item) => item.id === missing.id,
    );
    if (missingCoverage !== undefined) {
      assert.equal(
        missingCoverage.status,
        after === partial || after === offline
          ? "missing-source-skipped"
          : "missing-not-found",
      );
      assert.equal(missingCoverage.selectedForLoading, false);
      assert.equal(
        trust.items.find((item) => item.id === missing.id).status,
        "disappeared",
      );
      assert.equal(
        trust.items.find((item) => item.id === missing.id).deletionConfirmed,
        false,
      );
    }
    assert.equal(trust.trustInferred, false);
    assert.equal(trust.selectionChanged, false);
    assert.equal(trust.loadInvoked, false);
    assert.match(coverageText, /Format helper/);
    if (missingCoverage !== undefined) {
      assert.match(
        coverageText,
        after === partial || after === offline
          ? /Availability unresolved \(earlier source skipped\)/
          : /Not returned by responding sources/,
      );
      assert.match(trustText, /Disappeared from current results/);
      assert.match(trustText, /deletion is not confirmed/);
    }
    assert.doesNotMatch(trustText, /name="action" value="load"/);
    assert.doesNotMatch(coverageText, /name="action" value="load"/);
    assert.doesNotMatch(coverageText, /format-replacement[^]*checked/);
  }

  const partialCoverage = compareSelectionSourceCoverage({
    previousText: "format",
    previousSelection,
    currentState: partial,
  });
  const partialTrust = compareSelectionTrustChanges({
    previous: first,
    current: partial,
  });
  const survivorCoverage = partialCoverage.items.find(
    (item) => item.id === original.id,
  );
  const survivorTrust = partialTrust.items.find(
    (item) => item.id === original.id,
  );
  assert.deepEqual(survivorCoverage.previousSources, ["catalog-a"]);
  assert.deepEqual(survivorCoverage.currentSources, ["catalog-b"]);
  assert.equal(survivorCoverage.foundElsewhere, true);
  assert.deepEqual(survivorTrust.previousSources, ["catalog-a"]);
  assert.deepEqual(survivorTrust.currentSources, ["catalog-b"]);
  assert.equal(survivorTrust.previousProvider, "publisher-a");
  assert.equal(survivorTrust.currentProvider, "publisher-b");
  assert.equal(survivorTrust.previousTrust, "Verified publisher");
  assert.equal(survivorTrust.currentTrust, "Community listed");
  assert.equal(replacement.name, missing.name);
  assert.notEqual(replacement.id, missing.id);

  const partialCoverageText = renderNodes([
    pickerSelectionSourceCoverageView({
      previousText: "format",
      previousSelection,
      currentState: partial,
    }).section,
  ]);
  const partialTrustText = renderNodes(
    pickerSelectionTrustChangesView({ previous: first, current: partial }).view
      .body,
  );
  assert.match(partialCoverageText, /catalog-a: Offline/);
  assert.match(partialCoverageText, /catalog-b/);
  assert.match(partialTrustText, /Previous sources[\s\S]*catalog-a/);
  assert.match(partialTrustText, /Current sources[\s\S]*catalog-b/);
  assert.match(partialTrustText, /Community listed/);
  assert.doesNotMatch(partialTrustText, /Verified trusted publisher/);

  const recoveredTrust = compareSelectionTrustChanges({
    previous: partial,
    current: recovery,
  });
  assert.equal(
    recoveredTrust.items.find((item) => item.id === original.id).currentTrust,
    "Community listed",
  );
  assert.deepEqual(
    compareSelectionSourceCoverage({
      previousText: "format",
      previousSelection,
      currentState: recovery,
    }).safeSelectedIds,
    [original.id],
  );

  const offlineTrust = compareSelectionTrustChanges({
    previous: recovery,
    current: offline,
  });
  assert.equal(offlineTrust.isOffline, true);
  assert.equal(
    offlineTrust.items.find((item) => item.id === original.id).currentTrust,
    "Community listed",
  );
  assert.deepEqual(
    compareSelectionSourceCoverage({
      previousText: "format",
      previousSelection,
      currentState: offline,
    }).safeSelectedIds,
    [original.id],
  );
  assert.deepEqual(selectedBefore, [original.id, missing.id]);
});
