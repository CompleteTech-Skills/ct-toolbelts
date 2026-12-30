import assert from "node:assert/strict";
import test from "node:test";
import {
  BUILT_IN_SOURCES,
  SOURCE_LIST_URL,
  loadSources,
} from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { sourceChangeView } from "../packages/picker/src/source-change-view.ts";
import {
  ACCEPT_SOURCE_ACTION,
  CANCEL_SOURCE_REVIEW_ACTION,
  LEAVE_SOURCE_PENDING_ACTION,
  resolveSourceReviewAction,
  sourceReviewView,
} from "../packages/picker/src/source-review-actions.ts";

const UNRELATED_SKILLS_SH = structuredClone(
  BUILT_IN_SOURCES.sources.find((s) => s.id === "skills.sh"),
);
const UNRELATED_AGENTSKILL = structuredClone(
  BUILT_IN_SOURCES.sources.find((s) => s.id === "agentskill.sh"),
);

const ORDINARY_ORIGINAL = {
  id: "catalog-feed",
  name: "Catalog Feed",
  connector: "skills-directory",
  baseUrl: "https://catalog-old.example",
  enabled: true,
  saveResults: false,
  dailyLimit: 30,
};

const ORDINARY_REINTRODUCED = {
  ...ORDINARY_ORIGINAL,
  baseUrl: "https://catalog-new.example",
};

const makeList = (sources, revision) => ({
  format: 1,
  revision,
  sources,
});

function createMemoryStore(initial) {
  let saved = initial === undefined ? undefined : JSON.stringify(initial);
  let saveCalls = 0;
  return {
    get text() {
      return saved;
    },
    get saveCalls() {
      return saveCalls;
    },
    readSaved: async () => saved,
    save: async (text) => {
      saveCalls += 1;
      saved = text;
    },
    resetSaveCalls() {
      saveCalls = 0;
    },
  };
}

function collectTags(node, out = []) {
  if (!node || typeof node !== "object") return out;
  out.push(node.tag.toLowerCase());
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectTags(child, out);
  }
  return out;
}

