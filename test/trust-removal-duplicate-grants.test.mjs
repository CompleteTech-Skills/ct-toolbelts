import test from "node:test";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { decideByTrust } from "../packages/core/src/trust-levels.ts";
import { openSettingsFile } from "../packages/core/src/settings-file.ts";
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

const SETTINGS_PATH = "/synthetic/settings/trust-settings.json";

function unescapeHtml(value) {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function extractHiddenKeys(html) {
  return [
    ...html.matchAll(/<input type="hidden" name="key" value="([^"]*)">/g),
  ].map((match) => unescapeHtml(match[1]));
}

function extractRemoveButtonCount(html) {
  return (html.match(/name="action" value="trust-remove"/g) ?? []).length;
}

function createMemorySettingsFiles() {
  const files = new Map();
  let lock = Promise.resolve();
  let writeCount = 0;

  function readRaw(path) {
    return files.get(resolve(path)) ?? null;
  }

  function writeRaw(path, text) {
    files.set(resolve(path), text);
  }

  return {
    get writeCount() {
      return writeCount;
    },
    readRaw,
    writeRaw,
    files: {
      async read(path) {
        return readRaw(path);
      },
      async replace(path, text) {
        writeCount += 1;
        writeRaw(path, text);
      },
      async withLock(_path, action) {
        const previous = lock;
        let release;
        lock = new Promise((resolve) => {
          release = resolve;
        });
        await previous;
        try {
          return await action();
        } finally {
          release();
        }
      },
    },
  };
}

function createMemoryStoreHarness(initial) {
  const memory = createMemorySettingsFiles();
  const open = () =>
    openSettingsFile({
      path: SETTINGS_PATH,
      files: memory.files,
      check: checkTrustState,
      empty: emptyTrustState,
    });
  return { memory, open, initial };
}

function approvalItem(operation) {
  return {
    itemId: "skill:alpha",
    version: "1.0.0",
    operation,
    isNewItem: false,
    scan: "passed",
    source: "source:synthetic",
    publisher: { status: "official", providerId: "provider:synthetic" },
    commitOnDefaultBranch: true,
  };
}

function savedGrant(grant, label, savedAt) {
  return { grant, label, savedAt };
}

test("raw settings and the trust store share one file across equivalent paths", async () => {
  const { memory, open } = createMemoryStoreHarness(emptyTrustState);
  const alias = "/synthetic/settings/./trust-settings.json";
  await open().update(() => emptyTrustState);

  const raw = memory.readRaw(alias);
  assert.notEqual(raw, null);
  const envelope = JSON.parse(raw);
  envelope.value.organizations.push({
    login: "test-org",
    membership: "confirmed",
  });
  memory.writeRaw(alias, JSON.stringify(envelope));
  assert.deepEqual(await open().read(), envelope.value);
});

