import assert from "node:assert/strict";
import test from "node:test";
import {
  BUILT_IN_SOURCES,
  loadSources,
  SOURCE_LIST_URL,
} from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { sourceChangeView } from "../packages/picker/src/source-change-view.ts";
import {
  sourceFallbackReviewView,
  summarizeSourceFallback,
} from "../packages/picker/src/source-fallback-review.ts";
import {
  ACCEPT_SOURCE_ACTION,
  sourceEntryDigest,
  sourceReviewView,
} from "../packages/picker/src/source-review-actions.ts";
import { sourceReviewNameCollisionsView } from "../packages/picker/src/source-review-name-collisions.ts";

function createMemoryStore(initialText) {
  let saved = initialText;
  let writes = 0;
  return {
    readSaved: async () => saved,
    save: async (text) => {
      writes += 1;
      saved = text;
    },
    getSaved: () => saved,
    getWrites: () => writes,
    resetWrites: () => {
      writes = 0;
    },
  };
}

function builtInFixtureSources() {
  return structuredClone(BUILT_IN_SOURCES.sources);
}

function replaceSource(sources, id, overrides) {
  return sources.map((source) =>
    source.id === id ? { ...source, ...overrides } : source,
  );
}

function findSectionByLabel(view, label) {
  return view.body.find(
    (node) =>
      node &&
      typeof node === "object" &&
      node.tag === "section" &&
      node.attrs?.["aria-label"] === label,
  );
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
    out.push(fields);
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

test("two successive display name changes with a failed refresh and reopen match an uninterrupted run", async () => {
  const baselineBytes = JSON.stringify({
    list: BUILT_IN_SOURCES,
    waiting: [],
  });
  const baseSources = builtInFixtureSources();

  const rev2List = {
    format: 1,
    revision: 2,
    sources: replaceSource(baseSources, "skillsmp", {
      name: "SkillsMP Catalog",
      dailyLimit: 40,
      saveResults: false,
    }),
  };

  const rev3List = {
    format: 1,
    revision: 3,
    sources: replaceSource(baseSources, "skillsmp", {
      name: "SkillsMP Directory",
      dailyLimit: 25,
      saveResults: true,
    }),
  };

  // Interrupted path: rev 1 -> rev 2 -> failed refresh -> reopen -> rev 3
  const interruptedStore = createMemoryStore(baselineBytes);

  const interruptedRev2 = await loadSources({
    readSaved: interruptedStore.readSaved,
    save: interruptedStore.save,
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(rev2List);
    },
  });
  assert.equal(interruptedStore.getWrites(), 1);
  assert.deepEqual(interruptedRev2.notices, []);
  const savedAfterRev2 = interruptedStore.getSaved();

  interruptedStore.resetWrites();
  const failedRefresh = await loadSources({
    readSaved: interruptedStore.readSaved,
    save: interruptedStore.save,
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      throw new Error("offline refresh failure");
    },
  });
  assert.equal(interruptedStore.getWrites(), 0);
  assert.equal(interruptedStore.getSaved(), savedAfterRev2);
  assert.deepEqual(
    failedRefresh.notices.map((notice) => notice.kind),
    ["update-failed"],
  );

  const fallbackSummary = summarizeSourceFallback({
    previous: interruptedRev2,
    current: failedRefresh,
    refreshAttempted: true,
  });
  assert.equal(fallbackSummary.origin, "retained-last-good");
  assert.equal(fallbackSummary.revision, 2);
  assert.equal(fallbackSummary.updateFailureCount, 1);
  assert.equal(fallbackSummary.refreshTransition.kind, "failed-retained");
  assert.equal(fallbackSummary.refreshTransition.revisionChanged, false);
  const activeSkillsmpAtFallback = fallbackSummary.activeSources.find(
    (source) => source.id === "skillsmp",
  );
  assert.deepEqual(activeSkillsmpAtFallback, {
    id: "skillsmp",
    name: "SkillsMP Catalog",
    connector: "skillsmp",
    baseUrl: "https://skillsmp.com",
    enabled: true,
    saveResults: false,
    dailyLimit: 40,
  });
  assert.equal(fallbackSummary.pendingNewSources.length, 0);
  assert.equal(fallbackSummary.pendingChangedSources.length, 0);

  const fallbackView = sourceFallbackReviewView({
    previous: interruptedRev2,
    current: failedRefresh,
    refreshAttempted: true,
  });
  const fallbackHtml = renderNodes(fallbackView.body);
  assert.match(
    fallbackHtml,
    /Retained last good list in effect \(revision 2\)/,
  );
  assert.match(fallbackHtml, /SkillsMP Catalog/);
  assert.match(fallbackHtml, /40 per day/);
  assert.match(fallbackHtml, /Not allowed/);
  assert.doesNotMatch(fallbackHtml, /SkillsMP Directory/);
  assert.match(
    fallbackView.announcement ?? "",
    /Update failed\. Retained last good list \(revision 2\) is in effect with 5 active sources\./,
  );

  // Reopen from the saved last good copy after the failure
  interruptedStore.resetWrites();
  const reopened = await loadSources({
    readSaved: interruptedStore.readSaved,
    save: interruptedStore.save,
  });
  assert.equal(interruptedStore.getWrites(), 0);
  assert.equal(interruptedStore.getSaved(), savedAfterRev2);
  assert.deepEqual(reopened.notices, []);
  assert.deepEqual(reopened.state, interruptedRev2.state);

  // Second rename arrives after reopening from the last good copy
  interruptedStore.resetWrites();
  const interruptedRev3 = await loadSources({
    readSaved: interruptedStore.readSaved,
    save: interruptedStore.save,
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(rev3List);
    },
  });
  assert.equal(interruptedStore.getWrites(), 1);
  assert.deepEqual(interruptedRev3.notices, []);

  // Uninterrupted path: rev 1 -> rev 2 -> rev 3
  const directStore = createMemoryStore(baselineBytes);

  const directRev2 = await loadSources({
    readSaved: directStore.readSaved,
    save: directStore.save,
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(rev2List);
    },
  });
  assert.deepEqual(directRev2, interruptedRev2);

  const directRev3 = await loadSources({
    readSaved: directStore.readSaved,
    save: directStore.save,
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(rev3List);
    },
  });

  // Final states, fallback summaries, and rendered review views must match
  assert.deepEqual(interruptedRev3.state, directRev3.state);
  assert.deepEqual(interruptedRev3.notices, directRev3.notices);
  assert.equal(interruptedStore.getSaved(), directStore.getSaved());

  const interruptedFinalFallback = summarizeSourceFallback({
    previous: reopened,
    current: interruptedRev3,
    refreshAttempted: true,
  });
  const directFinalFallback = summarizeSourceFallback({
    previous: directRev2,
    current: directRev3,
    refreshAttempted: true,
  });
  assert.deepEqual(interruptedFinalFallback, directFinalFallback);
  assert.equal(interruptedFinalFallback.origin, "updated");
  assert.equal(interruptedFinalFallback.revision, 3);
  assert.equal(
    interruptedFinalFallback.refreshTransition.kind,
    "refreshed-changed",
  );
  assert.equal(interruptedFinalFallback.refreshTransition.previousRevision, 2);
  assert.equal(interruptedFinalFallback.refreshTransition.currentRevision, 3);

  const interruptedFinalView = sourceFallbackReviewView({
    previous: reopened,
    current: interruptedRev3,
    refreshAttempted: true,
  });
  const directFinalView = sourceFallbackReviewView({
    previous: directRev2,
    current: directRev3,
    refreshAttempted: true,
  });
  assert.deepEqual(interruptedFinalView, directFinalView);

  const finalActiveSection = findSectionByLabel(
    interruptedFinalView,
    "Active sources",
  );
  assert.ok(finalActiveSection);
  const finalActiveHtml = renderNodes([finalActiveSection]);
  assert.match(finalActiveHtml, /SkillsMP Directory/);
  assert.match(finalActiveHtml, /25 per day/);
  assert.match(finalActiveHtml, /Allowed/);
  assert.doesNotMatch(finalActiveHtml, /SkillsMP Catalog/);
});

