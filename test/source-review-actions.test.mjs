import assert from "node:assert/strict";
import test from "node:test";
import {
  applySourceUpdate,
  BUILT_IN_SOURCES,
} from "../packages/connectors/src/source-list.ts";
import {
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  CANCEL_SOURCE_REVIEW_ACTION,
  ACCEPT_SOURCE_ACTION,
  LEAVE_SOURCE_PENDING_ACTION,
  resolveSourceReviewAction,
  sourceReviewView,
} from "../packages/picker/src/source-review-actions.ts";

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

function twoPendingFixture() {
  const before = {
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
      makeSource({ baseUrl: "https://next-skillsmp.example" }),
      makeSource({
        id: "catalog",
        name: "Example Catalog",
        connector: "skills-directory",
        baseUrl: "https://catalog.example",
        enabled: true,
        saveResults: false,
        dailyLimit: 25,
      }),
    ],
  };
  return applySourceUpdate(before, update);
}

test("composes sourceChangeView with native picker controls for two pending sources", () => {
  const fixture = twoPendingFixture();
  const snapshot = structuredClone(fixture);

  const view = sourceReviewView(fixture);
  const html = renderNodes(view.body);

  // Preserves source change view content
  assert.equal(view.title, "Source list changes");
  assert.match(html, /New sources waiting for approval/);
  assert.match(html, /Address or connector changes waiting for approval/);
  assert.match(html, /Revision 2/);
  assert.match(html, /https:\/\/next-skillsmp\.example/);
  assert.match(html, /https:\/\/catalog\.example/);

  // Composes native picker controls distinguishing changed address from new site
  const forms = extractForms({ tag: "div", attrs: {}, children: view.body });
  const acceptForms = forms.filter(
    (f) => f.fields.action?.[0] === ACCEPT_SOURCE_ACTION,
  );
  const leaveForms = forms.filter(
    (f) => f.fields.action?.[0] === LEAVE_SOURCE_PENDING_ACTION,
  );
  const cancelForms = forms.filter(
    (f) => f.fields.action?.[0] === CANCEL_SOURCE_REVIEW_ACTION,
  );

  assert.equal(acceptForms.length, 2);
  assert.equal(leaveForms.length, 2);
  assert.equal(cancelForms.length, 1);

  const changedAccept = acceptForms.find(
    (f) => f.fields.sourceId?.[0] === "skillsmp",
  );
  const newAccept = acceptForms.find(
    (f) => f.fields.sourceId?.[0] === "catalog",
  );
  assert.ok(changedAccept);
  assert.ok(newAccept);

  assert.equal(changedAccept.fields.changeKind?.[0], "address-changed");
  assert.equal(changedAccept.fields.revision?.[0], "2");
  assert.match(changedAccept.buttonText, /changed address/i);
  assert.match(changedAccept.buttonText, /SkillsMP/);
  assert.match(changedAccept.buttonText, /revision 2/i);

  assert.equal(newAccept.fields.changeKind?.[0], "new-source");
  assert.equal(newAccept.fields.revision?.[0], "2");
  assert.match(newAccept.buttonText, /new source/i);
  assert.match(newAccept.buttonText, /Example Catalog/);
  assert.match(newAccept.buttonText, /revision 2/i);

  // Inputs are never mutated
  assert.deepEqual(fixture, snapshot);
});

test("accepting one of two pending sources proposes next SourceState without mutating input or accepting the other", () => {
  const fixture = twoPendingFixture();
  const snapshot = structuredClone(fixture.state);
  const view = sourceReviewView(fixture);
  const forms = extractForms({ tag: "div", attrs: {}, children: view.body });
  const newAccept = forms.find(
    (f) =>
      f.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
      f.fields.sourceId?.[0] === "catalog",
  );
  assert.ok(newAccept);

  const result = resolveSourceReviewAction(newAccept.fields, fixture.state);
  assert.equal(result.status, "accepted");
  assert.equal(result.sourceId, "catalog");
  assert.equal(result.revision, 2);
  assert.equal(result.changeKind, "new-source");
  assert.ok(result.nextState !== null);

  // New site is now active; changed address stays pending
  assert.ok(result.nextState.list.sources.some((s) => s.id === "catalog"));
  assert.equal(
    result.nextState.list.sources.find((s) => s.id === "skillsmp")?.baseUrl,
    "https://skillsmp.com",
  );
  assert.deepEqual(
    result.nextState.waiting.map((s) => s.id),
    ["skillsmp"],
  );

  // Original fixture state untouched
  assert.deepEqual(fixture.state, snapshot);
});

