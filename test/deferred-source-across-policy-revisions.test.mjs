import assert from "node:assert/strict";
import test from "node:test";
import {
  applySourceUpdate,
  BUILT_IN_SOURCES,
} from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  ACCEPT_SOURCE_ACTION,
  LEAVE_SOURCE_PENDING_ACTION,
} from "../packages/picker/src/source-review-actions.ts";
import {
  createSourceReviewInbox,
  NEXT_SOURCE_REVIEW_ACTION,
} from "../packages/picker/src/source-review-inbox.ts";
import { compareSourceReviewPolicyUnits } from "../packages/picker/src/source-review-policy-units.ts";

function buildRevision(revision, mutateSources) {
  const list = structuredClone(BUILT_IN_SOURCES);
  list.revision = revision;
  mutateSources(list.sources);
  return list;
}

function updateSource(sources, id, patch) {
  const index = sources.findIndex((entry) => entry.id === id);
  assert.notEqual(index, -1, `expected source ${id}`);
  sources[index] = { ...sources[index], ...patch };
}

function extractForms(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.tag === "form") {
    const fields = {};
    let buttonText = "";
    const walk = (child) => {
      if (!child || typeof child !== "object") return;
      if (child.tag === "input" && child.attrs?.type === "hidden") {
        const name = child.attrs.name;
        const value = child.attrs.value;
        fields[name] = fields[name] ? [...fields[name], value] : [value];
      } else if (child.tag === "button") {
        buttonText = child.children
          .filter((part) => typeof part === "string")
          .join("");
      }
      if (Array.isArray(child.children)) {
        for (const nested of child.children) walk(nested);
      }
    };
    walk(node);
    out.push({ fields, buttonText });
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
  const form = formsOf(view).find(
    (entry) =>
      entry.fields.action?.[0] === action &&
      (sourceId === undefined || entry.fields.sourceId?.[0] === sourceId),
  );
  assert.ok(form, `expected form for action=${action} sourceId=${sourceId}`);
  return form;
}

function proposedEntry(overrides = {}) {
  return {
    id: "proposed-catalog",
    name: "Catalog Feed",
    connector: "skills-directory",
    baseUrl: "https://proposed-catalog.example",
    enabled: true,
    saveResults: false,
    dailyLimit: 25,
    ...overrides,
  };
}

