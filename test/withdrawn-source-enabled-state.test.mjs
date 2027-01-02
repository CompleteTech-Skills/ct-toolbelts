import assert from "node:assert/strict";
import test from "node:test";
import {
  BUILT_IN_SOURCES,
  SOURCE_LIST_URL,
  applySourceUpdate,
  loadSources,
  parseSourceList,
} from "../packages/connectors/src/source-list.ts";
import {
  renderNodes,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  buildSourceProposalWithdrawalReport,
  sourceProposalWithdrawalView,
} from "../packages/picker/src/source-proposal-withdrawal.ts";
import { sourceReviewEnabledChangesView } from "../packages/picker/src/source-review-enabled-changes.ts";

const makeSource = (id, overrides = {}) => ({
  id,
  name: "Shared Catalog",
  connector: "skills.sh",
  baseUrl: `https://${id}.example`,
  enabled: true,
  saveResults: false,
  ...overrides,
});

const makeList = (revision, sources) => ({
  format: 1,
  revision,
  sources,
});

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      deepFreeze(value[key]);
    }
  }
  return value;
}

function createMemoryStore(initialState) {
  let savedText = JSON.stringify(initialState);
  let saveCalls = 0;
  return {
    readSaved: async () => savedText,
    save: async (text) => {
      saveCalls += 1;
      savedText = text;
    },
    getSavedText: () => savedText,
    getSaveCalls: () => saveCalls,
  };
}

async function replayLocalFixture(store, fixtureText, optIns = new Set()) {
  const result = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
    lobehubOptIns: optIns,
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      return fixtureText;
    },
  });
  return deepFreeze(result);
}

function byId(entries, id) {
  return entries.find((entry) => entry.id === id);
}

function sectionAfterHeading(html, heading) {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = html.match(
    new RegExp(`<h2>${escaped}</h2>([\\s\\S]*?)(?=<h2>|$)`),
  );
  return match ? match[1] : "";
}

function outcomeSection(html, label) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = html.match(
    new RegExp(`<section aria-label="${escaped}">([\\s\\S]*?)</section>`),
  );
  return match ? match[1] : "";
}

function assertInformationalView(view) {
  const html = renderNodes(view.body);
  assert.doesNotMatch(html, /<form\b|<button\b|<input\b|<select\b/i);
  const update = renderUpdate(view);
  assert.equal(update.title, view.title);
  assert.equal(update.main, html);
  assert.equal(update.announcement, view.announcement);
  return html;
}