function assertInformationalOnly(view) {
  const forbidden = new Set([
    "button",
    "form",
    "input",
    "select",
    "option",
    "a",
  ]);
  for (const node of view.body) {
    for (const tag of collectTags(node)) {
      assert.equal(
        forbidden.has(tag),
        false,
        `change view must stay informational and not render <${tag}>`,
      );
    }
  }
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

test("ordinary source lifecycle: removal, offline reopen, reintroduction with new destination, and explicit acceptance", async () => {
  const builtInSnapshot = structuredClone(BUILT_IN_SOURCES);
  const store = createMemoryStore({
    list: makeList(
      [ORDINARY_ORIGINAL, UNRELATED_SKILLS_SH, UNRELATED_AGENTSKILL],
      2,
    ),
    waiting: [],
  });

  // 1. Apply revision 3 without the ordinary source.
  const rev3List = makeList([UNRELATED_SKILLS_SH, UNRELATED_AGENTSKILL], 3);
  const removed = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(rev3List);
    },
  });

  assert.equal(removed.state.list.revision, 3);
  assert.deepEqual(
    removed.state.list.sources.map((s) => s.id),
    ["skills.sh", "agentskill.sh"],
  );
  assert.deepEqual(removed.state.list.sources, [
    UNRELATED_SKILLS_SH,
    UNRELATED_AGENTSKILL,
  ]);
  assert.deepEqual(removed.state.waiting, []);
  assert.deepEqual(
    removed.notices.map((n) => [n.kind, n.id]),
    [["removed", "catalog-feed"]],
  );
  assert.equal(store.saveCalls, 1);

  const removedView = sourceChangeView(removed);
  assertInformationalOnly(removedView);
  const removedHtml = renderNodes(removedView.body);
  assert.match(removedHtml, /Revision 3 has 2 active sources\./);
  assert.match(removedHtml, /Removed sources/);
  assert.match(removedHtml, /catalog-feed/);
  assert.match(removedHtml, /Source Catalog Feed was removed\./);
  assert.doesNotMatch(removedHtml, /skills\.sh/);
  assert.doesNotMatch(removedHtml, /agentskill\.sh/);
  assert.doesNotMatch(removedHtml, /New sources waiting for approval/);
  assert.doesNotMatch(
    removedHtml,
    /Address or connector changes waiting for approval/,
  );
  assert.match(removedView.announcement ?? "", /1 removed source/);

  // 2. Reopen offline after removal.
  store.resetSaveCalls();
  const reopenedAbsent = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
  });

  assert.equal(store.saveCalls, 0);
  assert.equal(reopenedAbsent.state.list.revision, 3);
  assert.deepEqual(reopenedAbsent.state.list.sources, [
    UNRELATED_SKILLS_SH,
    UNRELATED_AGENTSKILL,
  ]);
  assert.deepEqual(reopenedAbsent.state.waiting, []);
  assert.deepEqual(reopenedAbsent.notices, []);

  const absentView = sourceChangeView(reopenedAbsent);
  assertInformationalOnly(absentView);
  const absentHtml = renderNodes(absentView.body);
  assert.equal(absentView.announcement, null);
  assert.match(absentHtml, /No source changes or pending updates\./);
  assert.match(absentHtml, /Revision 3 has 2 active sources\./);

  // 3. Supply revision 4 bringing back the same id with a changed destination.
  const rev4List = makeList(
    [ORDINARY_REINTRODUCED, UNRELATED_SKILLS_SH, UNRELATED_AGENTSKILL],
    4,
  );
  const reintroduced = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(rev4List);
    },
  });

  assert.equal(reintroduced.state.list.revision, 4);
  // Absent from active sources until explicitly accepted.
  assert.deepEqual(reintroduced.state.list.sources, [
    UNRELATED_SKILLS_SH,
    UNRELATED_AGENTSKILL,
  ]);
  assert.equal(
    reintroduced.state.list.sources.some((s) => s.id === "catalog-feed"),
    false,
  );
  assert.deepEqual(reintroduced.state.waiting, [ORDINARY_REINTRODUCED]);
  // Returns as a new source because it was absent from the active list.
  assert.deepEqual(
    reintroduced.notices.map((n) => [n.kind, n.id]),
    [["new-source", "catalog-feed"]],
  );
  assert.equal(store.saveCalls, 1);

  const reintroducedView = sourceChangeView(reintroduced);
  assertInformationalOnly(reintroducedView);
  const reintroducedHtml = renderNodes(reintroducedView.body);
  assert.match(reintroducedHtml, /Revision 4 has 2 active sources\./);
  assert.match(reintroducedHtml, /New sources waiting for approval/);
  assert.match(reintroducedHtml, /Catalog Feed/);
  assert.match(reintroducedHtml, /catalog-feed/);
  assert.match(reintroducedHtml, /https:\/\/catalog-new\.example/);
  assert.match(reintroducedHtml, /not active yet/i);
  assert.doesNotMatch(
    reintroducedHtml,
    /Address or connector changes waiting for approval/,
  );
  assert.doesNotMatch(reintroducedHtml, /https:\/\/catalog-old\.example/);
  assert.doesNotMatch(reintroducedHtml, /skills\.sh/);
  assert.doesNotMatch(reintroducedHtml, /agentskill\.sh/);
  assert.match(reintroducedView.announcement ?? "", /1 new source/);

  // 4. Review controls show the returning source as new-source; leave-pending
  // and cancel keep it absent from active searches.
  const reviewView = sourceReviewView(reintroduced);
  const forms = extractForms({
    tag: "div",
    attrs: {},
    children: reviewView.body,
  });
  const acceptForm = forms.find(
    (f) =>
      f.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
      f.fields.sourceId?.[0] === "catalog-feed",
  );
  const leaveForm = forms.find(
    (f) =>
      f.fields.action?.[0] === LEAVE_SOURCE_PENDING_ACTION &&
      f.fields.sourceId?.[0] === "catalog-feed",
  );
  const cancelForm = forms.find(
    (f) => f.fields.action?.[0] === CANCEL_SOURCE_REVIEW_ACTION,
  );
  assert.ok(acceptForm);
  assert.ok(leaveForm);
  assert.ok(cancelForm);
  assert.equal(acceptForm.fields.changeKind?.[0], "new-source");
  assert.equal(acceptForm.fields.revision?.[0], "4");
  assert.match(acceptForm.buttonText, /new source/i);
  assert.match(acceptForm.buttonText, /Catalog Feed/);

  const beforeChoiceSnapshot = structuredClone(reintroduced.state);

  const left = resolveSourceReviewAction(leaveForm.fields, reintroduced.state);
  assert.equal(left.status, "left-pending");
  assert.equal(left.sourceId, "catalog-feed");
  assert.equal(left.changeKind, "new-source");
  assert.equal(left.nextState, null);
  assert.deepEqual(reintroduced.state, beforeChoiceSnapshot);

  const cancelled = resolveSourceReviewAction(
    cancelForm.fields,
    reintroduced.state,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.nextState, null);
  assert.deepEqual(reintroduced.state, beforeChoiceSnapshot);

  // 5. Simulated explicit accept moves the returning source into active list.
  const accepted = resolveSourceReviewAction(
    acceptForm.fields,
    reintroduced.state,
  );
  assert.equal(accepted.status, "accepted");
  assert.equal(accepted.sourceId, "catalog-feed");
  assert.equal(accepted.revision, 4);
  assert.equal(accepted.changeKind, "new-source");
  assert.ok(accepted.nextState !== null);
  assert.deepEqual(accepted.nextState.waiting, []);
  assert.deepEqual(accepted.nextState.list.sources, [
    UNRELATED_SKILLS_SH,
    UNRELATED_AGENTSKILL,
    ORDINARY_REINTRODUCED,
  ]);
  // Original state passed to resolveSourceReviewAction is untouched.
  assert.deepEqual(reintroduced.state, beforeChoiceSnapshot);

  // 6. Save accepted state and reopen offline.
  await store.save(JSON.stringify(accepted.nextState));
  store.resetSaveCalls();
  const reopenedAccepted = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
  });

  assert.equal(store.saveCalls, 0);
  assert.equal(reopenedAccepted.state.list.revision, 4);
  assert.deepEqual(reopenedAccepted.state.waiting, []);
  assert.deepEqual(reopenedAccepted.state.list.sources, [
    UNRELATED_SKILLS_SH,
    UNRELATED_AGENTSKILL,
    ORDINARY_REINTRODUCED,
  ]);
  assert.deepEqual(reopenedAccepted.notices, []);

  const finalView = sourceChangeView(reopenedAccepted);
  assertInformationalOnly(finalView);
  assert.equal(finalView.announcement, null);
  assert.match(
    renderNodes(finalView.body),
    /Revision 4 has 3 active sources\./,
  );
  assert.match(
    renderNodes(finalView.body),
    /No source changes or pending updates\./,
  );

  assert.deepEqual(BUILT_IN_SOURCES, builtInSnapshot);
});