test("tracks a deferred source by stable ID across renames and policy revisions without activating it", () => {
  const initialState = {
    list: structuredClone(BUILT_IN_SOURCES),
    waiting: [],
  };

  const rev2Update = buildRevision(2, (sources) => {
    updateSource(sources, "skillsmp", { dailyLimit: 30, saveResults: true });
    sources.push(proposedEntry({ name: "Catalog Feed" }));
  });
  const rev2Applied = applySourceUpdate(initialState, rev2Update);

  const rev3Update = buildRevision(3, (sources) => {
    updateSource(sources, "skillsmp", { dailyLimit: 20, saveResults: false });
    sources.push(proposedEntry({ name: "Partner Catalog" }));
  });
  const rev3Applied = applySourceUpdate(rev2Applied.state, rev3Update);

  const rev4Update = buildRevision(4, (sources) => {
    updateSource(sources, "skillsmp", {
      name: "Partner Catalog",
      dailyLimit: 40,
      saveResults: true,
    });
    sources.push(proposedEntry({ name: "Partner Catalog" }));
  });
  const rev4Applied = applySourceUpdate(rev3Applied.state, rev4Update);

  // Inject read-only snapshots; the inbox never persists or activates sources.
  let current = {
    state: rev2Applied.state,
    notices: rev2Applied.notices,
  };
  let rev2Original = structuredClone(current);
  const inbox = createSourceReviewInbox({
    readSnapshot: () => current,
  });

  // Revision 2: defer the newly proposed source.
  const openRev2 = inbox.open();
  assert.equal(openRev2.status, "overview");
  assert.equal(openRev2.revision, 2);
  assert.equal(openRev2.outstandingCount, 1);

  const focusRev2 = inbox.submit(
    findForm(openRev2.view, NEXT_SOURCE_REVIEW_ACTION).fields,
  );
  assert.equal(focusRev2.status, "reviewing");
  assert.equal(focusRev2.focusedSourceId, "proposed-catalog");
  const rev2LeaveForm = findForm(
    focusRev2.view,
    LEAVE_SOURCE_PENDING_ACTION,
    "proposed-catalog",
  );
  const leftRev2 = inbox.submit(rev2LeaveForm.fields);
  assert.equal(leftRev2.status, "overview");
  assert.equal(leftRev2.intention?.kind, "leave-pending");
  assert.equal(leftRev2.intention?.sourceId, "proposed-catalog");
  assert.equal(leftRev2.intention?.changeKind, "new-source");
  assert.equal(leftRev2.intention?.revision, 2);
  assert.deepEqual(current, rev2Original);
  assert.equal(
    current.state.list.sources.some((s) => s.id === "proposed-catalog"),
    false,
  );

  // Revision 3: proposed source is renamed; existing source changes policy again.
  current = {
    state: rev3Applied.state,
    notices: rev3Applied.notices,
  };
  const rev3Original = structuredClone(current);

  // Stale revision 2 submission is refused with no extra intention recorded.
  const staleSubmit = inbox.submit(rev2LeaveForm.fields);
  assert.equal(staleSubmit.status, "superseded");
  assert.equal(staleSubmit.revision, 3);
  assert.equal(staleSubmit.intention, null);
  assert.equal(inbox.intentions().length, 1);
  assert.match(renderNodes(staleSubmit.view.body), /Partner Catalog/);

  const focusRev3 = inbox.submit(
    findForm(staleSubmit.view, NEXT_SOURCE_REVIEW_ACTION).fields,
  );
  assert.equal(focusRev3.status, "reviewing");
  assert.equal(focusRev3.focusedSourceId, "proposed-catalog");
  const leftRev3 = inbox.submit(
    findForm(focusRev3.view, LEAVE_SOURCE_PENDING_ACTION, "proposed-catalog")
      .fields,
  );
  assert.equal(leftRev3.status, "overview");
  assert.equal(leftRev3.intention?.kind, "leave-pending");
  assert.equal(leftRev3.intention?.sourceId, "proposed-catalog");
  assert.equal(leftRev3.intention?.revision, 3);
  assert.deepEqual(current, rev3Original);
  assert.equal(
    current.state.list.sources.some((s) => s.id === "proposed-catalog"),
    false,
  );

  // Revision 4: existing entry now shares the same display label as the deferred source.
  current = {
    state: rev4Applied.state,
    notices: rev4Applied.notices,
  };
  const rev4Original = structuredClone(current);

  const openRev4 = inbox.open();
  assert.equal(openRev4.status, "overview");
  assert.equal(openRev4.revision, 4);
  assert.equal(openRev4.outstandingCount, 1);
  const rev4Html = renderNodes(openRev4.view.body);
  assert.match(rev4Html, /Active source list/);
  assert.match(rev4Html, /skillsmp/);
  assert.match(rev4Html, /proposed-catalog/);

  const acceptRev4 = inbox.submit(
    findForm(openRev4.view, ACCEPT_SOURCE_ACTION, "proposed-catalog").fields,
  );
  assert.equal(acceptRev4.status, "overview");
  assert.equal(acceptRev4.intention?.kind, "accept-source");
  assert.equal(acceptRev4.intention?.sourceId, "proposed-catalog");
  assert.equal(acceptRev4.intention?.changeKind, "new-source");
  assert.equal(acceptRev4.intention?.revision, 4);

  // An intention in the inbox cannot itself activate or persist the source.
  assert.deepEqual(current, rev4Original);
  assert.equal(
    current.state.list.sources.some((s) => s.id === "proposed-catalog"),
    false,
  );
  assert.equal(
    current.state.waiting.some((s) => s.id === "proposed-catalog"),
    true,
  );

  const recorded = inbox.intentions();
  assert.deepEqual(
    recorded.map((item) => [item.kind, item.sourceId, item.revision]),
    [
      ["leave-pending", "proposed-catalog", 2],
      ["leave-pending", "proposed-catalog", 3],
      ["accept-source", "proposed-catalog", 4],
    ],
  );

  // Policy history of the accepted lists excludes the unaccepted source even after inbox intention.
  const acceptedListsWithoutProposal = [
    initialState.list,
    rev2Applied.state.list,
    rev3Applied.state.list,
    rev4Applied.state.list,
  ];
  const historyBeforeAccept = compareSourceReviewPolicyUnits(
    acceptedListsWithoutProposal,
  );
  assert.deepEqual(historyBeforeAccept.gaps, []);
  assert.deepEqual(historyBeforeAccept.introduced, []);
  assert.deepEqual(historyBeforeAccept.removed, []);
  assert.deepEqual(historyBeforeAccept.policyTransitions, [
    {
      fromRevision: 1,
      revision: 2,
      sourceId: "skillsmp",
      saveResults: { from: false, to: true },
      dailyLimit: {
        from: { kind: "value", value: 50 },
        to: { kind: "value", value: 30 },
      },
    },
    {
      fromRevision: 2,
      revision: 3,
      sourceId: "skillsmp",
      saveResults: { from: true, to: false },
      dailyLimit: {
        from: { kind: "value", value: 30 },
        to: { kind: "value", value: 20 },
      },
    },
    {
      fromRevision: 3,
      revision: 4,
      sourceId: "skillsmp",
      saveResults: { from: false, to: true },
      dailyLimit: {
        from: { kind: "value", value: 20 },
        to: { kind: "value", value: 40 },
      },
    },
  ]);

  // Supplying a subsequent accepted list that explicitly contains the source reports an introduction, not a policy change.
  const rev5Accepted = buildRevision(5, (sources) => {
    updateSource(sources, "skillsmp", {
      name: "Partner Catalog",
      dailyLimit: 40,
      saveResults: true,
    });
    sources.push(proposedEntry({ name: "Partner Catalog" }));
  });
  const historyAfterAccept = compareSourceReviewPolicyUnits([
    ...acceptedListsWithoutProposal,
    rev5Accepted,
  ]);
  assert.deepEqual(historyAfterAccept.gaps, []);
  assert.deepEqual(historyAfterAccept.removed, []);
  assert.equal(historyAfterAccept.policyTransitions.length, 3);
  assert.equal(
    historyAfterAccept.policyTransitions.every(
      (entry) => entry.sourceId === "skillsmp",
    ),
    true,
  );
  assert.deepEqual(
    historyAfterAccept.introduced.map((entry) => ({
      fromRevision: entry.fromRevision,
      revision: entry.revision,
      sourceId: entry.sourceId,
      name: entry.source.name,
    })),
    [
      {
        fromRevision: 4,
        revision: 5,
        sourceId: "proposed-catalog",
        name: "Partner Catalog",
      },
    ],
  );
});

