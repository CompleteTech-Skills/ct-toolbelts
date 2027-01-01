import assert from "node:assert/strict";
import test from "node:test";
import {
  BUILT_IN_SOURCES,
  loadSources,
} from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  sourceChangeView,
  sourceReviewChangeSummaryView,
  summarizeSourceChanges,
} from "../packages/picker/src/source-change-view.ts";
import {
  ACCEPT_SOURCE_ACTION,
  LEAVE_SOURCE_PENDING_ACTION,
  resolveSourceReviewAction,
  sourceEntryDigest,
} from "../packages/picker/src/source-review-actions.ts";
import { sourceReviewNameCollisionsView } from "../packages/picker/src/source-review-name-collisions.ts";
import { createSourceUpdateReviewPage } from "../packages/picker/src/source-update-review-page.ts";

function createMemoryStore(initial) {
  let saved = initial;
  const writes = [];
  return {
    readSaved: async () => saved,
    save: async (text) => {
      saved = text;
      writes.push(text);
    },
    current: () => saved,
    writes: () => writes,
  };
}

function shippedSourcesWithRemoteLobehub() {
  return structuredClone(BUILT_IN_SOURCES.sources).map((source) =>
    source.connector === "lobehub" ? { ...source, enabled: true } : source,
  );
}

function permute(items, order) {
  assert.equal(order.length, items.length);
  return order.map((index) => structuredClone(items[index]));
}

function indexById(entries) {
  return new Map(entries.map((entry) => [entry.id, entry]));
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

function assertEffectiveSettingsMatch(actual, expectedById, optIns) {
  const actualById = indexById(actual);
  assert.equal(actualById.size, expectedById.size);
  for (const [id, expected] of expectedById) {
    const entry = actualById.get(id);
    assert.ok(entry, `missing source identity ${id}`);
    assert.equal(entry.id, expected.id);
    assert.equal(entry.connector, expected.connector);
    assert.equal(entry.baseUrl, expected.baseUrl);
    assert.equal(entry.saveResults, expected.saveResults);
    assert.equal(entry.dailyLimit, expected.dailyLimit);
    const expectedEnabled =
      expected.connector === "lobehub"
        ? expected.enabled && optIns.has(id)
        : expected.enabled;
    assert.equal(entry.enabled, expectedEnabled);
  }
}

test("reordering the shipped list produces no new sources or pending review items", async () => {
  const store = createMemoryStore(undefined);
  const optIns = new Set();
  const baseEntries = shippedSourcesWithRemoteLobehub();
  const expectedById = indexById(baseEntries);

  const initial = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
    lobehubOptIns: optIns,
  });
  assert.equal(initial.state.list.revision, 1);
  assert.equal(initial.state.waiting.length, 0);
  assertEffectiveSettingsMatch(
    initial.state.list.sources,
    expectedById,
    optIns,
  );

  // Replay a valid permutation of the shipped list at revision 2.
  const reorderedList = {
    format: 1,
    revision: 2,
    sources: permute(baseEntries, [4, 2, 0, 3, 1]),
  };

  const replayed = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
    fetchText: async () => JSON.stringify(reorderedList),
    lobehubOptIns: optIns,
  });

  assert.equal(replayed.state.list.revision, 2);
  assert.deepEqual(replayed.notices, []);
  assert.deepEqual(replayed.state.waiting, []);
  assertEffectiveSettingsMatch(
    replayed.state.list.sources,
    expectedById,
    optIns,
  );
  assert.equal(replayed.state.lobehubAvailability?.lobehub, true);

  const summary = summarizeSourceChanges(replayed.state);
  assert.equal(summary.revision, 2);
  assert.deepEqual(summary.newSources, []);
  assert.deepEqual(summary.changedSources, []);
  assert.deepEqual(
    new Set(summary.unchangedSources.map((entry) => entry.id)),
    new Set(expectedById.keys()),
  );

  const changeHtml = renderNodes(sourceChangeView(replayed).body);
  assert.match(changeHtml, /No source changes or pending updates\./);

  const reviewView = sourceReviewChangeSummaryView(replayed);
  const summaryHtml = renderNodes([
    findSectionByLabel(reviewView.body, "Review summary"),
  ]);
  assert.match(summaryHtml, /No pending source changes to review\./);
  assert.equal(
    extractForms({ tag: "div", attrs: {}, children: reviewView.body }).length,
    0,
  );

  const collisionHtml = renderNodes(
    sourceReviewNameCollisionsView(replayed).body,
  );
  assert.doesNotMatch(collisionHtml, /Ambiguous source names/);
});

