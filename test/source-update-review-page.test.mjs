import assert from "node:assert/strict";
import test from "node:test";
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
  NEXT_SOURCE_REVIEW_ACTION,
  OVERVIEW_SOURCE_REVIEW_ACTION,
} from "../packages/picker/src/source-review-inbox.ts";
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
      ...(options.lobehubAvailability !== undefined
        ? { lobehubAvailability: structuredClone(options.lobehubAvailability) }
        : {}),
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
  return formsOf(view).find(
    (form) =>
      form.fields.action?.[0] === action &&
      (sourceId === undefined || form.fields.sourceId?.[0] === sourceId),
  );
}

test("opens with supplied active and proposed snapshots, renders cleanly, and never mutates inputs", () => {
  const active = makeSnapshot(1, [
    makeEntry({
      id: "skillsmp",
      name: "SkillsMP",
      baseUrl: "https://skillsmp.example",
    }),
  ]);
  const proposed = makeSnapshot(
    2,
    active.state.list.sources,
    [
      makeEntry({
        id: "catalog",
        name: "Example Catalog",
        connector: "skills-directory",
        baseUrl: "https://catalog.example",
        dailyLimit: 20,
      }),
    ],
    {
      notices: [
        {
          kind: "new-source",
          id: "catalog",
          message: "New source available: Example Catalog.",
        },
      ],
    },
  );
  const activeBefore = structuredClone(active);
  const proposedBefore = structuredClone(proposed);
  const recorder = createInMemoryReviewRecorder();

  const page = createSourceUpdateReviewPage({
    activeSnapshot: active,
    proposedSnapshot: proposed,
    recorder,
  });

  const step = page.open();
  assert.equal(step.status, "overview");
  assert.equal(step.revision, 2);
  assert.equal(step.outstandingCount, 1);
  assert.equal(step.fallbackActive, false);
  assert.equal(step.proposalChangedDuringReview, false);
  assert.deepEqual(recorder.intentions(), []);

  const html = renderNodes(step.view.body);
  assert.match(html, /Currently used destinations/);
  assert.match(html, /https:\/\/skillsmp\.example/);
  assert.match(html, /Revision catch-up summary/);
  assert.match(html, /Example Catalog/);
  assert.match(html, /New sources since reviewed copy/);

  // Standalone page and update helpers must both succeed without throwing.
  const fullPage = renderPage(step.view);
  assert.match(fullPage, /^<!doctype html>/);
  const update = renderUpdate(step.view);
  assert.equal(update.title, step.view.title);

  // Inputs remain untouched.
  assert.deepEqual(active, activeBefore);
  assert.deepEqual(proposed, proposedBefore);
});

test("falls back when active or waiting proposal entries violate source-list rules", () => {
  const active = makeSnapshot(1, [makeEntry()]);
  const validProposed = makeSnapshot(2, active.state.list.sources);
  const invalidEntries = [
    makeEntry({ connector: "not-a-connector" }),
    makeEntry({ baseUrl: "http://plain.example" }),
    makeEntry({ dailyLimit: -1 }),
  ];

  for (const entry of invalidEntries) {
    for (const location of ["active", "waiting"]) {
      const page = createSourceUpdateReviewPage({
        activeSnapshot: active,
        proposedSnapshot: validProposed,
      });
      page.open();
      const next =
        location === "active"
          ? makeSnapshot(3, [entry])
          : makeSnapshot(3, validProposed.state.list.sources, [entry]);
      const step = page.proposeSnapshot(next);

      assert.equal(step.status, "fallback", `${location}: ${entry.connector}`);
      assert.equal(step.fallbackActive, true);
      assert.equal(step.revision, 2);
      assert.equal(step.outstandingCount, 0);
    }
  }
});

