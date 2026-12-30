import assert from "node:assert/strict";
import test from "node:test";
import {
  applySourceUpdate,
  loadSources,
} from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  ACCEPT_SOURCE_ACTION,
  CANCEL_SOURCE_REVIEW_ACTION,
  LEAVE_SOURCE_PENDING_ACTION,
  sourceReviewView,
} from "../packages/picker/src/source-review-actions.ts";
import { saveSourceReviewAction } from "../packages/picker/src/source-review-save.ts";

const makeSource = (overrides = {}) => ({
  id: "alpha-dir",
  name: "Alpha Directory",
  connector: "skills-directory",
  baseUrl: "https://alpha.example",
  enabled: true,
  saveResults: false,
  dailyLimit: 20,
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
    out.push(fields);
    return out;
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) extractForms(child, out);
  }
  return out;
}

function findForm(view, action, sourceId) {
  const forms = extractForms({ tag: "div", attrs: {}, children: view.body });
  const match = forms.find(
    (fields) =>
      fields.action?.[0] === action &&
      (sourceId === undefined || fields.sourceId?.[0] === sourceId),
  );
  assert.ok(match, `expected form for action=${action} sourceId=${sourceId}`);
  return match;
}

function twoPendingFixture() {
  const initial = {
    list: {
      format: 1,
      revision: 1,
      sources: [makeSource()],
    },
    waiting: [],
  };
  const update = {
    format: 1,
    revision: 2,
    sources: [
      makeSource({ baseUrl: "https://alpha-next.example" }),
      makeSource({
        id: "beta-dir",
        name: "Beta Directory",
        connector: "skills-directory",
        baseUrl: "https://beta.example",
        enabled: true,
        saveResults: false,
        dailyLimit: 10,
      }),
    ],
  };
  return applySourceUpdate(initial, update);
}

function createMemoryStore(initialState) {
  let current =
    initialState === undefined ? undefined : JSON.stringify(initialState);
  let readCalls = 0;
  let replaceCalls = 0;
  let nextReadError = null;
  let nextReplaceError = null;
  return {
    get raw() {
      return current;
    },
    get readCalls() {
      return readCalls;
    },
    get replaceCalls() {
      return replaceCalls;
    },
    setState(state) {
      current = JSON.stringify(state);
    },
    failNextRead(error) {
      nextReadError = error;
    },
    failNextReplace(error) {
      nextReplaceError = error;
    },
    async read() {
      readCalls += 1;
      if (nextReadError !== null) {
        const err = nextReadError;
        nextReadError = null;
        throw err;
      }
      return current;
    },
    async replace(nextSerialized) {
      replaceCalls += 1;
      if (nextReplaceError !== null) {
        const err = nextReplaceError;
        nextReplaceError = null;
        throw err;
      }
      current = nextSerialized;
    },
  };
}