test("follows same-label proposals across offline revisions and reconciles enabled-state and withdrawal views", async (t) => {
  const builtInBefore = structuredClone(BUILT_IN_SOURCES);
  const sharedLabel = "Shared Catalog";

  const unrelatedActive = makeSource("shared-active", {
    name: sharedLabel,
    connector: "skills.sh",
    baseUrl: "https://unrelated-active.example",
    enabled: true,
    saveResults: true,
    dailyLimit: 100,
  });

  const movedOrigin = makeSource("shared-moved", {
    name: sharedLabel,
    connector: "skillsmp",
    baseUrl: "https://moved-origin.example",
    enabled: true,
    saveResults: true,
    dailyLimit: 50,
  });

  const initialState = deepFreeze({
    list: makeList(10, [movedOrigin, unrelatedActive]),
    waiting: [],
  });
  const rev10 = deepFreeze({ state: initialState, notices: [] });
  const store = createMemoryStore(initialState);

  let rev11;
  let rev12;
  let rev13;
  let rev14;
  let rev15;

  await t.test(
    "revision 11: new disabled source stays proposed while destination change flips active enabled status",
    async () => {
      const newDisabled = makeSource("shared-new", {
        name: sharedLabel,
        connector: "skills-directory",
        baseUrl: "https://new-disabled.example",
        enabled: false,
        saveResults: false,
        dailyLimit: 20,
      });
      const movedProposedV1 = makeSource("shared-moved", {
        name: sharedLabel,
        connector: "skillsmp",
        baseUrl: "https://moved-v1.example",
        enabled: false,
        saveResults: false,
        dailyLimit: 30,
      });

      const rev11Fixture = JSON.stringify(
        makeList(11, [newDisabled, movedProposedV1, unrelatedActive]),
      );
      parseSourceList(rev11Fixture);
      rev11 = await replayLocalFixture(store, rev11Fixture);

      // Assert by source identifier what is in effect vs proposed.
      assert.equal(rev11.state.list.revision, 11);
      assert.equal(byId(rev11.state.list.sources, "shared-new"), undefined);
      assert.deepEqual(byId(rev11.state.waiting, "shared-new"), newDisabled);

      assert.deepEqual(byId(rev11.state.list.sources, "shared-moved"), {
        ...movedOrigin,
        enabled: false,
        saveResults: false,
        dailyLimit: 30,
      });
      assert.deepEqual(
        byId(rev11.state.waiting, "shared-moved"),
        movedProposedV1,
      );

      assert.deepEqual(
        byId(rev11.state.list.sources, "shared-active"),
        unrelatedActive,
      );
      assert.equal(byId(rev11.state.waiting, "shared-active"), undefined);

      assert.deepEqual(
        rev11.notices.map(({ kind, id }) => ({ kind, id })),
        [
          { kind: "new-source", id: "shared-new" },
          { kind: "address-changed", id: "shared-moved" },
        ],
      );

      const enabledView = sourceReviewEnabledChangesView({
        before: rev10.state,
        after: rev11.state,
        notices: rev11.notices,
      });
      const enabledHtml = assertInformationalView(enabledView);
      assert.match(
        enabledHtml,
        /Current active set after refresh: 1 source is enabled in revision 11\./,
      );
      const disabledSection = sectionAfterHeading(
        enabledHtml,
        "Became disabled",
      );
      assert.match(
        disabledSection,
        /<strong>Shared Catalog<\/strong> \(<code>shared-moved<\/code>\): became disabled\. Previously: enabled; now: disabled\./,
      );
      assert.doesNotMatch(disabledSection, /shared-new|shared-active/);
      assert.equal(sectionAfterHeading(enabledHtml, "Became enabled"), "");

      const waitingSection = sectionAfterHeading(
        enabledHtml,
        "Waiting proposals (not active)",
      );
      assert.match(
        waitingSection,
        /<code>shared-new<\/code>\): https:\/\/new-disabled\.example/,
      );
      assert.match(
        waitingSection,
        /<code>shared-moved<\/code>\): https:\/\/moved-v1\.example/,
      );
      assert.doesNotMatch(waitingSection, /shared-active/);
      assert.equal(
        enabledView.announcement,
        "1 enabled source in current set, 1 availability or enabled status changes, 2 waiting proposals",
      );

      const withdrawalReport = buildSourceProposalWithdrawalReport(
        rev10,
        rev11,
      );
      assert.equal(withdrawalReport.comparisonStatus, "compared");
      assert.equal(withdrawalReport.inferred, true);
      assert.equal(withdrawalReport.outcomes.length, 0);
      assert.equal(withdrawalReport.stillWaiting.length, 0);
    },
  );

  await t.test(
    "damaged updates preserve the last good state and produce no false withdrawals",
    async () => {
      const savesBefore = store.getSaveCalls();
      const savedBefore = store.getSavedText();
      const damagedFixtures = [
        ["malformed JSON", "{not-valid-json"],
        [
          "unknown connector with script-like field",
          JSON.stringify({
            format: 1,
            revision: 12,
            sources: [
              {
                ...unrelatedActive,
                connector: "custom-code",
                run: "echo bad",
              },
            ],
          }),
        ],
        [
          "non-public local hostname",
          JSON.stringify(
            makeList(12, [
              makeSource("shared-new", {
                name: sharedLabel,
                connector: "skills-directory",
                baseUrl: "https://catalog.local",
                enabled: false,
              }),
              unrelatedActive,
            ]),
          ),
        ],
        [
          "duplicate source identifiers",
          JSON.stringify(makeList(12, [unrelatedActive, unrelatedActive])),
        ],
      ];

      for (const [label, payload] of damagedFixtures) {
        const failed = await replayLocalFixture(store, payload);

        assert.equal(store.getSaveCalls(), savesBefore, `${label}: no save`);
        assert.equal(
          store.getSavedText(),
          savedBefore,
          `${label}: saved copy preserved`,
        );
        assert.deepEqual(
          failed.state,
          rev11.state,
          `${label}: last good state retained`,
        );
        assert.deepEqual(
          failed.notices.map((notice) => notice.kind),
          ["update-failed"],
          `${label}: only update-failed notice`,
        );

        // Assert by ID that in-effect and proposed settings did not shift.
        assert.equal(byId(failed.state.list.sources, "shared-new"), undefined);
        assert.equal(
          byId(failed.state.waiting, "shared-new")?.baseUrl,
          "https://new-disabled.example",
        );
        assert.equal(byId(failed.state.waiting, "shared-new")?.enabled, false);
        assert.equal(
          byId(failed.state.list.sources, "shared-moved")?.baseUrl,
          "https://moved-origin.example",
        );
        assert.equal(
          byId(failed.state.list.sources, "shared-moved")?.enabled,
          false,
        );
        assert.equal(
          byId(failed.state.waiting, "shared-moved")?.baseUrl,
          "https://moved-v1.example",
        );
        assert.equal(
          byId(failed.state.list.sources, "shared-active")?.enabled,
          true,
        );

        const enabledView = sourceReviewEnabledChangesView({
          before: rev11.state,
          after: failed.state,
          notices: failed.notices,
        });
        const enabledHtml = assertInformationalView(enabledView);
        assert.match(
          enabledHtml,
          /Current active set after refresh: 1 source is enabled in revision 11\./,
          label,
        );
        assert.match(
          enabledHtml,
          /No enabled status or availability changes\./,
          label,
        );
        assert.match(
          sectionAfterHeading(
            enabledHtml,
            "Refresh failed; current active set retained",
          ),
          /The source update could not be loaded; the last good list is in use\./,
          label,
        );
        const waitingSection = sectionAfterHeading(
          enabledHtml,
          "Waiting proposals (not active)",
        );
        assert.match(waitingSection, /shared-new/, label);
        assert.match(waitingSection, /shared-moved/, label);
        assert.doesNotMatch(waitingSection, /shared-active/, label);
        assert.match(enabledView.announcement ?? "", /refresh failed/, label);

        const withdrawalReport = buildSourceProposalWithdrawalReport(
          rev11,
          failed,
        );
        assert.equal(withdrawalReport.comparisonStatus, "update-failed", label);
        assert.equal(withdrawalReport.inferred, false, label);
        assert.equal(withdrawalReport.hasSimilarLabels, true, label);
        assert.deepEqual(withdrawalReport.outcomes, [], label);
        assert.deepEqual(
          withdrawalReport.counts,
          {
            withdrawnNew: 0,
            revertedToActive: 0,
            replacementWaiting: 0,
            underlyingSourceRemoved: 0,
            acceptedIntoActive: 0,
            indeterminate: 0,
          },
          label,
        );
        assert.deepEqual(
          withdrawalReport.stillWaiting.map(
            ({ id, baseUrl, enabled, enabledLabel }) => ({
              id,
              baseUrl,
              enabled,
              enabledLabel,
            }),
          ),
          [
            {
              id: "shared-new",
              baseUrl: "https://new-disabled.example",
              enabled: false,
              enabledLabel: "Disabled",
            },
            {
              id: "shared-moved",
              baseUrl: "https://moved-v1.example",
              enabled: false,
              enabledLabel: "Disabled",
            },
          ],
          label,
        );

        const withdrawalView = sourceProposalWithdrawalView(rev11, failed);
        const withdrawalHtml = assertInformationalView(withdrawalView);
        assert.match(
          withdrawalHtml,
          /proposal withdrawal is not inferred from a failed update/i,
          label,
        );
        assert.doesNotMatch(
          withdrawalHtml,
          /Withdrawn new proposal|Reverted to active destination|Underlying active source removed/,
          label,
        );
        assert.match(
          withdrawalView.announcement ?? "",
          /failed update/i,
          label,
        );
      }
    },
  );

  await t.test(
    "revision 12: replacement proposals update waiting entries and flip active enabled status back on",
    async () => {
      const newDisabledV2 = makeSource("shared-new", {
        name: sharedLabel,
        connector: "skills-directory",
        baseUrl: "https://new-disabled-v2.example",
        enabled: false,
        saveResults: false,
        dailyLimit: 20,
      });
      const movedProposedV2 = makeSource("shared-moved", {
        name: sharedLabel,
        connector: "skillsmp",
        baseUrl: "https://moved-v2.example",
        enabled: true,
        saveResults: true,
        dailyLimit: 40,
      });

      rev12 = await replayLocalFixture(
        store,
        JSON.stringify(
          makeList(12, [newDisabledV2, movedProposedV2, unrelatedActive]),
        ),
      );

      // Assert by source identifier which settings are currently in effect vs proposed.
      assert.equal(rev12.state.list.revision, 12);
      assert.equal(byId(rev12.state.list.sources, "shared-new"), undefined);
      assert.deepEqual(byId(rev12.state.waiting, "shared-new"), newDisabledV2);

      // Active shared-moved stays on moved-origin.example with stricter saveResults/dailyLimit,
      // while its flipped enabled: true takes effect immediately.
      assert.deepEqual(byId(rev12.state.list.sources, "shared-moved"), {
        ...movedOrigin,
        enabled: true,
        saveResults: false,
        dailyLimit: 30,
      });
      assert.deepEqual(
        byId(rev12.state.waiting, "shared-moved"),
        movedProposedV2,
      );

      assert.deepEqual(
        byId(rev12.state.list.sources, "shared-active"),
        unrelatedActive,
      );
      assert.equal(byId(rev12.state.waiting, "shared-active"), undefined);

      const enabledView = sourceReviewEnabledChangesView({
        before: rev11.state,
        after: rev12.state,
        notices: rev12.notices,
      });
      const enabledHtml = assertInformationalView(enabledView);
      assert.match(
        enabledHtml,
        /Current active set after refresh: 2 sources are enabled in revision 12\./,
      );
      const becameEnabledSection = sectionAfterHeading(
        enabledHtml,
        "Became enabled",
      );
      assert.match(
        becameEnabledSection,
        /<strong>Shared Catalog<\/strong> \(<code>shared-moved<\/code>\): became enabled\. Previously: disabled; now: enabled\./,
      );
      assert.doesNotMatch(becameEnabledSection, /shared-new|shared-active/);
      assert.equal(sectionAfterHeading(enabledHtml, "Became disabled"), "");

      const waitingSection = sectionAfterHeading(
        enabledHtml,
        "Waiting proposals (not active)",
      );
      assert.match(
        waitingSection,
        /<code>shared-new<\/code>\): https:\/\/new-disabled-v2\.example/,
      );
      assert.match(
        waitingSection,
        /<code>shared-moved<\/code>\): https:\/\/moved-v2\.example/,
      );
      assert.doesNotMatch(waitingSection, /shared-active/);

      const withdrawalReport = buildSourceProposalWithdrawalReport(
        rev11,
        rev12,
      );
      assert.equal(withdrawalReport.comparisonStatus, "compared");
      assert.equal(withdrawalReport.inferred, true);
      assert.equal(withdrawalReport.hasRevisionGap, false);
      assert.equal(withdrawalReport.hasSimilarLabels, true);
      assert.equal(withdrawalReport.counts.replacementWaiting, 2);
      assert.deepEqual(withdrawalReport.stillWaiting, []);
      assert.equal(byId(withdrawalReport.outcomes, "shared-active"), undefined);

      const newOutcome = byId(withdrawalReport.outcomes, "shared-new");
      assert.equal(newOutcome.kind, "replacement-waiting");
      assert.equal(newOutcome.similarLabelWarning, true);
      assert.deepEqual(newOutcome.changedFields, ["baseUrl"]);
      assert.equal(newOutcome.previousActive, null);
      assert.equal(newOutcome.nextActive, null);
      assert.equal(
        newOutcome.previousProposal.baseUrl,
        "https://new-disabled.example",
      );
      assert.equal(newOutcome.previousProposal.enabled, false);
      assert.equal(newOutcome.previousProposal.enabledLabel, "Disabled");
      assert.equal(
        newOutcome.nextProposal.baseUrl,
        "https://new-disabled-v2.example",
      );
      assert.equal(newOutcome.nextProposal.enabled, false);
      assert.equal(newOutcome.nextProposal.enabledLabel, "Disabled");
      assert.equal(newOutcome.relatedNotice?.kind, "new-source");

      const movedOutcome = byId(withdrawalReport.outcomes, "shared-moved");
      assert.equal(movedOutcome.kind, "replacement-waiting");
      assert.equal(movedOutcome.similarLabelWarning, true);
      assert.deepEqual(movedOutcome.changedFields, [
        "baseUrl",
        "enabled",
        "saveResults",
        "dailyLimit",
      ]);
      assert.equal(
        movedOutcome.previousActive.baseUrl,
        "https://moved-origin.example",
      );
      assert.equal(movedOutcome.previousActive.enabled, false);
      assert.equal(movedOutcome.previousActive.enabledLabel, "Disabled");
      assert.equal(
        movedOutcome.nextActive.baseUrl,
        "https://moved-origin.example",
      );
      assert.equal(movedOutcome.nextActive.enabled, true);
      assert.equal(movedOutcome.nextActive.enabledLabel, "Enabled");
      assert.equal(
        movedOutcome.previousProposal.baseUrl,
        "https://moved-v1.example",
      );
      assert.equal(movedOutcome.previousProposal.enabledLabel, "Disabled");
      assert.equal(
        movedOutcome.nextProposal.baseUrl,
        "https://moved-v2.example",
      );
      assert.equal(movedOutcome.nextProposal.enabledLabel, "Enabled");
      assert.equal(movedOutcome.relatedNotice?.kind, "address-changed");

      const withdrawalHtml = assertInformationalView(
        sourceProposalWithdrawalView(rev11, rev12),
      );
      assert.match(withdrawalHtml, /same display name/i);
      const newSection = outcomeSection(
        withdrawalHtml,
        "Shared Catalog (shared-new)",
      );
      assert.match(newSection, /https:\/\/new-disabled\.example/);
      assert.match(newSection, /https:\/\/new-disabled-v2\.example/);
      assert.match(newSection, /Enabled state<\/dt><dd>Disabled<\/dd>/);
      assert.doesNotMatch(newSection, /Current active entry/);

      const movedSection = outcomeSection(
        withdrawalHtml,
        "Shared Catalog (shared-moved)",
      );
      assert.match(movedSection, /https:\/\/moved-origin\.example/);
      assert.match(movedSection, /https:\/\/moved-v1\.example/);
      assert.match(movedSection, /https:\/\/moved-v2\.example/);
      assert.match(
        movedSection,
        /Previous active entry[\s\S]*Enabled state<\/dt><dd>Disabled<\/dd>/,
      );
      assert.match(
        movedSection,
        /Current active entry[\s\S]*Enabled state<\/dt><dd>Enabled<\/dd>/,
      );
      assert.doesNotMatch(withdrawalHtml, /shared-active/);
    },
  );

  await t.test(
    "revision 13: returning to the original destination reverts the proposal and withdraws the new disabled source",
    async () => {
      const movedReturnedDisabled = makeSource("shared-moved", {
        name: sharedLabel,
        connector: "skillsmp",
        baseUrl: "https://moved-origin.example",
        enabled: false,
        saveResults: true,
        dailyLimit: 50,
      });

      // shared-new is omitted (withdrawn before acceptance); shared-moved returns to moved-origin.example.
      rev13 = await replayLocalFixture(
        store,
        JSON.stringify(makeList(13, [movedReturnedDisabled, unrelatedActive])),
      );

      assert.equal(rev13.state.list.revision, 13);
      assert.equal(byId(rev13.state.list.sources, "shared-new"), undefined);
      assert.equal(byId(rev13.state.waiting, "shared-new"), undefined);
      assert.deepEqual(
        byId(rev13.state.list.sources, "shared-moved"),
        movedReturnedDisabled,
      );
      assert.equal(byId(rev13.state.waiting, "shared-moved"), undefined);
      assert.deepEqual(
        byId(rev13.state.list.sources, "shared-active"),
        unrelatedActive,
      );
      assert.deepEqual(rev13.state.waiting, []);
      assert.deepEqual(rev13.notices, []);

      const enabledView = sourceReviewEnabledChangesView({
        before: rev12.state,
        after: rev13.state,
        notices: rev13.notices,
      });
      const enabledHtml = assertInformationalView(enabledView);
      assert.match(
        enabledHtml,
        /Current active set after refresh: 1 source is enabled in revision 13\./,
      );
      const disabledSection = sectionAfterHeading(
        enabledHtml,
        "Became disabled",
      );
      assert.match(
        disabledSection,
        /<strong>Shared Catalog<\/strong> \(<code>shared-moved<\/code>\): became disabled\. Previously: enabled; now: disabled\./,
      );
      assert.doesNotMatch(disabledSection, /shared-new|shared-active/);
      assert.equal(
        sectionAfterHeading(enabledHtml, "Waiting proposals (not active)"),
        "",
      );
      assert.equal(sectionAfterHeading(enabledHtml, "Removals"), "");

      const withdrawalReport = buildSourceProposalWithdrawalReport(
        rev12,
        rev13,
      );
      assert.equal(withdrawalReport.comparisonStatus, "compared");
      assert.equal(withdrawalReport.inferred, true);
      assert.equal(withdrawalReport.hasRevisionGap, false);
      assert.equal(withdrawalReport.hasSimilarLabels, true);
      assert.deepEqual(withdrawalReport.counts, {
        withdrawnNew: 1,
        revertedToActive: 1,
        replacementWaiting: 0,
        underlyingSourceRemoved: 0,
        acceptedIntoActive: 0,
        indeterminate: 0,
      });
      assert.deepEqual(withdrawalReport.stillWaiting, []);
      assert.equal(byId(withdrawalReport.outcomes, "shared-active"), undefined);

      const withdrawnNew = byId(withdrawalReport.outcomes, "shared-new");
      assert.equal(withdrawnNew.kind, "withdrawn-new");
      assert.equal(withdrawnNew.previousActive, null);
      assert.equal(withdrawnNew.nextActive, null);
      assert.equal(withdrawnNew.nextProposal, null);
      assert.equal(withdrawnNew.previousProposal.enabled, false);
      assert.equal(withdrawnNew.previousProposal.enabledLabel, "Disabled");
      assert.equal(
        withdrawnNew.previousProposal.baseUrl,
        "https://new-disabled-v2.example",
      );
      assert.equal(withdrawnNew.relatedNotice, null);
      assert.match(withdrawnNew.explanation, /never active/i);

      const reverted = byId(withdrawalReport.outcomes, "shared-moved");
      assert.equal(reverted.kind, "reverted-to-active");
      assert.equal(
        reverted.previousProposal.baseUrl,
        "https://moved-v2.example",
      );
      assert.equal(reverted.previousProposal.enabled, true);
      assert.equal(reverted.previousProposal.enabledLabel, "Enabled");
      assert.equal(
        reverted.previousActive.baseUrl,
        "https://moved-origin.example",
      );
      assert.equal(reverted.previousActive.enabled, true);
      assert.equal(reverted.nextProposal, null);
      assert.equal(reverted.nextActive.baseUrl, "https://moved-origin.example");
      assert.equal(reverted.nextActive.enabled, false);
      assert.equal(reverted.nextActive.enabledLabel, "Disabled");
      assert.deepEqual(reverted.changedFields, [
        "enabled",
        "saveResults",
        "dailyLimit",
      ]);
      assert.match(reverted.explanation, /reverted to the active destination/i);
      assert.match(reverted.explanation, /enabled/);

      const withdrawalHtml = assertInformationalView(
        sourceProposalWithdrawalView(rev12, rev13),
      );
      const withdrawnNewSection = outcomeSection(
        withdrawalHtml,
        "Shared Catalog (shared-new)",
      );
      assert.match(
        withdrawnNewSection,
        /Shared Catalog \(shared-new\) — Withdrawn new proposal/,
      );
      assert.match(
        withdrawnNewSection,
        /Enabled state<\/dt><dd>Disabled<\/dd>/,
      );
      assert.doesNotMatch(withdrawnNewSection, /Current active entry/);

      const revertedSection = outcomeSection(
        withdrawalHtml,
        "Shared Catalog (shared-moved)",
      );
      assert.match(
        revertedSection,
        /Shared Catalog \(shared-moved\) — Reverted to active destination/,
      );
      assert.match(
        revertedSection,
        /Previous waiting proposal[\s\S]*https:\/\/moved-v2\.example[\s\S]*Enabled state<\/dt><dd>Enabled<\/dd>/,
      );
      assert.match(
        revertedSection,
        /Current active entry[\s\S]*https:\/\/moved-origin\.example[\s\S]*Enabled state<\/dt><dd>Disabled<\/dd>/,
      );
      assert.doesNotMatch(withdrawalHtml, /shared-active/);
    },
  );

  await t.test(
    "revisions 14 to 15: removing the active entry reports removal separately from enabled transitions",
    async () => {
      const movedProposedV3 = makeSource("shared-moved", {
        name: sharedLabel,
        connector: "skillsmp",
        baseUrl: "https://moved-v3.example",
        enabled: true,
        saveResults: false,
        dailyLimit: 25,
      });

      // Revision 14 re-introduces a destination proposal for shared-moved that flips it back to enabled.
      rev14 = await replayLocalFixture(
        store,
        JSON.stringify(makeList(14, [movedProposedV3, unrelatedActive])),
      );

      assert.equal(
        byId(rev14.state.list.sources, "shared-moved")?.baseUrl,
        "https://moved-origin.example",
      );
      assert.equal(
        byId(rev14.state.list.sources, "shared-moved")?.enabled,
        true,
      );
      assert.equal(
        byId(rev14.state.waiting, "shared-moved")?.baseUrl,
        "https://moved-v3.example",
      );

      const rev14EnabledHtml = assertInformationalView(
        sourceReviewEnabledChangesView({
          before: rev13.state,
          after: rev14.state,
          notices: rev14.notices,
        }),
      );
      assert.match(
        rev14EnabledHtml,
        /Current active set after refresh: 2 sources are enabled in revision 14\./,
      );
      assert.match(
        sectionAfterHeading(rev14EnabledHtml, "Became enabled"),
        /shared-moved/,
      );
      assert.match(
        sectionAfterHeading(rev14EnabledHtml, "Waiting proposals (not active)"),
        /<code>shared-moved<\/code>\): https:\/\/moved-v3\.example/,
      );

      // Revision 15 removes shared-moved completely; only unrelated shared-active stays.
      rev15 = await replayLocalFixture(
        store,
        JSON.stringify(makeList(15, [unrelatedActive])),
      );

      assert.equal(rev15.state.list.revision, 15);
      assert.equal(byId(rev15.state.list.sources, "shared-moved"), undefined);
      assert.deepEqual(rev15.state.waiting, []);
      assert.deepEqual(
        byId(rev15.state.list.sources, "shared-active"),
        unrelatedActive,
      );
      assert.deepEqual(
        rev15.notices.map(({ kind, id }) => ({ kind, id })),
        [{ kind: "removed", id: "shared-moved" }],
      );

      const rev15EnabledView = sourceReviewEnabledChangesView({
        before: rev14.state,
        after: rev15.state,
        notices: rev15.notices,
      });
      const rev15EnabledHtml = assertInformationalView(rev15EnabledView);
      assert.match(
        rev15EnabledHtml,
        /Current active set after refresh: 1 source is enabled in revision 15\./,
      );
      assert.match(
        rev15EnabledHtml,
        /No enabled status or availability changes\./,
      );
      assert.equal(
        sectionAfterHeading(rev15EnabledHtml, "Became disabled"),
        "",
      );
      assert.equal(
        sectionAfterHeading(rev15EnabledHtml, "Waiting proposals (not active)"),
        "",
      );
      const removalsSection = sectionAfterHeading(rev15EnabledHtml, "Removals");
      assert.match(
        removalsSection,
        /<code>shared-moved<\/code>: Source Shared Catalog was removed\./,
      );
      assert.doesNotMatch(removalsSection, /shared-active|shared-new/);
      assert.equal(
        rev15EnabledView.announcement,
        "1 enabled source in current set, 1 removals",
      );

      const withdrawalReport = buildSourceProposalWithdrawalReport(
        rev14,
        rev15,
      );
      assert.equal(withdrawalReport.comparisonStatus, "compared");
      assert.equal(withdrawalReport.inferred, true);
      assert.deepEqual(withdrawalReport.counts, {
        withdrawnNew: 0,
        revertedToActive: 0,
        replacementWaiting: 0,
        underlyingSourceRemoved: 1,
        acceptedIntoActive: 0,
        indeterminate: 0,
      });
      assert.equal(withdrawalReport.outcomes.length, 1);

      const removedOutcome = withdrawalReport.outcomes[0];
      assert.equal(removedOutcome.id, "shared-moved");
      assert.equal(removedOutcome.kind, "underlying-source-removed");
      assert.equal(
        removedOutcome.previousProposal.baseUrl,
        "https://moved-v3.example",
      );
      assert.equal(removedOutcome.previousProposal.enabled, true);
      assert.equal(removedOutcome.previousProposal.enabledLabel, "Enabled");
      assert.equal(
        removedOutcome.previousActive.baseUrl,
        "https://moved-origin.example",
      );
      assert.equal(removedOutcome.previousActive.enabled, true);
      assert.equal(removedOutcome.nextProposal, null);
      assert.equal(removedOutcome.nextActive, null);
      assert.equal(removedOutcome.relatedNotice?.kind, "removed");
      assert.equal(removedOutcome.relatedNotice?.id, "shared-moved");
      assert.match(
        removedOutcome.explanation,
        /underlying active source was removed/i,
      );

      const withdrawalHtml = assertInformationalView(
        sourceProposalWithdrawalView(rev14, rev15),
      );
      const removedSection = outcomeSection(
        withdrawalHtml,
        "Shared Catalog (shared-moved)",
      );
      assert.match(
        removedSection,
        /Shared Catalog \(shared-moved\) — Underlying active source removed/,
      );
      assert.match(
        removedSection,
        /Notice \(removed\): Source Shared Catalog was removed\./,
      );
      assert.match(
        removedSection,
        /Previous active entry[\s\S]*https:\/\/moved-origin\.example[\s\S]*Enabled state<\/dt><dd>Enabled<\/dd>/,
      );
      assert.doesNotMatch(removedSection, /Current active entry/);
      assert.doesNotMatch(withdrawalHtml, /shared-active/);
    },
  );

  assert.deepEqual(BUILT_IN_SOURCES, builtInBefore);
});