test("leaving either a new site or a changed address pending returns no change", () => {
  const fixture = twoPendingFixture();
  const snapshot = structuredClone(fixture.state);
  const view = sourceReviewView(fixture);
  const forms = extractForms({ tag: "div", attrs: {}, children: view.body });

  for (const id of ["skillsmp", "catalog"]) {
    const leaveForm = forms.find(
      (f) =>
        f.fields.action?.[0] === LEAVE_SOURCE_PENDING_ACTION &&
        f.fields.sourceId?.[0] === id,
    );
    assert.ok(leaveForm);
    const result = resolveSourceReviewAction(leaveForm.fields, fixture.state);
    assert.equal(result.status, "left-pending");
    assert.equal(result.sourceId, id);
    assert.equal(result.nextState, null);
  }

  assert.deepEqual(fixture.state, snapshot);
});

test("replacement between display and choice is rejected without state change", async (t) => {
  const fixture = twoPendingFixture();
  const view = sourceReviewView(fixture);
  const forms = extractForms({ tag: "div", attrs: {}, children: view.body });
  const acceptCatalog = forms.find(
    (f) =>
      f.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
      f.fields.sourceId?.[0] === "catalog",
  );
  assert.ok(acceptCatalog);

  await t.test(
    "rejects when pending entry fields are replaced at same revision",
    () => {
      const replaced = structuredClone(fixture.state);
      replaced.waiting = replaced.waiting.map((entry) =>
        entry.id === "catalog"
          ? { ...entry, baseUrl: "https://hijacked.example" }
          : entry,
      );
      const snapshot = structuredClone(replaced);
      const result = resolveSourceReviewAction(acceptCatalog.fields, replaced);
      assert.equal(result.status, "rejected");
      assert.equal(result.reason, "entry-changed");
      assert.equal(result.nextState, null);
      assert.deepEqual(replaced, snapshot);
    },
  );

  await t.test(
    "rejects when revision changes between display and choice",
    () => {
      const newer = structuredClone(fixture.state);
      newer.list.revision = 3;
      const snapshot = structuredClone(newer);
      const result = resolveSourceReviewAction(acceptCatalog.fields, newer);
      assert.equal(result.status, "rejected");
      assert.equal(result.reason, "revision-changed");
      assert.equal(result.nextState, null);
      assert.deepEqual(newer, snapshot);
    },
  );

  await t.test(
    "rejects when entry switches between new site and changed address",
    () => {
      const switched = structuredClone(fixture.state);
      switched.list.sources.push(
        makeSource({
          id: "catalog",
          name: "Example Catalog",
          connector: "skills-directory",
          baseUrl: "https://old-catalog.example",
        }),
      );
      const result = resolveSourceReviewAction(acceptCatalog.fields, switched);
      assert.equal(result.status, "rejected");
      assert.equal(result.reason, "entry-changed");
      assert.equal(result.nextState, null);
    },
  );
});

test("cancellation returns no change even if state changed afterwards", () => {
  const fixture = twoPendingFixture();
  const view = sourceReviewView(fixture);
  const forms = extractForms({ tag: "div", attrs: {}, children: view.body });
  const cancelForm = forms.find(
    (f) => f.fields.action?.[0] === CANCEL_SOURCE_REVIEW_ACTION,
  );
  assert.ok(cancelForm);

  const changedState = structuredClone(fixture.state);
  changedState.list.revision = 9;
  changedState.waiting = [];

  const result = resolveSourceReviewAction(cancelForm.fields, changedState);
  assert.equal(result.status, "cancelled");
  assert.equal(result.nextState, null);
});

test("removed pending entry is rejected without state change", () => {
  const fixture = twoPendingFixture();
  const view = sourceReviewView(fixture);
  const forms = extractForms({ tag: "div", attrs: {}, children: view.body });
  const acceptCatalog = forms.find(
    (f) =>
      f.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
      f.fields.sourceId?.[0] === "catalog",
  );
  assert.ok(acceptCatalog);

  const afterRemoval = structuredClone(fixture.state);
  afterRemoval.waiting = afterRemoval.waiting.filter(
    (entry) => entry.id !== "catalog",
  );
  const snapshot = structuredClone(afterRemoval);

  const result = resolveSourceReviewAction(acceptCatalog.fields, afterRemoval);
  assert.equal(result.status, "rejected");
  assert.equal(result.reason, "source-removed");
  assert.equal(result.nextState, null);
  assert.deepEqual(afterRemoval, snapshot);
});

