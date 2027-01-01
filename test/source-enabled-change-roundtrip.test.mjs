import assert from "node:assert/strict";
import test from "node:test";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  ACCEPT_SOURCE_ACTION,
  LEAVE_SOURCE_PENDING_ACTION,
  sourceEntryDigest,
} from "../packages/picker/src/source-review-actions.ts";
import { NEXT_SOURCE_REVIEW_ACTION } from "../packages/picker/src/source-review-inbox.ts";
import {
  OPEN_SOURCE_REVIEW_ENTRY_ACTION,
  RETURN_TO_SOURCE_REVIEW_INBOX_ACTION,
} from "../packages/picker/src/source-review-return-position.ts";
import {
  COMPARE_ENABLED_CHANGES_ACTION,
  createSourceEnabledChangeRoundtrip,
  RETURN_FROM_ENABLED_CHANGES_ACTION,
} from "../packages/picker/src/source-enabled-change-roundtrip.ts";

const source = (id, name, enabled, overrides = {}) => ({
  id,
  name,
  connector: "skills.sh",
  baseUrl: `https://${id}.example`,
  enabled,
  saveResults: false,
  ...overrides,
});

const snapshotOf = (
  revision,
  sources,
  waiting = [],
  notices = [],
  lobehubAvailability,
) => ({
  state: {
    list: { format: 1, revision, sources },
    waiting,
    ...(lobehubAvailability ? { lobehubAvailability } : {}),
  },
  notices,
});

function extractForms(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.tag === "form") {
    const fields = {};
    let buttonText = "";
    let buttonAttrs = {};
    const walk = (child) => {
      if (!child || typeof child !== "object") return;
      if (child.tag === "input" && child.attrs?.type === "hidden") {
        const name = child.attrs.name;
        const value = child.attrs.value;
        fields[name] = fields[name] ? [...fields[name], value] : [value];
      } else if (child.tag === "button") {
        buttonAttrs = child.attrs ?? {};
        buttonText = child.children
          .filter((part) => typeof part === "string")
          .join("");
      }
      if (Array.isArray(child.children)) {
        for (const nested of child.children) walk(nested);
      }
    };
    walk(node);
    out.push({ fields, buttonText, buttonAttrs });
    return out;
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) extractForms(child, out);
  }
  return out;
}

function formsOf(view) {
  return extractForms({ tag: "div", attrs: {}, children: view.body });
}

function findForm(view, action, sourceId) {
  return formsOf(view).find(
    (form) =>
      form.fields.action?.[0] === action &&
      (sourceId === undefined || form.fields.sourceId?.[0] === sourceId),
  );
}

test("enabled status comparison is reachable from the pending review inbox and returns without activating sources", () => {
  const baseline = snapshotOf(
    1,
    [source("north", "North", true), source("south", "South", false)],
    [source("alpha", "Alpha", true)],
  );
  const current = snapshotOf(
    2,
    [source("north", "North", false), source("south", "South", true)],
    [source("alpha", "Alpha", true)],
  );
  const baselineCopy = structuredClone(baseline);
  const currentCopy = structuredClone(current);

  const flow = createSourceEnabledChangeRoundtrip({
    readBaselineSnapshot: () => baseline,
    readSnapshot: () => current,
  });

  const opened = flow.open();
  assert.equal(opened.mode, "inbox");
  assert.equal(opened.nextReviewSourceId, "alpha");
  assert.deepEqual(opened.intentions, []);

  const compareForm = findForm(opened.view, COMPARE_ENABLED_CHANGES_ACTION);
  assert.ok(compareForm, "inbox must expose compare enabled changes form");
  assert.equal(compareForm.fields.revision[0], "2");
  assert.equal(compareForm.fields.sourceId[0], "alpha");

  const compared = flow.submit(compareForm.fields);
  assert.equal(compared.mode, "enabled-changes");
  assert.equal(compared.changeSummary.hasEnabledChange, true);
  assert.deepEqual(compared.changeSummary.kinds, ["enabled-state-changed"]);
  assert.equal(compared.changeSummary.enabledChanges.length, 2);

  const html = renderPage(compared.view);
  assert.match(html, /Proposed changes only/);
  assert.match(html, /Became disabled[\s\S]*north/);
  assert.match(html, /Became enabled[\s\S]*south/);
  assert.match(html, /1 source is enabled in revision 2/);

  const returnForm = findForm(
    compared.view,
    RETURN_FROM_ENABLED_CHANGES_ACTION,
  );
  assert.ok(returnForm, "comparison view must provide return control");
  const returned = flow.submit(returnForm.fields);
  assert.equal(returned.mode, "inbox");
  assert.equal(returned.nextReviewSourceId, "alpha");
  assert.deepEqual(returned.intentions, []);
  assert.deepEqual(baseline, baselineCopy);
  assert.deepEqual(current, currentCopy);
});