test("refreshes notices and opt-ins when proposal content is unchanged", () => {
  const active = makeSnapshot(1, [makeEntry()]);
  const lobehub = makeEntry({
    id: "lobehub",
    name: "LobeHub",
    connector: "lobehub",
    baseUrl: "https://market.lobehub.com",
    enabled: true,
    saveResults: false,
    dailyLimit: undefined,
  });
  const initial = makeSnapshot(2, active.state.list.sources, [lobehub], {
    optIns: ["lobehub"],
  });
  const page = createSourceUpdateReviewPage({
    activeSnapshot: active,
    proposedSnapshot: initial,
  });

  page.open();
  const refreshed = page.proposeSnapshot(
    makeSnapshot(2, active.state.list.sources, [lobehub], {
      notices: [{ kind: "update-failed", message: "New failure notice" }],
      optIns: [],
    }),
  );

  assert.equal(refreshed.proposalChangedDuringReview, false);
  assert.deepEqual(refreshed.preservedNotices, [
    { kind: "update-failed", message: "New failure notice" },
  ]);
  const focused = page.submit(
    findForm(refreshed.view, NEXT_SOURCE_REVIEW_ACTION).fields,
  );
  assert.match(renderNodes(focused.view.body), /Disabled by default/);
  assert.doesNotMatch(
    renderNodes(focused.view.body),
    /Enabled while the opt-in remains on/,
  );
});

test("records new source acceptance intention in memory only without activating or persisting", () => {
  const active = makeSnapshot(1, [makeEntry()]);
  const newSource = makeEntry({
    id: "catalog",
    name: "Example Catalog",
    connector: "skills-directory",
    baseUrl: "https://catalog.example",
    enabled: true,
    saveResults: false,
    dailyLimit: 15,
  });
  const proposed = makeSnapshot(2, active.state.list.sources, [newSource], {
    notices: [
      {
        kind: "new-source",
        id: "catalog",
        message: "New source available: Example Catalog.",
      },
    ],
  });
  const recorder = createInMemoryReviewRecorder();

  const page = createSourceUpdateReviewPage({
    activeSnapshot: active,
    proposedSnapshot: proposed,
    recorder,
  });

  const overview = page.open();
  const nextForm = findForm(overview.view, NEXT_SOURCE_REVIEW_ACTION);
  assert.ok(nextForm);

  const focused = page.submit(nextForm.fields);
  assert.equal(focused.status, "reviewing");
  assert.equal(focused.focusedSourceId, "catalog");

  const acceptForm = findForm(focused.view, ACCEPT_SOURCE_ACTION, "catalog");
  assert.ok(acceptForm);

  const accepted = page.submit(acceptForm.fields);
  assert.equal(accepted.status, "overview");
  assert.equal(accepted.intention?.kind, "accept-source");
  assert.equal(accepted.intention?.sourceId, "catalog");
  assert.equal(accepted.intention?.changeKind, "new-source");

  assert.equal(recorder.intentions().length, 1);
  assert.equal(recorder.intentions()[0].kind, "accept-source");
  assert.equal(recorder.intentions()[0].sourceId, "catalog");

  // Active snapshot and proposed waiting list are unchanged in place.
  assert.equal(active.state.list.sources.length, 1);
  assert.equal(proposed.state.waiting.length, 1);
  assert.equal(
    accepted.intentions[0].proposedState.list.sources.some(
      (entry) => entry.id === "catalog",
    ),
    true,
  );
});

