import assert from "node:assert/strict";
import test from "node:test";
import {
  applySourceUpdate,
  BUILT_IN_SOURCES,
  loadSources,
} from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { sourceReviewEnabledChangesView } from "../packages/picker/src/source-review-enabled-changes.ts";
import { compareSourceReviewPolicyUnits } from "../packages/picker/src/source-review-policy-units.ts";

const builtInSnapshot = structuredClone(BUILT_IN_SOURCES);

function list(revision, sources) {
  return { format: 1, revision, sources: structuredClone(sources) };
}

function source(id, patch = {}) {
  return {
    id,
    name: "Synthetic Catalog",
    connector: "skillsmp",
    baseUrl: `https://${id}.example`,
    enabled: false,
    saveResults: false,
    dailyLimit: 25,
    ...patch,
  };
}

function render(view) {
  return renderNodes(view.body);
}

test("policy units track daily limit and saving changes while disabled without inventing a limit on re-enable", () => {
  const control = source("control-source", {
    name: "Control Directory",
    connector: "skills-directory",
    enabled: true,
    saveResults: false,
  });
  delete control.dailyLimit;

  const rev1 = list(1, [source("synthetic-catalog"), control]);
  const rev2 = list(2, [
    source("synthetic-catalog", { dailyLimit: 10, saveResults: false }),
    control,
  ]);
  const rev3 = list(3, [
    source("synthetic-catalog", { dailyLimit: 10, saveResults: true }),
    control,
  ]);
  const withoutLimit = source("synthetic-catalog", { saveResults: true });
  delete withoutLimit.dailyLimit;
  const rev4 = list(4, [withoutLimit, control]);
  const rev5 = list(5, [{ ...withoutLimit, enabled: true }, control]);

  const states = [{ list: rev1, waiting: [] }];
  for (const nextList of [rev2, rev3, rev4, rev5]) {
    const applied = applySourceUpdate(states.at(-1), nextList);
    assert.deepEqual(applied.notices, []);
    states.push(applied.state);
  }

  // Adjacent revisions: policy edits occur while disabled; enabling alone emits none.
  const adjacentCases = [
    {
      index: 0,
      policyTransitions: [
        {
          fromRevision: 1,
          revision: 2,
          sourceId: "synthetic-catalog",
          dailyLimit: {
            from: { kind: "value", value: 25 },
            to: { kind: "value", value: 10 },
          },
        },
      ],
      expectEnabledChange: false,
    },
    {
      index: 1,
      policyTransitions: [
        {
          fromRevision: 2,
          revision: 3,
          sourceId: "synthetic-catalog",
          saveResults: { from: false, to: true },
        },
      ],
      expectEnabledChange: false,
    },
    {
      index: 2,
      policyTransitions: [
        {
          fromRevision: 3,
          revision: 4,
          sourceId: "synthetic-catalog",
          dailyLimit: {
            from: { kind: "value", value: 10 },
            to: { kind: "absent" },
          },
        },
      ],
      expectEnabledChange: false,
    },
    {
      index: 3,
      policyTransitions: [],
      expectEnabledChange: true,
    },
  ];

  for (const item of adjacentCases) {
    const before = states[item.index];
    const after = states[item.index + 1];
    const units = compareSourceReviewPolicyUnits([before.list, after.list]);
    assert.deepEqual(units.gaps, []);
    assert.deepEqual(units.introduced, []);
    assert.deepEqual(units.removed, []);
    assert.deepEqual(units.policyTransitions, item.policyTransitions);

    const view = sourceReviewEnabledChangesView({ before, after });
    const html = render(view);
    if (item.expectEnabledChange) {
      assert.match(html, /2 sources are enabled in revision 5/);
      assert.match(
        html,
        /Became enabled[\s\S]*Synthetic Catalog<\/strong> \(<code>synthetic-catalog<\/code>\): became enabled/,
      );
      assert.match(html, /Previously: disabled; now: enabled/);
      assert.doesNotMatch(html, /control-source/);
      assert.match(
        view.announcement,
        /1 availability or enabled status changes/,
      );
    } else {
      assert.match(
        html,
        new RegExp(`1 source is enabled in revision ${after.list.revision}`),
      );
      assert.match(html, /No enabled status or availability changes/);
      assert.doesNotMatch(html, /Became enabled|Became disabled/);
    }
  }

  // Full contiguous history records every policy transition while disabled and none on re-enable.
  const fullUnits = compareSourceReviewPolicyUnits(
    states.map((entry) => entry.list),
  );
  assert.deepEqual(fullUnits.gaps, []);
  assert.deepEqual(fullUnits.introduced, []);
  assert.deepEqual(fullUnits.removed, []);
  assert.deepEqual(
    fullUnits.policyTransitions.map((entry) => [
      entry.fromRevision,
      entry.revision,
      entry.sourceId,
    ]),
    [
      [1, 2, "synthetic-catalog"],
      [2, 3, "synthetic-catalog"],
      [3, 4, "synthetic-catalog"],
    ],
  );

  // Full catch-up interval view shows the re-enablement tied to revision 5 and source ID.
  const catchupView = sourceReviewEnabledChangesView({
    before: states[0],
    after: states[4],
  });
  const catchupHtml = render(catchupView);
  assert.match(catchupHtml, /2 sources are enabled in revision 5/);
  assert.match(
    catchupHtml,
    /Became enabled[\s\S]*synthetic-catalog[\s\S]*Previously: disabled; now: enabled/,
  );
  assert.doesNotMatch(catchupHtml, /Became disabled|control-source/);

  // Comparing only start and end reports the missing intermediate revisions without inventing changes.
  const intervalUnits = compareSourceReviewPolicyUnits([
    states[0].list,
    states[4].list,
  ]);
  assert.deepEqual(intervalUnits, {
    policyTransitions: [],
    introduced: [],
    removed: [],
    gaps: [{ fromRevision: 1, toRevision: 5, missingRevisions: 3 }],
  });

  assert.deepEqual(BUILT_IN_SOURCES, builtInSnapshot);
});