test("reports a missing revision gap without inventing transitions or treating inbox intentions as accepted", () => {
  const rev1 = structuredClone(BUILT_IN_SOURCES);
  const rev2 = buildRevision(2, (sources) => {
    updateSource(sources, "skillsmp", { dailyLimit: 25 });
  });
  const rev4 = buildRevision(4, (sources) => {
    updateSource(sources, "skillsmp", {
      name: "Partner Catalog",
      dailyLimit: 10,
      saveResults: true,
    });
    sources.push(proposedEntry({ name: "Partner Catalog" }));
  });

  const beforeLists = structuredClone([rev1, rev2, rev4]);
  const units = compareSourceReviewPolicyUnits([rev1, rev2, rev4]);
  assert.deepEqual([rev1, rev2, rev4], beforeLists);

  assert.deepEqual(units.gaps, [
    { fromRevision: 2, toRevision: 4, missingRevisions: 1 },
  ]);
  assert.deepEqual(units.policyTransitions, [
    {
      fromRevision: 1,
      revision: 2,
      sourceId: "skillsmp",
      dailyLimit: {
        from: { kind: "value", value: 50 },
        to: { kind: "value", value: 25 },
      },
    },
  ]);
  // Neither the policy change nor the new source across the missing revision 3 is fabricated.
  assert.deepEqual(units.introduced, []);
  assert.deepEqual(units.removed, []);

  // Even when an inbox records an accept-source intention on revision 4, the supplied history is unchanged.
  const rev4PendingState = applySourceUpdate({ list: rev2, waiting: [] }, rev4);
  const snapshot = {
    state: rev4PendingState.state,
    notices: rev4PendingState.notices,
  };
  const originalSnapshot = structuredClone(snapshot);
  const inbox = createSourceReviewInbox({ readSnapshot: () => snapshot });

  const opened = inbox.open();
  const accepted = inbox.submit(
    findForm(opened.view, ACCEPT_SOURCE_ACTION, "proposed-catalog").fields,
  );
  assert.equal(accepted.intention?.kind, "accept-source");
  assert.equal(accepted.intention?.sourceId, "proposed-catalog");
  assert.deepEqual(snapshot, originalSnapshot);
  assert.equal(
    snapshot.state.list.sources.some((s) => s.id === "proposed-catalog"),
    false,
  );
});

test("mutating a returned inbox intention cannot affect recorded history or label-only policy comparison", () => {
  const initialState = {
    list: structuredClone(BUILT_IN_SOURCES),
    waiting: [],
  };
  const rev2Update = buildRevision(2, (sources) => {
    updateSource(sources, "skillsmp", { name: "Partner Catalog" });
    sources.push(proposedEntry({ name: "Partner Catalog" }));
  });
  const applied = applySourceUpdate(initialState, rev2Update);
  const snapshot = { state: applied.state, notices: applied.notices };
  const originalSnapshot = structuredClone(snapshot);

  const inbox = createSourceReviewInbox({ readSnapshot: () => snapshot });
  const opened = inbox.open();
  const result = inbox.submit(
    findForm(opened.view, ACCEPT_SOURCE_ACTION, "proposed-catalog").fields,
  );
  assert.equal(result.intention?.kind, "accept-source");
  if (result.intention?.kind === "accept-source") {
    result.intention.proposedState.list.sources.push(
      proposedEntry({ id: "caller-injected", name: "Injected" }),
    );
  }

  const stored = inbox.intentions();
  assert.equal(stored.length, 1);
  assert.equal(stored[0].kind, "accept-source");
  if (stored[0].kind === "accept-source") {
    assert.equal(
      stored[0].proposedState.list.sources.some(
        (s) => s.id === "caller-injected",
      ),
      false,
    );
  }
  assert.deepEqual(snapshot, originalSnapshot);

  // Label-only rename on skillsmp produces no policy transitions.
  const units = compareSourceReviewPolicyUnits([
    initialState.list,
    applied.state.list,
  ]);
  assert.deepEqual(units, {
    policyTransitions: [],
    introduced: [],
    removed: [],
    gaps: [],
  });
});
