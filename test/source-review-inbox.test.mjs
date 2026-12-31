import assert from "node:assert/strict";
import test from "node:test";
import {
  acceptSource,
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
} from "../packages/picker/src/source-review-actions.ts";
import {
  createSourceReviewInbox,
  NEXT_SOURCE_REVIEW_ACTION,
  OVERVIEW_SOURCE_REVIEW_ACTION,
} from "../packages/picker/src/source-review-inbox.ts";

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

function mixedPendingSnapshot() {
  const before = {
    list: {
      format: 1,
      revision: 1,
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
    },
    waiting: [],
  };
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
        id: "catalog",
        name: "Example Catalog",
        connector: "skills-directory",
        baseUrl: "https://catalog.example",
        enabled: true,
        saveResults: false,
        dailyLimit: 25,
      }),
      makeSource({
        id: "directory-alt",
        name: "Alt Directory",
        connector: "skills-directory",
        baseUrl: "https://alt.example",
        enabled: true,
        saveResults: false,
        dailyLimit: 10,
      }),
    ],
  };
  const result = applySourceUpdate(before, update);
  return { state: result.state, notices: result.notices };
}

test("unchanged built-in list renders overview with active copy separately and no pending controls", () => {
  const snapshot = {
    state: {
      list: structuredClone(BUILT_IN_SOURCES),
      waiting: [],
    },
    notices: [],
  };
  const original = structuredClone(snapshot);
  const inbox = createSourceReviewInbox({
    readSnapshot: () => snapshot,
  });

  const opened = inbox.open();
  assert.equal(opened.status, "overview");
  assert.equal(opened.revision, 1);
  assert.equal(opened.outstandingCount, 0);
  assert.equal(opened.focusedSourceId, null);
  assert.equal(opened.intention, null);
  assert.deepEqual(opened.intentions, []);

  const html = renderNodes(opened.view.body);
  assert.match(html, /Active source list/);
  assert.match(html, /https:\/\/skillsmp\.com/);
  assert.match(html, /https:\/\/skills\.sh/);
  assert.match(html, /No source changes or pending updates/);
  assert.match(html, /No pending sources/);

  const forms = formsOf(opened.view);
  assert.equal(
    forms.filter((f) => f.fields.action?.[0] === ACCEPT_SOURCE_ACTION).length,
    0,
  );
  assert.equal(
    forms.filter((f) => f.fields.action?.[0] === LEAVE_SOURCE_PENDING_ACTION)
      .length,
    0,
  );
  assert.equal(
    forms.filter((f) => f.fields.action?.[0] === CANCEL_SOURCE_REVIEW_ACTION)
      .length,
    0,
  );
  assert.equal(
    forms.filter((f) => f.fields.action?.[0] === NEXT_SOURCE_REVIEW_ACTION)
      .length,
    0,
  );

  // Submitting next when nothing is pending returns overview with no intention
  const nextResult = inbox.submit({
    action: [NEXT_SOURCE_REVIEW_ACTION],
    revision: ["1"],
  });
  assert.equal(nextResult.status, "overview");
  assert.equal(nextResult.outstandingCount, 0);
  assert.equal(nextResult.intention, null);
  assert.deepEqual(snapshot, original);
});