test("stale revision and damaged updates replayed while source is absent leave saved state and active list unchanged", async () => {
  const store = createMemoryStore({
    list: makeList([UNRELATED_SKILLS_SH, UNRELATED_AGENTSKILL], 3),
    waiting: [],
  });
  const savedBefore = store.text;

  // Replay older revision 2 and equal revision 3 that still include the removed source.
  for (const staleRevision of [2, 3]) {
    const stalePayload = makeList(
      [ORDINARY_ORIGINAL, UNRELATED_SKILLS_SH, UNRELATED_AGENTSKILL],
      staleRevision,
    );
    const replayed = await loadSources({
      readSaved: store.readSaved,
      save: store.save,
      fetchText: async (url) => {
        assert.equal(url, SOURCE_LIST_URL);
        return JSON.stringify(stalePayload);
      },
    });

    assert.equal(store.saveCalls, 0);
    assert.equal(store.text, savedBefore);
    assert.equal(replayed.state.list.revision, 3);
    assert.deepEqual(replayed.state.list.sources, [
      UNRELATED_SKILLS_SH,
      UNRELATED_AGENTSKILL,
    ]);
    assert.deepEqual(replayed.state.waiting, []);
    assert.deepEqual(replayed.notices, []);

    const view = sourceChangeView(replayed);
    assertInformationalOnly(view);
    assert.equal(view.announcement, null);
    assert.match(
      renderNodes(view.body),
      /No source changes or pending updates\./,
    );
  }

  // Replay damaged updates while the source is absent.
  const damagedPayloads = [
    "{not valid json",
    JSON.stringify(
      makeList(
        [
          { ...ORDINARY_REINTRODUCED, connector: "unknown" },
          UNRELATED_SKILLS_SH,
        ],
        4,
      ),
    ),
    JSON.stringify(
      makeList(
        [
          { ...ORDINARY_REINTRODUCED, baseUrl: "https://internal.local" },
          UNRELATED_SKILLS_SH,
        ],
        4,
      ),
    ),
    JSON.stringify(makeList([ORDINARY_REINTRODUCED, ORDINARY_REINTRODUCED], 4)),
  ];

  for (const payload of damagedPayloads) {
    const failed = await loadSources({
      readSaved: store.readSaved,
      save: store.save,
      fetchText: async () => payload,
    });

    assert.equal(store.saveCalls, 0);
    assert.equal(store.text, savedBefore);
    assert.equal(failed.state.list.revision, 3);
    assert.deepEqual(failed.state.list.sources, [
      UNRELATED_SKILLS_SH,
      UNRELATED_AGENTSKILL,
    ]);
    assert.deepEqual(failed.state.waiting, []);
    assert.deepEqual(
      failed.notices.map((n) => n.kind),
      ["update-failed"],
    );

    const view = sourceChangeView(failed);
    assertInformationalOnly(view);
    const html = renderNodes(view.body);
    assert.match(html, /Update failed/);
    assert.match(html, /previous copy remains in use/i);
    assert.doesNotMatch(html, /successfully refreshed/i);
    assert.doesNotMatch(html, /skills\.sh/);
    assert.doesNotMatch(html, /agentskill\.sh/);
    assert.match(view.announcement ?? "", /1 update failed/);
  }
});

