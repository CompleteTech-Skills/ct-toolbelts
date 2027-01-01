import test from "node:test";
import assert from "node:assert/strict";
import { parse, resolve } from "node:path";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { openSettingsFile } from "../packages/core/src/settings-file.ts";
import { decideByTrust } from "../packages/core/src/trust-levels.ts";
import {
  checkTrustState,
  emptyTrustState,
  listTrust,
  removeTrust,
} from "../packages/core/src/trust-settings.ts";
import {
  createTrustRemovalScreen,
  TRUST_CANCEL_ACTION,
  TRUST_REMOVE_ACTION,
} from "../packages/picker/src/trust-removal-screen.ts";

const VIRTUAL_SETTINGS_PATH = resolve(
  parse(process.cwd()).root,
  "synthetic",
  "trust-removal-order-independence.json",
);

const GROUPS = [
  ["approval", "Saved approvals", "No saved approvals."],
  ["provider", "Trusted providers", "No trusted providers."],
  ["source", "Trusted sources", "No trusted sources."],
  ["organization", "Marked organizations", "No marked organizations."],
];

const ENTRIES = [
  {
    id: "skill",
    kind: "grant",
    record: {
      grant: {
        valid: true,
        scope: "skill",
        scopeId: "skill:acme-tool",
        setting: "one-time",
        operations: ["load"],
        itemId: "skill:acme-tool",
        approvedVersion: "1.0.0",
      },
      label: "Acme",
      savedAt: "2026-12-01T00:00:00Z",
    },
    matchesRow: (row) =>
      row.group === "approval" &&
      row.scopeId === "skill:acme-tool" &&
      row.version === "1.0.0",
  },
  {
    id: "provider",
    kind: "grant",
    record: {
      grant: {
        valid: true,
        scope: "provider",
        scopeId: "provider:acme",
        setting: "never-ask",
        operations: ["search", "download", "load"],
        observedVersions: [{ itemId: "skill:acme-tool", version: "1.0.0" }],
      },
      label: "Acme",
      savedAt: "2026-12-02T00:00:00Z",
    },
    matchesRow: (row) =>
      row.group === "provider" && row.scopeId === "provider:acme",
  },
  {
    id: "source",
    kind: "grant",
    record: {
      grant: {
        valid: true,
        scope: "source",
        scopeId: "source:acme-index",
        setting: "one-time-plus-updates",
        operations: ["search", "load"],
        itemId: "skill:acme-tool",
        approvedVersion: "1.0.0",
      },
      label: "Acme",
      savedAt: "2026-12-03T00:00:00Z",
    },
    matchesRow: (row) =>
      row.group === "source" && row.scopeId === "source:acme-index",
  },
  {
    id: "sourceAlt",
    kind: "grant",
    record: {
      grant: {
        valid: true,
        scope: "source",
        scopeId: "source:acme-mirror",
        setting: "one-time",
        operations: ["download", "load"],
        itemId: "skill:acme-alt",
        approvedVersion: "1.0.0",
      },
      label: "Acme Mirror",
      savedAt: "2026-12-04T00:00:00Z",
    },
    matchesRow: (row) =>
      row.group === "source" && row.scopeId === "source:acme-mirror",
  },
  {
    id: "orgGrant",
    kind: "grant",
    record: {
      grant: {
        valid: true,
        scope: "organization",
        scopeId: "acme-org",
        setting: "never-ask",
        operations: ["search", "download", "load"],
        itemId: "skill:acme-tool",
        approvedVersion: "1.0.0",
      },
      label: "Acme Org",
      savedAt: "2026-12-05T00:00:00Z",
    },
    matchesRow: (row) =>
      row.group === "organization" &&
      row.scopeId === "acme-org" &&
      row.membership === null,
  },
  {
    id: "orgMembership",
    kind: "organization",
    record: {
      login: "acme-org",
      membership: "confirmed",
    },
    matchesRow: (row) =>
      row.group === "organization" &&
      row.scopeId === "acme-org" &&
      row.membership === "confirmed",
  },
  {
    id: "otherSkill",
    kind: "grant",
    record: {
      grant: {
        valid: true,
        scope: "skill",
        scopeId: "skill:acme-helper",
        setting: "one-time",
        operations: ["load"],
        itemId: "skill:acme-helper",
        approvedVersion: "1.0.0",
      },
      label: "Acme Helper",
      savedAt: "2026-12-06T00:00:00Z",
    },
    matchesRow: (row) =>
      row.group === "approval" &&
      row.scopeId === "skill:acme-helper" &&
      row.version === "1.0.0",
  },
];