test("offline sequence reviews a mix of changed addresses and new names, emits intentions only, and never mutates snapshot", () => {
  const snapshot = mixedPendingSnapshot();
  const original = structuredClone(snapshot);
  const inbox = createSourceReviewInbox({
    readSnapshot: () => snapshot,
  });

  // Step 1: open overview
  const opened = inbox.open();
  assert.equal(opened.status, "overview");
  assert.equal(opened.revision, 2);
  assert.equal(opened.outstandingCount, 3);
  assert.equal(opened.focusedSourceId, null);

  const overviewHtml = renderNodes(opened.view.body);
  assert.match(overviewHtml, /Active source list/);
  assert.match(overviewHtml, /https:\/\/skillsmp\.com/);
  assert.match(overviewHtml, /https:\/\/next-skillsmp\.example/);
  assert.match(overviewHtml, /Example Catalog/);
  assert.match(overviewHtml, /Alt Directory/);

  // Step 2: review next outstanding entry (skillsmp address change)
  const nextForm = formsOf(opened.view).find(
    (f) => f.fields.action?.[0] === NEXT_SOURCE_REVIEW_ACTION,
  );
  assert.ok(nextForm);
  const firstStep = inbox.submit(nextForm.fields);
  assert.equal(firstStep.status, "reviewing");
  assert.equal(firstStep.focusedSourceId, "skillsmp");
  assert.equal(firstStep.outstandingCount, 3);

  const firstForms = formsOf(firstStep.view);
  const firstAccept = firstForms.find(
    (f) => f.fields.action?.[0] === ACCEPT_SOURCE_ACTION,
  );
  assert.ok(firstAccept);
  assert.equal(firstAccept.fields.sourceId?.[0], "skillsmp");
  assert.equal(firstAccept.fields.changeKind?.[0], "address-changed");
  assert.ok(
    firstForms.some(
      (f) => f.fields.action?.[0] === OVERVIEW_SOURCE_REVIEW_ACTION,
    ),
  );
  // Focused view shows active copy separately
  assert.match(renderNodes(firstStep.view.body), /Active source list/);

  // Step 3: accept skillsmp -> emits intention, advances to catalog
  const acceptedFirst = inbox.submit(firstAccept.fields);
  assert.equal(acceptedFirst.status, "reviewing");
  assert.equal(acceptedFirst.focusedSourceId, "catalog");
  assert.equal(acceptedFirst.intention?.kind, "accept-source");
  assert.equal(acceptedFirst.intention?.sourceId, "skillsmp");
  assert.equal(acceptedFirst.intention?.changeKind, "address-changed");
  assert.equal(acceptedFirst.intention?.revision, 2);
  assert.equal(
    acceptedFirst.intention?.proposedState.list.sources.find(
      (s) => s.id === "skillsmp",
    )?.baseUrl,
    "https://next-skillsmp.example",
  );
  // Underlying injected snapshot is completely untouched
  assert.deepEqual(snapshot, original);

  // Step 4: leave catalog pending -> emits leave-pending intention, returns to overview
  const catalogLeave = formsOf(acceptedFirst.view).find(
    (f) =>
      f.fields.action?.[0] === LEAVE_SOURCE_PENDING_ACTION &&
      f.fields.sourceId?.[0] === "catalog",
  );
  assert.ok(catalogLeave);
  const leftCatalog = inbox.submit(catalogLeave.fields);
  assert.equal(leftCatalog.status, "overview");
  assert.equal(leftCatalog.focusedSourceId, null);
  assert.equal(leftCatalog.intention?.kind, "leave-pending");
  assert.equal(leftCatalog.intention?.sourceId, "catalog");
  assert.equal(leftCatalog.intention?.changeKind, "new-source");
  assert.match(renderNodes(leftCatalog.view.body), /Active source list/);
  assert.match(renderNodes(leftCatalog.view.body), /Example Catalog/);

  // Step 5: review next skips recorded accept (skillsmp) and deferred (catalog) -> directory-alt
  const nextAfterLeave = formsOf(leftCatalog.view).find(
    (f) => f.fields.action?.[0] === NEXT_SOURCE_REVIEW_ACTION,
  );
  assert.ok(nextAfterLeave);
  const thirdStep = inbox.submit(nextAfterLeave.fields);
  assert.equal(thirdStep.status, "reviewing");
  assert.equal(thirdStep.focusedSourceId, "directory-alt");

  const thirdAccept = formsOf(thirdStep.view).find(
    (f) =>
      f.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
      f.fields.sourceId?.[0] === "directory-alt",
  );
  assert.ok(thirdAccept);
  const acceptedThird = inbox.submit(thirdAccept.fields);
  assert.equal(acceptedThird.status, "overview");
  assert.equal(acceptedThird.intention?.kind, "accept-source");
  assert.equal(acceptedThird.intention?.sourceId, "directory-alt");

  // All 3 intentions recorded, snapshot never mutated
  assert.equal(inbox.intentions().length, 3);
  assert.deepEqual(
    inbox.intentions().map((item) => [item.kind, item.sourceId]),
    [
      ["accept-source", "skillsmp"],
      ["leave-pending", "catalog"],
      ["accept-source", "directory-alt"],
    ],
  );
  assert.deepEqual(snapshot, original);
});

