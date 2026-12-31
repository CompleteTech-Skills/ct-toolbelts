import assert from "node:assert/strict";
import test from "node:test";
import {
  BUILT_IN_SOURCES,
  loadSources,
  SOURCE_LIST_URL,
} from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { sourceChangeView } from "../packages/picker/src/source-change-view.ts";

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
        `view must stay informational and not render <${tag}>`,
      );
    }
  }
}

function createMemoryStore(initialText) {
  let stored = initialText;
  let saveCalls = 0;
  return {
    getText: () => stored,
    getSaveCalls: () => saveCalls,
    resetSaveCalls: () => {
      saveCalls = 0;
    },
    readSaved: async () => stored,
    save: async (text) => {
      saveCalls += 1;
      stored = text;
    },
    failingSave: async () => {
      saveCalls += 1;
      throw new Error("simulated write failure");
    },
  };
}

function revisionOneState() {
  return {
    list: {
      format: 1,
      revision: 1,
      sources: structuredClone(BUILT_IN_SOURCES.sources),
    },
    waiting: [],
    lobehubAvailability: { lobehub: true },
  };
}

function revisionTwoList() {
  const sources = BUILT_IN_SOURCES.sources.map((entry) => {
    if (entry.id === "skillsmp") {
      return {
        ...entry,
        baseUrl: "https://moved-skillsmp.example",
      };
    }
    if (entry.id === "lobehub") {
      return { ...entry, enabled: true };
    }
    return { ...entry };
  });
  sources.push({
    id: "pending-directory",
    name: "Pending Directory",
    connector: "skills-directory",
    baseUrl: "https://pending-directory.example",
    enabled: true,
    saveResults: false,
  });
  return {
    format: 1,
    revision: 2,
    sources,
  };
}

test("rejected write after an update exposes save-failed, preserves in-memory state, and avoids previous-copy phrasing", async () => {
  const initialText = JSON.stringify(revisionOneState());
  const store = createMemoryStore(initialText);
  const remote = revisionTwoList();

  const result = await loadSources({
    readSaved: store.readSaved,
    save: store.failingSave,
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(remote);
    },
  });

  assert.equal(store.getSaveCalls(), 1);
  assert.equal(store.getText(), initialText);
  assert.equal(result.state.list.revision, 2);
  assert.deepEqual(
    result.state.waiting.map((entry) => entry.id),
    ["skillsmp", "pending-directory"],
  );
  // Existing active address stays unchanged pending approval.
  const activeSkillsmp = result.state.list.sources.find(
    (entry) => entry.id === "skillsmp",
  );
  assert.equal(activeSkillsmp?.baseUrl, "https://skillsmp.com");

  const saveFailures = result.notices.filter(
    (notice) => notice.kind === "save-failed",
  );
  const updateFailures = result.notices.filter(
    (notice) => notice.kind === "update-failed",
  );
  assert.equal(saveFailures.length, 1);
  assert.equal(updateFailures.length, 0);
  assert.deepEqual(
    result.notices.map((notice) => notice.kind),
    ["address-changed", "new-source", "save-failed"],
  );
  assert.match(saveFailures[0].message, /could not be saved/i);
  assert.match(saveFailures[0].message, /in-memory/i);
  assert.match(saveFailures[0].message, /this session only/i);
  assert.match(saveFailures[0].message, /not saved/i);
  assert.doesNotMatch(saveFailures[0].message, /previous copy/i);

  const view = sourceChangeView(result);
  assertInformationalOnly(view);
  const html = renderNodes(view.body);
  assert.match(html, /Revision 2/);
  assert.match(html, /Could not save source list/);
  assert.match(html, /was not saved to storage/i);
  assert.match(html, /current in-memory list and any pending changes/i);
  assert.match(html, /for this session only/i);
  assert.match(html, /Pending Directory/);
  assert.match(html, /https:\/\/moved-skillsmp\.example/);
  assert.doesNotMatch(html, /Update failed/);
  assert.doesNotMatch(html, /previous copy/i);
  assert.doesNotMatch(html, /not refreshed/i);
  assert.match(view.announcement ?? "", /1 save failed/);
  assert.match(view.announcement ?? "", /1 new source/);
  assert.match(view.announcement ?? "", /1 address or connector change/);
});

