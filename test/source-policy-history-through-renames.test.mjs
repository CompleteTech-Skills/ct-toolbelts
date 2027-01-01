import assert from "node:assert/strict";
import test from "node:test";
import { parseSourceList } from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { compareSourceReviewPolicyUnits } from "../packages/picker/src/source-review-policy-units.ts";
import {
  buildSourceReviewRenameContinuity,
  sourceReviewRenameContinuityView,
} from "../packages/picker/src/source-review-rename-continuity.ts";

function source(id, name, patch = {}) {
  return {
    id,
    name,
    connector: id === "source-a" ? "skillsmp" : "skills.sh",
    baseUrl: `https://${id}.example`,
    enabled: true,
    saveResults: false,
    ...patch,
  };
}

function acceptedList(revision, sources) {
  return parseSourceList(JSON.stringify({ format: 1, revision, sources }));
}

function stateFrom(list, waiting = []) {
  return {
    list: structuredClone(list),
    waiting: structuredClone(waiting),
  };
}

function reorderedList(list) {
  return {
    ...structuredClone(list),
    sources: [...structuredClone(list.sources)].reverse(),
  };
}

test("tracks rename swap with unchanged policy, simultaneous limit change, and return under a reused label", () => {
  const rev1 = acceptedList(1, [
    source("source-a", "North Catalog", {
      saveResults: false,
      dailyLimit: 20,
    }),
    source("source-b", "South Catalog", {
      saveResults: true,
      dailyLimit: 50,
    }),
  ]);
  // Display names are exchanged; policy settings stay identical.
  const rev2 = acceptedList(2, [
    source("source-a", "South Catalog", {
      saveResults: false,
      dailyLimit: 20,
    }),
    source("source-b", "North Catalog", {
      saveResults: true,
      dailyLimit: 50,
    }),
  ]);
  // Display names change again at the same time as dailyLimit and saveResults.
  const rev3 = acceptedList(3, [
    source("source-a", "North Catalog", {
      saveResults: true,
      dailyLimit: 35,
    }),
    source("source-b", "South Catalog", {
      saveResults: true,
      dailyLimit: 10,
    }),
  ]);
  // source-a disappears in revision 4.
  const rev4 = acceptedList(4, [
    source("source-b", "South Catalog", {
      saveResults: true,
      dailyLimit: 10,
    }),
  ]);
  // source-a returns in revision 5 under the previously used "South Catalog" label.
  const rev5 = acceptedList(5, [
    source("source-a", "South Catalog", {
      saveResults: false,
      dailyLimit: 1,
    }),
    source("source-b", "South Catalog", {
      saveResults: true,
      dailyLimit: 10,
    }),
  ]);

  const lists = [rev1, rev2, rev3, rev4, rev5];
  const states = lists.map((list) => stateFrom(list));
  const listsBefore = structuredClone(lists);
  const statesBefore = structuredClone(states);

  const policy = compareSourceReviewPolicyUnits(lists);
  const segments = buildSourceReviewRenameContinuity({ states });

  // Neither function mutates supplied fixtures.
  assert.deepEqual(lists, listsBefore);
  assert.deepEqual(states, statesBefore);

  // Rename-only swap (1 -> 2) produces no policy transitions.
  assert.deepEqual(
    policy.policyTransitions.filter((item) => item.revision === 2),
    [],
  );

  // Simultaneous rename and policy change (2 -> 3) stays bound to stable IDs.
  assert.deepEqual(policy.policyTransitions, [
    {
      fromRevision: 2,
      revision: 3,
      sourceId: "source-a",
      saveResults: { from: false, to: true },
      dailyLimit: {
        from: { kind: "value", value: 20 },
        to: { kind: "value", value: 35 },
      },
    },
    {
      fromRevision: 2,
      revision: 3,
      sourceId: "source-b",
      dailyLimit: {
        from: { kind: "value", value: 50 },
        to: { kind: "value", value: 10 },
      },
    },
  ]);

  // Removal and return are distinct events; no transition bridges the absence.
  assert.deepEqual(
    policy.removed.map(
      ({ fromRevision, revision, sourceId, source: entry }) => [
        fromRevision,
        revision,
        sourceId,
        entry.name,
        entry.saveResults,
        entry.dailyLimit,
      ],
    ),
    [[3, 4, "source-a", "North Catalog", true, 35]],
  );
  assert.deepEqual(
    policy.introduced.map(
      ({ fromRevision, revision, sourceId, source: entry }) => [
        fromRevision,
        revision,
        sourceId,
        entry.name,
        entry.saveResults,
        entry.dailyLimit,
      ],
    ),
    [[4, 5, "source-a", "South Catalog", false, 1]],
  );
  assert.deepEqual(policy.gaps, []);

  // Rename continuity ends source-a at revision 3 and starts a new segment at 5.
  assert.deepEqual(
    segments.map((segment) => ({
      sourceId: segment.sourceId,
      firstRevision: segment.firstRevision,
      lastRevision: segment.lastRevision,
      names: segment.observations.map((obs) => [
        obs.revision,
        obs.effectiveName,
      ]),
    })),
    [
      {
        sourceId: "source-a",
        firstRevision: 1,
        lastRevision: 3,
        names: [
          [1, "North Catalog"],
          [2, "South Catalog"],
          [3, "North Catalog"],
        ],
      },
      {
        sourceId: "source-b",
        firstRevision: 1,
        lastRevision: 5,
        names: [
          [1, "South Catalog"],
          [2, "North Catalog"],
          [3, "South Catalog"],
        ],
      },
      {
        sourceId: "source-a",
        firstRevision: 5,
        lastRevision: 5,
        names: [[5, "South Catalog"]],
      },
    ],
  );

  // Source ordering within each list does not change policy or continuity outputs.
  const reorderedLists = lists.map(reorderedList);
  assert.deepEqual(compareSourceReviewPolicyUnits(reorderedLists), policy);
  assert.deepEqual(
    buildSourceReviewRenameContinuity({
      states: reorderedLists.map((list) => stateFrom(list)),
    }),
    segments,
  );

  // Rendered view calls out reused names and separate continuity segments.
  const view = sourceReviewRenameContinuityView({ states });
  const html = renderNodes(view.body);
  assert.match(html, /Source ID source-a/);
  assert.match(html, /Source ID source-b/);
  assert.match(html, /continuity segment 2; earlier presence ended/);
  assert.match(
    html,
    /The familiar name “South Catalog” also appears on source ID/,
  );
  assert.match(
    html,
    /This is a different source; the IDs are not treated as equivalent/,
  );
  assert.match(view.announcement, /2 source identities by ID/);
});