test("reconciles local opt-in disabled state for lobehub destination proposals across failure and reversion", async () => {
  const builtInBefore = structuredClone(BUILT_IN_SOURCES);
  const sharedLabel = "Hub Mirror";
  const optIns = new Set();

  const unrelatedActive = makeSource("hub-active", {
    name: sharedLabel,
    connector: "skills.sh",
    baseUrl: "https://hub-unrelated.example",
    enabled: true,
  });
  const hubOrigin = makeSource("hub-moved", {
    name: sharedLabel,
    connector: "lobehub",
    baseUrl: "https://hub-origin.example",
    enabled: false,
  });

  const rev20 = deepFreeze({
    state: {
      list: makeList(20, [hubOrigin, unrelatedActive]),
      waiting: [],
      lobehubAvailability: { "hub-moved": false },
    },
    notices: [],
  });
  const store = createMemoryStore(rev20.state);

  // Revision 21: new disabled source + lobehub destination proposal that flips remote availability to true without local opt-in.
  const hubNewDisabled = makeSource("hub-new", {
    name: sharedLabel,
    connector: "skills-directory",
    baseUrl: "https://hub-new.example",
    enabled: false,
  });
  const hubMovedProposal = makeSource("hub-moved", {
    name: sharedLabel,
    connector: "lobehub",
    baseUrl: "https://hub-moved-v1.example",
    enabled: true,
  });
  const rev21 = await replayLocalFixture(
    store,
    JSON.stringify(
      makeList(21, [hubNewDisabled, hubMovedProposal, unrelatedActive]),
    ),
    optIns,
  );

  // Active hub-moved stays disabled locally at hub-origin.example while remote availability is true.
  assert.equal(
    byId(rev21.state.list.sources, "hub-moved")?.baseUrl,
    "https://hub-origin.example",
  );
  assert.equal(byId(rev21.state.list.sources, "hub-moved")?.enabled, false);
  assert.equal(rev21.state.lobehubAvailability?.["hub-moved"], true);
  assert.equal(byId(rev21.state.list.sources, "hub-new"), undefined);
  assert.equal(byId(rev21.state.list.sources, "hub-active")?.enabled, true);
  assert.equal(
    byId(rev21.state.waiting, "hub-moved")?.baseUrl,
    "https://hub-moved-v1.example",
  );
  assert.equal(byId(rev21.state.waiting, "hub-moved")?.enabled, true);
  assert.equal(byId(rev21.state.waiting, "hub-new")?.enabled, false);

  const rev21EnabledHtml = assertInformationalView(
    sourceReviewEnabledChangesView({
      before: rev20.state,
      after: rev21.state,
      notices: rev21.notices,
    }),
  );
  assert.match(
    rev21EnabledHtml,
    /Current active set after refresh: 1 source is enabled in revision 21\./,
  );
  assert.equal(sectionAfterHeading(rev21EnabledHtml, "Became enabled"), "");
  assert.match(
    sectionAfterHeading(rev21EnabledHtml, "Available again"),
    /<code>hub-moved<\/code>\): available again, but still disabled locally\./,
  );

  // Failed refresh preserves lobehubAvailability and produces no false withdrawal.
  const failed = await replayLocalFixture(store, "{truncated", optIns);
  assert.deepEqual(failed.state, rev21.state);
  const failedReport = buildSourceProposalWithdrawalReport(rev21, failed, {
    optIns,
  });
  assert.equal(failedReport.comparisonStatus, "update-failed");
  assert.equal(failedReport.inferred, false);
  assert.deepEqual(failedReport.outcomes, []);
  assert.deepEqual(
    failedReport.stillWaiting.map(({ id, enabledLabel }) => ({
      id,
      enabledLabel,
    })),
    [
      { id: "hub-new", enabledLabel: "Disabled" },
      {
        id: "hub-moved",
        enabledLabel: "Disabled by default (separate opt-in required)",
      },
    ],
  );

  // Revision 22: revert hub-moved to hub-origin.example (still remotely available, locally disabled) and withdraw hub-new.
  const rev22 = await replayLocalFixture(
    store,
    JSON.stringify(
      makeList(22, [{ ...hubOrigin, enabled: true }, unrelatedActive]),
    ),
    optIns,
  );
  assert.equal(byId(rev22.state.list.sources, "hub-moved")?.enabled, false);
  assert.equal(rev22.state.lobehubAvailability?.["hub-moved"], true);
  assert.deepEqual(rev22.state.waiting, []);

  const rev22EnabledHtml = assertInformationalView(
    sourceReviewEnabledChangesView({
      before: rev21.state,
      after: rev22.state,
      notices: rev22.notices,
    }),
  );
  assert.match(
    rev22EnabledHtml,
    /Current active set after refresh: 1 source is enabled in revision 22\./,
  );
  assert.match(rev22EnabledHtml, /No enabled status or availability changes\./);

  const rev22Withdrawal = buildSourceProposalWithdrawalReport(rev21, rev22, {
    optIns,
  });
  assert.equal(rev22Withdrawal.counts.withdrawnNew, 1);
  assert.equal(rev22Withdrawal.counts.revertedToActive, 1);
  const hubOutcome = byId(rev22Withdrawal.outcomes, "hub-moved");
  assert.equal(hubOutcome.kind, "reverted-to-active");
  assert.equal(
    hubOutcome.previousProposal.enabledLabel,
    "Disabled by default (separate opt-in required)",
  );
  assert.equal(hubOutcome.nextActive.enabled, false);
  assert.equal(hubOutcome.nextActive.enabledLabel, "Disabled");
  assert.deepEqual(hubOutcome.changedFields, []);

  const rev22WithdrawalHtml = assertInformationalView(
    sourceProposalWithdrawalView(rev21, rev22, { optIns }),
  );
  const hubSection = outcomeSection(
    rev22WithdrawalHtml,
    "Hub Mirror (hub-moved)",
  );
  assert.match(
    hubSection,
    /Previous waiting proposal[\s\S]*Disabled by default \(separate opt-in required\)/,
  );
  assert.match(
    hubSection,
    /Current active entry[\s\S]*Enabled state<\/dt><dd>Disabled<\/dd>/,
  );
  assert.doesNotMatch(rev22WithdrawalHtml, /hub-active/);

  assert.deepEqual(BUILT_IN_SOURCES, builtInBefore);
});

