import assert from "node:assert/strict";
import test from "node:test";
import {
  loadSources,
  SOURCE_LIST_URL,
} from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { sourceChangeView } from "../packages/picker/src/source-change-view.ts";

const makeSource = (overrides = {}) => ({
  id: "known-alpha",
  name: "Known Alpha",
  connector: "skillsmp",
  baseUrl: "https://alpha.example",
  enabled: true,
  saveResults: false,
  dailyLimit: 50,
  ...overrides,
});

const knownActive = [
  makeSource(),
  makeSource({
    id: "known-beta",
    name: "Known Beta",
    connector: "skills.sh",
    baseUrl: "https://beta.example",
    saveResults: true,
    dailyLimit: undefined,
  }),
];

const pendingEntry = makeSource({
  id: "pending-gamma",
  name: "Pending Gamma",
  connector: "skills-directory",
  baseUrl: "https://gamma.example",
  enabled: true,
  saveResults: false,
  dailyLimit: 25,
});

const knownRevision = {
  format: 1,
  revision: 2,
  sources: knownActive,
};

const newerRevision = {
  format: 1,
  revision: 3,
  sources: [...knownActive, pendingEntry],
};

function stripUndefined(entry) {
  return Object.fromEntries(
    Object.entries(entry).filter(([, value]) => value !== undefined),
  );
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
        `view must stay informational and not render <${tag}>`,
      );
    }
  }
}

function countOccurrences(text, needle) {
  return text.split(needle).length - 1;
}

async function seedPendingState() {
  let savedText = JSON.stringify({
    list: knownRevision,
    waiting: [],
  });
  let saveCalls = 0;

  const loaded = await loadSources({
    readSaved: async () => savedText,
    save: async (text) => {
      saveCalls += 1;
      savedText = text;
    },
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(newerRevision);
    },
  });

  return {
    loaded,
    getSavedText: () => savedText,
    getSaveCalls: () => saveCalls,
    resetSaveCalls: () => {
      saveCalls = 0;
    },
    save: async (text) => {
      saveCalls += 1;
      savedText = text;
    },
  };
}

test("new pending source is saved without activating it and shown once in the review view", async () => {
  const store = await seedPendingState();
  const { loaded } = store;

  assert.equal(store.getSaveCalls(), 1);
  assert.equal(loaded.state.list.revision, 3);
  assert.deepEqual(loaded.state.list.sources, knownActive.map(stripUndefined));
  assert.equal(
    loaded.state.list.sources.some((s) => s.id === pendingEntry.id),
    false,
  );
  assert.deepEqual(loaded.state.waiting, [pendingEntry]);
  assert.deepEqual(
    loaded.notices.map((n) => [n.kind, n.id]),
    [["new-source", pendingEntry.id]],
  );

  const snapshot = structuredClone(loaded);
  const view = sourceChangeView(loaded);
  assertInformationalOnly(view);
  assert.deepEqual(loaded, snapshot);

  const html = renderNodes(view.body);
  assert.match(html, /Revision 3 has 2 active sources\./);
  assert.match(html, /New sources waiting for approval/);
  assert.equal(countOccurrences(html, pendingEntry.baseUrl), 1);
  assert.equal(countOccurrences(html, pendingEntry.name), 1);
  assert.match(html, /Waiting for approval\. This source is not active yet\./);
  assert.equal(view.announcement, "Source list changes: 1 new source.");
});