test("reordering with a genuine addition, damaged revision fallback, and reordered retry preserves identities and settings", async () => {
  const store = createMemoryStore(undefined);
  const optIns = new Set(["lobehub"]);
  const baseEntries = shippedSourcesWithRemoteLobehub();
  const expectedById = indexById(baseEntries);

  const addedSource = {
    id: "skills-directory-mirror",
    name: "Skills Directory Mirror",
    connector: "skills-directory",
    baseUrl: "https://mirror.skillsdirectory.example",
    enabled: true,
    saveResults: false,
    dailyLimit: 20,
  };

  // Start offline with shipped list and explicit LobeHub opt-in.
  const initial = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
    lobehubOptIns: optIns,
  });
  assert.equal(initial.state.list.revision, 1);
  assertEffectiveSettingsMatch(
    initial.state.list.sources,
    expectedById,
    optIns,
  );

  // Step 1: reorder combined with a genuine addition using a supported connector type.
  const rev2List = {
    format: 1,
    revision: 2,
    sources: [...permute(baseEntries, [3, 4, 1, 2, 0]), addedSource],
  };

  const withAddition = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
    fetchText: async () => JSON.stringify(rev2List),
    lobehubOptIns: optIns,
  });

  assert.equal(withAddition.state.list.revision, 2);
  assert.equal(withAddition.notices.length, 1);
  assert.equal(withAddition.notices[0].kind, "new-source");
  assert.equal(withAddition.notices[0].id, addedSource.id);
  assert.deepEqual(
    withAddition.state.waiting.map((entry) => entry.id),
    [addedSource.id],
  );
  assertEffectiveSettingsMatch(
    withAddition.state.list.sources,
    expectedById,
    optIns,
  );

  const summaryRev2 = summarizeSourceChanges(withAddition.state);
  assert.equal(summaryRev2.revision, 2);
  assert.deepEqual(
    summaryRev2.newSources.map((entry) => entry.id),
    [addedSource.id],
  );
  assert.deepEqual(summaryRev2.changedSources, []);
  assert.deepEqual(
    new Set(summaryRev2.unchangedSources.map((entry) => entry.id)),
    new Set(expectedById.keys()),
  );

  const reviewRev2 = sourceReviewChangeSummaryView({
    ...withAddition,
    optIns,
  });
  const summaryRev2Html = renderNodes([
    findSectionByLabel(reviewRev2.body, "Review summary"),
  ]);
  assert.match(
    summaryRev2Html,
    /Revision 2: 1 new source, 0 changed sources, 5 unchanged active sources\./,
  );
  assert.match(
    summaryRev2Html,
    /New source waiting for approval:.*Skills Directory Mirror/,
  );

  const formsRev2 = extractForms({
    tag: "div",
    attrs: {},
    children: reviewRev2.body,
  });
  const acceptFormsRev2 = formsRev2.filter(
    (form) => form.fields.action?.[0] === ACCEPT_SOURCE_ACTION,
  );
  const leaveFormsRev2 = formsRev2.filter(
    (form) => form.fields.action?.[0] === LEAVE_SOURCE_PENDING_ACTION,
  );
  assert.equal(acceptFormsRev2.length, 1);
  assert.equal(leaveFormsRev2.length, 1);
  assert.equal(acceptFormsRev2[0].fields.sourceId?.[0], addedSource.id);
  assert.equal(acceptFormsRev2[0].fields.changeKind?.[0], "new-source");

  // Step 2: damaged revisions fall back to the last good rev 2 list and settings.
  const damagedPayloads = [
    "{not valid json",
    JSON.stringify({
      format: 1,
      revision: 3,
      sources: [
        ...baseEntries,
        { ...addedSource, connector: "unsupported-connector" },
      ],
    }),
    JSON.stringify({
      format: 1,
      revision: 3,
      sources: [...baseEntries, baseEntries[0]],
    }),
  ];

  for (const payload of damagedPayloads) {
    const writesBefore = store.writes().length;
    const failed = await loadSources({
      readSaved: store.readSaved,
      save: store.save,
      fetchText: async () => payload,
      lobehubOptIns: optIns,
    });

    assert.equal(failed.state.list.revision, 2);
    assert.equal(failed.notices.length, 1);
    assert.equal(failed.notices[0].kind, "update-failed");
    assert.deepEqual(
      failed.state.waiting.map((entry) => entry.id),
      [addedSource.id],
    );
    assertEffectiveSettingsMatch(
      failed.state.list.sources,
      expectedById,
      optIns,
    );
    assert.equal(store.writes().length, writesBefore);

    const failedChangeHtml = renderNodes(
      sourceChangeView({ ...failed, optIns }).body,
    );
    assert.match(failedChangeHtml, /Update failed/);
    assert.match(failedChangeHtml, /Skills Directory Mirror/);
  }

  // Step 3: reordered retry at revision 3 with the same genuine addition.
  const rev3List = {
    format: 1,
    revision: 3,
    sources: [addedSource, ...permute(baseEntries, [2, 0, 4, 1, 3])],
  };

  const retried = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
    fetchText: async () => JSON.stringify(rev3List),
    lobehubOptIns: optIns,
  });

  assert.equal(retried.state.list.revision, 3);
  assert.deepEqual(retried.notices, []);
  assert.deepEqual(
    retried.state.waiting.map((entry) => entry.id),
    [addedSource.id],
  );
  assertEffectiveSettingsMatch(
    retried.state.list.sources,
    expectedById,
    optIns,
  );

  // Confirm review action binds only to the added source and activates it alongside existing ones.
  const reviewRev3 = sourceReviewChangeSummaryView({
    ...retried,
    optIns,
  });
  const acceptForm = extractForms({
    tag: "div",
    attrs: {},
    children: reviewRev3.body,
  }).find((form) => form.fields.action?.[0] === ACCEPT_SOURCE_ACTION);
  assert.ok(acceptForm);
  assert.equal(acceptForm.fields.sourceId?.[0], addedSource.id);
  assert.equal(acceptForm.fields.revision?.[0], "3");
  assert.equal(
    acceptForm.fields.entryDigest?.[0],
    sourceEntryDigest(addedSource),
  );

  const accepted = resolveSourceReviewAction(acceptForm.fields, retried.state, {
    optIns,
  });
  assert.equal(accepted.status, "accepted");
  const expectedAfterAccept = indexById([...baseEntries, addedSource]);
  assertEffectiveSettingsMatch(
    accepted.nextState.list.sources,
    expectedAfterAccept,
    optIns,
  );
  assert.deepEqual(accepted.nextState.waiting, []);
});