test("shows two entries sharing a destination independently and records only the chosen intention", () => {
  const sharedUrl = "https://shared.example";
  const active = makeSnapshot(1, [
    makeEntry({
      id: "alpha",
      name: "Alpha Source",
      connector: "skills-directory",
      baseUrl: "https://alpha-old.example",
      dailyLimit: undefined,
    }),
  ]);
  const sharedA = makeEntry({
    id: "alpha",
    name: "Alpha Source",
    connector: "skills-directory",
    baseUrl: sharedUrl,
    dailyLimit: undefined,
  });
  const sharedB = makeEntry({
    id: "beta",
    name: "Beta Source",
    connector: "skillsmp",
    baseUrl: sharedUrl,
    dailyLimit: 30,
  });
  const proposed = makeSnapshot(
    2,
    active.state.list.sources,
    [sharedA, sharedB],
    {
      notices: [
        {
          kind: "address-changed",
          id: "alpha",
          message: "Address changed for Alpha Source.",
        },
        {
          kind: "new-source",
          id: "beta",
          message: "New source available: Beta Source.",
        },
      ],
    },
  );
  const recorder = createInMemoryReviewRecorder();

  const page = createSourceUpdateReviewPage({
    activeSnapshot: active,
    proposedSnapshot: proposed,
    recorder,
  });

  const overview = page.open();
  const html = renderNodes(overview.view.body);
  assert.match(html, /Shared destinations/);
  assert.match(html, /https:\/\/shared\.example/);
  assert.match(html, /Alpha Source/);
  assert.match(html, /Beta Source/);
  assert.match(html, /independent/i);

  // Accept only Alpha Source; Beta Source remains outstanding and unrecorded.
  const acceptAlpha = findForm(overview.view, ACCEPT_SOURCE_ACTION, "alpha");
  assert.ok(acceptAlpha);

  const afterAlpha = page.submit(acceptAlpha.fields);
  assert.equal(afterAlpha.status, "reviewing");
  assert.equal(afterAlpha.focusedSourceId, "beta");
  assert.equal(recorder.intentions().length, 1);
  assert.equal(recorder.intentions()[0].sourceId, "alpha");
  assert.equal(
    afterAlpha.intentions[0].proposedState.waiting.some(
      (entry) => entry.id === "beta",
    ),
    true,
  );
  assert.equal(
    afterAlpha.intentions[0].proposedState.list.sources.some(
      (entry) => entry.id === "beta",
    ),
    false,
  );

  // Leave Beta Source pending.
  const leaveBeta = findForm(
    afterAlpha.view,
    LEAVE_SOURCE_PENDING_ACTION,
    "beta",
  );
  assert.ok(leaveBeta);
  const afterBeta = page.submit(leaveBeta.fields);
  assert.equal(afterBeta.status, "overview");
  assert.equal(recorder.intentions().length, 2);
  assert.equal(recorder.intentions()[1].kind, "leave-pending");
  assert.equal(recorder.intentions()[1].sourceId, "beta");
});