test("distinguishes label changes, withdrawn proposals, and unrelated new entries from enabled state changes", () => {
  let current = snapshotOf(
    3,
    [
      source("north", "Old North", true),
      source("south", "South", false),
      source("market", "Market", false, { connector: "lobehub" }),
    ],
    [
      source("alpha", "Alpha", true),
      source("beta", "Beta", true),
      source("gamma", "Gamma", true),
    ],
    [],
    { market: false },
  );

  const flow = createSourceEnabledChangeRoundtrip({
    readSnapshot: () => current,
  });

  flow.open();
  const reviewing = flow.openEntry("beta");
  assert.equal(reviewing.mode, "reviewing");
  assert.equal(reviewing.focusedSourceId, "beta");

  // While open: rename "north" (active, enabled unchanged), rename "alpha"
  // (waiting, label only), withdraw "gamma", add unrelated "delta", and
  // restore lobehub remote availability for "market" while still disabled locally.
  current = snapshotOf(
    4,
    [
      source("north", "New North", true),
      source("south", "South", false),
      source("market", "Market", false, { connector: "lobehub" }),
    ],
    [
      source("alpha", "Alpha Renamed", true),
      source("beta", "Beta", true),
      source("delta", "Delta", true),
    ],
    [],
    { market: true },
  );

  const returnForm = findForm(
    reviewing.view,
    RETURN_TO_SOURCE_REVIEW_INBOX_ACTION,
  );
  assert.ok(returnForm);
  const returned = flow.submit(returnForm.fields);

  assert.equal(returned.mode, "inbox");
  assert.equal(returned.changeSummary.hasEnabledChange, false);
  assert.equal(returned.changeSummary.enabledChanges.length, 0);
  assert.ok(returned.changeSummary.kinds.includes("availability-changed"));
  assert.ok(returned.changeSummary.kinds.includes("label-changed"));
  assert.ok(returned.changeSummary.kinds.includes("proposal-withdrawn"));
  assert.ok(returned.changeSummary.kinds.includes("unrelated-new-entry"));

  assert.deepEqual(
    returned.changeSummary.labelChanges.map((item) => ({
      id: item.sourceId,
      scope: item.scope,
    })),
    [
      { id: "north", scope: "active" },
      { id: "alpha", scope: "waiting" },
    ],
  );
  assert.deepEqual(
    returned.changeSummary.withdrawnProposals.map((item) => item.sourceId),
    ["gamma"],
  );
  assert.deepEqual(
    returned.changeSummary.unrelatedNewEntries.map((item) => item.sourceId),
    ["delta"],
  );
  assert.deepEqual(
    returned.changeSummary.availabilityChanges.map((item) => item.sourceId),
    ["market"],
  );

  const html = renderPage(returned.view);
  assert.match(html, /No enabled status changes/);
  assert.match(html, /Label change only[\s\S]*north/);
  assert.match(html, /Label change only[\s\S]*alpha/);
  assert.match(html, /Withdrawn proposal[\s\S]*gamma/);
  assert.match(html, /Unrelated new entry[\s\S]*delta/);
  assert.match(html, /Remote availability recovered[\s\S]*market/);
  assert.doesNotMatch(html, /Enabled state changed:/);
});