const ENTRY_BY_ID = new Map(ENTRIES.map((entry) => [entry.id, entry]));
const ALL_IDS = ENTRIES.map((entry) => entry.id);
const hasObservedVersions = (row) =>
  ENTRIES.some(
    (entry) =>
      entry.kind === "grant" &&
      entry.record.grant.observedVersions !== undefined &&
      entry.matchesRow(row),
  );

function unescapeHtml(value) {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function renderedKeys(html, action = "trust-remove") {
  const forms = [
    ...html.matchAll(
      /<form method="post" action="\/action">([\s\S]*?)<\/form>/g,
    ),
  ];
  return forms
    .filter(([, body]) => body.includes(`name="action" value="${action}"`))
    .flatMap(([, body]) =>
      [
        ...body.matchAll(/<input type="hidden" name="key" value="([^"]*)">/g),
      ].map((match) => unescapeHtml(match[1])),
    );
}

function sectionText(html, heading) {
  const match = html.match(
    new RegExp(`<section aria-label="${heading}">([\\s\\S]*?)<\\/section>`),
  );
  assert.ok(match, `missing section ${heading}`);
  return match[1];
}

function createInMemorySnapshot(initialState) {
  const filesByPath = new Map();
  let updates = 0;
  let reads = 0;
  const files = {
    async read(path) {
      reads += 1;
      return filesByPath.get(path) ?? null;
    },
    async replace(path, text) {
      filesByPath.set(path, text);
    },
    async withLock(_path, action) {
      updates += 1;
      return action();
    },
  };

  function reopen() {
    return openSettingsFile({
      path: VIRTUAL_SETTINGS_PATH,
      files,
      check: checkTrustState,
      empty: emptyTrustState,
    });
  }

  return {
    get updates() {
      return updates;
    },
    get reads() {
      return reads;
    },
    get text() {
      return filesByPath.get(VIRTUAL_SETTINGS_PATH) ?? null;
    },
    reopen,
    async reset(state = initialState) {
      const validated = checkTrustState(state);
      filesByPath.set(
        VIRTUAL_SETTINGS_PATH,
        `${JSON.stringify({ format: 1, value: validated })}\n`,
      );
      updates = 0;
      reads = 0;
      return reopen().read();
    },
  };
}

function fixtureFor(survivingIds) {
  const keep = new Set(survivingIds);
  const grants = [];
  const organizations = [];
  for (const entry of ENTRIES) {
    if (!keep.has(entry.id)) continue;
    if (entry.kind === "grant") grants.push(entry.record);
    else organizations.push(entry.record);
  }
  return checkTrustState({ grants, organizations });
}

function survivorsAfter(removedIds) {
  const removed = new Set(removedIds);
  // Removing the marked organization membership also removes its saved org grant.
  if (removed.has("orgMembership")) removed.add("orgGrant");
  return ALL_IDS.filter((id) => !removed.has(id));
}

function findGrant(state, scope, scopeId) {
  return state.grants.find(
    (entry) => entry.grant.scope === scope && entry.grant.scopeId === scopeId,
  )?.grant;
}

