import assert from "node:assert/strict";
import test from "node:test";
import {
  BUILT_IN_SOURCES,
  loadSources,
  SOURCE_LIST_URL,
} from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  ACCEPT_SOURCE_ACTION,
  LEAVE_SOURCE_PENDING_ACTION,
  resolveSourceReviewAction,
  sourceEntryDigest,
  sourceReviewView,
} from "../packages/picker/src/source-review-actions.ts";

function buildRevision(revision, mutateSources) {
  const list = structuredClone(BUILT_IN_SOURCES);
  list.revision = revision;
  mutateSources(list.sources);
  return list;
}

function updateSource(sources, id, patch) {
  const index = sources.findIndex((entry) => entry.id === id);
  assert.notEqual(index, -1, `expected built-in source ${id}`);
  sources[index] = { ...sources[index], ...patch };
}

function findSource(list, id) {
  const entry = list.sources.find((source) => source.id === id);
  assert.ok(entry, `expected source ${id}`);
  return entry;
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

function createMemoryStore(initialText = undefined) {
  let savedText = initialText;
  let saveCalls = 0;

  return {
    readSaved: async () => savedText,
    save: async (text) => {
      saveCalls += 1;
      savedText = text;
    },
    getSavedText: () => savedText,
    getSaveCalls: () => saveCalls,
    resetSaveCalls: () => {
      saveCalls = 0;
    },
  };
}

function loadSyntheticRevision(store, revisionList) {
  return loadSources({
    readSaved: store.readSaved,
    save: store.save,
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(revisionList);
    },
  });
}

