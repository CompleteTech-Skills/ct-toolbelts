import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { sourceListRevisionActivityView } from "../packages/picker/src/source-list-revision-activity.ts";
import {
  ACCEPT_SOURCE_ACTION,
  CANCEL_SOURCE_REVIEW_ACTION,
  LEAVE_SOURCE_PENDING_ACTION,
  sourceEntryDigest,
} from "../packages/picker/src/source-review-actions.ts";
import {
  buildRevisionCatchup,
  resolveCatchupReviewAction,
  sourceReviewRevisionCatchupView,
} from "../packages/picker/src/source-review-revision-catchup.ts";

const original = {
  id: "north",
  name: "Catalog",
  connector: "skillsmp",
  baseUrl: "https://north.example",
  enabled: true,
  saveResults: false,
  dailyLimit: 40,
};
const other = {
  ...original,
  id: "south",
  name: "Directory",
  baseUrl: "https://south.example",
  dailyLimit: 75,
};
const disabled = { ...original, enabled: false };
const namesake = { ...other, name: original.name };
const returned = { ...original, dailyLimit: 10 };

function snapshot(revision, sources, waiting = [], notices = []) {
  return structuredClone({
    state: { list: { format: 1, revision, sources }, waiting },
    notices,
  });
}

function inboxHistory() {
  const removal = {
    kind: "removed",
    id: original.id,
    message: "Source Catalog was removed.",
  };
  const notice = {
    kind: "new-source",
    id: original.id,
    message: "New source Catalog is waiting for approval.",
  };
  return [
    snapshot(1, [original, other]),
    snapshot(2, [disabled, other]),
    snapshot(3, [namesake], [], [removal]),
    snapshot(4, [namesake], [returned], [notice]),
    snapshot(5, [namesake], [original], [notice]),
  ];
}

function elements(nodes, tag) {
  return nodes.flatMap((node) => {
    if (typeof node === "string") return [];
    return node.tag === tag ? [node] : elements(node.children, tag);
  });
}

function text(node) {
  return typeof node === "string" ? node : node.children.map(text).join("");
}

function activityRows(view, heading) {
  const index = view.body.findIndex(
    (node) => node.tag === "h2" && text(node) === heading,
  );
  assert.notEqual(index, -1, heading);
  return view.body[index + 1].children.map(({ children }) => ({
    name: text(elements(children, "strong")[0]),
    id: text(elements(children, "code")[0]),
    details: elements(children, "dd").map(text),
  }));
}

function reviewForms(view) {
  return elements(view.body, "form").map((form) => {
    const fields = {};
    for (const { attrs } of elements(form.children, "input")) {
      (fields[attrs.name] ??= []).push(attrs.value);
    }
    return fields;
  });
}

// The returning ID has a reviewed copy, but no active copy in the latest inbox.
function checkActivity(current, catchup, proposal) {
  const { revision } = current.state.list;
  assert.deepEqual(catchup.currentSummary, {
    revision,
    newSources: [proposal],
    changedSources: [],
    unchangedSources: [namesake],
  });

  const activity = sourceListRevisionActivityView(current);
  assert.ok(
    text(activity.body[0]).includes(`Retained list revision ${revision}.`),
  );
  assert.equal(activity.announcement, "1 enabled site, 1 waiting for review");
  const [active] = catchup.currentSummary.unchangedSources;
  const [pending] = catchup.currentSummary.newSources;
  assert.deepEqual(activityRows(activity, "Active and disabled sites"), [
    { name: active.name, id: active.id, details: [active.baseUrl, "Active"] },
  ]);
  assert.deepEqual(activityRows(activity, "Waiting for review"), [
    {
      name: pending.name,
      id: pending.id,
      details: [pending.baseUrl, "Waiting for review; not active"],
    },
  ]);
  assert.deepEqual(reviewForms(activity), []);
}

function checkActions(view, current, proposal) {
  const { revision } = current.state.list;
  const selection = {
    sourceId: [proposal.id],
    revision: [String(revision)],
    changeKind: ["new-source"],
    entryDigest: [sourceEntryDigest(proposal)],
  };
  const forms = reviewForms(view);
  assert.deepEqual(forms, [
    { action: [ACCEPT_SOURCE_ACTION], ...selection },
    { action: [LEAVE_SOURCE_PENDING_ACTION], ...selection },
    { action: [CANCEL_SOURCE_REVIEW_ACTION], revision: [String(revision)] },
  ]);
  const leave = forms[1];
  const result = resolveCatchupReviewAction(leave, current);
  assert.equal(result.status, "left-pending");
  assert.equal(result.sourceId, proposal.id);
  assert.equal(result.revision, revision);
  assert.equal(result.changeKind, "new-source");
  assert.equal(result.nextState, null);
  return leave;
}

const allFields = [
  "name",
  "connector",
  "baseUrl",
  "enabled",
  "saveResults",
  "dailyLimit",
];

function event(revision, kind, lane, before, after, fields = allFields) {
  return {
    fromRevision: revision - 1,
    revision,
    sourceId: (before ?? after).id,
    kind,
    lane,
    fields,
    before,
    after,
  };
}