test("damaged intermediate copy falls back to last good disabled state before clean re-enable", async () => {
  const lastGood = {
    list: list(3, [
      source("synthetic-catalog", {
        enabled: false,
        saveResults: true,
        dailyLimit: 10,
      }),
      source("control-source", {
        name: "Control Directory",
        connector: "skills-directory",
        enabled: true,
        saveResults: false,
      }),
    ]),
    waiting: [],
  };

  let saved = JSON.stringify(lastGood);
  let saveCalls = 0;
  const fallback = await loadSources({
    readSaved: async () => saved,
    save: async (text) => {
      saveCalls += 1;
      saved = text;
    },
    fetchText: async () => "{ damaged revision 4",
  });

  assert.equal(saveCalls, 0);
  assert.deepEqual(fallback.state, lastGood);
  assert.ok(fallback.notices.some((notice) => notice.kind === "update-failed"));

  // Non-increasing revision confirms no intermediate revision was accepted.
  assert.throws(
    () => compareSourceReviewPolicyUnits([lastGood.list, fallback.state.list]),
    /strictly increasing/,
  );

  const fallbackView = sourceReviewEnabledChangesView({
    before: lastGood,
    after: fallback.state,
    notices: fallback.notices,
  });
  const fallbackHtml = render(fallbackView);
  assert.match(
    fallbackHtml,
    /Current active set after refresh: 1 source is enabled in revision 3/,
  );
  assert.match(fallbackHtml, /Refresh failed; current active set retained/);
  assert.match(fallbackHtml, /No enabled status or availability changes/);
  assert.doesNotMatch(fallbackHtml, /Became enabled|Became disabled/);
  assert.match(fallbackView.announcement, /refresh failed/);

  // Re-enabling in the next valid revision preserves the existing limit without inventing a change.
  const recoveredList = list(4, [
    source("synthetic-catalog", {
      enabled: true,
      saveResults: true,
      dailyLimit: 10,
    }),
    source("control-source", {
      name: "Control Directory",
      connector: "skills-directory",
      enabled: true,
      saveResults: false,
    }),
  ]);
  const recovered = await loadSources({
    readSaved: async () => saved,
    save: async (text) => {
      saveCalls += 1;
      saved = text;
    },
    fetchText: async () => JSON.stringify(recoveredList),
  });

  assert.equal(saveCalls, 1);
  assert.deepEqual(recovered.notices, []);
  const postFallbackUnits = compareSourceReviewPolicyUnits([
    fallback.state.list,
    recovered.state.list,
  ]);
  assert.deepEqual(postFallbackUnits, {
    policyTransitions: [],
    introduced: [],
    removed: [],
    gaps: [],
  });

  const postFallbackHtml = render(
    sourceReviewEnabledChangesView({
      before: fallback.state,
      after: recovered.state,
    }),
  );
  assert.match(postFallbackHtml, /2 sources are enabled in revision 4/);
  assert.match(
    postFallbackHtml,
    /Became enabled[\s\S]*synthetic-catalog[\s\S]*Previously: disabled; now: enabled/,
  );

  // An invalid daily limit payload also falls back cleanly to revision 4.
  const invalidLimit = await loadSources({
    readSaved: async () => saved,
    save: async (text) => {
      saveCalls += 1;
      saved = text;
    },
    fetchText: async () =>
      JSON.stringify(
        list(5, [
          source("synthetic-catalog", {
            enabled: true,
            saveResults: true,
            dailyLimit: -5,
          }),
          source("control-source", {
            name: "Control Directory",
            connector: "skills-directory",
            enabled: true,
            saveResults: false,
          }),
        ]),
      ),
  });
  assert.equal(saveCalls, 1);
  assert.deepEqual(invalidLimit.state, recovered.state);
  assert.ok(
    invalidLimit.notices.some((notice) => notice.kind === "update-failed"),
  );

  assert.deepEqual(BUILT_IN_SOURCES, builtInSnapshot);
});