const TRUST_PROBES = [
  {
    name: "acme-load-v1",
    item: {
      itemId: "skill:acme-tool",
      version: "1.0.0",
      operation: "load",
      isNewItem: false,
      scan: "passed",
      source: "source:acme-index",
      publisher: { status: "official", providerId: "provider:acme" },
      commitOnDefaultBranch: true,
    },
  },
  {
    name: "acme-load-v2",
    item: {
      itemId: "skill:acme-tool",
      version: "2.0.0",
      operation: "load",
      isNewItem: false,
      scan: "passed",
      source: "source:acme-index",
      publisher: { status: "official", providerId: "provider:acme" },
      commitOnDefaultBranch: true,
    },
  },
  {
    name: "acme-load-unofficial",
    item: {
      itemId: "skill:acme-tool",
      version: "1.0.0",
      operation: "load",
      isNewItem: false,
      scan: "passed",
      source: "source:acme-index",
      publisher: { status: "unofficial" },
      commitOnDefaultBranch: true,
    },
  },
  {
    name: "acme-load-off-default",
    item: {
      itemId: "skill:acme-tool",
      version: "1.0.0",
      operation: "load",
      isNewItem: false,
      scan: "passed",
      source: "source:acme-index",
      publisher: { status: "official", providerId: "provider:acme" },
      commitOnDefaultBranch: false,
    },
  },
  {
    name: "acme-download-v1",
    item: {
      itemId: "skill:acme-tool",
      version: "1.0.0",
      operation: "download",
      isNewItem: false,
      scan: "passed",
      source: "source:acme-index",
      publisher: { status: "official", providerId: "provider:acme" },
      commitOnDefaultBranch: true,
    },
  },
  {
    name: "acme-alt-load-v1",
    item: {
      itemId: "skill:acme-alt",
      version: "1.0.0",
      operation: "load",
      isNewItem: false,
      scan: "passed",
      source: "source:acme-mirror",
      publisher: { status: "unknown" },
      commitOnDefaultBranch: true,
    },
  },
  {
    name: "acme-helper-load-v1",
    item: {
      itemId: "skill:acme-helper",
      version: "1.0.0",
      operation: "load",
      isNewItem: false,
      scan: "passed",
      source: null,
      publisher: { status: "unknown" },
      commitOnDefaultBranch: true,
    },
  },
  {
    name: "acme-scan-failed",
    item: {
      itemId: "skill:acme-tool",
      version: "1.0.0",
      operation: "load",
      isNewItem: false,
      scan: "failed",
      source: "source:acme-index",
      publisher: { status: "official", providerId: "provider:acme" },
      commitOnDefaultBranch: true,
    },
  },
];

const APPROVAL_PROBES = [
  {
    name: "skill-acme-load",
    scope: "skill",
    scopeId: "skill:acme-tool",
    setting: "one-time",
    operation: "load",
    itemId: "skill:acme-tool",
    currentVersion: "1.0.0",
  },
  {
    name: "provider-acme-load",
    scope: "provider",
    scopeId: "provider:acme",
    setting: "never-ask",
    operation: "load",
    itemId: "skill:acme-tool",
    currentVersion: "1.0.0",
  },
  {
    name: "source-acme-load",
    scope: "source",
    scopeId: "source:acme-index",
    setting: "one-time-plus-updates",
    operation: "load",
    itemId: "skill:acme-tool",
    currentVersion: "1.0.0",
  },
  {
    name: "org-acme-load",
    scope: "organization",
    scopeId: "acme-org",
    setting: "never-ask",
    operation: "load",
    itemId: "skill:acme-tool",
    currentVersion: "1.0.0",
  },
];

function nextLoadDecisions(state) {
  const grants = state.grants.map((entry) => entry.grant);
  const byTrust = Object.fromEntries(
    TRUST_PROBES.map(({ name, item }) => [name, decideByTrust(item, grants)]),
  );
  const byApproval = Object.fromEntries(
    APPROVAL_PROBES.map((probe) => [
      probe.name,
      decideApproval({
        operation: probe.operation,
        scope: probe.scope,
        scopeId: probe.scopeId,
        setting: probe.setting,
        itemId: probe.itemId,
        currentVersion: probe.currentVersion,
        isNewItem: false,
        scan: "passed",
        evidence: findGrant(state, probe.scope, probe.scopeId),
      }),
    ]),
  );
  return { byTrust, byApproval };
}

async function renderHtmlForState(state) {
  const snapshot = createInMemorySnapshot(state);
  await snapshot.reset(state);
  return createTrustRemovalScreen(snapshot.reopen()).page();
}

async function assertMatchesExpectedFixture(actualState, expectedState, label) {
  // listTrust collapses duplicate keys, so compare the saved records directly.
  assert.deepEqual(
    actualState,
    expectedState,
    `${label}: saved records differ`,
  );

  const actualRows = listTrust(actualState);
  const expectedRows = listTrust(expectedState);
  assert.deepEqual(actualRows, expectedRows, `${label}: surviving rows differ`);

  const actualHtml = await renderHtmlForState(actualState);
  const expectedHtml = await renderHtmlForState(expectedState);
  assert.equal(actualHtml, expectedHtml, `${label}: rendered HTML differs`);
  assert.deepEqual(
    renderedKeys(actualHtml),
    expectedRows.map((row) => row.key),
    `${label}: rendered keys differ`,
  );
  assert.deepEqual(
    renderedKeys(actualHtml, "trust-inspect"),
    expectedRows.filter(hasObservedVersions).map((row) => row.key),
    `${label}: rendered inspection keys differ`,
  );

  for (const [group, heading, emptyText] of GROUPS) {
    const section = sectionText(actualHtml, heading);
    const groupRows = expectedRows.filter((row) => row.group === group);
    if (groupRows.length === 0) {
      assert.ok(
        section.includes(emptyText),
        `${label}: expected empty message for ${group}`,
      );
    } else {
      assert.equal(
        (section.match(/name="action" value="trust-remove"/g) ?? []).length,
        groupRows.length,
        `${label}: wrong row count in ${group}`,
      );
    }
  }

  assert.deepEqual(
    nextLoadDecisions(actualState),
    nextLoadDecisions(expectedState),
    `${label}: next-load decisions differ`,
  );
}