test("shows currently used destination when an address changes during review and lets user inspect before returning", () => {
  const activeEntry = makeEntry({
    id: "skillsmp",
    name: "SkillsMP",
    baseUrl: "https://skillsmp.example",
  });
  const active = makeSnapshot(1, [activeEntry]);
  const rev2 = makeSnapshot(
    2,
    [activeEntry],
    [
      makeEntry({
        id: "skillsmp",
        name: "SkillsMP",
        baseUrl: "https://mirror-one.example",
      }),
      makeEntry({
        id: "catalog",
        name: "Example Catalog",
        connector: "skills-directory",
        baseUrl: "https://catalog.example",
        dailyLimit: undefined,
      }),
    ],
    {
      notices: [
        {
          kind: "address-changed",
          id: "skillsmp",
          message: "SkillsMP address proposed to change to mirror-one.",
        },
        {
          kind: "new-source",
          id: "catalog",
          message: "New source available: Example Catalog.",
        },
      ],
    },
  );
  const rev3 = makeSnapshot(
    3,
    [activeEntry],
    [
      makeEntry({
        id: "skillsmp",
        name: "SkillsMP",
        baseUrl: "https://mirror-two.example",
      }),
      makeEntry({
        id: "catalog",
        name: "Example Catalog",
        connector: "skills-directory",
        baseUrl: "https://catalog.example",
        dailyLimit: undefined,
      }),
    ],
    {
      notices: [
        {
          kind: "address-changed",
          id: "skillsmp",
          message: "SkillsMP address proposed to change to mirror-two.",
        },
        {
          kind: "new-source",
          id: "catalog",
          message: "New source available: Example Catalog.",
        },
      ],
    },
  );
  const rev4 = makeSnapshot(
    4,
    [activeEntry],
    [
      makeEntry({
        id: "skillsmp",
        name: "SkillsMP",
        baseUrl: "https://mirror-three.example",
      }),
      makeEntry({
        id: "catalog",
        name: "Example Catalog",
        connector: "skills-directory",
        baseUrl: "https://catalog.example",
        dailyLimit: undefined,
      }),
    ],
    {
      notices: [
        {
          kind: "address-changed",
          id: "skillsmp",
          message: "SkillsMP address proposed to change to mirror-three.",
        },
        {
          kind: "new-source",
          id: "catalog",
          message: "New source available: Example Catalog.",
        },
      ],
    },
  );

  let currentProposed = rev2;
  const recorder = createInMemoryReviewRecorder();
  const page = createSourceUpdateReviewPage({
    activeSnapshot: active,
    proposedSnapshot: rev2,
    readProposedSnapshot: () => currentProposed,
    recorder,
  });

  const overview = page.open();
  const nextForm = findForm(overview.view, NEXT_SOURCE_REVIEW_ACTION);
  assert.ok(nextForm);

  const focused = page.submit(nextForm.fields);
  assert.equal(focused.status, "reviewing");
  assert.equal(focused.focusedSourceId, "skillsmp");

  const staleAccept = findForm(focused.view, ACCEPT_SOURCE_ACTION, "skillsmp");
  assert.ok(staleAccept);

  // Proposal changes to revision 3 while the user is reviewing skillsmp.
  currentProposed = rev3;

  const staleResult = page.submit(staleAccept.fields);
  assert.equal(staleResult.status, "superseded");
  assert.equal(staleResult.proposalChangedDuringReview, true);
  assert.equal(staleResult.intention, null);
  assert.deepEqual(recorder.intentions(), []);

  // Shows the currently used destination from active snapshot and lets user inspect.
  const staleHtml = renderNodes(staleResult.view.body);
  assert.match(staleHtml, /https:\/\/skillsmp\.example/);
  assert.match(staleHtml, /currently used destination/i);
  assert.match(staleHtml, /Proposal changed during review/i);

  const inspectForm = findForm(staleResult.view, INSPECT_LATEST_CHANGE_ACTION);
  assert.ok(inspectForm);

  const inspected = page.submit(inspectForm.fields);
  assert.equal(inspected.status, "inspecting-change");
  assert.equal(inspected.revision, 3);
  assert.deepEqual(recorder.intentions(), []);

  const inspectHtml = renderNodes(inspected.view.body);
  assert.match(inspectHtml, /Revision catch-up summary/);
  assert.match(inspectHtml, /https:\/\/mirror-one\.example/);
  assert.match(inspectHtml, /https:\/\/mirror-two\.example/);
  assert.match(inspectHtml, /https:\/\/skillsmp\.example/);

  // A new revision after Inspect must be surfaced before returning to the inbox.
  const returnForm = findForm(inspected.view, RETURN_TO_INBOX_ACTION);
  assert.ok(returnForm);

  currentProposed = rev4;
  const changedAgain = page.submit(returnForm.fields);
  assert.equal(changedAgain.status, "inspecting-change");
  assert.equal(changedAgain.revision, 4);
  assert.equal(changedAgain.proposalChangedDuringReview, true);
  const changedAgainHtml = renderNodes(changedAgain.view.body);
  assert.match(changedAgainHtml, /Proposal changed during review/i);
  assert.match(changedAgainHtml, /https:\/\/mirror-two\.example/);
  assert.match(changedAgainHtml, /https:\/\/mirror-three\.example/);

  const currentReturnForm = findForm(changedAgain.view, RETURN_TO_INBOX_ACTION);
  assert.ok(currentReturnForm);
  const resumed = page.submit(currentReturnForm.fields);
  assert.equal(resumed.status, "reviewing");
  assert.equal(resumed.revision, 4);
  assert.equal(resumed.proposalChangedDuringReview, false);
  assert.equal(resumed.focusedSourceId, "skillsmp");

  const overviewForm = findForm(resumed.view, OVERVIEW_SOURCE_REVIEW_ACTION);
  assert.ok(overviewForm);
  const backToOverview = page.submit(overviewForm.fields);
  assert.equal(backToOverview.status, "overview");
  assert.equal(backToOverview.revision, 4);
});