test("cancellation preserves all pending entries and returns to overview", () => {
  const snapshot = mixedPendingSnapshot();
  const original = structuredClone(snapshot);
  const inbox = createSourceReviewInbox({
    readSnapshot: () => snapshot,
  });

  const opened = inbox.open();
  const nextForm = formsOf(opened.view).find(
    (f) => f.fields.action?.[0] === NEXT_SOURCE_REVIEW_ACTION,
  );
  const reviewing = inbox.submit(nextForm.fields);
  const cancelForm = formsOf(reviewing.view).find(
    (f) => f.fields.action?.[0] === CANCEL_SOURCE_REVIEW_ACTION,
  );
  assert.ok(cancelForm);

  const cancelled = inbox.submit(cancelForm.fields);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.focusedSourceId, null);
  assert.equal(cancelled.outstandingCount, 3);
  assert.equal(cancelled.intention?.kind, "cancel-review");
  assert.equal(cancelled.intention?.revision, 2);

  const html = renderNodes(cancelled.view.body);
  assert.match(html, /cancelled/i);
  assert.match(html, /skillsmp/);
  assert.match(html, /Example Catalog/);
  assert.match(html, /Alt Directory/);
  assert.deepEqual(snapshot, original);
});

test("cancel requires the current revision", () => {
  let snapshot = mixedPendingSnapshot();
  const inbox = createSourceReviewInbox({ readSnapshot: () => snapshot });
  const opened = inbox.open();
  const reviewing = inbox.submit(
    formsOf(opened.view).find(
      (form) => form.fields.action?.[0] === NEXT_SOURCE_REVIEW_ACTION,
    ).fields,
  );
  const cancel = formsOf(reviewing.view).find(
    (form) => form.fields.action?.[0] === CANCEL_SOURCE_REVIEW_ACTION,
  );
  assert.ok(cancel);

  snapshot = {
    ...snapshot,
    state: { ...snapshot.state, list: { ...snapshot.state.list, revision: 3 } },
  };
  const stale = inbox.submit(cancel.fields);
  assert.equal(stale.status, "superseded");
  assert.deepEqual(inbox.intentions(), []);

  const missingRevision = inbox.submit({
    action: [CANCEL_SOURCE_REVIEW_ACTION],
  });
  assert.equal(missingRevision.status, "rejected");
  assert.equal(missingRevision.reason, "invalid-selection");
  assert.deepEqual(inbox.intentions(), []);
});

test("redisplays the current revision when a newer list supersedes the one on screen", async (t) => {
  let current = mixedPendingSnapshot();
  const inbox = createSourceReviewInbox({
    readSnapshot: () => current,
  });

  const opened = inbox.open();
  const rev2Forms = formsOf(opened.view);
  const rev2Accept = rev2Forms.find(
    (f) =>
      f.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
      f.fields.sourceId?.[0] === "catalog",
  );
  const rev2Next = rev2Forms.find(
    (f) => f.fields.action?.[0] === NEXT_SOURCE_REVIEW_ACTION,
  );
  const rev2Overview = {
    action: [OVERVIEW_SOURCE_REVIEW_ACTION],
    revision: ["2"],
  };
  assert.ok(rev2Accept);
  assert.ok(rev2Next);

  // Newer revision 3 supersedes revision 2
  const updated = applySourceUpdate(current.state, {
    format: 1,
    revision: 3,
    sources: [
      makeSource({ baseUrl: "https://rev3-skillsmp.example" }),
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
        id: "brand-new",
        name: "Brand New Rev3",
        connector: "skills-directory",
        baseUrl: "https://brand-new.example",
        enabled: true,
        saveResults: false,
      }),
    ],
  });
  current = { state: updated.state, notices: updated.notices };

  for (const [label, fields] of [
    ["stale accept", rev2Accept.fields],
    ["stale next", rev2Next.fields],
    ["stale overview", rev2Overview],
  ]) {
    await t.test(`rejects ${label} and redisplays revision 3`, () => {
      const result = inbox.submit(fields);
      assert.equal(result.status, "superseded");
      assert.equal(result.revision, 3);
      assert.equal(result.focusedSourceId, null);
      assert.equal(result.intention, null);
      const html = renderNodes(result.view.body);
      assert.match(html, /Revision 3/);
      assert.match(html, /Brand New Rev3/);
      assert.match(html, /https:\/\/rev3-skillsmp\.example/);
      assert.match(html, /superseded|revision changed/i);
    });
  }

  assert.deepEqual(inbox.intentions(), []);
});

