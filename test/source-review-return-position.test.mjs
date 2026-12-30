import assert from "node:assert/strict";
import test from "node:test";
import {
  applySourceUpdate,
  BUILT_IN_SOURCES,
} from "../packages/connectors/src/source-list.ts";
import {
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  ACCEPT_SOURCE_ACTION,
  CANCEL_SOURCE_REVIEW_ACTION,
  LEAVE_SOURCE_PENDING_ACTION,
  sourceEntryDigest,
} from "../packages/picker/src/source-review-actions.ts";
import {
  NEXT_SOURCE_REVIEW_ACTION,
  OVERVIEW_SOURCE_REVIEW_ACTION,
} from "../packages/picker/src/source-review-inbox.ts";
import {
  createSourceReviewReturnPosition,
  OPEN_SOURCE_REVIEW_ENTRY_ACTION,
  RETURN_TO_SOURCE_REVIEW_INBOX_ACTION,
} from "../packages/picker/src/source-review-return-position.ts";

const makeSource = (overrides = {}) => ({
  id: "skillsmp",
  name: "SkillsMP",
  connector: "skillsmp",
  baseUrl: "https://skillsmp.com",
  enabled: true,
  saveResults: false,
  dailyLimit: 50,
  ...overrides,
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

function baseActiveList(revision = 1) {
  return {
    format: 1,
    revision,
    sources: [
      makeSource(),
      makeSource({
        id: "skills.sh",
        name: "skills.sh",
        connector: "skills.sh",
        baseUrl: "https://skills.sh",
        enabled: true,
        saveResults: true,
        dailyLimit: undefined,
      }),
    ],
  };
}

function threePendingSnapshot() {
  const before = { list: baseActiveList(1), waiting: [] };
  const update = {
    format: 1,
    revision: 2,
    sources: [
      makeSource({ baseUrl: "https://next-skillsmp.example" }),
      makeSource({
        id: "skills.sh",
        name: "skills.sh",
        connector: "skills.sh",
        baseUrl: "https://skills.sh",
        enabled: true,
        saveResults: true,
        dailyLimit: undefined,
      }),
      makeSource({
        id: "alpha-catalog",
        name: "Alpha Catalog",
        connector: "skills-directory",
        baseUrl: "https://alpha.example",
        enabled: true,
        saveResults: false,
        dailyLimit: 25,
      }),
      makeSource({
        id: "omega-dir",
        name: "Omega Directory",
        connector: "agentskill.sh",
        baseUrl: "https://omega.example",
        enabled: true,
        saveResults: false,
        dailyLimit: 10,
      }),
    ],
  };
  const result = applySourceUpdate(before, update);
  return { state: result.state, notices: result.notices };
}

test("empty inbox renders cleanly with no pending controls and no return target", () => {
  const snapshot = {
    state: {
      list: structuredClone(BUILT_IN_SOURCES),
      waiting: [],
    },
    notices: [],
  };
  const original = structuredClone(snapshot);
  const flow = createSourceReviewReturnPosition({
    readSnapshot: () => snapshot,
  });

  const opened = flow.open();
  assert.equal(opened.status, "overview");
  assert.equal(opened.returnTargetSourceId, null);
  assert.equal(opened.returnReason, "empty-inbox");
  assert.deepEqual(opened.resolvedSourceIds, []);
  assert.deepEqual(opened.addedSourceIds, []);
  assert.equal(opened.proposalChanged, false);
  assert.equal(opened.revisionChanged, false);
  assert.equal(opened.place, null);
  assert.deepEqual(opened.intentions, []);

  const html = renderPage(opened.view);
  assert.match(html, /No pending sources remain/);
  assert.match(html, /Active source list/);
  assert.equal(formsOf(opened.view).length, 0);

  const returned = flow.returnToInbox();
  assert.equal(returned.returnTargetSourceId, null);
  assert.equal(returned.returnReason, "empty-inbox");
  assert.deepEqual(snapshot, original);
});

test("first entry remembers following neighbors and leads to next remaining control when resolved", () => {
  let snapshot = threePendingSnapshot();
  const original = structuredClone(snapshot);
  const flow = createSourceReviewReturnPosition({
    readSnapshot: () => snapshot,
  });

  const opened = flow.open();
  const openForms = formsOf(opened.view).filter(
    (f) => f.fields.action?.[0] === OPEN_SOURCE_REVIEW_ENTRY_ACTION,
  );
  assert.deepEqual(
    openForms.map((f) => f.fields.sourceId?.[0]),
    ["skillsmp", "alpha-catalog", "omega-dir"],
  );
  assert.deepEqual(
    openForms.map((f) => f.buttonText),
    [
      "Review SkillsMP (skillsmp)",
      "Review Alpha Catalog (alpha-catalog)",
      "Review Omega Directory (omega-dir)",
    ],
  );

  // Enter the first entry
  const focused = flow.submit(openForms[0].fields);
  assert.equal(focused.status, "reviewing");
  assert.equal(focused.focusedSourceId, "skillsmp");
  assert.deepEqual(focused.place?.beforeIds, []);
  assert.deepEqual(focused.place?.afterIds, ["alpha-catalog", "omega-dir"]);

  const focusedHtml = renderNodes(focused.view.body);
  assert.match(focusedHtml, /Entry 1 of 3 pending at revision 2/);
  assert.match(focusedHtml, /First pending entry/);
  assert.match(focusedHtml, /Next: Alpha Catalog/);

  // Defensive copy check for place()
  const leaked = flow.place();
  assert.ok(leaked !== null);
  leaked.afterIds.push("mutated");
  assert.deepEqual(flow.place()?.afterIds, ["alpha-catalog", "omega-dir"]);

  // Resolve the first entry in the latest snapshot before returning
  snapshot = {
    state: {
      ...structuredClone(snapshot.state),
      waiting: structuredClone(
        snapshot.state.waiting.filter((entry) => entry.id !== "skillsmp"),
      ),
    },
    notices: structuredClone(
      snapshot.notices.filter((notice) => notice.id !== "skillsmp"),
    ),
  };

  const returnForm = formsOf(focused.view).find(
    (f) => f.fields.action?.[0] === RETURN_TO_SOURCE_REVIEW_INBOX_ACTION,
  );
  assert.ok(returnForm);
  assert.equal(returnForm.buttonText, "Return to inbox");

  const returned = flow.submit(returnForm.fields);
  assert.equal(returned.status, "overview");
  assert.equal(returned.returnReason, "selected-resolved");
  assert.equal(returned.returnTargetSourceId, "alpha-catalog");
  assert.deepEqual(returned.resolvedSourceIds, ["skillsmp"]);
  assert.deepEqual(returned.addedSourceIds, []);
  assert.equal(returned.proposalChanged, false);

  const returnedForms = formsOf(returned.view).filter(
    (f) => f.fields.action?.[0] === OPEN_SOURCE_REVIEW_ENTRY_ACTION,
  );
  assert.deepEqual(
    returnedForms.map((f) => f.fields.sourceId?.[0]),
    ["alpha-catalog", "omega-dir"],
  );
  assert.equal(returnedForms[0].buttonAttrs["aria-current"], "true");
  assert.equal(returnedForms[0].buttonAttrs["data-return-target"], "true");
  assert.equal(
    returnedForms[0].buttonText,
    "Resume Alpha Catalog (alpha-catalog)",
  );

  const returnedHtml = renderNodes(returned.view.body);
  assert.match(returnedHtml, /Resolved since you left: skillsmp/);
  assert.match(returnedHtml, /Returned to Alpha Catalog \(alpha-catalog\)/);
  assert.deepEqual(flow.intentions(), []);
  assert.deepEqual(original.state.waiting.length, 3);
});

test("last entry falls back to previous remaining neighbor when resolved", () => {
  let snapshot = threePendingSnapshot();
  const flow = createSourceReviewReturnPosition({
    readSnapshot: () => snapshot,
  });

  const focused = flow.openEntry("omega-dir");
  assert.equal(focused.status, "reviewing");
  assert.equal(focused.focusedSourceId, "omega-dir");
  assert.deepEqual(focused.place?.beforeIds, ["alpha-catalog", "skillsmp"]);
  assert.deepEqual(focused.place?.afterIds, []);

  const focusedHtml = renderNodes(focused.view.body);
  assert.match(focusedHtml, /Entry 3 of 3 pending at revision 2/);
  assert.match(focusedHtml, /Previous: Alpha Catalog/);
  assert.match(focusedHtml, /Last pending entry/);

  // Remove the last entry and return via the legacy OVERVIEW_SOURCE_REVIEW_ACTION
  snapshot = {
    state: {
      ...structuredClone(snapshot.state),
      waiting: structuredClone(
        snapshot.state.waiting.filter((entry) => entry.id !== "omega-dir"),
      ),
    },
    notices: structuredClone(
      snapshot.notices.filter((notice) => notice.id !== "omega-dir"),
    ),
  };

  const returned = flow.submit({
    action: [OVERVIEW_SOURCE_REVIEW_ACTION],
    revision: ["2"],
  });
  assert.equal(returned.status, "overview");
  assert.equal(returned.returnReason, "selected-resolved");
  assert.equal(returned.returnTargetSourceId, "alpha-catalog");
  assert.deepEqual(returned.resolvedSourceIds, ["omega-dir"]);

  const returnedForms = formsOf(returned.view).filter(
    (f) => f.fields.action?.[0] === OPEN_SOURCE_REVIEW_ENTRY_ACTION,
  );
  const target = returnedForms.find(
    (f) => f.fields.sourceId?.[0] === "alpha-catalog",
  );
  assert.ok(target);
  assert.equal(target.buttonAttrs["aria-current"], "true");
  assert.equal(target.buttonText, "Resume Alpha Catalog (alpha-catalog)");

  // Remove alpha-catalog too: should fall back further to skillsmp
  snapshot = {
    state: {
      ...structuredClone(snapshot.state),
      waiting: structuredClone(
        snapshot.state.waiting.filter((entry) => entry.id !== "alpha-catalog"),
      ),
    },
    notices: structuredClone(snapshot.notices),
  };
  const returnedAgain = flow.returnToInbox();
  assert.equal(returnedAgain.returnTargetSourceId, "skillsmp");
  assert.deepEqual(returnedAgain.resolvedSourceIds, [
    "alpha-catalog",
    "omega-dir",
  ]);
});

test("reordered notices and reordered waiting entries still return to the same source", () => {
  let snapshot = threePendingSnapshot();
  const flow = createSourceReviewReturnPosition({
    readSnapshot: () => snapshot,
  });

  const focused = flow.openEntry("alpha-catalog");
  assert.equal(focused.status, "reviewing");

  // Reorder both notices and waiting entries without modifying alpha-catalog
  snapshot = {
    state: {
      ...structuredClone(snapshot.state),
      waiting: [
        structuredClone(snapshot.state.waiting[2]),
        structuredClone(snapshot.state.waiting[1]),
        structuredClone(snapshot.state.waiting[0]),
      ],
    },
    notices: [...structuredClone(snapshot.notices)].reverse(),
  };

  const returned = flow.returnToInbox();
  assert.equal(returned.status, "overview");
  assert.equal(returned.returnReason, "same-entry");
  assert.equal(returned.returnTargetSourceId, "alpha-catalog");
  assert.equal(returned.proposalChanged, false);
  assert.equal(returned.revisionChanged, false);
  assert.deepEqual(returned.resolvedSourceIds, []);

  const returnedForms = formsOf(returned.view).filter(
    (f) => f.fields.action?.[0] === OPEN_SOURCE_REVIEW_ENTRY_ACTION,
  );
  assert.deepEqual(
    returnedForms.map((f) => f.fields.sourceId?.[0]),
    ["omega-dir", "alpha-catalog", "skillsmp"],
  );
  assert.equal(returnedForms[1].buttonAttrs["aria-current"], "true");
  assert.equal(
    returnedForms[1].buttonText,
    "Resume Alpha Catalog (alpha-catalog)",
  );
});

test("changed proposal shows new details before accepting any new intention", () => {
  let snapshot = threePendingSnapshot();
  const flow = createSourceReviewReturnPosition({
    readSnapshot: () => snapshot,
  });

  const focused = flow.openEntry("alpha-catalog");
  const oldAccept = formsOf(focused.view).find(
    (f) => f.fields.action?.[0] === ACCEPT_SOURCE_ACTION,
  );
  assert.ok(oldAccept);

  // Mutate alpha-catalog proposal in the latest snapshot at the same revision
  snapshot = {
    state: {
      ...structuredClone(snapshot.state),
      waiting: snapshot.state.waiting.map((entry) =>
        entry.id === "alpha-catalog"
          ? {
              ...structuredClone(entry),
              baseUrl: "https://updated-alpha.example",
              dailyLimit: 100,
            }
          : structuredClone(entry),
      ),
    },
    notices: structuredClone(snapshot.notices),
  };

  const returned = flow.returnToInbox();
  assert.equal(returned.status, "overview");
  assert.equal(returned.returnReason, "proposal-changed");
  assert.equal(returned.returnTargetSourceId, "alpha-catalog");
  assert.equal(returned.proposalChanged, true);
  assert.equal(returned.revisionChanged, false);
  assert.equal(returned.requiresReviewBeforeIntention, true);

  const html = renderNodes(returned.view.body);
  const detailsPos = html.indexOf("https://updated-alpha.example");
  const acceptPos = html.indexOf(`value="${ACCEPT_SOURCE_ACTION}"`);
  assert.ok(detailsPos >= 0, "new proposal URL must be rendered");
  assert.ok(
    acceptPos > detailsPos,
    "new proposal details must appear before accept controls",
  );
  assert.match(html, /Review updated Alpha Catalog \(alpha-catalog\)/);
  assert.match(html, /Updated proposal: Alpha Catalog \(alpha-catalog\)/);

  // Attempting to submit the stale accept form is rejected with no intention recorded
  const staleAttempt = flow.submit(oldAccept.fields);
  assert.equal(staleAttempt.status, "rejected");
  assert.equal(staleAttempt.reason, "entry-changed");
  assert.equal(staleAttempt.proposalChanged, true);
  assert.deepEqual(flow.intentions(), []);

  // If the proposal changes again, the newly displayed accept form is gated
  // against this third version without requiring another reopen.
  snapshot = {
    state: {
      ...structuredClone(snapshot.state),
      waiting: snapshot.state.waiting.map((entry) =>
        entry.id === "alpha-catalog"
          ? {
              ...structuredClone(entry),
              baseUrl: "https://third-alpha.example",
            }
          : structuredClone(entry),
      ),
    },
    notices: structuredClone(snapshot.notices),
  };
  const secondStaleAttempt = flow.submit(oldAccept.fields);
  assert.equal(secondStaleAttempt.reason, "entry-changed");
  assert.match(
    renderNodes(secondStaleAttempt.view.body),
    /third-alpha\.example/,
  );
  const displayedAccept = formsOf(secondStaleAttempt.view).find(
    (f) =>
      f.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
      f.fields.sourceId?.[0] === "alpha-catalog",
  );
  assert.ok(displayedAccept);
  const acceptedDisplayedProposal = flow.submit(displayedAccept.fields);
  assert.equal(acceptedDisplayedProposal.intention?.kind, "accept-source");
  assert.equal(acceptedDisplayedProposal.intention?.sourceId, "alpha-catalog");
  assert.equal(flow.intentions().length, 1);

  // Re-opening the updated entry shows the new details and produces a new digest
  const reopened = flow.openEntry("alpha-catalog");
  assert.equal(reopened.status, "reviewing");
  assert.match(
    renderNodes(reopened.view.body),
    /https:\/\/third-alpha\.example/,
  );

  const newAccept = formsOf(reopened.view).find(
    (f) => f.fields.action?.[0] === ACCEPT_SOURCE_ACTION,
  );
  assert.ok(newAccept);
  assert.notEqual(
    newAccept.fields.entryDigest[0],
    oldAccept.fields.entryDigest[0],
  );

  assert.equal(flow.intentions().length, 1);

  // Original active list remains untouched (provisional only)
  assert.equal(
    snapshot.state.list.sources.some((s) => s.id === "alpha-catalog"),
    false,
  );
});

test("accepting the changed last entry returns without a stale proposal warning", () => {
  let snapshot = {
    state: {
      list: baseActiveList(2),
      waiting: [makeSource({ id: "solo", name: "Solo" })],
    },
    notices: [],
  };
  const flow = createSourceReviewReturnPosition({
    readSnapshot: () => snapshot,
  });
  const focused = flow.openEntry("solo");
  const oldAccept = formsOf(focused.view).find(
    (form) => form.fields.action?.[0] === ACCEPT_SOURCE_ACTION,
  );
  assert.ok(oldAccept);

  snapshot = {
    ...structuredClone(snapshot),
    state: {
      ...structuredClone(snapshot.state),
      waiting: [
        makeSource({
          id: "solo",
          name: "Solo",
          baseUrl: "https://updated-solo.example",
        }),
      ],
    },
  };
  const stale = flow.submit(oldAccept.fields);
  assert.equal(stale.status, "rejected");
  assert.equal(stale.reason, "entry-changed");
  assert.deepEqual(flow.intentions(), []);

  const currentAccept = formsOf(stale.view).find(
    (form) => form.fields.action?.[0] === ACCEPT_SOURCE_ACTION,
  );
  assert.ok(currentAccept);
  const accepted = flow.submit(currentAccept.fields);
  assert.equal(accepted.intention?.kind, "accept-source");
  assert.equal(flow.intentions().length, 1);
  assert.doesNotMatch(
    accepted.view.announcement,
    /before recording any new intention/,
  );
  assert.doesNotMatch(
    renderNodes(accepted.view.body),
    /before recording any new intention/,
  );
});

test("leaving the changed last entry pending returns without a stale proposal warning", () => {
  let snapshot = {
    state: {
      list: baseActiveList(2),
      waiting: [makeSource({ id: "solo", name: "Solo" })],
    },
    notices: [],
  };
  const flow = createSourceReviewReturnPosition({
    readSnapshot: () => snapshot,
  });
  const focused = flow.openEntry("solo");
  const oldLeave = formsOf(focused.view).find(
    (form) => form.fields.action?.[0] === LEAVE_SOURCE_PENDING_ACTION,
  );
  assert.ok(oldLeave);
  snapshot = {
    ...structuredClone(snapshot),
    state: {
      ...structuredClone(snapshot.state),
      waiting: [
        makeSource({
          id: "solo",
          name: "Solo",
          baseUrl: "https://updated-solo.example",
        }),
      ],
    },
  };

  const stale = flow.submit(oldLeave.fields);
  assert.equal(stale.reason, "entry-changed");
  const currentLeave = formsOf(stale.view).find(
    (form) => form.fields.action?.[0] === LEAVE_SOURCE_PENDING_ACTION,
  );
  assert.ok(currentLeave);
  const left = flow.submit(currentLeave.fields);
  assert.equal(left.intention?.kind, "leave-pending");
  assert.equal(flow.intentions().length, 1);
  assert.doesNotMatch(
    left.view.announcement,
    /before recording any new intention/,
  );
  assert.doesNotMatch(
    renderNodes(left.view.body),
    /before recording any new intention/,
  );
});

test("replacement revision supersedes stale actions and displays updated proposal before intention", () => {
  let snapshot = threePendingSnapshot();
  const flow = createSourceReviewReturnPosition({
    readSnapshot: () => snapshot,
  });

  const focused = flow.openEntry("skillsmp");
  const staleAccept = formsOf(focused.view).find(
    (f) => f.fields.action?.[0] === ACCEPT_SOURCE_ACTION,
  );
  assert.ok(staleAccept);

  // Replace with revision 3 where skillsmp has a different proposed address
  snapshot = {
    state: {
      list: { ...baseActiveList(3) },
      waiting: [
        makeSource({ baseUrl: "https://rev3-skillsmp.example" }),
        makeSource({
          id: "omega-dir",
          name: "Omega Directory",
          connector: "agentskill.sh",
          baseUrl: "https://omega.example",
          enabled: true,
          saveResults: false,
          dailyLimit: 10,
        }),
      ],
    },
    notices: [
      {
        kind: "address-changed",
        id: "skillsmp",
        message: "SkillsMP changed again in revision 3.",
      },
    ],
  };

  // Stale submit fails as superseded with no intention
  const superseded = flow.submit(staleAccept.fields);
  assert.equal(superseded.status, "superseded");
  assert.equal(superseded.revision, 3);
  assert.equal(superseded.revisionChanged, true);
  assert.equal(superseded.proposalChanged, true);
  assert.equal(superseded.requiresReviewBeforeIntention, true);
  assert.deepEqual(superseded.resolvedSourceIds, ["alpha-catalog"]);
  assert.deepEqual(flow.intentions(), []);

  const html = renderNodes(superseded.view.body);
  assert.match(html, /Source list revision changed from 2 to 3/);
  assert.match(html, /https:\/\/rev3-skillsmp\.example/);
  assert.ok(
    html.indexOf("https://rev3-skillsmp.example") <
      html.indexOf(`value="${ACCEPT_SOURCE_ACTION}"`),
  );

  // Submitting against the new revision and digest works provisionally
  const rev3Entry = snapshot.state.waiting[0];
  const accepted = flow.submit({
    action: [ACCEPT_SOURCE_ACTION],
    sourceId: [rev3Entry.id],
    revision: ["3"],
    changeKind: ["address-changed"],
    entryDigest: [sourceEntryDigest(rev3Entry)],
  });
  assert.equal(accepted.intention?.kind, "accept-source");
  assert.equal(accepted.intention?.revision, 3);
  assert.equal(snapshot.state.list.sources[0].baseUrl, "https://skillsmp.com");
});

test("simultaneous removal and addition reports both and leads to first remaining entry", () => {
  let snapshot = {
    state: {
      list: baseActiveList(2),
      waiting: [
        makeSource({
          id: "first-old",
          name: "First Old",
          connector: "skills-directory",
          baseUrl: "https://first-old.example",
        }),
        makeSource({
          id: "second-old",
          name: "Second Old",
          connector: "skills-directory",
          baseUrl: "https://second-old.example",
        }),
      ],
    },
    notices: [],
  };

  const flow = createSourceReviewReturnPosition({
    readSnapshot: () => snapshot,
  });

  const focused = flow.openEntry("first-old");
  assert.equal(focused.status, "reviewing");

  // Simultaneously remove both old entries and add two brand-new entries
  snapshot = {
    state: {
      list: baseActiveList(2),
      waiting: [
        makeSource({
          id: "fresh-one",
          name: "Fresh One",
          connector: "skills-directory",
          baseUrl: "https://fresh-one.example",
        }),
        makeSource({
          id: "fresh-two",
          name: "Fresh Two",
          connector: "agentskill.sh",
          baseUrl: "https://fresh-two.example",
        }),
      ],
    },
    notices: [],
  };

  const returned = flow.returnToInbox();
  assert.equal(returned.status, "overview");
  assert.equal(returned.returnReason, "selected-resolved");
  assert.equal(returned.returnTargetSourceId, "fresh-one");
  assert.deepEqual(returned.resolvedSourceIds, ["first-old", "second-old"]);
  assert.deepEqual(returned.addedSourceIds, ["fresh-one", "fresh-two"]);

  const html = renderNodes(returned.view.body);
  assert.match(html, /Resolved since you left: first-old, second-old/);
  assert.match(html, /Newly added: fresh-one, fresh-two/);
  assert.match(html, /Resume Fresh One \(fresh-one\)/);
});

test("cancellation records a provisional cancel intention and preserves return target", () => {
  const snapshot = threePendingSnapshot();
  const original = structuredClone(snapshot);
  const flow = createSourceReviewReturnPosition({
    readSnapshot: () => snapshot,
  });

  const focused = flow.openEntry("alpha-catalog");
  const cancelForm = formsOf(focused.view).find(
    (f) => f.fields.action?.[0] === CANCEL_SOURCE_REVIEW_ACTION,
  );
  assert.ok(cancelForm);

  const cancelled = flow.submit(cancelForm.fields);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.intention?.kind, "cancel-review");
  assert.equal(cancelled.returnTargetSourceId, "alpha-catalog");
  assert.equal(cancelled.returnReason, "same-entry");
  assert.equal(flow.intentions().length, 1);

  const html = renderNodes(cancelled.view.body);
  assert.match(html, /Source review cancelled/);
  assert.match(html, /Resume Alpha Catalog \(alpha-catalog\)/);
  assert.deepEqual(snapshot, original);
});

test("inbox becoming empty while reviewing reports resolved entries and empty-inbox target", () => {
  let snapshot = threePendingSnapshot();
  const flow = createSourceReviewReturnPosition({
    readSnapshot: () => snapshot,
  });

  const focused = flow.openEntry("alpha-catalog");
  assert.equal(focused.status, "reviewing");

  snapshot = {
    state: {
      list: baseActiveList(2),
      waiting: [],
    },
    notices: [],
  };

  const returned = flow.returnToInbox();
  assert.equal(returned.status, "overview");
  assert.equal(returned.returnReason, "empty-inbox");
  assert.equal(returned.returnTargetSourceId, null);
  assert.deepEqual(returned.resolvedSourceIds, [
    "skillsmp",
    "alpha-catalog",
    "omega-dir",
  ]);
  assert.equal(formsOf(returned.view).length, 0);
  const html = renderNodes(returned.view.body);
  assert.match(
    html,
    /Resolved since you left: skillsmp, alpha-catalog, omega-dir/,
  );
  assert.match(html, /No pending sources remain to review/);
});

test("leave-pending keeps entry provisional and preserves place; invalid actions fail with no side effects", () => {
  const snapshot = threePendingSnapshot();
  const original = structuredClone(snapshot);
  const flow = createSourceReviewReturnPosition({
    readSnapshot: () => snapshot,
  });

  const focused = flow.openEntry("alpha-catalog");
  const leaveForm = formsOf(focused.view).find(
    (f) => f.fields.action?.[0] === LEAVE_SOURCE_PENDING_ACTION,
  );
  assert.ok(leaveForm);

  const left = flow.submit(leaveForm.fields);
  assert.equal(left.status, "overview");
  assert.equal(left.intention?.kind, "leave-pending");
  assert.equal(left.returnTargetSourceId, "alpha-catalog");

  // Invalid actions and missing sourceId do not alter state or intentions
  const badEntry = flow.submit({ action: [OPEN_SOURCE_REVIEW_ENTRY_ACTION] });
  assert.equal(badEntry.status, "rejected");
  assert.equal(badEntry.reason, "invalid-selection");

  const badReturn = flow.submit({
    action: [RETURN_TO_SOURCE_REVIEW_INBOX_ACTION],
    revision: ["not-a-number"],
  });
  assert.equal(badReturn.status, "rejected");
  assert.equal(badReturn.reason, "invalid-selection");

  assert.equal(flow.intentions().length, 1);
  assert.deepEqual(snapshot, original);
});

test("NEXT_SOURCE_REVIEW_ACTION captures place and rendered keyboard order is valid HTML without fetching", () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error("network access is forbidden");
  };
  try {
    const snapshot = threePendingSnapshot();
    const flow = createSourceReviewReturnPosition({
      readSnapshot: () => snapshot,
    });

    const opened = flow.open();
    const update = renderUpdate(opened.view);
    assert.equal(typeof update.title, "string");
    assert.equal(typeof update.main, "string");

    // Keyboard order: active list appears before pending source order,
    // which appears before review-pending-sources controls.
    const activePos = update.main.indexOf('aria-label="Active source list"');
    const dirPos = update.main.indexOf('aria-label="Pending source order"');
    const reviewPos = update.main.indexOf(
      'aria-label="Review pending sources"',
    );
    assert.ok(activePos >= 0 && dirPos > activePos && reviewPos > dirPos);

    // Selecting NEXT via the wrapped inbox also remembers place
    const nextStep = flow.submit({
      action: [NEXT_SOURCE_REVIEW_ACTION],
      revision: ["2"],
    });
    assert.equal(nextStep.status, "reviewing");
    assert.equal(nextStep.focusedSourceId, "skillsmp");
    assert.equal(nextStep.place?.sourceId, "skillsmp");
    assert.deepEqual(nextStep.place?.afterIds, ["alpha-catalog", "omega-dir"]);
    assert.ok(renderPage(nextStep.view).includes("Return to inbox"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("next after leaving the only entry pending preserves the inbox completion notice", () => {
  const snapshot = {
    state: {
      list: baseActiveList(2),
      waiting: [makeSource({ id: "solo", name: "Solo" })],
    },
    notices: [],
  };
  const flow = createSourceReviewReturnPosition({
    readSnapshot: () => snapshot,
  });
  const focused = flow.openEntry("solo");
  const leaveForm = formsOf(focused.view).find(
    (form) => form.fields.action?.[0] === LEAVE_SOURCE_PENDING_ACTION,
  );
  assert.ok(leaveForm);
  const left = flow.submit(leaveForm.fields);
  const nextForm = formsOf(left.view).find(
    (form) => form.fields.action?.[0] === NEXT_SOURCE_REVIEW_ACTION,
  );
  assert.ok(nextForm);

  const finished = flow.submit(nextForm.fields);
  assert.match(
    finished.view.announcement,
    /All pending sources have already been reviewed or left pending in this pass/,
  );
  assert.match(
    renderNodes(finished.view.body),
    /All pending sources have already been reviewed or left pending in this pass/,
  );
});

test("each wrapper operation uses one pinned snapshot for inbox and wrapper views", () => {
  const revisionTwo = threePendingSnapshot();
  const revisionThree = structuredClone(revisionTwo);
  revisionThree.state.list.revision = 3;

  for (const operation of ["open", "openEntry", "returnToInbox", "submit"]) {
    let reads = 0;
    const flow = createSourceReviewReturnPosition({
      readSnapshot: () => {
        reads += 1;
        return reads === 1 ? revisionTwo : revisionThree;
      },
    });
    const result =
      operation === "open"
        ? flow.open()
        : operation === "openEntry"
          ? flow.openEntry("skillsmp")
          : operation === "returnToInbox"
            ? flow.returnToInbox()
            : flow.submit({
                action: [NEXT_SOURCE_REVIEW_ACTION],
                revision: ["2"],
              });

    assert.equal(reads, 1, `${operation} should read one snapshot`);
    assert.equal(result.revision, 2, `${operation} should use revision 2`);
    for (const form of formsOf(result.view)) {
      if (form.fields.revision) {
        assert.deepEqual(form.fields.revision, ["2"]);
      }
    }
  }
});