test("keeps the next review action attached to the exact source id even when display names repeat", () => {
  const waiting = [
    source("catalog-a", "Shared Catalog", true, {
      baseUrl: "https://a.example",
    }),
    source("catalog-b", "Shared Catalog", true, {
      baseUrl: "https://b.example",
    }),
    source("catalog-c", "Shared Catalog", true, {
      baseUrl: "https://c.example",
    }),
  ];
  let current = snapshotOf(5, [source("base", "Base", true)], waiting);

  const flow = createSourceEnabledChangeRoundtrip({
    readSnapshot: () => current,
  });

  const opened = flow.open();
  assert.equal(opened.nextReviewSourceId, "catalog-a");

  // Open catalog-b directly by id.
  const openB = findForm(
    opened.view,
    OPEN_SOURCE_REVIEW_ENTRY_ACTION,
    "catalog-b",
  );
  assert.ok(openB);
  assert.equal(openB.buttonAttrs["data-source-id"], "catalog-b");
  const reviewingB = flow.submit(openB.fields);
  assert.equal(reviewingB.focusedSourceId, "catalog-b");

  // Return to inbox; catalog-b should be the return target and next review action.
  const returned = flow.returnToInbox();
  assert.equal(returned.mode, "inbox");
  assert.equal(returned.returnTargetSourceId, "catalog-b");
  assert.equal(returned.nextReviewSourceId, "catalog-b");

  const nextForm = findForm(returned.view, NEXT_SOURCE_REVIEW_ACTION);
  assert.ok(nextForm, "inbox must expose next review action");
  assert.equal(nextForm.fields.sourceId[0], "catalog-b");
  assert.equal(nextForm.buttonAttrs["data-source-id"], "catalog-b");
  assert.match(nextForm.buttonText, /catalog-b/);

  // Reorder so catalog-a is first and add a new entry with the same display name ahead of catalog-b.
  current = snapshotOf(
    5,
    [source("base", "Base", true)],
    [
      source("catalog-z", "Shared Catalog", true, {
        baseUrl: "https://z.example",
      }),
      ...waiting,
    ],
  );

  // Submitting the previously rendered next button still targets catalog-b, not catalog-z or catalog-a.
  const reopened = flow.submit(nextForm.fields);
  assert.equal(reopened.status, "reviewing");
  assert.equal(reopened.mode, "reviewing");
  assert.equal(reopened.focusedSourceId, "catalog-b");
  assert.equal(reopened.place?.sourceId, "catalog-b");
});