test("unchanged revision, older revision, and failed refresh snapshots never infer false withdrawals", () => {
  const active = makeSource("steady-active", {
    name: "Shared Catalog",
    baseUrl: "https://steady-active.example",
    enabled: true,
  });
  const pendingDisabled = makeSource("steady-new", {
    name: "Shared Catalog",
    connector: "skills-directory",
    baseUrl: "https://steady-new.example",
    enabled: false,
  });

  const rev30 = deepFreeze(
    applySourceUpdate(
      { list: makeList(29, [active]), waiting: [] },
      makeList(30, [active, pendingDisabled]),
    ),
  );

  const unchanged = deepFreeze(
    applySourceUpdate(rev30.state, makeList(30, [active])),
  );
  const unchangedReport = buildSourceProposalWithdrawalReport(rev30, unchanged);
  assert.equal(unchangedReport.comparisonStatus, "unchanged-revision");
  assert.equal(unchangedReport.inferred, false);
  assert.deepEqual(unchangedReport.outcomes, []);
  assert.deepEqual(
    unchangedReport.stillWaiting.map((entry) => entry.id),
    ["steady-new"],
  );
  const unchangedHtml = assertInformationalView(
    sourceReviewEnabledChangesView({
      before: rev30.state,
      after: unchanged.state,
      notices: unchanged.notices,
    }),
  );
  assert.match(unchangedHtml, /No enabled status or availability changes\./);
  assert.match(
    sectionAfterHeading(unchangedHtml, "Waiting proposals (not active)"),
    /steady-new/,
  );

  const older = deepFreeze({
    state: { list: makeList(29, [active]), waiting: [] },
    notices: [],
  });
  const olderReport = buildSourceProposalWithdrawalReport(rev30, older);
  assert.equal(olderReport.comparisonStatus, "older-revision");
  assert.equal(olderReport.inferred, false);
  assert.deepEqual(olderReport.outcomes, []);
  assert.deepEqual(
    olderReport.stillWaiting.map((entry) => entry.id),
    ["steady-new"],
  );

  const failedWithDroppedWaiting = deepFreeze({
    state: { list: makeList(31, [active]), waiting: [] },
    notices: [
      {
        kind: "update-failed",
        message:
          "The source update could not be loaded; the last good list is in use.",
      },
    ],
  });
  const failedReport = buildSourceProposalWithdrawalReport(
    rev30,
    failedWithDroppedWaiting,
  );
  assert.equal(failedReport.comparisonStatus, "update-failed");
  assert.equal(failedReport.inferred, false);
  assert.deepEqual(failedReport.outcomes, []);
  assert.deepEqual(
    failedReport.stillWaiting.map(({ id, enabledLabel }) => ({
      id,
      enabledLabel,
    })),
    [{ id: "steady-new", enabledLabel: "Disabled" }],
  );
});