test("reopening through repeated failed and unreadable updates keeps revision, active entries, and a single pending notice", async () => {
  const store = await seedPendingState();
  const expectedSaved = store.getSavedText();
  store.resetSaveCalls();

  const failingUpdates = [
    [
      "network rejection",
      async () => {
        throw new Error("simulated offline");
      },
    ],
    ["empty response", async () => ""],
    ["truncated json", async () => '{"format":1,"revision":4'],
    ["html error page", async () => "<html>503 Service Unavailable</html>"],
    [
      "wrong format version",
      async () =>
        JSON.stringify({ format: 2, revision: 4, sources: knownActive }),
    ],
    [
      "unknown connector",
      async () =>
        JSON.stringify({
          format: 1,
          revision: 4,
          sources: [
            ...knownActive,
            makeSource({
              id: "bad-conn",
              name: "Bad Connector",
              connector: "unknown",
              baseUrl: "https://bad-conn.example",
            }),
          ],
        }),
    ],
    [
      "non-public local origin",
      async () =>
        JSON.stringify({
          format: 1,
          revision: 4,
          sources: [
            ...knownActive,
            makeSource({
              id: "local-host",
              name: "Local Host",
              connector: "skills-directory",
              baseUrl: "https://printer.local",
            }),
          ],
        }),
    ],
    ["oversized payload", async () => "x".repeat(65 * 1024)],
  ];

  for (const [label, fetchText] of failingUpdates) {
    const reopened = await loadSources({
      readSaved: async () => store.getSavedText(),
      save: store.save,
      fetchText,
    });

    assert.equal(store.getSaveCalls(), 0, `${label}: must not save`);
    assert.equal(store.getSavedText(), expectedSaved, `${label}: saved copy`);
    assert.equal(reopened.state.list.revision, 3, `${label}: revision`);
    assert.deepEqual(
      reopened.state.list.sources,
      knownActive.map(stripUndefined),
      `${label}: active sources unchanged`,
    );
    assert.equal(
      reopened.state.list.sources.some((s) => s.id === pendingEntry.id),
      false,
      `${label}: pending site must stay inactive`,
    );
    assert.deepEqual(
      reopened.state.waiting,
      [pendingEntry],
      `${label}: waiting entry retained`,
    );
    assert.deepEqual(
      reopened.notices.map((n) => n.kind),
      ["update-failed"],
      `${label}: only update-failed notice emitted`,
    );

    const view = sourceChangeView(reopened);
    assertInformationalOnly(view);
    const html = renderNodes(view.body);
    assert.match(html, /Revision 3 has 2 active sources\./, label);
    assert.match(html, /Update failed/, label);
    assert.match(
      html,
      /The source list was not refreshed\. The previous copy remains in use\./,
      label,
    );
    assert.equal(
      countOccurrences(html, "New sources waiting for approval"),
      1,
      `${label}: single pending section`,
    );
    assert.equal(
      countOccurrences(html, pendingEntry.baseUrl),
      1,
      `${label}: pending URL must not duplicate`,
    );
    assert.equal(
      countOccurrences(html, pendingEntry.name),
      1,
      `${label}: pending name must not duplicate`,
    );
    assert.match(
      html,
      /Waiting for approval\. This source is not active yet\./,
      label,
    );
    assert.equal(
      view.announcement,
      "Source list changes: 1 update failed, 1 new source.",
      `${label}: announcement`,
    );
  }
});

test("transient unreadable saved state never overwrites memory and later reopen keeps the pending notice", async () => {
  const store = await seedPendingState();
  const expectedSaved = store.getSavedText();
  store.resetSaveCalls();

  const unreadable = await loadSources({
    readSaved: async () => {
      throw new Error("simulated read failure");
    },
    save: store.save,
    fetchText: async () => {
      throw new Error("simulated offline");
    },
  });

  assert.equal(store.getSaveCalls(), 0);
  assert.equal(store.getSavedText(), expectedSaved);
  assert.equal(unreadable.notices.length, 2);
  assert.deepEqual(
    unreadable.notices.map((n) => n.kind),
    ["update-failed", "update-failed"],
  );
  assert.equal(
    unreadable.state.list.sources.some((s) => s.id === pendingEntry.id),
    false,
  );
  const unreadableView = sourceChangeView(unreadable);
  assertInformationalOnly(unreadableView);
  assert.equal(
    unreadableView.announcement,
    "Source list changes: 2 update failures.",
  );

  // Reopen with readable saved state and a stale revision carrying the same pending entry.
  const staleReopen = await loadSources({
    readSaved: async () => store.getSavedText(),
    save: store.save,
    fetchText: async () => JSON.stringify(newerRevision),
  });

  assert.equal(store.getSaveCalls(), 0);
  assert.equal(staleReopen.state.list.revision, 3);
  assert.deepEqual(
    staleReopen.state.list.sources,
    knownActive.map(stripUndefined),
  );
  assert.deepEqual(staleReopen.state.waiting, [pendingEntry]);
  assert.equal(staleReopen.notices.length, 0);

  const restoredView = sourceChangeView(staleReopen);
  assertInformationalOnly(restoredView);
  const html = renderNodes(restoredView.body);
  assert.match(html, /Revision 3 has 2 active sources\./);
  assert.equal(countOccurrences(html, pendingEntry.baseUrl), 1);
  assert.equal(countOccurrences(html, pendingEntry.name), 1);
  assert.equal(restoredView.announcement, "Source list changes: 1 new source.");
});
