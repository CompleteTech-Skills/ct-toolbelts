import assert from "node:assert/strict";
import test from "node:test";
import {
  applySourceUpdate,
  BUILT_IN_SOURCES,
  loadSources,
} from "../packages/connectors/src/source-list.ts";
import {
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  sourceChangeView,
  sourceReviewChangeSummaryView,
  summarizeSourceChanges,
} from "../packages/picker/src/source-change-view.ts";
import {
  ACCEPT_SOURCE_ACTION,
  CANCEL_SOURCE_REVIEW_ACTION,
  LEAVE_SOURCE_PENDING_ACTION,
  resolveSourceReviewAction,
  sourceEntryDigest,
} from "../packages/picker/src/source-review-actions.ts";

const makeSource = (overrides = {}) => ({
  id: "skillsmp",
  name: "SkillsMP",
  connector: "skillsmp",
  baseUrl: "https://skillsmp.com",
  enabled: true,
  saveResults: true,
  dailyLimit: 50,
  ...overrides,
});

function collectTags(node, out = []) {
  if (!node || typeof node !== "object") return out;
  out.push(node.tag.toLowerCase());
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectTags(child, out);
  }
  return out;
}

function findSectionByLabel(nodes, label) {
  return nodes.find(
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

function mixedReviewFixture() {
  const before = {
    list: {
      format: 1,
      revision: 1,
      sources: [
        makeSource({
          id: "skillsmp",
          name: "SkillsMP",
          connector: "skillsmp",
          baseUrl: "https://skillsmp.example",
          enabled: true,
          saveResults: true,
          dailyLimit: 50,
        }),
        makeSource({
          id: "neighbor",
          name: "Neighbor Site",
          connector: "skills.sh",
          baseUrl: "https://neighbor.example",
          enabled: true,
          saveResults: true,
          dailyLimit: undefined,
        }),
      ],
    },
    waiting: [],
  };

  const update = {
    format: 1,
    revision: 2,
    sources: [
      makeSource({
        id: "skillsmp",
        name: "SkillsMP",
        connector: "skills-directory",
        baseUrl: "https://next-skillsmp.example",
        enabled: false,
        saveResults: false,
        dailyLimit: 10,
      }),
      makeSource({
        id: "neighbor",
        name: "Neighbor Site",
        connector: "skills.sh",
        baseUrl: "https://neighbor.example",
        enabled: true,
        saveResults: true,
        dailyLimit: undefined,
      }),
      makeSource({
        id: "new-site",
        name: "New Catalog",
        connector: "skills-directory",
        baseUrl: "https://new-catalog.example",
        enabled: true,
        saveResults: false,
        dailyLimit: 25,
      }),
    ],
  };

  return applySourceUpdate(before, update);
}

test("address and connector comparison shows active and proposed limits, enabled state, and save permission", () => {
  const fixture = mixedReviewFixture();
  const snapshot = structuredClone(fixture);

  const view = sourceChangeView(fixture);
  const html = renderNodes(view.body);

  // Active destination stays distinct from proposed destination
  assert.match(html, /Current active address/);
  assert.match(html, /https:\/\/skillsmp\.example/);
  assert.match(html, /Proposed address/);
  assert.match(html, /https:\/\/next-skillsmp\.example/);

  // Connector change is distinct
  assert.match(html, /Current active connector/);
  assert.match(html, /<code>skillsmp<\/code>/);
  assert.match(html, /Proposed connector/);
  assert.match(html, /<code>skills-directory<\/code>/);

  // Active settings already tightened by applySourceUpdate, contrasted with proposed
  assert.match(html, /Current active enabled state<\/dt><dd>Disabled<\/dd>/);
  assert.match(html, /Proposed enabled state<\/dt><dd>Disabled<\/dd>/);
  assert.match(html, /Current active save results<\/dt><dd>Not allowed<\/dd>/);
  assert.match(html, /Proposed save results<\/dt><dd>Not allowed<\/dd>/);
  assert.match(html, /Current active daily limit<\/dt><dd>10 per day<\/dd>/);
  assert.match(html, /Proposed daily limit<\/dt><dd>10 per day<\/dd>/);

  // New site shows proposed settings
  assert.match(html, /New Catalog/);
  assert.match(html, /https:\/\/new-catalog\.example/);
  assert.match(html, /Proposed enabled state<\/dt><dd>Enabled<\/dd>/);
  assert.match(html, /Proposed save results<\/dt><dd>Not allowed<\/dd>/);
  assert.match(html, /Proposed daily limit<\/dt><dd>25 per day<\/dd>/);

  assert.deepEqual(fixture, snapshot);
});

test("comparison distinguishes active vs proposed settings when active entry differs from waiting entry", () => {
  // Synthetic state where active still holds looser settings while waiting proposes tighter ones
  const state = {
    list: {
      format: 1,
      revision: 3,
      sources: [
        makeSource({
          id: "alpha",
          name: "Alpha Source",
          connector: "skillsmp",
          baseUrl: "https://active-alpha.example",
          enabled: true,
          saveResults: true,
          dailyLimit: 100,
        }),
      ],
    },
    waiting: [
      makeSource({
        id: "alpha",
        name: "Alpha Source",
        connector: "skillsmp",
        baseUrl: "https://pending-alpha.example",
        enabled: false,
        saveResults: false,
        dailyLimit: 15,
      }),
    ],
  };

  const summary = summarizeSourceChanges(state);
  assert.equal(summary.revision, 3);
  assert.equal(summary.newSources.length, 0);
  assert.equal(summary.unchangedSources.length, 0);
  assert.equal(summary.changedSources.length, 1);
  const changed = summary.changedSources[0];
  assert.equal(changed.addressChanged, true);
  assert.equal(changed.connectorChanged, false);
  assert.equal(changed.enabledChanged, true);
  assert.equal(changed.saveResultsChanged, true);
  assert.equal(changed.dailyLimitChanged, true);

  const view = sourceChangeView({ state, notices: [] });
  const html = renderNodes(view.body);
  assert.match(html, /Current active enabled state<\/dt><dd>Enabled<\/dd>/);
  assert.match(html, /Proposed enabled state<\/dt><dd>Disabled<\/dd>/);
  assert.match(html, /Current active save results<\/dt><dd>Allowed<\/dd>/);
  assert.match(html, /Proposed save results<\/dt><dd>Not allowed<\/dd>/);
  assert.match(html, /Current active daily limit<\/dt><dd>100 per day<\/dd>/);
  assert.match(html, /Proposed daily limit<\/dt><dd>15 per day<\/dd>/);
});

test("active opted-in LobeHub state is labeled enabled in change and review summaries", async () => {
  const optIns = new Set(["lobehub"]);
  const loaded = await loadSources({
    readSaved: async () => undefined,
    save: async () => {},
    lobehubOptIns: optIns,
  });
  const lobe = loaded.state.list.sources.find(
    (source) => source.connector === "lobehub",
  );
  assert.ok(lobe);
  assert.equal(lobe.enabled, true);

  const changedList = {
    ...BUILT_IN_SOURCES,
    revision: BUILT_IN_SOURCES.revision + 1,
    sources: BUILT_IN_SOURCES.sources.map((source) =>
      source.id === lobe.id
        ? {
            ...source,
            baseUrl: "https://updated-lobehub.example",
            enabled: true,
          }
        : source,
    ),
  };
  const state = applySourceUpdate(loaded.state, changedList, optIns).state;

  const changeHtml = renderNodes(
    sourceChangeView({ state, notices: [], optIns }).body,
  );
  assert.match(
    changeHtml,
    /Current active enabled state<\/dt><dd>Enabled<\/dd>/,
  );
  assert.doesNotMatch(
    changeHtml,
    /Current active enabled state<\/dt><dd>Disabled by default/,
  );
  assert.match(
    changeHtml,
    /Proposed enabled state<\/dt><dd>Enabled while the opt-in remains on<\/dd>/,
  );

  const summaryView = sourceReviewChangeSummaryView({
    state,
    notices: [],
    optIns,
  });
  const reviewHtml = renderNodes(summaryView.body);
  const summaryHtml = renderNodes([
    findSectionByLabel(summaryView.body, "Review summary"),
  ]);
  assert.match(
    summaryHtml,
    /Settings already applying while review is pending: Enabled,/,
  );
  assert.doesNotMatch(
    summaryHtml,
    /Settings already applying.*Disabled by default/,
  );
  assert.match(
    reviewHtml,
    /Status when accepted<\/dt><dd>Enabled while the opt-in remains on<\/dd>/,
  );
  const acceptForm = extractForms({
    tag: "div",
    attrs: {},
    children: summaryView.body,
  }).find(
    (form) =>
      form.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
      form.fields.sourceId?.[0] === lobe.id,
  );
  assert.ok(acceptForm);
  const accepted = resolveSourceReviewAction(acceptForm.fields, state, {
    optIns,
  });
  assert.equal(accepted.status, "accepted");
  assert.equal(
    accepted.nextState.list.sources.find((source) => source.id === lobe.id)
      ?.enabled,
    true,
  );
});

test("composes read-only summary with existing source review actions for new site, changed address, and unchanged neighbor", () => {
  const fixture = mixedReviewFixture();
  const snapshot = structuredClone(fixture);

  const view = sourceReviewChangeSummaryView(fixture);
  assert.equal(view.title, "Source list changes");

  const summarySection = findSectionByLabel(view.body, "Review summary");
  assert.ok(summarySection, "expected a Review summary section");

  // Summary section must be strictly read-only
  const forbidden = new Set([
    "button",
    "form",
    "input",
    "select",
    "option",
    "a",
  ]);
  for (const tag of collectTags(summarySection)) {
    assert.equal(
      forbidden.has(tag),
      false,
      `summary section must be read-only and not render <${tag}>`,
    );
  }

  const summaryHtml = renderNodes([summarySection]);
  assert.match(
    summaryHtml,
    /Revision 2: 1 new source, 1 changed source, 1 unchanged active source\./,
  );
  assert.match(summaryHtml, /New source waiting for approval:.*New Catalog/);
  assert.match(summaryHtml, /Not active yet\./);
  assert.match(summaryHtml, /Address and connector changed:.*SkillsMP/);
  assert.match(
    summaryHtml,
    /Pending destination is separate from the active destination currently used\./,
  );
  assert.match(
    summaryHtml,
    /Settings already applying while review is pending: Disabled, save results: Not allowed, daily limit: 10 per day\./,
  );
  assert.match(summaryHtml, /Unchanged active sources:.*Neighbor Site/);

  // Action identity matches existing sourceReviewView forms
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

  // Unchanged neighbor has no review form
  assert.equal(
    forms.some((f) => f.fields.sourceId?.[0] === "neighbor"),
    false,
  );

  // Verify exact digests and change kinds
  const waitingChanged = fixture.state.waiting.find((s) => s.id === "skillsmp");
  const waitingNew = fixture.state.waiting.find((s) => s.id === "new-site");
  assert.ok(waitingChanged && waitingNew);

  const acceptChanged = acceptForms.find(
    (f) => f.fields.sourceId?.[0] === "skillsmp",
  );
  const acceptNew = acceptForms.find(
    (f) => f.fields.sourceId?.[0] === "new-site",
  );
  assert.ok(acceptChanged && acceptNew);

  assert.equal(acceptChanged.fields.changeKind?.[0], "address-changed");
  assert.equal(acceptChanged.fields.revision?.[0], "2");
  assert.equal(
    acceptChanged.fields.entryDigest?.[0],
    sourceEntryDigest(waitingChanged),
  );
  assert.equal(acceptNew.fields.changeKind?.[0], "new-source");
  assert.equal(acceptNew.fields.revision?.[0], "2");
  assert.equal(
    acceptNew.fields.entryDigest?.[0],
    sourceEntryDigest(waitingNew),
  );

  assert.deepEqual(fixture, snapshot);
});

test("LobeHub enabled proposals explain that a separate opt-in is required", () => {
  const state = {
    list: { format: 1, revision: 5, sources: [] },
    waiting: [
      makeSource({
        id: "lobehub",
        name: "LobeHub",
        connector: "lobehub",
        baseUrl: "https://market.lobehub.example",
        enabled: true,
        saveResults: false,
      }),
    ],
  };

  const html = renderNodes(
    sourceReviewChangeSummaryView({ state, notices: [] }).body,
  );

  assert.match(
    html,
    /Proposed enabled state<\/dt><dd>Disabled by default \(separate opt-in required\)<\/dd>/,
  );
  assert.match(
    html,
    /Status when accepted<\/dt><dd>Disabled by default \(separate opt-in required\)<\/dd>/,
  );
  assert.match(
    html,
    /Proposed settings: Disabled by default \(separate opt-in required\)/,
  );
  assert.doesNotMatch(html, /Proposed settings: Enabled/);
});

test("replacement proposal updates summary and rejects stale action identity", () => {
  const initial = mixedReviewFixture();
  const initialView = sourceReviewChangeSummaryView(initial);
  const initialForms = extractForms({
    tag: "div",
    attrs: {},
    children: initialView.body,
  });
  const staleAccept = initialForms.find(
    (f) =>
      f.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
      f.fields.sourceId?.[0] === "skillsmp",
  );
  assert.ok(staleAccept);

  // Apply a replacement proposal at revision 3 with an even tighter limit
  const replacement = applySourceUpdate(initial.state, {
    format: 1,
    revision: 3,
    sources: [
      makeSource({
        id: "skillsmp",
        name: "SkillsMP",
        connector: "skills-directory",
        baseUrl: "https://replacement-skillsmp.example",
        enabled: false,
        saveResults: false,
        dailyLimit: 5,
      }),
      makeSource({
        id: "neighbor",
        name: "Neighbor Site",
        connector: "skills.sh",
        baseUrl: "https://neighbor.example",
        enabled: true,
        saveResults: true,
        dailyLimit: undefined,
      }),
      makeSource({
        id: "new-site",
        name: "New Catalog",
        connector: "skills-directory",
        baseUrl: "https://new-catalog.example",
        enabled: true,
        saveResults: false,
        dailyLimit: 25,
      }),
    ],
  });

  const replacementSnapshot = structuredClone(replacement.state);
  const replacementView = sourceReviewChangeSummaryView(replacement);
  const replacementHtml = renderNodes(replacementView.body);

  // Updated destination and tighter active limit reflected in rendered text
  assert.match(replacementHtml, /https:\/\/skillsmp\.example/);
  assert.match(replacementHtml, /https:\/\/replacement-skillsmp\.example/);
  assert.match(replacementHtml, /daily limit: 5 per day/);

  // Stale action identity from revision 2 is rejected without mutating state
  const staleResult = resolveSourceReviewAction(
    staleAccept.fields,
    replacement.state,
  );
  assert.equal(staleResult.status, "rejected");
  assert.equal(staleResult.reason, "revision-changed");
  assert.equal(staleResult.nextState, null);
  assert.deepEqual(replacement.state, replacementSnapshot);

  // Replacement action identity carries new revision and digest and succeeds
  const replacementForms = extractForms({
    tag: "div",
    attrs: {},
    children: replacementView.body,
  });
  const freshAccept = replacementForms.find(
    (f) =>
      f.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
      f.fields.sourceId?.[0] === "skillsmp",
  );
  assert.ok(freshAccept);
  assert.equal(freshAccept.fields.revision?.[0], "3");
  assert.notEqual(
    freshAccept.fields.entryDigest?.[0],
    staleAccept.fields.entryDigest?.[0],
  );

  const accepted = resolveSourceReviewAction(
    freshAccept.fields,
    replacement.state,
  );
  assert.equal(accepted.status, "accepted");
  assert.equal(accepted.sourceId, "skillsmp");
  assert.equal(accepted.revision, 3);
  assert.equal(
    accepted.nextState.list.sources.find((s) => s.id === "skillsmp")?.baseUrl,
    "https://replacement-skillsmp.example",
  );
  assert.equal(
    accepted.nextState.list.sources.find((s) => s.id === "skillsmp")
      ?.dailyLimit,
    5,
  );
  assert.deepEqual(replacement.state, replacementSnapshot);
});

test("cancellation leaves pending review state unchanged", () => {
  const fixture = mixedReviewFixture();
  const snapshot = structuredClone(fixture.state);

  const view = sourceReviewChangeSummaryView(fixture);
  const forms = extractForms({ tag: "div", attrs: {}, children: view.body });
  const cancelForm = forms.find(
    (f) => f.fields.action?.[0] === CANCEL_SOURCE_REVIEW_ACTION,
  );
  assert.ok(cancelForm);
  assert.equal(cancelForm.fields.revision?.[0], "2");
  assert.equal(cancelForm.buttonText, "Cancel review");

  const result = resolveSourceReviewAction(cancelForm.fields, fixture.state);
  assert.equal(result.status, "cancelled");
  assert.equal(result.nextState, null);
  assert.deepEqual(fixture.state, snapshot);
});

test("escapes HTML in summary and renders no forms when nothing is waiting", () => {
  const emptyView = sourceReviewChangeSummaryView({
    state: {
      list: {
        format: 1,
        revision: 1,
        sources: [
          makeSource({
            id: "neighbor",
            name: "Neighbor Site",
            connector: "skills.sh",
            baseUrl: "https://neighbor.example",
            dailyLimit: undefined,
          }),
        ],
      },
      waiting: [],
    },
    notices: [],
  });
  const emptyForms = extractForms({
    tag: "div",
    attrs: {},
    children: emptyView.body,
  });
  assert.equal(emptyForms.length, 0);
  const emptySummaryHtml = renderNodes([
    findSectionByLabel(emptyView.body, "Review summary"),
  ]);
  assert.match(emptySummaryHtml, /No pending source changes to review\./);
  assert.match(emptySummaryHtml, /Neighbor Site/);

  const hostile = `<script>alert("x")</script> & 'y'`;
  const hostileView = sourceReviewChangeSummaryView({
    state: {
      list: {
        format: 1,
        revision: 4,
        sources: [
          makeSource({
            id: `id<1>`,
            name: hostile,
            baseUrl: "https://active.example",
          }),
        ],
      },
      waiting: [
        makeSource({
          id: `id<1>`,
          name: hostile,
          baseUrl: "https://pending.example",
        }),
      ],
    },
    notices: [],
  });

  const page = renderPage(hostileView);
  const update = renderUpdate(hostileView);
  assert.doesNotMatch(page, /<script>alert/);
  assert.doesNotMatch(update.main, /<script>alert/);
  assert.match(
    page,
    /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt; &amp; &#39;y&#39;/,
  );
  assert.match(page, /id&lt;1&gt;/);
});