test("detects same-revision waiting entry address change during review without recording stale intention", () => {
  const activeEntry = makeEntry({
    id: "skillsmp",
    name: "SkillsMP",
    baseUrl: "https://skillsmp.example",
  });
  const active = makeSnapshot(1, [activeEntry]);
  const initialProposed = makeSnapshot(
    2,
    [activeEntry],
    [
      makeEntry({
        id: "skillsmp",
        name: "SkillsMP",
        baseUrl: "https://mirror-a.example",
      }),
    ],
  );
  const changedProposed = makeSnapshot(
    2,
    [activeEntry],
    [
      makeEntry({
        id: "skillsmp",
        name: "SkillsMP",
        baseUrl: "https://mirror-b.example",
      }),
    ],
  );

  let currentProposed = initialProposed;
  const recorder = createInMemoryReviewRecorder();
  const page = createSourceUpdateReviewPage({
    activeSnapshot: active,
    proposedSnapshot: initialProposed,
    readProposedSnapshot: () => currentProposed,
    recorder,
  });

  const overview = page.open();
  const staleAccept = findForm(overview.view, ACCEPT_SOURCE_ACTION, "skillsmp");
  assert.ok(staleAccept);

  currentProposed = changedProposed;
  const rejected = page.submit(staleAccept.fields);
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.proposalChangedDuringReview, true);
  assert.equal(rejected.intention, null);
  assert.deepEqual(recorder.intentions(), []);

  const html = renderNodes(rejected.view.body);
  assert.match(html, /https:\/\/skillsmp\.example/);
  assert.ok(findForm(rejected.view, INSPECT_LATEST_CHANGE_ACTION));
});

test("returning from inspection reopens it when the reader changes content at the same revision", () => {
  const activeEntry = makeEntry();
  const active = makeSnapshot(1, [activeEntry]);
  const initialProposed = makeSnapshot(
    2,
    [activeEntry],
    [makeEntry({ baseUrl: "https://mirror-a.example" })],
  );
  const changedProposed = makeSnapshot(
    2,
    [activeEntry],
    [makeEntry({ baseUrl: "https://mirror-b.example" })],
  );
  let currentProposed = initialProposed;
  const page = createSourceUpdateReviewPage({
    activeSnapshot: active,
    proposedSnapshot: initialProposed,
    readProposedSnapshot: () => currentProposed,
  });

  page.open();
  const inspected = page.submit({ action: [INSPECT_LATEST_CHANGE_ACTION] });
  assert.equal(inspected.status, "inspecting-change");
  const returnForm = findForm(inspected.view, RETURN_TO_INBOX_ACTION);
  assert.ok(returnForm);

  currentProposed = changedProposed;
  const refreshedInspection = page.submit(returnForm.fields);
  assert.equal(refreshedInspection.status, "inspecting-change");
  assert.equal(refreshedInspection.revision, 2);
  assert.equal(refreshedInspection.proposalChangedDuringReview, true);
  assert.match(
    renderNodes(refreshedInspection.view.body),
    /Proposal changed during review/i,
  );
  assert.match(
    renderNodes(refreshedInspection.view.body),
    /Differs in: baseUrl/,
  );
});

test("returning from inspection reopens it after proposeSnapshot changes content at the same revision", () => {
  const activeEntry = makeEntry();
  const active = makeSnapshot(1, [activeEntry]);
  const initialProposed = makeSnapshot(
    2,
    [activeEntry],
    [makeEntry({ baseUrl: "https://mirror-a.example" })],
  );
  const changedProposed = makeSnapshot(
    2,
    [activeEntry],
    [makeEntry({ baseUrl: "https://mirror-b.example" })],
  );
  const page = createSourceUpdateReviewPage({
    activeSnapshot: active,
    proposedSnapshot: initialProposed,
  });

  page.open();
  const inspected = page.submit({ action: [INSPECT_LATEST_CHANGE_ACTION] });
  const heldReturnForm = findForm(inspected.view, RETURN_TO_INBOX_ACTION);
  assert.ok(heldReturnForm);

  page.proposeSnapshot(changedProposed);
  const refreshedInspection = page.submit(heldReturnForm.fields);
  assert.equal(refreshedInspection.status, "inspecting-change");
  assert.equal(refreshedInspection.revision, 2);
  assert.equal(refreshedInspection.proposalChangedDuringReview, true);
  assert.match(
    renderNodes(refreshedInspection.view.body),
    /Proposal changed during review/i,
  );
  assert.match(
    renderNodes(refreshedInspection.view.body),
    /Differs in: baseUrl/,
  );
});