test("distinguishes absent dailyLimit from explicit contract values across a name swap", () => {
  const rev10 = acceptedList(10, [
    source("source-a", "Alpha Label", { saveResults: false }),
    source("source-b", "Beta Label", { saveResults: true, dailyLimit: 1 }),
  ]);
  // Swap display names while setting source-a's dailyLimit to the smallest
  // allowed positive integer and removing source-b's dailyLimit.
  const rev11 = acceptedList(11, [
    source("source-a", "Beta Label", { saveResults: false, dailyLimit: 1 }),
    source("source-b", "Alpha Label", { saveResults: true }),
  ]);
  // Reverse the dailyLimit presence without renaming again.
  const rev12 = acceptedList(12, [
    source("source-a", "Beta Label", { saveResults: false }),
    source("source-b", "Alpha Label", { saveResults: false, dailyLimit: 40 }),
  ]);

  const lists = [rev10, rev11, rev12];
  const policy = compareSourceReviewPolicyUnits(lists);
  assert.deepEqual(policy.gaps, []);
  assert.deepEqual(policy.policyTransitions, [
    {
      fromRevision: 10,
      revision: 11,
      sourceId: "source-a",
      dailyLimit: {
        from: { kind: "absent" },
        to: { kind: "value", value: 1 },
      },
    },
    {
      fromRevision: 10,
      revision: 11,
      sourceId: "source-b",
      dailyLimit: {
        from: { kind: "value", value: 1 },
        to: { kind: "absent" },
      },
    },
    {
      fromRevision: 11,
      revision: 12,
      sourceId: "source-a",
      dailyLimit: {
        from: { kind: "value", value: 1 },
        to: { kind: "absent" },
      },
    },
    {
      fromRevision: 11,
      revision: 12,
      sourceId: "source-b",
      saveResults: { from: true, to: false },
      dailyLimit: {
        from: { kind: "absent" },
        to: { kind: "value", value: 40 },
      },
    },
  ]);

  // Verify contract rejects invalid dailyLimit (0) and missing required saveResults.
  assert.throws(() =>
    acceptedList(13, [source("source-a", "Beta Label", { dailyLimit: 0 })]),
  );
  const missingSave = source("source-a", "Beta Label");
  delete missingSave.saveResults;
  assert.throws(() => acceptedList(13, [missingSave]));
});