test("reopening offline after a rejected write stays on the previous revision and retrying with working storage succeeds without duplicate failure", async () => {
  const initialText = JSON.stringify(revisionOneState());
  const store = createMemoryStore(initialText);
  const remote = revisionTwoList();

  const failedWrite = await loadSources({
    readSaved: store.readSaved,
    save: store.failingSave,
    fetchText: async () => JSON.stringify(remote),
  });
  assert.equal(failedWrite.state.list.revision, 2);
  assert.equal(
    failedWrite.notices.filter((n) => n.kind === "save-failed").length,
    1,
  );

  // Reopen offline: stored data is still revision 1 because the write failed.
  store.resetSaveCalls();
  const offlineReopen = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
  });
  assert.equal(store.getSaveCalls(), 0);
  assert.equal(offlineReopen.state.list.revision, 1);
  assert.deepEqual(offlineReopen.state.waiting, []);
  assert.deepEqual(offlineReopen.notices, []);
  const offlineView = sourceChangeView(offlineReopen);
  assertInformationalOnly(offlineView);
  assert.match(renderNodes(offlineView.body), /Revision 1/);
  assert.match(
    renderNodes(offlineView.body),
    /No source changes or pending updates\./,
  );

  // Retry the same update with working storage: saves cleanly with no failure notices.
  store.resetSaveCalls();
  const retried = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
    fetchText: async () => JSON.stringify(remote),
  });
  assert.equal(store.getSaveCalls(), 1);
  assert.equal(retried.state.list.revision, 2);
  assert.deepEqual(
    retried.state.waiting.map((entry) => entry.id),
    ["skillsmp", "pending-directory"],
  );
  assert.equal(
    retried.notices.some(
      (n) => n.kind === "save-failed" || n.kind === "update-failed",
    ),
    false,
  );
  assert.deepEqual(
    retried.notices.map((notice) => notice.kind),
    ["address-changed", "new-source"],
  );
  const retriedView = sourceChangeView(retried);
  assertInformationalOnly(retriedView);
  assert.doesNotMatch(renderNodes(retriedView.body), /Could not save/);
  assert.doesNotMatch(renderNodes(retriedView.body), /Update failed/);

  // Reopen offline after the successful save: durable revision 2 is restored with no rewrite.
  store.resetSaveCalls();
  const durableReopen = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
  });
  assert.equal(store.getSaveCalls(), 0);
  assert.equal(durableReopen.state.list.revision, 2);
  assert.deepEqual(
    durableReopen.state.waiting.map((entry) => entry.id),
    ["skillsmp", "pending-directory"],
  );
  assert.deepEqual(durableReopen.notices, []);
});

test("unreadable-format fixture surfaces repair failure on rejected write and repairs cleanly on working storage", async () => {
  const damagedFixture = JSON.stringify({ list: "not-an-object", waiting: [] });
  const store = createMemoryStore(damagedFixture);

  const failedRepair = await loadSources({
    readSaved: store.readSaved,
    save: store.failingSave,
  });
  assert.equal(store.getSaveCalls(), 1);
  assert.equal(store.getText(), damagedFixture);
  assert.deepEqual(failedRepair.state.list, BUILT_IN_SOURCES);
  assert.deepEqual(failedRepair.state.waiting, []);
  assert.deepEqual(
    failedRepair.notices.map((notice) => notice.kind),
    ["save-failed"],
  );
  assert.match(failedRepair.notices[0].message, /could not be repaired/i);
  assert.match(failedRepair.notices[0].message, /this session only/i);
  assert.doesNotMatch(failedRepair.notices[0].message, /previous copy/i);

  const failedRepairView = sourceChangeView(failedRepair);
  assertInformationalOnly(failedRepairView);
  const failedHtml = renderNodes(failedRepairView.body);
  assert.match(failedHtml, /Could not save source list/);
  assert.doesNotMatch(failedHtml, /Update failed/);
  assert.doesNotMatch(failedHtml, /previous copy/i);

  // Repair succeeds once storage works, with no duplicate failure notice.
  store.resetSaveCalls();
  const repaired = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
  });
  assert.equal(store.getSaveCalls(), 1);
  assert.deepEqual(repaired.state.list, BUILT_IN_SOURCES);
  assert.deepEqual(repaired.state.waiting, []);
  assert.deepEqual(repaired.notices, []);

  // Reopen after repair: no further writes or notices.
  store.resetSaveCalls();
  const reopened = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
  });
  assert.equal(store.getSaveCalls(), 0);
  assert.deepEqual(reopened.state.list, BUILT_IN_SOURCES);
  assert.deepEqual(reopened.notices, []);
});

test("source-change-view distinguishes a fetch failure from a save failure when both occur", async () => {
  const store = createMemoryStore("{not valid json");
  const result = await loadSources({
    readSaved: store.readSaved,
    save: store.failingSave,
    fetchText: async () => {
      throw new Error("simulated offline");
    },
  });

  assert.deepEqual(
    result.notices.map((notice) => notice.kind),
    ["update-failed", "save-failed"],
  );
  const view = sourceChangeView(result);
  assertInformationalOnly(view);
  const html = renderNodes(view.body);
  assert.match(html, /Update failed/);
  assert.match(html, /Could not save source list/);
  assert.equal(
    view.announcement,
    "Source list changes: 1 update failed, 1 save failed.",
  );
});