test("returning from inspection reopens it after open refreshes content at the same revision", () => {
  const activeEntry = makeEntry();
  const active = makeSnapshot(1, [activeEntry]);
  const initialProposed = makeSnapshot(
    2,
    [activeEntry],
    [makeEntry({ baseUrl: "https://mirror-a.example" })],
  );
  const changedProposed = makeSnapshot(
    2,
    [activeEntry],
    [makeEntry({ baseUrl: "https://mirror-b.example" })],
  );
  let currentProposed = initialProposed;
  const page = createSourceUpdateReviewPage({
    activeSnapshot: active,
    proposedSnapshot: initialProposed,
    readProposedSnapshot: () => currentProposed,
  });

  page.open();
  const inspected = page.submit({ action: [INSPECT_LATEST_CHANGE_ACTION] });
  const heldReturnForm = findForm(inspected.view, RETURN_TO_INBOX_ACTION);
  assert.ok(heldReturnForm);

  currentProposed = changedProposed;
  page.open();
  const refreshedInspection = page.submit(heldReturnForm.fields);
  assert.equal(refreshedInspection.status, "inspecting-change");
  assert.equal(refreshedInspection.revision, 2);
  assert.equal(refreshedInspection.proposalChangedDuringReview, true);
  assert.match(
    renderNodes(refreshedInspection.view.body),
    /Proposal changed during review/i,
  );
  assert.match(
    renderNodes(refreshedInspection.view.body),
    /Differs in: baseUrl/,
  );
});

test("cancels review and records cancellation intention only in memory", () => {
  const active = makeSnapshot(1, [makeEntry()]);
  const proposed = makeSnapshot(2, active.state.list.sources, [
    makeEntry({
      id: "catalog",
      name: "Example Catalog",
      connector: "skills-directory",
      baseUrl: "https://catalog.example",
      dailyLimit: undefined,
    }),
  ]);
  const recorder = createInMemoryReviewRecorder();

  const page = createSourceUpdateReviewPage({
    activeSnapshot: active,
    proposedSnapshot: proposed,
    recorder,
  });

  const overview = page.open();
  const cancelForm = findForm(overview.view, CANCEL_SOURCE_REVIEW_ACTION);
  assert.ok(cancelForm);

  const cancelled = page.submit(cancelForm.fields);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.intention?.kind, "cancel-review");
  assert.equal(recorder.intentions().length, 1);
  assert.equal(recorder.intentions()[0].kind, "cancel-review");
  assert.equal(active.state.list.sources.length, 1);
  assert.equal(proposed.state.waiting.length, 1);
});

