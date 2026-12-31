import assert from "node:assert/strict";
import test from "node:test";
import { BUILT_IN_SOURCES } from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { buildSourceProposalWithdrawalReport } from "../packages/picker/src/source-proposal-withdrawal.ts";
import { ACCEPT_SOURCE_ACTION } from "../packages/picker/src/source-review-actions.ts";
import { sourceReviewNameCollisionsView } from "../packages/picker/src/source-review-name-collisions.ts";
import { buildSharedDestinationReport } from "../packages/picker/src/source-review-shared-destination.ts";
import {
  createSourceReviewReturnPosition,
  OPEN_SOURCE_REVIEW_ENTRY_ACTION,
} from "../packages/picker/src/source-review-return-position.ts";

const source = (overrides = {}) => ({
  id: "connector-a",
  name: "Shared Catalog",
  connector: "skillsmp",
  baseUrl: "https://shared.example",
  enabled: true,
  saveResults: false,
  ...overrides,
});

function extractForms(node, forms = []) {
  if (!node || typeof node !== "object") return forms;
  if (node.tag === "form") {
    const fields = {};
    const visit = (child) => {
      if (!child || typeof child !== "object") return;
      if (child.tag === "input" && child.attrs?.type === "hidden") {
        const { name, value } = child.attrs;
        fields[name] = fields[name] ? [...fields[name], value] : [value];
      }
      for (const nested of child.children ?? []) visit(nested);
    };
    visit(node);
    forms.push(fields);
    return forms;
  }
  for (const child of node.children ?? []) extractForms(child, forms);
  return forms;
}