async function reopenAndRemove(snapshot, entryId) {
  const entry = ENTRY_BY_ID.get(entryId);
  assert.ok(entry, `unknown entry ${entryId}`);

  // Reopen the in-memory settings snapshot before listing and selecting the row.
  const store = snapshot.reopen();
  const screen = createTrustRemovalScreen(store);
  const pageHtml = await screen.page();
  const currentRows = listTrust(await store.read());
  assert.deepEqual(
    renderedKeys(pageHtml),
    currentRows.map((row) => row.key),
    `rendered keys drifted before removing ${entryId}`,
  );
  assert.deepEqual(
    renderedKeys(pageHtml, "trust-inspect"),
    currentRows.filter(hasObservedVersions).map((row) => row.key),
    `rendered inspection keys drifted before removing ${entryId}`,
  );

  const target = currentRows.find(entry.matchesRow);
  assert.ok(target, `entry ${entryId} not present in currently listed rows`);

  const result = await screen.actions[TRUST_REMOVE_ACTION]({
    key: [target.key],
  });
  assert.match(result.announcement ?? "", /Removed/);

  const reopenedState = await snapshot.reopen().read();
  assert.ok(
    !listTrust(reopenedState).some((row) => row.key === target.key),
    `removed key for ${entryId} still listed after reopening`,
  );
  assert.deepEqual(
    renderedKeys(result.main),
    listTrust(reopenedState).map((row) => row.key),
  );
  return reopenedState;
}

test("every removal prefix matches a fixture of just its expected survivors across three orders", async () => {
  const orders = [
    {
      name: "provider-first",
      steps: ["provider", "skill", "source", "orgGrant", "orgMembership"],
    },
    {
      name: "provider-middle",
      steps: ["source", "orgGrant", "provider", "skill", "orgMembership"],
    },
    {
      name: "membership-cascades-org-grant",
      steps: ["orgMembership", "skill", "source", "provider"],
    },
  ];

  const finalStates = [];

  for (const order of orders) {
    const snapshot = createInMemorySnapshot(fixtureFor(ALL_IDS));
    const initial = await snapshot.reset(fixtureFor(ALL_IDS));
    await assertMatchesExpectedFixture(
      initial,
      fixtureFor(ALL_IDS),
      `${order.name} prefix 0`,
    );

    const removed = [];
    let latestState = initial;
    for (const [index, entryId] of order.steps.entries()) {
      removed.push(entryId);
      latestState = await reopenAndRemove(snapshot, entryId);
      const expected = fixtureFor(survivorsAfter(removed));
      await assertMatchesExpectedFixture(
        latestState,
        expected,
        `${order.name} prefix ${index + 1} (after ${entryId})`,
      );
    }

    finalStates.push({ name: order.name, state: latestState });
  }

  const expectedFinal = fixtureFor(["sourceAlt", "otherSkill"]);
  for (const { name, state } of finalStates) {
    await assertMatchesExpectedFixture(state, expectedFinal, `${name} final`);
    const html = await renderHtmlForState(state);
    assert.ok(
      sectionText(html, "Trusted providers").includes("No trusted providers."),
    );
    assert.ok(
      sectionText(html, "Marked organizations").includes(
        "No marked organizations.",
      ),
    );
  }
});