test("same-revision entry replacement or removal is rejected without side effects", () => {
  let current = mixedPendingSnapshot();
  const inbox = createSourceReviewInbox({
    readSnapshot: () => current,
  });

  const opened = inbox.open();
  const acceptCatalog = formsOf(opened.view).find(
    (f) =>
      f.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
      f.fields.sourceId?.[0] === "catalog",
  );
  assert.ok(acceptCatalog);

  // Replace catalog's address at the same revision
  const replaced = structuredClone(current);
  replaced.state.waiting = replaced.state.waiting.map((entry) =>
    entry.id === "catalog"
      ? { ...entry, baseUrl: "https://tampered.example" }
      : entry,
  );
  current = replaced;

  const rejectedChange = inbox.submit(acceptCatalog.fields);
  assert.equal(rejectedChange.status, "rejected");
  assert.equal(rejectedChange.reason, "entry-changed");
  assert.equal(rejectedChange.intention, null);
  assert.match(renderNodes(rejectedChange.view.body), /tampered\.example/);

  // Remove catalog at the same revision
  const removed = structuredClone(current);
  removed.state.waiting = removed.state.waiting.filter(
    (entry) => entry.id !== "catalog",
  );
  current = removed;

  const rejectedRemoval = inbox.submit(acceptCatalog.fields);
  assert.equal(rejectedRemoval.status, "rejected");
  assert.equal(rejectedRemoval.reason, "source-removed");
  assert.equal(rejectedRemoval.intention, null);
  assert.deepEqual(inbox.intentions(), []);
});

test("same-revision replacement after review is outstanding again", () => {
  const mixed = mixedPendingSnapshot();
  let current = {
    ...mixed,
    state: {
      ...mixed.state,
      waiting: mixed.state.waiting.filter((entry) => entry.id === "catalog"),
    },
  };
  const inbox = createSourceReviewInbox({ readSnapshot: () => current });
  const opened = inbox.open();
  const acceptCatalog = formsOf(opened.view).find(
    (form) =>
      form.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
      form.fields.sourceId?.[0] === "catalog",
  );
  assert.ok(acceptCatalog);
  const accepted = inbox.submit(acceptCatalog.fields);
  assert.equal(accepted.intention?.kind, "accept-source");

  current = {
    ...current,
    state: {
      ...current.state,
      waiting: current.state.waiting.map((entry) =>
        entry.id === "catalog"
          ? { ...entry, baseUrl: "https://replacement.example" }
          : entry,
      ),
    },
  };
  const next = inbox.submit({
    action: [NEXT_SOURCE_REVIEW_ACTION],
    revision: ["2"],
  });
  assert.equal(next.status, "reviewing");
  assert.equal(next.focusedSourceId, "catalog");
  assert.match(renderNodes(next.view.body), /replacement\.example/);
});

test("mutating a returned acceptance does not change the recorded intention", () => {
  const snapshot = mixedPendingSnapshot();
  const inbox = createSourceReviewInbox({ readSnapshot: () => snapshot });
  const acceptCatalog = formsOf(inbox.open().view).find(
    (form) =>
      form.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
      form.fields.sourceId?.[0] === "catalog",
  );
  assert.ok(acceptCatalog);
  const result = inbox.submit(acceptCatalog.fields);
  assert.equal(result.intention?.kind, "accept-source");
  const recorded = inbox.intentions()[0];
  assert.equal(recorded.kind, "accept-source");
  if (result.intention?.kind === "accept-source") {
    result.intention.proposedState.list.sources[0].baseUrl =
      "https://caller-mutated.example";
  }
  const afterMutation = inbox.intentions()[0];
  assert.equal(afterMutation.kind, "accept-source");
  if (afterMutation.kind === "accept-source") {
    assert.notEqual(
      afterMutation.proposedState.list.sources[0].baseUrl,
      "https://caller-mutated.example",
    );
  }
});

