import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  formatDailyLimitValue,
  formatSaveResultsValue,
  renderSourceInboxLimitDetails,
} from "../packages/picker/src/source-inbox-limit-details.ts";
import {
  ACCEPT_SOURCE_ACTION,
  CANCEL_SOURCE_REVIEW_ACTION,
  LEAVE_SOURCE_PENDING_ACTION,
} from "../packages/picker/src/source-review-actions.ts";
import { NEXT_SOURCE_REVIEW_ACTION } from "../packages/picker/src/source-review-inbox.ts";
import {
  createInMemoryReviewRecorder,
  createSourceUpdateReviewPage,
  INSPECT_LATEST_CHANGE_ACTION,
  RETURN_TO_INBOX_ACTION,
} from "../packages/picker/src/source-update-review-page.ts";

function makeEntry(overrides = {}) {
  return {
    id: "skillsmp",
    name: "SkillsMP",
    connector: "skillsmp",
    baseUrl: "https://skillsmp.example",
    enabled: true,
    saveResults: false,
    dailyLimit: 50,
    ...overrides,
  };
}

function makeSnapshot(revision, sources, waiting = [], options = {}) {
  return {
    state: {
      list: {
        format: 1,
        revision,
        sources: structuredClone(sources),
      },
      waiting: structuredClone(waiting),
    },
    notices: structuredClone(options.notices ?? []),
    ...(options.optIns !== undefined
      ? { optIns: new Set(options.optIns) }
      : {}),
  };
}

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

function findForm(view, action, sourceId) {
  return extractForms({ tag: "div", attrs: {}, children: view.body }).find(
    (form) =>
      form.fields.action?.[0] === action &&
      (sourceId === undefined || form.fields.sourceId?.[0] === sourceId),
  );
}

test("explains a settings-only change, distinguishes omitted from numeric limits, and separates current from proposed values", () => {
  const activeEntry = makeEntry({
    id: "skillsmp",
    name: "SkillsMP",
    baseUrl: "https://skillsmp.example",
    saveResults: false,
    dailyLimit: 50,
  });
  const active = makeSnapshot(1, [activeEntry]);
  const proposed = makeSnapshot(
    2,
    [activeEntry],
    [
      makeEntry({
        id: "skillsmp",
        name: "SkillsMP",
        baseUrl: "https://skillsmp.example",
        saveResults: true,
        dailyLimit: undefined,
      }),
    ],
  );
  const activeBefore = structuredClone(active);
  const proposedBefore = structuredClone(proposed);
  const recorder = createInMemoryReviewRecorder();

  const page = createSourceUpdateReviewPage({
    activeSnapshot: active,
    proposedSnapshot: proposed,
    recorder,
  });

  const overview = page.open();
  const overviewHtml = renderNodes(overview.view.body);
  assert.match(
    overviewHtml,
    /Settings-only change \(destination unchanged\)\./,
  );
  assert.match(
    overviewHtml,
    /Destination unchanged:[\s\S]*https:\/\/skillsmp\.example/,
  );
  assert.match(
    overviewHtml,
    /Current local result saving<\/dt><dd>Not saved locally \(disabled\)<\/dd>/,
  );
  assert.match(
    overviewHtml,
    /Proposed local result saving<\/dt><dd>Saved locally \(enabled\) \(Would enable local result saving\)<\/dd>/,
  );
  assert.match(
    overviewHtml,
    /Current daily request limit<\/dt><dd>50 requests per day<\/dd>/,
  );
  assert.match(
    overviewHtml,
    /Proposed daily request limit<\/dt><dd>Omitted \(no numeric daily request limit configured\) \(Would omit numeric daily request limit\)<\/dd>/,
  );

  const inspected = page.submit({ action: [INSPECT_LATEST_CHANGE_ACTION] });
  assert.equal(inspected.status, "inspecting-change");
  assert.equal(inspected.revision, 2);
  assert.equal(inspected.intention, null);
  assert.deepEqual(recorder.intentions(), []);

  const inspectHtml = renderNodes(inspected.view.body);
  assert.match(
    inspectHtml,
    /Proposed settings and daily request limits \(revision 2\)/,
  );
  assert.match(
    inspectHtml,
    /an omitted limit is distinct from a numeric limit/,
  );
  assert.match(inspectHtml, /Settings-only change \(destination unchanged\)\./);

  const returnForm = findForm(inspected.view, RETURN_TO_INBOX_ACTION);
  assert.ok(returnForm);
  assert.equal(returnForm.fields.revision[0], "2");

  const resumed = page.submit(returnForm.fields);
  assert.equal(resumed.status, "reviewing");
  assert.equal(resumed.revision, 2);
  assert.deepEqual(recorder.intentions(), []);

  const acceptForm = findForm(resumed.view, ACCEPT_SOURCE_ACTION, "skillsmp");
  const leaveForm = findForm(
    resumed.view,
    LEAVE_SOURCE_PENDING_ACTION,
    "skillsmp",
  );
  const cancelForm = findForm(resumed.view, CANCEL_SOURCE_REVIEW_ACTION);
  assert.equal(acceptForm?.fields.revision[0], "2");
  assert.equal(leaveForm?.fields.revision[0], "2");
  assert.equal(cancelForm?.fields.revision[0], "2");

  assert.deepEqual(active, activeBefore);
  assert.deepEqual(proposed, proposedBefore);
});