test("review summaries match effective list by source identity when display names look similar", async () => {
  const store = createMemoryStore(undefined);
  const optIns = new Set();
  const baseEntries = shippedSourcesWithRemoteLobehub();

  await loadSources({
    readSaved: store.readSaved,
    save: store.save,
    lobehubOptIns: optIns,
  });

  // Give existing sources near-identical display names while keeping their IDs,
  // reorder them, and add one genuinely new source with the same display name.
  const renamedExisting = baseEntries.map((entry) => {
    if (entry.id === "skills-directory") {
      return { ...entry, name: "Skills Directory" };
    }
    if (entry.id === "skillsmp") {
      return { ...entry, name: "Skills Directory" };
    }
    if (entry.id === "skills.sh") {
      return { ...entry, name: "Skills Directory " };
    }
    return entry;
  });

  const lookalikeAddition = {
    id: "skills-directory-alt",
    name: "Skills Directory",
    connector: "skills-directory",
    baseUrl: "https://alt.skillsdirectory.example",
    enabled: true,
    saveResults: false,
    dailyLimit: 15,
  };

  const rev2List = {
    format: 1,
    revision: 2,
    sources: [lookalikeAddition, ...permute(renamedExisting, [4, 1, 3, 0, 2])],
  };

  const loaded = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
    fetchText: async () => JSON.stringify(rev2List),
    lobehubOptIns: optIns,
  });

  assert.equal(loaded.state.list.revision, 2);
  assert.equal(loaded.notices.length, 1);
  assert.equal(loaded.notices[0].kind, "new-source");
  assert.equal(loaded.notices[0].id, lookalikeAddition.id);

  // Compare summary entries against the effective list strictly by source ID.
  const effectiveIds = new Set(
    loaded.state.list.sources.map((entry) => entry.id),
  );
  const summary = summarizeSourceChanges(loaded.state);
  assert.deepEqual(
    summary.newSources.map((entry) => entry.id),
    [lookalikeAddition.id],
  );
  assert.equal(effectiveIds.has(lookalikeAddition.id), false);
  assert.deepEqual(summary.changedSources, []);
  assert.deepEqual(
    new Set(summary.unchangedSources.map((entry) => entry.id)),
    effectiveIds,
  );
  assertEffectiveSettingsMatch(
    loaded.state.list.sources,
    indexById(renamedExisting),
    optIns,
  );

  // Name collisions view keeps distinct source IDs visible and separates active vs proposed.
  const collisionView = sourceReviewNameCollisionsView(loaded);
  const collisionHtml = renderNodes(collisionView.body);
  assert.match(collisionHtml, /Ambiguous source names/);
  assert.match(
    collisionHtml,
    /Current source \(<code>skills-directory<\/code>\)/,
  );
  assert.match(collisionHtml, /Current source \(<code>skillsmp<\/code>\)/);
  assert.match(
    collisionHtml,
    /Proposed source \(<code>skills-directory-alt<\/code>\)/,
  );

  // Review summary forms bind strictly to the new source ID even with duplicate display names.
  const summaryView = sourceReviewChangeSummaryView(loaded);
  const forms = extractForms({
    tag: "div",
    attrs: {},
    children: summaryView.body,
  });
  const acceptForms = forms.filter(
    (form) => form.fields.action?.[0] === ACCEPT_SOURCE_ACTION,
  );
  assert.equal(acceptForms.length, 1);
  assert.equal(acceptForms[0].fields.sourceId?.[0], lookalikeAddition.id);
  assert.equal(
    acceptForms[0].fields.entryDigest?.[0],
    sourceEntryDigest(lookalikeAddition),
  );

  // Replay another permutation of revision 3 with the same lookalike names: no new notices.
  const rev3List = {
    format: 1,
    revision: 3,
    sources: [...permute(renamedExisting, [2, 4, 0, 3, 1]), lookalikeAddition],
  };
  const replayed = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
    fetchText: async () => JSON.stringify(rev3List),
    lobehubOptIns: optIns,
  });
  assert.equal(replayed.state.list.revision, 3);
  assert.deepEqual(replayed.notices, []);
  assert.deepEqual(
    replayed.state.waiting.map((entry) => entry.id),
    [lookalikeAddition.id],
  );
});