test("equivalent duplicate grants collapse to one row and are removed together across cancel and reorder", async () => {
  const broadFirst = {
    valid: true,
    scope: "skill",
    scopeId: "skill:alpha",
    setting: "one-time",
    operations: ["download", "load"],
    itemId: "skill:alpha",
    approvedVersion: "1.0.0",
  };
  const broadReversed = {
    valid: true,
    scope: "skill",
    scopeId: "skill:alpha",
    setting: "one-time",
    operations: ["load", "download"],
    itemId: "skill:alpha",
    approvedVersion: "1.0.0",
  };
  const narrowDownloadOnly = {
    valid: true,
    scope: "skill",
    scopeId: "skill:alpha",
    setting: "one-time",
    operations: ["download"],
    itemId: "skill:alpha",
    approvedVersion: "1.0.0",
  };

  const unrelatedOrganizations = [
    { login: "unrelated-org", membership: "confirmed" },
    { login: "second-org", membership: "unchecked" },
  ];

  const initial = {
    grants: [
      savedGrant(broadFirst, "Alpha approval (early)", "2026-12-01T09:00:00Z"),
      savedGrant(
        narrowDownloadOnly,
        "Alpha download only",
        "2026-12-02T10:00:00Z",
      ),
      savedGrant(
        broadReversed,
        "Alpha approval (late)",
        "2026-12-03T11:30:00Z",
      ),
    ],
    organizations: unrelatedOrganizations,
  };

  const { memory, open } = createMemoryStoreHarness(initial);
  const store = open();
  await store.update(() => checkTrustState(initial));

  // Verify all 3 storage records exist in the serialized settings file.
  const rawBefore = JSON.parse(memory.readRaw(SETTINGS_PATH));
  assert.equal(rawBefore.format, 1);
  assert.equal(rawBefore.value.grants.length, 3);
  assert.equal(rawBefore.value.organizations.length, 2);

  // Open the removal screen: equivalent records collapse to 1 row, narrower grant is a 2nd row,
  // plus 2 unrelated organization rows = 4 selectable rows total.
  const screen = createTrustRemovalScreen(store);
  const initialHtml = await screen.page();
  assert.equal(extractRemoveButtonCount(initialHtml), 4);

  const initialRows = listTrust(await store.read());
  assert.equal(initialRows.length, 4);

  const approvalRows = initialRows.filter((row) => row.group === "approval");
  assert.equal(approvalRows.length, 2);
  const broadRow = approvalRows.find(
    (row) =>
      JSON.stringify(JSON.parse(row.key)[6]) ===
      JSON.stringify(["download", "load"]),
  );
  const narrowRow = approvalRows.find(
    (row) =>
      JSON.stringify(JSON.parse(row.key)[6]) === JSON.stringify(["download"]),
  );
  assert.ok(broadRow, "expected collapsed row for download+load");
  assert.ok(narrowRow, "expected separate row for download-only grant");
  assert.notEqual(broadRow.key, narrowRow.key);
  assert.equal(broadRow.savedAt, "2026-12-01T09:00:00Z");

  // Both rows appear as selectable hidden keys in the rendered HTML.
  const renderedKeys = extractHiddenKeys(initialHtml);
  assert.deepEqual(
    renderedKeys,
    initialRows.map((row) => row.key),
  );

  // Pure decisions before removal: both operations are allowed.
  const grantsBefore = (await open().read()).grants.map((entry) => entry.grant);
  assert.equal(
    decideByTrust(approvalItem("download"), grantsBefore)?.outcome,
    "allowed",
  );
  assert.equal(
    decideByTrust(approvalItem("load"), grantsBefore)?.outcome,
    "allowed",
  );

  // Cancel once: file contents and write count stay unchanged.
  const writesBeforeCancel = memory.writeCount;
  const textBeforeCancel = memory.readRaw(SETTINGS_PATH);
  const cancelResult = await screen.actions[TRUST_CANCEL_ACTION]({});
  assert.equal(cancelResult.announcement, "No changes made.");
  assert.equal(memory.writeCount, writesBeforeCancel);
  assert.equal(memory.readRaw(SETTINGS_PATH), textBeforeCancel);

  // Reorder the underlying memory settings file so the reversed duplicate comes first.
  const parsed = JSON.parse(memory.readRaw(SETTINGS_PATH));
  parsed.value.grants = [
    parsed.value.grants[2],
    parsed.value.grants[1],
    parsed.value.grants[0],
  ];
  parsed.value.organizations = [
    parsed.value.organizations[1],
    parsed.value.organizations[0],
  ];
  memory.writeRaw(SETTINGS_PATH, `${JSON.stringify(parsed)}\n`);

  // Reopen the screen and verify the collapsed key is unchanged while the representative saved date updates.
  const reopenedBeforeRemove = open();
  const reopenedRowsBeforeRemove = listTrust(await reopenedBeforeRemove.read());
  assert.equal(reopenedRowsBeforeRemove.length, 4);
  const reorderedBroadRow = reopenedRowsBeforeRemove.find(
    (row) => row.key === broadRow.key,
  );
  assert.ok(
    reorderedBroadRow,
    "collapsed key must remain stable after reorder",
  );
  assert.equal(reorderedBroadRow.savedAt, "2026-12-03T11:30:00Z");

  // Agent actor is refused with no side effects.
  const refused = removeTrust(
    await reopenedBeforeRemove.read(),
    broadRow.key,
    "agent",
  );
  assert.equal(refused.status, "refused");
  assert.equal(refused.state.grants.length, 3);

  // Remove the collapsed row via the user-only removal screen.
  const removeScreen = createTrustRemovalScreen(reopenedBeforeRemove);
  const removeResult = await removeScreen.actions[TRUST_REMOVE_ACTION]({
    key: [broadRow.key],
  });
  assert.match(removeResult.announcement ?? "", /Removed/);

  // Reopen from a fresh store instance and verify both duplicate records disappeared together.
  const reopenedState = await open().read();
  assert.equal(reopenedState.grants.length, 1);
  assert.deepEqual(reopenedState.grants[0].grant, narrowDownloadOnly);
  assert.equal(reopenedState.grants[0].label, "Alpha download only");
  assert.equal(reopenedState.grants[0].savedAt, "2026-12-02T10:00:00Z");

  // Unrelated organizations survive intact.
  assert.deepEqual(reopenedState.organizations, [
    { login: "second-org", membership: "unchecked" },
    { login: "unrelated-org", membership: "confirmed" },
  ]);

  const reopenedScreenHtml = await createTrustRemovalScreen(open()).page();
  assert.equal(extractRemoveButtonCount(reopenedScreenHtml), 3);
  assert.ok(extractHiddenKeys(reopenedScreenHtml).includes(narrowRow.key));
  assert.ok(!extractHiddenKeys(reopenedScreenHtml).includes(broadRow.key));

  // Pure decisions after removal: download stays allowed, load now requires approval.
  const survivingGrants = reopenedState.grants.map((entry) => entry.grant);
  const downloadAfter = decideByTrust(
    approvalItem("download"),
    survivingGrants,
  );
  const loadAfter = decideByTrust(approvalItem("load"), survivingGrants);
  assert.equal(downloadAfter?.outcome, "allowed");
  assert.equal(downloadAfter?.requiresHumanApproval, false);
  assert.equal(loadAfter?.outcome, "approval-required");
  assert.equal(loadAfter?.requiresHumanApproval, true);

  // Direct decideApproval comparison confirms the exact same split.
  const directDownload = decideApproval({
    operation: "download",
    scope: "skill",
    scopeId: "skill:alpha",
    setting: "one-time",
    evidence: survivingGrants[0],
    itemId: "skill:alpha",
    currentVersion: "1.0.0",
    isNewItem: false,
    scan: "passed",
  });
  const directLoad = decideApproval({
    operation: "load",
    scope: "skill",
    scopeId: "skill:alpha",
    setting: "one-time",
    evidence: survivingGrants[0],
    itemId: "skill:alpha",
    currentVersion: "1.0.0",
    isNewItem: false,
    scan: "passed",
  });
  assert.equal(directDownload.outcome, "allowed");
  assert.equal(directLoad.outcome, "approval-required");
});