test("keyboard navigation handles simultaneous additions and removals and preserves nearest neighbor by id", () => {
  let current = snapshotOf(
    10,
    [source("base", "Base", true)],
    [
      source("entry-1", "Shared Name", true),
      source("entry-2", "Shared Name", true),
      source("entry-3", "Shared Name", true),
      source("entry-4", "Shared Name", true),
    ],
  );

  const flow = createSourceEnabledChangeRoundtrip({
    readSnapshot: () => current,
  });

  const opened = flow.open();
  const entry2Form = findForm(
    opened.view,
    OPEN_SOURCE_REVIEW_ENTRY_ACTION,
    "entry-2",
  );
  assert.ok(entry2Form);
  const reviewing = flow.submit(entry2Form.fields);
  assert.equal(reviewing.focusedSourceId, "entry-2");

  // Simultaneously remove entry-2 (inspected) and entry-3 (next neighbor),
  // and add entry-0 at the top and entry-5 at the bottom.
  current = snapshotOf(
    11,
    [source("base", "Base", true)],
    [
      source("entry-0", "Shared Name", true),
      source("entry-1", "Shared Name", true),
      source("entry-4", "Shared Name", true),
      source("entry-5", "Shared Name", true),
    ],
  );

  const returnForm = findForm(
    reviewing.view,
    RETURN_TO_SOURCE_REVIEW_INBOX_ACTION,
  );
  assert.ok(returnForm);
  const returned = flow.submit(returnForm.fields);

  // Nearest following surviving neighbor after entry-2 is entry-4.
  assert.equal(returned.mode, "inbox");
  assert.equal(returned.returnTargetSourceId, "entry-4");
  assert.equal(returned.nextReviewSourceId, "entry-4");
  assert.equal(returned.changeSummary.hasEnabledChange, false);
  assert.deepEqual(
    returned.changeSummary.withdrawnProposals.map((item) => ({
      id: item.sourceId,
      wasInspected: item.wasInspected,
    })),
    [
      { id: "entry-2", wasInspected: true },
      { id: "entry-3", wasInspected: false },
    ],
  );
  assert.deepEqual(
    returned.changeSummary.unrelatedNewEntries.map((item) => item.sourceId),
    ["entry-0", "entry-5"],
  );

  const forms = formsOf(returned.view);
  const targetOpenForm = forms.find(
    (form) =>
      form.fields.action?.[0] === OPEN_SOURCE_REVIEW_ENTRY_ACTION &&
      form.fields.sourceId?.[0] === "entry-4",
  );
  assert.ok(targetOpenForm);
  assert.equal(targetOpenForm.buttonAttrs["aria-current"], "true");
  assert.equal(targetOpenForm.buttonAttrs["data-return-target"], "true");
  assert.equal(targetOpenForm.buttonAttrs["data-source-id"], "entry-4");

  const nextForm = findForm(returned.view, NEXT_SOURCE_REVIEW_ACTION);
  assert.ok(nextForm);
  assert.equal(nextForm.fields.sourceId[0], "entry-4");
  assert.match(returned.view.announcement ?? "", /entry-4/);

  const resumed = flow.submit(nextForm.fields);
  assert.equal(resumed.status, "reviewing");
  assert.equal(resumed.focusedSourceId, "entry-4");
});

test("handles fallback to the last good copy after a failed refresh", () => {
  const lastGoodSources = [
    source("north", "North", true),
    source("south", "South", false),
  ];
  let current = snapshotOf(9, lastGoodSources, [
    source("alpha", "Alpha", true),
  ]);

  const flow = createSourceEnabledChangeRoundtrip({
    readSnapshot: () => current,
  });

  const opened = flow.open();
  const reviewing = flow.openEntry("alpha");
  assert.equal(reviewing.mode, "reviewing");

  // Refresh fails; active set remains at revision 9 (last good copy).
  current = snapshotOf(
    9,
    structuredClone(lastGoodSources),
    [source("alpha", "Alpha", true)],
    [
      {
        kind: "update-failed",
        message: "Update could not be loaded; keeping the last good copy.",
      },
    ],
  );

  const compared = flow.compareEnabledChanges();
  assert.equal(compared.mode, "enabled-changes");
  assert.equal(compared.changeSummary.refreshFailed, true);
  assert.equal(compared.changeSummary.fallbackRetained, true);
  assert.equal(compared.changeSummary.hasEnabledChange, false);

  const html = renderPage(compared.view);
  assert.match(html, /Refresh failed; current active set retained/);
  assert.match(html, /falling back to the last good copy/);
  assert.match(html, /Update could not be loaded; keeping the last good copy/);

  const returnForm = findForm(
    compared.view,
    RETURN_FROM_ENABLED_CHANGES_ACTION,
  );
  assert.ok(returnForm);
  const returned = flow.submit(returnForm.fields);
  assert.equal(returned.mode, "inbox");
  assert.equal(returned.nextReviewSourceId, "alpha");
  assert.equal(returned.changeSummary.fallbackRetained, true);
  assert.deepEqual(returned.intentions, []);
  assert.equal(opened.revision, 9);
});

