import assert from "node:assert/strict";
import test from "node:test";
import {
  applySourceUpdate,
  loadSources,
} from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  ACCEPT_SOURCE_ACTION,
  sourceEntryDigest,
} from "../packages/picker/src/source-review-actions.ts";
import {
  buildSharedDestinationReport,
  sourceReviewSharedDestinationView,
} from "../packages/picker/src/source-review-shared-destination.ts";
import {
  buildRevisionCatchup,
  resolveCatchupReviewAction,
  sourceReviewRevisionCatchupView,
} from "../packages/picker/src/source-review-revision-catchup.ts";

const entry = (id, name, baseUrl, connector = "skillsmp") => ({
  id,
  name,
  connector,
  baseUrl,
  enabled: true,
  saveResults: false,
});

function snapshot(state, notices = []) {
  return { state: structuredClone(state), notices: structuredClone(notices) };
}

function formsIn(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) formsIn(child, out);
    return out;
  }
  if (node.tag === "form") {
    const fields = {};
    const visit = (child) => {
      if (!child || typeof child !== "object") return;
      if (child.tag === "input" && child.attrs?.type === "hidden") {
        const name = child.attrs.name;
        (fields[name] ??= []).push(child.attrs.value);
      }
      for (const nested of child.children ?? []) visit(nested);
    };
    visit(node);
    out.push(fields);
  } else {
    for (const child of node.children ?? []) formsIn(child, out);
  }
  return out;
}

function update(state, revision, sources) {
  return applySourceUpdate(state, { format: 1, revision, sources }).state;
}