test("reopened offline pending reintroduction stays visible for review and rejects stale-revision choices", async () => {
  const store = createMemoryStore({
    list: makeList([UNRELATED_SKILLS_SH, UNRELATED_AGENTSKILL], 4),
    waiting: [ORDINARY_REINTRODUCED],
  });

  const reopened = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
  });

  assert.equal(store.saveCalls, 0);
  assert.deepEqual(reopened.notices, []);
  assert.deepEqual(reopened.state.list.sources, [
    UNRELATED_SKILLS_SH,
    UNRELATED_AGENTSKILL,
  ]);
  assert.deepEqual(reopened.state.waiting, [ORDINARY_REINTRODUCED]);

  const changeView = sourceChangeView(reopened);
  assertInformationalOnly(changeView);
  const changeHtml = renderNodes(changeView.body);
  assert.match(changeHtml, /New sources waiting for approval/);
  assert.match(changeHtml, /https:\/\/catalog-new\.example/);
  assert.doesNotMatch(changeHtml, /skills\.sh/);
  assert.doesNotMatch(changeHtml, /agentskill\.sh/);
  assert.match(changeView.announcement ?? "", /1 new source/);

  const reviewView = sourceReviewView(reopened);
  const acceptForm = extractForms({
    tag: "div",
    attrs: {},
    children: reviewView.body,
  }).find(
    (f) =>
      f.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
      f.fields.sourceId?.[0] === "catalog-feed",
  );
  assert.ok(acceptForm);

  const staleChoice = resolveSourceReviewAction(
    { ...acceptForm.fields, revision: ["3"] },
    reopened.state,
  );
  assert.equal(staleChoice.status, "rejected");
  assert.equal(staleChoice.reason, "revision-changed");
  assert.equal(staleChoice.nextState, null);
  assert.deepEqual(reopened.state.list.sources, [
    UNRELATED_SKILLS_SH,
    UNRELATED_AGENTSKILL,
  ]);
});
