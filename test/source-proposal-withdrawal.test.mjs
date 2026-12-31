import assert from "node:assert/strict";
import test from "node:test";
import {
  acceptSource,
  applySourceUpdate,
} from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  buildSourceProposalWithdrawalReport,
  sourceProposalWithdrawalView,
} from "../packages/picker/src/source-proposal-withdrawal.ts";

const makeSource = (overrides = {}) => ({
  id: "source-a",
  name: "Source A",
  connector: "skillsmp",
  baseUrl: "https://alpha.example",
  enabled: true,
  saveResults: false,
  ...overrides,
});

const makeState = (revision, sources, waiting = []) => ({
  list: { format: 1, revision, sources },
  waiting,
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

test("distinguishes withdrawn new proposal from other outcomes", () => {
  const base = makeState(1, [makeSource()]);
  const proposedNew = makeSource({
    id: "new-catalog",
    name: "New Catalog",
    connector: "skills-directory",
    baseUrl: "https://new.example",
  });

  const rev2 = deepFreeze(
    applySourceUpdate(base, {
      format: 1,
      revision: 2,
      sources: [makeSource(), proposedNew],
    }),
  );
  const rev3 = deepFreeze(
    applySourceUpdate(rev2.state, {
      format: 1,
      revision: 3,
      sources: [makeSource()],
    }),
  );

  const report = buildSourceProposalWithdrawalReport(rev2, rev3);
  assert.equal(report.comparisonStatus, "compared");
  assert.equal(report.inferred, true);
  assert.equal(report.hasRevisionGap, false);
  assert.equal(report.counts.withdrawnNew, 1);
  assert.equal(report.outcomes.length, 1);
  assert.equal(report.outcomes[0].kind, "withdrawn-new");
  assert.equal(report.outcomes[0].id, "new-catalog");
  assert.equal(report.outcomes[0].name, "New Catalog");
  assert.equal(report.outcomes[0].previousActive, null);
  assert.equal(report.outcomes[0].nextProposal, null);
  assert.equal(report.outcomes[0].nextActive, null);
  assert.match(report.outcomes[0].explanation, /never active/i);

  const view = sourceProposalWithdrawalView(rev2, rev3);
  const html = renderNodes(view.body);
  assert.match(html, /New Catalog/);
  assert.match(html, /new-catalog/);
  assert.match(html, /Withdrawn new proposal/);
  assert.doesNotMatch(html, /<form\b|<button\b|<input\b/i);
});

test("distinguishes address change reverted to the active destination", () => {
  const active = makeSource({
    id: "alpha",
    name: "Alpha Catalog",
    connector: "skillsmp",
    baseUrl: "https://alpha.example",
    dailyLimit: 50,
  });
  const base = makeState(1, [active]);
  const rev2 = deepFreeze(
    applySourceUpdate(base, {
      format: 1,
      revision: 2,
      sources: [
        {
          ...active,
          baseUrl: "https://moved.example",
        },
      ],
    }),
  );
  const rev3 = deepFreeze(
    applySourceUpdate(rev2.state, {
      format: 1,
      revision: 3,
      sources: [
        {
          ...active,
          dailyLimit: 25,
        },
      ],
    }),
  );

  const report = buildSourceProposalWithdrawalReport(rev2, rev3);
  assert.equal(report.counts.revertedToActive, 1);
  assert.equal(report.outcomes.length, 1);
  const outcome = report.outcomes[0];
  assert.equal(outcome.kind, "reverted-to-active");
  assert.equal(outcome.previousProposal.baseUrl, "https://moved.example");
  assert.equal(outcome.nextActive.baseUrl, "https://alpha.example");
  assert.deepEqual(outcome.changedFields, ["dailyLimit"]);
  assert.match(outcome.explanation, /reverted to the active destination/i);
  assert.match(outcome.explanation, /dailyLimit/);

  const html = renderNodes(sourceProposalWithdrawalView(rev2, rev3).body);
  assert.match(html, /Reverted to active destination/);
  assert.match(html, /Alpha Catalog \(alpha\)/);
});

test("distinguishes replacement proposal still awaiting review", () => {
  const active = makeSource({
    id: "alpha",
    name: "Alpha Catalog",
    baseUrl: "https://alpha.example",
  });
  const base = makeState(1, [active]);
  const rev2 = deepFreeze(
    applySourceUpdate(base, {
      format: 1,
      revision: 2,
      sources: [
        { ...active, baseUrl: "https://first-move.example" },
        makeSource({
          id: "candidate",
          name: "Candidate",
          connector: "skills.sh",
          baseUrl: "https://candidate-one.example",
        }),
      ],
    }),
  );
  const rev3 = deepFreeze(
    applySourceUpdate(rev2.state, {
      format: 1,
      revision: 3,
      sources: [
        { ...active, baseUrl: "https://second-move.example" },
        makeSource({
          id: "candidate",
          name: "Candidate",
          connector: "skills.sh",
          baseUrl: "https://candidate-two.example",
        }),
      ],
    }),
  );

  const report = buildSourceProposalWithdrawalReport(rev2, rev3);
  assert.equal(report.counts.replacementWaiting, 2);
  const alphaOutcome = report.outcomes.find((item) => item.id === "alpha");
  const candidateOutcome = report.outcomes.find(
    (item) => item.id === "candidate",
  );
  assert.equal(alphaOutcome.kind, "replacement-waiting");
  assert.deepEqual(alphaOutcome.changedFields, ["baseUrl"]);
  assert.equal(
    alphaOutcome.nextProposal.baseUrl,
    "https://second-move.example",
  );
  assert.equal(alphaOutcome.relatedNotice?.kind, "address-changed");
  assert.equal(candidateOutcome.kind, "replacement-waiting");
  assert.equal(candidateOutcome.relatedNotice?.kind, "new-source");
});

test("distinguishes removal of the underlying active source", () => {
  const active = makeSource({
    id: "legacy",
    name: "Legacy Directory",
    connector: "skills-directory",
    baseUrl: "https://legacy.example",
  });
  const base = makeState(1, [active]);
  const rev2 = deepFreeze(
    applySourceUpdate(base, {
      format: 1,
      revision: 2,
      sources: [{ ...active, baseUrl: "https://legacy-v2.example" }],
    }),
  );
  const rev3 = deepFreeze(
    applySourceUpdate(rev2.state, {
      format: 1,
      revision: 3,
      sources: [],
    }),
  );

  const report = buildSourceProposalWithdrawalReport(rev2, rev3);
  assert.equal(report.counts.underlyingSourceRemoved, 1);
  const outcome = report.outcomes[0];
  assert.equal(outcome.kind, "underlying-source-removed");
  assert.equal(outcome.relatedNotice?.kind, "removed");
  assert.equal(outcome.nextActive, null);
  assert.match(outcome.explanation, /underlying active source was removed/i);

  const html = renderNodes(sourceProposalWithdrawalView(rev2, rev3).body);
  assert.match(html, /Underlying active source removed/);
  assert.match(html, /Notice \(removed\)/);
});

test("does not infer withdrawal from a failed update", () => {
  const rev2 = deepFreeze(
    applySourceUpdate(makeState(1, [makeSource()]), {
      format: 1,
      revision: 2,
      sources: [
        makeSource(),
        makeSource({
          id: "waiting-one",
          name: "Waiting One",
          baseUrl: "https://waiting.example",
        }),
      ],
    }),
  );
  const failedRefresh = deepFreeze({
    state: makeState(3, [makeSource()], []),
    notices: [
      {
        kind: "update-failed",
        message: "The source update could not be loaded.",
      },
    ],
  });

  const report = buildSourceProposalWithdrawalReport(rev2, failedRefresh);
  assert.equal(report.comparisonStatus, "update-failed");
  assert.equal(report.inferred, false);
  assert.equal(report.outcomes.length, 0);
  assert.equal(report.counts.withdrawnNew, 0);
  assert.equal(report.stillWaiting.length, 1);
  assert.equal(report.stillWaiting[0].id, "waiting-one");
  assert.match(report.statusMessage, /failed update/i);

  const view = sourceProposalWithdrawalView(rev2, failedRefresh);
  assert.match(view.announcement ?? "", /failed update/i);
  assert.doesNotMatch(renderNodes(view.body), /Withdrawn new proposal/);
});

test("does not infer withdrawal from an unchanged or older revision", () => {
  const rev2 = deepFreeze(
    applySourceUpdate(makeState(1, [makeSource()]), {
      format: 1,
      revision: 2,
      sources: [
        makeSource(),
        makeSource({
          id: "pending",
          name: "Pending",
          baseUrl: "https://pending.example",
        }),
      ],
    }),
  );
  const sameRev = deepFreeze(
    applySourceUpdate(rev2.state, {
      format: 1,
      revision: 2,
      sources: [makeSource()],
    }),
  );
  const unchangedReport = buildSourceProposalWithdrawalReport(rev2, sameRev);
  assert.equal(unchangedReport.comparisonStatus, "unchanged-revision");
  assert.equal(unchangedReport.inferred, false);
  assert.equal(unchangedReport.outcomes.length, 0);

  const olderSnapshot = deepFreeze({
    state: makeState(1, [makeSource()], []),
    notices: [],
  });
  const olderReport = buildSourceProposalWithdrawalReport(rev2, olderSnapshot);
  assert.equal(olderReport.comparisonStatus, "older-revision");
  assert.equal(olderReport.inferred, false);
  assert.equal(olderReport.outcomes.length, 0);
});

test("reports revision gaps explicitly when intermediate revisions are skipped", () => {
  const rev2 = deepFreeze(
    applySourceUpdate(makeState(1, [makeSource()]), {
      format: 1,
      revision: 2,
      sources: [
        makeSource(),
        makeSource({
          id: "short-lived",
          name: "Short Lived",
          baseUrl: "https://short.example",
        }),
      ],
    }),
  );
  const rev5 = deepFreeze(
    applySourceUpdate(rev2.state, {
      format: 1,
      revision: 5,
      sources: [makeSource()],
    }),
  );

  const report = buildSourceProposalWithdrawalReport(rev2, rev5);
  assert.equal(report.comparisonStatus, "compared");
  assert.equal(report.hasRevisionGap, true);
  assert.equal(report.missingRevisions, 2);
  assert.match(report.gapNotice ?? "", /2 intermediate revisions missing/i);
  assert.equal(report.outcomes[0].revisionGap, true);
  assert.match(
    report.outcomes[0].explanation,
    /intermediate changes cannot be verified/i,
  );

  const html = renderNodes(sourceProposalWithdrawalView(rev2, rev5).body);
  assert.match(html, /Revision gap detected/);
});

test("does not infer withdrawal when acceptance and removal may be in a revision gap", () => {
  const baseSource = makeSource();
  const rev2 = deepFreeze(
    applySourceUpdate(makeState(1, [baseSource]), {
      format: 1,
      revision: 2,
      sources: [
        baseSource,
        makeSource({
          id: "short-lived",
          name: "Short Lived",
          baseUrl: "https://short.example",
        }),
      ],
    }),
  );
  const accepted = acceptSource(rev2.state, "short-lived");
  const rev3 = deepFreeze(
    applySourceUpdate(accepted, {
      format: 1,
      revision: 3,
      sources: [baseSource],
    }),
  );
  const rev4 = deepFreeze(
    applySourceUpdate(rev3.state, {
      format: 1,
      revision: 4,
      sources: [baseSource],
    }),
  );

  const report = buildSourceProposalWithdrawalReport(rev2, rev4);
  const outcome = report.outcomes[0];
  assert.equal(report.hasRevisionGap, true);
  assert.equal(report.counts.withdrawnNew, 0);
  assert.equal(report.counts.indeterminate, 1);
  assert.equal(outcome.kind, "indeterminate");
  assert.equal(outcome.inferred, false);
  assert.equal(outcome.relatedNotice, null);
  assert.match(
    outcome.explanation,
    /acceptance or withdrawal.*cannot be determined/i,
  );
  assert.doesNotMatch(
    outcome.explanation,
    /never active|before being accepted/i,
  );
});

test("shows names and identifiers for multiple proposals with similar labels", () => {
  const rev2 = deepFreeze(
    applySourceUpdate(makeState(1, [makeSource()]), {
      format: 1,
      revision: 2,
      sources: [
        makeSource(),
        makeSource({
          id: "catalog-mirror-eu",
          name: "Catalog Mirror",
          connector: "skills-directory",
          baseUrl: "https://eu.example",
        }),
        makeSource({
          id: "catalog-mirror-us",
          name: "catalog mirror",
          connector: "agentskill.sh",
          baseUrl: "https://us.example",
        }),
      ],
    }),
  );
  const rev3 = deepFreeze(
    applySourceUpdate(rev2.state, {
      format: 1,
      revision: 3,
      sources: [
        makeSource(),
        makeSource({
          id: "catalog-mirror-us",
          name: "catalog mirror",
          connector: "agentskill.sh",
          baseUrl: "https://us.example",
        }),
      ],
    }),
  );

  const report = buildSourceProposalWithdrawalReport(rev2, rev3);
  assert.equal(report.hasSimilarLabels, true);
  assert.equal(report.outcomes.length, 1);
  assert.equal(report.outcomes[0].id, "catalog-mirror-eu");
  assert.equal(report.outcomes[0].similarLabelWarning, true);
  assert.equal(report.stillWaiting.length, 1);
  assert.equal(report.stillWaiting[0].id, "catalog-mirror-us");

  const html = renderNodes(sourceProposalWithdrawalView(rev2, rev3).body);
  assert.match(html, /catalog-mirror-eu/);
  assert.match(html, /catalog-mirror-us/);
  assert.match(html, /same display name/i);
  assert.match(html, /Still waiting unchanged/);
});

test("distinguishes locally accepted proposal from withdrawal", () => {
  const rev2 = deepFreeze(
    applySourceUpdate(makeState(1, [makeSource()]), {
      format: 1,
      revision: 2,
      sources: [
        makeSource(),
        makeSource({
          id: "approved-source",
          name: "Approved Source",
          baseUrl: "https://approved.example",
        }),
      ],
    }),
  );
  const accepted = acceptSource(rev2.state, "approved-source");
  const rev3 = deepFreeze(
    applySourceUpdate(accepted, {
      format: 1,
      revision: 3,
      sources: accepted.list.sources,
    }),
  );

  const report = buildSourceProposalWithdrawalReport(rev2, rev3);
  assert.equal(report.counts.acceptedIntoActive, 1);
  assert.equal(report.counts.withdrawnNew, 0);
  assert.equal(report.outcomes[0].kind, "accepted-into-active");
  assert.match(report.outcomes[0].explanation, /not withdrawn/i);
});

test("matches accepted LobeHub proposals by remote availability", () => {
  for (const optIns of [new Set(), new Set(["hub"])]) {
    const active = makeSource({
      id: "hub",
      name: "Hub",
      connector: "lobehub",
      baseUrl: "https://hub-a.example",
    });
    const rev2 = deepFreeze(
      applySourceUpdate(
        makeState(1, [active]),
        {
          format: 1,
          revision: 2,
          sources: [{ ...active, baseUrl: "https://hub-b.example" }],
        },
        optIns,
      ),
    );
    assert.equal(rev2.state.waiting[0].baseUrl, "https://hub-b.example");
    const accepted = acceptSource(rev2.state, "hub", optIns);
    const rev3 = deepFreeze(
      applySourceUpdate(
        accepted,
        {
          format: 1,
          revision: 3,
          sources: [{ ...active, baseUrl: "https://hub-b.example" }],
        },
        optIns,
      ),
    );

    const report = buildSourceProposalWithdrawalReport(rev2, rev3);
    assert.equal(report.counts.acceptedIntoActive, 1);
    assert.equal(report.counts.indeterminate, 0);
    assert.equal(report.outcomes[0].kind, "accepted-into-active");
    assert.deepEqual(report.outcomes[0].changedFields, []);
  }
});

test("reports an accepted proposal removed in a later revision as an active removal", () => {
  const baseSource = makeSource();
  const rev2 = deepFreeze(
    applySourceUpdate(makeState(1, [baseSource]), {
      format: 1,
      revision: 2,
      sources: [
        baseSource,
        makeSource({
          id: "approved-source",
          name: "Approved Source",
          baseUrl: "https://approved.example",
        }),
      ],
    }),
  );
  const accepted = acceptSource(rev2.state, "approved-source");
  const rev3 = deepFreeze(
    applySourceUpdate(accepted, {
      format: 1,
      revision: 3,
      sources: [baseSource],
    }),
  );

  const report = buildSourceProposalWithdrawalReport(rev2, rev3);
  const outcome = report.outcomes[0];
  assert.equal(report.counts.underlyingSourceRemoved, 1);
  assert.equal(report.counts.withdrawnNew, 0);
  assert.equal(outcome.kind, "underlying-source-removed");
  assert.equal(outcome.relatedNotice?.kind, "removed");
  assert.match(outcome.explanation, /accepted locally, then removed/i);
  assert.doesNotMatch(
    outcome.explanation,
    /never active|before being accepted/i,
  );
});