test("pending address change rebased across daily limit and saveResults revisions stays distinguishable and preserves active destination when left pending", async () => {
  const store = createMemoryStore();
  const builtInSkillsmp = findSource(BUILT_IN_SOURCES, "skillsmp");
  const builtInUnrelated = findSource(BUILT_IN_SOURCES, "skills.sh");
  const proposedUrl = "https://mirror-skillsmp.example";

  // Revision 1: initial built-in list loaded from injected empty state.
  const initial = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
  });
  assert.equal(initial.state.list.revision, 1);
  assert.deepEqual(initial.state.waiting, []);
  assert.deepEqual(findSource(initial.state.list, "skillsmp"), builtInSkillsmp);
  assert.deepEqual(
    findSource(initial.state.list, "skills.sh"),
    builtInUnrelated,
  );
  assert.equal(store.getSaveCalls(), 0);

  // Revision 2: change destination for skillsmp only.
  const rev2 = buildRevision(2, (sources) => {
    updateSource(sources, "skillsmp", { baseUrl: proposedUrl });
  });
  const afterAddressChange = await loadSyntheticRevision(store, rev2);
  assert.equal(store.getSaveCalls(), 1);
  assert.equal(afterAddressChange.state.list.revision, 2);
  assert.deepEqual(
    afterAddressChange.notices.map((n) => [n.kind, n.id]),
    [["address-changed", "skillsmp"]],
  );
  assert.equal(
    findSource(afterAddressChange.state.list, "skillsmp").baseUrl,
    builtInSkillsmp.baseUrl,
  );
  assert.equal(afterAddressChange.state.waiting.length, 1);
  assert.equal(afterAddressChange.state.waiting[0].baseUrl, proposedUrl);
  assert.equal(afterAddressChange.state.waiting[0].dailyLimit, 50);
  assert.equal(afterAddressChange.state.waiting[0].saveResults, false);
  assert.deepEqual(
    findSource(afterAddressChange.state.list, "skills.sh"),
    builtInUnrelated,
  );
  const rev2Digest = sourceEntryDigest(afterAddressChange.state.waiting[0]);

  // Capture rev 2 form fields so we can verify stale submissions are rejected later.
  const rev2View = sourceReviewView(afterAddressChange);
  const rev2Forms = extractForms({
    tag: "div",
    attrs: {},
    children: rev2View.body,
  });
  const rev2Accept = rev2Forms.find(
    (f) =>
      f.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
      f.fields.sourceId?.[0] === "skillsmp",
  );
  assert.ok(rev2Accept);

  // Revision 3: lower the daily limit on the pending entry while destination stays pending.
  const rev3 = buildRevision(3, (sources) => {
    updateSource(sources, "skillsmp", {
      baseUrl: proposedUrl,
      dailyLimit: 25,
    });
  });
  const afterLimitChange = await loadSyntheticRevision(store, rev3);
  assert.equal(afterLimitChange.state.list.revision, 3);
  assert.deepEqual(
    afterLimitChange.notices.map((n) => [n.kind, n.id]),
    [["address-changed", "skillsmp"]],
  );
  const activeAfterRev3 = findSource(afterLimitChange.state.list, "skillsmp");
  assert.equal(activeAfterRev3.baseUrl, builtInSkillsmp.baseUrl);
  assert.equal(activeAfterRev3.dailyLimit, 25);
  assert.equal(activeAfterRev3.saveResults, false);
  assert.equal(afterLimitChange.state.waiting.length, 1);
  assert.equal(afterLimitChange.state.waiting[0].baseUrl, proposedUrl);
  assert.equal(afterLimitChange.state.waiting[0].dailyLimit, 25);
  assert.equal(afterLimitChange.state.waiting[0].saveResults, false);
  assert.deepEqual(
    findSource(afterLimitChange.state.list, "skills.sh"),
    builtInUnrelated,
  );
  const rev3Digest = sourceEntryDigest(afterLimitChange.state.waiting[0]);
  assert.notEqual(rev3Digest, rev2Digest);

  // Revision 4: change saveResults preference on the pending entry.
  const rev4 = buildRevision(4, (sources) => {
    updateSource(sources, "skillsmp", {
      baseUrl: proposedUrl,
      dailyLimit: 25,
      saveResults: true,
    });
  });
  const afterSavePrefChange = await loadSyntheticRevision(store, rev4);
  assert.equal(afterSavePrefChange.state.list.revision, 4);
  assert.deepEqual(
    afterSavePrefChange.notices.map((n) => [n.kind, n.id]),
    [["address-changed", "skillsmp"]],
  );
  const activeAfterRev4 = findSource(
    afterSavePrefChange.state.list,
    "skillsmp",
  );
  assert.equal(activeAfterRev4.baseUrl, builtInSkillsmp.baseUrl);
  assert.equal(activeAfterRev4.dailyLimit, 25);
  // Active entry must not widen saveResults while the destination change is pending.
  assert.equal(activeAfterRev4.saveResults, false);
  assert.equal(afterSavePrefChange.state.waiting.length, 1);
  assert.equal(afterSavePrefChange.state.waiting[0].baseUrl, proposedUrl);
  assert.equal(afterSavePrefChange.state.waiting[0].dailyLimit, 25);
  assert.equal(afterSavePrefChange.state.waiting[0].saveResults, true);
  assert.deepEqual(
    findSource(afterSavePrefChange.state.list, "skills.sh"),
    builtInUnrelated,
  );
  const rev4Digest = sourceEntryDigest(afterSavePrefChange.state.waiting[0]);
  assert.notEqual(rev4Digest, rev3Digest);

  // Reopen strictly from saved state with no fetch.
  store.resetSaveCalls();
  const reopened = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
  });
  assert.equal(store.getSaveCalls(), 0);
  assert.equal(reopened.state.list.revision, 4);
  assert.deepEqual(reopened.notices, []);
  assert.deepEqual(
    findSource(reopened.state.list, "skillsmp"),
    activeAfterRev4,
  );
  assert.deepEqual(reopened.state.waiting, afterSavePrefChange.state.waiting);
  assert.deepEqual(
    findSource(reopened.state.list, "skills.sh"),
    builtInUnrelated,
  );

  // Render the source review from reopened state without mutating it.
  const reopenedSnapshot = structuredClone(reopened);
  const view = sourceReviewView(reopened);
  assert.deepEqual(reopened, reopenedSnapshot);
  assert.equal(view.title, "Source list changes");
  assert.equal(
    view.announcement,
    "Source list changes: 1 address or connector change.",
  );

  const html = renderNodes(view.body);
  assert.match(html, /Revision 4 has 5 active sources\./);
  assert.match(html, /Address or connector changes waiting for approval/);
  assert.match(
    html,
    /<dt>Current active address<\/dt><dd><code>https:\/\/skillsmp\.com<\/code><\/dd>/,
  );
  assert.match(
    html,
    /<dt>Proposed address<\/dt><dd><code>https:\/\/mirror-skillsmp\.example<\/code><\/dd>/,
  );
  assert.match(html, /<dt>Save results<\/dt><dd>Yes<\/dd>/);
  assert.match(html, /<dt>Daily limit<\/dt><dd>25<\/dd>/);
  assert.doesNotMatch(html, /skills\.sh/);

  // Inspect rendered forms for the reopened review.
  const forms = extractForms({ tag: "div", attrs: {}, children: view.body });
  const acceptForms = forms.filter(
    (f) => f.fields.action?.[0] === ACCEPT_SOURCE_ACTION,
  );
  const leaveForms = forms.filter(
    (f) => f.fields.action?.[0] === LEAVE_SOURCE_PENDING_ACTION,
  );
  assert.equal(acceptForms.length, 1);
  assert.equal(leaveForms.length, 1);
  assert.equal(acceptForms[0].fields.sourceId?.[0], "skillsmp");
  assert.equal(acceptForms[0].fields.revision?.[0], "4");
  assert.equal(acceptForms[0].fields.changeKind?.[0], "address-changed");
  assert.equal(acceptForms[0].fields.entryDigest?.[0], rev4Digest);

  // Stale submission from revision 2 is rejected without mutating state.
  const staleResult = resolveSourceReviewAction(
    rev2Accept.fields,
    reopened.state,
  );
  assert.equal(staleResult.status, "rejected");
  assert.equal(staleResult.reason, "revision-changed");
  assert.equal(staleResult.nextState, null);
  assert.deepEqual(reopened.state, reopenedSnapshot.state);

  // Leaving the change pending preserves the existing destination and waiting entry.
  const leaveResult = resolveSourceReviewAction(
    leaveForms[0].fields,
    reopened.state,
  );
  assert.equal(leaveResult.status, "left-pending");
  assert.equal(leaveResult.sourceId, "skillsmp");
  assert.equal(leaveResult.revision, 4);
  assert.equal(leaveResult.changeKind, "address-changed");
  assert.equal(leaveResult.nextState, null);
  assert.deepEqual(reopened.state, reopenedSnapshot.state);
  assert.equal(
    findSource(reopened.state.list, "skillsmp").baseUrl,
    builtInSkillsmp.baseUrl,
  );
  assert.equal(reopened.state.waiting[0].baseUrl, proposedUrl);
  assert.deepEqual(
    findSource(reopened.state.list, "skills.sh"),
    builtInUnrelated,
  );
});