test("distinguishes a genuinely new source from a renamed connector reusing an old display name", async () => {
  const baselineBytes = JSON.stringify({
    list: BUILT_IN_SOURCES,
    waiting: [],
  });
  const baseSources = builtInFixtureSources();

  // Revision 2 renames skillsmp to "SkillsMP Renamed"
  const rev2List = {
    format: 1,
    revision: 2,
    sources: replaceSource(baseSources, "skillsmp", {
      name: "SkillsMP Renamed",
      dailyLimit: 30,
    }),
  };

  // Revision 3 renames skillsmp back to a new label ("SkillsMP Classic")
  // AND introduces a genuinely new source with a different ID that reuses the
  // original display name "SkillsMP".
  const newMirrorSource = {
    id: "skillsmp-mirror",
    name: "SkillsMP",
    connector: "skillsmp",
    baseUrl: "https://mirror.skillsmp.example",
    enabled: true,
    saveResults: false,
    dailyLimit: 10,
  };
  const rev3List = {
    format: 1,
    revision: 3,
    sources: [
      ...replaceSource(baseSources, "skillsmp", {
        name: "SkillsMP Classic",
        dailyLimit: 20,
        saveResults: true,
      }),
      newMirrorSource,
    ],
  };

  // Interrupted path: rev 1 -> rev 2 -> damaged refresh -> reopen -> rev 3
  const interruptedStore = createMemoryStore(baselineBytes);

  const step1 = await loadSources({
    readSaved: interruptedStore.readSaved,
    save: interruptedStore.save,
    fetchText: async () => JSON.stringify(rev2List),
  });
  assert.deepEqual(step1.notices, []);

  interruptedStore.resetWrites();
  const damaged = await loadSources({
    readSaved: interruptedStore.readSaved,
    save: interruptedStore.save,
    fetchText: async () => '{"format":1,"revision":3,"sources":[',
  });
  assert.equal(interruptedStore.getWrites(), 0);
  assert.deepEqual(
    damaged.notices.map((notice) => notice.kind),
    ["update-failed"],
  );

  const reopened = await loadSources({
    readSaved: interruptedStore.readSaved,
    save: interruptedStore.save,
  });
  assert.deepEqual(reopened.state, step1.state);

  const interruptedFinal = await loadSources({
    readSaved: interruptedStore.readSaved,
    save: interruptedStore.save,
    fetchText: async () => JSON.stringify(rev3List),
  });

  // Uninterrupted path: rev 1 -> rev 2 -> rev 3
  const directStore = createMemoryStore(baselineBytes);
  const directStep1 = await loadSources({
    readSaved: directStore.readSaved,
    save: directStore.save,
    fetchText: async () => JSON.stringify(rev2List),
  });
  const directFinal = await loadSources({
    readSaved: directStore.readSaved,
    save: directStore.save,
    fetchText: async () => JSON.stringify(rev3List),
  });

  assert.deepEqual(interruptedFinal, directFinal);
  assert.deepEqual(
    interruptedFinal.notices.map(({ kind, id }) => [kind, id]),
    [["new-source", "skillsmp-mirror"]],
  );

  // Only the genuinely new ID is waiting; the renamed connector stays active
  assert.deepEqual(
    interruptedFinal.state.list.sources.find((s) => s.id === "skillsmp"),
    {
      id: "skillsmp",
      name: "SkillsMP Classic",
      connector: "skillsmp",
      baseUrl: "https://skillsmp.com",
      enabled: true,
      saveResults: true,
      dailyLimit: 20,
    },
  );
  assert.equal(
    interruptedFinal.state.list.sources.some((s) => s.id === "skillsmp-mirror"),
    false,
  );
  assert.deepEqual(interruptedFinal.state.waiting, [newMirrorSource]);

  // Verify fallback review keeps active renamed source separate from pending new source
  const fallbackSummary = summarizeSourceFallback({
    previous: reopened,
    current: interruptedFinal,
    refreshAttempted: true,
  });
  const directSummary = summarizeSourceFallback({
    previous: directStep1,
    current: directFinal,
    refreshAttempted: true,
  });
  assert.deepEqual(fallbackSummary, directSummary);
  assert.equal(fallbackSummary.revision, 3);
  assert.deepEqual(
    fallbackSummary.pendingNewSources.map((s) => s.id),
    ["skillsmp-mirror"],
  );

  const fallbackView = sourceFallbackReviewView({
    previous: reopened,
    current: interruptedFinal,
    refreshAttempted: true,
  });
  const activeSection = findSectionByLabel(fallbackView, "Active sources");
  const pendingSection = findSectionByLabel(
    fallbackView,
    "Pending additions and changes",
  );
  assert.ok(activeSection);
  assert.ok(pendingSection);

  const activeHtml = renderNodes([activeSection]);
  const pendingHtml = renderNodes([pendingSection]);
  assert.match(activeHtml, /SkillsMP Classic/);
  assert.match(activeHtml, /20 per day/);
  assert.match(activeHtml, /Allowed/);
  assert.doesNotMatch(activeHtml, /skillsmp-mirror/);
  assert.doesNotMatch(activeHtml, /mirror\.skillsmp\.example/);

  assert.match(pendingHtml, /skillsmp-mirror/);
  assert.match(pendingHtml, /https:\/\/mirror\.skillsmp\.example/);
  assert.match(pendingHtml, /10 per day/);
  assert.match(pendingHtml, /Not allowed/);
  assert.match(pendingHtml, /not usable until approved/);

  // Verify sourceChangeView and sourceReviewView present the new source with exact settings and digest
  const changeView = sourceChangeView({
    state: interruptedFinal.state,
    notices: interruptedFinal.notices,
  });
  const reviewView = sourceReviewView({
    state: interruptedFinal.state,
    notices: interruptedFinal.notices,
  });
  assert.deepEqual(
    reviewView,
    sourceReviewView({
      state: directFinal.state,
      notices: directFinal.notices,
    }),
  );
  const reviewHtml = renderNodes(reviewView.body);
  assert.match(
    reviewHtml,
    /New site: SkillsMP \(skillsmp-mirror\) — revision 3/,
  );
  assert.match(reviewHtml, /Proposed address/);
  assert.match(reviewHtml, /https:\/\/mirror\.skillsmp\.example/);
  assert.match(reviewHtml, /Daily limit<\/dt><dd>10/);
  assert.match(reviewHtml, /Save results<\/dt><dd>No/);
  assert.equal(changeView.announcement, "Source list changes: 1 new source.");

  const acceptForm = formsOf(reviewView).find(
    (fields) =>
      fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
      fields.sourceId?.[0] === "skillsmp-mirror",
  );
  assert.ok(acceptForm);
  assert.equal(acceptForm.changeKind?.[0], "new-source");
  assert.equal(acceptForm.revision?.[0], "3");
  assert.equal(acceptForm.entryDigest?.[0], sourceEntryDigest(newMirrorSource));

  // Verify collision view distinguishes active renamed source and pending new source
  // when both carry the same display name "SkillsMP".
  const sameNameCollisionList = {
    format: 1,
    revision: 4,
    sources: [
      ...replaceSource(baseSources, "skillsmp", {
        name: "SkillsMP",
        dailyLimit: 20,
        saveResults: true,
      }),
      newMirrorSource,
    ],
  };
  const collisionOutcome = await loadSources({
    readSaved: interruptedStore.readSaved,
    save: interruptedStore.save,
    fetchText: async () => JSON.stringify(sameNameCollisionList),
  });
  const collisionView = sourceReviewNameCollisionsView({
    state: collisionOutcome.state,
    notices: collisionOutcome.notices,
  });
  const collisionSection = findSectionByLabel(
    collisionView,
    "Ambiguous source names",
  );
  assert.ok(collisionSection);
  const collisionHtml = renderNodes([collisionSection]);
  assert.match(collisionHtml, /Current source \(<code>skillsmp<\/code>\)/);
  assert.match(
    collisionHtml,
    /Proposed source \(<code>skillsmp-mirror<\/code>\)/,
  );
  assert.match(collisionHtml, /https:\/\/skillsmp\.com/);
  assert.match(collisionHtml, /https:\/\/mirror\.skillsmp\.example/);
});