test("failed refresh displays update failure while keeping active copy and pending entries separate", () => {
  const mixed = mixedPendingSnapshot();
  const snapshot = {
    state: mixed.state,
    notices: [
      ...mixed.notices,
      {
        kind: "update-failed",
        message:
          "The source update could not be loaded; the last good list is in use.",
      },
    ],
  };
  const inbox = createSourceReviewInbox({
    readSnapshot: () => snapshot,
  });

  const opened = inbox.open();
  assert.equal(opened.status, "overview");
  assert.equal(opened.outstandingCount, 3);
  const html = renderNodes(opened.view.body);
  assert.match(html, /Update failed/);
  assert.match(html, /last good list is in use/);
  assert.match(html, /Active source list/);
  assert.match(html, /https:\/\/skillsmp\.com/);
  assert.match(html, /Example Catalog/);
  assert.match(opened.view.announcement ?? "", /update failed/i);
});

test("reopening after a partial review shows updated active copy and only remaining pending entries", () => {
  const initial = mixedPendingSnapshot();
  const firstInbox = createSourceReviewInbox({
    readSnapshot: () => initial,
  });
  const firstView = firstInbox.open();
  const acceptCatalog = formsOf(firstView.view).find(
    (f) =>
      f.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
      f.fields.sourceId?.[0] === "catalog",
  );
  assert.ok(acceptCatalog);
  const accepted = firstInbox.submit(acceptCatalog.fields);
  assert.equal(accepted.intention?.kind, "accept-source");

  // Caller applies the intention externally and reopens the inbox
  const partialState = acceptSource(initial.state, "catalog");
  const reopenedSnapshot = {
    state: partialState,
    notices: initial.notices.filter((notice) => notice.id !== "catalog"),
  };
  const reopenedInbox = createSourceReviewInbox({
    readSnapshot: () => reopenedSnapshot,
  });

  const reopened = reopenedInbox.open();
  assert.equal(reopened.status, "overview");
  assert.equal(reopened.outstandingCount, 2);

  const html = renderNodes(reopened.view.body);
  assert.match(html, /Active source list/);
  assert.match(html, /https:\/\/catalog\.example/);

  // Only skillsmp and directory-alt remain pending with accept buttons
  const remainingAcceptIds = formsOf(reopened.view)
    .filter((f) => f.fields.action?.[0] === ACCEPT_SOURCE_ACTION)
    .map((f) => f.fields.sourceId?.[0]);
  assert.deepEqual(remainingAcceptIds, ["skillsmp", "directory-alt"]);

  // Next outstanding goes straight to skillsmp
  const nextStep = reopenedInbox.submit({
    action: [NEXT_SOURCE_REVIEW_ACTION],
    revision: ["2"],
  });
  assert.equal(nextStep.status, "reviewing");
  assert.equal(nextStep.focusedSourceId, "skillsmp");
});

test("rejects malformed actions and renders escaped HTML for hostile text", () => {
  const base = mixedPendingSnapshot();
  base.notices.push({
    kind: "update-failed",
    message: '<script>alert("xss")</script>',
  });
  const inbox = createSourceReviewInbox({
    readSnapshot: () => base,
  });

  for (const bad of [
    {},
    { action: ["unknown"] },
    { action: [NEXT_SOURCE_REVIEW_ACTION, NEXT_SOURCE_REVIEW_ACTION] },
    { action: [NEXT_SOURCE_REVIEW_ACTION], revision: ["not-a-number"] },
    { action: [OVERVIEW_SOURCE_REVIEW_ACTION], revision: ["-1"] },
  ]) {
    const result = inbox.submit(bad);
    assert.equal(result.status, "rejected");
    assert.equal(result.intention, null);
  }
  assert.deepEqual(inbox.intentions(), []);

  const opened = inbox.open();
  const page = renderPage(opened.view);
  const update = renderUpdate(opened.view);
  assert.doesNotMatch(page, /<script>alert/);
  assert.doesNotMatch(update.main, /<script>alert/);
  assert.match(page, /&lt;script&gt;alert/);
});