test("tightening and later relaxing policy while an address change is pending caps the active source and renders the newest proposal", async () => {
  const store = createMemoryStore();
  const builtInSkillsSh = findSource(BUILT_IN_SOURCES, "skills.sh");
  const builtInSkillsmp = findSource(BUILT_IN_SOURCES, "skillsmp");
  const proposedUrl = "https://mirror-skills-sh.example";

  // Seed initial built-in list.
  await loadSources({
    readSaved: store.readSaved,
    save: store.save,
  });

  // Revision 2: change destination for skills.sh (saveResults starts true, dailyLimit undefined).
  await loadSyntheticRevision(
    store,
    buildRevision(2, (sources) => {
      updateSource(sources, "skills.sh", { baseUrl: proposedUrl });
    }),
  );

  // Revision 3: tighten both dailyLimit and saveResults on the pending entry.
  const afterTighten = await loadSyntheticRevision(
    store,
    buildRevision(3, (sources) => {
      updateSource(sources, "skills.sh", {
        baseUrl: proposedUrl,
        dailyLimit: 40,
        saveResults: false,
      });
    }),
  );
  const activeRev3 = findSource(afterTighten.state.list, "skills.sh");
  assert.equal(activeRev3.baseUrl, builtInSkillsSh.baseUrl);
  assert.equal(activeRev3.dailyLimit, 40);
  assert.equal(activeRev3.saveResults, false);
  assert.equal(afterTighten.state.waiting[0].baseUrl, proposedUrl);
  assert.equal(afterTighten.state.waiting[0].dailyLimit, 40);
  assert.equal(afterTighten.state.waiting[0].saveResults, false);
  assert.deepEqual(
    findSource(afterTighten.state.list, "skillsmp"),
    builtInSkillsmp,
  );

  // Revision 4: relax dailyLimit and saveResults on the pending entry.
  await loadSyntheticRevision(
    store,
    buildRevision(4, (sources) => {
      updateSource(sources, "skills.sh", {
        baseUrl: proposedUrl,
        dailyLimit: 120,
        saveResults: true,
      });
    }),
  );

  // Reopen from saved state without fetching.
  store.resetSaveCalls();
  const reopened = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
  });
  assert.equal(store.getSaveCalls(), 0);
  assert.equal(reopened.state.list.revision, 4);

  // Active source keeps existing destination and stays tightened to 40 / saveResults: false.
  const activeRev4 = findSource(reopened.state.list, "skills.sh");
  assert.equal(activeRev4.baseUrl, builtInSkillsSh.baseUrl);
  assert.equal(activeRev4.dailyLimit, 40);
  assert.equal(activeRev4.saveResults, false);

  // Unrelated built-in source remains unchanged.
  assert.deepEqual(
    findSource(reopened.state.list, "skillsmp"),
    builtInSkillsmp,
  );

  // Rendered review shows the newest proposed settings distinctly from the active address.
  const view = sourceReviewView(reopened);
  const html = renderNodes(view.body);
  assert.match(
    html,
    /<dt>Current active address<\/dt><dd><code>https:\/\/skills\.sh<\/code><\/dd>/,
  );
  assert.match(
    html,
    /<dt>Proposed address<\/dt><dd><code>https:\/\/mirror-skills-sh\.example<\/code><\/dd>/,
  );
  assert.match(html, /<dt>Save results<\/dt><dd>Yes<\/dd>/);
  assert.match(html, /<dt>Daily limit<\/dt><dd>120<\/dd>/);

  const forms = extractForms({ tag: "div", attrs: {}, children: view.body });
  const acceptForm = forms.find(
    (f) => f.fields.action?.[0] === ACCEPT_SOURCE_ACTION,
  );
  const leaveForm = forms.find(
    (f) => f.fields.action?.[0] === LEAVE_SOURCE_PENDING_ACTION,
  );
  assert.ok(acceptForm);
  assert.ok(leaveForm);
  assert.equal(
    acceptForm.fields.entryDigest?.[0],
    sourceEntryDigest(reopened.state.waiting[0]),
  );

  const leaveResult = resolveSourceReviewAction(
    leaveForm.fields,
    reopened.state,
  );
  assert.equal(leaveResult.status, "left-pending");
  assert.equal(leaveResult.nextState, null);
  assert.equal(
    findSource(reopened.state.list, "skills.sh").baseUrl,
    builtInSkillsSh.baseUrl,
  );
  assert.deepEqual(
    findSource(reopened.state.list, "skillsmp"),
    builtInSkillsmp,
  );
});