test("accepts one of two pending changes, leaves the other pending, and reopens via loadSources offline", async () => {
  const fixture = twoPendingFixture();
  const store = createMemoryStore(fixture.state);
  const priorView = sourceReviewView(fixture);
  const priorSnapshot = structuredClone(priorView);

  const acceptBeta = findForm(priorView, ACCEPT_SOURCE_ACTION, "beta-dir");
  const result = await saveSourceReviewAction({
    values: acceptBeta,
    priorView,
    store,
  });

  assert.equal(result.status, "saved");
  assert.equal(result.persisted, true);
  assert.equal(result.sourceId, "beta-dir");
  assert.equal(result.revision, 2);
  assert.equal(result.changeKind, "new-source");
  assert.equal(store.readCalls, 1);
  assert.equal(store.replaceCalls, 1);
  assert.equal(result.serialized, store.raw);
  assert.deepEqual(priorView, priorSnapshot);

  // Updated view still shows the other pending source, not the accepted one.
  const nextHtml = renderNodes(result.view.body);
  assert.match(nextHtml, /alpha-next\.example/);
  assert.doesNotMatch(
    nextHtml,
    /Accept new source Beta Directory \(beta-dir\)/,
  );

  // Reopen the resulting serialized state with remote updates disabled.
  let saveCalls = 0;
  const reopened = await loadSources({
    readSaved: async () => store.raw,
    save: async () => {
      saveCalls += 1;
    },
  });
  assert.equal(saveCalls, 0);
  assert.deepEqual(reopened.notices, []);
  assert.equal(reopened.state.list.revision, 2);
  assert.equal(
    reopened.state.list.sources.find((s) => s.id === "beta-dir")?.baseUrl,
    "https://beta.example",
  );
  assert.equal(
    reopened.state.list.sources.find((s) => s.id === "alpha-dir")?.baseUrl,
    "https://alpha.example",
  );
  assert.deepEqual(
    reopened.state.waiting.map((s) => s.id),
    ["alpha-dir"],
  );

  // Reopen with a stubbed remote updater that fails: retains the saved state.
  const reopenedOffline = await loadSources({
    readSaved: async () => store.raw,
    save: async () => {
      saveCalls += 1;
    },
    fetchText: async () => {
      throw new Error("network disabled in test");
    },
  });
  assert.equal(saveCalls, 0);
  assert.equal(reopenedOffline.notices.length, 1);
  assert.equal(reopenedOffline.notices[0].kind, "update-failed");
  assert.equal(
    reopenedOffline.state.list.sources.find((s) => s.id === "beta-dir")
      ?.baseUrl,
    "https://beta.example",
  );
  assert.deepEqual(
    reopenedOffline.state.waiting.map((s) => s.id),
    ["alpha-dir"],
  );
});

test("leaving a pending source pending does not persist and retains the prior view", async () => {
  const fixture = twoPendingFixture();
  const store = createMemoryStore(fixture.state);
  const originalRaw = store.raw;
  const priorView = sourceReviewView(fixture);

  const leaveAlpha = findForm(
    priorView,
    LEAVE_SOURCE_PENDING_ACTION,
    "alpha-dir",
  );
  const result = await saveSourceReviewAction({
    values: leaveAlpha,
    priorView,
    store,
  });

  assert.equal(result.status, "left-pending");
  assert.equal(result.persisted, false);
  assert.equal(result.sourceId, "alpha-dir");
  assert.equal(result.view, priorView);
  assert.equal(store.readCalls, 1);
  assert.equal(store.replaceCalls, 0);
  assert.equal(store.raw, originalRaw);
});

test("cancelling review does not persist and retains the prior view", async () => {
  const fixture = twoPendingFixture();
  const store = createMemoryStore(fixture.state);
  const originalRaw = store.raw;
  const priorView = sourceReviewView(fixture);

  const cancelForm = findForm(priorView, CANCEL_SOURCE_REVIEW_ACTION);
  const result = await saveSourceReviewAction({
    values: cancelForm,
    priorView,
    store,
  });

  assert.equal(result.status, "cancelled");
  assert.equal(result.persisted, false);
  assert.equal(result.view, priorView);
  assert.equal(store.readCalls, 1);
  assert.equal(store.replaceCalls, 0);
  assert.equal(store.raw, originalRaw);
});

test("rejects a stale displayed action when the stored revision changed", async () => {
  const fixture = twoPendingFixture();
  const store = createMemoryStore(fixture.state);
  const priorView = sourceReviewView(fixture);
  const acceptBeta = findForm(priorView, ACCEPT_SOURCE_ACTION, "beta-dir");

  // Store advances to revision 3 before the user submits the revision 2 form.
  const newer = applySourceUpdate(fixture.state, {
    format: 1,
    revision: 3,
    sources: [
      makeSource({ baseUrl: "https://alpha-next.example" }),
      makeSource({
        id: "beta-dir",
        name: "Beta Directory",
        connector: "skills-directory",
        baseUrl: "https://beta.example",
        enabled: true,
        saveResults: false,
        dailyLimit: 10,
      }),
    ],
  });
  store.setState(newer.state);
  const newerRaw = store.raw;

  const result = await saveSourceReviewAction({
    values: acceptBeta,
    priorView,
    store,
  });

  assert.equal(result.status, "rejected");
  assert.equal(result.persisted, false);
  assert.equal(result.reason, "revision-changed");
  assert.equal(result.view, priorView);
  assert.equal(store.readCalls, 1);
  assert.equal(store.replaceCalls, 0);
  assert.equal(store.raw, newerRaw);
});