test("rejects stale intentions when a proposal changes while open and reports the change clearly", () => {
  const initialEntry = source("alpha", "Alpha", true, {
    baseUrl: "https://old.alpha.example",
  });
  let current = snapshotOf(2, [source("base", "Base", true)], [initialEntry]);

  const flow = createSourceEnabledChangeRoundtrip({
    readSnapshot: () => current,
  });

  flow.open();
  const reviewing = flow.openEntry("alpha");
  assert.equal(reviewing.status, "reviewing");
  const acceptForm = findForm(reviewing.view, ACCEPT_SOURCE_ACTION, "alpha");
  const leaveForm = findForm(
    reviewing.view,
    LEAVE_SOURCE_PENDING_ACTION,
    "alpha",
  );
  assert.ok(acceptForm);
  assert.ok(leaveForm);

  // Proposal changes while open (both address and enabled flag in proposal).
  const updatedEntry = source("alpha", "Alpha", false, {
    baseUrl: "https://new.alpha.example",
  });
  current = snapshotOf(2, [source("base", "Base", true)], [updatedEntry]);

  const staleAccept = flow.submit(acceptForm.fields);
  assert.equal(staleAccept.status, "rejected");
  assert.equal(staleAccept.reason, "entry-changed");
  assert.equal(staleAccept.mode, "inbox");
  assert.equal(staleAccept.proposalChanged, true);
  assert.equal(staleAccept.requiresReviewBeforeIntention, true);
  assert.equal(staleAccept.nextReviewSourceId, "alpha");
  assert.equal(staleAccept.changeSummary.inspectedProposalChanged, true);
  assert.ok(staleAccept.changeSummary.kinds.includes("proposal-changed"));
  assert.deepEqual(staleAccept.intentions, []);
  assert.deepEqual(flow.intentions(), []);

  // Re-trying stale leave-pending is also rejected with no side effects.
  const staleLeave = flow.submit(leaveForm.fields);
  assert.equal(staleLeave.status, "rejected");
  assert.equal(staleLeave.reason, "entry-changed");
  assert.deepEqual(flow.intentions(), []);

  // Opening the updated proposal refreshes the digest and allows recording an intention.
  const reopened = flow.openEntry("alpha");
  assert.equal(reopened.status, "reviewing");
  assert.equal(reopened.focusedSourceId, "alpha");
  const updatedLeave = findForm(
    reopened.view,
    LEAVE_SOURCE_PENDING_ACTION,
    "alpha",
  );
  assert.ok(updatedLeave);
  assert.equal(
    updatedLeave.fields.entryDigest[0],
    sourceEntryDigest(updatedEntry),
  );

  const recorded = flow.submit(updatedLeave.fields);
  assert.equal(recorded.status, "overview");
  assert.equal(recorded.intention?.kind, "leave-pending");
  assert.equal(recorded.intentions.length, 1);
});

test("rejects malformed comparison, return, and next-review actions without side effects", () => {
  const current = snapshotOf(
    4,
    [source("base", "Base", true)],
    [source("alpha", "Alpha", true)],
  );
  const flow = createSourceEnabledChangeRoundtrip({
    readSnapshot: () => current,
  });

  flow.open();

  const badCompare = flow.submit({
    action: [COMPARE_ENABLED_CHANGES_ACTION],
    revision: ["not-a-number"],
  });
  assert.equal(badCompare.status, "rejected");
  assert.equal(badCompare.reason, "invalid-selection");
  assert.equal(badCompare.mode, "inbox");
  assert.deepEqual(flow.intentions(), []);

  const badReturn = flow.submit({
    action: [RETURN_FROM_ENABLED_CHANGES_ACTION],
    revision: ["4", "5"],
  });
  assert.equal(badReturn.status, "rejected");
  assert.equal(badReturn.reason, "invalid-selection");
  assert.equal(badReturn.mode, "inbox");
  assert.deepEqual(flow.intentions(), []);

  const badNext = flow.submit({
    action: [NEXT_SOURCE_REVIEW_ACTION],
    sourceId: [""],
    revision: ["4"],
  });
  assert.equal(badNext.status, "rejected");
  assert.equal(badNext.reason, "invalid-selection");
  assert.equal(badNext.mode, "inbox");
  assert.deepEqual(flow.intentions(), []);
});