test("disabled entry stays disabled and lobehub requires explicit opt-in", async (t) => {
  await t.test("non-lobehub disabled entry stays disabled on accept", () => {
    const before = {
      list: { format: 1, revision: 1, sources: [makeSource()] },
      waiting: [],
    };
    const fixture = applySourceUpdate(before, {
      format: 1,
      revision: 2,
      sources: [
        makeSource(),
        makeSource({
          id: "disabled-site",
          name: "Disabled Site",
          connector: "skills-directory",
          baseUrl: "https://disabled.example",
          enabled: false,
          saveResults: false,
          dailyLimit: 10,
        }),
      ],
    });

    const view = sourceReviewView(fixture);
    const html = renderNodes(view.body);
    assert.match(html, /Disabled/);

    const forms = extractForms({ tag: "div", attrs: {}, children: view.body });
    const acceptDisabled = forms.find(
      (f) =>
        f.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
        f.fields.sourceId?.[0] === "disabled-site",
    );
    assert.ok(acceptDisabled);

    const result = resolveSourceReviewAction(
      acceptDisabled.fields,
      fixture.state,
    );
    assert.equal(result.status, "accepted");
    const active = result.nextState.list.sources.find(
      (s) => s.id === "disabled-site",
    );
    assert.equal(active?.enabled, false);
  });

  await t.test(
    "lobehub pending entry stays disabled without explicit opt-in",
    () => {
      const before = {
        list: { format: 1, revision: 1, sources: BUILT_IN_SOURCES.sources },
        waiting: [],
      };
      const fixture = applySourceUpdate(before, {
        format: 1,
        revision: 2,
        sources: BUILT_IN_SOURCES.sources.map((s) =>
          s.id === "lobehub"
            ? { ...s, baseUrl: "https://next-lobe.example", enabled: true }
            : s,
        ),
      });

      const view = sourceReviewView(fixture);
      const forms = extractForms({
        tag: "div",
        attrs: {},
        children: view.body,
      });
      const acceptLobe = forms.find(
        (f) =>
          f.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
          f.fields.sourceId?.[0] === "lobehub",
      );
      assert.ok(acceptLobe);

      const defaultResult = resolveSourceReviewAction(
        acceptLobe.fields,
        fixture.state,
      );
      assert.equal(defaultResult.status, "accepted");
      assert.equal(
        defaultResult.nextState.list.sources.find((s) => s.id === "lobehub")
          ?.enabled,
        false,
      );

      const optedInResult = resolveSourceReviewAction(
        acceptLobe.fields,
        fixture.state,
        { optIns: new Set(["lobehub"]) },
      );
      assert.equal(optedInResult.status, "accepted");
      assert.equal(
        optedInResult.nextState.list.sources.find((s) => s.id === "lobehub")
          ?.enabled,
        true,
      );
    },
  );
});

test("rejects malformed or tampered action values without side effects", () => {
  const fixture = twoPendingFixture();
  const snapshot = structuredClone(fixture.state);

  assert.equal(
    resolveSourceReviewAction({}, fixture.state).reason,
    "invalid-action",
  );
  assert.equal(
    resolveSourceReviewAction({ action: ["unknown"] }, fixture.state).reason,
    "invalid-action",
  );
  assert.equal(
    resolveSourceReviewAction(
      { action: [ACCEPT_SOURCE_ACTION, LEAVE_SOURCE_PENDING_ACTION] },
      fixture.state,
    ).reason,
    "invalid-action",
  );
  assert.equal(
    resolveSourceReviewAction(
      {
        action: [ACCEPT_SOURCE_ACTION],
        sourceId: ["catalog"],
        revision: ["not-a-number"],
        changeKind: ["new-source"],
        entryDigest: ["abc"],
      },
      fixture.state,
    ).reason,
    "invalid-selection",
  );
  assert.equal(
    resolveSourceReviewAction(
      {
        action: [ACCEPT_SOURCE_ACTION],
        sourceId: ["catalog"],
        revision: ["2"],
        changeKind: ["bogus"],
        entryDigest: ["abc"],
      },
      fixture.state,
    ).reason,
    "invalid-selection",
  );

  assert.deepEqual(fixture.state, snapshot);
});

test("escapes HTML characters in review controls and shows no review forms when nothing is waiting", () => {
  const emptyView = sourceReviewView({
    state: { list: BUILT_IN_SOURCES, waiting: [] },
    notices: [],
  });
  const emptyForms = extractForms({
    tag: "div",
    attrs: {},
    children: emptyView.body,
  });
  assert.equal(emptyForms.length, 0);

  const hostileName = `<script>alert("x")</script> & 'y'`;
  const hostileView = sourceReviewView({
    state: {
      list: { format: 1, revision: 3, sources: [] },
      waiting: [
        makeSource({
          id: `bad"id<1>`,
          name: hostileName,
          connector: "skills-directory",
          baseUrl: "https://safe.example",
        }),
      ],
    },
    notices: [],
  });
  const page = renderPage(hostileView);
  const update = renderUpdate(hostileView);
  assert.doesNotMatch(page, /<script>alert/);
  assert.doesNotMatch(update.main, /<script>alert/);
  assert.match(page, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
  assert.match(page, /bad&quot;id&lt;1&gt;/);
});