test("lobehub policy edits while remotely unavailable do not invent changes when availability returns", () => {
  const before = {
    list: list(10, [
      source("market-entry", {
        name: "Market Catalog",
        connector: "lobehub",
        enabled: false,
        saveResults: false,
        dailyLimit: 20,
      }),
    ]),
    waiting: [],
    lobehubAvailability: { "market-entry": false },
  };
  const edited = applySourceUpdate(
    before,
    list(11, [
      source("market-entry", {
        name: "Market Catalog",
        connector: "lobehub",
        enabled: false,
        saveResults: true,
        dailyLimit: 8,
      }),
    ]),
  ).state;
  const availableAgain = applySourceUpdate(
    edited,
    list(12, [
      source("market-entry", {
        name: "Market Catalog",
        connector: "lobehub",
        enabled: true,
        saveResults: true,
        dailyLimit: 8,
      }),
    ]),
  ).state;

  const units = compareSourceReviewPolicyUnits([
    before.list,
    edited.list,
    availableAgain.list,
  ]);
  assert.deepEqual(units.policyTransitions, [
    {
      fromRevision: 10,
      revision: 11,
      sourceId: "market-entry",
      saveResults: { from: false, to: true },
      dailyLimit: {
        from: { kind: "value", value: 20 },
        to: { kind: "value", value: 8 },
      },
    },
  ]);

  const recoveryHtml = render(
    sourceReviewEnabledChangesView({ before: edited, after: availableAgain }),
  );
  assert.match(
    recoveryHtml,
    /Available again[\s\S]*market-entry[\s\S]*still disabled locally/,
  );
  assert.match(recoveryHtml, /0 sources are enabled in revision 12/);
  assert.doesNotMatch(recoveryHtml, /Became enabled|Became disabled/);

  assert.deepEqual(BUILT_IN_SOURCES, builtInSnapshot);
});
