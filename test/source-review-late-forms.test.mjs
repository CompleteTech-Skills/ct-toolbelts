import assert from "node:assert/strict";
import test from "node:test";
import { applySourceUpdate } from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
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
  id: "alpha",
  name: "Alpha Directory",
  connector: "skills-directory",
  baseUrl: "https://alpha.example",
  enabled: true,
  saveResults: false,
  dailyLimit: 25,
  ...overrides,
});

function extractForms(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.tag === "form") {
    const fields = {};
    const walk = (child) => {
      if (!child || typeof child !== "object") return;
      if (child.tag === "input" && child.attrs?.type === "hidden") {
        const name = child.attrs.name;
        const value = child.attrs.value;
        fields[name] = fields[name] ? [...fields[name], value] : [value];
      }
      if (Array.isArray(child.children)) {
        for (const nested of child.children) walk(nested);
      }
    };
    walk(node);
    out.push({ fields });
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

function baseState() {
  return {
    list: {
      format: 1,
      revision: 1,
      sources: [
        makeSource({
          id: "existing",
          name: "Existing Source",
          baseUrl: "https://existing.example",
          dailyLimit: undefined,
        }),
      ],
    },
    waiting: [],
  };
}

function snapshotForRevision(revision, entries) {
  const result = applySourceUpdate(baseState(), {
    format: 1,
    revision,
    sources: [
      makeSource({
        id: "existing",
        name: "Existing Source",
        baseUrl: "https://existing.example",
        dailyLimit: undefined,
      }),
      ...entries,
    ],
  });
  return { state: result.state, notices: result.notices };
}

test("late forms from an earlier revision preserve current pass decisions and invalidation rules", () => {
  let current = snapshotForRevision(2, [
    makeSource({
      id: "alpha",
      name: "Alpha Rev2",
      baseUrl: "https://alpha-rev2.example",
    }),
    makeSource({
      id: "beta",
      name: "Beta Rev2",
      baseUrl: "https://beta-rev2.example",
    }),
  ]);
  const rev2Original = structuredClone(current);
  const inbox = createSourceReviewInbox({
    readSnapshot: () => current,
  });

  // Open revision 2 and save navigation + decision forms.
  const rev2Overview = inbox.open();
  assert.equal(rev2Overview.status, "overview");
  assert.equal(rev2Overview.revision, 2);

  const rev2Forms = formsOf(rev2Overview.view);
  const rev2Next = rev2Forms.find(
    (form) => form.fields.action?.[0] === NEXT_SOURCE_REVIEW_ACTION,
  );
  const rev2Accept = rev2Forms.find(
    (form) =>
      form.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
      form.fields.sourceId?.[0] === "alpha",
  );
  const rev2Leave = rev2Forms.find(
    (form) =>
      form.fields.action?.[0] === LEAVE_SOURCE_PENDING_ACTION &&
      form.fields.sourceId?.[0] === "beta",
  );
  const rev2Cancel = rev2Forms.find(
    (form) => form.fields.action?.[0] === CANCEL_SOURCE_REVIEW_ACTION,
  );
  assert.ok(rev2Next);
  assert.ok(rev2Accept);
  assert.ok(rev2Leave);
  assert.ok(rev2Cancel);

  // Enter focused view on revision 2 to capture the real return-to-overview form.
  const rev2Reviewing = inbox.submit(rev2Next.fields);
  assert.equal(rev2Reviewing.status, "reviewing");
  const rev2OverviewNav = formsOf(rev2Reviewing.view).find(
    (form) => form.fields.action?.[0] === OVERVIEW_SOURCE_REVIEW_ACTION,
  );
  assert.ok(rev2OverviewNav);
  assert.deepEqual(current, rev2Original);

  // Advance snapshot to revision 3 with three pending entries.
  current = snapshotForRevision(3, [
    makeSource({
      id: "alpha",
      name: "Alpha Rev3",
      baseUrl: "https://alpha-rev3.example",
    }),
    makeSource({
      id: "beta",
      name: "Beta Rev3",
      baseUrl: "https://beta-rev3.example",
    }),
    makeSource({
      id: "gamma",
      name: "Gamma Rev3",
      baseUrl: "https://gamma-rev3.example",
    }),
  ]);
  const rev3Original = structuredClone(current);

  const rev3Opened = inbox.open();
  assert.equal(rev3Opened.status, "overview");
  assert.equal(rev3Opened.revision, 3);
  assert.equal(rev3Opened.outstandingCount, 3);

  const rev3Forms = formsOf(rev3Opened.view);
  const rev3Next = rev3Forms.find(
    (form) => form.fields.action?.[0] === NEXT_SOURCE_REVIEW_ACTION,
  );
  const rev3AcceptAlpha = rev3Forms.find(
    (form) =>
      form.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
      form.fields.sourceId?.[0] === "alpha",
  );
  const rev3LeaveBeta = rev3Forms.find(
    (form) =>
      form.fields.action?.[0] === LEAVE_SOURCE_PENDING_ACTION &&
      form.fields.sourceId?.[0] === "beta",
  );
  assert.ok(rev3Next);
  assert.ok(rev3AcceptAlpha);
  assert.ok(rev3LeaveBeta);

  // Record an acceptance intention for alpha and defer beta in revision 3.
  const acceptedAlpha = inbox.submit(rev3AcceptAlpha.fields);
  assert.equal(acceptedAlpha.status, "reviewing");
  assert.equal(acceptedAlpha.focusedSourceId, "beta");
  assert.equal(acceptedAlpha.intention?.kind, "accept-source");
  assert.equal(acceptedAlpha.intention?.sourceId, "alpha");

  const deferredBeta = inbox.submit(rev3LeaveBeta.fields);
  assert.equal(deferredBeta.status, "overview");
  assert.equal(deferredBeta.intention?.kind, "leave-pending");
  assert.equal(deferredBeta.intention?.sourceId, "beta");
  assert.match(
    renderNodes(deferredBeta.view.body),
    /1 acceptance intention recorded, 1 left pending in this pass/,
  );

  const recordedBeforeLateForms = inbox.intentions();
  assert.equal(recordedBeforeLateForms.length, 2);

  // Submit every saved form from revision 2 while revision 3 is active.
  for (const [label, fields] of [
    ["next", rev2Next.fields],
    ["overview", rev2OverviewNav.fields],
    ["accept", rev2Accept.fields],
    ["leave-pending", rev2Leave.fields],
    ["cancel", rev2Cancel.fields],
  ]) {
    const stale = inbox.submit(fields);
    assert.equal(stale.status, "superseded", `${label} should be superseded`);
    assert.equal(stale.revision, 3, `${label} should return revision 3`);
    assert.equal(stale.outstandingCount, 3, `${label} should keep total count`);
    assert.equal(stale.focusedSourceId, null, `${label} should show overview`);
    assert.equal(stale.intention, null, `${label} must emit no intention`);
    assert.match(stale.message, /superseded/i);
    assert.deepEqual(
      inbox.intentions(),
      recordedBeforeLateForms,
      `${label} must not record a stale intention`,
    );

    const html = renderNodes(stale.view.body);
    assert.match(html, /superseded/i);
    assert.match(
      html,
      /Revision 3: 3 pending sources, 1 acceptance intention recorded, 1 left pending in this pass\./,
      `${label} must preserve current pass counts`,
    );
    assert.match(html, /Gamma Rev3/);

    // Next outstanding entry remains gamma after each stale submission.
    const nextAfterStale = inbox.submit(rev3Next.fields);
    assert.equal(nextAfterStale.status, "reviewing");
    assert.equal(nextAfterStale.focusedSourceId, "gamma");
  }

  // Replacing alpha at the same revision invalidates only alpha's decision.
  current = {
    ...current,
    state: {
      ...current.state,
      waiting: current.state.waiting.map((entry) =>
        entry.id === "alpha"
          ? { ...entry, baseUrl: "https://alpha-rev3-replaced.example" }
          : entry,
      ),
    },
  };

  const staleDuringSameRevReplace = inbox.submit(rev2Accept.fields);
  assert.equal(staleDuringSameRevReplace.status, "superseded");
  assert.equal(staleDuringSameRevReplace.revision, 3);
  const replacedHtml = renderNodes(staleDuringSameRevReplace.view.body);
  assert.match(
    replacedHtml,
    /Revision 3: 3 pending sources, 1 left pending in this pass\./,
  );
  assert.doesNotMatch(replacedHtml, /acceptance intention recorded/);
  assert.match(replacedHtml, /alpha-rev3-replaced\.example/);
  assert.deepEqual(inbox.intentions(), recordedBeforeLateForms);

  const nextAfterReplace = inbox.submit(rev3Next.fields);
  assert.equal(nextAfterReplace.status, "reviewing");
  assert.equal(nextAfterReplace.focusedSourceId, "alpha");

  // Changing the entire revision to 4 clears all revision-3 decisions.
  current = snapshotForRevision(4, [
    makeSource({
      id: "delta",
      name: "Delta Rev4",
      baseUrl: "https://delta-rev4.example",
    }),
    makeSource({
      id: "epsilon",
      name: "Epsilon Rev4",
      baseUrl: "https://epsilon-rev4.example",
    }),
  ]);

  const staleRev3 = inbox.submit(rev3Next.fields);
  assert.equal(staleRev3.status, "superseded");
  assert.equal(staleRev3.revision, 4);
  assert.equal(staleRev3.outstandingCount, 2);
  assert.equal(staleRev3.intention, null);
  assert.deepEqual(inbox.intentions(), recordedBeforeLateForms);
  const rev4Html = renderNodes(staleRev3.view.body);
  assert.match(rev4Html, /Revision 4: 2 pending sources\./);
  assert.doesNotMatch(rev4Html, /acceptance intention recorded/);
  assert.doesNotMatch(rev4Html, /left pending in this pass/);

  const rev4Next = formsOf(staleRev3.view).find(
    (form) => form.fields.action?.[0] === NEXT_SOURCE_REVIEW_ACTION,
  );
  assert.ok(rev4Next);
  const rev4Focus = inbox.submit(rev4Next.fields);
  assert.equal(rev4Focus.status, "reviewing");
  assert.equal(rev4Focus.focusedSourceId, "delta");

  // Never mutated earlier snapshots or emitted extra intentions.
  assert.deepEqual(inbox.intentions(), recordedBeforeLateForms);
  assert.equal(rev3Original.state.list.revision, 3);
  assert.deepEqual(
    rev2Original.state.waiting[0].baseUrl,
    "https://alpha-rev2.example",
  );
});