test("equivalent provider grants with reordered observed versions collapse separately from a single-operation grant", async () => {
  const broadA = {
    valid: true,
    scope: "provider",
    scopeId: "provider:synth-hub",
    setting: "never-ask",
    operations: ["unload", "search"],
    observedVersions: [
      { itemId: "skill:beta", version: "2.0.0" },
      { itemId: "skill:alpha", version: "1.0.0" },
    ],
  };
  const broadB = {
    valid: true,
    scope: "provider",
    scopeId: "provider:synth-hub",
    setting: "never-ask",
    operations: ["search", "unload"],
    observedVersions: [
      { itemId: "skill:alpha", version: "1.0.0" },
      { itemId: "skill:beta", version: "2.0.0" },
    ],
  };
  const narrowSearchOnly = {
    valid: true,
    scope: "provider",
    scopeId: "provider:synth-hub",
    setting: "never-ask",
    operations: ["search"],
    observedVersions: [
      { itemId: "skill:alpha", version: "1.0.0" },
      { itemId: "skill:beta", version: "2.0.0" },
    ],
  };

  const initial = {
    grants: [
      savedGrant(broadA, "Synth Hub broad A", "2026-12-04T08:00:00Z"),
      savedGrant(broadB, "Synth Hub broad B", "2026-12-05T12:00:00Z"),
      savedGrant(
        narrowSearchOnly,
        "Synth Hub search only",
        "2026-12-06T14:00:00Z",
      ),
    ],
    organizations: [{ login: "kept-org", membership: "confirmed" }],
  };

  const { memory, open } = createMemoryStoreHarness(initial);
  const store = open();
  await store.update(() => checkTrustState(initial));

  const rows = listTrust(await store.read());
  const providerRows = rows.filter((row) => row.group === "provider");
  assert.equal(providerRows.length, 2);

  const broadRow = providerRows.find((row) =>
    row.key.includes('["search","unload"]'),
  );
  assert.ok(broadRow);

  // Cancel once, reorder the file, then remove the collapsed broad row.
  const screen = createTrustRemovalScreen(store);
  const writesBeforeCancel = memory.writeCount;
  await screen.actions[TRUST_CANCEL_ACTION]({});
  assert.equal(memory.writeCount, writesBeforeCancel);

  const parsed = JSON.parse(memory.readRaw(SETTINGS_PATH));
  parsed.value.grants.reverse();
  memory.writeRaw(SETTINGS_PATH, `${JSON.stringify(parsed)}\n`);

  const reopened = open();
  const removeScreen = createTrustRemovalScreen(reopened);
  await removeScreen.actions[TRUST_REMOVE_ACTION]({ key: [broadRow.key] });

  const afterState = await open().read();
  assert.equal(afterState.grants.length, 1);
  assert.deepEqual(afterState.grants[0].grant, narrowSearchOnly);
  assert.deepEqual(afterState.organizations, [
    { login: "kept-org", membership: "confirmed" },
  ]);

  const surviving = afterState.grants[0].grant;
  assert.equal(
    decideApproval({
      operation: "search",
      scope: "provider",
      scopeId: "provider:synth-hub",
      setting: "never-ask",
      evidence: surviving,
    }).outcome,
    "allowed",
  );
  assert.equal(
    decideApproval({
      operation: "unload",
      scope: "provider",
      scopeId: "provider:synth-hub",
      setting: "never-ask",
      evidence: surviving,
      itemId: "skill:alpha",
      currentVersion: "1.0.0",
      isNewItem: false,
      scan: "passed",
    }).outcome,
    "approval-required",
  );
});