test("shared destination history survives a failed intervening update and keeps review targets current", async () => {
  const shared = "https://shared.example";
  const alpha = entry("alpha", "Alpha Catalog", shared);
  const beta = entry("beta", "Beta Catalog", shared, "skills-directory");
  const start = {
    list: { format: 1, revision: 1, sources: [alpha, beta] },
    waiting: [],
  };
  const reviewed = snapshot(start);
  const initialReport = buildSharedDestinationReport(start);
  assert.equal(initialReport.revision, 1);
  assert.deepEqual(
    start.list.sources.map((item) => item.baseUrl),
    [shared, shared],
  );
  assert.equal(start.waiting.length, 0);

  const moved = entry("alpha", "Alpha Catalog", "https://moved.example");
  const gamma = entry(
    "gamma",
    "Gamma Catalog",
    "https://gamma.example",
    "agentskill.sh",
  );
  const rev2State = update(start, 2, [moved, beta, gamma]);
  const rev2 = snapshot(rev2State, [
    { kind: "address-changed", id: "alpha", message: "Alpha moved." },
    { kind: "new-source", id: "gamma", message: "Gamma is new." },
  ]);

  const rev2Report = buildSharedDestinationReport(rev2State);
  assert.equal(rev2Report.revision, 2);
  assert.deepEqual(
    rev2State.list.sources.map((item) => item.id),
    ["alpha", "beta"],
  );
  assert.deepEqual(
    rev2State.waiting.map((item) => item.id),
    ["alpha", "gamma"],
  );
  assert.equal(
    rev2Report.proposals.find((item) => item.proposal.id === "alpha")
      .hasSharedDestination,
    false,
  );
  assert.equal(
    rev2Report.proposals.find((item) => item.proposal.id === "gamma").proposal
      .name,
    "Gamma Catalog",
  );

  const acceptedAlpha = resolveCatchupReviewAction(
    {
      action: [ACCEPT_SOURCE_ACTION],
      sourceId: ["alpha"],
      revision: ["2"],
      changeKind: ["address-changed"],
      entryDigest: [sourceEntryDigest(moved)],
    },
    rev2,
  );
  assert.equal(acceptedAlpha.status, "accepted");
  assert.deepEqual(
    acceptedAlpha.nextState.list.sources.map((item) => [item.id, item.baseUrl]),
    [
      ["beta", shared],
      ["alpha", "https://moved.example"],
    ],
  );
  assert.deepEqual(
    acceptedAlpha.nextState.waiting.map((item) => item.id),
    ["gamma"],
  );
  const afterAcceptReport = buildSharedDestinationReport(
    acceptedAlpha.nextState,
  );
  assert.equal(afterAcceptReport.sharedGroups.length, 0);

  const restored = entry("alpha", "Alpha Catalog", shared);
  const rev3State = update(acceptedAlpha.nextState, 3, [restored, beta, gamma]);
  const rev3Result = applySourceUpdate(acceptedAlpha.nextState, {
    format: 1,
    revision: 3,
    sources: [restored, beta, gamma],
  });
  const rev3 = snapshot(rev3State, rev3Result.notices);
  const rev3Report = buildSharedDestinationReport(rev3State);
  assert.equal(rev3Report.revision, 3);
  assert.deepEqual(
    rev3State.list.sources.map((item) => item.id),
    ["alpha", "beta"],
  );
  assert.deepEqual(
    rev3State.waiting.map((item) => item.id),
    ["alpha", "gamma"],
  );
  assert.equal(rev3Report.sharedGroups.length, 1);
  assert.deepEqual(rev3Report.sharedGroups[0].activeIds, ["beta"]);
  assert.deepEqual(rev3Report.sharedGroups[0].waitingIds, ["alpha"]);
  assert.equal(
    rev3Report.proposals.find((item) => item.proposal.id === "alpha")
      .otherListings[0].name,
    "Beta Catalog",
  );

  const failed = await loadSources({
    readSaved: async () => JSON.stringify(rev3State),
    save: async () => assert.fail("fallback snapshot should not need a save"),
    fetchText: async () => "{ damaged source update",
  });
  assert.equal(failed.state.list.revision, 3);
  assert.deepEqual(failed.state, rev3State);
  assert.equal(failed.notices.at(-1).kind, "update-failed");
  assert.match(failed.notices.at(-1).message, /last good list is in use/);

  const current = snapshot(failed.state, [...rev3.notices, ...failed.notices]);
  const catchup = buildRevisionCatchup({ reviewed, current, history: [rev2] });
  assert.equal(catchup.reviewedRevision, 1);
  assert.equal(catchup.currentRevision, 3);
  assert.equal(catchup.historyComplete, true);
  assert.deepEqual(
    catchup.groups.destinationChanged.map((item) => item.sourceId),
    [],
  );
  assert.deepEqual(
    catchup.groups.restoredToReviewed.map((item) => item.sourceId),
    ["alpha"],
  );
  assert.deepEqual(
    catchup.groups.newSources.map((item) => [
      item.sourceId,
      item.proposed.name,
    ]),
    [["gamma", "Gamma Catalog"]],
  );

  const sharedView = sourceReviewSharedDestinationView(current.state);
  const sharedHtml = renderNodes(sharedView.body);
  assert.match(sharedHtml, /revision 3/i);
  assert.match(sharedHtml, /Alpha Catalog/);
  assert.match(sharedHtml, /Beta Catalog/);
  assert.match(sharedHtml, /Gamma Catalog/);
  assert.match(sharedHtml, /accepting one does not cover/i);

  const catchupView = sourceReviewRevisionCatchupView({
    reviewed,
    current,
    history: [rev2],
  });
  const catchupHtml = renderNodes(catchupView.body);
  assert.match(catchupHtml, /current revision 3/i);
  assert.match(catchupHtml, /Gamma Catalog/);
  assert.match(catchupHtml, /last good list is in use/);
  const allForms = formsIn(catchupView.body);
  const actions = allForms
    .filter((fields) => fields.action?.[0] === ACCEPT_SOURCE_ACTION)
    .map((fields) => ({
      id: fields.sourceId?.[0],
      revision: fields.revision?.[0],
    }));
  assert.deepEqual(actions, [
    { id: "alpha", revision: "3" },
    { id: "gamma", revision: "3" },
  ]);

  const alphaProposal = current.state.waiting.find(
    (item) => item.id === "alpha",
  );
  const acceptedRestoration = resolveCatchupReviewAction(
    {
      action: [ACCEPT_SOURCE_ACTION],
      sourceId: ["alpha"],
      revision: ["3"],
      changeKind: ["address-changed"],
      entryDigest: [sourceEntryDigest(alphaProposal)],
    },
    current,
  );
  assert.equal(acceptedRestoration.status, "accepted");
  assert.equal(
    acceptedRestoration.nextState.list.sources.find(
      (item) => item.id === "alpha",
    ).baseUrl,
    shared,
  );
  assert.deepEqual(
    acceptedRestoration.nextState.waiting.map((item) => item.id),
    ["gamma"],
  );
  assert.equal(
    acceptedRestoration.nextState.list.sources.some(
      (item) => item.id === "gamma",
    ),
    false,
  );
});