test("explains a rename with the same destination without claiming the address changed", () => {
  const activeEntry = makeEntry({
    id: "catalog",
    name: "Old Catalog",
    connector: "skills-directory",
    baseUrl: "https://catalog.example",
    saveResults: true,
    dailyLimit: 25,
  });
  const active = makeSnapshot(1, [activeEntry]);
  const proposed = makeSnapshot(
    2,
    [activeEntry],
    [
      makeEntry({
        id: "catalog",
        name: "Renamed Catalog",
        connector: "skills-directory",
        baseUrl: "https://catalog.example",
        saveResults: true,
        dailyLimit: 25,
      }),
    ],
  );
  const recorder = createInMemoryReviewRecorder();

  const page = createSourceUpdateReviewPage({
    activeSnapshot: active,
    proposedSnapshot: proposed,
    recorder,
  });

  page.open();
  const inspected = page.submit({ action: [INSPECT_LATEST_CHANGE_ACTION] });
  assert.equal(inspected.status, "inspecting-change");
  assert.deepEqual(recorder.intentions(), []);

  const html = renderNodes(inspected.view.body);
  assert.match(html, /Renamed with the same destination/);
  assert.match(html, /Old Catalog/);
  assert.match(html, /Renamed Catalog/);
  assert.match(html, /https:\/\/catalog\.example/);
  assert.match(html, /result saving and daily request limit are unchanged/i);
  assert.match(
    html,
    /Current daily request limit<\/dt><dd>25 requests per day<\/dd>/,
  );
  assert.match(
    html,
    /Proposed daily request limit<\/dt><dd>25 requests per day \(Unchanged\)<\/dd>/,
  );
  assert.doesNotMatch(html, /Current destination:/);
});

test("shows withdrawn proposal details after a revision removes it from waiting", () => {
  const activeEntry = makeEntry();
  const active = makeSnapshot(1, [activeEntry]);
  const rev2 = makeSnapshot(
    2,
    [activeEntry],
    [
      makeEntry({
        id: "catalog",
        name: "Temporary Catalog",
        connector: "skills-directory",
        baseUrl: "https://temp.example",
        saveResults: true,
        dailyLimit: 12,
      }),
    ],
  );
  const rev3 = makeSnapshot(3, [activeEntry], []);

  let currentProposed = rev2;
  const recorder = createInMemoryReviewRecorder();
  const page = createSourceUpdateReviewPage({
    activeSnapshot: active,
    proposedSnapshot: rev2,
    readProposedSnapshot: () => currentProposed,
    recorder,
  });

  page.open();
  currentProposed = rev3;
  const inspected = page.submit({ action: [INSPECT_LATEST_CHANGE_ACTION] });
  assert.equal(inspected.status, "inspecting-change");
  assert.equal(inspected.revision, 3);
  assert.deepEqual(recorder.intentions(), []);

  const html = renderNodes(inspected.view.body);
  assert.match(html, /Temporary Catalog/);
  assert.match(html, /Proposal withdrawn/);
  assert.match(html, /Withdrawn proposal \(no longer waiting for review\)/);
  assert.match(html, /12 requests per day/);
  assert.match(html, /Saved locally \(enabled\)/);
  assert.match(html, /Not currently configured/);
});