test("falls back to previous good snapshot and preserves pending notices when newer snapshot is unreadable", async (t) => {
  const pendingNotices = [
    {
      kind: "new-source",
      id: "catalog",
      message: "New source available: Example Catalog.",
    },
    {
      kind: "address-changed",
      id: "skillsmp",
      message: "SkillsMP address proposed to change.",
    },
  ];

  const createFixture = () => {
    const active = makeSnapshot(1, [makeEntry()]);
    const good = makeSnapshot(
      2,
      active.state.list.sources,
      [
        makeEntry({
          id: "skillsmp",
          name: "SkillsMP",
          baseUrl: "https://mirror.example",
        }),
        makeEntry({
          id: "catalog",
          name: "Example Catalog",
          connector: "skills-directory",
          baseUrl: "https://catalog.example",
          dailyLimit: undefined,
        }),
      ],
      { notices: pendingNotices },
    );
    return { active, good };
  };

  await t.test("when reader throws", () => {
    const { active, good } = createFixture();
    let broken = false;
    const recorder = createInMemoryReviewRecorder();
    const page = createSourceUpdateReviewPage({
      activeSnapshot: active,
      proposedSnapshot: good,
      readProposedSnapshot: () => {
        if (broken) throw new Error("corrupt JSON payload");
        return good;
      },
      recorder,
    });

    const overview = page.open();
    assert.equal(overview.status, "overview");

    broken = true;
    const step = page.open();
    assert.equal(step.status, "fallback");
    assert.equal(step.fallbackActive, true);
    assert.equal(step.revision, 2);
    assert.equal(step.outstandingCount, 2);
    assert.deepEqual(recorder.intentions(), []);

    // All original pending notices are preserved alongside update-failed.
    assert.ok(
      step.preservedNotices.some(
        (notice) => notice.kind === "new-source" && notice.id === "catalog",
      ),
    );
    assert.ok(
      step.preservedNotices.some(
        (notice) =>
          notice.kind === "address-changed" && notice.id === "skillsmp",
      ),
    );
    assert.ok(
      step.preservedNotices.some((notice) => notice.kind === "update-failed"),
    );

    const html = renderNodes(step.view.body);
    assert.match(html, /previous good snapshot/i);
    assert.match(html, /New source available: Example Catalog\./);
    assert.match(html, /SkillsMP address proposed to change\./);
    assert.match(html, /corrupt JSON payload/);
  });

  await t.test("when reader returns malformed snapshot object", () => {
    const { active, good } = createFixture();
    let returnMalformed = false;
    const page = createSourceUpdateReviewPage({
      activeSnapshot: active,
      proposedSnapshot: good,
      readProposedSnapshot: () =>
        returnMalformed ? { state: { list: "bad" }, notices: [] } : good,
    });

    page.open();
    returnMalformed = true;
    const step = page.open();
    assert.equal(step.status, "fallback");
    assert.equal(step.fallbackActive, true);
    assert.equal(step.revision, 2);
    assert.equal(
      step.preservedNotices.some(
        (notice) => notice.kind === "new-source" && notice.id === "catalog",
      ),
      true,
    );
    assert.equal(
      step.preservedNotices.some((notice) => notice.kind === "update-failed"),
      true,
    );
  });

  await t.test("when Inspect action refresh throws", () => {
    const { active, good } = createFixture();
    let broken = false;
    const page = createSourceUpdateReviewPage({
      activeSnapshot: active,
      proposedSnapshot: good,
      readProposedSnapshot: () => {
        if (broken) throw new Error("unreadable during inspect");
        return good;
      },
    });

    page.open();
    broken = true;
    const step = page.submit({ action: [INSPECT_LATEST_CHANGE_ACTION] });
    assert.equal(step.status, "fallback");
    assert.equal(step.fallbackActive, true);
    assert.match(step.message, /unreadable during inspect/);
    assert.ok(
      step.preservedNotices.some((notice) => notice.kind === "new-source"),
    );
    assert.ok(
      step.preservedNotices.some((notice) => notice.kind === "update-failed"),
    );
    const html = renderNodes(step.view.body);
    assert.match(html, /previous good snapshot/i);
    assert.match(html, /unreadable during inspect/);
    assert.match(html, /New source available: Example Catalog\./);
  });

  await t.test("when reportUnreadableUpdate is called explicitly", () => {
    const { active, good } = createFixture();
    const page = createSourceUpdateReviewPage({
      activeSnapshot: active,
      proposedSnapshot: good,
    });

    page.open();
    const step = page.reportUnreadableUpdate("Unreadable revision 3 file.");
    assert.equal(step.status, "fallback");
    assert.equal(step.fallbackActive, true);
    assert.equal(step.revision, 2);
    assert.equal(step.preservedNotices.length, 3);
    assert.equal(
      step.preservedNotices.some(
        (notice) =>
          notice.kind === "address-changed" && notice.id === "skillsmp",
      ),
      true,
    );
  });
});

test("rejects unsupported actions with no side effects", () => {
  const active = makeSnapshot(1, [makeEntry()]);
  const proposed = makeSnapshot(2, active.state.list.sources, [
    makeEntry({
      id: "catalog",
      name: "Example Catalog",
      connector: "skills-directory",
      baseUrl: "https://catalog.example",
      dailyLimit: undefined,
    }),
  ]);
  const recorder = createInMemoryReviewRecorder();
  const page = createSourceUpdateReviewPage({
    activeSnapshot: active,
    proposedSnapshot: proposed,
    recorder,
  });

  page.open();
  const rejected = page.submit({ action: ["delete-everything"] });
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.intention, null);
  assert.deepEqual(recorder.intentions(), []);
});