test("returns a useful failure and retains the prior view when replacement rejects, then succeeds on retry", async () => {
  const fixture = twoPendingFixture();
  const store = createMemoryStore(fixture.state);
  const originalRaw = store.raw;
  const priorView = sourceReviewView(fixture);
  const acceptAlpha = findForm(priorView, ACCEPT_SOURCE_ACTION, "alpha-dir");

  store.failNextReplace(new Error("disk full"));
  const failed = await saveSourceReviewAction({
    values: acceptAlpha,
    priorView,
    store,
  });

  assert.equal(failed.status, "save-failed");
  assert.equal(failed.persisted, false);
  assert.equal(failed.sourceId, "alpha-dir");
  assert.equal(failed.view, priorView);
  assert.equal(failed.error, "disk full");
  assert.match(failed.message, /disk full/);
  assert.match(failed.message, /retry/i);
  assert.equal(store.readCalls, 1);
  assert.equal(store.replaceCalls, 1);
  assert.equal(store.raw, originalRaw);

  // Storage recovers; retrying the same displayed action persists it.
  const retried = await saveSourceReviewAction({
    values: acceptAlpha,
    priorView: failed.view,
    store,
  });

  assert.equal(retried.status, "saved");
  assert.equal(retried.persisted, true);
  assert.equal(retried.sourceId, "alpha-dir");
  assert.equal(retried.changeKind, "address-changed");
  assert.equal(store.readCalls, 2);
  assert.equal(store.replaceCalls, 2);

  const reopened = await loadSources({
    readSaved: async () => store.raw,
    save: async () => {},
  });
  assert.equal(
    reopened.state.list.sources.find((s) => s.id === "alpha-dir")?.baseUrl,
    "https://alpha-next.example",
  );
  assert.deepEqual(
    reopened.state.waiting.map((s) => s.id),
    ["beta-dir"],
  );
});

test("returns read-failed and does not call replace when store.read rejects", async () => {
  const fixture = twoPendingFixture();
  const store = createMemoryStore(fixture.state);
  const priorView = sourceReviewView(fixture);
  const acceptBeta = findForm(priorView, ACCEPT_SOURCE_ACTION, "beta-dir");

  store.failNextRead(new Error("permission denied"));
  const result = await saveSourceReviewAction({
    values: acceptBeta,
    priorView,
    store,
  });

  assert.equal(result.status, "read-failed");
  assert.equal(result.persisted, false);
  assert.equal(result.state, null);
  assert.equal(result.view, priorView);
  assert.equal(result.error, "permission denied");
  assert.match(result.message, /permission denied/);
  assert.equal(store.readCalls, 1);
  assert.equal(store.replaceCalls, 0);
});

test("rejects unsupported action without calling replace", async () => {
  const fixture = twoPendingFixture();
  const store = createMemoryStore(fixture.state);
  const originalRaw = store.raw;
  const priorView = sourceReviewView(fixture);

  const result = await saveSourceReviewAction({
    values: { action: ["delete-everything"] },
    priorView,
    store,
  });

  assert.equal(result.status, "rejected");
  assert.equal(result.persisted, false);
  assert.equal(result.reason, "invalid-action");
  assert.equal(result.view, priorView);
  assert.equal(store.replaceCalls, 0);
  assert.equal(store.raw, originalRaw);
});