test("never bridges a missing revision gap with fabricated policy transitions or membership", () => {
  const rev20 = acceptedList(20, [
    source("source-a", "Primary", { saveResults: false, dailyLimit: 10 }),
    source("source-b", "Secondary", { saveResults: true, dailyLimit: 30 }),
  ]);
  // Revision 21 is omitted from the supplied history.
  const rev22 = acceptedList(22, [
    source("source-a", "Secondary", { saveResults: true, dailyLimit: 99 }),
    source("source-b", "Primary", { saveResults: false }),
  ]);
  const rev23 = acceptedList(23, [
    source("source-b", "Primary", { saveResults: false }),
  ]);
  const rev24 = acceptedList(24, [
    source("source-a", "Primary", { saveResults: false, dailyLimit: 15 }),
    source("source-b", "Primary", { saveResults: false }),
  ]);

  const gappedLists = [rev20, rev22, rev23, rev24];
  const policy = compareSourceReviewPolicyUnits(gappedLists);

  assert.deepEqual(policy.gaps, [
    { fromRevision: 20, toRevision: 22, missingRevisions: 1 },
  ]);
  // Nothing is invented across 20 -> 22.
  assert.deepEqual(policy.policyTransitions, []);
  // Adjacent revisions 22 -> 23 and 23 -> 24 still report exact removal and return.
  assert.deepEqual(
    policy.removed.map(({ fromRevision, revision, sourceId }) => [
      fromRevision,
      revision,
      sourceId,
    ]),
    [[22, 23, "source-a"]],
  );
  assert.deepEqual(
    policy.introduced.map(({ fromRevision, revision, sourceId }) => [
      fromRevision,
      revision,
      sourceId,
    ]),
    [[23, 24, "source-a"]],
  );

  // Rename continuity records exact supplied revision boundaries and breaks
  // source-a at the observed absence in revision 23.
  const segments = buildSourceReviewRenameContinuity({
    states: gappedLists.map((list) => stateFrom(list)),
  });
  assert.deepEqual(
    segments.map((segment) => ({
      sourceId: segment.sourceId,
      firstRevision: segment.firstRevision,
      lastRevision: segment.lastRevision,
      revisions: segment.observations.map((obs) => obs.revision),
    })),
    [
      {
        sourceId: "source-a",
        firstRevision: 20,
        lastRevision: 22,
        revisions: [20, 22],
      },
      {
        sourceId: "source-b",
        firstRevision: 20,
        lastRevision: 24,
        revisions: [20, 22],
      },
      {
        sourceId: "source-a",
        firstRevision: 24,
        lastRevision: 24,
        revisions: [24],
      },
    ],
  );
});