test("reopens inspection with updated settings when a newer revision arrives before return and records no intention", () => {
  const activeEntry = makeEntry({
    id: "skillsmp",
    name: "SkillsMP",
    baseUrl: "https://skillsmp.example",
    saveResults: false,
    dailyLimit: 50,
  });
  const active = makeSnapshot(1, [activeEntry]);
  const rev2 = makeSnapshot(
    2,
    [activeEntry],
    [
      makeEntry({
        id: "skillsmp",
        name: "SkillsMP",
        baseUrl: "https://skillsmp.example",
        saveResults: false,
        dailyLimit: 30,
      }),
    ],
  );
  const rev3 = makeSnapshot(
    3,
    [activeEntry],
    [
      makeEntry({
        id: "skillsmp",
        name: "SkillsMP",
        baseUrl: "https://mirror.example",
        saveResults: true,
        dailyLimit: undefined,
      }),
    ],
  );

  let currentProposed = rev2;
  const recorder = createInMemoryReviewRecorder();
  const page = createSourceUpdateReviewPage({
    activeSnapshot: active,
    proposedSnapshot: rev2,
    readProposedSnapshot: () => currentProposed,
    recorder,
  });

  page.open();
  const firstInspect = page.submit({ action: [INSPECT_LATEST_CHANGE_ACTION] });
  assert.equal(firstInspect.status, "inspecting-change");
  assert.equal(firstInspect.revision, 2);
  assert.match(renderNodes(firstInspect.view.body), /30 requests per day/);
  assert.deepEqual(recorder.intentions(), []);

  const staleReturnForm = findForm(firstInspect.view, RETURN_TO_INBOX_ACTION);
  assert.ok(staleReturnForm);
  assert.equal(staleReturnForm.fields.revision[0], "2");

  // Newer revision arrives before the user returns to the inbox.
  currentProposed = rev3;
  const reopenedInspect = page.submit(staleReturnForm.fields);
  assert.equal(reopenedInspect.status, "inspecting-change");
  assert.equal(reopenedInspect.revision, 3);
  assert.equal(reopenedInspect.proposalChangedDuringReview, true);
  assert.equal(reopenedInspect.intention, null);
  assert.deepEqual(recorder.intentions(), []);

  const reopenedHtml = renderNodes(reopenedInspect.view.body);
  assert.match(
    reopenedHtml,
    /Proposed settings and daily request limits \(revision 3\)/,
  );
  assert.match(reopenedHtml, /https:\/\/mirror\.example/);
  assert.match(reopenedHtml, /Destination and settings would both change\./);
  assert.match(reopenedHtml, /Would enable local result saving/);
  assert.match(
    reopenedHtml,
    /Omitted \(no numeric daily request limit configured\)/,
  );

  const freshReturnForm = findForm(
    reopenedInspect.view,
    RETURN_TO_INBOX_ACTION,
  );
  assert.ok(freshReturnForm);
  assert.equal(freshReturnForm.fields.revision[0], "3");

  const resumed = page.submit(freshReturnForm.fields);
  assert.equal(resumed.status, "reviewing");
  assert.equal(resumed.revision, 3);
  assert.deepEqual(recorder.intentions(), []);

  const acceptForm = findForm(resumed.view, ACCEPT_SOURCE_ACTION, "skillsmp");
  assert.ok(acceptForm);
  assert.equal(acceptForm.fields.revision[0], "3");

  // Stale revision action is refused with no side effects.
  const staleSubmit = page.submit({
    ...acceptForm.fields,
    revision: ["2"],
  });
  assert.equal(staleSubmit.status, "superseded");
  assert.equal(staleSubmit.intention, null);
  assert.deepEqual(recorder.intentions(), []);

  // Submitting for the displayed revision records the intention.
  const overview = page.open();
  const nextForm = findForm(overview.view, NEXT_SOURCE_REVIEW_ACTION);
  assert.ok(nextForm);
  const focused = page.submit(nextForm.fields);
  const currentAccept = findForm(
    focused.view,
    ACCEPT_SOURCE_ACTION,
    "skillsmp",
  );
  assert.ok(currentAccept);
  assert.equal(currentAccept.fields.revision[0], "3");
  const accepted = page.submit(currentAccept.fields);
  assert.equal(accepted.intention?.kind, "accept-source");
  assert.equal(accepted.intention?.revision, 3);
  assert.equal(recorder.intentions().length, 1);
});

test("formats omitted and numeric limits and renders empty state when there are no proposals", () => {
  assert.equal(
    formatDailyLimitValue(undefined),
    "Omitted (no numeric daily request limit configured)",
  );
  assert.equal(formatDailyLimitValue(10), "10 requests per day");
  assert.equal(formatSaveResultsValue(false), "Not saved locally (disabled)");
  assert.equal(formatSaveResultsValue(true), "Saved locally (enabled)");

  const emptyState = makeSnapshot(4, [makeEntry()], []).state;
  const html = renderNodes([
    renderSourceInboxLimitDetails({
      activeState: emptyState,
      previousState: emptyState,
      proposedState: emptyState,
    }),
  ]);
  assert.match(
    html,
    /No proposed source settings or daily request limits to compare at revision 4\./,
  );
});