test("review page keeps last good snapshot and pending notice when a damaged revision arrives", async () => {
  const store = createMemoryStore(undefined);
  const baseEntries = shippedSourcesWithRemoteLobehub();
  const initial = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
  });

  const addedSource = {
    id: "skills-directory-check",
    name: "Skills Directory Check",
    connector: "skills-directory",
    baseUrl: "https://check.skillsdirectory.example",
    enabled: true,
    saveResults: false,
    dailyLimit: 12,
  };

  const rev2 = await loadSources({
    readSaved: store.readSaved,
    save: store.save,
    fetchText: async () =>
      JSON.stringify({
        format: 1,
        revision: 2,
        sources: [...permute(baseEntries, [1, 3, 4, 0, 2]), addedSource],
      }),
  });

  const activeSnapshot = structuredClone({
    state: initial.state,
    notices: [],
  });
  const proposedSnapshot = structuredClone({
    state: rev2.state,
    notices: rev2.notices,
  });
  const activeCopy = structuredClone(activeSnapshot);
  const proposedCopy = structuredClone(proposedSnapshot);

  const page = createSourceUpdateReviewPage({
    activeSnapshot,
    proposedSnapshot,
  });
  const opened = page.open();
  assert.equal(opened.revision, 2);
  assert.equal(opened.outstandingCount, 1);
  assert.equal(opened.fallbackActive, false);

  const fallback = page.proposeSnapshot({
    state: {
      list: { format: 1, revision: 3, sources: "damaged" },
      waiting: [],
    },
    notices: [],
  });
  assert.equal(fallback.status, "fallback");
  assert.equal(fallback.fallbackActive, true);
  assert.equal(fallback.revision, 2);
  assert.equal(fallback.outstandingCount, 1);
  assert.ok(
    fallback.preservedNotices.some(
      (notice) => notice.kind === "new-source" && notice.id === addedSource.id,
    ),
  );
  assert.ok(
    fallback.preservedNotices.some((notice) => notice.kind === "update-failed"),
  );
  assert.deepEqual(page.intentions(), []);
  assert.deepEqual(activeSnapshot, activeCopy);
  assert.deepEqual(proposedSnapshot, proposedCopy);
});

test("replaying an older or equal reordered revision is ignored without side effects", async () => {
  const store = createMemoryStore(undefined);
  const baseEntries = shippedSourcesWithRemoteLobehub();
  const expectedById = indexById(baseEntries);
  const optIns = new Set();

  await loadSources({
    readSaved: store.readSaved,
    save: store.save,
    fetchText: async () =>
      JSON.stringify({
        format: 1,
        revision: 3,
        sources: permute(baseEntries, [4, 3, 2, 1, 0]),
      }),
    lobehubOptIns: optIns,
  });

  const writesBefore = store.writes().length;
  for (const revision of [3, 2, 1]) {
    const result = await loadSources({
      readSaved: store.readSaved,
      save: store.save,
      fetchText: async () =>
        JSON.stringify({
          format: 1,
          revision,
          sources: permute(baseEntries, [2, 4, 1, 3, 0]),
        }),
      lobehubOptIns: optIns,
    });
    assert.equal(result.state.list.revision, 3);
    assert.deepEqual(result.notices, []);
    assert.deepEqual(result.state.waiting, []);
    assertEffectiveSettingsMatch(
      result.state.list.sources,
      expectedById,
      optIns,
    );
  }
  assert.equal(store.writes().length, writesBefore);
});