test("two orders reaching the same remaining set have the same effect when provider group disappears", async () => {
  const snapshotA = createInMemorySnapshot(fixtureFor(ALL_IDS));
  await snapshotA.reset(fixtureFor(ALL_IDS));
  const afterA1 = await reopenAndRemove(snapshotA, "provider");
  await assertMatchesExpectedFixture(
    afterA1,
    fixtureFor(survivorsAfter(["provider"])),
    "order A after provider removal",
  );

  const snapshotB = createInMemorySnapshot(fixtureFor(ALL_IDS));
  await snapshotB.reset(fixtureFor(ALL_IDS));
  const afterB1 = await reopenAndRemove(snapshotB, "skill");
  await assertMatchesExpectedFixture(
    afterB1,
    fixtureFor(survivorsAfter(["skill"])),
    "order B after skill removal",
  );

  // Intermediate prefixes differ while removing in opposite order.
  assert.notDeepEqual(listTrust(afterA1), listTrust(afterB1));
  assert.notDeepEqual(nextLoadDecisions(afterA1), nextLoadDecisions(afterB1));

  // Complete both orders to reach the same remaining set with no provider rows left.
  const afterA2 = await reopenAndRemove(snapshotA, "skill");
  const afterB2 = await reopenAndRemove(snapshotB, "provider");
  const expected = fixtureFor(survivorsAfter(["provider", "skill"]));

  await assertMatchesExpectedFixture(afterA2, expected, "order A converged");
  await assertMatchesExpectedFixture(afterB2, expected, "order B converged");
  assert.deepEqual(listTrust(afterA2), listTrust(afterB2));
  assert.deepEqual(nextLoadDecisions(afterA2), nextLoadDecisions(afterB2));
  assert.equal(
    await renderHtmlForState(afterA2),
    await renderHtmlForState(afterB2),
  );
  assert.ok(
    sectionText(
      await renderHtmlForState(afterA2),
      "Trusted providers",
    ).includes("No trusted providers."),
  );
});

test("cancellation midway leaves snapshot, surviving records, and next-load decisions unchanged before continuing", async () => {
  const snapshot = createInMemorySnapshot(fixtureFor(ALL_IDS));
  await snapshot.reset(fixtureFor(ALL_IDS));

  const afterProvider = await reopenAndRemove(snapshot, "provider");
  await assertMatchesExpectedFixture(
    afterProvider,
    fixtureFor(survivorsAfter(["provider"])),
    "after provider removal before cancel",
  );
  const beforeCancel = await reopenAndRemove(snapshot, "skill");
  const expectedAtCancel = fixtureFor(survivorsAfter(["provider", "skill"]));
  await assertMatchesExpectedFixture(
    beforeCancel,
    expectedAtCancel,
    "before cancel",
  );

  const updatesBeforeCancel = snapshot.updates;
  const textBeforeCancel = snapshot.text;
  const screenAtCancel = createTrustRemovalScreen(snapshot.reopen());
  const cancelled = await screenAtCancel.actions[TRUST_CANCEL_ACTION]({});
  assert.equal(cancelled.announcement, "No changes made.");
  assert.equal(cancelled.main, "No changes made.");
  assert.equal(snapshot.updates, updatesBeforeCancel);
  assert.equal(snapshot.text, textBeforeCancel);

  const afterCancel = await snapshot.reopen().read();
  await assertMatchesExpectedFixture(
    afterCancel,
    expectedAtCancel,
    "after cancel",
  );

  // Resume removals after cancelling and verify each subsequent prefix.
  const afterSource = await reopenAndRemove(snapshot, "source");
  await assertMatchesExpectedFixture(
    afterSource,
    fixtureFor(survivorsAfter(["provider", "skill", "source"])),
    "after resumed source removal",
  );
  const afterOrgMembership = await reopenAndRemove(snapshot, "orgMembership");
  await assertMatchesExpectedFixture(
    afterOrgMembership,
    fixtureFor(["sourceAlt", "otherSkill"]),
    "after resumed org membership removal",
  );
});

test("agent refusal and malformed removal requests leave snapshot and next-load decisions intact", async () => {
  const initial = fixtureFor(ALL_IDS);
  const rows = listTrust(initial);

  for (const row of rows) {
    const refused = removeTrust(initial, row.key, "agent");
    assert.equal(refused.status, "refused");
    assert.equal(refused.state, initial);
  }

  const snapshot = createInMemorySnapshot(initial);
  await snapshot.reset(initial);
  const textBefore = snapshot.text;
  const updatesBefore = snapshot.updates;
  const screen = createTrustRemovalScreen(snapshot.reopen());

  const missing = await screen.actions[TRUST_REMOVE_ACTION]({});
  assert.match(missing.main, /Choose one saved entry/);
  const ambiguous = await screen.actions[TRUST_REMOVE_ACTION]({
    key: [rows[0].key, rows[1].key],
  });
  assert.match(ambiguous.main, /Choose one saved entry/);

  assert.equal(snapshot.updates, updatesBefore);
  assert.equal(snapshot.text, textBefore);
  await assertMatchesExpectedFixture(
    await snapshot.reopen().read(),
    initial,
    "after refused and malformed requests",
  );
});