test("invalid removal request produces no side effects on duplicate grant store", async () => {
  const initial = {
    grants: [
      savedGrant(
        {
          valid: true,
          scope: "skill",
          scopeId: "skill:gamma",
          setting: "one-time",
          operations: ["download", "load"],
          itemId: "skill:gamma",
          approvedVersion: "1.0.0",
        },
        "Gamma A",
        "2026-12-01T00:00:00Z",
      ),
      savedGrant(
        {
          valid: true,
          scope: "skill",
          scopeId: "skill:gamma",
          setting: "one-time",
          operations: ["load", "download"],
          itemId: "skill:gamma",
          approvedVersion: "1.0.0",
        },
        "Gamma B",
        "2026-12-02T00:00:00Z",
      ),
    ],
    organizations: [{ login: "safe-org", membership: "confirmed" }],
  };

  const { memory, open } = createMemoryStoreHarness(initial);
  const store = open();
  await store.update(() => checkTrustState(initial));

  const screen = createTrustRemovalScreen(store);
  const writesBefore = memory.writeCount;
  const rawBefore = memory.readRaw(SETTINGS_PATH);
  assert.notEqual(rawBefore, null);

  const missingKeyResult = await screen.actions[TRUST_REMOVE_ACTION]({});
  assert.match(missingKeyResult.main, /Choose one saved entry to remove/);

  const multiKeyResult = await screen.actions[TRUST_REMOVE_ACTION]({
    key: ["a", "b"],
  });
  assert.match(multiKeyResult.main, /Choose one saved entry to remove/);

  const unknownKeyResult = await screen.actions[TRUST_REMOVE_ACTION]({
    key: ["does-not-exist"],
  });
  assert.match(unknownKeyResult.main, /no longer present/i);

  assert.equal(memory.writeCount, writesBefore);
  assert.equal(memory.readRaw(SETTINGS_PATH), rawBefore);
});