const disable = event(2, "updated", "active", original, disabled, ["enabled"]);
const remove = event(3, "removed", "active", disabled, null);
const rename = event(3, "updated", "active", other, namesake, ["name"]);
const reappear = event(4, "added", "waiting", null, returned);
const restore = event(5, "updated", "waiting", returned, original, [
  "dailyLimit",
]);

const nameChange = {
  sourceId: other.id,
  reviewed: other,
  currentActive: namesake,
  diffFields: ["name"],
};

test("the removal notice and the active site with the reused name identify different IDs", () => {
  const [reviewed, prior, current] = inboxHistory();
  const input = { reviewed, history: [prior], current };
  const before = structuredClone(input);
  const { groups } = buildRevisionCatchup(input);
  assert.deepEqual(groups.removedSinceReviewed, [original]);
  assert.deepEqual(groups.activeChangedSinceReviewed, [nameChange]);
  assert.deepEqual(reviewForms(sourceReviewRevisionCatchupView(input)), []);

  const activity = sourceListRevisionActivityView(current);
  assert.equal(activity.announcement, "1 enabled site, 1 removed");
  assert.deepEqual(activityRows(activity, "Active and disabled sites"), [
    {
      name: namesake.name,
      id: namesake.id,
      details: [namesake.baseUrl, "Active"],
    },
  ]);
  assert.match(
    renderNodes(activity.body),
    /<code>north<\/code>: Source Catalog was removed\./,
  );
  assert.deepEqual(input, before);
});

function checkCatchup(input, { proposal, diffFields, changes, gaps }) {
  const catchup = buildRevisionCatchup(input);
  assert.equal(catchup.reviewedRevision, 1);
  assert.equal(catchup.currentRevision, input.current.state.list.revision);
  assert.equal(catchup.historyComplete, gaps.length === 0);
  assert.deepEqual(catchup.historyGaps, gaps);
  assert.deepEqual(catchup.interveningChanges, changes);

  const pending = {
    sourceId: original.id,
    reviewed: original,
    currentActive: null,
    proposed: proposal,
    diffFields,
    interveningChanges: changes.filter(
      (change) => change.sourceId === original.id,
    ),
  };
  const restored = diffFields.length === 0;
  assert.deepEqual(catchup.groups, {
    newSources: [],
    destinationChanged: [],
    metadataOrPolicyChanged: restored ? [] : [pending],
    restoredToReviewed: restored ? [pending] : [],
    removedSinceReviewed: [],
    obsoleteProposals: [],
    activeChangedSinceReviewed: [nameChange],
  });
  checkActivity(input.current, catchup, proposal);

  const view = sourceReviewRevisionCatchupView(input);
  const summary = text(
    view.body.find(
      (node) => node.attrs?.["aria-label"] === "Revision catch-up",
    ),
  );
  if (restored) {
    assert.match(summary, /Catalog \(north\) — Matches reviewed copy\./);
    assert.doesNotMatch(summary, /Differs in:/);
    assert.match(summary, /Revision 4 → 5: dailyLimit: 10 → 40/);
  } else {
    assert.match(summary, /Catalog \(north\) — Differs in: dailyLimit\./);
  }
  assert.doesNotMatch(summary, /\(south\)/);
  if (gaps.length === 0) {
    assert.doesNotMatch(summary, /History gaps/);
    assert.match(summary, /Revision 2 → 3: removed \(Catalog\)/);
    assert.match(
      summary,
      /Revision 3 → 4: added as Catalog \(https:\/\/north\.example\)/,
    );
  } else {
    assert.match(
      summary,
      /1 missing revision between revisions 2 and 4\. Intervening changes in that range are unknown/,
    );
    assert.doesNotMatch(summary, /Revision (?:2 → [34]|3 → 4):/);
  }
  return checkActions(view, input.current, proposal);
}

for (const complete of [true, false]) {
  const scenario = complete
    ? "with complete history"
    : "without the removal revision";
  test(`the returning ID stays pending after its limit is restored ${scenario}`, () => {
    const [reviewed, prior, absent, current, reset] = inboxHistory();
    const history = complete ? [prior, absent] : [prior];
    const changes = complete ? [disable, remove, rename, reappear] : [disable];
    const gaps = complete
      ? []
      : [{ fromRevision: 2, toRevision: 4, missingRevisions: 1 }];
    const input = { reviewed, history, current };
    const resetInput = {
      reviewed,
      history: [...history, current],
      current: reset,
    };
    const before = structuredClone([input, resetInput]);

    const oldLeave = checkCatchup(input, {
      proposal: returned,
      diffFields: ["dailyLimit"],
      changes,
      gaps,
    });
    const leave = checkCatchup(resetInput, {
      proposal: original,
      diffFields: [],
      changes: [...changes, restore],
      gaps,
    });

    for (const [values, reason] of [
      [oldLeave, "revision-changed"],
      [{ ...leave, entryDigest: oldLeave.entryDigest }, "entry-changed"],
      [{ ...leave, sourceId: [namesake.id] }, "source-removed"],
    ]) {
      const result = resolveCatchupReviewAction(values, reset);
      assert.equal(result.status, "rejected");
      assert.equal(result.reason, reason);
      assert.equal(result.nextState, null);
    }
    assert.deepEqual([input, resetInput], before);
  });
}