test("same-name connector proposals keep associations, review, withdrawal and return position keyed by ID", () => {
  const installedSourcesBefore = structuredClone(BUILT_IN_SOURCES);
  let snapshot = {
    state: {
      list: {
        format: 1,
        revision: 12,
        sources: [
          source({
            id: "catalog-a",
            connector: "skillsmp",
            baseUrl: "https://active-a.example",
          }),
          source({
            id: "catalog-b",
            connector: "skills-directory",
            baseUrl: "https://active-b.example",
            enabled: false,
          }),
        ],
      },
      waiting: [
        source({ id: "catalog-a", connector: "skillsmp" }),
        source({
          id: "catalog-b",
          connector: "skills-directory",
          enabled: false,
        }),
      ],
    },
    notices: [],
  };
  const initialState = structuredClone(snapshot.state);

  const associations = buildSharedDestinationReport(snapshot.state);
  assert.deepEqual(
    associations.proposals.map(({ proposal }) => [
      proposal.id,
      proposal.name,
      proposal.connector,
    ]),
    [
      ["catalog-a", "Shared Catalog", "skillsmp"],
      ["catalog-b", "Shared Catalog", "skills-directory"],
    ],
  );
  assert.deepEqual(associations.sharedGroups[0].waitingIds, [
    "catalog-a",
    "catalog-b",
  ]);
  assert.deepEqual(associations.proposals[0].sharedWaitingIds, ["catalog-b"]);
  assert.deepEqual(associations.proposals[1].sharedWaitingIds, ["catalog-a"]);
  assert.equal(associations.proposals[0].otherListings[0].enabled, false);
  assert.equal(
    associations.proposals[0].otherListings[0].enabledLabel,
    "Disabled",
  );

  const collisionView = sourceReviewNameCollisionsView(snapshot);
  const collisionHtml = renderNodes(collisionView.body);
  for (const id of ["catalog-a", "catalog-b"])
    assert.ok(collisionHtml.includes(id));
  assert.match(collisionHtml, /skillsmp/);
  assert.match(collisionHtml, /skills-directory/);
  assert.match(collisionHtml, /active-a\.example/);
  assert.match(collisionHtml, /active-b\.example/);
  assert.match(collisionHtml, /Disabled/);

  const flow = createSourceReviewReturnPosition({
    readSnapshot: () => snapshot,
  });
  const overview = flow.open();
  const openForms = extractForms({
    tag: "div",
    attrs: {},
    children: overview.view.body,
  }).filter((fields) => fields.action?.[0] === OPEN_SOURCE_REVIEW_ENTRY_ACTION);
  assert.deepEqual(
    openForms.map((fields) => fields.sourceId?.[0]),
    ["catalog-a", "catalog-b"],
  );

  const focused = flow.submit(openForms[0]);
  assert.equal(focused.focusedSourceId, "catalog-a");
  assert.equal(focused.place.sourceId, "catalog-a");
  assert.deepEqual(focused.place.afterIds, ["catalog-b"]);
  const acceptForm = extractForms({
    tag: "div",
    attrs: {},
    children: focused.view.body,
  }).find((fields) => fields.action?.[0] === ACCEPT_SOURCE_ACTION);
  assert.ok(acceptForm);
  const accepted = flow.submit(acceptForm);
  assert.equal(accepted.intention.kind, "accept-source");
  assert.equal(accepted.intention.sourceId, "catalog-a");
  assert.deepEqual(
    accepted.intention.proposedState.waiting.map(({ id }) => id),
    ["catalog-b"],
  );
  assert.equal(
    accepted.intention.proposedState.list.sources.find(
      ({ id }) => id === "catalog-a",
    ).baseUrl,
    "https://shared.example",
  );
  assert.equal(
    accepted.intention.proposedState.list.sources.find(
      ({ id }) => id === "catalog-b",
    ).baseUrl,
    "https://active-b.example",
  );
  assert.equal(
    accepted.intention.proposedState.list.sources.find(
      ({ id }) => id === "catalog-b",
    ).enabled,
    false,
  );

  snapshot = {
    ...snapshot,
    state: structuredClone(accepted.intention.proposedState),
  };
  const afterAcceptance = buildSharedDestinationReport(snapshot.state);
  assert.deepEqual(
    afterAcceptance.proposals.map(({ proposal }) => proposal.id),
    ["catalog-b"],
  );
  assert.deepEqual(afterAcceptance.sharedGroups[0].activeIds, ["catalog-a"]);
  assert.deepEqual(afterAcceptance.sharedGroups[0].waitingIds, ["catalog-b"]);
  assert.equal(
    afterAcceptance.proposals[0].proposal.baseUrl,
    "https://shared.example",
  );
  assert.equal(afterAcceptance.proposals[0].proposal.enabledLabel, "Disabled");
  const afterAcceptanceHtml = renderNodes(
    sourceReviewNameCollisionsView(snapshot).body,
  );
  assert.match(
    afterAcceptanceHtml,
    /Current source \(<code>catalog-a<\/code>\)/,
  );
  assert.match(
    afterAcceptanceHtml,
    /Proposed source \(<code>catalog-b<\/code>\)/,
  );
  assert.match(afterAcceptanceHtml, /https:\/\/shared\.example/);
  assert.match(afterAcceptanceHtml, /https:\/\/active-b\.example/);
  assert.match(afterAcceptanceHtml, /Disabled/);

  const returned = flow.returnToInbox();
  assert.equal(returned.returnTargetSourceId, "catalog-b");
  assert.equal(returned.returnReason, "same-entry");
  assert.equal(returned.focusedSourceId, null);
  assert.equal(returned.place.sourceId, "catalog-b");
  assert.match(returned.view.announcement, /catalog-b/);

  const beforeWithdrawal = structuredClone(snapshot);
  snapshot = {
    ...snapshot,
    state: {
      ...snapshot.state,
      list: {
        ...snapshot.state.list,
        revision: snapshot.state.list.revision + 1,
      },
      waiting: [],
    },
  };
  const withdrawal = buildSourceProposalWithdrawalReport(
    beforeWithdrawal,
    snapshot,
  );
  assert.equal(withdrawal.outcomes.length, 1);
  assert.equal(withdrawal.outcomes[0].id, "catalog-b");
  assert.equal(withdrawal.outcomes[0].kind, "reverted-to-active");
  assert.equal(
    withdrawal.outcomes[0].previousProposal.baseUrl,
    "https://shared.example",
  );
  assert.equal(
    withdrawal.outcomes[0].nextActive.baseUrl,
    "https://active-b.example",
  );
  assert.deepEqual(withdrawal.stillWaiting, []);

  const finalPosition = flow.returnToInbox();
  assert.equal(finalPosition.outstandingCount, 0);
  assert.equal(finalPosition.returnTargetSourceId, null);
  assert.equal(finalPosition.returnReason, "empty-inbox");
  assert.match(
    renderNodes(finalPosition.view.body),
    /No pending sources require review/,
  );
  assert.deepEqual(
    initialState.list.sources.map(({ id, baseUrl }) => [id, baseUrl]),
    [
      ["catalog-a", "https://active-a.example"],
      ["catalog-b", "https://active-b.example"],
    ],
  );
  assert.deepEqual(BUILT_IN_SOURCES, installedSourcesBefore);
});
