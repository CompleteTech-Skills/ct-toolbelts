import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  compareSelectionsAcrossQueries,
  readCurrentQueryPicks,
} from "../packages/picker/src/picker-selection-across-queries.ts";
import {
  compareSelectionTrustChanges,
  pickerSelectionTrustChangesView,
} from "../packages/picker/src/picker-selection-trust-changes.ts";

function row(id, name, provider, trust, sources = ["skills.sh"]) {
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

test("returning to an earlier query keeps trust and submission tied to current identities", () => {
  const original = {
    state: "results",
    text: "editor",
    rows: [
      row("skill:alpha", "Editor helper", "team-a", "Verified publisher"),
      row("skill:beta", "Format helper", "team-b", "Community reviewed", [
        "skillsmp",
      ]),
      row("skill:gamma", "Editor helper", "team-c", "Community reviewed"),
    ],
    skipped: [],
    selectedIds: ["skill:alpha", "skill:beta", "skill:gamma"],
  };
  // The middle query is served from cache and only partially covers sources.
  // beta is missing here; that is not evidence of deletion.
  const middle = {
    state: "offline",
    text: "formatter",
    rows: [
      row("skill:alpha", "Editor tools", "team-a-renamed", "Trust not known"),
      row("skill:gamma", "Editor helper", "team-c", "Community reviewed"),
      row("skill:delta", "Formatter", "team-d", "Verified publisher"),
    ],
    skipped: [{ source: "skillsmp", reason: "offline", message: "Offline." }],
    selectedIds: ["skill:alpha", "skill:gamma", "skill:delta"],
  };
  const returned = {
    state: "results",
    text: "editor",
    rows: [
      row("skill:alpha", "Editor tools", "team-a-renamed", "Trust not known"),
      row("skill:gamma", "Editor helper", "team-c", "Community reviewed"),
    ],
    skipped: [{ source: "skillsmp", reason: "timeout", message: "Timed out." }],
    selectedIds: ["skill:alpha", "skill:beta", "skill:gamma"],
  };
  const before = structuredClone({ original, middle, returned });

  const returnComparison = compareSelectionsAcrossQueries({
    previous: middle,
    current: returned,
  });
  assert.equal(returnComparison.previousQuery, "formatter");
  assert.equal(returnComparison.currentQuery, "editor");
  assert.equal(returnComparison.returnToQuery, "formatter");
  assert.equal(returnComparison.currentState, "results");
  assert.deepEqual(
    returnComparison.stillVisible.map(({ id }) => id),
    ["skill:alpha", "skill:gamma"],
  );
  assert.deepEqual(
    returnComparison.absent.map(({ id, deletionConfirmed }) => ({
      id,
      deletionConfirmed,
    })),
    [{ id: "skill:delta", deletionConfirmed: false }],
  );
  assert.deepEqual(returnComparison.confirmedDeletions, []);

  // Compare original selected identities directly with the returned search.
  const trust = compareSelectionTrustChanges({
    previous: original,
    current: returned,
  });
  assert.deepEqual(
    trust.items.map(({ id, status, previousTrust, currentTrust }) => ({
      id,
      status,
      previousTrust,
      currentTrust,
    })),
    [
      {
        id: "skill:alpha",
        status: "changed",
        previousTrust: "Verified publisher",
        currentTrust: "Trust not known",
      },
      {
        id: "skill:beta",
        status: "disappeared",
        previousTrust: "Community reviewed",
        currentTrust: null,
      },
      {
        id: "skill:gamma",
        status: "unchanged",
        previousTrust: "Community reviewed",
        currentTrust: "Community reviewed",
      },
    ],
  );
  assert.equal(trust.trustInferred, false);
  assert.equal(trust.selectionChanged, false);
  assert.equal(trust.loadInvoked, false);

  // The middle search cannot establish beta's absence. Its source was skipped,
  // and the label remains explicitly unconfirmed.
  const middleComparison = compareSelectionsAcrossQueries({
    previous: original,
    current: middle,
  });
  assert.deepEqual(
    middleComparison.sourceSkipped.map(({ id, skippedSources }) => ({
      id,
      reason: skippedSources[0]?.reason,
    })),
    [{ id: "skill:beta", reason: "offline" }],
  );
  assert.deepEqual(middleComparison.confirmedDeletions, []);

  const returnHtml = renderNodes(returnComparison.view.body);
  assert.match(returnHtml, /Earlier picks from formatter/);
  assert.match(returnHtml, /Absent from this page does not mean deleted\./);
  assert.match(returnHtml, /skillsmp: Timed out/);
  assert.match(returnComparison.view.announcement ?? "", /Earlier picks:/);

  const middleHtml = renderNodes(middleComparison.view.body);
  assert.match(middleHtml, /skill:beta/);
  assert.match(middleHtml, /team-b/);
  assert.match(middleHtml, /skillsmp: Offline/);
  assert.match(
    middleComparison.view.announcement ?? "",
    /1 from skipped sources/,
  );

  const trustView = pickerSelectionTrustChangesView({
    previous: original,
    current: returned,
  });
  const trustHtml = renderNodes(trustView.view.body);
  assert.match(trustHtml, /Selected result trust label changes/);
  assert.match(trustHtml, /skill:alpha/);
  assert.match(trustHtml, /team-a-renamed/);
  assert.match(trustHtml, /skill:beta/);
  assert.match(trustHtml, /team-b/);
  assert.match(trustHtml, /team-c/);
  assert.match(trustHtml, /deletion is not confirmed/);
  assert.match(
    trustView.view.announcement ?? "",
    /1 trust label changed, 1 disappeared/,
  );

  // Equal display names do not merge provider identities. The returned form
  // accepts only rows in the current returned state, never stale middle IDs.
  assert.deepEqual(
    readCurrentQueryPicks({ item: ["skill:alpha", "skill:gamma"] }, returned),
    {
      ok: true,
      ids: ["skill:alpha", "skill:gamma"],
    },
  );
  assert.deepEqual(
    readCurrentQueryPicks({ item: ["skill:alpha", "skill:delta"] }, returned),
    { ok: false, message: "Unknown item: skill:delta." },
  );
  assert.deepEqual(
    readCurrentQueryPicks({ item: ["skill:alpha", "skill:beta"] }, returned),
    { ok: false, message: "Unknown item: skill:beta." },
  );

  assert.deepEqual({ original, middle, returned }, before);
});
